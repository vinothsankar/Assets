import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';

/** CSP for the web app shell. API responses keep the stricter default-src 'none' policy. */
const SPA_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Serves the built web app from `dir` with a single-page-app fallback to index.html.
 * Hashed files under /assets/ are cached for a year; index.html is never cached.
 * Must be registered after the API routes and before the 404 handler.
 */
export function serveWebApp(app: Express, dir: string): void {
  const root = path.resolve(dir);
  const index = path.join(root, 'index.html');
  if (!existsSync(index)) {
    throw new Error(`STATIC_DIR does not contain index.html: ${root}`);
  }
  const isApi = (p: string) => p === '/api' || p.startsWith('/api/');

  app.use((req, res, next) => {
    if (!isApi(req.path)) res.setHeader('Content-Security-Policy', SPA_CSP);
    next();
  });
  app.use(
    express.static(root, {
      index: false,
      setHeaders(res, file) {
        res.setHeader(
          'Cache-Control',
          file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    }),
  );
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || isApi(req.path) || path.extname(req.path)) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(index);
  });
}