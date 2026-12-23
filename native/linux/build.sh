#!/bin/bash
# Makes native/bin/linux/screen-capture. Needs libgstreamer1.0-dev and libgstreamer-plugins-base1.0-dev.
set -euo pipefail
cd "$(dirname "$0")"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/linux-target}"
cargo build --release --locked
mkdir -p ../bin/linux
cp "$CARGO_TARGET_DIR/release/screen-capture" ../bin/linux/screen-capture
ls -l ../bin/linux/screen-capture
