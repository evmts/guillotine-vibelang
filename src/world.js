import { EMPTY, big } from './bytes.js'
import { read, write, eq, copy, isZero } from './word.js'

// One open-addressed table per transaction maps (account, 256-bit key) to a
// dense slot index. Current, original and transient values, warmth and the
// undo journal are flat int32 slabs, so a storage access after the first
// touch of a slot neither hashes a string nor allocates.
const WARM=1,LOADED=2
export class Slots {
  n=1
  cap=32
  owner=new Int32Array(32)
  flags=new Uint8Array(32)
  keys=new Int32Array(256)
  cur=new Int32Array(256)
  orig=new Int32Array(256)
  tra=new Int32Array(256)
  buckets=new Int32Array(64)
  memo=new Int32Array(64)
  log=new Int32Array(576)
  logLen=0
  hash(id,s,i) {
    let h=Math.imul(id,0x9e3779b1)
    for(let j=0;j<8;j++) h=Math.imul(h^s[i+j],0x85ebca6b)+0x27d4eb2f|0
    h^=h>>>15
    h=Math.imul(h,0x2c1b3c6d)
    return h^(h>>>12)
  }
  // Dense index of the slot keyed by the word at s[i], inserting on a miss.
  find(a,s,i) {
    const id=a.id,h=this.hash(id,s,i),m=h&63
    let e=this.memo[m]
    if(e!==0&&this.owner[e]===id&&eq(this.keys,e*8,s,i)) return e
    let t=this.buckets,mask=t.length-1,j=h&mask
    while((e=t[j])!==0) {
      if(this.owner[e]===id&&eq(this.keys,e*8,s,i)) return this.memo[m]=e
      j=(j+1)&mask
    }
    if(this.n===this.cap) {
      this.grow()
      t=this.buckets
      mask=t.length-1
      j=h&mask
      while(t[j]!==0) j=(j+1)&mask
    }
    e=this.n++
    t[j]=e
    this.owner[e]=id
    copy(s,i,this.keys,e*8)
    return this.memo[m]=e
  }
  grow() {
    const cap=this.cap*2
    const wide=old => { const next=new Int32Array(cap*8); next.set(old); return next }
    this.keys=wide(this.keys)
    this.cur=wide(this.cur)
    this.orig=wide(this.orig)
    this.tra=wide(this.tra)
    const owner=new Int32Array(cap),flags=new Uint8Array(cap)
    owner.set(this.owner)
    flags.set(this.flags)
    this.owner=owner
    this.flags=flags
    const t=this.buckets=new Int32Array(cap*2),mask=t.length-1
    for(let e=1;e<this.n;e++) {
      let j=this.hash(owner[e],this.keys,e*8)&mask
      while(t[j]!==0) j=(j+1)&mask
      t[j]=e
    }
    this.cap=cap
  }
  // Read the pre-transaction value of account a's slot on the first
  // persistent access.
  load(e,a) {
    if(this.flags[e]&LOADED) return
    this.flags[e]|=LOADED
    const v=a.storage.get(read(this.keys,e*8))
    if(v) {
      write(this.cur,e*8,v)
      copy(this.cur,e*8,this.orig,e*8)
    }
  }
  // Reserve one nine-int undo record and return its offset.
  record(tag) {
    const n=this.logLen
    if(n+9>this.log.length) {
      const next=new Int32Array(this.log.length*2)
      next.set(this.log)
      this.log=next
    }
    this.log[n]=tag
    this.logLen=n+9
    return n
  }
  journal(kind,e,values) {
    const n=this.record(e*4+kind)
    copy(values,e*8,this.log,n+1)
  }
  rollback(mark) {
    const log=this.log
    let n=this.logLen
    while(n>mark) {
      n-=9
      const e=log[n]>>>2,kind=log[n]&3
      if(kind===0) copy(log,n+1,this.cur,e*8)
      else if(kind===1) copy(log,n+1,this.tra,e*8)
      else this.flags[e]&=~WARM
    }
    this.logLen=n
  }
  // Mark warm. Returns true when the slot was cold.
  touch(e) {
    if(this.flags[e]&WARM) return false
    this.record(e*4+2)
    this.flags[e]|=WARM
    return true
  }
  isWarm(e) { return (this.flags[e]&WARM)!==0 }
  // SLOAD: the gas charge. The value is then at cur[e*8].
  sload(w,e,a) {
    const h=w.fork
    this.load(e,a)
    if(h>=8&&this.touch(e)) return 2100
    return h>=8?100:h>=7?800:h>=2?200:50
  }
  // SSTORE of the word at s[v]: the gas charge, with refunds applied to w.
  sstore(w,e,a,s,v) {
    const h=w.fork,c=e*8,cur=this.cur,orig=this.orig
    this.load(e,a)
    const readGas=h>=8?100:h>=7?800:h>=2?200:50
    const reset=h>=8?2900:5000,refund=h>=9?4800:15000
    let gas=h>=8&&this.touch(e)?2100:0
    const old=!isZero(cur,c),next=!isZero(s,v),same=eq(cur,c,s,v)
    if(h<7&&h!==5) {
      gas+=!old&&next?20000:5000
      if(old&&!next) w.refund+=refund
    } else if(same) gas+=readGas
    else if(eq(cur,c,orig,c)) {
      gas+=old?reset:20000
      if(old&&!next) w.refund+=refund
    } else {
      gas+=readGas
      if(!isZero(orig,c)) w.refund+=!old?-refund:!next?refund:0
      if(eq(orig,c,s,v)) w.refund+=(next?reset:20000)-readGas
    }
    if(!same) {
      this.journal(0,e,cur)
      copy(s,v,cur,c)
    }
    return gas
  }
  tstore(e,s,v) {
    if(eq(this.tra,e*8,s,v)) return
    this.journal(1,e,this.tra)
    copy(s,v,this.tra,e*8)
  }
  // Access-list entry.
  warm(a,key) {
    write(scratch,0,key)
    // find() may replace the slabs, so resolve the index first.
    const e=this.find(a,scratch,0)
    this.flags[e]|=WARM
  }
  // Test and tooling accessors keyed by bigint.
  slot(a,key) {
    write(scratch,0,key)
    return this.find(a,scratch,0)
  }
  transient(a,key) {
    const e=this.slot(a,key)
    return read(this.tra,e*8)
  }
  // Write changed persistent values back to the account maps.
  flush(w) {
    const cur=this.cur,orig=this.orig
    for(let e=1;e<this.n;e++) {
      if(!(this.flags[e]&LOADED)||eq(cur,e*8,orig,e*8)) continue
      const map=w.list[this.owner[e]-1].storage,key=read(this.keys,e*8)
      if(isZero(cur,e*8)) map.delete(key)
      else map.set(key,read(cur,e*8))
      copy(cur,e*8,orig,e*8)
    }
  }
}
const scratch=new Int32Array(8)
function addressHash(k0,k1,k2,k3,k4) {
  let h=Math.imul(k0^0x9e3779b1,0x85ebca6b)
  h=Math.imul(h^k1,0xc2b2ae35)
  h=Math.imul(h^k2,0x27d4eb2f)
  h=Math.imul(h^k3,0x165667b1)
  h=Math.imul(h^k4,0x9e3779b1)
  return h^(h>>>15)
}
function wide(k0,k1,k2,k3,k4) {
  return (BigInt(k4>>>0)<<128n)|(BigInt(k3>>>0)<<96n)|(BigInt(k2>>>0)<<64n)|(BigInt(k1>>>0)<<32n)|BigInt(k0>>>0)
}

