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

export const toHex = (b) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const fromHex = (h) => { let s = String(h).replace(/^0x/, ''); if (s.length % 2) s = '0' + s; return new Uint8Array(s.match(/../g)?.map((x) => parseInt(x, 16)) || []); };
export const keccakHex = (x) => toHex(keccak256(typeof x === 'string' && x.startsWith('0x') ? fromHex(x) : x));
export const selector = (sig) => toHex(keccak256(sig).slice(0, 4));
