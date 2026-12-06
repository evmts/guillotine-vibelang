import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture(t, code, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'guillotine-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const path = join(dir, 'test.json')
  writeFileSync(path, JSON.stringify({
    name: 'a "quoted" workload', hardfork: 'OSAKA', block: {},
    tx: {caller: '0x1100', to: '0x2200', gas_limit: 121000, input: '0x'},
    accounts: [{address: '0x2200', code}, ...extra],
  }))
  const run = (...args) => execFileSync('./guillotine-vibelang-bench',
    ['--workload', path, ...args], {encoding: 'utf8', stdio: 'pipe'})
  return {run, path: join(dir, 'steps.ndjson')}
}

test('benchmark, pre-op trace and scheduled replay agree', t => {
  const {run, path} = fixture(t, '0x60026003015f5260205ff3')
  const result = JSON.parse(run('--iterations', '2', '--warmup', '0'))
  assert.equal(result.status, 'ok')
  assert.equal(result.success, true)
  assert.equal(result.gas_used, 21022)
  assert.equal(result.output_hex, '0x' + '5'.padStart(64, '0'))
  assert.equal(result.samples, 2)
  assert.equal(result.samples_ns.length, 2)
  assert.equal(run('--trace', path), '')
  const trace = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(trace[2], {step: 2, pc: 4, op: 1, opName: 'ADD', gas: 99994, gasCost: 3,
    depth: 1, stack: ['0x2', '0x3'], memSize: 0, refund: 0, tier: 0})
  assert.equal(trace[5].memSize, 32)
  assert.equal(trace.at(-1).steps, 8)
  assert.equal(trace.at(-1).summary, true)
  for (const mode of ['cold', 'warm']) {
    const p = JSON.parse(run('--mode', mode, '--trace-profile', '-'))
    assert.equal(p.mode, mode)
    assert.equal(p.schema_version, 1)
    assert.equal(p.total_evm_ops, 8)
    assert.equal(p.tier0_ops + p.tier1_ops, 8)
    assert(p.wall_ns > 0 && p.total_dispatches > 0)
    assert.equal(p.top_opcodes[0][1], 3)
    assert(p.top_trigrams.some(([key]) => key === 'PUSH1,PUSH1,ADD'))
    if (mode === 'warm') assert(p.top_fusions.some(([key]) => key === 'PUSH_ADD'))
    for (const key of ['workload', 'success', 'gas_used', 'output_hex']) {
      assert.equal(p[key], result[key])
      assert.equal(trace.at(-1)[key], result[key])
    }
  }
  assert.throws(() => run('--trace', '-', '--trace-profile', '-'))
  assert.throws(() => run('--min-samples', '2', '--max-samples', '1'))
})

test('tracing preserves global step numbers and full-width words across calls', t => {
  const {run} = fixture(t, '0x5f5f5f5f61330061fffffa00',
    [{address: '0x3300', code: '0x7f' + 'ab'.repeat(32) + '00'}])
  const lines = run('--trace', '-').trim().split('\n').map(line => JSON.parse(line))
  const summary = lines.pop()
  assert.equal(summary.steps, lines.length)
  lines.forEach((row, i) => assert.equal(row.step, i))
  assert.deepEqual(lines.at(-2).stack, ['0x' + 'ab'.repeat(32)])
  assert.equal(lines.at(-2).depth, 2)
  assert.equal(lines.at(-1).depth, 1)
  assert.deepEqual(lines.at(-1).stack, ['0x1'])
})

test('profiles count storage, logs and precompiles and keep trigrams local to each frame', t => {
  const child = '5f5f5f5f61330061fffffa50'
  const identity = '5f5f5f5f600461fffffa50'
  const {run, path} = fixture(t, '0x5f54505f5f555f5f5d5f5c505f5f20505f5fa0' + child + identity + '00',
    [{address: '0x3300', code: '0x600160020100'}])
  assert.equal(run('--trace-profile', path), '')
  const profile = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(profile.call_count, 2)
  for (const field of ['sload', 'sstore', 'tload', 'tstore', 'log', 'keccak']) {
    assert.equal(profile[field + '_count'], 1, field)
  }
  assert.equal(profile.precompile_calls['0x04'], 1)
  const triples = new Map(profile.top_trigrams)
  assert.equal(triples.get('PUSH2,STATICCALL,POP'), 2)
  assert(!triples.has('STATICCALL,PUSH1,PUSH1'))
})

test('an exceptional scheduled block still reports the exact raw step count', t => {
  const {run} = fixture(t, '0x500100')
  const profile = JSON.parse(run('--trace-profile', '-'))
  assert.equal(profile.success, false)
  assert.equal(profile.total_evm_ops, 1)
  assert.equal(profile.gas_used, 121000)
  assert.deepEqual(profile.top_opcodes, [['POP', 1]])
})

test('a cold loop accounts for both lazy and compiled jump proofs', t => {
  const {run} = fixture(t, '0x60045b60019003806002575000')
  const p = JSON.parse(run('--mode', 'cold', '--trace-profile', '-'))
  assert.equal(p.success, true)
  assert.equal(p.jumpdest_proofs, 2)
  assert.equal(p.blocks_compiled, 1)
  assert(p.tier0_ops > 0 && p.tier1_ops > 0)
  assert(p.total_dispatches < p.total_evm_ops)
})
