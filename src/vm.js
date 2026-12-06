import { divide, modular, exponent } from './arithmetic.js'
import { bytes, big, hash, EMPTY } from './bytes.js'
import { keccakWord, EMPTY_WORD } from './keccak.js'
import { createAddress, concat } from './trie.js'
import { delegation } from './world.js'
import { precompile } from './pre.js'
import {
  read, write, small, idx, isZero, eq, copy, load, loadz, addw, subw, mul, ult, slt, u32,
  shift, signextend, byte, clz,
} from './word.js'
import { cost, since, need, delta, validJump, compile, makePlan, slot, names } from './schedule.js'

const MASK=(1n<<160n)-1n, SAFE=9007199254740991n

// One reusable frame per call depth. Every field is assigned in the
// constructor so all frames share one hidden class. The interpreter loops
// keep gas, the stack pointer and the memory view in locals and write them
// back here only around slow operations, suspension and tier switches.
class Frame {
  constructor(depth) {
    this.depth=depth
    this.stack=new Int32Array(8192+64)
    this.mem=new Uint8Array(1024)
    this.dv=new DataView(this.mem.buffer)
    this.memSize=0
    this.memGas=0
    this.w=null
    this.self=null
    this.caller=0n
    this.value=0n
    this.input=EMPTY
    this.code=EMPTY
    this.plan=null
    this.mode=2
    this.ro=false
    this.create=false
    this.gas=0
    this.reserve=0n
    this.sp=0
    this.pc=0
    this.ret=EMPTY
    // Journal marks taken before this frame's first state change.
    this.mark=0
    this.smark=0
    this.refund=0
    this.logs=0
    // The pending child call while this frame is suspended.
    this.give=0
    this.outDst=0
    this.outLen=0
    this.callOp=0
    this.newAddr=0n
    // The result once the frame halts.
    this.ok=false
    this.left=0
    this.out=EMPTY
    // ADDRESS, CALLER and CALLVALUE as limbs, converted at most once.
    this.words=new Int32Array(24)
    this.wflags=0
  }
}
const FR=[]
// Drop the pooled frames, so JIT training reaches frame construction and
// first-time memory growth again.
export function resetFrames() { FR.length=0 }
// The result of the most recent finished call and the next call to begin.
const RES={ok:false,gas:0,out:EMPTY}
const P={self:null,target:null,caller:0n,value:0n,data:EMPTY,gas:0,op:0,ro:false}

