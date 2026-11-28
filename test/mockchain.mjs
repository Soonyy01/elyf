// A small mock of Elysium for tests: JSON-RPC server that "executes" calls to the Elyf contracts and emits real events.
import { createServer } from 'node:http';
import { encodeArgs, topic, decode } from '../lib/chain.js';
import { keccak256, toHex, fromHex, selector } from '../lib/keccak.js';
import { recoverAddress, personalHash, rlp } from '../lib/secp.js';

export const t32 = (a) => '0x' + a.replace(/^0x/, '').toLowerCase().padStart(64, '0');
export const n32 = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
export const H = (h) => BigInt(Math.round(h * 1e6)) * 10n ** 12n;

function rlpDecode(b, i = 0) {
  const p = b[i];
  if (p < 0x80) return [b.slice(i, i + 1), i + 1];
  if (p < 0xb8) return [b.slice(i + 1, i + 1 + p - 0x80), i + 1 + p - 0x80];
  if (p < 0xc0) { const ll = p - 0xb7, len = Number(BigInt(toHex(b.slice(i + 1, i + 1 + ll)))); return [b.slice(i + 1 + ll, i + 1 + ll + len), i + 1 + ll + len]; }
  let len, start;
  if (p < 0xf8) { len = p - 0xc0; start = i + 1; } else { const ll = p - 0xf7; len = Number(BigInt(toHex(b.slice(i + 1, i + 1 + ll)))); start = i + 1 + ll; }
  const out = []; let j = start; while (j < start + len) { const [x, n] = rlpDecode(b, j); out.push(x); j = n; } return [out, start + len];
}
const big = (b) => (b.length ? BigInt(toHex(b)) : 0n);
const pad32 = (b) => new Uint8Array([...new Uint8Array(Math.max(0, 32 - b.length)), ...b]);

