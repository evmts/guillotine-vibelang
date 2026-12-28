# guillotine-vibelang

**guillotine-vibelang passes all 66,652/66,652 official Ethereum state tests** in EEST `tests@v21.0.3` from Frontier through Osaka in adaptive mode, forced Tier 0 and forced Tier 1. The interpreter and precompiles are **100% pure JavaScript/TypeScript with zero FFI**. VibeLang compiles the Effect service to JavaScript.

This project is primarily an experimental cross-language testbed to help improve the [official Zig Guillotine EVM](https://github.com/evmts/guillotine). Anyone is welcome to fork it under the MIT license.

## Verification

Run from the repository root with the fleet's Cloudflare runner. The toolchain cache is optional.

```sh
./scripts/cf_run.sh 'bun run check && bun run test'
NEED_EEST=1 ./scripts/cf_run.sh './guillotine-vibelang-eest --tier all --expect 66652'
```

The worker pool checks signed transactions, exception categories, post-state trie roots and log hashes. Use `--tier adaptive`, `--tier 0` or `--tier 1` to isolate one execution path. For a subset, replace the full count assertion with `--filter <substring>`.

## Using the interpreter

`src/index.vibe` compiles to ESM with typed Effect services and declarations. `call` executes an isolated zero-value call including intrinsic gas. `executeMessage` accepts an execution gas budget after intrinsic charges and uses a caller-provided `State`. Create one `World` per transaction. Its accounts, undo records, warm accesses, transient slots, refund and logs belong to that transaction. The transaction runner in `src/transaction.js` shows fee settlement and authorization processing.

```js
import * as Effect from 'effect/Effect'
import { call, Chain } from './dist/index.js'

const result = Effect.runSync(Effect.provideService(call({
  from: new Uint8Array(20),
  to: Uint8Array.from([...new Uint8Array(18), 1, 1]),
  code: Uint8Array.of(0x60, 42, 0x5f, 0x52, 0x60, 32, 0x5f, 0xf3),
  data: new Uint8Array(),
  gas: 50000,
}), Chain, {fork: 14, tier: 'adaptive'}))
// result.ok is true and result.out holds the 32-byte encoding of 42.
```

Fork IDs are chronological from Frontier (0) to Osaka (14), as enumerated in `src/eest.js`. The public service uses `voltaire-effect` address brands at compile time. The cached version targets Effect 3 at runtime, so the service uses Effect 4 directly and imports pure TypeScript crypto from `@tevm/voltaire`. KZG verification uses BLS12-381 field operations, MSM and a shared pairing. The VM never calls the package's Wasm KZG backend.

## Execution and tracing

Tier 0 executes raw bytecode and checks jump destinations locally. Adaptive execution compiles a block on its third entry. Tier 1 runs one dense `switch` over an `Int32Array` schedule with batched gas and stack checks, resolved static branches and fused instructions. Warm samples reuse schedules for immutable bytecode within a fork and fusion policy. The interpreter drives nested frames from an explicit loop over pooled frame objects, without generators or host recursion.

Each frame has a reusable 1,024-word stack of eight int32 limbs per word and a growing byte array for memory, read and written through a `DataView`. Add, subtract and compare use int32 operations only. Storage lives in a flat int32 slot table per transaction with an int32 undo journal, and accounts resolve through an index over their address limbs. Keccak-256 is a generated 32-bit lane-split permutation in `src/keccak.js` that writes the digest into stack limbs. BigInt remains at the edges: balances, nonces, block context, the first load and final flush of a storage slot, and the Voltaire precompiles. Calls, logs, returns and memory growth can allocate.

The benchmark CLI trains the JavaScript JITs before timing by running the fixed corpus in `src/train.js`. Library users who want the same start-up behavior can import `train` from the package root and call `train(ms)`, which blocks until training finishes. [PERF_REVIEW.md](PERF_REVIEW.md) explains the design and what was measured.

```sh
NEED_BENCH=1 ./scripts/cf_run.sh './guillotine-vibelang-bench --workload /tmp/workloads/factorial.json --mode warm'
NEED_BENCH=1 ./scripts/cf_run.sh './guillotine-vibelang-bench --workload /tmp/workloads/factorial.json --trace -'
NEED_BENCH=1 ./scripts/cf_run.sh './guillotine-vibelang-bench --workload /tmp/workloads/factorial.json --mode cold --trace-profile -'
NEED_BENCH=1 ./scripts/cf_run.sh 'node scripts/compare.js'
```

Both trace flags accept a file path or `-` for stdout. `--trace` runs once and emits pre-op NDJSON modeled on EIP-3155 followed by a summary. Differences from EIP-3155 include: `gas` and `gasCost` are JSON numbers instead of hex strings, steps omit `returnData`, and the summary omits `stateRoot` and uses `success`, `gas_used` and `output_hex` instead of `pass`, `gasUsed` and `output`. Adapt the output before passing it to a strict EIP-3155 consumer. Gas cost reports the static charge, with zero for fully dynamic costs. `--trace-profile` measures an ordinary execution and independently replays scheduled dispatches and unfused logical opcodes. Trace sites are comments in the timed interpreter. Only the trace CLI loads the instrumented copy.

## Benchmark results

Both runtimes matched Zig exactly in **90/90 comparisons** across 45 workloads in warm and cold modes. Bun 1.4.5 is the benchmark default. Set `GUILLOTINE_RUNTIME=node` to use Node 24.22.2. The table shows geometric means of per-workload median execution times in 4-vCPU Cloudflare Containers, with two warmups and three samples per workload, after the CLI's untimed JIT training.

| Runtime | Warm | Cold |
| --- | ---: | ---: |
| Bun 1.4.5 | 0.162 ms | 0.200 ms |
| Node 24.22.2 | 0.348 ms | 0.470 ms |
| Zig Guillotine `cbf0abf` | 0.0329 ms | 0.0400 ms |

Bun runs the suite at about one fifth of Zig's speed in both modes. Zig won all 45 warm workloads and 43 of 45 cold workloads. With `GUILLOTINE_TRAIN_MS=0` the same suite runs at 0.03×–0.04× of Zig, because three samples do not warm a JavaScript JIT. See [BENCHMARKS.md](BENCHMARKS.md) for the measurements, the host variance and reproduction commands.

## Checking documented behavior

The [compiled service test](test/api.test.js) runs bytecode that returns 42. A second call with only 20,000 gas fails with `InvalidCall`. The tests run under Node with native add-ons disabled and again under Bun. If the toolchain archive is missing, the wrapper installs dependencies from the project manifest in the container.

Run the selected checks in a Cloudflare Container from the repository root.

```sh
./scripts/cf_run.sh 'bun run check && bun run test'
```

Update this page in the same change as a [linked test](.smithers/doc-tests.json). The [Smithers check](https://github.com/smithersai/action/blob/201f5da6e2334d60b13ad220f33c391a5403cbab/docs/impact.md) on GitHub checks that dependency. Compilation and test execution stay in Cloudflare.
