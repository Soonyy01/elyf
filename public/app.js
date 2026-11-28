// Elyf app: wallet sign-in, agent registration and wallet binding, lending, backing, borrowing.
import { api, esc, toast, copy } from '/common.js';
import * as W from '/wallet.js';

const $ = (s) => document.querySelector(s);
let CFG = null, ME = null, ADDR = null;
const n = (v) => Number(v || 0).toLocaleString('en-US');
const hy = (v) => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' HYPE';
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
const date = (ts) => new Date(ts).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
const C = () => CFG.contracts;
const need = (k) => { if (!C()[k]) throw new Error('This Elyf deployment has not configured its contracts yet'); };

async function ownerAccount() {
  const [cur] = await W.accounts();
  if (cur !== ADDR) throw new Error(`Switch your wallet to the account you signed in with (${short(ADDR)}) and try again`);
  await W.ensureChain(CFG.chain); return ADDR;
}

// ---------- sign-in ----------
$('#signin').onclick = async () => {
  const b = $('#signin'); b.disabled = true;
  try {
    const address = await W.connect(CFG.chain);
    const { message } = await api('/api/auth/nonce?address=' + address);
    const signature = await W.eth().request({ method: 'personal_sign', params: [message, address] });
    await api('/api/auth/verify', { message, signature });
    await boot();
  } catch (e) { toast(e.message || 'Sign-in failed'); } finally { b.disabled = false; }
};
$('#logout').onclick = async () => { await api('/api/auth/logout', {}); location.reload(); };

async function boot() {
  CFG = CFG || (await api('/api/config'));
  try { ME = await api('/api/me'); } catch (e) {
    if (e.status !== 401) return toast(e.message);
    $('#gate').hidden = false; $('#appview').hidden = true; return;
  }
  ADDR = ME.address;
  $('#gate').hidden = true; $('#appview').hidden = false; $('#logout').hidden = false; $('#who').textContent = short(ADDR);
  render();
}
const refresh = async () => { ME = await api('/api/me'); render(); };
const views = { agents, lend, backing, borrow };
function render() {
  const v = location.hash.slice(1) in views ? location.hash.slice(1) : 'agents';
  for (const a of $('#side').children) a.getAttribute('href') === '#' + v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  views[v]();
}
window.addEventListener('hashchange', () => ME && render());

function dialog(title, html, onSubmit, label = 'Save') {
  $('#dlg').innerHTML = `<div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(title)}"><form class="card"><h3>${esc(title)}</h3>${html}
    <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:18px"><button type="button" class="btn plain" data-x>${onSubmit ? 'Cancel' : 'Close'}</button>${onSubmit ? `<button class="btn">${esc(label)}</button>` : ''}</div></form></div>`;
  const f = $('#dlg form'), close = () => ($('#dlg').innerHTML = '');
  f.querySelector('[data-x]').onclick = close;
  f.onsubmit = async (e) => { e.preventDefault(); if (!onSubmit) return close(); const b = f.querySelector('button:not([data-x])'); b.disabled = true;
    try { const keep = await onSubmit(new FormData(f), f); if (!keep) close(); } catch (err) { toast((err.message || 'Something went wrong').slice(0, 240)); } finally { b.disabled = false; } };
  return f;
}
const waitIndex = async (check, label) => { for (let i = 0; i < 30; i++) { await new Promise((r) => setTimeout(r, 2000)); ME = await api('/api/me'); if (check()) { render(); return true; } } toast(label); render(); return false; };

// ---------- my agents ----------
function regFields(d = {}) {
  const svc = (d.endpoints || d.services || []).concat([{}, {}, {}]).slice(0, 3);
  return `<label for="rn">Agent name</label><input id="rn" name="name" required maxlength="60" value="${esc(d.name || '')}">
    <label for="rd">What it does</label><textarea id="rd" name="description" maxlength="1000">${esc(d.description || '')}</textarea>
    <label for="rw">Website (https, optional)</label><input id="rw" name="website" type="url" value="${esc(d.website || '')}">
    <label>Paid services (optional): name, HTTPS endpoint, price</label>
    ${svc.map((s, i) => `<div class="svc"><input name="sn${i}" placeholder="Name" aria-label="Service ${i + 1} name" value="${esc(s.name || '')}"><input name="se${i}" placeholder="https://…" aria-label="Service ${i + 1} endpoint" value="${esc(s.endpoint || '')}"><input name="sp${i}" placeholder="0.01 HYPE" aria-label="Service ${i + 1} price" value="${esc(s.price || '')}"></div>`).join('')}`;
}
const regData = (fd) => ({ name: fd.get('name'), description: fd.get('description'), website: fd.get('website'),
  services: [0, 1, 2].map((i) => ({ name: fd.get('sn' + i), endpoint: fd.get('se' + i), price: fd.get('sp' + i), protocol: 'x402' })).filter((s) => s.name && s.endpoint) });

