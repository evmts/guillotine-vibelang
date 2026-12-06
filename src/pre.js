// Import the TypeScript operations individually. Voltaire's aggregate execute()
// routes 0x0a to its Wasm-backed KZG service, which must never be invoked here.
import {
  ecrecover, sha256, ripemd160, identity, modexp, bn254Add, bn254Mul,
  bn254Pairing, bls12G1Add, bls12G1Msm, bls12G2Add, bls12G2Msm,
  bls12Pairing, bls12MapFpToG1, bls12MapFp2ToG2, p256Verify,
} from '@tevm/voltaire/precompiles'
import {
  FP_MOD as P, FR_MOD as R, Fp, G1_GENERATOR_X, G1_GENERATOR_Y,
  G2_GENERATOR_X, G2_GENERATOR_Y,
} from '@tevm/voltaire/Bls12381'
import { big, bytes, EMPTY } from './bytes.js'
import { compress } from './blake.js'

const ops = [
  null, ecrecover, sha256, ripemd160, identity, modexp, bn254Add, bn254Mul,
  bn254Pairing, null, null, bls12G1Add, bls12G1Msm, bls12G2Add, bls12G2Msm,
  bls12Pairing, bls12MapFpToG1, bls12MapFp2ToG2,
]
const fail = () => ({ ok: false, gas: 0, out: EMPTY })

export function precompile(id, input, gas, fork) {
  if (id === 256) {
    if (fork < 14) return null
  } else if (id < 1 || id > (fork >= 13 ? 17 : fork >= 12 ? 10 : fork >= 7 ? 9 : fork >= 4 ? 8 : 4)) {
    return null
  }
  if (id === 9) {
    if (input.length !== 213 || input[212] > 1) return fail()
    const view = new DataView(input.buffer, input.byteOffset, 213)
    const rounds = view.getUint32(0)
    if (rounds > gas) return fail()
    return { ok: true, gas: gas - rounds, out: compress(view, rounds) }
  }
  if (id === 10) return pointEvaluation(input, gas)
  // Only EIP-1108 and EIP-2565/7883 change the prices of active operations.
  const rules = fork >= 14 ? 'osaka' : fork >= 8 ? 'berlin' : fork >= 7 ? 'istanbul' : 'byzantium'
  const fn = id === 256 ? p256Verify : ops[id]
  const r = fn(input, BigInt(gas), rules)
  return r.success ? { ok: true, gas: gas - Number(r.gasUsed), out: r.output } : fail()
}

export function recover(hash, v, r, s) {
  if ((v !== 0 && v !== 1) || r <= 0n || s <= 0n || r >> 256n || s >> 256n) return null
  const input = new Uint8Array(128)
  input.set(hash)
  input[63] = v + 27
  input.set(bytes(r), 64)
  input.set(bytes(s), 96)
  const result = ecrecover(input, 3000n)
  return result.output.length ? big(result.output) : null
}

// EIP-4844 uses two fixed G2 points. The second is Ethereum's public
// KZG_SETUP_G2_MONOMIAL_1, decompressed to EIP-2537 c0,c1 order.
function point(...coords) {
  const data = new Uint8Array(coords.length * 64)
  coords.forEach((x, i) => data.set(bytes(x, 64), i * 64))
  return data
}
const G = point(G1_GENERATOR_X, G1_GENERATOR_Y)
const H = point(G2_GENERATOR_X.c0, G2_GENERATOR_X.c1, G2_GENERATOR_Y.c0, G2_GENERATOR_Y.c1)
const SH = point(
  0x185cbfee53492714734429b7b38608e23926c911cceceac9a36851477ba4c60b087041de621000edc98edada20c1def2n,
  0x15bfd7dd8cdeb128843bc287230af38926187075cbfbefa81009a2ce615ac53d2914e5870cb452d2afaaab24f3499f72n,
  0x014353bdb96b626dd7d5ee8599d1fca2131569490e28de18e82451a496a9c9794ce26d105941f383ee689bfbbb832a99n,
  0x1666c54b0a32529503432fcae0181b4bef79de09fc63671fda5ed1ba9bfa07899495346f3d7ac9cd23048ef30d0a154fn,
)

function decompress(input, negate = false) {
  const flags = input[0] >> 5
  const x = big(input) & ((1n << 381n) - 1n)
  if (flags === 6 && x === 0n) return new Uint8Array(128)
  if ((flags !== 4 && flags !== 5) || x >= P) return null
  const y = Fp.sqrt((x * x * x + 4n) % P)
  if (y === null) return null
  return point(x, (y * 2n > P) === ((flags === 5) !== negate) ? y : P - y)
}

function pointEvaluation(input, gas) {
  if (gas < 50000 || input.length !== 192 || input[0] !== 1) return fail()
  const z = big(input.subarray(32, 64)), y = big(input.subarray(64, 96))
  if (z >= R || y >= R) return fail()
  const commitment = input.subarray(96, 144)
  const hash = sha256(commitment, 84n).output
  for (let i = 1; i < 32; ++i) if (hash[i] !== input[i]) return fail()
  const c = decompress(commitment), negProof = decompress(input.subarray(144), true)
  if (!c || !negProof) return fail()

  // Check e(C - yG + zQ, H) * e(-Q, sH) == 1 using one shared pairing.
  // MSM validates subgroup membership even when a scalar is zero. These
  // internal operations do not affect the fixed 50,000-gas consensus price.
  const msm = new Uint8Array(480)
  msm.set(c)
  msm[159] = 1
  msm.set(G, 160)
  msm.set(bytes(R - y), 288)
  msm.set(negProof, 320)
  msm.set(bytes(R - z), 448)
  const left = bls12G1Msm(msm, 36000n)
  if (!left.success) return fail()
  const pairs = new Uint8Array(768)
  pairs.set(left.output)
  pairs.set(H, 128)
  pairs.set(negProof, 384)
  pairs.set(SH, 512)
  const result = bls12Pairing(pairs, 102900n)
  if (!result.success || result.output[31] !== 1) return fail()
  const out = new Uint8Array(64)
  out[30] = 16
  out.set(bytes(R), 32)
  return { ok: true, gas: gas - 50000, out }
}
