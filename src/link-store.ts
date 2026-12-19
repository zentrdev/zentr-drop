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
import { link as publish, mkdir, readFile, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Config } from './config.js'
import { AppError } from './errors.js'
import { isValidId, randomId } from './security.js'
import type { SafetyVerdict } from './url-safety.js'

export interface ShortLink {
  id: string
  url: string
  createdAt: number
  expiresAt: number
  safety: SafetyVerdict[]
}

export class LinkStore {
  private operation: Promise<unknown> = Promise.resolve()
  private async locked<T>(action: () => Promise<T>): Promise<T> {
    const next = this.operation.catch(() => undefined).then(action)
    this.operation = next
    return next
  }
  constructor(
    private readonly config: Config,
    private readonly idFactory: (length: number) => string = randomId,
  ) {}

  async initialize(): Promise<void> {
    await mkdir(this.config.linkStorageDir, { recursive: true, mode: 0o700 })
  }

  private path(id: string): string {
    if (!isValidId(id, this.config.idLength)) throw new AppError('INVALID_ID', 'That short URL is invalid.', 400)
    return join(this.config.linkStorageDir, `${id}.json`)
  }

  private async availableId(): Promise<string> {
    for (let attempt = 0; attempt < 128; attempt += 1) {
      const id = this.idFactory(this.config.idLength)
      if (!isValidId(id, this.config.idLength)) continue
      try {
        await readFile(this.path(id))
      } catch (error: any) {
        if (error?.code === 'ENOENT') return id
        throw error
      }
    }
    throw new AppError('STORAGE_FULL', 'No short-link slots are currently available.', 503)
  }

  async create(url: string, safety: SafetyVerdict[]): Promise<ShortLink> {
    return this.locked(() => this.createUnlocked(url, safety))
  }
  private async createUnlocked(url: string, safety: SafetyVerdict[]): Promise<ShortLink> {
    await this.initialize()
    if (new URL(url).hash) throw new AppError('INVALID_REQUEST', 'URL fragments cannot be stored.', 400)
    const records = await readdir(this.config.linkStorageDir)
    const disk = await statfs(this.config.linkStorageDir)
    if (records.filter(name => name.endsWith('.json')).length >= this.config.maxActiveDrops || Number(disk.bavail) * Number(disk.bsize) - 8192 < this.config.minFreeDiskBytes) throw new AppError('STORAGE_FULL', 'Short-link storage is currently full.', 503)
    const now = Date.now()
    const link: ShortLink = {
      id: await this.availableId(),
      url,
      createdAt: now,
      expiresAt: now + this.config.ttlMs,
      safety,
    }
    const temporary = join(this.config.linkStorageDir, `.tmp-${randomUUID()}`)
    try {
      await writeFile(temporary, JSON.stringify(link), { flag: 'wx', mode: 0o600 })
      await publish(temporary, this.path(link.id)) // Atomic, exclusive publication; never replace an existing redirect.
      await rm(temporary, { force: true })
      return link
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw new AppError('STORAGE_ERROR', 'The short link could not be stored.', 500)
    }
  }

  async get(id: string): Promise<ShortLink> {
    let link: ShortLink
    try {
      link = JSON.parse(await readFile(this.path(id), 'utf8')) as ShortLink
    } catch (error: any) {
      if (error instanceof AppError) throw error
      if (error?.code === 'ENOENT') throw new AppError('NOT_FOUND', 'That short link does not exist.', 404)
      throw new AppError('STORAGE_ERROR', 'That short link could not be read.', 500)
    }
    if (link.id !== id || typeof link.url !== 'string' || !Number.isFinite(link.expiresAt)) {
      throw new AppError('STORAGE_ERROR', 'That short link is unavailable.', 500)
    }
    if (Date.now() >= link.expiresAt) {
      await rm(this.path(id), { force: true }).catch(() => undefined)
      throw new AppError('EXPIRED', 'Short link expired.', 410)
    }
    return link
  }

  async cleanupExpired(now = Date.now()): Promise<number> {
    return this.locked(() => this.cleanupExpiredUnlocked(now))
  }
  private async cleanupExpiredUnlocked(now: number): Promise<number> {
    await this.initialize()
    let deleted = 0
    for (const entry of await readdir(this.config.linkStorageDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const target = join(this.config.linkStorageDir, entry.name)
      if (entry.name.startsWith('.tmp-')) {
        if (now - (await stat(target)).mtimeMs < this.config.ttlMs) continue
        await rm(target, { force: true }).catch(() => undefined)
        deleted += 1
        continue
      }
      if (!entry.name.endsWith('.json')) continue
      try {
        const link = JSON.parse(await readFile(target, 'utf8')) as ShortLink
        if (!Number.isFinite(link.expiresAt) || link.expiresAt <= now) {
          await rm(target, { force: true })
          deleted += 1
        }
      } catch {
        await rm(target, { force: true }).catch(() => undefined)
        deleted += 1
      }
    }
    return deleted
  }
}
