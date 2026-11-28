// Elyf SDK for agents on Elysium (Kinetiq, chain ID 99901). Zero dependencies; Node.js >= 18.
//
//   import { createElyf } from './sdk/elyf.mjs';
//   const elyf = await createElyf({ privateKey: process.env.AGENT_KEY, api: 'https://elyf.example' });
//   const res = await elyf.fetch('https://service.example/data', {}, { maxHype: '0.01' }); // pays x402 automatically
//
import { keccak256, toHex, fromHex, selector, signLegacyTx, privToAddress, signPersonal } from './crypto.mjs';

const DEFAULT_RPC = 'https://rpc.elysium.kinetiq.xyz';
const SCHEME = 'elysium-hype';
const ZERO32 = '0x' + '0'.repeat(64);

/** Decimal HYPE ("0.01") → wei (BigInt). */
export function toWei(h) {
  const [i, f = ''] = String(h).trim().split('.');
  if (!/^\d+$/.test(i || '0') || !/^\d*$/.test(f) || f.length > 18) throw new Error(`Invalid HYPE amount: ${h}`);
  return BigInt(i || '0') * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18));
}
/** wei → decimal HYPE string. */
export function fromWei(w) { const s = BigInt(w).toString().padStart(19, '0'); return (s.slice(0, -18) + '.' + s.slice(-18)).replace(/\.?0+$/, '') || '0'; }

const word = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
function encode(types, values) {
  let head = '', tail = ''; const hs = types.length * 32;
  types.forEach((t, i) => {
    const v = values[i];
    if (t === 'string' || t === 'bytes') {
      const b = t === 'string' ? new TextEncoder().encode(v) : fromHex(v);
      head += word((hs + tail.length / 2).toString(16));
      tail += word(b.length.toString(16)) + toHex(b).slice(2).padEnd(Math.ceil(b.length / 32) * 64, '0');
    } else if (t === 'address') head += word(v);
    else if (t === 'bytes32') head += v.replace(/^0x/, '').padEnd(64, '0');
    else if (t === 'bool') head += word(v ? '1' : '0');
    else head += word(BigInt(v).toString(16));
  });
  return head + tail;
}
const calldata = (sig, types = [], values = []) => selector(sig) + encode(types, values);

