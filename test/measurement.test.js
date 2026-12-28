import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { measurement } from '../scripts/measurement.js'

for (const engine of ['guillotine', 'guillotine-vibelang']) {
  test(engine + ' must report an execution outcome before contributing a time', () => {
    const row = {engine, workload: 'counter', mode: 'cold', status: 'ok', samples: 3, sample_count: 3,
      median_ns: 12, success: false, gas_used: 21000, output_hex: '0x'}
    const read = fields => measurement({...row, ...fields}, engine, 'cold', 'counter', 3)
    assert.deepEqual(read({}), row)
    for (const fields of [
      {success: undefined}, {success: 0}, {gas_used: -1}, {gas_used: 0.5}, {gas_used: undefined},
      {output_hex: undefined}, {output_hex: '0xab1'}, {median_ns: true}, {median_ns: Infinity},
    ]) assert.throws(() => read(fields))
  })
}
