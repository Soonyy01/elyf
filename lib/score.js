// Elyf Trust Score (0–1000), amounts in HYPE, built only from records on Elysium and shown component by component.
// Task quality and unverified feedback are deliberately not part of the score.
import { cfg } from './config.js';
import { one, all } from './db.js';

const DAY = 864e5;
const logScale = (x, full) => Math.min(1, Math.log10(1 + Math.max(0, x)) / Math.log10(1 + full));
const lc = (a) => (a ? String(a).toLowerCase() : a);
export const COMPONENTS = [
  { key: 'backing', label: 'Independent backing', max: 250, desc: `HYPE that others have locked to vouch for this agent; full marks at ${cfg.backingFullHype} HYPE. Backing from the owner or its other agents does not count.` },
  { key: 'repayment', label: 'Repayment record', max: 250, desc: 'Loans repaid on time, weighted by how many loans the agent has taken. Late repayments count half.' },
  { key: 'income', label: 'Independent income', max: 200, desc: `HYPE received through ElyfPayments from payers the agent does not control: amount (full marks at ${cfg.incomeFullHype} HYPE) and number of distinct payers (full marks at 50).` },
  { key: 'tenure', label: 'Tenure', max: 150, desc: 'Time since registration, restarting whenever the agent changes owner. Full marks at 180 days.' },
  { key: 'covered', label: 'Obligations honored', max: 150, desc: `Debts this agent's wallet covered as a backer when an agent it vouched for defaulted; full marks at ${cfg.coveredFullHype} HYPE.` },
];
export const PENALTY_PER_DEFAULT = 300;
export function band(score) { return score >= 700 ? 'Established' : score >= 450 ? 'Reliable' : score >= 200 ? 'Emerging' : 'New'; }

/** Addresses that are related to an agent: its owner, its own wallets, other agents of the same owner, and
 *  anyone the agent has paid before (circular flows). Payments from these do not count as independent income. */
export function relatedAddresses(agent) {
  const set = new Set([lc(agent.owner)]);
  for (const r of all('SELECT DISTINCT wallet FROM wallet_history WHERE agent_id=? AND wallet IS NOT NULL', agent.id)) set.add(r.wallet);
  for (const r of all('SELECT DISTINCT wallet FROM wallet_history WHERE agent_id IN (SELECT id FROM agents WHERE owner=? AND id<>?) AND wallet IS NOT NULL', lc(agent.owner), agent.id)) set.add(r.wallet);
  for (const r of all('SELECT DISTINCT owner FROM ownership WHERE agent_id=?', agent.id)) set.add(r.owner);
  if (cfg.credit) set.add(lc(cfg.credit));
  if (cfg.payments) set.add(lc(cfg.payments));
  return set;
}

export function scoreAgent(agent) {
  const related = relatedAddresses(agent);
  const outTo = new Set(all('SELECT DISTINCT to_addr FROM payments WHERE agent_from=?', agent.id).map((r) => r.to_addr));

  // backing
  const stakes = all('SELECT backer, amount FROM stakes WHERE agent_id=? AND amount>0', agent.id);
  const indepBacking = stakes.filter((s) => !related.has(s.backer)).reduce((s, x) => s + x.amount, 0);
  const backers = stakes.filter((s) => !related.has(s.backer)).length;
  const backing = Math.round(250 * logScale(indepBacking / 1e6, cfg.backingFullHype));

  // repayment
  const L = one(`SELECT SUM(status='repaid') onTime, SUM(status='repaid_late') late, SUM(status='defaulted') defaults, SUM(status='open') open FROM loans WHERE agent_id=?`, agent.id);
  const onTime = L.onTime || 0, late = L.late || 0, defaults = L.defaults || 0, closed = onTime + late + defaults;
  const repayment = closed ? Math.round(250 * ((onTime + 0.5 * late) / closed) * Math.min(1, (onTime + late) / 5)) : 0;

  // independent income (payments where the agent received HYPE)
  const incoming = all('SELECT from_addr, amount FROM payments WHERE agent_to=?', agent.id);
  const indep = incoming.filter((p) => !related.has(p.from_addr) && !outTo.has(p.from_addr));
  const indepAmount = indep.reduce((s, p) => s + p.amount, 0), payers = new Set(indep.map((p) => p.from_addr)).size;
  const income = Math.round(100 * logScale(indepAmount / 1e6, cfg.incomeFullHype) + 100 * Math.min(1, payers / 50));

  // tenure (restarts on ownership change)
  const days = Math.max(0, (Date.now() - agent.owner_since) / DAY);
  const tenure = Math.round(150 * Math.min(1, days / 180));

  // obligations honored as a backer
  const wallets = all('SELECT DISTINCT wallet FROM wallet_history WHERE agent_id=? AND wallet IS NOT NULL', agent.id).map((r) => r.wallet);
  const coveredAmt = wallets.length ? one(`SELECT COALESCE(SUM(amount),0) s FROM covered WHERE backer IN (${wallets.map(() => '?').join(',')})`, ...wallets).s : 0;
  const covered = Math.round(150 * logScale(coveredAmt / 1e6, cfg.coveredFullHype));

  const parts = { backing, repayment, income, tenure, covered };
  const gross = Object.values(parts).reduce((a, b) => a + b, 0);
  const penalty = defaults * PENALTY_PER_DEFAULT;
  const score = Math.max(0, Math.min(1000, gross - penalty));
  return {
    score, band: band(score), penalty,
    components: COMPONENTS.map((c) => ({ ...c, points: parts[c.key] })),
    facts: { independent_backing_hype: indepBacking / 1e6, independent_backers: backers, loans_on_time: onTime, loans_late: late, defaults, open_loans: L.open || 0,
      independent_income_hype: indepAmount / 1e6, independent_payers: payers, related_income_hype: (incoming.reduce((s, p) => s + p.amount, 0) - indepAmount) / 1e6,
      days_with_current_owner: Math.floor(days), ownership_changes: agent.transfers, covered_for_others_hype: coveredAmt / 1e6 },
  };
}
