// Restore a backup into a database. Usage:
//   tsx scripts/restore.ts <backup-file> <target-database-url> [--create]
// --create creates the target database first (connects to the server's "postgres" database).
// The target must be empty. Restore into a NEW database, verify, then switch DATABASE_URL.
import pg from 'pg';
import { restoreBackup } from './backup-lib.js';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const create = process.argv.includes('--create');
const [file, targetUrl] = args;
if (!file || !targetUrl) {
  console.error('Usage: tsx scripts/restore.ts <backup-file> <target-database-url> [--create]');
  process.exit(1);
}

try {
  if (create) {
    const url = new URL(targetUrl);
    const dbName = decodeURIComponent(url.pathname.slice(1));
    if (!/^[A-Za-z0-9_]+$/.test(dbName)) throw new Error('target database name must match [A-Za-z0-9_]+');
    url.pathname = '/postgres';
    const admin = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${dbName}"`);
    } finally {
      await admin.end();
    }
    console.log(`[restore] created database ${dbName}`);
  }
  await restoreBackup(file, targetUrl);
  console.log('[restore] done');
} catch (err) {
  console.error(`[restore] failed: ${(err as Error).message}`);
  process.exit(1);
}
