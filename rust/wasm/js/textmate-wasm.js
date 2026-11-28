/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/
'use strict';

// The vscode-textmate API on top of the WebAssembly build of the Rust port (`src/main.rs`).
// `await create()` returns `{ Registry, INITIAL, parseRawGrammar, diffStateStacksRefEq, applyStateStackDiff }`.
// States and grammars live in wasm memory; they are released when their JavaScript objects are collected.
// States of this module and of JavaScript vscode-textmate are not interchangeable.

const fs = require('fs');
const path = require('path');

const BUILD_DIR = path.join(__dirname, '..', 'target', 'wasm32-unknown-emscripten', 'release');
const RAW = Symbol('rawGrammar');

/**
 * Loads the module.
 * @param {{ factory?: Function, wasmBinary?: Uint8Array }} [opts]
 */
async function create(opts = {}) {
	const factory = opts.factory || require(path.join(BUILD_DIR, 'vscode-textmate-wasm.js'));
	const wasmBinary = opts.wasmBinary || fs.readFileSync(path.join(BUILD_DIR, 'vscode_textmate_wasm.wasm'));
	const M = await factory({ wasmBinary, print() { }, printErr: s => console.error(s) });

	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	/** The text that the last call wrote to the out buffer. */
	function out() {
		const p = M._tm_out_ptr() >>> 0;
		const l = M._tm_out_len() >>> 0;
		return l === 0 ? '' : decoder.decode(M.HEAPU8.subarray(p, p + l));
	}

	/** Calls `fn` with a (pointer, length) pair of UTF-8 in wasm memory per string. */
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
				const p = M._malloc(cap) >>> 0;
				ptrs.push(p);
				const { written } = encoder.encodeInto(s, M.HEAPU8.subarray(p, p + cap));
				args.push(p, written);
			}
			return fn(...args);
		} finally {
			for (const p of ptrs) {
				M._free(p);
			}
		}
	}

	let lineBuf = 0;
	let lineCap = 0;
	/** Writes a line to the persistent line buffer and returns its UTF-8 length. */
	function putLine(s) {
		const need = s.length * 3 + 1;
		if (need > lineCap) {
			if (lineBuf) {
				M._free(lineBuf);
			}
			lineCap = Math.max(need, 2 * lineCap, 4096);
			lineBuf = M._malloc(lineCap) >>> 0;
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

	const states = new FinalizationRegistry(h => M._tm_state_free(h));

	class StateStack {
		constructor(h) {
			this._h = h;
			if (h) {
				states.register(this, h);
			}
		}
		get depth() {
			return M._tm_state_depth(this._h);
		}
		clone() {
			return this;
		}
		equals(other) {
			return other instanceof StateStack && (other._h === this._h || M._tm_state_equals(this._h, other._h) === 1);
		}
	}

	const INITIAL = new StateStack(0);

	/** Wraps a returned state handle, which holds one reference. */
	function wrapState(h, prev) {
		h = h >>> 0;
		if (h === prev._h) {
			if (h) {
				M._tm_state_free(h);
			}
			return prev;
		}
		return h ? new StateStack(h) : INITIAL;
	}

	const grammars = new FinalizationRegistry(h => M._tm_grammar_free(h));

	class Grammar {
		constructor(h) {
			this._h = h;
			grammars.register(this, h);
		}
		tokenizeLine(lineText, prevState, timeLimit = 0) {
			const prev = prevState || INITIAL;
			const len = putLine(lineText);
			const p = (M._tm_grammar_tokenize_line(this._h, lineBuf, len, prev._h, timeLimit >>> 0) >>> 0) >>> 2;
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
			const prev = prevState || INITIAL;
			const len = putLine(lineText);
			const p = (M._tm_grammar_tokenize_line2(this._h, lineBuf, len, prev._h, timeLimit >>> 0) >>> 0) >>> 2;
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
			this._h = M._tm_registry_new() >>> 0;
			this._asked = new Set();
			if (this._options.theme) {
				this.setTheme(this._options.theme, this._options.colorMap);
			}
		}
		dispose() {
			if (this._h) {
				M._tm_registry_free(this._h);
				this._h = 0;
			}
		}
		setTheme(theme, colorMap) {
			const ok = withStrings([JSON.stringify(theme), colorMap ? JSON.stringify(colorMap) : ''], (tp, tl, cp, cl) =>
				M._tm_registry_set_theme(this._h, tp, tl, cp, cl));
			if (!ok) {
				throw new Error(out());
			}
		}
		getColorMap() {
			M._tm_registry_get_color_map(this._h);
			return JSON.parse(out());
		}
		loadGrammar(scopeName) {
			return this._load(scopeName, 0, '');
		}
		loadGrammarWithConfiguration(scopeName, initialLanguage, configuration) {
			return this._load(scopeName, initialLanguage, JSON.stringify(configuration || {}));
		}
		/** Asks the host for the grammar of a scope and adds it. */
		async _ask(scopeName) {
			this._asked.add(scopeName);
			const raw = await this._options.loadGrammar(scopeName);
			if (!raw) {
				return;
			}
			const injections = typeof this._options.getInjections === 'function' ? this._options.getInjections(scopeName) : undefined;
			const { content, path: filePath } = raw[RAW] || { content: JSON.stringify(raw), path: 'grammar.json' };
			const ok = withStrings([scopeName, filePath, content, Array.isArray(injections) ? JSON.stringify(injections) : ''],
				(sp, sl, pp, pl, tp, tl, ip, il) => M._tm_registry_add_source(this._h, sp, sl, pp, pl, tp, tl, ip, il));
			if (!ok) {
				throw new Error(out());
			}
		}
		async _load(scopeName, initialLanguage, configuration) {
			for (; ;) {
				const missing = withStrings([scopeName], (sp, sl) => M._tm_registry_probe(this._h, sp, sl));
				const toAsk = missing ? JSON.parse(out()).filter(s => !this._asked.has(s)) : [];
				if (toAsk.length === 0) {
					break;
				}
				for (const s of toAsk) {
					await this._ask(s);
				}
			}
			const g = withStrings([scopeName, configuration], (sp, sl, cp, cl) =>
				M._tm_registry_load_grammar(this._h, sp, sl, initialLanguage >>> 0, cp, cl)) >>> 0;
			if (g === 0) {
				const e = out();
				if (e) {
					throw new Error(e);
				}
				return null;
			}
			return new Grammar(g);
		}
	}

	/** Defers parsing to the module: the content is parsed as JSON or plist by the file extension, as in JavaScript. */
	function parseRawGrammar(content, filePath) {
		return { [RAW]: { content, path: filePath || '' } };
	}

	function diffStateStacksRefEq(first, second) {
		M._tm_diff_state_stacks(first ? first._h : 0, second ? second._h : 0);
		return JSON.parse(out());
	}

	function applyStateStackDiff(stack, diff) {
		const h = withStrings([JSON.stringify(diff)], (p, l) => M._tm_apply_state_stack_diff(stack ? stack._h : 0, p, l)) >>> 0;
		return h ? new StateStack(h) : INITIAL;
	}

	return { Registry, INITIAL, parseRawGrammar, diffStateStacksRefEq, applyStateStackDiff };
}

module.exports = { create };
