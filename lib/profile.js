// Financial profile: identity, ownership, reputation, credit and payments read together for one agent ID.
import { cfg } from './config.js';
import { one, all } from './db.js';
import { scoreAgent, relatedAddresses } from './score.js';
import { loadRegistration } from './registration.js';
import { poolState } from './indexer.js';

const hype = (m) => m / 1e6; // micro-HYPE → HYPE
export const getAgent = (id) => one('SELECT * FROM agents WHERE id=?', Number(id));

export function nameOf(a) {
  try {
    const prefix = `${cfg.publicUrl}/r/`;
    if (a.uri && a.uri.startsWith(prefix)) { const r = one('SELECT json FROM registrations WHERE slug=?', a.uri.slice(prefix.length).replace(/\.json$/, '')); return r ? JSON.parse(r.json).name : null; }
    const c = one('SELECT body FROM uri_cache WHERE uri=?', a.uri || ''); return c?.body ? String(JSON.parse(c.body).name || '') || null : null;
  } catch { return null; }
}

export function agentSummary(a) {
  const s = scoreAgent(a);
  const name = nameOf(a);
  return { id: a.id, name: name ? String(name).slice(0, 60) : null, owner: a.owner, wallet: a.wallet, score: s.score, band: s.band, defaulted: !!a.defaulted, registered_at: a.registered_at };
}

export async function fullProfile(id, { includePayments = 20 } = {}) {
  const a = getAgent(id);
  if (!a) return null;
  const s = scoreAgent(a), reg = await loadRegistration(a), related = relatedAddresses(a);
  const stakes = all('SELECT backer, amount FROM stakes WHERE agent_id=? AND amount>0 ORDER BY amount DESC', a.id);
  const line = a.defaulted ? 0 : stakes.reduce((x, y) => x + y.amount, 0);
  const loans = all('SELECT principal, fee, due, borrowed_at, status, closed_at, covered, tx FROM loans WHERE agent_id=? ORDER BY borrowed_at DESC', a.id);
  const open = loans.find((l) => l.status === 'open');
  const payers = new Set(all('SELECT DISTINCT from_addr FROM payments WHERE agent_to=?', a.id).map((r) => r.from_addr));
  const feedback = all('SELECT from_addr, score, tag, payment_tx, comment, tx, ts FROM feedback WHERE agent_id=? ORDER BY ts DESC LIMIT 50', a.id)
    .map((f) => ({ ...f, verified_payer: payers.has(f.from_addr) && !related.has(f.from_addr) }));
  const fbAll = all('SELECT from_addr, score FROM feedback WHERE agent_id=?', a.id);
  const verifiedFb = fbAll.filter((f) => payers.has(f.from_addr) && !related.has(f.from_addr));
  const pay = (dir) => one(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM payments WHERE ${dir}=?`, a.id);
  const pin = pay('agent_to'), pout = pay('agent_from');
  const recent = includePayments ? all('SELECT tx, ts, from_addr, to_addr, amount, agent_from, agent_to FROM payments WHERE agent_from=? OR agent_to=? ORDER BY ts DESC LIMIT ?', a.id, a.id, includePayments)
    .map((p) => ({ tx: p.tx, ts: p.ts, direction: p.agent_to === a.id ? 'in' : 'out', counterparty: p.agent_to === a.id ? p.from_addr : p.to_addr, amount_hype: hype(p.amount),
      related: p.agent_to === a.id ? related.has(p.from_addr) : related.has(p.to_addr) })) : [];
  return {
    agent_id: a.id,
    identity: { registry: cfg.identity, chain_id: cfg.chainId, uri: a.uri, registered_at: a.registered_at, registration: reg.file, registration_source: reg.source,
      registration_linked: reg.linked, registration_error: reg.error },
    ownership: { owner: a.owner, owner_since: a.owner_since, ownership_changes: a.transfers, wallet: a.wallet,
      history: all('SELECT owner, since, tx FROM ownership WHERE agent_id=? ORDER BY since', a.id), wallet_history: all('SELECT wallet, since, tx FROM wallet_history WHERE agent_id=? ORDER BY since', a.id) },
    trust: s,
    credit: { line_hype: hype(line), defaulted: !!a.defaulted, backers: stakes.map((x) => ({ backer: x.backer, amount_hype: hype(x.amount), related: related.has(x.backer) })),
      open_loan: open ? { principal_hype: hype(open.principal), fee_hype: hype(open.fee), due: open.due, tx: open.tx } : null,
      loans: loans.map((l) => ({ principal_hype: hype(l.principal), fee_hype: hype(l.fee), due: l.due, borrowed_at: l.borrowed_at, status: l.status, closed_at: l.closed_at, covered_by_backers_hype: hype(l.covered || 0), tx: l.tx })) },
    payments: { received_hype: hype(pin.s), received_count: pin.n, sent_hype: hype(pout.s), sent_count: pout.n, recent },
    feedback: { count: fbAll.length, verified_count: verifiedFb.length, verified_average: verifiedFb.length ? Math.round(verifiedFb.reduce((x, f) => x + f.score, 0) / verifiedFb.length) : null,
      unverified_count: fbAll.length - verifiedFb.length, items: feedback, note: 'Feedback is not part of the Trust Score. It is marked verified only when its author has paid this agent.' },
    as_of: { indexed_block: Number(one("SELECT v FROM kv WHERE k='index_block'")?.v || 0) - 1, indexed_at: Number(one("SELECT v FROM kv WHERE k='index_time'")?.v || 0) },
  };
}

export function poolSummary() {
  const p = poolState(), total = p.cash + p.outstanding;
  return { liquidity_hype: hype(p.cash), outstanding_hype: hype(p.outstanding), total_assets_hype: hype(total), utilization: total ? p.outstanding / total : 0,
    total_shares: p.shares.toString(),
    backed_hype: hype(one('SELECT COALESCE(SUM(amount),0) s FROM stakes').s), open_loans: one("SELECT COUNT(*) n FROM loans WHERE status='open'").n,
    repaid: one("SELECT COUNT(*) n FROM loans WHERE status IN ('repaid','repaid_late')").n, defaults: one("SELECT COUNT(*) n FROM loans WHERE status='defaulted'").n };
}
