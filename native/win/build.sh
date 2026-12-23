#!/bin/bash
# Makes native/bin/win/screen-capture.exe. On Linux this needs mingw-w64 and `rustup target add x86_64-pc-windows-gnu`.
set -euo pipefail
cd "$(dirname "$0")"
target=x86_64-pc-windows-gnu
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/screen-capture-target}"
cargo build --release --locked --target "$target"
mkdir -p ../bin/win
cp "$CARGO_TARGET_DIR/$target/release/screen-capture.exe" ../bin/win/screen-capture.exe
ls -l ../bin/win/screen-capture.exe
