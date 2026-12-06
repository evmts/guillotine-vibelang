export { hash } from '@tevm/voltaire/Keccak256'
export const EMPTY = new Uint8Array(0)
export function bytes(x, n=32) {
  const b = new Uint8Array(n)
  for(let i=n-1;i>=0 && x;i--,x>>=8n) b[i]=Number(x&255n)
  return b
}
export function big(b) {
  let x=0n
  for(let i=0;i<b.length;i++) x=x<<8n|BigInt(b[i])
  return x
}
export function decode(s='') {
  if(s.startsWith('0x')) s=s.slice(2)
  if(s.length&1) s='0'+s
  if(/[^a-fA-F0-9]/.test(s)) throw new RangeError('invalid hexadecimal bytes')
  const b=new Uint8Array(s.length/2)
  for(let i=0;i<b.length;i++) b[i]=parseInt(s.slice(i*2,i*2+2),16)
  return b
}
export function hex(b) {
  let s='0x'
  for(const x of b) s+=x.toString(16).padStart(2,'0')
  return s
}
