/**
 * Account events (order filled / cancelled / rejected, position closed …).
 * Emitted only AFTER the database transaction commits, and relayed to the
 * user's authenticated WebSocket connections by ws/marketSocket.js.
 *
 *   tradingEvents.emit('account', userId, { event: 'order_filled', data })
 */
import { EventEmitter } from 'node:events';

export const tradingEvents = new EventEmitter();
tradingEvents.setMaxListeners(100);

export const emitAccount = (userId, event, data) => tradingEvents.emit('account', Number(userId), { event, data });
