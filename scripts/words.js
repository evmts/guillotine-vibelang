// Compare the live 8x32 stack kernels with a BigInt[] reference. Each
// dependency chain alternates source and destination like a Fibonacci loop.
import { add, mul, read, shift, write } from '../src/word.js'
import { strict as assert } from 'node:assert'

const count = 500000
const x = 0xc8901248ee7ffe431accbffbbdad8a77558fec860540ee9b574ddc6bc5fa9013n
const y = 0x92edcdbe41dad0647ec25640a0fc4538d866f1681eed0346e0858be79def7a39n
function limbs(mixed) {
  const s = new Uint32Array(1024 * 8)
  write(s, 0, x)
  write(s, 8, y)
  const start = performance.now()
  for (let i = 0; i < count; i++) {
    add(s, 0, 8)
    add(s, 8, 0)
    if (mixed) shift(s, 8, 5, 28)
  }
  return [(performance.now()-start)*1e6/count, read(s, 0), read(s, 8)]
}
function bigints(mixed) {
  const s = Array(1024).fill(0n)
  s[0] = x
  s[1] = y
  const start = performance.now()
  for (let i = 0; i < count; i++) {
    s[1] = BigInt.asUintN(256, s[0]+s[1])
    s[0] = BigInt.asUintN(256, s[1]+s[0])
    if (mixed) s[1] >>= 5n
  }
  return [(performance.now()-start)*1e6/count, s[0], s[1]]
}
for (const mixed of [false, true]) {
  const a = [], b = []
  for (let i = -3; i < 9; i++) {
    const [u, v] = i % 2 === 0 ? [limbs(mixed), bigints(mixed)] : [bigints(mixed), limbs(mixed)].reverse()
    assert.deepEqual(u.slice(1), v.slice(1))
    if (i >= 0) { a.push(u[0]); b.push(v[0]) }
  }
  const median = ns => ns.sort((x, y) => x-y)[4].toFixed(2)
  console.log(mixed ? 'ADD ADD SHR' : 'ADD ADD', 'median ns/iteration', 'Uint32Array', median(a), 'BigInt[]', median(b))
}

// Check the multiplication kernel against BigInt, including carries where
// rounding the double product alone would lose low bits.
const stack = new Uint32Array(16)
let left = (1n << 256n) - 1n, right = left
for (let i = 0; i < 50000; i++) {
  write(stack, 0, left)
  write(stack, 8, right)
  mul(stack, 0, 8)
  assert.equal(read(stack, 8), BigInt.asUintN(256, left * right))
  left = BigInt.asUintN(256, left * 0xfedcba987654321n + 1n)
  right = BigInt.asUintN(256, right * 0x123456789abcdefn + 3n)
}
console.log('MUL matched 50000 reference products')
