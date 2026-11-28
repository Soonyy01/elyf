// Elyf — verified financial identity for autonomous agents on Elysium (Kinetiq). Run: node server.js
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { cfg } from './lib/config.js';
import { one, all, run, now, httpErr } from './lib/db.js';
import { recoverAddress, personalHash } from './lib/secp.js';
import { ethCall, explorerTx } from './lib/chain.js';
import { startIndexer, log } from './lib/indexer.js';
import { startKeeper } from './lib/keeper.js';
import { fullProfile, agentSummary, getAgent, poolSummary } from './lib/profile.js';
import { COMPONENTS, PENALTY_PER_DEFAULT } from './lib/score.js';
import { saveRegistration, hostedFile } from './lib/registration.js';
import { requirements, parseHeader, verifyPayment, settlePayment, paymentResponseHeader, toWei, fromWei, SCHEME, NETWORK, NATIVE } from './lib/x402.js';

const PUBLIC = join(import.meta.dirname, 'public');
const REPORT_WEI = toWei(cfg.reportPriceHype);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.woff': 'font/woff', '.woff2': 'font/woff2' };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, x-payment, authorization, mcp-protocol-version', 'access-control-expose-headers': 'x-payment-response', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
const sha = (s) => createHash('sha256').update(s).digest('hex');
const lc = (a) => String(a || '').toLowerCase();
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');

const send = (res, status, data, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(data)); };
async function readBody(req, limit = 256e3) { let size = 0; const c = []; for await (const x of req) { size += x.length; if (size > limit) throw httpErr(413, 'Request body too large'); c.push(x); } return Buffer.concat(c).toString('utf8'); }
const json = async (req) => { const t = await readBody(req); if (!t) return {}; try { return JSON.parse(t); } catch { throw httpErr(400, 'Invalid JSON'); } };
const hits = new Map();
function rateLimit(req, key, max, windowMs) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), k = `${key}:${ip}`, t = Date.now();
  const h = (hits.get(k) || []).filter((x) => t - x < windowMs); if (h.length >= max) throw httpErr(429, 'Too many requests. Please try again shortly.'); h.push(t); hits.set(k, h);
}

const routes = [];
const on = (method, path, fn) => routes.push({ method, re: new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });
function sessionAddress(req) {
  const m = /(?:^|;\s*)elyf_s=([^;]+)/.exec(req.headers.cookie || ''); if (!m) return null;
  return one('SELECT address FROM sessions WHERE token=? AND expires_at>?', sha(m[1]), now())?.address || null;
}
const needSession = (req) => { const a = sessionAddress(req); if (!a) throw httpErr(401, 'Connect your wallet and sign in first'); return a; };
const agentOr404 = (id) => { const a = getAgent(id); if (!a) throw httpErr(404, `Agent #${id} not found`); return a; };

