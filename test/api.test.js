import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Effect from 'effect/Effect'
import { call, Chain, train } from '../dist/index.js'
import { big, bytes, decode, EMPTY } from '../src/bytes.js'

test('compiled Vibe service runs the interpreter and reports invalid calls',()=>{
  const request={to:bytes(1024n,20),from:bytes(1234n,20),code:decode('602a5f5260205ff3'),data:EMPTY,gas:50000}
  const run=gas=>Effect.provideService(call({...request,gas}),Chain,{fork:14,tier:'1'})
  const result=Effect.runSync(run(request.gas))
  assert.equal(result.ok,true)
  assert.equal(big(result.out),42n)
  assert.equal(Effect.runSync(Effect.flip(run(20000)))._tag,'InvalidCall')
})

test('compiled entry point exposes JIT training',()=>{
  assert.equal(typeof train,'function')
  assert.equal(train(0),undefined)
})

test('state service exposes frame output and journals value transfers',async()=>{
  const { State, World, executeMessage }=await import('../dist/index.js')
  for(const revert of [false,true]) {
    const w=new World(14)
    w.origin=1000n
    const sender=w.account(w.origin),target=w.account(2000n)
    sender.balance=123n
    target.code=decode('345f555f5f'+(revert?'fd':'f3'))
    const message={to:bytes(target.addr,20),value:3n,gas:50000,data:EMPTY}
    const result=Effect.runSync(Effect.provideService(executeMessage(message),State,w))
    assert.equal(result.ok,!revert)
    assert.equal(sender.balance,revert?123n:120n)
    assert.equal(target.balance,revert?0n:3n)
    assert.equal(target.storage.get(0n),revert?undefined:3n)
  }
})
