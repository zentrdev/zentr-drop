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
