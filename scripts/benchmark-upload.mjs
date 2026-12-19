import { randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'

const origin = process.argv[2]
const mode = process.argv[3] || 'barrier'
if (!origin || !['barrier', 'queue'].includes(mode)) throw new Error('Usage: node scripts/benchmark-upload.mjs ORIGIN barrier|queue')
const chunkSize = 32 * 1024 * 1024
const partSize = 4 * 1024 * 1024
const payload = randomBytes(chunkSize + 28)
const request = async (path, options) => {
  const response = await fetch(origin + path, { ...options, signal: AbortSignal.timeout(300000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`)
  return response.json()
}
const start = performance.now()
const session = await request('/api/drop/file/init', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ size: chunkSize * 2, chunkCount: 2, descriptor: randomBytes(40).toString('base64url') }) })
// Incomplete benchmark sessions expire automatically; never publish a fake file drop.
const partCount = Math.ceil(payload.length / partSize)
const send = async ({ chunk, part }) => request(`/api/drop/file/${session.uploadId}/chunk/${chunk}/part/${part}`, { method: 'PUT', headers: { authorization: `Bearer ${session.uploadToken}`, 'x-zentr-part-count': String(partCount), 'content-type': 'application/octet-stream' }, body: payload.subarray(part * partSize, Math.min(payload.length, (part + 1) * partSize)) })
const pool = async tasks => {
  let cursor = 0
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (cursor < tasks.length) await send(tasks[cursor++])
  }))
}
const startedUpload = performance.now()
const tasks = Array.from({ length: 2 }, (_, chunk) => Array.from({ length: partCount }, (_, part) => ({ chunk, part })))
if (mode === 'barrier') { for (const group of tasks) await pool(group) }
else await pool(tasks.flat())
const seconds = (performance.now() - startedUpload) / 1000
console.log(JSON.stringify({ origin, mode, mib: 64, seconds: +seconds.toFixed(3), mibPerSecond: +(64 / seconds).toFixed(2), totalSeconds: +((performance.now() - start) / 1000).toFixed(3) }))
