/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// The types of `vscode-textmate/wasm` (release/wasm/main.js). scripts/build-wasm.js copies this file to
// release/wasm/main.d.ts, next to the folder `types` that holds the types of `vscode-textmate`.

import type {
	IEmbeddedLanguagesMap,
	IGrammar,
	IGrammarConfiguration,
	IRawGrammar,
	IRawTheme,
	RegistryOptions,
	StackDiff,
	StateStack,
} from '../../types/vscode-textmate';

/**
 * The bytes of `vscode-textmate.wasm`, which is next to this file, or a `Response` that carries them.
 */
export type WasmBytes = ArrayBuffer | ArrayBufferView | { arrayBuffer(): Promise<ArrayBuffer> };

export interface IWasmOptions {
	/**
	 * The bytes of `vscode-textmate.wasm`.
	 */
	readonly data: WasmBytes;
	/**
	 * Receives what the module prints to its standard output.
	 */
	print?(text: string): void;
	/**
	 * Receives what the module prints to its standard error, such as the message of a panic.
	 */
	printErr?(text: string): void;
}

/**
 * The options of `Registry` in `vscode-textmate`, where `onigLib` is optional and ignored: the module has Oniguruma
 * built in.
 */
export interface WasmRegistryOptions extends Omit<RegistryOptions, 'onigLib'> {
	readonly onigLib?: RegistryOptions['onigLib'];
}

/**
 * A grammar. Its memory is released when it is garbage collected, or by `dispose()`.
 */
export interface Grammar extends IGrammar {
	/**
	 * Releases the memory of the grammar now. It can't tokenize afterwards.
	 */
	dispose(): void;
}

/**
 * The registry that holds all grammars, like `Registry` in `vscode-textmate`.
 */
export interface Registry {
	/**
	 * Change the theme. Once called, no previous `ruleStack` should be used anymore.
	 */
	setTheme(theme: IRawTheme, colorMap?: string[]): void;
	/**
	 * Returns a lookup array for color ids.
	 */
	getColorMap(): string[];
	/**
	 * Load the grammar for `scopeName` and all referenced included grammars asynchronously.
	 */
	loadGrammar(initialScopeName: string): Promise<Grammar | null>;
	/**
	 * Load the grammar for `scopeName` and all referenced included grammars asynchronously.
	 * Please do not use language id 0.
	 */
	loadGrammarWithEmbeddedLanguages(
		initialScopeName: string,
		initialLanguage: number,
		embeddedLanguages: IEmbeddedLanguagesMap
	): Promise<Grammar | null>;
	/**
	 * Load the grammar for `scopeName` and all referenced included grammars asynchronously.
	 * Please do not use language id 0.
	 */
	loadGrammarWithConfiguration(
		initialScopeName: string,
		initialLanguage: number,
		configuration: IGrammarConfiguration
	): Promise<Grammar | null>;
	/**
	 * Releases the memory of the registry now. Grammars it loaded stay usable.
	 */
	dispose(): void;
}

/**
 * The API of `vscode-textmate` on one instance of the WebAssembly module. States of two instances, or of an instance
 * and of `vscode-textmate`, can't be mixed.
 */
export interface ITextMateWasm {
	readonly Registry: new (options: WasmRegistryOptions) => Registry;
	readonly INITIAL: StateStack;
	/**
	 * Parses a grammar in JSON, or in plist when `filePath` doesn't end with `.json`. The result can only be returned
	 * from `loadGrammar` of a registry of this instance: its contents can't be read.
	 */
	parseRawGrammar(content: string, filePath?: string): IRawGrammar;
	diffStateStacksRefEq(first: StateStack, second: StateStack): StackDiff;
	applyStateStackDiff(stack: StateStack | null, diff: StackDiff): StateStack | null;
}

/**
 * Instantiates the WebAssembly module from the bytes of `vscode-textmate.wasm` and returns the API on it. It fetches
 * and reads nothing itself. Each call makes a new instance.
 */
export function loadWASM(options: WasmBytes | IWasmOptions): Promise<ITextMateWasm>;
