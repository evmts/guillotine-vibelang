# Guillotine VibeLang benchmarks

The benchmark runs in a four-vCPU Cloudflare Container with Node 24.22.2 (V8), Bun 1.4.5 (JavaScriptCore) and the Zig reference `guillotine-compare` at `cbf0abf`. The programs run as separate processes. Only the test harness starts the Zig executable.

## Reproduce

```sh
NEED_BENCH=1 ./scripts/cf_run.sh 'node scripts/compare.js warm'
NEED_BENCH=1 ./scripts/cf_run.sh 'node scripts/compare.js cold'
NEED_BENCH=1 ./scripts/cf_run.sh 'GUILLOTINE_TRAIN_MS=0 node scripts/compare.js'
NEED_BENCH=1 ./scripts/cf_run.sh './scripts/jit_exits.sh fibonacci'
NEED_BENCH=1 ./scripts/cf_run.sh './guillotine-vibelang-bench --workload /tmp/workloads/counter.json --trace -'
NEED_BENCH=1 ./scripts/cf_run.sh './guillotine-vibelang-bench --workload /tmp/workloads/factorial.json --mode cold --trace-profile -'
```

For a single runtime, set `RUNTIMES=node` or `RUNTIMES=bun` inside the container before `node scripts/compare.js`. The CLI wrapper accepts `GUILLOTINE_RUNTIME=node` or `GUILLOTINE_RUNTIME=bun`. The harness compares the workload name, success flag, gas consumed, and every byte of output. It exits nonzero on a mismatch or an incomplete fixture set.

## Suite of 45 workloads

The harness rotates the order of the three engines. Each workload runs in a fresh process per mode and engine. It requests two warmup runs and three timed samples. Every sample starts from the same account state. The JS timer covers execution and refund settlement, excluding process startup, JSON parsing, state setup, and result serialization. Cold samples start with an empty schedule cache. Warm samples retain code and schedules after three priming calls. Both modes retain the runtime's JIT state within each process.

**JIT training.** Before the first sample, the CLI runs `src/train.js`: a fixed synthetic bytecode corpus, the same for every workload, for at least 16 rounds and at least 300 ms. It is process startup, outside the timed region, and takes 0.5–1.2 s depending on the host. Its purpose is to have V8 and JavaScriptCore compile the interpreter before timing starts, the state Zig has from its ahead-of-time build. `GUILLOTINE_TRAIN_MS=0` disables it, and the table below reports the suite both ways.

The tables report medians in nanoseconds. Aggregate times are geometric means of the 45 medians. Speed relative to Zig is the Zig time divided by the JS time.

| Runtime | Warm (ns) | Cold (ns) | Warm speed relative to Zig | Cold speed relative to Zig |
|---|---:|---:|---:|---:|
| Zig | 32,852.4 | 40,024.4 | 1.00000× | 1.00000× |
| Bun 1.4.5 | 161,822.6 | 199,715.7 | 0.20301× | 0.20041× |
| Node 24.22.2 | 348,276.4 | 469,762.9 | 0.09433× | 0.08520× |
| Bun 1.4.5 at `8e6aee29` | 1,257,881.9 | 1,557,239.2 | 0.02441× | 0.02271× |
| Node 24.22.2 at `8e6aee29` | 1,449,765.0 | 1,565,530.0 | 0.02118× | 0.02259× |

Cloudflare jobs `dfa84d3786fd331429b6091b` (warm) and `d21f1eeaead861a3d48cf478` (cold) ran on 2026-12-06 UTC. Each runtime matched Zig on all 90 workload and mode pairs. **The wrapper defaults to Bun 1.4.5**, which was faster than Node in both modes. Bun's geometric mean is 7.8× lower than at `8e6aee29` in both modes. Zig was faster on every warm workload and on 43 of 45 cold workloads. Bun was faster on cold `deep_call_revert` and cold `seaport`.

### Host variance

