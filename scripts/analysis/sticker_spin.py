#!/usr/bin/env python3
"""Measure spin from a ball that carries one metallic sticker. Offline only.

Why this exists: ``replay_spin_dechirp.py`` and the production estimator look
for a slow brightness wobble. Indoors, the echo that bounces off the floor
makes a wobble in the same 1,500-11,000 RPM band, so they report the bounce.

A sticker gives a different mark. It sweeps past the radar once per turn, and
its surface speed spreads the echo by up to about 2 kHz. The floor bounce
stays within a few hundred Hz of the ball tone. So this tool:

1. removes the ball tone and everything within ``BOUNCE_CUTOFF_HZ`` of it;
2. builds the echo that one sticker would make at each RPM and start angle;
3. reports the best match, its score, and whether the score passes the gate.

STATUS: tuned on simulated sticker echoes added to real no-sticker captures.
It has not been checked against real sticker shots or a reference monitor.

Usage:
    uv run --no-sync python scripts/analysis/sticker_spin.py SESSION.jsonl [--first 5 --last 14]
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import numpy as np
from scipy.special import j1

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from replay_spin_dechirp import (  # noqa: E402  pylint: disable=wrong-import-position
    MIN_USABLE_MS,
    SAMPLE_RATE,
    STFT_WINDOW,
    WAVELENGTH_M,
    dechirp,
    track_carrier,
)

from openflight.spin_estimate import calculated_spin_rpm  # noqa: E402  pylint: disable=C0413

BALL_RADIUS_M = 0.0213
STICKER_DIAMETER_M = 0.009
BOUNCE_CUTOFF_HZ = 300.0
MAX_SIDEBAND_HZ = 3000.0
DECIMATION = 3
EDGE_SAMPLES = 60  # drop filter edge effects at both ends
SEGMENTS = 3  # sticker gain may drift between thirds of the flight
RPM_GRID = np.arange(1500.0, 11001.0, 50.0)
START_ANGLES = np.arange(24) * 2 * np.pi / 24
# 95th percentile of the score on 52 real no-sticker shots (2027-01-01).
SCORE_GATE = 0.129


@dataclass(frozen=True)
class StickerSpin:
    """Best sticker match for one capture."""

    rpm: float
    score: float  # fraction of the leftover echo that the match explains

    @property
    def passes_gate(self) -> bool:
        return self.score > SCORE_GATE


def sticker_echo(angle: np.ndarray, diameter_m: float = STICKER_DIAMETER_M) -> np.ndarray:
    """Sticker echo relative to the ball echo; angle 0 faces the radar."""
    facing = np.cos(angle)
    aperture = 2 * np.pi * diameter_m / WAVELENGTH_M * np.abs(np.sin(angle)) + 1e-9
    gain = np.where(facing > 0, facing * np.abs(2 * j1(aperture) / aperture), 0.0)
    return gain * np.exp(1j * 4 * np.pi * BALL_RADIUS_M / WAVELENGTH_M * (facing - 1))


def _band(signal: np.ndarray, rate_hz: float, low_hz: float, high_hz: float) -> np.ndarray:
    offsets = np.abs(np.fft.fftfreq(signal.shape[-1], 1 / rate_hz))
    keep = (offsets >= low_hz) & (offsets < high_hz)
    return np.fft.ifft(np.fft.fft(signal) * keep)


def estimate_sticker_spin(
    i_samples: list[float],
    q_samples: list[float],
    ball_speed_mph: float,
    ball_timestamp_ms: float,
) -> Optional[StickerSpin]:
    """Return the best sticker match, or None when the ball track is too short."""
    i_values, q_values = np.asarray(i_samples, float), np.asarray(q_samples, float)
    iq = (i_values - i_values.mean()) + 1j * (q_values - q_values.mean())
    onset = max(0, int(ball_timestamp_ms * SAMPLE_RATE / 1000))
    if not iq.any():
        return None
    track = track_carrier(iq, ball_speed_mph, onset)
    if track is None or track.usable_ms < MIN_USABLE_MS:
        return None

    baseband = dechirp(iq, track)
    # The track runs up to one STFT window past the net hit. That cliff makes one
    # wide burst, which looks like a slow sticker, so cut it off.
    baseband = baseband[:-STFT_WINDOW]
    # Mirror the ends before the FFT filter. Without this, the jump between the
    # last and first sample rings into the leftover echo and looks like a burst.
    size = len(baseband)
    mirrored = np.concatenate([baseband, baseband[::-1]])
    ball = _band(mirrored, SAMPLE_RATE, 0.0, BOUNCE_CUTOFF_HZ)[:size]
    leftover = _band(mirrored, SAMPLE_RATE, BOUNCE_CUTOFF_HZ, MAX_SIDEBAND_HZ)[:size]
    leftover = leftover * np.exp(-1j * np.angle(ball))
    leftover = leftover[EDGE_SAMPLES:-EDGE_SAMPLES:DECIMATION]
    typical = np.sqrt(np.median(np.abs(leftover) ** 2))
    if typical <= 0:
        return None
    leftover = leftover / typical
    leftover = leftover / np.maximum(1.0, np.abs(leftover) / 4.0)  # tame single bursts

    rate = SAMPLE_RATE / DECIMATION
    time_s = np.arange(len(leftover)) / rate
    parts = np.array_split(np.arange(len(leftover)), SEGMENTS)
    scores = np.zeros(len(RPM_GRID))
    for index, rpm in enumerate(RPM_GRID):
        echo = sticker_echo(START_ANGLES[:, None] + 2 * np.pi * rpm / 60 * time_s[None])
        echo = _band(echo, rate, BOUNCE_CUTOFF_HZ, MAX_SIDEBAND_HZ)
        matched = sum(
            np.abs((echo[:, part].conj() * leftover[part]).sum(axis=1)) ** 2
            / ((np.abs(echo[:, part]) ** 2).sum(axis=1) + 1e-9)
            for part in parts
        )
        scores[index] = matched.max()
    best = int(scores.argmax())
    total = float((np.abs(leftover) ** 2).sum())
    return StickerSpin(rpm=float(RPM_GRID[best]), score=float(scores[best]) / total)


def load_shots(path: Path) -> list[tuple[dict, dict]]:
    """Pair each shot with its raw capture by shot number, not by position."""
    shots, captures = {}, {}
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            entry = json.loads(line)
            target = {"shot_detected": shots, "rolling_buffer_capture": captures}.get(entry["type"])
            if target is not None:
                target[entry["shot_number"]] = entry
    return [(shots[n], captures[n]) for n in sorted(shots) if n in captures]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("session", type=Path)
    parser.add_argument("--first", type=int, default=1, help="First shot number")
    parser.add_argument("--last", type=int, default=10**9, help="Last shot number")
    args = parser.parse_args()

    print("shot club        ball_mph  screen_rpm  sticker_rpm  score  gate  calculated_rpm")
    for shot, capture in load_shots(args.session):
        if not args.first <= shot["shot_number"] <= args.last:
            continue
        speed = capture["ball_speed_mph"]
        found = estimate_sticker_spin(
            capture["i_samples"], capture["q_samples"], speed, capture["ball_timestamp_ms"]
        )
        calculated = calculated_spin_rpm(speed, shot.get("launch_angle_vertical"))
        sticker = (
            f"{found.rpm:11.0f}  {found.score:5.3f}  {'PASS' if found.passes_gate else '-':4}"
            if found
            else f"{'no track':>11}  {'':5}  {'-':4}"
        )
        print(
            f"{shot['shot_number']:4d} {str(shot.get('club')):10} {speed:9.1f}"
            f"  {shot.get('spin_rpm') or 0:10.0f}  {sticker}  {calculated or 0:14.0f}"
        )


if __name__ == "__main__":
    main()
