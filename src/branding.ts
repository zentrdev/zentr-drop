import { escapeHtml } from './security.js'

export const credit = '<span class="drop-credit">Powered by <a href="https://drop.zentr.dev/" target="_blank" rel="noopener noreferrer">Zentr Drop</a></span>'
export const creditFooter = `<footer class="credit-footer">${credit}</footer>`

export function loadBrand(env: NodeJS.ProcessEnv) {
  if (env.SELF_HOSTED !== 'true') return undefined
  const accent = env.DROP_ACCENT || '#8b5cf6'
  if (!/^#[0-9a-f]{6}$/i.test(accent)) throw new Error('DROP_ACCENT must be #RRGGBB')
  const font = env.DROP_FONT || 'sans'
  if (!['sans', 'mono', 'serif'].includes(font)) throw new Error('Invalid DROP_FONT')
  return {
    name: escapeHtml((env.DROP_NAME?.trim() || 'Drop').slice(0, 32)),
    tagline: escapeHtml((env.DROP_TAGLINE?.trim() || 'good things, shared.').slice(0, 72)),
    accent, font, grid: env.DROP_GRID !== 'false',
  }
}

type Brand = NonNullable<ReturnType<typeof loadBrand>>

export function themedStyles(css: string, brand: Brand) {
  const rgb = brand.accent.slice(1).match(/../g)!.map(hex => parseInt(hex, 16))
  const font = brand.font === 'mono' ? 'var(--mono)' : brand.font === 'serif' ? 'Georgia,serif' : ''
  return css.replaceAll('139,92,246', rgb.join(',')).replaceAll('#8b5cf6', brand.accent)
    .replaceAll('#a77bff', brand.accent).replaceAll('#7447d8', 'var(--purple-deep)') + `
:root {
  --purple-light:color-mix(in srgb,var(--purple),white 46%);
  --purple-deep:color-mix(in srgb,var(--purple),black 38%);
  --border-hi:color-mix(in srgb,var(--purple),black 62%);
  ${font ? '--display:' + font + ';' : ''}
}
.brand,.hero-edition { overflow-wrap:anywhere; text-align:center; }
.brand { max-width:36vw; }
[data-auth-login] { display:none!important; }
${brand.grid ? '' : 'body::before { display:none; }'}
`
}

export function themedHome(html: string, brand: Brand, origin: string, ttl: number, header: string) {
  const clock = Math.floor(ttl / 60) + ':' + String(ttl % 60).padStart(2, '0')
  return html.replace(/<meta name="description"[\s\S]*?<\/title>/, () =>
    `<title>${brand.name} · Encrypted sharing</title><link rel="canonical" href="${escapeHtml(origin)}/">`)
    .replace(/<a class="back-home".*\n\s*<a class="brand".*<\/a>/, () => header)
    .replace('good things, shared.', () => brand.tagline)
    .replaceAll('30:00', clock)
    .replace(/<footer .*<\/footer>/, '<footer class="discovery-footer"><p><!-- drop-credit --></p><a href="/security">Privacy</a></footer>')
}
