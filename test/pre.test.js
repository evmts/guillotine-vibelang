import { test } from 'node:test'
import assert from 'node:assert/strict'
import { precompile, recover } from '../src/pre.js'
import { bytes, big, decode, hex, EMPTY } from '../src/bytes.js'

test('fork gates, exact gas and one less gas for each precompile', () => {
  for (const [id, fork, len, cost, size] of [
    [1,0,0,3000,0], [2,0,0,60,32], [3,0,0,600,32], [4,0,1,18,1],
    [5,4,0,0,0], [5,8,0,200,0], [5,14,0,500,0],
    [6,4,0,500,64], [6,7,0,150,64], [7,4,0,40000,64], [7,7,0,6000,64],
    [8,4,0,100000,32], [8,7,0,45000,32], [9,7,213,0,64],
    [11,13,256,375,128], [12,13,160,12000,128], [13,13,512,600,256],
    [14,13,288,22500,256], [15,13,384,70300,32], [16,13,64,5500,128],
    [17,13,128,23800,256], [256,14,0,6900,0],
  ]) {
    const input = new Uint8Array(len)
    const r = precompile(id, input, cost, fork)
    assert.ok(r.ok && !r.gas && r.out.length === size, 'id ' + id + ' at fork ' + fork)
    if (cost) assert.equal(precompile(id, input, cost - 1, fork).ok, false, 'id ' + id)
  }
  for (const [id, fork] of [[5,4], [8,4], [9,7], [10,12], [11,13], [17,13], [256,14]]) {
    assert.equal(precompile(id, EMPTY, 100000, fork - 1), null)
  }
  for (const id of [0,18,255,257]) assert.equal(precompile(id, EMPTY, 100000, 14), null)
})

test('KZG proof verify_kzg_proof_case_correct_proof_1ce8e4f69d5df899 from EEST', () => {
  const data = new Uint8Array(192)
  data.set(decode('73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000000'),32)
  data.set(decode('93efc82d2017e9c57834a1246463e64774e56183bb247c8fc9dd98c56817e878d97b05f5c8d900acf1fbbbca6f146556'),96)
  data.set(decode('92c51ff81dd71dab71cefecd79e8274b4b7ba36a0f40e2dc086bc4061c7f63249877db23297212991fd63e07b7ebc348'),144)
  data.set(precompile(2, data.subarray(96,144), 84, 0).out)
  data[0] = 1
  const r = precompile(10, data, 50003, 12)
  assert.equal(r.gas, 3)
  assert.equal(hex(r.out), '0x' + '00'.repeat(30) + '100073eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001')
  assert.equal(precompile(10, data, 49999, 12).ok, false)
  data[95] = 1
  assert.equal(precompile(10, data, 50000, 12).ok, false)
})

test('invalid inputs and modular arithmetic', () => {
  for (const id of [6,7,8,9,10,11,12,13,14,15,16,17]) {
    assert.equal(precompile(id, new Uint8Array(192).fill(255), 1000000, 14).ok, false)
  }
  assert.equal(recover(bytes(0n), 0, 0n, 1n), null)
  const input = new Uint8Array(99)
  input[31] = input[63] = input[95] = 1
  input.set([3,5,11],96)
  assert.equal(big(precompile(5,input,500,14).out), 1n)
  input[30] = 4
  assert.equal(precompile(5,input,1000000,14).ok, false)
})

test('32-bit BLAKE2F lanes match Voltaire across schedule wraps and carries', async () => {
  const { blake2f } = await import('@tevm/voltaire/precompiles')
  const data = new Uint8Array(216).subarray(3)
  const view = new DataView(data.buffer, data.byteOffset)
  for (const rounds of [0, 1, 10, 12, 37, 256]) {
    for (let i = 4; i < 212; i++) data[i] = i * 117 + 17 * rounds
    data[212] = rounds % 2
    view.setUint32(0, rounds)
    assert.deepEqual(precompile(9, data, rounds, 7).out, blake2f(data, BigInt(rounds)).output)
  }
  view.setUint32(0, 0xffffffff)
  assert.equal(precompile(9, data, 30000000, 7).ok, false)
  view.setUint32(0, 0)
  data[212] = 2
  assert.equal(precompile(9, data, 30000000, 7).ok, false)
})
