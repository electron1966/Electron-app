/**
 * API end-to-end test: orders, positions, P&L, ledger consistency,
 * concurrency, risk engine (limit fills, stop-loss, stop-out) and WebSocket
 * account events – against a RUNNING server, ideally in simulator mode.
 *
 *   npm run dev            (or: MARKET_DATA_MODE=simulator npm start)
 *   npm run test:e2e       (E2E_BASE_URL=http://localhost:4100 by default)
 *
 * It registers fresh users each run, so it can be repeated. It reads the
 * database (server/.env) to check that the wallet ledger replays exactly,
 * and the stop-out check edits one of its own test positions. It refuses
 * to run with NODE_ENV=production.
 */
import WebSocket from 'ws';
import { pool, closePool } from '../../src/db/pool.js';
import { config } from '../../src/config/env.js';

if (config.isProd) {
  console.error('Refusing to run the e2e test against a production configuration.');
  process.exit(1);
}

const ORIGIN = (process.env.E2E_BASE_URL || `http://localhost:${config.port}`).replace(/\/$/, '');
const BASE = `${ORIGIN}/api`;
let pass = 0, failN = 0;
const ok = (cond, label, extra) => {
  if (cond) { pass++; console.log('  ✔', label); }
  else { failN++; console.log('  ✘', label, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ''); }
};
/** First row of a query, columns tab-joined (numbers as strings). */
const sql = async (q, params = []) => {
  const [rows] = await pool.query(q, params);
  return rows[0] ? Object.values(rows[0]).map((v) => (v === null ? '' : String(v))).join('\t') : '';
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

async function api(method, path, token, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const quote = async (sym) => (await api('GET', '/market/quotes')).body.items.find((q) => q.symbol === sym);

async function ledgerCheck(userId, label) {
  const [bal, res] = (await sql(`SELECT balance, reserved FROM wallets WHERE user_id=${userId}`)).split('\t').map(Number);
  const ledgerBal = Number(await sql(`SELECT COALESCE(SUM(amount),0) FROM wallet_transactions WHERE user_id=${userId} AND tx_type NOT IN ('RESERVE','RELEASE')`));
  const ledgerRes = Number(await sql(`SELECT COALESCE(SUM(amount),0) FROM wallet_transactions WHERE user_id=${userId} AND tx_type IN ('RESERVE','RELEASE')`));
  const posMargin = Number(await sql(`SELECT COALESCE(SUM(margin_used),0) FROM positions WHERE user_id=${userId} AND status='OPEN'`));
  const ordRes = Number(await sql(`SELECT COALESCE(SUM(reserved_amount),0) FROM orders WHERE user_id=${userId} AND status='OPEN'`));
  ok(Math.abs(bal - ledgerBal) < 1e-6 && Math.abs(res - ledgerRes) < 1e-6 && Math.abs(res - posMargin - ordRes) < 1e-6,
    `${label}: ledger replays to wallet (bal ${bal}, reserved ${res} = margin ${posMargin} + orders ${ordRes})`,
    { bal, ledgerBal, res, ledgerRes, posMargin, ordRes });
}

const login = await api('POST', '/auth/register', null, { email: `e2e-a-${stamp}@example.test`, password: 'E2e-pass-123', displayName: 'E2E trader' });
if (login.status !== 201) {
  console.error(`Could not register a test user (${login.status} ${login.body?.error}). Is the API running at ${ORIGIN}?`);
  process.exit(1);
}
const T = login.body.accessToken;
const demoId = login.body.user.id;
ok(login.status === 201 && T, 'register test user');

// WebSocket account events
const wsEvents = [];
const ws = new WebSocket(`${ORIGIN.replace(/^http/, 'ws')}/ws`);
await new Promise((r) => ws.on('open', r));
ws.on('message', (m) => { const msg = JSON.parse(m); if (msg.type === 'account' || msg.type === 'authenticated') wsEvents.push(msg); });
ws.send(JSON.stringify({ type: 'auth', token: T }));
await sleep(300);
ok(wsEvents[0]?.type === 'authenticated', 'ws auth');

console.log('\n— summary / validation');
{
  const demo = await api('GET', '/auth/demo');
  const n = await sql("SELECT COUNT(*) FROM users WHERE email = 'demo@tradesignal.local' AND status = 'ACTIVE'");
  ok(demo.status === 200 && demo.body.available === Number(n) > 0, 'demo availability matches the database', demo.body);
}
let s = await api('GET', '/portfolio/summary', T);
const START = s.body.balance;
ok(s.status === 200 && START > 1000 && s.body.freeMargin === START && s.body.netDeposits === START, `summary starts at the opening balance (${START})`, s.body);
ok((await api('GET', '/portfolio/summary')).status === 401, 'summary needs auth');
let r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 0.000015 });
ok(r.status === 422 && r.body.error === 'INVALID_QUANTITY', 'off-step quantity rejected', r.body);
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 0.1, leverage: 2 });
ok(r.status === 422 && r.body.error === 'LEVERAGE_TOO_HIGH', 'crypto leverage rejected', r.body);
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'BUY', type: 'LIMIT', quantity: 0.1 });
ok(r.status === 400 && r.body.error === 'VALIDATION_ERROR', 'limit without price → 400', r.body);
r = await api('POST', '/orders', T, { symbol: 'XRP-USD', side: 'BUY', type: 'MARKET', quantity: 1 });
ok(r.status === 404, 'unknown symbol 404', r.body);
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: 0.1 });
ok(r.status === 422 && r.body.error === 'INSUFFICIENT_POSITION', 'spot short rejected', r.body);
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 99.9999 });
ok(r.status === 422 && r.body.error === 'INSUFFICIENT_FUNDS' && r.body.details.available === START, 'insufficient funds', r.body);
let q = await quote('BTC/USD');
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 0.1, stopLoss: q.ask * 1.01 });
ok(r.status === 422 && r.body.error === 'INVALID_PROTECTION', 'SL above entry for buy rejected', r.body);

