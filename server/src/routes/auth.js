import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { authLimiter, refreshLimiter } from '../middleware/security.js';
import { asyncHandler } from '../utils/errors.js';
import * as auth from '../services/authService.js';

const router = Router();

const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(255);
const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/[0-9]/, 'Password must contain a digit');

const registerSchema = z
  .object({
    email,
    password,
    displayName: z.string().trim().min(2, 'Display name must be at least 2 characters').max(80),
  })
  .strict();

const loginSchema = z.object({ email, password: z.string().min(1).max(128) }).strict();

const meta = (req) => ({ userAgent: req.get('User-Agent'), ip: req.ip });

function sendSession(res, status, session) {
  res.cookie(auth.REFRESH_COOKIE, session.refreshToken, auth.refreshCookieOptions());
  res.status(status).json({ user: auth.publicUser(session.user), accessToken: session.accessToken });
}

/** POST /api/auth/register – create account (+ $ paper wallet) and start a session. */
router.post(
  '/register',
  authLimiter,
  validate({ body: registerSchema }),
  asyncHandler(async (req, res) => {
    sendSession(res, 201, await auth.register(req.valid.body, meta(req)));
  })
);

/** POST /api/auth/login */
router.post(
  '/login',
  authLimiter,
  validate({ body: loginSchema }),
  asyncHandler(async (req, res) => {
    sendSession(res, 200, await auth.login(req.valid.body, meta(req)));
  })
);

/** POST /api/auth/refresh – rotate the HTTP-only refresh cookie, return a new access token. */
router.post(
  '/refresh',
  refreshLimiter,
  asyncHandler(async (req, res) => {
    try {
      sendSession(res, 200, await auth.refresh(req.cookies?.[auth.REFRESH_COOKIE], meta(req)));
    } catch (err) {
      res.clearCookie(auth.REFRESH_COOKIE, { ...auth.refreshCookieOptions(), maxAge: undefined });
      throw err;
    }
  })
);

/** POST /api/auth/logout – revoke the refresh token and clear the cookie. Idempotent. */
router.post(
  '/logout',
  asyncHandler(async (req, res) => {
    await auth.logout(req.cookies?.[auth.REFRESH_COOKIE]);
    res.clearCookie(auth.REFRESH_COOKIE, { ...auth.refreshCookieOptions(), maxAge: undefined });
    res.status(204).end();
  })
);

/** GET /api/auth/demo – { available } : is there a demo login to offer on the sign-in page? */
router.get(
  '/demo',
  asyncHandler(async (req, res) => {
    res.json({ available: await auth.demoAvailable() });
  })
);

/** GET /api/auth/me – profile + wallet balances. */
router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await auth.getProfile(req.user.id));
  })
);

export default router;
