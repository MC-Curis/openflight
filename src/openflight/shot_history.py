"""Persistent shot history: every finished shot, kept across restarts.

The live session lives in memory and is gone after a restart. The session
JSONL files keep everything, but also carry megabytes of raw I/Q per session,
so reading them back for a chart is slow. This store keeps one small row per
shot in SQLite instead.

Rows are keyed by the shot's ``timestamp``, the id the UI and the phone apps
already use. A deleted shot leaves a tombstone, so neither a late enrichment
result nor a re-import of old session logs can bring it back.
"""

from __future__ import annotations

import json
import logging
import math
import os
import sqlite3
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Union

logger = logging.getLogger(__name__)

DEFAULT_SHOT_HISTORY_PATH = Path.home() / ".config" / "openflight" / "shot_history.db"
SHOT_HISTORY_PATH_ENV = "OPENFLIGHT_SHOT_HISTORY_PATH"
IN_MEMORY = ":memory:"

# Bulky or session-only fields, which the session log keeps.
_UNSAVED_FIELDS = frozenset(
    {"ts", "type", "readings", "readings_count", "spin_candidates", "camera_replay", "pipeline_ms"}
)

_SCHEMA_VERSION = 1
_SCHEMA = """
CREATE TABLE IF NOT EXISTS shots (
    timestamp TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL DEFAULT '',
    club TEXT NOT NULL DEFAULT '',
    ball_speed_mph REAL,
    carry_yards REAL,
    direction_deg REAL,
    payload TEXT,
    deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS shots_by_profile ON shots (profile_id, timestamp);
"""


def resolve_shot_history_path(path: Union[str, Path, None] = None) -> Path:
    """Constructor argument, then ``OPENFLIGHT_SHOT_HISTORY_PATH``, then the user default."""
    if path is not None and str(path).strip():
        return Path(path).expanduser()
    env_path = (os.environ.get(SHOT_HISTORY_PATH_ENV) or "").strip()
    if env_path:
        return Path(env_path).expanduser()
    return DEFAULT_SHOT_HISTORY_PATH


