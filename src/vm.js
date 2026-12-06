import { divide, modular, exponent } from './arithmetic.js'
import { bytes, big, hash, EMPTY } from './bytes.js'
import { createAddress, concat } from './trie.js'
import { delegation } from './world.js'
import { precompile } from './pre.js'
import { read, write, small, index, load, store, add, mul, compare, shift } from './word.js'
import { cost, since, need, delta, validJump, compile, names } from './schedule.js'

const MASK=(1n<<160n)-1n, FAIL={ok:false,gas:0,out:EMPTY}
const EMPTY_HASH=hash(EMPTY)
const pool=[]
function empty(a) { return !a.nonce&&!a.balance&&!a.code.length }
function warm(w,a) {
  if(a.warm) return 100
  w.set(a,'warm',true)
  return 2600
}
function storage(w,i,v,op) {
  const t=w.slots,h=w.fork
  if(op===92) return t.transient[i]
  if(op===93) { w.set(t.transient,i,v); return 0 }
  const cold=h>=8&&!t.warm[i]
  if(cold) w.set(t.warm,i,true)
  const readGas=h>=8?100:h>=7?800:h>=2?200:50
  if(op===84) return cold?2100:readGas
  const old=t.current[i],original=t.original[i],reset=h>=8?2900:5000,refund=h>=9?4800:15000
  let gas=cold?2100:0
  if(h<7&&h!==5) {
    gas+=!old&&v?20000:5000
    if(old&&!v) w.refund+=refund
  } else if(old===v) gas+=readGas
  else if(old===original) {
    gas+=old?reset:20000
    if(old&&!v) w.refund+=refund
  } else {
    gas+=readGas
    if(original) w.refund+=!old?-refund:!v?refund:0
    if(original===v) w.refund+=(v?reset:20000)-readGas
  }
  w.set(t.current,i,v)
  return gas
}

// Drive suspended CALL/CREATE frames explicitly. The host's recursion limit
// must never decide whether an EVM call succeeds.
export function execute(w,to,value,data,gas,create=false) {
  const a=w.account(to)
  if(!create) {
    const target=delegation(w,a)
    if(target) target.warm=true
  }
  const frames=[invoke(w,a,a,w.origin,value,data,gas,create?240:241,0,false)]
  let result
  while(frames.length) {
    const action=frames[frames.length-1].next(result)
    if(action.done) { frames.pop(); result=action.value }
    else { frames.push(action.value); result=undefined }
  }
  w.slots.flush()
  return result
}
function* invoke(w,self,target,caller,value,data,gas,op,depth,ro) {
  if(gas<0) return FAIL
  const create=op===240||op===245,h=w.fork
  const from=value&&op!==244?w.account(caller):null
  if(depth>1024||from&&from.balance<value) return {ok:false,gas,out:EMPTY}
  const mark=w.undo.length,refund=w.refund,logs=w.logs.length
  if(create) {
    if(self.nonce||self.code.length) return FAIL
    for(const v of self.storage.values()) if(v) return FAIL
    w.set(self,'created',true)
    w.set(self,'nonce',h>=3?1n:0n)
  }
  if(op!==244&&op!==242) {
    if(value) {
      w.set(from,'balance',from.balance-value)
      w.set(self,'balance',self.balance+value)
    }
    if(create||self.exists||value||h<3) w.touch(self)
  }
  let r
  if(!create&&target.addr<=256n) {
    const id=Number(target.addr)
    const budget=typeof gas==='bigint'?Number(gas>9007199254740991n?9007199254740991n:gas):gas
    r=precompile(id,data,budget,h)
    if(r?.ok&&typeof gas==='bigint') r.gas=gas-BigInt(budget-r.gas)
    // @trace if(r) trace.pre[id]++
  }
  if(!r) {
    const code=create?data:(delegation(w,target)??target).code
    try {
      r=code.length?yield* run(w,self,caller,value,create?EMPTY:data,gas,code,depth,ro):{ok:true,gas,out:EMPTY}
    } catch(e) {
      if(e!==FAIL) throw e
      r=FAIL
    }
  }
  if(create&&r.ok) {
    const n=r.out.length
    if(h>=3&&n>24576||h>=9&&r.out[0]===239||h>=1&&r.gas<200*n) r=FAIL
    else if(r.gas>=200*n) {
      r.gas-=typeof r.gas==='bigint'?BigInt(200*n):200*n
      w.set(self,'code',r.out)
    }
  }
  if(!r.ok) {
    w.rollback(mark)
    w.refund=refund
    w.logs.length=logs
  }
  return r
}

