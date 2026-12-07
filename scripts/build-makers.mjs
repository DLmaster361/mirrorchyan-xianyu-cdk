import { build } from 'esbuild'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'

// Makers reads /edge-functions after the build. Keep its source route small,
// and generate a plain JS dependency so the runtime needs no TypeScript loader.
await mkdir('.makers', { recursive: true })
await build({
  entryPoints: ['src/edge/gateway.ts'], outfile: '.makers/gateway.js',
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022', minify: true,
})

// The static output is also a complete direct-upload Makers package.
await mkdir('dist/edge-functions/bridge', { recursive: true })
await build({
  entryPoints: ['edge-functions/bridge/[[path]].js'],
  outfile: 'dist/edge-functions/bridge/[[path]].js',
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022', minify: true,
})
const { headers } = JSON.parse(await readFile('edgeone.json', 'utf8'))
await writeFile('dist/edgeone.json', `${JSON.stringify({ headers }, null, 2)}\n`)
const route = await stat('dist/edge-functions/bridge/[[path]].js')
console.log(`EO Makers: dist/ + edge-functions/ (${Math.ceil(route.size / 1024)} KiB gateway)`)
