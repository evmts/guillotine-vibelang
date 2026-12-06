// Ethereum's secure hexary trie. Inputs to the builder are fixed-size hashed
// keys, so a branch's seventeenth (value) entry is always empty.
import { big, bytes, decode, hash, hex } from './bytes.js'

export function concat(parts) {
  let n = 0
  for (const p of parts) n += p.length
  const out = new Uint8Array(n)
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

const EMPTY = new Uint8Array()
const EMPTY_ITEM = Uint8Array.of(128)

function quantity(n) {
  if (n === 0n) return EMPTY
  if (n < 0n) throw new RangeError('Negative RLP integer')
  return bytes(n, Math.ceil(n.toString(16).length / 2))
}

export function wrap(data, list = false) {
  const n = data.length
  if (!list && n === 1 && data[0] < 128) return data
  const base = list ? 192 : 128
  if (n < 56) return concat([Uint8Array.of(base + n), data])
  const len = quantity(BigInt(n))
  return concat([Uint8Array.of(base + 55 + len.length), len, data])
}

export function rlp(value) {
  if (Array.isArray(value)) return wrap(concat(value.map(rlp)), true)
  if (typeof value === 'bigint') return wrap(quantity(value))
  return wrap(value)
}

export function createAddress(sender, nonce) {
  return big(hash(rlp([bytes(sender, 20), nonce])).subarray(12))
}

// Each recursive range is sorted. Its common prefix is exactly the prefix
// shared by the first and last key. Return the already-encoded child reference
// to avoid double-wrapping small inline nodes.
function node(items, lo, hi, depth) {
  const { key, value } = items[lo]
  const last = items[hi - 1].key
  const leaf = lo + 1 === hi
  let end = depth
  while (end < 64 && key[end] === last[end]) end++
  let encoded
  if (leaf || end > depth) {
    const path = key.slice(depth, end)
    const flags = (leaf ? 2 : 0) + path.length % 2
    const compact = decode('0x' + flags + (path.length % 2 ? '' : '0') + path)
    const child = leaf ? wrap(value) : node(items, lo, hi, end)
    encoded = wrap(concat([wrap(compact), child]), true)
  } else {
    const children = Array(17).fill(EMPTY_ITEM)
    for (let start = lo; start < hi;) {
      const digit = items[start].key[depth]
      let next = start + 1
      while (next < hi && items[next].key[depth] === digit) next++
      children[parseInt(digit, 16)] = node(items, start, next, depth + 1)
      start = next
    }
    encoded = wrap(concat(children), true)
  }
  return depth && encoded.length >= 32 ? wrap(hash(encoded)) : encoded
}

const EMPTY_TRIE = hash(EMPTY_ITEM)
const EMPTY_CODE = hash(EMPTY)
function root(items) {
  if (!items.length) return EMPTY_TRIE
  items.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  return hash(node(items, 0, items.length, 0))
}

function pair(key, value) {
  return { key: hex(hash(key)).slice(2), value }
}

export function stateRoot(w) {
  const accounts = []
  for (const a of w.accounts.values()) {
    if (!a.exists || a.destroyed) continue
    if (w.fork >= 3 && a.touched && !a.nonce && !a.balance && !a.code.length) continue
    const slots = []
    for (const [key, value] of a.storage) {
      if (value) slots.push(pair(bytes(key), rlp(value)))
    }
    const codeHash = a.code.length ? hash(a.code) : EMPTY_CODE
    accounts.push(pair(bytes(a.addr, 20), rlp([a.nonce, a.balance, root(slots), codeHash])))
  }
  return root(accounts)
}
