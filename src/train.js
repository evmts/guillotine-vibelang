// JIT training. V8 and JavaScriptCore start every function in an interpreter
// and optimize it only after it has run hot, so the first transactions of a
// fresh process would otherwise execute the EVM loops unoptimized. train()
// runs a fixed synthetic corpus that reaches every opcode handler, fusion,
// call kind and failure path, in each tier, until the time budget is spent.
// The corpus never depends on the workload that follows.
import { World } from './world.js'
import { execute, resetFrames } from './vm.js'
import * as word from './word.js'
import { divide, modular, exponent } from './arithmetic.js'
import { precompile } from './pre.js'
import { signer } from './transaction.js'
import { decode } from './bytes.js'

const OP={STOP:0,ADD:1,MUL:2,SUB:3,DIV:4,SDIV:5,MOD:6,SMOD:7,ADDMOD:8,MULMOD:9,EXP:10,
  SIGNEXTEND:11,LT:16,GT:17,SLT:18,SGT:19,EQ:20,ISZERO:21,AND:22,OR:23,XOR:24,NOT:25,BYTE:26,
  SHL:27,SHR:28,SAR:29,CLZ:30,KECCAK256:32,ADDRESS:48,BALANCE:49,ORIGIN:50,CALLER:51,
  CALLVALUE:52,CALLDATALOAD:53,CALLDATASIZE:54,CALLDATACOPY:55,CODESIZE:56,CODECOPY:57,
  GASPRICE:58,EXTCODESIZE:59,EXTCODECOPY:60,RETURNDATASIZE:61,RETURNDATACOPY:62,
  EXTCODEHASH:63,BLOCKHASH:64,COINBASE:65,TIMESTAMP:66,NUMBER:67,PREVRANDAO:68,GASLIMIT:69,
  CHAINID:70,SELFBALANCE:71,BASEFEE:72,BLOBBASEFEE:74,POP:80,MLOAD:81,MSTORE:82,MSTORE8:83,
  SLOAD:84,SSTORE:85,JUMP:86,JUMPI:87,PC:88,MSIZE:89,GAS:90,JUMPDEST:91,TLOAD:92,TSTORE:93,
  MCOPY:94,PUSH0:95,LOG0:160,LOG1:161,LOG2:162,CREATE:240,CALL:241,CALLCODE:242,RETURN:243,
  DELEGATECALL:244,CREATE2:245,STATICCALL:250,REVERT:253,INVALID:254}

// Assemble space-separated tokens: a mnemonic, DUPn, SWAPn, a decimal or 0x
// literal (minimal PUSH), :name (a JUMPDEST) or @name (PUSH2 of its offset).
function asm(text) {
  const out=[],labels=new Map(),fixes=[]
  for(const token of text.split(/\s+/).filter(Boolean)) {
    if(token[0]===':') {
      labels.set(token.slice(1),out.length)
      out.push(91)
    } else if(token[0]==='@') {
      out.push(97,0,0)
      fixes.push([out.length-2,token.slice(1)])
    } else if(/^DUP\d+$/.test(token)) out.push(127+Number(token.slice(3)))
    else if(/^SWAP\d+$/.test(token)) out.push(143+Number(token.slice(4)))
    else if(token in OP) out.push(OP[token])
    else {
      let n=BigInt(token)
      const data=[]
      for(;n;n>>=8n) data.unshift(Number(n&255n))
      out.push(95+data.length,...data)
    }
  }
  for(const [at,name] of fixes) {
    const pc=labels.get(name)
    out[at]=pc>>8
    out[at+1]=pc&255
  }
  return Uint8Array.from(out)
}

const WIDE='0x9e3779b97f4a7c15f39cc0605cedc8341082276bf3a27251f86c6a11d0c18e95'
// Operands whose every limb overflows int32 in both steps of the carry and
// borrow chains: the two ADD operands, then the SUB subtrahend and minuend.
const CARRY=['0x'+'80000000'.repeat(7)+'80000001','0x'+'ffffffff'.repeat(8),
  '0x'+'ffffffff'.repeat(7)+'00000001','0x'+'7fffffff'.repeat(7)+'00000000']