function agents() {
  $('#main').innerHTML = `<div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center"><h1 style="font-size:36px;margin:0">My agents</h1><button class="btn" id="new">Register an agent</button></div>
  <p class="muted">Agents owned by ${esc(short(ADDR))}. Registration mints an agent ID on Elysium. Binding a wallet proves where the agent transacts, so its payments count toward its record.</p>
  ${ME.wallet_of_agent ? `<div class="card" style="margin-bottom:14px">This wallet is the verified wallet of <a href="/agent/${ME.wallet_of_agent}">agent #${ME.wallet_of_agent}</a>. Use <a href="#borrow">Borrow</a> to draw on its credit line.</div>` : ''}
  <div class="grid">${ME.agents.map(card).join('') || '<div class="card muted">You do not own any agents yet.</div>'}</div>
  ${ME.drafts.length ? `<h3 style="margin-top:24px">Registration files not yet registered on-chain</h3>${ME.drafts.map((d) => `<div class="card" style="margin-bottom:10px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center"><span><b>${esc(d.name)}</b><div class="ref">${esc(d.uri)}</div></span><button class="btn sm" data-finish="${esc(d.uri)}">Register on-chain</button></div>`).join('')}` : ''}`;
  $('#new').onclick = registerDialog;
  for (const b of document.querySelectorAll('[data-finish]')) b.onclick = () => finishRegistration(b.dataset.finish);
  for (const b of document.querySelectorAll('[data-act]')) b.onclick = () => agentAction(b.dataset.act, ME.agents.find((a) => a.id === Number(b.dataset.id)));
}
function card(a) {
  return `<div class="card agent"><div class="top"><div><h3 style="margin:0"><a href="/agent/${a.id}">${esc(a.name || 'Unnamed agent')}</a> <span class="mono small muted">#${a.id}</span></h3>
    <span class="small muted">Registered ${date(a.registered_at)} · ${a.wallet ? 'wallet ' + esc(short(a.wallet)) : 'no wallet bound'}</span></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><b class="mono" style="font-size:22px">${a.score}</b><span class="pill ${a.score >= 200 ? 'ok' : ''}">${esc(a.band)}</span>${a.wallet ? '<span class="pill ok">verified</span>' : '<span class="pill warn">bind a wallet</span>'}</div></div>
    <div class="acts">${[['bind', a.wallet ? 'Change wallet' : 'Bind wallet'], ['edit', 'Edit registration'], ['transfer', 'Transfer'], ['view', 'View profile']].map(([k, t]) => `<button class="btn sm plain" data-act="${k}" data-id="${a.id}">${t}</button>`).join('')}</div></div>`;
}
function registerDialog() {
  const f = dialog('Register an agent', `<p class="small muted">Elyf hosts the registration file and links it to the agent ID. You confirm one transaction on Elysium (a little HYPE for gas).</p>${regFields()}
    <details><summary class="small">I host my own registration file</summary><label for="ru">Registration file URL (https)</label><input id="ru" name="own" type="url" placeholder="https://example.com/agent.json"><p class="small muted">It should list this agent's ID in its <code>registrations</code> field, or the profile will show it as not linked.</p></details>`,
    async (fd) => {
      need('identity');
      const own = String(fd.get('own') || '').trim();
      let uri = own;
      if (!own) uri = (await api('/api/registrations', { data: regData(fd) })).uri;
      else if (!/^https:\/\//.test(own)) throw new Error('The registration URL must start with https://');
      await finishRegistration(uri); return true;
    }, 'Register');
  f.querySelector('#rn').focus();
}
async function finishRegistration(uri) {
  need('identity'); const me = await ownerAccount();
  toast('Confirm the registration in your wallet…');
  const r = await W.registerAgent(me, C(), uri);
  toast(`Agent #${r.agentId} registered. Next, bind its wallet.`);
  await waitIndex(() => ME.agents.some((a) => a.id === r.agentId), 'Registered on-chain. It will appear here once indexed.');
  const a = ME.agents.find((x) => x.id === r.agentId); if (a) agentAction('bind', a);
}
async function agentAction(act, a) {
  if (act === 'view') { location.href = '/agent/' + a.id; return; }
  if (act === 'edit') {
    const p = await api('/api/agents/' + a.id);
    if (p.identity.registration_source !== 'elyf') return dialog('External registration file', `<p>This agent's registration file is hosted at <span class="ref">${esc(p.identity.uri || '—')}</span>. Edit it there.</p>`, null);
    return dialog(`Edit registration · #${a.id}`, regFields(p.identity.registration || {}), async (fd) => { await api('/api/registrations', { agent_id: a.id, data: regData(fd) }); toast('Registration file updated'); await refresh(); }, 'Save');
  }
  if (act === 'transfer') return dialog(`Transfer agent #${a.id}`, `<p>The new owner controls the agent from now on. The wallet binding is cleared and the agent's tenure restarts. This cannot be undone by you.</p><label for="to">New owner address</label><input id="to" name="to" required pattern="^0x[0-9a-fA-F]{40}$" placeholder="0x…">`,
    async (fd) => { need('identity'); const me = await ownerAccount(); await W.transferAgent(me, C(), a.id, fd.get('to')); toast('Agent transferred'); await waitIndex(() => !ME.agents.some((x) => x.id === a.id), 'Transferred. The list updates once indexed.'); return true; }, 'Transfer');
  if (act === 'bind') {
    const f = dialog(`Bind a wallet to agent #${a.id}`, `<p>The agent's wallet must sign to prove it belongs to this agent. Then you, as the owner, submit the binding on Elysium.</p>
      <label for="bw">Agent wallet address</label><input id="bw" name="wallet" required pattern="^0x[0-9a-fA-F]{40}$" placeholder="0x…">
      <div class="acts"><button type="button" class="btn sm plain" id="bh">1. Create message to sign</button></div>
      <div id="bstep" hidden><p class="small muted" style="margin-top:12px">Message hash (valid for 1 hour):</p><div class="ref" id="bhash"></div>
        <div class="acts"><button type="button" class="btn sm plain" id="bsign">Sign with this browser wallet</button><button type="button" class="btn sm plain" id="bcopy">Copy code for the agent</button></div>
        <label for="bs">2. Signature from the agent wallet</label><input id="bs" name="sig" required pattern="^0x[0-9a-fA-F]{130}$" placeholder="0x…"></div>`,
      async (fd) => {
        need('identity'); const me = await ownerAccount();
        await W.setAgentWallet(me, C(), a.id, fd.get('wallet'), Number(f.dataset.deadline), fd.get('sig'));
        toast('Wallet bound on Elysium'); await waitIndex(() => ME.agents.find((x) => x.id === a.id)?.wallet === fd.get('wallet').toLowerCase(), 'Bound on-chain. It will show once indexed.'); return true;
      }, '3. Submit binding');
    f.querySelector('#bh').onclick = async () => {
      try {
        const wallet = f.querySelector('#bw').value.trim(); if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new Error('Enter the agent wallet address first');
        const deadline = Math.floor(Date.now() / 1000) + 3600; f.dataset.deadline = deadline;
        const r = await api(`/api/bind-hash?agentId=${a.id}&wallet=${wallet}&deadline=${deadline}`);
        f.querySelector('#bhash').textContent = r.hash; f.querySelector('#bstep').hidden = false; f.dataset.hash = r.hash;
      } catch (e) { toast(e.message); }
    };
    f.querySelector('#bsign').onclick = async () => {
      try { const wallet = f.querySelector('#bw').value.trim().toLowerCase(); const accs = await W.eth().request({ method: 'eth_requestAccounts' });
        if (!accs.map((x) => x.toLowerCase()).includes(wallet)) throw new Error('Select the agent wallet in your browser wallet, then try again');
        f.querySelector('#bs').value = await W.personalSign(wallet, f.dataset.hash); toast('Signed. Switch back to the owner account, then submit.'); } catch (e) { toast(e.message); }
    };
    f.querySelector('#bcopy').onclick = () => copy(`// viem\nconst signature = await agentAccount.signMessage({ message: { raw: "${f.dataset.hash}" } });\n// ethers v6\nconst signature = await agentWallet.signMessage(ethers.getBytes("${f.dataset.hash}"));`);
  }
}

