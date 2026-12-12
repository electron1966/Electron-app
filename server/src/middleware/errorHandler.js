import { ZodError } from 'zod';
import { AppError } from '../utils/errors.js';
import { config } from '../config/env.js';

/** 404 for any /api route that didn't match. */
export function notFoundHandler(req, res) {
  res.status(404).json({
    error: 'NOT_FOUND',
    message: `No route for ${req.method} ${req.originalUrl}`,
  });
}

/**
 * Central error handler – always responds with { error, message, details }.
 * Internal details (SQL, stack traces) are logged, never sent to the client.
 */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return;

  // Zod validation errors thrown directly from a handler
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }

  if (err instanceof AppError) {
    const body = { error: err.code, message: err.message };
    if (err.details !== undefined) body.details = err.details;
    return res.status(err.status).json(body);
  }

  // Malformed JSON body from express.json()
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'INVALID_JSON', message: 'Request body is not valid JSON' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' });
  }

  // Known MySQL errors that map to client-facing statuses
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ error: 'CONFLICT', message: 'A record with these values already exists' });
  }
  if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') {
    return res.status(422).json({ error: 'CONSTRAINT_VIOLATION', message: 'The operation would violate a data rule' });
  }
  if (['ECONNREFUSED', 'PROTOCOL_CONNECTION_LOST', 'ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR'].includes(err.code)) {
    console.error(`[db] ${err.code}: ${err.message}`);
    return res.status(503).json({ error: 'DATABASE_UNAVAILABLE', message: 'Database is unavailable' });
  }

  console.error(`[error] ${req.method} ${req.originalUrl} (${req.id ?? '-'})`, err);
  return res.status(500).json({
    error: 'INTERNAL_ERROR',
    message: 'Something went wrong',
    ...(config.isProd ? {} : { details: { reason: err.message } }),
  });
}
