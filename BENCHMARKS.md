# Guillotine VibeLang benchmarks

The benchmark runs in a four-vCPU Cloudflare Container with Node 24.22.2 (V8), Bun 1.4.5 (JavaScriptCore) and the Zig reference `guillotine-compare` at `cbf0abf`. The programs run as separate processes. Only the test harness starts the Zig executable.

## Reproduce

```sh
NEED_BENCH=1 ./scripts/cf_run.sh 'node scripts/compare.js'
./scripts/cf_run.sh 'node scripts/words.js && bun scripts/words.js'
NEED_BENCH=1 ./scripts/cf_run.sh './guillotine-vibelang-bench --workload /tmp/workloads/counter.json --trace -'
NEED_BENCH=1 ./scripts/cf_run.sh './guillotine-vibelang-bench --workload /tmp/workloads/factorial.json --mode cold --trace-profile -'
```

For a single runtime, set `RUNTIMES=node` or `RUNTIMES=bun` inside the container before `node scripts/compare.js`. The CLI wrapper accepts `GUILLOTINE_RUNTIME=node` or `GUILLOTINE_RUNTIME=bun`. The harness compares the workload name, success flag, gas consumed, and every byte of output. It exits nonzero on a mismatch or an incomplete fixture set.

## Suite of 45 workloads

The harness rotates the order of the three engines. Each workload runs in a fresh process per mode and engine. It requests two warmup runs and three timed samples. Every sample starts from the same account state. The JS timer covers execution and refund settlement, excluding process startup, JSON parsing, state setup, and result serialization. Cold samples start with an empty schedule cache. Warm samples retain code and schedules after three priming calls. Both modes retain the runtime’s JIT state within each process.

The tables report medians in nanoseconds. Aggregate times are geometric means of the 45 medians. Speed relative to Zig is the Zig time divided by the JS time. Short workloads are sensitive to runtime warmup and shared-host variance. Three samples give a quick comparison with limited precision.

Cloudflare jobs `b6e5f4aaad0944799cf5064e` (warm) and `ab59271979160963551b4261` (cold) ran on 2026-12-06 UTC. Each runtime matched Zig on all 90 workload and mode pairs. The two modes ran in separate containers.

| Runtime | Warm (ns) | Cold (ns) | Warm speed relative to Zig | Cold speed relative to Zig |
|---|---:|---:|---:|---:|
| Zig | 30,701.2 | 35,366.1 | 1.00000× | 1.00000× |
| Node 24.22.2 | 1,449,765.0 | 1,565,530.0 | 0.02118× | 0.02259× |
| Bun 1.4.5 | 1,257,881.9 | 1,557,239.2 | 0.02441× | 0.02271× |

**The wrapper defaults to Bun 1.4.5.** Its warm geometric mean was 13.2% lower than Node’s. Cold results were within 0.6% of each other. Node was faster on the two most expensive compute workloads, `onchain_lm_v2` and `snailtracer`, in both modes. Zig was faster than either JavaScript runtime on every workload.

<details>
<summary>All 45 per-workload medians (ns)</summary>