function empty(a) { return !a.nonce&&!a.balance&&!a.code.length }
function warm(w,a) {
  if(a.warm) return 100
  w.set(a,'warm',true)
  return 2600
}
function fail(f) {
  f.ok=false
  f.left=0
  f.out=EMPTY
  return 1
}
function halt(f,ok,out) {
  f.ok=ok
  f.left=f.reserve?f.reserve+BigInt(f.gas):f.gas
  f.out=out
  return 1
}
// Historical fixtures can forward almost 2^63 gas. Keep a safe Number
// window for individual charges and reconcile the high part at observers.
function setGas(f,n) {
  if(typeof n==='bigint') {
    f.reserve=n>SAFE?n-SAFE:0n
    f.gas=Number(n-f.reserve)
  } else {
    f.reserve=0n
    f.gas=n
  }
}
function done(ok,gas,out) {
  RES.ok=ok
  RES.gas=gas
  RES.out=out
  return false
}
// Code deposit for creations and rollback for failures.
function conclude(w,self,create,ok,gas,out,mark,smark,refund,logs) {
  const h=w.fork
  if(create&&ok) {
    const n=out.length
    if(h>=3&&n>24576||h>=9&&out[0]===239||h>=1&&gas<200*n) {
      ok=false
      gas=0
      out=EMPTY
    } else if(gas>=200*n) {
      gas-=typeof gas==='bigint'?BigInt(200*n):200*n
      w.set(self,'code',out)
    }
  }
  if(!ok) {
    w.rollback(mark)
    w.slots.rollback(smark)
    w.refund=refund
    w.logs.length=logs
  }
  RES.ok=ok
  RES.gas=gas
  RES.out=out
}
// Start a message call or creation. True when a frame at this depth now
// needs to run. Otherwise the call already finished and RES holds its result.
function begin(w,self,target,caller,value,data,gas,op,depth,ro) {
  if(gas<0) return done(false,0,EMPTY)
  const create=op===240||op===245,h=w.fork
  const from=value&&op!==244?w.account(caller):null
  if(depth>1024||from&&from.balance<value) return done(false,gas,EMPTY)
  const mark=w.undo.length,smark=w.slots.logLen,refund=w.refund,logs=w.logs.length
  if(create) {
    if(self.nonce||self.code.length) return done(false,0,EMPTY)
    for(const v of self.storage.values()) if(v) return done(false,0,EMPTY)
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
  if(!create&&target.addr<=256n) {
    const id=Number(target.addr),wide=typeof gas==='bigint'
    const budget=wide?Number(gas>SAFE?SAFE:gas):gas
    const r=precompile(id,data,budget,h)
    if(r) {
      // @trace trace.pre[id]++
      conclude(w,self,false,r.ok,r.ok&&wide?gas-BigInt(budget-r.gas):r.gas,r.out,mark,smark,refund,logs)
      return false
    }
  }
  const code=create?data:(delegation(w,target)??target).code
  if(!code.length) {
    conclude(w,self,create,true,gas,EMPTY,mark,smark,refund,logs)
    return false
  }
  const f=FR[depth]??=new Frame(depth)
  f.w=w
  f.self=self
  f.caller=caller
  f.value=value
  f.input=create?EMPTY:data
  f.code=code
  f.ro=ro
  f.create=create
  f.mark=mark
  f.smark=smark
  f.refund=refund
  f.logs=logs
  setGas(f,gas)
  f.sp=0
  f.pc=0
  f.memSize=0
  f.memGas=0
  f.ret=EMPTY
  f.wflags=0
  f.mode=w.tier==='0'?0:w.tier==='1'?1:2
  if(f.mem.length>1048576) {
    f.mem=new Uint8Array(1024)
    f.dv=new DataView(f.mem.buffer)
  }
  // Init code runs once from a transient memory view, so its plan is not
  // retained. Deployed and pre-existing code is keyed by its byte array.
  const fuse=w.fusion!==false
  let plan=create?undefined:w.cache.get(code)
  if(!plan||plan.h!==h||plan.fuse!==fuse) {
    plan=makePlan(code,h,fuse)
    if(!create) w.cache.set(code,plan)
  }
  f.plan=plan
  // @trace trace.enter(depth)
  return true
}
// Deliver RES to the frame that issued the call.
function resume(p) {
  const s=p.stack,i=(p.sp-1)*8
  if(p.reserve) setGas(p,p.reserve+BigInt(p.gas)-BigInt(p.give)+BigInt(RES.gas))
  else p.gas+=RES.gas-p.give
  if(p.callOp===240||p.callOp===245) {
    if(RES.ok) write(s,i,p.newAddr)
    else {
      p.ret=RES.out
      small(s,i,0)
    }
  } else {
    const ret=p.ret=RES.out,len=p.outLen
    if(len&&ret.length) p.mem.set(len<ret.length?ret.subarray(0,len):ret,p.outDst)
    small(s,i,RES.ok?1:0)
  }
}

// Drive suspended CALL/CREATE frames explicitly. The host's recursion limit
// must never decide whether an EVM call succeeds.
export function execute(w,to,value,data,gas,create=false) {
  const a=w.account(to)
  if(!create) {
    const target=delegation(w,a)
    if(target) target.warm=true
  }
  let depth=0
  if(begin(w,a,a,w.origin,value,data,gas,create?240:241,0,false)) {
    for(;;) {
      const f=FR[depth]
      if(run(f)===2) {
        if(begin(w,P.self,P.target,P.caller,P.value,P.data,P.gas,P.op,depth+1,P.ro)) {
          depth++
          continue
        }
      } else {
        conclude(w,f.self,f.create,f.ok,f.left,f.out,f.mark,f.smark,f.refund,f.logs)
        if(depth===0) break
        depth--
      }
      resume(FR[depth])
    }
  }
  w.slots.flush(w)
  return {ok:RES.ok,gas:RES.gas,out:RES.out}
}

// Charge for and zero new memory. False when the frame cannot pay.
function expand(f,p,n) {
  if(n===0) return true
  const end=p+n
  if(end<=f.memSize) return true
  if(end>0x7fffffe0) return false
  // 1/512 is exact, and scaling first keeps the product a double: an
  // int32 multiply would overflow beyond 1.4 MB and force a JIT bailout.
  const words=(end+31)>>>5,price=words*3+Math.floor(words*(words*0.001953125))
  f.gas-=price-f.memGas
  if(f.gas<0) return false
  f.memGas=price
  const size=words*32
  let mem=f.mem
  if(size>mem.length) {
    const next=new Uint8Array(Math.max(size,mem.length*2))
    next.set(mem.subarray(0,f.memSize))
    f.mem=next
    f.dv=new DataView(next.buffer)
  } else mem.fill(0,f.memSize,size)
  f.memSize=size
  return true
}
function jumpOk(plan,d) {
  const e=slot(plan,d),E=plan.E
  if(E[e+2]!==0) return E[e+2]===1
  // @trace trace.proofs++
  const ok=validJump(plan.code,d)
  E[e+2]=ok?1:2
  return ok
}
function build(plan,pc) {
  // @trace const t0=performance.now()
  const ip=compile(plan,pc)
  // @trace trace.compileNs+=Math.round((performance.now()-t0)*1e6)
  // @trace trace.compiled(plan.last)
  // @trace trace.promotions++
  return ip
}
function mload(s,i,dv,p) {
  s[i]=dv.getInt32(p+28); s[i+1]=dv.getInt32(p+24); s[i+2]=dv.getInt32(p+20); s[i+3]=dv.getInt32(p+16)
  s[i+4]=dv.getInt32(p+12); s[i+5]=dv.getInt32(p+8); s[i+6]=dv.getInt32(p+4); s[i+7]=dv.getInt32(p)
}
function mstore(s,i,dv,p) {
  dv.setInt32(p+28,s[i]); dv.setInt32(p+24,s[i+1]); dv.setInt32(p+20,s[i+2]); dv.setInt32(p+16,s[i+3])
  dv.setInt32(p+12,s[i+4]); dv.setInt32(p+8,s[i+5]); dv.setInt32(p+4,s[i+6]); dv.setInt32(p,s[i+7])
}
function wordBytes(s,i) {
  const b=new Uint8Array(32)
  for(let j=0;j<8;j++) {
    const x=s[i+j],k=28-j*4
    b[k]=x>>>24
    b[k+1]=x>>>16
    b[k+2]=x>>>8
    b[k+3]=x
  }
  return b
}
// Push a frame constant from its cached limbs.
function cached(f,slot,bit,n) {
  const ws=f.words
  if(!(f.wflags&bit)) {
    write(ws,slot,n)
    f.wflags|=bit
  }
  copy(ws,slot,f.stack,f.sp*8-8)
}
// Gas to pass to a child for the request word at s[a].
function forward(f,s,a) {
  const h=f.w.fork
  if(!f.reserve) {
    const gas=f.gas
    const request=(s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7])!==0?Infinity:(s[a]>>>0)+(s[a+1]>>>0)*4294967296
    if(h<2&&request>gas) return -1
    return Math.min(request,h>=2?gas-Math.floor(gas/64):gas)
  }
  const request=read(s,a),available=f.reserve+BigInt(f.gas)
  if(h<2&&request>available) return -1
  const cap=h>=2?available-available/64n:available
  return request<cap?request:cap
}
function forwardAll(f) {
  const h=f.w.fork
  if(!f.reserve) return h>=2?f.gas-Math.floor(f.gas/64):f.gas
  const available=f.reserve+BigInt(f.gas)
  return h>=2?available-available/64n:available
}

