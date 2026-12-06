// Load before the engine in Node 24. Exercise the normal module graph with
// Wasm unavailable and native add-ons and alternate crypto backends blocked.
import { registerHooks } from 'node:module'

Object.defineProperty(globalThis, 'WebAssembly', {value: undefined, configurable: false})
registerHooks({
  resolve(specifier, context, next) {
    if (/^(?:bun:ffi|@tevm\/voltaire\/native|voltaire-effect\/native)(?:\/|$)/.test(specifier)) {
      throw new Error('Disallowed execution backend ' + specifier)
    }
    const resolved = next(specifier, context)
    if (/\.(?:wasm|node)(?:[?#]|$)/.test(resolved.url)) {
      throw new Error('Native module ' + resolved.url)
    }
    return resolved
  },
})
