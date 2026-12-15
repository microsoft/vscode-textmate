# vscode-textmate in Rust

A direct, file-by-file port of [vscode-textmate](https://github.com/microsoft/vscode-textmate) to Rust, written from its TypeScript sources and 9.3.2's npm bundle, with no code or design taken from other Rust TextMate implementations. It follows this repository's main branch: the 9.3.2 release plus #252 (a missing or empty `end`, and a back-referencing `while` whose source is empty, become the empty pattern instead of U+FFFF, so they match at once), #261 (the TokenHandler refactor) and #276 (fewer characters escaped in `escapeRegExpCharacters`). It loads the same TextMate grammars and themes as vscode-textmate and gives the same tokens, scopes, states, encoded token attributes and fonts. MIT licensed, like vscode-textmate (see ../LICENSE.md).

## Status

The port is complete: every part of vscode-textmate that loads grammars and themes and tokenizes is ported (the table under Internals maps the modules), it links the same Oniguruma sources as the vscode-oniguruma 1.7.0 that VS Code ships, and its output is identical to vscode-textmate's, built from main and as the 9.3.2 release, on everything it was compared with.

- **Against vscode-textmate built from main, with vscode-oniguruma 1.7.0**, using VS Code's built-in grammars (84 scopes, with their injections and embedded languages) and its 2026 Dark theme, on 9 files in 7 languages (98,998 lines, 481,930 tokens): 0 differences in the binary tokens of `tokenize_line2`, 0 in the scopes of `tokenize_line`, 0 in the states rebuilt with `diff_state_stacks_ref_eq` and `apply_state_stack_diff`, and 0 when tokenizing on from those rebuilt states. The same comparison against the 9.3.2 release, on an earlier VS Code checkout whose files and theme differ slightly (99,002 lines, 482,681 tokens), also gives 0 differences. Token counts are those of `tokenize_line2`, which merges neighbouring tokens with equal attributes, so they move with the theme and the files.
- **VS Code's colorize test fixtures** (extensions/vscode-colorize-tests, 109 fixtures with a grammar, 3,424 lines; 14,597 tokens under the theme of the main comparison and 14,636 under that of the 9.3.2 one), each tokenized with the grammar of its root scope: 0 differences in the same four comparisons and in the fonts, against main and against 9.3.2.
- **Fonts**: 0 differences in the `fonts` of every line under two themes with font rules (414,532 and 165,901 font ranges on the 9 files), from chained states and from states rebuilt from diffs; the binary tokens under those themes hash the same as in JS.
- **Time limit**: with a 1 ms limit on a long line (the first 200 lines of each file joined into one), tokenizing stops early on 8 of the 9 lines; on the other one (C++, whose file starts with a `//` comment, so the joined line is a single comment) the port finishes the whole line in 1.08 ms, where 9.3.2 needed 1.9 ms and stopped. As in vscode-textmate, the limit is checked between scans, so one slow scan can run past it: on the Markdown line 9.3.2 stopped after 889 ms and the port stops after 575 ms. Whether a line stops early depends on the machine's speed, so this is the one result that is not compared automatically (`oracle` prints the port's side; the JS times are from one run of the same test with 9.3.2).
- **vscode-textmate's own test cases** (../test-cases), run by `upstream_tests` the way src/tests/tokenization.test.ts runs them: all 95 pass.

| Suite | Passed | Failed | Skipped |
|---|---|---|---|
| test-cases/first-mate/tests.json | 64 | 0 | 0 |
| test-cases/suite1/tests.json | 22 | 0 | 0 |
| test-cases/suite1/whileTests.json | 9 | 0 | 0 |

