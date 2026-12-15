#!/usr/bin/env bash
#---------------------------------------------------------
# Copyright (C) Microsoft Corporation. All rights reserved.
#---------------------------------------------------------

# Installs the Rust toolchain that rust/ and rust/wasm/ build with: rustup, when it is missing, from rustup-init 1.29.3
# checked against its SHA-256 (the checksums of VS Code's build/checksums/rustup.txt), then Rust 1.100.0 with the
# wasm32-unknown-emscripten target. In Azure Pipelines it puts cargo on the PATH of the next steps and selects 1.100.0
# for them with RUSTUP_TOOLCHAIN; elsewhere it leaves rustup's default toolchain as it is.

set -euo pipefail

RUSTUP_VERSION=1.29.3
RUST_VERSION=1.100.0
TARGET=wasm32-unknown-emscripten

fail() {
	echo "setup-rust: $1" >&2
	exit 1
}

sha256() {
	if command -v sha256sum > /dev/null; then
		sha256sum "$1" | cut -d ' ' -f 1
	else
		shasum -a 256 "$1" | cut -d ' ' -f 1
	fi
}

export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"

if ! command -v rustup > /dev/null; then
	case "$(uname -s)-$(uname -m)" in
		Linux-x86_64)
			host=x86_64-unknown-linux-gnu
			checksum=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
			;;
		Linux-aarch64)
			host=aarch64-unknown-linux-gnu
			checksum=9f608c142e0e38a78957d0661ba1dfaf0b6fb37184cfaa4b9a0aa57af6184282
			;;
		Darwin-x86_64)
			host=x86_64-apple-darwin
			checksum=bc107f1fb0228de7fa32413c89c1b305cea9cd256e94b01150cd054128145429
			;;
		Darwin-arm64)
			host=aarch64-apple-darwin
			checksum=63752a1919a3a4793173ec70f8f212621a7ce38ba6a246095984482f4de20f9f
			;;
		*)
			fail "no rustup-init checksum for $(uname -s) $(uname -m): install rustup by hand, see rust/README.md."
			;;
	esac
	tmp="$(mktemp -d)"
	trap 'rm -rf "$tmp"' EXIT
	echo "setup-rust: downloading rustup-init $RUSTUP_VERSION for $host"
	curl --proto '=https' --tlsv1.2 -fsSL -o "$tmp/rustup-init" "https://static.rust-lang.org/rustup/archive/$RUSTUP_VERSION/$host/rustup-init"
	actual="$(sha256 "$tmp/rustup-init")"
	if [ "$actual" != "$checksum" ]; then
		fail "rustup-init has SHA-256 $actual, expected $checksum."
	fi
	chmod 700 "$tmp/rustup-init"
	"$tmp/rustup-init" -y --no-modify-path --profile minimal --default-toolchain "$RUST_VERSION"
fi

rustup toolchain install "$RUST_VERSION" --profile minimal --target "$TARGET"
rustup target add --toolchain "$RUST_VERSION" "$TARGET"

if [ -n "${TF_BUILD:-}" ]; then
	echo "##vso[task.prependpath]$(dirname "$(command -v rustup)")"
	echo "##vso[task.setvariable variable=RUSTUP_TOOLCHAIN]$RUST_VERSION"
fi

RUSTUP_TOOLCHAIN="$RUST_VERSION" rustc --version
RUSTUP_TOOLCHAIN="$RUST_VERSION" cargo --version