console.log('\n— preview + market buy');
r = await api('POST', '/orders/preview', T, { symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 0.5 });
ok(r.status === 200 && r.body.ok && r.body.marginRequired > 0 && r.body.fee > 0, 'preview ok', r.body);
const prevAmount = r.body.totalRequired;
q = await quote('BTC/USD');
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 0.5, stopLoss: Math.round(q.bid * 0.9), takeProfit: Math.round(q.ask * 1.2) });
ok(r.status === 201 && r.body.order.status === 'FILLED' && r.body.position.side === 'LONG' && r.body.position.quantity === 0.5, 'market buy filled', r.body);
const btcPos = r.body.position;
ok(Math.abs(r.body.trades[0].fee - r.body.trades[0].notional * 0.001) < 0.01, 'fee = 10 bps of notional', r.body.trades[0]);
ok(Math.abs(prevAmount - (btcPos.marginUsed + r.body.trades[0].fee)) / prevAmount < 0.01, 'preview ≈ actual cost');
ok(btcPos.stopLoss !== null && btcPos.takeProfit !== null, 'SL/TP copied to position');
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'SELL', type: 'MARKET', quantity: 0.6 });
ok(r.status === 422 && r.body.error === 'INSUFFICIENT_POSITION', 'cannot sell more BTC than held', r.body);
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: 'BUY', type: 'MARKET', quantity: 0.25 });
ok(r.status === 201 && r.body.position.quantity === 0.75 && r.body.position.id === btcPos.id, 'add to position, same id, avg entry', r.body.position);
await ledgerCheck(demoId, 'after BTC buys');

