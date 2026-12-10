import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { Env } from '../config/env.js';
import { LocalDiskDriver } from './localDriver.js';

export type DriverName = 'local' | 's3';

/** Private blob store. Keys are opaque and never derived from user input. */
export interface StorageDriver {
  readonly name: DriverName;
  put(key: string, data: Buffer, mimeType: string): Promise<void>;
  /** Throws a `FileNotFoundError` when the key does not exist. */
  get(key: string): Promise<Readable>;
  /** Idempotent: removing a missing key is not an error. */
  delete(key: string): Promise<void>;
}

export class FileNotFoundError extends Error {
  constructor(key: string) {
    super(`Stored file not found: ${key}`);
    this.name = 'FileNotFoundError';
  }
}

/** 256-bit random key, sharded by prefix: `ab/abcdef...`. */
export function newStorageKey(): string {
  const id = randomBytes(32).toString('hex');
  return `${id.slice(0, 2)}/${id}`;
}

const KEY_RE = /^[0-9a-f]{2}\/[0-9a-f]{64}$/;
export function isValidStorageKey(key: string): boolean {
  return KEY_RE.test(key) && key.slice(0, 2) === key.slice(3, 5);
}

const cache = new WeakMap<Env, Map<DriverName, StorageDriver>>();

/**
 * Returns the driver for `name` (default: env.STORAGE_DRIVER). The S3 driver is imported
 * lazily so the AWS SDK is only loaded when it is configured.
 */
export async function getStorageDriver(env: Env, name: DriverName = env.STORAGE_DRIVER): Promise<StorageDriver> {
  let byName = cache.get(env);
  if (!byName) cache.set(env, (byName = new Map()));
  const hit = byName.get(name);
  if (hit) return hit;
  let driver: StorageDriver;
  if (name === 'local') {
    driver = new LocalDiskDriver(env.STORAGE_DIR);
  } else {
    if (!env.S3_BUCKET) throw new Error('S3_BUCKET is not configured');
    const { S3Driver } = await import('./s3Driver.js');
    driver = await S3Driver.create({
      bucket: env.S3_BUCKET,
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
  }
  byName.set(name, driver);
  return driver;
}
