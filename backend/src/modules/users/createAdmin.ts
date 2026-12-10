import type pg from 'pg';
import { hashPassword } from '../../core/password.js';

export const MIN_ADMIN_PASSWORD_LENGTH = 12;

export type CreateAdminResult =
  | { created: true; id: string }
  | { created: false; reason: 'exists' };

/**
 * Creates the first active Super_Admin, only if no Super_Admin exists yet.
 * Runs in a transaction under an advisory lock so concurrent runs cannot create two.
 * The password is never logged or returned.
 */
export async function createFirstSuperAdmin(
  pool: pg.Pool,
  input: { email: string; password: string; fullName?: string },
): Promise<CreateAdminResult> {
  const email = input.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('A valid --email is required.');
  if (input.password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`--password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`);
  }
  const passwordHash = await hashPassword(input.password);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('itam.create-admin'))`);
    const existing = await client.query(
      `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE r.key = 'super_admin' LIMIT 1`,
    );
    if (existing.rowCount) {
      await client.query('ROLLBACK');
      return { created: false, reason: 'exists' };
    }
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO users (email, full_name, password_hash, role_id, is_active)
       SELECT $1, $2, $3, r.id, true FROM roles r WHERE r.key = 'super_admin'
       RETURNING id`,
      [email, input.fullName?.trim() || 'Super Admin', passwordHash],
    );
    if (!rows[0]) throw new Error('super_admin role not found; run db:setup first.');
    await client.query('COMMIT');
    return { created: true, id: rows[0].id };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
