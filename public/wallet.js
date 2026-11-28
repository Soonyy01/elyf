// Browser wallet (EIP-1193) for Elysium mainnet: ABI encoding, transactions, signatures. No libraries.
import { selector, keccakHex } from '/keccak.js';

const word = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
export function encode(types, values) {
  let head = '', tail = ''; const hs = types.length * 32;
  types.forEach((t, i) => {
    const v = values[i];
    if (t === 'string' || t === 'bytes') {
      const b = t === 'string' ? new TextEncoder().encode(v) : Uint8Array.from((v.replace(/^0x/, '').match(/../g) || []).map((x) => parseInt(x, 16)));
      head += word((hs + tail.length / 2).toString(16));
      tail += word(b.length.toString(16)) + [...b].map((x) => x.toString(16).padStart(2, '0')).join('').padEnd(Math.ceil(b.length / 32) * 64, '0');
    } else if (t === 'address') head += word(v);
    else if (t === 'bytes32') head += v.replace(/^0x/, '').padEnd(64, '0');
    else if (t === 'bool') head += word(v ? '1' : '0');
    else head += word(BigInt(v).toString(16));
  });
  return head + tail;
}
const data = (sig, types = [], values = []) => selector(sig) + encode(types, values);
export const topic = (sig) => keccakHex(new TextEncoder().encode(sig));

export const eth = () => { if (!window.ethereum) throw new Error('No wallet found. Install MetaMask or Rabby, or open this page in a wallet browser.'); return window.ethereum; };
export async function accounts() { return (await eth().request({ method: 'eth_accounts' })).map((a) => a.toLowerCase()); }
export async function connect(chain) { const [a] = await eth().request({ method: 'eth_requestAccounts' }); await ensureChain(chain); return a.toLowerCase(); }
export async function ensureChain(chain) {
  const hex = '0x' + Number(chain.id).toString(16);
  if ((await eth().request({ method: 'eth_chainId' })) === hex) return;
  try { await eth().request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] }); }
  catch (e) {
    if (e.code !== 4902 && !/Unrecognized|not added|unknown chain/i.test(e.message || '')) throw e;
    await eth().request({ method: 'wallet_addEthereumChain', params: [{ chainId: hex, chainName: 'Elysium', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: [chain.rpc], blockExplorerUrls: [chain.explorer] }] });
  }
}
export async function call(to, sig, types, values) { return eth().request({ method: 'eth_call', params: [{ to, data: data(sig, types, values) }, 'latest'] }); }
export const callUint = async (...a) => BigInt(await call(...a));
export async function send(from, to, sig, types, values, valueWei = 0n) {
  const tx = { from, to, data: data(sig, types, values) };
  if (valueWei > 0n) tx.value = '0x' + valueWei.toString(16);
  const h = await eth().request({ method: 'eth_sendTransaction', params: [tx] });
  return waitTx(h);
}
export async function waitTx(hash, tries = 150) {
  for (let i = 0; i < tries; i++) {
    const r = await eth().request({ method: 'eth_getTransactionReceipt', params: [hash] });
    if (r) { if (r.status !== '0x1') throw new Error('Transaction reverted: ' + hash); return { ...r, hash }; }
    await new Promise((s) => setTimeout(s, 600));
  }
  throw new Error('Timed out waiting for confirmation: ' + hash);
}
export async function personalSign(address, hex) { return eth().request({ method: 'personal_sign', params: [hex, address] }); }
/** Decimal HYPE → wei (BigInt). */
export const toWei = (amount) => {
  const [i, f = ''] = String(amount).trim().split('.');
  if (!/^\d+$/.test(i || '0') || !/^\d*$/.test(f) || f.length > 18) throw new Error('Enter a valid HYPE amount');
  const v = BigInt(i || '0') * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18)); if (v <= 0n) throw new Error('Enter an amount greater than 0'); return v;
};
export const fromWei = (w, dp = 4) => { const s = BigInt(w).toString().padStart(19, '0'); const i = s.slice(0, -18), f = s.slice(-18, -18 + dp).replace(/0+$/, ''); return f ? `${i}.${f}` : i; };
export const balance = async (a) => BigInt(await eth().request({ method: 'eth_getBalance', params: [a, 'latest'] }));