// ---------- public data ----------
on('GET', '/api/config', async () => ({
  chain: { id: cfg.chainId, name: 'Elysium', rpc: cfg.rpcUrl, explorer: cfg.explorer, currency: 'HYPE' },
  currency: { symbol: 'HYPE', decimals: 18, native: true },
  contracts: { identity: cfg.identity, reputation: cfg.reputation, credit: cfg.credit, payments: cfg.payments },
  x402: { scheme: SCHEME, network: NETWORK, asset: NATIVE, report_price_hype: fromWei(REPORT_WEI), pay_to: cfg.reportPayTo || null },
  score: { components: COMPONENTS, penalty_per_default: PENALTY_PER_DEFAULT },
  operator: { name: cfg.operatorName || null, contact: cfg.operatorContact || null, terms_updated: cfg.termsUpdated || null },
  social: Object.fromEntries(Object.entries(cfg.social).filter(([, v]) => /^https:\/\//.test(v))),
}));

let listCache = { at: 0, rows: [] };
function summaries() {
  if (Date.now() - listCache.at < 15000) return listCache.rows;
  listCache = { at: Date.now(), rows: all('SELECT * FROM agents').map(agentSummary) }; return listCache.rows;
}
on('GET', '/api/stats', async () => {
  const rows = summaries();
  return { agents: rows.length, verified_wallets: rows.filter((r) => r.wallet).length,
    payments_hype: one('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE agent_to IS NOT NULL').s / 1e6, pool: poolSummary(),
    indexed_block: Number(one("SELECT v FROM kv WHERE k='index_block'")?.v || 0) - 1 };
});
on('GET', '/api/agents', async (req) => {
  const u = new URL(req.url, 'http://x'), q = lc(u.searchParams.get('q')).trim(), sort = u.searchParams.get('sort') || 'score';
  const limit = Math.min(100, Number(u.searchParams.get('limit')) || 50), offset = Math.max(0, Number(u.searchParams.get('offset')) || 0);
  let rows = summaries();
  if (q) rows = rows.filter((r) => String(r.id) === q.replace(/^#/, '') || lc(r.name).includes(q) || lc(r.owner) === q || lc(r.wallet) === q);
  rows = [...rows].sort(sort === 'new' ? (a, b) => b.registered_at - a.registered_at : (a, b) => b.score - a.score || a.id - b.id);
  return { total: rows.length, items: rows.slice(offset, offset + limit) };
});
on('GET', '/api/agents/:id', async (req, p) => { agentOr404(p.id); return fullProfile(p.id); });
on('GET', '/api/agents/:id/score', async (req, p) => { const a = agentOr404(p.id); const s = agentSummary(a); return { agent_id: a.id, score: s.score, band: s.band, defaulted: s.defaulted }; });
on('GET', '/api/pool', async () => poolSummary());
on('GET', '/r/:slug', async (req, p, res) => {
  const f = hostedFile(p.slug.replace(/\.json$/, '')); if (!f) throw httpErr(404, 'Registration file not found');
  res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-cache' }); res.end(JSON.stringify(f, null, 2));
});

// ---------- x402: paid credit report + facilitator ----------
on('GET', '/api/v1/agents/:id/report', async (req, p, res) => {
  agentOr404(p.id);
  const resource = `${cfg.publicUrl}/api/v1/agents/${p.id}/report`;
  let settlement = null;
  if (cfg.reportPayTo) {
    const h = req.headers['x-payment'];
    if (!h) { send(res, 402, requirements({ amountWei: REPORT_WEI, payTo: cfg.reportPayTo, resource, description: `Elyf credit report for agent #${p.id}` }), CORS); return; }
    const pay = parseHeader(h);
    settlement = await settlePayment({ txHash: pay.payload.txHash, payTo: cfg.reportPayTo, amountWei: REPORT_WEI, resource });
    if (!settlement.success) { send(res, 402, { ...requirements({ amountWei: REPORT_WEI, payTo: cfg.reportPayTo, resource, description: `Elyf credit report for agent #${p.id}` }), error: settlement.errorReason }, CORS); return; }
  }
  const report = await fullProfile(p.id, { includePayments: 1000 });
  send(res, 200, { report, generated_at: now() }, { ...CORS, ...(settlement ? { 'x-payment-response': paymentResponseHeader(settlement) } : {}) });
});
const facilitatorInput = async (req) => {
  const b = await json(req), r = b.paymentRequirements || {};
  const txHash = b.paymentHeader ? parseHeader(b.paymentHeader).payload.txHash : b.txHash;
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash || '') || !isAddr(r.payTo) || !(Number(r.maxAmountRequired) > 0)) throw httpErr(400, 'Provide paymentHeader (or txHash) and paymentRequirements with payTo and maxAmountRequired');
  if (r.asset && lc(r.asset) !== NATIVE) throw httpErr(400, 'Only native HYPE on Elysium is supported (asset 0x000…000)');
  if (!/^\d+$/.test(String(r.maxAmountRequired))) throw httpErr(400, 'maxAmountRequired must be an integer amount in wei');
  return { txHash, payTo: r.payTo, amountWei: BigInt(r.maxAmountRequired), resource: r.resource };
};
on('POST', '/x402/verify', async (req) => { rateLimit(req, 'fac', 120, 60000); return verifyPayment(await facilitatorInput(req)); });
on('POST', '/x402/settle', async (req) => { rateLimit(req, 'fac', 120, 60000); return settlePayment(await facilitatorInput(req)); });
on('GET', '/x402/supported', async () => ({ kinds: [{ x402Version: 1, scheme: SCHEME, network: NETWORK, asset: NATIVE, extra: { name: 'HYPE', decimals: 18 } }] }));

// ---------- wallet sign-in ----------
const host = new URL(cfg.publicUrl).host;
on('GET', '/api/auth/nonce', async (req) => {
  rateLimit(req, 'nonce', 30, 60000);
  const address = new URL(req.url, 'http://x').searchParams.get('address');
  if (!isAddr(address)) throw httpErr(400, 'Invalid address');
  const nonce = randomBytes(12).toString('hex');
  const message = `${host} wants you to sign in with your Ethereum account:\n${address}\n\nSign in to Elyf. This request does not trigger a transaction or cost any gas.\n\nURI: ${cfg.publicUrl}\nVersion: 1\nChain ID: ${cfg.chainId}\nNonce: ${nonce}\nIssued At: ${new Date().toISOString()}`;
  run('DELETE FROM nonces WHERE expires_at<?', now());
  run('INSERT INTO nonces(nonce,address,message,expires_at) VALUES(?,?,?,?)', nonce, lc(address), message, now() + 10 * 60000);
  return { message };
});
on('POST', '/api/auth/verify', async (req, p, res) => {
  rateLimit(req, 'auth', 20, 60000);
  const { message, signature } = await json(req);
  const nonce = /Nonce: ([0-9a-f]+)/.exec(message || '')?.[1];
  const n = nonce && one('SELECT * FROM nonces WHERE nonce=? AND expires_at>?', nonce, now());
  if (!n || n.message !== message) throw httpErr(400, 'Sign-in request expired. Please try again.');
  let addr; try { addr = lc(recoverAddress(personalHash(message), signature)); } catch { throw httpErr(400, 'Invalid signature'); }
  if (addr !== n.address) throw httpErr(401, 'Signature does not match the address');
  run('DELETE FROM nonces WHERE nonce=?', nonce);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions(token,address,expires_at) VALUES(?,?,?)', sha(token), addr, now() + 7 * 864e5);
  res.setHeader('set-cookie', `elyf_s=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${cfg.publicUrl.startsWith('https') ? '; Secure' : ''}`);
  return { address: addr };
});
on('POST', '/api/auth/logout', async (req, p, res) => {
  const m = /(?:^|;\s*)elyf_s=([^;]+)/.exec(req.headers.cookie || ''); if (m) run('DELETE FROM sessions WHERE token=?', sha(m[1]));
  res.setHeader('set-cookie', 'elyf_s=; Path=/; Max-Age=0'); return { ok: true };
});
on('GET', '/api/me', async (req) => {
  const address = needSession(req);
  const owned = all('SELECT * FROM agents WHERE owner=? ORDER BY id', address).map(agentSummary);
  const asWallet = one('SELECT id FROM agents WHERE wallet=?', address)?.id ?? null;
  const pool = poolSummary(), lender = BigInt(one('SELECT shares FROM lenders WHERE address=?', address)?.shares || '0'), totalShares = BigInt(pool.total_shares);
  const lenderMicro = totalShares > 0n ? Number((lender * BigInt(Math.round((pool.liquidity_hype + pool.outstanding_hype) * 1e6))) / totalShares) : 0;
  const stakes = all('SELECT agent_id, amount FROM stakes WHERE backer=? AND amount>0', address).map((s) => ({ agent_id: s.agent_id, amount_hype: s.amount / 1e6 }));
  const drafts = all('SELECT slug, json, updated_at FROM registrations WHERE owner=? ORDER BY updated_at DESC', address)
    .filter((d) => !one('SELECT 1 FROM agents WHERE uri=?', `${cfg.publicUrl}/r/${d.slug}.json`)).map((d) => ({ slug: d.slug, uri: `${cfg.publicUrl}/r/${d.slug}.json`, name: JSON.parse(d.json).name }));
  return { address, agents: owned, wallet_of_agent: asWallet, lender: { shares: lender.toString(), value_hype: lenderMicro / 1e6 }, stakes, drafts };
});

// ---------- owner actions ----------
on('POST', '/api/registrations', async (req) => {
  const address = needSession(req), b = await json(req);
  if (b.agent_id) {
    const a = agentOr404(b.agent_id);
    if (a.owner !== address) throw httpErr(403, 'Only the agent owner can edit its registration file');
    const prefix = `${cfg.publicUrl}/r/`;
    if (!a.uri?.startsWith(prefix)) throw httpErr(400, 'This agent uses an external registration file. Edit it at its own URL.');
    const slug = a.uri.slice(prefix.length).replace(/\.json$/, '');
    run('UPDATE registrations SET owner=? WHERE slug=?', address, slug); // ownership follows the agent
    listCache.at = 0;
    return saveRegistration(address, b.data, slug);
  }
  return saveRegistration(address, b.data, null);
});
on('GET', '/api/bind-hash', async (req) => {
  const u = new URL(req.url, 'http://x'), id = Number(u.searchParams.get('agentId')), wallet = u.searchParams.get('wallet'), deadline = Number(u.searchParams.get('deadline'));
  if (!(id > 0) || !isAddr(wallet) || !(deadline > Date.now() / 1000)) throw httpErr(400, 'Provide agentId, wallet and a future deadline (Unix seconds)');
  if (!cfg.identity) throw httpErr(503, 'IDENTITY_ADDRESS is not configured');
  const hash = await ethCall(cfg.identity, 'walletBindingHash(uint256,address,uint256)', ['uint256', 'address', 'uint256'], [id, wallet, deadline]);
  return { hash, sign_with: 'personal_sign (EIP-191) using the agent wallet', agentId: id, wallet, deadline };
});

// ---------- MCP (read-only, public) ----------
const MCP_TOOLS = [
  { name: 'search_agents', description: 'Search Elyf agents on Elysium by name, ID, owner or wallet. Returns Trust Scores.', inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } } },
  { name: 'get_agent_profile', description: 'Full financial profile of an agent: identity, ownership, Trust Score breakdown, credit, payments and feedback.', inputSchema: { type: 'object', properties: { agent_id: { type: 'number' } }, required: ['agent_id'] } },
  { name: 'verify_payment', description: 'Check that an Elysium transaction paid at least an amount of HYPE to an address.', inputSchema: { type: 'object', properties: { tx_hash: { type: 'string' }, pay_to: { type: 'string' }, amount_hype: { type: 'string', description: 'Decimal HYPE, e.g. "0.01"' } }, required: ['tx_hash', 'pay_to', 'amount_hype'] } },
];
async function mcpCall(name, a = {}) {
  if (name === 'search_agents') { const q = lc(a.query); let rows = summaries(); if (q) rows = rows.filter((r) => String(r.id) === q.replace(/^#/, '') || lc(r.name).includes(q) || lc(r.owner) === q || lc(r.wallet) === q); return [...rows].sort((x, y) => y.score - x.score).slice(0, Math.min(50, a.limit || 10)); }
  if (name === 'get_agent_profile') { agentOr404(a.agent_id); return fullProfile(a.agent_id); }
  if (name === 'verify_payment') { if (!isAddr(a.pay_to)) throw httpErr(400, 'Invalid pay_to'); return verifyPayment({ txHash: a.tx_hash, payTo: a.pay_to, amountWei: toWei(a.amount_hype) }); }
  throw httpErr(404, 'Unknown tool ' + name);
}
on('POST', '/mcp', async (req, p, res) => {
  const msg = await json(req);
  if (msg.id === undefined) { res.writeHead(202, CORS); res.end(); return undefined; }
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.method === 'initialize') return reply({ protocolVersion: msg.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'elyf', version: '2.0.0' } });
  if (msg.method === 'ping') return reply({});
  if (msg.method === 'tools/list') return reply({ tools: MCP_TOOLS });
  if (msg.method === 'tools/call') {
    try { const out = await mcpCall(msg.params?.name, msg.params?.arguments); return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: Array.isArray(out) ? { items: out } : out }); }
    catch (e) { return reply({ isError: true, content: [{ type: 'text', text: e.message }] }); }
  }
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } };
});
on('GET', '/robots.txt', async (req, p, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /app\nSitemap: ${cfg.publicUrl}/sitemap.xml\n`); });
on('GET', '/sitemap.xml', async (req, p, res) => {
  const urls = ['/', '/agents', '/docs', '/terms', '/privacy', ...all('SELECT id FROM agents ORDER BY id LIMIT 45000').map((a) => `/agent/${a.id}`)];
  res.writeHead(200, { 'content-type': 'application/xml' });
  res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${cfg.publicUrl}${u}</loc></url>`).join('')}</urlset>\n`);
});
on('GET', '/healthz', async () => ({ ok: true, indexed_block: Number(one("SELECT v FROM kv WHERE k='index_block'")?.v || 0) - 1 }));

// ---------- static ----------
const PAGES = { '/': cfg.homeDesign === 'manga' ? 'manga.html' : 'index.html', '/noir': 'index.html', '/manga': 'manga.html', '/agents': 'agents.html', '/app': 'app.html', '/docs': 'docs.html', '/terms': 'terms.html', '/privacy': 'privacy.html' };
const partials = new Map();
async function partial(name) {
  if (!partials.has(name)) partials.set(name, await readFile(join(PUBLIC, 'partials', name), 'utf8').catch(() => ''));
  return partials.get(name);
}
async function serveStatic(res, path) {
  let file = PAGES[path] || (/^\/agent\/\d+$/.test(path) ? 'agent.html' : path.replace(/^\/+/, ''));
  if (file.includes('..')) return false;
  const full = join(PUBLIC, file);
  try { if (!(await stat(full)).isFile()) return false; } catch { return false; }
  res.writeHead(200, { 'content-type': MIME[extname(full)] || 'application/octet-stream', 'cache-control': extname(full) === '.html' ? 'no-cache' : 'public, max-age=300', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin' });
  let body = await readFile(full);
  if (extname(full) === '.html') {
    const [header, footer] = await Promise.all([partial('header.html'), partial('footer.html')]);
    body = Buffer.from(body.toString('utf8').replace('<!--HEADER-->', header).replace('<!--FOOTER-->', footer).replaceAll('%PUBLIC_URL%', cfg.publicUrl));
  }
  res.end(body); return true;
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path.startsWith('/api/v1') || path.startsWith('/x402') || path === '/mcp' || path.startsWith('/r/')) for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(path); if (!m) continue;
      const out = await r.fn(req, m.groups || {}, res);
      if (out !== undefined && !res.headersSent) send(res, 200, out);
      return;
    }
    if (req.method === 'GET' && (await serveStatic(res, path))) return;
    send(res, 404, { error: { message: 'Not found' } });
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) log('[error]', req.method, path, e.stack || e.message);
    if (!res.headersSent) send(res, status, { error: { message: status >= 500 && !e.status ? 'Internal error' : e.message, code: e.code || null } });
    else res.end();
  }
});
server.listen(cfg.port, () => {
  log(`Elyf on ${cfg.publicUrl} (port ${cfg.port}) — Elysium chain ${cfg.chainId}, identity ${cfg.identity || '(not set)'}`);
  startIndexer();
  startKeeper();
});