def _finite(value: Any) -> Optional[float]:
    """``value`` as a float, or None when it is not a usable number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


def measured_direction_deg(shot: Dict[str, Any]) -> Optional[float]:
    """Start direction (+ is right), or None when it was not measured.

    Builds without a horizontal radar fill in a neutral 0.0 marked
    ``estimated``. Plotting that would draw a perfectly straight shot nobody hit.
    """
    if shot.get("launch_angle_horizontal_source") == "estimated":
        return None
    return _finite(shot.get("launch_angle_horizontal"))


def shown_carry_yards(shot: Dict[str, Any]) -> Optional[float]:
    """The carry the Live screen shows: spin-adjusted when there is one."""
    adjusted = _finite(shot.get("carry_spin_adjusted"))
    return adjusted if adjusted is not None else _finite(shot.get("estimated_carry_yards"))


class ShotHistoryStore:
    """Append, delete, and list finished shots.

    Writes never raise into the shot pipeline: a full or read-only disk must
    not stop a shot from reaching the screen. Failures are logged and reported
    through the return value.
    """

    def __init__(self, path: Union[str, Path, None] = None):
        self.path: Union[str, Path] = (
            IN_MEMORY if path == IN_MEMORY else resolve_shot_history_path(path)
        )
        # Shots arrive on the finalization worker, reads on Flask threads.
        self._lock = threading.Lock()
        self._connection = self._open()

    @property
    def is_persistent(self) -> bool:
        """False when rows only live in memory (mock mode, or an unusable disk)."""
        return self.path != IN_MEMORY

    # -- mutations -----------------------------------------------------

    def record(self, shot: Dict[str, Any]) -> bool:
        """Save one finished shot. False when it was unusable, known, or deleted."""
        timestamp = str(shot.get("timestamp") or "").strip()
        if not timestamp:
            return False
        payload = {key: value for key, value in shot.items() if key not in _UNSAVED_FIELDS}
        try:
            row = (
                timestamp,
                str(shot.get("profile_id") or ""),
                str(shot.get("club") or ""),
                _finite(shot.get("ball_speed_mph")),
                shown_carry_yards(shot),
                measured_direction_deg(shot),
                json.dumps(payload),
            )
            with self._lock, self._connection:
                cursor = self._connection.execute(
                    "INSERT OR IGNORE INTO shots (timestamp, profile_id, club, ball_speed_mph,"
                    " carry_yards, direction_deg, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    row,
                )
            return cursor.rowcount == 1
        except (sqlite3.Error, TypeError, ValueError) as error:
            logger.error("[history] could not save shot %s: %s", timestamp, error)
            return False

    def delete(self, timestamp: str) -> bool:
        """Forget one shot for good, even if it is recorded or imported later."""
        try:
            with self._lock, self._connection:
                self._connection.execute(
                    "INSERT INTO shots (timestamp, deleted) VALUES (?, 1)"
                    " ON CONFLICT (timestamp) DO UPDATE SET deleted = 1, payload = NULL",
                    (timestamp,),
                )
            return True
        except sqlite3.Error as error:
            logger.error("[history] could not delete shot %s: %s", timestamp, error)
            return False

    def close(self) -> None:
        """Release the database file."""
        with self._lock:
            self._connection.close()

    # -- reads ---------------------------------------------------------

    def list_shots(self, profile_id: str) -> List[Dict[str, Any]]:
        """One profile's shots, oldest first, with only what a chart needs."""
        with self._lock:
            rows = self._connection.execute(
                "SELECT timestamp, club, ball_speed_mph, carry_yards, direction_deg FROM shots"
                " WHERE profile_id = ? AND deleted = 0 AND carry_yards IS NOT NULL"
                " ORDER BY timestamp",
                (profile_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    # -- opening -------------------------------------------------------

    def _open(self) -> sqlite3.Connection:
        if self.path == IN_MEMORY:
            return self._connect(IN_MEMORY)
        path = Path(self.path)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            try:
                return self._connect(path)
            except sqlite3.OperationalError:
                raise
            except sqlite3.DatabaseError as error:
                # Not a database any more, e.g. after power was cut mid-write.
                # Keep the file for rescue and start a new one.
                aside = path.with_name(f"{path.name}.damaged-{datetime.now():%Y%m%d-%H%M%S}")
                logger.error("[history] %s is damaged (%s); moved to %s", path, error, aside)
                os.replace(path, aside)
                return self._connect(path)
        except (OSError, sqlite3.Error) as error:
            logger.error("[history] shots will NOT be saved, cannot open %s: %s", path, error)
            self.path = IN_MEMORY
            return self._connect(IN_MEMORY)

    @staticmethod
    def _connect(target: Union[str, Path]) -> sqlite3.Connection:
        connection = sqlite3.connect(target, check_same_thread=False, timeout=5.0)
        try:
            connection.row_factory = sqlite3.Row
            # The Pi is often switched off at the wall. FULL makes each saved
            # shot survive that; a few writes a minute cost nothing.
            connection.execute("PRAGMA synchronous = FULL")
            connection.executescript(_SCHEMA)
            connection.execute(f"PRAGMA user_version = {_SCHEMA_VERSION}")
            connection.commit()
        except sqlite3.Error:
            connection.close()
            raise
        return connection


def correct_direction_deg(direction_deg: float, phase_reference_rad: float) -> float:
    """Apply an IWR6843 horizontal phase reference to an angle logged without one.

    Same result as running the shot with
    ``--iwr6843-horizontal-phase-reference-rad``: the reference shifts the
    phase, and the phase is ``pi * sin(angle)``.
    """
    sine = math.sin(math.radians(direction_deg)) + phase_reference_rad / math.pi
    return math.degrees(math.asin(max(-1.0, min(1.0, sine))))


def import_session_log(
    store: ShotHistoryStore,
    path: Union[str, Path],
    *,
    phase_reference_rad: Optional[float] = None,
) -> Dict[str, int]:
    """Copy the real shots of one ``session_*.jsonl`` file into ``store``.

    Safe to run twice: known and deleted shots are skipped. Mock shots and
    unreadable lines (a cut-off last line is normal after a power cut) are
    skipped too.
    """
    counts = {"imported": 0, "skipped": 0}
    for shot in _logged_shots(path):
        direction = _finite(shot.get("launch_angle_horizontal"))
        if phase_reference_rad is not None and direction is not None:
            shot["launch_angle_horizontal"] = correct_direction_deg(direction, phase_reference_rad)
        imported = shot.get("mode") != "mock" and store.record(shot)
        counts["imported" if imported else "skipped"] += 1
    return counts


def _logged_shots(path: Union[str, Path]) -> Iterable[Dict[str, Any]]:
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            # Raw I/Q lines are huge; do not parse them just to drop them.
            if '"shot_detected"' not in line[:200]:
                continue
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                logger.warning("[history] skipped an unreadable line in %s", path)
                continue
            if entry.get("type") == "shot_detected":
                yield entry
