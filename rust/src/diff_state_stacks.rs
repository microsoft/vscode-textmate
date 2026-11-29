/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

//! diffStateStacks.ts: `diffStateStacksRefEq` and `applyStateStackDiff`, to pass a line's end state as its
//! difference from the previous line's end state.
//!
//! `INITIAL` is `None` here, where vscode-textmate has a `StateStackImpl.NULL` element of depth 1. The diff counts
//! that element as vscode-textmate does: a diff from `INITIAL` pops it, and a diff to `INITIAL` pushes its frame,
//! which `apply_state_stack_diff` turns back into `None`.
use crate::grammar::{StateStack, StateStackFrame};
use std::rc::Rc;

/// diffStateStacks.ts `StackDiff`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StackDiff {
	pub pops: usize,
	pub new_frames: Vec<StateStackFrame>,
}

fn same(a: Option<&Rc<StateStack>>, b: Option<&Rc<StateStack>>) -> bool {
	match (a, b) {
		(None, None) => true,
		(Some(a), Some(b)) => Rc::ptr_eq(a, b),
		_ => false,
	}
}

/// `diffStateStacksRefEq(first, second)`: the pops and pushes that turn `first` into `second`, comparing elements
/// by reference.
pub fn diff_state_stacks_ref_eq(
	first: Option<&Rc<StateStack>>,
	second: Option<&Rc<StateStack>>,
) -> StackDiff {
	if same(first, second) {
		return StackDiff {
			pops: 0,
			new_frames: Vec::new(),
		};
	}
	// vscode-textmate's `INITIAL` is an element of depth 1 that no other state has as an ancestor.
	let mut pops = usize::from(first.is_none());
	let mut new_frames = Vec::new();
	if second.is_none() {
		new_frames.push(initial_frame());
	}
	let mut cur_first = first;
	let mut cur_second = second;
	while !same(cur_first, cur_second) {
		if let Some(f) = cur_first.filter(|f| cur_second.is_none_or(|s| f.depth >= s.depth)) {
			pops += 1;
			cur_first = f.parent.as_ref();
		} else if let Some(s) = cur_second {
			new_frames.push(s.to_state_stack_frame());
			cur_second = s.parent.as_ref();
		}
	}
	new_frames.reverse();
	StackDiff { pops, new_frames }
}

/// `applyStateStackDiff(stack, diff)`.
pub fn apply_state_stack_diff(
	stack: Option<&Rc<StateStack>>,
	diff: &StackDiff,
) -> Option<Rc<StateStack>> {
	let mut result = stack.cloned();
	for _ in 0..diff.pops {
		result = result.and_then(|s| s.parent.clone());
	}
	for frame in &diff.new_frames {
		// Only the frame of `INITIAL` has no scope names to start a stack with.
		if result.is_none() && frame.name_scopes_list.is_empty() {
			continue;
		}
		result = Some(StateStack::push_frame(result.as_ref(), frame));
	}
	result
}

/// vscode-textmate's `StateStackImpl.NULL.toStateStackFrame()`.
fn initial_frame() -> StateStackFrame {
	StateStackFrame {
		rule_id: 0,
		enter_pos: None,
		anchor_pos: None,
		begin_rule_captured_eol: false,
		end_rule: None,
		name_scopes_list: Vec::new(),
		content_name_scopes_list: Vec::new(),
	}
}
