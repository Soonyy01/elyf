// Browser test: real Chromium (Playwright) with an injected EIP-1193 wallet that signs messages and transactions with
// real secp256k1 keys, against the mock Elysium chain. Exercises every wallet flow of the website.
// Run: node test/browser.mjs   (needs Playwright; skipped if it is not installed)
import { spawn, execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createMockChain } from './mockchain.mjs';
import { privToAddress, signPersonal, signLegacyTx } from '../lib/secp.js';

let pw;
try { pw = (await import('playwright')).default; } catch {
  try { pw = createRequire(execSync('npm root -g').toString().trim() + '/')('playwright'); } catch { console.log('Playwright is not installed; browser test skipped.'); process.exit(0); }
}

const P = { app: 18911, rpc: 18912 };
const C = { identity: '0x' + '11'.repeat(20), reputation: '0x' + '22'.repeat(20), credit: '0x' + '33'.repeat(20), payments: '0x' + '44'.repeat(20) };
const DB = '/tmp/elyf-browser.db';
for (const s of ['', '-wal', '-shm']) rmSync(DB + s, { force: true });
const keys = { owner: '0x' + 'a1'.repeat(32), agent: '0x' + 'a2'.repeat(32), payer: '0x' + 'b1'.repeat(32) };
const addr = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, privToAddress(v).toLowerCase()]));
const keyOf = Object.fromEntries(Object.entries(keys).map(([k, v]) => [addr[k], v]));
let passed = 0; const ok = (m) => { passed++; console.log('  ✓', m); };

const chain = createMockChain(C); await chain.listen(P.rpc);
const app = spawn(process.execPath, ['server.js'], { env: { ...process.env, ENV_FILE: '/nonexistent', PORT: String(P.app), PUBLIC_URL: `http://localhost:${P.app}`, DB_PATH: DB,
  RPC_URL: `http://localhost:${P.rpc}`, IDENTITY_ADDRESS: C.identity, REPUTATION_ADDRESS: C.reputation, CREDIT_ADDRESS: C.credit, PAYMENTS_ADDRESS: C.payments, START_BLOCK: '900', CONFIRMATIONS: '0', POLL_MS: '300' }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; app.stdout.on('data', (d) => (logs += d)); app.stderr.on('data', (d) => (logs += d));
const BASE = `http://localhost:${P.app}`;
for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/healthz'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
const api = async (p) => (await fetch(BASE + p)).json();
async function until(fn, label, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return; } catch {} await new Promise((r) => setTimeout(r, 250)); } throw new Error('Timed out: ' + label); }

// ---- injected wallet ----
let current = addr.owner;
async function wallet(method, params) {
  switch (method) {
    case 'eth_requestAccounts': case 'eth_accounts': return [current];
    case 'wallet_switchEthereumChain': case 'wallet_addEthereumChain': return null;
    case 'personal_sign': { const [msg, who] = params; if (who.toLowerCase() !== current) throw new Error('Wrong account selected'); return signPersonal(msg, keyOf[current]); }
    case 'eth_sendTransaction': {
      const t = params[0]; if (t.from.toLowerCase() !== current) throw new Error('Transaction from an account that is not selected');
      const nonce = BigInt(await chain.handle('eth_getTransactionCount', [current, 'pending']));
      const { raw } = signLegacyTx({ nonce, gasPrice: 100000000n, gas: 300000n, to: t.to, value: BigInt(t.value || '0x0'), data: t.data || '0x', chainId: 99901 }, keyOf[current]);
      return chain.handle('eth_sendRawTransaction', [raw]);
    }
    default: return chain.handle(method, params);
  }
}

const browser = await pw.chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.exposeFunction('__elyfWallet', (m, p) => wallet(m, p));
await page.addInitScript(() => { window.ethereum = { isMetaMask: true, request: ({ method, params }) => window.__elyfWallet(method, params || []), on() {}, removeListener() {} }; });
const submit = () => page.click('#dlg form > div:last-child .btn:not([data-x])');

