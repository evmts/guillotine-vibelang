import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decode, hash, hex } from '../src/bytes.js'
import { createAddress, rlp, stateRoot } from '../src/trie.js'
import { World } from '../src/world.js'

test('RLP preserves integers, nested lists, and the 56-byte length boundary', () => {
  assert.equal(hex(rlp([0n, 127n, 128n, [1n], []])), '0xc7807f8180c101c0')
  assert.equal(rlp(new Uint8Array(55))[0], 183)
  assert.deepEqual(rlp(new Uint8Array(56)).slice(0, 2), Uint8Array.of(184, 56))
  assert.equal(hex(hash(rlp([]))), '0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347')
  assert.equal(createAddress(0n, 0n), 0xbd770416a3345f91e4b34576cb804a576fa48eb1n)
})

test('secure trie omits deleted accounts, zero slots and touched empty accounts after Spurious Dragon', () => {
  const w = new World(3)
  const empty = hash(decode('0x80'))
  const a = w.account(1n)
  a.exists = true
  const present = stateRoot(w)
  assert.notDeepEqual(present, empty)
  a.storage.set(42n, 0n)
  assert.deepEqual(stateRoot(w), present)
  a.touched = true
  assert.deepEqual(stateRoot(w), empty)
  w.fork = 2
  assert.deepEqual(stateRoot(w), present)
  a.destroyed = true
  assert.deepEqual(stateRoot(w), empty)
})
