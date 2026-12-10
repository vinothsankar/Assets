import type pg from 'pg';
import { AppError } from '../core/errors.js';

/** A client inside an open transaction, handed out only by withTx. */
export type Tx = pg.PoolClient & { readonly __tx: true };

const activeTx = new WeakSet<object>();

/** Throws unless the client was provided by withTx and its transaction is still open. */
export function assertTx(client: unknown): asserts client is Tx {
  if (typeof client !== 'object' || client === null || !activeTx.has(client)) {
    throw new Error('A transaction client from withTx is required');
  }
}

export const RETRYABLE_SQLSTATES = new Set(['40001', '40P01']);
export const MAX_TX_ATTEMPTS = 3;
export const MIN_BACKOFF_MS = 50;
export const MAX_BACKOFF_MS = 500;

export interface WithTxOptions {
  maxAttempts?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function backoffMs(attempt: number): number {
  const base = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** (attempt - 1));
  const jitter = Math.floor(Math.random() * (base / 2));
  return Math.max(MIN_BACKOFF_MS, Math.min(MAX_BACKOFF_MS, base + jitter));
}

function sqlstate(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined;
}

/**
 * Runs fn in a transaction. Serialization failures (40001) and deadlocks (40P01) are
 * retried with 50-500 ms backoff; after maxAttempts the call fails with 503 RETRY_LATER.
 */
export async function withTx<T>(
  pool: pg.Pool,
  fn: (tx: Tx) => Promise<T>,
  opts: WithTxOptions = {},
): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? MAX_TX_ATTEMPTS;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    let discard = false;
    let failure: unknown;
    try {
      await client.query('BEGIN');
      activeTx.add(client);
      try {
        const result = await fn(client as Tx);
        await client.query('COMMIT');
        return result;
      } finally {
        activeTx.delete(client);
      }
    } catch (err) {
      failure = err;
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true; // broken connection: do not return it to the pool
      }
    } finally {
      client.release(discard);
    }
    const code = sqlstate(failure);
    if (!code || !RETRYABLE_SQLSTATES.has(code)) throw failure;
    if (attempt >= maxAttempts) {
      throw new AppError(503, 'RETRY_LATER', 'The service is busy, please retry', undefined, {
        'Retry-After': '1',
      });
    }
    await sleep(backoffMs(attempt));
  }
}