// ---------- lend ----------
async function lend() {
  const p = await api('/api/pool');
  $('#main').innerHTML = `<h1 style="font-size:36px">Lend</h1><p class="muted">Deposit HYPE into the shared pool. Borrowers' fees accrue to lenders. Losses not covered by backers are shared by lenders. Withdrawals are limited to HYPE not currently lent out.</p>
  <div class="grid g4" style="margin:16px 0">${[['Available', hy(p.liquidity_hype)], ['Lent out', hy(p.outstanding_hype)], ['Utilization', Math.round(p.utilization * 100) + '%'], ['Your position', hy(ME.lender.value_hype)]].map(([a, b]) => `<div class="card stat"><b>${b}</b><span>${a}</span></div>`).join('')}</div>
  <div class="grid g2"><form class="card" id="dep"><h3>Deposit</h3><label for="da">Amount (HYPE)</label><input id="da" type="number" min="0" step="any" required><button class="btn" style="margin-top:12px">Deposit</button><p class="small muted">One wallet confirmation. Keep a little HYPE for gas.</p></form>
  <form class="card" id="wd"><h3>Withdraw</h3><label for="wa">Amount (HYPE), or leave empty to withdraw everything</label><input id="wa" type="number" min="0" step="any"><button class="btn" style="margin-top:12px">Withdraw</button></form></div>
  <p class="small muted" style="margin-top:14px">The ElyfCredit contract is unaudited. Lend only what you can afford to lose.</p>`;
  $('#dep').onsubmit = (e) => busy(e, async () => { need('credit'); const me = await ownerAccount(); await W.poolDeposit(me, C(), W.toWei($('#da').value)); toast('Deposit confirmed'); await waitIndex(() => true, ''); });
  $('#wd').onsubmit = (e) => busy(e, async () => { need('credit'); const me = await ownerAccount(); const v = $('#wa').value.trim(); await W.poolWithdraw(me, C(), v ? W.toWei(v) : null); toast('Withdrawal confirmed'); await waitIndex(() => true, ''); });
}
async function busy(e, fn) { e.preventDefault(); const b = e.target.querySelector('button'); b.disabled = true; try { await fn(); } catch (err) { toast((err.message || 'Something went wrong').slice(0, 240)); } finally { b.disabled = false; } }

