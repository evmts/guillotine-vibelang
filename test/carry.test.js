import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { add, read, write } from '../src/word.js'

test('ADD and SUB propagate across all limb boundaries and wrap at 256 bits', () => {
  const s = new Uint32Array(16)
  const words = [0n, 1n, 2n, 0x80000000n]
  for (let i = 32n; i <= 256n; i += 32n) words.push((1n << i) - 1n)
  for (const x of words) for (const y of words) {
    write(s, 8, x)
    write(s, 0, y)
    add(s, 8, 0)
    assert.equal(read(s, 0), BigInt.asUintN(256, x + y))
    write(s, 0, y)
    add(s, 8, 0, true)
    assert.equal(read(s, 0), BigInt.asUintN(256, x - y))
    assert.equal(read(s, 8), x)
  }
})
