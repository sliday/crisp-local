# Crisp Local — Personal-Voice BVC ("Delete Everyone Except Me")

Train a personalized, strictly causal streaming speech-extraction neural network locked to **your exact voice**. Unlike generic noise suppressors (which pass anyone's human voice through because speech looks like speech), Personal-Voice BVC learns your spectral timbre, pitch contour, and mic coloration—suppressing **both** real-world noises (dogs, keyboards, vacuums, sirens, café chatter) **and** other people talking in the same room (e.g., a partner on a phone call 2 meters away).

## Model Architecture

- **Network**: `CausalPersonalBVC` (GTCRN-inspired causal complex STFT ratio-mask U-Net + 2-layer unidirectional GRU bottleneck)
- **Size**: ~530K parameters (~2.1 MB fp32 ONNX, ~1.1 MB fp16)
- **Latency**: 20 ms STFT window, **10 ms hop**, strictly left-padded causal convolutions (**0 future lookahead**), **<5 ms** frame inference on Apple Silicon CPU/ANE
- **Adaptation Modes**:
  - **Full training**: train from scratch directly on your 3–5 minute enrollment recording + mixed noise/interferers
  - **LoRA fine-tuning (`--lora`)**: freeze a generic denoiser/BVC checkpoint (`--pretrained`), train low-rank LoRA adapters (`--lora-rank 8`), and automatically merge weights back into standard layers during `--export-onnx` for **zero runtime overhead**

## Files

| File | Purpose |
| --- | --- |
| `record-voice.sh` | Guided 3–5 minute 48 kHz mono enrollment recorder with automatic silence, RMS level, clipping, and noise-floor checks |
| `mix_dataset.py` | Synthesizes paired `(mixed_input, target_voice_only)` train/val WAVs across `-5` to `+15 dB` SNRs, interfering speakers, and silence-target negative examples |
| `train_personal_bvc.py` | PyTorch training script (CUDA, Apple Silicon MPS, CPU) with SI-SNR + Multi-Resolution STFT loss, `--lora` mode, and streaming `--export-onnx` |
| `runpod_launch.sh` | One-command RunPod GPU pod launcher (uses `RUNPOD_API_KEY` env var) |
| `colab_personal_bvc.ipynb` | Ready-to-upload Google Colab / Colab Ultra notebook with A/B audio audition cells |

---

## Step-by-Step Quickstart

### 1. Record 3–5 Minutes of Clean Voice

Check your macOS mic device index, then record in a quiet room at your normal call distance:

```bash
chmod +x tools/training/personal-voice/record-voice.sh
tools/training/personal-voice/record-voice.sh --list-devices
tools/training/personal-voice/record-voice.sh --device 0 --duration 240 --out data/my_voice_48k.wav
```

To verify an existing WAV without recording:

```bash
tools/training/personal-voice/record-voice.sh --check-only data/my_voice_48k.wav
```

### 2. Generate the Paired Dataset

By default, `mix_dataset.py` pulls verified public-domain noises + secondary human speech from `tools/test-harness/noise-pack/`. Optionally pass `--interferer-dir` with additional LibriSpeech/VCTK speakers for even stronger multi-speaker rejection:

```bash
python3 tools/training/personal-voice/mix_dataset.py \
  --target-wav data/my_voice_48k.wav \
  --noise-dir tools/test-harness/noise-pack \
  --out-dir data/personal-bvc-ds \
  --sample-rate 48000 \
  --clip-sec 3.0 \
  --num-train 2000 \
  --num-val 250 \
  --snr-min -5 --snr-max 15
```

Curriculum breakdown generated automatically:
- **55%** Target voice + real background noise (`-5` to `+15 dB` SNR)
- **25%** Target voice + reverberant interfering human speaker + optional room noise (`-5` to `+12 dB` SIR)
- **10%** Noise-only negative examples (`target = exact silence`)
- **10%** Interfering-speaker-only negative examples (`target = exact silence`)

### 3. Train & Export Streaming ONNX

#### Option A — Local Apple Silicon (M4 Max MPS)

```bash
python3 tools/training/personal-voice/train_personal_bvc.py \
  --data-dir data/personal-bvc-ds \
  --out-dir runs/personal-bvc-v1 \
  --device auto \
  --epochs 40 \
  --batch-size 16 \
  --lr 1.5e-3 \
  --export-onnx runs/personal-bvc-v1/personal_bvc.onnx
```

#### Option B — LoRA Fine-Tuning from a Pretrained Base Checkpoint

```bash
python3 tools/training/personal-voice/train_personal_bvc.py \
  --data-dir data/personal-bvc-ds \
  --out-dir runs/personal-bvc-lora \
  --pretrained runs/generic-bvc/best.pt \
  --lora --lora-rank 8 --lora-alpha 16 \
  --epochs 20 --batch-size 16 --lr 2e-3 \
  --export-onnx runs/personal-bvc-lora/personal_bvc_lora_merged.onnx
```

#### Option C — RunPod GPU (L40S / A100)

```bash
export RUNPOD_API_KEY="rpa_your_key_here"
tools/training/personal-voice/runpod_launch.sh --gpu "NVIDIA L40S" --name crisp-personal-bvc
```

#### Option D — Google Colab / Colab Ultra

Upload `tools/training/personal-voice/colab_personal_bvc.ipynb` to Google Colab, select an A100 or L4 runtime, and run all cells.

---

## Streaming ONNX Contract

The exported `personal_bvc.onnx` contains the pure real-valued `PersonalBVCSTFTCore` (no complex ops, opset 17, LoRA weights pre-merged):

- **Inputs**:
  - `spec_in`: `float32[batch, 2, 481, frames]` — complex STFT `[real, imag]` from 48 kHz Hann window (`n_fft=960`, `hop=480`)
  - `h_in`: `float32[2, batch, 160]` — causal GRU hidden state carried across frames
- **Outputs**:
  - `spec_out`: `float32[batch, 2, 481, frames]` — enhanced complex STFT (overlap-add with `istft`)
  - `h_out`: `float32[2, batch, 160]` — updated GRU hidden state for the next 10 ms frame

---

## Estimated Training Time & Cost (2,000 × 3s 48 kHz pairs, 40 epochs)

| Hardware | Batch Size | Wall Time | Estimated Cost |
| --- | --- | --- | --- |
| Apple M4 Max (MPS, local) | 16 | ~18–25 min | $0 (local) |
| RunPod NVIDIA L40S (48 GB) | 32 | ~8–12 min | ~$0.15–$0.25 (`~$0.79/hr`) |
| RunPod NVIDIA A100 80GB | 64 | ~5–8 min | ~$0.18–$0.28 (`~$1.64/hr`) |
| Google Colab Ultra (A100) | 32–64 | ~6–10 min | Included / ~2–3 compute units |
| LoRA Fine-Tune (20 epochs, MPS) | 16 | ~6–9 min | $0 (local) |
