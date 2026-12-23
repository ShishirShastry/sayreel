#!/bin/bash
# Signs the Mac app for use without a paid certificate, checks it and makes a .dmg and a .zip. Run on a Mac:
#   bash finish-mac.sh <Kiroku.app or the unsigned .zip> [new output folder]
# Everything goes into a new folder; nothing is deleted or replaced.
# IDENTITY="My certificate" signs with a certificate from the keychain. With the default (ad hoc), macOS sees
# every new version as a new app and asks for the microphone and screen permissions again.
set -euo pipefail
[ $# -ge 1 ] || { echo "Usage: bash finish-mac.sh <app or zip> [new output folder]"; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
input="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
out="${2:-$(dirname "$input")/signed-$(date +%Y%m%d-%H%M%S)}"
[ ! -e "$out" ] || { echo "$out exists already. Give a new folder."; exit 1; }
mkdir -p "$out"; out="$(cd "$out" && pwd)"
entitlements="$here/entitlements.mac.plist"
[ -f "$entitlements" ] || entitlements="$here/../build/entitlements.mac.plist"
[ -f "$entitlements" ] || { echo "entitlements.mac.plist is missing: keep it beside this script."; exit 1; }
identity="${IDENTITY:--}"

case "$input" in
  *.zip) ditto -x -k "$input" "$out" ;;
  *.app) ditto "$input" "$out/$(basename "$input")" ;;
  *) echo "Give a .app or a .zip"; exit 1 ;;
esac
app="$(find "$out" -maxdepth 1 -name '*.app' | head -1)"
[ -n "$app" ] || { echo "No app found in $input"; exit 1; }

xattr -cr "$app"
# Native parts in Resources are not found by --deep, so they are signed first, inside out.
find "$app/Contents/Resources" -type f \( -name '*.node' -o -name '*.dylib' -o -name '*.so' \) -print0 |
  xargs -0 -n 20 codesign --force --sign "$identity" --timestamp=none
codesign --force --deep --sign "$identity" --timestamp=none --entitlements "$entitlements" "$app"
codesign --verify --deep --strict --verbose=2 "$app"

title="$(basename "$app" .app)"
version="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")"
arch="$(lipo -archs "$app/Contents/MacOS/$title" | tr ' ' '-')"
name="$title-$version-mac-$arch"
ditto -c -k --keepParent "$app" "$out/$name.zip"
mkdir "$out/dmg-contents"
ditto "$app" "$out/dmg-contents/$(basename "$app")"
ln -s /Applications "$out/dmg-contents/Applications"
hdiutil create -quiet -volname "$title" -srcfolder "$out/dmg-contents" -format UDZO "$out/$name.dmg"
echo "Done:"; ls -lh "$out/$name.dmg" "$out/$name.zip"
