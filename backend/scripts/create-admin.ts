// Creates the first Super_Admin if none exists.
// Usage: npm run create-admin -- --email admin@example.com --password '<12+ chars>' [--name 'Full Name']
// Uses DATABASE_URL (the app role needs INSERT on users).
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { createFirstSuperAdmin } from '../src/modules/users/createAdmin.js';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    password: { type: 'string' },
    name: { type: 'string' },
  },
});

if (!values.email || !values.password) {
  console.error('Usage: npm run create-admin -- --email <email> --password <password> [--name <full name>]');
  process.exit(1);
}
if (!process.env.DATABASE_URL && existsSync('.env')) process.loadEnvFile('.env');
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  const result = await createFirstSuperAdmin(pool, {
    email: values.email,
    password: values.password,
    fullName: values.name,
  });
  if (result.created) {
    console.log(`Super_Admin created: ${values.email.trim()}`);
  } else {
    console.log('A Super_Admin already exists; nothing was created.');
  }
} catch (err) {
  console.error(`create-admin failed: ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}

