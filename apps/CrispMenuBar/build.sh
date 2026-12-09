#!/bin/sh
# Builds Crisp.app — native Apple Silicon SwiftUI menu bar app for Crisp Local.
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$DIR/../.." && pwd)
APP="$ROOT/Crisp.app"
BIN="$APP/Contents/MacOS/Crisp"

mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "Compiling Crisp.app (arm64 SwiftUI + CoreAudio)..."
mkdir -p /tmp/crisp-swift-cache
swiftc -O -parse-as-library \
  -module-cache-path /tmp/crisp-swift-cache \
  -target arm64-apple-macosx14.2 \
  -framework AppKit \
  -framework SwiftUI \
  -framework CoreAudio \
  -framework Combine \
  "$DIR/Sources/AudioMonitor.swift" \
  "$DIR/Sources/CrispController.swift" \
  "$DIR/Sources/CrispMenuBarApp.swift" \
  -o "$BIN"

cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>Crisp</string>
  <key>CFBundleIdentifier</key><string>app.crisp-local.menubar</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Crisp Local</string>
  <key>CFBundleDisplayName</key><string>Crisp Local</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.2</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Crisp Local processes your selected physical microphone locally on this Mac to remove background noise for your virtual Crisp Microphone.</string>
  <key>CrispRepoRoot</key><string>$ROOT</string>
</dict>
</plist>
EOF

# Ad-hoc sign so macOS keeps TCC Microphone permission stable across relaunches
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true
echo "Built $APP successfully."
