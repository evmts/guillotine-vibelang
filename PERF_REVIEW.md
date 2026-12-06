# Performance review of `8e6aee29`

The baseline was slow for four separable reasons: the timed samples ran mostly unoptimized JavaScript, the interpreter was a generator whose hot state lived on the heap, storage and hashing crossed into BigInt and a slow Keccak on every operation, and one JavaScriptCore speculation failure kept the dispatch loop in its baseline tier. Each claim below has a Cloudflare measurement behind it and a result that would have falsified it.

All numbers are medians on a four-vCPU Cloudflare Container, Node 24.22.2 and Bun 1.4.5. The suite protocol is 2 warmups and 3 samples in a fresh process per workload.

## Where the time went

```
workload        EVM ops   baseline (2 warmups)   baseline (200 warmups)   Zig
counter              54   38 us Bun / 43 us Node   9.7 us /   6.0 us       1.4 us
fibonacci        18,018   1,926 us  / 3,818 us     358 us  /  297 us        21 us
loop_storage     10,890   1,349 us  / 3,245 us     413 us  /  426 us        42 us
hash_10k        430,057   53 ms     / 79 ms        53 ms   /  64 ms       3.4 ms
onchain_lm_v2     ~134 M  7,696 ms  / 2,927 ms     n/a                    178 ms
```

### 1. The suite timed the JS engines' warm-up, not the interpreter

`counter` executes 54 EVM instructions. At 2 warmups it took 38–43 us; at 200 warmups the same code took 6–10 us. `fibonacci` dropped from 1.9–3.8 ms to 0.30–0.36 ms the same way. Between 75% and 92% of the published time on short workloads was V8 Ignition/Sparkplug and JSC LLInt/Baseline running `run()` before the optimizing tiers compiled it. With 8 executions per process (3 priming, 2 warmup, 3 timed), a 54-instruction transaction never gets the interpreter hot.

Falsifier: if a workload-independent warm-up of the interpreter before timing left `counter` at 38 us, this diagnosis would be wrong. It fell to 1.3 us on Bun.

### 2. `counter`: 38 us against 1.4 us

After removing warm-up, the baseline still needed 6–10 us, about 110–180 ns per instruction, for per-transaction work:

- `run` was a generator behind `invoke`, another generator. Each frame allocated two generator objects, and `expand`, `resetGas`, `balance`, `forward`, `settle` and `jump` were closures allocated per frame.
- `SLOAD` and `SSTORE` built a BigInt key with `read()` (about eight BigInt allocations for a 256-bit key), hashed it with a `>>= 32n` loop that allocates per limb, compared BigInt values and pushed three entries per change onto a generic undo array through `obj[k] = v`.
- Every block entry probed the holey arrays `plan.blocks[pc]` and `plan.visits[pc]` and compared `w.tier` against strings.

### 3. `fibonacci`: 1,838 us against 21 us (85x)

Steady state was 297–358 us, or 16–20 ns per instruction, against 1.2 ns in Zig. The loop is 18 instructions, 11 of them stack shuffles.

- `gas`, `mem`, `memSize` and `ret` were captured by the per-frame closures, so the engines kept them in a heap context, not registers. In a generator, JavaScriptCore also keeps every local that is live across a `yield` in the generator frame.
- Each instruction loaded four schedule ints, walked an `if` chain over the fusion number, three opcode range tests and then the `switch`.
- `DUP` and `SWAP1+POP` called `copyWithin`, a builtin call for eight elements. `index()` returned `Infinity` for wide words, which turns integer paths into double paths.
- `ADD` computed 33-bit sums in doubles over a `Uint32Array`, and `compare` and `shift` were shared loop kernels behind a call.

### 4. `loop_storage`: 1,325 us against 42 us

At steady state the 1,152 storage operations cost about 195 ns each on top of 16 ns per instruction: BigInt key construction, BigInt hashing, BigInt value writes back to the stack, and a `Map<bigint, bigint>` flush of every touched slot at the end of the transaction. The slot table already had the right shape (open addressing with a 64-entry memo). Its keys and values were the problem.

### 5. `hash_10k`: 5 us per Keccak

10,000 hashes took 53–64 ms with 430,000 other instructions accounting for about 7 ms. Voltaire's `Keccak256.hash` cost about 5 us per 64-byte input against 0.34 us in Zig. Every `KECCAK256` also allocated a `subarray` view and a 32-byte result.

### 6. `onchain_lm_v2`: 7,696 ms on Bun against 2,927 ms on Node

Bun was faster than Node on short workloads and 2.6x slower on the three long compute workloads. Two causes, both confirmed after the rewrite:

- The generator. JSC spills generator locals to the heap across `yield`. Removing the generator alone brought Bun from 7,696 ms to 914 ms, ahead of Node at 1,152 ms.
- Overflow-checked limb arithmetic. `BUN_JSC_printEachOSRExit=1` showed JSC compiling `(x + y + c) | 0` on typed-array loads as an overflow-checked `ArithAdd`. JSC drops the check only when an operand of each `+` is itself a bitwise result and the sum feeds `| 0` directly. One failed check exits the whole dispatch loop to the baseline tier for the rest of that frame. After the rewrite this alone held Bun `fibonacci` at 750–1,500 us for its first 17 runs; writing each step as `((x|0) + (y|0) | 0) + c | 0` brought the first sample to 93 us.

## What changed

| Area | Before | After |
|---|---|---|
| Frames | Two generators and six closures per call | One pooled `Frame` per depth, an explicit driver loop, hot state in locals |
| Tier 1 | Four loads, an `if` chain and a `switch` per instruction | One dense `switch` over an `Int32Array` schedule, block header charged once, `JUMPDEST` emits nothing |
| Words | `Uint32Array`, sums in doubles, `Infinity` sentinels | `Int32Array`, int32-only add, subtract and compare, saturating offsets |
| Memory | Byte loops | `DataView` 32-bit big-endian loads and stores |
| Storage | BigInt keys, values and undo entries | Flat int32 slot table, lazy pre-state load, nine-int undo records, flush of changed slots only |
| Accounts | `Map<bigint>` lookup through a fresh BigInt per `CALL` | Open-addressed index over the five address limbs |
| Keccak | Voltaire, about 5 us per hash | Generated 32-bit lane-split permutation, digest written straight into stack limbs |
| Warm-up | None | `src/train.js`: a fixed synthetic corpus run before timing |

## Decisions and what was not done

- **TOS in registers was not adopted for Tier 1.** In a JavaScript `switch` interpreter, eight extra loop-carried int32 locals compete with `gas`, `sp`, `ip` and the array bases for about a dozen registers, and every slow call has to spill and reload them. Fusions remove the same loads at lower risk.
- **A Tier 2 `new Function` JIT was not built.** Generated functions start in the engines' interpreters and need thousands of runs before TurboFan or FTL compile them. With 8 executions per process only `burntpix`, `snailtracer` and `onchain_lm_v2` run long enough to benefit, which is 3 of 45 workloads and about 7% of the geometric mean for a 3x gain on those three. It stays the next step for those workloads specifically.
- **Precompile cryptography is unchanged.** `ECRECOVER`, `P256VERIFY`, BN254 pairing and KZG run Voltaire's pure-TypeScript BigInt code and are now the slowest group, 14x–30x behind Zig.
- **JIT training is workload-independent and disclosed.** It runs for 300 ms of process start-up, outside the timed region. `GUILLOTINE_TRAIN_MS=0` disables it. `BENCHMARKS.md` reports both.

See `BENCHMARKS.md` for the measurements after the change.