console.log('\n— forex: leverage, flip, USD/JPY');
q = await quote('EUR/USD');
r = await api('POST', '/orders', T, { symbol: 'EUR-USD', side: 'BUY', type: 'MARKET', quantity: 10000, leverage: 30 });
ok(r.status === 201 && Math.abs(r.body.position.marginUsed - (10000 * q.ask) / 30) < 1, 'EUR/USD 30x margin', r.body.position);
r = await api('POST', '/orders', T, { symbol: 'EUR-USD', side: 'BUY', type: 'MARKET', quantity: 1000, leverage: 31 });
ok(r.status === 422 && r.body.error === 'LEVERAGE_TOO_HIGH', 'FX 31x rejected');
r = await api('POST', '/orders', T, { symbol: 'EUR-USD', side: 'SELL', type: 'MARKET', quantity: 25000, leverage: 10 });
ok(r.status === 201 && r.body.trades.length === 2 && r.body.position.side === 'SHORT' && r.body.position.quantity === 15000, 'flip long→short = 2 fills', r.body);
const closedId = r.body.trades[0].positionId;
ok(await sql(`SELECT status FROM positions WHERE id=${closedId}`) === 'CLOSED', 'old position CLOSED');
q = await quote('USD/JPY');
r = await api('POST', '/orders', T, { symbol: 'USD-JPY', side: 'SELL', type: 'MARKET', quantity: 100000, leverage: 20 });
ok(r.status === 201 && Math.abs(r.body.position.marginUsed - 100000 / 20) < 1, 'USD/JPY margin in USD (100k USD /20 = 5000)', r.body.position);
ok(Math.abs(r.body.trades[0].fee - 100) < 0.5, 'USD/JPY fee converted to USD (~$100)', r.body.trades[0]);
await ledgerCheck(demoId, 'after FX');

console.log('\n— limit orders');
q = await quote('ETH/USD');
const farPrice = Math.round(q.bid * 0.5 * 100) / 100;
r = await api('POST', '/orders', T, { symbol: 'ETH-USD', side: 'BUY', type: 'LIMIT', quantity: 2, limitPrice: farPrice });
ok(r.status === 201 && r.body.order.status === 'OPEN' && r.body.order.reservedAmount > 0, 'GTC limit rests OPEN with reserve', r.body.order);
const limitId = r.body.order.id;
s = await api('GET', '/portfolio/summary', T);
ok(Math.abs(s.body.ordersReserved - r.body.order.reservedAmount) < 1e-6, 'summary shows order reserve');
await ledgerCheck(demoId, 'with open limit');
r = await api('DELETE', `/orders/${limitId}`, T);
ok(r.status === 200 && r.body.order.status === 'CANCELLED', 'cancel limit', r.body);
r = await api('DELETE', `/orders/${limitId}`, T);
ok(r.status === 422 && r.body.error === 'ORDER_NOT_CANCELLABLE', 'cancel twice → 422');
await ledgerCheck(demoId, 'after cancel');
r = await api('POST', '/orders', T, { symbol: 'ETH-USD', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: farPrice, timeInForce: 'IOC' });
ok(r.status === 201 && r.body.order.status === 'EXPIRED', 'IOC non-marketable expires', r.body.order);
q = await quote('ETH/USD');
r = await api('POST', '/orders', T, { symbol: 'ETH-USD', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: Math.round(q.ask * 1.05 * 100) / 100 });
ok(r.status === 201 && r.body.order.status === 'FILLED' && r.body.order.avgFillPrice <= q.ask * 1.01, 'marketable limit fills at market, not limit', r.body.order);
r = await api('POST', '/orders', T, { symbol: 'ETH-USD', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: 1234.567 });
ok(r.status === 422 && r.body.error === 'INVALID_PRICE', 'off-tick limit price rejected');

