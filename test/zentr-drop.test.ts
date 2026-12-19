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
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { afterEach } from 'node:test'
import { createApp } from '../src/app.js'
import { AuthService, authCookieNames } from '../src/auth.js'
import { loadConfig, type Config } from '../src/config.js'
import { AppError } from '../src/errors.js'
import { LinkStore } from '../src/link-store.js'
import { escapeHtml, isValidId, randomId, safeDropPath, sanitizeFilename, shouldDisplayInline } from '../src/security.js'
import { DropStore } from '../src/store.js'
import { parsePublicUrl, type SafetyVerdict, type UrlSafetyChecker } from '../src/url-safety.js'

const directories: string[] = []
afterEach(async () => Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))))

const fixture = async (overrides: Partial<Config> = {}, idFactory?: (length: number) => string, freeBytes?: (path: string) => Promise<number>) => {
  const storageDir = await mkdtemp(join(tmpdir(), 'zentr-drop-'))
  directories.push(storageDir)
  const config = loadConfig({
    storageDir,
    linkStorageDir: join(storageDir, '.links'),
    publicOrigin: 'https://drop.zentr.dev',
    ttlMs: 60_000,
    idLength: 5,
    maxFileSize: 1024,
    maxTextLength: 1024,
    maxActiveDrops: 20,
    minFreeDiskBytes: 0,
    rateLimitMax: 100,
    ...overrides,
  })
  const store = new DropStore(config, idFactory, freeBytes)
  const links = new LinkStore(config)
  await store.initialize()
  return { config, store, links, app: createApp(config, store, links) }
}

test('IDs use the configured length and URL-safe alphabet', () => {
  const ids = new Set(Array.from({ length: 200 }, () => randomId(5)))
  assert.equal(ids.size, 200)
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{5}$/)
})

test('ID validation and safe paths reject traversal', async () => {
  const { config } = await fixture()
  for (const id of ['../aa', '..%2f', 'abc/1', 'abc\\1', 'longer']) assert.equal(isValidId(id, 5), false)
  assert.throws(() => safeDropPath(config.storageDir, '../aa', 5))
  assert.equal(safeDropPath(config.storageDir, 'Ab_-9', 5), join(config.storageDir, 'Ab_-9'))
})

test('filename sanitization prevents path and header injection', () => {
  assert.equal(sanitizeFilename('../../evil\r\n";.html'), '_.._evil____.html')
  assert.equal(sanitizeFilename('...'), 'download')
  assert.ok(sanitizeFilename('émoji-📦.txt').includes('📦'))
})

