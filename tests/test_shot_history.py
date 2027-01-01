"""Saved shot history: survives restarts, honours deletes, and never blocks a shot."""

import json
import runpy
import sqlite3
import threading
from datetime import datetime
from pathlib import Path

import pytest

import openflight.server as server_module
from openflight.launch_monitor import ClubType, Shot
from openflight.profiles import ProfileStore
from openflight.server import MockLaunchMonitor
from openflight.shot_history import (
    IN_MEMORY,
    ShotHistoryStore,
    correct_direction_deg,
    import_session_log,
    resolve_shot_history_path,
)

IMPORT_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "import_shot_history.py"


def _shot(second: int = 0, **overrides) -> dict:
    """One shot in the session log's shape."""
    shot = {
        "timestamp": f"2027-01-01T16:00:{second:02d}.123456",
        "profile_id": "mark",
        "club": "7-iron",
        "ball_speed_mph": 120.0,
        "estimated_carry_yards": 160.0,
        "carry_spin_adjusted": 165.5,
        "launch_angle_horizontal": 2.5,
        "launch_angle_horizontal_source": "radar",
        "mode": "rolling-buffer",
    }
    shot.update(overrides)
    return shot


@pytest.fixture(name="path")
def fixture_path(tmp_path):
    return tmp_path / "nested" / "shot_history.db"


@pytest.fixture(name="history")
def fixture_history(path):
    store = ShotHistoryStore(path)
    yield store
    store.close()


