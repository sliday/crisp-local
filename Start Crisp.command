#!/bin/bash
set -eu
cd "$(dirname "$0")"
# Retain a working Node ahead of Homebrew for all child processes.
for runtime in "$HOME"/.nvm/versions/node/v2*/bin/node "$(command -v node || :)"; do
 if [ -x "$runtime" ] && "$runtime" -e 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)' >/dev/null 2>&1; then export PATH="$(dirname "$runtime"):/opt/homebrew/bin:/usr/local/bin:$HOME/.bun/bin:$PATH"; break; fi
done
if [ ! -x asr/.build/release/LocalASR ]; then echo 'Building the local transcriber (first run only; dependency download may be required).'; asr/build; fi
bin/install-bridge
if [ "$#" -gt 0 ]; then exec bin/crisp serve "$@"; fi
printf 'Crisp Local is ready. Click Record on the bottom-left widget in Meet. No Terminal window is needed.\n'
