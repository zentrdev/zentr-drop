# Drop CLI

Requires Node.js 20.11 or newer. The `drop` terminal command runs `cli/drop.mjs`.

```sh
drop upload photo.png notes.pdf
drop text "hello from my terminal"
echo "hello" | drop text
drop get 'https://drop.zentr.dev/f/CODE5#KEY' -o downloads
drop status CODE5
drop shorten 'https://example.com'
drop help
```

Files and text are encrypted locally with the same AES-256-GCM format as the website. Share the complete output URL, including its fragment. Uploads use 32 MiB encrypted chunks, split into 4 MiB parts with four concurrent requests per chunk. Up to 20 files and 10 GiB total are supported. Progress is printed to stderr; links go to stdout. Text downloads print to stdout; file downloads default to the current directory. Downloads never overwrite an existing file.

URL shortening is not encrypted. The CLI strips the fragment before requesting a short link and restores it locally. Share the entire resulting URL. The same reputation checks as the website apply.

This version provides upload, text, get, status, and shorten. It does not provide account login or permanent-drop management. Full file/text URLs are needed for downloads; shortened links can be opened in a browser.

For development against another Drop instance, set `DROP_ORIGIN`. To install manually, make the script executable and symlink it into a directory on PATH. Keep the checkout intact because the CLI imports the browser crypto module.
