/**
 * Currency conversion to USD (the account currency) from live quotes.
 *   USD          → 1
 *   EUR, GBP …   → mid of EUR/USD, GBP/USD … (an xxx/USD pair)
 *   JPY …        → 1 / mid of USD/JPY (a USD/xxx pair)
 */
import { marketService } from '../market/marketService.js';
import { unprocessable } from '../../utils/errors.js';

export function usdPerUnit(currency) {
  if (currency === 'USD') return 1;
  const direct = marketService.getAsset(`${currency}/USD`);
  const dq = direct && marketService.getQuote(direct.id);
  if (dq) return dq.price;
  const inverse = marketService.getAsset(`USD/${currency}`);
  const iq = inverse && marketService.getQuote(inverse.id);
  if (iq) return 1 / iq.price;
  throw unprocessable('NO_FX_RATE', `No live rate to convert ${currency} to USD`);
}

/** USD value of one unit of the asset's quote currency. */
export const quoteToUsd = (asset) => usdPerUnit(asset.quoteCurrency);
