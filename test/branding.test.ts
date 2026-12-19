import assert from 'node:assert/strict'
import test from 'node:test'
import { loadBrand } from '../src/branding.js'
import { loadConfig } from '../src/config.js'
import { createApp } from '../src/app.js'

test('self-hosted branding is escaped, scoped and reflected on shared pages', async () => {
  const brand = loadBrand({ SELF_HOSTED: 'true', DROP_NAME: 'A & B', DROP_TAGLINE: '<script>alert(1)</script>', DROP_ACCENT: '#38bdf8', DROP_FONT: 'mono', DROP_GRID: 'false' })
  const app = createApp(loadConfig({ brand, ttlMs: 90000 }))
  const html = await (await app.request('/')).text()
  assert.match(html, /A &amp; B/)
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /1:30/)
  assert.doesNotMatch(html.replace('https://drop.zentr.dev/', ''), /zentr\.dev|<script>alert/)
  const path = html.match(/\/assets\/styles-[a-f0-9]+\.css/)![0]
  const css = await (await app.request(path)).text()
  assert.match(css, /--purple:#38bdf8/)
  assert.match(css, /--display:var\(--mono\)/)
  assert.match(css, /body::before \{ display:none/)
  for (const route of ['/security', '/missing']) {
    const page = await (await app.request(route)).text()
    assert.ok(page.includes(path) && page.includes('A &amp; B'))
  }
  assert.equal((await app.request('/auth/login')).status, 404)
  assert.equal((await app.request('/api/auth/session')).status, 200)
  assert.equal((await app.request('/.well-known/security.txt')).status, 404)
})

test('branding does not accept arbitrary CSS', () => {
  assert.throws(() => loadBrand({ SELF_HOSTED: 'true', DROP_ACCENT: '#fff;}' }))
  assert.throws(() => loadBrand({ SELF_HOSTED: 'true', DROP_FONT: 'url(x)' }))
})

test('every theme retains one direct footer credit on home, privacy and error pages', async () => {
  for (const brand of [undefined, loadBrand({ SELF_HOSTED: 'true', DROP_NAME: 'Night Shift', DROP_FONT: 'serif' })]) {
    const app = createApp(loadConfig({ brand }))
    for (const route of ['/', '/security', '/missing']) {
      const html = await (await app.request(route)).text()
      assert.equal(html.match(/class="drop-credit"/g)?.length, 1)
      assert.match(html, /<footer[^>]*>[^]*?Powered by <a href="https:\/\/drop\.zentr\.dev\/"[^>]*>Zentr Drop<\/a>[^]*?<\/footer>/)
    }
  }
})
