import { makeKey, encrypt, decrypt, manifestDigest, validateManifest, chunkContext, verifyChunk, splitShortLink } from './crypto.js'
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
(() => {
  const $ = (selector, root = document) => root.querySelector(selector)
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const CHUNK_SIZE = 32 * 1024 * 1024
  const TRANSPORT_SIZE = 4 * 1024 * 1024
  const MAX_FILES_PER_DROP = 20
  const UPLOAD_CONCURRENCY = 4
  const toast = (message) => { const el = $('[data-toast]'); if (!el) return; el.textContent = message; el.classList.add('show'); setTimeout(() => el.classList.remove('show'), 1800) }
  const copy = async (value) => { try { await navigator.clipboard.writeText(value); toast('Copied to clipboard') } catch { toast('Copy failed') } }
  const bytesToBase64 = (bytes) => {
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  }
  const base64ToBytes = (value) => {
    const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4)
    const binary = atob(padded)
    return Uint8Array.from(binary, (character) => character.charCodeAt(0))
  }
  const exportKey = async (key) => bytesToBase64(new Uint8Array(await crypto.subtle.exportKey('raw', key)))
  const importKey = (encoded) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) throw new Error('Invalid key')
    return crypto.subtle.importKey('raw', base64ToBytes(encoded), { name: 'AES-GCM' }, false, ['decrypt'])
  }
  const responseError = async (response) => { try { return (await response.json()).error?.message || 'Something went wrong.' } catch { return 'Something went wrong. Please try again.' } }
  const fetchJson = async (url, options) => {
    const response = await fetch(url, { cache: 'no-store', referrerPolicy: 'no-referrer', ...options })
    if (!response.ok) throw new Error(await responseError(response))
    return response.json()
  }
  const uploadPart = (url, headers, body, onProgress) => new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', url)
    request.timeout = 300000
    request.ontimeout = () => { const error = new Error('Upload timed out'); error.retryable = true; reject(error) }
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.upload.onprogress = (event) => onProgress(event.loaded)
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) return resolve()
      let message = 'Upload failed'
      try { message = JSON.parse(request.responseText).error?.message || message } catch { /* Keep the fallback. */ }
      const error = new Error(message)
      error.retryable = request.status === 429 || request.status >= 500
      reject(error)
    }
    request.onerror = () => { const error = new Error('Upload failed'); error.retryable = true; reject(error) }
    request.send(body)
  })
  const uploadPartRetry = async (url, headers, body, onProgress, attempts = 3) => {
    let lastError
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try { await uploadPart(url, headers, body, onProgress); return } catch (error) { lastError = error; if (!error.retryable) throw error }
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 700))
    }
    throw lastError || new Error('Upload failed')
  }
  const runConcurrent = async (items, limit, task) => {
    const iterator = items[Symbol.asyncIterator]?.() || items[Symbol.iterator]()
    let failure = null
    const workers = Array.from({ length: limit }, async () => {
      while (!failure) {
        try {
          const item = await iterator.next()
          if (item.done || failure) return
          await task(item.value)
        } catch (error) { failure ||= error }
      }
    })
    await Promise.all(workers)
    await iterator.return?.()
    if (failure) throw failure
  }

  $$('[data-copy-link]').forEach((button) => button.addEventListener('click', () => copy(button.closest('.reader') ? location.href : $('[data-result-url]')?.textContent || location.href)))
  $('[data-copy-text]')?.addEventListener('click', () => copy($('#drop-text')?.textContent || ''))

  const countdown = $('[data-countdown]')
  const end = countdown ? Number(countdown.dataset.countdown || window.__DROP__?.expiresAt) : 0
  if (countdown && end) {
    const duration = Math.max(1, end - Date.now())
    const tick = () => {
      const left = Math.max(0, end - Date.now())
      const minutes = Math.floor(left / 60000)
      const seconds = Math.floor((left % 60000) / 1000)
      countdown.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
      const bar = $('[data-countdown-bar]'); if (bar) bar.style.transform = `scaleX(${left / duration})`
      if (left <= 0) location.reload()
    }
    tick(); setInterval(tick, 1000)
  }

  const formatBytes = (bytes) => {
    if (bytes < 1024) return `${bytes} B`
    const units = ['KB', 'MB', 'GB', 'TB']
    let value = bytes / 1024; let unit = units[0]
    for (let index = 1; value >= 1024 && index < units.length; index += 1) { value /= 1024; unit = units[index] }
    return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`
  }
  const safeDownloadName = (name) => String(name || 'download').replace(/[\u0000-\u001f\u007f/\\:]/g, '_').slice(0, 180) || 'download'
  const isIOSDevice = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

  const initializeEncryptedReader = async () => {
    const drop = window.__DROP__
    const status = $('[data-decrypt-status]')
    const title = $('[data-decrypt-title]')
    const bar = $('[data-decrypt-bar]')
    const keyText = location.hash.slice(1)
    if (!keyText) { title.innerHTML = 'Key <span>missing.</span>'; status.textContent = 'This share link does not include its decryption key.'; bar.style.width = '0'; return }
    let key
    try { key = await importKey(keyText) } catch { title.innerHTML = 'Invalid <span>key.</span>'; status.textContent = 'Ask the sender to copy the complete share link.'; bar.style.width = '0'; return }
    try {
      const info = await fetchJson(`/api/status/${drop.id}`)
      if (!info.encrypted) throw new Error('This is not an encrypted drop.')
      if (drop.type === 'text') {
        status.textContent = 'Decrypting…'
        const response = await fetch(`/api/drop/${drop.id}/payload`, { cache: 'no-store' })
        if (!response.ok) throw new Error(await responseError(response))
        const plaintext = await decrypt(key, new Uint8Array(await response.arrayBuffer()), 'zentr-drop:text:v1')
        const article = $('#drop-text'); article.textContent = decoder.decode(plaintext); article.hidden = false
        $('[data-copy-text]').hidden = false
        title.innerHTML = 'Text <span>unlocked.</span>'; status.textContent = 'Ready.'; bar.style.width = '100%'
        return
      }
      const descriptorResponse = await fetch(`/api/drop/${drop.id}/descriptor`, { cache: 'no-store' })
      if (!descriptorResponse.ok) throw new Error(await responseError(descriptorResponse))
      const descriptorBytes = await decrypt(key, new Uint8Array(await descriptorResponse.arrayBuffer()), 'zentr-drop:descriptor:v1')
      const descriptor = JSON.parse(decoder.decode(descriptorBytes))
      const validatedFiles = validateManifest(descriptor, info)
      const digest = await manifestDigest(descriptorBytes)
      const inferredTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', json: 'application/json' }
      const previewLimit = 64 * 1024 * 1024
      const rawFiles = validatedFiles
      if (rawFiles.length < 1 || rawFiles.length > 20) throw new Error('The encrypted file list is invalid.')
      let nextChunk = 0
      let describedSize = 0
      const files = rawFiles.map((entry) => {
        const name = safeDownloadName(entry.name)
        const size = Number(entry.size)
        const startChunk = Number(entry.startChunk)
        const chunkCount = Number(entry.chunkCount)
        if (!Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(startChunk) || startChunk !== nextChunk || !Number.isSafeInteger(chunkCount) || chunkCount !== Math.ceil(size / CHUNK_SIZE)) throw new Error('The encrypted file list is invalid.')
        nextChunk += chunkCount
        describedSize += size
        const extension = name.split('.').pop()?.toLowerCase() || ''
        const announcedType = typeof entry.type === 'string' ? entry.type : ''
        const mimeType = announcedType && announcedType !== 'application/octet-stream' ? announcedType : (inferredTypes[extension] || 'application/octet-stream')
        return { id: entry.id, name, size, startChunk, chunkCount, mimeType }
      })
      if (nextChunk !== info.chunkCount || describedSize !== info.originalSize) throw new Error('The encrypted file list is invalid.')
      const fileList = $('[data-file-list]')
      const cachedBlobs = new Map()
      const previewUrls = new Map()
      const previewPromises = new Map()
      const genericPreview = (previewRoot, label, icon = '◇') => {
        previewRoot.className = 'file-preview preview-generic'
        previewRoot.replaceChildren()
        const mark = document.createElement('span'); mark.textContent = icon
        const copy = document.createElement('small'); copy.textContent = label
        previewRoot.append(mark, copy)
      }
      const decryptChunk = async (file, localIndex) => {
        const index = file.startChunk + localIndex
        status.textContent = `Decrypting ${file.name} · chunk ${localIndex + 1} of ${file.chunkCount}`
        bar.style.width = `${Math.round(index / info.chunkCount * 100)}%`
        const response = await fetch(`/api/drop/${drop.id}/chunk/${index}`, { cache: 'no-store' })
        if (!response.ok) throw new Error(await responseError(response))
        const plaintext = verifyChunk(file, localIndex, await decrypt(key, new Uint8Array(await response.arrayBuffer()), chunkContext(descriptor.version, digest, file, localIndex, info.chunkCount)))
        bar.style.width = `${Math.round((index + 1) / info.chunkCount * 100)}%`
        return plaintext
      }
      const decryptToBlob = async (file) => {
        const parts = []
        for (let index = 0; index < file.chunkCount; index += 1) parts.push(await decryptChunk(file, index))
        return new Blob(parts, { type: file.mimeType })
      }
      const renderPreview = async (file, fileIndex, previewRoot, blob) => {
        previewRoot.className = 'file-preview'
        previewRoot.replaceChildren()
        if (/^text\/(plain|markdown)|^application\/json$/i.test(file.mimeType)) {
          const pre = document.createElement('pre'); pre.textContent = await blob.text(); previewRoot.append(pre); return
        }
        const previewUrl = URL.createObjectURL(blob)
        previewUrls.set(fileIndex, previewUrl)
        let element
        if (/^image\//i.test(file.mimeType)) { element = document.createElement('img'); element.alt = `Preview of ${file.name}` }
        else if (/^video\//i.test(file.mimeType)) { element = document.createElement('video'); element.controls = true; element.preload = 'metadata' }
        else if (/^audio\//i.test(file.mimeType)) { element = document.createElement('audio'); element.controls = true; element.preload = 'metadata' }
        else { element = document.createElement('iframe'); element.setAttribute('sandbox', ''); element.title = `Preview of ${file.name}` }
        element.src = previewUrl
        previewRoot.append(element)
      }
      addEventListener('pagehide', () => previewUrls.forEach((url) => URL.revokeObjectURL(url)), { once: true })
      const getFileBlob = async (file, fileIndex) => {
        if (cachedBlobs.has(fileIndex)) return cachedBlobs.get(fileIndex)
        const preview = previewPromises.get(fileIndex)
        if (preview) {
          const blob = await preview
          if (blob) return blob
        }
        const blob = await decryptToBlob(file)
        cachedBlobs.set(fileIndex, blob)
        return blob
      }
      const saveBlob = (file, fileIndex, blob) => {
        const previewUrl = previewUrls.get(fileIndex)
        const url = previewUrl || URL.createObjectURL(blob)
        const anchor = document.createElement('a'); anchor.href = url; anchor.download = file.name; anchor.click()
        if (!previewUrl) setTimeout(() => URL.revokeObjectURL(url), 60_000)
      }
      const makeButton = (className, label, icon) => {
        const button = document.createElement('button'); button.className = className; button.textContent = label
        const mark = document.createElement('span'); mark.textContent = icon; button.append(mark)
        return button
      }
      let previewQueue = Promise.resolve()
      let previewBudget = previewLimit
      files.forEach((file, fileIndex) => {
        const card = document.createElement('section'); card.className = 'file-ready'
        const name = document.createElement('strong'); name.textContent = file.name
        const size = document.createElement('small'); size.textContent = formatBytes(file.size)
        const previewRoot = document.createElement('div'); previewRoot.className = 'file-preview preview-generic'
        const saveButton = makeButton('primary', 'Save file', '↓')
        const photosButton = makeButton('secondary save-photos', 'Save to Photos', '↗')
        photosButton.hidden = !(isIOSDevice() && /^(image|video)\//i.test(file.mimeType))
        card.append(name, size, previewRoot, saveButton, photosButton)
        fileList.append(card)
        const canPreview = /^(image\/(png|jpeg|gif|webp|avif)|audio\/|video\/|text\/(plain|markdown)|application\/(pdf|json)$)/i.test(file.mimeType)
        if (!canPreview) genericPreview(previewRoot, 'Preview unavailable for this file type', '◆')
        else if (file.size > previewLimit || file.size > previewBudget) genericPreview(previewRoot, 'Preview skipped for this file', '↗')
        else {
          previewBudget -= file.size
          const previewPromise = previewQueue.then(async () => {
            const blob = await decryptToBlob(file)
            cachedBlobs.set(fileIndex, blob)
            await renderPreview(file, fileIndex, previewRoot, blob)
            return blob
          }).catch(() => { genericPreview(previewRoot, 'Preview unavailable · file can still be saved', '◆'); return null })
          previewPromises.set(fileIndex, previewPromise)
          previewQueue = previewPromise.then(() => undefined)
        }
        photosButton.addEventListener('click', async () => {
          photosButton.disabled = true
          const hadCachedBlob = cachedBlobs.has(fileIndex)
          try {
            const blob = await getFileBlob(file, fileIndex)
            const sharedFile = new File([blob], file.name, { type: file.mimeType, lastModified: Date.now() })
            const shareData = { files: [sharedFile], title: file.name }
            const canShareFile = typeof navigator.share === 'function' && (typeof navigator.canShare !== 'function' || navigator.canShare(shareData))
            if (!canShareFile) { saveBlob(file, fileIndex, blob); status.textContent = 'Media opened. Touch and hold it to save to Photos.'; return }
            try { await navigator.share(shareData); status.textContent = 'Choose Save Image or Save Video in the share sheet.' }
            catch (error) {
              if (error.name === 'AbortError') return
              if (error.name === 'NotAllowedError' && !hadCachedBlob) { status.textContent = 'Ready for Photos. Tap the button again.'; toast('Tap Save to Photos again'); return }
              throw error
            }
          } catch (error) { status.textContent = error.message || 'Could not prepare this file for Photos.'; toast('Could not open Photos sharing') }
          finally { photosButton.disabled = false }
        })
        saveButton.addEventListener('click', async () => {
          saveButton.disabled = true
          try {
            if (cachedBlobs.has(fileIndex)) saveBlob(file, fileIndex, cachedBlobs.get(fileIndex))
            else if ('showSaveFilePicker' in window) {
              let writer
              try { const handle = await window.showSaveFilePicker({ suggestedName: file.name }); writer = await handle.createWritable() } catch (error) { if (error.name === 'AbortError') return; throw error }
              try { for (let index = 0; index < file.chunkCount; index += 1) await writer.write(await decryptChunk(file, index)); await writer.close() }
              catch (error) { await writer.abort().catch(() => undefined); throw error }
            } else saveBlob(file, fileIndex, await getFileBlob(file, fileIndex))
            status.textContent = 'Decrypted and saved.'; bar.style.width = '100%'; toast('File saved')
          } catch (error) { status.textContent = error.message || 'Could not decrypt this file.'; toast('Download failed') }
          finally { saveButton.disabled = false }
        })
      })
      fileList.hidden = false
      title.innerHTML = files.length === 1 ? 'File <span>ready.</span>' : `${files.length} files <span>ready.</span>`
      status.textContent = previewPromises.size ? 'Preparing previews…' : 'Ready.'
      bar.style.width = previewPromises.size ? '8%' : '100%'
      Promise.allSettled([...previewPromises.values()]).then(() => { status.textContent = 'Ready.'; bar.style.width = '100%' })
    } catch (error) {
      title.innerHTML = 'Can’t unlock <span>drop.</span>'
      status.textContent = error.name === 'OperationError' ? 'The key is wrong or the encrypted data is damaged.' : (error.message || 'This drop could not be opened.')
      bar.style.width = '0'
    }
  }
  const deleteDrop = async (id, afterDelete) => {
    if (!confirm('Delete this permanent drop? This cannot be undone.')) return
    try {
      await fetchJson(`/api/drop/${encodeURIComponent(id)}`, { method: 'DELETE' })
      toast('Drop deleted')
      afterDelete()
    } catch (error) { toast(error.message || 'Could not delete this drop') }
  }
  const currentDelete = $('[data-delete-current]')
  if (currentDelete && window.__DROP__?.permanent) {
    fetchJson(`/api/status/${encodeURIComponent(window.__DROP__.id)}`).then((state) => {
      if (!state.canDelete) return
      currentDelete.hidden = false
      currentDelete.addEventListener('click', () => deleteDrop(window.__DROP__.id, () => { location.href = '/' }))
    }).catch(() => undefined)
  }
  if ($('[data-decrypt-view]')) { initializeEncryptedReader(); return }

  if (!$('#app')) return
  const views = $$('[data-view]')
  const show = (name) => views.forEach((view) => { view.hidden = view.dataset.view !== name })
  const showProgress = (encrypted = true) => {
    // Decorative static symbols only: never read file bytes or encryption keys for the animation.
    $('[data-upload-portal]').hidden = !encrypted
    $('[data-progress-orbit]').hidden = encrypted
    show('progress')
  }
  const input = $('[data-file-input]')
  const text = $('[data-text-input]')
  const urlInput = $('[data-url-input]')
  const overlay = $('[data-drop-overlay]')
  let dragDepth = 0
  let resultUrl = ''
  let resultDropId = ''
  let permanentAllowed = false
  const permanentSelected = () => permanentAllowed && Boolean($('[data-permanent]')?.checked)

  const refreshAuth = async () => {
    try {
      const state = await fetchJson('/api/auth/session')
      if (state.disabled) return
      permanentAllowed = state.permanentAllowed === true
      $('[data-auth-login]').hidden = state.authenticated === true
      $('[data-auth-logout]').hidden = state.authenticated !== true
      $('[data-permanent-option]').hidden = !permanentAllowed
      if (!permanentAllowed) $('[data-permanent]').checked = false
    } catch { permanentAllowed = false }
  }
  refreshAuth()
  $('[data-auth-logout]').addEventListener('click', async () => { try { await fetchJson('/auth/logout', { method: 'POST' }); await refreshAuth() } catch { toast('Could not sign out') } })

  const showResult = (url, expiresAt, type = 'drop', permanent = false, dropId = '') => {
    resultUrl = url
    resultDropId = permanent ? dropId : ''
    $('[data-result-url]').textContent = url
    $('[data-open]').href = url
    $('[data-result-heading]').innerHTML = type === 'url' ? 'Link <span>ready.</span>' : 'Drop <span>ready.</span>'
    $('[data-open-label]').textContent = type === 'url' ? 'Open link' : 'Open drop'
    $('[data-shorten-drop-action]').hidden = type !== 'file'
    $('[data-delete-result]').hidden = !permanent
    const timer = $('[data-countdown]')
    $('[data-expiry-label]').textContent = permanent ? 'lifetime' : 'expires in'
    $('[data-expiry-track]').hidden = permanent
    if (permanent) { timer.textContent = 'permanent'; timer.removeAttribute('data-countdown'); show('result'); return }
    timer.dataset.countdown = String(Date.parse(expiresAt))
    show('result')
    const endAt = Date.parse(expiresAt); const total = endAt - Date.now()
    const tick = () => { const left = Math.max(0, endAt - Date.now()); timer.textContent = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`; $('[data-countdown-bar]').style.transform = `scaleX(${Math.max(0, left / total)})` }
    tick(); setInterval(tick, 1000)
  }
  const finish = async (drop, key) => showResult(`${drop.url}#${await exportKey(key)}`, drop.expiresAt, drop.type, drop.permanent === true, drop.id)
  const upload = async (selection) => {
    const files = [...selection]
    if (!files.length) return toast('Choose at least one file')
    if (files.length > MAX_FILES_PER_DROP) return toast(`Choose up to ${MAX_FILES_PER_DROP} files`)
    if (files.some((file) => file.size < 1)) return toast('Remove empty files first')
    if (files.reduce((sum, file) => sum + file.size, 0) > 10 * 1024 ** 3) return toast('Uploads are limited to 10 GiB total')
    showProgress(); $('[data-progress-title]').textContent = `Encrypting ${files[0].name}…`; $('[data-progress-copy]').textContent = ''
    const progressBar = $('[data-progress-bar]'); progressBar.style.animation = 'none'; progressBar.style.width = '1%'
    try {
      const key = await makeKey()
      let chunkCursor = 0
      const chunkSizes = []
      const describedFiles = files.map((file) => {
        const chunkCount = Math.ceil(file.size / CHUNK_SIZE)
        const entry = { id: Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''), name: safeDownloadName(file.name), type: file.type || 'application/octet-stream', size: file.size, startChunk: chunkCursor, chunkCount }
        for (let index = 0; index < chunkCount; index += 1) chunkSizes.push(Math.min(CHUNK_SIZE, file.size - index * CHUNK_SIZE))
        chunkCursor += chunkCount
        return entry
      })
      const totalSize = files.reduce((total, file) => total + file.size, 0)
      const totalUploadBytes = totalSize + chunkCursor * 28
      let committedBytes = 0
      let displayedBytes = 0
      const activePartBytes = new Map()
      const updateUploadProgress = (partKey, loaded) => {
        if (partKey !== undefined) activePartBytes.set(partKey, loaded)
        const activeBytes = [...activePartBytes.values()].reduce((total, value) => total + value, 0)
        displayedBytes = Math.max(displayedBytes, Math.min(totalUploadBytes, committedBytes + activeBytes))
        progressBar.style.width = `${displayedBytes / totalUploadBytes * 100}%`
      }
      const manifestBytes = encoder.encode(JSON.stringify({ version: 3, files: describedFiles }))
      validateManifest(JSON.parse(decoder.decode(manifestBytes)), { originalSize: totalSize, chunkCount: chunkCursor })
      const digest = await manifestDigest(manifestBytes)
      const descriptor = await encrypt(key, manifestBytes, 'zentr-drop:descriptor:v1')
      const session = await fetchJson('/api/drop/file/init', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ size: totalSize, chunkCount: chunkCursor, chunkSizes, descriptor: bytesToBase64(descriptor), permanent: permanentSelected() }) })
      const chunks = []
      let globalIndex = 0
      files.forEach((file, fileNumber) => {
        const fileChunkCount = Math.ceil(file.size / CHUNK_SIZE)
        for (let fileIndex = 0; fileIndex < fileChunkCount; fileIndex += 1) chunks.push({ file, fileNumber, fileIndex, globalIndex: globalIndex++ })
      })
      const encryptChunk = async (chunk) => {
        $('[data-progress-title]').textContent = `Encrypting ${chunk.file.name}…`
        const start = chunk.fileIndex * CHUNK_SIZE
        const plaintext = new Uint8Array(await chunk.file.slice(start, Math.min(chunk.file.size, start + CHUNK_SIZE)).arrayBuffer())
        const ciphertext = await encrypt(key, plaintext, chunkContext(3, digest, describedFiles[chunk.fileNumber], chunk.fileIndex, chunkCursor))
        return { ...chunk, ciphertext }
      }
      async function* uploadParts() {
        let nextEncrypted = encryptChunk(chunks[0])
        try {
          for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
            const chunk = await nextEncrypted
            if (chunkIndex + 1 < chunks.length) {
              nextEncrypted = encryptChunk(chunks[chunkIndex + 1])
              nextEncrypted.catch(() => undefined)
            }
            const partCount = Math.ceil(chunk.ciphertext.byteLength / TRANSPORT_SIZE)
            for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
              const part = chunk.ciphertext.slice(partIndex * TRANSPORT_SIZE, Math.min(chunk.ciphertext.byteLength, (partIndex + 1) * TRANSPORT_SIZE))
              yield { chunk: { globalIndex: chunk.globalIndex, file: chunk.file }, partIndex, partCount, part }
            }
          }
        } finally { await nextEncrypted.catch(() => undefined) }
      }
      await runConcurrent(uploadParts(), UPLOAD_CONCURRENCY, async ({ chunk, partIndex, partCount, part }) => {
        $('[data-progress-title]').textContent = `Uploading ${chunk.file.name}`
        $('[data-progress-copy]').textContent = ''
        const partKey = `${chunk.globalIndex}:${partIndex}`
        activePartBytes.set(partKey, 0)
        try {
          await uploadPartRetry(
            `/api/drop/file/${session.uploadId}/chunk/${chunk.globalIndex}/part/${partIndex}`,
            { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${session.uploadToken}`, 'X-Zentr-Part-Count': String(partCount) },
            part,
            (loaded) => updateUploadProgress(partKey, loaded),
          )
          activePartBytes.delete(partKey)
          committedBytes += part.byteLength
          updateUploadProgress()
        } catch (error) {
          activePartBytes.delete(partKey)
          updateUploadProgress()
          throw error
        }
      })
      const drop = await fetchJson(`/api/drop/file/${session.uploadId}/complete`, { method: 'POST', headers: { Authorization: `Bearer ${session.uploadToken}` } })
      await finish(drop, key)
    } catch (error) { toast(error.message || 'Upload failed. Please try again.'); show('home') }
  }
  $('[data-upload]').addEventListener('click', () => input.click())
  input.addEventListener('change', () => upload(input.files))
  $('[data-type]').addEventListener('click', () => { show('text'); setTimeout(() => text.focus(), 0) })
  $('[data-shorten]').addEventListener('click', () => { show('url'); setTimeout(() => urlInput.focus(), 0) })
  $$('[data-back]').forEach((button) => button.addEventListener('click', () => show('home')))
  $('[data-another]').addEventListener('click', () => { text.value = ''; urlInput.value = ''; input.value = ''; $('[data-permanent]').checked = false; show('home') })
  $('[data-delete-result]').addEventListener('click', () => resultDropId && deleteDrop(resultDropId, () => { resultDropId = ''; show('home') }))
  text.addEventListener('input', () => $('[data-char-count]').textContent = text.value.length.toLocaleString())
  $('[data-create-text]').addEventListener('click', async () => {
    if (!text.value) return toast('Enter some text first')
    if (encoder.encode(text.value).byteLength > 1024 * 1024) return toast('Text is limited to 1 MiB')
    showProgress(); $('[data-progress-title]').textContent = 'Encrypting text…'; $('[data-progress-copy]').textContent = ''
    try {
      const key = await makeKey()
      const ciphertext = await encrypt(key, encoder.encode(text.value), 'zentr-drop:text:v1')
      const headers = { 'Content-Type': 'application/octet-stream' }
      if (permanentSelected()) headers['X-Zentr-Permanent'] = '1'
      const drop = await fetchJson('/api/drop/text/encrypted', { method: 'POST', headers, body: ciphertext })
      await finish(drop, key)
    } catch (error) { toast(error.message || 'Something went wrong.'); show('text') }
  })
  const shortenUrl = async () => {
    if (!urlInput.value.trim()) return toast('Enter a URL first')
    showProgress(false); $('[data-progress-title]').textContent = 'Checking URL…'; $('[data-progress-copy]').textContent = ''
    try {
      const target = splitShortLink(urlInput.value)
      const link = await fetchJson('/api/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: target.url }) })
      showResult(link.url + target.fragment, link.expiresAt, 'url')
    } catch (error) { toast(error.message || 'Could not shorten that URL.'); show('url') }
  }
  $('[data-create-url]').addEventListener('click', shortenUrl)
  $('[data-shorten-drop]').addEventListener('click', async () => {
    if (!resultUrl) return
    showProgress(false); $('[data-progress-title]').textContent = 'Shortening drop…'; $('[data-progress-copy]').textContent = ''
    try {
      const target = splitShortLink(resultUrl)
      const link = await fetchJson('/api/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: target.url }) })
      showResult(link.url + target.fragment, link.expiresAt, 'url')
      toast('Short drop link ready')
    } catch (error) { toast(error.message || 'Could not shorten this drop.'); show('result') }
  })
  urlInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); shortenUrl() } })
  document.addEventListener('keydown', (event) => { if (event.target.matches('textarea,input')) return; if (event.key.toLowerCase() === 'f') input.click(); if (event.key.toLowerCase() === 't') { show('text'); text.focus() }; if (event.key.toLowerCase() === 'u') { show('url'); urlInput.focus() } })
  document.addEventListener('dragenter', (event) => { event.preventDefault(); dragDepth += 1; overlay.classList.add('active') })
  document.addEventListener('dragover', (event) => event.preventDefault())
  document.addEventListener('dragleave', (event) => { event.preventDefault(); dragDepth -= 1; if (dragDepth <= 0) { overlay.classList.remove('active'); dragDepth = 0 } })
  document.addEventListener('drop', (event) => { event.preventDefault(); dragDepth = 0; overlay.classList.remove('active'); upload(event.dataTransfer.files) })
})()
