#!/bin/sh
# Compile the engine to WebAssembly. Needs wasi-sdk 24: https://github.com/WebAssembly/wasi-sdk
# Usage: WASI_SDK=/path/to/wasi-sdk scripts/build-engine.sh
set -e
cd "$(dirname "$0")/.."
: "${WASI_SDK:?Set WASI_SDK to the wasi-sdk folder}"
"$WASI_SDK/bin/clang" -O3 -std=gnu99 -fno-strict-aliasing -fwrapv -w \
  -mexec-model=reactor -msign-ext -mbulk-memory \
  -DNORMALUNIX -DLINUX -DFEATURE_SOUND -DDOOMGENERIC_RESX=320 -DDOOMGENERIC_RESY=200 \
  -Wl,--strip-all -Wl,-z,stack-size=1048576 -Wl,--initial-memory=33554432 -Wl,--max-memory=67108864 \
  engine/doom/*.c -o engine/doom.wasm -lm
ls -l engine/doom.wasm
