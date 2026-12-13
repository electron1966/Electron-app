import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { ordersApi } from '../../api/endpoints.js';
import { useToast } from '../../context/ToastContext.jsx';
import { useAccount } from '../../context/AccountContext.jsx';
import { money, price, qty } from '../../utils/format.js';
import { Modal } from '../ui/Modal.jsx';
import { Button } from '../ui/Button.jsx';
import { Spinner, ErrorState } from '../ui/States.jsx';
import { Badge, sideTone } from '../ui/Badge.jsx';

const newClientId = () =>
  `web-${(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`;

/**
 * Review step before any order is sent: shows the server's preview (price,
 * margin, fee, free margin after, rejection reasons). Orders that came from
 * an AI signal also need an explicit acknowledgement.
 */
export function OrderConfirmModal({ open, order, asset, signal, onClose, onPlaced }) {
  const toast = useToast();
  const { bump } = useAccount();
  const [preview, setPreview] = useState({ loading: true, data: null, error: null });
  const [ack, setAck] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState(null);
  // One id per review: a double-click or retry can't create two orders.
  const [clientOrderId, setClientOrderId] = useState(newClientId);

  useEffect(() => {
    if (!open) return;
    setAck(false);
    setPlaceError(null);
    setClientOrderId(newClientId());
    setPreview({ loading: true, data: null, error: null });
    ordersApi.preview({ ...order, confirmed: Boolean(signal) }).then(
      (data) => setPreview({ loading: false, data, error: null }),
      (error) => setPreview({ loading: false, data: null, error })
    );
  }, [open, order, signal]);

  const place = async () => {
    setPlacing(true);
    setPlaceError(null);
    try {
      const res = await ordersApi.place({ ...order, clientOrderId, ...(signal ? { confirmed: ack } : {}) });
      bump();
      const o = res.order;
      const verb = { FILLED: 'filled', OPEN: 'placed', EXPIRED: 'expired (not marketable)' }[o.status] ?? o.status.toLowerCase();
      toast(
        `${o.side} ${qty(o.quantity)} ${o.symbol} ${verb}${o.avgFillPrice ? ` at ${price(o.avgFillPrice, asset.pricePrecision)}` : ''}`,
        o.status === 'EXPIRED' ? 'info' : 'success'
      );
      onPlaced(res);
    } catch (err) {
      setPlaceError(err);
    } finally {
      setPlacing(false);
    }
  };

  const d = preview.data;
  const reasons = (d?.reasons ?? []).filter((r) => r.code !== 'CONFIRMATION_REQUIRED');
  const blocked = reasons.length > 0 || (signal && !ack);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Review order"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={order.side === 'BUY' ? 'buy' : 'sell'} onClick={place} loading={placing} disabled={!d || blocked} data-autofocus>
            Confirm {order.side === 'BUY' ? 'buy' : 'sell'}
          </Button>
        </>
      }
    >
      {preview.loading ? (
        <Spinner label="Checking the order…" />
      ) : preview.error ? (
        <ErrorState error={preview.error} />
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2">
            <Badge tone={sideTone(order.side)}>{order.side}</Badge>
            <span className="num font-semibold">
              {qty(order.quantity)} {asset.baseCurrency}
            </span>
            <span className="text-muted">
              {asset.symbol} · {order.type}
              {order.type === 'LIMIT' ? ` ${order.timeInForce}` : ''}
              {asset.maxLeverage > 1 ? ` · ${order.leverage}×` : ''}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md bg-bg p-3 text-xs">
            <Item label={d.fillsImmediately ? 'Est. fill price' : 'Limit price'}>{price(d.estimatedPrice, asset.pricePrecision)}</Item>
            <Item label="Notional">{money(d.notionalUsd)}</Item>
            <Item label={asset.maxLeverage > 1 ? 'Margin' : 'Cost'}>{money(d.marginRequired)}</Item>
            <Item label="Fee">{money(d.fee)}</Item>
            <Item label="Stop-loss">{order.stopLoss ? price(order.stopLoss, asset.pricePrecision) : 'None'}</Item>
            <Item label="Take-profit">{order.takeProfit ? price(order.takeProfit, asset.pricePrecision) : 'None'}</Item>
            <Item label="Free margin now">{money(d.freeMarginBefore)}</Item>
            <Item label="Free margin after">{money(d.freeMarginAfter)}</Item>
            {d.effect.reduces > 0 && <Item label="Est. realised P&L">{money(d.estimatedRealizedPnl, { sign: true })}</Item>}
          </dl>
          {!d.fillsImmediately && (
            <p className="text-xs text-muted">
              {order.timeInForce === 'IOC'
                ? 'The price is not reachable right now, so this IOC order will expire without filling.'
                : 'This order will rest until the market reaches your price. Its cost is reserved now and released if you cancel.'}
            </p>
          )}
          {reasons.length > 0 && (
            <ul className="space-y-1 rounded-md border border-down/40 bg-down/10 p-2 text-xs text-down" role="alert">
              {reasons.map((r) => (
                <li key={r.code + r.message}>{r.message}</li>
              ))}
            </ul>
          )}
          {signal && (
            <label className="flex items-start gap-2 rounded-md border border-violet-400/40 bg-violet-400/10 p-2 text-xs">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-violet-400" />
              <span>
                I have reviewed this order. It is based on AI signal #{signal.id} ({signal.direction}, {signal.confidence}% confidence), which is
                generated from technical indicators and is <strong>not financial advice</strong>.
              </span>
            </label>
          )}
          {placeError && (
            <p className="flex items-start gap-1.5 text-xs text-down" role="alert">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              {placeError.message}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}

function Item({ label, children }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="num text-right">{children}</dd>
    </>
  );
}
