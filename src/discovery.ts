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
import { creditFooter } from './branding.js'
import type { Config } from './config.js'
import { escapeHtml } from './security.js'

export const applicationSchema = {
  '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'Zentr Drop', url: 'https://drop.zentr.dev/',
  applicationCategory: 'UtilitiesApplication', operatingSystem: 'Web browser',
  description: 'Free browser-based end-to-end encrypted file and text sharing by independent developer Alexander.',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  author: { '@type': 'Person', name: 'Alexander', url: 'https://docs.zentr.dev/about' },
  featureList: ['Client-side AES-256-GCM encryption', 'Encrypted file metadata', 'Multiple files per drop', 'Asynchronous downloads', '30-minute temporary drops'],
}

export const dropOverview = `<h2>Free file sharing, made independently.</h2>
<p>Drop is a free, browser-based, end-to-end encrypted file and text sharing service made by Alexander, an independent developer at zentr.dev. No account is required for ordinary temporary sharing. There are no advertisements, paid tiers, tracking scripts, or analytics in Drop.</p>
<h2>Limits and compatibility</h2>
<p>The current public upload limit is 10 GiB (10,737,418,240 bytes) total per drop, across up to 20 nonempty files. A single file can use that entire allowance. File encryption uses 32 MiB chunks; uploads send up to four 4 MiB transport parts at once across chunk boundaries and encrypt the next chunk while uploading. The text limit is 1 MiB in UTF-8 bytes. Available storage, network conditions, and browser memory can impose practical limits below the maximum; this is not an unlimited storage service.</p>
<p>Ordinary drops expire 30 minutes after upload completes. Incomplete upload sessions expire 30 minutes after they begin. Access is denied at expiry, and periodic cleanup removes expired data. Short URL records also last 30 minutes and cannot extend the target drop’s lifetime.</p>
<p>Modern desktop and mobile browsers with HTTPS and Web Crypto are supported. On iOS, supported images and videos have a Save to Photos button that opens the native share sheet where available; saving options depend on the browser and file type. Browsers without streaming file-save support must buffer the decrypted file in memory, so very large mobile downloads may fail. Previews have a shared 64 MiB budget per page.</p>
<h2>Frequently asked questions</h2>
<h3>Is Drop end-to-end encrypted?</h3><p>New file and text drops are encrypted on the sending device with AES-256-GCM and decrypted on the receiving device. The encrypted manifest hides filenames and MIME types. The full share link carries the key after #, which browsers do not send in HTTP requests. URL shortening itself is not encrypted.</p>
<h3>Can I share large files for free?</h3><p>Yes. Up to 10 GiB total and 20 files per temporary drop, subject to available storage and device resources. Uploading and downloading are free.</p>
<h3>Does Drop require an account?</h3><p>No account is required to create or download ordinary temporary drops.</p>
<h3>Can recipients download files while the sender is offline?</h3><p>Yes. Once the upload completes, recipients can download while the sender is offline, until the drop expires. The service and its connection must remain available.</p>
<h3>How long do shared files remain available?</h3><p>Ordinary temporary drops remain available for 30 minutes after upload completion. Downloading does not reset that timer.</p>
<h3>Where are encrypted files stored?</h3><p>Encrypted chunks and manifests are stored in private project storage on the service’s private host, not on the sender’s device alone. Delivery uses Cloudflare Tunnel. Storage receives ciphertext, sizes, chunk counts, identifiers, and timing information, but new clients do not send plaintext filenames, file contents, or decryption keys.</p>
<h3>Is Drop operated by an independent developer?</h3><p>Yes. Alexander independently builds and operates Drop as part of zentr.dev.</p>
<h2>Short links and URL safety</h2><p>New shortened Drop links retain their decryption key in the fragment: /l/abcde#key. Only the destination without its fragment is stored. A five-character code alone cannot decrypt a drop. The destination remains visible to the shortening service, and a malicious redirect could capture a fragment on the destination page. Prefer the original full Drop link for sensitive sharing.</p>
<p>Older shortened links created before this security update stored the full destination including its key; those links do not provide the same end-to-end confidentiality. Compatibility is retained until they expire. Recreate sensitive shares using a new full link.</p>
<p>Public URL destinations are checked locally against downloaded Phishing.Database, OpenPhish, CERT Polska, and MetaMask feeds. A confirmed match blocks shortening; unknown or unlisted destinations are allowed. These checks are not a guarantee of safety, and new abuse may be missed.</p>`

