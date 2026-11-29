/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/
// @ts-check
'use strict';

// Builds `vscode-textmate/wasm`: the Rust port in rust/ compiled to WebAssembly with Emscripten, with the vscode-textmate
// API on top of it (rust/wasm/js/api.js). It needs Rust with the wasm32-unknown-emscripten target and an active
// Emscripten SDK: see rust/README.md for the versions. It writes release/wasm/main.js, release/wasm/main.d.ts and
// release/wasm/vscode-textmate.wasm.

const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ONIGURUMA = 'rust/vendor/oniguruma';
const CRATE = path.join(ROOT, 'rust', 'wasm');
const TARGET = 'wasm32-unknown-emscripten';
// Cargo's output folder, passed as --target-dir, which wins over CARGO_TARGET_DIR and build.target-dir, so that the
// build lands where this script reads it from. Relative to CRATE, cargo's working directory, so that cmd.exe can't
// split it at a space on Windows.
const TARGET_DIR = 'target';
const BUILD = path.join(CRATE, TARGET_DIR, TARGET, 'release');
const OUT = path.join(ROOT, 'release', 'wasm');

/** @param {string} message */
function fail(message) {
	console.error(`build-wasm: ${message}`);
	process.exit(1);
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, inherit?: boolean, env?: NodeJS.ProcessEnv }} [options]
 */
function run(command, args, options = {}) {
	return cp.spawnSync(command, args, {
		cwd: options.cwd || ROOT,
		env: options.env || process.env,
		encoding: 'utf8',
		stdio: options.inherit ? 'inherit' : 'pipe',
		// emcc is a batch file on Windows.
		shell: process.platform === 'win32',
	});
}

/**
 * Returns the first line that `command args` prints, or fails with `hint`.
 * @param {string} command
 * @param {string[]} args
 * @param {string} hint
 */
function version(command, args, hint) {
	const r = run(command, args, { cwd: CRATE });
	if (r.error || r.status !== 0) {
		fail(`\`${command} ${args.join(' ')}\` failed. ${hint}`);
	}
	return String(r.stdout).split(/\r?\n/)[0].trim();
}

// 1. The Oniguruma sources, a git submodule: initialized in a fresh clone, and moved to the commit this repository
// pins in a clone that has it already.
const onigurumaDir = path.join(ROOT, ONIGURUMA);
const hasSources = () => fs.existsSync(path.join(onigurumaDir, 'src', 'oniguruma.h'));
const toplevel = run('git', ['rev-parse', '--show-toplevel']);
const inClone = !toplevel.error && toplevel.status === 0 && fs.realpathSync(String(toplevel.stdout).trim()) === fs.realpathSync(ROOT);
if (inClone && (!hasSources() || fs.existsSync(path.join(onigurumaDir, '.git')))) {
	console.log(`build-wasm: git submodule update --init ${ONIGURUMA}`);
	if (run('git', ['submodule', 'update', '--init', ONIGURUMA], { inherit: true }).status !== 0) {
		fail(`\`git submodule update --init ${ONIGURUMA}\` failed: the Oniguruma sources are needed to build the WebAssembly module.`);
	}
}
if (!hasSources()) {
	fail(`the Oniguruma sources are missing in ${ONIGURUMA}. In a git clone, run: git submodule update --init ${ONIGURUMA}`);
}

// 2. The toolchain.
const versions = [
	version('rustc', ['--version'], 'Install Rust: see rust/README.md.'),
	version('cargo', ['--version'], 'Install Rust: see rust/README.md.'),
	version('emcc', ['--version'], 'Install and activate the Emscripten SDK (emsdk install 7.0.1 && emsdk activate 7.0.1, then source emsdk_env): see rust/README.md.'),
];
const targets = run('rustup', ['target', 'list', '--installed'], { cwd: CRATE });
if (!targets.error && targets.status === 0 && !String(targets.stdout).split(/\r?\n/).includes(TARGET)) {
	fail(`the Rust target ${TARGET} is not installed. Run: rustup target add ${TARGET}`);
}
for (const v of versions) {
	console.log(`build-wasm: ${v}`);
}

