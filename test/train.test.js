import { test } from 'node:test'
import assert from 'node:assert/strict'
import { round } from '../src/train.js'
import { hex } from '../src/bytes.js'

test('every training program succeeds and all tiers agree on gas and output', () => {
  const view = rows => rows.map(r => [r.ok, r.gas, hex(r.out)])
  const raw = view(round('0'))
  // The fifth and sixth programs are the reverting and the invalid callee.
  assert.deepEqual(raw.map(row => row[0]), [true, true, true, true, false, false, true, true, true, true, true, true, true])
  assert.deepEqual(view(round('1')), raw)
  const cache = new WeakMap()
  for (let i = 0; i < 4; i++) assert.deepEqual(view(round('adaptive', cache)), raw)
  const unfused = new WeakMap()
  assert.deepEqual(view(round('1', unfused)), raw)
})
