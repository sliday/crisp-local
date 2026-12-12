#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$ROOT"
mkdir -p /tmp/crisp-swift-cache apps/CrispMenuBar/.build
swiftc -O -warnings-as-errors -parse-as-library -module-cache-path /tmp/crisp-swift-cache \
  -framework AppKit -framework CoreAudio -framework Combine \
  apps/CrispMenuBar/Sources/AudioMonitor.swift apps/CrispMenuBar/Sources/Telemetry.swift \
  apps/CrispMenuBar/Sources/AudioSettings.swift apps/CrispMenuBar/Tests/Routing.swift \
  -o apps/CrispMenuBar/.build/routing-tests
exec apps/CrispMenuBar/.build/routing-tests
