import { isZero, small, mul, u32, f64 } from './word.js'

// Base 2^16 keeps each quotient estimate and the full 512-bit product's
// column sums exact in doubles. Kernels are synchronous and never call out,
// so each worker can reuse its scratch space across all stack frames.
const B=65536
const u=new Uint32Array(34),v=new Uint32Array(16),q=new Uint32Array(16)
const x=new Uint32Array(16),y=new Uint32Array(16)
function digits(d,s,i,negative=false) {
  let carry=+negative
  for(let j=0;j<8;j++) {
    const a=negative?((~s[i+j])>>>0)+carry:s[i+j]>>>0
    d[2*j]=a&65535
    d[2*j+1]=a>>>16
    carry=+(a>0xffffffff)
  }
}
function pack(s,k,d,negative=false) {
  let carry=+negative
  for(let j=0;j<8;j++) {
    const word=d[2*j]|(d[2*j+1]<<16)
    const a=negative?((~word)>>>0)+carry:word
    s[k+j]=a
    carry=+(a>0xffffffff)
  }
}
function normalize(d,n,factor) {
  let carry=0
  for(let j=0;j<n;j++) {
    const a=d[j]*factor+carry
    d[j]=a&65535
    carry=a>>>16
  }
  return carry
}
// Knuth D. The leading normalized divisor digit is at least B/2, so
// the high two dividend digits overestimate each quotient digit by at most 2.
function reduce(s,k,width,quotient,neg) {
  let n=16,m=width
  while(n&&!v[n-1]) n--
  while(m&&!u[m-1]) m--
  if(!n||!m) { small(s,k,0); return }
  if(m<n) {
    if(quotient) small(s,k,0)
    else pack(s,k,u,neg)
    return
  }
  if(quotient) q.fill(0)
  const shift=Math.clz32(v[n-1])-16
  normalize(v,n,1<<shift)
  u[m]=normalize(u,m,1<<shift)
  for(let j=m-n;j>=0;j--) {
    const high=u[j+n]*B+u[j+n-1]
    let t=Math.min(B-1,Math.floor(high/v[n-1]))
    if(n>1) {
      while(t*v[n-2]>(high-t*v[n-1])*B+u[j+n-2]) t--
    }
    let borrow=0
    for(let i=0;i<n;i++) {
      const z=u[j+i]-t*v[i]-borrow
      u[j+i]=z&65535
      borrow=-Math.floor(z/B)
    }
    if(u[j+n]<borrow) {
      t--
      let carry=0
      for(let i=0;i<n;i++) {
        const z=u[j+i]+v[i]+carry
        u[j+i]=z&65535
        carry=z>>>16
      }
    }
    u[j+n]=0
    if(quotient) q[j]=t
  }
  if(!quotient&&shift) {
    for(let i=0;i<n;i++) u[i]=((u[i]>>>shift)|(u[i+1]<<(16-shift)))&65535
  }
  pack(s,k,quotient?q:u,neg)
}
export function divide(s,a,b,op) {
  if(isZero(s,a)||isZero(s,b)) { small(s,b,0); return }
  if((s[a+1]|s[a+2]|s[a+3]|s[a+4]|s[a+5]|s[a+6]|s[a+7]|s[b+1]|s[b+2]|s[b+3]|s[b+4]|s[b+5]|s[b+6]|s[b+7])===0) {
    const top=f64(s[a]),divisor=f64(s[b])
    small(s,b,u32(op<6?Math.floor(top/divisor):top%divisor))
    return
  }
  // A divisor of one limb needs no quotient estimate: fold the numerator's
  // 16-bit digits through a remainder below 2^32, exact in doubles.
  if((s[b+1]|s[b+2]|s[b+3]|s[b+4]|s[b+5]|s[b+6]|s[b+7])===0&&(op===4||op===6||s[a+7]>=0)) {
    const d=f64(s[b])
    let r=0,j=7
    while(j>0&&s[a+j]===0) j--
    for(let k=j;k>=0;k--) {
      const x=s[a+k]
      let t=r*65536+(x>>>16)
      const hi=Math.floor(t/d)
      t=(t-hi*d)*65536+(x&65535)
      const lo=Math.floor(t/d)
      r=t-lo*d
      limbs[k]=(hi<<16)|lo
    }
    if(op<6) {
      for(let k=0;k<=j;k++) s[b+k]=limbs[k]
      for(let k=j+1;k<8;k++) s[b+k]=0
    } else small(s,b,u32(r))
    return
  }
  const negA=!!(op&1&&s[a+7]>>>31),negB=!!(op&1&&s[b+7]>>>31)
  digits(u,s,a,negA)
  digits(v,s,b,negB)
  reduce(s,b,16,op<6,op<6?negA!==negB:negA)
}
export function modular(s,a,b,k,op) {
  digits(v,s,k)
  digits(x,s,a)
  digits(y,s,b)
  let carry=0
  if(op===8) {
    for(let j=0;j<16;j++) {
      const z=x[j]+y[j]+carry
      u[j]=z&65535
      carry=z>>>16
    }
    u[16]=carry
    reduce(s,k,17,false,false)
  } else {
    for(let j=0;j<32;j++) {
      let z=carry
      for(let i=Math.max(0,j-15);i<=Math.min(j,15);i++) z+=x[i]*y[j-i]
      u[j]=z&65535
      carry=Math.floor(z/B)
    }
    reduce(s,k,32,false,false)
  }
}
const limbs=new Int32Array(8)
const powers=new Int32Array(16)
export function exponent(s,a,b,bits) {
  small(powers,0,1)
  for(let j=0;j<8;j++) powers[8+j]=s[a+j]
  for(let i=0;i<bits;i++) {
    if(s[b+(i>>5)]&(1<<(i&31))) mul(powers,8,0)
    if(i+1<bits) mul(powers,8,8)
  }
  for(let j=0;j<8;j++) s[b+j]=powers[j]
}
