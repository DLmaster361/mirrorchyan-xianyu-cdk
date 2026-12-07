import { build } from 'esbuild'
import { mkdir, readdir, readFile, writeFile, stat } from 'node:fs/promises'
import path from 'node:path'

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' }
const assets = {}
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name)
    if (entry.isDirectory()) await collect(filename)
    else assets[`/${path.relative('dist', filename).split(path.sep).join('/')}`] = {
      type: types[path.extname(filename)] || 'application/octet-stream', body: (await readFile(filename)).toString('base64'),
    }
  }
}
await collect('dist')
await mkdir('deploy', { recursive: true })
await build({
  entryPoints: ['src/edge/worker.ts'], outfile: 'deploy/edgeone-worker.js', bundle: true,
  platform: 'browser', format: 'iife', target: 'es2022', minify: true,
  define: { __STATIC_ASSETS__: JSON.stringify(assets) },
})
const worker = await stat('deploy/edgeone-worker.js')
console.log(`EO Worker: deploy/edgeone-worker.js (${Math.ceil(worker.size / 1024)} KiB)`)
