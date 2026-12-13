/**
 * Browser end-to-end test of the trading terminal (Playwright, Chromium).
 *
 *   # API + client running (npm run dev at the repo root), then:
 *   npm i --no-save playwright && npx playwright install chromium   # once
 *   npm run test:ui                                                 # in client/
 *
 * E2E_BASE_URL  default http://localhost:5173 (use http://localhost:4100 when the API serves the build)
 * E2E_SCREENSHOTS  folder for screenshots (default: e2e/screenshots)
 * PLAYWRIGHT_MODULE  path to an already-installed playwright package (optional)
 *
 * Registers a fresh account through the sign-up form each run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let pw;
try {
  pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
} catch {
  console.error('Playwright is not installed. Run: npm i --no-save playwright && npx playwright install chromium');
  process.exit(1);
}
const { chromium } = pw.default ?? pw;

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.env.E2E_SCREENSHOTS || path.join(here, 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const URL = (process.env.E2E_BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
let pass = 0, fail = 0;
const ok = (c, label, extra = '') => { c ? pass++ : fail++; console.log(c ? '  ✔' : '  ✘', label, c ? '' : extra); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(String(e)));
// The API limits requests per IP per minute (RATE_LIMIT_MAX); one run uses
// roughly half of the default budget, so back-to-back runs can hit it.
let rateLimited = 0;
page.on('response', (r) => r.status() === 429 && rateLimited++);
process.on('exit', () => {
  if (rateLimited) console.log(`\n  ! ${rateLimited} request(s) were rate limited (HTTP 429). Wait a minute or raise RATE_LIMIT_MAX on the server, then rerun.`);
});
const shot = (name, opts = {}) => page.screenshot({ path: `${OUT}/${name}.png`, ...opts });

// Login form validation
await page.goto(`${URL}/login`);
await page.getByRole('heading', { name: 'Sign in' }).waitFor();
await page.getByRole('button', { name: 'Sign in' }).click();
ok(await page.getByText('Enter a valid email address').isVisible(), 'login: inline email error');
await page.getByLabel('Email').fill(`nobody-${stamp}@example.test`);
await page.getByLabel('Password').fill('wrong-password1');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.getByRole('alert').waitFor();
ok(/invalid|incorrect/i.test(await page.getByRole('alert').innerText()), 'login: server error shown', await page.getByRole('alert').innerText());
await shot('01-login');

// Register validation
await page.goto(`${URL}/register`);
await page.getByLabel('Password').fill('short');
await page.getByRole('button', { name: 'Create account' }).click();
ok(await page.getByText('At least 8 characters').isVisible(), 'register: password rule shown');

// Demo button signs in – or is hidden where there is no demo account (SEED_DEMO_USER=false)
const demoAvailable = await page.evaluate(() => fetch('/api/auth/demo').then((r) => r.json()).then((d) => d.available));
await page.goto(`${URL}/login`);
if (demoAvailable) {
  await page.getByRole('button', { name: 'Use the demo account' }).click();
  await page.getByRole('heading', { name: 'BTC/USD' }).waitFor({ timeout: 15000 });
  ok(true, 'demo account sign-in');
  await page.getByRole('button', { name: /Sign out/ }).click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
} else {
  await page.waitForLoadState('networkidle');
  ok(!(await page.getByRole('button', { name: 'Use the demo account' }).isVisible()), 'no demo account: demo button hidden');
}

// Register a fresh account (clean state for the rest of the run)
await page.goto(`${URL}/register`);
await page.getByLabel('Display name').fill('UI Test');
await page.getByLabel('Email').fill(`e2e-ui-${stamp}@example.test`);
await page.getByLabel('Password').fill('E2e-pass-123');
await page.getByRole('button', { name: 'Create account' }).click();
await page.getByRole('heading', { name: 'BTC/USD' }).waitFor({ timeout: 15000 });
ok(true, 'register through the form');
await page.waitForTimeout(2500);
ok(await page.getByText('Live', { exact: true }).isVisible(), 'websocket connected');
ok(await page.locator('canvas').count() > 0, 'chart canvas rendered');
await shot('02-terminal');

// Reload keeps the session (refresh cookie)
await page.reload();
await page.getByRole('heading', { name: 'BTC/USD' }).waitFor({ timeout: 15000 });
ok(true, 'session survives reload');

// Watchlist: star SOL/USD, it shows under the Watchlist tab, and stays after a reload
await page.getByRole('button', { name: 'Add SOL/USD to watchlist' }).click();
await page.getByRole('tab', { name: /Watchlist/ }).click();
ok(await page.getByRole('button', { name: /^SOL\/USD/ }).isVisible(), 'watchlist: starred market listed');
await page.waitForTimeout(500);
await page.reload();
await page.getByRole('tab', { name: /Watchlist/ }).click();
ok(await page.getByRole('button', { name: 'Remove SOL/USD from watchlist' }).isVisible(), 'watchlist: saved on the server');
await page.getByRole('tab', { name: /All markets/ }).click();

// Switch to EUR/USD via the market list
await page.getByRole('button', { name: /^EUR\/USD/ }).click();
await page.getByRole('heading', { name: 'EUR/USD' }).waitFor();
ok(await page.getByText('Leverage', { exact: true }).isVisible(), 'FX ticket shows leverage');

// Ticket validation: off-step quantity
const qtyInput = page.getByLabel(/Quantity \(EUR\)/);
await qtyInput.fill('500');
ok(await page.getByText('Minimum is 1000').isVisible(), 'ticket: below-minimum quantity error');
ok(await page.getByRole('button', { name: /^Buy EUR/ }).isDisabled(), 'ticket: submit disabled while invalid');
await qtyInput.fill('10000');

// Generate an AI signal and use it. A HOLD signal can't be traded, so try
// the other timeframes until one gives BUY or SELL.
const sigPanel = page.locator('section', { has: page.getByRole('heading', { name: 'AI signal' }) });
let dirText = 'HOLD';
for (const tf of ['1h', '5m', '1m', '1D']) {
  await sigPanel.getByRole('radio', { name: tf }).click();
  const generated = page.waitForResponse((r) => r.url().includes('/api/signals/generate') && r.request().method() === 'POST', { timeout: 20000 });
  await sigPanel.getByRole('button', { name: /Generate|Refresh/ }).click();
  await generated;
  await sigPanel.locator('article').waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);
  dirText = (await sigPanel.locator('article header span').first().innerText()).trim();
  console.log(`    signal direction (${tf}):`, dirText);
  if (dirText !== 'HOLD') break;
}
await shot('03-signal');
const useBtn = sigPanel.getByRole('button', { name: /Use in order ticket/ });
if (await useBtn.isEnabled()) {
  await useBtn.click();
  await page.getByText(/Prefilled from AI signal/).waitFor({ timeout: 5000 });
  ok(true, 'ticket prefilled from signal');
  await page.getByRole('button', { name: new RegExp(`^${dirText === 'BUY' ? 'Buy' : 'Sell'} EUR`) }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await dialog.getByText('Free margin after').waitFor({ timeout: 10000 });
  const confirm = dialog.getByRole('button', { name: /Confirm/ });
  ok(await confirm.isDisabled(), 'signal order: confirm disabled until acknowledged');
  await shot('04-confirm-signal');
  await dialog.getByRole('checkbox').check();
  ok(await confirm.isEnabled(), 'confirm enabled after acknowledgement');
  await confirm.click();
  await page.getByRole('status').filter({ hasText: /filled/ }).first().waitFor({ timeout: 10000 });
  ok(true, 'signal order filled (toast)');
} else {
  console.log('    (HOLD/inactive signal – manual order instead)');
}

// Plain market buy EUR/USD with confirmation (a SELL signal left the ticket on Sell)
await page.getByRole('radio', { name: 'Sell' }).click();
await page.getByRole('radio', { name: 'Buy' }).click();
await page.waitForTimeout(300);
ok(!(await page.getByRole('dialog').isVisible()), 'switching side does not submit the ticket');
await qtyInput.fill('20000');
await page.getByRole('button', { name: /^Buy EUR/ }).click();
let dialog = page.getByRole('dialog');
await dialog.getByText('Free margin after').waitFor({ timeout: 10000 });
await dialog.getByRole('button', { name: /Confirm buy/ }).click();
await page.getByRole('status').filter({ hasText: /BUY 20,000 EUR\/USD filled/ }).waitFor({ timeout: 10000 });
ok(true, 'market buy filled');
ok((await page.getByRole('spinbutton', { name: 'Stop-loss' }).inputValue()) === '' && (await page.getByRole('spinbutton', { name: 'Take-profit' }).inputValue()) === '', 'SL/TP cleared after an order');

// Limit order far away → open orders → cancel
await page.getByRole('radio', { name: 'Limit' }).click();
await page.getByLabel(/Limit price/).fill('1.00000');
await page.getByRole('button', { name: /Buy EUR.*limit/ }).click();
dialog = page.getByRole('dialog');
await dialog.getByText(/rest until the market reaches your price/).waitFor({ timeout: 10000 });
await dialog.getByRole('button', { name: /Confirm buy/ }).click();
await page.getByRole('status').filter({ hasText: /placed/ }).first().waitFor({ timeout: 10000 });
await page.getByRole('tab', { name: /Open orders/ }).click();
await page.getByRole('button', { name: 'Cancel', exact: true }).first().waitFor();
await shot('05-open-orders');
await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
await page.getByRole('status').filter({ hasText: /Cancelled/ }).first().waitFor({ timeout: 10000 });
ok(true, 'limit order placed and cancelled');

// Positions: edit SL invalid → error; then partial close
await page.getByRole('tab', { name: /Positions/ }).click();
const eurRow = page.locator('tr', { hasText: 'EUR/USD' }).first();
await eurRow.waitFor();
await eurRow.getByRole('button', { name: /Edit stop-loss/ }).click();
dialog = page.getByRole('dialog');
const side = (await eurRow.locator('td').nth(1).innerText()).trim();
await dialog.getByLabel('Stop-loss').fill(side === 'LONG' ? '1.9' : '0.5');
ok(await dialog.getByText(/current price/).first().isVisible(), 'SL on wrong side flagged inline');
await dialog.getByLabel('Stop-loss').fill(side === 'LONG' ? '1.00000' : '1.30000');
await dialog.getByRole('button', { name: 'Save' }).click();
await page.getByRole('status').filter({ hasText: /Updated SL\/TP/ }).first().waitFor({ timeout: 10000 });
ok(true, 'SL saved');
await shot('06-positions');
await eurRow.getByRole('button', { name: /Close/ }).click();
dialog = page.getByRole('dialog');
await dialog.getByRole('button', { name: '50%' }).click();
await shot('07-close-modal');
await dialog.getByRole('button', { name: /at market/ }).click();
await page.getByRole('status').filter({ hasText: /Closed/ }).first().waitFor({ timeout: 10000 });
ok(true, 'partial close');

// Spot sell more than held is blocked client-side
await page.getByRole('button', { name: /^SOL\/USD/ }).click();
await page.getByRole('heading', { name: 'SOL/USD' }).waitFor();
await page.getByRole('radio', { name: 'Sell' }).click();
await page.getByLabel(/Quantity \(SOL\)/).fill('100000');
ok(await page.getByText(/spot can't be sold short|You hold/).first().isVisible(), 'spot oversell blocked inline');

// Pages
await page.getByRole('link', { name: 'Portfolio' }).click();
await page.getByText('Cumulative realised P&L').waitFor();
await page.waitForTimeout(1500);
await shot('08-portfolio', { fullPage: true });
ok(await page.getByText('Equity').first().isVisible(), 'portfolio summary');
await page.getByRole('link', { name: 'History' }).click();
await page.getByRole('tab', { name: 'Trades' }).click();
await page.locator('tbody tr').first().waitFor();
await page.getByRole('tab', { name: 'Wallet ledger' }).click();
await page.locator('tbody tr').first().waitFor();
await shot('09-ledger');
ok(await page.locator('tbody tr').count() > 5, 'ledger rows');
await page.getByRole('link', { name: 'Signals' }).click();
await page.locator('article').first().waitFor({ timeout: 10000 });
await shot('10-signals');
ok(true, 'signals page');

// Mobile layout
await page.setViewportSize({ width: 390, height: 844 });
await page.getByRole('link', { name: 'Terminal' }).click();
await page.getByRole('combobox', { name: 'Market' }).waitFor();
await page.waitForTimeout(1000);
await shot('11-mobile', { fullPage: true });
ok(true, 'mobile terminal');

// Logout
await page.setViewportSize({ width: 1600, height: 950 });
await page.getByRole('button', { name: /Sign out/ }).click();
await page.getByRole('heading', { name: 'Sign in' }).waitFor();
await page.goto(`${URL}/portfolio`);
await page.getByRole('heading', { name: 'Sign in' }).waitFor();
ok(true, 'logout → protected route redirects to login');

const relevant = consoleErrors.filter((e) => !/401|Failed to load resource/.test(e));
ok(relevant.length === 0, 'no console errors', relevant.slice(0, 5).join('\n'));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