// Risk engine fill: a SOL buy limit 1 tick under the ask rests, then fills
// when the random walk dips. The walk can drift up for a while, so an order
// that hasn't filled in 15s is cancelled and re-rested under the new ask.
// One that fills on arrival (the ask moved under it first) doesn't count.
const restSolLimit = async () => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const sq = await quote('SOL/USD');
    const res = await api('POST', '/orders', T, { symbol: 'SOL-USD', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: Number((sq.ask - 0.01).toFixed(2)) });
    if (res.body.order?.status === 'OPEN') return res.body.order;
  }
  return null;
};
let solLimit = await restSolLimit();
let filled = null;
for (let i = 1; i <= 180 && solLimit && !filled; i++) {
  await sleep(500);
  const o = (await api('GET', `/orders/${solLimit.id}`, T)).body;
  if (o.order.status === 'FILLED') filled = o;
  else if (i % 30 === 0 && (await api('DELETE', `/orders/${solLimit.id}`, T)).status === 200) solLimit = await restSolLimit();
}
ok(filled && filled.order.avgFillPrice <= solLimit.limitPrice && filled.order.reservedAmount === 0, 'risk engine fills resting limit at limit or better', filled?.order ?? solLimit);
ok(wsEvents.some((e) => e.event === 'order_filled' && e.data.order.id === solLimit?.id), 'ws: order_filled event for engine fill');
await ledgerCheck(demoId, 'after engine fill');

console.log('\n— idempotency + signals');
const cid = `test-${Date.now()}`;
const body = { symbol: 'GBP-USD', side: 'BUY', type: 'MARKET', quantity: 1000, clientOrderId: cid };
const [a, b] = await Promise.all([api('POST', '/orders', T, body), api('POST', '/orders', T, body)]);
ok([a.status, b.status].sort().join() === '200,201' && a.body.order.id === b.body.order.id, 'parallel same clientOrderId → one order', [a.status, b.status]);
ok(Number(await sql(`SELECT COUNT(*) FROM orders WHERE client_order_id='${cid}'`)) === 1, 'only one row for clientOrderId');
// A HOLD signal can't be traded, so look for a BUY/SELL across the forex
// pairs and timeframes (the simulated market decides which, if any).
let sg = null;
let sigSymbol = 'EUR-USD';
search: for (const symbol of ['EUR-USD', 'GBP-USD', 'USD-JPY']) {
  for (const timeframe of ['1h', '5m', '1m', '1D']) {
    const res = await api('POST', '/signals/generate', T, { symbol, timeframe, force: true });
    if (res.status !== 200 && res.status !== 201) continue;
    if (!sg || sg.direction === 'HOLD') { sg = res.body.signal; sigSymbol = symbol; }
    if (sg.direction !== 'HOLD') break search;
  }
}
ok(Boolean(sg), 'signal generated', sg);
const sigSide = sg.direction === 'HOLD' ? 'BUY' : sg.direction;
r = await api('POST', '/orders', T, { symbol: sigSymbol, side: sigSide, type: 'MARKET', quantity: 1000, signalId: sg.id });
ok(r.status === 422 && (r.body.error === 'CONFIRMATION_REQUIRED'), 'signal order needs confirmed', r.body);
r = await api('POST', '/orders', T, { symbol: 'BTC-USD', side: sigSide, type: 'MARKET', quantity: 0.01, signalId: sg.id, confirmed: true });
ok(r.status === 422 && r.body.error === 'SIGNAL_MISMATCH', 'signal for other asset rejected', r.body);
if (sg.direction !== 'HOLD') {
  r = await api('POST', '/orders', T, { symbol: sigSymbol, side: sg.direction, type: 'MARKET', quantity: 1000, signalId: sg.id, confirmed: true });
  ok(r.status === 201 && r.body.order.signalId === sg.id, `confirmed ${sg.direction} signal order placed`, r.body);
} else console.log('  (every pair and timeframe gave HOLD; skipped confirmed-placement check)');