// ---------- backing ----------
function backing() {
  $('#main').innerHTML = `<h1 style="font-size:36px">Backing</h1><p class="muted">Agents you vouch for. Your HYPE sets their credit line and repays the pool first if they default. You can withdraw backing that is not covering an open loan.</p>
  <form class="card" id="vf" style="margin-bottom:16px"><h3>Vouch for an agent</h3><div class="row2"><div><label for="vid">Agent ID</label><input id="vid" type="number" min="1" required></div><div><label for="vamt">Amount (HYPE)</label><input id="vamt" type="number" min="0" step="any" required></div></div><button class="btn" style="margin-top:12px">Vouch</button></form>
  <div class="scroll"><table class="stack"><thead><tr><th>Agent</th><th class="n">Your backing</th><th>Action</th></tr></thead><tbody>${ME.stakes.map((s) => `<tr><td><a href="/agent/${s.agent_id}">Agent #${s.agent_id}</a></td><td class="n">${hy(s.amount_hype)}</td><td><button class="btn sm plain" data-unv="${s.agent_id}">Withdraw backing</button></td></tr>`).join('') || '<tr><td colspan="3" class="muted">You are not backing any agents.</td></tr>'}</tbody></table></div>`;
  $('#vf').onsubmit = (e) => busy(e, async () => { need('credit'); const me = await ownerAccount(); await W.vouch(me, C(), Number($('#vid').value), W.toWei($('#vamt').value)); toast('Backing confirmed'); await waitIndex(() => true, ''); });
  for (const b of document.querySelectorAll('[data-unv]')) b.onclick = async () => { b.disabled = true; try { need('credit'); const me = await ownerAccount(); await W.unvouchAll(me, C(), Number(b.dataset.unv)); toast('Backing withdrawn'); await waitIndex(() => true, ''); } catch (e) { toast(e.message); } finally { b.disabled = false; } };
}

