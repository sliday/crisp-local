# Crisp Live DeepFilterNet3 (48 kHz Real-Time Denoising)

Self-contained, 100% local and offline real-time **48 kHz DeepFilterNet3** noise suppression engine for Crisp Local on Apple Silicon.

## Runtime Choice

Evaluated three Apple Silicon DeepFilterNet3 runtimes:

1. **Selected — Native Rust `libDF` C-API (`deepfilternet-slim==0.1.0`)**: Bundles the official `Rikorose/DeepFilterNet` native arm64 `libdeepfilter.dylib` (`tract` ONNX runtime) and the SHA-256-verified FP32 `DeepFilterNet3_onnx.tar.gz` (`DeepFilterNet3-v0.5.6`, ~11.4 MiB wheel). Processes native 10 ms (480-sample) hops continuously with full internal STFT/ISTFT overlap-add, ERB normalization, GRU recurrent state, and 5-tap deep filtering buffers — zero chunk-boundary clicks, zero PyTorch/Metal startup overhead, 100% offline immediately after `setup.sh`, and zero GPU/ANE contention with `audio/live-accent` (MPS) or video calls.
2. *Rejected — `aufklarer/DeepFilterNet3-CoreML`*: Uses lossy INT8 k-means palettization, requires re-implementing DeepFilterNet3 DSP outside CoreML (or pulling `speech-swift` + Hugging Face downloads), and incurs CoreML compilation/ANE IPC overhead per 10 ms frame.
3. *Rejected — `mlx-community/DeepFilterNet-mlx` / `mlx-audio`*: Heavier Python/MLX GPU footprint, contends with `audio/live-accent` on Apple Silicon GPU, and requires external Hugging Face model fetching.

## Setup

Isolated strictly inside `audio/live-df/.venv` and `audio/live-df/.cache` (never touches system Python or macOS system audio defaults):

```sh
./audio/live-df/setup.sh
```

## Usage

```sh
# 1. Verify cached native runtime + SHA-256 weights offline (pure JSON on stdout)
./audio/live-df/crisp-df --check

# 2. Benchmark on a 48 kHz WAV file (pure JSON on stdout, delay-compensated output WAV)
./audio/live-df/crisp-df --benchmark --input noisy.wav --output clean.wav

# 3. List CoreAudio devices (read-only metadata JSON)
./audio/live-df/crisp-df --list-devices

# 4. Run live 48 kHz streaming noise suppression (Ctrl-C exits cleanly)
./audio/live-df/crisp-df --live --in-device "MacBook Pro Microphone" --out-device "BlackHole 2ch"

# Optional tuning flags:
#   --atten-lim <dB>           Max attenuation in dB (default: 100 = full suppression; try 20-30 for softer ambient)
#   --post-filter-beta <float> Post-filter strength (default: 0.02; 0.0 disables)
#   --channels <1|2>           Processing channels in --live mode (default: 1)
#   --frame-ms <ms>            CoreAudio callback block size in ms (default: 10)
```

## Measured Benchmarks (Apple M4 Max, 100% Offline)

Measured on a 13.74 s 48 kHz mono speech + multi-source noise track (fan/HVAC hum + mechanical keyboard clicks + synthetic bark-like vocal-band bursts at +8.54 dB speech-region SNR, 1,375 × 10 ms streaming frames):

| Metric | Measured Value |
| :--- | :--- |
| Engine | `deepfilternet3-libdf` (`DeepFilterNet3-v0.5.6`, FP32 ONNX via native Rust `tract`) |
| Native sample rate / hop | `48,000 Hz` / `480 samples` (`10.0 ms`) |
| Algorithmic delay | **`30.0 ms`** (`1,440 samples`: 10 ms STFT overlap + 20 ms lookahead) |
| Model init (`df_create`) | **`137.4 ms`** |
| **RTF (Real-Time Factor)** | **`0.0714`** (**~14.0× faster than real-time**, single CPU thread) |
| **Compute per 10 ms frame** | mean **`0.714 ms`**, p50 **`0.702 ms`**, p95 **`0.815 ms`**, p99 **`0.866 ms`**, max **`1.008 ms`** |
| **Compute per 20 ms frame** | mean **`1.428 ms`**, p95 **`1.587 ms`** |
| Stationary fan / HVAC attenuation | **`56.22 dB`** |
| Mechanical keyboard click attenuation | **`36.99 dB`** |
| Multi-source noise attenuation (incl. tonal 420 Hz bark bursts) | **`21.92 dB`** (pure noise) / **`18.39 dB`** (in-clip silent regions) |
| Speech SNR improvement | **`+7.85 dB`** (`+8.54 dB` → `+16.39 dB`) |
| Speech waveform correlation (noisy → DF3 vs clean ref) | **`0.9367` → `0.9893`** |
| Clean speech pass-through correlation | **`0.99996`** |
| Frame-boundary continuity ratio (1.00 = zero clicks) | **`1.058`** |

## Caveats

- **Algorithmic delay:** DeepFilterNet3 uses a 2-frame lookahead plus 10 ms STFT overlap (`30.0 ms` exact algorithmic latency). `--benchmark` automatically pads and delay-compensates the output WAV so it aligns sample-accurately with the input; `--live` streams continuously with ~30 ms algorithmic + ~10–20 ms CoreAudio buffer latency (~40–50 ms total).
- **Non-48 kHz CoreAudio devices:** `--live` prefers 48 kHz natively when supported by CoreAudio and automatically falls back to a stateful anti-aliased cubic resampler for 44.1 kHz / 16 kHz devices (e.g., Bluetooth headsets) without altering macOS system defaults.
- **Tonal vocal-band transients:** Stationary noise (fans/HVAC) and sharp broadband clicks (mechanical keyboards) are attenuated by 37–56 dB; loud tonal transients directly overlapping human vocal fundamental frequencies (~350–500 Hz) are attenuated more conservatively (~18–22 dB) to avoid clipping actual human speech.