`upstream_tests` would skip a test whose grammar files are missing; none are. Three of these tests (Issue #66, #239 and #251) cover the changes on main since 9.3.2, and a port of 9.3.2 alone fails them.

- **The regex engine and invalid patterns**: see Engine parity below. All 6,499 distinct regexes that the 84 grammars can produce compile in the port's Oniguruma, and for regexes that don't compile the port gives vscode-oniguruma's results.
- **Unit tests**: `cargo test` runs 30 tests: 20 ports of vscode-textmate's matcher, JSON and grammar tests (stack element metadata, fonts, shadowed rules) and 10 of the port's own, one of which tokenizes on 8 threads at once (see Internals). `parse_json` accepts and rejects what `JSON.parse` does, which vscode-textmate uses for JSON grammars.
- **One finding**: vscode-textmate's grammar test "Shadowed rules are resolved correctly" is skipped upstream and expects `outer`, with "TODO this should be inner". vscode-textmate (9.3.2 and main) actually returns `inner`, and the ported test asserts what it does.

## Performance

Same machine (an arm64 Mac), same grammars, theme and files; JS is vscode-textmate 9.3.2 with vscode-oniguruma 1.7.0 on Node 24. Times are in ms, Rust / JS. Load is the time to load the grammar; cold is the first pass of `tokenize_line2` over the file, from INITIAL with each line's state passed to the next; warm is the best of three more passes with the same grammar.

| File | Lines | Tokens | Load | Cold | Warm | Warm speedup |
|---|---|---|---|---|---|---|
| TypeScript (VS Code textModel.ts) | 2,748 | 18,084 | 1.2 / 3.2 | 65.6 / 461.2 | 42.8 / 196.9 | 4.60× |
| TypeScript (VS Code agentService.ts) | 17,189 | 117,537 | 1.1 / 1.4 | 352.8 / 1,891.8 | 329.3 / 1,585.7 | 4.82× |
| JavaScript (react-dom.development.js) | 26,263 | 95,304 | 2.0 / 2.8 | 312.7 / 1,584.5 | 296.1 / 1,380.1 | 4.66× |
| C++ (koffi base.cc) | 11,199 | 52,762 | 4.2 / 5.1 | 523.6 / 1,990.5 | 497.2 / 1,214.1 | 2.44× |
| C++ (node-addon-api napi-inl.h) | 7,251 | 32,848 | 4.0 / 3.7 | 318.3 / 1,348.5 | 294.7 / 733.9 | 2.49× |
| CSS (VS Code's src/vs/**/*.css, ~1 MB) | 29,666 | 135,730 | 0.4 / 1.2 | 694.4 / 1,580.5 | 673.7 / 1,336.9 | 1.98× |
| Markdown (axios CHANGELOG.md) | 1,935 | 11,679 | 20.0 / 31.1 | 52.5 / 262.6 | 31.8 / 170.2 | 5.36× |
| HTML (bignumber.js API.html) | 2,250 | 16,136 | 2.3 / 2.5 | 34.2 / 108.1 | 15.2 / 53.4 | 3.50× |
| Python (example.py) | 501 | 2,601 | 0.5 / 0.8 | 8.7 / 48.7 | 6.9 / 29.4 | 4.28× |
| **Total** | **99,002** | **482,681** | 35.7 / 51.8 | 2,362.8 / 9,276.4 | 2,187.7 / 6,700.6 | **3.06×** |

The port is 3.93× faster cold and 3.06× faster warm. The JS cold pass also copies each line's tokens into a new array (`Array.from` in `oracle-js/dump.js`), a copy the port's cold pass doesn't make, so the cold ratio counts that copy against JS; the warm passes do the same work on both sides. Against vscode-textmate built from main, on the files of the main comparison above, the port is 3.05× faster warm in total (2,196.5 / 6,689.8 ms), 1.98× to 5.38× per file, and the speedups vary by a few hundredths between runs. On two larger files, TypeScript's checker.ts and SQLite's sqlite3.c, it is 3.94× faster warm than vscode-textmate 9.3.2 (5,844 / 23,041 ms). Load times are a few ms and noisy. The release profile uses LTO and one codegen unit. Most of the time is spent in Oniguruma, and its regset search allocated and freed its scratch memory, and a match stack for each regex it tried, on every search, and set up every regex of the set before it tried any; the patched Oniguruma keeps them in the regset instead, sets up a regex only when the search tries it, remembers where each regex can next match on the line, since the port searches the same line again from the end of each token, tests the first byte of a regex that must start with a known byte or string, anchored or not, before it tries it, skips an alternative at once when the byte at the position isn't the one the alternative must start with, scans UTF-8 text for the possible first bytes of a regex one byte at a time instead of one character at a time, and looks up the length of a UTF-8 character inline instead of through a function pointer (vendor/patches, see vendor/README.md). Together, the eight patches take more than half off the warm total and give the same results. On the Rust side, a search builds its capture indices in one allocation of the right size, and binary tokens match their theme selectors against a buffer of scope names that is reused from token to token. A grammar compiles many of its regexes again and again, as the same pattern appears in the scanners of many rules (on these files, 32,462 compiles of 2,147 distinct patterns), so scanners share their compiled regexes (see Internals), which takes a quarter off the cold total. `bench <data dir> [--reps N] [corpus tags...]` times the same passes as `oracle` without comparing anything, for quick runs while tuning.

## Usage

```rust
use std::rc::Rc;
use vscode_textmate::grammar::{Registry, RegistryOptions, StateStack};
use vscode_textmate::json::parse_json;
use vscode_textmate::onig_lib::NativeOnigLib;
use vscode_textmate::raw::parse_raw_grammar;

let registry = Registry::new(RegistryOptions {
	onig_lib: Rc::new(NativeOnigLib),
	theme: Some(parse_json(THEME).expect("theme")),
	color_map: None,
	// Called with each scope name the registry needs; `parse_raw_grammar` reads JSON for a ".json" path, a plist otherwise.
	load_grammar: Box::new(|scope_name| match scope_name {
		"source.demo" => parse_raw_grammar(GRAMMAR, Some("demo.tmLanguage.json")).ok(),
		_ => None,
	}),
	get_injections: None,
});
let grammar = registry.load_grammar("source.demo").expect("load").expect("grammar");
let mut state: Option<Rc<StateStack>> = None; // INITIAL
for line in ["let a = \"x\"; /* a comment", "that ends here */ const b"] {
	let result = grammar.tokenize_line(line, state.as_ref());
	for token in &result.tokens {
		println!("{}..{} {}", token.start_index, token.end_index, token.scopes.join(" "));
	}
	state = Some(result.rule_stack);
}
```

`cargo run --release --example tokenize` runs the whole example (examples/tokenize.rs, with its grammar and theme), which prints each line's tokens from `tokenize_line`, then each token's start, color and font style from `tokenize_line2`, the same as vscode-textmate:

```
let a = "x"; /* a comment
   0..3  "let"            source.demo keyword.control.demo
   3..8  " a = "          source.demo
   8..11 "\"x\""          source.demo string.quoted.double.demo
  11..13 "; "             source.demo
  13..15 "/*"             source.demo comment.block.demo
  15..26 " a comment"     source.demo comment.block.demo
that ends here */ const b
   0..15 "that ends here " source.demo comment.block.demo
  15..17 "*/"             source.demo comment.block.demo
  17..18 " "              source.demo
  18..23 "const"          source.demo keyword.control.demo
  23..26 " b"             source.demo
0 #0000FF, 3 #000000, 8 #A31515, 11 #000000, 13 #008000 italic
0 #008000 italic, 17 #000000, 18 #0000FF, 23 #000000
```

The API is vscode-textmate's, with names in snake_case: `Registry` (`load_grammar`, `load_grammar_with_embedded_languages`, `load_grammar_with_configuration`, `add_grammar`, `set_theme`, `get_color_map`); `Grammar` (`tokenize_line` and `tokenize_line2`, and `_with_time_limit` variants of both, where 0 means no limit); `StateStack`; `diff_state_stacks_ref_eq` and `apply_state_stack_diff`; and in `utils` the encoded token attribute getters (`get_language_id`, `get_token_type`, `get_font_style`, `get_foreground`, `get_background`, `contains_balanced_brackets`). Where it differs: loading is synchronous, so the `load_grammar` callback returns the raw grammar (or `None`) and `Registry::load_grammar` returns `Result<Option<Rc<Grammar>>, String>` instead of a promise; INITIAL is `None`; and there is no `dispose`, as dropping does it.

## Internals

vscode-textmate leaves the regex engine to its caller through `IOnigLib`; VS Code passes vscode-oniguruma, which compiles Oniguruma to WebAssembly. The port has the same seam, the `OnigLib` and `OnigScanner` traits, and `NativeOnigLib` implements them on C Oniguruma 6.9.8, the same sources that vscode-oniguruma 1.7.0 compiles to WebAssembly, which build.rs compiles from the vendor/oniguruma submodule with the patches in vendor/patches (see Engine parity). It searches the way vscode-oniguruma's onig.cc does: all the scanner's regexes at once with a regset for UTF-8 strings shorter than 1,000 bytes, and each regex on its own, caching its last result, for longer ones. Each line is converted to UTF-8 once, and positions are mapped between the UTF-16 offsets of the API and the UTF-8 offsets Oniguruma searches. Like vscode-oniguruma's `createOnigScanner`, `create_onig_scanner` never fails: a scanner with patterns that don't compile gives vscode-oniguruma's results (see Engine parity), and `NativeOnigLib::try_create_onig_scanner` returns Oniguruma's error instead, for tools.

Threads: a `Registry` and its grammars use `Rc` and are not `Send`, so each thread that tokenizes needs its own. Oniguruma initializes its global tables lazily and without a lock on the first `onig_new`, which corrupted the heap when registries on two threads compiled their first regexes at once (WebAssembly vscode-oniguruma never meets this, as it runs on one thread); `NativeOnigLib` therefore initializes Oniguruma once, under `std::sync::Once`, before its first compile. tests/threads.rs tokenizes on 8 threads at once: without that, 3 of 100 runs crashed; with it, none of 300 did.

Compiled regexes: the scanners of a grammar's rules often contain the same patterns (a `$self` or `#comments` include ends up in many of them), and vscode-oniguruma compiles each pattern again for each scanner. `NativeOnigLib` keeps a per-thread cache from pattern to compiled regex instead, so scanners share them: it holds only weak references, so a regex is freed when the last scanner that uses it is dropped, and a pattern that doesn't compile is never cached. All patterns compile with the same options and syntax, so the pattern alone is the key, and a regset never frees the regexes it was given: a scanner takes them out of its regset (`onig_regset_replace` with NULL frees only the entry's region) before freeing it. What a regex finds doesn't depend on which scanner compiled it, and the per-search state (regions, the regset's scratch memory and `forward_search` results) belongs to the regset or the scanner, never to the regex.

| Rust module | vscode-textmate sources |
|---|---|
| `onig_lib` | onigLib.ts, and a native `OnigLib` |
| `utils` | utils.ts, encodedTokenAttributes.ts, the font attributes, matcher.ts, basicScopesAttributeProvider.ts |
| `json` | json.ts, plist.ts (objects keep their keys in JS order) |
| `raw` | rawGrammar.ts, parseRawGrammar.ts, and `initGrammar` (grammar/grammar.ts), `mergeObjects` (utils.ts), `parseInclude` (grammar/grammarDependencies.ts) |
| `theme` | theme.ts |
| `rule` | rule.ts |
| `grammar` | grammar/grammar.ts, grammar/tokenizeString.ts, grammar/grammarDependencies.ts, registry.ts, main.ts |
| `diff_state_stacks` | diffStateStacks.ts |

The port keeps the TypeScript structure (the same types, functions and order, so the two read side by side), with `Rc`, `RefCell` and `Cell` where the TypeScript shares and mutates objects. Rules are created and compiled lazily and cached as in the TypeScript. Object keys keep JS order (array-index keys first, then the rest as written), because vscode-textmate iterates captures and injections in that order, which decides rule ids and which injection is tried first; `json` is a small ordered JSON and plist parser, so the only dependency is `rustc-hash` 2.1.3, with the `cc` crate to build Oniguruma (see Engine parity). PORT-SPEC.md records the details, part by part.

## Engine parity

Tokens depend on the regex engine as much as on vscode-textmate, so the port must run the Oniguruma that VS Code runs, and do what it does when a pattern doesn't compile.

- **Same sources.** vscode-oniguruma 1.7.0 compiles Oniguruma 6.9.8 (commit 08d36110, its deps/oniguruma submodule), whose Unicode data is version 14.0; 6.9.10 has Unicode 16.0. vendor/oniguruma is a submodule of kkos/oniguruma at the same commit, never modified: build.rs copies its sources, applies the eight patches in vendor/patches to the copy, and compiles it (the regset search reuses its memory and the results of `forward_search` within a line, sets up a regex only when it tries it and tests the first byte of a regex before it tries it, an alternative that must start with a known byte is skipped when that byte isn't there, `enclen` looks up UTF-8 lengths inline, the scan for a regex's possible first bytes steps one byte at a time in UTF-8), none of which changes what a search finds. A patch that no longer applies stops the build, and vendor/README.md explains each patch and how to update.
- **Why it matters.** probe/cases.json holds 82 regex cases (POSIX classes, case folding, Unicode properties and letters added in Unicode 15, 15.1 and 16, anchors, look-behind, back-references, long lines, invalid patterns). probe/probe.js runs them on vscode-oniguruma 1.7.0 and `engine_probe` on the port's Oniguruma. With 6.9.10, 16 cases gave different results: `[[:punct:]]`, `(?I)` with character classes, letters, emoji and case pairs of Unicode 15 and 16, and 4 patterns that 6.9.10 compiles and 6.9.8 rejects (`\p{PosixPunct}` and three scripts of Unicode 15 and 16). With 6.9.8, the 69 cases whose patterns compile are identical, and for each of the other 13, which 6.9.8 rejects (the 4 above and 9 patterns that are invalid in both versions), 1.7.0 gives its invalid-pattern result (probe/report-6910.txt, report-698.txt).
- **Invalid patterns.** vscode-oniguruma never reports a pattern that doesn't compile: `createOnigScanner` succeeds, and the scanner's results follow from how onig.cc uses the failed regex. They are deterministic, and `create_onig_scanner` reproduces them: on lines shorter than 1,000 UTF-8 bytes, a scanner whose patterns all fail matches the empty string at the start position as pattern 0, and a scanner with both kinds (or one `onig_regset_new` refuses) never matches; on longer lines, the failing patterns never match and the others work. With `--lenient`, `engine_probe` builds scanners that way and all 82 cases are identical (report-698-lenient.txt). probe/garbage.js and `garbage_probe` compare 103 such searches (5 kinds of invalid pattern, short, long and non-ASCII lines, mixed scanners), with identical output, and probe/garbage-history.js shows that 1.7.0's results don't depend on earlier searches. probe/invalid-grammar.js and `invalid_grammar` tokenize a grammar with invalid patterns in `match`, `begin`, `end` and `while` rules, as 9.3.2 on 1.7.0 and as the port: 9 cases, 118 lines of tokens, identical, including the two cases where 9.3.2's endless-loop guard stops the line.
- **Every built-in pattern compiles.** `pattern_sweep` compiles each regex the 84 grammars can produce (23,171, of which 6,499 are distinct, with the `\A`/`\G` variants and back-reference resolution that vscode-textmate applies), and none fails, so VS Code's own grammars never reach the invalid-pattern path.

## Behaviors to know

All of these are as in vscode-textmate, except the last two.

- Token indices count UTF-16 code units, and the last token can end at the line's length + 1 (the "\n" the tokenizer appends).
- Captures with their own patterns are retokenized without a time limit.
- `FontAttribute::with` replaces only fields that are truthy in JS, so a font size of 0 or an empty font family keeps the parent's.
- States rebuilt from a diff carry no fonts, and adjacent font ranges with equal options merge into one.
- A pattern that doesn't compile doesn't raise an error; the scanner gives vscode-oniguruma 1.7.0's results for it (see Engine parity).
- Rules that include each other in a cycle (an `include` of a rule whose patterns lead back to it, with nothing to match in between) make the first line that compiles them fail, as the stack overflows in JavaScript: `try_tokenize_line_with_time_limit` and `try_tokenize_line2_with_time_limit` return `TokenizeError::IncludeCycle`, the other tokenize functions panic, and the wasm build's `tokenizeLine` and `tokenizeLine2` throw a `RangeError`. The patterns collected until then stay cached, so later lines tokenize with them and don't fail. JavaScript stops where its stack ends and the port after 1,000 nested includes, so the patterns cached can differ.
- INITIAL is `None` rather than a frame of its own. Diffs still count it as JS does: a diff from INITIAL pops it, and a diff to INITIAL pushes INITIAL's frame. Applying such a diff returns INITIAL itself, where vscode-textmate returns a state equal to it.
- In the wasm build, a lone surrogate in a line (UTF-16 that isn't well-formed) reaches Oniguruma as U+FFFD, as `TextEncoder` encodes it, where vscode-oniguruma encodes the surrogate itself. Offsets are the same, as both take 3 bytes, but patterns that tell the two apart, such as `\x{FFFD}`, `\p{So}`, `\p{Cs}` and `[\x{D800}-\x{DFFF}]`, can match differently on such lines (#321). The Rust API takes `&str`, which can't hold one.

## Building and testing

Rust 1.85 or later, with edition 2024 (`rust-version` in Cargo.toml; `cargo test` passes with 1.85.0 and 1.100.0), and a C compiler (build.rs compiles Oniguruma from source with the `cc` crate, and src/onig_ffi.rs declares its API by hand, so neither libclang nor bindgen is needed). Built and tested here on an arm64 Mac; CI builds and tests it on ubuntu-latest (see below). Oniguruma is compiled as gnu17, because it isn't valid C23 (see vendor/README.md). The WebAssembly build needs Rust 1.100.0 and emsdk 7.0.1 (see below).

```sh
git submodule update --init vendor/oniguruma  # once, after cloning (or clone with --recurse-submodules)
cargo build --release
cargo test --release
cargo run --release --example tokenize

# vscode-textmate's test cases (all 95 pass); --dump prints every test's tokens, to diff with another implementation
cargo run --release --bin upstream_tests -- ../test-cases [--dump]
```

`cargo fmt --check` and `cargo clippy --release --all-targets` report nothing, here and in wasm/ (there with `--target wasm32-unknown-emscripten`). rustfmt.toml sets hard tabs, which VS Code's Rust code and this repository's TypeScript also use.

The comparison with vscode-textmate runs in two steps: oracle-js dumps what vscode-textmate does, and `oracle` compares the port with it. By default oracle-js uses the vscode-textmate that the VS Code checkout installed (9.3.2); to compare with this repository's build instead, run `npm install && npm run compile` at its root and set `VSCODE_TEXTMATE_JS=<this repository>/out/main.js`.

```sh
VSCODE_ROOT=<vscode checkout> node oracle-js/dump.js <data dir>
VSCODE_ROOT=<vscode checkout> node oracle-js/fonts.js <data dir>
cargo run --release --bin oracle -- <data dir>

# the same on VS Code's colorize test fixtures, in a data dir of their own
VSCODE_ROOT=<vscode checkout> node oracle-js/dump-fixtures.js <fixtures dir> dump
VSCODE_ROOT=<vscode checkout> node oracle-js/dump-fixtures.js <fixtures dir> fonts
cargo run --release --bin oracle -- <fixtures dir>

# timings only, without comparing: grammar load, a cold pass and the best of N warm passes per file
cargo run --release --bin bench -- <data dir> [--reps N]
```

dump.js loads vscode-textmate (or the build that `VSCODE_TEXTMATE_JS` names) and vscode-oniguruma from a VS Code checkout (after `pnpm install`, with Node 24), registers its built-in grammars and its 2026 Dark theme the way VS Code does, tokenizes the 9 files, and writes the grammar list, the theme, and each file's lines, binary tokens, scopes and JS timings. fonts.js adds each line's fonts under two themes with font rules. `oracle` runs the port on the same data and prints the tables above, with the time-limit lines; `parse_check <data dir>` checks that every grammar there parses and that the theme loads. The data dir is about 130 MB and holds absolute paths into the checkout, so make it on the machine that runs the port. The files are those of VS Code main in November 2026, and some come from node_modules, so they move with VS Code's lockfile: change `CORPORA` in oracle-js/env.js when they are gone.

The engine checks of Engine parity, from the crate's root (`pattern_sweep` takes the data dir of dump.js):

```sh
VSCODE_ROOT=<vscode checkout> node probe/probe.js > js.txt
cargo run --release --bin engine_probe -- --lenient > rust.txt
node probe/compare.js js.txt rust.txt

VSCODE_ROOT=<vscode checkout> node probe/garbage.js > garbage-js.txt
cargo run --release --bin garbage_probe > garbage-rust.txt
diff garbage-js.txt garbage-rust.txt

VSCODE_ROOT=<vscode checkout> node probe/invalid-grammar.js > grammar-js.txt
cargo run --release --bin invalid_grammar -- probe/invalid-grammar.json > grammar-rust.txt
diff grammar-js.txt grammar-rust.txt

cargo run --release --bin pattern_sweep -- <data dir>
```

## WebAssembly build (wasm)

wasm/ builds the port with Emscripten into one `.wasm` file (about 760 KB) and its loader, and wasm/js/api.js puts vscode-textmate's API on it, so that JavaScript, such as VS Code's tokenization worker, can use the port without a native binary. It replaces both vscode-textmate and vscode-oniguruma: Oniguruma, with the patches of vendor/patches, is compiled into the same module. The npm package ships it as `vscode-textmate/wasm`: release/wasm/main.js (UMD, like release/main.js), its types release/wasm/main.d.ts, and release/wasm/vscode-textmate.wasm.

The toolchain it is built and tested with: Rust 1.100.0 with the `wasm32-unknown-emscripten` target, emsdk 7.0.1, Node.js 22 or later, and git. `npm run build-wasm` checks that these tools and the target are installed and prints their versions, inits vendor/oniguruma when it is missing, runs `cargo build --release --target wasm32-unknown-emscripten --target-dir target` in wasm/ (the explicit target folder wins over `CARGO_TARGET_DIR` and a configured `build.target-dir`), and writes release/wasm/. `prepublishOnly` runs it after the JavaScript build, so `npm publish` from a clean clone builds the whole package:

```sh
rustup toolchain install 1.100.0 --target wasm32-unknown-emscripten
<emsdk>/emsdk install 7.0.1 && <emsdk>/emsdk activate 7.0.1 && source <emsdk>/emsdk_env.sh

# at the repository's root
npm ci
npm run prepublishOnly   # tsc, webpack, api-extractor, then build-wasm
npm run wasm-smoke       # tokenizes test-cases with vscode-textmate and with vscode-textmate/wasm, and compares
```

The cargo build leaves `vscode-textmate-wasm.js` and `vscode_textmate_wasm.wasm` in wasm/target/wasm32-unknown-emscripten/release, where the `create()` of wasm/js/textmate-wasm.js loads them for js/oracle.js, js/bench.js and js/smoke.js (`node js/smoke.js <data dir>/grammars.json <data dir>/theme.json`, from wasm/).

`prepack`, which `npm pack` and `npm publish` run, is scripts/check-release.js: it refuses to pack when release/main.js, the types, or release/wasm/main.js, main.d.ts and vscode-textmate.wasm are missing or empty, when the `.wasm` is not a WebAssembly module, or when release/wasm/main.js was built for another version, because npm would otherwise leave the missing files out of the package without a word.

Pull requests run .github/workflows/ci.yml on ubuntu-latest: the JavaScript tests, `cargo test --release` and `upstream_tests`, the WebAssembly build with `npm run wasm-smoke`, and the smoke test against a packed tarball installed into a new project. The publishing pipeline, build/pipeline.yml, runs on main and publishes when it is queued with publishPackage. It installs the same toolchain with two scripts that also work on a developer's Linux or macOS machine: build/setup-rust.sh installs rustup when it is missing, from rustup-init 1.29.3 checked against its SHA-256, then Rust 1.100.0 with the `wasm32-unknown-emscripten` target, and build/setup-emsdk.sh clones emsdk 7.0.1 into `EMSDK_DIR` (`~/emsdk` by default), checks the commit of its tag, and installs and activates it. In Azure Pipelines they give the next steps what `source emsdk_env.sh` gives a shell: the tools on the `PATH`, Rust 1.100.0 selected with `RUSTUP_TOOLCHAIN`, `EMSDK`, and `EMSDK_PYTHON` where emsdk installs its own Python (on macOS, emcc needs Python 3.10 or later and the system's python3 is 3.9). Elsewhere they leave rustup's default toolchain as it is, and a shell still sources `"${EMSDK_DIR:-$HOME/emsdk}/emsdk_env.sh"` after setup-emsdk.sh. The build job checks out vendor/oniguruma, runs both scripts, builds the JavaScript package and the WebAssembly module, and runs `npm run wasm-smoke`; the test job installs Rust only and runs `npm test`, `cargo test --release` and `upstream_tests` on ../test-cases.

```js
const { loadWASM } = require('vscode-textmate/wasm');
const tm = await loadWASM(fs.readFileSync(require.resolve('vscode-textmate/release/wasm/vscode-textmate.wasm')));
const registry = new tm.Registry({
	loadGrammar: async scopeName => tm.parseRawGrammar(content, filePath),
	getInjections: scopeName => injectedScopeNames,
});
registry.setTheme(theme);
const grammar = await registry.loadGrammarWithConfiguration('source.ts', languageId, { embeddedLanguages, tokenTypes, balancedBracketSelectors, unbalancedBracketSelectors });
const { tokens, ruleStack, stoppedEarly, fonts } = grammar.tokenizeLine2(line, tm.INITIAL, 500);
```

`loadWASM` takes the bytes of the `.wasm` (an `ArrayBuffer`, a typed array, or anything with `arrayBuffer()`, such as a `Response`), or `{ data, print, printErr }`, much as vscode-oniguruma's `loadWASM` does, and fetches nothing itself; each call makes a new instance of the module. It returns `{ Registry, INITIAL, parseRawGrammar, diffStateStacksRefEq, applyStateStackDiff }`, typed with vscode-textmate's own types. What differs from vscode-textmate: the `Registry` ignores `onigLib`, since Oniguruma is in the module, and has no `addGrammar`; states live in the module and are freed by a `FinalizationRegistry` once JavaScript drops them, and grammars and registries also have `dispose()` to free theirs at once; the raw grammars of `parseRawGrammar` can only be passed back to the module, and each `loadGrammar` returns a new grammar object; the diffs of `diffStateStacksRefEq` are plain objects of vscode-textmate's shape, so another instance can apply them, but, as with vscode-textmate, they hold rule ids and token attributes, so the instance that applies one must have loaded the same grammar and theme; and a Rust panic aborts the module, after which every call throws.

`node js/oracle.js <data dir>` compares the module with the dump of oracle-js/dump.js and fonts.js, as `oracle` does (tokenizeLine2, tokenizeLine scopes, state diff round trips, tokenizing again from rebuilt states, and fonts), reports whether the 1 ms time limit stops a line early without failing on it, and exits 1 on any difference and 2 when its arguments select no corpus; it finds none on the 9 files or on checker.ts and sqlite3.c. `VSCODE_ROOT=<vscode checkout> node js/bench.js <data dir>` times the module against vscode-textmate and vscode-oniguruma in the same Node process, then compares every line's tokens from both outside the timing and exits 1 if any differ, and `VSCODE_TEXTMATE_JS` picks another vscode-textmate build. Against vscode-textmate 9.3.2 and vscode-oniguruma 1.7.0 in Node 24, the module is 2.11× faster warm (3,217 / 6,787 ms) and 2.51× faster cold on the 9 files, and 2.76× faster warm (8,458 / 23,312 ms) on checker.ts and sqlite3.c; it loads in about 3 ms, against about 21 ms for the two packages. It is about 1.46× slower than the native build (3,217 / 2,197 ms on the 9 files), and gains least on C, C++ and CSS, whose time goes to Oniguruma, which vscode-oniguruma already runs as WebAssembly.

## Not ported

`dispose` in the Rust API (dropping does it; the wasm build's grammars and registries have `dispose()`), debug logging, `parseJSON`'s debug locations (used only to debug grammars), the theme tests (themes.test.ts, which needs vscode-textmate's theme fixtures) and the `UseOnigurumaFindOptions` path (off in vscode-textmate). There is no Node binding: the WebAssembly build runs in Node too, and VS Code can use it by loading `vscode-textmate/wasm` in its tokenization worker in place of vscode-textmate and vscode-oniguruma.
