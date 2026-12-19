# How Drop handles links and encrypted data

## Short URLs

URL drops redirect from `/l/<five-character-id>` and expire after 30 minutes. URL destinations are not end-to-end encrypted: the server stores them as plaintext and checks them locally against downloaded data from four third-party reputation feeds before creation:

- Phishing.Database
- OpenPhish
- CERT Polska
- MetaMask

A confirmed blocklist match rejects the URL. A URL that is new or absent from a provider is reported as `unknown` / `not flagged` and is allowed. If any provider cannot be reached and no cached feed is available, creation fails instead of silently skipping that provider. These checks reduce known-abuse links but do not certify that a destination is safe.

Only public `http://` and `https://` destinations are accepted. Embedded credentials, local/private-network addresses, and nested Zentr short links are rejected.

After a file upload finishes, the result screen can shorten its share URL. New clients remove the fragment before sending the destination to the shortening endpoint and append it locally to the returned link. The backend rejects shortening requests containing fragments. Recipients still need the full `/l/code#key` link; the code alone cannot decrypt anything. Legacy short-link records that already contained keys remain readable until expiry and do not have the same confidentiality. A malicious redirect destination could capture a fragment, so prefer the original full Drop link for sensitive sharing.

## Security and discovery

Protocol v3 retains AES-256-GCM and the existing encrypted chunk storage architecture. Each fresh Web Crypto key has a 96-bit nonce formed from a random 64-bit prefix and a monotonically consumed 32-bit counter. Imported keys cannot encrypt. The encrypted manifest binds file identifiers, filenames, MIME types, sizes, and contiguous chunk ranges. Chunk associated data binds its manifest digest, file identifier, global index, total count, and exact plaintext length. Every chunk must authenticate and pass length checks before a download is committed. Existing v1/v2 drops remain compatible; their older guarantees are not retroactively upgraded.

Upload tokens are hashed, pending capacity is conservatively reserved across restarts, upload sessions count toward storage quotas, and at most 32 sessions can remain pending. Requests have body limits, upload concurrency limits, bounded rate-limiter state, and transport timeouts. Per-session writes and finalization are serialized; writes and assembly publish atomically. Interrupted sessions expire after 30 minutes. HTTP responses for private drop, API, and auth routes are no-store and noindex. Necessary inline bootstrap scripts use exact CSP hashes, not unrestricted inline script permission. Preview frames are sandboxed; sharing pages use no third-party JavaScript or analytics.

The default limits are 10 GiB total per drop, up to 20 files, and 1 MiB UTF-8 text, with 30-minute ordinary retention. About and FAQ content lives in the Drop documentation; `/about` redirects there. Public security information is available at `/security`; `/sitemap.xml`, `/robots.txt`, SoftwareApplication JSON-LD, and `/.well-known/security.txt` support discovery. The public security contact is support@zentr.dev. Documentation: https://docs.zentr.dev/projects/drop and https://docs.zentr.dev/projects/drop/security.

The threat model excludes malicious application code, compromised devices, leaked full links, and recipients retaining copies. Ciphertext is publicly retrievable by drop identifier; only the fragment key grants plaintext access. Sizes, timing, identifiers, and connection metadata remain observable. On the hosted instance, HTTPS and the encrypted tunnel protect public network hops; the final same-host origin hop remains loopback HTTP. Filesystem deletion is not a secure-erasure guarantee. No independent audit or certification is claimed. Large downloads on browsers without streaming saves may exhaust memory. Run `npm test`, `npm run typecheck`, `npm run build`, and `npm audit --omit=dev` before deployment.
