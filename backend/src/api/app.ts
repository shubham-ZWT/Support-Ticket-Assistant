import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import pinoHttp from 'pino-http';
import { env } from '../config/env';
import { HttpError } from '../lib/errors';
import { logger } from '../lib/logger';
import { authenticate } from './middleware/auth';
import { limiters, resolveClientIp } from './middleware/rateLimit';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { adminRouter } from './routes/admin';
import { authRouter } from './routes/auth';
import { healthRouter } from './routes/health';
import { v1Router } from './routes/v1';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  if (env.TRUST_PROXY_HOPS > 0) app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.use(resolveClientIp);
  app.use(helmet());
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url?.startsWith('/healthz') ?? false } }));
  app.use(express.json({ limit: '1mb' }));

  app.use(healthRouter);

  // The embeddable widget. widget.js is a tiny loader with a short cache; the panel bundle is content-hashed
  // (widget/panel.<hash>.js) so it can be cached for a year. Helmet defaults to Cross-Origin-Resource-Policy:
  // same-origin, which would stop customer sites from loading these, so it is relaxed for these files only.
  app.use('/demo.html', (_req, _res, next) => (env.NODE_ENV === 'production' ? next(new HttpError(404, 'Route not found', 'not_found')) : next()));
  app.use(
    express.static(path.resolve(__dirname, '../../public'), {
      index: false,
      setHeaders(res, file) {
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader(
          'Cache-Control',
          file.includes(`${path.sep}widget${path.sep}`) ? 'public, max-age=31536000, immutable' : 'public, max-age=300, stale-while-revalidate=86400',
        );
      },
    }),
  );

  // Public API is called from browsers (widget), so CORS is open here; the per-key
  // allowed-origins check in requireTenantKey is the real gate.
  app.use('/v1', (_req, res, next) => { res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); next(); }, cors(), limiters.publicApi(), v1Router);

  // The panel's own backend (the Next.js server) calls these, not browsers, so CORS stays closed. Responses carry
  // session tokens, so they must never be cached.
  app.use('/auth', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, authRouter);
  // Limits run twice: per address before the session is looked up (so a flood of bad tokens is refused cheaply),
  // and per signed-in user after it (so one person cannot hammer the API from many addresses).
  app.use('/admin', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, limiters.adminIp(), authenticate, limiters.adminUser(), adminRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
