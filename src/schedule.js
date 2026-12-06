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
export const names=['','PUSH_ADD','PUSH_SUB','PUSH_MUL','PUSH_AND','PUSH_OR','PUSH_SHL','PUSH_SHR',
  'PUSH_MSTORE','PUSH_MLOAD','PUSH_JUMP','PUSH_JUMPI','SWAP1_POP','DUP_ADD_MLOAD',
  'DUP1_SWAP2_MUL','DUP1_SWAP2_ADD','MLOAD_PUSH_SAR','ISZERO_PUSH_JUMPI','LT_PUSH_JUMPI',
  'GT_PUSH_JUMPI','EQ_PUSH_JUMPI','AND_MASK160','POP_RUN','PUSH_SWAP1_DIV',
  'DUP_DUP_LT_JUMPI','DUP_DUP_GT_JUMPI','DUP_DUP_EQ_JUMPI']
const pair={1:1,3:2,2:3,22:4,23:5,27:6,28:7,82:8,81:9,86:10,87:11}
const guard={21:17,16:18,17:19,20:20}
function fusion(c,p) {
  const op=c[p],q=next(c,p),b=c[q]
  if(op>=95&&op<=127) {
    if(op===115&&b===22) {
      let i=p+1
      while(i<q&&c[i]===255) i++
      if(i===q) return 21
    }
    if(b===144&&c[q+1]===4) return 23
    return pair[b]||0
  }
  if(op>=128&&op<=143&&b>=128&&b<=143&&c[p+3]>=95&&c[p+3]<=127&&c[next(c,p+3)]===87) {
    const cmp=c[p+2]
    if(cmp===16||cmp===17||cmp===20) return guard[cmp]+6
  }
  if(op===144&&b===80) return 12
  if(op>=128&&op<=143&&b===1&&c[q+1]===81) return 13
  if(op===128&&b===145) return c[q+1]===2?14:c[q+1]===1?15:0
  if(b>=95&&b<=127) {
    const d=c[next(c,q)]
    if(op===81&&d===29) return 16
    if(d===87) return guard[op]||0
  }
  if(op===80&&b===80) return 22
  return 0
}
// Static gas and stack checks cover every constituent opcode, including
// transient growth inside fusions. Split at observers and control transfers.
export function compile(c,start,h,fuse=true) {
  const items=[0,0,0]
  let pc=start,height=0,min=0,max=0,gas=0
  while(pc<c.length) {
    const p=pc, f=fuse?fusion(c,p):0
    let count=f===0?1:f>=24?5:f>=13&&f<=20||f===23?3:2
    if(f===22) while(c[p+count]===80) count++
    let op
    for(let i=0;i<count;i++) {
      op=c[pc]
      min=Math.max(min,need[op]-height)
      if(since[op]>h||need[op]>1024) min=1025
      height+=delta[op]
      max=Math.max(max,height)
      gas+=cost[op]
      pc=next(c,pc)
    }
    // Resolve static branches and immediate shifts once per block. An
    // invalid target is exceptional only when the branch is taken.
    let operand=0
    if(f===10||f===11||f>=16&&f<=20||f>=24) {
      const push=p+(f>=24?3:f>=16?1:0)
      for(let i=push+1;i<pc-1;i++) operand=Math.min(0x7fffffff,operand*256+c[i])
      if(f!==16&&!validJump(c,operand)) operand=-1
    }
    items.push(c[p],operand,pc,f)
    if(!op||op===85||op===86||op===87||op===90||op>=240||c[pc]===91||pc-start>=512) break
  }
  items[0]=min
  items[1]=max
  items[2]=gas
  return Int32Array.from(items)
}
