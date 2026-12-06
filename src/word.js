// All offsets here are limb indices. The stack is little-endian, while the
// bytecode, calldata and memory carry big-endian words.
export function read(s,i) {
  let k=i+7
  while(k>i && !s[k]) --k
  let n=BigInt(s[k])
  while(k>i) n=n<<32n|BigInt(s[--k])
  return n
}
export function write(s,i,n) {
  for(let j=i;j<i+8;j++,n>>=32n) s[j]=Number(n&0xffffffffn)
}
export function small(s,i,n) {
  s[i]=n
  for(let j=i+1;j<i+8;j++) s[j]=0
}
export function index(s,i) {
  return (s[i+1]|s[i+2]|s[i+3]|s[i+4]|s[i+5]|s[i+6]|s[i+7])?Infinity:s[i]
}
export function load(s,i,b,p,n=32) {
  small(s,i,0)
  for(let j=0;j<n;j++) s[i+(j>>2)]|=b[p+n-j-1]<<((j&3)*8)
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
export function add(s,a,b,sub=false) {
  // Keep the exact 33-bit result in n across each truncating store.
  // Splitting carry and borrow leaves a straight-line dependency chain.
  let n
  if(sub) {
    s[b]=n=s[a]-s[b]
    s[b+1]=n=s[a+1]-s[b+1]-(n<0)
    s[b+2]=n=s[a+2]-s[b+2]-(n<0)
    s[b+3]=n=s[a+3]-s[b+3]-(n<0)
    s[b+4]=n=s[a+4]-s[b+4]-(n<0)
    s[b+5]=n=s[a+5]-s[b+5]-(n<0)
    s[b+6]=n=s[a+6]-s[b+6]-(n<0)
    s[b+7]=s[a+7]-s[b+7]-(n<0)
  } else {
    s[b]=n=s[a]+s[b]
    s[b+1]=n=s[a+1]+s[b+1]+(n>0xffffffff)
    s[b+2]=n=s[a+2]+s[b+2]+(n>0xffffffff)
    s[b+3]=n=s[a+3]+s[b+3]+(n>0xffffffff)
    s[b+4]=n=s[a+4]+s[b+4]+(n>0xffffffff)
    s[b+5]=n=s[a+5]+s[b+5]+(n>0xffffffff)
    s[b+6]=n=s[a+6]+s[b+6]+(n>0xffffffff)
    s[b+7]=s[a+7]+s[b+7]+(n>0xffffffff)
  }
}
// Base 2^16 columns keep the largest intermediate exactly representable.
const product=new Uint32Array(16)
export function mul(s,a,b) {
  if(index(s,a)<=65535 && index(s,b)<=65535) {
    s[b]*=s[a]
    return
  }
  let carry=0
  for(let k=0;k<16;k++) {
    let v=carry
    for(let j=0;j<=k;j++) v+=((s[a+(j>>1)]>>>((j&1)*16))&65535)*
      ((s[b+((k-j)>>1)]>>>(((k-j)&1)*16))&65535)
    product[k]=v&65535
    carry=Math.floor(v/65536)
  }
  for(let j=0;j<8;j++) s[b+j]=product[2*j]|product[2*j+1]<<16
}
export function compare(s,a,b,op) {
  let j=7
  while(j && s[a+j]===s[b+j]) j--
  let x=s[a+j],y=s[b+j]
  if(j===7 && (op===18||op===19)) { x|=0; y|=0 }
  return op===20?x===y:op&1?x>y:x<y
}
export function shift(s,b,n,op) {
  const d=Math.min(256,n)>>>5,r=n&31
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
