import { EMPTY, big } from './bytes.js'

// Buckets contain stable dense indices, so resizing cannot invalidate an undo.
class SlotStore {
  buckets=new Uint32Array(64)
  owners=[null]
  keys=[0n]
  current=[0n]
  original=[0n]
  transient=[0n]
  warm=[false]
  memo=new Uint32Array(64)
  index(a,k) {
    let hash=a.id
    for(let x=k;x;x>>=32n) hash=Math.imul(hash^Number(x&0xffffffffn),0x9e3779b1)
    return hash>>>0
  }
  find(a,k) {
    const hash=this.index(a,k), m=hash&63
    let i=this.memo[m]
    if(this.owners[i]===a && this.keys[i]===k) return i
    let t=this.buckets
    if(this.owners.length*2>t.length) {
      t=this.buckets=new Uint32Array(t.length*2)
      for(i=1;i<this.owners.length;i++) {
        let j=this.index(this.owners[i],this.keys[i])&(t.length-1)
        while(t[j]) j=(j+1)&(t.length-1)
        t[j]=i
      }
    }
    let j=hash&(t.length-1)
    while((i=t[j])) {
      if(this.owners[i]===a && this.keys[i]===k) return this.memo[m]=i
      j=(j+1)&(t.length-1)
    }
    t[j]=i=this.owners.length
    this.owners.push(a)
    this.keys.push(k)
    const value=a.storage.get(k)??0n
    this.current.push(value)
    this.original.push(value)
    this.transient.push(0n)
    this.warm.push(false)
    return this.memo[m]=i
  }
  flush() {
    for(let i=1;i<this.owners.length;i++) {
      const map=this.owners[i].storage
      if(this.current[i]) map.set(this.keys[i],this.current[i])
      else map.delete(this.keys[i])
    }
  }
}

export class World {
  accounts=new Map()
  slots=new SlotStore()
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
  constructor(fork,tier='adaptive',cache=new Map()) {
    this.fork=fork
    this.tier=String(tier)
    this.cache=cache
  }
  account(addr) {
    let a=this.accounts.get(addr)
    if(!a) {
      a={id:this.accounts.size+1,addr,nonce:0n,balance:0n,code:EMPTY,storage:new Map(),
        exists:false,warm:false,touched:false,created:false,destroyed:false}
      this.accounts.set(addr,a)
    }
    return a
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
    this.set(a,'touched',true)
    this.set(a,'exists',true)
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
      w.slots.warm[w.slots.find(a,BigInt(k))]=true
      gas+=1900
    }
  }
  return gas
}
