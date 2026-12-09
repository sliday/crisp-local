#!/usr/bin/env python3
"""
Lightweight, zero-dependency LoRA adapter library for Seed-VC DiT estimators.

Targets the exact transformer linear projections of Seed-VC v1 (fast/clarity)
and v2 (cfm_small) DiT models:
  - Attention: wqkv, wo
  - SwiGLU FFN: w1, w2, w3
  - Optional conditioning projections: cond_projection, cond_x_merge_linear, style_in

Supports both .pt and .safetensors serialization and lossless in-place weight
merging at inference startup (0.0 ms runtime latency overhead).
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F

FORMAT_VERSION = "crisp-seedvc-lora-v1"
DEFAULT_TARGET_MODULES: Tuple[str, ...] = ("wqkv", "wo", "w1", "w2", "w3")


class LoRALinear(nn.Module):
    """Drop-in Low-Rank Adaptation wrapper around an existing frozen nn.Linear."""

    def __init__(
        self,
        base_layer: nn.Linear,
        rank: int = 16,
        alpha: float = 32.0,
        dropout: float = 0.05,
    ) -> None:
        super().__init__()
        if not isinstance(base_layer, nn.Linear):
            raise TypeError(f"LoRALinear expects nn.Linear, got {type(base_layer).__name__}")
        if rank <= 0:
            raise ValueError(f"LoRA rank must be positive, got {rank}")

        self.base_layer = base_layer
        self.in_features = base_layer.in_features
        self.out_features = base_layer.out_features
        self.rank = int(rank)
        self.alpha = float(alpha)
        self.scaling = self.alpha / self.rank
        self.dropout = nn.Dropout(p=dropout) if dropout > 0.0 else nn.Identity()

        # Freeze base weights
        for p in self.base_layer.parameters():
            p.requires_grad = False

        device = base_layer.weight.device
        dtype = base_layer.weight.dtype
        # Train LoRA matrices in fp32 for MPS/AMP numerical stability
        param_dtype = torch.float32 if dtype in (torch.float16, torch.bfloat16) else dtype
        self.lora_A = nn.Parameter(torch.empty((self.rank, self.in_features), device=device, dtype=param_dtype))
        self.lora_B = nn.Parameter(torch.zeros((self.out_features, self.rank), device=device, dtype=param_dtype))
        nn.init.kaiming_uniform_(self.lora_A, a=math.sqrt(5))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        base_out = self.base_layer(x)
        x_drop = self.dropout(x)
        lora_a = self.lora_A.to(dtype=x_drop.dtype)
        lora_b = self.lora_B.to(dtype=x_drop.dtype)
        delta = F.linear(F.linear(x_drop, lora_a), lora_b) * self.scaling
        return base_out + delta.to(dtype=base_out.dtype)

    @torch.no_grad()
    def merged_linear(self, scale: float = 1.0) -> nn.Linear:
        """Return a plain nn.Linear with LoRA delta folded into weight (0 ms overhead)."""
        delta = (self.lora_B.float() @ self.lora_A.float()) * (self.scaling * scale)
        self.base_layer.weight.data.add_(delta.to(dtype=self.base_layer.weight.dtype, device=self.base_layer.weight.device))
        return self.base_layer


def _set_submodule(root: nn.Module, path: str, new_module: nn.Module) -> None:
    parts = path.split(".")
    parent = root
    for part in parts[:-1]:
        parent = getattr(parent, part)
    setattr(parent, parts[-1], new_module)


def _get_submodule(root: nn.Module, path: str) -> nn.Module:
    cur = root
    for part in path.split("."):
        cur = getattr(cur, part)
    return cur


def inject_lora(
    estimator: nn.Module,
    rank: int = 16,
    alpha: float = 32.0,
    dropout: float = 0.05,
    target_modules: Sequence[str] = DEFAULT_TARGET_MODULES,
    freeze_base: bool = True,
) -> Dict[str, object]:
    """
    Freeze base estimator weights and replace target nn.Linear modules with LoRALinear.
    Returns summary dict with injected module names and parameter counts.
    """
    target_set = set(target_modules)
    if freeze_base:
        for p in estimator.parameters():
            p.requires_grad = False

    matches: List[Tuple[str, nn.Linear]] = []
    for name, mod in estimator.named_modules():
        if isinstance(mod, nn.Linear):
            leaf = name.split(".")[-1]
            if leaf in target_set:
                matches.append((name, mod))

    if not matches:
        raise ValueError(f"No nn.Linear modules matched target_modules={sorted(target_set)}")

    injected_names: List[str] = []
    for name, linear in matches:
        wrapped = LoRALinear(linear, rank=rank, alpha=alpha, dropout=dropout)
        _set_submodule(estimator, name, wrapped)
        injected_names.append(name)

    total_params = sum(p.numel() for p in estimator.parameters())
    trainable_params = sum(p.numel() for p in estimator.parameters() if p.requires_grad)
    return {
        "injected_count": len(injected_names),
        "injected_modules": injected_names,
        "rank": int(rank),
        "alpha": float(alpha),
        "target_modules": list(target_modules),
        "total_params": int(total_params),
        "trainable_params": int(trainable_params),
        "trainable_pct": round(100.0 * trainable_params / max(1, total_params), 3),
    }


def lora_parameters(estimator: nn.Module) -> List[nn.Parameter]:
    return [p for p in estimator.parameters() if p.requires_grad]


def extract_lora_state(estimator: nn.Module, save_dtype: torch.dtype = torch.float16) -> Tuple[Dict[str, Dict[str, torch.Tensor]], int, float, List[str]]:
    weights: Dict[str, Dict[str, torch.Tensor]] = {}
    rank = 0
    alpha = 0.0
    leafs: List[str] = []
    for name, mod in estimator.named_modules():
        if isinstance(mod, LoRALinear):
            rank = mod.rank
            alpha = mod.alpha
            leaf = name.split(".")[-1]
            if leaf not in leafs:
                leafs.append(leaf)
            weights[name] = {
                "lora_A": mod.lora_A.detach().cpu().to(save_dtype),
                "lora_B": mod.lora_B.detach().cpu().to(save_dtype),
            }
    if not weights:
        raise ValueError("No LoRALinear layers found in estimator")
    return weights, rank, alpha, leafs


def save_lora_checkpoint(
    estimator: nn.Module,
    output_path: str | Path,
    *,
    preset: str = "fast",
    base_ckpt: str = "",
    metadata: Optional[Dict[str, object]] = None,
    save_dtype: torch.dtype = torch.float16,
) -> Path:
    """Save LoRA adapter weights as .pt or .safetensors."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    weights, rank, alpha, leafs = extract_lora_state(estimator, save_dtype=save_dtype)
    meta = dict(metadata or {})

    if out.suffix.lower() == ".safetensors":
        from safetensors.torch import save_file

        flat_tensors: Dict[str, torch.Tensor] = {}
        for mod_name, pair in weights.items():
            flat_tensors[f"{mod_name}.lora_A"] = pair["lora_A"].contiguous()
            flat_tensors[f"{mod_name}.lora_B"] = pair["lora_B"].contiguous()
        st_meta = {
            "format": FORMAT_VERSION,
            "preset": preset,
            "base_ckpt": base_ckpt,
            "rank": str(rank),
            "alpha": str(alpha),
            "target_modules": json.dumps(leafs),
            "metadata": json.dumps(meta),
        }
        save_file(flat_tensors, str(out), metadata=st_meta)
    else:
        payload = {
            "format": FORMAT_VERSION,
            "preset": preset,
            "base_ckpt": base_ckpt,
            "rank": rank,
            "alpha": alpha,
            "target_modules": leafs,
            "weights": weights,
            "metadata": meta,
        }
        torch.save(payload, str(out))
    return out