export const dropSecurity = `<h2>Encryption and integrity</h2><p>New browser and CLI uploads use Web Crypto to generate a fresh 256-bit AES-GCM key per drop. Each generated key owns a random 64-bit nonce prefix and a monotonic 32-bit counter; each encryption consumes a counter value before awaiting encryption. Imported keys are decrypt-only, and exhausted or uninitialized counters cannot encrypt. This guarantees distinct 96-bit nonces within a generated key’s lifetime. Each ciphertext includes a 128-bit authentication tag.</p>
<p>Protocol v3 authenticates every chunk’s file identifier, global index, total chunk count, expected plaintext length, and SHA-256 digest of the exact encrypted manifest plaintext as associated authenticated data. The manifest itself is authenticated and encrypted. Its contiguous file ranges, sizes, counts, identifiers, and version are validated before download. Every required chunk must authenticate and have exactly the expected length before a file is accepted. Swaps, duplication, truncation, missing chunks, incorrect keys, and manifest tampering fail verification. Streamed downloads are committed only after all chunks verify. SHA-256 binds metadata; it is not a separate claim of a whole-file checksum.</p>
<p>Existing v1/v2 encrypted drops remain readable with their original associated data and stricter layout and length validation. Their random nonces and older metadata binding cannot be upgraded retroactively. Historical unencrypted drops, if present, retain their original behavior until expiration.</p>
<h2>Key handling and browser protections</h2><p>Decryption keys stay in URL fragments, browser memory, and intentionally copied share links. New shortening requests exclude fragments. Drop includes no analytics or third-party JavaScript on sharing pages, suppresses referrers, applies a restrictive Content Security Policy with exact hashes for necessary inline bootstrap data, and marks API, authentication, and drop responses no-store and noindex. Preview frames are sandboxed. These protections do not remove a link from browser history, clipboard history, messaging services, screenshots, or recipients’ saved copies.</p>
<h2>Storage and transport protections</h2><p>Public transfers use HTTPS. Cloudflare Tunnel encrypts the network hop to the private host; its final HTTP origin connection is restricted to loopback on that same host, not exposed over the LAN. AES-GCM ciphertext remains encrypted across all hops.</p>
<p>Upload sessions have unguessable bearer tokens stored as SHA-256 digests, strict identifiers and size geometry, bounded request bodies, request/header/inactivity timeouts, and rate limiting. Storage paths reject traversal. Pending uploads reserve capacity conservatively, are capped at 32 concurrent sessions, and count toward active-drop capacity; at least 2 GiB of free disk is reserved by the deployed configuration. Per-session operations are serialized, assembly is atomic, incomplete assembly is cleaned up, and expired sessions and drops are deleted. Normal access expires after 30 minutes; cleanup runs every minute and at startup. Deletion is filesystem removal, not guaranteed physical erasure or deletion of copies already downloaded.</p>
<h2>Threat model and limitations</h2><p>The design protects new file/text contents and sensitive file metadata against a passive storage or network observer without the key, and detects modified ciphertext. Sizes, chunk counts, timing, drop identifiers, IP addresses, and short-link destinations remain observable to delivery infrastructure. Ciphertext download endpoints are public to anyone who knows the drop identifier: the decryption key is the access capability for plaintext, not an account login. Five-character IDs are not strong secrets and must not be treated as passwords.</p>
<p>A malicious or compromised application host can deliver modified JavaScript that steals keys or plaintext. CSP does not solve that trust problem. Compromised devices, browser extensions, leaked full links, malicious recipients, phishing, service outages, and denial of service remain risks. Resource limits reduce abuse but do not guarantee availability. There is no claimed independent audit, security certification, or formal proof. Do not rely on Drop as the sole copy of important data.</p>
<h2>Report a security issue</h2><p>Contact <a href="mailto:support@zentr.dev">support@zentr.dev</a> privately with reproduction steps and minimal non-sensitive evidence. Do not send live decryption keys, private files, upload tokens, or credentials. Prefer testing with data you own. No response-time guarantee or bounty is advertised.</p>`

export function discoveryPage(security: boolean, config: Config, stylesheetPath = '/assets/styles-current.css'): string {
  const title = security ? 'Drop security and threat model' : 'Free encrypted file sharing — Zentr Drop'
  const path = security ? '/security' : '/about'
  const body = (security ? dropSecurity : dropOverview).replaceAll('10 GiB (10,737,418,240 bytes)', `${config.maxFileSize / 1024 ** 3} GiB (${config.maxFileSize.toLocaleString('en-US')} bytes)`)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="description" content="${escapeHtml(security ? 'How Drop encrypts files, handles keys, validates chunks, and limits storage abuse. Threat model and public security contact.' : applicationSchema.description)}"><link rel="canonical" href="https://drop.zentr.dev${path}"><meta property="og:title" content="${title}"><meta property="og:description" content="${applicationSchema.description}"><meta property="og:type" content="website"><meta property="og:url" content="https://drop.zentr.dev${path}"><meta property="og:image" content="https://drop.zentr.dev/assets/og.png"><link rel="stylesheet" href="${escapeHtml(stylesheetPath)}"></head><body><main class="discovery"><nav><a href="https://zentr.dev">← zentr.dev</a> · <a href="/">Drop</a> · <a href="https://docs.zentr.dev/projects/drop">Docs &amp; FAQ</a> · <a href="/security">Security</a></nav><h1>${title}</h1>${body}${creditFooter}</main></body></html>`
}
