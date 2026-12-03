import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';

// The pinned package ships its WASM worker as an embedded base64 string. Emit
// the original worker as a same-origin file so only its response needs the
// Emscripten dynamic-code permission, and it can be cached independently.
export function voiceRuntime(): Plugin {
  const filename = 'voice/vosk-worker-0.0.8.js';
  const require = createRequire(import.meta.url);
  const bundle = readFileSync(require.resolve('vosk-browser'), 'utf8');
  const embedded = /var WorkerFactory = createBase64WorkerFactory\('([A-Za-z0-9+/=]+)'/.exec(bundle);
  if (!embedded) throw new Error('В пакете vosk-browser отсутствует ожидаемый Web Worker');
  const worker = Buffer.from(embedded[1], 'base64');
  return {
    name: 'local-voice-runtime',
    configureServer(server) {
      server.middlewares.use('/' + filename, (_request, response) => {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(worker);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: filename, source: worker });
    },
  };
}
