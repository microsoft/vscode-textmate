/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

//! Compiles the Oniguruma that onig_lib calls. It copies `vendor/oniguruma/src`, a submodule of kkos/oniguruma that is
//! never modified, to `OUT_DIR/oniguruma/src`, applies `vendor/patches/*.patch` to the copy in order, writes `config.h`
//! and compiles the sources with cc. The `config.h` values and the list of files follow the build script of onig_sys
//! 69.8.1 (https://github.com/rust-onig/rust-onig, MIT).

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

/// The sources that onig_sys 69.8.1 compiles, without its optional POSIX API.
const FILES: [&str; 48] = [
	"regexec.c",
	"regerror.c",
	"regparse.c",
	"regext.c",
	"regcomp.c",
	"reggnu.c",
	"regenc.c",
	"regsyntax.c",
	"regtrav.c",
	"regversion.c",
	"st.c",
	"onig_init.c",
	"unicode.c",
	"ascii.c",
	"utf8.c",
	"utf16_be.c",
	"utf16_le.c",
	"utf32_be.c",
	"utf32_le.c",
	"euc_jp.c",
	"sjis.c",
	"iso8859_1.c",
	"iso8859_2.c",
	"iso8859_3.c",
	"iso8859_4.c",
	"iso8859_5.c",
	"iso8859_6.c",
	"iso8859_7.c",
	"iso8859_8.c",
	"iso8859_9.c",
	"iso8859_10.c",
	"iso8859_11.c",
	"iso8859_13.c",
	"iso8859_14.c",
	"iso8859_15.c",
	"iso8859_16.c",
	"euc_tw.c",
	"euc_kr.c",
	"big5.c",
	"gb18030.c",
	"koi8_r.c",
	"cp1251.c",
	"euc_jp_prop.c",
	"sjis_prop.c",
	"unicode_unfold_key.c",
	"unicode_fold1_key.c",
	"unicode_fold2_key.c",
	"unicode_fold3_key.c",
];

fn main() {
	let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
	let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
	let vendor = manifest_dir.join("vendor");
	let pristine = vendor.join("oniguruma").join("src");
	let patches_dir = vendor.join("patches");
	println!("cargo:rerun-if-changed=build.rs");
	println!("cargo:rerun-if-changed=vendor/patches");
	println!("cargo:rerun-if-changed=vendor/oniguruma/src");
	if !pristine.join("regexec.c").is_file() {
		panic!(
			"{} is empty: run `git submodule update --init rust/vendor/oniguruma` in the repository, or clone it with `--recurse-submodules`",
			pristine.display()
		);
	}

	let root = out_dir.join("oniguruma");
	let src = root.join("src");
	if src.exists() {
		fs::remove_dir_all(&src).unwrap_or_else(|e| panic!("can't remove {}: {e}", src.display()));
	}
	copy_dir(&pristine, &src);
	let mut patches: Vec<PathBuf> = fs::read_dir(&patches_dir)
		.unwrap_or_else(|e| panic!("can't read {}: {e}", patches_dir.display()))
		.map(|entry| entry.unwrap().path())
		.filter(|path| {
			path.extension()
				.is_some_and(|extension| extension == "patch")
		})
		.collect();
	patches.sort();
	for patch in &patches {
		apply_patch(&root, patch);
	}

	let mut cc = cc::Build::new();
	write_config_h(&mut cc, &src, &out_dir);
	cc.include(&out_dir);
	cc.include(&src);
	for file in FILES {
		cc.file(src.join(file));
	}
	// Oniguruma 6.9.8 doesn't compile as C23: st.h declares its callbacks as `int (*)(ANYARGS)` with an empty ANYARGS,
	// which C23 reads as `int (*)(void)`, so regparse.c fails with a compiler that defaults to C23, as GCC 15 and later
	// do (CI caught it on ubuntu-latest). gnu17 is what Apple clang and Emscripten default to. MSVC has no gnu17.
	if !cc.get_compiler().is_like_msvc() {
		cc.std("gnu17");
	}
	cc.warnings(false);
	cc.compile("onig");
}

