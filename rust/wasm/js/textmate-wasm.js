/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/
'use strict';

// Loads the local build of the WebAssembly module (`cargo build --release --target wasm32-unknown-emscripten`) in
// Node.js, for the oracle, the benchmark and the smoke test of this folder.
// `await create()` returns `{ Registry, INITIAL, parseRawGrammar, diffStateStacksRefEq, applyStateStackDiff }`.
// The published package has the same API in `vscode-textmate/wasm` (see scripts/build-wasm.js).

const fs = require('fs');
const path = require('path');
const { createApi } = require('./api.js');

const BUILD_DIR = path.join(__dirname, '..', 'target', 'wasm32-unknown-emscripten', 'release');

/**
 * Loads the module.
 * @param {{ factory?: Function, wasmBinary?: Uint8Array }} [opts]
 */
function create(opts = {}) {
	const factory = opts.factory || require(path.join(BUILD_DIR, 'vscode-textmate-wasm.js'));
	const data = opts.wasmBinary || fs.readFileSync(path.join(BUILD_DIR, 'vscode_textmate_wasm.wasm'));
	return createApi(factory, { data, printErr: s => console.error(s) });
}

module.exports = { create };