console.log('\n— position management');
const solPos = filled.position;
q = await quote('SOL/USD');
r = await api('PATCH', `/portfolio/positions/${solPos.id}`, T, { stopLoss: Number((q.bid + 1).toFixed(2)) });
ok(r.status === 422 && r.body.error === 'INVALID_PROTECTION', 'SL above bid for long rejected', r.body);
r = await api('PATCH', `/portfolio/positions/${btcPos.id}`, T, { takeProfit: null });
ok(r.status === 200 && r.body.position.takeProfit === null && r.body.position.stopLoss !== null, 'clear TP keeps SL', r.body);
r = await api('POST', `/portfolio/positions/${btcPos.id}/close`, T, { quantity: 0.25 });
ok(r.status === 201 && r.body.position.quantity === 0.5 && r.body.trades[0].realizedPnl !== 0, 'partial close realises P&L', r.body);
r = await api('POST', `/portfolio/positions/${btcPos.id}/close`, T, {});
ok(r.status === 201 && r.body.position.status === 'CLOSED', 'full close', r.body.position);
r = await api('POST', `/portfolio/positions/${btcPos.id}/close`, T, {});
ok(r.status === 422 && r.body.error === 'POSITION_CLOSED', 'close twice → 422');
// SL trigger: SOL SL a tick under the bid. If the walk drifts up instead,
// trail it to a tick under the new bid every 10s until it triggers.
const tightenSl = async () => {
  const sq = await quote('SOL/USD');
  await api('PATCH', `/portfolio/positions/${solPos.id}`, T, { stopLoss: Number((sq.bid - 0.01).toFixed(2)) });
};
await tightenSl();
let slClosed = false;
for (let i = 1; i <= 180 && !slClosed; i++) {
  await sleep(500);
  slClosed = await sql(`SELECT status FROM positions WHERE id=${solPos.id}`) === 'CLOSED';
  if (!slClosed && i % 20 === 0) await tightenSl();
}
ok(slClosed && await sql(`SELECT source FROM orders WHERE position_id=${solPos.id} ORDER BY id DESC LIMIT 1`) === 'STOP_LOSS', 'stop-loss triggered by risk engine');
ok(wsEvents.some((e) => e.event === 'position_closed' && e.data.reason === 'STOP_LOSS'), 'ws: position_closed event');
await ledgerCheck(demoId, 'after closes');

console.log('\n— history endpoints');
r = await api('GET', '/portfolio/positions?status=CLOSED&limit=2', T);
ok(r.status === 200 && r.body.items.length === 2 && r.body.nextCursor, 'closed positions paged', r.body);
const r2 = await api('GET', `/portfolio/positions?status=CLOSED&limit=2&cursor=${r.body.nextCursor}`, T);
ok(r2.body.items.every((p) => p.id < r.body.nextCursor), 'cursor works');
r = await api('GET', '/portfolio/positions', T);
ok(r.body.items.every((p) => typeof p.unrealizedPnl === 'number' && p.markPrice > 0), 'open positions marked to market', r.body.items[0]);
r = await api('GET', '/portfolio/trades?symbol=BTC-USD', T);
ok(r.body.items.length === 4 && r.body.items.every((t) => t.symbol === 'BTC/USD'), 'trades filtered by symbol', r.body.items.length);
r = await api('GET', '/portfolio/transactions?type=FEE&limit=5', T);
ok(r.body.items.length === 5 && r.body.items.every((t) => t.type === 'FEE' && t.amount < 0), 'ledger filtered by type');
r = await api('GET', '/orders?status=CANCELLED', T);
ok(r.body.items.length >= 1 && r.body.items.every((o) => o.status === 'CANCELLED'), 'orders filtered by status', r.body.items.map((o) => o.status));
s = (await api('GET', '/portfolio/summary', T)).body;
ok(Math.abs(s.equity - (s.balance + s.unrealizedPnl)) < 1e-6 && s.realizedPnl !== 0 && s.feesPaid > 0, 'summary consistent', s);
const otherUser = await api('POST', '/auth/register', null, { email: `e2e-b-${stamp}@example.test`, password: 'E2e-pass-123', displayName: 'E2E other' });
const T2 = otherUser.body.accessToken;
ok((await api('GET', `/orders/${solLimit.id}`, T2)).status === 404, "another user's order is 404");
ok((await api('POST', `/portfolio/positions/${closedId}/close`, T2, {})).status === 404, "another user's position is 404");

