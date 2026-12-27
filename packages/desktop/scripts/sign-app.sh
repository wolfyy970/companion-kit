#!/bin/bash
# Re-signs the packaged macOS app so macOS reliably delivers notifications and
# doesn't mix it up with other apps.
#
# The app's window and notifications come from the inner "bun" executable, not
# from the launcher. macOS compares the name in that program's own signature
# with the app's bundle identifier and refuses every notification when they
# differ ("requestAuthorization not allowed"). bun ships signed under its own
# name, so it is signed again here under the app's bundle ID.
#
# Before that, "launcher" and "bun" get Mach-O UUIDs of the app's own, because
# Local Network privacy goes by them. See program-ids.ts, which needs Bun.
#
# Usage:
#   sign-app.sh PATH_TO_APP [BUNDLE_ID]
#
# Environment:
#   CODESIGN_IDENTITY   Signing identity (default "-", ad hoc).
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: sign-app.sh PATH_TO_APP [BUNDLE_ID]" >&2
  exit 2
fi

APP="$1"
IDENTITY="${CODESIGN_IDENTITY:--}"
BUNDLE_ID="${2:-}"
PLIST="$APP/Contents/Info.plist"
SENDER="$APP/Contents/MacOS/bun"
LAUNCHER="$APP/Contents/MacOS/launcher"
PROGRAM_IDS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/program-ids.ts"

if [ ! -d "$APP" ]; then
  echo "sign-app: app bundle not found at $APP" >&2
  exit 1
fi
if [ ! -f "$PLIST" ]; then
  echo "sign-app: missing Info.plist at $PLIST" >&2
  exit 1
fi
if [ ! -f "$SENDER" ]; then
  echo "sign-app: missing inner launcher at $SENDER" >&2
  exit 1
fi
if [ ! -f "$LAUNCHER" ]; then
  echo "sign-app: missing launcher at $LAUNCHER" >&2
  exit 1
fi
if ! command -v bun >/dev/null; then
  echo "sign-app: Bun is needed to give the app program IDs of its own, and it isn't on the PATH" >&2
  exit 1
fi

if [ -z "$BUNDLE_ID" ]; then
  BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$PLIST")"
fi
if [ -z "$BUNDLE_ID" ]; then
  echo "sign-app: could not determine bundle identifier" >&2
  exit 1
fi

# Changes the files, so it has to come before signing.
bun "$PROGRAM_IDS" write "$BUNDLE_ID" "$LAUNCHER" "$SENDER"

# Re-sign the inner bun executable under the bundle ID, preserving entitlements.
codesign --force --sign "$IDENTITY" --identifier "$BUNDLE_ID" \
  --preserve-metadata=entitlements,flags "$SENDER"
# Seal the outer bundle and verify the deep seal.
codesign --force --sign "$IDENTITY" "$APP"
codesign --verify --deep --strict "$APP"

SIGNED_AS="$(codesign -dv "$SENDER" 2>&1 | sed -n 's/^Identifier=//p')"
if [ "$SIGNED_AS" != "$BUNDLE_ID" ]; then
  echo "sign-app: inner launcher is signed as '${SIGNED_AS}', not '${BUNDLE_ID}'; macOS would refuse notifications." >&2
  exit 1
fi
# What macOS will see, read back from the signed files.
bun "$PROGRAM_IDS" check "$BUNDLE_ID" "$LAUNCHER" "$SENDER"
echo "Signed inner launcher as ${SIGNED_AS}"
