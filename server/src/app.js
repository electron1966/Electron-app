/**
 * Express application (no network listener here – see index.js), so the app
 * can be imported by tests without opening a port.
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import { config } from './config/env.js';
import { securityHeaders, corsMiddleware, apiLimiter, requestId } from './middleware/security.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import healthRouter from './routes/health.js';
import authRouter from './routes/auth.js';
import marketRouter from './routes/market.js';
import signalsRouter from './routes/signals.js';
import { clientDistDir, mountClient } from './staticClient.js';
import ordersRouter from './routes/orders.js';
import portfolioRouter from './routes/portfolio.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  // Behind a reverse proxy (nginx, Render, etc.) so req.ip and rate-limits use the client IP.
  if (config.isProd) app.set('trust proxy', 1);

  app.use(requestId);
  app.use(securityHeaders);
  app.use(corsMiddleware);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Health checks are not rate limited (probes hit them constantly).
  app.use('/api/health', healthRouter);

  app.use('/api', apiLimiter);
  app.use('/api/auth', authRouter);
  app.use('/api/market', marketRouter);
  app.use('/api/signals', signalsRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/portfolio', portfolioRouter);

  app.use('/api', notFoundHandler);

  // Production: serve the built React app from the same origin.
  const dist = clientDistDir();
  if (dist) mountClient(app, dist);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
