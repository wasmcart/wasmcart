#!/bin/sh
# Builds test/fixtures/bc7array.wasc and bc7array_control.wasc (-DCONTROL)
# with wasi-sdk.
#   WASI_SDK=<wasi-sdk> sh test/fixtures/bc7array.build.sh      (from the repo root)
set -e
: "${WASI_SDK:?set WASI_SDK to a wasi-sdk install}"
cd "$(dirname "$0")"
OUT=../../out/bc7array-fixture
mkdir -p "$OUT"
build() { # name, flags...
  name=$1; shift
  "$WASI_SDK/bin/clang" --target=wasm32-wasip1 -O2 -I../../include -mexec-model=reactor -s \
    -Wall -Werror=implicit-function-declaration "$@" bc7array.c -o "$OUT/$name.wasm"
  node ../../bin/wasmcart-pack.js --wasm "$OUT/$name.wasm" --name "$name" -o "$name.wasc" >/dev/null
}
build bc7array
build bc7array_control -DCONTROL
rm -rf "$OUT"
