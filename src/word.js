// 256-bit words are eight 32-bit limbs, least significant first, in an
// Int32Array. Every kernel truncates with |0 or >>>0 so values stay int32 in
// all JIT tiers. Bytecode, calldata and memory carry big-endian words.
export const HUGE=0x7fffffff
// The int32 bit pattern of an integral double in [0, 2^32). Shifting the
// range first keeps the truncation inside int32, which JavaScriptCore
// converts inline. A direct store of a value above 2^31 calls its runtime.
export function u32(d) {
  return ((d-2147483648)|0)^-2147483648
}
// The unsigned value of an int32 limb as a double, again without the
// speculation that x>>>0 carries.
export function f64(x) {
  return (x^-2147483648)+2147483648
}

export function read(s,i) {
  let k=i+7
  while(k>i && !s[k]) --k
  let n=BigInt(s[k]>>>0)
  while(k>i) n=n<<32n|BigInt(s[--k]>>>0)
  return n
}
export function write(s,i,n) {
  if(n<0x100000000n) {
    s[i]=Number(n)
    s[i+1]=s[i+2]=s[i+3]=s[i+4]=s[i+5]=s[i+6]=s[i+7]=0
    return
  }
  for(let j=i;j<i+8;j++,n>>=32n) s[j]=Number(n&0xffffffffn)
}
export function small(s,i,n) {
  s[i]=n
  s[i+1]=s[i+2]=s[i+3]=s[i+4]=s[i+5]=s[i+6]=s[i+7]=0
}
// A size or offset. Anything at or above 2^31-1 saturates to HUGE, which no
// memory, code or calldata bound can satisfy.
export function idx(s,i) {
  return (s[i+1]|s[i+2]|s[i+3]|s[i+4]|s[i+5]|s[i+6]|s[i+7])!==0||s[i]<0?HUGE:s[i]
}
export function isZero(s,i) {
  return (s[i]|s[i+1]|s[i+2]|s[i+3]|s[i+4]|s[i+5]|s[i+6]|s[i+7])===0
}
export function eq(s,a,t,b) {
  return ((s[a]^t[b])|(s[a+1]^t[b+1])|(s[a+2]^t[b+2])|(s[a+3]^t[b+3])|
    (s[a+4]^t[b+4])|(s[a+5]^t[b+5])|(s[a+6]^t[b+6])|(s[a+7]^t[b+7]))===0
}
export function copy(s,a,t,b) {
  t[b]=s[a]; t[b+1]=s[a+1]; t[b+2]=s[a+2]; t[b+3]=s[a+3]
  t[b+4]=s[a+4]; t[b+5]=s[a+5]; t[b+6]=s[a+6]; t[b+7]=s[a+7]
}
// Reads beyond the byte array are zero, including PUSH immediates truncated
// by the end of code. Only cold paths use this coercing form.
export function load(s,i,b,p,n=32) {
  let end=p+n
  const stop=i+8
  for(;n>=4;n-=4,end-=4) {
    s[i++]=(b[end-4]<<24)|(b[end-3]<<16)|(b[end-2]<<8)|b[end-1]
  }
  if(n>0) {
    let x=0
    for(let j=0;j<n;j++) x=(x<<8)|b[p+j]
    s[i++]=x
  }
  while(i<stop) s[i++]=0
}
// Zero-padded 32-byte read of b[0..len) at p with explicit bounds.
export function loadz(s,i,b,p,len) {
  if(p+32<=len) {
    for(let j=0,q=p+28;j<8;j++,q-=4) s[i+j]=(b[q]<<24)|(b[q+1]<<16)|(b[q+2]<<8)|b[q+3]
    return
  }
  for(let j=0,q=p+28;j<8;j++,q-=4) {
    s[i+j]=q>=len?0:((b[q]<<24)|(q+1<len?b[q+1]<<16:0)|(q+2<len?b[q+2]<<8:0)|(q+3<len?b[q+3]:0))
  }
}
export function store(s,i,b,p) {
  for(let j=0;j<8;j++) {
    const x=s[i+j],k=p+28-j*4
    b[k]=x>>>24
    b[k+1]=x>>>16
    b[k+2]=x>>>8
    b[k+3]=x
  }
}
// b = a + b. The carry out of each limb is the top bit of
// (x&y)|((x|y)&~sum), which needs no value wider than int32. Each + and -
// takes a bitwise operand and feeds |0 directly: JavaScriptCore only then
// drops its overflow check, and one failed check sends the whole dispatch
// loop back to the baseline tier.
export function addw(s,a,b) {
  let x=s[a],y=s[b],r=(x|0)+(y|0)|0,c=((x&y)|((x|y)&~r))>>>31
  s[b]=r
  x=s[a+1]; y=s[b+1]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+1]=r
  x=s[a+2]; y=s[b+2]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+2]=r
  x=s[a+3]; y=s[b+3]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+3]=r
  x=s[a+4]; y=s[b+4]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+4]=r
  x=s[a+5]; y=s[b+5]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+5]=r
  x=s[a+6]; y=s[b+6]; r=((x|0)+(y|0)|0)+c|0; c=((x&y)|((x|y)&~r))>>>31; s[b+6]=r
  s[b+7]=((s[a+7]|0)+(s[b+7]|0)|0)+c|0
}
// b = a - b. The borrow is the top bit of (~x&y)|((~x|y)&difference).
export function subw(s,a,b) {
  let x=s[a],y=s[b],r=(x|0)-(y|0)|0,c=((~x&y)|((~x|y)&r))>>>31
  s[b]=r
  x=s[a+1]; y=s[b+1]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+1]=r
  x=s[a+2]; y=s[b+2]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+2]=r
  x=s[a+3]; y=s[b+3]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+3]=r
  x=s[a+4]; y=s[b+4]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+4]=r
  x=s[a+5]; y=s[b+5]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+5]=r
  x=s[a+6]; y=s[b+6]; r=((x|0)-(y|0)|0)-c|0; c=((~x&y)|((~x|y)&r))>>>31; s[b+6]=r
  s[b+7]=((s[a+7]|0)-(s[b+7]|0)|0)-c|0
}
export function add(s,a,b,sub=false) {
  if(sub) subw(s,a,b)
  else addw(s,a,b)
}
// Math.imul gives the low 32 bits exactly. Subtracting them from the
// double product leaves a multiple of 2^32 within two binary64 rounding
// errors (<4096), so rounding the quotient recovers the exact upper limb.
// At most eight limbs enter either column sum, well below the 53-bit limit.
const product=new Int32Array(8)
export function mul(s,a,b) {
  let na=8,nb=8
  while(na>0&&s[a+na-1]===0) na--
  while(nb>0&&s[b+nb-1]===0) nb--
  if(na===0||nb===0) { small(s,b,0); return }
  if(na===1&&nb===1) {
    const low=Math.imul(s[a],s[b])
    s[b+1]=u32(Math.round((f64(s[a])*f64(s[b])-f64(low))/4294967296))
    s[b]=low
    return
  }
  let carry=0
  for(let k=0;k<8;k++) {
    let low=carry,high=0
    const first=k-nb+1>0?k-nb+1:0,last=k<na-1?k:na-1
    for(let j=first;j<=last;j++) {
      const x=s[a+j],y=s[b+k-j],l=f64(Math.imul(x,y))
      low+=l
      high+=Math.round((f64(x)*f64(y)-l)/4294967296)
    }
    const over=Math.floor(low/4294967296)
    product[k]=u32(low-over*4294967296)
    carry=high+over
  }
  for(let k=0;k<8;k++) s[b+k]=product[k]
}
// Unsigned and signed "a < b" on whole words. Flipping the sign bit turns
// an unsigned limb comparison into a signed int32 one.
export function ult(s,a,b) {
  let j=7
  while(j>0&&s[a+j]===s[b+j]) j--
  return (s[a+j]^-2147483648)<(s[b+j]^-2147483648)
}
export function slt(s,a,b) {
  const x=s[a+7],y=s[b+7]
  if(x!==y) return x<y
  let j=6
  while(j>0&&s[a+j]===s[b+j]) j--
  return (s[a+j]^-2147483648)<(s[b+j]^-2147483648)
}
// Opcode-keyed comparison of the word at a against the word at b.
export function compare(s,a,b,op) {
  return op===16?ult(s,a,b):op===17?ult(s,b,a):op===18?slt(s,a,b):op===19?slt(s,b,a):eq(s,a,s,b)
}
export function shift(s,b,n,op) {
  const d=(n>256?256:n)>>>5,r=n&31
  if(op===27) {
    for(let j=7;j>=0;j--) {
      const k=j-d
      s[b+j]=k<0?0:(s[b+k]<<r)|(r&&k?s[b+k-1]>>>(32-r):0)
    }
  } else {
    const fill=op===29?s[b+7]>>31:0
    for(let j=0;j<8;j++) {
      const k=j+d
      s[b+j]=k>=8?fill:(s[b+k]>>>r)|(r?(k===7?fill:s[b+k+1])<<(32-r):0)
    }
  }
}
export function signextend(s,a,b) {
  const n=idx(s,a)
  if(n<31) {
    const k=b+(n>>2),sh=24-8*(n&3)
    s[k]=(s[k]<<sh)>>sh
    const fill=s[k]>>31
    for(let j=k+1;j<b+8;j++) s[j]=fill
  }
}
export function byte(s,a,b) {
  const n=idx(s,a)
  small(s,b,n>=32?0:(s[b+7-(n>>2)]>>>((3-(n&3))*8))&255)
}
export function clz(s,a) {
  let j=7
  while(j&&!s[a+j]) j--
  small(s,a,(7-j)*32+Math.clz32(s[a+j]))
}
