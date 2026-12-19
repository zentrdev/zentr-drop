import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const source = readFileSync(new URL('../src/frontend/app.js', import.meta.url), 'utf8')
const helper = source.slice(source.indexOf('  const runConcurrent ='), source.indexOf("  $$('[data-copy-link]')"))
const runConcurrent = runInNewContext(`${helper}; runConcurrent`)

test('upload pool crosses chunk boundaries while a slow previous part is active', async () => {
  let release!: () => void
  const slowPart = new Promise<void>(resolve => { release = resolve })
  let active = 0
  let peak = 0
  const completed: number[] = []
  async function* parts() { for (let i = 0; i < 6; i++) yield i }
  await runConcurrent(parts(), 2, async (part: number) => {
    peak = Math.max(peak, ++active)
    if (part === 0) await slowPart
    if (part === 3) { assert.equal(completed.includes(0), false); release() }
    completed.push(part)
    active--
  })
  assert.equal(peak, 2)
  assert.deepEqual(completed.sort(), [0, 1, 2, 3, 4, 5])
})

test('upload pool stops scheduling after failure and closes its producer', async () => {
  let closed = false
  const sent: number[] = []
  async function* parts() { try { for (let i = 0; i < 8; i++) yield i } finally { closed = true } }
  await assert.rejects(runConcurrent(parts(), 1, async (part: number) => {
    sent.push(part)
    throw new Error('upload failed')
  }), /upload failed/)
  assert.deepEqual(sent, [0])
  assert.equal(closed, true)
})
