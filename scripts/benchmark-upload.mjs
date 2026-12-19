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
