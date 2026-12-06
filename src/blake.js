// EIP-152 BLAKE2b compression. Adjacent low/high uint32 lanes allow the
// eight G functions per round to run without allocating 64-bit BigInts.
const iv = new Uint32Array([
  0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85,
  0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a,
  0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c,
  0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19,
])
const sigma = new Uint8Array([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
  11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4,
  7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
  9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13,
  2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
  12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11,
  13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
  6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5,
  10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
]).map(i => 2*i)

function mix(v, m, a, b, c, d, i) {
  const x = sigma[i], y = sigma[i+1]
  let lo = v[a] + v[b] + m[x]
  const ah = (v[a+1] + v[b+1] + m[x+1] + Math.floor(lo / 4294967296)) >>> 0
  const al = lo >>> 0
  // XOR then rotate right 32
  const dl = (v[d+1] ^ ah) >>> 0, dh = (v[d] ^ al) >>> 0
  lo = v[c] + dl
  const ch = (v[c+1] + dh + (lo >= 4294967296)) >>> 0, cl = lo >>> 0
  // Rotate right 24
  let p = v[b] ^ cl, q = v[b+1] ^ ch
  const bl = ((p >>> 24) | (q << 8)) >>> 0, bh = ((q >>> 24) | (p << 8)) >>> 0
  lo = al + bl + m[y]
  v[a] = lo
  v[a+1] = ah + bh + m[y+1] + Math.floor(lo / 4294967296)
  // Rotate right 16
  p = dl ^ v[a]
  q = dh ^ v[a+1]
  v[d] = (p >>> 16) | (q << 16)
  v[d+1] = (q >>> 16) | (p << 16)
  lo = cl + v[d]
  v[c] = lo
  v[c+1] = ch + v[d+1] + (lo >= 4294967296)
  // Rotate right 63
  p = bl ^ v[c]
  q = bh ^ v[c+1]
  v[b] = (p << 1) | (q >>> 31)
  v[b+1] = (q << 1) | (p >>> 31)
}

export function compress(data, rounds) {
  const v = new Uint32Array(32), m = new Uint32Array(32)
  for (let j = 0; j < 16; j++) v[j] = data.getUint32(4 + 4*j, true)
  v.set(iv, 16)
  for (let j = 0; j < 32; j++) m[j] = data.getUint32(68 + 4*j, true)
  for (let j = 0; j < 4; j++) v[24+j] ^= data.getUint32(196 + 4*j, true)
  if (data.getUint8(212)) {
    v[28] = ~v[28]
    v[29] = ~v[29]
  }
  for (let r = 0; r < rounds; r++) {
    const s = (r % 10) * 16
    mix(v,m,0,8,16,24,s)
    mix(v,m,2,10,18,26,s+2)
    mix(v,m,4,12,20,28,s+4)
    mix(v,m,6,14,22,30,s+6)
    mix(v,m,0,10,20,30,s+8)
    mix(v,m,2,12,22,24,s+10)
    mix(v,m,4,14,16,26,s+12)
    mix(v,m,6,8,18,28,s+14)
  }
  const out = new Uint8Array(64), view = new DataView(out.buffer)
  for (let j = 0; j < 16; j++) {
    view.setUint32(4*j, data.getUint32(4 + 4*j, true) ^ v[j] ^ v[j+16], true)
  }
  return out
}
