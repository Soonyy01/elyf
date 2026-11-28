// x402 over Elysium, settled in native HYPE.
// Scheme "elysium-hype": the payer sends HYPE to payTo on Elysium — through ElyfPayments.pay(payTo, ref), which puts
// the payment on the agent's record, or as a plain transfer — then retries the request with an X-PAYMENT header
// that references the transaction. The server checks it on-chain and accepts each payment only once.
import { cfg } from './config.js';
import { one, run, now, httpErr } from './db.js';
import { rpc, blockTime, topicAddr, decode } from './chain.js';
import { TOPICS } from './indexer.js';

export const SCHEME = 'elysium-hype';
export const NETWORK = `eip155:${cfg.chainId}`;
export const NATIVE = '0x0000000000000000000000000000000000000000';

/** Parse a decimal HYPE string into wei (BigInt). */
export function toWei(h) {
  const [i, f = ''] = String(h).trim().split('.');
  if (!/^\d+$/.test(i || '0') || !/^\d*$/.test(f) || f.length > 18) throw new Error(`Invalid HYPE amount: ${h}`);
  return BigInt(i || '0') * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18));
}
export const fromWei = (w) => { const s = BigInt(w).toString().padStart(19, '0'); return (s.slice(0, -18) + '.' + s.slice(-18)).replace(/\.?0+$/, '') || '0'; };

export function requirements({ amountWei, payTo, resource, description }) {
  return {
    x402Version: 1,
    error: 'X-PAYMENT header is required',
    accepts: [{
      scheme: SCHEME, network: NETWORK, maxAmountRequired: amountWei.toString(), asset: NATIVE, payTo, resource, description,
      mimeType: 'application/json', maxTimeoutSeconds: cfg.paymentMaxAgeSec,
      extra: { name: 'HYPE', decimals: 18, paymentsContract: cfg.payments || null,
        settlement: 'Send HYPE on Elysium to payTo (preferably via ElyfPayments.pay(payTo, ref)), then retry with X-PAYMENT: base64(JSON{x402Version:1,scheme,network,payload:{txHash}})' },
    }],
  };
}

export function parseHeader(h) {
  try {
    const j = JSON.parse(Buffer.from(String(h), 'base64').toString('utf8'));
    if (j.scheme !== SCHEME || j.network !== NETWORK || !/^0x[0-9a-fA-F]{64}$/.test(j.payload?.txHash || '')) throw new Error();
    return j;
  } catch { throw httpErr(400, `Invalid X-PAYMENT header: expected base64 JSON with scheme "${SCHEME}", network "${NETWORK}" and payload.txHash`, 'invalid_payment'); }
}

/** Check that `txHash` sent at least `amountWei` HYPE to `payTo` recently. Does not mark it used. */
export async function verifyPayment({ txHash, payTo, amountWei }) {
  const [rc, txo] = await Promise.all([rpc('eth_getTransactionReceipt', [txHash]), rpc('eth_getTransactionByHash', [txHash])]);
  if (!rc || !txo) return { isValid: false, invalidReason: 'transaction_not_found' };
  if (rc.status !== '0x1') return { isValid: false, invalidReason: 'transaction_failed' };
  const ts = await blockTime(Number(BigInt(rc.blockNumber)));
  if (now() - ts > cfg.paymentMaxAgeSec * 1000) return { isValid: false, invalidReason: 'payment_expired' };
  const want = BigInt(amountWei), to = payTo.toLowerCase();
  const candidates = [];
  // 1) ElyfPayments.Paid events in this transaction
  for (const l of rc.logs || []) {
    if (!cfg.payments || l.address.toLowerCase() !== cfg.payments.toLowerCase() || l.topics[0] !== TOPICS.Paid) continue;
    const [v] = decode(['uint256', 'bytes32'], l.data);
    candidates.push({ id: `${txHash.toLowerCase()}:${Number(BigInt(l.logIndex))}`, payer: topicAddr(l.topics[1]), to: topicAddr(l.topics[2]), value: v });
  }
  // 2) a plain HYPE transfer to payTo
  if (txo.to && BigInt(txo.value || '0x0') > 0n) candidates.push({ id: `${txHash.toLowerCase()}:native`, payer: txo.from.toLowerCase(), to: txo.to.toLowerCase(), value: BigInt(txo.value) });
  let used = false;
  for (const c of candidates) {
    if (c.to !== to || c.value < want) continue;
    if (one('SELECT 1 FROM x402_used WHERE id=?', c.id)) { used = true; continue; }
    return { isValid: true, payer: c.payer, amount: c.value.toString(), id: c.id };
  }
  return { isValid: false, invalidReason: used ? 'payment_already_used' : 'no_matching_hype_payment' };
}

/** Verify and consume a payment (single use). */
export async function settlePayment({ txHash, payTo, amountWei, resource }) {
  const v = await verifyPayment({ txHash, payTo, amountWei });
  if (!v.isValid) return { success: false, errorReason: v.invalidReason };
  const r = run('INSERT OR IGNORE INTO x402_used(id,payer,amount,resource,ts) VALUES(?,?,?,?,?)', v.id, v.payer, Number(BigInt(v.amount) / 1000000000000n), resource || null, now());
  if (r.changes !== 1) return { success: false, errorReason: 'payment_already_used' };
  return { success: true, payer: v.payer, transaction: txHash, network: NETWORK };
}
export const paymentResponseHeader = (s) => Buffer.from(JSON.stringify(s)).toString('base64');
