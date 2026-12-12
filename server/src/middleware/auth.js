import { verifyAccessToken } from '../services/authService.js';
import { unauthorized, forbidden } from '../utils/errors.js';

/** Require `Authorization: Bearer <access token>`. Sets req.user = { id, role }. */
export function requireAuth(req, res, next) {
  const header = req.get('Authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next(unauthorized());
  try {
    const { userId, role } = verifyAccessToken(token);
    req.user = { id: userId, role };
    return next();
  } catch (err) {
    return next(err);
  }
}

export const requireRole = (role) => (req, res, next) =>
  req.user?.role === role ? next() : next(forbidden());
