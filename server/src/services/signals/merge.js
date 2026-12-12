import { clamp } from '../../utils/numbers.js';

export const MAX_LLM_CONFIDENCE_SHIFT = 15;

/**
 * Combine the rules result with the LLM review.
 *  - Direction: the LLM may agree or downgrade to HOLD. If it disagrees in any
 *    other way (proposes a trade the rules don't, or the opposite side), the
 *    result is HOLD: an LLM alone never creates a trade signal.
 *  - Confidence: the LLM's number, kept within ±15 of the rules confidence.
 *  - Levels: always the rules engine's. Cleared when the result is HOLD.
 */
export function mergeReview(rules, review) {
  const direction = review.direction === rules.direction ? rules.direction : 'HOLD';
  const disagreed = review.direction !== rules.direction;
  const base = direction === rules.direction ? rules.confidence : 50;
  const confidence = Math.round(
    clamp(
      clamp(review.confidence, base - MAX_LLM_CONFIDENCE_SHIFT, base + MAX_LLM_CONFIDENCE_SHIFT),
      5,
      95
    )
  );
  const levels =
    direction === 'HOLD'
      ? { entryLow: null, entryHigh: null, stopLoss: null, takeProfit1: null, takeProfit2: null, riskReward: null }
      : {
          entryLow: rules.entryLow,
          entryHigh: rules.entryHigh,
          stopLoss: rules.stopLoss,
          takeProfit1: rules.takeProfit1,
          takeProfit2: rules.takeProfit2,
          riskReward: rules.riskReward,
        };
  const risks = review.keyRisks.length ? ` Key risks: ${review.keyRisks.join('; ')}.` : '';
  const note = disagreed
    ? ` (The indicator engine suggested ${rules.direction}; the AI review did not confirm it, so the signal is ${direction}.)`
    : '';
  return { ...rules, ...levels, direction, confidence, rationale: `${review.rationale}${risks}${note}` };
}