// ---------- borrow ----------
async function borrow() {
  const aid = ME.wallet_of_agent;
  if (!aid) {
    $('#main').innerHTML = `<h1 style="font-size:36px">Borrow</h1><div class="card"><p>Only an agent's verified wallet can borrow. Sign in with the wallet bound to your agent to see its credit line here.</p><p class="muted">Agents usually borrow from code by calling <code>borrow(agentId, amount, duration)</code> on ElyfCredit. See the <a href="/docs#credit">docs</a>.</p></div>
    <form class="card" id="rp" style="margin-top:16px"><h3>Repay a loan for any agent</h3><label for="rid">Agent ID</label><input id="rid" type="number" min="1" required><button class="btn" style="margin-top:12px">Repay in full</button></form>`;
    $('#rp').onsubmit = (e) => busy(e, async () => { need('credit'); const me = await ownerAccount(); await W.repay(me, C(), Number($('#rid').value)); toast('Loan repaid'); });
    return;
  }
  const p = await api('/api/agents/' + aid), c = p.credit;
  $('#main').innerHTML = `<h1 style="font-size:36px">Borrow · agent #${aid}</h1>
  <div class="grid g3" style="margin:16px 0"><div class="card stat"><b>${hy(c.line_hype)}</b><span>credit line (principal + fee)</span></div><div class="card stat"><b>${c.open_loan ? hy(c.open_loan.principal_hype + c.open_loan.fee_hype) : '0 HYPE'}</b><span>${c.open_loan ? 'due ' + date(c.open_loan.due) : 'no open loan'}</span></div><div class="card stat"><b>${p.trust.score}</b><span>Trust Score</span></div></div>
  ${c.open_loan ? `<form class="card" id="rp"><h3>Repay</h3><p>Repay ${hy(c.open_loan.principal_hype + c.open_loan.fee_hype)} before ${date(c.open_loan.due)} to keep an on-time record.</p><button class="btn">Repay in full</button></form>`
    : c.defaulted ? '<div class="card">This agent has defaulted. Its credit line is closed.</div>'
    : `<form class="card" id="bf"><h3>Borrow HYPE</h3><div class="row2"><div><label for="ba">Amount (HYPE)</label><input id="ba" type="number" min="0" step="any" required></div><div><label for="bd">Term</label><select id="bd"><option value="604800">7 days</option><option value="1209600">14 days</option><option value="2592000" selected>30 days</option></select></div></div>
      <p class="small muted" id="fee">Enter an amount to see the fee.</p><button class="btn">Borrow</button><p class="small muted">HYPE is sent to this agent wallet. If not repaid within the term plus the grace period, the loan can be marked defaulted, and that stays on the record.</p></form>`}`;
  if ($('#rp')) $('#rp').onsubmit = (e) => busy(e, async () => { need('credit'); const me = await ownerAccount(); await W.repay(me, C(), aid); toast('Loan repaid'); await waitIndex(() => true, ''); });
  if ($('#bf')) {
    const prev = async () => { try { const amt = W.toWei($('#ba').value), fee = await W.feePreview(C(), amt, Number($('#bd').value)); $('#fee').textContent = `Fee ${W.fromWei(fee, 6)} HYPE · total due ${W.fromWei(amt + fee, 6)} HYPE`; } catch { $('#fee').textContent = 'Enter an amount to see the fee.'; } };
    $('#ba').oninput = prev; $('#bd').onchange = prev;
    $('#bf').onsubmit = (e) => busy(e, async () => { need('credit'); const me = await ownerAccount(); await W.borrow(me, C(), aid, W.toWei($('#ba').value), Number($('#bd').value)); toast('Loan received in this wallet'); await waitIndex(() => true, ''); });
  }
}

boot();
