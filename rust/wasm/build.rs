/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

//! Passes the Emscripten link flags that turn the binary into a JavaScript module factory, `createTextMateWasm`,
//! which exports the `tm_*` functions of `src/main.rs`.

const EXPORTS: &[&str] = &[
	"malloc",
	"free",
	"tm_out_ptr",
	"tm_out_len",
	"tm_registry_new",
	"tm_registry_free",
	"tm_registry_add_source",
	"tm_registry_probe",
	"tm_registry_set_theme",
	"tm_registry_get_color_map",
	"tm_registry_load_grammar",
	"tm_grammar_free",
	"tm_grammar_tokenize_line",
	"tm_grammar_tokenize_line2",
	"tm_state_free",
	"tm_state_equals",
	"tm_state_depth",
	"tm_diff_state_stacks",
	"tm_apply_state_stack_diff",
];

fn main() {
	println!("cargo:rerun-if-changed=build.rs");
	if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("emscripten") {
		return;
	}
	let exports = EXPORTS
		.iter()
		.map(|e| format!("_{e}"))
		.collect::<Vec<_>>()
		.join(",");
	let flags = [
		"-sMODULARIZE=1".to_string(),
		"-sEXPORT_NAME=createTextMateWasm".to_string(),
		"-sENVIRONMENT=web,worker".to_string(),
		"-sINVOKE_RUN=0".to_string(),
		"-sALLOW_MEMORY_GROWTH=1".to_string(),
		"-sSTACK_SIZE=8MB".to_string(),
		"-sFILESYSTEM=0".to_string(),
		// The host passes the bytes of the .wasm file: the module never fetches or reads it.
		"-sINCOMING_MODULE_JS_API=instantiateWasm,print,printErr".to_string(),
		"-sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU32".to_string(),
		format!("-sEXPORTED_FUNCTIONS={exports}"),
	];
	for flag in flags {
		println!("cargo:rustc-link-arg-bins={flag}");
	}
}
