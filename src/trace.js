import { readFileSync, openSync, writeFileSync, closeSync } from 'node:fs'

const names = Array(256).fill('INVALID')
function group(start, values) {
  for (const name of values.split(' ')) names[start++] = name
}
group(0, 'STOP ADD MUL SUB DIV SDIV MOD SMOD ADDMOD MULMOD EXP SIGNEXTEND')
group(0x10, 'LT GT SLT SGT EQ ISZERO AND OR XOR NOT BYTE SHL SHR SAR CLZ')
group(0x20, 'KECCAK256')
group(0x30, 'ADDRESS BALANCE ORIGIN CALLER CALLVALUE CALLDATALOAD CALLDATASIZE CALLDATACOPY CODESIZE CODECOPY GASPRICE EXTCODESIZE EXTCODECOPY RETURNDATASIZE RETURNDATACOPY EXTCODEHASH')
group(0x40, 'BLOCKHASH COINBASE TIMESTAMP NUMBER PREVRANDAO GASLIMIT CHAINID SELFBALANCE BASEFEE BLOBHASH BLOBBASEFEE')
group(0x50, 'POP MLOAD MSTORE MSTORE8 SLOAD SSTORE JUMP JUMPI PC MSIZE GAS JUMPDEST TLOAD TSTORE MCOPY')
group(0xf0, 'CREATE CALL CALLCODE RETURN DELEGATECALL CREATE2')
group(0xfa, 'STATICCALL')
group(0xfd, 'REVERT INVALID SELFDESTRUCT')
for (let n = 0; n <= 32; n++) names[0x5f+n] = 'PUSH'+n
for (let n = 1; n <= 16; n++) {
  names[0x7f+n] = 'DUP'+n
  names[0x8f+n] = 'SWAP'+n
}
for (let n = 0; n <= 4; n++) names[0xa0+n] = 'LOG'+n

// Only the CLI's trace paths import this file. Compile a second module from
// the checked-in VM with its trace sites enabled, leaving normal dispatch
// free of recorder calls, conditionals and counter updates.
export async function instrument() {
  const url = new URL('./vm.js', import.meta.url)
  const source = readFileSync(url, 'utf8')
    .replace(/^([ \t]*)\/\/ @trace /gm, '$1')
    .replace(/(\bfrom\s+)(['"])(\.\.?\/[^'"]+)\2/g,
      (_, prefix, quote, path) => prefix + JSON.stringify(new URL(path, url).href))
  if (!source.includes('trace.step(')) throw new Error('Missing VM trace sites')
  const body = 'let trace; export function observe(recorder){ trace=recorder }\n' + source
  return import('data:text/javascript;base64,' + Buffer.from(body).toString('base64'))
}

function word(stack, base) {
  let n = base + 7
  while (n > base && stack[n] === 0) n--
  let value = '0x' + (stack[n] >>> 0).toString(16)
  while (n > base) value += (stack[--n] >>> 0).toString(16).padStart(8, '0')
  return value
}

function top(entries, label) {
  const counts = new Map()
  for (const [id, count] of entries) {
    if (!count) continue
    const name = label(id)
    counts.set(name, (counts.get(name) ?? 0) + count)
  }
  return Array.from(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
}

export class Trace {
  constructor(path) {
    this.fd = path == null ? null : path === '-' ? 1 : openSync(path, 'w')
    this.buffer = ''
    this.steps = this.tier0 = this.dispatches = 0
    this.recent = new Uint32Array(1025)
    this.promotions = this.blocks = this.proofs = this.compileNs = 0
    this.pre = new Float64Array(257)
    this.ops = new Float64Array(256)
    this.trigrams = new Map()
    this.fusions = new Map()
  }

  write(record) {
    this.buffer += JSON.stringify(record) + '\n'
    if (this.buffer.length >= 65536) this.flush()
  }

  flush() {
    if (this.buffer.length) writeFileSync(this.fd, this.buffer)
    this.buffer = ''
  }

  close() {
    try { this.flush() }
    finally { if (this.fd !== 1 && this.fd !== null) closeSync(this.fd) }
  }

  enter(depth) {
    // The sentinel reaches bit 16 after two instructions. Each frame keeps
    // its own prefix so a call resumes its caller's opcode stream.
    this.recent[depth] = 1
  }

  step(pc, op, gas, gasCost, depth, limbs, sp, memSize, refund) {
    if (this.fd !== null) {
      const stack = []
      for (let i = 0; i < sp; i++) stack.push(word(limbs, i * 8))
      this.write({step: this.steps++, pc, op, opName: names[op], gas, gasCost: gasCost ?? 0,
        depth: depth + 1, stack, memSize, refund, tier: 0})
      return
    }
    this.ops[op]++
    this.steps++
    const prev = this.recent[depth]
    const triple = ((prev << 8) | op) & 0xffffff
    this.recent[depth] = prev < 65536 ? triple : 65536 | (triple & 65535)
    if (prev >= 65536) this.trigrams.set(triple, (this.trigrams.get(triple) ?? 0) + 1)
  }

  dispatch(tier, fusion) {
    this.dispatches++
    if (!tier) this.tier0++
    if (fusion) this.fusions.set(fusion, (this.fusions.get(fusion) ?? 0) + 1)
  }

  compiled(lastFusion) {
    this.blocks++
    // A fused static branch terminates a block. Its destination was
    // validated by compile(), even if the condition was false at runtime.
    if (lastFusion.endsWith('JUMP') || lastFusion.endsWith('JUMPI')) this.proofs++
  }

  // A de-fused pass supplies logical steps even on an exceptional block exit.
  // The scheduled replay independently counts dispatches and compilation.
  profile(raw) {
    const o = raw.ops
    const precompile_calls = {}
    for (let id = 1; id <= 256; id++) {
      if (id <= 17 || id === 256) precompile_calls['0x' + id.toString(16).padStart(2, '0')] = this.pre[id]
    }
    return {
      total_evm_ops: raw.steps, total_dispatches: this.dispatches,
      tier0_ops: this.tier0, tier1_ops: raw.steps - this.tier0,
      tier_promotions: this.promotions, blocks_compiled: this.blocks,
      compile_ns: this.compileNs, jumpdest_proofs: this.proofs,
      sload_count: o[0x54], sstore_count: o[0x55], tload_count: o[0x5c], tstore_count: o[0x5d],
      keccak_count: o[0x20], call_count: o[0xf1] + o[0xf2] + o[0xf4] + o[0xfa],
      create_count: o[0xf0] + o[0xf5], log_count: o[0xa0] + o[0xa1] + o[0xa2] + o[0xa3] + o[0xa4],
      precompile_calls, top_opcodes: top(o.entries(), id => names[id]),
      top_fusions: top(this.fusions, id => id),
      top_trigrams: top(raw.trigrams, id => [names[id >>> 16], names[(id >>> 8) & 255], names[id & 255]].join(',')),
    }
  }
}
