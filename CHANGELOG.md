# Changelog

## 9.4.1

- `vscode-textmate/wasm`: an injection grammar whose `injectionSelector` is an array, such as the Tailwind CSS extension's `theme()` grammar, is now injected as in vscode-textmate, which reads the array as its items joined by commas. Before, the WebAssembly port dropped it ([#320](https://github.com/microsoft/vscode-textmate/issues/320)).
- `vscode-textmate/wasm`: a grammar whose rules include each other in a cycle, such as `source.rst` and `source.org`, makes `tokenizeLine` and `tokenizeLine2` throw a `RangeError` for that line, as vscode-textmate does, and the next lines and other grammars tokenize normally. Before, it aborted the WebAssembly module, and every later call into it failed ([#322](https://github.com/microsoft/vscode-textmate/issues/322)).
- `vscode-textmate/wasm`: [rust/README.md](rust/README.md) documents that a lone surrogate in a line is replaced by U+FFFD before matching, so a few regex classes match differently than in vscode-textmate ([#321](https://github.com/microsoft/vscode-textmate/issues/321)).

## 9.4.0

- New `vscode-textmate/wasm` export: a port of vscode-textmate to Rust (in `rust/`), with Oniguruma 6.9.8 compiled in, built to WebAssembly. `loadWASM(bytes)` takes the bytes of `release/wasm/vscode-textmate.wasm`, which the package ships, and returns `Registry`, `INITIAL`, `parseRawGrammar`, `diffStateStacksRefEq` and `applyStateStackDiff`, typed with vscode-textmate's own types. It needs no `onigLib`. It produces the same tokens as vscode-textmate with vscode-oniguruma: no difference in 481,930 tokens of 9 corpora, and it tokenizes them about twice as fast once warm. Grammars and registries have `dispose()`. See [rust/README.md](rust/README.md) for what differs from the JavaScript API.
- The package has an `exports` map. `vscode-textmate`, `vscode-textmate/wasm`, and the paths under `release/` and `types/` that earlier versions shipped resolve as before.
- The package ships this changelog and `ThirdPartyNotices.txt`, which lists the software compiled into the WebAssembly module.
- An `end` or `while` pattern that is empty now matches at once, instead of matching `\uFFFF` ([#252](https://github.com/microsoft/vscode-textmate/pull/252)).
- Escaping a back-reference for an `end` or `while` pattern escapes the characters TextMate 2.0 escapes ([#276](https://github.com/microsoft/vscode-textmate/pull/276)).
- No failure when `process` exists without `process.env` ([#284](https://github.com/microsoft/vscode-textmate/pull/284)).
- Building: `npm run build-wasm` builds the WebAssembly module with Rust and Emscripten, and `prepublishOnly` runs it. `tsconfig.json` compiles `src` only.
