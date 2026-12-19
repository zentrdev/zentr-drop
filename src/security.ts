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