// Every operation except PUSH, DUP, SWAP, POP, JUMP, JUMPI, PC and JUMPDEST.
// The static gas is already charged and f.sp is the height before the
// operation. Returns 0 to continue, 1 when the frame halted and 2 when P
// holds a child call to run before this frame resumes.
function slow(f,op) {
  const w=f.w,h=w.fork,s=f.stack,sp=f.sp,a=(sp-1)*8,b=a-8
  f.sp=sp+delta[op]
  switch(op) {
    case 0: return halt(f,true,EMPTY)
    case 1: addw(s,a,b); return 0
    case 2: mul(s,a,b); return 0
    case 3: subw(s,a,b); return 0
    case 4:case 5:case 6:case 7: divide(s,a,b,op); return 0
    case 8:case 9: modular(s,a,b,b-8,op); return 0
    case 10: {
      let j=7
      while(j&&!s[b+j]) j--
      const bits=(j+1)*32-Math.clz32(s[b+j])
      f.gas-=(h>=3?50:10)*Math.ceil(bits/8)
      if(f.gas<0) return fail(f)
      exponent(s,a,b,bits)
      return 0
    }
    case 11: signextend(s,a,b); return 0
    case 16: small(s,b,ult(s,a,b)?1:0); return 0
    case 17: small(s,b,ult(s,b,a)?1:0); return 0
    case 18: small(s,b,slt(s,a,b)?1:0); return 0
    case 19: small(s,b,slt(s,b,a)?1:0); return 0
    case 20: small(s,b,eq(s,a,s,b)?1:0); return 0
    case 21: small(s,a,isZero(s,a)?1:0); return 0
    case 22: for(let j=0;j<8;j++) s[b+j]&=s[a+j]; return 0
    case 23: for(let j=0;j<8;j++) s[b+j]|=s[a+j]; return 0
    case 24: for(let j=0;j<8;j++) s[b+j]^=s[a+j]; return 0
    case 25: for(let j=0;j<8;j++) s[a+j]=~s[a+j]; return 0
    case 26: byte(s,a,b); return 0
    case 27:case 28:case 29: shift(s,b,idx(s,a),op); return 0
    case 30: clz(s,a); return 0
    case 32: {
      const pos=idx(s,a),n=idx(s,b)
      if(!expand(f,pos,n)) return fail(f)
      f.gas-=6*Math.ceil(n/32)
      if(f.gas<0) return fail(f)
      if(n) keccakWord(s,b,f.mem,pos,n)
      else copy(EMPTY_WORD,0,s,b)
      return 0
    }
    case 48: cached(f,0,1,f.self.addr); return 0
    case 50: write(s,a+8,w.origin); return 0
    case 51: cached(f,8,2,f.caller); return 0
    case 52: cached(f,16,4,f.value); return 0
    case 53: loadz(s,a,f.input,idx(s,a),f.input.length); return 0
    case 54: small(s,a+8,f.input.length); return 0
    case 56: small(s,a+8,f.code.length); return 0
    case 58: write(s,a+8,w.price); return 0
    case 61: small(s,a+8,f.ret.length); return 0
    case 49:case 59:case 63: {
      const t=w.at(s,a)
      f.gas-=h>=8?warm(w,t):op===59?(h>=2?700:20):h>=7?700:h>=2?400:20
      if(f.gas<0) return fail(f)
      if(op===49) write(s,a,t.balance)
      else if(op===59) small(s,a,t.code.length)
      else if(empty(t)) small(s,a,0)
      else if(t.code.length) keccakWord(s,a,t.code,0,t.code.length)
      else copy(EMPTY_WORD,0,s,a)
      return 0
    }
    case 55:case 57:case 60:case 62:case 94: {
      let src=op===55?f.input:op===57?f.code:f.ret,k=a
      if(op===60) {
        const t=w.at(s,a)
        f.gas-=h>=8?warm(w,t):h>=2?700:20
        src=t.code
        k=a-8
      }
      const dst=idx(s,k),pos=idx(s,k-8),n=idx(s,k-16)
      if(op===62&&pos+n>src.length) return fail(f)
      if(!expand(f,dst,n)) return fail(f)
      f.gas-=3*Math.ceil(n/32)
      if(f.gas<0) return fail(f)
      if(n&&op===94) {
        if(!expand(f,pos,n)) return fail(f)
        f.mem.copyWithin(dst,pos,pos+n)
      } else if(n) {
        const mem=f.mem,len=Math.min(n,Math.max(0,src.length-pos))
        if(len) mem.set(src.subarray(pos,pos+len),dst)
        if(len<n) mem.fill(0,dst+len,dst+n)
      }
      return 0
    }
    case 64: {
      const n=read(s,a)
      write(s,a,n<w.number&&w.number-n<=256n?w.blockHash(n):0n)
      return 0
    }
    case 65: write(s,a+8,w.coinbase); return 0
    case 66: write(s,a+8,w.time); return 0
    case 67: write(s,a+8,w.number); return 0
    case 68: write(s,a+8,w.random); return 0
    case 69: write(s,a+8,w.limit); return 0
    case 70: write(s,a+8,w.chain); return 0
    case 71: write(s,a+8,f.self.balance); return 0
    case 72: write(s,a+8,w.base); return 0
    case 73: write(s,a,w.hashes[idx(s,a)]??0n); return 0
    case 74: write(s,a+8,w.blobbase); return 0
    case 81: {
      const pos=idx(s,a)
      if(!expand(f,pos,32)) return fail(f)
      mload(s,a,f.dv,pos)
      return 0
    }
    case 82: {
      const pos=idx(s,a)
      if(!expand(f,pos,32)) return fail(f)
      mstore(s,b,f.dv,pos)
      return 0
    }
    case 83: {
      const pos=idx(s,a)
      if(!expand(f,pos,1)) return fail(f)
      f.mem[pos]=s[b]
      return 0
    }
    case 84: {
      const t=w.slots,e=t.find(f.self,s,a)
      f.gas-=t.sload(w,e,f.self)
      if(f.gas<0) return fail(f)
      copy(t.cur,e*8,s,a)
      return 0
    }
    case 85: {
      if(f.ro||h>=7&&f.gas<=2300) return fail(f)
      const t=w.slots,e=t.find(f.self,s,a)
      f.gas-=t.sstore(w,e,f.self,s,b)
      return f.gas<0?fail(f):0
    }
    case 92: {
      const t=w.slots,e=t.find(f.self,s,a)
      copy(t.tra,e*8,s,a)
      return 0
    }
    case 93: {
      if(f.ro) return fail(f)
      const t=w.slots
      t.tstore(t.find(f.self,s,a),s,b)
      return 0
    }
    case 89: small(s,a+8,f.memSize); return 0
    case 90: {
      if(f.reserve) write(s,a+8,f.reserve+BigInt(f.gas))
      else {
        const g=f.gas,high=Math.floor(g/4294967296)
        small(s,a+8,u32(g-high*4294967296))
        s[a+9]=high
      }
      return 0
    }
    case 160:case 161:case 162:case 163:case 164: {
      if(f.ro) return fail(f)
      const pos=idx(s,a),n=idx(s,b)
      if(!expand(f,pos,n)) return fail(f)
      f.gas-=375*(op-159)+8*n
      if(f.gas<0) return fail(f)
      const topics=[]
      for(let j=0;j<op-160;j++) topics.push(wordBytes(s,b-8-j*8))
      w.logs.push([bytes(f.self.addr,20),topics,n?f.mem.slice(pos,pos+n):EMPTY])
      return 0
    }
    case 240:case 245: {
      if(f.ro) return fail(f)
      const pos=idx(s,b),n=idx(s,b-8)
      if(h>=11&&n>49152) return fail(f)
      if(!expand(f,pos,n)) return fail(f)
      f.gas-=Math.ceil(n/32)*((h>=11?2:0)+(op===245?6:0))
      if(f.gas<0) return fail(f)
      f.ret=EMPTY
      const self=f.self,v=read(s,a)
      if(self.balance<v||f.depth>=1024||self.nonce>=0xffffffffffffffffn) {
        small(s,(f.sp-1)*8,0)
        return 0
      }
      const init=n?f.mem.subarray(pos,pos+n):EMPTY
      const addr=op===240?createAddress(self.addr,self.nonce):
        big(hash(concat([Uint8Array.of(255),bytes(self.addr,20),wordBytes(s,b-16),hash(init)])))&MASK
      w.set(self,'nonce',self.nonce+1n)
      const t=w.account(addr)
      if(h>=8) warm(w,t)
      const give=forwardAll(f)
      P.self=P.target=t
      P.caller=self.addr
      P.value=v
      P.data=init
      P.gas=give
      P.op=op
      P.ro=false
      f.give=give
      f.callOp=op
      f.newAddr=addr
      return 2
    }
    case 241:case 242:case 244:case 250: {
      const t=w.at(s,b),valued=op<=242,k=b-(valued?16:8)
      const send=valued&&!isZero(s,b-8)
      if(f.ro&&op===241&&send) return fail(f)
      const pos=idx(s,k),n=idx(s,k-8),dst=idx(s,k-16),len=idx(s,k-24)
      if(!expand(f,pos,n)||!expand(f,dst,len)) return fail(f)
      f.gas-=h>=8?warm(w,t):h>=2?700:40
      const delegated=delegation(w,t)
      if(delegated) f.gas-=warm(w,delegated)
      if(op===241&&(h>=3?send&&empty(t):!t.exists)) f.gas-=25000
      if(send) f.gas-=9000
      if(f.gas<0) return fail(f)
      const give=forward(f,s,a)
      if(give<0) return fail(f)
      P.self=op===242||op===244?f.self:t
      P.target=t
      P.caller=op===244?f.caller:f.self.addr
      P.value=op===244?f.value:send?read(s,b-8):0n
      P.data=n?f.mem.subarray(pos,pos+n):EMPTY
      P.gas=send?give+(f.reserve?2300n:2300):give
      P.op=op
      P.ro=f.ro||op===250
      f.give=give
      f.outDst=dst
      f.outLen=len
      f.callOp=op
      return 2
    }
    case 243:case 253: {
      const pos=idx(s,a),n=idx(s,b)
      if(!expand(f,pos,n)) return fail(f)
      return halt(f,op===243,n?f.mem.slice(pos,pos+n):EMPTY)
    }
    case 255: {
      if(f.ro) return fail(f)
      const self=f.self,t=w.at(s,a)
      if(h>=8&&!t.warm) f.gas-=warm(w,t)
      if(h>=2) f.gas-=5000+((h>=3?empty(t)&&self.balance:!t.exists)?25000:0)
      if(f.gas<0) return fail(f)
      if(self.balance||h<3||t.exists) w.touch(t)
      const v=self.balance
      w.set(self,'balance',0n)
      w.set(t,'balance',t.balance+v)
      if(h<12||self.created) {
        if(h<9&&!self.destroyed) w.refund+=24000
        w.set(self,'destroyed',true)
        w.set(self,'balance',0n)
      }
      return halt(f,true,EMPTY)
    }
    default: return fail(f)
  }
}