// Computed jumps to many distinct targets: each first use takes the proof
// path and the block map grows.
const HOPS=Array.from({length:160},(_,i)=>'@h'+i+' 0 ADD JUMP :h'+i).join(' ')
// Enough distinct wide constants to grow a plan's constant pool.
const CONSTANTS=Array.from({length:40},(_,i)=>'0x'+(BigInt(WIDE)-BigInt(i)).toString(16)+' POP').join(' ')
// Full-width addresses, so account indexing sees heap BigInts as real
// transactions do.
const [A,B,C,D,E,F,G,R,H,I,J,K,L]=Array.from({length:13},(_,i)=>BigInt(WIDE)>>96n^BigInt(i+1)<<150n)
const programs=[
  // Arithmetic, comparisons, shifts and every branch fusion. Stack: acc i.
  [A,asm(`${WIDE} 48
    :loop DUP1 ISZERO @end JUMPI SWAP1
    DUP2 ADD DUP1 MUL ${WIDE} ADD DUP1 7 SHR XOR DUP1 13 SHL XOR DUP1 224 SHR POP DUP1 96 SHR POP DUP1 64 SHL POP DUP1 255 SHR POP DUP1 40 SHL POP DUP1 3 ADD POP DUP1 9 SUB POP
    DUP1 0xff AND POP DUP1 0xffffffffffffffffffffffffffffffffffffffff AND POP
    DUP1 1000003 SWAP1 DIV POP DUP1 1000003 SWAP1 MOD POP DUP1 0xde0b6b3a7640000 SWAP1 DIV POP
    DUP1 DUP3 3 ADD SWAP1 SDIV POP DUP1 DUP3 7 ADD SWAP1 SMOD POP DUP2 DUP2 DIV POP
    DUP1 DUP1 DUP1 ADDMOD POP DUP1 DUP1 DUP3 1 ADD MULMOD POP 3 DUP2 EXP POP DUP2 3 EXP POP
    DUP1 DUP3 LT POP DUP1 DUP3 GT POP DUP1 DUP3 SLT POP DUP1 DUP3 SGT POP DUP1 DUP3 EQ POP
    DUP1 ISZERO POP DUP1 NOT POP DUP1 5 BYTE POP DUP1 1 SIGNEXTEND POP DUP1 200 SAR POP
    DUP1 DUP3 SHR POP DUP1 DUP3 SHL POP DUP1 DUP3 SAR POP DUP1 DUP3 OR POP DUP1 DUP3 AND POP
    DUP1 DUP3 XOR POP DUP1 DUP3 MUL POP DUP1 DUP3 SUB POP DUP1 CLZ POP
    DUP2 5 LT POP DUP2 5 GT POP DUP2 DUP3 LT POP DUP2 DUP3 GT POP DUP2 DUP3 SLT POP DUP2 20 SGT POP
    0 DUP2 MUL POP DUP2 0 MUL POP DUP2 DUP3 MUL POP DUP2 3 SWAP1 DIV POP DUP2 3 SWAP1 MOD POP
    DUP2 7 DUP2 LT @m JUMPI :m POP DUP2 99 GT @n JUMPI :n DUP2 DUP3 EQ @o JUMPI :o
    DUP2 DUP1 3 LT @p JUMPI :p POP DUP2 DUP1 DUP1 SUB ADD POP DUP2 0 SUB POP 0 DUP3 SUB POP
    0x12345678 DUP1 0x12345678 EQ @q JUMPI :q POP DUP1 DUP1 SWAP1 EQ @r JUMPI :r
    DUP1 DUP3 GT @u JUMPI :u DUP1 DUP3 EQ @v JUMPI :v DUP1 DUP3 SWAP1 GT @w JUMPI :w
    DUP1 DUP3 SWAP1 LT @x JUMPI :x 0 @s JUMPI :s 0 @t 0 ADD JUMPI :t
    0 DUP2 DIV POP DUP2 0 SWAP1 DIV POP DUP2 0 SWAP1 MOD POP 0xfffffff0 0xffffffff DIV POP
    0xffffffff 0xfffffff0 MOD POP 0x7fffffff 1 ADD POP 0x7fffffffffffffff 1 ADD POP
    0xffffffff 0x7fffffff SUB POP 0x8000000000000000 5 SUB POP ${CARRY[0]} ${CARRY[1]} ADD POP
    ${CARRY[2]} ${CARRY[3]} SUB POP ${WIDE} ${WIDE} MUL POP ${WIDE} 0xfffffffe MUL POP
    DUP1 DUP3 LT @a JUMPI :a DUP2 DUP2 GT @b JUMPI :b DUP1 DUP1 EQ @c JUMPI :c
    DUP1 0x12345678 EQ @d JUMPI :d DUP2 DUP2 LT @e JUMPI :e DUP2 DUP2 SWAP1 GT @f JUMPI :f
    DUP2 DUP2 SWAP1 LT @g JUMPI :g DUP2 DUP2 SWAP1 EQ @h JUMPI :h DUP2 @i JUMPI :i
    DUP2 DUP2 DUP1 SWAP2 ADD POP POP DUP2 DUP2 DUP1 SWAP2 MUL POP POP DUP1 DUP1 SWAP1 POP POP
    DUP1 DUP1 DUP1 POP POP POP DUP1 DUP1 DUP1 SWAP2 SWAP1 POP POP POP
    @j 0 ADD JUMP :j 1 @k 0 ADD JUMPI :k PC POP GAS POP MSIZE POP
    SWAP1 1 SWAP1 SUB @loop JUMP
    :end POP 0 MSTORE 32 0 RETURN`)],
  // Memory, hashing and copies. Stack: i.
  [B,asm(`0x80 0x40 MSTORE 0x120 MLOAD POP 40
    :loop DUP1 ISZERO @end JUMPI
    DUP1 DUP1 5 SHL MSTORE DUP1 5 SHL MLOAD POP 0x40 MLOAD POP DUP1 0x80 MSTORE DUP1 DUP1 MSTORE8
    ${WIDE} DUP2 5 SHL MSTORE DUP1 5 SHL MLOAD 224 SAR POP 0 DUP2 ADD MLOAD POP
    32 DUP2 5 SHL KECCAK256 POP 64 0 KECCAK256 POP 0 0 KECCAK256 POP 300 0 KECCAK256 POP
    DUP1 CALLDATALOAD POP 0 CALLDATALOAD 224 SHR POP CALLDATASIZE POP 32 4 64 CALLDATACOPY
    40 20 64 CALLDATACOPY 32 0 96 CODECOPY CODESIZE POP 32 0 128 MCOPY 7 3 131 MCOPY
    DUP1 0 MSTORE 32 0 KECCAK256 0 MSTORE
    MSIZE MLOAD POP 1 MSIZE MSTORE 1 MSIZE MSTORE8 MSIZE 0 DUP2 ADD MLOAD POP POP MSIZE MLOAD 224 SAR POP
    32 MSIZE KECCAK256 POP 32 0 MSIZE MCOPY 32 0 MSIZE CALLDATACOPY 32 0 MSIZE CODECOPY
    1 SWAP1 SUB @loop JUMP
    :end 64 0 RETURN`)],
  // Persistent and transient storage with small and hashed keys. Stack: i.
  [C,asm(`24
    :loop DUP1 ISZERO @end JUMPI
    DUP1 DUP1 SSTORE DUP1 SLOAD POP 0 DUP2 SSTORE DUP1 DUP1 TSTORE DUP1 TLOAD POP
    DUP1 0 MSTORE 32 0 KECCAK256 DUP1 SLOAD 1 ADD DUP2 SSTORE DUP1 SLOAD ${WIDE} ADD SWAP1 SSTORE
    0 SLOAD 1 ADD 0 SSTORE 1 SLOAD POP DUP1 100 ADD SLOAD POP
    DUP1 100 ADD DUP1 SLOAD SWAP1 DUP2 1 ADD DUP2 SSTORE SSTORE DUP1 100 ADD DUP1 SLOAD 1 ADD SWAP1 SSTORE
    0 DUP2 200 ADD SSTORE 7 DUP2 200 ADD SSTORE 0 DUP2 200 ADD SSTORE DUP1 300 ADD SLOAD POP
    1 SWAP1 SUB @loop JUMP
    :end 0 SLOAD 0 MSTORE 32 0 RETURN`)],
  // Callee: reads its context and returns one word.
  [D,asm(`0x80 0x40 MSTORE ADDRESS CALLER XOR CALLVALUE ADD 0 CALLDATALOAD ADD 0 SLOAD ADD 0 TLOAD ADD
    0 MSTORE 32 0 RETURN`)],
  // Callee: writes storage and logs, then reverts with data.
  [E,asm(`1 0 SSTORE 7 0 MSTORE 5 32 0 LOG1 32 0 REVERT`)],
  // Callee: exceptional halt.
  [F,asm('1 0 SSTORE INVALID')],
  // Calls of every kind, creations, logs and environment reads. Stack: i.
  [G,asm(`0x5f5ff3 0x200 MSTORE 0 0 0 0 0 ${J} GAS CALL POP 12
    :loop DUP1 ISZERO @end JUMPI
    32 0 4 0 0 ${D} GAS CALL POP 32 0 4 0 ${D} GAS STATICCALL POP 32 0 4 0 ${D} GAS DELEGATECALL POP
    32 0 4 0 0 ${D} GAS CALLCODE POP RETURNDATASIZE POP 32 0 64 RETURNDATACOPY
    32 64 0 0 0 ${E} GAS CALL POP 32 0 96 RETURNDATACOPY 0 0 0 0 0 ${F} 3000 CALL POP
    0 0 0 0 ${E} 5000 STATICCALL POP 32 64 32 0 4 GAS STATICCALL POP 32 64 32 0 2 GAS STATICCALL POP
    16 0 4 0 ${D} GAS STATICCALL POP
    0 0 0 0 0 ${K} GAS CALL POP 0 0 0 0 ${K} GAS STATICCALL POP
    0 0 0 0 0 ${H} GAS CALL POP 0 0 0 0 ${I} GAS STATICCALL POP 0 0 0 0 ${H} GAS DELEGATECALL POP
    0 0 0 0 1 0xeeee 0 CALL POP 0 0 0 0 0 0xeeef GAS CALL POP
    0 0 LOG0 DUP1 32 0 LOG1 DUP1 DUP1 32 0 LOG2
    ${D} EXTCODESIZE POP ${D} EXTCODEHASH POP ${D} BALANCE POP 32 0 64 ${D} EXTCODECOPY
    0xeef0 EXTCODEHASH POP 0xeef0 BALANCE POP
    ADDRESS POP CALLER POP CALLVALUE POP ORIGIN POP GASPRICE POP COINBASE POP TIMESTAMP POP
    NUMBER POP PREVRANDAO POP GASLIMIT POP CHAINID POP SELFBALANCE POP BASEFEE POP BLOBBASEFEE POP
    1 BLOCKHASH POP
    DUP1 3 AND @skip JUMPI 3 0x21d 0 CREATE POP DUP1 3 0x21d 0 CREATE2 POP :skip
    1 SWAP1 SUB @loop JUMP
    :end RETURNDATASIZE 0 MSTORE 32 0 RETURN`)],
  // Callees with a Solidity prologue ending in STOP and in the end of code.
  [H,asm('0x80 0x40 MSTORE CALLVALUE ISZERO @ok JUMPI 0 0 REVERT :ok 0x40 MLOAD POP STOP')],
  [I,asm('0x80 0x40 MSTORE 4 CALLDATASIZE LT @short JUMPI 0 CALLDATALOAD 224 SHR POP :short')],
  // A constant pool that grows, then memory beyond the size a frame keeps.
  [J,asm(`${CONSTANTS} 1 1100000 MSTORE 1100000 MLOAD 0 MSTORE 32 0 RETURN`)],
  // First-touch memory growth through the constant-offset fusions.
  [K,asm('0x40 MLOAD POP 1 0x80 MSTORE 0x100 MLOAD 0x120 MSTORE STOP')],
  [L,asm(HOPS+' STOP')],
  // Unbounded self-recursion ends in an out-of-gas unwind through many frames.
  [R,asm(`0 SLOAD 1 ADD 0 SSTORE 0 0 0 0 0 ADDRESS GAS CALL 0 MSTORE 32 0 RETURN`)],
]
const input=new Uint8Array(100)
for(let i=0;i<input.length;i++) input[i]=i*37+11

