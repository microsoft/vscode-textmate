/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/
'use strict';

// Loads the module, loads one grammar and tokenizes one line: `node js/smoke.js <grammars.json> <theme.json> [scope] [line]`.

const fs = require('fs');
const { create } = require('./textmate-wasm.js');

async function main() {
	const [grammarsPath, themePath, scope = 'source.python', line = 'def foo(x): return x + 1  # hi'] = process.argv.slice(2);
	const t0 = performance.now();
	const tm = await create();
	const t1 = performance.now();
	const byScope = new Map(JSON.parse(fs.readFileSync(grammarsPath, 'utf8')).map(g => [g.scopeName, g]));
	const registry = new tm.Registry({
		loadGrammar: async s => {
			const g = byScope.get(s);
			return g ? tm.parseRawGrammar(fs.readFileSync(g.path, 'utf8'), g.path) : null;
		},
		getInjections: s => {
			const g = byScope.get(s);
			return g && Array.isArray(g.injections) ? g.injections : undefined;
		},
	});
	registry.setTheme(JSON.parse(fs.readFileSync(themePath, 'utf8')));
	const grammar = await registry.loadGrammar(scope);
	const t2 = performance.now();
	const r = grammar.tokenizeLine(line, tm.INITIAL);
	const r2 = grammar.tokenizeLine2(line, tm.INITIAL);
	console.log(`module ${(t1 - t0).toFixed(1)} ms, grammar ${(t2 - t1).toFixed(1)} ms, depth ${r.ruleStack.depth}, stoppedEarly ${r.stoppedEarly}`);
	for (const t of r.tokens) {
		console.log(JSON.stringify(line.substring(t.startIndex, t.endIndex)), t.scopes.join(' '));
	}
	console.log('tokenizeLine2', Array.from(r2.tokens).join(','), 'colors', registry.getColorMap().length);
}

main().catch(e => {
	console.error(e);
	process.exit(1);
});
