# `evmts/guillotine-vibelang` — Agent Instructions

Open-source **VibeLang (`.vibe`) + Pure JavaScript / TypeScript (`voltaire-effect`)** implementation of the **Guillotine EVM interpreter** — **100% pure JS/TS with ZERO FFI to Zig, C, Rust, Wasm, or N-API native bindings**, engineered to be the fastest pure-JS EVM on Earth!

## Hard Rules
1. **PURE JAVASCRIPT / TYPESCRIPT ONLY — ZERO FFI:**
   - **STRICTLY FORBIDDEN:** No `bun:ffi`, no Zig FFI, no C/N-API addons, no `.node` binaries, no `.wasm` modules for the EVM or precompiles, no `node:crypto` native C bindings if avoidable (prefer pure JS/TS from `voltaire-effect` / `@tevm/voltaire` TypeScript implementations — NEVER import `@tevm/voltaire/native`!).
   - Written in **VibeLang (`.vibe`)** + TypeScript using **`voltaire-effect` / `effect`** for domain services, typed errors, brands, and Effect boundaries, while keeping the inner Tier 0 / Tier 1 execution loops hyper-optimized monomorphic V8/JSC JavaScript over flat TypedArrays!
2. **Cloudflare Containers ONLY (`./scripts/cf_run.sh`):** NEVER install/build/run EEST locally on the Mac!
3. **Use `jj` ONLY (never raw `git`):** Commit and push directly to `main` via `jj` after every verified milestone.
4. **README Notice (REQUIRED):** Near the top of `README.md`, clearly state that `guillotine-vibelang` passes all official Ethereum state tests (66,652/66,652 EEST `tests@v21.0.3`, Frontier–Osaka), is 100% pure JavaScript/TypeScript with zero FFI, is primarily used as an experimental cross-language testbed to help improve the official Zig Guillotine EVM (`https://github.com/evmts/guillotine`), and anyone is welcome to fork it.
5. **Cross-Fleet Knowledge & Canonical Tracing:** Read `/tmp/guillotine-cf/FLEET_BOARD.md` completely! Implement BOTH `--trace <path|->` (EIP-3155 NDJSON) and `--trace-profile <path|->` (structured performance/fusion JSON) in `guillotine-vibelang-bench` with ZERO overhead when disabled.

## References & Environment
- **Local VibeLang & Voltaire-Effect Reference:** `/Users/williamcory/vibelang/`, `/Users/williamcory/tevm-effect/`, `/Users/williamcory/voltaire/skills/voltaire-effect/`, `/Users/williamcory/voltaire/packages/voltaire-ts/`.
- **Zig Guillotine Reference:** `/Users/williamcory/Guillotine/`.
- **Cloudflare Environment:** Node 24 + Bun + pre-cached `vibelang`, `vibelang-runtime`, `effect`, `voltaire-effect`, `@tevm/voltaire` in `/opt/vibelang/pkg/node_modules`.
- **JS/V8/JSC Speed-of-Light Best Practices:**
  - Keep ALL hot interpreter state in flat TypedArrays (`Uint32Array` / `Int32Array` / `Float64Array` / `BigUint64Array` / `Uint8Array`) — ZERO object/BigInt allocations inside the hot loop!
  - Represent 256-bit stack words as 8×`uint32` or 4×`uint32`+SMI / 4×`uint64` in a flat pre-allocated `Uint32Array(1024 * 8)` (avoiding JS `BigInt` heap allocations on `ADD`, `SUB`, `AND`, `OR`, `XOR`, `LT`, `GT`, `EQ`, `SHL`, `SHR`, `DUP`, `SWAP`, `PUSH`, `MLOAD`, `MSTORE` — benchmark `Uint32Array` 8×32-bit vs `BigInt` and pick whichever crushes V8/JSC JIT!).
  - Monomorphic switch dispatch over dense `Int32Array` Tier 1 schedule with basic-block gas + stack batching, static jump resolution, and superinstruction fusions (`PUSH+ADD/SUB/MUL/AND/SHL/SHR/MSTORE/MLOAD`, `MLOAD+PUSH+SAR`, `DUP+ADD+MLOAD`, `DUP1+SWAP2+MUL`, `ISZERO+PUSH+JUMPI`, `LT/GT/EQ+PUSH+JUMPI`, `AND_MASK160`, `SWAP1+POP`).
  - Test BOTH Node 24 (V8 TurboFan/Maglev) and Bun (JavaScriptCore FTL) on Cloudflare and report both in `BENCHMARKS.md`, using the faster JS runtime for `guillotine-vibelang-bench`!

## Milestones
1. Complete VibeLang + pure-TS/voltaire-effect Guillotine EVM + unit tests passing on Cloudflare (verify `vibelang` compiles cleanly with zero FFI!).
2. Parallel worker-thread `guillotine-vibelang-eest` runner passing **66,652 / 66,652** EEST `tests@v21.0.3` Frontier–Osaka cases on Cloudflare (adaptive + forced Tier 0 + forced Tier 1).
3. `guillotine-vibelang-bench` CLI (wrapper executable script) with exact JSON contract + `--trace` + `--trace-profile`, verified at **90 / 90 exact parity** vs Zig `/tmp/bins/guillotine-compare`.
4. Aggressive pure-JS/V8/JSC optimization + `BENCHMARKS.md` + `README.md` pushed to `main` via `jj`.
