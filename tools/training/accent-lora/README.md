# Seed-VC English Accent Neutralization LoRA Fine-Tuning Kit

Lightweight, zero-PEFT LoRA fine-tuning pipeline for **Seed-VC's Diffusion Transformer (DiT)** (`fast`, `clarity`, and `v2-accent` presets). Produces compact **~1.8–7.3 MB** `.pt` or `.safetensors` adapters that merge directly into DiT `nn.Linear` weights at startup in `audio/live-accent/engine.py` for **0.0 ms runtime latency overhead**.

## Target Architecture (Verified Against Seed-VC Checkpoints)

All three Seed-VC DiT architectures share identical attention and SwiGLU FFN projection names inside `cfm.estimator.transformer.layers[*]`:

| Preset | Base Checkpoint | Layers / Dim / FFN | Target Linears | LoRA Params (`r=16`) | Adapter Size (fp16) |
|---|---|---|---:|---:|---:|
| `fast` | `DiT_uvit_tat_xlsr_ema.pth` | 9 / 384 / 1024 (25.7M) | 45 (`wqkv, wo, w1, w2, w3`) | 940,032 (3.53%) | ~1.82 MB |
| `clarity` | `DiT_seed_v2_uvit_whisper_small_wavenet_bigvgan_pruned.pth` | 13 / 512 / 1536 (98.2M) | 65 (`wqkv, wo, w1, w2, w3`) | 1,916,928 (1.92%) | ~3.67 MB |
| `v2-accent` | `v2/cfm_small.pth` | 13 / 512 / 1536 | 65 (`wqkv, wo, w1, w2, w3`) | 1,916,928 | ~3.67 MB |

## Files

- `lora_dit.py` — Custom `LoRALinear` wrapper, module injection, `.pt` / `.safetensors` serialization, and lossless in-place weight merging.
- `prepare_accent_data.py` — Dataset preparation for **L2-ARCTIC ↔ CMU ARCTIC** paired accented-to-neutral sentences, **VCTK**, local neutral English folders, or **HuggingFace** datasets.
- `train_accent_lora.py` — PyTorch Conditional Flow Matching LoRA trainer (RunPod A100/L40S, Google Colab Ultra/A100/L4, or local Apple Silicon MPS).
- `runpod_launch.sh` — One-command RunPod GPU pod launcher using `RUNPOD_API_KEY`.
- `colab_accent_lora.ipynb` — Ready-to-run Google Colab notebook.

## 1. Prepare Accent Dataset

### Option A: Paired L2-ARCTIC → CMU ARCTIC (Best for Accent Neutralization)
Pairs accented L2 English speakers (Hindi, Mandarin, Arabic, Korean, Spanish, Vietnamese) reading `arctic_a*`/`arctic_b*` prompts directly with neutral General American CMU ARCTIC speakers reading the exact same sentence:

```sh
audio/live-accent/.venv/bin/python tools/training/accent-lora/prepare_accent_data.py \
  --mode l2-arctic \
  --l2-arctic-dir /path/to/l2arctic_release_v5.0 \
  --cmu-arctic-dir /path/to/cmu_arctic \
  --copy-audio \
  --output-dir /tmp/accent_data
```

### Option B: VCTK Corpus (Multi-Accent Paired + Neutral Target Regularization)
```sh
audio/live-accent/.venv/bin/python tools/training/accent-lora/prepare_accent_data.py \
  --mode vctk \
  --vctk-dir /path/to/VCTK-Corpus-0.92 \
  --target-accents american,english \
  --output-dir /tmp/accent_data
```

### Option C: HuggingFace Dataset (Colab / RunPod)
```sh
python3 tools/training/accent-lora/prepare_accent_data.py \
  --mode hf \
  --hf-dataset ylacombe/vctk \
  --max-samples 6000 \
  --output-dir /workspace/data
```

## 2. Fine-Tune LoRA

### Local Apple Silicon (M4 Max MPS) or Cloud GPU
```sh
audio/live-accent/.venv/bin/python tools/training/accent-lora/train_accent_lora.py \
  --preset fast \
  --manifest /tmp/accent_data/train.jsonl \
  --val-manifest /tmp/accent_data/val.jsonl \
  --rank 16 --alpha 32 \
  --steps 1500 --batch-size 4 --grad-accum 2 --lr 2e-4 \
  --output audio/live-accent/references/accent_fast_r16.safetensors
```

### Local Smoke Test (3 Steps on Cached Weights)
```sh
audio/live-accent/.venv/bin/python tools/training/accent-lora/train_accent_lora.py \
  --smoke-test --preset fast --output /tmp/smoke_accent_lora.pt
```

### RunPod One-Command Launch
```sh
export RUNPOD_API_KEY="rp_..."
./tools/training/accent-lora/runpod_launch.sh --preset clarity --gpu "NVIDIA A100 80GB PCIe"
# Preview GraphQL payload without launching:
./tools/training/accent-lora/runpod_launch.sh --dry-run
```

## 3. Run in Crisp Live Accent Engine (0.0 ms Overhead)

```sh
./audio/live-accent/crisp-accent \
  --preset fast \
  --lora audio/live-accent/references/accent_fast_r16.safetensors \
  --lora-scale 1.0 \
  --benchmark --input audio/live-accent/.cache/test-accented-en-in.wav
```
