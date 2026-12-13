import { useState } from 'react';
import { portfolioApi } from '../../api/endpoints.js';
import { useQuote } from '../../hooks/useMarket.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAccount } from '../../context/AccountContext.jsx';
import { price } from '../../utils/format.js';
import { Modal } from '../ui/Modal.jsx';
import { Button } from '../ui/Button.jsx';
import { Field } from '../ui/Field.jsx';

/** Set or clear SL / TP on an open position. Empty field = no level. */
export function ProtectionModal({ position, onClose, onSaved }) {
  const toast = useToast();
  const { bump } = useAccount();
  const q = useQuote(position.symbol);
  const p = position.asset?.pricePrecision ?? 2;
  const [sl, setSl] = useState(position.stopLoss ?? '');
  const [tp, setTp] = useState(position.takeProfit ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const long = position.side === 'LONG';
  const mark = q ? (long ? q.bid : q.ask) : null;
  const slN = sl === '' ? null : Number(sl);
  const tpN = tp === '' ? null : Number(tp);
  const errors = {};
  if (mark && slN !== null && (long ? slN >= mark : slN <= mark)) errors.sl = `Must be ${long ? 'below' : 'above'} the current price (${price(mark, p)})`;
  if (mark && tpN !== null && (long ? tpN <= mark : tpN >= mark)) errors.tp = `Must be ${long ? 'above' : 'below'} the current price (${price(mark, p)})`;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await portfolioApi.updateProtection(position.id, { stopLoss: slN, takeProfit: tpN });
      bump();
      toast(`Updated SL/TP for ${position.symbol}`, 'success');
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Stop-loss / take-profit · ${position.side} ${position.symbol}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving} disabled={Object.keys(errors).length > 0}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-muted">
          Entry {price(position.avgEntryPrice, p)} · current {long ? 'bid' : 'ask'} {price(mark, p)}. Levels close the whole position at market when touched;
          leave a field empty to remove that level.
        </p>
        <Field label="Stop-loss" type="number" step={position.asset?.tickSize} value={sl} onChange={(e) => setSl(e.target.value)} error={errors.sl} placeholder="None" data-autofocus />
        <Field label="Take-profit" type="number" step={position.asset?.tickSize} value={tp} onChange={(e) => setTp(e.target.value)} error={errors.tp} placeholder="None" />
        {error && <p className="text-xs text-down" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
