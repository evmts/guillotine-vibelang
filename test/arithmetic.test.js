import { test } from 'node:test'
import assert from 'node:assert/strict'
import { write, read } from '../src/word.js'
import { divide, modular, exponent } from '../src/arithmetic.js'

test('wide division, signed remainder and 512-bit modular reduction',()=>{
  const s=new Int32Array(24)
  const uint=x=>BigInt.asUintN(256,x)
  let seed=3n
  function random(i) {
    seed=uint(seed*0x46719ada414c5ac7n+0x3c79ac492ba7b653n)
    return seed>>BigInt(i%257)
  }
  for(let i=0;i<12000;i++) {
    const a=random(i*13),b=random(i*23),m=random(i*7)
    write(s,16,a)
    for(let op=4;op<=9;op++) {
      write(s,8,b)
      write(s,0,m)
      if(op<8) {
        const x=op&1?BigInt.asIntN(256,a):a,y=op&1?BigInt.asIntN(256,b):b
        divide(s,16,8,op)
        assert.equal(read(s,8),uint(!y?0n:op<6?x/y:x%y))
      } else {
        modular(s,16,8,0,op)
        assert.equal(read(s,0),m?(op===8?a+b:a*b)%m:0n)
      }
    }
    if(i<128) {
      write(s,8,BigInt(i))
      exponent(s,16,8,32-Math.clz32(i))
      assert.equal(read(s,8),uint(a**BigInt(i)))
    }
  }
})

test('signed division truncates toward zero, including one-limb divisors',()=>{
  const s=new Int32Array(16),uint=x=>BigInt.asUintN(256,x),min=-(1n<<255n)
  for(const [a,b] of [[-7n,2n],[7n,-2n],[-7n,-2n],[-(1n<<200n)-5n,3n],[min,0xffffffffn],[min,-1n]]) {
    for(const op of [5,7]) {
      write(s,0,uint(a))
      write(s,8,uint(b))
      divide(s,0,8,op)
      assert.equal(read(s,8),uint(op===5?a/b:a%b),a+' '+b+' op '+op)
    }
  }
})
