import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World } from '../src/world.js'

test('slot table keeps indices, warmth and values across growth and rollback', () => {
  const w = new World(14), t = w.slots
  const accounts = [w.account(1n), w.account(2n)]
  const key = i => (BigInt(i) * 0x9e3779b97f4a7c15f39cc0605cedc835n) % (1n << 256n) ^ (i % 3 ? 0n : BigInt(i))
  const seen = new Map()
  for (let i = 0; i < 400; i++) {
    const a = accounts[i & 1]
    // Warm on first insertion, as an access list does, including the
    // insertions that grow the table.
    if (i % 5 === 0) t.warm(a, key(i))
    seen.set(i, t.slot(a, key(i)))
  }
  assert.equal(new Set(seen.values()).size, 400)
  for (let i = 0; i < 400; i++) {
    assert.equal(t.slot(accounts[i & 1], key(i)), seen.get(i), 'index ' + i)
    assert.equal(t.isWarm(seen.get(i)), i % 5 === 0, 'warm ' + i)
  }
  const mark = t.logLen
  for (let i = 0; i < 400; i++) t.touch(seen.get(i))
  t.rollback(mark)
  for (let i = 0; i < 400; i++) assert.equal(t.isWarm(seen.get(i)), i % 5 === 0, 'restored ' + i)
})