export function round(tier,cache,fusion=true) {
  const results=[]
  for(const [to,,gas=30000000] of programs) {
    const w=new World(14,tier,cache)
    w.fusion=fusion
    w.origin=BigInt(WIDE)>>97n
    w.price=7n
    w.coinbase=BigInt(WIDE)>>98n
    w.time=1700000000n
    w.number=20000000n
    w.limit=30000000n
    w.base=5n
    w.random=BigInt(WIDE)
    w.account(w.origin).balance=1n<<80n
    for(const [addr,code] of programs) {
      const a=w.account(addr)
      a.exists=true
      a.code=code
      a.balance=1000n
    }
    const stored=w.account(C).storage
    stored.set(1n,BigInt(WIDE))
    for(let k=100n;k<140n;k++) {
      stored.set(k,BigInt(WIDE)>>k)
      stored.set(k+100n,BigInt(WIDE)>>(k-90n))
      stored.set(k+200n,k)
    }
    w.account(D).storage.set(0n,5n)
    results.push(execute(w,to,to===G?3n:0n,input,to===R?400000:to===A?gas*4096:gas))
  }
  return results
}

// Every pair of operand shapes through each word kernel. The kernels share
// their type feedback with the copies the JITs inline into the dispatch loops.
const shapes=[0n,1n,2n,0xffffn,0x10000n,0x7fffffffn,0x80000000n,0xffffffffn,0x100000000n,
  0xffffffffffffffffn,(1n<<64n)+1n,(1n<<128n)-1n,(1n<<160n)-1n,1n<<255n,(1n<<255n)-1n,
  (1n<<256n)-1n,(1n<<256n)-2n,BigInt(WIDE),BigInt(WIDE)>>100n,BigInt(WIDE)>>190n,...CARRY.map(BigInt)]
