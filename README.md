![Zentr Drop — drop something.](src/frontend/og.png)

# Zentr Drop

Share files or a note with a link that expires in **30 minutes**. Drop encrypts the contents on your device before upload. Anyone with the complete link can open it in a browser without an account.

[Open Drop](https://drop.zentr.dev) · [Self-host](docs/self-hosting.md) · [Releases](https://github.com/zentrdev/zentr-drop/releases) · [Documentation](https://docs.zentr.dev/projects/drop) · [Command line](cli/README.md) · [Protocol and privacy](docs/protocol.md)

## What you can share

| Drop | Default limit | What the server stores |
| --- | --- | --- |
| Files | 20 files, 10 GiB combined | Encrypted chunks and an encrypted manifest |
| Text | 1 MiB of UTF-8 | Encrypted text |
| Short URL | One public HTTP or HTTPS destination | The readable destination without its fragment |

**Keep the part after `#`.** In a link like `/f/Ab3Xy#key`, the five-character code locates the drop. The fragment holds the key. Your browser leaves it out of the HTTP request and uses it locally to decrypt the content. Treat the full link like a password.

The server can still observe sizes, timestamps, identifiers and connection metadata. Expiry ends access through Drop. Recipients can keep downloaded copies. Short URLs use reputation checks and redirects, so prefer the original encrypted link for sensitive content.

## Run locally

Use Node.js 20.11 or newer and npm. Ordinary drops work without Cloudflare or a Zentr account.

```sh
git clone https://github.com/zentrdev/zentr-drop.git
cd zentr-drop
npm ci
npm run dev
```

Open [127.0.0.1:8788](http://127.0.0.1:8788). Drop writes to `data/drops` and `data/links` under the working directory. URL shortening needs network access to download reputation feeds.

### Try a round trip

In a second terminal at the repository root, run the following against your local server. The final command prints the original message.

```sh
export DROP_ORIGIN=http://127.0.0.1:8788
link=$(node cli/drop.mjs text "hello from Drop")
node cli/drop.mjs get "$link"
```

Without `DROP_ORIGIN`, the CLI uses the hosted service. See the [CLI guide](cli/README.md) for multi-file uploads and downloads.

## Configure an instance

For your own server, follow the [self-hosting guide](docs/self-hosting.md). It includes a prebuilt ZIP, Docker setup and theme settings. The instructions below describe the original Zentr configuration.

[.env.example](.env.example) lists the defaults. The server reads process environment variables. To load a local file explicitly after building, use the following commands.

```sh
cp .env.example .env
npm run build
node --env-file=.env dist/server.js
```

- Set `PUBLIC_ORIGIN` to the browser-facing HTTPS origin and generate a private `AUTH_SESSION_SECRET` of at least 32 random bytes before exposing the server. The built-in fallback is for development only.
- Keep the origin behind a reverse proxy. Enable `TRUST_CLOUDFLARE` only when Cloudflare is the sole trusted ingress.
- Set `DROP_TTL_SECONDS` to change ordinary retention. Expired drops leave an ID and timestamps for seven days by default so old links can report expiry.
- Optional permanent drops require allowlisted accounts. [Sign-in](src/auth.ts) uses Zentr’s OIDC issuer and client ID. Review these settings, the public site links and the security contact before hosting under another domain.

## License

[CPAL-1.0](LICENSE) requires prominent **Powered by [Zentr Drop](https://drop.zentr.dev/)** attribution in graphical interfaces, including Larger Works. The built-in footer provides this credit. If you deploy Drop for others over a network, make the corresponding covered source available under CPAL. See [NOTICE.md](NOTICE.md) for details.

## Development

| Area | Start here |
| --- | --- |
| HTTP routes and sessions | [Hono app](src/app.ts) · [Auth](src/auth.ts) |
| Browser and CLI | [Web UI](src/frontend/app.js) · [Shared encryption](src/frontend/crypto.js) · [CLI](cli/drop.mjs) |
| Storage and expiry | [Drops](src/store.ts) · [Links](src/link-store.ts) |
| URL screening | [Reputation checks](src/url-safety.ts) |

```sh
npm run typecheck
npm test
npm run build
npm audit --omit=dev
```

Report security issues privately to [support@zentr.dev](mailto:support@zentr.dev). Please leave live links, keys and personal data out of reports.
