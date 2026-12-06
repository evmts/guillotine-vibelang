import { load } from './word.js'

// Undefined opcodes require an impossible stack height.
export const need=new Int32Array(256).fill(1025), delta=new Int32Array(256)
export const cost=new Int32Array(256), since=new Uint8Array(256)
function def(op,n,m,gas,h=0) {
  need[op]=n
  delta[op]=m-n
  cost[op]=gas
  since[op]=h
}
def(0,0,0,0)
for(let i=1;i<=11;i++) def(i,i===8||i===9?3:2,1,[0,3,5,3,5,5,5,5,8,8,10,5][i])
for(let i=16;i<=30;i++) def(i,i===21||i===25||i===30?1:2,1,i===30?5:3,i===30?14:i>=27?5:0)
def(32,2,1,30)
for(let i=48;i<=74;i++) def(i,0,1,2)
def(49,1,1,0)
def(53,1,1,3)
def(55,3,0,3)
def(57,3,0,3)
def(59,1,1,0)
def(60,4,0,0)
def(61,0,1,2,4)
def(62,3,0,3,4)
def(63,1,1,0,5)
def(64,1,1,20)
def(70,0,1,2,7)
def(71,0,1,5,7)
def(72,0,1,2,9)
def(73,1,1,3,12)
def(74,0,1,2,12)
def(80,1,0,2)
def(81,1,1,3)
def(82,2,0,3)
def(83,2,0,3)
def(84,1,1,0)
def(85,2,0,0)
def(86,1,0,8)
def(87,2,0,10)
for(let i=88;i<=90;i++) def(i,0,1,2)
def(91,0,0,1)
def(92,1,1,100,12)
def(93,2,0,100,12)
def(94,3,0,3,12)
def(95,0,1,2,11)
for(let i=96;i<128;i++) def(i,0,1,3)
for(let i=1;i<=16;i++) {
  def(127+i,i,i+1,3)
  def(143+i,i+1,i+1,3)
}
for(let i=160;i<=164;i++) def(i,i-158,0,0)
def(240,3,1,32000)
def(241,7,1,0)
def(242,7,1,0)
def(243,2,0,0)
def(244,6,1,0,1)
def(245,4,1,32000,5)
def(250,6,1,0,4)
def(253,2,0,0,4)
def(255,1,0,0)

function next(code,p) {
  const op=code[p]
  return p+1+(op>=96&&op<=127?op-95:0)
}
// A boundary is certain if no PUSH in its preceding 32 bytes can cover it.
// Retreat to the nearest possible covering PUSH until a boundary is proven.
export function validJump(code,dest) {
  if(code[dest]!==91) return false
  let p=dest
  search: while(p) {
    for(let i=1;i<=32&&i<=p;i++) {
      const op=code[p-i]
      if(op>=95+i&&op<=127) {
        p-=i
        continue search
      }
    }
    break
  }
  while(p<dest) p=next(code,p)
  return p===dest
}
// Tier 1 handler numbers. Plain opcodes keep their byte value. vm.js spells
// these as literals so both engines emit a dense jump table.
export const PUSHS=256,PUSHC=257,NEXT=258,PUSH_JUMP=259,PUSH_JUMPI=260,ISZERO_PUSH_JUMPI=261,
  LT_PUSH_JUMPI=262,GT_PUSH_JUMPI=263,EQ_PUSH_JUMPI=264,DUP_DUP_LT_JUMPI=265,DUP_DUP_GT_JUMPI=266,
  DUP_DUP_EQ_JUMPI=267,PUSH_ADD=268,PUSH_SUB=269,PUSH_AND=270,AND_MASK160=271,PUSH_SHL=272,
  PUSH_SHR=273,PUSH_MSTORE=274,PUSH_MLOAD=275,SWAP1_POP=276,POP_RUN=277,DUP_ADD_MLOAD=278,
  DUP1_SWAP2_MUL=279,DUP1_SWAP2_ADD=280,MLOAD_PUSH_SAR=281,PUSH_SWAP1_DIV=282,
  DUP1_PUSH_EQ_PUSH_JUMPI=283,PUSH_SHL_BITS=284,PUSH_SHR_BITS=285,PUSH_SHR_LIMBS=286
// Fusion names by handler number minus 256.
export const names=['','','','PUSH_JUMP','PUSH_JUMPI','ISZERO_PUSH_JUMPI','LT_PUSH_JUMPI',
  'GT_PUSH_JUMPI','EQ_PUSH_JUMPI','DUP_DUP_LT_JUMPI','DUP_DUP_GT_JUMPI','DUP_DUP_EQ_JUMPI',
  'PUSH_ADD','PUSH_SUB','PUSH_AND','AND_MASK160','PUSH_SHL','PUSH_SHR','PUSH_MSTORE','PUSH_MLOAD',
  'SWAP1_POP','POP_RUN','DUP_ADD_MLOAD','DUP1_SWAP2_MUL','DUP1_SWAP2_ADD','MLOAD_PUSH_SAR',
  'PUSH_SWAP1_DIV','DUP1_PUSH_EQ_PUSH_JUMPI','PUSH_SHL','PUSH_SHR','PUSH_SHR']

