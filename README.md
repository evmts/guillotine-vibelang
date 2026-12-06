# guillotine-vibelang

**guillotine-vibelang passes all 66,652/66,652 official Ethereum state tests** in EEST `tests@v21.0.3` from Frontier through Osaka in adaptive mode, forced Tier 0 and forced Tier 1. The interpreter and precompiles are **100% pure JavaScript/TypeScript with zero FFI**. VibeLang compiles the Effect service to JavaScript.

This project is primarily an experimental cross-language testbed to help improve the [official Zig Guillotine EVM](https://github.com/evmts/guillotine). Anyone is welcome to fork it under the MIT license.

## Verification

Run from the repository root with the fleet's Cloudflare runner and cached toolchain.

```sh
./scripts/cf_run.sh 'vibelang --noEmit && vibelang && node --test test/*.test.js && bun test'
NEED_EEST=1 ./scripts/cf_run.sh './guillotine-vibelang-eest --tier all --expect 66652'
```

The worker pool checks signed transactions, exception categories, post-state trie roots and log hashes. Use `--tier adaptive`, `--tier 0` or `--tier 1` to isolate one execution path. For a subset, replace the full count assertion with `--filter <substring>`.
