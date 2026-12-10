// Starts a persistent embedded PostgreSQL for development (see docs/ENVIRONMENT.md).
// Run as a background process: node scripts/dev-db.mjs
import { existsSync } from 'node:fs';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const databaseDir = path.resolve(import.meta.dirname, '..', '.pgdata');
const port = Number(process.env.DEV_DB_PORT ?? 54320);

const pg = new EmbeddedPostgres({
  databaseDir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: true,
});

if (!existsSync(path.join(databaseDir, 'PG_VERSION'))) {
  await pg.initialise();
}
await pg.start();
try {
  await pg.createDatabase('itam');
} catch (err) {
  if (!/already exists/i.test(String(err?.message ?? err))) throw err;
}
console.log(`dev database ready: postgres://postgres:postgres@localhost:${port}/itam`);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await pg.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