test('HTML escaping preserves text without executing markup', () => {
  assert.equal(escapeHtml('<script>alert("x")</script> & ok'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; ok')
})

test('ID collisions are retried before atomic creation', async () => {
  const ids = ['First', 'First', 'Other']
  const { store } = await fixture({}, () => ids.shift() || 'Later')
  const first = await store.create('text', Buffer.from('one'))
  const second = await store.create('text', Buffer.from('two'))
  assert.equal(first.id, 'First')
  assert.equal(second.id, 'Other')
})

test('text creation stores UTF-8 payload separately from metadata', async () => {
  const { store, config } = await fixture({}, () => 'Txt_1')
  const original = 'hello\n世界 👋'
  const metadata = await store.create('text', Buffer.from(original))
  const stored = await store.get(metadata.id, 'text')
  assert.equal(stored.payload.toString('utf8'), original)
  const rawMetadata = await readFile(join(config.storageDir, metadata.id, 'metadata.json'), 'utf8')
  assert.equal(rawMetadata.includes(original), false)
  assert.equal(metadata.expiresAt - metadata.createdAt, config.ttlMs)
})

test('legacy text drops render submitted HTML as escaped plain text', async () => {
  const { app, store } = await fixture({}, () => 'Html1')
  await store.create('text', Buffer.from('<img src=x onerror=alert(1)>\n🙂'))
  const page = await app.request('/t/Html1')
  const html = await page.text()
  assert.equal(page.status, 200)
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.equal(html.includes('<img src=x'), false)
})

test('legacy file reads preserve bytes, MIME type, and sanitized filename', async () => {
  const { app, store } = await fixture({}, () => 'File1')
  const bytes = new Uint8Array([0, 1, 2, 250, 255])
  await store.create('file', bytes, { filename: 'sample.png', mimeType: 'image/png' })
  const response = await app.request('/f/File1')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/png')
  assert.match(response.headers.get('content-disposition') || '', /^inline;/)
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
})

test('potentially executable uploaded content is forced to download', async () => {
  const { store, app } = await fixture({}, () => 'Html2')
  await store.create('file', Buffer.from('<script>bad()</script>'), { filename: 'page.html', mimeType: 'text/html' })
  const response = await app.request('/f/Html2')
  assert.match(response.headers.get('content-disposition') || '', /^attachment;/)
  assert.equal(shouldDisplayInline('image/svg+xml'), false)
  assert.equal(shouldDisplayInline('application/pdf'), true)
})

test('expired drops keep returning a dedicated 410 page after content deletion', async () => {
  const { store, app, config } = await fixture({ ttlMs: 1 }, () => 'Gone1')
  await store.create('text', Buffer.from('secret'))
  await new Promise((resolve) => setTimeout(resolve, 4))
  const response = await app.request('/t/Gone1')
  assert.equal(response.status, 410)
  const html = await response.text()
  assert.equal(html.includes('secret'), false)
  assert.ok(html.includes('Drop expired.'))
  assert.equal((await readdir(config.storageDir)).includes('Gone1'), false)
  const revisited = await app.request('/t/Gone1')
  assert.equal(revisited.status, 410)
  assert.ok((await revisited.text()).includes('Drop expired.'))
})

test('cleanup removes expired drops and partial temporary directories', async () => {
  const { store, config } = await fixture({}, () => 'Old_1')
  const metadata = await store.create('text', Buffer.from('old'))
  await writeFile(join(config.storageDir, metadata.id, 'metadata.json'), JSON.stringify({ ...metadata, expiresAt: 1 }))
  await mkdir(join(config.storageDir, '.tmp-orphan'))
  await writeFile(join(config.storageDir, '.tmp-orphan', 'payload'), 'partial')
  const result = await store.cleanupExpired(Date.now() + config.ttlMs + 1000)
  assert.equal(result.deleted, 2)
  assert.equal((await readdir(config.storageDir)).includes(metadata.id), false)
})

test('permanent drops have no expiry and cleanup leaves them intact', async () => {
  const { store } = await fixture({}, () => 'Perm1')
  const metadata = await store.create('text', Buffer.from('kept'), { encrypted: true, permanent: true })
  assert.equal(metadata.expiresAt, null)
  assert.equal(metadata.permanent, true)
  assert.deepEqual(await store.cleanupExpired(Number.MAX_SAFE_INTEGER), { deleted: 0, errors: 0 })
  assert.equal((await store.get('Perm1')).payload.toString(), 'kept')
})

test('permanent creation is API-gated to the configured stable account ID', async () => {
  const { app, config } = await fixture({ permanentOwnerSub: 'owner-123' })
  const auth = new AuthService(config)
  const payload = Buffer.alloc(29)
  const create = (cookie?: string) => app.request('/api/drop/text/encrypted', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-zentr-permanent': '1', ...(cookie ? { cookie } : {}) },
    body: payload,
  })
  assert.equal((await create()).status, 403)
  assert.equal((await create(`${authCookieNames.session}=${auth.createSessionToken('someone-else')}`)).status, 403)
  const ownerCookie = `${authCookieNames.session}=${auth.createSessionToken('owner-123')}`
  const response = await create(ownerCookie)
  assert.equal(response.status, 201)
  const drop = await response.json() as any
  assert.equal(drop.permanent, true)
  assert.equal(drop.expiresAt, null)
  assert.deepEqual(await (await app.request('/api/auth/session', { headers: { cookie: ownerCookie } })).json(), {
    authenticated: true, permanentAllowed: true, user: { sub: 'owner-123' },
  })
})

test('permanent file upload initialization is also owner-gated', async () => {
  const { app, config } = await fixture({ permanentOwnerSub: 'owner-123' })
  const body = JSON.stringify({ size: 1, chunkCount: 1, chunkSizes: [1], descriptor: Buffer.alloc(40).toString('base64url'), permanent: true })
  assert.equal((await app.request('/api/drop/file/init', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 403)
  const auth = new AuthService(config)
  const cookie = `${authCookieNames.session}=${auth.createSessionToken('owner-123')}`
  assert.equal((await app.request('/api/drop/file/init', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body })).status, 201)
})

test('allowlisted stable accounts create permanent drops but can only delete their own', async () => {
  const { app, store, config } = await fixture({ permanentOwnerSub: 'owner-123', permanentAllowedSubs: ['guest-456'] })
  const auth = new AuthService(config)
  const cookie = `${authCookieNames.session}=${auth.createSessionToken('guest-456')}`
  const headers = { cookie, 'content-type': 'application/octet-stream', 'x-zentr-permanent': '1' }
  assert.equal((await (await app.request('/api/auth/session', { headers })).json() as any).permanentAllowed, true)
  const created = await app.request('/api/drop/text/encrypted', { method: 'POST', headers, body: Buffer.alloc(29) })
  assert.equal(created.status, 201)
  const { id } = await created.json() as any
  assert.equal((await store.getMetadata(id)).ownerSub, 'guest-456')
  const status = await (await app.request(`/api/status/${id}`, { headers })).json() as any
  assert.equal(status.canDelete, true)
  assert.equal('ownerSub' in status, false)
  assert.equal((await (await app.request(`/api/status/${id}`)).json() as any).canDelete, false)
  const legacy = await store.create('text', Buffer.alloc(29), { encrypted: true, permanent: true })
  assert.equal((await app.request(`/api/drop/${legacy.id}`, { method: 'DELETE', headers })).status, 403)
  const foreign = await store.create('text', Buffer.alloc(29), { encrypted: true, permanent: true, ownerSub: 'owner-123' })
  assert.equal((await app.request(`/api/drop/${foreign.id}`, { method: 'DELETE', headers })).status, 403)
  assert.equal((await app.request(`/api/drop/${id}`, { method: 'DELETE', headers })).status, 200)
  assert.equal(auth.canCreatePermanent(auth.readSession(auth.createSessionToken('other'))), false)
  assert.equal(auth.canCreatePermanent(null), false)
})

test('permanent file ownership survives chunk assembly and cannot be supplied by the client', async () => {
  const { app, store, config } = await fixture({ permanentAllowedSubs: ['guest-456'] })
  const auth = new AuthService(config)
  const cookie = `${authCookieNames.session}=${auth.createSessionToken('guest-456')}`
  const body = JSON.stringify({ size: 1, chunkCount: 1, chunkSizes: [1], descriptor: Buffer.alloc(40).toString('base64url'), permanent: true, ownerSub: 'spoofed' })
  const response = await app.request('/api/drop/file/init', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body })
  assert.equal(response.status, 201)
  const upload = await response.json() as any
  await store.writeEncryptedChunk(upload.uploadId, upload.uploadToken, 0, Buffer.alloc(29))
  const result = await store.finishEncryptedFile(upload.uploadId, upload.uploadToken)
  assert.equal(result.ownerSub, 'guest-456')
  assert.equal(result.expiresAt, null)
})

test('only the configured owner can delete permanent drops', async () => {
  const ids = ['Perm2', 'Temp2']
  const { app, store, config } = await fixture({ permanentOwnerSub: 'owner-123' }, () => ids.shift() || 'Later')
  await store.create('text', Buffer.alloc(29), { encrypted: true, permanent: true })
  await store.create('text', Buffer.alloc(29), { encrypted: true })
  assert.equal((await app.request('/api/drop/Perm2', { method: 'DELETE' })).status, 403)
  const auth = new AuthService(config)
  const otherCookie = `${authCookieNames.session}=${auth.createSessionToken('someone-else')}`
  assert.equal((await app.request('/api/drop/Perm2', { method: 'DELETE', headers: { cookie: otherCookie } })).status, 403)
  const ownerCookie = `${authCookieNames.session}=${auth.createSessionToken('owner-123')}`
  assert.equal((await app.request('/api/drop/Temp2', { method: 'DELETE', headers: { cookie: ownerCookie } })).status, 400)
  assert.equal((await store.getMetadata('Temp2')).id, 'Temp2')
  assert.equal((await app.request('/api/drop/Perm2', { method: 'DELETE', headers: { cookie: ownerCookie } })).status, 200)
  await assert.rejects(store.getMetadata('Perm2'), (error: AppError) => error.code === 'NOT_FOUND')
})

test('active drops persist across store instances and startup cleanup removes expired ones', async () => {
  const { store, config } = await fixture({}, () => 'Keep1')
  await store.create('text', Buffer.from('persistent'))
  const restarted = new DropStore(config)
  await restarted.initialize()
  assert.equal((await restarted.get('Keep1')).payload.toString(), 'persistent')
  const raw = JSON.parse(await readFile(join(config.storageDir, 'Keep1', 'metadata.json'), 'utf8'))
  await writeFile(join(config.storageDir, 'Keep1', 'metadata.json'), JSON.stringify({ ...raw, expiresAt: 1 }))
  await restarted.cleanupExpired()
  await assert.rejects(restarted.get('Keep1'), (error: AppError) => error.code === 'EXPIRED')
})

test('oversized encrypted text and chunked files are rejected without truncation', async () => {
  const { app } = await fixture({ maxTextLength: 4, maxFileSize: 4 })
  const text = await app.request('/api/drop/text/encrypted', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.alloc(33) })
  assert.equal(text.status, 413)
  assert.equal(((await text.json()) as any).error.code, 'TEXT_TOO_LARGE')
  const file = await app.request('/api/drop/file/init', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ size: 5, chunkCount: 1, descriptor: Buffer.alloc(40).toString('base64url') }) })
  assert.equal(file.status, 413)
  assert.equal(((await file.json()) as any).error.code, 'FILE_TOO_LARGE')
})

