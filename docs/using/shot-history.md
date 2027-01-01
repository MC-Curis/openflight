---
icon: lucide/crosshair
---

# Shot History & Spread

OpenFlight saves every shot by itself, by player and club. The **Spread** tab
shows where all of them landed, across all sessions.

![Spread tab: one club, its landing spots, and its carry and side numbers](images/spread-club.png)

- **Today / All time** picks the shots. Filled dots are today's; hollow dots
  are from earlier days.
- **All** puts every club side by side at one scale. Tap a club to open it.
- Tap a dot to read that shot. The cross is the middle of the group.
- A dash at the left edge is a shot with no measured left/right angle. It
  counts for carry, not for side to side.

The map is an estimate: side distance is `carry × sin(start direction)`, so
curve is not in it. A launch angle radar is needed for left and right.

![Spread tab: every club side by side at one scale](images/spread-all-clubs.png)

## What is saved, and where

Shots go into one small SQLite file, written right after the shot appears on screen:

| | |
| --- | --- |
| File | `~/.config/openflight/shot_history.db` |
| Move it | set `OPENFLIGHT_SHOT_HISTORY_PATH` |
| Back it up | stop OpenFlight, then copy the file |

- **Clear session** empties the session only. Saved shots stay.
- Deleting one shot on the **Shots** tab also removes it from the history.
- Mock mode never writes to the file. `--no-logging` turns off session logs,
  not the history.
- A damaged file is renamed to `shot_history.db.damaged-…` and a new one is
  started, so a bad SD card never stops a shot.

[Session logs](../reference/session-log.md) are separate and still hold the
full detail of each shot.

## Bring in older sessions

Shots from before this feature are only in the session logs. Copy them over
once, and name the files yourself, because a log cannot tell a clap test from a
real shot:

```bash
uv run python scripts/import_shot_history.py ~/openflight_sessions/session_X.jsonl
```

Running it again adds nothing twice. If you set
`--iwr6843-horizontal-phase-reference-rad` after those sessions, pass the same
value as `--phase-reference-rad` so old and new shots share one target line.
Do not pass it for sessions logged with the flag already on.