export async function createElyf({ privateKey, api, rpcUrl = DEFAULT_RPC, chainId = 99901, contracts = null, fetchImpl = globalThis.fetch } = {}) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey || '')) throw new Error('privateKey must be a 0x-prefixed 32-byte hex string');
  const address = privToAddress(privateKey).toLowerCase();
  const apiBase = api ? api.replace(/\/$/, '') : null;
  let id = 0;
  async function rpc(method, params = []) {
    const r = await fetchImpl(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    const j = await r.json(); if (j.error) throw new Error(`RPC ${method}: ${j.error.message}`); return j.result;
  }
  async function getJson(path) {
    if (!apiBase) throw new Error('Pass `api` (your Elyf server URL) to use this method');
    const r = await fetchImpl(apiBase + path); const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`); return j;
  }
  let C = contracts;
  if (!C && apiBase) C = (await getJson('/api/config')).contracts;
  const need = (k) => { if (!C?.[k]) throw new Error(`Contract address "${k}" is unknown. Pass contracts or api.`); return C[k]; };

  let lock = Promise.resolve();
  async function send(to, data = '0x', value = 0n) {
    const run = async () => {
      const [nonce, gasPrice] = await Promise.all([rpc('eth_getTransactionCount', [address, 'pending']), rpc('eth_gasPrice')]);
      const est = await rpc('eth_estimateGas', [{ from: address, to, data, value: '0x' + BigInt(value).toString(16) }]);
      const { raw, hash } = signLegacyTx({ nonce: BigInt(nonce), gasPrice: (BigInt(gasPrice) * 12n) / 10n, gas: (BigInt(est) * 13n) / 10n, to, value: BigInt(value), data, chainId }, privateKey);
      await rpc('eth_sendRawTransaction', [raw]);
      for (let i = 0; i < 240; i++) {
        const rc = await rpc('eth_getTransactionReceipt', [hash]);
        if (rc) { if (rc.status !== '0x1') throw new Error(`Transaction reverted: ${hash}`); return { hash, receipt: rc }; }
        await new Promise((s) => setTimeout(s, 500));
      }
      throw new Error(`Timed out waiting for ${hash}`);
    };
    const p = lock.then(run, run); lock = p.catch(() => {}); return p;
  }
  const call = async (to, sig, types, values) => rpc('eth_call', [{ to, data: calldata(sig, types, values) }, 'latest']);

  const elyf = {
    address,
    rpc,
    /** HYPE balance of this wallet, as a decimal string. */
    async balance() { return fromWei(await rpc('eth_getBalance', [address, 'latest'])); },
    /** Public financial profile of an agent (needs `api`). */
    profile: (agentId) => getJson(`/api/agents/${agentId}`),
    /** Register an agent owned by this wallet. Returns { agentId, hash }. */
    async register(agentURI) {
      const { hash, receipt } = await send(need('identity'), calldata('register(string)', ['string'], [agentURI]));
      const topic = toHex(keccak256('Registered(uint256,string,address)'));
      const l = receipt.logs.find((x) => x.topics[0] === topic);
      return { agentId: l ? Number(BigInt(l.topics[1])) : null, hash };
    },
    /** As the AGENT wallet: sign the binding for `agentId`. Give { signature, deadline } to the owner. */
    async signWalletBinding(agentId, { deadline = Math.floor(Date.now() / 1000) + 3600 } = {}) {
      const r = await call(need('identity'), 'walletBindingHash(uint256,address,uint256)', ['uint256', 'address', 'uint256'], [agentId, address, deadline]);
      return { wallet: address, deadline, signature: signPersonal(r, privateKey) };
    },
    /** As the OWNER wallet: submit a binding signed by the agent wallet. */
    setAgentWallet: (agentId, wallet, deadline, signature) => send(need('identity'), calldata('setAgentWallet(uint256,address,uint256,bytes)', ['uint256', 'address', 'uint256', 'bytes'], [agentId, wallet, deadline, signature])),
    /** Pay `to` in HYPE through ElyfPayments, so the payment is on the record. */
    pay: (to, amountHype, ref = ZERO32) => send(need('payments'), calldata('pay(address,bytes32)', ['address', 'bytes32'], [to, ref]), toWei(amountHype)),
    giveFeedback: (agentId, score, { tag = '', paymentTx = ZERO32, comment = '' } = {}) =>
      send(need('reputation'), calldata('giveFeedback(uint256,uint8,string,bytes32,string)', ['uint256', 'uint8', 'string', 'bytes32', 'string'], [agentId, score, tag, paymentTx, comment])),
    deposit: (amountHype) => send(need('credit'), calldata('deposit()'), toWei(amountHype)),
    vouch: (agentId, amountHype) => send(need('credit'), calldata('vouch(uint256)', ['uint256'], [agentId]), toWei(amountHype)),
    /** As the AGENT wallet: borrow against the agent's credit line. */
    borrow: (agentId, amountHype, days) => send(need('credit'), calldata('borrow(uint256,uint256,uint32)', ['uint256', 'uint256', 'uint32'], [agentId, toWei(amountHype), Math.round(days * 86400)])),
    /** Repay an agent's open loan in full. */
    async repay(agentId) {
      const r = (await call(need('credit'), 'loans(uint256)', ['uint256'], [agentId])).replace(/^0x/, '');
      const total = BigInt('0x' + r.slice(0, 64)) + BigInt('0x' + r.slice(64, 128));
      if (total === 0n) throw new Error(`Agent #${agentId} has no open loan`);
      return send(need('credit'), calldata('repay(uint256)', ['uint256'], [agentId]), total);
    },
    /**
     * fetch() that pays x402 "elysium-hype" requirements automatically, up to `maxHype` per request.
     * Payments go through ElyfPayments when its address is known, so they count toward the payee's record.
     */
    async fetch(url, init = {}, { maxHype = '0' } = {}) {
      const first = await fetchImpl(url, init);
      if (first.status !== 402) return first;
      const req = await first.json().catch(() => null);
      const opt = req?.accepts?.find((a) => a.scheme === SCHEME && a.network === `eip155:${chainId}`);
      if (!opt) throw new Error(`No "${SCHEME}" payment option for eip155:${chainId} in the 402 response`);
      const amount = BigInt(opt.maxAmountRequired);
      if (amount > toWei(maxHype)) throw new Error(`Price ${fromWei(amount)} HYPE exceeds maxHype ${maxHype}`);
      const ref = toHex(keccak256(String(opt.resource || url)));
      const paymentsAddr = opt.extra?.paymentsContract || C?.payments;
      const { hash } = paymentsAddr
        ? await send(paymentsAddr, calldata('pay(address,bytes32)', ['address', 'bytes32'], [opt.payTo, ref]), amount)
        : await send(opt.payTo, '0x', amount);
      const header = Buffer.from(JSON.stringify({ x402Version: 1, scheme: SCHEME, network: `eip155:${chainId}`, payload: { txHash: hash } })).toString('base64');
      const res = await fetchImpl(url, { ...init, headers: { ...(init.headers || {}), 'X-PAYMENT': header } });
      res.paymentTx = hash;
      return res;
    },
  };
  return elyf;
}
