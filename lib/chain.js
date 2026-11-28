// Read-only Elysium (Kinetiq) JSON-RPC client with minimal ABI encoding and decoding. Elyf holds no keys.
import { keccakHex, selector, fromHex } from './keccak.js';
import { cfg } from './config.js';

let rpcId = 0;
export async function rpc(method, params = []) {
  const r = await fetch(cfg.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }), signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (j.error) throw new Error(`RPC ${method}: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}

const word = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
export function encodeArgs(types, values) {
  let head = '', tail = '';
  const headSize = types.length * 32;
  types.forEach((t, i) => {
    const v = values[i];
    if (t === 'string' || t === 'bytes') {
      const b = t === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(fromHex(v));
      head += word((headSize + tail.length / 2).toString(16));
      tail += word(b.length.toString(16)) + b.toString('hex').padEnd(Math.ceil(b.length / 32) * 64, '0');
    } else if (t === 'address') head += word(v);
    else if (t === 'bytes32' || t === 'bytes4') head += v.replace(/^0x/, '').padEnd(64, '0');
    else if (t === 'bool') head += word(v ? '1' : '0');
    else head += word(BigInt(v).toString(16));
  });
  return head + tail;
}
export const calldata = (sig, types = [], values = []) => selector(sig) + encodeArgs(types, values);
export const topic = (sig) => keccakHex(Buffer.from(sig));

/** Decode ABI data for static types and string/bytes. */
export function decode(types, data) {
  const hex = data.replace(/^0x/, '');
  const w = (i) => hex.slice(i * 64, i * 64 + 64);
  return types.map((t, i) => {
    const x = w(i);
    if (t === 'string' || t === 'bytes') {
      const off = parseInt(x, 16) * 2, len = parseInt(hex.slice(off, off + 64), 16);
      const raw = hex.slice(off + 64, off + 64 + len * 2);
      return t === 'string' ? Buffer.from(raw, 'hex').toString('utf8') : '0x' + raw;
    }
    if (t === 'address') return '0x' + x.slice(24);
    if (t === 'bytes32') return '0x' + x;
    if (t === 'bool') return BigInt('0x' + x) !== 0n;
    return BigInt('0x' + x);
  });
}
export const topicAddr = (t) => '0x' + t.slice(26).toLowerCase();
export const topicNum = (t) => BigInt(t);
export const addrTopic = (a) => '0x' + word(a);

export const blockNumber = async () => Number(BigInt(await rpc('eth_blockNumber')));
const blockTs = new Map();
export async function blockTime(n) {
  if (blockTs.has(n)) return blockTs.get(n);
  const b = await rpc('eth_getBlockByNumber', ['0x' + n.toString(16), false]);
  const ts = Number(BigInt(b.timestamp)) * 1000;
  if (blockTs.size > 20000) blockTs.clear();
  blockTs.set(n, ts); return ts;
}
export async function getLogs(filter, from, to) {
  return rpc('eth_getLogs', [{ ...filter, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }]);
}
export async function ethCall(to, sig, types = [], values = []) { return rpc('eth_call', [{ to, data: calldata(sig, types, values) }, 'latest']); }
export const explorerTx = (h) => `${cfg.explorer}/tx/${h}`;
export const explorerAddr = (a) => `${cfg.explorer}/address/${a}`;

// ---- signed transactions (used only by the optional keeper and the SDK) ----
import { signLegacyTx, privToAddress } from './secp.js';
const nonceLocks = new Map();
/** Sign and send a legacy (EIP-155) transaction with `privateKey`. Returns the tx hash. Serializes per sender. */
export async function sendTx({ privateKey, to, data = '0x', value = 0n, gas = null, rpcCall = rpc, chainId = cfg.chainId }) {
  const from = privToAddress(privateKey);
  const prev = nonceLocks.get(from) || Promise.resolve();
  const run = async () => {
    const [nonce, gasPrice] = await Promise.all([rpcCall('eth_getTransactionCount', [from, 'pending']), rpcCall('eth_gasPrice')]);
    let g = gas;
    if (!g) { const est = await rpcCall('eth_estimateGas', [{ from, to, data, value: '0x' + BigInt(value).toString(16) }]); g = (BigInt(est) * 13n) / 10n; }
    const { raw, hash } = signLegacyTx({ nonce: BigInt(nonce), gasPrice: (BigInt(gasPrice) * 12n) / 10n, gas: BigInt(g), to, value: BigInt(value), data, chainId }, privateKey);
    const sent = await rpcCall('eth_sendRawTransaction', [raw]);
    return sent || hash;
  };
  const p = prev.then(run, run); nonceLocks.set(from, p.catch(() => {})); return p;
}
export async function waitReceipt(hash, { tries = 120, delayMs = 500, rpcCall = rpc } = {}) {
  for (let i = 0; i < tries; i++) { const r = await rpcCall('eth_getTransactionReceipt', [hash]); if (r) return r; await new Promise((s) => setTimeout(s, delayMs)); }
  return null;
}
