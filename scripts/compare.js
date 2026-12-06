// NEED_BENCH=1 ./scripts/cf_run.sh 'node scripts/compare.js'
// SAMPLES=1 WARMUP=0 RUNTIMES=node for a quicker parity-only check.
import { readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'

const samples = Number(process.env.SAMPLES ?? 3)
const warmup = Number(process.env.WARMUP ?? 2)
const runtimes = (process.env.RUNTIMES ?? 'node,bun').split(',')
const expected = ['workload', 'success', 'gas_used', 'output_hex']
const dir = '/tmp/workloads'
const fixtures = readdirSync(dir).filter(f => !f.startsWith('.') && f.endsWith('.json'))
  .map(f => [dir + '/' + f, JSON.parse(readFileSync(dir + '/' + f, 'utf8'))])
  .filter(([, w]) => w.tx)
  .sort(([, a], [, b]) => Number(a.tx.gas_limit) - Number(b.tx.gas_limit))
assert.equal(fixtures.length, 45)
assert.equal(new Set(fixtures.map(([, w]) => w.name)).size, 45)
assert(runtimes.every(r => ['bun', 'node'].includes(r)))
const modes = process.argv.length > 2 ? process.argv.slice(2) : ['warm', 'cold']
const geomean = values => Math.exp(values.reduce((n, value) => n + Math.log(value), 0) / values.length)
const engines = ['zig', ...runtimes]

function run(runtime, path, mode, name) {
  const zig = runtime === 'zig'
  const engine = zig ? 'guillotine' : 'guillotine-vibelang'
  const command = zig ? '/tmp/bins/guillotine-compare' : './guillotine-vibelang-bench'
  const row = JSON.parse(execFileSync(command, [
    '--workload', path, '--engine', engine, '--mode', mode,
    '--min-samples', String(samples), '--max-samples', String(samples),
    '--warmup', String(warmup), '--target-ms', '0'
  ], {env: {...process.env, GUILLOTINE_RUNTIME: runtime}, maxBuffer: 16 << 20}))
  assert.equal(row.engine, engine)
  assert.equal(row.status, 'ok')
  assert.equal(row.mode, mode)
  assert.equal(row.workload, name)
  assert.equal(row.sample_count, samples)
  assert(row.median_ns > 0)
  if (!zig) assert.equal(row.samples, samples)
  return row
}

let passed = 0
console.log('runtime versions', runtimes.map(r => r + ' ' + execFileSync(r, ['--version'], { encoding: 'utf8' }).trim()))
console.log('warmup', warmup, 'samples', samples)
console.log('mode workload gas_used', engines.map(r => r + '_ns').join(' '), 'parity')
for (const mode of modes) {
  const timings = Object.fromEntries(engines.map(r => [r, []]))
  for (const [path, {name}] of fixtures) {
    const rows = {}
    const start = timings.zig.length % engines.length
    for (const r of [...engines.slice(start), ...engines.slice(0, start)]) {
      try {
        rows[r] = run(r, path, mode, name)
      } catch (error) {
        console.error(mode, name, r, error.message)
      }
    }
    const errors = []
    for (const r of engines) {
      if (!rows[r]) errors.push(r + ':execution')
      else if (rows.zig) {
        for (const key of expected) {
          if (rows[r][key] !== rows.zig[key]) errors.push(r + ':' + key + '=' + String(rows[r][key]).slice(0, 100))
        }
      }
    }
    if (!errors.length) {
      for (const r of engines) timings[r].push(rows[r].median_ns)
      passed++
    }
    console.log(mode, name, rows.zig?.gas_used, ...engines.map(r => rows[r]?.median_ns), errors.join(',') || 'PASS')
  }
  if (timings.zig.length === fixtures.length) {
    for (const r of engines) {
      console.log(mode, r, 'geomean_ns', geomean(timings[r]).toFixed(1),
        'relative_to_zig', (geomean(timings.zig) / geomean(timings[r])).toFixed(5),
        'wins', timings[r].filter((t, i) => t < timings.zig[i]).length)
    }
  }
}
console.log('parity', passed + '/' + fixtures.length * modes.length)
if (passed !== fixtures.length * modes.length) process.exitCode = 1
