/*
The contents of this file are subject to the Common Public Attribution License Version 1.0
(the “License”); you may not use this file except in compliance with the License. You may
obtain a copy of the License at https://github.com/zentrdev/zentr-drop/blob/main/LICENSE. The
License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been
added to cover use of software over a computer network and provide for limited attribution for
the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit
B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT WARRANTY OF
ANY KIND, either express or implied. See the License for the specific language governing
rights and limitations under the License.
The Original Code is Zentr Drop.
The Initial Developer of the Original Code is zentrdev. All portions of the code written by
zentrdev are Copyright (c) 2026 zentrdev. All Rights Reserved.
*/
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose'
import type { Config } from './config.js'
import { AppError } from './errors.js'

const ISSUER = 'https://auth.zentr.dev'
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`
const CLIENT_ID = 'zentr-drop'
const SESSION_SECONDS = 7 * 24 * 60 * 60
const TRANSACTION_SECONDS = 10 * 60

type Discovery = {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  jwks_uri: string
  code_challenge_methods_supported?: string[]
  id_token_signing_alg_values_supported?: string[]
}

type Transaction = {
  kind: 'oauth'
  state: string
  nonce: string
  verifier: string
  returnTo: string
  exp: number
}

export type AuthSession = {
  kind: 'session'
  sub: string
  exp: number
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

export class AuthService {
  private discoveryCache?: { value: Discovery; jwks: ReturnType<typeof createRemoteJWKSet>; expiresAt: number }

  constructor(private config: Config) {
    if (Buffer.byteLength(config.authSessionSecret) < 32) throw new Error('AUTH_SESSION_SECRET must contain at least 32 bytes')
  }

  private sign(value: unknown): string {
    const payload = encode(value)
    const signature = createHmac('sha256', this.config.authSessionSecret).update(payload).digest('base64url')
    return `${payload}.${signature}`
  }

  private verify<T>(token: string): T | null {
    const [payload, signature, extra] = String(token || '').split('.')
    if (!payload || !signature || extra) return null
    const expected = createHmac('sha256', this.config.authSessionSecret).update(payload).digest()
    let provided: Buffer
    try { provided = Buffer.from(signature, 'base64url') } catch { return null }
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null
    try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as T } catch { return null }
  }

  private safeReturnTo(value: unknown): string {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/'
    try {
      const url = new URL(value, this.config.publicOrigin)
      return url.origin === this.config.publicOrigin ? `${url.pathname}${url.search}${url.hash}` : '/'
    } catch { return '/' }
  }

  private async discovery(): Promise<{ value: Discovery; jwks: ReturnType<typeof createRemoteJWKSet> }> {
    if (this.discoveryCache && this.discoveryCache.expiresAt > Date.now()) return this.discoveryCache
    const response = await fetch(DISCOVERY_URL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8_000) })
    if (!response.ok) throw new AppError('AUTH_UNAVAILABLE', 'Sign-in is temporarily unavailable.', 503)
    const value = await response.json() as Discovery
    if (value.issuer !== ISSUER || value.authorization_endpoint !== `${ISSUER}/authorize` || value.token_endpoint !== `${ISSUER}/oauth/token` || value.jwks_uri !== `${ISSUER}/.well-known/jwks.json` || !value.code_challenge_methods_supported?.includes('S256') || !value.id_token_signing_alg_values_supported?.includes('ES256')) {
      throw new AppError('AUTH_UNAVAILABLE', 'Sign-in configuration is unavailable.', 503)
    }
    const cached = { value, jwks: createRemoteJWKSet(new URL(value.jwks_uri)), expiresAt: Date.now() + 60 * 60 * 1000 }
    this.discoveryCache = cached
    return cached
  }

  async begin(returnTo?: string): Promise<{ redirect: string; transaction: string }> {
    const { value } = await this.discovery()
    const state = randomBytes(32).toString('base64url')
    const nonce = randomBytes(32).toString('base64url')
    const verifier = randomBytes(48).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const transaction = this.sign({ kind: 'oauth', state, nonce, verifier, returnTo: this.safeReturnTo(returnTo), exp: Math.floor(Date.now() / 1000) + TRANSACTION_SECONDS } satisfies Transaction)
    const redirect = new URL(value.authorization_endpoint)
    redirect.search = new URLSearchParams({
      response_type: 'code', client_id: CLIENT_ID, redirect_uri: `${this.config.publicOrigin}/auth/callback`,
      scope: 'openid', state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
    }).toString()
    return { redirect: redirect.href, transaction }
  }

  async complete(url: URL, transactionToken: string): Promise<{ session: string; returnTo: string; profile: JWTPayload }> {
    const transaction = this.verify<Transaction>(transactionToken)
    const state = url.searchParams.get('state') || ''
    const code = url.searchParams.get('code') || ''
    if (!transaction || transaction.kind !== 'oauth' || transaction.exp <= Date.now() / 1000 || !state || state !== transaction.state || !code || url.searchParams.get('error')) {
      throw new AppError('AUTH_INVALID', 'That sign-in request expired or was invalid.', 400)
    }
    const { value, jwks } = await this.discovery()
    const tokenResponse = await fetch(value.token_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, signal: AbortSignal.timeout(8_000),
      body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: CLIENT_ID, redirect_uri: `${this.config.publicOrigin}/auth/callback`, code_verifier: transaction.verifier }),
    })
    if (!tokenResponse.ok) throw new AppError('AUTH_INVALID', 'That sign-in request could not be completed.', 400)
    const tokens = await tokenResponse.json() as { id_token?: unknown }
    if (typeof tokens.id_token !== 'string' || tokens.id_token.length > 16_384) throw new AppError('AUTH_INVALID', 'The identity response was invalid.', 400)
    let profile: JWTPayload
    try {
      const verified = await jwtVerify(tokens.id_token, jwks, { issuer: ISSUER, audience: CLIENT_ID, algorithms: ['ES256'] })
      profile = verified.payload
    } catch { throw new AppError('AUTH_INVALID', 'The identity response could not be verified.', 400) }
    if (typeof profile.sub !== 'string' || !profile.sub || profile.nonce !== transaction.nonce) throw new AppError('AUTH_INVALID', 'The identity response was invalid.', 400)
    return {
      session: this.sign({ kind: 'session', sub: profile.sub, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS } satisfies AuthSession),
      returnTo: transaction.returnTo,
      profile,
    }
  }

  readSession(token?: string): AuthSession | null {
    if (!token) return null
    const session = this.verify<AuthSession>(token)
    if (!session || session.kind !== 'session' || typeof session.sub !== 'string' || !session.sub || !Number.isFinite(session.exp) || session.exp <= Date.now() / 1000) return null
    return session
  }

  createSessionToken(sub: string, expiresAt = Math.floor(Date.now() / 1000) + SESSION_SECONDS): string {
    return this.sign({ kind: 'session', sub, exp: expiresAt } satisfies AuthSession)
  }

  isPermanentOwner(session: AuthSession | null): boolean {
    return Boolean(session && this.config.permanentOwnerSub && session.sub === this.config.permanentOwnerSub)
  }

  canCreatePermanent(session: AuthSession | null): boolean {
    return this.isPermanentOwner(session) || Boolean(session && this.config.permanentAllowedSubs.includes(session.sub))
  }

  canDeletePermanent(session: AuthSession | null, ownerSub?: string): boolean {
    return this.isPermanentOwner(session) || Boolean(this.canCreatePermanent(session) && ownerSub && session?.sub === ownerSub)
  }
}

export const authCookieNames = { session: 'zentr_drop_session', transaction: 'zentr_drop_oauth' } as const