// 3. The module. Panic messages name their source files: map the paths of this checkout and of Cargo's home to fixed
// names, so that the module doesn't contain paths of the machine that built it.
const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo');
const rustflags = process.env.CARGO_ENCODED_RUSTFLAGS !== undefined
	? process.env.CARGO_ENCODED_RUSTFLAGS.split('\x1f')
	: (process.env.RUSTFLAGS || '').split(/\s+/);
const env = {
	...process.env,
	CARGO_ENCODED_RUSTFLAGS: [
		...rustflags.filter(Boolean),
		`--remap-path-prefix=${fs.realpathSync(ROOT)}=vscode-textmate`,
		`--remap-path-prefix=${ROOT}=vscode-textmate`,
		`--remap-path-prefix=${cargoHome}=cargo`,
	].join('\x1f'),
};
// cc-rs, which compiles Oniguruma, takes a global CC or AR (such as a sysroot's) over Emscripten's emcc and emar: name
// them for the target unless one is set for it. Not on Windows, where they are batch files that cc-rs runs through cmd
// only when it picks them itself.
if (process.platform !== 'win32') {
	for (const [tool, name] of [['CC', 'emcc'], ['AR', 'emar']]) {
		const vars = [`${tool}_${TARGET}`, `${tool}_${TARGET.replace(/-/g, '_')}`, `TARGET_${tool}`];
		if (vars.every(v => !process.env[v])) {
			env[vars[1]] = name;
		}
	}
}
if (run('cargo', ['build', '--release', '--target', TARGET, '--target-dir', TARGET_DIR], { cwd: CRATE, inherit: true, env }).status !== 0) {
	fail('cargo build failed.');
}

// 4. release/wasm/main.js: the Emscripten glue and the API in a UMD module, like release/main.js. The glue's and the
// API's own CommonJS and AMD exports are turned off by shadowing `module`, `exports` and `define`.
const glue = fs.readFileSync(path.join(BUILD, 'vscode-textmate-wasm.js'), 'utf8');
if (!/^var createTextMateWasm=/.test(glue)) {
	fail('the Emscripten glue doesn\'t start with `var createTextMateWasm=`: check -sEXPORT_NAME in rust/wasm/build.rs.');
}
const api = fs.readFileSync(path.join(CRATE, 'js', 'api.js'), 'utf8');
const { version: packageVersion } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const main = `/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/
// vscode-textmate/wasm ${packageVersion}, generated by scripts/build-wasm.js from rust/wasm/js/api.js and the Emscripten
// output of rust/wasm. Load it with the bytes of vscode-textmate.wasm, which is next to it: loadWASM(bytes).
// The WebAssembly module contains Oniguruma (BSD-2-Clause) and rustc-hash (MIT): see ThirdPartyNotices.txt.
(function (root, factory) {
	if (typeof exports === 'object' && typeof module === 'object') {
		module.exports = factory();
	} else if (typeof define === 'function' && define.amd) {
		define([], factory);
	} else if (typeof exports === 'object') {
		exports['vscodetextmatewasm'] = factory();
	} else {
		root['vscodetextmatewasm'] = factory();
	}
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
var createTextMateWasm = (function (module, exports, define) {
${glue.trimEnd()}
return createTextMateWasm;
})();
var createApi = (function (module) {
${api.trimEnd()}
return createApi;
})();
/**
 * Instantiates the WebAssembly module from the bytes of vscode-textmate.wasm and returns the vscode-textmate API on it.
 */
function loadWASM(options) {
	return createApi(createTextMateWasm, options);
}
return { loadWASM: loadWASM };
});
// Names the exports for \`import { loadWASM } from 'vscode-textmate/wasm'\` in Node.js; never runs.
0 && (module.exports = { loadWASM });
`;
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'main.js'), main);
fs.copyFileSync(path.join(BUILD, 'vscode_textmate_wasm.wasm'), path.join(OUT, 'vscode-textmate.wasm'));
fs.copyFileSync(path.join(CRATE, 'js', 'main.d.ts'), path.join(OUT, 'main.d.ts'));
for (const file of ['main.js', 'main.d.ts', 'vscode-textmate.wasm']) {
	console.log(`build-wasm: release/wasm/${file} ${fs.statSync(path.join(OUT, file)).size} bytes`);
}
