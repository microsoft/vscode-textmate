/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// The vscode-textmate API on top of the WebAssembly build of the Rust port (`../src/main.rs`).
// `createApi(factory, options)` instantiates the Emscripten module that `factory` makes with the bytes of the .wasm
// file and returns `{ Registry, INITIAL, parseRawGrammar, diffStateStacksRefEq, applyStateStackDiff }`.
// scripts/build-wasm.js puts this file and the Emscripten glue into release/wasm/main.js.
// States and grammars live in wasm memory: they are released when their JavaScript objects are collected, and a
// grammar or a registry also by `dispose()`. States of this module and of JavaScript vscode-textmate, or of two
// instances of this module, are not interchangeable.

const RAW = Symbol.for('vscode-textmate-wasm.rawGrammar');

const EXPORTS = [
	'_malloc', '_free', '_tm_out_ptr', '_tm_out_len',
	'_tm_registry_new', '_tm_registry_free', '_tm_registry_add_source', '_tm_registry_probe', '_tm_registry_set_theme',
	'_tm_registry_get_color_map', '_tm_registry_load_grammar',
	'_tm_grammar_free', '_tm_grammar_tokenize_line', '_tm_grammar_tokenize_line2',
	'_tm_state_free', '_tm_state_equals', '_tm_state_depth', '_tm_diff_state_stacks', '_tm_apply_state_stack_diff',
];

function isBytes(o) {
	return Object.prototype.toString.call(o) === '[object ArrayBuffer]' || ArrayBuffer.isView(o);
}

function isResponse(o) {
	return !!o && typeof o === 'object' && typeof o.arrayBuffer === 'function';
}

async function toBytes(data) {
	if (ArrayBuffer.isView(data)) {
		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	}
	if (isBytes(data)) {
		return new Uint8Array(data);
	}
	if (isResponse(data)) {
		return new Uint8Array(await data.arrayBuffer());
	}
	throw new TypeError('vscode-textmate wasm: pass the bytes of vscode-textmate.wasm (an ArrayBuffer, a typed array or a Response)');
}

/**
 * @param {(moduleArg: object) => Promise<any>} factory The Emscripten module factory.
 * @param {ArrayBuffer | ArrayBufferView | { arrayBuffer(): Promise<ArrayBuffer> } | { data: any, print?: (s: string) => void, printErr?: (s: string) => void }} options
 */
