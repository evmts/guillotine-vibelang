import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decode, hex } from '../src/bytes.js'
import { blobFee, signer, transaction } from '../src/transaction.js'
import { World } from '../src/world.js'
import { execute } from '../src/vm.js'
import { stateRoot } from '../src/trie.js'

// Signed EIP-155 transaction from EEST test_invalid_zero_length_g2msm.
const raw = decode('0xf861800a8407270e0094c939c41c022eeeebd8aab38edb098661ef4ad95b808025a02481e29dc70cb83342e4b8e0785d4c4ff462c22b6f162a0879c1005bec693e9aa043075d93f1b9f652ee88091e27aa73f9c7fbbeafe640431c958efcfcd90682d1')

test('recover legacy signature and reject malformed encoding and wrong chain', () => {
  assert.equal(signer(raw, 0, 13, 1n), 0xf6c3a9edc1afa0ad5b720e4d42e1437c43d3b3ffn)
  assert.equal(signer(raw, 0, 13, 2n), null)
  assert.equal(signer(raw, 0, 2, 1n), null)
  assert.equal(signer(raw.slice(0, -1), 0, 13, 1n), null)
  assert.equal(signer(raw, 1, 13, 1n), null)
})

test('blob base fee changes update fraction at Prague', () => {
  assert.equal(blobFee(12, 0n), 1n)
  assert.equal(blobFee(12, 3338477n), 2n)
  assert.equal(blobFee(13, 3338477n), 1n)
  assert.equal(blobFee(13, 5007716n), 2n)
})

test('Prague transaction settles miner fees and reproduces the EEST trie root', () => {
  const w = new World(13)
  w.coinbase = 0x2adc25665018aa1fe0e6bc666dac8fc2697ff9ban
  w.limit = 120000000n
  w.base = 7n
  const tx = {
    sender: '0xf6c3a9edc1afa0ad5b720e4d42e1437c43d3b3ff',
    to: '0xc939c41c022eeeebd8aab38edb098661ef4ad95b',
    chainId: '0x01', nonce: '0x00', gasPrice: '0x0a',
    gasLimit: ['0x07270e00'], data: ['0x'], value: ['0x00'],
  }
  const sender = w.account(BigInt(tx.sender))
  sender.exists = true
  sender.balance = 0x033b2e3c9fd0803ce8000000n
  const target = w.account(BigInt(tx.to))
  target.exists = true
  target.nonce = 1n
  target.code = decode('0x60006000600060006000600e6157e4f1600055')
  const idx = { data: 0, gas: 0, value: 0 }
  const initial = stateRoot(w)
  assert.equal(transaction(w, tx, idx, hex(raw.slice(0, -1)), execute), 'TransactionException.INVALID_SIGNATURE_VRS')
  assert.deepEqual(stateRoot(w), initial)
  assert.equal(transaction(w, tx, idx, hex(raw), execute), null)
  assert.equal(w.account(w.coinbase).balance, 3n * 0xb300n)
  assert.equal(hex(stateRoot(w)), '0x616022f8e65476a0d67aec5ec949c3b3190ba8d719b13d0624f84e65f316e7bd')
})