test('disk reserve and active-drop limits reject new drops', async () => {
  const low = await fixture({ minFreeDiskBytes: 100 }, undefined, async () => 50)
  await assert.rejects(low.store.create('text', Buffer.from('x')), (error: AppError) => error.code === 'STORAGE_LOW')
  const full = await fixture({ maxActiveDrops: 1 }, () => 'Full1')
  await full.store.create('text', Buffer.from('one'))
  await assert.rejects(full.store.create('text', Buffer.from('two')), (error: AppError) => error.code === 'STORAGE_FULL')
})

test('corrupted metadata fails closed without exposing payload', async () => {
  const { store, app, config } = await fixture({}, () => 'Bad_1')
  await store.create('text', Buffer.from('do not expose'))
  await writeFile(join(config.storageDir, 'Bad_1', 'metadata.json'), '{broken')
  const response = await app.request('/t/Bad_1')
  assert.equal(response.status, 500)
  assert.equal((await response.text()).includes('do not expose'), false)
})

test('rate limiting applies to creation routes', async () => {
  const { app } = await fixture({ rateLimitMax: 1, rateLimitWindowMs: 60_000 }, () => 'Rate1')
  const request = () => app.request('/api/drop/text/encrypted', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.alloc(29) })
  assert.equal((await request()).status, 201)
  const limited = await request()
  assert.equal(limited.status, 429)
  assert.equal(((await limited.json()) as any).error.code, 'RATE_LIMITED')
})

