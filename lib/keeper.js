// Optional keeper: marks overdue loans as defaulted on ElyfCredit, so backing repays lenders on time.
// markDefault() is permissionless; the keeper only pays gas. Use a dedicated wallet holding a little HYPE.
import { cfg } from './config.js';
import { all } from './db.js';
import { ethCall, sendTx, waitReceipt, decode, explorerTx, calldata } from './chain.js';
import { privToAddress } from './secp.js';

const log = (...a) => console.log(new Date().toISOString(), '[keeper]', ...a);

/** Check every open loan on-chain and mark the overdue ones. Returns the agent IDs that were marked. */
export async function runKeeperOnce({ privateKey = cfg.keeperKey, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!privateKey || !cfg.credit) return [];
  const grace = Number(BigInt(await ethCall(cfg.credit, 'gracePeriod()')));
  const candidates = all("SELECT DISTINCT agent_id FROM loans WHERE status='open' AND due < ?", (nowSec - grace) * 1000).map((r) => r.agent_id);
  const marked = [];
  for (const agentId of candidates) {
    try {
      const [principal, , due] = decode(['uint128', 'uint128', 'uint64'], await ethCall(cfg.credit, 'loans(uint256)', ['uint256'], [agentId]));
      if (principal === 0n || Number(due) + grace >= nowSec) continue; // repaid or not overdue on-chain
      const hash = await sendTx({ privateKey, to: cfg.credit, data: calldata('markDefault(uint256)', ['uint256'], [agentId]) });
      const rc = await waitReceipt(hash);
      if (rc?.status === '0x1') { marked.push(agentId); log(`agent #${agentId} marked defaulted ${explorerTx(hash)}`); }
      else log(`agent #${agentId}: transaction ${hash} did not succeed`);
    } catch (e) { log(`agent #${agentId}: ${e.message}`); }
  }
  return marked;
}

export function startKeeper() {
  if (!cfg.keeperKey) return;
  if (!cfg.credit) return log('CREDIT_ADDRESS not set; keeper disabled');
  log(`enabled, wallet ${privToAddress(cfg.keeperKey)}, every ${cfg.keeperIntervalMin} min`);
  let busy = false;
  const tick = async () => { if (busy) return; busy = true; try { await runKeeperOnce(); } catch (e) { log(e.message); } finally { busy = false; } };
  setTimeout(tick, 15000); setInterval(tick, cfg.keeperIntervalMin * 60000);
}
