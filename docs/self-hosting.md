# Host your own Drop

Run one instance with a persistent data directory. Self-hosted mode disables Zentr sign-in and permanent drops. Anyone who can reach the service can upload. Put a private instance behind a VPN or restrict access at your reverse proxy.

## Option 1 · Prebuilt release

Download the **selfhost ZIP** and **SHA256SUMS** from [Releases](https://github.com/zentrdev/zentr-drop/releases). With Node.js 22 or 24 and npm installed, run these commands from your downloads directory.

```sh
sha256sum -c SHA256SUMS
unzip zentr-drop-1.0.2-selfhost.zip
cd zentr-drop-1.0.2
cp selfhost.env.example selfhost.env
npm ci --omit=dev --ignore-scripts
node --env-file=selfhost.env dist/server.js
```

On macOS, use `shasum -a 256 -c SHA256SUMS`. The ZIP includes the compiled app, source, CLI and Dockerfile. For a source checkout, run `npm ci` and `npm run build` first.

## Option 2 · Docker

From the project root, copy the example once and edit it before starting.

```sh
cp selfhost.env.example selfhost.env
docker build -t zentr-drop:1.0.2 .
docker run -d --name zentr-drop --restart unless-stopped \
  --env-file selfhost.env -p 127.0.0.1:8788:8788 \
  -v zentr-drop-data:/app/data zentr-drop:1.0.2
```

Open [your local instance](http://127.0.0.1:8788) or check `curl -f http://127.0.0.1:8788/health`. If that port is taken, change the host port and `PUBLIC_ORIGIN` together. Keep port 8788 inside the container.

## Required credit

Keep the linked **Powered by [Zentr Drop](https://drop.zentr.dev/)** footer or use another prominent display that meets section 14 of [CPAL-1.0](../LICENSE). When deploying for others, make the corresponding covered source available. If you modify Drop, provide your version and document the changes. See [NOTICE.md](../NOTICE.md).

## Make it yours

Edit `selfhost.env`. Use plain values without surrounding quotes. Restart Node to apply changes. For Docker, run `docker rm -f zentr-drop` and repeat the run command with the **same named volume**.

| Setting | Example | Effect |
| --- | --- | --- |
| `DROP_NAME` | `Night Shift` | Header and page titles, up to 32 characters |
| `DROP_TAGLINE` | `From one desk to another.` | Short line above the home screen actions, up to 72 characters |
| `DROP_ACCENT` | `#38bdf8` | Six-digit hex color for highlights, glow and controls |
| `DROP_FONT` | `sans` | Choose `sans`, `serif` or `mono` |
| `DROP_GRID` | `true` | Set to `false` to hide the background grid |
| `DROP_TTL_SECONDS` | `1800` | Lifetime of new drops, in seconds |

Try **Sea glass** with `#2dd4bf`, `mono` and the grid on, or **Ember** with `#fb923c`, `serif` and the grid off. Use a bright accent against the dark background. The folder artwork retains its original colors.

## Before sharing outside localhost

1. Keep `SELF_HOSTED=true`. Set `PUBLIC_ORIGIN` to your exact HTTPS origin, such as `https://drop.example.org`. Serve from the domain root. Browser encryption needs a secure context.
2. Point your TLS reverse proxy or tunnel at the loopback port. Allow upload bodies of at least 5 MiB and set rate limits at the proxy. Without trusted client forwarding, clients behind a proxy may share the server's rate limit. Only enable `TRUST_CLOUDFLARE` behind a restricted Cloudflare ingress.
3. Keep storage outside the web root and monitor disk usage. Node uses `./data` by default. Docker uses the named volume. Run a single replica per data directory. Deleting the volume removes all drops.
4. Test an upload and open its complete link on a second device. For the CLI, set `DROP_ORIGIN` to the same origin before running commands. Shortening requires outbound access to reputation feeds.

See [protocol and privacy](protocol.md) for metadata, expiry and limitations. The hosted service's sign-in, discovery pages and support contact apply to Zentr's own deployment.
