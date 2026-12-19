import { cp, mkdir } from 'node:fs/promises'

await mkdir('dist/frontend', { recursive: true })
await cp('src/frontend', 'dist/frontend', { recursive: true })
