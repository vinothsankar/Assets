/** Database roles and connection settings read from environment variables (no credentials in code). */
export const DEFAULT_DB_NAME = 'itam';
export const OWNER_ROLE = 'itam_owner';
export const APP_ROLE = 'itam_app';

export interface DbParts {
  host: string;
  port: number;
  database: string;
}

/** Builds a postgres:// URL; user and password are percent-encoded so any character is safe. */
export function buildDbUrl(p: DbParts, user: string, password: string): string {
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${p.host}:${p.port}/${encodeURIComponent(p.database)}`;
}

export function readDbParts(env: NodeJS.ProcessEnv): DbParts | null {
  const host = env.DB_HOST?.trim();
  if (!host) return null;
  const port = Number(env.DB_PORT || 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port, database: env.DB_NAME?.trim() || DEFAULT_DB_NAME };
}

/**
 * URL of the restricted application login, derived from DB_HOST, DB_PORT, DB_NAME and
 * DB_APP_PASSWORD. Used when DATABASE_URL is not given explicitly.
 */
export function appUrlFromEnv(env: NodeJS.ProcessEnv): string | undefined {
  const parts = readDbParts(env);
  if (!parts || !env.DB_APP_PASSWORD) return undefined;
  return buildDbUrl(parts, APP_ROLE, env.DB_APP_PASSWORD);
}