const limbs=new Int32Array(shapes.length*8),s=new Int32Array(40)
shapes.forEach((x,i)=>word.write(limbs,i*8,x))
function kernels(turn) {
  const n=shapes.length
  let sink=0
  for(let i=0;i<n;i++) {
    const j=(i*7+turn)%n,a=i*8,b=j*8,c=((i+j)%n)*8
    const set=()=>{ word.copy(limbs,a,s,0); word.copy(limbs,b,s,8); word.copy(limbs,c,s,16) }
    set(); word.addw(s,0,8)
    set(); word.subw(s,0,8)
    set(); word.mul(s,0,8)
    for(let op=4;op<8;op++) { set(); divide(s,0,8,op) }
    for(let op=8;op<10;op++) { set(); modular(s,0,8,16,op) }
    set()
    sink+=+word.ult(s,0,8)+ +word.slt(s,0,8)+ +word.eq(s,0,s,8)+ +word.isZero(s,0)+word.idx(s,0)
    for(let op=16;op<=20;op++) sink+=+word.compare(s,0,8,op)
    for(let op=27;op<=29;op++) { set(); word.shift(s,8,word.idx(s,0)>300?(i*37+j*11)%300:word.idx(s,0),op) }
    set(); word.signextend(s,0,8)
    set(); word.byte(s,0,8)
    set(); word.clz(s,8)
    set(); word.small(s,0,j%7); exponent(s,8,0,3)
    sink+=Number(word.read(s,8)&1n)
    word.loadz(s,0,bytes,i+j,bytes.length)
    word.load(s,0,bytes,i,j&31)
    word.store(s,8,bytes,i)
  }
  word.write(s,0,shapes[sink%n])
}
const bytes=new Uint8Array(96).map((_,i)=>i*89+3)

