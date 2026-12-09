#!/usr/bin/env python3
"""
Prepare English accent neutralization datasets for Seed-VC DiT LoRA fine-tuning.

Supported modes:
  1. l2-arctic  — Pairs L2-ARCTIC accented utterances (Hindi, Mandarin, Arabic, Korean,
                  Spanish, Vietnamese) with CMU ARCTIC General American neutral utterances
                  sharing the exact same arctic_a*/arctic_b* sentence ID.
  2. vctk       — Builds paired (same utterance ID across accents) and/or target-conditioned
                  neutral English datasets from VCTK-Corpus.
  3. dir        — Builds a target-conditioned manifest from any folder of clean neutral English
                  WAV/FLAC files (e.g., LibriTTS-R, studio voice recordings).
  4. hf         — Downloads and materializes a HuggingFace dataset (requires `datasets`)
                  into 22.05 kHz WAVs + train/val JSONL manifests.

Output manifest schema (one JSON object per line in train.jsonl / val.jsonl):
  {
    "id": "ASI_arctic_a0001->bdl",
    "source_wav": "/abs/path/accented.wav",
    "target_wav": "/abs/path/neutral.wav",
    "prompt_wav": "/abs/path/neutral_other_utterance.wav",
    "text": "Author of the danger trail, Philip Steels, etc.",
    "source_speaker": "ASI",
    "target_speaker": "cmu_us_bdl_arctic",
    "source_accent": "hindi",
    "target_accent": "en-us",
    "duration_sec": 3.42,
    "paired": true
  }
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import librosa
import numpy as np
import soundfile as sf

# Official L2-ARCTIC speaker -> L1 native accent mapping
L2_ARCTIC_ACCENTS: Dict[str, str] = {
    "ABA": "arabic", "SKA": "arabic", "YBAA": "arabic", "ZHAA": "arabic",
    "BWC": "mandarin", "LXC": "mandarin", "NCC": "mandarin", "TXHC": "mandarin",
    "ASI": "hindi", "RRBI": "hindi", "SVBI": "hindi", "TNI": "hindi",
    "HJK": "korean", "HKK": "korean", "YDCK": "korean", "YKWK": "korean",
    "EBVS": "spanish", "ERMS": "spanish", "MBMPS": "spanish", "NJS": "spanish",
    "HQTV": "vietnamese", "PNV": "vietnamese", "THV": "vietnamese", "TLV": "vietnamese",
}

AUDIO_EXTS = {".wav", ".flac", ".ogg", ".mp3", ".m4a"}


def normalize_and_export(
    src_path: Path,
    dst_path: Path,
    sr: int = 22050,
    trim_db: Optional[float] = 35.0,
    target_rms_db: float = -20.0,
    min_sec: float = 1.5,
    max_sec: float = 12.0,
) -> Optional[float]:
    """Load, resample, optionally trim leading/trailing silence, normalize loudness, and save PCM_16 WAV."""
    try:
        wav, _ = librosa.load(str(src_path), sr=sr, mono=True)
    except Exception:
        return None
    if wav.size == 0 or not np.isfinite(wav).all():
        return None
    if trim_db is not None and trim_db > 0:
        wav, _ = librosa.effects.trim(wav, top_db=trim_db)
    dur = len(wav) / float(sr)
    if dur < min_sec or dur > max_sec:
        return None

    rms = float(np.sqrt(np.mean(wav * wav)) + 1e-8)
    target_rms = 10.0 ** (target_rms_db / 20.0)
    gain = min(target_rms / rms, 0.95 / max(float(np.max(np.abs(wav))), 1e-6))
    wav = np.clip(wav * gain, -0.99, 0.99).astype(np.float32)

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(dst_path), wav, sr, subtype="PCM_16")
    return round(dur, 3)


def inspect_duration(path: Path, min_sec: float, max_sec: float) -> Optional[float]:
    try:
        info = sf.info(str(path))
        dur = float(info.duration)
        if min_sec <= dur <= max_sec:
            return round(dur, 3)
        return None
    except Exception:
        return None


def _collect_arctic_utts(root: Path) -> Dict[str, Dict[str, Tuple[Path, str]]]:
    """
    Scan an ARCTIC-style root: <root>/<speaker>/wav/<utt_id>.wav
    (and optional <root>/<speaker>/transcript/<utt_id>.txt).
    Returns {speaker: {utt_id: (wav_path, transcript)}}.
    """
    speakers: Dict[str, Dict[str, Tuple[Path, str]]] = {}
    if not root.is_dir():
        return speakers
    for spk_dir in sorted(root.iterdir()):
        if not spk_dir.is_dir():
            continue
        wav_dir = spk_dir / "wav"
        if not wav_dir.is_dir():
            # Allow flat speaker folder containing wavs directly
            wavs = sorted(p for p in spk_dir.iterdir() if p.suffix.lower() in AUDIO_EXTS)
            if not wavs:
                continue
            wav_dir = spk_dir
        tx_dir = spk_dir / "transcript"
        utts: Dict[str, Tuple[Path, str]] = {}
        for wav_path in sorted(wav_dir.iterdir()):
            if wav_path.suffix.lower() not in AUDIO_EXTS:
                continue
            utt_id = wav_path.stem
            text = ""
            tx_path = tx_dir / f"{utt_id}.txt"
            if tx_path.is_file():
                text = tx_path.read_text(encoding="utf-8", errors="ignore").strip()
            utts[utt_id] = (wav_path.resolve(), text)
        if utts:
            speakers[spk_dir.name] = utts
    return speakers


def prepare_l2_arctic(args: argparse.Namespace, rng: random.Random) -> List[dict]:
    l2_root = Path(args.l2_arctic_dir).resolve()
    cmu_root = Path(args.cmu_arctic_dir).resolve()
    out_audio_dir = Path(args.output_dir).resolve() / "audio"

    l2_spks = _collect_arctic_utts(l2_root)
    cmu_spks = _collect_arctic_utts(cmu_root)
    if not l2_spks:
        raise FileNotFoundError(f"No speaker WAV folders found under --l2-arctic-dir {l2_root}")
    if not cmu_spks:
        raise FileNotFoundError(f"No neutral speaker WAV folders found under --cmu-arctic-dir {cmu_root}")

    accent_filter = set(a.strip().lower() for a in args.accents.split(",") if a.strip()) if args.accents else None
    neutral_cache: Dict[Tuple[str, str], Tuple[Path, float]] = {}

    # Index/export neutral CMU ARCTIC utterances first
    neutral_by_utt: Dict[str, List[Tuple[str, Path, float, str]]] = defaultdict(list)
    neutral_by_spk: Dict[str, List[Tuple[str, Path]]] = defaultdict(list)
    for spk, utts in cmu_spks.items():
        for utt_id, (wav_path, text) in utts.items():
            if args.copy_audio:
                dst = out_audio_dir / "neutral" / spk / f"{utt_id}.wav"
                dur = normalize_and_export(wav_path, dst, sr=args.sr, min_sec=args.min_sec, max_sec=args.max_sec)
                final_path = dst
            else:
                dur = inspect_duration(wav_path, args.min_sec, args.max_sec)
                final_path = wav_path
            if dur is None:
                continue
            neutral_cache[(spk, utt_id)] = (final_path, dur)
            neutral_by_utt[utt_id].append((spk, final_path, dur, text))
            neutral_by_spk[spk].append((utt_id, final_path))

    records: List[dict] = []
    for spk, utts in l2_spks.items():
        accent = L2_ARCTIC_ACCENTS.get(spk.upper(), "l2-english")
        if accent_filter and accent not in accent_filter:
            continue
        for utt_id, (src_wav, src_text) in utts.items():
            candidates = neutral_by_utt.get(utt_id)
            if not candidates:
                continue
            if args.copy_audio:
                dst_src = out_audio_dir / "accented" / spk / f"{utt_id}.wav"
                src_dur = normalize_and_export(src_wav, dst_src, sr=args.sr, min_sec=args.min_sec, max_sec=args.max_sec)
                final_src = dst_src
            else:
                src_dur = inspect_duration(src_wav, args.min_sec, args.max_sec)
                final_src = src_wav
            if src_dur is None:
                continue

            # Pair with one or all neutral CMU speakers reading the same sentence
            chosen = candidates if args.all_speaker_pairs else [rng.choice(candidates)]
            for tgt_spk, tgt_wav, tgt_dur, tgt_text in chosen:
                spk_pool = neutral_by_spk[tgt_spk]
                other_prompts = [p for uid, p in spk_pool if uid != utt_id]
                prompt_wav = rng.choice(other_prompts) if other_prompts else tgt_wav
                records.append({
                    "id": f"{spk}_{utt_id}->{tgt_spk}",
                    "source_wav": str(final_src),
                    "target_wav": str(tgt_wav),
                    "prompt_wav": str(prompt_wav),
                    "text": src_text or tgt_text,
                    "source_speaker": spk,
                    "target_speaker": tgt_spk,
                    "source_accent": accent,
                    "target_accent": "en-us",
                    "duration_sec": tgt_dur,
                    "paired": True,
                })
    return records


def _parse_vctk_speaker_info(vctk_root: Path) -> Dict[str, str]:
    info_path = vctk_root / "speaker-info.txt"
    accents: Dict[str, str] = {}
    if not info_path.is_file():
        return accents
    for line in info_path.read_text(encoding="utf-8", errors="ignore").splitlines()[1:]:
        parts = line.split()
        if len(parts) >= 4:
            spk = parts[0]
            if not spk.startswith("p") and not spk.startswith("s"):
                spk = f"p{spk}"
            accents[spk] = parts[3].lower()
    return accents


def prepare_vctk(args: argparse.Namespace, rng: random.Random) -> List[dict]:
    vctk_root = Path(args.vctk_dir).resolve()
    wav_root = vctk_root / "wav48_silence_trimmed"
    if not wav_root.is_dir():
        wav_root = vctk_root / "wav48"
    if not wav_root.is_dir():
        raise FileNotFoundError(f"Expected wav48_silence_trimmed/ or wav48/ under {vctk_root}")

    spk_accents = _parse_vctk_speaker_info(vctk_root)
    target_accents = set(a.strip().lower() for a in args.target_accents.split(",") if a.strip())
    source_accents = set(a.strip().lower() for a in args.accents.split(",") if a.strip()) if args.accents else None
    out_audio_dir = Path(args.output_dir).resolve() / "audio"

    # Collect speakers -> {utt_num: path}
    by_spk: Dict[str, Dict[str, Tuple[Path, float]]] = defaultdict(dict)
    for spk_dir in sorted(wav_root.iterdir()):
        if not spk_dir.is_dir():
            continue
        spk = spk_dir.name
        for p in sorted(spk_dir.iterdir()):
            if p.suffix.lower() not in AUDIO_EXTS:
                continue
            # Prefer mic1 in VCTK 0.92
            if "mic2" in p.name:
                continue
            parts = p.stem.split("_")
            utt_num = parts[1] if len(parts) >= 2 else p.stem
            if args.copy_audio:
                dst = out_audio_dir / "vctk" / spk / f"{utt_num}.wav"
                dur = normalize_and_export(p, dst, sr=args.sr, min_sec=args.min_sec, max_sec=args.max_sec)
                final_p = dst
            else:
                dur = inspect_duration(p, args.min_sec, args.max_sec)
                final_p = p.resolve()
            if dur is not None:
                by_spk[spk][utt_num] = (final_p, dur)

    target_spks = [s for s in by_spk if spk_accents.get(s, "american") in target_accents]
    if not target_spks:
        target_spks = sorted(by_spk.keys())

    # Index target utterances by utt_num for parallel pairs (e.g. VCTK shared sentences 001..024)
    target_by_utt: Dict[str, List[Tuple[str, Path, float]]] = defaultdict(list)
    for spk in target_spks:
        for utt_num, (p, dur) in by_spk[spk].items():
            target_by_utt[utt_num].append((spk, p, dur))

    records: List[dict] = []
    # 1. Parallel pairs across accents when shared utterance numbers exist
    for spk, utts in by_spk.items():
        acc = spk_accents.get(spk, "unknown")
        if spk in target_spks:
            continue
        if source_accents and acc not in source_accents:
            continue
        for utt_num, (src_p, _src_dur) in utts.items():
            tgt_cands = target_by_utt.get(utt_num)
            if not tgt_cands:
                continue
            tgt_spk, tgt_p, tgt_dur = rng.choice(tgt_cands)
            other_prompts = [p for uid, (p, _) in by_spk[tgt_spk].items() if uid != utt_num]
            prompt_p = rng.choice(other_prompts) if other_prompts else tgt_p
            records.append({
                "id": f"vctk_{spk}_{utt_num}->{tgt_spk}",
                "source_wav": str(src_p),
                "target_wav": str(tgt_p),
                "prompt_wav": str(prompt_p),
                "text": "",
                "source_speaker": spk,
                "target_speaker": tgt_spk,
                "source_accent": acc,
                "target_accent": spk_accents.get(tgt_spk, "american"),
                "duration_sec": tgt_dur,
                "paired": True,
            })

    # 2. Target-conditioned clean neutral utterances from target speakers (regularization + coverage)
    for spk in target_spks:
        utts = list(by_spk[spk].items())
        for utt_num, (tgt_p, tgt_dur) in utts:
            other_prompts = [p for uid, (p, _) in utts if uid != utt_num]
            prompt_p = rng.choice(other_prompts) if other_prompts else tgt_p
            records.append({
                "id": f"vctk_neutral_{spk}_{utt_num}",
                "source_wav": str(tgt_p),
                "target_wav": str(tgt_p),
                "prompt_wav": str(prompt_p),
                "text": "",
                "source_speaker": spk,
                "target_speaker": spk,
                "source_accent": spk_accents.get(spk, "american"),
                "target_accent": spk_accents.get(spk, "american"),
                "duration_sec": tgt_dur,
                "paired": False,
            })
    return records


def prepare_neutral_dir(args: argparse.Namespace, rng: random.Random) -> List[dict]:
    root = Path(args.audio_dir).resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"Audio directory not found: {root}")
    out_audio_dir = Path(args.output_dir).resolve() / "audio"

    by_spk: Dict[str, List[Tuple[str, Path, float]]] = defaultdict(list)
    for p in sorted(root.rglob("*")):
        if not p.is_file() or p.suffix.lower() not in AUDIO_EXTS:
            continue
        spk = p.parent.name if p.parent != root else "neutral_spk"
        if args.copy_audio:
            dst = out_audio_dir / spk / f"{p.stem}.wav"
            dur = normalize_and_export(p, dst, sr=args.sr, min_sec=args.min_sec, max_sec=args.max_sec)
            final_p = dst
        else:
            dur = inspect_duration(p, args.min_sec, args.max_sec)
            final_p = p.resolve()
        if dur is not None:
            by_spk[spk].append((p.stem, final_p, dur))

    records: List[dict] = []
    for spk, items in by_spk.items():
        for utt_id, wav_p, dur in items:
            others = [p for uid, p, _ in items if uid != utt_id]
            prompt_p = rng.choice(others) if others else wav_p
            records.append({
                "id": f"{spk}_{utt_id}",
                "source_wav": str(wav_p),
                "target_wav": str(wav_p),
                "prompt_wav": str(prompt_p),
                "text": "",
                "source_speaker": spk,
                "target_speaker": spk,
                "source_accent": "en-us",
                "target_accent": "en-us",
                "duration_sec": dur,
                "paired": False,
            })
    return records


def prepare_hf_dataset(args: argparse.Namespace, rng: random.Random) -> List[dict]:
    try:
        from datasets import Audio, load_dataset
    except ImportError as exc:
        raise RuntimeError(
            "HuggingFace mode requires the `datasets` package. Install it with: pip install datasets"
        ) from exc

    out_audio_dir = Path(args.output_dir).resolve() / "audio" / "hf"
    out_audio_dir.mkdir(parents=True, exist_ok=True)

    ds = load_dataset(args.hf_dataset, args.hf_config, split=args.hf_split, streaming=args.hf_streaming)
    ds = ds.cast_column(args.hf_audio_col, Audio(sampling_rate=args.sr))

    by_spk: Dict[str, List[Tuple[str, Path, float, str, str]]] = defaultdict(list)
    count = 0
    for idx, row in enumerate(ds):
        if args.max_samples and count >= args.max_samples:
            break
        audio = row[args.hf_audio_col]
        arr = np.asarray(audio["array"], dtype=np.float32)
        if arr.ndim > 1:
            arr = arr.mean(axis=-1)
        dur = len(arr) / float(args.sr)
        if dur < args.min_sec or dur > args.max_sec:
            continue
        spk = str(row.get(args.hf_speaker_col, "spk0"))
        accent = str(row.get(args.hf_accent_col, "en-us")).lower()
        text = str(row.get(args.hf_text_col, ""))
        wav_path = out_audio_dir / spk / f"{idx:06d}.wav"
        wav_path.parent.mkdir(parents=True, exist_ok=True)
        rms = float(np.sqrt(np.mean(arr * arr)) + 1e-8)
        gain = min((10.0 ** (-20.0 / 20.0)) / rms, 0.95 / max(float(np.max(np.abs(arr))), 1e-6))
        sf.write(str(wav_path), np.clip(arr * gain, -0.99, 0.99), args.sr, subtype="PCM_16")
        by_spk[spk].append((f"{idx:06d}", wav_path.resolve(), round(dur, 3), text, accent))
        count += 1

    records: List[dict] = []
    for spk, items in by_spk.items():
        for utt_id, wav_p, dur, text, accent in items:
            others = [p for uid, p, _, _, _ in items if uid != utt_id]
            prompt_p = rng.choice(others) if others else wav_p
            records.append({
                "id": f"hf_{spk}_{utt_id}",
                "source_wav": str(wav_p),
                "target_wav": str(wav_p),
                "prompt_wav": str(prompt_p),
                "text": text,
                "source_speaker": spk,
                "target_speaker": spk,
                "source_accent": accent,
                "target_accent": "en-us",
                "duration_sec": dur,
                "paired": False,
            })
    return records


def write_splits(records: List[dict], output_dir: Path, val_ratio: float, seed: int) -> dict:
    if not records:
        raise RuntimeError("No valid training records were generated. Check dataset paths and duration filters.")

    rng = random.Random(seed)
    rng.shuffle(records)
    n_val = max(1, int(round(len(records) * val_ratio))) if len(records) >= 5 else 0
    val_records = records[:n_val]
    train_records = records[n_val:] if n_val > 0 else records

    output_dir.mkdir(parents=True, exist_ok=True)
    train_path = output_dir / "train.jsonl"
    val_path = output_dir / "val.jsonl"

    with train_path.open("w", encoding="utf-8") as f:
        for r in train_records:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    with val_path.open("w", encoding="utf-8") as f:
        for r in val_records:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    accent_counts: Dict[str, int] = defaultdict(int)
    for r in records:
        accent_counts[r["source_accent"]] += 1

    stats = {
        "totalRecords": len(records),
        "trainRecords": len(train_records),
        "valRecords": len(val_records),
        "pairedRecords": sum(1 for r in records if r.get("paired")),
        "totalTargetHours": round(sum(r["duration_sec"] for r in records) / 3600.0, 3),
        "sourceAccents": dict(sorted(accent_counts.items())),
        "trainManifest": str(train_path),
        "valManifest": str(val_path),
    }
    (output_dir / "dataset_stats.json").write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8")
    return stats


def main() -> int:
    ap = argparse.ArgumentParser(description="Prepare English Accent Neutralization datasets for Seed-VC LoRA")
    ap.add_argument("--mode", choices=["l2-arctic", "vctk", "dir", "hf"], required=True)
    ap.add_argument("--output-dir", required=True, help="Directory to write train.jsonl, val.jsonl, and optional resampled audio")
    ap.add_argument("--sr", type=int, default=22050, help="Target sample rate (Seed-VC fast/clarity/v2 use 22050)")
    ap.add_argument("--min-sec", type=float, default=1.5, help="Minimum utterance duration in seconds")
    ap.add_argument("--max-sec", type=float, default=12.0, help="Maximum utterance duration in seconds")
    ap.add_argument("--val-ratio", type=float, default=0.05, help="Validation split ratio")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--copy-audio", action="store_true", help="Trim silence, normalize loudness, and write 22.05kHz PCM_16 copies into output-dir/audio")

    # l2-arctic
    ap.add_argument("--l2-arctic-dir", help="Root of L2-ARCTIC (contains ASI/, BWC/, YBAA/, ...)")
    ap.add_argument("--cmu-arctic-dir", help="Root of neutral CMU ARCTIC (contains cmu_us_bdl_arctic/, cmu_us_slt_arctic/, ...)")
    ap.add_argument("--all-speaker-pairs", action="store_true", help="Emit pairs for every CMU ARCTIC neutral speaker instead of 1 random speaker per utterance")
    ap.add_argument("--accents", default="", help="Comma-separated L1 source accents to include (default: all)")

    # vctk
    ap.add_argument("--vctk-dir", help="Root of VCTK-Corpus (contains wav48_silence_trimmed/ and speaker-info.txt)")
    ap.add_argument("--target-accents", default="american,english", help="Comma-separated VCTK target neutral accents")

    # dir
    ap.add_argument("--audio-dir", help="Local directory of clean neutral English WAV/FLAC files")

    # hf
    ap.add_argument("--hf-dataset", default="ylacombe/vctk", help="HuggingFace dataset ID")
    ap.add_argument("--hf-config", default=None, help="Optional HuggingFace dataset config name")
    ap.add_argument("--hf-split", default="train", help="HuggingFace dataset split")
    ap.add_argument("--hf-streaming", action="store_true", help="Stream HuggingFace dataset without full download")
    ap.add_argument("--hf-audio-col", default="audio")
    ap.add_argument("--hf-speaker-col", default="speaker_id")
    ap.add_argument("--hf-accent-col", default="accent")
    ap.add_argument("--hf-text-col", default="text")
    ap.add_argument("--max-samples", type=int, default=5000, help="Maximum samples to extract in hf mode")

    args = ap.parse_args()
    rng = random.Random(args.seed)

    if args.mode == "l2-arctic":
        if not args.l2_arctic_dir or not args.cmu_arctic_dir:
            ap.error("--mode l2-arctic requires --l2-arctic-dir and --cmu-arctic-dir")
        records = prepare_l2_arctic(args, rng)
    elif args.mode == "vctk":
        if not args.vctk_dir:
            ap.error("--mode vctk requires --vctk-dir")
        records = prepare_vctk(args, rng)
    elif args.mode == "dir":
        if not args.audio_dir:
            ap.error("--mode dir requires --audio-dir")
        records = prepare_neutral_dir(args, rng)
    else:
        records = prepare_hf_dataset(args, rng)

    stats = write_splits(records, Path(args.output_dir).resolve(), val_ratio=args.val_ratio, seed=args.seed)
    print(json.dumps(stats, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
