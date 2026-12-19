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
import { serve } from '@hono/node-server'
import type { Server } from 'node:http'
import { loadConfig } from './config.js'
import { createApp } from './app.js'
import { LinkStore } from './link-store.js'
import { DropStore } from './store.js'

const config = loadConfig()
const store = new DropStore(config)
const links = new LinkStore(config)
await store.initialize()
await links.initialize()
const startup = await store.cleanupExpired()
const startupLinks = await links.cleanupExpired()
console.log(JSON.stringify({ event: 'startup_cleanup', ...startup, linksDeleted: startupLinks }))

const app = createApp(config, store, links)
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(JSON.stringify({ event: 'listening', host: config.host, port: info.port }))
})
;(server as Server).requestTimeout = 300000
;(server as Server).headersTimeout = 30000
server.setTimeout(60000)

const timer = setInterval(async () => {
  try {
    const result = await store.cleanupExpired()
    const linksDeleted = await links.cleanupExpired()
    if (result.deleted || result.errors || linksDeleted) console.log(JSON.stringify({ event: 'cleanup', ...result, linksDeleted }))
  } catch (error) {
    console.error(JSON.stringify({ event: 'cleanup_error' }))
  }
}, config.cleanupIntervalMs)
timer.unref()

const shutdown = () => {
  clearInterval(timer)
  server.close(() => process.exit(0))
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
