import { fileURLToPath } from 'node:url';
import { buildApp } from '../../scripts/build-app.mjs';

await buildApp({
  appDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: { main: 'src/main.ts' },
});
