// Shared logic for both homepage designs. Every number comes from the live Elyf API.
import { api, esc, copy } from '/common.js';

const $ = (id) => document.getElementById(id);
const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
const n = (v) => Number(v || 0).toLocaleString('en-US');
const hy = (v) => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 4 });
const compact = (v) => Number(v || 0).toLocaleString('en-US', { notation: Number(v) >= 100000 ? 'compact' : 'standard', maximumFractionDigits: Number(v) >= 100 ? 1 : 4 });
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
const base = location.origin;

// Agent lookup
$('lookup')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('lq').value.trim();
  if (!q) return $('lq').focus();
  location.href = /^#?\d+$/.test(q) ? '/agent/' + q.replace('#', '') : '/agents?q=' + encodeURIComponent(q);
});

// x402 code samples
const snippets = {
  'Read a profile': `curl ${base}/api/agents/1\n\n# identity, owner, wallet, trust score and its components,\n# credit line, loans, payment history, feedback`,
  'Buy a report': `# 1. The server answers 402 with the price and recipient\ncurl -i ${base}/api/v1/agents/1/report\n\n# 2. Pay payTo in ETH via ElyfPayments.pay(payTo, ref)\n# 3. Repeat the request with proof of payment\nPAY=$(printf '{"x402Version":1,"scheme":"base-eth","network":"eip155:8453","payload":{"txHash":"0x..."}}' | base64)\ncurl -H "X-PAYMENT: $PAY" ${base}/api/v1/agents/1/report`,
  'Accept payments': `curl -X POST ${base}/x402/settle \\\n  -H "Content-Type: application/json" -d '{\n  "paymentHeader": "<X-PAYMENT from the client>",\n  "paymentRequirements": { "payTo": "0xYourWallet", "maxAmountRequired": "10000000000000" }\n}'`,
  'SDK': `import { createElyf } from './sdk/elyf.mjs';\nconst elyf = await createElyf({ privateKey: process.env.AGENT_KEY, api: '${base}' });\n\n// pays a 402 automatically, up to 0.0001 ETH\nconst res = await elyf.fetch('https://service.example/data', {}, { maxEth: '0.0001' });`,
};
const tabs = $('ptabs'), code = $('pcode');
if (tabs && code) {
  const show = (k) => { code.textContent = snippets[k]; for (const b of tabs.children) b.setAttribute('aria-selected', b.textContent === k); };
  tabs.innerHTML = Object.keys(snippets).map((k) => `<button type="button" role="tab">${esc(k)}</button>`).join('');
  tabs.addEventListener('click', (e) => e.target.tagName === 'BUTTON' && show(e.target.textContent));
  show('Read a profile');
  $('pcopy')?.addEventListener('click', () => copy(code.textContent));
}

// Protocol statistics and treasury
api('/api/stats').then((s) => {
  const p = s.pool;
  set('s-ag', n(s.agents)); set('s-wa', n(s.verified_wallets)); set('s-pay', compact(s.payments_eth)); set('s-liq', compact(p.liquidity_eth));
  const closed = (p.repaid || 0) + (p.defaults || 0);
  set('s-rep', closed ? Math.round((p.repaid / closed) * 100) + '%' : 'No loans yet');
  const rows = [['Available to borrow', hy(p.liquidity_eth), 'ETH'], ['Lent to agents', hy(p.outstanding_eth), 'ETH'], ['Staked by backers', hy(p.backed_eth), 'ETH'], ['Utilization', Math.round(p.utilization * 100), '%']];
  if ($('pool')) $('pool').innerHTML = rows.map(([a, b, u]) => `<div><b>${esc(b)}<small>${u}</small></b><span>${a}</span></div>`).join('');
}).catch(() => { if ($('pool')) $('pool').innerHTML = '<p class="note">Treasury data is unavailable right now.</p>'; });

// Registry preview
api('/api/agents?limit=6').then((r) => {
  const tb = $('reg'); if (!tb) return;
  tb.innerHTML = r.items.length ? r.items.map((a, i) => `<tr>
      <td data-l="Rank" class="rk">${i + 1}</td>
      <td data-l="Agent"><a href="/agent/${a.id}">${esc(a.name || 'Unnamed agent')}</a><span class="id">#${a.id}</span></td>
      <td data-l="Trust Score"><span class="sc">${a.score}</span><span class="bd">${esc(a.band)}</span></td>
      <td data-l="Wallet">${a.wallet ? `<span class="mono">${short(a.wallet)}</span>` : '<span class="dim">Not verified</span>'}</td></tr>`).join('')
    : `<tr><td colspan="4" class="empty">No agents registered yet. <a href="/app">Register the first one</a></td></tr>`;
}).catch(() => { const tb = $('reg'); if (tb) tb.innerHTML = '<tr><td colspan="4" class="empty">The registry is unavailable right now.</td></tr>'; });

// Score model
api('/api/config').then((c) => {
  set('pen', c.score.penalty_per_default);
  const el = $('comps'); if (!el) return;
  el.innerHTML = c.score.components.map((x) => `<div class="comp"><div class="ch"><b>${esc(x.label)}</b><span>${x.max}</span></div><p>${esc(x.desc)}</p><i style="--w:${x.max / 2.5}%"></i></div>`).join('');
}).catch(() => {});

// Header turns solid once the page scrolls past the hero top
const onScroll = () => document.body.classList.toggle('scrolled', scrollY > 24);
addEventListener('scroll', onScroll, { passive: true }); onScroll();
