/** Tiny fetch wrapper for market-data providers: timeout + JSON + readable errors. */
export class ProviderError extends Error {
  constructor(provider, message, status) {
    super(`${provider}: ${message}`);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
  }
}

export async function getJson(provider, url, { headers = {}, timeoutMs = 6000 } = {}) {
  let res;
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'tradesignal-ai/0.1', ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ProviderError(provider, err.name === 'TimeoutError' ? 'request timed out' : err.message);
  }
  if (!res.ok) throw new ProviderError(provider, `HTTP ${res.status}`, res.status);
  try {
    return await res.json();
  } catch {
    throw new ProviderError(provider, 'invalid JSON response', res.status);
  }
}
