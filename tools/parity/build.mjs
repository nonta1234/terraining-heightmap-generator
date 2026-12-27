/** Bundles the parity tools into tools/parity/.out (see README.md) */
import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = fileURLToPath(new URL('../..', import.meta.url))
const out = `${here}.out`
const common = {
  bundle: true,
  format: 'esm',
  alias: { '~': `${root}app`, '~~': root.replace(/\/$/, '') },
  // The images of the 3D view are not needed here
  loader: { '.webp': 'empty' },
  logLevel: 'warning',
  define: { 'import.meta.client': 'true', 'import.meta.server': 'false' },
}
mkdirSync(`${out}/preview`, { recursive: true })
await esbuild.build({ ...common, entryPoints: [`${here}split.ts`], platform: 'node', outfile: `${out}/split.mjs` })
await esbuild.build({ ...common, entryPoints: [`${here}preview.ts`], platform: 'browser', outfile: `${out}/preview/preview.js` })
copyFileSync(`${here}index.html`, `${out}/preview/index.html`)
copyFileSync(`${root}wasm/pipeline_lib/pkg/pipeline_lib_bg.wasm`, `${out}/preview/pipeline_lib_bg.wasm`)