test('legacy plaintext creation endpoints fail closed and require a refreshed client', async () => {
  const { app } = await fixture()
  assert.equal((await app.request('/api/drop/text', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'plaintext' }) })).status, 426)
  const form = new FormData(); form.append('file', new File(['plaintext'], 'old.txt'))
  assert.equal((await app.request('/api/drop/file', { method: 'POST', body: form })).status, 426)
})

test('health and status endpoints expose only expected public data', async () => {
  const { app, store } = await fixture({}, () => 'Stat1')
  assert.deepEqual(await (await app.request('/health')).json(), { status: 'ok' })
  const home = await (await app.request('/')).text()
  assert.match(home, /\/assets\/app-[a-f0-9]{12}\.js/)
  assert.ok(home.includes('data-permanent-option hidden'))
  assert.ok(home.includes('end-to-end encrypted'))
  assert.ok(home.includes('multiple hidden data-file-input'))
  assert.ok(home.includes('Upload files'))
  assert.ok(home.includes('data-shorten-drop'))
  assert.equal(home.includes('Phishing.Database'), false)
  assert.equal(home.includes('not end-to-end encrypted'), false)
  assert.equal(home.includes('Make a five-character link'), false)
  const browserScript = await (await app.request('/assets/app-v17.js')).text()
  assert.ok(browserScript.includes("state.permanentAllowed === true"))
  assert.ok(browserScript.includes("method: 'DELETE'"))
  assert.ok(browserScript.includes('Uploading ${chunk.file.name}'))
  assert.equal(browserScript.includes('Uploading encrypted file'), false)
  assert.equal(browserScript.includes('Uploading file chunk'), false)
  assert.ok(browserScript.includes('Encrypting ${chunk.file.name}…'))
  assert.equal(browserScript.includes('Secure chunk'), false)
  assert.equal(browserScript.includes('not flagged'), false)
  assert.ok(browserScript.includes('request.upload.onprogress'))
  assert.ok(browserScript.includes('UPLOAD_CONCURRENCY = 4'))
  assert.ok(browserScript.includes('runConcurrent('))
  assert.ok(browserScript.includes('activePartBytes.values()'))
  assert.ok(browserScript.includes('nextEncrypted = encryptChunk'))
  assert.ok(browserScript.includes('/iPad|iPhone|iPod/'))
  assert.ok(browserScript.includes('navigator.share(shareData)'))
  assert.ok(browserScript.includes('files.length > MAX_FILES_PER_DROP'))
  assert.ok(browserScript.includes('version: 3, files: describedFiles'))
  assert.ok(browserScript.includes('chunkSizes'))
  await store.create('text', Buffer.from('private text'))
  const status = await (await app.request('/api/status/Stat1')).json() as any
  assert.equal(status.id, 'Stat1')
  assert.equal(JSON.stringify(status).includes('private text'), false)
  assert.equal((await app.request('/api/status/../../etc')).status, 404)
})

