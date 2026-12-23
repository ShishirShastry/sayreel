#!/bin/bash
# Makes native/bin/mac/screen-capture for Apple and Intel Macs. Needs only Xcode or its command line tools.
#   bash native/mac/build.sh
# IDENTITY="My certificate" signs with a certificate from the keychain; the default is ad hoc.
set -euo pipefail
cd "$(dirname "$0")"
out="../bin/mac"
work="$(mktemp -d)"
mkdir -p "$out"
sdk="$(xcrun --sdk macosx --show-sdk-path)"
parts=()
for arch in arm64 x86_64; do
  if xcrun --sdk macosx swiftc -swift-version 5 -O -whole-module-optimization -sdk "$sdk" -target "$arch-apple-macosx13.0" \
    -framework ScreenCaptureKit -framework AVFoundation -framework VideoToolbox -framework CoreMedia -framework CoreVideo -framework CoreGraphics \
    -module-name ScreenCapture main.swift -o "$work/$arch"; then
    parts+=("$work/$arch")
  elif [ "$arch" = x86_64 ] && [ ${#parts[@]} -gt 0 ]; then
    echo "Warning: this Xcode could not build for Intel Macs. The program is for Apple silicon only." >&2
  else
    echo "It could not be built for $arch." >&2
    exit 1
  fi
done
xcrun lipo -create "${parts[@]}" -output "$out/screen-capture"
codesign --force --sign "${IDENTITY:--}" --timestamp=none "$out/screen-capture"
xcrun lipo -archs "$out/screen-capture"
ls -l "$out/screen-capture"
