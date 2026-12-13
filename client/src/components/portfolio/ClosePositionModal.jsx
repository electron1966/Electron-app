import { useState } from 'react';
import { portfolioApi } from '../../api/endpoints.js';
import { useQuote, useQuotes } from '../../hooks/useMarket.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAccount } from '../../context/AccountContext.jsx';
import { quoteToUsd, unrealizedPnl, isMultipleOf } from '../../utils/orderMath.js';
import { money, price, qty, tone, decimalsOf } from '../../utils/format.js';
import { Modal } from '../ui/Modal.jsx';
import { Button } from '../ui/Button.jsx';
import { Field } from '../ui/Field.jsx';

/** Close all or part of a position at market. */
export function ClosePositionModal({ position, onClose, onClosed }) {
  const toast = useToast();
  const { bump } = useAccount();
  const q = useQuote(position.symbol);
  const quotes = useQuotes();
  const asset = position.asset;
  const [amount, setAmount] = useState(String(position.quantity));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const n = Number(amount);
  const full = Math.abs(n - position.quantity) < 1e-12;
  let fieldError;
  if (!(n > 0)) fieldError = 'Enter a quantity';
  else if (n > position.quantity + 1e-12) fieldError = `Position size is ${position.quantity}`;
  else if (!full && asset && !isMultipleOf(n, asset.qtyStep)) fieldError = `Must be a multiple of ${asset.qtyStep}`;
  else if (!full && asset && position.quantity - n < asset.minQty) fieldError = `That would leave less than the minimum ${asset.minQty}; close it all instead`;

  const q2u = asset ? quoteToUsd(asset, quotes) : null;
  const estPnl = q && q2u && n > 0 ? unrealizedPnl({ ...position, quantity: Math.min(n, position.quantity) }, q, q2u) : null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await portfolioApi.close(position.id, full ? undefined : n);
      bump();
      toast(`Closed ${qty(n)} ${position.symbol}`, 'success');
      onClosed?.();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Close ${position.side} ${position.symbol}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="sell" onClick={submit} loading={busy} disabled={Boolean(fieldError)} data-autofocus>
            Close {full ? 'position' : qty(n)} at market
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={`Quantity (of ${qty(position.quantity)})`} type="number" step={asset?.qtyStep} value={amount} onChange={(e) => setAmount(e.target.value)} error={fieldError} />
        <div className="grid grid-cols-4 gap-1">
          {[0.25, 0.5, 0.75, 1].map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => {
                const step = asset?.qtyStep ?? 1;
                setAmount(String(f === 1 ? position.quantity : Number((Math.floor((position.quantity * f) / step + 1e-9) * step).toFixed(decimalsOf(step)))));
              }}
              className="rounded bg-bg py-1 text-[10px] text-muted hover:text-text"
            >
              {f * 100}%
            </button>
          ))}
        </div>
        <dl className="space-y-1 rounded-md bg-bg p-2.5 text-xs">
          <div className="flex justify-between">
            <dt className="text-muted">Closes at ({position.side === 'LONG' ? 'bid' : 'ask'})</dt>
            <dd className="num">{price(q ? (position.side === 'LONG' ? q.bid : q.ask) : null, asset?.pricePrecision ?? 2)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted">Est. realised P&L (before fee)</dt>
            <dd className={`num ${tone(estPnl)}`}>{money(estPnl, { sign: true })}</dd>
          </div>
        </dl>
        {error && <p className="text-xs text-down" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