The containers share hosts, and the Zig control moved between 30 and 77 us across runs of the same binary. The published pair is the run of each mode where the Zig geometric mean was closest to its value at `8e6aee29`. The ratio to Zig within one run is the steadier figure:

| Mode | Job | Zig (ns) | Bun (ns) | Bun relative to Zig | Node relative to Zig |
|---|---|---:|---:|---:|---:|
| Warm | `dfa84d3786fd331429b6091b` | 32,852.4 | 161,822.6 | 0.203× | 0.094× |
| Warm | `2906c6c7815b67bbcfcc2f47` | 59,307.2 | 325,852.7 | 0.182× | 0.084× |
| Cold | `d21f1eeaead861a3d48cf478` | 40,024.4 | 199,715.7 | 0.200× | 0.085× |
| Cold | `232e3f563815ecbd0dd617db` | 57,623.8 | 346,724.5 | 0.166× | 0.074× |
| Cold | `cc7b264d476fad33f4f8dfcd` | 77,280.7 | 454,815.8 | 0.170× | 0.075× |
| Cold | `a7030c0ba6e57ced88decb32` | 56,392.7 | 321,675.4 | 0.175× | 0.078× |

### Without JIT training

With `GUILLOTINE_TRAIN_MS=0` the three timed samples run largely unoptimized JavaScript, as they did at `8e6aee29`. Jobs `94ac1f060cc605e86a5fa47e` (warm) and `9e6e4b3ad408bdd6e632ea00` (cold):

| Runtime | Warm relative to Zig | Cold relative to Zig |
|---|---:|---:|
| Bun 1.4.5 | 0.030× | 0.039× |
| Node 24.22.2 | 0.026× | 0.030× |

That is 1.2× to 1.7× the speed of `8e6aee29` relative to Zig. Training accounts for the rest of the gain on short workloads. Workloads that run long enough to warm themselves gain without it: with training off, cold `onchain_lm_v2` on Bun took 1,302 ms against 6,524 ms at `8e6aee29`.

### Selected workloads, Bun warm

```
workload             8e6aee29      now    speedup   now / Zig
counter               38.4 us    1.1 us    34.3x      1.2x
fiat_token            94.8 us    1.6 us    57.4x      1.1x
weth                 579.3 us   16.3 us    35.5x      4.0x
fibonacci          1,838.7 us   87.6 us    21.0x      4.6x
factorial          1,503.3 us  102.4 us    14.7x      6.8x
loop_staticcall    1,118.2 us   99.3 us    11.3x      4.1x
loop_storage       1,325.4 us  162.3 us     8.2x      5.3x
snailtracer        1,694.1 ms  208.2 ms     8.1x      5.4x
onchain_lm_v2      7,695.9 ms 1,170.2 ms    6.6x      6.3x
burntpix             494.4 ms  108.1 ms     4.6x      3.5x
hash_10k              54.9 ms   18.9 ms     2.9x      5.0x
precompile_ecrecover  1.06 ms   1.17 ms     0.9x     35.1x
```

The six cryptographic precompile workloads did not improve. They run Voltaire's TypeScript BigInt code, which this change did not touch, and are 15×–35× behind Zig.

<details>
<summary>All 45 per-workload medians (ns)</summary>