// Choose a tier at each block entry. Adaptive execution compiles a block on
// its third entry. Returns 1 when the frame halted and 2 when it suspended.
function run(f) {
  const mode=f.mode
  if(mode===0) return run0(f)
  const plan=f.plan,n=f.code.length
  for(;;) {
    const pc=f.pc
    if(pc>=n) return halt(f,true,EMPTY)
    const e=slot(plan,pc)
    let ip=plan.E[e+1]
    if(ip<=0) {
      if(mode===1||ip<=-2) ip=build(plan,pc)
      else {
        plan.E[e+1]=ip-1
        ip=0
      }
    }
    const st=ip>0?run1(f,ip):run0(f)
    if(st!==0) return st
  }
}

// Tier 0 executes raw bytecode with per-instruction gas and stack checks and
// local JUMPDEST proofs. In adaptive mode it returns 0 at a block entry that
// Tier 1 already compiled or is due to compile.
function run0(f) {
  const w=f.w,h=w.fork,code=f.code,n=code.length,s=f.stack,plan=f.plan
  const adaptive=f.mode===2
  let pc=f.pc,sp=f.sp,gas=f.gas
  for(;;) {
    if(pc>=n) {
      f.gas=gas
      return halt(f,true,EMPTY)
    }
    const op=code[pc]
    // @trace trace.step(pc,op,gas,h<since[op]?0:cost[op],f.depth,s,sp,f.memSize,w.refund)
    // @trace trace.dispatch(0)
    if(h<since[op]||sp<need[op]||sp+delta[op]>1024||(gas-=cost[op])<0) return fail(f)
    const a=(sp-1)*8,b=a-8
    let edge=false
    switch(op) {
      case 1: addw(s,a,b); sp--; pc++; break
      case 2: mul(s,a,b); sp--; pc++; break
      case 3: subw(s,a,b); sp--; pc++; break
      case 16: small(s,b,ult(s,a,b)?1:0); sp--; pc++; break
      case 17: small(s,b,ult(s,b,a)?1:0); sp--; pc++; break
      case 20: small(s,b,eq(s,a,s,b)?1:0); sp--; pc++; break
      case 21: small(s,a,isZero(s,a)?1:0); pc++; break
      case 80: sp--; pc++; break
      case 86: {
        const d=idx(s,a)
        if(d>=n||!jumpOk(plan,d)) return fail(f)
        pc=d
        sp--
        edge=true
        break
      }
      case 87: {
        sp-=2
        if(isZero(s,b)) pc++
        else {
          const d=idx(s,a)
          if(d>=n||!jumpOk(plan,d)) return fail(f)
          pc=d
        }
        edge=true
        break
      }
      case 88: small(s,a+8,pc); sp++; pc++; break
      case 91: pc++; break
      default:
        if(op>=95&&op<=127) {
          load(s,sp*8,code,pc+1,op-95)
          sp++
          pc+=op-94
        } else if(op>=128&&op<=143) {
          copy(s,a-8*(op-128),s,a+8)
          sp++
          pc++
        } else if(op>=144&&op<=159) {
          const src=a-8*(op-143)
          for(let j=0;j<8;j++) {
            const t=s[a+j]
            s[a+j]=s[src+j]
            s[src+j]=t
          }
          pc++
        } else {
          f.pc=++pc
          f.sp=sp
          f.gas=gas
          const st=slow(f,op)
          if(st!==0) return st
          sp=f.sp
          gas=f.gas
          edge=op===85||op===90||op>=240
        }
    }
    if(adaptive&&(edge||code[pc]===91)) {
      const e=slot(plan,pc),E=plan.E,v=E[e+1]
      if(v>0||v<=-2) {
        f.pc=pc
        f.sp=sp
        f.gas=gas
        return 0
      }
      E[e+1]=v-1
    }
  }
}

