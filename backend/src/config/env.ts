import { z } from 'zod';
import { appUrlFromEnv } from '../db/dbConfig.js';

const bool = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  // Comma-separated list of allowed browser origins.
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  COOKIE_SECURE: bool.optional(),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(168).default(12),
  RATE_LIMIT_AUTH_PER_MIN: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_GLOBAL_PER_MIN: z.coerce.number().int().min(1).default(300),
  // Optional SMTP; without SMTP_HOST the password reset link is written to the log.
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  SMTP_FROM: z.string().min(1).default('no-reply@itam.local'),
  // Base URL of the web app used in reset links; defaults to the first CORS origin.
  APP_BASE_URL: z.string().url().optional(),
  // File storage. `local` writes under STORAGE_DIR (private, never served statically).
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_DIR: z.string().min(1).default('storage'),
  S3_BUCKET: z.string().min(1).optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_ENDPOINT: z.string().url().optional(),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  S3_FORCE_PATH_STYLE: bool.optional(),
  // Notification scheduler period in minutes (requirement 10.6: every 15 minutes).
  NOTIFICATION_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  // Directory with the built web app. When set, the API also serves the SPA (single-container deployment).
  STATIC_DIR: z.string().min(1).optional(),
  MAX_UPLOAD_BYTES: z.coerce.number().int().min(1024).max(100 * 1024 * 1024).default(10 * 1024 * 1024),
}).superRefine((v, ctx) => {
  if (v.STORAGE_DRIVER === 's3' && !v.S3_BUCKET) {
    ctx.addIssue({ code: 'custom', path: ['S3_BUCKET'], message: 'S3_BUCKET is required when STORAGE_DRIVER=s3' });
  }
});

export type Env = z.infer<typeof envSchema>;

/** Returns the names of invalid variables (never their values). */
export function invalidEnvNames(source: NodeJS.ProcessEnv): string[] | null {
  const result = envSchema.safeParse(withDerivedDatabaseUrl(source));
  if (result.success) return null;
  const names = new Set(result.error.issues.map((i) => String(i.path[0] ?? '(unknown)')));
  return [...names];
}

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const names = invalidEnvNames(source);
  if (names) {
    throw new EnvValidationError(names);
  }
  return envSchema.parse(withDerivedDatabaseUrl(source));
}

/** DATABASE_URL wins; otherwise it is built from DB_HOST, DB_PORT, DB_NAME and DB_APP_PASSWORD. */
function withDerivedDatabaseUrl(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (source.DATABASE_URL) return source;
  const url = appUrlFromEnv(source);
  return url ? { ...source, DATABASE_URL: url } : source;
}

export class EnvValidationError extends Error {
  constructor(public readonly variables: string[]) {
    super(`Invalid or missing environment variables: ${variables.join(', ')}`);
    this.name = 'EnvValidationError';
  }
}

/** Loads env from process.env; on failure prints variable names only and exits non-zero. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  try {
    return parseEnv(source);
  } catch (err) {
    if (err instanceof EnvValidationError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}
