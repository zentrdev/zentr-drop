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
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { DropStore } from '../src/store.js'
import { RateLimiter } from '../src/rate-limit.js'
import { LinkStore } from '../src/link-store.js'
import { fetchText } from '../src/url-safety.js'
import { makeKey, encrypt, decrypt, validateManifest, manifestDigest, chunkContext, verifyChunk, splitShortLink } from '../src/frontend/crypto.js'

const encoder = new TextEncoder()
const file = (id = 'a'.repeat(32), startChunk = 0) => ({ id, name: 'private-filename.txt', type: 'text/plain', size: 3, startChunk, chunkCount: 1 })
const info = { originalSize: 6, chunkCount: 2 }
const manifest = () => ({ version: 3, files: [file(), file('b'.repeat(32), 1)] })
async function protocol() {
  const key = await makeKey(), value = manifest(), bytes = encoder.encode(JSON.stringify(value)), digest = await manifestDigest(bytes)
  return { key, value, digest, chunks: await Promise.all(value.files.map((entry, i) => encrypt(key, encoder.encode(i ? 'two' : 'one'), chunkContext(3, digest, entry, 0, 2)))) }
}
async function fixture(t: any, overrides = {}, freeBytes?: () => Promise<number>) {
  const root = await mkdtemp(join(tmpdir(), 'drop-security-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = loadConfig({ storageDir: root, linkStorageDir: join(root, '.links'), minFreeDiskBytes: 0, maxFileSize: 1024, ...overrides })
  const store = new DropStore(config, undefined, freeBytes)
  await store.initialize()
  return { root, config, store, app: createApp(config, store) }
}

test('concurrent encryption consumes distinct monotonic nonces per fresh 256-bit key', async () => {
  const key = await makeKey()
  assert.equal((await crypto.subtle.exportKey('raw', key)).byteLength, 32)
  const payloads = await Promise.all(Array.from({ length: 1000 }, () => encrypt(key, encoder.encode('x'), 'test')))
  assert.equal(new Set(payloads.map(p => Buffer.from(p.slice(0, 12)).toString('hex'))).size, 1000)
  payloads.forEach((p, i) => assert.equal(new DataView(p.buffer).getUint32(8), i))
  const imported = await crypto.subtle.importKey('raw', await crypto.subtle.exportKey('raw', key), 'AES-GCM', false, ['encrypt', 'decrypt'])
  await assert.rejects(encrypt(imported, encoder.encode('x'), 'test'), /uninitialized/)
})

test('corrupted, truncated ciphertext and incorrect keys fail authentication', async () => {
  const { key, chunks, value, digest } = await protocol()
  const context = chunkContext(3, digest, value.files[0], 0, 2)
  assert.equal(new TextDecoder().decode(await decrypt(key, chunks[0], context)), 'one')
  for (const offset of [12, chunks[0].length - 1]) {
    const modified = chunks[0].slice(); modified[offset] ^= 1
    await assert.rejects(decrypt(key, modified, context))
  }
  await assert.rejects(decrypt(key, chunks[0].slice(0, -1), context))
  await assert.rejects(decrypt(await makeKey(), chunks[0], context))
})

test('chunk reordering, duplication, identifier/count/metadata substitution fail', async () => {
  const { key, chunks, value, digest } = await protocol()
  const first = value.files[0], second = value.files[1]
  await assert.rejects(decrypt(key, chunks[1], chunkContext(3, digest, first, 0, 2)))
  await assert.rejects(decrypt(await crypto.subtle.importKey('raw', await crypto.subtle.exportKey('raw', key), 'AES-GCM', false, ['decrypt']), chunks[0], chunkContext(3, digest, second, 0, 2)))
  for (const context of [chunkContext(3, digest, first, 0, 3), chunkContext(3, '0'.repeat(64), first, 0, 2), chunkContext(3, digest, { ...first, size: 2 }, 0, 2)]) await assert.rejects(decrypt(await crypto.subtle.importKey('raw', await crypto.subtle.exportKey('raw', key), 'AES-GCM', false, ['decrypt']), chunks[0], context))
  assert.throws(() => verifyChunk(first, 0, new Uint8Array(2)), /length/)
})

test('receiver rejects deliberately reused nonces across authenticated contexts', async () => {
  const key = await makeKey(), raw = Buffer.from(await crypto.subtle.exportKey('raw', key)), iv = randomBytes(12)
  const seal = (context: string) => {
    const cipher = createCipheriv('aes-256-gcm', raw, iv); cipher.setAAD(Buffer.from(context))
    return Buffer.concat([iv, cipher.update('abc'), cipher.final(), cipher.getAuthTag()])
  }
  await decrypt(key, seal('first'), 'first')
  await assert.rejects(decrypt(key, seal('second'), 'second'), /Reused/)
})

test('legacy v1/v2 ciphertext and manifests stay compatible', async () => {
  const key = await makeKey(), raw = Buffer.from(await crypto.subtle.exportKey('raw', key)), iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', raw, iv)
  cipher.setAAD(Buffer.from('zentr-drop:file:v1:0:1'))
  const payload = Buffer.concat([iv, cipher.update('abc'), cipher.final(), cipher.getAuthTag()])
  assert.equal(new TextDecoder().decode(await decrypt(key, payload, 'zentr-drop:file:v1:0:1')), 'abc')
  for (const value of [{ name: 'old.txt', type: 'text/plain' }, { version: 1, name: 'old.txt', type: 'text/plain' }, { version: 2, files: [file()] }]) assert.equal(validateManifest(value, { originalSize: 3, chunkCount: 1 }).length, 1)
})

test('malformed and incomplete authenticated manifests fail closed', async () => {
  assert.equal(validateManifest(manifest(), info).length, 2)
  const mutations = [
    (m: any) => { m.version = 99 }, (m: any) => { m.files.pop() },
    (m: any) => { m.files.reverse() }, (m: any) => { m.files[1].id = m.files[0].id },
    (m: any) => { m.files[0].size = -1 }, (m: any) => { m.files[0].startChunk = 1 },
    (m: any) => { m.files[0].chunkCount = 2 }, (m: any) => { m.files[0].name = {} },
    (m: any) => { m.files[0].type = {} }, (m: any) => { m.files[0].id = '../escape' },
  ]
  for (const mutate of mutations) { const value = manifest(); mutate(value); assert.throws(() => validateManifest(value, info)) }
})

test('interrupted uploads are not published and expire with temporary chunks', async t => {
  const { store, root, config } = await fixture(t)
  const session = await store.beginEncryptedFile(6, 2, new Uint8Array(29), [3, 3])
  await store.writeEncryptedChunk(session.uploadId, session.uploadToken, 0, new Uint8Array(31))
  await assert.rejects(store.finishEncryptedFile(session.uploadId, session.uploadToken), /incomplete/)
  await assert.rejects(store.getMetadata(session.id), /does not exist/)
  await store.cleanupExpired(Date.now() + config.ttlMs + 1000)
  assert.equal((await readdir(root)).some(n => n.startsWith('.upload-')), false)
})

test('tokens authorize uploads; changed duplicates, bad sizes and indices are rejected', async t => {
  const { store, app } = await fixture(t)
  const session = await store.beginEncryptedFile(3, 1, new Uint8Array(29))
  await assert.rejects(store.writeEncryptedChunk(session.uploadId, 'bad', 0, new Uint8Array(31)), /invalid/)
  await assert.rejects(store.writeEncryptedChunk('../escape', session.uploadToken, 0, new Uint8Array(31)))
  await assert.rejects(store.writeEncryptedChunk(session.uploadId, session.uploadToken, -1, new Uint8Array(31)))
  await assert.rejects(store.writeEncryptedChunk(session.uploadId, session.uploadToken, 0, new Uint8Array(30)))
  await Promise.all([0, 1].map(() => store.writeEncryptedChunk(session.uploadId, session.uploadToken, 0, new Uint8Array(31))))
  await assert.rejects(store.writeEncryptedChunk(session.uploadId, session.uploadToken, 0, new Uint8Array(31).fill(1)), /different data/)
  assert.equal((await app.request(`/api/drop/file/${session.uploadId}/chunk/0e0`, { method: 'PUT', headers: { authorization: `Bearer ${session.uploadToken}` }, body: new Uint8Array(31) })).status, 400)
  const drop = await store.finishEncryptedFile(session.uploadId, session.uploadToken)
  assert.equal((await store.getEncryptedChunk(drop.id, 0)).length, 31)
})

test('pending sessions count against capacity and reserve disk across restarts', async t => {
  const { store, config } = await fixture(t, { maxActiveDrops: 1 })
  await store.beginEncryptedFile(3, 1, new Uint8Array(29))
  await assert.rejects(new DropStore(config).beginEncryptedFile(3, 1, new Uint8Array(29)), /full/)
  const other = await fixture(t, {}, async () => 13000)
  await other.store.beginEncryptedFile(3, 1, new Uint8Array(29))
  await assert.rejects(other.store.beginEncryptedFile(300, 1, new Uint8Array(29)), /unavailable/)
})

test('pending IDs are reserved and concurrent finalization never produces partial blobs', async t => {
  const { config, root } = await fixture(t)
  const ids = ['Same1', 'Same1', 'Next2'], store = new DropStore(config, () => ids.shift() || 'Next2')
  const first = await store.beginEncryptedFile(3, 1, new Uint8Array(29)), second = await store.beginEncryptedFile(3, 1, new Uint8Array(29))
  assert.notEqual(first.id, second.id)
  await store.writeEncryptedChunkPart(first.uploadId, first.uploadToken, 0, 0, 1, new Uint8Array(31))
  const results = await Promise.allSettled([0, 1].map(() => store.finishEncryptedFile(first.uploadId, first.uploadToken)))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal((await readFile(join(root, first.id, 'chunks', '00000000'))).length, 31)
  assert.equal((await readdir(join(root, first.id))).includes('upload.json'), false)
})

test('expired encrypted links and unknown ciphertext requests deny access', async t => {
  const { store, app, root } = await fixture(t)
  const drop = await store.create('text', new Uint8Array(29), { encrypted: true })
  await writeFile(join(root, drop.id, 'metadata.json'), JSON.stringify({ ...drop, expiresAt: 1 }))
  assert.equal((await app.request(`/api/drop/${drop.id}/payload`)).status, 410)
  assert.equal((await app.request(`/t/${drop.id}`)).status, 410)
  assert.equal((await app.request('/api/drop/Nope1/payload')).status, 404)
  // Existing sharing intentionally makes ciphertext public; no key means no plaintext.
})

test('redesigned pages cannot reuse an older cached stylesheet', async t => {
  const { app, store } = await fixture(t)
  // A previously cached release can remain fresh at the browser or CDN.
  const cached = new Map([['/assets/styles-v17.css', '.actions button { display:flex; flex-direction:row; }']])
  const drop = await store.create('text', Buffer.alloc(29), { encrypted: true })
  for (const page of ['/', '/security', `/t/${drop.id}`]) {
    const html = await (await app.request(page)).text()
    const path = html.match(/href="([^\"]+\.css)"/)?.[1]
    assert.ok(path, `${page} needs a stylesheet`)
    const css = cached.get(path) ?? await (await app.request(path)).text()
    assert.match(css, /\.folder-face\s*\{/, 'new markup must never resolve to the old cached CSS')
    const { createHash } = await import('node:crypto')
    const digest = createHash('sha256').update(css).digest('hex').slice(0, 12)
    assert.equal(path, `/assets/styles-${digest}.css`, 'the CSS URL must change whenever its contents change')
  }
})

test('CSP, no-store, crawlable FAQ/schema/sitemap/security contact are present', async t => {
  const { app, store } = await fixture(t)
  const home = await app.request('/'), html = await home.text()
  const policy = home.headers.get('content-security-policy')!
  assert.match(policy, /default-src 'none'/); assert.doesNotMatch(policy, /script-src[^;]*unsafe-inline/)
  assert.match(policy, /sha256-/); assert.match(html, /SoftwareApplication/)
  const about = await app.request('/about')
  assert.equal(about.status, 301)
  assert.equal(about.headers.get('location'), 'https://docs.zentr.dev/projects/drop')
  assert.match(html, /href="https:\/\/docs.zentr.dev\/projects\/drop">Docs &amp; FAQ/)
  assert.equal((await app.request('/security')).status, 200)
  assert.match(await (await app.request('/security')).text(), /support@zentr.dev/)
  assert.match(await (await app.request('/sitemap.xml')).text(), /https:\/\/drop.zentr.dev\/security/)
  assert.doesNotMatch(await (await app.request('/sitemap.xml')).text(), /\/about/)
  assert.match(await (await app.request('/.well-known/security.txt')).text(), /mailto:support@zentr.dev/)
  const drop = await store.create('text', new Uint8Array(29), { encrypted: true })
  for (const path of [`/t/${drop.id}`, `/api/status/${drop.id}`, '/api/auth/session']) {
    const response = await app.request(path)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.match(response.headers.get('x-robots-tag')!, /noindex/)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  }
  assert.deepEqual(splitShortLink('https://drop.zentr.dev/f/abcde#secret'), { url: 'https://drop.zentr.dev/f/abcde', fragment: '#secret' })
})

test('portal uses synthetic symbols, is decorative, and excludes URL shortening', async t => {
  const { app } = await fixture(t)
  const html = await (await app.request('/')).text()
  assert.match(html, /data-upload-portal aria-hidden="true" hidden/)
  assert.equal((html.match(/data-symbols=/g) || []).length, 8)
  const path = html.match(/src="(\/assets\/app-[a-f0-9]{12}\.js)"/)?.[1]
  assert.ok(path)
  const script = await (await app.request(path)).text()
  const digest = (await import('node:crypto')).createHash('sha256').update(script).digest('hex').slice(0, 12)
  assert.equal(path, `/assets/app-${digest}.js`)
  const helper = script.match(/const showProgress = (\(encrypted = true\) => \{[\s\S]*?\n  \})/)?.[1]
  assert.ok(helper)
  const elements: Record<string, { hidden: boolean }> = { '[data-upload-portal]': { hidden: true }, '[data-progress-orbit]': { hidden: false } }
  let view = ''
  const showProgress = new Function('$', 'show', `return ${helper}`)((selector: string) => elements[selector], (name: string) => { view = name })
  showProgress()
  assert.equal(view, 'progress')
  assert.equal(elements['[data-upload-portal]'].hidden, false)
  assert.equal(elements['[data-progress-orbit]'].hidden, true)
  showProgress(false)
  assert.equal(elements['[data-upload-portal]'].hidden, true)
  assert.equal(elements['[data-progress-orbit]'].hidden, false)
  assert.match(script, /showProgress\(false\);[^\n]*Checking URL/)
  assert.match(script, /showProgress\(false\);[^\n]*Shortening drop/)
})

test('rate limiter bounds unknown identity growth and expires buckets', () => {
  const limiter = new RateLimiter(1000, 1)
  for (let i = 0; i < 10000; i++) assert.equal(limiter.take(String(i), 0), true)
  assert.equal(limiter.take('overflow', 0), false)
  assert.equal(limiter.take('0', 0), false)
  assert.equal(limiter.take('overflow', 1001), true)
})

test('short-link storage is exclusive, quota-bound, and never accepts fragments', async t => {
  const { config } = await fixture(t, { maxActiveDrops: 2 })
  const ids = ['Same1', 'Same1', 'Next2'], links = new LinkStore(config, () => ids.shift() || 'Other')
  const results = await Promise.all(['https://example.com/one', 'https://example.com/two'].map(url => links.create(url, [])))
  assert.notEqual(results[0].id, results[1].id)
  assert.equal((await links.get(results[0].id)).url, 'https://example.com/one')
  await assert.rejects(links.create('https://example.com/three', []), /full/)
  await assert.rejects(links.create('https://drop.zentr.dev/f/abcde#secret', []), /fragments/)
})

test('provider feeds are bounded even when content length is absent', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  let canceled = false
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(9 * 1024 * 1024)); controller.enqueue(new Uint8Array(9 * 1024 * 1024)) },
    cancel() { canceled = true },
  }))
  await assert.rejects(fetchText('https://example.com/feed'), /too large/)
  assert.equal(canceled, true)
  globalThis.fetch = async () => new Response('one\ntwo\n')
  assert.equal(await fetchText('https://example.com/feed'), 'one\ntwo\n')
})
