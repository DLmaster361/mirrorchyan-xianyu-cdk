import { build } from 'esbuild'

await build({
  entryPoints: ['scheduler/service.ts'], outfile: '.stock-local/service.cjs',
  platform: 'node', target: 'node24', bundle: true, format: 'cjs',
})
