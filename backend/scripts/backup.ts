// Database backup. Usage:
//   tsx scripts/backup.ts            one backup now, then prune old ones
//   tsx scripts/backup.ts --schedule keep running, one backup every BACKUP_INTERVAL_HOURS (default 24)
// Env: DATABASE_URL (required), BACKUP_DIR (default ./backups), BACKUP_RETENTION_DAYS (default 30),
//      BACKUP_INTERVAL_HOURS (default 24, max 24), PG_BIN_DIR (optional).
import path from 'node:path';
import { createBackup, pruneBackups } from './backup-lib.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const backupDir = path.resolve(process.env.BACKUP_DIR ?? 'backups');
const retentionDays = Math.max(30, Number(process.env.BACKUP_RETENTION_DAYS ?? 30)); // never below 30 (17.12)
const intervalHours = Math.min(24, Number(process.env.BACKUP_INTERVAL_HOURS ?? 24)); // at least daily (17.12)

async function once(): Promise<boolean> {
  try {
    const file = await createBackup(databaseUrl!, backupDir);
    console.log(`[backup] created ${file}`);
    const removed = await pruneBackups(backupDir, retentionDays);
    for (const r of removed) console.log(`[backup] pruned ${r}`);
    return true;
  } catch (err) {
    console.error(`[backup] failed: ${(err as Error).message}`);
    return false;
  }
}

if (process.argv.includes('--schedule')) {
  await once();
  setInterval(() => void once(), intervalHours * 60 * 60 * 1000);
  console.log(`[backup] scheduled every ${intervalHours} h, retention ${retentionDays} days`);
} else {
  process.exit((await once()) ? 0 : 1);
}
