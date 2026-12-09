#!/usr/bin/env bash
# Launch a RunPod GPU pod (A100 / L40S / RTX 4090) for Seed-VC English Accent LoRA fine-tuning.
# Requires: RUNPOD_API_KEY environment variable (never hardcoded).
set -euo pipefail

PRESET="${PRESET:-clarity}"               # fast | clarity | v2-accent
GPU_TYPE="${GPU_TYPE:-NVIDIA A100 80GB PCIe}"  # or "NVIDIA L40S" / "NVIDIA GeForce RTX 4090"
IMAGE="${IMAGE:-runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04}"
DISK_GB="${DISK_GB:-80}"
VOLUME_GB="${VOLUME_GB:-60}"
POD_NAME="${POD_NAME:-crisp-accent-lora-${PRESET}}"
STEPS="${STEPS:-2000}"
RANK="${RANK:-16}"
ALPHA="${ALPHA:-32}"
BATCH_SIZE="${BATCH_SIZE:-4}"
GRAD_ACCUM="${GRAD_ACCUM:-2}"
LR="${LR:-2e-4}"
HF_DATASET="${HF_DATASET:-ylacombe/vctk}"
MAX_SAMPLES="${MAX_SAMPLES:-6000}"
REPO_URL="${REPO_URL:-}"                  # Optional git repo URL containing tools/training/accent-lora
DRY_RUN=0

usage() {
  cat <<EOF
Usage: RUNPOD_API_KEY=... $0 [--dry-run] [--preset fast|clarity|v2-accent] [--gpu "NVIDIA L40S"]

Environment variables:
  RUNPOD_API_KEY   (required unless --dry-run) RunPod API key
  PRESET           Seed-VC preset to adapt: fast | clarity | v2-accent (default: clarity)
  GPU_TYPE         RunPod GPU type ID (default: "NVIDIA A100 80GB PCIe")
  STEPS            Training optimizer steps (default: 2000)
  RANK / ALPHA     LoRA rank and alpha (default: 16 / 32)
  HF_DATASET       HuggingFace dataset ID for automatic prep (default: ylacombe/vctk)
  REPO_URL         Optional Git URL to clone crisp training scripts automatically
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --preset) PRESET="$2"; POD_NAME="crisp-accent-lora-${PRESET}"; shift 2 ;;
    --gpu) GPU_TYPE="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 64 ;;
  esac
done

if [[ "$DRY_RUN" -eq 0 && -z "${RUNPOD_API_KEY:-}" ]]; then
  echo "Error: RUNPOD_API_KEY environment variable is not set." >&2
  echo "Export RUNPOD_API_KEY=<your_key> or run with --dry-run to inspect the pod specification." >&2
  exit 1
fi

read -r -d '' BOOTSTRAP_CMD <<EOF || true
set -euo pipefail
mkdir -p /workspace/crisp /workspace/output
cd /workspace/crisp
if [ ! -d seed-vc ]; then
  git clone --depth 1 https://github.com/Plachtaa/seed-vc.git seed-vc
fi
pip install -q --upgrade pip
pip install -q librosa soundfile pyyaml munch einops transformers==4.46.3 hydra-core omegaconf safetensors datasets huggingface_hub torchaudio
if [ -n "${REPO_URL}" ] && [ ! -d crisp-repo ]; then
  git clone --depth 1 "${REPO_URL}" crisp-repo
  cp -r crisp-repo/tools/training/accent-lora /workspace/crisp/accent-lora
fi
echo "=== RunPod environment ready ==="
echo "Next steps inside pod:"
echo "  1) Upload tools/training/accent-lora/ to /workspace/crisp/accent-lora/ (if REPO_URL was not set)"
echo "  2) Prepare dataset (L2-ARCTIC+CMU-ARCTIC or VCTK/HF):"
echo "     python3 /workspace/crisp/accent-lora/prepare_accent_data.py --mode hf --hf-dataset ${HF_DATASET} --max-samples ${MAX_SAMPLES} --output-dir /workspace/data"
echo "  3) Train LoRA:"
echo "     python3 /workspace/crisp/accent-lora/train_accent_lora.py --preset ${PRESET} --seed-vc-dir /workspace/crisp/seed-vc --manifest /workspace/data/train.jsonl --val-manifest /workspace/data/val.jsonl --rank ${RANK} --alpha ${ALPHA} --steps ${STEPS} --batch-size ${BATCH_SIZE} --grad-accum ${GRAD_ACCUM} --lr ${LR} --precision bf16 --output /workspace/output/accent_${PRESET}_r${RANK}.safetensors"
sleep infinity
EOF

PAYLOAD=$(python3 - "$POD_NAME" "$IMAGE" "$GPU_TYPE" "$DISK_GB" "$VOLUME_GB" "$BOOTSTRAP_CMD" <<'PY'
import json, sys
name, image, gpu_type, disk_gb, volume_gb, cmd = sys.argv[1:]
query = """
mutation($input: PodFindAndDeployOnDemandInput!) {
  podFindAndDeployOnDemand(input: $input) {
    id
    name
    desiredStatus
    imageName
    costPerHr
    machine { gpuDisplayName }
  }
}
"""
variables = {
    "input": {
        "cloudType": "SECURE",
        "gpuCount": 1,
        "volumeInGb": int(volume_gb),
        "containerDiskInGb": int(disk_gb),
        "minVcpuCount": 8,
        "minMemoryInGb": 32,
        "gpuTypeId": gpu_type,
        "name": name,
        "imageName": image,
        "dockerArgs": f"bash -lc {json.dumps(cmd)}",
        "ports": "22/tcp,8888/http",
        "volumeMountPath": "/workspace",
        "env": [
            {"key": "HF_HOME", "value": "/workspace/hf_cache"},
            {"key": "PYTHONUNBUFFERED", "value": "1"},
        ],
    }
}
print(json.dumps({"query": query, "variables": variables}))
PY
)

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "$PAYLOAD" | python3 -m json.tool
  exit 0
fi

echo "Launching RunPod pod '${POD_NAME}' (${GPU_TYPE})..."
RESP=$(curl -sS -X POST "https://api.runpod.io/graphql" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${RUNPOD_API_KEY}" \
  -d "$PAYLOAD")

echo "$RESP" | python3 -m json.tool
echo ""
echo "Once RUNNING, copy scripts & pull the trained LoRA with scp/runpodctl:"
echo "  scp -r tools/training/accent-lora root@<POD_IP>:/workspace/crisp/accent-lora"
echo "  scp root@<POD_IP>:/workspace/output/accent_${PRESET}_r${RANK}.safetensors audio/live-accent/references/"
echo "  ./audio/live-accent/crisp-accent --preset ${PRESET} --lora audio/live-accent/references/accent_${PRESET}_r${RANK}.safetensors --live"
