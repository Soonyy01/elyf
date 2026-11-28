// Elysium indexer: reads Elyf identity, reputation, credit and payment events. HYPE amounts (18 decimals) are stored
// as integers in micro-HYPE (1e-6 HYPE) so they fit SQLite integers; pool shares are kept as exact decimal strings.
import { cfg } from './config.js';
import { one, all, run, tx, kvGet, kvSet, now } from './db.js';
import { getLogs, blockNumber, blockTime, topic, decode, topicAddr, topicNum } from './chain.js';

export const log = (...a) => console.log(new Date().toISOString(), ...a);
const T = {
  Registered: topic('Registered(uint256,string,address)'),
  URIUpdated: topic('URIUpdated(uint256,string)'),
  AgentWalletSet: topic('AgentWalletSet(uint256,address)'),
  Transfer: topic('Transfer(address,address,uint256)'),
  FeedbackGiven: topic('FeedbackGiven(uint256,address,uint8,string,bytes32,string)'),
  Deposited: topic('Deposited(address,uint256,uint256)'),
  Withdrawn: topic('Withdrawn(address,uint256,uint256)'),
  Vouched: topic('Vouched(uint256,address,uint256)'),
  Unvouched: topic('Unvouched(uint256,address,uint256)'),
  Borrowed: topic('Borrowed(uint256,uint256,uint256,uint64)'),
  Repaid: topic('Repaid(uint256,address,uint256,bool)'),
  Defaulted: topic('Defaulted(uint256,uint256,uint256)'),
  Paid: topic('Paid(address,address,uint256,bytes32)'),
};
export { T as TOPICS };
const lc = (a) => (a ? String(a).toLowerCase() : a);
const N = (b) => Number(b);
const M = (wei) => Number(BigInt(wei) / 1000000000000n); // wei → micro-HYPE
const pool = (k) => one('SELECT v FROM pool WHERE k=?', k)?.v ?? 0;
const poolAdd = (k, d) => run('INSERT INTO pool(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=v+excluded.v', k, Math.round(d));
const big = (k) => BigInt(kvGet(k, '0'));
const bigAdd = (k, d) => kvSet(k, (big(k) + d).toString());

/** Which agent owned `wallet` at time `ts` (ms)? */
export function agentForWallet(wallet, ts) {
  const rows = all('SELECT agent_id, wallet, since FROM wallet_history WHERE agent_id IN (SELECT DISTINCT agent_id FROM wallet_history WHERE wallet=?) ORDER BY since', lc(wallet));
  let found = null;
  const byAgent = new Map();
  for (const r of rows) { if (!byAgent.has(r.agent_id)) byAgent.set(r.agent_id, []); byAgent.get(r.agent_id).push(r); }
  for (const [aid, hist] of byAgent) for (let i = 0; i < hist.length; i++) {
    const end = hist[i + 1]?.since ?? Infinity;
    if (hist[i].wallet === lc(wallet) && ts >= hist[i].since && ts < end) found = aid;
  }
  return found;
}

