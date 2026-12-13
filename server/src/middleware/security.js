import { randomUUID } from 'node:crypto';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from '../config/env.js';

/** Security headers. The API serves JSON only, so a strict CSP is fine. */
export const securityHeaders = helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: { 'default-src': ["'none'"], 'frame-ancestors': ["'none'"] },
  },
  crossOriginResourcePolicy: { policy: 'same-site' },
});

/**
 * Headers for the built React app when this server serves it (same origin
 * as the API, so 'self' covers fetch and the WebSocket).
 */
export const clientSecurityHeaders = helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      'img-src': ["'self'", 'data:'],
      'connect-src': ["'self'"],
      'frame-ancestors': ["'none'"],
      'upgrade-insecure-requests': config.isProd ? [] : null,
    },
  },
  crossOriginResourcePolicy: { policy: 'same-site' },
});

/** CORS restricted to the configured client origin(s); cookies allowed. */
export const corsMiddleware = cors({
  origin(origin, cb) {
    // Non-browser clients (curl, server-to-server) send no Origin header.
    if (!origin || config.clientOrigins.includes(origin)) return cb(null, true);
    return cb(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
  maxAge: 600,
});

const rateLimitBody = (message) => ({ error: 'RATE_LIMITED', message });

/** General API limiter (per IP). */
export const apiLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.max,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: rateLimitBody('Too many requests, please slow down'),
});

/**
 * Brute-force protection for login / register: only FAILED attempts count,
 * so signing in normally never locks a user out.
 */
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.rateLimit.authMax,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: rateLimitBody('Too many authentication attempts, try again later'),
});

/**
 * Session refresh runs on every page load and every few minutes per tab.
 * Refresh tokens are 256-bit random values (nothing to guess), so this only
 * caps abuse and is far looser than the login limiter.
 */
export const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.rateLimit.authMax * 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: rateLimitBody('Too many session refreshes, try again later'),
});

/** Attach a request id (honours an incoming X-Request-Id) for log correlation. */
export function requestId(req, res, next) {
  const incoming = req.get('X-Request-Id');
  req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.set('X-Request-Id', req.id);
  next();
}
