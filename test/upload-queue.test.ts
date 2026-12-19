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
