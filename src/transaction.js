// EEST transaction validation and settlement. Based on the fleet's
// guillotine-c runner (MIT). No expected outcome enters transaction execution.
import { big, bytes, decode, hash } from './bytes.js'
import { concat, createAddress, rlp, wrap } from './trie.js'
import { recover } from './pre.js'
import { prepare } from './world.js'

const MAX_NONCE = (1n << 64n) - 1n
const HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n
const MAX_WORD = (1n << 256n) - 1n

export function blobFee(fork, excess) {
  const denominator = fork >= 13 ? 5007716n : 3338477n
  let total = 0n, term = denominator
  for (let i = 1n; term; i++) {
    total += term
    if (total > MAX_WORD * denominator) return MAX_WORD
    term = term * excess / (denominator * i)
  }
  return total / denominator
}

// Read one canonical RLP envelope. Keep the original encoding of all unsigned
// fields, including nested lists, when reconstructing the signing preimage.
function item(data, pos, list) {
  const tag = data[pos++]
  if (tag === undefined || (tag >= 192) !== list) return null
  if (tag < 128) return data.subarray(pos - 1, pos)
  let size = tag - (list ? 192 : 128)
  if (size >= 56) {
    const n = size - 55
    if (!data[pos] || pos + n > data.length) return null
    size = Number(big(data.subarray(pos, pos + n)))
    pos += n
    if (size < 56) return null
  } else if (size === 1 && !list && data[pos] < 128) return null
  if (pos + size > data.length) return null
  return data.subarray(pos, pos + size)
}

export function signer(raw, type, fork, chain) {
  if (type && raw[0] !== type) return null
  const fields = item(raw, type ? 1 : 0, true)
  if (!fields || fields.byteOffset + fields.length !== raw.byteOffset + raw.length) return null
  let pos = 0
  const count = [6, 8, 9, 11, 10][type]
  for (let i = 0; i < count; i++) {
    const field = item(fields, pos, fields[pos] >= 192)
    if (!field) return null
    if (type && !i && big(field) !== chain) return null
    pos = field.byteOffset - fields.byteOffset + field.length
  }
  let unsigned = fields.subarray(0, pos)
  const signature = []
  for (let i = 0; i < 3; i++) {
    const field = item(fields, pos, false)
    if (!field || field.length > 32 || field[0] === 0) return null
    signature.push(big(field))
    pos = field.byteOffset - fields.byteOffset + field.length
  }
  if (pos !== fields.length) return null
  let [v, r, s] = signature
  if (!type) {
    if (v === 27n || v === 28n) v -= 27n
    else if (fork >= 3 && v >= 35n && ((v - 35n) >> 1n) === chain) {
      v = (v - 35n) & 1n
      unsigned = concat([unsigned, rlp(chain), rlp(0n), rlp(0n)])
    } else return null
  }
  if (v > 1n || (fork >= 1 && s > HALF_N)) return null
  const payload = wrap(unsigned, true)
  return recover(hash(type ? concat([Uint8Array.of(type), payload]) : payload), Number(v), r, s)
}

function delegated(code) {
  return code.length === 23 && code[0] === 239 && code[1] === 1 && !code[2]
}

function authorize(w, list) {
  for (const entry of list) {
    const chain = BigInt(entry.chainId), nonce = BigInt(entry.nonce)
    const v = BigInt(entry.v), s = BigInt(entry.s), address = BigInt(entry.address)
    if ((chain && chain !== w.chain) || nonce >= MAX_NONCE || v > 1n || s > HALF_N) continue
    const target = bytes(address, 20)
    const digest = hash(concat([Uint8Array.of(5), rlp([chain, target, nonce])]))
    const origin = recover(digest, Number(v), BigInt(entry.r), s)
    if (origin === null) continue
    const a = w.account(origin)
    a.warm = true
    if (a.nonce !== nonce || (a.code.length && !delegated(a.code))) continue
    if (a.exists) w.refund += 12500
    a.exists = true
    a.nonce++
    a.code = address ? concat([Uint8Array.of(239, 1, 0), target]) : new Uint8Array()
  }
}

// Cache only public key recovery for identical signed bytes. Limit both
// cardinality and key size so very large calldata never pins a fixture.
const signatures = new Map()
function signedBy(w, txbytes, type) {
  const key = txbytes.length < 2048 ? w.fork + '/' + w.chain + '/' + type + '/' + txbytes : null
  if (key && signatures.has(key)) return signatures.get(key)
  const address = signer(decode(txbytes), type, w.fork, w.chain)
  if (key) {
    if (signatures.size >= 4096) signatures.clear()
    signatures.set(key, address)
  }
  return address
}

function reject(reason) {
  return 'TransactionException.' + reason
}

