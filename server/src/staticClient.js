/**
 * Serve the built React client (client/dist) from the API server, so a
 * production deployment is one process on one origin: no CORS, and the
 * SameSite=Strict refresh cookie just works.
 *
 *  - /assets/* are content-hashed by Vite → cached for a year (immutable).
 *  - Any other GET that isn't /api or /ws gets index.html (client-side routes),
 *    never cached so a new deploy is picked up immediately.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config/env.js';
import { clientSecurityHeaders } from './middleware/security.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST = path.resolve(here, '../../client/dist');

/** Returns the dist directory if the client should be served, else null. */
export function clientDistDir() {
  if (!config.serveClient) return null;
  const dir = config.clientDistDir ? path.resolve(config.clientDistDir) : DEFAULT_DIST;
  return fs.existsSync(path.join(dir, 'index.html')) ? dir : null;
}

export function mountClient(app, dir) {
  app.use(
    '/assets',
    clientSecurityHeaders,
    express.static(path.join(dir, 'assets'), { immutable: true, maxAge: '1y', index: false }),
    // A stale hashed asset (old tab after a deploy) is a plain 404, not the SPA page.
    (req, res) => res.status(404).type('text/plain').send('Not found')
  );
  app.use(clientSecurityHeaders, express.static(dir, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api\/|api$|ws$).*/, clientSecurityHeaders, (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(dir, 'index.html'));
  });
}
