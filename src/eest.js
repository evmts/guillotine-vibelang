import { execute } from './vm.js'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { World } from './world.js'
import { big, decode, hash, hex } from './bytes.js'
import { rlp, stateRoot } from './trie.js'
import { blobFee, transaction } from './transaction.js'

const forks = [
  'Frontier', 'Homestead', 'TangerineWhistle', 'SpuriousDragon', 'Byzantium',
  'Constantinople', 'ConstantinopleFix', 'Istanbul', 'Berlin', 'London',
  'Paris', 'Shanghai', 'Cancun', 'Prague', 'Osaka',
]
const encoder = new TextEncoder()
const ancestor = n => big(hash(encoder.encode(String(n))))

function setup({ env, pre }, fork, tier) {
  const w = new World(fork, tier)
  w.blockHash = ancestor
  w.coinbase = BigInt(env.currentCoinbase)
  w.time = BigInt(env.currentTimestamp)
  w.number = BigInt(env.currentNumber)
  w.limit = BigInt(env.currentGasLimit)
  w.random = BigInt((fork >= 10 ? env.currentRandom : env.currentDifficulty) ?? 0)
  if (fork >= 9) w.base = BigInt(env.currentBaseFee ?? 0)
  if (fork >= 12) w.blobbase = blobFee(fork, BigInt(env.currentExcessBlobGas ?? 0))
  for (const [key, data] of Object.entries(pre)) {
    const a = w.account(BigInt(key))
    a.exists = true
    a.nonce = BigInt(data.nonce)
    a.balance = BigInt(data.balance)
    a.code = decode(data.code)
    for (const [k, v] of Object.entries(data.storage)) {
      if (BigInt(v)) a.storage.set(BigInt(k), BigInt(v))
    }
  }
  return w
}

function explain(w, expected) {
  if (!expected) return ''
  for (const [addr, data] of Object.entries(expected)) {
    const a = w.accounts.get(BigInt(addr))
    if (!a?.exists || a.destroyed) return ' missing=' + addr
    for (const field of ['balance', 'nonce']) {
      if (a[field] !== BigInt(data[field])) return ' ' + addr + '.' + field + '=' + a[field] + ' want=' + BigInt(data[field])
    }
    if (hex(a.code) !== data.code) return ' code differs at ' + addr
    for (const [k, v] of Object.entries(data.storage)) {
      const got = a.storage.get(BigInt(k)) ?? 0n
      if (got !== BigInt(v)) return ' ' + addr + '[' + k + ']=' + got + ' want=' + BigInt(v)
    }
    if (a.storage.size !== Object.keys(data.storage).length) return ' storage size=' + a.storage.size + ' at ' + addr
  }
  return ''
}

function check(test, post, fork, tier) {
  const w = setup(test, fork, tier)
  const error = transaction(w, test.transaction, post.indexes, post.txbytes, execute)
  const valid = post.expectException ? post.expectException.split('|').includes(error) : error === null
  const state = hex(stateRoot(w)), logs = hex(hash(rlp(w.logs)))
  if (valid && state === post.hash && logs === post.logs) return null
  let detail = ''
  if (!valid) detail += ' got=' + (error ?? 'valid') + ' expected=' + (post.expectException ?? 'valid')
  if (state !== post.hash) detail += ' state=' + state + explain(w, post.state)
  if (logs !== post.logs) detail += ' logs=' + logs
  return detail
}

function run({ files, cursor, filter, tiers, maxErrors }) {
  const totals = tiers.map(tier => ({ tier, passed: 0, failed: 0 }))
  for (;;) {
    const index = Atomics.add(cursor, 0, 1)
    if (index >= files.length) break
    const path = files[index]
    const fixtures = JSON.parse(readFileSync(path, 'utf8'))
    for (const [name, test] of Object.entries(fixtures)) {
      if (filter && !path.includes(filter) && !name.includes(filter)) continue
      for (const [label, posts] of Object.entries(test.post)) {
        if (label === 'Amsterdam') continue
        const fork = forks.indexOf(label)
        if (fork < 0) throw new Error('Unknown fork ' + label + ' in ' + path)
        for (const [i, post] of posts.entries()) {
          for (const row of totals) {
            let failure
            try {
              failure = check(test, post, fork, row.tier)
            } catch (err) {
              failure = ' ' + err.stack
            }
            if (failure === null) row.passed++
            else {
              row.failed++
              if (Atomics.add(cursor, 1, 1) < maxErrors) {
                console.error('FAIL tier=' + row.tier + ' ' + label + ' ' + name + ' #' + i + failure)
              }
            }
          }
        }
      }
    }
    const done = Atomics.add(cursor, 2, 1) + 1
    if (done % 1000 === 0) console.error('EEST files=' + done + '/' + files.length + ' failures=' + Atomics.load(cursor, 1))
  }
  parentPort.postMessage(totals)
}

function filesIn(path, result = []) {
  const stat = statSync(path)
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) filesIn(join(path, name), result)
  } else if (path.endsWith('.json')) result.push({ path, size: stat.size })
  return result
}

async function main() {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string', default: process.env.EEST_DIR },
      threads: { type: 'string', default: '4' },
      filter: { type: 'string' },
      tier: { type: 'string', default: 'adaptive' },
      'max-errors': { type: 'string', default: '100' },
      expect: { type: 'string' },
    },
  })
  const threads = Number(values.threads), maxErrors = Number(values['max-errors'])
  const tiers = values.tier === 'all' ? ['adaptive', '0', '1'] : [values.tier]
  if (!values.dir || !['adaptive', '0', '1', 'all'].includes(values.tier) ||
      !Number.isInteger(threads) || threads < 1 || threads > 256 ||
      !Number.isSafeInteger(maxErrors) || maxErrors < 0) {
    throw new Error('Usage: guillotine-vibelang-eest --dir PATH [--threads N] [--tier adaptive|0|1|all] [--filter TEXT] [--expect N] [--max-errors N]')
  }
  // Claim the largest files first so a single large fixture cannot stall
  // the final worker while the rest of the pool sits idle.
  const files = filesIn(values.dir).sort((a, b) => b.size - a.size).map(f => f.path)
  if (!files.length) throw new Error('No fixtures in ' + values.dir)
  const cursor = new Int32Array(new SharedArrayBuffer(12))
  const results = await Promise.all(Array.from({ length: Math.min(threads, files.length) }, () =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { files, cursor, filter: values.filter, tiers, maxErrors },
        resourceLimits: { stackSizeMb: 32 },
      })
      let rows
      worker.on('message', result => { rows = result })
      worker.on('error', reject)
      worker.on('exit', code => code || !rows ? reject(new Error('Worker exited with code ' + code)) : resolve(rows))
    })
  ))
  for (const [i, tier] of tiers.entries()) {
    let passed = 0, failed = 0
    for (const rows of results) {
      passed += rows[i].passed
      failed += rows[i].failed
    }
    const total = passed + failed
    console.log('EEST SUMMARY: passed=' + passed + ' failed=' + failed + ' total=' + total + ' tier=' + tier)
    if (failed || !passed || (values.expect && total !== Number(values.expect))) process.exitCode = 1
  }
}

if (isMainThread) await main()
else run(workerData)