export function transaction(w, tx, indexes, txbytes, execute) {
  const h = w.fork
  const data = decode(tx.data[indexes.data]), value = BigInt(tx.value[indexes.value])
  const limit = BigInt(tx.gasLimit[indexes.gas])
  const list = tx.accessLists?.[indexes.data]
  const auth = tx.authorizationList, blobs = tx.blobVersionedHashes
  const type = auth ? 4 : blobs ? 3 : tx.maxFeePerGas != null ? 2 : list ? 1 : 0
  if (h < [0, 8, 9, 12, 13][type]) return reject('TYPE_' + type + '_TX_PRE_FORK')
  if (tx.chainId != null && BigInt(tx.chainId) !== w.chain) return reject('INVALID_CHAINID')
  w.origin = BigInt(tx.sender)
  if (signedBy(w, txbytes, type) !== w.origin) return reject('INVALID_SIGNATURE_VRS')
  const sender = w.account(w.origin)
  const create = !tx.to || tx.to === '0x'
  const to = create ? createAddress(w.origin, sender.nonce) : BigInt(tx.to)
  if (auth && create) return reject('TYPE_4_TX_CONTRACT_CREATION')
  if (auth && !auth.length) return reject('TYPE_4_EMPTY_AUTHORIZATION_LIST')
  if (blobs && create) return reject('TYPE_3_TX_CONTRACT_CREATION')
  if (h >= 14 && limit > 16777216n) return reject('GAS_LIMIT_EXCEEDS_MAXIMUM')
  if (limit > w.limit) return reject('GAS_ALLOWANCE_EXCEEDED')
  if (h >= 9 && sender.code.length && !(h >= 13 && delegated(sender.code))) return reject('SENDER_NOT_EOA')
  if (sender.nonce < BigInt(tx.nonce)) return reject('NONCE_MISMATCH_TOO_HIGH')
  if (sender.nonce > BigInt(tx.nonce)) return reject('NONCE_MISMATCH_TOO_LOW')
  if (sender.nonce >= MAX_NONCE) return reject('NONCE_IS_MAX')
  if (create && h >= 11 && data.length > 49152) return reject('INITCODE_SIZE_EXCEEDED')
  const max = BigInt(type >= 2 ? tx.maxFeePerGas : tx.gasPrice)
  const tip = type >= 2 ? BigInt(tx.maxPriorityFeePerGas) : max
  if (tip > max) return reject('PRIORITY_GREATER_THAN_MAX_FEE_PER_GAS')
  if (max < w.base) return reject('INSUFFICIENT_MAX_FEE_PER_GAS')
  w.price = tip + w.base > max ? max : tip + w.base
  const blobMax = BigInt(tx.maxFeePerBlobGas ?? 0)
  const blobGas = BigInt(blobs?.length ?? 0) * 131072n
  if (blobs) {
    if (!blobs.length) return reject('TYPE_3_TX_ZERO_BLOBS')
    if (blobs.length > (h === 13 ? 9 : 6)) return reject('TYPE_3_TX_BLOB_COUNT_EXCEEDED')
    if (blobMax < w.blobbase) return reject('INSUFFICIENT_MAX_FEE_PER_BLOB_GAS')
    w.hashes = blobs.map(BigInt)
    if (w.hashes.some(x => x >> 248n !== 1n)) return reject('TYPE_3_TX_INVALID_BLOB_VERSIONED_HASH')
  }
  const intrinsic = prepare(w, to, data, list ?? [], create) + 25000 * (auth?.length ?? 0)
  if (limit < intrinsic) return reject('INTRINSIC_GAS_TOO_LOW')
  let floor = 0
  if (h >= 13) {
    floor = 21000
    for (let i = 0; i < data.length; i++) floor += data[i] ? 40 : 10
    if (limit < floor) return reject('INTRINSIC_GAS_BELOW_FLOOR_GAS_COST')
  }
  if (sender.balance < value + max * limit + blobGas * blobMax) return reject('INSUFFICIENT_ACCOUNT_FUNDS')
  sender.balance -= limit * w.price + blobGas * (w.blobbase ?? 0n)
  sender.nonce++
  sender.exists = true
  if (auth) authorize(w, auth)
  const target = w.account(to)
  if (!create && h >= 13 && delegated(target.code)) w.account(big(target.code.subarray(3))).warm = true
  // Historical blocks can carry a 63-bit gas limit. Even a small charge
  // disappears if the two sides of this subtraction are rounded to doubles.
  const budget = limit - BigInt(intrinsic)
  const gas = budget > Number.MAX_SAFE_INTEGER ? budget : Number(budget)
  const result = execute(w, to, value, data, gas, create)
  const used = limit - BigInt(result.gas)
  const cap = used / (h >= 9 ? 5n : 2n)
  const net = used - (cap < w.refund ? cap : BigInt(w.refund))
  const gasUsed = net < floor ? BigInt(floor) : net
  sender.balance += (limit - gasUsed) * w.price
  const miner = w.account(w.coinbase)
  miner.balance += (w.price - w.base) * gasUsed
  miner.exists = miner.touched = true
  return null
}
