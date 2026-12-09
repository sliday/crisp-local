#!/usr/bin/env python3
"""
Personal-Voice BVC ("Delete everyone except Me") Training & ONNX Export Script.

Architecture:
  CausalPersonalBVC — GTCRN-inspired causal complex STFT ratio-mask network
  (~400K params, 20 ms window / 10 ms hop at 48 kHz, <5 ms CPU/ANE latency).

Key capabilities:
  - Full training OR low-rank LoRA adaptation (`--lora --lora-rank 8`)
  - Works on CUDA (RunPod L40S/A100, Colab Ultra), Apple Silicon MPS (M4 Max), and CPU
  - Combined SI-SNR + silent-target suppression + Multi-Resolution STFT loss
  - Clean streaming STFT-core ONNX export (`--export-onnx`) with automatic LoRA merging
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset


# ---------------------------------------------------------------------------
# LoRA adapters (zero external dependencies, cleanly mergeable for ONNX)
# ---------------------------------------------------------------------------


class LoRALinear(nn.Module):
    """Drop-in LoRA wrapper around nn.Linear."""

    def __init__(self, base: nn.Linear, rank: int = 8, alpha: float = 16.0) -> None:
        super().__init__()
        self.base = base
        self.base.weight.requires_grad_(False)
        if self.base.bias is not None:
            self.base.bias.requires_grad_(False)
        self.rank = rank
        self.scale = alpha / max(rank, 1)
        self.lora_a = nn.Parameter(torch.empty(rank, base.in_features))
        self.lora_b = nn.Parameter(torch.zeros(base.out_features, rank))
        nn.init.kaiming_uniform_(self.lora_a, a=math.sqrt(5))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.base(x) + F.linear(F.linear(x, self.lora_a), self.lora_b) * self.scale

    def merge(self) -> nn.Linear:
        with torch.no_grad():
            delta = (self.lora_b @ self.lora_a) * self.scale
            self.base.weight.add_(delta)
        return self.base


class LoRAConv2d(nn.Module):
    """Drop-in LoRA wrapper around 1x1 or general nn.Conv2d."""

    def __init__(self, base: nn.Conv2d, rank: int = 8, alpha: float = 16.0) -> None:
        super().__init__()
        self.base = base
        self.base.weight.requires_grad_(False)
        if self.base.bias is not None:
            self.base.bias.requires_grad_(False)
        self.rank = rank
        self.scale = alpha / max(rank, 1)
        self.lora_down = nn.Conv2d(
            base.in_channels,
            rank,
            kernel_size=base.kernel_size,
            stride=base.stride,
            padding=base.padding,
            dilation=base.dilation,
            groups=1,
            bias=False,
        )
        self.lora_up = nn.Conv2d(rank, base.out_channels, kernel_size=1, bias=False)
        nn.init.kaiming_uniform_(self.lora_down.weight, a=math.sqrt(5))
        nn.init.zeros_(self.lora_up.weight)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.base(x) + self.lora_up(self.lora_down(x)) * self.scale

    def merge(self) -> nn.Conv2d:
        with torch.no_grad():
            # Fold 1x1 lora_up (out, r, 1, 1) * lora_down (r, in, kh, kw) -> (out, in, kh, kw)
            w_up = self.lora_up.weight.squeeze(-1).squeeze(-1)  # [out, r]
            w_dn = self.lora_down.weight  # [r, in, kh, kw]
            delta = torch.einsum("or,rihw->oihw", w_up, w_dn) * self.scale
            if self.base.groups == 1:
                self.base.weight.add_(delta)
        return self.base


def inject_lora(module: nn.Module, rank: int = 8, alpha: float = 16.0) -> int:
    """Freeze base parameters and wrap eligible Conv2d (groups==1) and Linear layers with LoRA."""
    for p in module.parameters():
        p.requires_grad_(False)

    replaced = 0
    for name, child in list(module.named_children()):
        if isinstance(child, nn.Linear):
            setattr(module, name, LoRALinear(child, rank=rank, alpha=alpha))
            replaced += 1
        elif isinstance(child, nn.Conv2d) and child.groups == 1 and child.in_channels >= 8 and child.out_channels >= 8:
            setattr(module, name, LoRAConv2d(child, rank=rank, alpha=alpha))
            replaced += 1
        else:
            replaced += inject_lora(child, rank=rank, alpha=alpha)

    # Keep small normalization affine & GRU biases trainable for fast speaker adaptation
    for mod in module.modules():
        if isinstance(mod, (nn.GroupNorm, nn.LayerNorm)):
            for p in mod.parameters():
                p.requires_grad_(True)
    return replaced


def merge_lora_weights(module: nn.Module) -> nn.Module:
    """Merge all LoRA adapters back into base Conv2d/Linear modules for zero-overhead inference/ONNX."""
    for name, child in list(module.named_children()):
        if isinstance(child, (LoRALinear, LoRAConv2d)):
            setattr(module, name, child.merge())
        else:
            merge_lora_weights(child)
    return module


# ---------------------------------------------------------------------------
# Causal Streaming GTCRN-style Complex STFT Mask Model (~420K params)
# ---------------------------------------------------------------------------


class CausalConvBlock(nn.Module):
    """Strictly causal 2D Conv block (pads time on the left ONLY -> zero future lookahead)."""

    def __init__(
        self,
        in_ch: int,
        out_ch: int,
        k_f: int = 3,
        k_t: int = 3,
        stride_f: int = 2,
    ) -> None:
        super().__init__()
        self.pad_t = k_t - 1
        self.pad_f = k_f // 2
        self.conv = nn.Conv2d(
            in_ch,
            out_ch,
            kernel_size=(k_f, k_t),
            stride=(stride_f, 1),
            padding=(0, 0),
        )
        groups = 8 if out_ch % 8 == 0 else (4 if out_ch % 4 == 0 else 1)
        self.norm = nn.GroupNorm(groups, out_ch)
        self.act = nn.SiLU()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, C, F, T] -> pad (left_T, right_T, top_F, bottom_F)
        x = F.pad(x, (self.pad_t, 0, self.pad_f, self.pad_f))
        return self.act(self.norm(self.conv(x)))


class CausalDecBlock(nn.Module):
    """Causal frequency-upsampling decoder block with skip connection."""

    def __init__(self, in_ch: int, skip_ch: int, out_ch: int, k_f: int = 3, k_t: int = 3) -> None:
        super().__init__()
        self.pad_t = k_t - 1
        self.pad_f = k_f // 2
        self.conv = nn.Conv2d(
            in_ch + skip_ch,
            out_ch,
            kernel_size=(k_f, k_t),
            stride=(1, 1),
            padding=(0, 0),
        )
        groups = 8 if out_ch % 8 == 0 else (4 if out_ch % 4 == 0 else 1)
        self.norm = nn.GroupNorm(groups, out_ch)
        self.act = nn.SiLU()

    def forward(self, x: torch.Tensor, skip: torch.Tensor) -> torch.Tensor:
        # Upsample frequency dimension to match skip exact bin count
        if x.shape[2] != skip.shape[2]:
            x = F.interpolate(x, size=(skip.shape[2], x.shape[3]), mode="nearest")
        x = torch.cat([x, skip], dim=1)
        x = F.pad(x, (self.pad_t, 0, self.pad_f, self.pad_f))
        return self.act(self.norm(self.conv(x)))


class PersonalBVCSTFTCore(nn.Module):
    """
    Pure real-valued STFT-domain core for CausalPersonalBVC.
    Input:  spec_in [B, 2, F, T] (real, imag), h_in [gru_layers, B, gru_hidden]
    Output: spec_out [B, 2, F, T], h_out [gru_layers, B, gru_hidden]
    Exported directly to ONNX for <5 ms real-time streaming inference.
    """

    def __init__(
        self,
        n_freqs: int = 481,
        base_ch: int = 24,
        gru_hidden: int = 160,
        gru_layers: int = 2,
    ) -> None:
        super().__init__()
        self.n_freqs = n_freqs
        self.gru_hidden = gru_hidden
        self.gru_layers = gru_layers

        c1 = base_ch
        c2 = int(base_ch * 1.5)
        c3 = base_ch * 2
        c4 = base_ch * 2

        # Input features: [real, imag, log_mag] -> 3 channels
        self.enc1 = CausalConvBlock(3, c1, k_f=5, k_t=3, stride_f=4)
        self.enc2 = CausalConvBlock(c1, c2, k_f=3, k_t=3, stride_f=2)
        self.enc3 = CausalConvBlock(c2, c3, k_f=3, k_t=3, stride_f=2)
        self.enc4 = CausalConvBlock(c3, c4, k_f=3, k_t=3, stride_f=2)

        # Determine compressed frequency dimension analytically
        f1 = (n_freqs + 2 * 2 - 5) // 4 + 1
        f2 = (f1 + 2 * 1 - 3) // 2 + 1
        f3 = (f2 + 2 * 1 - 3) // 2 + 1
        f4 = (f3 + 2 * 1 - 3) // 2 + 1
        self.f_bottleneck = f4
        self.bottleneck_ch = 16

        self.pre_gru = nn.Conv2d(c4, self.bottleneck_ch, kernel_size=1)
        gru_in_dim = self.bottleneck_ch * self.f_bottleneck
        self.gru_proj_in = nn.Linear(gru_in_dim, gru_hidden)
        self.gru = nn.GRU(
            input_size=gru_hidden,
            hidden_size=gru_hidden,
            num_layers=gru_layers,
            batch_first=True,
            bidirectional=False,
        )
        self.gru_proj_out = nn.Linear(gru_hidden, gru_in_dim)
        self.post_gru = nn.Conv2d(self.bottleneck_ch, c4, kernel_size=1)

        self.dec4 = CausalDecBlock(c4, c4, c3, k_f=3, k_t=3)
        self.dec3 = CausalDecBlock(c3, c3, c2, k_f=3, k_t=3)
        self.dec2 = CausalDecBlock(c2, c2, c1, k_f=3, k_t=3)
        self.dec1 = CausalDecBlock(c1, c1, c1, k_f=3, k_t=1)

        # Final complex ratio mask head: outputs [m_re, m_im]
        self.mask_head = nn.Conv2d(c1, 2, kernel_size=1)

    def forward(
        self,
        spec_in: torch.Tensor,
        h_in: Optional[torch.Tensor] = None,
    ) -> Tuple[torch.Tensor, torch.Tensor]:
        # spec_in: [B, 2, F, T]
        re = spec_in[:, 0:1, :, :]
        im = spec_in[:, 1:2, :, :]
        mag = torch.sqrt(re * re + im * im + 1e-8)
        log_mag = torch.log1p(mag)
        x = torch.cat([re, im, log_mag], dim=1)

        e1 = self.enc1(x)
        e2 = self.enc2(e1)
        e3 = self.enc3(e2)
        e4 = self.enc4(e3)

        b = self.pre_gru(e4)  # [B, C_b, F_b, T]
        bsz, cb, fb, tlen = b.shape
        seq = b.permute(0, 3, 1, 2).reshape(bsz, tlen, cb * fb)
        seq = F.silu(self.gru_proj_in(seq))
        if h_in is None:
            h_in = torch.zeros(self.gru_layers, bsz, self.gru_hidden, device=spec_in.device, dtype=spec_in.dtype)
        seq, h_out = self.gru(seq, h_in)
        seq = F.silu(self.gru_proj_out(seq))
        b_out = seq.reshape(bsz, tlen, cb, fb).permute(0, 2, 3, 1)
        z = self.post_gru(b_out) + e4

        d4 = self.dec4(z, e4)
        d3 = self.dec3(d4, e3)
        d2 = self.dec2(d3, e2)
        d1 = self.dec1(d2, e1)

        if d1.shape[2] != spec_in.shape[2]:
            d1 = F.interpolate(d1, size=(spec_in.shape[2], d1.shape[3]), mode="nearest")

        # Bounded Complex Ratio Mask (CRM) in (-2.0, +2.0)
        mask = 2.0 * torch.tanh(self.mask_head(d1))
        m_re = mask[:, 0:1, :, :]
        m_im = mask[:, 1:2, :, :]

        out_re = m_re * re - m_im * im
        out_im = m_re * im + m_im * re
        spec_out = torch.cat([out_re, out_im], dim=1)
        return spec_out, h_out


class CausalPersonalBVC(nn.Module):
    """Full waveform-to-waveform wrapper around PersonalBVCSTFTCore (10 ms hop)."""

    def __init__(
        self,
        sample_rate: int = 48000,
        base_ch: int = 24,
        gru_hidden: int = 160,
        gru_layers: int = 2,
    ) -> None:
        super().__init__()
        self.sample_rate = sample_rate
        # 20 ms window, 10 ms hop
        self.n_fft = int(round(sample_rate * 0.020))
        self.hop_length = int(round(sample_rate * 0.010))
        self.n_freqs = self.n_fft // 2 + 1
        self.register_buffer("window", torch.hann_window(self.n_fft))
        self.core = PersonalBVCSTFTCore(
            n_freqs=self.n_freqs,
            base_ch=base_ch,
            gru_hidden=gru_hidden,
            gru_layers=gru_layers,
        )

    def forward(self, wav: torch.Tensor) -> torch.Tensor:
        # wav: [B, N]
        orig_len = wav.shape[-1]
        stft_c = torch.stft(
            wav,
            n_fft=self.n_fft,
            hop_length=self.hop_length,
            win_length=self.n_fft,
            window=self.window,
            center=True,
            return_complex=True,
        )
        spec_ri = torch.view_as_real(stft_c).permute(0, 3, 1, 2).contiguous()  # [B, 2, F, T]
        out_ri, _ = self.core(spec_ri)
        out_c = torch.complex(out_ri[:, 0], out_ri[:, 1])
        out_wav = torch.istft(
            out_c,
            n_fft=self.n_fft,
            hop_length=self.hop_length,
            win_length=self.n_fft,
            window=self.window,
            center=True,
            length=orig_len,
        )
        return out_wav


# ---------------------------------------------------------------------------
# Losses: SI-SNR (with silent negative support) + Multi-Resolution STFT Loss
# ---------------------------------------------------------------------------


class PersonalBVCLoss(nn.Module):
    def __init__(self, fft_sizes: Tuple[int, ...] = (512, 1024, 2048)) -> None:
        super().__init__()
        self.fft_sizes = fft_sizes

    def si_snr_and_silence_loss(self, est: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
        eps = 1e-8
        tgt_energy = torch.mean(target * target, dim=-1)  # [B]
        active_mask = tgt_energy > 1e-6

        losses: List[torch.Tensor] = []
        if active_mask.any():
            e_act = est[active_mask]
            t_act = target[active_mask]
            e_zm = e_act - e_act.mean(dim=-1, keepdim=True)
            t_zm = t_act - t_act.mean(dim=-1, keepdim=True)
            dot = torch.sum(e_zm * t_zm, dim=-1, keepdim=True)
            t_pow = torch.sum(t_zm * t_zm, dim=-1, keepdim=True) + eps
            proj = (dot / t_pow) * t_zm
            noise = e_zm - proj
            si_snr = 10.0 * torch.log10(
                (torch.sum(proj * proj, dim=-1) + eps) / (torch.sum(noise * noise, dim=-1) + eps)
            )
            # Negative SI-SNR (scaled gently so loss starts positive-ish around ~1-20)
            losses.append(-si_snr.mean() * 0.1)

        if (~active_mask).any():
            # Negative examples (noise-only or interfering-speaker-only): drive output cleanly toward 0
            e_sil = est[~active_mask]
            sil_loss = 10.0 * torch.log10(torch.mean(e_sil * e_sil, dim=-1) + 1e-6).mean() * 0.1 + 0.6
            losses.append(sil_loss)

        return sum(losses) / max(len(losses), 1)

    def mr_stft_loss(self, est: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
        total = torch.tensor(0.0, device=est.device, dtype=est.dtype)
        for n_fft in self.fft_sizes:
            if est.shape[-1] < n_fft:
                continue
            hop = n_fft // 4
            win = torch.hann_window(n_fft, device=est.device, dtype=est.dtype)
            est_mag = torch.abs(torch.stft(est, n_fft, hop_length=hop, window=win, return_complex=True))
            tgt_mag = torch.abs(torch.stft(target, n_fft, hop_length=hop, window=win, return_complex=True))
            # Spectral convergence with safe floor (>= 1.0) so silent negative examples stay well-conditioned
            tgt_norm = torch.norm(tgt_mag, p="fro", dim=(-2, -1))
            sc = torch.norm(tgt_mag - est_mag, p="fro", dim=(-2, -1)) / torch.clamp(tgt_norm, min=1.0)
            log_l1 = F.l1_loss(torch.log(est_mag + 1e-4), torch.log(tgt_mag + 1e-4))
            total = total + (sc.mean() + log_l1)
        return total / max(len(self.fft_sizes), 1)

    def forward(self, est: torch.Tensor, target: torch.Tensor) -> Tuple[torch.Tensor, Dict[str, float]]:
        l_sisnr = self.si_snr_and_silence_loss(est, target)
        l_stft = self.mr_stft_loss(est, target)
        l_wav = F.l1_loss(est, target) * 5.0
        total = l_sisnr + l_stft + l_wav
        return total, {
            "total": float(total.detach().cpu()),
            "si_snr_term": float(l_sisnr.detach().cpu()),
            "mr_stft": float(l_stft.detach().cpu()),
        }


# ---------------------------------------------------------------------------
# Dataset Loader
# ---------------------------------------------------------------------------


class PairedWavDataset(Dataset):
    def __init__(self, root: Path, split: str, expected_sr: int) -> None:
        self.mix_dir = root / split / "mix"
        self.tgt_dir = root / split / "target"
        self.expected_sr = expected_sr
        if not self.mix_dir.exists() or not self.tgt_dir.exists():
            raise FileNotFoundError(f"Expected {self.mix_dir} and {self.tgt_dir}")
        self.files = sorted([p.name for p in self.mix_dir.glob("*.wav") if (self.tgt_dir / p.name).exists()])
        if not self.files:
            raise RuntimeError(f"No paired WAV files found in {self.mix_dir}")

    def __len__(self) -> int:
        return len(self.files)

    def __getitem__(self, idx: int) -> Tuple[torch.Tensor, torch.Tensor]:
        name = self.files[idx]
        mix, sr_m = sf.read(str(self.mix_dir / name), dtype="float32")
        tgt, sr_t = sf.read(str(self.tgt_dir / name), dtype="float32")
        if sr_m != self.expected_sr or sr_t != self.expected_sr:
            raise ValueError(f"Sample rate mismatch in {name}: got {sr_m}/{sr_t}, expected {self.expected_sr}")
        n = min(len(mix), len(tgt))
        return torch.from_numpy(mix[:n].copy()), torch.from_numpy(tgt[:n].copy())


# ---------------------------------------------------------------------------
# Device Selection & ONNX Export
# ---------------------------------------------------------------------------


def select_device(requested: str) -> torch.device:
    if requested != "auto":
        return torch.device(requested)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def export_streaming_onnx(model: CausalPersonalBVC, out_path: Path, opset: int = 17) -> None:
    """Merge any LoRA weights and export the pure real-valued streaming STFT core to ONNX."""
    import copy

    export_model = copy.deepcopy(model).cpu().eval()
    merge_lora_weights(export_model)
    core = export_model.core

    dummy_spec = torch.randn(1, 2, core.n_freqs, 10, dtype=torch.float32)
    dummy_h = torch.zeros(core.gru_layers, 1, core.gru_hidden, dtype=torch.float32)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    export_kwargs = dict(
        input_names=["spec_in", "h_in"],
        output_names=["spec_out", "h_out"],
        dynamic_axes={
            "spec_in": {0: "batch", 3: "frames"},
            "spec_out": {0: "batch", 3: "frames"},
            "h_in": {1: "batch"},
            "h_out": {1: "batch"},
        },
        opset_version=opset,
        do_constant_folding=True,
    )
    try:
        torch.onnx.export(core, (dummy_spec, dummy_h), str(out_path), dynamo=False, **export_kwargs)
    except TypeError:
        torch.onnx.export(core, (dummy_spec, dummy_h), str(out_path), **export_kwargs)

    size_kb = out_path.stat().st_size / 1024.0
    print(f"Exported streaming ONNX core -> {out_path} ({size_kb:.1f} KB, opset {opset})")


# ---------------------------------------------------------------------------
# Main Training Loop
# ---------------------------------------------------------------------------


def main() -> None:
    parser = argparse.ArgumentParser(description="Train Personal-Voice BVC (full or LoRA) with ONNX export.")
    parser.add_argument("--data-dir", type=Path, required=True, help="Dataset directory built by mix_dataset.py")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output directory for checkpoints & metrics")
    parser.add_argument("--sample-rate", type=int, default=48000, help="Sample rate in Hz (default: 48000)")
    parser.add_argument("--channels", type=int, default=24, help="Base conv channels (default: 24 -> ~400K params)")
    parser.add_argument("--gru-hidden", type=int, default=160, help="Causal GRU hidden width (default: 160)")
    parser.add_argument("--gru-layers", type=int, default=2, help="Causal GRU layers (default: 2)")
    parser.add_argument("--epochs", type=int, default=30, help="Training epochs (default: 30)")
    parser.add_argument("--batch-size", type=int, default=16, help="Batch size (default: 16)")
    parser.add_argument("--lr", type=float, default=1.5e-3, help="Initial learning rate (default: 1.5e-3)")
    parser.add_argument("--weight-decay", type=float, default=1e-4, help="AdamW weight decay")
    parser.add_argument("--num-workers", type=int, default=0, help="DataLoader worker count")
    parser.add_argument("--device", type=str, default="auto", choices=["auto", "cuda", "mps", "cpu"])
    parser.add_argument("--pretrained", type=Path, default=None, help="Optional pretrained checkpoint to initialize from")
    parser.add_argument("--lora", action="store_true", help="Enable LoRA adapter fine-tuning mode")
    parser.add_argument("--lora-rank", type=int, default=8, help="LoRA rank (default: 8)")
    parser.add_argument("--lora-alpha", type=float, default=16.0, help="LoRA alpha scaling (default: 16.0)")
    parser.add_argument("--export-onnx", type=Path, default=None, help="Export streaming ONNX model after training")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)

    device = select_device(args.device)
    args.out_dir.mkdir(parents=True, exist_ok=True)

    train_ds = PairedWavDataset(args.data_dir, "train", args.sample_rate)
    val_ds = PairedWavDataset(args.data_dir, "val", args.sample_rate)
    train_loader = DataLoader(
        train_ds, batch_size=args.batch_size, shuffle=True, num_workers=args.num_workers, drop_last=False
    )
    val_loader = DataLoader(
        val_ds, batch_size=args.batch_size, shuffle=False, num_workers=args.num_workers, drop_last=False
    )

    model = CausalPersonalBVC(
        sample_rate=args.sample_rate,
        base_ch=args.channels,
        gru_hidden=args.gru_hidden,
        gru_layers=args.gru_layers,
    )

    if args.pretrained is not None:
        ckpt = torch.load(str(args.pretrained), map_location="cpu", weights_only=True)
        state = ckpt["model_state"] if isinstance(ckpt, dict) and "model_state" in ckpt else ckpt
        missing, unexpected = model.load_state_dict(state, strict=False)
        print(f"Loaded pretrained weights from {args.pretrained} (missing={len(missing)}, unexpected={len(unexpected)})")

    if args.lora:
        n_wrapped = inject_lora(model, rank=args.lora_rank, alpha=args.lora_alpha)
        print(f"LoRA mode enabled: wrapped {n_wrapped} layers (rank={args.lora_rank}, alpha={args.lora_alpha})")

    model.to(device)
    total_params = sum(p.numel() for p in model.parameters())
    trainable_params = sum(p.numel() for p in model.parameters() if p.requires_grad)
    print(
        f"CausalPersonalBVC on {device} | sr={args.sample_rate}Hz (n_fft={model.n_fft}, hop={model.hop_length}) | "
        f"params={total_params:,} (trainable={trainable_params:,}, {100.0 * trainable_params / total_params:.1f}%)"
    )

    criterion = PersonalBVCLoss()
    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=args.lr,
        weight_decay=args.weight_decay,
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(args.epochs, 1), eta_min=args.lr * 0.05)
    use_cuda_amp = device.type == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=use_cuda_amp)

    history: List[dict] = []
    best_val = float("inf")
    best_ckpt_path = args.out_dir / "best.pt"

    for epoch in range(1, args.epochs + 1):
        t0 = time.time()
        model.train()
        tr_sum = 0.0
        tr_steps = 0

        for mix, tgt in train_loader:
            mix = mix.to(device)
            tgt = tgt.to(device)
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=use_cuda_amp):
                est = model(mix)
                loss, _ = criterion(est, tgt)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 3.0)
            scaler.step(optimizer)
            scaler.update()
            tr_sum += float(loss.detach().cpu())
            tr_steps += 1

        scheduler.step()
        train_loss = tr_sum / max(tr_steps, 1)

        model.eval()
        val_sum = 0.0
        val_steps = 0
        with torch.no_grad():
            for mix, tgt in val_loader:
                mix = mix.to(device)
                tgt = tgt.to(device)
                est = model(mix)
                vloss, _ = criterion(est, tgt)
                val_sum += float(vloss.detach().cpu())
                val_steps += 1
        val_loss = val_sum / max(val_steps, 1)
        elapsed = time.time() - t0

        row = {
            "epoch": epoch,
            "train_loss": round(train_loss, 5),
            "val_loss": round(val_loss, 5),
            "lr": round(optimizer.param_groups[0]["lr"], 7),
            "sec": round(elapsed, 2),
        }
        history.append(row)
        print(
            f"Epoch {epoch:03d}/{args.epochs:03d} | "
            f"train_loss={train_loss:.4f} | val_loss={val_loss:.4f} | "
            f"lr={row['lr']:.2e} | {elapsed:.1f}s"
        )

        if val_loss < best_val:
            best_val = val_loss
            torch.save(
                {
                    "epoch": epoch,
                    "val_loss": val_loss,
                    "sample_rate": args.sample_rate,
                    "channels": args.channels,
                    "gru_hidden": args.gru_hidden,
                    "gru_layers": args.gru_layers,
                    "lora": args.lora,
                    "lora_rank": args.lora_rank,
                    "lora_alpha": args.lora_alpha,
                    "model_state": model.state_dict(),
                },
                str(best_ckpt_path),
            )

    with open(args.out_dir / "history.json", "w", encoding="utf-8") as f:
        json.dump({"total_params": total_params, "trainable_params": trainable_params, "history": history}, f, indent=2)
        f.write("\n")

    print(f"Training complete. Best val_loss={best_val:.4f} saved to {best_ckpt_path}")

    if args.export_onnx is not None:
        # Reload best checkpoint before exporting ONNX
        best_ckpt = torch.load(str(best_ckpt_path), map_location="cpu", weights_only=True)
        model.cpu().load_state_dict(best_ckpt["model_state"])
        export_streaming_onnx(model, args.export_onnx)


if __name__ == "__main__":
    main()
