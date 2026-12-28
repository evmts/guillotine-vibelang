import { test } from 'node:test'
import assert from 'node:assert/strict'
import { modexp, round } from '../src/train.js'
import { precompile } from '../src/pre.js'
import { big, hex } from '../src/bytes.js'

test('every training program succeeds and all tiers agree on gas and output', () => {
  const view = rows => rows.map(r => [r.ok, r.gas, hex(r.out)])
  const raw = view(round('0'))
  // The fifth and sixth programs are the reverting and the invalid callee.
  assert.deepEqual(raw.map(row => row[0]), [true, true, true, true, false, false, true, true, true, true, true, true, true])
  assert.deepEqual(view(round('1')), raw)
  const cache = new WeakMap()
  for (let i = 0; i < 4; i++) assert.deepEqual(view(round('adaptive', cache)), raw)
  const unfused = new Map()
  assert.deepEqual(view(round('1', unfused, false)), raw)
  assert(unfused.size > 0 && [...unfused.values()].every(plan => plan.fuse === false))
})

test('the MODEXP training input has a complete nonzero modulus', () => {
  assert.equal(modexp.length, 192)
  const [base, exponent, modulus] = [96, 128, 160].map(i => big(modexp.subarray(i, i + 32)))
  assert.equal(modulus, 251n)
  let want = 1n
  for (const bit of exponent.toString(2)) want = want * want * (bit === '1' ? base : 1n) % modulus
  const result = precompile(5, modexp, 1000000, 14)
  assert.equal(result.ok, true)
  assert.equal(big(result.out), want)
})
