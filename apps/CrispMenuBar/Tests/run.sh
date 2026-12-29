#!/bin/sh
# Offline checks: routing metadata and the helper supervisor. No audio device is opened.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$ROOT"
S=apps/CrispMenuBar/Sources
B=apps/CrispMenuBar/.build
mkdir -p "$B"
VERSION=$(swiftc --version 2>&1)
build() {
  out=$1; shift
  # The same compiler and the same sources give the same program.
  key=$({ echo "$VERSION" "$@"; for f in "$@"; do [ ! -f "$f" ] || cat "$f"; done; } | shasum -a 256)
  if [ -z "${CRISP_TEST_FRESH:-}" ] && [ -x "$B/$out" ] && [ "$(cat "$B/$out.key" 2>/dev/null)" = "$key" ]; then return 0; fi
  rm -f "$B/$out.key"
  swiftc -Onone -warnings-as-errors -parse-as-library -module-cache-path "$B/module-cache" "$@" -o "$B/$out" || return 1
  echo "$key" > "$B/$out.key"
}
build routing-tests "$S/Comfort.swift" "$S/AudioMonitor.swift" "$S/Telemetry.swift" "$S/AudioSettings.swift" apps/CrispMenuBar/Tests/Routing.swift & routing=$!
build bridge-tests "$S/Comfort.swift" "$S/AudioMonitor.swift" "$S/Telemetry.swift" "$S/AudioSettings.swift" "$S/AudioCapture.swift" "$S/AudioBridge.swift" apps/CrispMenuBar/Tests/Bridge.swift & bridge=$!
build comfort-tests "$S/Comfort.swift" "$S/Telemetry.swift" apps/CrispMenuBar/Tests/ComfortTests.swift & comfort=$!
build control-tests "$S/Comfort.swift" "$S/AudioMonitor.swift" "$S/Telemetry.swift" "$S/AudioSettings.swift" "$S/AudioCapture.swift" "$S/Studio.swift" "$S/HotKey.swift" apps/CrispMenuBar/Tests/ControlTests.swift & control=$!
# The controller needs every source. Its home folder is empty and it finds no engines, so it starts nothing.
mkdir -p "$B/controller"
for f in "$S"/*.swift; do sed 's/^@main$//' "$f" > "$B/controller/$(basename "$f")"; done
build controller-tests -target arm64-apple-macosx14.2 "$B"/controller/*.swift apps/CrispMenuBar/Tests/ControllerTests.swift & controller=$!
wait $routing
wait $controller
wait $bridge
wait $comfort
wait $control
# The supervisor checks wait for real timeouts, so they run beside the short ones.
"$B/bridge-tests" > "$B/bridge.log" 2>&1 & supervisor=$!
"$B/routing-tests"
"$B/comfort-tests"
"$B/control-tests"
HOME_DIR=$(mktemp -d)
# macOS keeps the switches of the test beside those of real apps.
trap 'rm -r "$HOME_DIR"; defaults delete controller-tests >/dev/null 2>&1 || true; rm -f "$HOME/Library/Preferences/controller-tests.plist"' EXIT
CFFIXED_USER_HOME="$HOME_DIR" "$B/controller-tests"
if wait $supervisor; then cat "$B/bridge.log"; else cat "$B/bridge.log"; exit 1; fi