class TestStore:
    def test_shots_survive_a_restart(self, path):
        first = ShotHistoryStore(path)
        assert first.record(_shot()) is True
        first.close()

        second = ShotHistoryStore(path)
        assert second.is_persistent
        assert second.list_shots("mark") == [
            {
                "timestamp": "2027-01-01T16:00:00.123456",
                "club": "7-iron",
                "ball_speed_mph": 120.0,
                "carry_yards": 165.5,
                "direction_deg": 2.5,
            }
        ]
        second.close()

    def test_lists_only_the_asked_profile_oldest_first(self, history):
        history.record(_shot(2))
        history.record(_shot(1))
        history.record(_shot(3, profile_id="alex"))

        assert [shot["timestamp"][17:19] for shot in history.list_shots("mark")] == ["01", "02"]
        assert history.list_shots("nobody") == []

    def test_the_same_shot_is_saved_once(self, history):
        assert history.record(_shot()) is True
        assert history.record(_shot(carry_spin_adjusted=1.0)) is False
        assert [shot["carry_yards"] for shot in history.list_shots("mark")] == [165.5]

    def test_carry_falls_back_to_the_table_estimate(self, history):
        history.record(_shot(carry_spin_adjusted=None))
        assert history.list_shots("mark")[0]["carry_yards"] == 160.0

    @pytest.mark.parametrize(
        "overrides",
        [
            {"launch_angle_horizontal": None, "launch_angle_horizontal_source": None},
            {"launch_angle_horizontal": 0.0, "launch_angle_horizontal_source": "estimated"},
            {"launch_angle_horizontal": float("nan")},
        ],
    )
    def test_direction_is_empty_unless_it_was_measured(self, history, overrides):
        """A filled-in 0.0 must not be drawn as a perfectly straight shot."""
        history.record(_shot(**overrides))
        assert history.list_shots("mark")[0]["direction_deg"] is None

    def test_a_measured_zero_is_kept(self, history):
        history.record(_shot(launch_angle_horizontal=0.0))
        assert history.list_shots("mark")[0]["direction_deg"] == 0.0

    def test_keeps_the_full_shot_without_the_bulky_fields(self, history, path):
        history.record(_shot(spin_rpm=5900.0, readings=[1] * 50, camera_replay={"id": "x"}))
        with sqlite3.connect(path) as raw:
            payload = json.loads(raw.execute("SELECT payload FROM shots").fetchone()[0])
        assert payload["spin_rpm"] == 5900.0
        assert "readings" not in payload
        assert "camera_replay" not in payload

    def test_deleted_shot_stays_deleted(self, path):
        store = ShotHistoryStore(path)
        store.record(_shot())
        assert store.delete(_shot()["timestamp"]) is True
        assert store.list_shots("mark") == []
        store.close()

        again = ShotHistoryStore(path)
        assert again.record(_shot()) is False
        assert again.list_shots("mark") == []
        again.close()

    def test_delete_before_the_final_result_arrives(self, history):
        """Radar work can finish seconds after the player deleted the shot."""
        history.delete(_shot()["timestamp"])
        assert history.record(_shot()) is False
        assert history.list_shots("mark") == []

    @pytest.mark.parametrize("timestamp", [None, "", "  "])
    def test_rejects_a_shot_without_an_id(self, history, timestamp):
        assert history.record(_shot(timestamp=timestamp)) is False

    def test_unserializable_shot_is_refused_not_raised(self, history):
        assert history.record(_shot(inclinometer=object())) is False

    def test_parallel_writes_all_land(self, history):
        threads = [
            threading.Thread(target=history.record, args=(_shot(second),)) for second in range(20)
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        assert len(history.list_shots("mark")) == 20


class TestOpening:
    def test_path_precedence(self, monkeypatch, tmp_path):
        monkeypatch.setenv("OPENFLIGHT_SHOT_HISTORY_PATH", str(tmp_path / "env.db"))
        assert resolve_shot_history_path(tmp_path / "arg.db") == tmp_path / "arg.db"
        assert resolve_shot_history_path() == tmp_path / "env.db"
        monkeypatch.delenv("OPENFLIGHT_SHOT_HISTORY_PATH")
        assert resolve_shot_history_path().name == "shot_history.db"

    def test_damaged_file_is_set_aside_and_saving_goes_on(self, tmp_path):
        path = tmp_path / "shot_history.db"
        path.write_bytes(b"this is not a database" * 100)

        store = ShotHistoryStore(path)

        assert store.is_persistent
        assert store.record(_shot()) is True
        store.close()
        (kept,) = tmp_path.glob("*.damaged-*")
        assert kept.read_bytes().startswith(b"this is not a database")

    def test_unusable_location_falls_back_to_memory(self, tmp_path):
        blocker = tmp_path / "file"
        blocker.write_text("not a folder")

        store = ShotHistoryStore(blocker / "shot_history.db")

        assert store.is_persistent is False
        assert store.record(_shot()) is True
        assert len(store.list_shots("mark")) == 1

    def test_in_memory_store_writes_no_file(self, tmp_path, monkeypatch):
        monkeypatch.chdir(tmp_path)
        store = ShotHistoryStore(IN_MEMORY)
        store.record(_shot())
        assert list(tmp_path.iterdir()) == []


class TestImport:
    @staticmethod
    def _log(tmp_path, entries, tail="") -> Path:
        path = tmp_path / "session_20270101_120140_home.jsonl"
        lines = [json.dumps({"ts": "t", **entry}) for entry in entries]
        path.write_text("\n".join(lines) + "\n" + tail, encoding="utf-8")
        return path

    def test_imports_real_shots_once(self, history, tmp_path):
        log = self._log(
            tmp_path,
            [
                {"type": "session_start", "mode": "rolling-buffer"},
                {"type": "shot_detected", **_shot(1)},
                {"type": "rolling_buffer_capture", "i_samples": [0] * 10},
                {"type": "shot_detected", **_shot(2, mode="mock")},
                {"type": "shot_detected", **_shot(3)},
            ],
            tail='{"ts": "t", "type": "shot_detected", "timest',
        )

        assert import_session_log(history, log) == {"imported": 2, "skipped": 1}
        assert import_session_log(history, log) == {"imported": 0, "skipped": 3}
        assert [shot["direction_deg"] for shot in history.list_shots("mark")] == [2.5, 2.5]

    @pytest.mark.parametrize(
        ("logged", "corrected"), [(6.5, 0.5), (-5.5, -11.6), (9.8, 3.8), (2.4, -3.6)]
    )
    def test_phase_reference_matches_replayed_captures(self, logged, corrected):
        """Pairs from real shots replayed with the reference set to -0.327."""
        assert correct_direction_deg(logged, -0.327) == pytest.approx(corrected, abs=0.1)

    def test_phase_correction_leaves_unmeasured_shots_empty(self, history, tmp_path):
        log = self._log(
            tmp_path,
            [
                {"type": "shot_detected", **_shot(1, launch_angle_horizontal=6.5)},
                {"type": "shot_detected", **_shot(2, launch_angle_horizontal=None)},
            ],
        )
        import_session_log(history, log, phase_reference_rad=-0.327)
        first, second = history.list_shots("mark")
        assert first["direction_deg"] == pytest.approx(0.5, abs=0.1)
        assert second["direction_deg"] is None

    def test_script_imports_and_reports(self, path, tmp_path, capsys):
        log = self._log(tmp_path, [{"type": "shot_detected", **_shot()}])
        main = runpy.run_path(str(IMPORT_SCRIPT))["main"]

        assert main(["--history-path", str(path), str(log)]) == 0
        assert "1 imported, 0 skipped" in capsys.readouterr().out
        assert main(["--history-path", str(path), str(tmp_path / "nope.jsonl")]) == 1


class TestServer:
    @pytest.fixture(autouse=True)
    def _quiet_server(self, tmp_path, monkeypatch):
        self.emitted = []
        self.profiles = ProfileStore(tmp_path / "profiles.json")
        monkeypatch.setattr(server_module, "profile_store", self.profiles)
        monkeypatch.setattr(server_module, "monitor", None)
        monkeypatch.setattr(server_module, "mock_mode", False)
        monkeypatch.setattr(server_module, "sim_connectors", [])
        monkeypatch.setattr(server_module, "get_session_logger", lambda: None)
        monkeypatch.setattr(
            server_module.socketio,
            "emit",
            lambda event, payload=None, **_: self.emitted.append(
                (event, len(self._saved())) if event.startswith("shot") else (event, None)
            ),
        )

    def _saved(self, query=""):
        response = server_module.app.test_client().get(f"/api/shots/history{query}")
        assert response.status_code == 200
        return response.get_json()["shots"]

    def _finalize(self, second=0, **overrides):
        shot = Shot(
            ball_speed_mph=120.0,
            timestamp=datetime(2027, 1, 1, 16, 0, second),
            club=ClubType.IRON_7,
            profile_id=self.profiles.get_active().id,
            launch_angle_vertical=18.0,
            launch_angle_horizontal=-3.0,
            launch_angle_horizontal_source="radar",
            **overrides,
        )
        server_module._finalize_shot_detected(shot, emit_event="shot")
        return shot

    def test_finished_shot_is_saved_after_it_is_shown(self):
        self._finalize()

        (saved,) = self._saved()
        assert saved["club"] == "7-iron"
        assert saved["direction_deg"] == -3.0
        assert saved["carry_yards"] > 100
        # A slow disk must not hold the shot back, and clients that reload on the
        # second event must find it.
        assert self.emitted == [("shot", 0), ("shot_history_changed", 1)]

    def test_history_outlives_the_server(self, monkeypatch):
        self._finalize()
        monkeypatch.setattr(server_module, "shot_history", None)  # as after a restart
        assert len(self._saved()) == 1

    def test_history_is_per_profile(self):
        first = self.profiles.get_active()
        self._finalize(1)
        self.profiles.add("Alex")
        self._finalize(2)

        assert len(self._saved()) == 1
        assert len(self._saved(f"?profile_id={first.id}")) == 1
        assert self._saved("?profile_id=unknown") == []

    def test_mock_shots_never_reach_the_real_history(self):
        self._finalize(mode="mock")
        assert self._saved() == []

    def test_mock_mode_keeps_its_history_in_memory(self, monkeypatch):
        monkeypatch.setattr(server_module, "mock_mode", True)
        self._finalize(mode="mock")
        assert len(self._saved()) == 1
        assert server_module.get_shot_history().is_persistent is False

    def test_history_failure_does_not_stop_the_shot(self, monkeypatch):
        def broken():
            raise RuntimeError("disk gone")

        sent = []
        monkeypatch.setattr(server_module, "get_shot_history", broken)
        monkeypatch.setattr(server_module.socketio, "emit", lambda event, *_: sent.append(event))
        self._finalize()
        assert "shot" in sent

    def test_deleting_a_shot_deletes_it_from_history(self, monkeypatch):
        monitor = MockLaunchMonitor()
        keep, drop = self._finalize(1), self._finalize(2)
        monitor._shots = [keep, drop]
        monkeypatch.setattr(server_module, "monitor", monitor)

        server_module.handle_delete_shot({"timestamp": drop.timestamp.isoformat()})

        assert [shot["timestamp"] for shot in self._saved()] == [keep.timestamp.isoformat()]
        assert self.emitted[-1] == ("shot_history_changed", 1)

    def test_clearing_the_session_keeps_history(self, monkeypatch):
        monitor = MockLaunchMonitor()
        monitor._shots = [self._finalize()]
        monkeypatch.setattr(server_module, "monitor", monitor)

        server_module.handle_clear_session()

        assert monitor.get_shots() == []
        assert len(self._saved()) == 1
