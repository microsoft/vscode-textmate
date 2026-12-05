/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

//! A grammar's `injectionSelector` as vscode-textmate reads it: matcher.ts runs a RegExp on it, so a selector
//! written as an array (as in the Tailwind CSS extension's `theme-fn.tmLanguage.json`) is the string JavaScript
//! makes of it, its items joined by commas.

use std::rc::Rc;
use vscode_textmate::grammar::{Registry, RegistryOptions};
use vscode_textmate::json::parse_json;
use vscode_textmate::onig_lib::NativeOnigLib;
use vscode_textmate::raw::RawRule;

const HOST: &str = r#"{
	"scopeName": "source.host",
	"patterns": [
		{ "begin": "\\{", "end": "\\}", "name": "meta.block.host" },
		{ "begin": "\\(", "end": "\\)", "name": "meta.paren.host" }
	]
}"#;

fn tokens_of(injection_selector: &str) -> Vec<String> {
	let injection = Rc::new(format!(
		r#"{{ "scopeName": "source.injection", "injectionSelector": {injection_selector}, "patterns": [{{ "match": "x", "name": "keyword.x" }}] }}"#
	));
	let registry = Registry::new(RegistryOptions {
		onig_lib: Rc::new(NativeOnigLib),
		theme: None,
		color_map: None,
		load_grammar: Box::new(move |scope_name| match scope_name {
			"source.host" => Some(RawRule::from_json(&parse_json(HOST).unwrap())),
			"source.injection" => Some(RawRule::from_json(&parse_json(&injection).unwrap())),
			_ => None,
		}),
		get_injections: Some(Box::new(|scope_name| {
			(scope_name == "source.host").then(|| vec!["source.injection".to_string()])
		})),
	});
	let grammar = registry.load_grammar("source.host").unwrap().unwrap();
	grammar
		.tokenize_line("x {x} (x)", None)
		.tokens
		.iter()
		.map(|t| format!("{}-{} {}", t.start_index, t.end_index, t.scopes.join(" ")))
		.collect()
}

#[test]
fn injection_selector_can_be_an_array() {
	let string = tokens_of(r#""L:meta.block.host, L:meta.paren.host""#);
	let array = tokens_of(r#"["L:meta.block.host", "L:meta.paren.host"]"#);
	assert_eq!(
		string,
		[
			"0-2 source.host",
			"2-3 source.host meta.block.host",
			"3-4 source.host meta.block.host keyword.x",
			"4-5 source.host meta.block.host",
			"5-6 source.host",
			"6-7 source.host meta.paren.host",
			"7-8 source.host meta.paren.host keyword.x",
			"8-9 source.host meta.paren.host",
		]
	);
	assert_eq!(array, string);
}

#[test]
fn injection_selector_array_items_are_javascript_strings() {
	// JavaScript clones the grammar, which turns `null` into `{}`, so these items are `[object Object]`, never an
	// empty selector that matches every scope; and `-0` is `0`, not a negation.
	assert_eq!(
		[
			tokens_of(r#"[null, "L:meta.paren.host"]"#),
			tokens_of(r#"[["L:meta.block.host", null], true]"#),
			tokens_of("[-0]"),
		],
		[
			tokens_of(r#""L:meta.paren.host""#),
			tokens_of(r#""L:meta.block.host""#),
			tokens_of(r#""0""#),
		]
	);
	assert_eq!(
		tokens_of("[-0]")
			.iter()
			.filter(|t| t.contains("keyword.x"))
			.count(),
		0
	);
}
