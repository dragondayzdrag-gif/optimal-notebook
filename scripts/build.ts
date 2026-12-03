import {build as viteBuild} from 'vite';
import {build} from 'esbuild';
import {writeFile} from 'node:fs/promises';
await viteBuild();
await build({entryPoints:['apps/server/src/index.ts'],outfile:'dist/server.mjs',bundle:true,platform:'node',format:'esm',packages:'external',target:'node24'});
await build({entryPoints:['apps/server/src/vercel.ts'],outfile:'dist/vercel.mjs',bundle:true,platform:'node',format:'esm',packages:'external',target:'node24'});
// Vercel type-checks its TypeScript entry against the generated ESM bundle.
await writeFile('dist/vercel.d.mts', "export { default } from '../apps/server/src/vercel.js';\n");
await build({entryPoints:['apps/desktop-sync/src/index.ts'],outfile:'dist/desktop-sync.mjs',bundle:true,platform:'node',format:'esm',packages:'external',target:'node24'});
