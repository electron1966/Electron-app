/**
 * Optional LLM review of a rules-engine signal (AI_SIGNAL_ENGINE=hybrid and
 * ANTHROPIC_API_KEY set).
 *
 * The model receives only numbers (indicator snapshot, recent closes and the
 * rules result) and returns structured JSON: its view of the direction, a
 * confidence, a plain-English rationale and key risks. signalService then
 * applies guardrails – the LLM can agree with the rules or downgrade to HOLD,
 * nudge confidence by at most ±15, and never changes the price levels.
 *
 * Uses server-side refusal fallbacks (`fallbacks: "default"`) so a rare
 * policy decline is retried on a fallback model inside the same request.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { config } from '../../config/env.js';

const ReviewSchema = z.object({
  direction: z.enum(['BUY', 'SELL', 'HOLD']),
  confidence: z.number().int().describe('0-100: how strongly the evidence supports this direction'),
  rationale: z.string().describe('2-4 plain-English sentences a retail trader can follow'),
  key_risks: z.array(z.string()).describe('1-3 short risks that would invalidate the view'),
});

const SYSTEM = `You review trading signals produced by a rule-based technical-analysis engine for a paper-trading (simulated) platform. Your output is shown to users as analysis, not financial advice.

You receive indicator readings, recent closing prices and the engine's proposed signal as JSON. Judge whether the evidence really supports the proposed direction. Agree with it, or answer HOLD if the evidence is weak, mixed or contradictory. Choose the opposite direction only if the data clearly contradicts the engine.

Confidence is 0-100 for the direction you give. Write the rationale in plain English, citing the specific readings that matter (trend, momentum, RSI, volatility, volume). Do not invent prices or levels: the entry, stop-loss and targets are fixed by the engine. Do not promise outcomes.`;

let client = null;
function getClient() {
  if (!client) client = new Anthropic({ apiKey: config.signals.anthropicKey, maxRetries: 1 });
  return client;
}

export const llmEnabled = () => config.signals.engine === 'hybrid' && Boolean(config.signals.anthropicKey);

/**
 * @returns {{ direction, confidence, rationale, keyRisks, model }}
 * @throws on timeout, API error, refusal, truncation or unparseable output
 */
export async function reviewSignal({ asset, timeframe, candles, rules }) {
  const recentCloses = candles.slice(-30).map((c) => Number(c.close.toFixed(asset.pricePrecision + 1)));
  const payload = {
    instrument: { symbol: asset.symbol, type: asset.assetType, timeframe },
    recentCloses,
    indicators: rules.indicators,
    engineSignal: {
      direction: rules.direction,
      confidence: rules.confidence,
      score: rules.score,
      entryZone: [rules.entryLow, rules.entryHigh],
      stopLoss: rules.stopLoss,
      takeProfit: [rules.takeProfit1, rules.takeProfit2],
      riskReward: rules.riskReward,
    },
  };

  const response = await getClient().beta.messages.parse(
    {
      model: config.signals.llmModel,
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: config.signals.llmEffort, format: betaZodOutputFormat(ReviewSchema) },
      system: SYSTEM,
      messages: [{ role: 'user', content: JSON.stringify(payload) }],
    },
    { timeout: config.signals.llmTimeoutMs }
  );

  if (response.stop_reason === 'refusal') {
    throw new Error(`LLM declined (${response.stop_details?.category ?? 'no category'})`);
  }
  if (response.stop_reason === 'max_tokens') throw new Error('LLM output was truncated');
  const out = response.parsed_output;
  if (!out) throw new Error('LLM returned no parseable review');

  return {
    direction: out.direction,
    confidence: out.confidence,
    rationale: out.rationale.trim(),
    keyRisks: out.key_risks.map((r) => r.trim()).filter(Boolean).slice(0, 3),
    model: response.model,
  };
}

/** Human-readable reason for logs / API meta, using the SDK's typed errors. */
export function describeLlmError(err) {
  if (err instanceof Anthropic.AuthenticationError) return 'invalid ANTHROPIC_API_KEY';
  if (err instanceof Anthropic.RateLimitError) return 'rate limited by the LLM API';
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'LLM request timed out';
  if (err instanceof Anthropic.APIConnectionError) return 'could not reach the LLM API';
  if (err instanceof Anthropic.APIError) return `LLM API error ${err.status ?? ''}`.trim();
  return err.message;
}