async function createApi(factory, options) {
	const opts = isBytes(options) || isResponse(options) ? { data: options } : (options || {});
	const wasmBinary = await toBytes(opts.data);
	const errLines = [];
	let failed;
	const failure = new Promise((_, reject) => failed = reject);
	const M = await Promise.race([failure, factory({
		// Instantiates the module from the bytes, as vscode-oniguruma does: nothing is fetched or read.
		instantiateWasm: (imports, receive) => {
			WebAssembly.instantiate(wasmBinary, imports).then(r => receive(r.instance), err => failed(err));
			return {};
		},
		print: typeof opts.print === 'function' ? opts.print : () => { },
		printErr: s => {
			errLines.push(s);
			if (typeof opts.printErr === 'function') {
				opts.printErr(s);
			}
		},
	})]);

	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	// A panic aborts the module: its memory may be left inconsistent, so it is never called again.
	let dead;
	function fatal(err) {
		if (dead === undefined) {
			const printed = errLines.filter(l => !/RUST_BACKTRACE/.test(l)).join(' ').trim();
			dead = printed || String((err && err.message) || err);
		}
		return new Error('vscode-textmate wasm: the module aborted: ' + dead);
	}
	function guard(f) {
		return (a, b, c, d, e, g, h, i, j) => {
			if (dead !== undefined) {
				throw new Error('vscode-textmate wasm: the module aborted earlier and can\'t be used anymore: ' + dead);
			}
			errLines.length = 0;
			try {
				return f(a, b, c, d, e, g, h, i, j);
			} catch (err) {
				throw fatal(err);
			}
		};
	}
	const X = {};
	for (const name of EXPORTS) {
		if (typeof M[name] !== 'function') {
			throw new Error(`vscode-textmate wasm: the module doesn't export ${name}`);
		}
		X[name] = guard(M[name]);
	}
	function release(f) {
		return h => {
			if (dead === undefined) {
				try {
					f(h);
				} catch (err) {
					fatal(err);
				}
			}
		};
	}
	const states = new FinalizationRegistry(release(M._tm_state_free));
	const grammars = new FinalizationRegistry(release(M._tm_grammar_free));
	const registries = new FinalizationRegistry(release(M._tm_registry_free));

	/** The text that the last call wrote to the out buffer. */
	function out() {
		const p = X._tm_out_ptr() >>> 0;
		const l = X._tm_out_len() >>> 0;
		return l === 0 ? '' : decoder.decode(M.HEAPU8.subarray(p, p + l));
	}

	/** The `HEAPU32` index of a tokenize call's result; throws where JavaScript throws, as a `RangeError` like its stack overflow. */
	function tokenizeResult(address) {
		if (address === 0) {
			throw new RangeError(out());
		}
		return (address >>> 0) >>> 2;
	}

	/** Calls `fn` with a (pointer, length) pair of UTF-8 in wasm memory per string; an empty string is (0, 0). */
	function withStrings(strs, fn) {
		const ptrs = [];
		const args = [];
		try {
			for (const s of strs) {
				if (!s) {
					args.push(0, 0);
					continue;
				}
				const cap = s.length * 3 + 1;
				const p = X._malloc(cap) >>> 0;
				if (!p) {
					throw new Error('vscode-textmate wasm: out of memory');
				}
				ptrs.push(p);
				const { written } = encoder.encodeInto(s, M.HEAPU8.subarray(p, p + cap));
				args.push(p, written);
			}
			return fn(...args);
		} finally {
			if (dead === undefined) {
				for (const p of ptrs) {
					X._free(p);
				}
			}
		}
	}

	let lineBuf = 0;
	let lineCap = 0;
	/** Writes a line to the line buffer, which grows as needed, and returns its UTF-8 length. */
	function putLine(s) {
		const need = s.length * 3 + 1;
		if (need > lineCap) {
			const cap = Math.max(need, 2 * lineCap, 4096);
			if (lineBuf) {
				X._free(lineBuf);
				lineBuf = 0;
				lineCap = 0;
			}
			const p = X._malloc(cap) >>> 0;
			if (!p) {
				throw new Error('vscode-textmate wasm: out of memory');
			}
			lineBuf = p;
			lineCap = cap;
		}
		return encoder.encodeInto(s, M.HEAPU8.subarray(lineBuf, lineBuf + lineCap)).written;
	}

	function fontsFrom(list) {
		return list.map(([startIndex, endIndex, fontFamily, fontSizeMultiplier, lineHeightMultiplier]) => ({
			startIndex,
			endIndex,
			fontFamily,
			fontSizeMultiplier,
			lineHeightMultiplier,
		}));
	}

	class StateStack {
		constructor(h) {
			this._stackElementBrand = undefined;
			this._h = h;
			if (h) {
				states.register(this, h);
			}
		}
		get depth() {
			return X._tm_state_depth(this._h);
		}
		clone() {
			return this;
		}
		equals(other) {
			return other instanceof StateStack && (other._h === this._h || X._tm_state_equals(this._h, other._h) === 1);
		}
	}

	const INITIAL = new StateStack(0);

	function asState(s) {
		if (!s) {
			return INITIAL;
		}
		if (!(s instanceof StateStack)) {
			throw new Error('vscode-textmate wasm: the state comes from another instance of vscode-textmate');
		}
		return s;
	}

	/** Wraps a returned state handle, which holds one reference. */
	function wrapState(h, prev) {
		h = h >>> 0;
		if (h === prev._h) {
			if (h) {
				X._tm_state_free(h);
			}
			return prev;
		}
		return h ? new StateStack(h) : INITIAL;
	}

	class Grammar {
		constructor(h) {
			this._h = h;
			grammars.register(this, h, this);
		}
		/** Releases the grammar's memory now. The grammar can't be used afterwards. */
		dispose() {
			const h = this._h;
			if (h) {
				this._h = 0;
				grammars.unregister(this);
				X._tm_grammar_free(h);
			}
		}
		_handle() {
			if (!this._h) {
				throw new Error('vscode-textmate wasm: the grammar was disposed');
			}
			return this._h;
		}
		tokenizeLine(lineText, prevState, timeLimit = 0) {
			const g = this._handle();
			const prev = asState(prevState);
			const len = putLine(lineText);
			const p = tokenizeResult(X._tm_grammar_tokenize_line(g, lineBuf, len, prev._h, timeLimit >>> 0));
			const H = M.HEAPU32;
			const state = H[p];
			const stoppedEarly = H[p + 1] !== 0;
			const o = JSON.parse(out());
			return {
				tokens: o.tokens.map(([startIndex, endIndex, scopes]) => ({ startIndex, endIndex, scopes })),
				ruleStack: wrapState(state, prev),
				stoppedEarly,
				fonts: fontsFrom(o.fonts),
			};
		}
		tokenizeLine2(lineText, prevState, timeLimit = 0) {
			const g = this._handle();
			const prev = asState(prevState);
			const len = putLine(lineText);
			const p = tokenizeResult(X._tm_grammar_tokenize_line2(g, lineBuf, len, prev._h, timeLimit >>> 0));
			const H = M.HEAPU32;
			const state = H[p];
			const stoppedEarly = H[p + 1] !== 0;
			const fontCount = H[p + 2];
			const n = H[p + 3];
			const tokens = H.slice(p + 4, p + 4 + n);
			return {
				tokens,
				ruleStack: wrapState(state, prev),
				stoppedEarly,
				fonts: fontCount ? fontsFrom(JSON.parse(out())) : [],
			};
		}
	}

	class Registry {
		constructor(options) {
			this._options = options || {};
			this._h = X._tm_registry_new() >>> 0;
			registries.register(this, this._h, this);
			/** The promise of adding the grammar of each scope that was asked for. */
			this._sources = new Map();
			/** A copy of the color map given to setTheme, which getColorMap returns as JavaScript does. */
			this._givenColorMap = undefined;
			if (this._options.theme || this._options.colorMap) {
				this.setTheme(this._options.theme, this._options.colorMap);
			}
		}
		/** Releases the registry's memory now. Grammars it loaded stay usable. */
		dispose() {
			const h = this._h;
			if (h) {
				this._h = 0;
				registries.unregister(this);
				this._sources.clear();
				X._tm_registry_free(h);
			}
		}
		_handle() {
			if (!this._h) {
				throw new Error('vscode-textmate wasm: the registry was disposed');
			}
			return this._h;
		}
		setTheme(theme, colorMap) {
			const h = this._handle();
			const colors = Array.isArray(colorMap) ? JSON.stringify(Array.from(colorMap, c => typeof c === 'string' ? c : '')) : '';
			const ok = withStrings([JSON.stringify(theme === undefined ? null : theme), colors],
				(tp, tl, cp, cl) => X._tm_registry_set_theme(h, tp, tl, cp, cl));
			if (!ok) {
				throw new Error(out());
			}
			this._givenColorMap = Array.isArray(colorMap) ? Array.from(colorMap) : undefined;
		}
		getColorMap() {
			const h = this._handle();
			// As in JavaScript: a color map that was given is returned as it was given, null or a hole at id 0
			// included, and id 0 of one that the theme built is a hole.
			if (this._givenColorMap) {
				return this._givenColorMap.slice(0);
			}
			X._tm_registry_get_color_map(h);
			const m = JSON.parse(out());
			if (m.length && m[0] === '') {
				delete m[0];
			}
			return m;
		}
		loadGrammar(initialScopeName) {
			return this._load(initialScopeName, 0, '');
		}
		loadGrammarWithEmbeddedLanguages(initialScopeName, initialLanguage, embeddedLanguages) {
			return this.loadGrammarWithConfiguration(initialScopeName, initialLanguage, { embeddedLanguages });
		}
		loadGrammarWithConfiguration(initialScopeName, initialLanguage, configuration) {
			return this._load(initialScopeName, initialLanguage, JSON.stringify(configuration || {}));
		}
		/** Asks the host for the grammar of a scope once, and adds it. A failure stays, as in JavaScript. */
		_ensureSource(scopeName) {
			let p = this._sources.get(scopeName);
			if (!p) {
				p = this._addSource(scopeName);
				this._sources.set(scopeName, p);
			}
			return p;
		}
		async _addSource(scopeName) {
			const raw = await this._options.loadGrammar(scopeName);
			if (!raw || !this._h) {
				return;
			}
			const injections = typeof this._options.getInjections === 'function' ? this._options.getInjections(scopeName) : undefined;
			const src = raw[RAW] || { content: JSON.stringify(raw), path: 'grammar.json' };
			const h = this._handle();
			const ok = withStrings([scopeName, src.path, src.content, Array.isArray(injections) ? JSON.stringify(injections) : ''],
				(sp, sl, pp, pl, tp, tl, ip, il) => X._tm_registry_add_source(h, sp, sl, pp, pl, tp, tl, ip, il));
			if (!ok) {
				throw new Error(out());
			}
		}
		/** Loads the grammars that the scope needs, as the module asks for them, then the grammar itself. */
		async _load(scopeName, initialLanguage, configuration) {
			const awaited = new Set();
			for (; ;) {
				const h = this._h;
				if (!h) {
					return null;
				}
				const missing = withStrings([scopeName], (sp, sl) => X._tm_registry_probe(h, sp, sl));
				const toAwait = missing ? JSON.parse(out()).filter(s => !awaited.has(s)) : [];
				if (toAwait.length === 0) {
					break;
				}
				for (const s of toAwait) {
					awaited.add(s);
				}
				await Promise.all(toAwait.map(s => this._ensureSource(s)));
			}
			const h = this._h;
			const g = withStrings([scopeName, configuration],
				(sp, sl, cp, cl) => X._tm_registry_load_grammar(h, sp, sl, initialLanguage >>> 0, cp, cl)) >>> 0;
			if (!g) {
				const e = out();
				if (e) {
					throw new Error(e);
				}
				return null;
			}
			return new Grammar(g);
		}
	}

	/** Defers parsing to the module, which parses the content as JSON or plist by the file extension, as in JavaScript. */
	function parseRawGrammar(content, filePath) {
		return { [RAW]: { content, path: filePath || '' } };
	}

	function diffStateStacksRefEq(first, second) {
		X._tm_diff_state_stacks(asState(first)._h, asState(second)._h);
		return JSON.parse(out());
	}

	function applyStateStackDiff(stack, diff) {
		const s = asState(stack);
		const h = withStrings([JSON.stringify(diff)], (p, l) => X._tm_apply_state_stack_diff(s._h, p, l)) >>> 0;
		if (h === 0xFFFFFFFF) {
			throw new Error(`vscode-textmate wasm: ${out()}`);
		}
		return h ? new StateStack(h) : INITIAL;
	}

	return { Registry, INITIAL, parseRawGrammar, diffStateStacksRefEq, applyStateStackDiff };
}

if (typeof module === 'object' && module && module.exports) {
	module.exports = { createApi };
}
