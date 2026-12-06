import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Effect from 'effect/Effect'
import { call, Chain } from '../dist/index.js'
import { big, bytes, decode, EMPTY } from '../src/bytes.js'

test('compiled Vibe service runs the interpreter and reports invalid calls',()=>{
  const request={to:bytes(1024n,20),from:bytes(1234n,20),code:decode('602a5f5260205ff3'),data:EMPTY,gas:50000}
  const run=gas=>Effect.provideService(call({...request,gas}),Chain,{fork:14,tier:'1'})
  const result=Effect.runSync(run(request.gas))
  assert.equal(result.ok,true)
  assert.equal(big(result.out),42n)
  assert.equal(Effect.runSync(Effect.flip(run(20000)))._tag,'InvalidCall')
})
