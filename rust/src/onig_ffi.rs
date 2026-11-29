/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

//! The parts of Oniguruma's C API (oniguruma.h, 6.9.8) that onig_lib uses. build.rs compiles Oniguruma from the
//! vendor/oniguruma submodule with the patches in vendor/patches; the types that onig_lib only passes by pointer are opaque.
#![allow(non_camel_case_types, non_upper_case_globals)]
use std::os::raw::{c_char, c_int, c_uchar, c_uint};

pub const ONIG_NORMAL: u32 = 0;
pub const ONIG_OPTION_NONE: u32 = 0;
pub const ONIG_OPTION_CAPTURE_GROUP: u32 = 256;

pub type OnigUChar = c_uchar;
pub type OnigOptionType = c_uint;

#[repr(C)]
pub struct OnigEncodingType {
	_opaque: [u8; 0],
}
pub type OnigEncoding = *mut OnigEncodingType;

#[repr(C)]
pub struct OnigSyntaxType {
	_opaque: [u8; 0],
}

#[repr(C)]
pub struct OnigCaptureTreeNode {
	_opaque: [u8; 0],
}

/// `struct re_registers`.
#[repr(C)]
pub struct OnigRegion {
	pub allocated: c_int,
	pub num_regs: c_int,
	pub beg: *mut c_int,
	pub end: *mut c_int,
	pub history_root: *mut OnigCaptureTreeNode,
}

#[repr(C)]
pub struct OnigErrorInfo {
	pub enc: OnigEncoding,
	pub par: *mut OnigUChar,
	pub par_end: *mut OnigUChar,
}

/// `regex_t`.
#[repr(C)]
pub struct OnigRegexType {
	_opaque: [u8; 0],
}
pub type OnigRegex = *mut OnigRegexType;

#[repr(C)]
pub struct OnigRegSet {
	_opaque: [u8; 0],
}

pub type OnigRegSetLead = c_uint;
pub const OnigRegSetLead_ONIG_REGSET_POSITION_LEAD: OnigRegSetLead = 0;

unsafe extern "C" {
	pub static mut OnigEncodingUTF8: OnigEncodingType;
	pub static mut OnigDefaultSyntax: *mut OnigSyntaxType;

	pub fn onig_initialize(encodings: *mut OnigEncoding, number_of_encodings: c_int) -> c_int;
	pub fn onig_error_code_to_str(s: *mut OnigUChar, err_code: c_int, ...) -> c_int;
	pub fn onig_new(
		reg: *mut OnigRegex,
		pattern: *const OnigUChar,
		pattern_end: *const OnigUChar,
		option: OnigOptionType,
		enc: OnigEncoding,
		syntax: *mut OnigSyntaxType,
		einfo: *mut OnigErrorInfo,
	) -> c_int;
	pub fn onig_free(reg: OnigRegex);
	pub fn onig_search(
		reg: OnigRegex,
		str: *const OnigUChar,
		end: *const OnigUChar,
		start: *const OnigUChar,
		range: *const OnigUChar,
		region: *mut OnigRegion,
		option: OnigOptionType,
	) -> c_int;
	pub fn onig_regset_new(rset: *mut *mut OnigRegSet, n: c_int, regs: *mut OnigRegex) -> c_int;
	pub fn onig_regset_replace(set: *mut OnigRegSet, at: c_int, reg: OnigRegex) -> c_int;
	pub fn onig_regset_free(set: *mut OnigRegSet);
	pub fn onig_regset_get_region(set: *mut OnigRegSet, at: c_int) -> *mut OnigRegion;
	pub fn onig_region_new() -> *mut OnigRegion;
	pub fn onig_region_free(region: *mut OnigRegion, free_self: c_int);
	pub fn onig_version() -> *const c_char;
}