fn copy_dir(from: &Path, to: &Path) {
	fs::create_dir_all(to).unwrap_or_else(|e| panic!("can't create {}: {e}", to.display()));
	for entry in fs::read_dir(from).unwrap_or_else(|e| panic!("can't read {}: {e}", from.display()))
	{
		let entry = entry.unwrap();
		let target = to.join(entry.file_name());
		if entry.file_type().unwrap().is_dir() {
			copy_dir(&entry.path(), &target);
		} else {
			fs::copy(entry.path(), &target)
				.unwrap_or_else(|e| panic!("can't copy {}: {e}", entry.path().display()));
		}
	}
}

/// Applies a patch in `git diff` format to the files under `root`, more strictly than `git apply`: each hunk must start
/// at the line its header names, and its context and removed lines must match exactly. When an update of the submodule
/// breaks a patch, the build fails with the patch, the file and the hunk to refresh.
fn apply_patch(root: &Path, patch: &Path) {
	let name = patch.file_name().unwrap().to_string_lossy().into_owned();
	let text =
		fs::read_to_string(patch).unwrap_or_else(|e| panic!("can't read {}: {e}", patch.display()));
	let lines: Vec<&str> = text.lines().collect();
	let sections: Vec<usize> = (0..lines.len())
		.filter(|&i| lines[i].starts_with("diff --git "))
		.collect();
	assert!(!sections.is_empty(), "{name} has no `diff --git` section");
	for (n, &first) in sections.iter().enumerate() {
		let last = sections.get(n + 1).copied().unwrap_or(lines.len());
		apply_file(root, &name, &lines[first..last], n + 1 == sections.len());
	}
}

/// Applies one `diff --git` section of a patch: the header of a file, then its hunks.
fn apply_file(root: &Path, name: &str, section: &[&str], is_last: bool) {
	let minus = section
		.iter()
		.position(|line| line.starts_with("--- "))
		.unwrap_or_else(|| panic!("{name}: `{}` has no `---` line", section[0]));
	let path = section
		.get(minus + 1)
		.and_then(|line| line.strip_prefix("+++ b/"))
		.unwrap_or_else(|| {
			panic!(
				"{name}: `{}` has no `+++ b/` line: only changes to files are supported",
				section[0]
			)
		});
	let file = root.join(path);
	let original = if section[minus] == "--- /dev/null" {
		String::new()
	} else {
		fs::read_to_string(&file)
			.unwrap_or_else(|e| panic!("{name}: can't read {}: {e}", file.display()))
	};
	let old: Vec<&str> = original.split_inclusive('\n').collect();
	let mut out = String::with_capacity(original.len() + 4096);
	// The first line of `old` that isn't copied to `out` yet.
	let mut next = 0;
	let mut i = minus + 2;
	while section.get(i).is_some_and(|line| line.starts_with("@@ ")) {
		let header = section[i];
		let (old_start, old_count, new_count) = parse_hunk_header(header)
			.unwrap_or_else(|| panic!("{name}: {path}: can't parse `{header}`"));
		let start = if old_count == 0 {
			old_start
		} else {
			old_start - 1
		};
		assert!(
			next <= start && start <= old.len(),
			"{name}: {path}: `{header}` is out of order or past the end of the file ({} lines)",
			old.len()
		);
		out.extend(old[next..start].iter().copied());
		next = start;
		i += 1;
		let (mut seen_old, mut seen_new) = (0, 0);
		let mut last_kind = b' ';
		while seen_old < old_count
			|| seen_new < new_count
			|| section.get(i).is_some_and(|line| line.starts_with('\\'))
		{
			let line = *section
				.get(i)
				.unwrap_or_else(|| panic!("{name}: {path}: `{header}` ends early"));
			i += 1;
			let (kind, body) = match line.as_bytes().first() {
				// An empty context line whose space an editor removed.
				None => (b' ', ""),
				Some(b'\\') => {
					// "\ No newline at end of file" follows the line it is about.
					if last_kind == b'+' {
						out.pop();
					}
					continue;
				}
				Some(&kind @ (b' ' | b'+' | b'-')) => (kind, &line[1..]),
				Some(_) => panic!("{name}: {path}: unexpected line `{line}` in `{header}`"),
			};
			if kind == b'+' {
				out.push_str(body);
				out.push('\n');
				seen_new += 1;
			} else {
				let actual = *old.get(next).unwrap_or_else(|| {
					panic!("{name}: {path}: `{header}` goes past the end of the file")
				});
				if strip_eol(actual) != body {
					panic!(
						"{name}: {path}: `{header}` doesn't apply: line {} is `{}` where the patch expects `{body}`. Refresh the patch as vendor/README.md says.",
						next + 1,
						strip_eol(actual)
					);
				}
				if kind == b' ' {
					out.push_str(actual);
					seen_new += 1;
				}
				next += 1;
				seen_old += 1;
			}
			last_kind = kind;
		}
		assert!(
			seen_old == old_count && seen_new == new_count,
			"{name}: {path}: the lines of `{header}` don't match its counts"
		);
	}
	match section[i..].iter().find(|line| !line.is_empty()) {
		None => {}
		// The signature that `git format-patch` puts after the last file.
		Some(&line) if is_last && line.trim_end() == "--" => {}
		Some(line) => panic!("{name}: {path}: unexpected line `{line}` after the hunks"),
	}
	out.extend(old[next..].iter().copied());
	fs::write(&file, out).unwrap_or_else(|e| panic!("{name}: can't write {}: {e}", file.display()));
}