def load_lora_payload(lora_path: str | Path) -> Dict[str, object]:
    """Load a LoRA checkpoint saved in either .pt or .safetensors format."""
    path = Path(lora_path)
    if not path.is_file():
        raise FileNotFoundError(f"LoRA checkpoint not found: {path}")

    if path.suffix.lower() == ".safetensors":
        from safetensors import safe_open

        weights: Dict[str, Dict[str, torch.Tensor]] = {}
        with safe_open(str(path), framework="pt", device="cpu") as f:
            st_meta = f.metadata() or {}
            for key in f.keys():
                if key.endswith(".lora_A"):
                    mod_name = key[: -len(".lora_A")]
                    weights.setdefault(mod_name, {})["lora_A"] = f.get_tensor(key)
                elif key.endswith(".lora_B"):
                    mod_name = key[: -len(".lora_B")]
                    weights.setdefault(mod_name, {})["lora_B"] = f.get_tensor(key)
        return {
            "format": st_meta.get("format", FORMAT_VERSION),
            "preset": st_meta.get("preset", ""),
            "base_ckpt": st_meta.get("base_ckpt", ""),
            "rank": int(st_meta.get("rank", 16)),
            "alpha": float(st_meta.get("alpha", 32.0)),
            "target_modules": json.loads(st_meta.get("target_modules", "[]")),
            "weights": weights,
            "metadata": json.loads(st_meta.get("metadata", "{}")),
        }

    payload = torch.load(str(path), map_location="cpu", weights_only=False)
    if not isinstance(payload, dict) or "weights" not in payload:
        raise ValueError(f"Unrecognized LoRA checkpoint format in {path}")
    return payload


@torch.no_grad()
def load_and_merge_lora(
    estimator: nn.Module,
    lora_path: str | Path,
    scale: float = 1.0,
) -> Dict[str, object]:
    """
    Merge saved LoRA weights directly into estimator's nn.Linear layers in-place.
    Produces 0.0 ms inference latency overhead.
    """
    payload = load_lora_payload(lora_path)
    rank = int(payload["rank"])
    alpha = float(payload["alpha"])
    scaling = (alpha / rank) * float(scale)
    weights: Dict[str, Dict[str, torch.Tensor]] = payload["weights"]

    merged = 0
    for mod_name, pair in weights.items():
        mod = _get_submodule(estimator, mod_name)
        target_linear = mod.base_layer if isinstance(mod, LoRALinear) else mod
        if not isinstance(target_linear, nn.Linear):
            raise TypeError(f"Expected nn.Linear at {mod_name}, got {type(target_linear).__name__}")
        lora_a = pair["lora_A"].float()
        lora_b = pair["lora_B"].float()
        delta = (lora_b @ lora_a) * scaling
        if tuple(delta.shape) != tuple(target_linear.weight.shape):
            raise ValueError(
                f"LoRA shape mismatch at {mod_name}: delta={tuple(delta.shape)} vs weight={tuple(target_linear.weight.shape)}. "
                f"Adapter preset={payload.get('preset')!r} may not match current model."
            )
        target_linear.weight.data.add_(delta.to(device=target_linear.weight.device, dtype=target_linear.weight.dtype))
        merged += 1

    return {
        "loraPath": str(lora_path),
        "loraPreset": payload.get("preset", ""),
        "rank": rank,
        "alpha": alpha,
        "scale": float(scale),
        "mergedLayers": merged,
    }
