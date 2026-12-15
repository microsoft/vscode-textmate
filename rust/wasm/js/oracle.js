/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/
'use strict';

// Checks the WebAssembly build against token data that JavaScript vscode-textmate produced:
// `node js/oracle.js <dataDir> [tag...]`. Exits with 1 on any difference, and with 2 when the arguments select no corpus.
// For each corpus: tokenizeLine2 from INITIAL, tokenizeLine scopes, a diffStateStacksRefEq/applyStateStackDiff
// round trip per line, tokenizeLine2 replayed from the rebuilt states, and fonts when the data has them.
// It also reports whether a 1 ms time limit stops a long line early, without failing on it, since that depends on the machine's speed.

const fs = require('fs');
const path = require('path');
const { create } = require('./textmate-wasm.js');

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const tick = () => new Promise(resolve => setImmediate(resolve));
const corpusTag = file => file.slice('corpus-'.length, -'.json'.length);

function sameArray(a, b) {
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

const fontTuple = f => [f.startIndex, f.endIndex, f.fontFamily, f.fontSizeMultiplier, f.lineHeightMultiplier];

function report(tag, what, line, actual, expected) {
	console.log(`  ${tag}: first ${what} difference at line ${line + 1}:\n    got      ${JSON.stringify(actual)}\n    expected ${JSON.stringify(expected)}`);
}

async function checkCorpus(tm, dataDir, byScope, theme, file, warmRuns) {
	const tag = corpusTag(file);
	const c = readJson(path.join(dataDir, file));
	const n = c.lines.length;
	const configuration = {
		embeddedLanguages: c.embeddedLanguages,
		tokenTypes: Array.isArray(c.tokenTypes) ? Object.fromEntries(c.tokenTypes) : c.tokenTypes,
		balancedBracketSelectors: c.balanced,
		unbalancedBracketSelectors: c.unbalanced,
	};
	const loadGrammar = themeData => new tm.Registry({
		theme: themeData,
		loadGrammar: async s => {
			const g = byScope.get(s);
			return g ? tm.parseRawGrammar(fs.readFileSync(g.path, 'utf8'), g.path) : null;
		},
		getInjections: s => {
			const g = byScope.get(s);
			return g && Array.isArray(g.injections) ? g.injections : undefined;
		},
	}).loadGrammarWithConfiguration(c.scope, c.languageId, configuration);

	let t = performance.now();
	const grammar = await loadGrammar(theme);
	const loadMs = performance.now() - t;

	const bins = new Array(n);
	t = performance.now();
	let state = tm.INITIAL;
	for (let i = 0; i < n; i++) {
		const r = grammar.tokenizeLine2(c.lines[i], state);
		bins[i] = r.tokens;
		state = r.ruleStack;
	}
	const coldMs = performance.now() - t;
	let binDiffs = 0;
	let tokens = 0;
	for (let i = 0; i < n; i++) {
		tokens += c.bin[i].length / 2;
		if (!sameArray(bins[i], c.bin[i]) && binDiffs++ === 0) {
			report(tag, 'tokenizeLine2', i, Array.from(bins[i]), c.bin[i]);
		}
	}

	let warmMs = Infinity;
	for (let k = 0; k < warmRuns; k++) {
		await tick();
		t = performance.now();
		let st = tm.INITIAL;
		for (let i = 0; i < n; i++) {
			st = grammar.tokenizeLine2(c.lines[i], st).ruleStack;
		}
		warmMs = Math.min(warmMs, performance.now() - t);
	}

	let textDiffs = 0;
	let stateDiffs = 0;
	const rebuilt = new Array(n);
	let prevReal = tm.INITIAL;
	let prevRebuilt = tm.INITIAL;
	for (let i = 0; i < n; i++) {
		const r = grammar.tokenizeLine(c.lines[i], prevReal);
		const actual = r.tokens.map(tk => [tk.startIndex, tk.endIndex, tk.scopes.join(' ')]);
		if (JSON.stringify(actual) !== JSON.stringify(c.scopes[i]) && textDiffs++ === 0) {
			report(tag, 'tokenizeLine', i, actual, c.scopes[i]);
		}
		const diff = tm.diffStateStacksRefEq(prevReal, r.ruleStack);
		const next = tm.applyStateStackDiff(prevRebuilt, diff);
		if (!next.equals(r.ruleStack) && stateDiffs++ === 0) {
			report(tag, 'state round trip', i, diff, '(a state equal to the tokenized one)');
		}
		rebuilt[i] = next;
		prevReal = r.ruleStack;
		prevRebuilt = next;
	}

	let replayDiffs = 0;
	for (let i = 0; i < n; i++) {
		const r = grammar.tokenizeLine2(c.lines[i], i === 0 ? tm.INITIAL : rebuilt[i - 1], 60000);
		if ((r.stoppedEarly || !sameArray(r.tokens, c.bin[i])) && replayDiffs++ === 0) {
			report(tag, 'replay', i, Array.from(r.tokens), c.bin[i]);
		}
	}

	const stoppedEarly = grammar.tokenizeLine2(c.lines.slice(0, 200).join('\n'), tm.INITIAL, 1).stoppedEarly;

	let fontDiffs = '-';
	for (const variant of ['a', 'b']) {
		const fontsPath = path.join(dataDir, `fonts-${variant}-${tag}.json`);
		if (!fs.existsSync(fontsPath)) {
			continue;
		}
		const expected = readJson(fontsPath).lines;
		const fontGrammar = await loadGrammar(readJson(path.join(dataDir, `theme-fonts-${variant}.json`)));
		let d = 0;
		let st = tm.INITIAL;
		for (let i = 0; i < n; i++) {
			const r = fontGrammar.tokenizeLine2(c.lines[i], st);
			st = r.ruleStack;
			const actual = r.fonts.map(fontTuple);
			const want = expected[i];
			if (JSON.stringify(actual) !== JSON.stringify(want) && d++ === 0) {
				report(tag, `fonts-${variant}`, i, actual, want);
			}
		}
		fontDiffs = (fontDiffs === '-' ? 0 : fontDiffs) + d;
	}

	return { tag, lines: n, tokens, loadMs, coldMs, warmMs, binDiffs, textDiffs, stateDiffs, replayDiffs, stoppedEarly, fontDiffs };
}

async function main() {
	const [dataDir, ...tags] = process.argv.slice(2);
	if (!dataDir) {
		console.error('usage: node js/oracle.js <dataDir> [tag...]');
		process.exit(2);
	}
	const warmRuns = Number(process.env.WARM_RUNS || 3);
	let t = performance.now();
	const tm = await create();
	const moduleMs = performance.now() - t;
	const byScope = new Map(readJson(path.join(dataDir, 'grammars.json')).map(g => [g.scopeName, g]));
	const theme = readJson(path.join(dataDir, 'theme.json'));
	const available = fs.readdirSync(dataDir).filter(f => f.startsWith('corpus-') && f.endsWith('.json')).sort();
	const unknown = tags.filter(tag => !available.some(f => corpusTag(f) === tag));
	const files = available.filter(f => tags.length === 0 || tags.includes(corpusTag(f)));
	if (unknown.length || files.length === 0) {
		console.error(unknown.length ? `not found in ${dataDir}: ${unknown.map(tag => `corpus-${tag}.json`).join(', ')}` : `no corpus-*.json in ${dataDir}`);
		process.exit(2);
	}

	console.log(`module loaded in ${moduleMs.toFixed(1)} ms`);
	const rows = [];
	for (const file of files) {
		const row = await checkCorpus(tm, dataDir, byScope, theme, file, warmRuns);
		rows.push(row);
		console.log(`${row.tag}: ${row.lines} lines, ${row.tokens} tokens, load ${row.loadMs.toFixed(1)} ms, cold ${row.coldMs.toFixed(0)} ms, warm ${row.warmMs.toFixed(0)} ms; diffs: tokenizeLine2 ${row.binDiffs}, tokenizeLine ${row.textDiffs}, states ${row.stateDiffs}, replay ${row.replayDiffs}, fonts ${row.fontDiffs}; 1 ms limit stops early (not compared): ${row.stoppedEarly}`);
		await tick();
	}
	const failed = rows.filter(r => r.binDiffs || r.textDiffs || r.stateDiffs || r.replayDiffs || (r.fontDiffs !== '-' && r.fontDiffs));
	const sum = k => rows.reduce((s, r) => s + r[k], 0);
	console.log(`TOTAL: ${rows.length} corpora, ${sum('lines')} lines, ${sum('tokens')} tokens, cold ${sum('coldMs').toFixed(0)} ms, warm ${sum('warmMs').toFixed(0)} ms; ${failed.length ? `FAILED: ${failed.map(r => r.tag).join(', ')}` : 'all identical'}`);
	process.exit(failed.length ? 1 : 0);
}

main().catch(e => {
	console.error(e);
	process.exit(1);
});