try {
  console.log('Owner signs in and registers an agent');
  await page.goto(BASE + '/app'); await page.click('#signin');
  await page.waitForSelector('#appview:not([hidden])'); assert.ok((await page.textContent('#who')).startsWith(addr.owner.slice(0, 6))); ok('wallet sign-in (EIP-191) from the browser');
  await page.click('#new'); await page.fill('#rn', 'Indexer Prime'); await page.fill('#rd', 'Indexes Elysium events and sells them over x402.');
  await page.fill('input[name=sn0]', 'events'); await page.fill('input[name=se0]', 'https://api.example.com/events'); await page.fill('input[name=sp0]', '0.001 HYPE');
  await submit();
  await page.waitForSelector('#bw', { timeout: 40000 });
  const reg = chain.st.sent.find((t) => t.to === C.identity); assert.equal(reg.from, addr.owner); assert.equal(reg.chainId, 99901);
  const p1 = await api('/api/agents/1'); assert.equal(p1.identity.registration.name, 'Indexer Prime'); assert.equal(p1.identity.registration_linked, true);
  ok('register(string) sent from the owner; hosted registration file linked to agent #1');

  console.log('Agent wallet signs the binding, owner submits it');
  await page.fill('#bw', addr.agent); await page.click('#bh'); await page.waitForSelector('#bstep:not([hidden])');
  current = addr.agent; await page.click('#bsign'); await until(async () => (await page.inputValue('#bs')).length === 132, 'binding signature');
  current = addr.owner; await submit();
  await until(async () => (await api('/api/agents/1')).ownership.wallet === addr.agent, 'wallet bound');
  assert.equal(chain.st.errors.length, 0, chain.st.errors.join(', ')); ok('binding signature verified by the chain; wallet bound');

  console.log('Payer pays, vouches and reviews on the profile page');
  current = addr.payer; await page.goto(BASE + '/agent/1'); await page.waitForSelector('#b-pay');
  await page.click('#b-pay'); await page.fill('#pa', '0.5'); await submit();
  await until(async () => (await api('/api/agents/1')).trust.facts.independent_income_hype === 0.5, 'payment indexed'); ok('Pay → ElyfPayments.pay with 0.5 HYPE → independent income');
  await page.click('#b-vouch'); await page.fill('#va', '3'); await submit();
  await until(async () => (await api('/api/agents/1')).credit.line_hype === 3, 'vouch indexed'); ok('Vouch with 3 HYPE → credit line 3 HYPE');
  await page.click('#b-fb'); await page.fill('#fs', '90'); await page.fill('#fc', 'Fast and accurate.'); await submit();
  await until(async () => (await api('/api/agents/1')).feedback.verified_count === 1, 'feedback indexed'); ok('feedback recorded and marked verified (author paid the agent)');

  console.log('Owner lends to the pool');
  current = addr.owner; await page.goto(BASE + '/app#lend'); await page.waitForSelector('#dep');
  await page.fill('#da', '10'); await page.click('#dep button');
  await until(async () => (await api('/api/pool')).liquidity_hype === 10, 'deposit indexed'); ok('deposit() with 10 HYPE');

  console.log('Agent signs in, borrows and repays');
  await page.click('#logout'); await page.waitForSelector('#gate:not([hidden])');
  current = addr.agent; await page.click('#signin'); await page.waitForSelector('#appview:not([hidden])');
  await page.goto(BASE + '/app#borrow'); await page.waitForSelector('#bf');
  await page.fill('#ba', '1'); await page.selectOption('#bd', '604800');
  await until(async () => (await page.textContent('#fee')).startsWith('Fee'), 'fee preview');
  await page.click('#bf button');
  await until(async () => (await api('/api/agents/1')).credit.open_loan !== null, 'loan indexed'); ok('borrow(1, 1 HYPE, 7 days) from the agent wallet, fee previewed');
  await page.goto(BASE + '/app#borrow'); await page.waitForSelector('#rp'); await page.click('#rp button');
  await until(async () => (await api('/api/agents/1')).trust.facts.loans_on_time === 1, 'repay indexed'); ok('repay() with principal + fee → on-time repayment');

  assert.equal(chain.st.errors.length, 0, chain.st.errors.join(', '));
  assert.deepEqual(pageErrors, []); ok('no reverted transactions and no page errors');
  const f = (await api('/api/agents/1')).trust; ok(`agent #1 Trust Score ${f.score} (${f.band})`);
  console.log(`\nALL ${passed} BROWSER CHECKS PASSED`);
} catch (e) {
  console.error('\nFAILED:', e.message, '\nchain errors:', chain.st.errors, '\npage errors:', pageErrors, '\n--- server log ---\n', logs.slice(-2000));
  await page.screenshot({ path: '/tmp/elyf-browser-fail.png' }).catch(() => {});
  process.exitCode = 1;
} finally { await browser.close(); app.kill(); chain.close(); }