| Workload | Gas | Warm Zig | Warm Node | Warm Bun | Cold Zig | Cold Node | Cold Bun |
|---|---:|---:|---:|---:|---:|---:|---:|
| `aggregation_router_v6` | 321,324 | 125,710 | 3,848,379 | 2,951,089 | 317,887 | 3,768,965 | 6,167,925 |
| `airdrop` | 23,435 | 1,070 | 82,700 | 102,849 | 1,632 | 73,531 | 127,791 |
| `balancer_vault` | 77,348 | 32,840 | 1,741,390 | 1,131,940 | 73,560 | 2,304,487 | 2,300,832 |
| `bswap64` | 21,986 | 1,740 | 94,610 | 51,670 | 1,052 | 98,308 | 149,395 |
| `bswap64_opt` | 21,836 | 1,520 | 77,670 | 112,880 | 1,012 | 105,158 | 123,626 |
| `burntpix` | 92,399,448 | 26,349,629 | 457,599,503 | 494,353,171 | 24,415,633 | 412,468,936 | 325,422,703 |
| `cold_large_contract` | 21,036 | 500 | 18,470 | 37,030 | 731 | 33,651 | 47,311 |
| `counter` | 43,363 | 1,410 | 64,930 | 38,440 | 1,292 | 66,019 | 54,862 |
| `curve_3pool` | 55,057 | 11,030 | 1,688,970 | 1,000,570 | 19,409 | 1,412,880 | 1,129,245 |
| `curve_stableswap` | 157,780 | 34,550 | 4,808,949 | 2,284,380 | 38,989 | 1,639,299 | 2,620,842 |
| `curve_tricrypto2` | 100,307 | 32,840 | 1,347,170 | 1,391,760 | 73,771 | 1,434,062 | 2,140,512 |
| `deep_call_revert` | 745,513 | 17,320 | 790,040 | 314,989 | 136,455 | 650,316 | 256,835 |
| `entry_point_v0_7` | 251,245 | 162,020 | 5,599,939 | 4,081,139 | 188,443 | 6,480,543 | 3,991,248 |
| `erc20_transfer` | 13,529,850 | 7,356,340 | 140,289,671 | 139,356,662 | 5,362,296 | 160,542,977 | 134,169,978 |
| `factorial` | 87,203 | 13,449 | 2,840,350 | 1,503,300 | 9,785 | 2,536,445 | 1,638,688 |
| `fiat_token` | 23,445 | 930 | 46,630 | 94,760 | 801 | 88,142 | 100,100 |
| `fibonacci` | 84,203 | 21,620 | 3,569,949 | 1,838,700 | 14,061 | 4,154,463 | 1,518,588 |
| `hash_10k` | 2,572,907 | 3,442,390 | 71,691,526 | 54,911,847 | 3,148,514 | 53,189,235 | 41,342,500 |
| `loop_arithmetic` | 154,141 | 61,980 | 2,033,930 | 2,853,780 | 51,857 | 2,040,181 | 5,997,158 |
| `loop_create2_deploy` | 1,103,743 | 66,480 | 1,300,840 | 2,198,850 | 70,525 | 1,894,262 | 1,780,061 |
| `loop_keccak_unique` | 199,200 | 575,850 | 11,521,089 | 9,574,190 | 638,929 | 10,518,262 | 7,988,415 |
| `loop_memory` | 143,910 | 38,810 | 1,474,460 | 2,029,820 | 35,012 | 5,469,967 | 1,887,873 |
| `loop_staticcall` | 68,576 | 23,280 | 1,097,500 | 1,118,220 | 19,470 | 933,991 | 2,913,511 |
| `loop_storage` | 427,409 | 42,180 | 2,912,309 | 1,325,449 | 51,858 | 1,339,109 | 1,337,777 |
| `loop_transient_storage` | 540,116 | 84,940 | 2,714,740 | 2,769,880 | 68,152 | 2,556,986 | 2,623,406 |
| `onchain_lm_v2` | 456,640,284 | 178,195,399 | 2,927,150,506 | 7,695,921,682 | 135,931,751 | 2,481,986,626 | 6,523,834,678 |
| `precompile_bls12_381` | 29,320 | 3,380 | 137,030 | 102,220 | 2,964 | 127,121 | 116,675 |
| `precompile_bn254_pairing` | 140,120 | 542,230 | 35,159,278 | 14,256,199 | 482,504 | 33,862,557 | 14,868,088 |
| `precompile_ecrecover` | 25,676 | 28,100 | 2,134,430 | 1,056,330 | 22,443 | 2,069,915 | 820,020 |
| `precompile_kzg` | 73,988 | 930,130 | 33,268,288 | 14,503,649 | 1,123,976 | 35,950,260 | 16,459,065 |
| `precompile_modexp` | 3,699,628 | 1,386,290 | 10,358,010 | 2,570,800 | 1,118,167 | 8,497,970 | 1,895,553 |
| `precompile_p256verify` | 30,460 | 60,530 | 2,518,900 | 985,910 | 39,659 | 2,384,478 | 904,426 |
| `precompile_sha256` | 61,900 | 1,140 | 51,230 | 30,260 | 1,191 | 241,152 | 286,429 |
| `push0_proxy` | 23,652 | 570 | 21,300 | 26,920 | 511 | 42,394 | 27,671 |
| `seaport` | 24,051 | 1,620 | 82,840 | 102,471 | 1,121 | 101,682 | 130,076 |
| `snailtracer` | 205,087,902 | 36,451,777 | 708,513,568 | 1,694,138,179 | 34,839,604 | 599,931,203 | 1,291,446,338 |
| `succinct_staking` | 49,735 | 7,360 | 554,639 | 570,490 | 17,857 | 767,021 | 665,649 |
| `uniswap_v2_pair` | 23,568 | 930 | 89,180 | 70,050 | 1,002 | 87,161 | 274,962 |
| `uniswap_v3_pool` | 79,765 | 15,160 | 1,499,910 | 612,860 | 11,407 | 1,000,251 | 698,187 |
| `uniswap_v4_pool_manager` | 100,521 | 8,760 | 728,030 | 1,394,510 | 6,761 | 607,452 | 982,283 |
| `univ2_router` | 22,601 | 1,570 | 103,690 | 130,700 | 1,412 | 196,846 | 148,323 |
| `universal_router` | 116,932 | 35,070 | 2,038,420 | 1,268,710 | 1,971,097 | 2,453,291 | 2,567,913 |
| `usdc_proxy` | 25,644 | 1,500 | 60,940 | 79,300 | 1,623 | 93,891 | 258,258 |
| `usdt` | 41,285 | 4,140 | 437,080 | 328,590 | 4,748 | 316,465 | 433,721 |
| `weth` | 51,318 | 2,440 | 177,570 | 579,320 | 2,254 | 205,618 | 580,440 |

