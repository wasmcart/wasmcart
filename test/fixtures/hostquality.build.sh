#!/bin/sh
# Builds test/fixtures/hostquality.wasc and hostquality_legacy.wasc (-DLEGACY)
# with wasi-sdk.
#   WASI_SDK=<wasi-sdk> sh test/fixtures/hostquality.build.sh      (from the repo root)
set -e
: "${WASI_SDK:?set WASI_SDK to a wasi-sdk install}"
cd "$(dirname "$0")"
OUT=../../out/hostquality-fixture
mkdir -p "$OUT"
build() { # name, flags...
  name=$1; shift
  "$WASI_SDK/bin/clang" --target=wasm32 -nostdlib -O2 -I../../include -Wl,--no-entry -s \
    -Wall -Werror=implicit-function-declaration "$@" hostquality.c -o "$OUT/$name.wasm"
  node ../../bin/wasmcart-pack.js --wasm "$OUT/$name.wasm" --name "$name" -o "$name.wasc" >/dev/null
}
build hostquality
build hostquality_legacy -DLEGACY
rm -rf "$OUT"
