#!/usr/bin/env python3
"""
Fine-tune a lightweight LoRA adapter on Seed-VC's DiT (fast, clarity, or v2-accent)
for English accent neutralization (L2-ARCTIC / VCTK / custom neutral English datasets).

Runs on:
  - RunPod / Cloud NVIDIA GPUs (A100 / L40S / RTX 4090) with bf16/fp16 CUDA
  - Google Colab Pro / Ultra (A100 / L4 / T4)
  - Local Apple Silicon (M4 Max MPS) or CPU

Outputs a compact ~2-8 MB `.pt` or `.safetensors` LoRA adapter that `audio/live-accent/crisp-accent`
loads via `--lora <path>` and merges directly into DiT Linear weights at startup (0.0 ms runtime overhead).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys
import time
import types
import warnings
from pathlib import Path
from typing import Dict, List, Optional, Tuple

os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("TQDM_DISABLE", "1")
if sys.platform == "darwin":
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

warnings.simplefilter("ignore")

THIS_DIR = Path(__file__).resolve().parent
REPO_ROOT = THIS_DIR.parents[2]
LIVE_ACCENT_ROOT = REPO_ROOT / "audio" / "live-accent"
DEFAULT_VENDOR = LIVE_ACCENT_ROOT / ".vendor" / "seed-vc"
DEFAULT_HF_CACHE = LIVE_ACCENT_ROOT / ".cache" / "hf"

if DEFAULT_HF_CACHE.is_dir():
    os.environ.setdefault("HF_HOME", str(DEFAULT_HF_CACHE))

sys.path.insert(0, str(THIS_DIR))
from lora_dit import DEFAULT_TARGET_MODULES, inject_lora, lora_parameters, save_lora_checkpoint

import librosa
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import torchaudio
import yaml
from torch.utils.data import DataLoader, Dataset


PRESET_SPECS = {
    "fast": {
        "arch": "v1",
        "repo": "Plachta/Seed-VC",
        "ckpt": "DiT_uvit_tat_xlsr_ema.pth",
        "cfg": "config_dit_mel_seed_uvit_xlsr_tiny.yml",
    },
    "clarity": {
        "arch": "v1",
        "repo": "Plachta/Seed-VC",
        "ckpt": "DiT_seed_v2_uvit_whisper_small_wavenet_bigvgan_pruned.pth",
        "cfg": "config_dit_mel_seed_uvit_whisper_small_wavenet.yml",
    },
    "v2-accent": {
        "arch": "v2",
        "cfg_rel": "configs/v2/vc_wrapper.yaml",
        "ckpt": "v2/cfm_small.pth",
    },
}


def pick_device(requested: str) -> torch.device:
    if requested != "auto":
        return torch.device(requested)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def sync_device(dev: torch.device) -> None:
    if dev.type == "mps":
        torch.mps.synchronize()
    elif dev.type == "cuda":
        torch.cuda.synchronize()


def resolve_vendor(vendor_arg: Optional[str]) -> Path:
    candidates = [
        Path(vendor_arg).resolve() if vendor_arg else None,
        DEFAULT_VENDOR,
        Path.cwd() / "seed-vc",
    ]
    for cand in candidates:
        if cand is not None and (cand / "modules").is_dir():
            return cand
    raise FileNotFoundError(
        f"Seed-VC repository not found. Pass --seed-vc-dir /path/to/seed-vc (checked {DEFAULT_VENDOR})."
    )


def ensure_pydub_stub() -> None:
    if "pydub" not in sys.modules:
        try:
            import pydub  # noqa: F401
        except ImportError:
            stub = types.ModuleType("pydub")
            stub.AudioSegment = None
            sys.modules["pydub"] = stub


class AccentPairDataset(Dataset):
    """Loads paired (accented -> neutral) or target-conditioned neutral English utterances from JSONL."""

    def __init__(
        self,
        records: List[dict],
        sr: int = 22050,
        max_audio_sec: float = 8.0,
        max_prompt_sec: float = 3.0,
    ) -> None:
        self.records = records
        self.sr = sr
        self.max_samples = int(sr * max_audio_sec)
        self.max_prompt_samples = int(sr * max_prompt_sec)

    def __len__(self) -> int:
        return len(self.records)

    def _load_wav(self, path: str, max_len: int) -> Tuple[np.ndarray, np.ndarray]:
        wav, _ = librosa.load(path, sr=self.sr, mono=True)
        if len(wav) > max_len:
            wav = wav[:max_len]
        if len(wav) < int(0.4 * self.sr):
            wav = np.pad(wav, (0, int(0.4 * self.sr) - len(wav)))
        wav = wav.astype(np.float32, copy=False)
        wav16 = librosa.resample(wav, orig_sr=self.sr, target_sr=16000).astype(np.float32, copy=False)
        return wav, wav16

    def __getitem__(self, idx: int) -> dict:
        rec = self.records[idx]
        src_wav, src_16k = self._load_wav(rec["source_wav"], self.max_samples)
        tgt_wav, tgt_16k = self._load_wav(rec["target_wav"], self.max_samples)
        prompt_path = rec.get("prompt_wav") or rec["target_wav"]
        prompt_wav, prompt_16k = self._load_wav(prompt_path, self.max_prompt_samples)
        return {
            "id": rec.get("id", str(idx)),
            "paired": bool(rec.get("paired", rec["source_wav"] != rec["target_wav"])),
            "src_wav": src_wav,
            "src_16k": src_16k,
            "tgt_wav": tgt_wav,
            "tgt_16k": tgt_16k,
            "prompt_wav": prompt_wav,
            "prompt_16k": prompt_16k,
        }


def collate_single_or_batch(batch: List[dict]) -> List[dict]:
    # Process variable-length audio pairs cleanly per item inside batch to avoid padding artifacts
    # in content encoders, then stack/pad mels & conds inside the training step.
    return batch


def load_training_components(preset: str, vendor: Path, device: torch.device, offline: bool = False) -> dict:
    if offline:
        os.environ["HF_HUB_OFFLINE"] = "1"
    ensure_pydub_stub()
    sys.path.insert(0, str(vendor))
    prev_cwd = os.getcwd()
    os.chdir(vendor)
    try:
        spec = PRESET_SPECS[preset]
        if spec["arch"] == "v2":
            from hydra.utils import instantiate
            from omegaconf import DictConfig

            cfg = DictConfig(yaml.safe_load(open(vendor / spec["cfg_rel"], "r")))
            vc = instantiate(cfg)
            vc.load_checkpoints()
            vc.to(device)
            # Freeze all base components; only LoRA on cfm.estimator will be unfrozen
            for p in vc.parameters():
                p.requires_grad = False
            vc.eval()
            return {
                "arch": "v2",
                "preset": preset,
                "base_ckpt": spec["ckpt"],
                "vc": vc,
                "cfm": vc.cfm,
                "estimator": vc.cfm.estimator,
                "sr": int(vc.sr),
                "hop": int(vc.hop_size),
                "device": device,
            }

        # Seed-VC v1 (fast / clarity)
        from hf_utils import load_custom_model_from_hf
        from modules.audio import mel_spectrogram
        from modules.campplus.DTDNN import CAMPPlus
        from modules.commons import build_model, load_checkpoint, recursive_munch

        ckpt_path, cfg_path = load_custom_model_from_hf(spec["repo"], spec["ckpt"], spec["cfg"])
        with open(cfg_path, "r") as f:
            config = yaml.safe_load(f)

        model_params = recursive_munch(config["model_params"])
        model_params.dit_type = "DiT"
        model = build_model(model_params, stage="DiT")
        hop_length = int(config["preprocess_params"]["spect_params"]["hop_length"])
        sr = int(config["preprocess_params"]["sr"])

        model, _, _, _ = load_checkpoint(
            model, None, ckpt_path, load_only_params=True, ignore_modules=[], is_distributed=False
        )
        for key in model:
            model[key].eval()
            model[key].to(device)
            for p in model[key].parameters():
                p.requires_grad = False
        model.cfm.estimator.setup_caches(max_batch_size=8, max_seq_length=8192)

        campplus_path = load_custom_model_from_hf("funasr/campplus", "campplus_cn_common.bin", config_filename=None)
        campplus = CAMPPlus(feat_dim=80, embedding_size=192)
        campplus.load_state_dict(torch.load(campplus_path, map_location="cpu"))
        campplus.eval().to(device)
        for p in campplus.parameters():
            p.requires_grad = False

        tok_type = model_params.speech_tokenizer.type
        if tok_type == "whisper":
            from transformers import AutoFeatureExtractor, WhisperModel

            wname = model_params.speech_tokenizer.name
            w_dtype = torch.float16 if device.type in ("cuda", "mps") else torch.float32
            wmodel = WhisperModel.from_pretrained(wname, torch_dtype=w_dtype).to(device)
            del wmodel.decoder
            wmodel.eval()
            wfe = AutoFeatureExtractor.from_pretrained(wname)

            @torch.no_grad()
            def semantic_fn(waves_16k: torch.Tensor) -> torch.Tensor:
                inp = wfe(
                    [waves_16k.squeeze(0).cpu().numpy()],
                    sampling_rate=16000,
                    return_tensors="pt",
                    return_attention_mask=True,
                )
                feats = wmodel._mask_input_features(inp.input_features, attention_mask=inp.attention_mask).to(device)
                out = wmodel.encoder(feats.to(wmodel.encoder.dtype), return_dict=True)
                s = out.last_hidden_state.to(torch.float32)
                return s[:, : waves_16k.size(-1) // 320 + 1]

        elif tok_type == "xlsr":
            from transformers import Wav2Vec2FeatureExtractor, Wav2Vec2Model

            mname = model_params.speech_tokenizer.name
            out_layer = model_params.speech_tokenizer.output_layer
            fe = Wav2Vec2FeatureExtractor.from_pretrained(mname)
            w2v = Wav2Vec2Model.from_pretrained(mname)
            w2v.encoder.layers = w2v.encoder.layers[:out_layer]
            use_half = device.type in ("cuda", "mps")
            w2v = w2v.to(device).eval()
            if use_half:
                w2v = w2v.half()

            @torch.no_grad()
            def semantic_fn(waves_16k: torch.Tensor) -> torch.Tensor:
                arrs = [waves_16k[b].cpu().numpy() for b in range(len(waves_16k))]
                inp = fe(arrs, return_tensors="pt", return_attention_mask=True, padding=True, sampling_rate=16000).to(device)
                x = inp.input_values.half() if use_half else inp.input_values.float()
                out = w2v(x)
                return out.last_hidden_state.float()
        else:
            raise ValueError(f"Unsupported speech tokenizer: {tok_type}")

        mel_fn_args = {
            "n_fft": config["preprocess_params"]["spect_params"]["n_fft"],
            "win_size": config["preprocess_params"]["spect_params"]["win_length"],
            "hop_size": hop_length,
            "num_mels": config["preprocess_params"]["spect_params"]["n_mels"],
            "sampling_rate": sr,
            "fmin": config["preprocess_params"]["spect_params"].get("fmin", 0),
            "fmax": None if config["preprocess_params"]["spect_params"].get("fmax", "None") == "None" else 8000,
            "center": False,
        }
        to_mel = lambda x: mel_spectrogram(x, **mel_fn_args)

        return {
            "arch": "v1",
            "preset": preset,
            "base_ckpt": spec["ckpt"],
            "model": model,
            "cfm": model.cfm,
            "estimator": model.cfm.estimator,
            "length_regulator": model.length_regulator,
            "semantic_fn": semantic_fn,
            "campplus": campplus,
            "to_mel": to_mel,
            "sr": sr,
            "hop": hop_length,
            "device": device,
        }
    finally:
        os.chdir(prev_cwd)


def compute_cfm_loss_for_batch(comp: dict, batch: List[dict], amp_dtype: Optional[torch.dtype]) -> torch.Tensor:
    """
    Compute Conditional Flow Matching loss on a batch of (source_accented, target_neutral, prompt_neutral) items.

    For paired examples (e.g., L2-ARCTIC accented source + CMU ARCTIC neutral target):
      - Prefix [0 : prompt_len]: neutral prompt mel & neutral prompt semantic cond (speaker/accent anchor)
      - Suffix [prompt_len : total_len]: accented source semantic cond interpolated to target mel length,
        supervised against the neutral target mel spectrogram!
    For unpaired neutral examples:
      - Prefix [0 : prompt_len]: neutral prompt mel & semantic cond
      - Suffix [prompt_len : total_len]: target utterance semantic cond -> target neutral mel
    """
    device = comp["device"]
    arch = comp["arch"]

    mels_list: List[torch.Tensor] = []
    conds_list: List[torch.Tensor] = []
    styles_list: List[torch.Tensor] = []
    x_lens_list: List[int] = []
    prompt_lens_list: List[int] = []

    with torch.no_grad():
        for item in batch:
            src_16k = torch.from_numpy(item["src_16k"]).unsqueeze(0).to(device)
            tgt_wav = torch.from_numpy(item["tgt_wav"]).unsqueeze(0).to(device)
            prompt_wav = torch.from_numpy(item["prompt_wav"]).unsqueeze(0).to(device)
            prompt_16k = torch.from_numpy(item["prompt_16k"]).unsqueeze(0).to(device)

            if arch == "v1":
                prompt_mel = comp["to_mel"](prompt_wav)  # (1, 80, T_p)
                tgt_mel = comp["to_mel"](tgt_wav)        # (1, 80, T_t)
                s_prompt = comp["semantic_fn"](prompt_16k)
                s_src = comp["semantic_fn"](src_16k)

                t_p = prompt_mel.size(2)
                t_t = tgt_mel.size(2)
                prompt_cond = comp["length_regulator"](
                    s_prompt, ylens=torch.LongTensor([t_p]).to(device), n_quantizers=3, f0=None
                )[0]
                src_cond = comp["length_regulator"](
                    s_src, ylens=torch.LongTensor([t_t]).to(device), n_quantizers=3, f0=None
                )[0]

                fbank = torchaudio.compliance.kaldi.fbank(
                    prompt_16k, num_mel_bins=80, dither=0, sample_frequency=16000
                )
                fbank = fbank - fbank.mean(dim=0, keepdim=True)
                style = comp["campplus"](fbank.unsqueeze(0))
            else:
                vc = comp["vc"]
                prompt_mel = vc.mel_fn(prompt_wav)
                tgt_mel = vc.mel_fn(tgt_wav)
                t_p = prompt_mel.size(2)
                t_t = tgt_mel.size(2)
                prompt_wide = vc._process_content_features(prompt_16k, is_narrow=False)
                src_wide = vc._process_content_features(src_16k, is_narrow=False)
                prompt_cond, _ = vc.cfm_length_regulator(prompt_wide, ylens=torch.LongTensor([t_p]).to(device))
                src_cond, _ = vc.cfm_length_regulator(src_wide, ylens=torch.LongTensor([t_t]).to(device))
                style = vc.compute_style(prompt_16k)

            # With 10% dropout probability drop prompt prefix (mirrors Seed-VC CFG prompt dropout)
            if random.random() < 0.1:
                full_mel = tgt_mel
                full_cond = src_cond
                p_len = 0
            else:
                full_mel = torch.cat([prompt_mel, tgt_mel], dim=2)
                full_cond = torch.cat([prompt_cond, src_cond], dim=1)
                p_len = t_p

            common_len = min(full_mel.size(2), full_cond.size(1))
            mels_list.append(full_mel[0, :, :common_len])
            conds_list.append(full_cond[0, :common_len, :])
            styles_list.append(style[0])
            x_lens_list.append(common_len)
            prompt_lens_list.append(min(p_len, max(0, common_len - 1)))

    max_len = max(x_lens_list)
    mel_dim = mels_list[0].size(0)
    cond_dim = conds_list[0].size(1)
    B = len(batch)

    x1 = torch.zeros((B, mel_dim, max_len), device=device, dtype=torch.float32)
    mu = torch.zeros((B, max_len, cond_dim), device=device, dtype=torch.float32)
    for i in range(B):
        L = x_lens_list[i]
        x1[i, :, :L] = mels_list[i].float()
        mu[i, :L, :] = conds_list[i].float()

    x_lens = torch.LongTensor(x_lens_list).to(device)
    prompt_lens = torch.LongTensor(prompt_lens_list).to(device)
    styles = torch.stack(styles_list, dim=0).float()

    # Forward through CFM with LoRA grads active inside estimator
    if amp_dtype is not None and device.type in ("cuda", "mps"):
        with torch.autocast(device_type=device.type, dtype=amp_dtype):
            out = comp["cfm"](x1, x_lens, prompt_lens, mu, styles)
    else:
        out = comp["cfm"](x1, x_lens, prompt_lens, mu, styles)

    loss = out[0] if isinstance(out, tuple) else out
    return loss


def build_smoke_records() -> List[dict]:
    acc_wav = LIVE_ACCENT_ROOT / ".cache" / "test-accented-en-in.wav"
    ref_wav = LIVE_ACCENT_ROOT / "references" / "neutral-en-us.wav"
    if not acc_wav.is_file() or not ref_wav.is_file():
        raise FileNotFoundError(f"Smoke test requires {acc_wav} and {ref_wav}")
    return [
        {
            "id": "smoke_en_in_to_en_us",
            "source_wav": str(acc_wav),
            "target_wav": str(ref_wav),
            "prompt_wav": str(ref_wav),
            "paired": True,
        }
    ]


def load_jsonl(path: str) -> List[dict]:
    records: List[dict] = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                records.append(json.loads(line))
    if not records:
        raise ValueError(f"Empty manifest: {path}")
    return records


def main() -> int:
    ap = argparse.ArgumentParser(description="LoRA fine-tuning for Seed-VC DiT English Accent Neutralization")
    ap.add_argument("--preset", choices=list(PRESET_SPECS.keys()), default="fast", help="Seed-VC preset to adapt")
    ap.add_argument("--manifest", help="Path to train.jsonl generated by prepare_accent_data.py")
    ap.add_argument("--val-manifest", default=None, help="Optional val.jsonl for periodic validation loss")
    ap.add_argument("--output", default="accent_lora.pt", help="Output LoRA path (.pt or .safetensors)")
    ap.add_argument("--seed-vc-dir", default=None, help="Path to seed-vc checkout (auto-detects audio/live-accent/.vendor/seed-vc)")
    ap.add_argument("--device", default="auto", help="auto | cuda | mps | cpu")
    ap.add_argument("--offline", action="store_true", help="Force HF_HUB_OFFLINE=1 (use local cached weights only)")

    # LoRA hyperparameters
    ap.add_argument("--rank", type=int, default=16, help="LoRA rank r (recommended: 8-32)")
    ap.add_argument("--alpha", type=float, default=32.0, help="LoRA scaling alpha (recommended: 2*rank)")
    ap.add_argument("--dropout", type=float, default=0.05, help="LoRA input dropout")
    ap.add_argument(
        "--targets",
        default=",".join(DEFAULT_TARGET_MODULES),
        help="Comma-separated target Linear leaf names (default: wqkv,wo,w1,w2,w3)",
    )
    ap.add_argument("--save-fp32", action="store_true", help="Save LoRA weights in fp32 instead of fp16")

    # Optimization
    ap.add_argument("--steps", type=int, default=1500, help="Total optimizer update steps")
    ap.add_argument("--batch-size", type=int, default=4, help="Micro-batch size per forward pass")
    ap.add_argument("--grad-accum", type=int, default=2, help="Gradient accumulation steps")
    ap.add_argument("--lr", type=float, default=2e-4, help="Peak AdamW learning rate")
    ap.add_argument("--weight-decay", type=float, default=0.01)
    ap.add_argument("--warmup-steps", type=int, default=100)
    ap.add_argument("--max-grad-norm", type=float, default=1.0)
    ap.add_argument("--max-audio-sec", type=float, default=8.0)
    ap.add_argument("--max-prompt-sec", type=float, default=3.0)
    ap.add_argument("--log-every", type=int, default=10)
    ap.add_argument("--save-every", type=int, default=250)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--precision", choices=["fp32", "fp16", "bf16"], default="fp32", help="Autocast dtype for DiT forward")

    # Quick end-to-end verification on local cached weights
    ap.add_argument("--smoke-test", action="store_true", help="Attach LoRA to cached DiT, run 3 steps on MPS/CPU, save & verify")
    args = ap.parse_args()

    if args.smoke_test:
        args.steps = 3
        args.batch_size = 1
        args.grad_accum = 1
        args.warmup_steps = 1
        args.log_every = 1
        args.save_every = 999999
        args.max_audio_sec = 2.5
        args.max_prompt_sec = 1.5
        args.offline = True
    elif not args.manifest:
        ap.error("--manifest is required unless --smoke-test is passed")

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)

    device = pick_device(args.device)
    vendor = resolve_vendor(args.seed_vc_dir)
    amp_dtype = {"fp32": None, "fp16": torch.float16, "bf16": torch.bfloat16}[args.precision]
    if device.type == "mps" and amp_dtype == torch.bfloat16:
        amp_dtype = torch.float16

    t_start = time.perf_counter()
    comp = load_training_components(args.preset, vendor, device, offline=args.offline)
    targets = [t.strip() for t in args.targets.split(",") if t.strip()]
    lora_summary = inject_lora(
        comp["estimator"],
        rank=args.rank,
        alpha=args.alpha,
        dropout=args.dropout,
        target_modules=targets,
        freeze_base=True,
    )
    comp["estimator"].train()

    records = build_smoke_records() if args.smoke_test else load_jsonl(args.manifest)
    ds = AccentPairDataset(
        records,
        sr=comp["sr"],
        max_audio_sec=args.max_audio_sec,
        max_prompt_sec=args.max_prompt_sec,
    )
    loader = DataLoader(ds, batch_size=args.batch_size, shuffle=True, drop_last=False, collate_fn=collate_single_or_batch)

    val_loader = None
    if args.val_manifest and not args.smoke_test:
        val_ds = AccentPairDataset(
            load_jsonl(args.val_manifest),
            sr=comp["sr"],
            max_audio_sec=args.max_audio_sec,
            max_prompt_sec=args.max_prompt_sec,
        )
        val_loader = DataLoader(val_ds, batch_size=args.batch_size, shuffle=False, collate_fn=collate_single_or_batch)

    params = lora_parameters(comp["estimator"])
    optimizer = torch.optim.AdamW(params, lr=args.lr, weight_decay=args.weight_decay)

    def lr_lambda(step_idx: int) -> float:
        if step_idx < args.warmup_steps:
            return float(step_idx + 1) / float(max(1, args.warmup_steps))
        progress = float(step_idx - args.warmup_steps) / float(max(1, args.steps - args.warmup_steps))
        return max(0.05, 0.5 * (1.0 + math.cos(math.pi * min(1.0, progress))))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)

    data_iter = iter(loader)
    step_history: List[dict] = []
    out_path = Path(args.output).resolve()

    for step in range(1, args.steps + 1):
        t_step = time.perf_counter()
        optimizer.zero_grad(set_to_none=True)
        accum_loss = 0.0
        for _ in range(args.grad_accum):
            try:
                batch = next(data_iter)
            except StopIteration:
                data_iter = iter(loader)
                batch = next(data_iter)

            loss = compute_cfm_loss_for_batch(comp, batch, amp_dtype=amp_dtype)
            if not torch.isfinite(loss):
                raise RuntimeError(f"Non-finite loss at step {step}: {loss.item()}")
            (loss / args.grad_accum).backward()
            accum_loss += float(loss.detach().item())

        grad_norm = float(torch.nn.utils.clip_grad_norm_(params, args.max_grad_norm).item())
        optimizer.step()
        scheduler.step()
        sync_device(device)

        mean_loss = accum_loss / args.grad_accum
        step_ms = (time.perf_counter() - t_step) * 1000.0
        rec = {
            "step": step,
            "loss": round(mean_loss, 5),
            "gradNorm": round(grad_norm, 4),
            "lr": round(scheduler.get_last_lr()[0], 7),
            "stepMs": round(step_ms, 1),
        }
        step_history.append(rec)
        if step % args.log_every == 0 or step == 1 or step == args.steps:
            sys.stderr.write(
                f"[step {step:4d}/{args.steps}] loss={rec['loss']:.5f} grad_norm={rec['gradNorm']:.4f} "
                f"lr={rec['lr']:.2e} ({rec['stepMs']:.1f} ms)\n"
            )
            sys.stderr.flush()

        if step % args.save_every == 0 and step < args.steps:
            ckpt_step = out_path.with_name(f"{out_path.stem}_step{step}{out_path.suffix}")
            save_lora_checkpoint(
                comp["estimator"],
                ckpt_step,
                preset=args.preset,
                base_ckpt=comp["base_ckpt"],
                metadata={"step": step, "loss": rec["loss"]},
                save_dtype=torch.float32 if args.save_fp32 else torch.float16,
            )

    val_loss = None
    if val_loader is not None:
        comp["estimator"].eval()
        v_losses = []
        with torch.no_grad():
            for i, batch in enumerate(val_loader):
                if i >= 20:
                    break
                v_losses.append(float(compute_cfm_loss_for_batch(comp, batch, amp_dtype=amp_dtype).item()))
        if v_losses:
            val_loss = round(float(np.mean(v_losses)), 5)

    saved = save_lora_checkpoint(
        comp["estimator"],
        out_path,
        preset=args.preset,
        base_ckpt=comp["base_ckpt"],
        metadata={
            "steps": args.steps,
            "finalLoss": step_history[-1]["loss"],
            "valLoss": val_loss,
            "smokeTest": bool(args.smoke_test),
        },
        save_dtype=torch.float32 if args.save_fp32 else torch.float16,
    )

    summary = {
        "ok": True,
        "smokeTest": bool(args.smoke_test),
        "device": str(device),
        "preset": args.preset,
        "baseCheckpoint": comp["base_ckpt"],
        "lora": {
            "rank": lora_summary["rank"],
            "alpha": lora_summary["alpha"],
            "targetModules": lora_summary["target_modules"],
            "injectedLayers": lora_summary["injected_count"],
            "trainableParams": lora_summary["trainable_params"],
            "totalDitParams": lora_summary["total_params"],
            "trainablePct": lora_summary["trainable_pct"],
        },
        "steps": step_history if args.smoke_test else [step_history[0], step_history[-1]],
        "valLoss": val_loss,
        "outputPath": str(saved),
        "outputSizeMB": round(saved.stat().st_size / (1024 * 1024), 3),
        "totalSeconds": round(time.perf_counter() - t_start, 2),
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
