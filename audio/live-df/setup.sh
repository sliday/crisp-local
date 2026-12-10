#!/bin/sh
# Self-contained local setup for Crisp Live DeepFilterNet3 (48 kHz real-time denoising).
# Installs everything strictly inside audio/live-df/ (.venv + .cache).
# Never modifies system Python or macOS system audio settings.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$ROOT"

mkdir -p .cache

if ! command -v uv >/dev/null 2>&1; then
  echo "uv is required (brew install uv)" >&2
  exit 1
fi

if [ ! -x .venv/bin/python ]; then
  echo "Creating isolated Python virtualenv in $ROOT/.venv..."
  if ! uv venv --python 3.12 .venv 2>/dev/null; then
    if ! uv venv --python 3.11 .venv 2>/dev/null; then
      uv venv .venv
    fi
  fi
fi

echo "Installing native DeepFilterNet3 (libDF) and audio dependencies..."
export UV_CACHE_DIR="$ROOT/.cache/uv"
uv pip install --python .venv/bin/python \
  "deepfilternet-slim==0.1.0" \
  "numpy>=1.26" \
  "scipy>=1.11" \
  "soundfile>=0.12" \
  "sounddevice>=0.5"

chmod +x "$ROOT/crisp-df" "$ROOT/engine.py" "$ROOT/setup.sh" "$ROOT/native/build.sh"

if command -v cargo >/dev/null 2>&1 && [ -x "$ROOT/native/build.sh" ]; then
  echo "Building native Rust CoreAudio DeepFilterNet3 engine (target-cpu=native)..."
  "$ROOT/native/build.sh"
fi

echo "Verifying cached DeepFilterNet3 runtime offline..."
"$ROOT/crisp-df" --check
echo "Setup complete."
