// End-to-end test: a mock Elysium RPC emits real Elyf contract events with HYPE amounts; the real server indexes them.
// Run: node test/e2e.mjs
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { encodeArgs, topic } from '../lib/chain.js';
import { privToAddress, signPersonal, recoverAddress, personalHash, rlp } from '../lib/secp.js';
import { keccak256, toHex, fromHex, selector } from '../lib/keccak.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = async (...a) => (await promisify(execFile)(...a)).stdout;
import { existsSync, readdirSync, mkdtempSync } from 'node:fs';

const P = { app: 18901, rpc: 18902 };
const DB = '/tmp/elyf-e2e.db';
for (const s of ['', '-wal', '-shm']) rmSync(DB + s, { force: true });
let passed = 0; const ok = (m) => { passed++; console.log('  ✓', m); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const IDENTITY = '0x' + '11'.repeat(20), REPUTATION = '0x' + '22'.repeat(20), CREDIT = '0x' + '33'.repeat(20), PAYMENTS = '0x' + '44'.repeat(20);
const H = (h) => BigInt(Math.round(h * 1e6)) * 10n ** 12n; // HYPE → wei
const ZERO32 = '0x' + '00'.repeat(32);
const K = (b) => '0x' + b.repeat(32);
const OWNER_K = K('a1'), AGENT_K = K('a2'), OWNER = privToAddress(OWNER_K).toLowerCase(), AGENT = privToAddress(AGENT_K).toLowerCase();
const addr = (b) => '0x' + b.repeat(20);
const P1 = addr('b1'), P2 = addr('b2'), BACKER = addr('c1'), LENDER = addr('d1'), STRANGER = addr('e1'), NEWOWNER = addr('f1'), AGENT3W = addr('a3'), PAYTO = addr('9a');
const t32 = (a) => '0x' + a.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const n32 = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');

// ---- mock chain ----
const chain = { block: 1000, logs: [], receipts: {}, txs: {}, base: Math.floor(Date.now() / 1000) - 600 };
let li = 0;
function emit(address, sig, topics, types = [], values = []) {
  chain.block += 1;
  const txh = '0x' + (++li).toString(16).padStart(64, '0');
  chain.logs.push({ address, topics: [topic(sig), ...topics], data: '0x' + encodeArgs(types, values), blockNumber: '0x' + chain.block.toString(16), transactionHash: txh, logIndex: '0x0' });
  return txh;
}
const pay = (from, to, hype) => emit(PAYMENTS, 'Paid(address,address,uint256,bytes32)', [t32(from), t32(to)], ['uint256', 'bytes32'], [H(hype), ZERO32]);
const match = (f, l) => {
  const as = Array.isArray(f.address) ? f.address.map((x) => x.toLowerCase()) : [f.address.toLowerCase()];
  if (!as.includes(l.address.toLowerCase())) return false;
  const fb = parseInt(f.fromBlock, 16), tb = parseInt(f.toBlock, 16), b = parseInt(l.blockNumber, 16); if (b < fb || b > tb) return false;
  return (f.topics || []).every((t, i) => t == null || (Array.isArray(t) ? t.map((x) => x.toLowerCase()).includes(l.topics[i]?.toLowerCase()) : t.toLowerCase() === l.topics[i]?.toLowerCase()));
};

// ---- minimal RLP decoding + "execution" of signed transactions sent by the keeper and the SDK ----
function rlpDecode(b, i = 0) {
  const p = b[i];
  if (p < 0x80) return [b.slice(i, i + 1), i + 1];
  if (p < 0xb8) return [b.slice(i + 1, i + 1 + p - 0x80), i + 1 + p - 0x80];
  if (p < 0xc0) { const ll = p - 0xb7, len = Number(BigInt('0x' + toHex(b.slice(i + 1, i + 1 + ll)).slice(2))); return [b.slice(i + 1 + ll, i + 1 + ll + len), i + 1 + ll + len]; }
  let len, start;
  if (p < 0xf8) { len = p - 0xc0; start = i + 1; } else { const ll = p - 0xf7; len = Number(BigInt('0x' + toHex(b.slice(i + 1, i + 1 + ll)).slice(2))); start = i + 1 + ll; }
  const out = []; let j = start; while (j < start + len) { const [x, n] = rlpDecode(b, j); out.push(x); j = n; } return [out, start + len];
}
const big = (b) => (b.length ? BigInt(toHex(b)) : 0n);
chain.nonces = {}; chain.sent = [];
function executeRaw(raw) {
  const [f] = rlpDecode(fromHex(raw));
  const [nonce, gasPrice, gas, toB, valueB, dataB, vB, rB, sB] = f;
  const v = big(vB), chainId = (v - 35n) / 2n, rec = Number((v - 35n) % 2n);
  const unsigned = rlp([big(nonce), big(gasPrice), big(gas), toB, big(valueB), dataB, chainId, 0n, 0n]);
  const from = recoverAddress(keccak256(unsigned), toHex(new Uint8Array([...rB.length < 32 ? new Uint8Array(32 - rB.length) : [], ...rB, ...(sB.length < 32 ? new Uint8Array(32 - sB.length) : []), ...sB, 27 + rec]))).toLowerCase();
  const to = toHex(toB).toLowerCase(), value = big(valueB), data = toHex(dataB), hash = toHex(keccak256(fromHex(raw)));
  chain.nonces[from] = (chain.nonces[from] || 0) + 1;
  const tx = { hash, from, to, value, data, chainId: Number(chainId) }; chain.sent.push(tx);
  chain.txs[hash] = { from, to, value: '0x' + value.toString(16) };
  const before = chain.logs.length;
  if (to === PAYMENTS && data.startsWith(selector('pay(address,bytes32)'))) {
    const payTo = '0x' + data.slice(10 + 24, 10 + 64), ref = '0x' + data.slice(74, 138);
    emit(PAYMENTS, 'Paid(address,address,uint256,bytes32)', [t32(from), t32(payTo)], ['uint256', 'bytes32'], [value, ref]);
  } else if (to === CREDIT && data.startsWith(selector('markDefault(uint256)'))) {
    const aid = BigInt('0x' + data.slice(10, 74)); emit(CREDIT, 'Defaulted(uint256,uint256,uint256)', [n32(aid)], ['uint256', 'uint256'], [H(1), H(1)]);
  }
  const logs = chain.logs.slice(before).map((l) => ({ ...l, transactionHash: hash }));
  chain.logs.splice(before, logs.length, ...logs);
  chain.receipts[hash] = { status: '0x1', blockNumber: '0x' + chain.block.toString(16), logs };
  return hash;
}
const LOANS = {}; // agentId -> [principalWei, feeWei, dueSec]
function ethCallMock({ to, data }) {
  const sel = data.slice(0, 10);
  if (sel === selector('walletBindingHash(uint256,address,uint256)')) return '0x' + 'ab'.repeat(32);
  if (sel === selector('gracePeriod()')) return n32(3 * 86400);
  if (sel === selector('loans(uint256)')) { const l = LOANS[Number(BigInt('0x' + data.slice(10)))] || [0n, 0n, 0]; return '0x' + encodeArgs(['uint256', 'uint256', 'uint256'], l); }
  return '0x' + '0'.repeat(64);
}
const rpcSrv = createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const { id, method, params } = JSON.parse(b); let result = null;
  if (method === 'eth_blockNumber') result = '0x' + chain.block.toString(16);
  else if (method === 'eth_getLogs') result = chain.logs.filter((l) => match(params[0], l));
  else if (method === 'eth_getBlockByNumber') result = { timestamp: '0x' + (chain.base + parseInt(params[0], 16) - 1000).toString(16) };
  else if (method === 'eth_getTransactionReceipt') result = chain.receipts[params[0]] || null;
  else if (method === 'eth_getTransactionByHash') result = chain.txs[params[0]] || null;
  else if (method === 'eth_call') result = ethCallMock(params[0]);
  else if (method === 'eth_getTransactionCount') result = '0x' + (chain.nonces[params[0].toLowerCase()] || 0).toString(16);
  else if (method === 'eth_gasPrice') result = '0x5f5e100';
  else if (method === 'eth_estimateGas') result = '0x30000';
  else if (method === 'eth_getBalance') result = '0x' + (10n ** 18n).toString(16);
  else if (method === 'eth_sendRawTransaction') result = executeRaw(params[0]);
  res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
}).listen(P.rpc);

