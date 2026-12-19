import { randomInt } from 'node:crypto'
import { resolve, sep } from 'node:path'

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export const randomId = (length: number): string =>
  Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')

export const isValidId = (id: string, length: number): boolean =>
  new RegExp(`^[A-Za-z0-9_-]{${length}}$`).test(id)

export const safeDropPath = (storageDir: string, id: string, length: number): string => {
  if (!isValidId(id, length)) throw new Error('Invalid drop ID')
  const root = resolve(storageDir)
  const target = resolve(root, id)
  if (!target.startsWith(`${root}${sep}`)) throw new Error('Unsafe drop path')
  return target
}

export const sanitizeFilename = (input: string): string => {
  const cleaned = input
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f/\\:]/g, '_')
    .replace(/[\r\n";]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 180)
  return cleaned || 'download'
}

export const escapeHtml = (input: string): string => input.replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!)

export const shouldDisplayInline = (mime: string): boolean =>
  /^(image\/(?!svg\+xml)|audio\/|video\/|text\/plain$|application\/pdf$)/i.test(mime)
