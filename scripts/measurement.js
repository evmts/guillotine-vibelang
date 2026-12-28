import { strict as assert } from 'node:assert'

export function measurement(row, engine, mode, name, samples) {
  const zig = engine === 'guillotine'
  assert.equal(row.engine, engine)
  assert.equal(row.status, 'ok')
  assert.equal(row.mode, mode)
  assert.equal(row.workload, name)
  assert.equal(row.sample_count, samples)
  assert.equal(typeof row.success, 'boolean')
  assert(Number.isSafeInteger(row.gas_used) && row.gas_used >= 0)
  assert.match(row.output_hex, /^0x(?:[a-fA-F0-9]{2})*$/)
  assert(Number.isFinite(row.median_ns) && row.median_ns > 0)
  if (!zig) assert.equal(row.samples, samples)
  return row
}
