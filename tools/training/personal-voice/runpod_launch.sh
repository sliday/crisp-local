#!/usr/bin/env bash
# Launch a RunPod GPU pod for fast Personal-Voice BVC training.
# Reads RUNPOD_API_KEY from the environment — NEVER hardcodes secrets.

set -euo pipefail

GPU_TYPE="NVIDIA L40S"
POD_NAME="crisp-personal-bvc"
IMAGE="runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04"
VOLUME_GB=40
CONTAINER_DISK_GB=30
CLOUD_TYPE="SECURE"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: RUNPOD_API_KEY=<key> ./runpod_launch.sh [options]

Provision a RunPod GPU pod pre-loaded with PyTorch + CUDA for training
Crisp Local's Personal-Voice BVC model (~$0.25 per 15-min run on L40S).

Options:
  --gpu <type>          RunPod GPU type ID (default: "NVIDIA L40S"; e.g. "NVIDIA A100 80GB PCIe")
  --name <name>         Pod display name (default: crisp-personal-bvc)
  --image <docker-img>  Container image (default: runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04)
  --volume-gb <int>     Persistent /workspace volume GB (default: 40)
  --disk-gb <int>       Container disk GB (default: 30)
  --cloud <type>        SECURE or COMMUNITY (default: SECURE)
  --dry-run             Print GraphQL payload without calling RunPod API
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --gpu) GPU_TYPE="$2"; shift 2 ;;
    --name) POD_NAME="$2"; shift 2 ;;
    --image) IMAGE="$2"; shift 2 ;;
    --volume-gb) VOLUME_GB="$2"; shift 2 ;;
    --disk-gb) CONTAINER_DISK_GB="$2"; shift 2 ;;
    --cloud) CLOUD_TYPE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

PAYLOAD=$(python3 - "$POD_NAME" "$IMAGE" "$GPU_TYPE" "$VOLUME_GB" "$CONTAINER_DISK_GB" "$CLOUD_TYPE" <<'PY'
import json, sys

name, image, gpu, vol_gb, disk_gb, cloud = sys.argv[1:]
query = """
mutation podFindAndDeployOnDemand($input: PodFindAndDeployOnDemandInput!) {
  podFindAndDeployOnDemand(input: $input) {
    id
    name
    desiredStatus
    imageName
    machineId
    costPerHr
  }
}
"""
variables = {
    "input": {
        "cloudType": cloud,
        "gpuCount": 1,
        "volumeInGb": int(vol_gb),
        "containerDiskInGb": int(disk_gb),
        "minVcpuCount": 4,
        "minMemoryInGb": 24,
        "gpuTypeId": gpu,
        "name": name,
        "imageName": image,
        "ports": "22/tcp,8888/http",
        "volumeMountPath": "/workspace",
        "startSsh": True,
    }
}
print(json.dumps({"query": query, "variables": variables}))
PY
)

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "DRY RUN — would POST to https://api.runpod.io/graphql:"
  echo "$PAYLOAD" | python3 -m json.tool
  exit 0
fi

if [[ -z "${RUNPOD_API_KEY:-}" ]]; then
  echo "ERROR: RUNPOD_API_KEY environment variable is not set." >&2
  echo "Export it first: export RUNPOD_API_KEY=\"rpa_...\"" >&2
  exit 1
fi

echo "Launching RunPod pod '$POD_NAME' ($GPU_TYPE, $CLOUD_TYPE cloud)..."
RESPONSE=$(curl -fsSL -X POST "https://api.runpod.io/graphql" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${RUNPOD_API_KEY}" \
  -d "$PAYLOAD")

python3 - "$RESPONSE" <<'PY'
import json, sys
data = json.loads(sys.argv[1])
if "errors" in data:
    print("RunPod API error:", json.dumps(data["errors"], indent=2), file=sys.stderr)
    sys.exit(1)
pod = data.get("data", {}).get("podFindAndDeployOnDemand") or {}
print("\nPod provisioned:")
print(f"  ID:          {pod.get('id')}")
print(f"  Name:        {pod.get('name')}")
print(f"  Status:      {pod.get('desiredStatus')}")
print(f"  Cost/hr:     ${pod.get('costPerHr')}")
print("\nNext steps once SSH is ready in the RunPod console:")
print("  1. Upload training kit + voice recording + noise-pack:")
print("       rsync -avz tools/training/personal-voice/ tools/test-harness/noise-pack/ <pod>:/workspace/crisp-bvc/")
print("  2. Install lightweight deps on pod:")
print("       pip install -q soundfile scipy onnx onnxscript")
print("  3. Build dataset & train:")
print("       python3 mix_dataset.py --target-wav my_voice_48k.wav --noise-dir noise-pack --out-dir /workspace/ds --num-train 2400 --num-val 300")
print("       python3 train_personal_bvc.py --data-dir /workspace/ds --out-dir /workspace/runs/personal-v1 --epochs 40 --batch-size 32 --export-onnx /workspace/runs/personal-v1/personal_bvc.onnx")
print("  4. Download ONNX + checkpoint & terminate pod to stop billing!")
PY