// ---- Elyf contracts ----
const T_REGISTERED = topic('Registered(uint256,string,address)');
export async function registerAgent(from, c, uri) {
  const r = await send(from, c.identity, 'register(string)', ['string'], [uri]);
  const l = r.logs.find((x) => x.topics[0] === T_REGISTERED && x.address.toLowerCase() === c.identity.toLowerCase());
  if (!l) throw new Error('Registered event not found in the transaction');
  return { agentId: Number(BigInt(l.topics[1])), tx: r.hash };
}
export const setAgentURI = (from, c, id, uri) => send(from, c.identity, 'setAgentURI(uint256,string)', ['uint256', 'string'], [id, uri]);
export const setAgentWallet = (from, c, id, wallet, deadline, sig) => send(from, c.identity, 'setAgentWallet(uint256,address,uint256,bytes)', ['uint256', 'address', 'uint256', 'bytes'], [id, wallet, deadline, sig]);
export const transferAgent = (from, c, id, to) => send(from, c.identity, 'transferFrom(address,address,uint256)', ['address', 'address', 'uint256'], [from, to, id]);
export const giveFeedback = (from, c, id, score, tag, paymentTx, comment) =>
  send(from, c.reputation, 'giveFeedback(uint256,uint8,string,bytes32,string)', ['uint256', 'uint8', 'string', 'bytes32', 'string'], [id, score, tag, paymentTx || '0x' + '0'.repeat(64), comment]);
export const vouch = (from, c, id, wei) => send(from, c.credit, 'vouch(uint256)', ['uint256'], [id], wei);
export async function unvouchAll(from, c, id) {
  const s = await callUint(c.credit, 'stakeShares(uint256,address)', ['uint256', 'address'], [id, from]);
  if (s === 0n) throw new Error('You have no backing on this agent');
  return send(from, c.credit, 'unvouch(uint256,uint256)', ['uint256', 'uint256'], [id, s]);
}
export const poolDeposit = (from, c, wei) => send(from, c.credit, 'deposit()', [], [], wei);
export async function poolWithdraw(from, c, wei /* bigint, or null for everything */) {
  const mine = await callUint(c.credit, 'shares(address)', ['address'], [from]);
  if (mine === 0n) throw new Error('You have no pool deposit');
  let s = mine;
  if (wei !== null) {
    const [ta, ts] = await Promise.all([callUint(c.credit, 'totalAssets()', [], []), callUint(c.credit, 'totalShares()', [], [])]);
    s = (wei * (ts + 1000000n) + ta) / (ta + 1n); if (s > mine) s = mine;
  }
  return send(from, c.credit, 'withdraw(uint256)', ['uint256'], [s]);
}
export const borrow = (from, c, id, wei, durationSec) => send(from, c.credit, 'borrow(uint256,uint256,uint32)', ['uint256', 'uint256', 'uint32'], [id, wei, durationSec]);
export async function repay(from, c, id) {
  const r = (await call(c.credit, 'loans(uint256)', ['uint256'], [id])).replace(/^0x/, '');
  const total = BigInt('0x' + r.slice(0, 64)) + BigInt('0x' + r.slice(64, 128));
  if (total === 0n) throw new Error('This agent has no open loan');
  return send(from, c.credit, 'repay(uint256)', ['uint256'], [id], total);
}
export const feePreview = (c, wei, durationSec) => callUint(c.credit, 'feeFor(uint256,uint256)', ['uint256', 'uint256'], [wei, durationSec]);
/** Pay an agent (or anyone) in HYPE through ElyfPayments so the payment is on the record. */
export const pay = (from, c, to, wei, ref = '0x' + '0'.repeat(64)) => send(from, c.payments, 'pay(address,bytes32)', ['address', 'bytes32'], [to, ref], wei);