console.log('\n— concurrency: 20 parallel buys, money for 3');
const u2 = otherUser.body.user.id;
const startBal = Number(await sql(`SELECT balance FROM wallets WHERE user_id=${u2}`));
q = await quote('ETH/USD');
const qty = Math.floor(((startBal * 0.3) / q.ask) * 10000) / 10000;
const results = await Promise.all(Array.from({ length: 20 }, () => api('POST', '/orders', T2, { symbol: 'ETH-USD', side: 'BUY', type: 'MARKET', quantity: qty })));
const okCount = results.filter((x) => x.status === 201).length;
const codes = [...new Set(results.filter((x) => x.status !== 201).map((x) => x.body.error))];
ok(okCount === 3 && codes.join() === 'INSUFFICIENT_FUNDS', `exactly 3 filled (${okCount}), rest INSUFFICIENT_FUNDS`, codes);
const [b2, r2b] = (await sql(`SELECT balance, reserved FROM wallets WHERE user_id=${u2}`)).split('\t').map(Number);
ok(r2b <= b2 && b2 > 0, `no overdraw (balance ${b2}, reserved ${r2b})`);
await ledgerCheck(u2, 'concurrency user');
// parallel mixed: limit orders + cancels + closes
const pos2 = (await api('GET', '/portfolio/positions', T2)).body.items[0];
const mixed = await Promise.all([
  api('POST', `/portfolio/positions/${pos2.id}/close`, T2, { quantity: qty }),
  api('POST', `/portfolio/positions/${pos2.id}/close`, T2, { quantity: qty }),
  api('POST', '/orders', T2, { symbol: 'ETH-USD', side: 'SELL', type: 'MARKET', quantity: qty }),
  api('POST', '/orders', T2, { symbol: 'EUR-USD', side: 'BUY', type: 'MARKET', quantity: 10000, leverage: 30 }),
  api('POST', '/orders', T2, { symbol: 'EUR-USD', side: 'SELL', type: 'MARKET', quantity: 10000, leverage: 30 }),
]);
ok(mixed.every((x) => [201, 422].includes(x.status)), 'mixed parallel ops: no 500s', mixed.map((x) => x.status + ' ' + (x.body.error ?? '')));
await ledgerCheck(u2, 'after mixed parallel');

console.log('\n— stop-out + negative balance protection');
r = await api('POST', '/orders', T2, { symbol: 'GBP-USD', side: 'BUY', type: 'MARKET', quantity: 100000, leverage: 30 });
ok(r.status === 201, 'open 100k GBP/USD at 30x', r.body);
const gbpPos = r.body.position;
// Simulate a crash: pretend the entry was far above the market (loss > balance).
await sql(`UPDATE positions SET avg_entry_price = avg_entry_price * 2.5 WHERE id=${gbpPos.id}`);
let stopped = false;
for (let i = 0; i < 20 && !stopped; i++) {
  await sleep(500);
  stopped = await sql(`SELECT status FROM positions WHERE id=${gbpPos.id}`) === 'CLOSED';
}
ok(stopped && await sql(`SELECT source FROM orders WHERE position_id=${gbpPos.id} ORDER BY id DESC LIMIT 1`) === 'SYSTEM', 'stop-out closed the position (source SYSTEM)');
const bal2 = Number(await sql(`SELECT balance FROM wallets WHERE user_id=${u2}`));
ok(bal2 >= 0, `balance not negative (${bal2})`);
ok(Number(await sql(`SELECT COUNT(*) FROM wallet_transactions WHERE user_id=${u2} AND tx_type='ADJUSTMENT'`)) >= 1, 'negative balance protection ledger row');
await ledgerCheck(u2, 'after stop-out');

ws.close();
await closePool();
console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
