import { createApp } from './app.js';
import { loadMasterConfig } from './config/index.js';
import { VERSION } from './constants.js';

async function main(): Promise<void> {
  const { config, configPath } = loadMasterConfig();
  const { app, ctx } = await createApp(config);

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    try {
      await app.close();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, 'graceful shutdown failed');
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.server.host, port: config.server.port });
  app.log.info(
    {
      version: VERSION,
      config: configPath,
      publicUrl: config.server.public_url || `http://${config.server.host}:${config.server.port}`,
      database: config.database.driver,
      users: ctx.userRepository.count(),
    },
    'XekiPanel master started',
  );
  if (ctx.userRepository.count() === 0) {
    app.log.warn('No admin user exists. Run: pnpm admin:create -- <username> <password>');
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