| Workload | Gas | Warm Zig | Warm Node | Warm Bun | Cold Zig | Cold Node | Cold Bun |
|---|---:|---:|---:|---:|---:|---:|---:|
| `aggregation_router_v6` | 321,324 | 149,550 | 877,760 | 507,730 | 279,660 | 1,158,400 | 826,630 |
| `airdrop` | 23,435 | 1,411 | 9,951 | 1,870 | 1,210 | 17,340 | 6,120 |
| `balancer_vault` | 77,348 | 34,620 | 226,100 | 120,240 | 67,320 | 545,720 | 366,480 |
| `bswap64` | 21,986 | 2,160 | 10,630 | 4,760 | 1,870 | 17,970 | 5,060 |
| `bswap64_opt` | 21,836 | 1,800 | 17,090 | 2,930 | 1,200 | 34,430 | 5,300 |
| `burntpix` | 92,399,448 | 30,532,917 | 163,143,710 | 108,138,052 | 27,636,628 | 132,701,782 | 100,191,835 |
| `cold_large_contract` | 21,036 | 680 | 3,100 | 1,510 | 969 | 5,560 | 1,300 |
| `counter` | 43,363 | 950 | 14,620 | 1,120 | 1,070 | 7,450 | 4,360 |
| `curve_3pool` | 55,057 | 11,240 | 115,750 | 105,270 | 15,800 | 327,189 | 151,350 |
| `curve_stableswap` | 157,780 | 37,880 | 403,410 | 323,581 | 57,030 | 423,480 | 324,330 |
| `curve_tricrypto2` | 100,307 | 32,420 | 406,000 | 204,761 | 67,640 | 554,169 | 373,700 |
| `deep_call_revert` | 745,513 | 21,650 | 155,840 | 53,120 | 136,810 | 166,120 | 38,250 |
| `entry_point_v0_7` | 251,245 | 142,600 | 3,991,484 | 1,807,032 | 222,320 | 4,464,590 | 2,448,990 |
| `erc20_transfer` | 13,529,850 | 6,108,005 | 58,803,500 | 37,025,072 | 6,032,340 | 57,623,536 | 44,491,027 |
| `factorial` | 87,203 | 15,111 | 212,581 | 102,370 | 15,310 | 155,820 | 108,120 |
| `fiat_token` | 23,445 | 1,471 | 9,660 | 1,650 | 960 | 8,910 | 2,920 |
| `fibonacci` | 84,203 | 19,000 | 123,620 | 87,630 | 14,820 | 129,510 | 79,380 |
| `hash_10k` | 2,572,907 | 3,796,694 | 31,718,537 | 18,865,116 | 3,337,370 | 26,515,178 | 16,174,229 |
| `loop_arithmetic` | 154,141 | 56,870 | 901,741 | 909,001 | 68,210 | 786,490 | 761,030 |
| `loop_create2_deploy` | 1,103,743 | 91,930 | 573,940 | 359,080 | 78,480 | 504,980 | 260,980 |
| `loop_keccak_unique` | 199,200 | 608,721 | 5,540,545 | 2,855,383 | 612,410 | 5,361,460 | 2,709,440 |
| `loop_memory` | 143,910 | 39,010 | 850,271 | 292,351 | 61,540 | 481,690 | 268,850 |
| `loop_staticcall` | 68,576 | 24,280 | 287,220 | 99,280 | 37,750 | 443,120 | 148,910 |
| `loop_storage` | 427,409 | 30,420 | 355,290 | 162,270 | 57,510 | 721,400 | 165,560 |
| `loop_transient_storage` | 540,116 | 97,141 | 650,731 | 501,100 | 88,220 | 543,540 | 486,510 |
| `onchain_lm_v2` | 456,640,284 | 185,727,829 | 1,351,290,632 | 1,170,227,357 | 173,647,680 | 1,176,058,730 | 943,474,504 |
| `precompile_bls12_381` | 29,320 | 3,960 | 91,560 | 102,880 | 3,500 | 180,330 | 96,590 |
| `precompile_bn254_pairing` | 140,120 | 535,411 | 41,748,286 | 15,602,333 | 518,100 | 35,557,648 | 12,732,310 |
| `precompile_ecrecover` | 25,676 | 33,300 | 2,395,582 | 1,169,031 | 31,950 | 1,782,760 | 784,640 |
| `precompile_kzg` | 73,988 | 885,591 | 36,087,320 | 17,536,365 | 872,960 | 35,578,078 | 16,399,769 |
| `precompile_modexp` | 3,699,628 | 1,293,601 | 11,237,660 | 3,048,963 | 1,284,991 | 10,304,389 | 3,545,290 |
| `precompile_p256verify` | 30,460 | 58,860 | 2,545,532 | 1,218,181 | 53,690 | 2,382,920 | 858,829 |
| `precompile_sha256` | 61,900 | 1,200 | 11,330 | 18,240 | 1,230 | 8,110 | 15,780 |
| `push0_proxy` | 23,652 | 591 | 9,040 | 1,560 | 610 | 14,150 | 1,870 |
| `seaport` | 24,051 | 1,529 | 9,320 | 4,350 | 6,990 | 16,920 | 5,630 |
| `snailtracer` | 205,087,902 | 38,680,173 | 283,785,422 | 208,166,697 | 40,565,628 | 239,200,916 | 175,898,790 |
| `succinct_staking` | 49,735 | 8,000 | 82,600 | 37,830 | 20,410 | 189,110 | 53,790 |
| `uniswap_v2_pair` | 23,568 | 1,090 | 6,910 | 1,540 | 1,160 | 14,400 | 6,490 |
| `uniswap_v3_pool` | 79,765 | 13,570 | 87,849 | 67,140 | 18,240 | 319,331 | 121,760 |
| `uniswap_v4_pool_manager` | 100,521 | 9,480 | 66,600 | 28,690 | 9,610 | 231,420 | 88,520 |
| `univ2_router` | 22,601 | 1,600 | 14,830 | 3,840 | 1,620 | 29,410 | 8,640 |
| `universal_router` | 116,932 | 36,100 | 273,380 | 145,360 | 98,890 | 2,937,730 | 255,100 |
| `usdc_proxy` | 25,644 | 1,451 | 15,300 | 5,070 | 1,250 | 27,070 | 4,370 |
| `usdt` | 41,285 | 5,940 | 43,920 | 30,110 | 6,740 | 120,470 | 33,370 |
| `weth` | 51,318 | 4,080 | 32,260 | 16,330 | 3,830 | 53,380 | 13,529 |

