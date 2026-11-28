/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/
'use strict';

// Compares the WebAssembly build with JavaScript vscode-textmate on vscode-oniguruma, in one process:
// `node --max-old-space-size=8192 js/bench.js <dataDir> [tag...]`
// VSCODE_ROOT points to a folder whose node_modules has vscode-textmate and vscode-oniguruma;
// VSCODE_TEXTMATE_JS names another vscode-textmate build (as in oracle-js/dump.js), such as this repository's out/src/main.js.
// Per corpus: grammar load, a cold pass, then warm passes (best of WARM_RUNS, alternating JS and WebAssembly),
// then, outside the timing, a pass that compares every line's tokens. Exits with 1 when any differ, and with 2 when the arguments select no corpus.

const fs = require('fs');
const path = require('path');
const { create } = require('./textmate-wasm.js');

const ROOT = process.env.VSCODE_ROOT || path.join(__dirname, '..', '..', '..', '..', 'vscode');
const vsctmPath = process.env.VSCODE_TEXTMATE_JS ? path.resolve(process.env.VSCODE_TEXTMATE_JS) : path.join(ROOT, 'node_modules', 'vscode-textmate', 'release', 'main.js');
const onigDir = path.join(ROOT, 'node_modules', 'vscode-oniguruma', 'release');
const wasmDir = path.join(__dirname, '..', 'target', 'wasm32-unknown-emscripten', 'release');

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const tick = () => new Promise(resolve => setImmediate(resolve));
const kb = bytes => `${(bytes / 1024).toFixed(0)} KB`;
const corpusTag = file => file.slice('corpus-'.length, -'.json'.length);

function run(api, grammar, lines) {
	let state = api.INITIAL;
	let tokens = 0;
	for (const line of lines) {
		const r = grammar.tokenizeLine2(line, state, 0);
		tokens += r.tokens.length / 2;
		state = r.ruleStack;
	}
	return tokens;
}

function sameTokens(a, b) {
	if (a.length !== b.length) {
		return false;
	}
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) {
			return false;
		}
	}
	return true;
}

function firstDifference(js, wasm, lines) {
	let s1 = js.api.INITIAL;
	let s2 = wasm.api.INITIAL;
	for (let i = 0; i < lines.length; i++) {
		const r1 = js.grammar.tokenizeLine2(lines[i], s1, 0);
		const r2 = wasm.grammar.tokenizeLine2(lines[i], s2, 0);
		if (!sameTokens(r1.tokens, r2.tokens)) {
			return i;
		}
		s1 = r1.ruleStack;
		s2 = r2.ruleStack;
	}
	return -1;
}

