import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { setupDatabase } from '../src/db/setup.js';

const OWNER_PASSWORD = 'test_owner_pw';
const APP_PASSWORD = 'test_app_pw';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Starts a throwaway embedded PostgreSQL on a free port, runs db-setup and exposes the
 * connection URLs to test workers through environment variables.
 */
export default async function setup(): Promise<() => Promise<void>> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'itam-test-pg-'));
  const port = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
  });
  let started = false;
  try {
    await pg.initialise();
    await pg.start();
    started = true;
    const { appUrl, ownerUrl, adminDbUrl } = await setupDatabase({
      adminUrl: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`,
      database: 'itam_test',
      ownerPassword: OWNER_PASSWORD,
      appPassword: APP_PASSWORD,
    });
    process.env.TEST_DATABASE_URL = appUrl;
    process.env.TEST_OWNER_DATABASE_URL = ownerUrl;
    process.env.TEST_ADMIN_DATABASE_URL = adminDbUrl;
  } catch (err) {
    if (started) await pg.stop().catch(() => {});
    await rm(dir, { recursive: true, force: true });
    throw err;
  }

  return async () => {
    // On Windows, stop() deletes the data dir itself and can fail with ENOTEMPTY while
    // postgres child processes still hold files. Cleanup is best effort.
    await pg.stop().catch(() => {});
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
  };
}