export function createMockChain({ identity, reputation, credit, payments, chainId = 99901, bindingHash = '0x' + 'ab'.repeat(32) }) {
  const lc = (a) => a.toLowerCase();
  const st = { block: 1000, logs: [], receipts: {}, txs: {}, times: {}, nonces: {}, sent: [], agents: 0, owners: {}, wallets: {}, loans: {}, stakes: {}, errors: [] };
  let li = 0;
  const now = () => Math.floor(Date.now() / 1000);
  function emit(address, sig, topics, types = [], values = [], ts = now(), txh = null) {
    st.block += 1; st.times[st.block] = ts;
    const l = { address, topics: [topic(sig), ...topics], data: '0x' + encodeArgs(types, values), blockNumber: '0x' + st.block.toString(16), transactionHash: txh || '0x' + (++li).toString(16).padStart(64, '0'), logIndex: '0x0' };
    st.logs.push(l); return l;
  }
  const args = (types, data) => decode(types, '0x' + data.slice(10));
  const fail = (m) => { throw new Error(m); };

  /** Execute a call to an Elyf contract. Returns the logs it emitted. Throws on revert. */
  function execute({ from, to, value, data, hash }) {
    const sel = data.slice(0, 10), out = [];
    const ev = (address, sig, topics, types = [], values = []) => { const l = emit(address, sig, topics, types, values, now(), hash); l.logIndex = '0x' + out.length.toString(16); out.push(l); };
    if (to === lc(identity)) {
      if (sel === selector('register(string)')) {
        const [uri] = args(['string'], data); const id = ++st.agents; st.owners[id] = from;
        ev(identity, 'Transfer(address,address,uint256)', [t32('0x0'), t32(from), n32(id)]);
        ev(identity, 'Registered(uint256,string,address)', [n32(id), t32(from)], ['string'], [uri]);
      } else if (sel === selector('setAgentWallet(uint256,address,uint256,bytes)')) {
        const [id, wallet, deadline, sig] = args(['uint256', 'address', 'uint256', 'bytes'], data);
        if (st.owners[Number(id)] !== from) fail('NOT_AUTHORIZED');
        if (Number(deadline) < now()) fail('EXPIRED');
        if (lc(recoverAddress(personalHash(bindingHash), sig)) !== lc(wallet)) fail('BAD_SIGNATURE');
        st.wallets[Number(id)] = lc(wallet);
        ev(identity, 'AgentWalletSet(uint256,address)', [n32(id), t32(wallet)]);
      } else if (sel === selector('transferFrom(address,address,uint256)')) {
        const [f, t, id] = args(['address', 'address', 'uint256'], data);
        if (st.owners[Number(id)] !== from || lc(f) !== from) fail('NOT_AUTHORIZED');
        st.owners[Number(id)] = lc(t); delete st.wallets[Number(id)];
        ev(identity, 'AgentWalletSet(uint256,address)', [n32(id), t32('0x0')]);
        ev(identity, 'Transfer(address,address,uint256)', [t32(f), t32(t), n32(id)]);
      } else fail('unknown identity call ' + sel);
    } else if (to === lc(reputation)) {
      const [id, score, tag, ptx, comment] = args(['uint256', 'uint8', 'string', 'bytes32', 'string'], data);
      if (st.owners[Number(id)] === from || st.wallets[Number(id)] === from) fail('SELF_FEEDBACK');
      ev(reputation, 'FeedbackGiven(uint256,address,uint8,string,bytes32,string)', [n32(id), t32(from)], ['uint8', 'string', 'bytes32', 'string'], [score, tag, ptx, comment]);
    } else if (to === lc(payments)) {
      const [payTo, ref] = args(['address', 'bytes32'], data);
      if (value <= 0n) fail('ZERO');
      ev(payments, 'Paid(address,address,uint256,bytes32)', [t32(from), t32(payTo)], ['uint256', 'bytes32'], [value, ref]);
    } else if (to === lc(credit)) {
      if (sel === selector('deposit()')) ev(credit, 'Deposited(address,uint256,uint256)', [t32(from)], ['uint256', 'uint256'], [value, value * 1000000n]);
      else if (sel === selector('vouch(uint256)')) {
        const [id] = args(['uint256'], data); st.stakes[Number(id)] = (st.stakes[Number(id)] || 0n) + value;
        ev(credit, 'Vouched(uint256,address,uint256)', [n32(id), t32(from)], ['uint256'], [value]);
      } else if (sel === selector('borrow(uint256,uint256,uint32)')) {
        const [id, amount, duration] = args(['uint256', 'uint256', 'uint256'], data);
        if (st.wallets[Number(id)] !== from) fail('NOT_AGENT_WALLET');
        const fee = feeFor(amount, duration);
        if (amount + fee > (st.stakes[Number(id)] || 0n)) fail('OVER_LINE');
        const due = BigInt(now()) + duration; st.loans[Number(id)] = [amount, fee, due];
        ev(credit, 'Borrowed(uint256,uint256,uint256,uint64)', [n32(id)], ['uint256', 'uint256', 'uint64'], [amount, fee, due]);
      } else if (sel === selector('repay(uint256)')) {
        const [id] = args(['uint256'], data); const l = st.loans[Number(id)];
        if (!l) fail('NO_LOAN'); if (value < l[0] + l[1]) fail('INSUFFICIENT_PAYMENT');
        delete st.loans[Number(id)];
        ev(credit, 'Repaid(uint256,address,uint256,bool)', [n32(id), t32(from)], ['uint256', 'bool'], [l[0] + l[1], true]);
      } else if (sel === selector('markDefault(uint256)')) {
        const [id] = args(['uint256'], data); delete st.loans[Number(id)];
        ev(credit, 'Defaulted(uint256,uint256,uint256)', [n32(id)], ['uint256', 'uint256'], [H(1), H(1)]);
      } else fail('unknown credit call ' + sel);
    } else if (data !== '0x') fail('call to unknown contract ' + to);
    return out;
  }
  const feeFor = (p, d) => (p * 1200n * d + 365n * 86400n * 10000n - 1n) / (365n * 86400n * 10000n);

  function mine({ from, to, value, data, chainId: cid }) {
    const hash = toHex(keccak256(new TextEncoder().encode(`${from}:${st.nonces[from] || 0}:${data}:${Math.random()}`)));
    st.nonces[from] = (st.nonces[from] || 0) + 1;
    const tx = { hash, from, to, value, data, chainId: cid }; st.sent.push(tx);
    st.txs[hash] = { from, to, value: '0x' + value.toString(16) };
    let logs = [], status = '0x1';
    try { logs = execute(tx); } catch (e) { status = '0x0'; st.errors.push(e.message); }
    st.receipts[hash] = { status, blockNumber: '0x' + st.block.toString(16), logs, transactionHash: hash };
    return hash;
  }
  function sendRaw(raw) {
    const [f] = rlpDecode(fromHex(raw));
    const [nonce, gasPrice, gas, toB, valueB, dataB, vB, rB, sB] = f;
    const v = big(vB), cid = (v - 35n) / 2n, rec = Number((v - 35n) % 2n);
    const unsigned = rlp([big(nonce), big(gasPrice), big(gas), toB, big(valueB), dataB, cid, 0n, 0n]);
    const from = lc(recoverAddress(keccak256(unsigned), toHex(new Uint8Array([...pad32(rB), ...pad32(sB), 27 + rec]))));
    return mine({ from, to: lc(toHex(toB)), value: big(valueB), data: toHex(dataB), chainId: Number(cid) });
  }
  function ethCall({ to, data }) {
    const sel = data.slice(0, 10);
    if (sel === selector('walletBindingHash(uint256,address,uint256)')) return bindingHash;
    if (sel === selector('gracePeriod()')) return n32(3 * 86400);
    if (sel === selector('feeFor(uint256,uint256)')) { const [p, d] = args(['uint256', 'uint256'], data); return n32(feeFor(p, d)); }
    if (sel === selector('loans(uint256)')) { const [id] = args(['uint256'], data); const l = st.loans[Number(id)] || [0n, 0n, 0n]; return '0x' + encodeArgs(['uint256', 'uint256', 'uint256'], l); }
    return n32(0);
  }
  async function handle(method, params = []) {
    switch (method) {
      case 'eth_chainId': return '0x' + chainId.toString(16);
      case 'eth_blockNumber': return '0x' + st.block.toString(16);
      case 'eth_getLogs': {
        const f = params[0], as = (Array.isArray(f.address) ? f.address : [f.address]).map(lc), fb = parseInt(f.fromBlock, 16), tb = parseInt(f.toBlock, 16);
        return st.logs.filter((l) => as.includes(lc(l.address)) && parseInt(l.blockNumber, 16) >= fb && parseInt(l.blockNumber, 16) <= tb &&
          (f.topics || []).every((t, i) => t == null || (Array.isArray(t) ? t.map(lc).includes(lc(l.topics[i] || '')) : lc(t) === lc(l.topics[i] || ''))));
      }
      case 'eth_getBlockByNumber': return { timestamp: '0x' + (st.times[parseInt(params[0], 16)] || now()).toString(16) };
      case 'eth_getTransactionReceipt': return st.receipts[params[0]] || null;
      case 'eth_getTransactionByHash': return st.txs[params[0]] || null;
      case 'eth_getTransactionCount': return '0x' + (st.nonces[lc(params[0])] || 0).toString(16);
      case 'eth_gasPrice': return '0x5f5e100';
      case 'eth_estimateGas': return '0x30000';
      case 'eth_getBalance': return '0x' + (100n * 10n ** 18n).toString(16);
      case 'eth_getCode': return '0x6080';
      case 'eth_call': return ethCall(params[0]);
      case 'eth_sendRawTransaction': return sendRaw(params[0]);
      default: return null;
    }
  }
  const server = createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const { id, method, params } = JSON.parse(b);
    try { res.end(JSON.stringify({ jsonrpc: '2.0', id, result: await handle(method, params) })); }
    catch (e) { res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: e.message } })); }
  });
  return { st, emit, handle, mine, server, listen: (port) => new Promise((r) => server.listen(port, r)), close: () => server.close() };
}
