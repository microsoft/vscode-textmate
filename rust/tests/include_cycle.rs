/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

//! Rules that include each other in a cycle: JavaScript's `collectPatterns` recurses until the stack overflows and
//! the line throws a `RangeError`. The patterns collected until then stay cached, so later lines are tokenized with
//! them and don't throw. The port returns the error instead of overflowing its own stack, which aborts the wasm
//! module.

use std::rc::Rc;
use vscode_textmate::grammar::{Registry, RegistryOptions, TokenizeError};
use vscode_textmate::json::parse_json;
use vscode_textmate::onig_lib::NativeOnigLib;
use vscode_textmate::raw::RawRule;

const CYCLE: &str = r##"{
	"scopeName": "source.cycle",
	"patterns": [{ "include": "#a" }],
	"repository": {
		"a": { "patterns": [{ "include": "#b" }, { "match": "x", "name": "keyword.x" }] },
		"b": { "patterns": [{ "include": "#a" }] }
	}
}"##;

#[test]
fn include_cycle_errors_once_and_keeps_the_grammar_usable() {
	let registry = Registry::new(RegistryOptions {
		onig_lib: Rc::new(NativeOnigLib),
		theme: None,
		color_map: None,
		load_grammar: Box::new(|scope_name| {
			(scope_name == "source.cycle").then(|| RawRule::from_json(&parse_json(CYCLE).unwrap()))
		}),
		get_injections: None,
	});
	let grammar = registry.load_grammar("source.cycle").unwrap().unwrap();
	let tokens = |k: usize| match grammar.try_tokenize_line_with_time_limit("a x", None, 0) {
		Ok(r) => format!(
			"{k} {:?}",
			r.tokens
				.iter()
				.map(|t| format!("{}-{} {}", t.start_index, t.end_index, t.scopes.join(" ")))
				.collect::<Vec<_>>()
		),
		Err(e) => format!("{k} {e:?}"),
	};
	// What JavaScript gives: a RangeError, then the line as one token, as `#a` collected no pattern before `#b`.
	assert_eq!(
		[tokens(0), tokens(1), tokens(2)],
		[
			"0 IncludeCycle",
			r#"1 ["0-4 source.cycle"]"#,
			r#"2 ["0-4 source.cycle"]"#,
		]
	);
	assert_eq!(
		grammar
			.try_tokenize_line2_with_time_limit("a x", None, 0)
			.err(),
		None::<TokenizeError>
	);
}

#[test]
fn include_cycle_does_not_cut_the_injections_short() {
	let host = CYCLE.replace("source.cycle", "source.host");
	let registry = Registry::new(RegistryOptions {
		onig_lib: Rc::new(NativeOnigLib),
		theme: None,
		color_map: None,
		load_grammar: Box::new(move |scope_name| {
			match scope_name {
			"source.host" => Some(RawRule::from_json(&parse_json(&host).unwrap())),
			"source.injection" => Some(RawRule::from_json(
				&parse_json(
					r#"{ "scopeName": "source.injection", "injectionSelector": "source.host", "patterns": [{ "match": "y", "name": "keyword.y" }, { "match": "z", "name": "keyword.z" }] }"#,
				)
				.unwrap(),
			)),
			_ => None,
		}
		}),
		get_injections: Some(Box::new(|scope_name| {
			(scope_name == "source.host").then(|| vec!["source.injection".to_string()])
		})),
	});
	let grammar = registry.load_grammar("source.host").unwrap().unwrap();
	let tokens = |line: &str| match grammar.try_tokenize_line_with_time_limit(line, None, 0) {
		Ok(r) => r
			.tokens
			.iter()
			.map(|t| format!("{}-{} {}", t.start_index, t.end_index, t.scopes.join(" ")))
			.collect::<Vec<_>>()
			.join(" | "),
		Err(e) => format!("{e:?}"),
	};
	// What JavaScript gives: the RangeError is thrown while the host's patterns are collected, before any injection
	// is compiled, so the injection keeps both of its patterns.
	assert_eq!(
		[tokens("a x y z"), tokens("a x y z"), tokens("z y")],
		[
			"IncludeCycle",
			"0-4 source.host | 4-5 source.host keyword.y | 5-6 source.host | 6-7 source.host keyword.z",
			"0-1 source.host keyword.z | 1-2 source.host | 2-3 source.host keyword.y",
		]
	);
}
