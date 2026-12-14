import { buildApp } from './app';
import { loadApiEnv, productionWarnings } from './config/env';
import { createDeps } from './deps';
import { bootstrapPlatform } from './services/bootstrap';

async function main() {
  const env = loadApiEnv();
  const deps = createDeps(env);
  const app = await buildApp(deps);

  for (const warning of productionWarnings(env)) app.log.warn(warning);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    // Stop accepting requests; in-flight streams are aborted by deps.close() via the registry.
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    try {
      await app.close();
      await deps.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: env.API_HOST, port: env.API_PORT });
  // Not awaited before listen: the API must come up even if Ollama is still starting.
  bootstrapPlatform(deps, app.log).catch((err) => app.log.error({ err }, 'bootstrap failed'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
