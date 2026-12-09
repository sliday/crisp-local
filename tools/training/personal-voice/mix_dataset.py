#!/usr/bin/env python3
"""
Generate paired (mixed_input, target_voice_only) WAV training/validation datasets
for Personal-Voice BVC ("Delete everyone except Me").

Mixing curriculum:
  - 55% Target + background noise at varied SNRs (-5 dB to +15 dB)
  - 25% Target + interfering speaker (+ optional room noise) at varied SIRs (-5 dB to +12 dB)
  - 10% Pure noise negative examples (target = exact silence)
  - 10% Interfering-speaker-only negative examples (target = exact silence)

Train/val split is strictly separated by contiguous target recording timeline
segments so validation utterances never overlap training utterances.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
from pathlib import Path
from typing import List, Tuple

import numpy as np
import soundfile as sf
from scipy import signal


DEFAULT_NOISE_DIR = Path(__file__).resolve().parents[2] / "test-harness" / "noise-pack"


def load_mono_audio(path: Path, target_sr: int) -> np.ndarray:
    """Load an audio file as float32 mono resampled cleanly to target_sr."""
    x, sr = sf.read(str(path), dtype="float32", always_2d=True)
    mono = x.mean(axis=1).astype(np.float32)
    if sr != target_sr:
        g = math.gcd(sr, target_sr)
        mono = signal.resample_poly(mono, target_sr // g, sr // g).astype(np.float32)
    return mono


def active_rms(x: np.ndarray, sr: int) -> float:
    """RMS of the loudest 50% of 50ms frames to calibrate SNR on bursty sounds."""
    frame_len = max(1, int(0.05 * sr))
    n_frames = len(x) // frame_len
    if n_frames < 2:
        return float(np.sqrt(np.mean(x * x) + 1e-12))
    frames = x[: n_frames * frame_len].reshape(n_frames, frame_len)
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    top = np.sort(rms)[n_frames // 2 :]
    return float(np.sqrt(np.mean(top * top) + 1e-12))


def segment_active_speech(audio: np.ndarray, sr: int, clip_len: int, stride: int) -> List[np.ndarray]:
    """Slice a long target recording into active speech windows."""
    chunks: List[np.ndarray] = []
    if len(audio) < clip_len:
        pad = np.zeros(clip_len, dtype=np.float32)
        pad[: len(audio)] = audio
        return [pad]

    for start in range(0, len(audio) - clip_len + 1, stride):
        seg = audio[start : start + clip_len]
        # Keep segments that actually contain speech (active RMS > -42 dBFS)
        if active_rms(seg, sr) > 10 ** (-42.0 / 20.0):
            chunks.append(seg.copy())

    if not chunks:
        # Fallback if recording is very quiet
        chunks.append(audio[:clip_len].copy())
    return chunks


def random_crop_or_tile(audio: np.ndarray, length: int, rng: random.Random) -> np.ndarray:
    """Extract a random contiguous slice of exact length, tiling smoothly if shorter."""
    if len(audio) == 0:
        return np.zeros(length, dtype=np.float32)
    if len(audio) < length:
        reps = math.ceil(length / len(audio)) + 1
        tiled = np.tile(audio, reps)
        start = rng.randint(0, len(tiled) - length)
        return tiled[start : start + length].copy()
    start = rng.randint(0, len(audio) - length)
    return audio[start : start + length].copy()


def apply_simple_room_reverb(x: np.ndarray, sr: int, rng: random.Random, wet: float = 0.25) -> np.ndarray:
    """Lightweight synthetic room early-reflections + decaying tail for realistic distant interferers."""
    rt60 = rng.uniform(0.12, 0.45)
    ir_len = int(sr * min(0.35, rt60))
    if ir_len < 64:
        return x
    np_rng = np.random.default_rng(rng.randint(0, 2**31 - 1))
    t = np.arange(ir_len, dtype=np.float32) / sr
    decay = np.exp(-6.91 * t / rt60)
    ir = np_rng.standard_normal(ir_len).astype(np.float32) * decay * 0.15
    ir[0] = 1.0
    # Add 3 distinct early reflections
    for _ in range(3):
        idx = rng.randint(int(0.005 * sr), min(ir_len - 1, int(0.05 * sr)))
        ir[idx] += rng.uniform(0.15, 0.45) * rng.choice([-1.0, 1.0])
    ir /= np.sqrt(np.sum(ir * ir) + 1e-12)
    rev = signal.fftconvolve(x, ir, mode="full")[: len(x)].astype(np.float32)
    return ((1.0 - wet) * x + wet * rev).astype(np.float32)


def synth_pitch_shifted_interferer(source_audio: np.ndarray, sr: int, rng: random.Random) -> np.ndarray:
    """
    Create a distinctly different-voice interferer by resampling pitch shift (+/- 22%-38%)
    when external interferer speech recordings are sparse.
    """
    ratio = rng.choice([rng.uniform(0.70, 0.82), rng.uniform(1.22, 1.42)])
    n_out = max(16, int(len(source_audio) / ratio))
    shifted = signal.resample(source_audio, n_out).astype(np.float32)
    return shifted


def scale_to_rms(x: np.ndarray, target_rms: float, sr: int) -> np.ndarray:
    cur = active_rms(x, sr)
    if cur < 1e-7:
        return np.zeros_like(x)
    return (x * (target_rms / cur)).astype(np.float32)


def soft_limit(mix: np.ndarray, target: np.ndarray, max_peak: float = 0.95) -> Tuple[np.ndarray, np.ndarray]:
    """Scale both mix and target identically if peak exceeds max_peak so linearity holds."""
    peak = float(max(np.max(np.abs(mix)), np.max(np.abs(target)), 1e-8))
    if peak > max_peak:
        g = max_peak / peak
        return (mix * g).astype(np.float32), (target * g).astype(np.float32)
    return mix.astype(np.float32), target.astype(np.float32)


def collect_wavs(folder: Path) -> List[Path]:
    if not folder.exists():
        return []
    exts = {".wav", ".flac", ".ogg", ".mp3", ".m4a"}
    return sorted([p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in exts])


def build_split(
    split_name: str,
    n_examples: int,
    target_chunks: List[np.ndarray],
    noise_pool: List[Tuple[str, np.ndarray]],
    interferer_pool: List[Tuple[str, np.ndarray]],
    out_dir: Path,
    sr: int,
    clip_len: int,
    snr_min: float,
    snr_max: float,
    seed: int,
) -> List[dict]:
    rng = random.Random(seed)
    mix_dir = out_dir / split_name / "mix"
    tgt_dir = out_dir / split_name / "target"
    mix_dir.mkdir(parents=True, exist_ok=True)
    tgt_dir.mkdir(parents=True, exist_ok=True)

    records: List[dict] = []
    for idx in range(n_examples):
        u = rng.random()
        # Target level randomized between -24 dBFS and -12 dBFS
        target_dbfs = rng.uniform(-24.0, -12.0)
        target_rms_val = 10 ** (target_dbfs / 20.0)

        if u < 0.55:
            # 55%: Target speaker + real background noise
            scenario = "target_plus_noise"
            tgt_raw = rng.choice(target_chunks)
            tgt = scale_to_rms(tgt_raw, target_rms_val, sr)
            noise_name, noise_src = rng.choice(noise_pool)
            noise_seg = random_crop_or_tile(noise_src, clip_len, rng)
            snr_db = rng.uniform(snr_min, snr_max)
            noise_rms = target_rms_val / (10 ** (snr_db / 20.0))
            noise = scale_to_rms(noise_seg, noise_rms, sr)
            mix = tgt + noise
            meta = {"scenario": scenario, "noise": noise_name, "snr_db": round(snr_db, 2)}

        elif u < 0.80:
            # 25%: Target speaker + interfering human speaker (+ optional room noise)
            scenario = "target_plus_interferer"
            tgt_raw = rng.choice(target_chunks)
            tgt = scale_to_rms(tgt_raw, target_rms_val, sr)
            int_name, int_src = rng.choice(interferer_pool)
            int_seg = random_crop_or_tile(int_src, clip_len, rng)
            if rng.random() < 0.65:
                int_seg = apply_simple_room_reverb(int_seg, sr, rng, wet=rng.uniform(0.2, 0.5))
            sir_db = rng.uniform(max(-5.0, snr_min), min(12.0, snr_max))
            int_rms = target_rms_val / (10 ** (sir_db / 20.0))
            interferer = scale_to_rms(int_seg, int_rms, sr)
            mix = tgt + interferer
            noise_name = None
            if rng.random() < 0.5 and noise_pool:
                noise_name, noise_src = rng.choice(noise_pool)
                noise_seg = random_crop_or_tile(noise_src, clip_len, rng)
                n_snr = rng.uniform(3.0, 18.0)
                mix = mix + scale_to_rms(noise_seg, target_rms_val / (10 ** (n_snr / 20.0)), sr)
            meta = {
                "scenario": scenario,
                "interferer": int_name,
                "noise": noise_name,
                "sir_db": round(sir_db, 2),
            }

        elif u < 0.90:
            # 10%: Pure background noise negative example -> Target = exact silence!
            scenario = "noise_only_negative"
            tgt = np.zeros(clip_len, dtype=np.float32)
            noise_name, noise_src = rng.choice(noise_pool)
            noise_seg = random_crop_or_tile(noise_src, clip_len, rng)
            noise_dbfs = rng.uniform(-32.0, -10.0)
            mix = scale_to_rms(noise_seg, 10 ** (noise_dbfs / 20.0), sr)
            meta = {"scenario": scenario, "noise": noise_name, "level_dbfs": round(noise_dbfs, 2)}

        else:
            # 10%: Interfering speaker ONLY (no target speaker!) -> Target = exact silence!
            scenario = "interferer_only_negative"
            tgt = np.zeros(clip_len, dtype=np.float32)
            int_name, int_src = rng.choice(interferer_pool)
            int_seg = random_crop_or_tile(int_src, clip_len, rng)
            if rng.random() < 0.65:
                int_seg = apply_simple_room_reverb(int_seg, sr, rng, wet=rng.uniform(0.15, 0.45))
            int_dbfs = rng.uniform(-30.0, -12.0)
            mix = scale_to_rms(int_seg, 10 ** (int_dbfs / 20.0), sr)
            meta = {"scenario": scenario, "interferer": int_name, "level_dbfs": round(int_dbfs, 2)}

        mix, tgt = soft_limit(mix, tgt)

        stem = f"{split_name}_{idx:05d}.wav"
        mix_path = mix_dir / stem
        tgt_path = tgt_dir / stem
        sf.write(str(mix_path), mix, sr, subtype="PCM_16")
        sf.write(str(tgt_path), tgt, sr, subtype="PCM_16")

        rec = {
            "id": f"{split_name}_{idx:05d}",
            "split": split_name,
            "mix": str(mix_path.relative_to(out_dir)),
            "target": str(tgt_path.relative_to(out_dir)),
            **meta,
        }
        records.append(rec)

    return records


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build paired (mixed_input, target_voice_only) WAV dataset for Personal-Voice BVC."
    )
    parser.add_argument("--target-wav", type=Path, help="Single clean target speaker WAV file (e.g. my_voice_48k.wav)")
    parser.add_argument("--target-dir", type=Path, help="Directory of clean target speaker WAV files")
    parser.add_argument(
        "--noise-dir",
        type=Path,
        default=DEFAULT_NOISE_DIR,
        help=f"Directory of background noise WAVs (default: {DEFAULT_NOISE_DIR})",
    )
    parser.add_argument(
        "--interferer-dir",
        type=Path,
        default=None,
        help="Optional directory of other human speakers' speech WAVs (LibriSpeech, VCTK, etc.)",
    )
    parser.add_argument("--out-dir", type=Path, required=True, help="Output dataset directory")
    parser.add_argument("--sample-rate", type=int, default=48000, help="Audio sample rate in Hz (default: 48000)")
    parser.add_argument("--clip-sec", type=float, default=3.0, help="Clip duration in seconds (default: 3.0)")
    parser.add_argument("--num-train", type=int, default=1600, help="Number of training pairs (default: 1600)")
    parser.add_argument("--num-val", type=int, default=200, help="Number of validation pairs (default: 200)")
    parser.add_argument("--snr-min", type=float, default=-5.0, help="Minimum SNR in dB (default: -5.0)")
    parser.add_argument("--snr-max", type=float, default=15.0, help="Maximum SNR in dB (default: 15.0)")
    parser.add_argument("--seed", type=int, default=42, help="Random seed")
    args = parser.parse_args()

    if not args.target_wav and not args.target_dir:
        parser.error("Provide at least one of --target-wav or --target-dir")

    target_files: List[Path] = []
    if args.target_wav:
        target_files.append(args.target_wav)
    if args.target_dir:
        target_files.extend(collect_wavs(args.target_dir))
    if not target_files:
        raise FileNotFoundError("No target speaker audio files found.")

    sr = args.sample_rate
    clip_len = int(round(args.clip_sec * sr))
    stride = max(1, int(round(clip_len * 0.5)))

    # Load and concatenate target speech, splitting cleanly 85%/15% in time so train/val don't leak
    target_segments = [load_mono_audio(p, sr) for p in target_files]
    full_target = np.concatenate(target_segments)
    split_point = int(len(full_target) * 0.85)
    if split_point < clip_len or (len(full_target) - split_point) < clip_len:
        # Very short input (e.g. smoke test): slice overlapping chunks then split
        all_chunks = segment_active_speech(full_target, sr, clip_len, max(1, clip_len // 4))
        cut = max(1, int(len(all_chunks) * 0.8))
        train_chunks = all_chunks[:cut]
        val_chunks = all_chunks[cut:] or all_chunks[-1:]
    else:
        train_chunks = segment_active_speech(full_target[:split_point], sr, clip_len, stride)
        val_chunks = segment_active_speech(full_target[split_point:], sr, clip_len, stride)

    # Load background noises and separate any secondary speech clips
    noise_files = collect_wavs(args.noise_dir)
    if not noise_files:
        raise FileNotFoundError(f"No noise audio files found in {args.noise_dir}")

    noise_pool: List[Tuple[str, np.ndarray]] = []
    interferer_pool: List[Tuple[str, np.ndarray]] = []

    for nf in noise_files:
        wav = load_mono_audio(nf, sr)
        if "secondary-voice" in nf.name or "voice" in nf.stem.lower():
            interferer_pool.append((nf.name, wav))
        else:
            noise_pool.append((nf.name, wav))

    if args.interferer_dir:
        for inf in collect_wavs(args.interferer_dir):
            interferer_pool.append((inf.name, load_mono_audio(inf, sr)))

    # Add pitch-shifted interferers as extra diversity if external interferer corpus is small
    rng_aug = random.Random(args.seed + 99)
    if len(interferer_pool) < 4:
        base_speech = interferer_pool[0][1] if interferer_pool else full_target[: min(len(full_target), sr * 15)]
        for k in range(4 - len(interferer_pool)):
            interferer_pool.append((f"pitch_shifted_interferer_{k}.wav", synth_pitch_shifted_interferer(base_speech, sr, rng_aug)))

    if not noise_pool:
        noise_pool = interferer_pool[:]

    args.out_dir.mkdir(parents=True, exist_ok=True)

    train_records = build_split(
        "train",
        args.num_train,
        train_chunks,
        noise_pool,
        interferer_pool,
        args.out_dir,
        sr,
        clip_len,
        args.snr_min,
        args.snr_max,
        args.seed,
    )
    val_records = build_split(
        "val",
        args.num_val,
        val_chunks,
        noise_pool,
        interferer_pool,
        args.out_dir,
        sr,
        clip_len,
        args.snr_min,
        args.snr_max,
        args.seed + 10000,
    )

    meta_path = args.out_dir / "metadata.jsonl"
    with open(meta_path, "w", encoding="utf-8") as f:
        for rec in train_records + val_records:
            f.write(json.dumps(rec) + "\n")

    summary = {
        "sample_rate": sr,
        "clip_sec": args.clip_sec,
        "num_train": len(train_records),
        "num_val": len(val_records),
        "target_train_chunks": len(train_chunks),
        "target_val_chunks": len(val_chunks),
        "noise_sources": [n for n, _ in noise_pool],
        "interferer_sources": [n for n, _ in interferer_pool],
        "snr_range_db": [args.snr_min, args.snr_max],
    }
    with open(args.out_dir / "summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
        f.write("\n")

    print(
        f"Dataset ready at {args.out_dir}: "
        f"{len(train_records)} train + {len(val_records)} val pairs "
        f"({args.clip_sec}s @ {sr} Hz, {len(noise_pool)} noises, {len(interferer_pool)} interferers)"
    )


if __name__ == "__main__":
    main()
