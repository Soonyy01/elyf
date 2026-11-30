// Elyf SDK crypto: keccak-256 and secp256k1 signing (zero dependencies). Generated from lib/keccak.js and lib/secp.js.
import { createHmac } from 'node:crypto';
// Keccak-256 (Ethereum variant, pre-NIST padding 0x01). Zero dependencies, BigInt-free lane math.
const RC = [
  [0x00000001, 0x00000000], [0x00008082, 0x00000000], [0x0000808a, 0x80000000], [0x80008000, 0x80000000],
  [0x0000808b, 0x00000000], [0x80000001, 0x00000000], [0x80008081, 0x80000000], [0x00008009, 0x80000000],
  [0x0000008a, 0x00000000], [0x00000088, 0x00000000], [0x80008009, 0x00000000], [0x8000000a, 0x00000000],
  [0x8000808b, 0x00000000], [0x0000008b, 0x80000000], [0x00008089, 0x80000000], [0x00008003, 0x80000000],
  [0x00008002, 0x80000000], [0x00000080, 0x80000000], [0x0000800a, 0x00000000], [0x8000000a, 0x80000000],
  [0x80008081, 0x80000000], [0x00008080, 0x80000000], [0x80000001, 0x00000000], [0x80008008, 0x80000000],
];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];

function f(s) { // s: Uint32Array(50) lo,hi pairs
  const C = new Uint32Array(10), B = new Uint32Array(50);
  for (let r = 0; r < 24; r++) {
    for (let x = 0; x < 5; x++) {
      C[2 * x] = s[2 * x] ^ s[2 * x + 10] ^ s[2 * x + 20] ^ s[2 * x + 30] ^ s[2 * x + 40];
      C[2 * x + 1] = s[2 * x + 1] ^ s[2 * x + 11] ^ s[2 * x + 21] ^ s[2 * x + 31] ^ s[2 * x + 41];
    }
    for (let x = 0; x < 5; x++) {
      const x1 = (x + 1) % 5, x4 = (x + 4) % 5;
      const lo = C[2 * x1], hi = C[2 * x1 + 1];
      const dlo = C[2 * x4] ^ ((lo << 1) | (hi >>> 31));
      const dhi = C[2 * x4 + 1] ^ ((hi << 1) | (lo >>> 31));
      for (let y = 0; y < 25; y += 5) { s[2 * (y + x)] ^= dlo; s[2 * (y + x) + 1] ^= dhi; }
    }
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
      const i = x + 5 * y, rot = ROT[i], lo = s[2 * i], hi = s[2 * i + 1];
      const j = y + 5 * ((2 * x + 3 * y) % 5);
      let nlo, nhi;
      if (rot === 0) { nlo = lo; nhi = hi; }
      else if (rot < 32) { nlo = (lo << rot) | (hi >>> (32 - rot)); nhi = (hi << rot) | (lo >>> (32 - rot)); }
      else if (rot === 32) { nlo = hi; nhi = lo; }
      else { const r2 = rot - 32; nlo = (hi << r2) | (lo >>> (32 - r2)); nhi = (lo << r2) | (hi >>> (32 - r2)); }
      B[2 * j] = nlo; B[2 * j + 1] = nhi;
    }
    for (let y = 0; y < 25; y += 5) for (let x = 0; x < 5; x++) {
      const a = y + x, b = y + (x + 1) % 5, c = y + (x + 2) % 5;
      s[2 * a] = B[2 * a] ^ (~B[2 * b] & B[2 * c]);
      s[2 * a + 1] = B[2 * a + 1] ^ (~B[2 * b + 1] & B[2 * c + 1]);
    }
    s[0] ^= RC[r][0]; s[1] ^= RC[r][1];
  }
}

export function keccak256(input) {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const rate = 136, s = new Uint32Array(50);
  const padLen = rate - (data.length % rate);
  const msg = new Uint8Array(data.length + padLen);
  msg.set(data); msg[data.length] ^= 0x01; msg[msg.length - 1] ^= 0x80;
  for (let off = 0; off < msg.length; off += rate) {
    for (let i = 0; i < rate / 4; i++) {
      const k = off + 4 * i;
      s[i] ^= msg[k] | (msg[k + 1] << 8) | (msg[k + 2] << 16) | (msg[k + 3] << 24);
    }
    f(s);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { const w = s[i]; out[4 * i] = w; out[4 * i + 1] = w >>> 8; out[4 * i + 2] = w >>> 16; out[4 * i + 3] = w >>> 24; }
  return out;
}

export const toHex = (b) => '0x' + Buffer.from(b).toString('hex');
export const fromHex = (h) => { const s = String(h).replace(/^0x/, ''); return new Uint8Array(Buffer.from(s.length % 2 ? '0' + s : s, 'hex')); };
export const keccakHex = (x) => toHex(keccak256(typeof x === 'string' && x.startsWith('0x') ? fromHex(x) : x));
export const selector = (sig) => toHex(keccak256(sig).slice(0, 4));
// secp256k1 ECDSA (RFC6979 deterministic k, low-s), Ethereum address + EIP-155 legacy tx signing. Zero deps.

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
