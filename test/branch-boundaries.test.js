import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World } from '../src/world.js'
import { execute } from '../src/vm.js'
import { EMPTY } from '../src/bytes.js'

// Every data byte looks like JUMPDEST. The first actual destination is
// immediately after the unreachable PUSH, even for PUSH32.
for (const tier of ['adaptive', '0', '1']) {
  test('JUMPI gas and instruction boundaries through PUSH1..32, tier ' + tier, () => {
    for (let width = 1; width <= 32; width++) {
      const end = 7 + width
      for (let dest = 7; dest <= end; dest++) {
        for (const flag of [0, 1]) {
          const world = new World(14, tier)
          const target = world.account(1024n)
          target.exists = true
          target.code = Uint8Array.of(
            0x60, flag, 0x60, dest, 0x57, 0x00, 0x5f + width,
            ...Array(width).fill(0x5b), 0x5b, 0x00,
          )
          // Two PUSH1s and JUMPI cost 16. Only a taken branch pays JUMPDEST.
          const required = 16 + flag
          const valid = !flag || dest === end
          for (const gas of [required + 1, required - 1, required]) {
            const result = execute(world, target.addr, 0n, EMPTY, gas)
            const expected = valid && gas >= required
            const label = 'width=' + width + ' dest=' + dest + ' flag=' + flag + ' gas=' + gas
            assert.equal(result.ok, expected, label)
            assert.equal(result.gas, expected ? gas - required : 0, label)
            assert.equal(result.out.length, 0, label)
          }
        }
      }
    }
  })
}