async function main() {
	const [dataDir, ...tags] = process.argv.slice(2);
	if (!dataDir) {
		console.error('usage: node js/bench.js <dataDir> [tag...]');
		process.exit(2);
	}
	const warmRuns = Number(process.env.WARM_RUNS || 5);

	let t = performance.now();
	const vsctm = require(vsctmPath);
	const onig = require(path.join(onigDir, 'main.js'));
	const onigBytes = fs.readFileSync(path.join(onigDir, 'onig.wasm'));
	await onig.loadWASM({ data: onigBytes.buffer.slice(onigBytes.byteOffset, onigBytes.byteOffset + onigBytes.byteLength), print() { } });
	const jsModuleMs = performance.now() - t;
	const onigLib = Promise.resolve({
		createOnigScanner: patterns => new onig.OnigScanner(patterns),
		createOnigString: s => new onig.OnigString(s),
	});

	t = performance.now();
	const tm = await create();
	const wasmModuleMs = performance.now() - t;

	const byScope = new Map(readJson(path.join(dataDir, 'grammars.json')).map(g => [g.scopeName, g]));
	const theme = readJson(path.join(dataDir, 'theme.json'));
	const sources = api => ({
		theme,
		loadGrammar: async s => {
			const g = byScope.get(s);
			return g ? api.parseRawGrammar(fs.readFileSync(g.path, 'utf8'), g.path) : null;
		},
		getInjections: s => {
			const g = byScope.get(s);
			return g && Array.isArray(g.injections) ? g.injections : undefined;
		},
	});
	const jsRegistry = new vsctm.Registry({ onigLib, ...sources(vsctm) });
	const wasmRegistry = new tm.Registry(sources(tm));

	const available = fs.readdirSync(dataDir).filter(f => f.startsWith('corpus-') && f.endsWith('.json')).sort();
	const unknown = tags.filter(tag => !available.some(f => corpusTag(f) === tag));
	const files = available.filter(f => tags.length === 0 || tags.includes(corpusTag(f)));
	if (unknown.length || files.length === 0) {
		console.error(unknown.length ? `not found in ${dataDir}: ${unknown.map(tag => `corpus-${tag}.json`).join(', ')}` : `no corpus-*.json in ${dataDir}`);
		process.exit(2);
	}

	console.log(`module load: JS (vscode-textmate + vscode-oniguruma) ${jsModuleMs.toFixed(1)} ms, WebAssembly ${wasmModuleMs.toFixed(1)} ms`);
	const jsBytes = fs.statSync(vsctmPath).size + fs.statSync(path.join(onigDir, 'main.js')).size + onigBytes.length;
	const wasmBytes = fs.statSync(path.join(wasmDir, 'vscode_textmate_wasm.wasm')).size + fs.statSync(path.join(wasmDir, 'vscode-textmate-wasm.js')).size + fs.statSync(path.join(__dirname, 'textmate-wasm.js')).size;
	console.log(`size: JS ${kb(jsBytes)} (onig.wasm ${kb(onigBytes.length)}), WebAssembly ${kb(wasmBytes)} (.wasm ${kb(fs.statSync(path.join(wasmDir, 'vscode_textmate_wasm.wasm')).size)})`);
	console.log(`warm = best of ${warmRuns}\n`);
	console.log('corpus | lines | tokens | load JS / wasm (ms) | cold JS / wasm (ms) | warm JS / wasm (ms) | warm speedup');
	console.log('---|---:|---:|---:|---:|---:|---:');

	const total = { lines: 0, tokens: 0, jsCold: 0, wasmCold: 0, jsWarm: 0, wasmWarm: 0 };
	let failed = false;
	for (const file of files) {
		const c = readJson(path.join(dataDir, file));
		const configuration = {
			embeddedLanguages: c.embeddedLanguages,
			tokenTypes: Array.isArray(c.tokenTypes) ? Object.fromEntries(c.tokenTypes) : c.tokenTypes,
			balancedBracketSelectors: c.balanced,
			unbalancedBracketSelectors: c.unbalanced,
		};
		const lines = c.lines;
		c.bin = c.scopes = undefined;

		t = performance.now();
		const jsGrammar = await jsRegistry.loadGrammarWithConfiguration(c.scope, c.languageId, configuration);
		const jsLoad = performance.now() - t;
		t = performance.now();
		const wasmGrammar = await wasmRegistry.loadGrammarWithConfiguration(c.scope, c.languageId, configuration);
		const wasmLoad = performance.now() - t;
		const js = { api: vsctm, grammar: jsGrammar };
		const wasm = { api: tm, grammar: wasmGrammar };

		t = performance.now();
		const jsTokens = run(vsctm, jsGrammar, lines);
		const jsCold = performance.now() - t;
		await tick();
		t = performance.now();
		run(tm, wasmGrammar, lines);
		const wasmCold = performance.now() - t;

		let jsWarm = Infinity;
		let wasmWarm = Infinity;
		for (let k = 0; k < warmRuns; k++) {
			await tick();
			t = performance.now();
			run(vsctm, jsGrammar, lines);
			jsWarm = Math.min(jsWarm, performance.now() - t);
			await tick();
			t = performance.now();
			run(tm, wasmGrammar, lines);
			wasmWarm = Math.min(wasmWarm, performance.now() - t);
		}

		let note = '';
		await tick();
		const differs = firstDifference(js, wasm, lines);
		if (differs !== -1) {
			failed = true;
			note = ` (TOKENS DIFFER from line ${differs + 1})`;
		}
		console.log(`${c.name} | ${lines.length} | ${jsTokens} | ${jsLoad.toFixed(1)} / ${wasmLoad.toFixed(1)} | ${jsCold.toFixed(0)} / ${wasmCold.toFixed(0)} | ${jsWarm.toFixed(0)} / ${wasmWarm.toFixed(0)} | ${(jsWarm / wasmWarm).toFixed(2)}x${note}`);
		total.lines += lines.length;
		total.tokens += jsTokens;
		total.jsCold += jsCold;
		total.wasmCold += wasmCold;
		total.jsWarm += jsWarm;
		total.wasmWarm += wasmWarm;
	}
	console.log(`**total** | ${total.lines} | ${total.tokens} | | ${total.jsCold.toFixed(0)} / ${total.wasmCold.toFixed(0)} (${(total.jsCold / total.wasmCold).toFixed(2)}x) | ${total.jsWarm.toFixed(0)} / ${total.wasmWarm.toFixed(0)} | ${(total.jsWarm / total.wasmWarm).toFixed(2)}x`);
	process.exit(failed ? 1 : 0);
}

main().catch(e => {
	console.error(e);
	process.exit(1);
});
