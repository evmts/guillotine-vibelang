import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World } from '../src/world.js'
import { execute } from '../src/vm.js'
import { validJump } from '../src/schedule.js'
import { big, decode, EMPTY } from '../src/bytes.js'
import { write,read,mul,shift,add } from '../src/word.js'

function run(code,tier,h=14,gas=1000000) {
  const w=new World(h,tier)
  const t=w.account(1024n)
  t.code=decode(code)
  t.exists=true
  const result=execute(w,t.addr,0n,EMPTY,gas)
  return {...result,w,t}
}
for(const tier of ['adaptive','0','1']) {
  test('tier '+tier+' preserves stack, memory and gas at block boundaries',()=>{
    const r=run('60026003015f525a60205260405ff3',tier)
    assert.equal(r.ok,true)
    assert.equal(big(r.out.slice(0,32)),5n)
    assert.equal(big(r.out.slice(32)),999981n)
    assert.equal(r.gas,999967)
    assert.equal(run('5f',tier,10).ok,false)
    assert.equal(run('60',tier,0).gas,999997)
    assert.equal(run('5f'.repeat(1024)+'600101',tier).ok,false)
    assert.equal(run('50'.repeat(65536),tier).ok,false)
    assert.equal(run('600456615b00',tier).ok,false)
    assert.equal(run('5f60ff5700',tier).ok,true)
    assert.equal(run('600160ff5700',tier).ok,false)
    assert.equal(run('5f600019f3',tier).ok,true)
    assert.equal(run('6001600019f3',tier).ok,false)
  })
  test('tier '+tier+' journals persistent and transient slots, refunds and logs',()=>{
    const code='60015f5560025f5d5f5fa05f5f'
    const r=run(code+'fd',tier)
    assert.equal(r.ok,false)
    assert(r.gas>0)
    assert.equal(r.w.logs.length,0)
    assert.equal(r.t.storage.size,0)
    assert.equal(r.w.slots.transient(r.t,0n),0n)
    assert.equal(r.w.slots.isWarm(r.w.slots.slot(r.t,0n)),false)
    const done=run(code+'f3',tier)
    assert.equal(done.ok,true)
    assert.equal(done.w.logs.length,1)
    assert.equal(done.t.storage.get(0n),1n)
    assert.equal(done.w.slots.transient(done.t,0n),2n)
  })
}
test('lazy JUMPDEST proof agrees with forward decoding across nested PUSH bytes',()=>{
  let x=317
  for(let i=0;i<100;i++) {
    const code=Uint8Array.from({length:512},()=> {
      x=(Math.imul(1664525,x)+1013904223)>>>0
      return x&1?91:95+(x>>>27)
    })
    const legal=new Set()
    for(let p=0;p<code.length;p++) {
      if(code[p]===91) legal.add(p)
      else if(code[p]>=96&&code[p]<=127) p+=code[p]-95
    }
    for(let p=0;p<code.length;p++) assert.equal(validJump(code,p),legal.has(p))
  }
})
test('limbs match modular arithmetic on signed and unsigned boundaries',()=>{
  const s=new Uint32Array(16),u=x=>BigInt.asUintN(256,x)
  let x=1n
  for(let i=0;i<1024;i++) {
    const y=u(x*0x123456789abcdef12345n+0xffffffffn)
    for(const op of [1,2,3,27,28,29]) {
      write(s,0,x)
      write(s,8,y)
      const n=BigInt(i%300)
      if(op===2) mul(s,8,0)
      else if(op<4) add(s,8,0,op===3)
      else shift(s,0,Number(n),op)
      const want=op===1?x+y:op===2?x*y:op===3?y-x:op===27?x<<n:op===28?x>>n:BigInt.asIntN(256,x)>>n
      assert.equal(read(s,0),u(want))
    }
    x=y
  }
})
test('GAS and settlement preserve a 63-bit balance across child calls',()=>{
  const limit=0x7effffffffffffffn
  for(const tier of ['0','1','adaptive']) {
    const r=run('5f5f5f5f6108005afa505a5f5260205ff3',tier,13,limit)
    assert.equal(r.ok,true)
    assert.equal(big(r.out),limit-2617n)
    assert.equal(r.gas,limit-2630n)
  }
})

test('scheduled guards and signed loads agree with the raw interpreter',()=>{
  const cases=[
    '60026001818110600c575f005b600160005260206000f3',
    '60026001808014600c575f005b600160005260206000f3',
    '6002600181811160ff5700',
    '6002600181811460ff5700',
    '600260018191025f5260205ff3',
    '600260018091015f5260205ff3',
    '6005600290045f5260205ff3',
  ]
  for(const shift of ['00','3f','bf','c0','c1','e0','ff']) {
    cases.push('7f80'+'ef'.repeat(31)+'5f525f5160'+shift+'1d5f5260205ff3')
  }
  for(const code of cases) {
    const raw=run(code,'0'),scheduled=run(code,'1')
    for(const key of ['gas','ok','out']) assert.deepEqual(scheduled[key],raw[key],code)
  }
})
test('fork and fusion policy changes invalidate a warm schedule',()=>{
  const code=decode('5f60010100'),cache=new Map()
  for(const [fork,fusion,ok] of [[14,true,true],[10,true,false],[14,false,true]]) {
    const w=new World(fork,'1',cache)
    w.fusion=fusion
    w.account(1024n).code=code
    assert.equal(execute(w,1024n,0n,EMPTY,5000).ok,ok)
    assert.equal(cache.get(code).fuse,fusion)
  }
})
