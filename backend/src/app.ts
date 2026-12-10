import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import pg from 'pg';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import type { Env } from './config/env.js';
import { createErrorHandler } from './core/errorHandler.js';
import { createLogger } from './core/logger.js';
import { serveWebApp } from './core/staticSite.js';
import { DEFAULT_MODULES_DIR, registerModules } from './core/moduleLoader.js';
import { csrf } from './middleware/csrf.js';
import { changeNotifier } from './modules/notifications/changeNotifier.js';
import { originCheck } from './middleware/originCheck.js';
import { authRateLimit, globalRateLimit } from './middleware/rateLimits.js';
import { requestId } from './middleware/requestId.js';
import { session } from './middleware/session.js';

export interface AppDeps {
  env: Env;
  logger?: Logger;
  modulesDir?: string;
  pool?: pg.Pool;
}

export async function createApp(deps: AppDeps): Promise<Express> {
  const { env } = deps;
  const logger = deps.logger ?? createLogger(env.LOG_LEVEL);
  const app = express();
  app.disable('x-powered-by');
  app.locals.env = env;
  app.locals.pool = deps.pool ?? new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });

  app.use(requestId);
  // Health checks run every few seconds; logging each one only adds noise.
  app.use(pinoHttp({ logger, genReqId: (req) => req.id, autoLogging: { ignore: (req) => req.url === '/api/health' } }));
  app.use(
    helmet({
      frameguard: { action: 'deny' },
      xContentTypeOptions: true,
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
    }),
  );
  const allowed = new Set(env.CORS_ORIGINS);
  app.use(
    cors({
      credentials: true,
      origin: (origin, cb) => cb(null, !origin || allowed.has(origin)),
    }),
  );
  app.use('/api', globalRateLimit(env));
  app.use('/api/auth', authRateLimit(env));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', originCheck(env.CORS_ORIGINS), session, csrf);
  app.use('/api', changeNotifier);

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  await registerModules(app, deps.modulesDir ?? DEFAULT_MODULES_DIR);
  if (env.STATIC_DIR) serveWebApp(app, env.STATIC_DIR);

  app.use((req, res) => {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Resource not found', requestId: req.id },
    });
  });

  app.use(createErrorHandler({ production: env.NODE_ENV === 'production' }));

  return app;
}
