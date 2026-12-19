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
import { credit, creditFooter, themedStyles, themedHome } from './branding.js'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { AuthService, authCookieNames } from './auth.js'
import type { Config } from './config.js'
import { AppError, errorBody } from './errors.js'
import { LinkStore } from './link-store.js'
import { RateLimiter } from './rate-limit.js'
import { escapeHtml, sanitizeFilename, shouldDisplayInline } from './security.js'
import { FILE_CHUNK_SIZE, MAX_ENCRYPTED_CHUNKS, MAX_ENCRYPTED_CHUNK_SIZE, MAX_ENCRYPTED_DESCRIPTOR_SIZE, TRANSPORT_PART_SIZE, DropStore } from './store.js'
import { parsePublicUrl, UrlSafetyService, type UrlSafetyChecker } from './url-safety.js'
import { discoveryPage, applicationSchema } from './discovery.js'

const frontend = (name: string) => readFileSync(fileURLToPath(new URL(`./frontend/${name}`, import.meta.url)), 'utf8')
const script = frontend('app.js')
const scriptPath = `/assets/app-${createHash('sha256').update(script).digest('hex').slice(0, 12)}.js`
const cryptoScript = frontend('crypto.js')
const legacyScript = `(() => {\n${cryptoScript.replace(/^export /gm, '')}\n;${script.replace(/^import .*\n/, '')}\n})()`
const ogImage = readFileSync(fileURLToPath(new URL('./frontend/og.png', import.meta.url)))
export const createApp = (
  config: Config,
  store = new DropStore(config),
  links = new LinkStore(config),
  urlSafety: UrlSafetyChecker = new UrlSafetyService(),
  auth = new AuthService(config),
) => {
  const { brand } = config
  const base = frontend('styles.css')
  const styles = brand ? themedStyles(base, brand) : base
  // Never pair redesigned HTML with a browser/CDN-cached stylesheet from an older release.
  const stylesheetPath = `/assets/styles-${createHash('sha256').update(styles).digest('hex').slice(0, 12)}.css`
  const indexHtml = frontend('index.html').replaceAll('/assets/styles-current.css', stylesheetPath).replaceAll('/assets/app-current.js', scriptPath)

  const homeLink = brand ? `<a class="back-home" href="/">← Home</a><a class="brand" href="/"><i></i> ${brand.name}</a>` : ''
  const pageHeader = (right = '<div></div>') => brand ? `<header>${homeLink}${right}</header>` : `<header><a class="back-home" href="https://zentr.dev"><span>←</span> zentr.dev</a><a class="brand" href="/"><i></i> drop</a>${right}</header>`

  const gonePage = (status: number, title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="theme-color" content="#000000"><title>${escapeHtml(title)} · ${brand?.name || 'zentr / drop'}</title><link rel="stylesheet" href="${stylesheetPath}"></head><body><main class="gone">${pageHeader()}<section class="gone-body"><div class="gone-mark">${status}</div><h1>${escapeHtml(title)}</h1><a class="primary" href="/">New drop <span>→</span></a></section>${creditFooter}</main></body></html>`

  const textPage = (text: string, id: string, expiresAt: number) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="theme-color" content="#000000"><meta name="robots" content="noindex,nofollow"><title>Text drop · ${brand?.name || 'zentr / drop'}</title><link rel="stylesheet" href="${stylesheetPath}"></head><body><main class="reader">${pageHeader(`<div class="expiry-pill"><i></i><span data-countdown="${expiresAt}">30:00</span></div>`)}<article id="drop-text">${escapeHtml(text)}</article><footer><button class="secondary" data-copy-text>Copy text</button><button class="secondary" data-copy-link>Copy link</button><a class="text-link" href="/">New drop</a></footer>${creditFooter}</main><script>window.__DROP__=${JSON.stringify({ id, expiresAt })}</script><script type="module" src="${scriptPath}"></script></body></html>`

  const encryptedPage = (type: 'file' | 'text', id: string, expiresAt: number | null) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#000000"><meta name="robots" content="noindex,nofollow"><title>Encrypted ${type} drop · ${brand?.name || 'zentr / drop'}</title><link rel="stylesheet" href="${stylesheetPath}"></head><body><main class="reader encrypted-reader" data-decrypt-view>${pageHeader(expiresAt === null ? '<div class="expiry-pill"><i></i>permanent</div>' : `<div class="expiry-pill"><i></i><span data-countdown="${expiresAt}">30:00</span></div>`)}<section class="decrypt-card"><div class="success-mark lock-mark">⌁</div><p class="eyebrow">end-to-end encrypted</p><h1 data-decrypt-title>Unlocking <span>drop.</span></h1><div class="progress-track"><i data-decrypt-bar></i></div><p class="decrypt-status" data-decrypt-status>Opening…</p><article id="drop-text" hidden></article><div class="file-list" data-file-list hidden></div><footer><button class="secondary" data-copy-text hidden>Copy text</button><button class="secondary" data-copy-link>Copy link</button><button class="secondary danger" data-delete-current hidden>Delete drop</button><a class="text-link" href="/">New drop</a></footer></section>${creditFooter}</main><div class="toast" role="status" aria-live="polite" data-toast></div><script>window.__DROP__=${JSON.stringify({ id, type, expiresAt, permanent: expiresAt === null, encrypted: true })}</script><script type="module" src="${scriptPath}"></script></body></html>`

  const app = new Hono()
  const limiter = new RateLimiter(config.rateLimitWindowMs, config.rateLimitMax)
  const requestLimiter = new RateLimiter(60000, 4096)
  const expiresIso = (value: number | null) => value === null ? null : new Date(value).toISOString()
  const sessionFor = (c: any) => config.brand ? null : auth.readSession(getCookie(c, authCookieNames.session))
  const checkSameOrigin = (c: any) => {
    const origin = c.req.header('origin')
    if (origin && origin !== config.publicOrigin) throw new AppError('FORBIDDEN', 'That request is not allowed.', 403)
  }
  const requirePermanentOwner = (c: any) => {
    checkSameOrigin(c)
    if (!auth.canCreatePermanent(sessionFor(c))) throw new AppError('FORBIDDEN', 'Permanent drops are not available for this account.', 403)
  }

  app.use('*', async (c, next) => {
    const identity = (config.trustCloudflare && c.req.header('cf-connecting-ip')) || (c.env as any)?.incoming?.socket?.remoteAddress || 'local'
    if (!requestLimiter.take(identity)) throw new AppError('RATE_LIMITED', 'Too many requests. Please wait a moment.', 429)
    if (config.trustCloudflare && config.publicOrigin.startsWith('https://') && c.req.header('x-forwarded-proto') === 'http') return c.redirect(config.publicOrigin + new URL(c.req.url).pathname, 308)
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    const hashes: string[] = []
    if (c.res.headers.get('content-type')?.startsWith('text/html')) {
      const html = await c.res.clone().text()
      for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) if (match[1]) hashes.push(`'sha256-${createHash('sha256').update(match[1]).digest('base64')}'`)
    }
    c.header('Content-Security-Policy', `default-src 'none'; script-src 'self' ${hashes.join(' ')}; connect-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`)
    if (!c.req.path.startsWith('/assets/')) c.header('Cache-Control', 'no-store')
    if (/^\/(api|auth|f|t|l)(\/|$)/.test(c.req.path)) c.header('X-Robots-Tag', 'noindex, nofollow, noarchive')
    if (config.publicOrigin.startsWith('https://')) c.header('Strict-Transport-Security', 'max-age=31536000')
  })

  app.onError((error, c) => {
    const appError = error instanceof AppError ? error : new AppError('INTERNAL_ERROR', 'Something went wrong.', 500)
    if (!(error instanceof AppError)) console.error(JSON.stringify({ event: 'request_error' }))
    return c.json(errorBody(appError), appError.status as 400)
  })

  const rateLimit = async (c: any, next: () => Promise<void>) => {
    const direct = c.env?.incoming?.socket?.remoteAddress || 'local'
    const cfIp = config.trustCloudflare ? c.req.header('cf-connecting-ip') : undefined
    const identity = cfIp || direct
    if (!limiter.take(identity)) throw new AppError('RATE_LIMITED', 'Too many drops. Please wait a moment.', 429)
    await next()
  }

  if (brand) {
    const home = themedHome(indexHtml, brand, config.publicOrigin, config.ttlMs / 1000, homeLink)
    app.get('/', c => c.html(home.replace('<!-- drop-credit -->', credit)))
    app.get('/about', c => c.redirect('/security'))
    app.get('/security', c => c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Privacy · ${brand.name}</title><link rel="stylesheet" href="${stylesheetPath}"></head><body><main class="shell">${pageHeader()}<section class="composer"><h1>Privacy</h1><p>Files and text are encrypted on your device. Anyone with the full link can read them. Short URL destinations are visible to the operator.</p><p>This server can observe identifiers, sizes, timestamps and connection details. Drops expire after ${config.ttlMs / 1000} seconds. Recipients can keep copies.</p></section>${creditFooter}</main></body></html>`))
    app.get('/robots.txt', c => c.text('User-agent: *\nDisallow: /\n'))
    app.all('/auth/*', c => c.notFound())
    app.get('/api/auth/session', c => c.json({ authenticated: false, permanentAllowed: false, disabled: true }))
  } else {
    app.get('/', (c) => c.html(indexHtml.replace('<!-- drop-credit -->', credit).replace('</head>', `<script type="application/ld+json">${JSON.stringify(applicationSchema)}</script></head>`)))
    app.get('/about', (c) => c.redirect('https://docs.zentr.dev/projects/drop', 301))
    app.get('/security', (c) => c.html(discoveryPage(true, config, stylesheetPath)))
    app.get('/robots.txt', (c) => c.text('User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /auth/\nDisallow: /f/\nDisallow: /t/\nDisallow: /l/\nSitemap: https://drop.zentr.dev/sitemap.xml\n'))
    app.get('/sitemap.xml', (c) => c.body('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + ['', '/security'].map(path => `<url><loc>https://drop.zentr.dev${path || '/'}</loc></url>`).join('') + '</urlset>', 200, { 'Content-Type': 'application/xml' }))
    app.get('/.well-known/security.txt', (c) => c.text('Contact: mailto:support@zentr.dev\nExpires: 2027-10-01T00:00:00Z\nCanonical: https://drop.zentr.dev/.well-known/security.txt\nPolicy: https://drop.zentr.dev/security\nPreferred-Languages: en\n'))
  }
  app.get('/assets/crypto.js', (c) => c.body(cryptoScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get(scriptPath, (c) => c.body(script, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable' }))
  app.get('/assets/app-current.js', (c) => c.body(script, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/app-v17.js', (c) => c.body(script, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/app-v16.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/app-v13.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get(stylesheetPath, (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable' }))
  app.get('/assets/styles-current.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v17.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v16.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/app.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v2.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v2.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v3.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v3.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v4.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v4.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v5.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v5.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v6.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v6.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v7.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v7.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v8.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v8.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v9.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v9.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v10.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v10.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v11.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v11.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v12.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v12.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v13.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/styles-v14.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v14.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/styles-v15.css', (c) => c.body(styles, 200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=86400, immutable' }))
  app.get('/assets/app-v15.js', (c) => c.body(legacyScript, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/assets/og.png', (c) => c.body(new Uint8Array(ogImage), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }))
  app.get('/health', (c) => c.json({ status: 'ok' }))

  app.get('/api/auth/session', (c) => {
    const session = sessionFor(c)
    return c.json({ authenticated: Boolean(session), permanentAllowed: auth.canCreatePermanent(session), user: session ? { sub: session.sub } : null })
  })

  app.get('/auth/login', async (c) => {
    const result = await auth.begin(c.req.query('returnTo'))
    setCookie(c, authCookieNames.transaction, result.transaction, { httpOnly: true, secure: config.publicOrigin.startsWith('https://'), sameSite: 'Lax', path: '/auth/callback', maxAge: 600 })
    return c.redirect(result.redirect, 302)
  })

  app.get('/auth/callback', async (c) => {
    const transaction = getCookie(c, authCookieNames.transaction) || ''
    deleteCookie(c, authCookieNames.transaction, { path: '/auth/callback', secure: config.publicOrigin.startsWith('https://'), sameSite: 'Lax' })
    const result = await auth.complete(new URL(c.req.url), transaction)
    setCookie(c, authCookieNames.session, result.session, { httpOnly: true, secure: config.publicOrigin.startsWith('https://'), sameSite: 'Lax', path: '/', maxAge: 7 * 24 * 60 * 60 })
    return c.redirect(result.returnTo, 302)
  })

  app.post('/auth/logout', (c) => {
    checkSameOrigin(c)
    deleteCookie(c, authCookieNames.session, { path: '/', secure: config.publicOrigin.startsWith('https://'), sameSite: 'Lax' })
    return c.json({ success: true })
  })

  let activeUploads = 0, activeFullChunks = 0
  const authorizeUpload = async (c: any, next: () => Promise<void>) => {
    const params = c.req.param()
    for (const name of ['index', 'partIndex']) if (params[name] !== undefined && !/^(0|[1-9][0-9]{0,3})$/.test(params[name])) throw new AppError('INVALID_REQUEST', 'Invalid chunk index.', 400)
    await store.authorizeUpload(params.uploadId, c.req.header('authorization')?.replace(/^Bearer\s+/i, '') || '')
    const full = params.index !== undefined && params.partIndex === undefined
    if (activeUploads >= 16 || (full && activeFullChunks >= 2)) throw new AppError('RATE_LIMITED', 'Upload capacity is busy. Please retry.', 429)
    activeUploads++; if (full) activeFullChunks++
    try { await next() } finally { activeUploads--; if (full) activeFullChunks-- }
  }
  app.use('/api/drop/file/:uploadId/chunk/:index', authorizeUpload)
  app.use('/api/drop/file/:uploadId/chunk/:index/part/:partIndex', authorizeUpload)
  app.use('/api/drop/file/:uploadId/complete', authorizeUpload)

  app.use('/api/drop/text', bodyLimit({
    maxSize: config.maxTextLength + 64 * 1024,
    onError: (c) => c.json(errorBody(new AppError('TEXT_TOO_LARGE', 'That text is too large.', 413)), 413),
  }))
  app.use('/api/drop/file', bodyLimit({
    maxSize: Math.min(config.maxFileSize, FILE_CHUNK_SIZE) + 1024 * 1024,
    onError: (c) => c.json(errorBody(new AppError('FILE_TOO_LARGE', 'That file is too large.', 413)), 413),
  }))
  app.use('/api/drop/text/encrypted', bodyLimit({
    maxSize: config.maxTextLength + 64,
    onError: (c) => c.json(errorBody(new AppError('TEXT_TOO_LARGE', 'That text is too large.', 413)), 413),
  }))
  app.use('/api/drop/file/:uploadId/chunk/:index', bodyLimit({
    maxSize: MAX_ENCRYPTED_CHUNK_SIZE,
    onError: (c) => c.json(errorBody(new AppError('FILE_TOO_LARGE', 'That encrypted chunk is too large.', 413)), 413),
  }))
  app.use('/api/drop/file/:uploadId/chunk/:index/part/:partIndex', bodyLimit({
    maxSize: TRANSPORT_PART_SIZE,
    onError: (c) => c.json(errorBody(new AppError('FILE_TOO_LARGE', 'That transport part is too large.', 413)), 413),
  }))
  app.use('/api/link', bodyLimit({
    maxSize: 4096,
    onError: (c) => c.json(errorBody(new AppError('INVALID_REQUEST', 'That URL is too large.', 413)), 413),
  }))
  app.use('/api/drop/file/init', bodyLimit({ maxSize: 32768, onError: c => c.json(errorBody(new AppError('INVALID_REQUEST', 'Upload details are too large.', 413)), 413) }))

  app.post('/api/link', rateLimit, async (c) => {
    let body: { url?: unknown }
    try { body = await c.req.json() } catch { throw new AppError('INVALID_REQUEST', 'Send a valid URL.', 400) }
    const target = parsePublicUrl(body.url)
    if (target.hash) throw new AppError('INVALID_REQUEST', 'Keep URL fragments locally. Refresh Drop or update the CLI before shortening.', 400)
    const safety = await urlSafety.check(target)
    if (safety.some((verdict) => verdict.status === 'unsafe')) {
      throw new AppError('UNSAFE_URL', 'One or more safety providers flagged that URL.', 422)
    }
    const link = await links.create(target.href, safety)
    return c.json({
      success: true,
      id: link.id,
      url: `${config.publicOrigin}/l/${link.id}`,
      createdAt: new Date(link.createdAt).toISOString(),
      expiresAt: new Date(link.expiresAt).toISOString(),
      safety: link.safety,
    }, 201)
  })

  app.post('/api/drop/text/encrypted', rateLimit, async (c) => {
    const permanent = c.req.header('x-zentr-permanent') === '1'
    if (permanent) requirePermanentOwner(c)
    const payload = new Uint8Array(await c.req.arrayBuffer())
    if (payload.byteLength < 29) throw new AppError('INVALID_REQUEST', 'The encrypted text is invalid.', 400)
    if (payload.byteLength > config.maxTextLength + 28) throw new AppError('TEXT_TOO_LARGE', 'That text is too large.', 413)
    const metadata = await store.create('text', payload, { encrypted: true, permanent, ownerSub: permanent ? sessionFor(c)?.sub : undefined })
    return c.json({ success: true, id: metadata.id, type: 'text', url: `${config.publicOrigin}/t/${metadata.id}`, createdAt: new Date(metadata.createdAt).toISOString(), expiresAt: expiresIso(metadata.expiresAt), permanent: metadata.permanent === true }, 201)
  })

  app.post('/api/drop/file/init', rateLimit, async (c) => {
    let body: { size?: unknown; chunkCount?: unknown; chunkSizes?: unknown; descriptor?: unknown; permanent?: unknown }
    try { body = await c.req.json() } catch { throw new AppError('INVALID_REQUEST', 'Send valid upload details.', 400) }
    const size = Number(body.size)
    const chunkCount = Number(body.chunkCount)
    if (!Number.isSafeInteger(size) || size < 1) throw new AppError('INVALID_REQUEST', 'The file size is invalid.', 400)
    if (size > config.maxFileSize) throw new AppError('FILE_TOO_LARGE', 'That file is too large.', 413)
    if (!Number.isSafeInteger(chunkCount) || chunkCount < 1 || chunkCount > MAX_ENCRYPTED_CHUNKS) throw new AppError('INVALID_REQUEST', 'The chunk count is invalid.', 400)
    let chunkSizes: number[] | undefined
    if (body.chunkSizes !== undefined) {
      if (!Array.isArray(body.chunkSizes) || body.chunkSizes.length !== chunkCount || body.chunkSizes.some((value) => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > FILE_CHUNK_SIZE)) {
        throw new AppError('INVALID_REQUEST', 'The chunk sizes are invalid.', 400)
      }
      chunkSizes = body.chunkSizes as number[]
      if (chunkSizes.reduce((total, value) => total + value, 0) !== size) throw new AppError('INVALID_REQUEST', 'The chunk sizes do not match the upload size.', 400)
    } else if (chunkCount !== Math.ceil(size / FILE_CHUNK_SIZE)) {
      throw new AppError('INVALID_REQUEST', 'The chunk count is invalid.', 400)
    }
    if (typeof body.descriptor !== 'string' || body.descriptor.length < 39 || body.descriptor.length > Math.ceil(MAX_ENCRYPTED_DESCRIPTOR_SIZE * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(body.descriptor)) throw new AppError('INVALID_REQUEST', 'The encrypted file description is invalid.', 400)
    const descriptor = Buffer.from(body.descriptor, 'base64url')
    if (descriptor.byteLength < 29 || descriptor.byteLength > MAX_ENCRYPTED_DESCRIPTOR_SIZE) throw new AppError('INVALID_REQUEST', 'The encrypted file description is invalid.', 400)
    const permanent = body.permanent === true
    if (permanent) requirePermanentOwner(c)
    const session = await store.beginEncryptedFile(size, chunkCount, descriptor, chunkSizes, permanent, permanent ? sessionFor(c)?.sub : undefined)
    return c.json({ success: true, ...session }, 201)
  })

  app.put('/api/drop/file/:uploadId/chunk/:index', async (c) => {
    const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') || ''
    const announced = Number(c.req.header('content-length') || 0)
    if (announced > MAX_ENCRYPTED_CHUNK_SIZE) throw new AppError('FILE_TOO_LARGE', 'That encrypted chunk is too large.', 413)
    const payload = new Uint8Array(await c.req.arrayBuffer())
    await store.writeEncryptedChunk(c.req.param('uploadId'), token, Number(c.req.param('index')), payload)
    return c.json({ success: true, index: Number(c.req.param('index')) })
  })

  app.put('/api/drop/file/:uploadId/chunk/:index/part/:partIndex', async (c) => {
    const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') || ''
    const announced = Number(c.req.header('content-length') || 0)
    if (announced > TRANSPORT_PART_SIZE) throw new AppError('FILE_TOO_LARGE', 'That transport part is too large.', 413)
    const payload = new Uint8Array(await c.req.arrayBuffer())
    await store.writeEncryptedChunkPart(
      c.req.param('uploadId'), token, Number(c.req.param('index')),
      Number(c.req.param('partIndex')), Number(c.req.header('x-zentr-part-count')),
      payload,
    )
    return c.json({ success: true, index: Number(c.req.param('index')), partIndex: Number(c.req.param('partIndex')) })
  })

  app.post('/api/drop/file/:uploadId/complete', async (c) => {
    const token = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') || ''
    const metadata = await store.finishEncryptedFile(c.req.param('uploadId'), token)
    return c.json({ success: true, id: metadata.id, type: 'file', url: `${config.publicOrigin}/f/${metadata.id}`, createdAt: new Date(metadata.createdAt).toISOString(), expiresAt: expiresIso(metadata.expiresAt), permanent: metadata.permanent === true }, 201)
  })

  app.post('/api/drop/text', rateLimit, async (c) => {
    return c.json(errorBody(new AppError('INVALID_REQUEST', 'Refresh this page to use encrypted drops.', 426)), 426)
  })

  app.post('/api/drop/file', rateLimit, async (c) => {
    return c.json(errorBody(new AppError('INVALID_REQUEST', 'Refresh this page to use encrypted drops.', 426)), 426)
  })

  app.get('/api/status/:id', async (c) => {
    const metadata = await store.getMetadata(c.req.param('id'))
    return c.json({ success: true, id: metadata.id, type: metadata.type, size: metadata.size, originalSize: metadata.originalSize, chunkCount: metadata.chunkCount, encrypted: metadata.encrypted === true, permanent: metadata.permanent === true, canDelete: metadata.permanent === true && auth.canDeletePermanent(sessionFor(c), metadata.ownerSub), createdAt: new Date(metadata.createdAt).toISOString(), expiresAt: expiresIso(metadata.expiresAt) })
  })

  app.delete('/api/drop/:id', async (c) => {
    requirePermanentOwner(c)
    const metadata = await store.getMetadata(c.req.param('id'))
    if (!metadata.permanent || metadata.expiresAt !== null) throw new AppError('INVALID_REQUEST', 'Only permanent drops can be deleted here.', 400)
    if (!auth.canDeletePermanent(sessionFor(c), metadata.ownerSub)) throw new AppError('FORBIDDEN', 'You cannot delete this drop.', 403)
    await store.delete(metadata.id)
    return c.json({ success: true, id: metadata.id })
  })

  app.get('/api/drop/:id/payload', async (c) => {
    const { metadata, payload } = await store.get(c.req.param('id'))
    if (!metadata.encrypted || metadata.type !== 'text') throw new AppError('NOT_FOUND', 'That encrypted payload does not exist.', 404)
    return c.body(new Uint8Array(payload), 200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.byteLength), 'Cache-Control': 'no-store' })
  })

  app.get('/api/drop/:id/descriptor', async (c) => {
    const payload = await store.getEncryptedDescriptor(c.req.param('id'))
    return c.body(new Uint8Array(payload), 200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.byteLength), 'Cache-Control': 'no-store' })
  })

  app.get('/api/drop/:id/chunk/:index', async (c) => {
    const payload = await store.getEncryptedChunk(c.req.param('id'), Number(c.req.param('index')))
    return c.body(new Uint8Array(payload), 200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.byteLength), 'Cache-Control': 'no-store' })
  })

  app.get('/f/:id', async (c) => {
    try {
      const metadata = await store.getMetadata(c.req.param('id'), 'file')
      if (metadata.encrypted) {
        c.header('Cache-Control', 'no-store')
        return c.html(encryptedPage('file', metadata.id, metadata.expiresAt))
      }
      const { payload } = await store.get(c.req.param('id'), 'file')
      const filename = sanitizeFilename(metadata.filename || 'download')
      c.header('Content-Type', metadata.mimeType || 'application/octet-stream')
      c.header('Content-Length', String(payload.byteLength))
      c.header('Content-Disposition', `${shouldDisplayInline(metadata.mimeType || '') ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`)
      c.header('Cache-Control', 'no-store')
      if (metadata.expiresAt !== null) c.header('X-Zentr-Expires', new Date(metadata.expiresAt).toISOString())
      return c.body(new Uint8Array(payload))
    } catch (error) {
      if (error instanceof AppError && ['NOT_FOUND', 'EXPIRED', 'INVALID_ID'].includes(error.code)) return c.html(gonePage(error.status, error.status === 410 ? 'Drop expired.' : 'Drop not found.'), error.status as 400)
      throw error
    }
  })

  app.get('/t/:id', async (c) => {
    try {
      const metadata = await store.getMetadata(c.req.param('id'), 'text')
      c.header('Cache-Control', 'no-store')
      if (metadata.expiresAt !== null) c.header('X-Zentr-Expires', new Date(metadata.expiresAt).toISOString())
      if (metadata.encrypted) return c.html(encryptedPage('text', metadata.id, metadata.expiresAt))
      if (metadata.expiresAt === null) throw new AppError('STORAGE_ERROR', 'That drop is unavailable.', 500)
      const { payload } = await store.get(c.req.param('id'), 'text')
      return c.html(textPage(payload.toString('utf8'), metadata.id, metadata.expiresAt))
    } catch (error) {
      if (error instanceof AppError && ['NOT_FOUND', 'EXPIRED', 'INVALID_ID'].includes(error.code)) return c.html(gonePage(error.status, error.status === 410 ? 'Drop expired.' : 'Drop not found.'), error.status as 400)
      throw error
    }
  })

  app.get('/l/:id', async (c) => {
    try {
      const link = await links.get(c.req.param('id'))
      c.header('Cache-Control', 'no-store')
      c.header('X-Robots-Tag', 'noindex, nofollow')
      return c.redirect(link.url, 302)
    } catch (error) {
      if (error instanceof AppError && ['NOT_FOUND', 'EXPIRED', 'INVALID_ID'].includes(error.code)) {
        return c.html(gonePage(error.status, error.status === 410 ? 'Short link expired.' : 'Short link not found.'), error.status as 400)
      }
      throw error
    }
  })

  app.notFound((c) => c.html(gonePage(404, 'Nothing here.'), 404))
  return app
}