function handleContractLog(l, ts) {
  const id = `${l.transactionHash}:${N(BigInt(l.logIndex))}`;
  if (one('SELECT 1 FROM events WHERE id=?', id)) return;
  run('INSERT INTO events(id) VALUES(?)', id);
  const t0 = l.topics[0], addr = lc(l.address), txh = l.transactionHash;
  if (addr === lc(cfg.identity)) {
    if (t0 === T.Registered) {
      const aid = N(topicNum(l.topics[1])), owner = topicAddr(l.topics[2]); const [uri] = decode(['string'], l.data);
      run('INSERT OR IGNORE INTO agents(id,owner,uri,registered_at,owner_since) VALUES(?,?,?,?,?)', aid, owner, uri, ts, ts);
      run('INSERT INTO ownership(agent_id,owner,since,tx) VALUES(?,?,?,?)', aid, owner, ts, txh);
    } else if (t0 === T.URIUpdated) {
      const [uri] = decode(['string'], l.data); run('UPDATE agents SET uri=? WHERE id=?', uri, N(topicNum(l.topics[1])));
    } else if (t0 === T.AgentWalletSet) {
      const aid = N(topicNum(l.topics[1])), w = topicAddr(l.topics[2]); const wallet = /^0x0{40}$/.test(w) ? null : w;
      run('UPDATE agents SET wallet=? WHERE id=?', wallet, aid);
      run('INSERT INTO wallet_history(agent_id,wallet,since,tx) VALUES(?,?,?,?)', aid, wallet, ts, txh);
    } else if (t0 === T.Transfer && l.topics.length === 4) {
      const from = topicAddr(l.topics[1]), to = topicAddr(l.topics[2]), aid = N(topicNum(l.topics[3]));
      if (!/^0x0{40}$/.test(from)) {
        run('UPDATE agents SET owner=?, owner_since=?, transfers=transfers+1 WHERE id=?', to, ts, aid);
        run('INSERT INTO ownership(agent_id,owner,since,tx) VALUES(?,?,?,?)', aid, to, ts, txh);
      }
    }
  } else if (addr === lc(cfg.reputation) && t0 === T.FeedbackGiven) {
    const [score, tag, ptx, comment] = decode(['uint8', 'string', 'bytes32', 'string'], l.data);
    run('INSERT OR IGNORE INTO feedback(id,agent_id,from_addr,score,tag,payment_tx,comment,tx,ts) VALUES(?,?,?,?,?,?,?,?,?)', id, N(topicNum(l.topics[1])), topicAddr(l.topics[2]),
      N(score), tag.slice(0, 32), /^0x0{64}$/.test(ptx) ? null : ptx, comment.slice(0, 280), txh, ts);
  } else if (addr === lc(cfg.payments) && t0 === T.Paid) {
    handlePaid(l, ts);
  } else if (addr === lc(cfg.credit)) {
    if (t0 === T.Deposited || t0 === T.Withdrawn) {
      const lender = topicAddr(l.topics[1]); const [assets, shares] = decode(['uint256', 'uint256'], l.data); const sign = t0 === T.Deposited ? 1n : -1n;
      const cur = BigInt(one('SELECT shares FROM lenders WHERE address=?', lender)?.shares || '0');
      run('INSERT INTO lenders(address,shares) VALUES(?,?) ON CONFLICT(address) DO UPDATE SET shares=excluded.shares', lender, (cur + sign * shares).toString());
      poolAdd('cash', Number(sign) * M(assets)); bigAdd('pool_shares', sign * shares);
    } else if (t0 === T.Vouched || t0 === T.Unvouched) {
      const aid = N(topicNum(l.topics[1])), backer = topicAddr(l.topics[2]); const [amt] = decode(['uint256'], l.data); const sign = t0 === T.Vouched ? 1 : -1;
      run('INSERT INTO stakes(agent_id,backer,amount) VALUES(?,?,?) ON CONFLICT(agent_id,backer) DO UPDATE SET amount=MAX(0, amount+excluded.amount)', aid, backer, sign * M(amt));
    } else if (t0 === T.Borrowed) {
      const aid = N(topicNum(l.topics[1])); const [p, fee, due] = decode(['uint256', 'uint256', 'uint64'], l.data);
      run("INSERT INTO loans(id,agent_id,principal,fee,due,borrowed_at,status,tx) VALUES(?,?,?,?,?,?,'open',?)", id, aid, M(p), M(fee), N(due) * 1000, ts, txh);
      poolAdd('cash', -M(p)); poolAdd('outstanding', M(p));
    } else if (t0 === T.Repaid) {
      const aid = N(topicNum(l.topics[1])); const [amt, onTime] = decode(['uint256', 'bool'], l.data);
      const loan = one("SELECT * FROM loans WHERE agent_id=? AND status='open' ORDER BY borrowed_at DESC LIMIT 1", aid);
      if (loan) { run('UPDATE loans SET status=?, closed_at=? WHERE id=?', onTime ? 'repaid' : 'repaid_late', ts, loan.id); poolAdd('outstanding', -loan.principal); }
      poolAdd('cash', M(amt));
    } else if (t0 === T.Defaulted) {
      const aid = N(topicNum(l.topics[1])); const [, cover] = decode(['uint256', 'uint256'], l.data);
      const loan = one("SELECT * FROM loans WHERE agent_id=? AND status='open' ORDER BY borrowed_at DESC LIMIT 1", aid);
      if (loan) { run("UPDATE loans SET status='defaulted', closed_at=?, covered=? WHERE id=?", ts, M(cover), loan.id); poolAdd('outstanding', -loan.principal); }
      poolAdd('cash', M(cover));
      run('UPDATE agents SET defaulted=1 WHERE id=?', aid);
      const stakes = all('SELECT * FROM stakes WHERE agent_id=? AND amount>0', aid), total = stakes.reduce((s, x) => s + x.amount, 0);
      for (const s of stakes) {
        const share = total ? Math.floor((M(cover) * s.amount) / total) : 0;
        run('UPDATE stakes SET amount=MAX(0, amount-?) WHERE agent_id=? AND backer=?', share, aid, s.backer);
        if (share > 0) run('INSERT INTO covered(backer,agent_id,amount,ts) VALUES(?,?,?,?)', s.backer, aid, share, ts);
      }
    }
  }
}

