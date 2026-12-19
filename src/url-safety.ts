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
import { isIP } from 'node:net'
import { AppError } from './errors.js'

export type SafetyProvider = 'Phishing.Database' | 'OpenPhish' | 'CERT Polska' | 'MetaMask'
export interface SafetyVerdict {
  provider: SafetyProvider
  status: 'unknown' | 'unsafe'
}

export interface UrlSafetyChecker {
  check(url: URL): Promise<SafetyVerdict[]>
}

const USER_AGENT = 'zentr-drop/1.0 (+https://drop.zentr.dev)'
const FEED_TTL_MS = 5 * 60 * 1000
const MAX_FEED_BYTES = 16 * 1024 * 1024

export const fetchText = async (url: string): Promise<string> => {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain, application/json' },
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
  })
  if (!response.ok) throw new Error(`provider returned ${response.status}`)
  const announced = Number(response.headers.get('content-length') || 0)
  if (announced > MAX_FEED_BYTES) throw new Error('provider response is too large')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('provider response is empty')
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_FEED_BYTES) { await reader.cancel(); throw new Error('provider response is too large') }
      parts.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength }
  return new TextDecoder().decode(bytes)
}

class CachedFeed<T> {
  private value?: T
  private expiresAt = 0
  private loading?: Promise<T>

  constructor(private readonly loader: () => Promise<T>) {}

  async get(): Promise<T> {
    if (this.value !== undefined && Date.now() < this.expiresAt) return this.value
    if (!this.loading) {
      this.loading = this.loader().then((value) => {
        this.value = value
        this.expiresAt = Date.now() + FEED_TTL_MS
        return value
      }).finally(() => { this.loading = undefined })
    }
    try {
      return await this.loading
    } catch (error) {
      if (this.value !== undefined) return this.value
      throw error
    }
  }
}

const canonicalLookupUrl = (url: URL): string => {
  const copy = new URL(url)
  copy.hash = ''
  return copy.href
}

const domainMatches = (hostname: string, blocked: Set<string>): boolean => {
  let candidate = hostname.toLowerCase().replace(/\.$/, '')
  for (;;) {
    if (blocked.has(candidate)) return true
    const dot = candidate.indexOf('.')
    if (dot < 0) return false
    candidate = candidate.slice(dot + 1)
  }
}

const linesToSet = (text: string): Set<string> => new Set(
  text.split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter((line) => line && !line.startsWith('#')),
)

const openPhish = new CachedFeed(async () => {
  const lines = (await fetchText('https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt'))
    .split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
  const urls = new Set<string>()
  for (const line of lines) {
    try { urls.add(canonicalLookupUrl(new URL(line))) } catch { /* Ignore malformed feed rows. */ }
  }
  return urls
})

const certPolska = new CachedFeed(async () => linesToSet(await fetchText('https://hole.cert.pl/domains/v2/domains.txt')))

interface MetaMaskList { blacklist?: unknown; whitelist?: unknown }
const metaMask = new CachedFeed(async () => {
  const parsed = JSON.parse(await fetchText('https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json')) as MetaMaskList
  if (!Array.isArray(parsed.blacklist) || !Array.isArray(parsed.whitelist)) throw new Error('provider response is invalid')
  return {
    blocked: new Set(parsed.blacklist.filter((item): item is string => typeof item === 'string').map((item) => item.toLowerCase())),
    allowed: new Set(parsed.whitelist.filter((item): item is string => typeof item === 'string').map((item) => item.toLowerCase())),
  }
})

const phishingDatabase = new CachedFeed(async () => linesToSet(await fetchText(
  'https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE.txt',
)))

const checkPhishingDatabase = async (url: URL): Promise<SafetyVerdict> => ({
  provider: 'Phishing.Database',
  status: domainMatches(url.hostname, await phishingDatabase.get()) ? 'unsafe' : 'unknown',
})

const checkOpenPhish = async (url: URL): Promise<SafetyVerdict> => ({
  provider: 'OpenPhish',
  status: (await openPhish.get()).has(canonicalLookupUrl(url)) ? 'unsafe' : 'unknown',
})

const checkCertPolska = async (url: URL): Promise<SafetyVerdict> => ({
  provider: 'CERT Polska',
  status: domainMatches(url.hostname, await certPolska.get()) ? 'unsafe' : 'unknown',
})

const checkMetaMask = async (url: URL): Promise<SafetyVerdict> => {
  const lists = await metaMask.get()
  const hostname = url.hostname.toLowerCase()
  const unsafe = !domainMatches(hostname, lists.allowed) && domainMatches(hostname, lists.blocked)
  return { provider: 'MetaMask', status: unsafe ? 'unsafe' : 'unknown' }
}

const isPrivateIpv4 = (hostname: string): boolean => {
  const parts = hostname.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false
  return parts[0] === 10
    || parts[0] === 127
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 172 && (parts[1] as number) >= 16 && (parts[1] as number) <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || (parts[0] === 100 && (parts[1] as number) >= 64 && (parts[1] as number) <= 127)
    || (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19))
    || (parts[0] as number) >= 224
    || parts[0] === 0
}

export const parsePublicUrl = (value: unknown): URL => {
  if (typeof value !== 'string' || value.length > 2048) throw new AppError('INVALID_REQUEST', 'Enter a valid URL up to 2,048 characters.', 400)
  let url: URL
  try { url = new URL(value.trim()) } catch { throw new AppError('INVALID_REQUEST', 'Enter a complete http:// or https:// URL.', 400) }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new AppError('INVALID_REQUEST', 'Only public http:// and https:// URLs without embedded credentials are supported.', 400)
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const ipVersion = isIP(hostname)
  const privateHost = hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
    || (ipVersion === 4 && isPrivateIpv4(hostname))
    || (ipVersion === 6 && (hostname === '::' || hostname === '::1' || hostname.startsWith('::ffff:') || hostname.startsWith('fc') || hostname.startsWith('fd') || hostname.startsWith('fe8') || hostname.startsWith('fe9') || hostname.startsWith('fea') || hostname.startsWith('feb')))
  if (privateHost) throw new AppError('INVALID_REQUEST', 'Private and local network URLs cannot be shortened.', 400)
  if (hostname === 'drop.zentr.dev' && url.pathname.startsWith('/l/')) throw new AppError('INVALID_REQUEST', 'A Zentr short link cannot point to another Zentr short link.', 400)
  return url
}

export class UrlSafetyService implements UrlSafetyChecker {
  async check(url: URL): Promise<SafetyVerdict[]> {
    const providers: SafetyProvider[] = ['Phishing.Database', 'OpenPhish', 'CERT Polska', 'MetaMask']
    const results = await Promise.allSettled([
      checkPhishingDatabase(url),
      checkOpenPhish(url),
      checkCertPolska(url),
      checkMetaMask(url),
    ])
    const unavailable = results.flatMap((result, index) => result.status === 'rejected' ? [providers[index] as SafetyProvider] : [])
    if (unavailable.length) {
      throw new AppError('SAFETY_UNAVAILABLE', `Safety check unavailable: ${unavailable.join(', ')}. Please try again.`, 503)
    }
    return results.map((result) => (result as PromiseFulfilledResult<SafetyVerdict>).value)
  }
}
