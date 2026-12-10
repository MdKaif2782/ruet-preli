// Bundles the Node server into dist/server.mjs: no node_modules needed on the host.
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

await esbuild.build({
  entryPoints: [fileURLToPath(new URL('./node.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('../dist/server.mjs', import.meta.url)),
  bundle: true, platform: 'node', format: 'esm', target: 'node22',
  plugins: [{
    name: 'cloudflare-shim',
    setup: (build) => build.onResolve({ filter: /^cloudflare:workers$/ }, () => (
      { path: fileURLToPath(new URL('./cloudflare-shim.ts', import.meta.url)) })),
  }],
})