</details>

## Tracing

`--trace` runs one de-fused transaction and streams a pre-op NDJSON record per instruction followed by a summary. The stack is bottom to top. Dynamic costs use the static portion available before execution. `--trace-profile` times an ordinary execution and checks it against separate instrumented replays. One replay counts scheduled dispatches, compilations and fusions. A Tier 0 replay counts logical operations and per-frame trigrams even when a scheduled block fails its entry guard. The normal VM contains only comments at instrumentation sites.

Cloudflare job `8324f9d08958d6012411922c` passed the five CLI tests on both runtimes, streamed all 18,018 `factorial` steps on each, and recorded 1,316 logical instructions in 1,085 warm dispatches for `deep_call_revert`. A cold `deep_call_revert` ran 99 instructions in Tier 0 and 1,217 in Tier 1 after compiling 8 blocks. `onchain_lm_v2` executes 133,832,441 instructions in 77,998,650 dispatches.

## Verification

| Cloudflare check | Result | Job |
| --- | ---: | --- |
| EEST adaptive | 66,652/66,652 | `58e67f5b8560137c198cd59c` |
| EEST Tier 0 | 66,652/66,652 | `58e67f5b8560137c198cd59c` |
| EEST Tier 1 | 66,652/66,652 | `58e67f5b8560137c198cd59c` |
| VibeLang check and build | pass | `8324f9d08958d6012411922c` |
| Node tests, add-ons disabled and WebAssembly unavailable | 32/32 | `8324f9d08958d6012411922c` |
| Bun tests | 32/32 | `8324f9d08958d6012411922c` |
| CLI trace tests under the Node runtime | 5/5 | `8324f9d08958d6012411922c` |
| Zig parity, Node and Bun, warm and cold | 90/90 each | `dfa84d3786fd331429b6091b`, `d21f1eeaead861a3d48cf478` |

`test/train.test.js` runs the training corpus in Tier 0, Tier 1 and adaptive mode and requires identical gas and output, which also checks every fusion against the raw interpreter.