const env = { ...process.env, ENV_FILE: '/nonexistent', PORT: String(P.app), PUBLIC_URL: `http://localhost:${P.app}`, DB_PATH: DB, RPC_URL: `http://localhost:${P.rpc}`,
  IDENTITY_ADDRESS: IDENTITY, REPUTATION_ADDRESS: REPUTATION, CREDIT_ADDRESS: CREDIT, PAYMENTS_ADDRESS: PAYMENTS, START_BLOCK: '900', CONFIRMATIONS: '0', POLL_MS: '300', REPORT_PAY_TO: PAYTO, REPORT_PRICE_HYPE: '0.001', SCORE_BACKING_FULL_HYPE: '500', SCORE_INCOME_FULL_HYPE: '500', SCORE_COVERED_FULL_HYPE: '50' };
const app = spawn(process.execPath, ['server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; app.stdout.on('data', (d) => (logs += d)); app.stderr.on('data', (d) => (logs += d));
const BASE = `http://localhost:${P.app}`;
for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/healthz'); break; } catch { await wait(100); } }
let cookie = '';
async function call(path, { body, headers = {}, method } = {}) {
  const r = await fetch(BASE + path, { method: method || (body !== undefined ? 'POST' : 'GET'), headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc?.startsWith('elyf_s=') && !sc.startsWith('elyf_s=;')) cookie = sc.split(';')[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, j, headers: r.headers };
}
const indexed = async () => { const target = chain.block; for (let i = 0; i < 60; i++) { const h = (await call('/healthz')).j; if (h.indexed_block >= target) return; await wait(150); } throw new Error('indexer did not catch up'); };

try {
  console.log('Pages & config');
  for (const p of ['/', '/agents', '/agent/1', '/app', '/docs', '/style.css', '/app.js', '/wallet.js', '/keccak.js', '/common.js', '/logo.png']) assert.equal((await call(p)).status, 200, p);
  ok('all pages and assets served');
  for (const p of ['/terms', '/privacy', '/robots.txt', '/sitemap.xml', '/og.png']) assert.equal((await call(p)).status, 200, p);
  const home = (await call('/')).j; assert.ok(home.includes(`<meta property="og:image" content="${BASE}/og.png">`)); assert.ok(!home.includes('%PUBLIC_URL%'));
  ok('terms, privacy, robots, sitemap; link-preview tags carry the public URL');
  const cfg = (await call('/api/config')).j; assert.equal(cfg.chain.id, 99901); assert.equal(cfg.currency.symbol, 'HYPE'); assert.equal(cfg.contracts.payments, PAYMENTS); assert.equal(cfg.score.components.reduce((s, c) => s + c.max, 0), 1000); ok('Elysium 99901, native HYPE, score components sum to 1000');

  console.log('Wallet sign-in');
  assert.equal((await call('/api/me')).status, 401);
  const { message } = (await call('/api/auth/nonce?address=' + OWNER)).j;
  assert.equal((await call('/api/auth/verify', { body: { message, signature: signPersonal(message, AGENT_K) } })).status, 401);
  const { message: m2 } = (await call('/api/auth/nonce?address=' + OWNER)).j;
  assert.equal((await call('/api/auth/verify', { body: { message: m2, signature: signPersonal(m2, OWNER_K) } })).status, 200);
  assert.equal((await call('/api/auth/verify', { body: { message: m2, signature: signPersonal(m2, OWNER_K) } })).status, 400, 'nonce reuse rejected');
  assert.equal((await call('/api/me')).j.address, OWNER); ok('EIP-191 sign-in: wrong signer rejected, nonce single-use, session works');

  console.log('Registration & identity');
  const reg = (await call('/api/registrations', { body: { data: { name: 'Indexer Prime', description: 'Indexes events', services: [{ name: 'events', endpoint: 'https://api.example.com/e', price: '0.01 USDC' }, { name: 'bad', endpoint: 'http://x' }] } } })).j;
  assert.ok(reg.uri.startsWith(`${BASE}/r/`));
  emit(IDENTITY, 'Registered(uint256,string,address)', [n32(1), t32(OWNER)], ['string'], [reg.uri]);
  emit(IDENTITY, 'AgentWalletSet(uint256,address)', [n32(1), t32(AGENT)]);
  const reg2 = (await call('/api/registrations', { body: { data: { name: 'Second Agent' } } })).j;
  emit(IDENTITY, 'Registered(uint256,string,address)', [n32(2), t32(OWNER)], ['string'], [reg2.uri]);
  emit(IDENTITY, 'Transfer(address,address,uint256)', [t32(OWNER), t32(NEWOWNER), n32(2)]);
  await indexed();
  let p = (await call("/api/agents/1")).j; if (!p.ownership) console.log(JSON.stringify(p).slice(0,500));
  assert.equal(p.ownership.wallet, AGENT); assert.equal(p.identity.registration_linked, true); assert.equal(p.identity.registration.name, 'Indexer Prime');
  assert.equal(p.identity.registration.endpoints.length, 1, 'non-https service dropped');
  const file = (await call(reg.uri.replace(BASE, ''))).j; assert.equal(file.registrations[0].agentId, 1); assert.equal(file.registrations[0].agentRegistry, `eip155:99901:${IDENTITY}`);
  ok('registered agent #1, wallet bound, hosted ERC-8004 file names its on-chain ID (linked)');
  const p2 = (await call('/api/agents/2')).j; assert.equal(p2.ownership.owner, NEWOWNER); assert.equal(p2.ownership.ownership_changes, 1); assert.equal(p2.ownership.history.length, 2);
  assert.equal((await call('/api/registrations', { body: { agent_id: 2, data: { name: 'Hijack' } } })).status, 403); ok('ownership transfer recorded; previous owner can no longer edit');
  assert.equal((await call('/api/registrations', { body: { agent_id: 1, data: { name: 'Indexer Prime v2', description: 'Updated' } } })).status, 200);
  assert.equal((await call('/api/agents/1')).j.identity.registration.name, 'Indexer Prime v2'); ok('owner edits hosted registration');

  console.log('Payments, credit, feedback → Trust Score');
  emit(CREDIT, 'Deposited(address,uint256,uint256)', [t32(LENDER)], ['uint256', 'uint256'], [H(1000), H(1000) * 1000000n]);
  emit(CREDIT, 'Vouched(uint256,address,uint256)', [n32(1), t32(BACKER)], ['uint256'], [H(100)]);
  emit(CREDIT, 'Vouched(uint256,address,uint256)', [n32(1), t32(OWNER)], ['uint256'], [H(50)]);
  const due = chain.base + 30 * 86400;
  emit(CREDIT, 'Borrowed(uint256,uint256,uint256,uint64)', [n32(1)], ['uint256', 'uint256', 'uint64'], [H(50), H(0.493151), due]);
  pay(P1, AGENT, 10); pay(P2, AGENT, 5);   // independent income
  pay(OWNER, AGENT, 20);                    // owner topping up: related
  pay(AGENT, STRANGER, 1); pay(STRANGER, AGENT, 1); // circular flow: excluded
  emit(CREDIT, 'Repaid(uint256,address,uint256,bool)', [n32(1), t32(AGENT)], ['uint256', 'bool'], [H(50.493151), true]);
  emit(REPUTATION, 'FeedbackGiven(uint256,address,uint8,string,bytes32,string)', [n32(1), t32(P1)], ['uint8', 'string', 'bytes32', 'string'], [90, 'data', ZERO32, 'Fast and accurate']);
  emit(REPUTATION, 'FeedbackGiven(uint256,address,uint8,string,bytes32,string)', [n32(1), t32(addr('ee'))], ['uint8', 'string', 'bytes32', 'string'], [10, 'spam', ZERO32, 'bad']);
  await indexed();
  p = (await call('/api/agents/1')).j; const f = p.trust.facts;
  assert.equal(f.independent_income_hype, 15); assert.equal(f.independent_payers, 2); ok('independent income = 15 HYPE from 2 payers (owner top-up and circular flow excluded)');
  assert.equal(f.independent_backing_hype, 100); assert.equal(f.independent_backers, 1); assert.equal(p.credit.line_hype, 150); ok('backing: 100 HYPE independent (owner backing excluded), line 150 HYPE');
  assert.equal(f.loans_on_time, 1); assert.equal(p.credit.open_loan, null); ok('loan repaid on time recorded');
  assert.equal(p.feedback.verified_count, 1); assert.equal(p.feedback.verified_average, 90); assert.equal(p.feedback.unverified_count, 1); ok('feedback: payer review verified, stranger review unverified, neither scored');
  const comp = Object.fromEntries(p.trust.components.map((c) => [c.key, c.points]));
  assert.ok(comp.backing > 0 && comp.repayment > 0 && comp.income > 0 && comp.covered === 0); assert.equal(p.trust.score, Object.values(comp).reduce((a, b) => a + b, 0));
  ok(`Trust Score ${p.trust.score} (${p.trust.band}) = ${JSON.stringify(comp)}`);

  console.log('Default: backers repay the pool');
  const reg3 = (await call('/api/registrations', { body: { data: { name: 'Risky Agent' } } })).j;
  emit(IDENTITY, 'Registered(uint256,string,address)', [n32(3), t32(STRANGER)], ['string'], [reg3.uri]);
  emit(IDENTITY, 'AgentWalletSet(uint256,address)', [n32(3), t32(AGENT3W)]);
  emit(CREDIT, 'Vouched(uint256,address,uint256)', [n32(3), t32(AGENT)], ['uint256'], [H(30)]); // agent #1's wallet backs agent #3
  emit(CREDIT, 'Vouched(uint256,address,uint256)', [n32(3), t32(BACKER)], ['uint256'], [H(10)]);
  emit(CREDIT, 'Borrowed(uint256,uint256,uint256,uint64)', [n32(3)], ['uint256', 'uint256', 'uint64'], [H(20), H(0.19726), chain.base]);
  emit(CREDIT, 'Defaulted(uint256,uint256,uint256)', [n32(3)], ['uint256', 'uint256'], [H(20.19726), H(20.19726)]);
  await indexed();
  const p3 = (await call('/api/agents/3')).j; assert.equal(p3.credit.defaulted, true); assert.equal(p3.credit.line_hype, 0); assert.equal(p3.trust.facts.defaults, 1); assert.equal(p3.trust.penalty, 300);
  ok('defaulted agent: line closed, penalty applied');
  p = (await call('/api/agents/1')).j; assert.ok(p.trust.facts.covered_for_others_hype > 15 && p.trust.components.find((c) => c.key === 'covered').points > 0); ok(`agent #1 credited for covering ${p.trust.facts.covered_for_others_hype.toFixed(2)} HYPE as a backer`);
  const pool = (await call('/api/pool')).j; assert.equal(pool.defaults, 1); assert.equal(pool.repaid, 1); assert.equal(pool.outstanding_hype, 0); ok(`pool: ${pool.liquidity_hype.toFixed(4)} HYPE liquidity, 1 repaid, 1 default`);

  console.log('Explorer & stats');
  const list = (await call('/api/agents?sort=score')).j; assert.equal(list.total, 3); assert.equal(list.items[0].id, 1);
  assert.equal((await call('/api/agents?q=indexer')).j.items[0].id, 1); assert.equal((await call('/api/agents?q=' + AGENT)).j.items[0].id, 1);
  const st = (await call('/api/stats')).j; assert.equal(st.agents, 3); assert.equal(st.verified_wallets, 2); ok('search by name and wallet, ranking, stats');
  const me = (await call('/api/me')).j; assert.equal(me.agents.length, 1); assert.equal(me.stakes[0].amount_hype, 50); assert.ok(me.lender.value_hype === 0); ok('my agents and my backing');

  console.log('x402 credit report (HYPE)');
  let r = await call('/api/v1/agents/1/report'); assert.equal(r.status, 402); const acc = r.j.accepts[0];
  assert.equal(acc.payTo, PAYTO); assert.equal(acc.network, 'eip155:99901'); assert.equal(acc.scheme, 'elysium-hype'); assert.equal(acc.asset, '0x0000000000000000000000000000000000000000'); assert.equal(acc.maxAmountRequired, '1000000000000000'); assert.equal(acc.extra.name, 'HYPE');
  const payTx = '0x' + 'fe'.repeat(32), blk = '0x' + chain.block.toString(16);
  chain.receipts[payTx] = { status: '0x1', blockNumber: blk, logs: [{ address: PAYMENTS, topics: [topic('Paid(address,address,uint256,bytes32)'), t32(P1), t32(PAYTO)], data: '0x' + encodeArgs(['uint256', 'bytes32'], [H(0.001), ZERO32]), logIndex: '0x3' }] };
  chain.txs[payTx] = { from: P1, to: PAYMENTS, value: '0x' + H(0.001).toString(16) };
  const hdr = (tx) => Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'elysium-hype', network: 'eip155:99901', payload: { txHash: tx } })).toString('base64');
  r = await call('/api/v1/agents/1/report', { headers: { 'x-payment': hdr(payTx) } }); assert.equal(r.status, 200); assert.ok(r.j.report.payments.recent.length >= 5);
  assert.equal(JSON.parse(Buffer.from(r.headers.get('x-payment-response'), 'base64')).payer, P1);
  r = await call('/api/v1/agents/1/report', { headers: { 'x-payment': hdr(payTx) } }); assert.equal(r.status, 402); assert.equal(r.j.error, 'payment_already_used'); ok('402 → pay HYPE via ElyfPayments → report; payment cannot be reused');
  const plain = '0x' + 'fc'.repeat(32); chain.receipts[plain] = { status: '0x1', blockNumber: blk, logs: [] }; chain.txs[plain] = { from: P2, to: PAYTO, value: '0x' + H(0.002).toString(16) };
  r = await call('/api/v1/agents/1/report', { headers: { 'x-payment': hdr(plain) } }); assert.equal(r.status, 200); ok('plain HYPE transfer to payTo also accepted');
  const small = '0x' + 'fd'.repeat(32); chain.receipts[small] = { status: '0x1', blockNumber: blk, logs: [] }; chain.txs[small] = { from: P1, to: PAYTO, value: '0x' + (H(0.001) - 1n).toString(16) };
  const v = (await call('/x402/verify', { body: { txHash: small, paymentRequirements: { payTo: PAYTO, maxAmountRequired: H(0.001).toString() } } })).j; assert.equal(v.isValid, false); assert.equal(v.invalidReason, 'no_matching_hype_payment');
  const v2 = (await call('/x402/verify', { body: { txHash: small, paymentRequirements: { payTo: PAYTO, maxAmountRequired: (H(0.001) - 1n).toString() } } })).j; assert.equal(v2.isValid, true);
  assert.equal((await call('/x402/verify', { body: { txHash: small, paymentRequirements: { payTo: PAYTO, maxAmountRequired: '1', asset: '0x' + '12'.repeat(20) } } })).status, 400);
  ok('facilitator: 1 wei short rejected, exact amount accepted, non-HYPE asset refused');

  console.log('Binding hash & MCP');
  const bh = await call(`/api/bind-hash?agentId=1&wallet=${AGENT}&deadline=${Math.floor(Date.now() / 1000) + 3600}`); assert.equal(bh.j.hash, '0x' + 'ab'.repeat(32)); ok('bind-hash read from the registry contract');
  r = await call('/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }); assert.equal(r.j.result.tools.length, 3);
  r = await call('/mcp', { body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_agent_profile', arguments: { agent_id: 1 } } } }); assert.equal(r.j.result.structuredContent.agent_id, 1); ok('MCP tools');


  console.log('Keeper marks overdue loans');
  const reg4 = (await call('/api/registrations', { body: { data: { name: 'Late Agent' } } })).j;
  const reg5 = (await call('/api/registrations', { body: { data: { name: 'Current Agent' } } })).j;
  emit(IDENTITY, 'Registered(uint256,string,address)', [n32(4), t32(STRANGER)], ['string'], [reg4.uri]);
  emit(IDENTITY, 'Registered(uint256,string,address)', [n32(5), t32(STRANGER)], ['string'], [reg5.uri]);
  const overdue = chain.base - 10 * 86400, future = Math.floor(Date.now() / 1000) + 5 * 86400;
  emit(CREDIT, 'Borrowed(uint256,uint256,uint256,uint64)', [n32(4)], ['uint256', 'uint256', 'uint64'], [H(1), H(0.01), overdue]);
  emit(CREDIT, 'Borrowed(uint256,uint256,uint256,uint64)', [n32(5)], ['uint256', 'uint256', 'uint64'], [H(1), H(0.01), future]);
  LOANS[4] = [H(1), H(0.01), overdue]; LOANS[5] = [H(1), H(0.01), future];
  await indexed();
  const KEEPER_K = K('c7'), KEEPER = privToAddress(KEEPER_K).toLowerCase();
  const kout = await execFileAsync(process.execPath, ['scripts/keeper.mjs'], { env: { ...env, KEEPER_PRIVATE_KEY: KEEPER_K }, encoding: 'utf8' });
  const ktx = chain.sent.filter((t) => t.from === KEEPER);
  assert.equal(ktx.length, 1); assert.equal(ktx[0].to, CREDIT); assert.equal(ktx[0].chainId, 99901);
  assert.equal(ktx[0].data, selector('markDefault(uint256)') + n32(4).slice(2)); assert.ok(kout.includes('#4'));
  ok('keeper signed one EIP-155 tx (chain 99901) calling markDefault(4); current loan #5 untouched');
  await indexed(); assert.equal((await call('/api/agents/4')).j.credit.defaulted, true); ok('default indexed from the keeper transaction');

  console.log('Backup');
  const bdir = mkdtempSync('/tmp/elyf-bk-');
  const bout = await execFileAsync(process.execPath, ['scripts/backup.mjs'], { env: { ...env, BACKUP_DIR: bdir, BACKUP_KEEP: '2' }, encoding: 'utf8' });
  const files = readdirSync(bdir); assert.equal(files.length, 1); assert.ok(/^elyf-\d{8}-\d{6}\.db$/.test(files[0])); assert.ok(bout.includes('hosted registration files'));
  ok('online backup written and integrity-checked');

  console.log('Agent SDK');
  const { createElyf, toWei, fromWei } = await import('../sdk/elyf.mjs');
  assert.equal(toWei('0.001'), 10n ** 15n); assert.equal(fromWei(1500000000000000000n), '1.5');
  const SDK_K = K('b9'), sdk = await createElyf({ privateKey: SDK_K, api: BASE, rpcUrl: `http://localhost:${P.rpc}` });
  assert.equal(sdk.address, privToAddress(SDK_K).toLowerCase());
  await assert.rejects(sdk.fetch(`${BASE}/api/v1/agents/1/report`, {}, { maxHype: '0.0001' }), /exceeds maxHype/);
  const rep = await sdk.fetch(`${BASE}/api/v1/agents/1/report`, {}, { maxHype: '0.01' });
  assert.equal(rep.status, 200); const sentTx = chain.sent.at(-1); assert.equal(sentTx.to, PAYMENTS); assert.equal(sentTx.value, H(0.001)); assert.equal(sentTx.from, sdk.address);
  ok('sdk.fetch(): 402 → signed ElyfPayments.pay of 0.001 HYPE → report; maxHype enforced');
  const inc0 = (await call('/api/agents/1')).j.trust.facts.independent_income_hype;
  await sdk.pay(AGENT, '2'); await indexed();
  assert.equal((await call('/api/agents/1')).j.trust.facts.independent_income_hype, inc0 + 2); ok('sdk.pay() is indexed as independent income of agent #1');
  const agentSdk = await createElyf({ privateKey: AGENT_K, api: BASE, rpcUrl: `http://localhost:${P.rpc}` });
  const b = await agentSdk.signWalletBinding(1);
  assert.equal(recoverAddress(personalHash('0x' + 'ab'.repeat(32)), b.signature).toLowerCase(), AGENT); ok('sdk.signWalletBinding(): agent wallet signs the on-chain binding hash');
  assert.equal((await sdk.profile(1)).agent_id, 1); ok('sdk.profile()');

  console.log(`\nALL ${passed} CHECKS PASSED`);
} catch (e) {
  console.error('\nFAILED:', e.message, '\n', e.stack, '\n--- server log ---\n', logs.slice(-3000));
  process.exitCode = 1;
} finally { app.kill(); rpcSrv.close(); }
