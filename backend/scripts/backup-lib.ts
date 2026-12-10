// Shared helpers for backup.ts and restore.ts (Requirement 17.12).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exe = process.platform === 'win32' ? '.exe' : '';
const BACKUP_PREFIX = 'itam-';
const BACKUP_SUFFIX = '.dump';

/** Candidate directories holding pg_dump/pg_restore, in priority order. */
function candidateBinDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.PG_BIN_DIR) dirs.push(process.env.PG_BIN_DIR);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const platformPkgs = ['windows-x64', 'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'];
  for (const p of platformPkgs) {
    dirs.push(path.resolve(here, '..', 'node_modules', '@embedded-postgres', p, 'native', 'bin'));
  }
  return dirs;
}

/**
 * Resolves a PostgreSQL client binary. Order: PG_BIN_DIR, binaries bundled with
 * embedded-postgres (when present), then the system PATH (returns the bare name).
 */
export function resolvePgBinary(name: 'pg_dump' | 'pg_restore'): string {
  for (const dir of candidateBinDirs()) {
    const full = path.join(dir, name + exe);
    if (existsSync(full)) return full;
  }
  return name;
}

export function run(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'inherit', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err: NodeJS.ErrnoException) => {
      reject(
        err.code === 'ENOENT'
          ? new Error(
              `${command} not found. Install PostgreSQL client tools or set PG_BIN_DIR to the directory containing pg_dump and pg_restore.`,
            )
          : err,
      );
    });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}: ${stderr.trim()}`));
    });
  });
}

function timestamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/** Dumps the database at `databaseUrl` into `backupDir` (custom format). Returns the file path. */
export async function createBackup(databaseUrl: string, backupDir: string, now = new Date()): Promise<string> {
  await mkdir(backupDir, { recursive: true });
  const final = path.join(backupDir, `${BACKUP_PREFIX}${timestamp(now)}${BACKUP_SUFFIX}`);
  const partial = `${final}.partial`;
  try {
    await run(resolvePgBinary('pg_dump'), ['--format=custom', '--no-owner', '--dbname', databaseUrl, '--file', partial]);
    await rename(partial, final); // only complete dumps carry the .dump name
  } catch (err) {
    await rm(partial, { force: true });
    throw err;
  }
  return final;
}

/** Deletes backups older than `retentionDays`. Returns the removed file paths. */
export async function pruneBackups(backupDir: string, retentionDays: number, now = new Date()): Promise<string[]> {
  if (!existsSync(backupDir)) return [];
  const cutoff = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
  const removed: string[] = [];
  for (const name of await readdir(backupDir)) {
    if (!name.startsWith(BACKUP_PREFIX) || !(name.endsWith(BACKUP_SUFFIX) || name.endsWith('.partial'))) continue;
    const full = path.join(backupDir, name);
    const info = await stat(full);
    if (info.mtimeMs < cutoff) {
      await rm(full, { force: true });
      removed.push(full);
    }
  }
  return removed;
}

/** Restores a custom-format dump into an existing, empty database. */
export async function restoreBackup(file: string, targetUrl: string): Promise<void> {
  if (!existsSync(file)) throw new Error(`backup file not found: ${file}`);
  await run(resolvePgBinary('pg_restore'), ['--no-owner', '--exit-on-error', '--dbname', targetUrl, file]);
}