export class World {
  accounts=new Map()
  slots=new Slots()
  undo=[]
  logs=[]
  hashes=[]
  refund=0
  origin=0n
  coinbase=0n
  price=0n
  number=0n
  time=0n
  limit=0n
  random=0n
  base=0n
  chain=1n
  blobbase=1n
  blockHash=()=>0n
  fusion=true
  // Accounts by id minus one, and an open-addressed index from the five
  // address limbs to the id, so a stack word resolves without a BigInt.
  list=[]
  addressKeys=new Int32Array(320)
  addressBuckets=new Int32Array(128)
  constructor(fork,tier='adaptive',cache=new WeakMap()) {
    this.fork=fork
    this.tier=String(tier)
    this.cache=cache
  }
  account(addr) {
    let a=this.accounts.get(addr)
    if(!a) {
      const id=this.list.length+1
      a={id,addr,nonce:0n,balance:0n,code:EMPTY,storage:new Map(),
        exists:false,warm:false,touched:false,created:false,destroyed:false}
      this.accounts.set(addr,a)
      this.list.push(a)
      this.index(id,addr)
    }
    return a
  }
  index(id,addr) {
    let keys=this.addressKeys,t=this.addressBuckets
    const o=id*5
    if(o+5>keys.length) {
      keys=new Int32Array(keys.length*2)
      keys.set(this.addressKeys)
      this.addressKeys=keys
    }
    for(let j=0;j<5;j++,addr>>=32n) keys[o+j]=Number(addr&0xffffffffn)
    if(id*2>t.length) {
      t=this.addressBuckets=new Int32Array(t.length*2)
      for(let e=1;e<id;e++) {
        const q=e*5
        let j=addressHash(keys[q],keys[q+1],keys[q+2],keys[q+3],keys[q+4])&(t.length-1)
        while(t[j]!==0) j=(j+1)&(t.length-1)
        t[j]=e
      }
    }
    let j=addressHash(keys[o],keys[o+1],keys[o+2],keys[o+3],keys[o+4])&(t.length-1)
    while(t[j]!==0) j=(j+1)&(t.length-1)
    t[j]=id
  }
  // The account addressed by the low 160 bits of the stack word at s[i].
  at(s,i) {
    const k0=s[i],k1=s[i+1],k2=s[i+2],k3=s[i+3],k4=s[i+4]
    const t=this.addressBuckets,keys=this.addressKeys,mask=t.length-1
    let j=addressHash(k0,k1,k2,k3,k4)&mask,e=0
    while((e=t[j])!==0) {
      const o=e*5
      if(keys[o]===k0&&keys[o+1]===k1&&keys[o+2]===k2&&keys[o+3]===k3&&keys[o+4]===k4) return this.list[e-1]
      j=(j+1)&mask
    }
    return this.account(wide(k0,k1,k2,k3,k4))
  }
  set(obj,k,v) {
    if(obj[k]!==v) {
      this.undo.push(obj,k,obj[k])
      obj[k]=v
    }
  }
  rollback(mark) {
    const u=this.undo
    while(u.length>mark) {
      const v=u.pop(),k=u.pop()
      u.pop()[k]=v
    }
  }
  touch(a) {
    if(!a.touched) this.set(a,'touched',true)
    if(!a.exists) this.set(a,'exists',true)
  }
}
export function delegation(w,a) {
  const c=a.code
  return w.fork>=13 && c.length===23 && c[0]===239 && c[1]===1 && !c[2]
    ? w.account(big(c.subarray(3))) : null
}
export function prepare(w,to,data,list,create=false) {
  const h=w.fork
  let gas=21000+(create&&h>=1?32000:0)
  if(h>=8) {
    w.account(w.origin).warm=w.account(to).warm=true
    for(let i=1;i<=(h>=13?17:h>=12?10:9);i++) w.account(BigInt(i)).warm=true
    if(h>=14) w.account(256n).warm=true
    if(h>=11) w.account(w.coinbase).warm=true
  }
  for(const b of data) gas+=b?(h>=7?16:68):4
  if(create&&h>=11) gas+=2*Math.ceil(data.length/32)
  for(const entry of list??[]) {
    const a=w.account(BigInt(entry.address))
    a.warm=true
    gas+=2400
    for(const k of entry.storageKeys??entry.storage_keys??[]) {
      w.slots.warm(a,BigInt(k))
      gas+=1900
    }
  }
  return gas
}