test('atomic creation leaves only complete final drop directories', async () => {
  const { store, config } = await fixture({}, () => 'Atom1')
  await store.create('file', Buffer.from('complete'), { filename: 'a.bin' })
  const entries = await readdir(config.storageDir)
  assert.deepEqual(entries, ['Atom1'])
  assert.equal((await readdir(join(config.storageDir, 'Atom1'))).sort().join(','), 'metadata.json,payload')
})

test('encrypted text API stores and serves only opaque ciphertext', async () => {
  const { app, config } = await fixture({}, () => 'Crypt')
  const ciphertext = Buffer.concat([Buffer.alloc(12, 7), Buffer.from('opaque-secret'), Buffer.alloc(16, 9)])
  const created = await app.request('/api/drop/text/encrypted', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: ciphertext })
  assert.equal(created.status, 201)
  const result = await created.json() as any
  assert.equal(result.url, 'https://drop.zentr.dev/t/Crypt')
  assert.equal(result.url.includes('#'), false)
  const metadataRaw = await readFile(join(config.storageDir, 'Crypt', 'metadata.json'), 'utf8')
  assert.equal(metadataRaw.includes('opaque-secret'), false)
  assert.equal(JSON.parse(metadataRaw).encrypted, true)
  const page = await app.request('/t/Crypt')
  assert.equal(page.status, 200)
  assert.equal((await page.text()).includes('opaque-secret'), false)
  const payload = await app.request('/api/drop/Crypt/payload')
  assert.deepEqual(Buffer.from(await payload.arrayBuffer()), ciphertext)
})

