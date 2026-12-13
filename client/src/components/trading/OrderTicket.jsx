import { useEffect, useMemo, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { useQuote, useQuotes } from '../../hooks/useMarket.js';
import { estimateOrder, validateOrder, quoteToUsd, isSpot } from '../../utils/orderMath.js';
import { money, price, qty as fmtQty, decimalsOf } from '../../utils/format.js';
import { Button } from '../ui/Button.jsx';
import { Field } from '../ui/Field.jsx';
import { Segmented } from '../ui/Tabs.jsx';
import { OrderConfirmModal } from './OrderConfirmModal.jsx';

const toNum = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
const floorToStep = (v, step) => {
  const dp = decimalsOf(step);
  return Number((Math.floor(v / step + 1e-9) * step).toFixed(dp));
};
const roundToTick = (v, tick) => Number((Math.round(v / tick) * tick).toFixed(decimalsOf(tick)));

const RISK_PCT = 1; // signal prefill sizes the position to risk 1% of equity at the stop…
const MAX_SIGNAL_MARGIN_SHARE = 0.25; // …but never uses more than 25% of free margin

function initialForm(asset) {
  return {
    side: 'BUY',
    type: 'MARKET',
    quantity: String(asset.minQty),
    limitPrice: '',
    timeInForce: 'GTC',
    leverage: isSpot(asset) ? 1 : Math.min(10, asset.maxLeverage),
    stopLoss: '',
    takeProfit: '',
    signal: null,
  };
}

/**
 * Order ticket: live cost / margin / fee estimate, inline validation,
 * optional prefill from an AI signal (never submits by itself – the user
 * reviews a confirmation dialog first).
 */
export function OrderTicket({ asset, position, summary, prefill, onClearPrefill, onPlaced }) {
  const quote = useQuote(asset.symbol);
  const quotes = useQuotes();
  const [form, setForm] = useState(() => initialForm(asset));
  const [touched, setTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);

  // Reset when the market changes.
  useEffect(() => {
    setForm(initialForm(asset));
    setTouched(false);
  }, [asset]);

  // Apply a signal prefill.
  useEffect(() => {
    if (!prefill || prefill.symbol !== asset.symbol) return;
    const s = prefill;
    const q2u = quoteToUsd(asset, quotes);
    const entry = s.direction === 'BUY' ? quote?.ask : quote?.bid;
    let quantity = asset.minQty;
    if (s.stopLoss && entry && q2u && summary?.equity) {
      const riskPerUnit = Math.abs(entry - s.stopLoss) * q2u;
      const lev = isSpot(asset) ? 1 : Math.min(10, asset.maxLeverage);
      const maxAffordable = ((Math.max(0, summary.freeMargin) * MAX_SIGNAL_MARGIN_SHARE) * lev) / (entry * q2u);
      quantity = Math.max(asset.minQty, floorToStep(Math.min((summary.equity * RISK_PCT) / 100 / riskPerUnit, maxAffordable), asset.qtyStep));
    }
    setForm((f) => ({
      ...f,
      side: s.direction,
      type: 'MARKET',
      quantity: String(quantity),
      stopLoss: s.stopLoss ? String(roundToTick(s.stopLoss, asset.tickSize)) : '',
      takeProfit: s.takeProfit1 ? String(roundToTick(s.takeProfit1, asset.tickSize)) : '',
      signal: s,
    }));
    setTouched(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill]);

  const set = (k) => (v) => {
    setTouched(true);
    setForm((f) => ({ ...f, [k]: v?.target ? v.target.value : v }));
  };

  const values = {
    side: form.side,
    type: form.type,
    quantity: toNum(form.quantity),
    limitPrice: form.type === 'LIMIT' ? toNum(form.limitPrice) : undefined,
    leverage: Number(form.leverage),
    stopLoss: toNum(form.stopLoss),
    takeProfit: toNum(form.takeProfit),
  };
  const q2u = quoteToUsd(asset, quotes);
  const estimate = estimateOrder({ asset, quote, q2u, ...values, feeBps: summary?.feeBps ?? 10, position });
  const errors = validateOrder({ asset, quote, ...values, position, estimate, freeMargin: summary?.freeMargin });
  const hasErrors = Object.keys(errors).length > 0;
  const show = (k) => (touched ? errors[k] : undefined);

  /** Size presets: % of free margin when opening, % of the position when closing a spot holding. */
  const sizePreset = (fraction) => {
    if (!quote || !q2u) return;
    const px = form.side === 'BUY' ? quote.ask : quote.bid;
    let target;
    if (isSpot(asset) && form.side === 'SELL') target = (position?.side === 'LONG' ? position.quantity : 0) * fraction;
    else {
      const lev = isSpot(asset) ? 1 : Number(form.leverage);
      const feeFactor = 1 + ((summary?.feeBps ?? 10) / 10_000) * lev;
      target = ((Math.max(0, summary?.freeMargin ?? 0) * lev) / (px * q2u * feeFactor)) * fraction;
    }
    set('quantity')(String(Math.max(0, floorToStep(target, asset.qtyStep))));
  };

  const order = useMemo(
    () => ({
      symbol: asset.symbol,
      side: form.side,
      type: form.type,
      quantity: values.quantity,
      ...(form.type === 'LIMIT' ? { limitPrice: values.limitPrice, timeInForce: form.timeInForce } : {}),
      leverage: isSpot(asset) ? 1 : Number(form.leverage),
      ...(values.stopLoss > 0 ? { stopLoss: values.stopLoss } : {}),
      ...(values.takeProfit > 0 ? { takeProfit: values.takeProfit } : {}),
      ...(form.signal ? { signalId: form.signal.id } : {}),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asset, form]
  );

  const submit = (e) => {
    e.preventDefault();
    setTouched(true);
    if (!hasErrors) setConfirming(true);
  };

  const clearSignal = () => {
    setForm((f) => ({ ...f, signal: null }));
    onClearPrefill?.();
  };

  const p = asset.pricePrecision;
  const sideClass = form.side === 'BUY' ? 'buy' : 'sell';

  return (
    <form onSubmit={submit} noValidate className="space-y-3 p-3">
      {form.signal && (
        <div className="flex items-start gap-2 rounded-md border border-violet-400/40 bg-violet-400/10 p-2 text-xs">
          <Sparkles size={14} className="mt-0.5 shrink-0 text-violet-300" aria-hidden />
          <div className="flex-1">
            <p className="font-medium text-violet-200">Prefilled from AI signal #{form.signal.id}</p>
            <p className="text-muted">
              {form.signal.direction} · {form.signal.confidence}% confidence · sized to risk {RISK_PCT}% of equity (max {MAX_SIGNAL_MARGIN_SHARE * 100}% of free margin). Review every field – nothing is
              sent until you confirm.
            </p>
          </div>
          <button type="button" onClick={clearSignal} className="text-muted hover:text-text" aria-label="Clear signal prefill">
            <X size={14} />
          </button>
        </div>
      )}

      <Segmented
        label="Side"
        value={form.side}
        onChange={set('side')}
        options={[
          { value: 'BUY', label: 'Buy', activeClass: 'bg-up text-white' },
          { value: 'SELL', label: 'Sell', activeClass: 'bg-down text-white' },
        ]}
      />
      <Segmented
        label="Order type"
        value={form.type}
        onChange={set('type')}
        options={[
          { value: 'MARKET', label: 'Market' },
          { value: 'LIMIT', label: 'Limit' },
        ]}
      />

      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-md bg-bg px-2 py-1.5">
          <span className="text-muted">Bid </span>
          <span className="num text-down">{price(quote?.bid, p)}</span>
        </div>
        <div className="rounded-md bg-bg px-2 py-1.5 text-right">
          <span className="text-muted">Ask </span>
          <span className="num text-up">{price(quote?.ask, p)}</span>
        </div>
      </div>

      <div>
        <Field
          label={`Quantity (${asset.baseCurrency})`}
          type="number"
          inputMode="decimal"
          step={asset.qtyStep}
          min={asset.minQty}
          value={form.quantity}
          onChange={set('quantity')}
          error={show('quantity')}
          hint={`Step ${asset.qtyStep} · min ${asset.minQty}`}
        />
        <div className="mt-1.5 grid grid-cols-4 gap-1">
          {[0.25, 0.5, 0.75, 1].map((f) => (
            <button key={f} type="button" onClick={() => sizePreset(f)} className="rounded bg-bg py-1 text-[10px] text-muted hover:text-text">
              {f * 100}%
            </button>
          ))}
        </div>
      </div>

      {form.type === 'LIMIT' && (
        <div className="grid grid-cols-[1fr_auto] items-start gap-2">
          <Field
            label={`Limit price (${asset.quoteCurrency})`}
            type="number"
            inputMode="decimal"
            step={asset.tickSize}
            value={form.limitPrice}
            onChange={set('limitPrice')}
            error={show('limitPrice')}
            placeholder={price(form.side === 'BUY' ? quote?.bid : quote?.ask, p).replace(/,/g, '')}
          />
          <div>
            <span className="mb-1 block text-xs text-muted">Time in force</span>
            <Segmented
              label="Time in force"
              value={form.timeInForce}
              onChange={set('timeInForce')}
              options={[
                { value: 'GTC', label: 'GTC' },
                { value: 'IOC', label: 'IOC' },
              ]}
            />
          </div>
        </div>
      )}

      {!isSpot(asset) && (
        <div>
          <label htmlFor="lev" className="mb-1 flex justify-between text-xs text-muted">
            <span>Leverage</span>
            <span className="num text-text">{form.leverage}×</span>
          </label>
          <input
            id="lev"
            type="range"
            min={1}
            max={asset.maxLeverage}
            value={form.leverage}
            onChange={set('leverage')}
            className="w-full accent-cyan-400"
          />
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Field
          label="Stop-loss"
          type="number"
          inputMode="decimal"
          step={asset.tickSize}
          value={form.stopLoss}
          onChange={set('stopLoss')}
          error={show('stopLoss')}
          placeholder="Optional"
        />
        <Field
          label="Take-profit"
          type="number"
          inputMode="decimal"
          step={asset.tickSize}
          value={form.takeProfit}
          onChange={set('takeProfit')}
          error={show('takeProfit')}
          placeholder="Optional"
        />
      </div>

      <dl className="space-y-1 rounded-md bg-bg p-2.5 text-xs">
        <Row label={estimate?.marketable === false ? 'Limit price' : 'Est. fill price'}>{price(estimate?.price, p)}</Row>
        <Row label="Notional">{money(estimate?.notionalUsd)}</Row>
        <Row label={isSpot(asset) ? 'Cost' : 'Margin required'}>{money(estimate?.margin)}</Row>
        <Row label={`Fee (${(summary?.feeBps ?? 10) / 100}%)`}>{money(estimate?.fee)}</Row>
        <Row label="Free margin" className={errors.funds ? 'text-down' : ''}>
          {money(summary?.freeMargin)}
        </Row>
        {estimate?.reduceQty > 0 && (
          <p className="pt-1 text-[11px] text-accent">
            Reduces your {position.side.toLowerCase()} by {fmtQty(estimate.reduceQty)}
            {estimate.openQty > 0 ? ` and opens ${fmtQty(estimate.openQty)} the other way` : ''}.
          </p>
        )}
      </dl>
      {touched && errors.funds && <p className="text-xs text-down" role="alert">{errors.funds}</p>}
      {!quote && <p className="text-xs text-warn">Waiting for a live price…</p>}

      <Button type="submit" variant={sideClass} size="lg" className="w-full" disabled={!quote || (touched && hasErrors)}>
        {form.side === 'BUY' ? 'Buy' : 'Sell'} {asset.baseCurrency}
        {form.type === 'LIMIT' ? ' (limit)' : ''}
      </Button>

      <OrderConfirmModal
        open={confirming}
        order={order}
        asset={asset}
        signal={form.signal}
        onClose={() => setConfirming(false)}
        onPlaced={(result) => {
          setConfirming(false);
          if (form.signal) clearSignal();
          // Protection levels belong to the order just placed: never carry them into the next one.
          setForm((f) => ({ ...f, stopLoss: '', takeProfit: '', limitPrice: '', signal: null }));
          setTouched(false);
          onPlaced?.(result);
        }}
      />
    </form>
  );
}

function Row({ label, children, className = '' }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-muted">{label}</dt>
      <dd className={`num ${className}`}>{children}</dd>
    </div>
  );
}