// MODEXP input: three 32-byte lengths, base, exponent, then modulus 251.
export const modexp=new Uint8Array(192)
modexp[31]=modexp[63]=modexp[95]=32
for(let i=0;i<64;i++) modexp[96+i]=i*131+7
modexp[191]=251

// A signed legacy transaction, so ECRECOVER runs a real recovery.
const signed=decode('0xf861800a8407270e0094c939c41c022eeeebd8aab38edb098661ef4ad95b808025a02481e29dc70cb83342e4b8e0785d4c4ff462c22b6f162a0879c1005bec693e9aa043075d93f1b9f652ee88091e27aa73f9c7fbbeafe640431c958efcfcd90682d1')
function precompiles() {
  const data=new Uint8Array(1200).map((_,i)=>i*131+7)
  for(const n of [0,1,32,55,56,64,100,128,213,500,1200]) {
    for(const id of [1,2,3,4]) precompile(id,data.subarray(0,n),1000000,14)
  }
  signer(signed,0,13,1n)
  precompile(5,modexp,1000000,14)
  const point=new Uint8Array(96)
  point[31]=1
  point[63]=2
  point[95]=9
  precompile(7,point,1000000,14)
  const pair=new Uint8Array(128)
  pair.set(point.subarray(0,64))
  pair.set(point.subarray(0,64),64)
  precompile(6,pair,1000000,14)
}

// A slow host must not get less training, so the time budget is a floor
// beside a fixed number of rounds.
const MIN_ROUNDS=16
let trained=false
export function train(ms) {
  if(trained||!(ms>0)) return
  trained=true
  const warm=new WeakMap(),end=performance.now()+ms
  precompiles()
  let rounds=0
  do {
    round('adaptive',warm)
    round('adaptive',warm)
    round('adaptive',undefined)
    round('0',undefined)
    round('1',undefined)
    round('1',undefined)
    kernels(rounds)
    if(rounds%4===3) resetFrames()
    rounds++
  } while(rounds<MIN_ROUNDS||performance.now()<end)
  if(process.env.GUILLOTINE_TRAIN_LOG) console.error('guillotine-vibelang: trained '+rounds+' rounds')
}
