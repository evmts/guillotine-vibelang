import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash as reference } from '@tevm/voltaire/Keccak256'
import { hash, keccakWord, EMPTY_WORD } from '../src/keccak.js'
import { read } from '../src/word.js'
import { big, hex } from '../src/bytes.js'

test('32-bit lane Keccak-256 matches Voltaire across padding and block boundaries', () => {
  assert.equal(hex(hash(new Uint8Array())), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
  assert.equal(read(EMPTY_WORD, 0), big(hash(new Uint8Array())))
  const data = new Uint8Array(700), s = new Int32Array(16)
  let x = 7
  for (let i = 0; i < data.length; i++) data[i] = x = (Math.imul(x, 1103515245) + 12345) >>> 16
  for (const n of [1, 31, 32, 33, 64, 135, 136, 137, 271, 272, 273, 408, 500, 699]) {
    for (const off of [0, 1]) {
      const want = reference(data.subarray(off, off + n))
      assert.deepEqual(hash(data.subarray(off, off + n)), Uint8Array.from(want), 'length ' + n)
      keccakWord(s, 8, data, off, n)
      assert.equal(read(s, 8), big(want))
    }
  }
})
