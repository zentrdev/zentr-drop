import { loadBrand } from './branding.js'
import { resolve } from 'node:path'

export interface Config {
  brand?: ReturnType<typeof loadBrand>
  port: number
  host: string
  publicOrigin: string
  storageDir: string
  linkStorageDir: string
  ttlMs: number
  expiredNoticeMs: number
  idLength: number
  maxFileSize: number
  maxTextLength: number
  maxActiveDrops: number
  minFreeDiskBytes: number
  cleanupIntervalMs: number
  rateLimitWindowMs: number
  rateLimitMax: number
  trustCloudflare: boolean
  authSessionSecret: string
  permanentOwnerSub: string
  permanentAllowedSubs: string[]
}

const integer = (name: string, fallback: number, minimum = 1): number => {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${name} must be an integer >= ${minimum}`)
  return value
}

export const loadConfig = (overrides: Partial<Config> = {}): Config => ({
  brand: loadBrand(process.env),
  port: integer('PORT', 8788),
  host: process.env.HOST || '127.0.0.1',
  publicOrigin: (process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:8788').replace(/\/$/, ''),
  storageDir: resolve(process.env.DROP_STORAGE_DIR || './data/drops'),
  linkStorageDir: resolve(process.env.LINK_STORAGE_DIR || './data/links'),
  ttlMs: integer('DROP_TTL_SECONDS', 1800) * 1000,
  expiredNoticeMs: integer('EXPIRED_NOTICE_SECONDS', 7 * 24 * 60 * 60) * 1000,
  idLength: integer('DROP_ID_LENGTH', 5, 3),
  maxFileSize: integer('MAX_FILE_SIZE', 10 * 1024 * 1024 * 1024),
  maxTextLength: integer('MAX_TEXT_LENGTH', 1024 * 1024),
  maxActiveDrops: integer('MAX_ACTIVE_DROPS', 1000),
  minFreeDiskBytes: integer('MIN_FREE_DISK_BYTES', 2 * 1024 * 1024 * 1024, 0),
  cleanupIntervalMs: integer('CLEANUP_INTERVAL_MS', 60_000),
  rateLimitWindowMs: integer('RATE_LIMIT_WINDOW_MS', 60_000),
  rateLimitMax: integer('RATE_LIMIT_MAX', 12),
  trustCloudflare: process.env.TRUST_CLOUDFLARE === 'true',
  authSessionSecret: process.env.AUTH_SESSION_SECRET || 'development-only-session-secret-change-me',
  permanentOwnerSub: process.env.PERMANENT_OWNER_SUB || '',
  permanentAllowedSubs: (process.env.PERMANENT_ALLOWED_SUBS || '').split(',').map(sub => sub.trim()).filter(Boolean),
  ...overrides,
})
