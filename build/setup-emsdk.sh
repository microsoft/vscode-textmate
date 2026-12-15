#!/usr/bin/env bash
#---------------------------------------------------------
# Copyright (C) Microsoft Corporation. All rights reserved.
#---------------------------------------------------------

# Installs and activates the Emscripten SDK that `npm run build-wasm` builds with: emsdk 7.0.1, cloned at the commit
# of its tag into EMSDK_DIR (~/emsdk by default) unless it is there already. In Azure Pipelines it gives the next steps
# what emsdk_env.sh sets up: emsdk and emcc on the PATH, EMSDK, and EMSDK_PYTHON where emsdk installs its own Python
# (macOS and Windows; on Linux, emcc runs with the system's python3). In a shell, source emsdk_env.sh after it.

set -euo pipefail

# emsdk_env.sh unsets the EMSDK_ variables it doesn't set itself, EMSDK_DIR and EMSDK_REPO included.
version=7.0.1
expected_commit=a7c808831a666cc903fedb906c171a718cd97341
repo="${EMSDK_REPO:-https://github.com/emscripten-core/emsdk.git}"
dir="${EMSDK_DIR:-$HOME/emsdk}"

fail() {
	echo "setup-emsdk: $1" >&2
	exit 1
}

if [ ! -x "$dir/emsdk" ]; then
	git clone --depth 1 --branch "$version" "$repo" "$dir"
fi
commit="$(git -C "$dir" rev-parse HEAD)"
if [ "$commit" != "$expected_commit" ]; then
	fail "$dir is at $commit, expected $expected_commit (emsdk $version)."
fi

(cd "$dir" && ./emsdk install "$version" && ./emsdk activate "$version")

# emsdk_env.sh isn't written for set -u.
set +u
EMSDK_QUIET=1 source "$dir/emsdk_env.sh"
set -u
if [ -n "${TF_BUILD:-}" ]; then
	echo "##vso[task.prependpath]$dir"
	echo "##vso[task.prependpath]$dir/upstream/emscripten"
	echo "##vso[task.setvariable variable=EMSDK]$EMSDK"
	if [ -n "${EMSDK_PYTHON:-}" ]; then
		echo "##vso[task.setvariable variable=EMSDK_PYTHON]$EMSDK_PYTHON"
	fi
fi

emcc --version | sed -n 1p
