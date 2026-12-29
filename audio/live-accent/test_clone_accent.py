#!/usr/bin/env python3
"""Unit tests for Crisp Local Cloned-Voice Accent engine (ClauseVAD, flag-safe TTS, accent mapping)."""
import os
import stat
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import clone_accent as ca  # noqa: E402
from route_guard import RouteGuard, device_alive, stream_devices  # noqa: E402


class TestCloneAccent(unittest.TestCase):
    def test_resolve_accent_key(self) -> None:
        self.assertEqual(ca.resolve_accent_key("gb"), "gb")
        self.assertEqual(ca.resolve_accent_key("us-f"), "us-f")
        self.assertEqual(ca.resolve_accent_key("/path/to/en-gb-daniel.wav"), "gb")
        self.assertEqual(ca.resolve_accent_key("/path/to/en-au-karen.wav"), "au")
        self.assertEqual(ca.resolve_accent_key("/path/to/en-ie-moira.wav"), "ie")
        self.assertEqual(ca.resolve_accent_key("/path/to/neutral-en-us.wav"), "us")
        self.assertEqual(ca.resolve_accent_key(""), "us")

    def test_clause_vad_flushes_continuous_speech_at_max_cap(self) -> None:
        """Continuous speech with zero pauses MUST flush at max_clause_sec (no unbounded leak)."""
        sr = 16000
        vad = ca.ClauseVAD(sr=sr, pause_sec=0.35, min_clause_sec=0.30, max_clause_sec=2.0)
        chunk = np.full(320, 0.08, dtype=np.float32)  # 20 ms loud speech
        flushed = []
        for _ in range(120):  # 2.4 seconds continuous speech
            out = vad.push(chunk)
            if out is not None:
                flushed.append(out)
        self.assertGreaterEqual(len(flushed), 1, "Continuous speech never flushed at max_clause_sec")
        self.assertLessEqual(flushed[0].size, int(sr * 2.3))

    def test_clause_vad_adapts_to_steady_background_hum(self) -> None:
        """Steady moderate fan hum should raise adaptive noise floor and not trigger endless false clauses."""
        sr = 16000
        rng = np.random.default_rng(42)
        vad = ca.ClauseVAD(sr=sr, min_speech_rms=0.005, snr_mult=3.0, pause_sec=0.3, max_clause_sec=2.0)
        # Feed 2 seconds of steady 0.003 RMS hum (below min_speech_rms)
        flushed = []
        for _ in range(100):
            hum = rng.normal(0.0, 0.003, size=320).astype(np.float32)
            out = vad.push(hum)
            if out is not None:
                flushed.append(out)
        self.assertEqual(len(flushed), 0)

    def test_clause_vad_preserves_preroll_and_flushes_on_pause(self) -> None:
        sr = 16000
        vad = ca.ClauseVAD(sr=sr, pause_sec=0.30, min_clause_sec=0.30, max_clause_sec=4.5, preroll_sec=0.10)
        quiet = np.full(320, 0.0005, dtype=np.float32)
        speech = np.full(320, 0.10, dtype=np.float32)
        for _ in range(10):  # 200 ms quiet pre-roll
            self.assertIsNone(vad.push(quiet))
        for _ in range(25):  # 500 ms speech
            self.assertIsNone(vad.push(speech))
        emitted = None
        for _ in range(20):  # 400 ms pause
            emitted = vad.push(quiet)
            if emitted is not None:
                break
        self.assertIsNotNone(emitted)
        # Includes ~100 ms pre-roll + 500 ms speech + 300 ms trailing pause
        self.assertGreaterEqual(emitted.size, int(sr * 0.85))

    def test_say_fallback_uses_file_flag_against_dash_injection(self) -> None:
        """Text starting with '-' must be written to a 0600 file and passed via '-f', never as raw argv."""
        tts = ca.NativeAccentTTS(use_kokoro=False)  # force macOS say fallback path
        recorded_cmds = []

        def fake_run(cmd, **_kwargs):
            recorded_cmds.append(cmd)
            if cmd[0] == "/usr/bin/say":
                self.assertIn("-f", cmd)
                txt_path = cmd[cmd.index("-f") + 1]
                mode = stat.S_IMODE(os.stat(txt_path).st_mode)
                self.assertEqual(mode, 0o600)
                self.assertEqual(Path(txt_path).read_text(encoding="utf-8"), "--dangerous-flag hello")
            elif cmd[0] == "ffmpeg":
                out_wav = cmd[-1]
                ca._write_private_wav(out_wav, np.zeros(1600, dtype=np.float32), 16000)

        with mock.patch("subprocess.run", side_effect=fake_run):
            wav, _ms, eng = tts.synthesize_16k("--dangerous-flag hello", "us")
        self.assertEqual(eng, "say:Samantha")
        self.assertEqual(wav.size, 1600)
        self.assertEqual(len(recorded_cmds), 2)

    def test_private_wav_permissions(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            p = os.path.join(td, "secret.wav")
            ca._write_private_wav(p, np.zeros(800, dtype=np.float32), 16000)
            self.assertEqual(stat.S_IMODE(os.stat(p).st_mode), 0o600)

    def test_sample_fifo_and_resampler_roundtrip(self) -> None:
        fifo = ca.SampleFifo(max_samples=2000)
        fifo.push(np.ones(600, dtype=np.float32) * 0.5)
        self.assertEqual(fifo.available(), 600)
        got = fifo.pop_wait(400, timeout=0.05)
        self.assertIsNotNone(got)
        self.assertEqual(got.size, 400)
        padded = fifo.pop_nowait_padded(300)
        self.assertEqual(padded.size, 300)
        self.assertAlmostEqual(float(padded[0]), 0.5, places=5)
        self.assertAlmostEqual(float(padded[-1]), 0.0, places=5)

        r_down = ca.StreamingResampler1D(48000, 16000)
        r_up = ca.StreamingResampler1D(16000, 48000)
        t = np.arange(48000, dtype=np.float32) / 48000.0
        sig = 0.4 * np.sin(2.0 * np.pi * 440.0 * t)
        outs = [r_up.process(r_down.process(sig[i : i + 960])) for i in range(0, 48000, 960)]
        full = np.concatenate(outs)
        self.assertLess(abs(full.size - 48000), 64)
        max_step = float(np.max(np.abs(np.diff(full[4800:40000]))))
        self.assertLess(max_step, 0.045)

    def test_route_guard_ends_the_engine_when_audio_or_the_app_is_gone(self) -> None:
        now, parent = [0.0], [77]
        guard = RouteGuard(limit=3.0, clock=lambda: now[0], ppid=lambda: parent[0])
        now[0] = 2.9
        self.assertIsNone(guard.check(got_audio=False))
        self.assertIsNone(guard.check(got_audio=True))
        now[0] = 5.8
        self.assertIsNone(guard.check(got_audio=False))
        now[0] = 6.0
        self.assertEqual(guard.check(got_audio=False), "Input device stopped delivering audio")
        self.assertIsNone(guard.check(got_audio=True))
        parent[0] = 1
        self.assertEqual(guard.check(got_audio=True), "Parent process ended")

    def test_route_guard_ends_the_engine_when_a_device_is_unplugged(self) -> None:
        """macOS moves the stream to the default microphone, so audio keeps coming from the wrong device."""
        alive = {41: True, 42: True}
        with RouteGuard(devices=[41, 42], alive=alive.__getitem__, poll=0.005) as guard:
            time.sleep(0.05)
            self.assertIsNone(guard.check(got_audio=True))
            alive[41] = False
            time.sleep(0.05)
            self.assertEqual(guard.check(got_audio=True), "Audio device disconnected")

    def test_route_guard_ignores_one_failed_device_read(self) -> None:
        answers = iter([True, False] + [True] * 1000)
        with RouteGuard(devices=[41], alive=lambda _d: next(answers), poll=0.005) as guard:
            time.sleep(0.05)
            self.assertIsNone(guard.check(got_audio=True))

    def test_device_alive_reads_coreaudio(self) -> None:
        import sounddevice as sd

        self.assertFalse(device_alive(0x7FFFFFF0))
        self.assertTrue(callable(stream_devices) and hasattr(sd, "_libname"))


if __name__ == "__main__":
    unittest.main()