test('encrypted file upload requires its secret token and every exact-size chunk', async () => {
  const { app, config } = await fixture({ maxFileSize: 1024 }, () => 'Chunk')
  const descriptor = Buffer.alloc(40, 3)
  const initialized = await app.request('/api/drop/file/init', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ size: 5, chunkCount: 1, descriptor: descriptor.toString('base64url') }),
  })
  assert.equal(initialized.status, 201)
  const session = await initialized.json() as any
  const missing = await app.request(`/api/drop/file/${session.uploadId}/complete`, { method: 'POST', headers: { authorization: `Bearer ${session.uploadToken}` } })
  assert.equal(missing.status, 409)
  assert.equal(((await missing.json()) as any).error.code, 'UPLOAD_INCOMPLETE')
  const chunk = Buffer.alloc(5 + 28, 4)
  const unauthorized = await app.request(`/api/drop/file/${session.uploadId}/chunk/0`, { method: 'PUT', body: chunk })
  assert.equal(unauthorized.status, 401)
  const wrongSize = await app.request(`/api/drop/file/${session.uploadId}/chunk/0`, { method: 'PUT', headers: { authorization: `Bearer ${session.uploadToken}` }, body: Buffer.alloc(32) })
  assert.equal(wrongSize.status, 400)
  const uploaded = await app.request(`/api/drop/file/${session.uploadId}/chunk/0/part/0`, { method: 'PUT', headers: { authorization: `Bearer ${session.uploadToken}`, 'x-zentr-part-count': '1' }, body: chunk })
  assert.equal(uploaded.status, 200)
  const completed = await app.request(`/api/drop/file/${session.uploadId}/complete`, { method: 'POST', headers: { authorization: `Bearer ${session.uploadToken}` } })
  assert.equal(completed.status, 201)
  const result = await completed.json() as any
  assert.equal(result.url, 'https://drop.zentr.dev/f/Chunk')
  const metadataRaw = await readFile(join(config.storageDir, 'Chunk', 'metadata.json'), 'utf8')
  assert.equal(metadataRaw.includes(session.uploadToken), false)
  assert.equal(JSON.parse(metadataRaw).originalSize, 5)
  assert.deepEqual(await readFile(join(config.storageDir, 'Chunk', 'descriptor')), descriptor)
  assert.deepEqual(Buffer.from(await (await app.request('/api/drop/Chunk/chunk/0')).arrayBuffer()), chunk)
  const page = await app.request('/f/Chunk')
  assert.equal(page.headers.get('content-type')?.startsWith('text/html'), true)
  const pageHtml = await page.text()
  assert.ok(pageHtml.includes('data-file-list hidden'))
})

test('encrypted multi-file uploads accept per-file chunk boundaries', async () => {
  const { app, config } = await fixture({ maxFileSize: 1024 }, () => 'Multi')
  const descriptor = Buffer.alloc(40, 8)
  const initialized = await app.request('/api/drop/file/init', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ size: 6, chunkCount: 2, chunkSizes: [2, 4], descriptor: descriptor.toString('base64url') }),
  })
  assert.equal(initialized.status, 201)
  const session = await initialized.json() as any
  for (const [index, size] of [2, 4].entries()) {
    const response = await app.request(`/api/drop/file/${session.uploadId}/chunk/${index}`, {
      method: 'PUT', headers: { authorization: `Bearer ${session.uploadToken}` }, body: Buffer.alloc(size + 28, index + 1),
    })
    assert.equal(response.status, 200)
  }
  const completed = await app.request(`/api/drop/file/${session.uploadId}/complete`, { method: 'POST', headers: { authorization: `Bearer ${session.uploadToken}` } })
  assert.equal(completed.status, 201)
  const metadata = JSON.parse(await readFile(join(config.storageDir, 'Multi', 'metadata.json'), 'utf8'))
  assert.equal(metadata.originalSize, 6)
  assert.equal(metadata.chunkCount, 2)
  assert.equal((await readFile(join(config.storageDir, 'Multi', 'chunks', '00000000'))).byteLength, 30)
  assert.equal((await readFile(join(config.storageDir, 'Multi', 'chunks', '00000001'))).byteLength, 32)
})

test('chunk upload initialization enforces the configured file limit and 32 MiB geometry', async () => {
  const { app } = await fixture({ maxFileSize: 40 * 1024 * 1024 })
  const descriptor = Buffer.alloc(40, 1).toString('base64url')
  const wrongCount = await app.request('/api/drop/file/init', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ size: 33 * 1024 * 1024, chunkCount: 1, descriptor }) })
  assert.equal(wrongCount.status, 400)
  const tooLarge = await app.request('/api/drop/file/init', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ size: 41 * 1024 * 1024, chunkCount: 2, descriptor }) })
  assert.equal(tooLarge.status, 413)
  const mismatchedParts = await app.request('/api/drop/file/init', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ size: 6, chunkCount: 2, chunkSizes: [2, 3], descriptor }) })
  assert.equal(mismatchedParts.status, 400)
})

