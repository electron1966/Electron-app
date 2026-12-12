/**
 * Application error type. Every error that reaches the client is shaped as
 *   { error: 'CODE', message: 'Human readable', details?: any }
 * by middleware/errorHandler.js.
 */
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message = 'Bad request', details) => new AppError(400, 'BAD_REQUEST', message, details);
export const validationError = (details, message = 'Request validation failed') =>
  new AppError(400, 'VALIDATION_ERROR', message, details);
export const unauthorized = (message = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'You do not have access to this resource') => new AppError(403, 'FORBIDDEN', message);
export const notFound = (message = 'Resource not found') => new AppError(404, 'NOT_FOUND', message);
export const conflict = (message = 'Conflict', details) => new AppError(409, 'CONFLICT', message, details);
export const unprocessable = (code, message, details) => new AppError(422, code, message, details);
export const serviceUnavailable = (message = 'Service unavailable', details) =>
  new AppError(503, 'SERVICE_UNAVAILABLE', message, details);

/** Wrap an async route handler so rejected promises reach the error middleware. */
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
