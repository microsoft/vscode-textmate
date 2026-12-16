/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as assert from 'assert';
import { test } from 'vitest';
import { DebugFlags } from '../debug';
import { parseRawGrammar } from '../main';

test.each([false, true])('JSON grammar files accept a leading UTF-8 BOM (debug: %s)', (debug) => {
	const previousDebug = DebugFlags.InDebugMode;
	DebugFlags.InDebugMode = debug;
	try {
		const source = '{"scopeName":"source.example","patterns":[{"match":"\uFEFF"}]}';
		const expected = parseRawGrammar(source, 'example.tmLanguage.json');
		assert.strictEqual(expected.patterns[0].match, '\uFEFF');
		assert.deepStrictEqual(parseRawGrammar('\uFEFF' + source, 'example.tmLanguage.json'), expected);
	} finally {
		DebugFlags.InDebugMode = previousDebug;
	}
});
