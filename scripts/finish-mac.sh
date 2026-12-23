#!/bin/bash
# Signs the Mac app for use without a paid certificate, checks it and makes a .dmg and a .zip. Run on a Mac:
#   bash finish-mac.sh <Sayreel.app or the unsigned .zip> [new output folder]
# Keep entitlements.mac.plist beside this script. Everything goes into a new folder; nothing of yours is changed.
# IDENTITY="My certificate" signs with a certificate from the keychain. With the default (ad hoc), macOS sees
# every new version as a new app and asks for the microphone and screen permissions again.
set -euo pipefail

step="start"
fail() { echo "" >&2; echo "ERROR: $*" >&2; trap - ERR; exit 1; }
trap 'fail "This step failed: $step (line $LINENO). The message above says why."' ERR

[ $# -ge 1 ] || fail "Usage: bash finish-mac.sh <Sayreel.app or .zip> [new output folder]"
[ "$(uname -s)" = Darwin ] || fail "Signing works only on a Mac."
for tool in codesign ditto hdiutil xattr lipo file; do
  command -v "$tool" >/dev/null || fail "$tool is missing. Install Apple's command line tools with: xcode-select --install"
done
[ -e "$1" ] || fail "There is no $1"
here="$(cd "$(dirname "$0")" && pwd)"
input="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
out="${2:-$(dirname "$input")/signed-$(date +%Y%m%d-%H%M%S)}"
[ ! -e "$out" ] || fail "$out exists already. Give a new folder."
entitlements="$here/entitlements.mac.plist"
[ -f "$entitlements" ] || entitlements="$here/../build/entitlements.mac.plist"
[ -f "$entitlements" ] || fail "entitlements.mac.plist is missing: keep it beside this script."
plutil -lint -s "$entitlements" || fail "$entitlements is damaged."
identity="${IDENTITY:--}"
mkdir -p "$out" || fail "Can't make the folder $out"
out="$(cd "$out" && pwd)"
free="$(df -m "$out" | awk 'NR==2 {print $4}')"
[ "$free" -gt 3000 ] || fail "Only $free MB is free on this drive; about 3000 MB is needed."

step="unpacking the app"; echo "== $step"
case "$input" in
  *.zip) ditto -x -k "$input" "$out" ;;
  *.app) ditto "$input" "$out/$(basename "$input")" ;;
  *) fail "Give a .app or a .zip, not $input" ;;
esac
app="$(find "$out" -maxdepth 1 -name '*.app' | head -1)"
[ -n "$app" ] || fail "There is no app in $input"
title="$(basename "$app" .app)"
[ -x "$app/Contents/MacOS/$title" ] || fail "The app is incomplete: Contents/MacOS/$title is missing."

# Programs and libraries in Resources are not found by --deep, so they are signed first.
step="signing the parts inside"; echo "== $step"
xattr -cr "$app"
count=0
while IFS= read -r -d '' part; do
  case "$(file -b "$part")" in
    *Mach-O*executable*) chmod 755 "$part"; codesign --force --sign "$identity" --timestamp=none --entitlements "$entitlements" "$part" 2>&1 || fail "Could not sign $part" ;;
    *Mach-O*) codesign --force --sign "$identity" --timestamp=none "$part" 2>&1 || fail "Could not sign $part" ;;
    *) continue ;;
  esac
  codesign --verify --strict "$part" || fail "The signature of $part is not valid"
  count=$((count + 1))
done < <(find "$app/Contents/Resources" -type f \( -path '*/Resources/bin/*' -o -name '*.node' -o -name '*.dylib' -o -name '*.so' -o -perm +111 \) -print0)
echo "$count parts signed"
[ "$count" -gt 0 ] || fail "No native parts were found. Is this the right app?"

step="signing the app"; echo "== $step"
codesign --force --deep --sign "$identity" --timestamp=none --entitlements "$entitlements" "$app"

step="checking the signature"; echo "== $step"
codesign --verify --deep --strict --verbose=2 "$app"
signed_with="$(codesign -d --entitlements - --xml "$app" 2>/dev/null)"
[[ "$signed_with" == *com.apple.security.device.audio-input* ]] || fail "The microphone entitlement is missing from the signed app."

version="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")"
arch="$(lipo -archs "$app/Contents/MacOS/$title" | tr ' ' '-')"
name="$title-$version-mac-$arch"

step="making the zip"; echo "== $step"
ditto -c -k --keepParent "$app" "$out/$name.zip"

step="making the dmg"; echo "== $step"
contents="$(mktemp -d "$out/dmg.XXXXXX")"
ditto "$app" "$contents/$(basename "$app")"
ln -s /Applications "$contents/Applications"
hdiutil create -quiet -volname "$title" -srcfolder "$contents" -format UDZO "$out/$name.dmg"
rm -rf "$contents"
hdiutil verify -quiet "$out/$name.dmg"

echo ""; echo "Done. The signed app, a dmg and a zip are in $out:"
ls -lh "$out/$name.dmg" "$out/$name.zip"
[ "$identity" != - ] || echo "Signed ad hoc. On another Mac, the first start needs System Settings > Privacy & Security > Open Anyway."
