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
import { appendFile, mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import type { Config } from './config.js'
import { AppError } from './errors.js'
import { isValidId, randomId, safeDropPath } from './security.js'

export interface DropMetadata {
  id: string
  type: 'file' | 'text'
  filename?: string
  mimeType?: string
  size: number
  createdAt: number
  expiresAt: number | null
  permanent?: boolean
  ownerSub?: string
  encrypted?: boolean
  chunkCount?: number
  originalSize?: number
}

interface UploadMetadata {
  version: 1
  id: string
  tokenHash: string
  originalSize: number
  chunkCount: number
  chunkSizes?: number[]
  createdAt: number
  expiresAt: number
  permanent?: boolean
  ownerSub?: string
}

interface ExpiredTombstone {
  expiredAt: number
  forgetAt: number
}

export const FILE_CHUNK_SIZE = 32 * 1024 * 1024
export const MAX_ENCRYPTED_CHUNK_SIZE = FILE_CHUNK_SIZE + 64
export const TRANSPORT_PART_SIZE = 4 * 1024 * 1024
export const MAX_ENCRYPTED_CHUNKS = 512
export const MAX_ENCRYPTED_DESCRIPTOR_SIZE = 16384

const uploadIdValid = (id: string) => /^[a-f0-9]{32}$/.test(id)
const chunkName = (index: number) => String(index).padStart(8, '0')
const partName = (index: number) => String(index).padStart(4, '0')
const tokenDigest = (token: string) => createHash('sha256').update(token).digest()
const encryptedChunkSize = (upload: UploadMetadata, index: number) =>
  (upload.chunkSizes?.[index] ?? (index === upload.chunkCount - 1 ? upload.originalSize - index * FILE_CHUNK_SIZE : FILE_CHUNK_SIZE)) + 28

export class DropStore {
  private operations = new Map<string, Promise<unknown>>()
  private async locked<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(key) || Promise.resolve()
    const operation = previous.catch(() => undefined).then(action)
    this.operations.set(key, operation)
    try { return await operation } finally { if (this.operations.get(key) === operation) this.operations.delete(key) }
  }
  constructor(
    public config: Config,
    private idFactory: (length: number) => string = randomId,
    private freeBytes: (path: string) => Promise<number> = async (path) => {
      const stats = await statfs(path)
      return Number(stats.bavail) * Number(stats.bsize)
    },
  ) {}

  async initialize(): Promise<void> {
    await mkdir(this.config.storageDir, { recursive: true, mode: 0o700 })
  }

  private async availableId(): Promise<string> {
    const reserved = new Set<string>()
    for (const entry of await readdir(this.config.storageDir)) {
      if (!/^\.upload-[a-f0-9]{32}$/.test(entry)) continue
      try { reserved.add(JSON.parse(await readFile(join(this.config.storageDir, entry, 'upload.json'), 'utf8')).id) } catch { /* Incomplete sessions do not reserve an ID. */ }
    }
    for (let attempt = 0; attempt < 128; attempt += 1) {
      const id = this.idFactory(this.config.idLength)
      if (!isValidId(id, this.config.idLength)) continue
      if (reserved.has(id)) continue
      try {
        await readFile(join(safeDropPath(this.config.storageDir, id, this.config.idLength), 'metadata.json'))
      } catch (error: any) {
        if (error?.code === 'ENOENT') {
          if (!(await this.hasExpiredTombstone(id))) return id
          continue
        }
        throw error
      }
    }
    throw new AppError('STORAGE_FULL', 'No drop slots are currently available.', 503)
  }

  private tombstonePath(id: string): string {
    if (!isValidId(id, this.config.idLength)) throw new AppError('INVALID_ID', 'That drop URL is invalid.', 400)
    return join(this.config.storageDir, `.expired-${id}`)
  }

  private async hasExpiredTombstone(id: string, now = Date.now()): Promise<boolean> {
    const path = this.tombstonePath(id)
    try {
      const tombstone = JSON.parse(await readFile(path, 'utf8')) as ExpiredTombstone
      if (!Number.isFinite(tombstone.forgetAt) || now >= tombstone.forgetAt) {
        await rm(path, { force: true }).catch(() => undefined)
        return false
      }
      return true
    } catch (error: any) {
      if (error?.code !== 'ENOENT') await rm(path, { force: true }).catch(() => undefined)
      return false
    }
  }

  private async expire(id: string, expiredAt: number, now = Date.now()): Promise<void> {
    const tombstone: ExpiredTombstone = { expiredAt, forgetAt: now + this.config.expiredNoticeMs }
    await writeFile(this.tombstonePath(id), JSON.stringify(tombstone), { mode: 0o600 })
    await this.delete(id)
  }

  private async checkCapacity(payloadSize: number): Promise<void> {
    const entries = await readdir(this.config.storageDir, { withFileTypes: true })
    const active = entries.filter((entry) => entry.isDirectory() && isValidId(entry.name, this.config.idLength)).length
    const pending = entries.filter((entry) => entry.isDirectory() && /^\.upload-[a-f0-9]{32}$/.test(entry.name))
    let reservedBytes = 0
    for (const entry of pending) {
      try {
        const upload = JSON.parse(await readFile(join(this.config.storageDir, entry.name, 'upload.json'), 'utf8')) as UploadMetadata
        // Conservatively reserve both transport parts and assembled ciphertext.
        if (!Number.isSafeInteger(upload.originalSize) || upload.originalSize < 1) throw new Error('Invalid reservation')
        reservedBytes += 2 * (upload.originalSize + upload.chunkCount * 28 + MAX_ENCRYPTED_DESCRIPTOR_SIZE)
      } catch { throw new AppError('STORAGE_LOW', 'Temporary storage is awaiting cleanup.', 503) }
    }
    if (active + pending.length >= this.config.maxActiveDrops || pending.length >= 32) throw new AppError('STORAGE_FULL', 'Temporary storage is currently full.', 503)
    const available = await this.freeBytes(this.config.storageDir)
    if (available - reservedBytes - 2 * payloadSize < this.config.minFreeDiskBytes) {
      throw new AppError('STORAGE_LOW', 'Temporary storage is currently unavailable.', 503)
    }
  }

  async create(type: 'file' | 'text', payload: Uint8Array, details: { filename?: string; mimeType?: string; encrypted?: boolean; permanent?: boolean; ownerSub?: string } = {}): Promise<DropMetadata> {
    return this.locked('allocation', () => this.createUnlocked(type, payload, details))
  }
  private async createUnlocked(type: 'file' | 'text', payload: Uint8Array, details: { filename?: string; mimeType?: string; encrypted?: boolean; permanent?: boolean; ownerSub?: string }): Promise<DropMetadata> {
    await this.checkCapacity(payload.byteLength)
    const id = await this.availableId()
    const now = Date.now()
    const metadata: DropMetadata = {
      id,
      type,
      ...(type === 'file' ? { filename: details.filename, mimeType: details.mimeType || 'application/octet-stream' } : {}),
      size: payload.byteLength,
      createdAt: now,
      expiresAt: details.permanent ? null : now + this.config.ttlMs,
      ...(details.encrypted ? { encrypted: true } : {}),
      ...(details.permanent ? { permanent: true } : {}),
      ...(details.permanent && details.ownerSub ? { ownerSub: details.ownerSub } : {}),
    }
    const tempDir = join(this.config.storageDir, `.tmp-${randomUUID()}`)
    const finalDir = safeDropPath(this.config.storageDir, id, this.config.idLength)
    try {
      await mkdir(tempDir, { recursive: false, mode: 0o700 })
      await writeFile(join(tempDir, 'payload'), payload, { flag: 'wx' })
      await writeFile(join(tempDir, 'metadata.json'), JSON.stringify(metadata), { flag: 'wx' })
      await rename(tempDir, finalDir)
      return metadata
    } catch (error) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      if (error instanceof AppError) throw error
      throw new AppError('STORAGE_ERROR', 'The drop could not be stored.', 500)
    }
  }

  private uploadPath(uploadId: string): string {
    if (!uploadIdValid(uploadId)) throw new AppError('UPLOAD_NOT_FOUND', 'That upload session does not exist.', 404)
    return join(this.config.storageDir, `.upload-${uploadId}`)
  }

  private async readUpload(uploadId: string, token: string): Promise<{ directory: string; upload: UploadMetadata }> {
    const directory = this.uploadPath(uploadId)
    let upload: UploadMetadata
    try {
      upload = JSON.parse(await readFile(join(directory, 'upload.json'), 'utf8')) as UploadMetadata
    } catch (error: any) {
      if (error?.code === 'ENOENT') throw new AppError('UPLOAD_NOT_FOUND', 'That upload session does not exist.', 404)
      throw new AppError('STORAGE_ERROR', 'That upload session could not be read.', 500)
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AppError('UNAUTHORIZED', 'That upload token is invalid.', 401)
    if (!isValidId(upload.id, this.config.idLength) || !Number.isFinite(upload.expiresAt) || !Number.isSafeInteger(upload.originalSize) || upload.originalSize < 1 || upload.originalSize > this.config.maxFileSize || !Number.isSafeInteger(upload.chunkCount) || upload.chunkCount < 1 || upload.chunkCount > MAX_ENCRYPTED_CHUNKS || !/^[a-f0-9]{64}$/.test(upload.tokenHash)) throw new AppError('STORAGE_ERROR', 'Invalid upload metadata.', 500)
    const actual = tokenDigest(token)
    const expected = Buffer.from(upload.tokenHash, 'hex')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new AppError('UNAUTHORIZED', 'That upload token is invalid.', 401)
    if (Date.now() >= upload.expiresAt) {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined)
      throw new AppError('EXPIRED', 'That upload session expired.', 410)
    }
    return { directory, upload }
  }
  async authorizeUpload(uploadId: string, token: string): Promise<void> { await this.readUpload(uploadId, token) }

  private async writeOnce(target: string, payload: Uint8Array): Promise<void> {
    try {
      const existing = await readFile(target)
      if (!existing.equals(Buffer.from(payload))) throw new AppError('INVALID_REQUEST', 'That part was already uploaded with different data.', 409)
      return // Identical network retries are idempotent, never append duplicates.
    } catch (error: any) { if (error?.code !== 'ENOENT') throw error }
    const temporary = `${target}.writing-${randomUUID()}`
    try {
      await writeFile(temporary, payload, { flag: 'wx', mode: 0o600 })
      await rename(temporary, target)
    } catch { throw new AppError('STORAGE_ERROR', 'That chunk could not be stored.', 500) }
    finally { await rm(temporary, { force: true }).catch(() => undefined) }
  }

  async beginEncryptedFile(originalSize: number, chunkCount: number, descriptor: Uint8Array, chunkSizes?: number[], permanent = false, ownerSub?: string): Promise<{ uploadId: string; uploadToken: string; id: string; expiresAt: number }> {
    return this.locked('allocation', () => this.beginEncryptedFileUnlocked(originalSize, chunkCount, descriptor, chunkSizes, permanent, ownerSub))
  }
  private async beginEncryptedFileUnlocked(originalSize: number, chunkCount: number, descriptor: Uint8Array, chunkSizes?: number[], permanent = false, ownerSub?: string): Promise<{ uploadId: string; uploadToken: string; id: string; expiresAt: number }> {
    if (!Number.isSafeInteger(originalSize) || originalSize < 1 || originalSize > this.config.maxFileSize || !Number.isSafeInteger(chunkCount) || chunkCount < 1 || chunkCount > MAX_ENCRYPTED_CHUNKS || descriptor.byteLength < 29 || descriptor.byteLength > MAX_ENCRYPTED_DESCRIPTOR_SIZE || (chunkSizes ? chunkSizes.length !== chunkCount || chunkSizes.some(n => !Number.isSafeInteger(n) || n < 1 || n > FILE_CHUNK_SIZE) || chunkSizes.reduce((a, b) => a + b, 0) !== originalSize : chunkCount !== Math.ceil(originalSize / FILE_CHUNK_SIZE))) throw new AppError('INVALID_REQUEST', 'Invalid upload geometry.', 400)
    await this.checkCapacity(originalSize + chunkCount * 28 + descriptor.byteLength)
    const id = await this.availableId()
    const uploadId = randomBytes(16).toString('hex')
    const uploadToken = randomBytes(32).toString('base64url')
    const now = Date.now()
    const upload: UploadMetadata = {
      version: 1,
      id,
      tokenHash: tokenDigest(uploadToken).toString('hex'),
      originalSize,
      chunkCount,
      ...(chunkSizes ? { chunkSizes } : {}),
      createdAt: now,
      expiresAt: now + this.config.ttlMs,
      ...(permanent ? { permanent: true } : {}),
      ...(permanent && ownerSub ? { ownerSub } : {}),
    }
    const directory = this.uploadPath(uploadId)
    try {
      await mkdir(directory, { mode: 0o700 })
      await mkdir(join(directory, 'chunks'), { mode: 0o700 })
      await writeFile(join(directory, 'descriptor'), descriptor, { flag: 'wx' })
      await writeFile(join(directory, 'upload.json'), JSON.stringify(upload), { flag: 'wx' })
      return { uploadId, uploadToken, id, expiresAt: upload.expiresAt }
    } catch {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined)
      throw new AppError('STORAGE_ERROR', 'The upload could not be started.', 500)
    }
  }

  async writeEncryptedChunk(uploadId: string, token: string, index: number, payload: Uint8Array): Promise<void> {
    return this.locked(uploadId, () => this.writeEncryptedChunkUnlocked(uploadId, token, index, payload))
  }
  private async writeEncryptedChunkUnlocked(uploadId: string, token: string, index: number, payload: Uint8Array): Promise<void> {
    const { directory, upload } = await this.readUpload(uploadId, token)
    if (!Number.isSafeInteger(index) || index < 0 || index >= upload.chunkCount) throw new AppError('INVALID_REQUEST', 'That chunk number is invalid.', 400)
    const expectedSize = encryptedChunkSize(upload, index)
    if (payload.byteLength !== expectedSize || payload.byteLength > MAX_ENCRYPTED_CHUNK_SIZE) throw new AppError('INVALID_REQUEST', 'That encrypted chunk has an invalid size.', 400)
    const target = join(directory, 'chunks', chunkName(index))
    await this.writeOnce(target, payload)
  }

  async writeEncryptedChunkPart(uploadId: string, token: string, index: number, partIndex: number, partCount: number, payload: Uint8Array): Promise<void> {
    return this.locked(uploadId, () => this.writeEncryptedChunkPartUnlocked(uploadId, token, index, partIndex, partCount, payload))
  }
  private async writeEncryptedChunkPartUnlocked(uploadId: string, token: string, index: number, partIndex: number, partCount: number, payload: Uint8Array): Promise<void> {
    const { directory, upload } = await this.readUpload(uploadId, token)
    if (!Number.isSafeInteger(index) || index < 0 || index >= upload.chunkCount) throw new AppError('INVALID_REQUEST', 'That chunk number is invalid.', 400)
    const totalSize = encryptedChunkSize(upload, index)
    const expectedPartCount = Math.ceil(totalSize / TRANSPORT_PART_SIZE)
    if (!Number.isSafeInteger(partIndex) || partIndex < 0 || partIndex >= expectedPartCount || partCount !== expectedPartCount) throw new AppError('INVALID_REQUEST', 'That transport part number is invalid.', 400)
    const expectedSize = partIndex === expectedPartCount - 1 ? totalSize - partIndex * TRANSPORT_PART_SIZE : TRANSPORT_PART_SIZE
    if (payload.byteLength !== expectedSize) throw new AppError('INVALID_REQUEST', 'That transport part has an invalid size.', 400)
    const partDirectory = join(directory, 'parts', chunkName(index))
    const target = join(partDirectory, partName(partIndex))
    await mkdir(partDirectory, { recursive: true })
    await this.writeOnce(target, payload)
  }

  private async assembleChunk(directory: string, upload: UploadMetadata, index: number): Promise<void> {
    const target = join(directory, 'chunks', chunkName(index))
    try {
      const existing = await stat(target)
      if (existing.isFile() && existing.size === encryptedChunkSize(upload, index)) return
    } catch { /* Assemble from transport parts. */ }
    const totalSize = encryptedChunkSize(upload, index)
    const partCount = Math.ceil(totalSize / TRANSPORT_PART_SIZE)
    const temporary = join(directory, 'chunks', `.assembling-${chunkName(index)}`)
    await rm(temporary, { force: true }).catch(() => undefined)
    try {
      for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
        const part = await readFile(join(directory, 'parts', chunkName(index), partName(partIndex)))
        const expectedSize = partIndex === partCount - 1 ? totalSize - partIndex * TRANSPORT_PART_SIZE : TRANSPORT_PART_SIZE
        if (part.byteLength !== expectedSize) throw new Error('invalid part')
        await appendFile(temporary, part)
      }
      const assembled = await stat(temporary)
      if (assembled.size !== totalSize) throw new Error('invalid assembled chunk')
      await rename(temporary, target)
      await rm(join(directory, 'parts', chunkName(index)), { recursive: true, force: true })
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw new AppError('UPLOAD_INCOMPLETE', `Chunk ${index + 1} of ${upload.chunkCount} is incomplete.`, 409)
    }
  }

  async finishEncryptedFile(uploadId: string, token: string): Promise<DropMetadata> {
    return this.locked(uploadId, () => this.finishEncryptedFileUnlocked(uploadId, token))
  }
  private async finishEncryptedFileUnlocked(uploadId: string, token: string): Promise<DropMetadata> {
    const { directory, upload } = await this.readUpload(uploadId, token)
    let encryptedSize = 0
    for (let index = 0; index < upload.chunkCount; index += 1) {
      await this.assembleChunk(directory, upload, index)
      try {
        const info = await stat(join(directory, 'chunks', chunkName(index)))
        if (!info.isFile() || info.size !== encryptedChunkSize(upload, index)) throw new Error('invalid')
        encryptedSize += info.size
      } catch {
        throw new AppError('UPLOAD_INCOMPLETE', `Chunk ${index + 1} of ${upload.chunkCount} is missing.`, 409)
      }
    }
    await rm(join(directory, 'parts'), { recursive: true, force: true }).catch(() => undefined)
    const now = Date.now()
    const metadata: DropMetadata = {
      id: upload.id,
      type: 'file',
      size: encryptedSize,
      originalSize: upload.originalSize,
      chunkCount: upload.chunkCount,
      encrypted: true,
      createdAt: now,
      expiresAt: upload.permanent ? null : now + this.config.ttlMs,
      ...(upload.permanent ? { permanent: true } : {}),
      ...(upload.permanent && upload.ownerSub ? { ownerSub: upload.ownerSub } : {}),
    }
    const finalDir = safeDropPath(this.config.storageDir, upload.id, this.config.idLength)
    try {
      await writeFile(join(directory, 'metadata.json'), JSON.stringify(metadata), { mode: 0o600 })
      await rename(directory, finalDir)
      await rm(join(finalDir, 'upload.json')).catch(() => undefined)
      return metadata
    } catch (error: any) {
      if (error instanceof AppError) throw error
      throw new AppError('STORAGE_ERROR', 'The upload could not be finalized.', 500)
    }
  }

  async getMetadata(id: string, expectedType?: 'file' | 'text'): Promise<DropMetadata> {
    if (!isValidId(id, this.config.idLength)) throw new AppError('INVALID_ID', 'That drop URL is invalid.', 400)
    const directory = safeDropPath(this.config.storageDir, id, this.config.idLength)
    let metadata: DropMetadata
    try {
      metadata = JSON.parse(await readFile(join(directory, 'metadata.json'), 'utf8')) as DropMetadata
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        if (await this.hasExpiredTombstone(id)) throw new AppError('EXPIRED', 'Drop expired.', 410)
        throw new AppError('NOT_FOUND', 'That drop does not exist.', 404)
      }
      throw new AppError('STORAGE_ERROR', 'That drop could not be read.', 500)
    }
    const validLifetime = metadata.permanent === true ? metadata.expiresAt === null : Number.isFinite(metadata.expiresAt)
    if (metadata.id !== id || !['file', 'text'].includes(metadata.type) || !validLifetime) throw new AppError('STORAGE_ERROR', 'That drop is unavailable.', 500)
    if (metadata.expiresAt !== null && Date.now() >= metadata.expiresAt) {
      await this.expire(id, metadata.expiresAt).catch(() => undefined)
      throw new AppError('EXPIRED', 'Drop expired.', 410)
    }
    if (expectedType && metadata.type !== expectedType) throw new AppError('NOT_FOUND', 'That drop does not exist.', 404)
    return metadata
  }

  async get(id: string, expectedType?: 'file' | 'text'): Promise<{ metadata: DropMetadata; payload: Buffer }> {
    const metadata = await this.getMetadata(id, expectedType)
    const directory = safeDropPath(this.config.storageDir, id, this.config.idLength)
    try {
      return { metadata, payload: await readFile(join(directory, 'payload')) }
    } catch {
      throw new AppError('STORAGE_ERROR', 'That drop could not be read.', 500)
    }
  }

  async getEncryptedDescriptor(id: string): Promise<Buffer> {
    const metadata = await this.getMetadata(id, 'file')
    if (!metadata.encrypted) throw new AppError('NOT_FOUND', 'That encrypted drop does not exist.', 404)
    try { return await readFile(join(safeDropPath(this.config.storageDir, id, this.config.idLength), 'descriptor')) }
    catch { throw new AppError('STORAGE_ERROR', 'That file description could not be read.', 500) }
  }

  async getEncryptedChunk(id: string, index: number): Promise<Buffer> {
    const metadata = await this.getMetadata(id, 'file')
    const chunkCount = metadata.chunkCount
    if (!metadata.encrypted || !Number.isSafeInteger(chunkCount) || chunkCount === undefined || !Number.isSafeInteger(index) || index < 0 || index >= chunkCount) {
      throw new AppError('NOT_FOUND', 'That encrypted chunk does not exist.', 404)
    }
    try { return await readFile(join(safeDropPath(this.config.storageDir, id, this.config.idLength), 'chunks', chunkName(index))) }
    catch { throw new AppError('STORAGE_ERROR', 'That encrypted chunk could not be read.', 500) }
  }

  async delete(id: string): Promise<void> {
    const target = safeDropPath(this.config.storageDir, id, this.config.idLength)
    await rm(target, { recursive: true, force: true })
  }

  async cleanupExpired(now = Date.now()): Promise<{ deleted: number; errors: number }> {
    const entries = await readdir(this.config.storageDir, { withFileTypes: true })
    let deleted = 0
    let errors = 0
    for (const entry of entries) {
      if (entry.isFile() && entry.name.startsWith('.expired-')) {
        const id = entry.name.slice('.expired-'.length)
        try {
          if (!isValidId(id, this.config.idLength) || !(await this.hasExpiredTombstone(id, now))) {
            await rm(join(this.config.storageDir, entry.name), { force: true })
            deleted += 1
          }
        } catch { errors += 1 }
        continue
      }
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.tmp-')) {
        if (this.operations.has('allocation') || now - (await stat(join(this.config.storageDir, entry.name))).mtimeMs < this.config.ttlMs) continue
        try { await rm(join(this.config.storageDir, entry.name), { recursive: true, force: true }); deleted += 1 } catch { errors += 1 }
        continue
      }
      if (entry.name.startsWith('.upload-')) {
        if (this.operations.has('allocation') || this.operations.has(entry.name.slice(8))) continue
        try {
          const upload = JSON.parse(await readFile(join(this.config.storageDir, entry.name, 'upload.json'), 'utf8')) as UploadMetadata
          if (!Number.isFinite(upload.expiresAt) || now >= upload.expiresAt) {
            await rm(join(this.config.storageDir, entry.name), { recursive: true, force: true })
            deleted += 1
          }
        } catch {
          try { await rm(join(this.config.storageDir, entry.name), { recursive: true, force: true }); deleted += 1 } catch { errors += 1 }
        }
        continue
      }
      if (!isValidId(entry.name, this.config.idLength)) continue
      try {
        const metadata = JSON.parse(await readFile(join(this.config.storageDir, entry.name, 'metadata.json'), 'utf8')) as DropMetadata
        if (metadata.permanent === true && metadata.expiresAt === null) continue
        if (!Number.isFinite(metadata.expiresAt) || now >= (metadata.expiresAt as number)) {
          if (Number.isFinite(metadata.expiresAt)) await this.expire(entry.name, metadata.expiresAt as number, now)
          else await this.delete(entry.name)
          deleted += 1
        }
      } catch {
        try {
          await this.delete(entry.name)
          deleted += 1
        } catch {
          errors += 1
        }
      }
    }
    return { deleted, errors }
  }
}