/// Parses `@@ -a,b +c,d @@`, where a missing count is 1, into a, b and d.
fn parse_hunk_header(header: &str) -> Option<(usize, usize, usize)> {
	let ranges = header.strip_prefix("@@ -")?.split(" @@").next()?;
	let (old, new) = ranges.split_once(" +")?;
	let (old_start, old_count) = parse_range(old)?;
	let (_, new_count) = parse_range(new)?;
	if old_count > 0 && old_start == 0 {
		return None;
	}
	Some((old_start, old_count, new_count))
}

fn parse_range(range: &str) -> Option<(usize, usize)> {
	let (start, count) = range.split_once(',').unwrap_or((range, "1"));
	Some((start.parse().ok()?, count.parse().ok()?))
}

fn strip_eol(line: &str) -> &str {
	let line = line.strip_suffix('\n').unwrap_or(line);
	line.strip_suffix('\r').unwrap_or(line)
}

/// Writes the `config.h` that Oniguruma's configure would generate, and the defines that go with it, as onig_sys does.
fn write_config_h(cc: &mut cc::Build, src: &Path, out_dir: &Path) {
	let target = |key: &str| env::var(key).unwrap_or_default();
	let arch = target("CARGO_CFG_TARGET_ARCH");
	let os = target("CARGO_CFG_TARGET_OS");
	let bits = target("CARGO_CFG_TARGET_POINTER_WIDTH");
	let config_h = out_dir.join("config.h");
	if os == "windows" {
		let windows = src.join(format!("config.h.win{bits}"));
		fs::copy(&windows, &config_h)
			.unwrap_or_else(|e| panic!("can't copy {}: {e}", windows.display()));
	} else {
		if target("CARGO_CFG_TARGET_FAMILY") == "unix" {
			cc.define("HAVE_UNISTD_H", Some("1"));
			cc.define("HAVE_SYS_TYPES_H", Some("1"));
			cc.define("HAVE_SYS_TIME_H", Some("1"));
		}
		// The target's sizes (size_of would give the host's), assuming LP32 or LP64.
		let long = if bits == "64" { "8" } else { "4" };
		let defines = [
			("HAVE_PROTOTYPES", "1"),
			("STDC_HEADERS", "1"),
			("HAVE_STRING_H", "1"),
			("HAVE_STDARG_H", "1"),
			("HAVE_STDLIB_H", "1"),
			("HAVE_LIMITS_H", "1"),
			("HAVE_INTTYPES_H", "1"),
			("SIZEOF_INT", "4"),
			("SIZEOF_SHORT", "2"),
			("SIZEOF_LONG", long),
			("SIZEOF_VOIDP", long),
			("SIZEOF_LONG_LONG", "8"),
		];
		let text: String = defines
			.iter()
			.map(|(name, value)| format!("#define {name} {value}\n"))
			.collect();
		fs::write(&config_h, text)
			.unwrap_or_else(|e| panic!("can't write {}: {e}", config_h.display()));
	}
	if arch == "wasm32" {
		cc.define("ONIG_DISABLE_DIRECT_THREADING", Some("1"));
		if os == "unknown" {
			cc.define(
				"ONIG_EXTERN",
				Some(r#"__attribute__((visibility("default")))"#),
			);
		}
	}
}
