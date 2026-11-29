/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/
// @ts-check
'use strict';

// Checks `vscode-textmate/wasm` against `vscode-textmate` on the tokenization tests in test-cases.
//
//   node scripts/wasm-smoke.js [dir]
//
// Both packages are resolved from `dir` (by default, this repository): pass the folder of a project that installed the
// packed tarball to check what `npm publish` would ship. Each test line is tokenized by both, and the tokens, the
// binary tokens with a theme, the state stacks and their diffs must be equal, and equal to the expected tokens.

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const ROOT = path.join(__dirname, '..');
const dir = path.resolve(process.argv[2] || ROOT);
const req = createRequire(path.join(dir, 'package.json'));

const SUITES = [
	'test-cases/first-mate/tests.json',
	'test-cases/suite1/tests.json',
	'test-cases/suite1/whileTests.json',
];

const failures = [];
function check(ok, message) {
	if (!ok) {
		failures.push(message);
		if (failures.length <= 20) {
			console.error(`FAIL ${message}`);
		}
	}
}

function same(a, b) {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** Runs `fn`, which must throw an error whose message includes `text`. */
function throws(fn, text, message) {
	try {
		fn();
	} catch (e) {
		check(String(e && e.message).includes(text), `${message}: threw ${e && e.message}`);
		return;
	}
	check(false, `${message}: didn't throw`);
}

async function main() {
	const js = req('vscode-textmate');
	const wasmPath = req.resolve('vscode-textmate/wasm');
	const wasmModule = req('vscode-textmate/wasm');
	const onigPath = req.resolve('vscode-oniguruma');
	const oniguruma = req('vscode-oniguruma');
	console.log(`vscode-textmate:      ${req.resolve('vscode-textmate')} (${req('vscode-textmate/package.json').version})`);
	console.log(`vscode-textmate/wasm: ${wasmPath}`);
	console.log(`vscode-oniguruma:     ${onigPath}`);

	const onigWasm = fs.readFileSync(path.join(path.dirname(onigPath), 'onig.wasm'));
	await oniguruma.loadWASM(onigWasm.buffer.slice(onigWasm.byteOffset, onigWasm.byteOffset + onigWasm.byteLength));
	const onigLib = Promise.resolve({
		createOnigScanner: sources => new oniguruma.OnigScanner(sources),
		createOnigString: s => new oniguruma.OnigString(s),
	});

	// The bytes, passed in as VS Code passes those of onig.wasm.
	const bytes = fs.readFileSync(path.join(path.dirname(wasmPath), 'vscode-textmate.wasm'));
	console.log(`vscode-textmate.wasm: ${bytes.byteLength} bytes`);
	const wasm = await wasmModule.loadWASM({ data: bytes, printErr: s => console.error(`wasm: ${s}`) });

	const theme = js.parseRawGrammar(fs.readFileSync(path.join(ROOT, 'test-cases/themes/dark_plus.json'), 'utf8'), 'dark_plus.json');
	check(wasm.INITIAL.depth === js.INITIAL.depth, `INITIAL.depth ${wasm.INITIAL.depth} != ${js.INITIAL.depth}`);

	let tests = 0;
	let lines = 0;
	let tokens = 0;
	for (const suite of SUITES) {
		const location = path.join(ROOT, suite);
		for (const test of JSON.parse(fs.readFileSync(location, 'utf8'))) {
			tests++;
			let scopeName = test.grammarScopeName;
			const jsByScope = {};
			const wasmByScope = {};
			for (const grammarPath of test.grammars) {
				const content = fs.readFileSync(path.join(path.dirname(location), grammarPath), 'utf8');
				const raw = js.parseRawGrammar(content, grammarPath);
				jsByScope[raw.scopeName] = raw;
				// The wasm build's raw grammars can't be read: take the scope name from the JavaScript parse.
				wasmByScope[raw.scopeName] = wasm.parseRawGrammar(content, grammarPath);
				if (!scopeName && grammarPath === test.grammarPath) {
					scopeName = raw.scopeName;
				}
			}
			const getInjections = s => s === scopeName ? test.grammarInjections : undefined;
			const jsRegistry = new js.Registry({ onigLib, theme, loadGrammar: async s => jsByScope[s], getInjections });
			const wasmRegistry = new wasm.Registry({ theme, loadGrammar: async s => wasmByScope[s], getInjections });
			const jsGrammar = await jsRegistry.loadGrammar(scopeName);
			const wasmGrammar = await wasmRegistry.loadGrammar(scopeName);
			if (!jsGrammar || !wasmGrammar) {
				check(false, `${test.desc}: no grammar for ${scopeName}`);
				continue;
			}
			check(same(wasmRegistry.getColorMap().slice(1), jsRegistry.getColorMap().slice(1)), `${test.desc}: getColorMap`);

			let jsState = js.INITIAL;
			let wasmState = wasm.INITIAL;
			for (const { line, tokens: expectedTokens } of test.lines) {
				lines++;
				const where = `${test.desc}: ${JSON.stringify(line)}`;
				// As vscode-textmate's tests, which leave out the empty tokens of a line that isn't empty.
				const expected = (line.length > 0 ? expectedTokens.filter(t => t.value.length > 0) : expectedTokens).map(t => ({ value: t.value, scopes: t.scopes }));
				const jsResult = jsGrammar.tokenizeLine(line, jsState);
				const wasmResult = wasmGrammar.tokenizeLine(line, wasmState);
				const jsTokens = jsResult.tokens.map(t => ({ value: line.substring(t.startIndex, t.endIndex), scopes: t.scopes }));
				const wasmTokens = wasmResult.tokens.map(t => ({ value: line.substring(t.startIndex, t.endIndex), scopes: t.scopes }));
				tokens += wasmTokens.length;
				check(same(wasmTokens, expected), `${where}: the wasm tokens differ from the expected tokens`);
				check(same(wasmTokens, jsTokens), `${where}: the wasm tokens differ from vscode-textmate's`);
				check(wasmResult.stoppedEarly === jsResult.stoppedEarly, `${where}: stoppedEarly`);
				check(same(wasmResult.fonts, jsResult.fonts), `${where}: fonts`);

				const jsResult2 = jsGrammar.tokenizeLine2(line, jsState);
				const wasmResult2 = wasmGrammar.tokenizeLine2(line, wasmState);
				check(same(Array.from(wasmResult2.tokens), Array.from(jsResult2.tokens)), `${where}: tokenizeLine2`);
				check(same(wasmResult2.fonts, jsResult2.fonts), `${where}: tokenizeLine2 fonts`);
				check(wasmResult2.ruleStack.equals(wasmResult.ruleStack) === jsResult2.ruleStack.equals(jsResult.ruleStack), `${where}: equals`);
				check(wasmResult.ruleStack.depth === jsResult.ruleStack.depth, `${where}: depth`);
				check(wasmResult.ruleStack.equals(wasmState) === jsResult.ruleStack.equals(jsState), `${where}: equals the previous state`);

				// The state that vscode-textmate's users rebuild from a diff, as in the tests.
				const wasmDiff = wasm.diffStateStacksRefEq(wasmState, wasmResult.ruleStack);
				const jsDiff = js.diffStateStacksRefEq(jsState, jsResult.ruleStack);
				check(same(wasmDiff, jsDiff), `${where}: diffStateStacksRefEq`);
				const applied = wasm.applyStateStackDiff(wasmState, wasmDiff);
				check(!!applied && applied.equals(wasmResult.ruleStack), `${where}: applyStateStackDiff`);
				jsState = jsResult.ruleStack;
				wasmState = applied || wasm.INITIAL;
			}
			wasmGrammar.dispose();
			throws(() => wasmGrammar.tokenizeLine('x', wasm.INITIAL), 'disposed', `${test.desc}: a disposed grammar`);
			wasmRegistry.dispose();
		}
	}

	// A theme whose color map is frozen, as VS Code sets it.
	const colorMap = ['', '#FFFFFF', '#000000', '#FF0000'];
	const frozenTheme = { settings: [{ settings: { foreground: '#FFFFFF', background: '#000000' } }, { scope: 'keyword', settings: { foreground: '#FF0000' } }] };
	const jsRegistry = new js.Registry({ onigLib, loadGrammar: async () => null });
	const wasmRegistry = new wasm.Registry({ loadGrammar: async () => null });
	jsRegistry.setTheme(frozenTheme, colorMap);
	wasmRegistry.setTheme(frozenTheme, colorMap);
	check(same(wasmRegistry.getColorMap(), jsRegistry.getColorMap()), 'getColorMap with a frozen color map');
	const missing = { settings: [{ scope: 'keyword', settings: { foreground: '#ABCDEF' } }] };
	throws(() => jsRegistry.setTheme(missing, colorMap), 'Missing color in color map - #ABCDEF', 'vscode-textmate with a color missing from the color map');
	throws(() => wasmRegistry.setTheme(missing, colorMap), 'Missing color in color map - #ABCDEF', 'wasm with a color missing from the color map');
	wasmRegistry.setTheme(frozenTheme, colorMap);
	check(same(wasmRegistry.getColorMap(), jsRegistry.getColorMap()), 'getColorMap after a failed setTheme');
	wasmRegistry.dispose();

	// Id 0 of a color map, entry by entry, which JSON doesn't tell apart: VS Code's has a hole there.
	const shape = m => Array.from({ length: m.length }, (_, i) => !(i in m) ? '<hole>' : m[i] === undefined ? '<undefined>' : m[i] === null ? '<null>' : m[i]);
	for (const [desc, given] of [['null', [null, '#FFFFFF', '#000000', '#FF0000']], ['a hole', [, '#FFFFFF', '#000000', '#FF0000']], ['no color map', undefined]]) {
		const jsShape = new js.Registry({ onigLib, theme: frozenTheme, colorMap: given, loadGrammar: async () => null }).getColorMap();
		const w = new wasm.Registry({ theme: frozenTheme, colorMap: given, loadGrammar: async () => null });
		const wasmShape = w.getColorMap();
		w.dispose();
		check(same(shape(wasmShape), shape(jsShape)), `getColorMap with ${desc} at id 0: ${JSON.stringify(shape(wasmShape))} instead of ${JSON.stringify(shape(jsShape))}`);
	}

	// States of another instance.
	const other = await wasmModule.loadWASM(bytes);
	throws(() => other.diffStateStacksRefEq(wasm.INITIAL, other.INITIAL), 'another instance', 'a state of another instance');
	const jsGrammar = await new js.Registry({ onigLib, loadGrammar: async () => js.parseRawGrammar('{"scopeName":"source.x","patterns":[]}', 'x.json') }).loadGrammar('source.x');
	const otherGrammar = await new other.Registry({ loadGrammar: async () => other.parseRawGrammar('{"scopeName":"source.x","patterns":[]}', 'x.json') }).loadGrammar('source.x');
	const jsState = jsGrammar && jsGrammar.tokenizeLine('x', js.INITIAL).ruleStack;
	throws(() => otherGrammar && otherGrammar.tokenizeLine('x', jsState), 'another instance', 'a state of vscode-textmate');

	// Diffs from and to INITIAL, which vscode-textmate counts as an element of the stack.
	const g = await new js.Registry({ onigLib, loadGrammar: async () => js.parseRawGrammar('{"scopeName":"source.x","patterns":[{"begin":"a","end":"b","name":"x"}]}', 'x.json') }).loadGrammar('source.x');
	const wg = await new wasm.Registry({ loadGrammar: async () => wasm.parseRawGrammar('{"scopeName":"source.x","patterns":[{"begin":"a","end":"b","name":"x"}]}', 'x.json') }).loadGrammar('source.x');
	if (g && wg) {
		const jsOpen = g.tokenizeLine('a', js.INITIAL).ruleStack;
		const wasmOpen = wg.tokenizeLine('a', wasm.INITIAL).ruleStack;
		for (const [name, jsFrom, jsTo, wasmFrom, wasmTo] of [
			['INITIAL to INITIAL', js.INITIAL, js.INITIAL, wasm.INITIAL, wasm.INITIAL],
			['INITIAL to a state', js.INITIAL, jsOpen, wasm.INITIAL, wasmOpen],
			['a state to INITIAL', jsOpen, js.INITIAL, wasmOpen, wasm.INITIAL],
		]) {
			const jsDiff = js.diffStateStacksRefEq(jsFrom, jsTo);
			const wasmDiff = wasm.diffStateStacksRefEq(wasmFrom, wasmTo);
			check(same(wasmDiff, jsDiff), `diffStateStacksRefEq ${name}: ${JSON.stringify(wasmDiff)} != ${JSON.stringify(jsDiff)}`);
			const applied = wasm.applyStateStackDiff(wasmFrom, wasmDiff);
			check(!!applied && applied.equals(wasmTo), `applyStateStackDiff ${name}`);
		}
		throws(() => wasm.applyStateStackDiff(wasm.INITIAL, /** @type {any} */ ({ toJSON: () => undefined })), 'vscode-textmate wasm', 'applyStateStackDiff with a diff that isn\'t JSON');
	} else {
		check(false, 'no grammar for the INITIAL diffs');
	}

	console.log(`${tests} tests, ${lines} lines, ${tokens} tokens: ${failures.length ? `${failures.length} failures` : 'the wasm build and vscode-textmate agree'}`);
	if (failures.length) {
		process.exit(1);
	}
}

main().catch(e => {
	console.error(e);
	process.exit(1);
});
