import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { serve } from '@hono/node-server'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { DropStore } from '../src/store.js'

test('CLI encrypts and retrieves text and multiple files without overwriting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'drop-cli-'))
  const config = loadConfig({ storageDir: join(root, 'storage'), minFreeDiskBytes: 0, rateLimitMax: 100 })
  const store = new DropStore(config)
  await store.initialize()
  const server = serve({ fetch: createApp(config, store).fetch, hostname: '127.0.0.1', port: 0 })
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  config.publicOrigin = `http://127.0.0.1:${address.port}`
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [resolve('cli/drop.mjs'), ...args], { env: { ...process.env, DROP_ORIGIN: config.publicOrigin } })
  try {
    const text = 'Hello CLI 🌍'
    const textUrl = (await run('text', text)).stdout.trim()
    assert.equal((await run('get', textUrl)).stdout, text)
    assert.equal(JSON.parse((await run('status', textUrl)).stdout).encrypted, true)
    await assert.rejects(run('get', textUrl.split('#')[0]))
    const first = join(root, 'first.txt'), second = join(root, 'second.bin')
    await writeFile(first, 'first file')
    const bytes = Buffer.from([0, 1, 127, 255]); await writeFile(second, bytes)
    const fileUrl = (await run('upload', first, second)).stdout.trim()
    const target = join(root, 'download')
    await run('get', fileUrl, '-o', target)
    assert.equal(await readFile(join(target, 'first.txt'), 'utf8'), 'first file')
    assert.deepEqual(await readFile(join(target, 'second.bin')), bytes)
    const large = Buffer.alloc(32 * 1024 * 1024 + 17, 0x5a), largePath = join(root, 'cross-chunk.bin')
    await writeFile(largePath, large)
    const largeUrl = (await run('upload', largePath)).stdout.trim()
    await run('get', largeUrl, '-o', target)
    assert.deepEqual(await readFile(join(target, 'cross-chunk.bin')), large)
    await assert.rejects(run('get', fileUrl, '-o', target))
    assert.equal(await readFile(join(target, 'first.txt'), 'utf8'), 'first file')
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
})