// Per-code analysis shared by every frame that runs the code under one fork
// and fusion policy. Nothing in it is sized by the code: E is an
// open-addressed map with three ints per block entry (pc + 1, then the
// schedule offset of the compiled block or minus the Tier 0 visits so far,
// then the JUMPDEST proof: 0 unknown, 1 valid, 2 invalid). T holds every
// compiled block back to back: a four-int header (minimum stack limbs,
// maximum stack limbs, static gas, unused) and then four ints per
// instruction (handler and three operands). K holds wide PUSH constants.
const NONE=new Int32Array(0)
export function makePlan(code,h,fuse) {
  return {h,fuse,code,E:new Int32Array(192),mask:63,count:0,T:NONE,tn:4,K:NONE,kn:0,last:''}
}
// Offset in plan.E of the entry for pc, inserted on a miss. Insertion can
// replace plan.E, so callers read plan.E after this returns.
export function slot(plan,pc) {
  let E=plan.E,mask=plan.mask,j=(Math.imul(pc,-1640531535)>>>12)&mask
  for(;;) {
    const k=E[j*3]
    if(k===pc+1) return j*3
    if(k===0) break
    j=(j+1)&mask
  }
  if(++plan.count*2>mask+1) {
    const old=E
    mask=plan.mask=mask*2+1
    E=plan.E=new Int32Array((mask+1)*3)
    for(let i=0;i<old.length;i+=3) {
      if(old[i]===0) continue
      let q=(Math.imul(old[i]-1,-1640531535)>>>12)&mask
      while(E[q*3]!==0) q=(q+1)&mask
      E[q*3]=old[i]
      E[q*3+1]=old[i+1]
      E[q*3+2]=old[i+2]
    }
    j=(Math.imul(pc,-1640531535)>>>12)&mask
    while(E[j*3]!==0) j=(j+1)&mask
  }
  E[j*3]=pc+1
  return j*3
}
const tmp=new Int32Array(8)
function pool(plan) {
  let K=plan.K
  const k=plan.kn
  if(k+8>K.length) {
    K=new Int32Array(Math.max(64,K.length*2))
    K.set(plan.K)
    plan.K=K
  }
  for(let j=0;j<8;j++) K[k+j]=tmp[j]
  plan.kn=k+8
  return k
}
// Decode the PUSH at p into tmp. True when the value fits one limb.
function push(c,p) {
  load(tmp,0,c,p+1,c[p]-95)
  return (tmp[1]|tmp[2]|tmp[3]|tmp[4]|tmp[5]|tmp[6]|tmp[7])===0
}
// The static jump target pushed at p, or -1. An invalid target is
// exceptional only when the branch is taken.
function dest(c,p) {
  return push(c,p)&&tmp[0]>=0&&tmp[0]<c.length&&validJump(c,tmp[0])?tmp[0]:-1
}
const isPush=op=>op>=95&&op<=127
// Compile the block at start. Static gas and stack checks cover every
// constituent opcode, including transient growth inside fusions. Blocks split
// at gas observers and control transfers only.
export function compile(plan,start) {
  const c=plan.code,h=plan.h,fuse=plan.fuse,n=c.length
  const ip=plan.tn
  let T=plan.T,t=ip+4,pc=start,height=0,min=0,max=0,gas=0,last=''
  for(;;) {
    if(t+12>T.length) {
      const next=new Int32Array(Math.max(256,T.length*2))
      next.set(T)
      T=plan.T=next
    }
    if(pc>=n) {
      T[t]=0
      t+=4
      break
    }
    const p=pc,op=c[p],q=next(c,p)
    let hnd=op,x=q,y=0,z=0,count=1,emit=true
    if(isPush(op)) {
      const one=push(c,p),v=tmp[0],b=fuse?c[q]:-1
      if(b===86) { hnd=PUSH_JUMP; x=dest(c,p); count=2 }
      else if(b===87) { hnd=PUSH_JUMPI; x=dest(c,p); y=q+1; count=2 }
      else if(one&&b===1) { hnd=PUSH_ADD; x=v; count=2 }
      else if(one&&b===3) { hnd=PUSH_SUB; x=v; count=2 }
      else if(b===22&&(tmp[0]&tmp[1]&tmp[2]&tmp[3]&tmp[4])===-1&&(tmp[5]|tmp[6]|tmp[7])===0) { hnd=AND_MASK160; count=2 }
      else if(one&&b===22) { hnd=PUSH_AND; x=v; count=2 }
      else if(one&&(b===27||b===28)) {
        // Shifts under 32 bits and whole-limb right shifts get loop-free handlers.
        x=v<0||v>256?256:v
        hnd=x>0&&x<32?(b===27?PUSH_SHL_BITS:PUSH_SHR_BITS):b===28&&x>=32&&x<256&&!(x&31)?PUSH_SHR_LIMBS:b===27?PUSH_SHL:PUSH_SHR
        if(hnd===PUSH_SHR_LIMBS) x>>=5
        count=2
      }
      else if(one&&v>=0&&v<0x7fff0000&&(b===82||b===81)) { hnd=b===82?PUSH_MSTORE:PUSH_MLOAD; x=v; count=2 }
      else if(b===144&&c[q+1]===4) { hnd=PUSH_SWAP1_DIV; x=pool(plan); count=3 }
      else if(one) { hnd=PUSHS; x=v }
      else { hnd=PUSHC; x=pool(plan) }
    } else if(op>=128&&op<=143) {
      hnd=128
      x=op-128
      const b=fuse?c[q]:-1,d=c[p+2]
      if(op===128&&b===145&&(d===2||d===1)) { hnd=d===2?DUP1_SWAP2_MUL:DUP1_SWAP2_ADD; count=3 }
      else if(b===1&&d===81) { hnd=DUP_ADD_MLOAD; count=3 }
      else if(b>=128&&b<=143&&(d===16||d===17||d===20)&&isPush(c[p+3])&&c[next(c,p+3)]===87) {
        hnd=d===16?DUP_DUP_LT_JUMPI:d===17?DUP_DUP_GT_JUMPI:DUP_DUP_EQ_JUMPI
        z=(op-128)|((b-128)<<8)
        x=dest(c,p+3)
        y=next(c,p+3)+1
        count=5
      } else if(op===128&&isPush(b)) {
        const q2=next(c,q),q3=q2+1
        if(c[q2]===20&&isPush(c[q3])&&c[next(c,q3)]===87&&push(c,q)) {
          const v=tmp[0]
          hnd=DUP1_PUSH_EQ_PUSH_JUMPI
          y=dest(c,q3)
          x=v
          z=next(c,q3)+1
          count=5
        }
      }
    } else if(op>=144&&op<=159) {
      hnd=144
      x=op-143
      if(fuse&&op===144&&c[q]===80) { hnd=SWAP1_POP; count=2 }
    } else if(op===80) {
      if(fuse&&c[q]===80) {
        count=2
        while(c[p+count]===80) count++
        hnd=POP_RUN
        x=count
      }
    } else if(op===91) emit=false
    else if(op===88) x=p
    else if(fuse&&(op===21||op===16||op===17||op===20)&&isPush(c[q])) {
      const q2=next(c,q)
      if(c[q2]===87) {
        hnd=op===21?ISZERO_PUSH_JUMPI:op===16?LT_PUSH_JUMPI:op===17?GT_PUSH_JUMPI:EQ_PUSH_JUMPI
        x=dest(c,q)
        y=q2+1
        count=3
      }
    } else if(fuse&&op===81&&isPush(c[q])&&c[next(c,q)]===29&&push(c,q)) {
      const v=tmp[0]
      hnd=MLOAD_PUSH_SAR
      x=v<0||v>256?256:v
      count=3
    }
    let op2=op
    for(let i=0;i<count;i++) {
      op2=c[pc]
      const nd=need[op2]
      if(nd-height>min) min=nd-height
      if(since[op2]>h||nd>1024) min=1025
      height+=delta[op2]
      if(height>max) max=height
      gas+=cost[op2]
      pc=next(c,pc)
    }
    if(emit) {
      T[t]=hnd
      T[t+1]=x
      T[t+2]=y
      T[t+3]=z
      t+=4
      last=hnd>=PUSH_JUMP?names[hnd-256]:''
    }
    if(!op2||op2===85||op2===86||op2===87||op2===90||op2>=240||c[pc]===91||pc-start>=512) {
      if(op2&&op2!==86&&op2!==87&&op2!==243&&op2!==253&&op2!==254&&op2!==255) {
        T[t]=NEXT
        T[t+1]=pc>n?n:pc
        t+=4
      }
      break
    }
  }
  T[ip]=min*8
  T[ip+1]=(1024-max)*8
  T[ip+2]=gas
  const e=slot(plan,start)
  plan.E[e+1]=ip
  plan.tn=t
  plan.last=last
  return ip
}
