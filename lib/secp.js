// secp256k1 ECDSA (RFC6979 deterministic k, low-s), Ethereum address + EIP-155 legacy tx signing. Zero deps.
import { createHmac } from 'node:crypto';
import { keccak256, toHex, fromHex } from './keccak.js';

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => ((a % m) + m) % m;
function inv(a, m = P) { let [x, y, r, s] = [mod(a, m), m, 1n, 0n]; while (y) { const q = x / y; [x, y] = [y, x - q * y]; [r, s] = [s, r - q * s]; } return mod(r, m); }
// Jacobian point ops
function dbl([X, Y, Z]) { if (!Y) return [0n, 1n, 0n]; const S = mod(4n * X * Y * Y), M = mod(3n * X * X), X3 = mod(M * M - 2n * S); return [X3, mod(M * (S - X3) - 8n * Y ** 4n), mod(2n * Y * Z)]; }
function add(p, q) {
  if (!p[2]) return q; if (!q[2]) return p;
  const [X1, Y1, Z1] = p, [X2, Y2, Z2] = q;
  const U1 = mod(X1 * Z2 * Z2), U2 = mod(X2 * Z1 * Z1), S1 = mod(Y1 * Z2 ** 3n), S2 = mod(Y2 * Z1 ** 3n);
  if (U1 === U2) return S1 === S2 ? dbl(p) : [0n, 1n, 0n];
  const H = mod(U2 - U1), R = mod(S2 - S1), H2 = mod(H * H), H3 = mod(H * H2), U1H2 = mod(U1 * H2);
  const X3 = mod(R * R - H3 - 2n * U1H2);
  return [X3, mod(R * (U1H2 - X3) - S1 * H3), mod(H * Z1 * Z2)];
}
function mul(k, [x, y] = G) { let R = [0n, 1n, 0n], Q = [x, y, 1n]; while (k > 0n) { if (k & 1n) R = add(R, Q); Q = dbl(Q); k >>= 1n; } return R; }
function affine([X, Y, Z]) { const zi = inv(Z), zi2 = mod(zi * zi); return [mod(X * zi2), mod(Y * zi2 * zi)]; }

const b2n = (b) => BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));
const n2b = (n, len = 32) => fromHex(n.toString(16).padStart(len * 2, '0'));

export function privToAddress(privHex) {
  const [x, y] = affine(mul(b2n(fromHex(privHex))));
  const pub = new Uint8Array(64); pub.set(n2b(x), 0); pub.set(n2b(y), 32);
  return checksum(toHex(keccak256(pub).slice(12)));
}
export function checksum(addr) {
  const a = addr.toLowerCase().replace(/^0x/, ''), h = toHex(keccak256(a)).slice(2);
  return '0x' + [...a].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}

function rfc6979(priv, hash) {
  const x = n2b(priv), h1 = n2b(mod(b2n(hash), N));
  let V = Buffer.alloc(32, 1), K = Buffer.alloc(32, 0);
  const hm = (k, ...d) => createHmac('sha256', k).update(Buffer.concat(d.map((z) => Buffer.from(z)))).digest();
  K = hm(K, V, [0], x, h1); V = hm(K, V); K = hm(K, V, [1], x, h1); V = hm(K, V);
  for (;;) { V = hm(K, V); const k = b2n(V); if (k > 0n && k < N) return k; K = hm(K, V, [0]); V = hm(K, V); }
}

export function signHash(hash32, privHex) {
  const d = b2n(fromHex(privHex)), z = b2n(hash32), k = rfc6979(d, hash32);
  const [rx, ry] = affine(mul(k)); const r = mod(rx, N);
  let s = mod(inv(k, N) * (z + r * d), N); let rec = Number(ry & 1n) | (rx >= N ? 2 : 0);
  if (s > N / 2n) { s = N - s; rec ^= 1; }
  return { r, s, recovery: rec };
}

// ---- RLP ----
function rlpLen(len, off) { if (len < 56) return Uint8Array.of(off + len); const hb = fromHex(len.toString(16)); return Uint8Array.of(off + 55 + hb.length, ...hb); }
export function rlp(x) {
  if (Array.isArray(x)) { const parts = x.map(rlp), body = Buffer.concat(parts.map(Buffer.from)); return Buffer.concat([Buffer.from(rlpLen(body.length, 0xc0)), body]); }
  const b = x instanceof Uint8Array ? x : toBytes(x);
  if (b.length === 1 && b[0] < 0x80) return Buffer.from(b);
  return Buffer.concat([Buffer.from(rlpLen(b.length, 0x80)), Buffer.from(b)]);
}
function toBytes(v) {
  if (typeof v === 'string') return fromHex(v);
  const n = BigInt(v); if (n === 0n) return new Uint8Array(0);
  return fromHex(n.toString(16));
}

// EIP-155 legacy transaction (supported by Base and other OP Stack chains)
export function signLegacyTx({ nonce, gasPrice, gas, to, value = 0n, data = '0x', chainId }, privHex) {
  const base = [BigInt(nonce), BigInt(gasPrice), BigInt(gas), to ? fromHex(to) : new Uint8Array(0), BigInt(value), fromHex(data)];
  const h = keccak256(rlp([...base, BigInt(chainId), 0n, 0n]));
  const { r, s, recovery } = signHash(h, privHex);
  const v = BigInt(chainId) * 2n + 35n + BigInt(recovery & 1);
  const raw = rlp([...base, v, r, s]);
  return { raw: toHex(raw), hash: toHex(keccak256(raw)) };
}

// ---- signature recovery (for wallet sign-in and binding checks) ----
const sqrtP = (a) => { const r = modPow(a, (P + 1n) / 4n, P); if (mod(r * r) !== mod(a)) throw new Error('not on curve'); return r; };
function modPow(b, e, m) { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = mod(r * b, m); b = mod(b * b, m); e >>= 1n; } return r; }
export function recoverAddress(hash32, sigHex) {
  const sig = fromHex(sigHex); if (sig.length !== 65) throw new Error('signature must be 65 bytes');
  const r = b2n(sig.slice(0, 32)), s = b2n(sig.slice(32, 64)); let v = sig[64]; if (v >= 27) v -= 27;
  if (v > 1 || r <= 0n || r >= N || s <= 0n || s > N / 2n) throw new Error('invalid signature');
  const y = sqrtP(mod(r ** 3n + 7n)); const Ry = (y & 1n) === BigInt(v) ? y : P - y;
  const z = b2n(hash32), ri = inv(r, N);
  const Q = affine(add(mul(mod(s * ri, N), [r, Ry]), mul(mod(-z * ri, N))));
  const pub = new Uint8Array(64); pub.set(n2b(Q[0]), 0); pub.set(n2b(Q[1]), 32);
  return checksum(toHex(keccak256(pub).slice(12)));
}
export function personalHash(msg) {
  const b = typeof msg === 'string' && !msg.startsWith('0x') ? new TextEncoder().encode(msg) : fromHex(msg);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${b.length}`);
  const all = new Uint8Array(prefix.length + b.length); all.set(prefix); all.set(b, prefix.length);
  return keccak256(all);
}
export function signPersonal(msg, privHex) {
  const { r, s, recovery } = signHash(personalHash(msg), privHex);
  return toHex(new Uint8Array([...n2b(r), ...n2b(s), 27 + (recovery & 1)]));
}
