#!/bin/sh
# Recompiles the app icon after an edit to Crisp.icon (open it in Icon Composer). Needs Xcode 26 or later.
# Assets.car serves macOS 26+, Crisp.icns older systems. Both are stored so build.sh works without Xcode.
set -eu
cd "$(dirname "$0")"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
OUT=$(mktemp -d)
xcrun actool Crisp.icon --compile "$OUT" --app-icon Crisp --output-partial-info-plist "$OUT/partial.plist" \
  --platform macosx --minimum-deployment-target 14.2 --target-device mac --errors --warnings
cp "$OUT/Assets.car" "$OUT/Crisp.icns" .