// Tier 1 dispatches a dense int32 schedule. Each block header settles the
// static gas and the stack bounds of the whole block once. sp counts limbs.
function run1(f,ip) {
  // Function-scoped var, not var or const: JavaScriptCore emits a TDZ check
  // at each use of a lexical binding inside the switch, and those bytes
  // count toward the 20,000-byte limit above which FTL never compiles this.
  var s=f.stack,plan=f.plan,T=plan.T,E=plan.E,mask=plan.mask,K=plan.K,n=f.code.length
  var sp=f.sp<<3,gas=f.gas,dv=f.dv,memSize=f.memSize,pc=0,dynamic=false
  for(;;) {
    if(sp<T[ip]||sp>T[ip+1]||(gas-=T[ip+2])<0) return fail(f)
    ip+=4
    body: for(;;) {
      // @trace trace.dispatch(1,T[ip]>=259?names[T[ip]-256]:'')
      switch(T[ip]) {
        case 1: { // ADD
          var a=sp-8,b=sp-16
          var x=s[a],y=s[b],r=(x|0)+(y|0)|0,c=((x&y)|((x|y)&~r))>>>31
          s[b]=r
          x=s[a+1]; y=s[b+1]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+1]=r
          x=s[a+2]; y=s[b+2]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+2]=r
          x=s[a+3]; y=s[b+3]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+3]=r
          x=s[a+4]; y=s[b+4]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+4]=r
          x=s[a+5]; y=s[b+5]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+5]=r
          x=s[a+6]; y=s[b+6]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+6]=r
          s[b+7]=((s[a+7]|0)+(s[b+7]|0)|0)+c|0
          sp=a
          break
        }
        case 2: mul(s,sp-8,sp-16); sp-=8; break
        case 3: { // SUB
          var a=sp-8,b=sp-16
          var x=s[a],y=s[b],r=(x|0)-(y|0)|0,c=((~x&y)|((~x|y)&r))>>>31
          s[b]=r
          x=s[a+1]; y=s[b+1]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+1]=r
          x=s[a+2]; y=s[b+2]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+2]=r
          x=s[a+3]; y=s[b+3]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+3]=r
          x=s[a+4]; y=s[b+4]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+4]=r
          x=s[a+5]; y=s[b+5]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+5]=r
          x=s[a+6]; y=s[b+6]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+6]=r
          s[b+7]=((s[a+7]|0)-(s[b+7]|0)|0)-c|0
          sp=a
          break
        }
        case 4:case 5:case 6:case 7: divide(s,sp-8,sp-16,T[ip]); sp-=8; break
        case 8:case 9: modular(s,sp-8,sp-16,sp-24,T[ip]); sp-=16; break
        case 11: signextend(s,sp-8,sp-16); sp-=8; break
        case 16: { // LT
          var a=sp-8,b=sp-16
          var j=7
          while(j>0&&s[a+j]===s[b+j]) j--
          s[b]=(s[a+j]^-2147483648)<(s[b+j]^-2147483648)?1:0
          s[b+1]=s[b+2]=s[b+3]=s[b+4]=s[b+5]=s[b+6]=s[b+7]=0
          sp=a
          break
        }
        case 17: { // GT
          var a=sp-8,b=sp-16
          var j=7
          while(j>0&&s[a+j]===s[b+j]) j--
          s[b]=(s[a+j]^-2147483648)>(s[b+j]^-2147483648)?1:0
          s[b+1]=s[b+2]=s[b+3]=s[b+4]=s[b+5]=s[b+6]=s[b+7]=0
          sp=a
          break
        }
        case 18: { var b=sp-16; small(s,b,slt(s,sp-8,b)?1:0); sp-=8; break }
        case 19: { var b=sp-16; small(s,b,slt(s,b,sp-8)?1:0); sp-=8; break }
        case 20: { // EQ
          var a=sp-8,b=sp-16
          s[b]=((s[a]^s[b])|(s[a+1]^s[b+1])|(s[a+2]^s[b+2])|(s[a+3]^s[b+3])|
            (s[a+4]^s[b+4])|(s[a+5]^s[b+5])|(s[a+6]^s[b+6])|(s[a+7]^s[b+7]))===0?1:0
          s[b+1]=s[b+2]=s[b+3]=s[b+4]=s[b+5]=s[b+6]=s[b+7]=0
          sp=a
          break
        }
        case 21: { // ISZERO
          var a=sp-8
          s[a]=(s[a]|s[a+1]|s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7])===0?1:0
          s[a+1]=s[a+2]=s[a+3]=s[a+4]=s[a+5]=s[a+6]=s[a+7]=0
          break
        }
        case 22: { // AND
          var a=sp-8,b=sp-16
          s[b]&=s[a]; s[b+1]&=s[a+1]; s[b+2]&=s[a+2]; s[b+3]&=s[a+3]
          s[b+4]&=s[a+4]; s[b+5]&=s[a+5]; s[b+6]&=s[a+6]; s[b+7]&=s[a+7]
          sp=a
          break
        }
        case 23: { // OR
          var a=sp-8,b=sp-16
          s[b]|=s[a]; s[b+1]|=s[a+1]; s[b+2]|=s[a+2]; s[b+3]|=s[a+3]
          s[b+4]|=s[a+4]; s[b+5]|=s[a+5]; s[b+6]|=s[a+6]; s[b+7]|=s[a+7]
          sp=a
          break
        }
        case 24: { // XOR
          var a=sp-8,b=sp-16
          s[b]^=s[a]; s[b+1]^=s[a+1]; s[b+2]^=s[a+2]; s[b+3]^=s[a+3]
          s[b+4]^=s[a+4]; s[b+5]^=s[a+5]; s[b+6]^=s[a+6]; s[b+7]^=s[a+7]
          sp=a
          break
        }
        case 25: { // NOT
          var a=sp-8
          s[a]=~s[a]; s[a+1]=~s[a+1]; s[a+2]=~s[a+2]; s[a+3]=~s[a+3]
          s[a+4]=~s[a+4]; s[a+5]=~s[a+5]; s[a+6]=~s[a+6]; s[a+7]=~s[a+7]
          break
        }
        case 26: byte(s,sp-8,sp-16); sp-=8; break
        case 27:case 28:case 29: shift(s,sp-16,idx(s,sp-8),T[ip]); sp-=8; break
        case 80: sp-=8; break
        case 81: { // MLOAD
          var a=sp-8,p=s[a]
          if((s[a+1]|s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7])!==0||p<0||p+32>memSize) {
            f.gas=gas
            if(!expand(f,idx(s,a),32)) return fail(f)
            gas=f.gas
            dv=f.dv
            memSize=f.memSize
          }
          s[a]=dv.getInt32(p+28); s[a+1]=dv.getInt32(p+24); s[a+2]=dv.getInt32(p+20); s[a+3]=dv.getInt32(p+16)
          s[a+4]=dv.getInt32(p+12); s[a+5]=dv.getInt32(p+8); s[a+6]=dv.getInt32(p+4); s[a+7]=dv.getInt32(p)
          break
        }
        case 82: { // MSTORE
          var a=sp-8,b=sp-16,p=s[a]
          if((s[a+1]|s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7])!==0||p<0||p+32>memSize) {
            f.gas=gas
            if(!expand(f,idx(s,a),32)) return fail(f)
            gas=f.gas
            dv=f.dv
            memSize=f.memSize
          }
          dv.setInt32(p+28,s[b]); dv.setInt32(p+24,s[b+1]); dv.setInt32(p+20,s[b+2]); dv.setInt32(p+16,s[b+3])
          dv.setInt32(p+12,s[b+4]); dv.setInt32(p+8,s[b+5]); dv.setInt32(p+4,s[b+6]); dv.setInt32(p,s[b+7])
          sp=b
          break
        }
        case 86: { // JUMP
          pc=idx(s,sp-8)
          sp-=8
          if(pc>=n) return fail(f)
          dynamic=true
          break body
        }
        case 87: { // JUMPI
          var a=sp-8,b=sp-16
          sp=b
          if((s[b]|s[b+1]|s[b+2]|s[b+3]|s[b+4]|s[b+5]|s[b+6]|s[b+7])===0) pc=T[ip+1]
          else {
            pc=idx(s,a)
            if(pc>=n) return fail(f)
            dynamic=true
          }
          break body
        }
        case 88: // PC
          s[sp]=T[ip+1]
          s[sp+1]=s[sp+2]=s[sp+3]=s[sp+4]=s[sp+5]=s[sp+6]=s[sp+7]=0
          sp+=8
          break
        case 128: { // DUP
          var src=sp-8-(T[ip+1]<<3)
          s[sp]=s[src]; s[sp+1]=s[src+1]; s[sp+2]=s[src+2]; s[sp+3]=s[src+3]
          s[sp+4]=s[src+4]; s[sp+5]=s[src+5]; s[sp+6]=s[src+6]; s[sp+7]=s[src+7]
          sp+=8
          break
        }
        case 144: { // SWAP
          var a=sp-8,src=a-(T[ip+1]<<3)
          var t=s[a]; s[a]=s[src]; s[src]=t
          t=s[a+1]; s[a+1]=s[src+1]; s[src+1]=t
          t=s[a+2]; s[a+2]=s[src+2]; s[src+2]=t
          t=s[a+3]; s[a+3]=s[src+3]; s[src+3]=t
          t=s[a+4]; s[a+4]=s[src+4]; s[src+4]=t
          t=s[a+5]; s[a+5]=s[src+5]; s[src+5]=t
          t=s[a+6]; s[a+6]=s[src+6]; s[src+6]=t
          t=s[a+7]; s[a+7]=s[src+7]; s[src+7]=t
          break
        }
        case 256: // PUSHS
          s[sp]=T[ip+1]
          s[sp+1]=s[sp+2]=s[sp+3]=s[sp+4]=s[sp+5]=s[sp+6]=s[sp+7]=0
          sp+=8
          break
        case 257: { // PUSHC
          var k=T[ip+1]
          s[sp]=K[k]; s[sp+1]=K[k+1]; s[sp+2]=K[k+2]; s[sp+3]=K[k+3]
          s[sp+4]=K[k+4]; s[sp+5]=K[k+5]; s[sp+6]=K[k+6]; s[sp+7]=K[k+7]
          sp+=8
          break
        }
        case 258: pc=T[ip+1]; break body // NEXT
        case 259: // PUSH_JUMP
          pc=T[ip+1]
          if(pc<0) return fail(f)
          break body
        case 260: { // PUSH_JUMPI
          var a=sp-8
          sp=a
          if((s[a]|s[a+1]|s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7])===0) pc=T[ip+2]
          else {
            pc=T[ip+1]
            if(pc<0) return fail(f)
          }
          break body
        }
        case 261: { // ISZERO_PUSH_JUMPI
          var a=sp-8
          sp=a
          if((s[a]|s[a+1]|s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7])!==0) pc=T[ip+2]
          else {
            pc=T[ip+1]
            if(pc<0) return fail(f)
          }
          break body
        }
        case 262:case 263: { // LT_PUSH_JUMPI, GT_PUSH_JUMPI
          var a=sp-8,b=sp-16
          sp=b
          var j=7
          while(j>0&&s[a+j]===s[b+j]) j--
          var x=s[a+j]^-2147483648,y=s[b+j]^-2147483648
          if(T[ip]===262?x<y:x>y) {
            pc=T[ip+1]
            if(pc<0) return fail(f)
          } else pc=T[ip+2]
          break body
        }
        case 264: { // EQ_PUSH_JUMPI
          var a=sp-8,b=sp-16
          sp=b
          if(((s[a]^s[b])|(s[a+1]^s[b+1])|(s[a+2]^s[b+2])|(s[a+3]^s[b+3])|
            (s[a+4]^s[b+4])|(s[a+5]^s[b+5])|(s[a+6]^s[b+6])|(s[a+7]^s[b+7]))===0) {
            pc=T[ip+1]
            if(pc<0) return fail(f)
          } else pc=T[ip+2]
          break body
        }
        case 265:case 266:case 267: { // DUP_DUP_LT/GT/EQ_JUMPI
          var a=sp-8,z=T[ip+3],left=a-((z&255)<<3),m=z>>8,right=m===0?left:a-((m-1)<<3)
          var j=7
          while(j>0&&s[right+j]===s[left+j]) j--
          var x=s[right+j]^-2147483648,y=s[left+j]^-2147483648,h=T[ip]
          if(h===265?x<y:h===266?x>y:x===y) {
            pc=T[ip+1]
            if(pc<0) return fail(f)
          } else pc=T[ip+2]
          break body
        }
        case 268: { // PUSH_ADD
          var a=sp-8,x=s[a],c=T[ip+1],r=(x|0)+(c|0)|0
          s[a]=r
          if((((x&c)|((x|c)&~r))>>>31)!==0) {
            var j=a+1
            while(j<sp&&(s[j]=(s[j]|0)+1|0)===0) j++
          }
          break
        }
        case 269: { // PUSH_SUB: constant minus top
          var a=sp-8,c=T[ip+1]
          var y=s[a],r=(c|0)-(y|0)|0,w=((~c&y)|((~c|y)&r))>>>31
          s[a]=r
          for(var j=a+1;j<sp;j++) {
            y=s[j]
            r=(~y|0)+(1-w)|0
            w=(y|r)>>>31
            s[j]=r
          }
          break
        }
        case 270: { // PUSH_AND
          var a=sp-8
          s[a]&=T[ip+1]
          s[a+1]=s[a+2]=s[a+3]=s[a+4]=s[a+5]=s[a+6]=s[a+7]=0
          break
        }
        case 271: s[sp-3]=s[sp-2]=s[sp-1]=0; break // AND_MASK160
        case 272: shift(s,sp-8,T[ip+1],27); break // PUSH_SHL
        case 273: shift(s,sp-8,T[ip+1],28); break // PUSH_SHR
        case 274: { // PUSH_MSTORE
          var b=sp-8,p=T[ip+1]
          if(p+32>memSize) {
            f.gas=gas
            if(!expand(f,p,32)) return fail(f)
            gas=f.gas
            dv=f.dv
            memSize=f.memSize
          }
          dv.setInt32(p+28,s[b]); dv.setInt32(p+24,s[b+1]); dv.setInt32(p+20,s[b+2]); dv.setInt32(p+16,s[b+3])
          dv.setInt32(p+12,s[b+4]); dv.setInt32(p+8,s[b+5]); dv.setInt32(p+4,s[b+6]); dv.setInt32(p,s[b+7])
          sp=b
          break
        }
        case 275: { // PUSH_MLOAD
          var p=T[ip+1]
          if(p+32>memSize) {
            f.gas=gas
            if(!expand(f,p,32)) return fail(f)
            gas=f.gas
            dv=f.dv
            memSize=f.memSize
          }
          s[sp]=dv.getInt32(p+28); s[sp+1]=dv.getInt32(p+24); s[sp+2]=dv.getInt32(p+20); s[sp+3]=dv.getInt32(p+16)
          s[sp+4]=dv.getInt32(p+12); s[sp+5]=dv.getInt32(p+8); s[sp+6]=dv.getInt32(p+4); s[sp+7]=dv.getInt32(p)
          sp+=8
          break
        }
        case 276: { // SWAP1_POP
          var a=sp-8,b=sp-16
          s[b]=s[a]; s[b+1]=s[a+1]; s[b+2]=s[a+2]; s[b+3]=s[a+3]
          s[b+4]=s[a+4]; s[b+5]=s[a+5]; s[b+6]=s[a+6]; s[b+7]=s[a+7]
          sp=a
          break
        }
        case 277: sp-=T[ip+1]<<3; break // POP_RUN
        case 278: { // DUP_ADD_MLOAD
          var a=sp-8,d=a-(T[ip+1]<<3),x=s[a],y=s[d]
          var p=0
          // Two offsets below 2^30 add without a carry chain.
          if(((x|y)>>>30|s[a+1]|s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7]|
            s[d+1]|s[d+2]|s[d+3]|s[d+4]|s[d+5]|s[d+6]|s[d+7])===0) p=x+y|0
          else {
            copy(s,d,s,sp)
            addw(s,sp,a)
            p=idx(s,a)
          }
          if(p+32>memSize) {
            f.gas=gas
            if(!expand(f,p,32)) return fail(f)
            gas=f.gas
            dv=f.dv
            memSize=f.memSize
          }
          mload(s,a,dv,p)
          break
        }
        case 279:case 280: { // DUP1_SWAP2_MUL, DUP1_SWAP2_ADD
          var a=sp-8,b=sp-16
          copy(s,a,s,sp)
          if(T[ip]===279) mul(s,b,a)
          else addw(s,b,a)
          copy(s,sp,s,b)
          break
        }
        case 281: { // MLOAD_PUSH_SAR
          var a=sp-8,p=idx(s,a)
          if(p+32>memSize) {
            f.gas=gas
            if(!expand(f,p,32)) return fail(f)
            gas=f.gas
            dv=f.dv
            memSize=f.memSize
          }
          mload(s,a,dv,p)
          shift(s,a,T[ip+1],29)
          break
        }
        case 282: { // PUSH_SWAP1_DIV: top divided by the constant
          var a=sp-8
          copy(K,T[ip+1],s,sp)
          divide(s,a,sp,4)
          copy(s,sp,s,a)
          break
        }
        case 284: { // PUSH_SHL by 1..31 bits
          var a=sp-8,r=T[ip+1],q=32-r
          s[a+7]=(s[a+7]<<r)|(s[a+6]>>>q); s[a+6]=(s[a+6]<<r)|(s[a+5]>>>q)
          s[a+5]=(s[a+5]<<r)|(s[a+4]>>>q); s[a+4]=(s[a+4]<<r)|(s[a+3]>>>q)
          s[a+3]=(s[a+3]<<r)|(s[a+2]>>>q); s[a+2]=(s[a+2]<<r)|(s[a+1]>>>q)
          s[a+1]=(s[a+1]<<r)|(s[a]>>>q); s[a]=s[a]<<r
          break
        }
        case 285: { // PUSH_SHR by 1..31 bits
          var a=sp-8,r=T[ip+1],q=32-r
          s[a]=(s[a]>>>r)|(s[a+1]<<q); s[a+1]=(s[a+1]>>>r)|(s[a+2]<<q)
          s[a+2]=(s[a+2]>>>r)|(s[a+3]<<q); s[a+3]=(s[a+3]>>>r)|(s[a+4]<<q)
          s[a+4]=(s[a+4]>>>r)|(s[a+5]<<q); s[a+5]=(s[a+5]>>>r)|(s[a+6]<<q)
          s[a+6]=(s[a+6]>>>r)|(s[a+7]<<q); s[a+7]=s[a+7]>>>r
          break
        }
        case 286: { // PUSH_SHR by whole limbs
          var a=sp-8,d=T[ip+1]
          var j=a
          for(;j+d<sp;j++) s[j]=s[j+d]
          for(;j<sp;j++) s[j]=0
          break
        }
        case 283: { // DUP1_PUSH_EQ_PUSH_JUMPI
          var a=sp-8
          if(s[a]===T[ip+1]&&(s[a+1]|s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7])===0) {
            pc=T[ip+2]
            if(pc<0) return fail(f)
          } else pc=T[ip+3]
          break body
        }
        default: {
          f.pc=T[ip+1]
          f.sp=sp>>>3
          f.gas=gas
          var st=slow(f,T[ip])
          if(st!==0) return st
          sp=f.sp<<3
          gas=f.gas
          dv=f.dv
          memSize=f.memSize
        }
      }
      ip+=4
    }
    // Enter the block at pc if it is compiled. A computed target must also
    // carry a JUMPDEST proof. Proving can replace the map, so the first use
    // of a target goes back through run().
    var j=(Math.imul(pc,-1640531535)>>>12)&mask,k=0
    while((k=E[j*3])!==pc+1&&k!==0) j=(j+1)&mask
    if(dynamic) {
      dynamic=false
      if(k===0||E[j*3+2]!==1) {
        if(!jumpOk(plan,pc)) return fail(f)
        k=0
      }
    }
    ip=k===0?0:E[j*3+1]
    if(ip<=0) {
      f.pc=pc
      f.sp=sp>>>3
      f.gas=gas
      return 0
    }
  }
}
