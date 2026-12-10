import type pg from 'pg';
import { createApp } from './app.js';
import { startNotificationScheduler } from './jobs/notificationScheduler.js';
import { loadEnv } from './config/env.js';
import { createLogger } from './core/logger.js';

const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const app = await createApp({ env, logger });

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, 'ITAM backend listening');
});

const scheduler = startNotificationScheduler({
  pool: app.locals.pool as pg.Pool,
  logger,
  intervalMs: env.NOTIFICATION_INTERVAL_MINUTES * 60_000,
});

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  scheduler.stop();
  // Stop accepting requests, let in-flight ones finish, then release the database pool.
  server.close(() => {
    void (app.locals.pool as pg.Pool).end().finally(() => process.exit(0));
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
