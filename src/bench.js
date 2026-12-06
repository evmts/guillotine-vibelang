import { readFileSync, writeFileSync } from 'node:fs'
import { World, prepare } from './world.js'
import { decode, hex, EMPTY } from './bytes.js'
import { execute } from './vm.js'
import { train } from './train.js'

const engine = 'guillotine-vibelang'
const forks = new Map([['CANCUN', 12], ['PRAGUE', 13], ['OSAKA', 14]])

function options(argv) {
  const o = { mode: 'warm', engine, warmup: 20, 'min-samples': 15, 'max-samples': 200, 'target-ms': 1500 }
  const paths = new Set(['--trace', '--trace-profile', '--workload', '--mode', '--engine'])
  for (let i = 0; i < argv.length; i += 2) {
    const arg = argv[i], value = argv[i+1], key = arg.slice(2)
    if (!value || !arg.startsWith('--')) throw Error('Expected --flag value')
    if (paths.has(arg)) {
      o[key] = value
    } else {
      if (!['warmup', 'min-samples', 'max-samples', 'target-ms', 'iterations'].includes(key)
          || !/^\d+$/.test(value) || +value > 10_000_000) throw Error('Invalid option ' + arg)
      if (key === 'iterations') o['min-samples'] = o['max-samples'] = +value
      else o[key] = +value
    }
  }
  if (!o.workload || (o.trace && o['trace-profile']) || o.engine !== engine
      || !['cold', 'warm'].includes(o.mode) || !o['min-samples'] || o['max-samples'] < o['min-samples']) {
    throw Error('Expected --workload path [--mode warm|cold] [--trace path|- | --trace-profile path|-] and valid sample bounds')
  }
  return o
}

// Decode fixture data once. Only immutable code and the warm schedule cache
// survive between samples. Every transaction gets fresh storage and warmth.
function workload({ name, hardfork, tx, block, accounts }) {
  const fork = forks.get(hardfork)
  if (!fork || !tx || !block || !Array.isArray(accounts) || typeof name !== 'string') throw Error('Invalid workload')
  const seeds = accounts.map(a => ({
    addr: BigInt(a.address), balance: BigInt(a.balance ?? 0), nonce: BigInt(a.nonce ?? 0),
    code: decode(a.code), storage: (Array.isArray(a.storage) ? a.storage : Object.entries(a.storage ?? {}))
      .map(([k, v]) => [BigInt(k), BigInt(v)]),
  }))
  const to = BigInt(tx.to), input = decode(tx.input), value = BigInt(tx.value ?? 0), limit = Number(tx.gas_limit)
  if (!Number.isSafeInteger(limit) || limit < 0) throw Error('Invalid transaction gas limit')
  let floor = 0
  if (fork >= 13) {
    floor = 21000
    for (const byte of input) floor += byte ? 40 : 10
  }
  return function sample(run, cache, tier = 'adaptive') {
    const w = new World(fork, tier, cache)
    w.origin = BigInt(tx.caller)
    w.price = BigInt(tx.gas_price ?? 0)
    w.coinbase = BigInt(block.coinbase ?? 0)
    w.random = BigInt(block.prevrandao ?? 0)
    w.base = BigInt(block.basefee ?? 0)
    w.time = BigInt(block.timestamp ?? 0)
    w.chain = BigInt(block.chain_id ?? 1)
    w.limit = BigInt(block.gas_limit ?? 0)
    w.number = BigInt(block.number ?? 0)
    for (const seed of seeds) {
      const a = w.account(seed.addr)
      a.exists = true
      a.balance = seed.balance
      a.nonce = seed.nonce
      a.code = seed.code
      a.storage = new Map(seed.storage)
    }
    const gas = limit - prepare(w, to, input, tx.access_list)
    const start = performance.now()
    const result = gas < 0 ? {ok: false, gas: 0, out: EMPTY} : run(w, to, value, input, gas)
    const used = limit - result.gas
    const gas_used = Math.max(floor, used - Math.min(w.refund, Math.floor(used / 5)))
    const ns = Math.round((performance.now() - start) * 1e6)
    return {ns, result: {engine, workload: name, success: result.ok, gas_used, output_hex: hex(result.out)}}
  }
}

function same(a, b) {
  if (a.success !== b.success || a.gas_used !== b.gas_used || a.output_hex !== b.output_hex)
    throw Error('Inconsistent benchmark execution for ' + a.workload)
}

function prime(sample, mode, run) {
  const cache = mode === 'warm' ? new WeakMap() : undefined
  const {result} = sample(run, cache)
  if (cache) {
    for (let i = 1; i < 3; i++) same(result, sample(run, cache).result)
  }
  return { cache, result }
}

function benchmark(o, sample, hardfork) {
  const {cache, result} = prime(sample, o.mode, execute)
  const samples = []
  let total = 0
  for (let i = -o.warmup; i < o['max-samples']; i++) {
    const trial = sample(execute, cache)
    same(result, trial.result)
    if (i < 0) continue
    samples.push(trial.ns)
    total += trial.ns
    if (samples.length >= o['min-samples'] && total >= o['target-ms'] * 1e6) break
  }
  const sorted = samples.slice().sort((a, b) => a-b)
  const n = samples.length
  const median = (sorted[n >> 1] + sorted[(n-1) >> 1]) / 2
  const p25 = sorted[n >> 2], p75 = sorted[(n*3) >> 2]
  return {status: 'ok', ...result, mode: o.mode, hardfork,
    median_ns: median, mean_ns: total/n, p95_ns: sorted[Math.ceil(n*0.95)-1], samples: n,
    min_ns: sorted[0], max_ns: sorted[n-1], p25_ns: p25, p75_ns: p75, iqr_ns: p75-p25,
    warmup_runs: o.warmup, sample_count: n, mgas_per_sec: median ? result.gas_used * 1000 / median : 0,
    samples_ns: samples}
}

async function trace(o, sample) {
  const { Trace, instrument } = await import('./trace.js')
  const vm = await instrument()
  if (o.trace) {
    const recorder = new Trace(o.trace)
    try {
      vm.observe(recorder)
      const {result} = sample(vm.execute, undefined, '0')
      recorder.write({summary: true, ...result, steps: recorder.steps})
    } finally { recorder.close() }
    return
  }
  const {cache, result} = prime(sample, o.mode, execute)
  const timed = sample(execute, cache)
  same(result, timed.result)
  vm.observe(new Trace())
  const replay = prime(sample, o.mode, vm.execute)
  same(result, replay.result)
  const counters = new Trace()
  vm.observe(counters)
  same(result, sample(vm.execute, replay.cache).result)
  const raw = new Trace()
  vm.observe(raw)
  same(result, sample(vm.execute, undefined, '0').result)
  const profile = {schema_version: 1, ...result, mode: o.mode, wall_ns: timed.ns, ...counters.profile(raw)}
  const path = o['trace-profile']
  writeFileSync(path === '-' ? 1 : path, JSON.stringify(profile) + '\n')
}

try {
  const o = options(process.argv.slice(2))
  const fixture = JSON.parse(readFileSync(o.workload, 'utf8'))
  const sample = workload(fixture)
  // Untimed and workload-independent: see src/train.js. GUILLOTINE_TRAIN_MS=0 disables it.
  if (!o.trace) train(Number(process.env.GUILLOTINE_TRAIN_MS ?? 300))
  if (o.trace || o['trace-profile']) await trace(o, sample)
  else console.log(JSON.stringify(benchmark(o, sample, fixture.hardfork)))
} catch (error) {
  console.error(engine + ': ' + error.message)
  process.exitCode = 1
}
