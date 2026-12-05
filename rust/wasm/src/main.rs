/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

//! WebAssembly (Emscripten) build of the Rust port, for use from JavaScript through `js/textmate-wasm.js`.
//!
//! Every handle, pointer and length crosses the boundary as a `u32`. Strings come in as UTF-8 (pointer, length)
//! pairs. Text results (JSON or error messages) go out through one buffer that JavaScript reads with `tm_out_ptr` and
//! `tm_out_len`; numeric results of a tokenization go out through a `u32` array whose address the call returns.
//!
//! Handles are `Box` (registries) and `Rc` (grammars, states) raw pointers. A state handle holds one strong reference,
//! which JavaScript releases with `tm_state_free`. The handle 0 is the initial state.

#![allow(unsafe_op_in_unsafe_fn)]
#![allow(clippy::missing_safety_doc)]

use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt::Write;
use std::mem::ManuallyDrop;
use std::rc::Rc;

use vscode_textmate::diff_state_stacks::{
	StackDiff, apply_state_stack_diff, diff_state_stacks_ref_eq,
};
use vscode_textmate::grammar::{
	AttributedScopeStackFrame, FontInfo, Grammar, GrammarConfiguration, Registry, RegistryOptions,
	StateStack, StateStackFrame,
};
use vscode_textmate::json::{Json, parse_json};
use vscode_textmate::onig_lib::NativeOnigLib;
use vscode_textmate::raw::{RawRule, parse_raw_grammar};

fn main() {}

