#!/usr/bin/env python3
"""Copy shots from old session logs into the saved shot history.

New shots are saved by themselves. Use this once for sessions recorded before
the history existed. Name the files yourself: a log cannot tell a clap test
from a real shot.

    uv run python scripts/import_shot_history.py ~/openflight_sessions/session_X.jsonl

Sessions recorded before the left/right zero was set need the same value the
launch monitor runs with now:

    uv run python scripts/import_shot_history.py --phase-reference-rad -0.327 FILE...
"""

import argparse
import sys
from pathlib import Path

from openflight.shot_history import ShotHistoryStore, import_session_log


def main(argv=None) -> int:
    """Import each named file and print what happened."""
    parser = argparse.ArgumentParser(description="Import old session logs into the shot history")
    parser.add_argument("logs", nargs="+", type=Path, help="session_*.jsonl files to import")
    parser.add_argument(
        "--history-path",
        default=None,
        help=(
            "Shot history file (default: OPENFLIGHT_SHOT_HISTORY_PATH or "
            "~/.config/openflight/shot_history.db)"
        ),
    )
    parser.add_argument(
        "--phase-reference-rad",
        type=float,
        default=None,
        help=(
            "Correct left/right angles that were logged WITHOUT "
            "--iwr6843-horizontal-phase-reference-rad. Do not use it for newer logs."
        ),
    )
    args = parser.parse_args(argv)

    missing = [str(path) for path in args.logs if not path.is_file()]
    if missing:
        print(f"Not found: {', '.join(missing)}", file=sys.stderr)
        return 1

    store = ShotHistoryStore(args.history_path)
    if not store.is_persistent:
        print("Could not open the shot history file. Nothing was imported.", file=sys.stderr)
        return 1
    try:
        for path in args.logs:
            counts = import_session_log(store, path, phase_reference_rad=args.phase_reference_rad)
            print(f"{path.name}: {counts['imported']} imported, {counts['skipped']} skipped")
    finally:
        store.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