function handlePaid(l, ts) {
  const id = `${l.transactionHash}:${N(BigInt(l.logIndex))}`;
  if (one('SELECT 1 FROM payments WHERE id=?', id)) return;
  const from = topicAddr(l.topics[1]), to = topicAddr(l.topics[2]); const [v] = decode(['uint256', 'bytes32'], l.data);
  const af = agentForWallet(from, ts), at = agentForWallet(to, ts);
  if (af === null && at === null) return;
  run('INSERT INTO payments(id,tx,block,ts,from_addr,to_addr,amount,agent_from,agent_to) VALUES(?,?,?,?,?,?,?,?,?)', id, l.transactionHash, N(BigInt(l.blockNumber)), ts, from, to, M(v), af, at);
}

const sortLogs = (a, b) => N(BigInt(a.blockNumber)) - N(BigInt(b.blockNumber)) || N(BigInt(a.logIndex)) - N(BigInt(b.logIndex));
async function withTimes(logs) { const out = []; for (const l of logs) out.push([l, await blockTime(N(BigInt(l.blockNumber)))]); return out; }

export async function indexOnce() {
  const contracts = [cfg.identity, cfg.reputation, cfg.credit, cfg.payments].filter(Boolean);
  if (!contracts.length) return;
  const head = (await blockNumber()) - cfg.confirmations;
  let from = Number(kvGet('index_block', cfg.startBlock || Math.max(0, head - 5000)));
  while (from <= head) {
    const to = Math.min(head, from + cfg.logChunk - 1);
    const cLogs = (await getLogs({ address: contracts }, from, to)).sort(sortLogs);
    const cTimed = await withTimes(cLogs);
    tx(() => { for (const [l, ts] of cTimed) handleContractLog(l, ts); kvSet('index_block', to + 1); kvSet('index_time', now()); });
    from = to + 1;
  }
}

export const poolState = () => ({ cash: pool('cash'), outstanding: pool('outstanding'), shares: big('pool_shares') });

export function startIndexer() {
  if (!cfg.indexerEnabled) return log('[indexer] disabled');
  let busy = false;
  const tick = async () => { if (busy) return; busy = true; try { await indexOnce(); } catch (e) { log('[indexer]', e.message); } finally { busy = false; } };
  tick(); setInterval(tick, cfg.pollMs);
}