function* run(w,self,caller,value,input,gas,code,depth,ro) {
  // @trace trace.enter(depth)
  const h=w.fork
  // Historical fixtures can forward almost 2^63 gas. Keep a safe Number
  // window for individual charges and reconcile the high part at observers.
  let reserve=0n
  function resetGas(n) {
    reserve=n>9007199254740991n?n-9007199254740991n:0n
    gas=Number(n-reserve)
  }
  if(typeof gas==='bigint') resetGas(gas)
  function balance() { return reserve?reserve+BigInt(gas):gas }
  function forward(request) {
    if(!reserve) {
      if(h<2&&request>gas) throw FAIL
      return Math.min(Number(request),h>=2?gas-Math.floor(gas/64):gas)
    }
    const available=balance()
    if(h<2&&request>available) throw FAIL
    const cap=h>=2?available-available/64n:available
    return request<cap?request:cap
  }
  function settle(r,give) {
    if(reserve) resetGas(balance()-give+BigInt(r.gas))
    else gas+=r.gas-give
  }
  const slab=pool[depth]??=( {stack:new Uint32Array(8192),mem:new Uint8Array(1024)} )
  const s=slab.stack
  let mem=slab.mem,memSize=0,memGas=0,ret=EMPTY
  function expand(p,n) {
    if(!n||p+n<=memSize) return
    const words=Math.ceil((p+n)/32),price=words*3+Math.floor(words*words/512)
    gas-=price-memGas
    if(gas<0||words>0x7ffffff) throw FAIL
    memGas=price
    const size=words*32
    if(size>mem.length) {
      const next=new Uint8Array(Math.max(size,mem.length*2))
      next.set(mem.subarray(0,memSize))
      mem=next
      if(size<=1048576) slab.mem=mem
    } else mem.fill(0,memSize,size)
    memSize=size
  }
  const fuse=w.fusion!==false
  let plan=w.cache.get(code)
  if(!plan||plan.h!==h||plan.fuse!==fuse) {
    plan={h,fuse,blocks:[],visits:[],proved:[]}
    w.cache.set(code,plan)
  }
  function jump(d) {
    if(!plan.proved[d]) {
      // @trace trace.proofs++
      if(!validJump(code,d)) throw FAIL
      plan.proved[d]=true
    }
    return d
  }
  let pc=0,sp=0,ip=0,block=null,entry=true
  while(pc<code.length) {
    let op=code[pc],p=pc,f=0,operand=0
    if(entry&&w.tier!=='0') {
      block=plan.blocks[pc]
      if(!block&&(w.tier==='1'||(plan.visits[pc]=(plan.visits[pc]||0)+1)>=3)) {
        // @trace const t0=performance.now()
        block=plan.blocks[pc]=compile(code,pc,h,fuse)
        // @trace trace.compileNs+=Math.round((performance.now()-t0)*1e6)
        // @trace trace.compiled(names[block[block.length-1]])
        // @trace trace.promotions++
      }
      if(block) {
        if(sp<block[0]||sp+block[1]>1024||(gas-=block[2])<0) return FAIL
        ip=3
      }
    }
    if(block) {
      op=block[ip]
      operand=block[ip+1]
      pc=block[ip+2]
      f=block[ip+3]
      ip+=4
      entry=ip===block.length
      // @trace trace.dispatch(1,names[f])
    } else {
      // @trace trace.step(pc,op,gas,h<since[op]?0:cost[op],depth,s,sp,memSize,w.refund)
      // @trace trace.dispatch(0)
      if(h<since[op]||sp<need[op]||sp+delta[op]>1024||(gas-=cost[op])<0) return FAIL
      pc+=op>=96&&op<=127?op-94:1
      entry=op===86||op===87||op===90||op===85||op>=240||code[pc]===91
    }
    if(entry) block=null
    let a=(sp-1)*8,b=a-8
    if(f) {
      if(f===10||f===11) {
        if(f===10||index(s,a)) {
          if(operand<0) return FAIL
          pc=operand
        }
        if(f===11) sp--
        continue
      }
      if(f>=24) {
        const left=a-8*(op-128),dup=code[p+1]
        const right=dup===128?left:a-8*(dup-129)
        if(compare(s,right,left,code[p+2])) {
          if(operand<0) return FAIL
          pc=operand
        }
        continue
      }
      if(f===12) { s.copyWithin(b,a,a+8); sp--; continue }
      if(f===21) { s[a+5]=s[a+6]=s[a+7]=0; continue }
      if(f===22) { sp-=pc-p; continue }
      if(f===13) { add(s,a-8*(op-128),a); op=81 }
      else if(f===14||f===15) {
        s.copyWithin(a+8,a,a+8)
        s.copyWithin(a,b,b+8)
        s.copyWithin(b,a+8,a+16)
        if(f===14) mul(s,a+8,a)
        else add(s,a+8,a)
        continue
      } else if(f===16) {
        const pos=index(s,a)
        expand(pos,32)
        if(operand>=192) {
          load(s,a,mem,pos,8)
          s.fill(s[a+1]>>31,a+2,a+8)
          shift(s,a,operand-192,29)
        } else {
          load(s,a,mem,pos)
          shift(s,a,operand,29)
        }
        continue
      } else if(f>=17&&f<=20) {
        const take=f===17?!index(s,a):compare(s,a,b,op)
        sp-=f===17?1:2
        if(take) {
          if(operand<0) return FAIL
          pc=operand
        }
        continue
      } else {
        load(s,a+8,code,p+1,op-95)
        if(f===23) {
          divide(s,a,a+8,4)
          s.copyWithin(a,a+8,a+16)
          continue
        }
        op=code[pc-1]
        sp++
        b=a
        a+=8
      }
    }
    if(op>=95&&op<=127) {
      load(s,sp++*8,code,p+1,op-95)
      continue
    }
    if(op>=128&&op<=143) {
      const src=a-8*(op-128)
      s.copyWithin(a+8,src,src+8)
      sp++
      continue
    }
    if(op>=144&&op<=159) {
      const src=a-8*(op-143)
      for(let j=0;j<8;j++) {
        const t=s[a+j]
        s[a+j]=s[src+j]
        s[src+j]=t
      }
      continue
    }
    sp+=delta[op]
    switch(op) {
      case 0: return {ok:true,gas:balance(),out:EMPTY}
      case 1: add(s,a,b); break
      case 2: mul(s,a,b); break
      case 3: add(s,a,b,true); break
      case 4:case 5:case 6:case 7: divide(s,a,b,op); break
      case 8:case 9: modular(s,a,b,b-8,op); break
      case 10: {
        let j=7
        while(j&&!s[b+j]) j--
        const bits=(j+1)*32-Math.clz32(s[b+j])
        gas-=(h>=3?50:10)*Math.ceil(bits/8)
        if(gas<0) return FAIL
        exponent(s,a,b,bits)
        break
      }
      case 11: {
        const n=index(s,a)
        if(n<31) {
          const k=b+(n>>2),shift=24-8*(n&3)
          s[k]=(s[k]<<shift)>>shift
          for(let j=k+1;j<b+8;j++) s[j]=s[k]>>31
        }
        break
      }
      case 16:case 17:case 18:case 19:case 20: small(s,b,+compare(s,a,b,op)); break
      case 21: small(s,a,+!index(s,a)); break
      case 22: for(let j=0;j<8;j++) s[b+j]&=s[a+j]; break
      case 23: for(let j=0;j<8;j++) s[b+j]|=s[a+j]; break
      case 24: for(let j=0;j<8;j++) s[b+j]^=s[a+j]; break
      case 25: for(let j=0;j<8;j++) s[a+j]=~s[a+j]; break
      case 26: {
        const n=index(s,a)
        small(s,b,n>=32?0:(s[b+7-(n>>2)]>>>((3-(n&3))*8))&255)
        break
      }
      case 27:case 28:case 29: shift(s,b,index(s,a),op); break
      case 30: {
        let j=7
        while(j&&!s[a+j]) j--
        small(s,a,(7-j)*32+Math.clz32(s[a+j]))
        break
      }
      case 32: {
        const pos=index(s,a),n=index(s,b)
        expand(pos,n)
        gas-=6*Math.ceil(n/32)
        if(gas<0) return FAIL
        load(s,b,n?hash(mem.subarray(pos,pos+n)):EMPTY_HASH,0)
        break
      }
      case 48: write(s,a+8,self.addr); break
      case 50: write(s,a+8,w.origin); break
      case 51: write(s,a+8,caller); break
      case 52: write(s,a+8,value); break
      case 53: load(s,a,input,index(s,a)); break
      case 54: small(s,a+8,input.length); break
      case 56: small(s,a+8,code.length); break
      case 58: write(s,a+8,w.price); break
      case 61: small(s,a+8,ret.length); break
      case 49:case 59:case 63: {
        const t=w.account(read(s,a)&MASK)
        gas-=h>=8?warm(w,t):op===59?(h>=2?700:20):h>=7?700:h>=2?400:20
        if(op===49) write(s,a,t.balance)
        else if(op===59) small(s,a,t.code.length)
        else if(empty(t)) small(s,a,0)
        else load(s,a,t.code.length?hash(t.code):EMPTY_HASH,0)
        break
      }
      case 55:case 57:case 60:case 62:case 94: {
        let src=op===55?input:op===57?code:ret
        if(op===60) {
          const t=w.account(read(s,a)&MASK)
          gas-=h>=8?warm(w,t):h>=2?700:20
          src=t.code
          a-=8
        }
        const dst=index(s,a),pos=index(s,a-8),n=index(s,a-16)
        if(op===62&&pos+n>src.length) return FAIL
        expand(dst,n)
        gas-=3*Math.ceil(n/32)
        if(gas<0) return FAIL
        if(n&&op===94) {
          expand(pos,n)
          mem.copyWithin(dst,pos,pos+n)
        } else if(n) {
          const len=Math.min(n,Math.max(0,src.length-pos))
          if(len) mem.set(src.subarray(pos,pos+len),dst)
          if(len<n) mem.fill(0,dst+len,dst+n)
        }
        break
      }
      case 64: {
        const n=read(s,a)
        write(s,a,n<w.number&&w.number-n<=256n?w.blockHash(n):0n)
        break
      }
      case 65: write(s,a+8,w.coinbase); break
      case 66: write(s,a+8,w.time); break
      case 67: write(s,a+8,w.number); break
      case 68: write(s,a+8,w.random); break
      case 69: write(s,a+8,w.limit); break
      case 70: write(s,a+8,w.chain); break
      case 71: write(s,a+8,self.balance); break
      case 72: write(s,a+8,w.base); break
      case 73: write(s,a,w.hashes[index(s,a)]??0n); break
      case 74: write(s,a+8,w.blobbase); break
      case 80:case 91: break
      case 81:case 82:case 83: {
        const pos=index(s,a)
        expand(pos,op===83?1:32)
        if(op===81) load(s,a,mem,pos)
        else if(op===82) store(s,b,mem,pos)
        else mem[pos]=s[b]
        break
      }
      case 84:case 85:case 92:case 93: {
        const k=w.slots.find(self,read(s,a))
        if(op&1) {
          if(ro||op===85&&h>=7&&gas<=2300) return FAIL
          gas-=storage(w,k,read(s,b),op)
        } else if(op===84) {
          gas-=storage(w,k,0n,op)
          write(s,a,w.slots.current[k])
        } else write(s,a,storage(w,k,0n,op))
        break
      }
      case 86:case 87: if(op===86||index(s,b)) pc=jump(index(s,a)); break
      case 88: small(s,a+8,p); break
      case 89: small(s,a+8,memSize); break
      case 90: write(s,a+8,BigInt(balance())); break
      case 160:case 161:case 162:case 163:case 164: {
        if(ro) return FAIL
        const pos=index(s,a),n=index(s,b)
        expand(pos,n)
        gas-=375*(op-159)+8*n
        if(gas<0) return FAIL
        const topics=[]
        for(let j=0;j<op-160;j++) topics.push(bytes(read(s,b-8-j*8)))
        w.logs.push([bytes(self.addr,20),topics,n?mem.slice(pos,pos+n):EMPTY])
        break
      }
      case 240:case 245: {
        if(ro) return FAIL
        const v=read(s,a),pos=index(s,b),n=index(s,b-8)
        if(h>=11&&n>49152) return FAIL
        expand(pos,n)
        gas-=Math.ceil(n/32)*((h>=11?2:0)+(op===245?6:0))
        if(gas<0) return FAIL
        ret=EMPTY
        if(self.balance<v||depth>=1024||self.nonce>=0xffffffffffffffffn) {
          small(s,(sp-1)*8,0)
          break
        }
        const init=n?mem.subarray(pos,pos+n):EMPTY
        const addr=op===240?createAddress(self.addr,self.nonce):
          big(hash(concat([Uint8Array.of(255),bytes(self.addr,20),bytes(read(s,b-16)),hash(init)])))&MASK
        w.set(self,'nonce',self.nonce+1n)
        const t=w.account(addr)
        if(h>=8) warm(w,t)
        const give=forward(balance())
        const r=yield invoke(w,t,t,self.addr,v,init,give,op,depth+1,false)
        settle(r,give)
        if(!r.ok) ret=r.out
        write(s,(sp-1)*8,r.ok?addr:0n)
        break
      }
      case 241:case 242:case 244:case 250: {
        const request=read(s,a),t=w.account(read(s,b)&MASK)
        const v=op<=242?read(s,b-8):0n,k=b-(op<=242?16:8)
        if(ro&&op===241&&v) return FAIL
        const pos=index(s,k),n=index(s,k-8),dst=index(s,k-16),len=index(s,k-24)
        expand(pos,n)
        expand(dst,len)
        gas-=h>=8?warm(w,t):h>=2?700:40
        const delegated=delegation(w,t)
        if(delegated) gas-=warm(w,delegated)
        if(op===241&&(h>=3?v&&empty(t):!t.exists)) gas-=25000
        if(v) gas-=9000
        if(gas<0) return FAIL
        const give=forward(request)
        const r=yield invoke(w,op===242||op===244?self:t,t,op===244?caller:self.addr,
          op===244?value:v,n?mem.subarray(pos,pos+n):EMPTY,v?give+(reserve?2300n:2300):give,op,depth+1,ro||op===250)
        settle(r,give)
        ret=r.out
        if(len&&ret.length) mem.set(ret.subarray(0,len),dst)
        small(s,(sp-1)*8,+r.ok)
        break
      }
      case 243:case 253: {
        const pos=index(s,a),n=index(s,b)
        expand(pos,n)
        return {ok:op===243,gas:balance(),out:n?mem.slice(pos,pos+n):EMPTY}
      }
      case 255: {
        if(ro) return FAIL
        const t=w.account(read(s,a)&MASK)
        if(h>=8&&!t.warm) gas-=warm(w,t)
        if(h>=2) gas-=5000+((h>=3?empty(t)&&self.balance:!t.exists)?25000:0)
        if(gas<0) return FAIL
        if(self.balance||h<3||t.exists) w.touch(t)
        const v=self.balance
        w.set(self,'balance',0n)
        w.set(t,'balance',t.balance+v)
        if(h<12||self.created) {
          if(h<9&&!self.destroyed) w.refund+=24000
          w.set(self,'destroyed',true)
          w.set(self,'balance',0n)
        }
        return {ok:true,gas:balance(),out:EMPTY}
      }
      default: return FAIL
    }
    if(gas<0) return FAIL
  }
  return {ok:true,gas:balance(),out:EMPTY}
}