test('URL parser accepts public web URLs and rejects unsafe local or recursive targets', () => {
  assert.equal(parsePublicUrl('https://new-dev.example/path?q=1').href, 'https://new-dev.example/path?q=1')
  for (const value of ['ftp://example.com/file', 'http://localhost:8080', 'http://192.168.1.2/admin', 'https://user:pass@example.com', 'https://drop.zentr.dev/l/Ab123']) {
    assert.throws(() => parsePublicUrl(value), (error: AppError) => error.code === 'INVALID_REQUEST')
  }
})

test('unknown safety verdicts are allowed and produce a five-character redirect', async () => {
  const { config, store, links } = await fixture()
  const safety: SafetyVerdict[] = [
    { provider: 'Phishing.Database', status: 'unknown' },
    { provider: 'OpenPhish', status: 'unknown' },
    { provider: 'CERT Polska', status: 'unknown' },
    { provider: 'MetaMask', status: 'unknown' },
  ]
  const checker: UrlSafetyChecker = { check: async () => safety }
  const app = createApp(config, store, links, checker)
  const response = await app.request('/api/link', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://brand-new.example/hello' }),
  })
  assert.equal(response.status, 201)
  const created = await response.json() as any
  assert.match(created.url, /^https:\/\/drop\.zentr\.dev\/l\/[A-Za-z0-9_-]{5}$/)
  assert.deepEqual(created.safety, safety)
  const redirect = await app.request(new URL(created.url).pathname)
  assert.equal(redirect.status, 302)
  assert.equal(redirect.headers.get('location'), 'https://brand-new.example/hello')
  const stored = await readFile(join(config.linkStorageDir, `${created.id}.json`), 'utf8')
  assert.ok(stored.includes('https://brand-new.example/hello'))
})

test('shortening rejects fragments and stores only the key-free destination', async () => {
  const { config, store, links } = await fixture()
  const safety: SafetyVerdict[] = [
    { provider: 'Phishing.Database', status: 'unknown' },
    { provider: 'OpenPhish', status: 'unknown' },
    { provider: 'CERT Polska', status: 'unknown' },
    { provider: 'MetaMask', status: 'unknown' },
  ]
  const app = createApp(config, store, links, { check: async () => safety })
  const destination = 'https://drop.zentr.dev/f/Ab123#private-decryption-key'
  const response = await app.request('/api/link', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: destination }),
  })
  assert.equal(response.status, 400)
  const safeResponse = await app.request('/api/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: destination.split('#')[0] }) })
  assert.equal(safeResponse.status, 201)
  const created = await safeResponse.json() as any
  const redirect = await app.request(new URL(created.url).pathname)
  assert.equal(redirect.headers.get('location'), destination.split('#')[0])
})

test('a single unsafe provider blocks short-link creation', async () => {
  const { config, store, links } = await fixture()
  const checker: UrlSafetyChecker = { check: async () => [
    { provider: 'Phishing.Database', status: 'unknown' },
    { provider: 'OpenPhish', status: 'unsafe' },
    { provider: 'CERT Polska', status: 'unknown' },
    { provider: 'MetaMask', status: 'unknown' },
  ] }
  const app = createApp(config, store, links, checker)
  const response = await app.request('/api/link', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://malicious.example/' }),
  })
  assert.equal(response.status, 422)
  assert.equal(((await response.json()) as any).error.code, 'UNSAFE_URL')
})

test('provider outages block creation instead of silently skipping a check', async () => {
  const { config, store, links } = await fixture()
  const checker: UrlSafetyChecker = { check: async () => { throw new AppError('SAFETY_UNAVAILABLE', 'Scanner unavailable.', 503) } }
  const app = createApp(config, store, links, checker)
  const response = await app.request('/api/link', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com/' }),
  })
  assert.equal(response.status, 503)
  assert.equal(((await response.json()) as any).error.code, 'SAFETY_UNAVAILABLE')
})