thread_local! {
	static OUT: RefCell<String> = const { RefCell::new(String::new()) };
	static RES: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

fn set_out(f: impl FnOnce(&mut String)) {
	OUT.with(|o| {
		let mut o = o.borrow_mut();
		o.clear();
		f(&mut o);
	});
}

/// Raw grammars by scope name, with the scopes to inject into each, as JavaScript added them.
type Sources = Rc<RefCell<HashMap<String, (Rc<RawRule>, Option<Vec<String>>)>>>;

struct WasmRegistry {
	registry: Registry,
	sources: Sources,
}

unsafe fn str_arg<'a>(p: u32, l: u32) -> &'a str {
	if l == 0 {
		""
	} else {
		std::str::from_utf8_unchecked(std::slice::from_raw_parts(
			p as usize as *const u8,
			l as usize,
		))
	}
}

unsafe fn reg<'a>(r: u32) -> &'a WasmRegistry {
	&*(r as usize as *const WasmRegistry)
}

unsafe fn grammar_arg<'a>(g: u32) -> &'a Grammar {
	&*(g as usize as *const Grammar)
}

/// Borrows the state behind a handle without taking its reference.
unsafe fn state_arg(h: u32) -> Option<ManuallyDrop<Rc<StateStack>>> {
	if h == 0 {
		None
	} else {
		Some(ManuallyDrop::new(Rc::from_raw(
			h as usize as *const StateStack,
		)))
	}
}

fn state_out(s: Rc<StateStack>) -> u32 {
	Rc::into_raw(s) as usize as u32
}

fn strings(j: Option<&Json>) -> Vec<String> {
	j.and_then(Json::as_array)
		.map(|a| {
			a.iter()
				.filter_map(|s| s.as_str().map(str::to_string))
				.collect()
		})
		.unwrap_or_default()
}

/// A color map keeps its holes (such as the `null` at id 0 that `getColorMap` returns), so that the ids of the
/// colors after them stay where they are.
fn color_map(j: Option<&Json>) -> Vec<String> {
	j.and_then(Json::as_array)
		.map(|a| {
			a.iter()
				.map(|s| s.as_str().unwrap_or_default().to_string())
				.collect()
		})
		.unwrap_or_default()
}

fn pairs(j: Option<&Json>) -> Vec<(String, u32)> {
	match j {
		Some(Json::Object(o)) => o
			.iter()
			.map(|(k, v)| (k.clone(), v.as_f64().unwrap_or(0.0) as u32))
			.collect(),
		Some(Json::Array(a)) => a
			.iter()
			.filter_map(|p| {
				let p = p.as_array()?;
				Some((p.first()?.as_str()?.to_string(), p.get(1)?.as_f64()? as u32))
			})
			.collect(),
		_ => Vec::new(),
	}
}

fn json_str(o: &mut String, s: &str) {
	o.push('"');
	for c in s.chars() {
		match c {
			'"' => o.push_str("\\\""),
			'\\' => o.push_str("\\\\"),
			c if (c as u32) < 0x20 => {
				let _ = write!(o, "\\u{:04x}", c as u32);
			}
			c => o.push(c),
		}
	}
	o.push('"');
}

fn json_num(o: &mut String, v: f64) {
	if !v.is_finite() {
		o.push_str("null");
	} else if v == v.trunc() && v.abs() < 9e15 {
		let _ = write!(o, "{}", v as i64);
	} else {
		let _ = write!(o, "{v}");
	}
}

fn json_strs<S: AsRef<str>>(o: &mut String, a: &[S]) {
	o.push('[');
	for (i, s) in a.iter().enumerate() {
		if i > 0 {
			o.push(',');
		}
		json_str(o, s.as_ref());
	}
	o.push(']');
}

fn json_fonts(o: &mut String, fonts: &[FontInfo]) {
	o.push('[');
	for (i, f) in fonts.iter().enumerate() {
		if i > 0 {
			o.push(',');
		}
		let _ = write!(o, "[{},{},", f.start_index, f.end_index);
		json_str(o, &f.font_family);
		o.push(',');
		json_num(o, f.font_size_multiplier);
		o.push(',');
		json_num(o, f.line_height_multiplier);
		o.push(']');
	}
	o.push(']');
}

fn json_scopes(o: &mut String, list: &[AttributedScopeStackFrame]) {
	o.push('[');
	for (i, f) in list.iter().enumerate() {
		if i > 0 {
			o.push(',');
		}
		let _ = write!(
			o,
			"{{\"encodedTokenAttributes\":{},\"scopeNames\":",
			f.encoded_token_attributes
		);
		json_strs(o, &f.scope_names[..]);
		o.push('}');
	}
	o.push(']');
}

fn json_frame(o: &mut String, f: &StateStackFrame) {
	// As in vscode-textmate, which leaves out the positions that it doesn't keep.
	let _ = write!(o, "{{\"ruleId\":{}", f.rule_id);
	if let Some(v) = f.enter_pos {
		let _ = write!(o, ",\"enterPos\":{v}");
	}
	if let Some(v) = f.anchor_pos {
		let _ = write!(o, ",\"anchorPos\":{v}");
	}
	let _ = write!(
		o,
		",\"beginRuleCapturedEOL\":{},\"endRule\":",
		f.begin_rule_captured_eol
	);
	match &f.end_rule {
		Some(s) => json_str(o, s),
		None => o.push_str("null"),
	}
	o.push_str(",\"nameScopesList\":");
	json_scopes(o, &f.name_scopes_list);
	o.push_str(",\"contentNameScopesList\":");
	json_scopes(o, &f.content_name_scopes_list);
	o.push('}');
}

fn scopes_from_json(j: Option<&Json>) -> Vec<AttributedScopeStackFrame> {
	j.and_then(Json::as_array)
		.map(|a| {
			a.iter()
				.map(|f| AttributedScopeStackFrame {
					encoded_token_attributes: f
						.get("encodedTokenAttributes")
						.and_then(Json::as_f64)
						.unwrap_or(0.0) as u32,
					scope_names: f
						.get("scopeNames")
						.and_then(Json::as_array)
						.map(|s| s.iter().filter_map(|x| x.as_str().map(Rc::from)).collect())
						.unwrap_or_default(),
				})
				.collect()
		})
		.unwrap_or_default()
}

fn frame_from_json(j: &Json) -> Option<StateStackFrame> {
	Some(StateStackFrame {
		rule_id: j.get("ruleId")?.as_f64()? as i32,
		enter_pos: j.get("enterPos").and_then(Json::as_f64).map(|v| v as i64),
		anchor_pos: j.get("anchorPos").and_then(Json::as_f64).map(|v| v as i64),
		begin_rule_captured_eol: matches!(j.get("beginRuleCapturedEOL"), Some(Json::Bool(true))),
		end_rule: j.get("endRule").and_then(Json::as_str).map(Rc::from),
		name_scopes_list: scopes_from_json(j.get("nameScopesList")),
		content_name_scopes_list: scopes_from_json(j.get("contentNameScopesList")),
	})
}

/// A registry whose loader serves the sources JavaScript added. A probe registry also records the scopes it asked
/// for and didn't find, so that JavaScript can load them asynchronously before the real load.
fn make_registry(sources: &Sources, misses: Option<Rc<RefCell<Vec<String>>>>) -> Registry {
	let src = sources.clone();
	let inj = sources.clone();
	Registry::new(RegistryOptions {
		onig_lib: Rc::new(NativeOnigLib),
		theme: None,
		color_map: None,
		load_grammar: Box::new(move |scope: &str| {
			let found = src.borrow().get(scope).map(|(raw, _)| raw.clone());
			if let (None, Some(m)) = (&found, &misses) {
				m.borrow_mut().push(scope.to_string());
			}
			found
		}),
		get_injections: Some(Box::new(move |scope: &str| {
			inj.borrow().get(scope).and_then(|(_, i)| i.clone())
		})),
	})
}

#[unsafe(no_mangle)]
pub extern "C" fn tm_out_ptr() -> u32 {
	OUT.with(|o| o.borrow().as_ptr() as usize as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn tm_out_len() -> u32 {
	OUT.with(|o| o.borrow().len() as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn tm_registry_new() -> u32 {
	let sources: Sources = Rc::new(RefCell::new(HashMap::new()));
	let registry = make_registry(&sources, None);
	Box::into_raw(Box::new(WasmRegistry { registry, sources })) as usize as u32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_registry_free(r: u32) {
	if r != 0 {
		drop(Box::from_raw(r as usize as *mut WasmRegistry));
	}
}

/// Adds the raw grammar of `scope`; `injections` is a JSON array of scope names, or empty. Returns 1, or 0 with the
/// error in the out buffer.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn tm_registry_add_source(
	r: u32,
	sp: u32,
	sl: u32,
	pp: u32,
	pl: u32,
	tp: u32,
	tl: u32,
	ip: u32,
	il: u32,
) -> u32 {
	let r = reg(r);
	let path = str_arg(pp, pl);
	let raw = match parse_raw_grammar(
		str_arg(tp, tl),
		if path.is_empty() { None } else { Some(path) },
	) {
		Ok(raw) => raw,
		Err(e) => {
			set_out(|o| o.push_str(&e));
			return 0;
		}
	};
	let injections = if il == 0 {
		None
	} else {
		Some(strings(parse_json(str_arg(ip, il)).ok().as_ref()))
	};
	r.sources
		.borrow_mut()
		.insert(str_arg(sp, sl).to_string(), (raw, injections));
	set_out(|_| {});
	1
}

/// Loads `scope` in a throwaway registry and writes the scopes it needed but didn't have as a JSON array. Returns
/// their count.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_registry_probe(r: u32, sp: u32, sl: u32) -> u32 {
	let r = reg(r);
	let misses = Rc::new(RefCell::new(Vec::new()));
	let probe = make_registry(&r.sources, Some(misses.clone()));
	let _ = probe.load_grammar(str_arg(sp, sl));
	drop(probe);
	let misses = misses.borrow();
	set_out(|o| json_strs(o, &misses[..]));
	misses.len() as u32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_registry_set_theme(r: u32, tp: u32, tl: u32, cp: u32, cl: u32) -> u32 {
	let r = reg(r);
	let theme = match parse_json(str_arg(tp, tl)) {
		Ok(t) => t,
		Err(e) => {
			set_out(|o| o.push_str(&e));
			return 0;
		}
	};
	let color_map = if cl == 0 {
		None
	} else {
		Some(color_map(parse_json(str_arg(cp, cl)).ok().as_ref()))
	};
	if let Err(e) = r.registry.try_set_theme(&theme, color_map.as_deref()) {
		set_out(|o| o.push_str(&e));
		return 0;
	}
	set_out(|_| {});
	1
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_registry_get_color_map(r: u32) {
	let map = reg(r).registry.get_color_map();
	set_out(|o| json_strs(o, &map[..]));
}

/// Loads a grammar whose sources were all added. `cfg` is a JSON `IGrammarConfiguration`, or empty for
/// `loadGrammar`. Returns a grammar handle, or 0: with the error in the out buffer, or an empty one when the scope
/// has no grammar.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_registry_load_grammar(
	r: u32,
	sp: u32,
	sl: u32,
	lang: u32,
	cp: u32,
	cl: u32,
) -> u32 {
	let r = reg(r);
	let scope = str_arg(sp, sl);
	let result = if cl == 0 {
		r.registry.load_grammar(scope)
	} else {
		let cfg = parse_json(str_arg(cp, cl)).unwrap_or(Json::Null);
		let config = GrammarConfiguration {
			embedded_languages: pairs(cfg.get("embeddedLanguages")),
			token_types: pairs(cfg.get("tokenTypes")),
			balanced_bracket_selectors: strings(cfg.get("balancedBracketSelectors")),
			unbalanced_bracket_selectors: strings(cfg.get("unbalancedBracketSelectors")),
		};
		r.registry
			.load_grammar_with_configuration(scope, lang, &config)
	};
	match result {
		Ok(Some(g)) => {
			set_out(|_| {});
			Rc::into_raw(g) as usize as u32
		}
		Ok(None) => {
			set_out(|_| {});
			0
		}
		Err(e) => {
			set_out(|o| o.push_str(&e));
			0
		}
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_grammar_free(g: u32) {
	if g != 0 {
		drop(Rc::from_raw(g as usize as *const Grammar));
	}
}

/// `tokenizeLine2`. Returns the address of `[state, stoppedEarly, fontCount, tokenCount, ...tokens]`; when there
/// are fonts, the out buffer holds them as JSON. Where JavaScript throws, returns 0 with the message in the out buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_grammar_tokenize_line2(
	g: u32,
	lp: u32,
	ll: u32,
	prev: u32,
	limit_ms: u32,
) -> u32 {
	let prev = state_arg(prev);
	let r = match grammar_arg(g).try_tokenize_line2_with_time_limit(
		str_arg(lp, ll),
		prev.as_deref(),
		limit_ms as u64,
	) {
		Ok(r) => r,
		Err(e) => {
			set_out(|o| {
				let _ = write!(o, "{e}");
			});
			return 0;
		}
	};
	if r.fonts.is_empty() {
		set_out(|_| {});
	} else {
		set_out(|o| json_fonts(o, &r.fonts));
	}
	let state = state_out(r.rule_stack);
	RES.with(|res| {
		let mut res = res.borrow_mut();
		res.clear();
		res.extend_from_slice(&[
			state,
			r.stopped_early as u32,
			r.fonts.len() as u32,
			r.tokens.len() as u32,
		]);
		res.extend_from_slice(&r.tokens);
		res.as_ptr() as usize as u32
	})
}

/// `tokenizeLine`. Returns the address of `[state, stoppedEarly]`; the out buffer holds the tokens and fonts as JSON.
/// Where JavaScript throws, returns 0 with the message in the out buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_grammar_tokenize_line(
	g: u32,
	lp: u32,
	ll: u32,
	prev: u32,
	limit_ms: u32,
) -> u32 {
	let prev = state_arg(prev);
	let r = match grammar_arg(g).try_tokenize_line_with_time_limit(
		str_arg(lp, ll),
		prev.as_deref(),
		limit_ms as u64,
	) {
		Ok(r) => r,
		Err(e) => {
			set_out(|o| {
				let _ = write!(o, "{e}");
			});
			return 0;
		}
	};
	set_out(|o| {
		o.push_str("{\"tokens\":[");
		for (i, t) in r.tokens.iter().enumerate() {
			if i > 0 {
				o.push(',');
			}
			let _ = write!(o, "[{},{},", t.start_index, t.end_index);
			json_strs(o, &t.scopes[..]);
			o.push(']');
		}
		o.push_str("],\"fonts\":");
		json_fonts(o, &r.fonts);
		o.push('}');
	});
	let state = state_out(r.rule_stack);
	RES.with(|res| {
		let mut res = res.borrow_mut();
		res.clear();
		res.extend_from_slice(&[state, r.stopped_early as u32]);
		res.as_ptr() as usize as u32
	})
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_state_free(h: u32) {
	if h != 0 {
		drop(Rc::from_raw(h as usize as *const StateStack));
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_state_equals(a: u32, b: u32) -> u32 {
	match (state_arg(a), state_arg(b)) {
		(None, None) => 1,
		(Some(a), Some(b)) => a.equals(&b) as u32,
		_ => 0,
	}
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_state_depth(h: u32) -> u32 {
	state_arg(h).map_or(1, |s| s.depth)
}

/// Writes `diffStateStacksRefEq(a, b)` as JSON to the out buffer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_diff_state_stacks(a: u32, b: u32) {
	let (a, b) = (state_arg(a), state_arg(b));
	let diff = diff_state_stacks_ref_eq(a.as_deref(), b.as_deref());
	set_out(|o| {
		let _ = write!(o, "{{\"pops\":{},\"newFrames\":[", diff.pops);
		for (i, f) in diff.new_frames.iter().enumerate() {
			if i > 0 {
				o.push(',');
			}
			json_frame(o, f);
		}
		o.push_str("]}");
	});
}

/// Applies a diff that `tm_diff_state_stacks` wrote. Returns a new state handle, 0 for `INITIAL`, or `u32::MAX`
/// with the error in the out buffer when the diff isn't JSON.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tm_apply_state_stack_diff(h: u32, jp: u32, jl: u32) -> u32 {
	let s = state_arg(h);
	let j = match parse_json(str_arg(jp, jl)) {
		Ok(j) => j,
		Err(e) => {
			set_out(|o| o.push_str(&e));
			return u32::MAX;
		}
	};
	let diff = StackDiff {
		pops: j.get("pops").and_then(Json::as_f64).unwrap_or(0.0) as usize,
		new_frames: j
			.get("newFrames")
			.and_then(Json::as_array)
			.map(|a| a.iter().filter_map(frame_from_json).collect())
			.unwrap_or_default(),
	};
	apply_state_stack_diff(s.as_deref(), &diff).map_or(0, state_out)
}
