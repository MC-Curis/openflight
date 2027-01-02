"""Tests for the offline sticker spin tool (simulated echoes only)."""

import json
import sys
from pathlib import Path

import numpy as np
import pytest
from spin_synth import synth_capture

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts" / "analysis"))

from sticker_spin import (  # noqa: E402  pylint: disable=wrong-import-position
    SAMPLE_RATE,
    estimate_sticker_spin,
    load_shots,
    sticker_echo,
)

ONSET_MS = 8.0
SPEED_MPH = 105.0


def _capture(rpm, strength, bounce_hz=80.0):
    """One ball with a strong floor-bounce wobble, plus an optional sticker."""
    i_samples, q_samples = synth_capture(
        rpm=0, ball_speed_mph=SPEED_MPH, am_depth=0.0, fm_dev_hz=0.0,
        onset_ms=ONSET_MS, visible_ms=58.0, amplitude=300.0, noise_rms=0.0,
    )  # fmt: skip
    ball = (np.array(i_samples) - 2048) + 1j * (np.array(q_samples) - 2048)
    time_s = np.arange(len(ball)) / SAMPLE_RATE - ONSET_MS / 1000
    ball = ball * (1 + 0.5 * np.sin(2 * np.pi * bounce_hz * time_s))
    ball = ball * (1 + strength * sticker_echo(np.pi + 2 * np.pi * rpm / 60 * time_s))
    rng = np.random.default_rng(3)
    return (
        (2048 + ball.real + rng.normal(0, 8, len(ball))).tolist(),
        (2048 + ball.imag + rng.normal(0, 8, len(ball))).tolist(),
    )


@pytest.mark.parametrize("rpm", [3000, 5500, 7200, 9000])
def test_finds_sticker_spin_under_floor_bounce(rpm):
    found = estimate_sticker_spin(*_capture(rpm, 0.5), SPEED_MPH, ONSET_MS)
    assert found.passes_gate
    assert found.rpm == pytest.approx(rpm, rel=0.05)


def test_floor_bounce_without_sticker_does_not_pass():
    found = estimate_sticker_spin(*_capture(7000, 0.0), SPEED_MPH, ONSET_MS)
    assert not found.passes_gate


def test_no_ball_gives_no_answer():
    flat = [2048.0] * 4096
    assert estimate_sticker_spin(flat, flat, SPEED_MPH, ONSET_MS) is None


def test_load_shots_pairs_by_number_and_skips_missing_captures(tmp_path):
    entries = [
        {"type": "shot_detected", "shot_number": 1},
        {"type": "shot_detected", "shot_number": 2},
        {"type": "rolling_buffer_capture", "shot_number": 2, "tag": "b"},
    ]
    log = tmp_path / "session.jsonl"
    log.write_text("\n".join(json.dumps(entry) for entry in entries))
    pairs = load_shots(log)
    assert [(s["shot_number"], c["tag"]) for s, c in pairs] == [(2, "b")]