</details>

## Stack arithmetic

Cloudflare job `725dde6d3de2ccbefac15215` compared the live 8×32-bit kernels with an array of BigInts. Each cell is the median time in nanoseconds for **one whole sequence** over nine batches of 500,000 iterations after three warmup batches. The two ADDs form a dependency chain with 256-bit wraparound. The mixed sequence shifts the second word right by five bits. The script checks the final words against the BigInt implementation and independently verifies 50,000 products per runtime.

| Runtime | Sequence | Uint32Array | BigInt[] |
|---|---|---:|---:|
| Node 24.22.2 | ADD ADD | 52.43 | 147.89 |
| Node 24.22.2 | ADD ADD SHR | 61.42 | 181.22 |
| Bun 1.4.5 | ADD ADD | 66.30 | 118.05 |
| Bun 1.4.5 | ADD ADD SHR | 85.76 | 113.05 |

## Tracing

`--trace` runs one de-fused transaction and streams a pre-op NDJSON record per instruction followed by a summary. The stack is bottom to top. Dynamic costs use the static portion available before execution. `--trace-profile` times an ordinary execution and checks it against separate instrumented replays. One replay counts scheduled dispatches, compilations and fusions. A Tier 0 replay counts logical operations and per-frame trigrams even when a scheduled block fails its entry guard. The normal VM contains only comments at instrumentation sites.

Cloudflare job `feababcda3b50ca62668bc15` passed the C++ fleet leader’s canonical trace contract tests and the five local CLI tests on both runtimes. Job `0bd348969c614ed558e47ec0` streamed all 18,018 `factorial` steps on each runtime and recorded 1,316 logical instructions in 1,054 warm dispatches for `deep_call_revert`.

## Verification after optimization

| Cloudflare check | Result | Job |
| --- | ---: | --- |
| EEST adaptive | 66,652/66,652 | `6ed7026c81542c36164ca493` |
| EEST Tier 0 | 66,652/66,652 | `2c971c6e1d8d40e4c5d406ac` |
| EEST Tier 1 | 66,652/66,652 | `87cf0593dd22c6334a931f3d` |
| VibeLang check and build, Node and Bun tests | 29/29 each | `d2ee57f3cae6ca1b0bf2a77f` |
| Default Bun CLI tests | 5/5 | `bbedbba6f66743b8e620f28a` |

Node unit tests ran with native add-ons disabled and WebAssembly unavailable. The cached C++ reference executable lacked trace support, so the trace comparison used the fleet's contract tests. The Zig execution comparison used the reference binary directly.
