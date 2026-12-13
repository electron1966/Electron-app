/**
 * Axios instance + session handling.
 *
 * - The access token lives in memory only (never localStorage).
 * - The refresh token is an HTTP-only cookie the browser sends to /api/auth;
 *   on a 401 we refresh once (single-flight: concurrent 401s share one
 *   refresh) and retry the request.
 * - Every failure is normalised to ApiError { status, code, message, details }
 *   matching the server's { error, message, details } shape.
 */
import axios from 'axios';

export const API_BASE = import.meta.env.VITE_API_URL || '/api';

export class ApiError extends Error {
  constructor({ status = 0, code = 'NETWORK_ERROR', message = 'Network error – is the API running?', details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let accessToken = null;
let onSessionExpired = () => {};
let refreshPromise = null;

export const getAccessToken = () => accessToken;
export const setAccessToken = (t) => {
  accessToken = t || null;
};
export const setSessionExpiredHandler = (fn) => {
  onSessionExpired = fn;
};

export const http = axios.create({ baseURL: API_BASE, withCredentials: true, timeout: 20_000 });

http.interceptors.request.use((cfg) => {
  if (accessToken) cfg.headers.Authorization = `Bearer ${accessToken}`;
  return cfg;
});

/** POST /auth/refresh once for everyone waiting. Resolves to the new session or throws. */
export function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = axios
      .post(`${API_BASE}/auth/refresh`, null, { withCredentials: true, timeout: 15_000 })
      .then((res) => {
        setAccessToken(res.data.accessToken);
        return res.data;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

const toApiError = (err) => {
  if (err instanceof ApiError) return err;
  const res = err.response;
  if (!res) return new ApiError({ message: err.code === 'ECONNABORTED' ? 'The request timed out' : undefined });
  const body = res.data && typeof res.data === 'object' ? res.data : {};
  return new ApiError({
    status: res.status,
    code: body.error || `HTTP_${res.status}`,
    message: body.message || res.statusText || 'Request failed',
    details: body.details,
  });
};

http.interceptors.response.use(
  (res) => res,
  async (err) => {
    const cfg = err.config;
    const isAuthCall = cfg?.url?.startsWith('/auth/');
    if (err.response?.status === 401 && cfg && !cfg._retried && !isAuthCall && accessToken) {
      cfg._retried = true;
      try {
        await refreshSession();
        cfg.headers.Authorization = `Bearer ${accessToken}`;
        return http(cfg);
      } catch {
        setAccessToken(null);
        onSessionExpired();
      }
    }
    throw toApiError(err);
  }
);

/** Unwrap response data. */
export const get = (url, params) => http.get(url, { params }).then((r) => r.data);
export const post = (url, body) => http.post(url, body).then((r) => r.data);
export const patch = (url, body) => http.patch(url, body).then((r) => r.data);
export const put = (url, body) => http.put(url, body).then((r) => r.data);
export const del = (url) => http.delete(url).then((r) => r.data);
