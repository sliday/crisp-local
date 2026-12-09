#!/bin/bash
# Finder entry point. The chooser never starts an audio route on launch.
set -eu
ROOT=$(cd -- "$(dirname -- "$0")" && pwd)
exec /usr/bin/ruby -EUTF-8 "$ROOT/audio/setup/chooser.rb" "$@"
