import { fileURLToPath } from 'node:url';
import { buildApp } from '../../scripts/build-app.mjs';

await buildApp({
  appDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: {
    main: 'src/main.ts',
    'cli/create-admin': 'src/cli/create-admin.ts',
    'cli/benchmark': 'src/cli/benchmark.ts',
    'cli/translate-benchmark': 'src/cli/translate-benchmark.ts',
  },
});
