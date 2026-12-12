#!/usr/bin/env python3
"""Bridge between the Dosth OP admin panel and the Dosth phone bot (2026-12-12).

The phone bot (caller-agent) keeps its callers, calls and planned calls in a
SQLite file and one transcript text file per call. Node 18 on the server cannot
read SQLite, so the admin panel runs this script (standard library only):

  dosth_bridge.py export
      -> JSON: callers, calls (with transcripts), planned/finished reminder calls
  dosth_bridge.py add-reminder PHONE "YYYY-MM-DD HH:MM" REASON
      -> plans an outgoing reminder call on the bot's own dialer; prints {"id": N}
  dosth_bridge.py cancel-reminder ID
      -> cancels that planned call if it has not been dialled yet

DOSTH_DIR is the bot's folder (default /opt/caller-agent). Run it as the bot's
user (runuser -u caller) so files it touches keep the right owner.
"""

import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

DOSTH_DIR = Path(os.getenv("DOSTH_DIR", "/opt/caller-agent"))
DB = DOSTH_DIR / "data" / "callers.db"
CALLS = DOSTH_DIR / "calls"
MAX_CALLS = int(os.getenv("DOSTH_MAX_CALLS", "400"))


def emit(obj):
    """Always UTF-8, whatever the console's code page (Windows printed '?' or crashed)."""
    sys.stdout.buffer.write(json.dumps(obj, ensure_ascii=False).encode("utf-8") + b"\n")


def ist(t):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(t)) if t else None


def db():
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=5) if sys.argv[1] == "export" else sqlite3.connect(DB, timeout=5)
    con.row_factory = sqlite3.Row
    return con


def parse_call(path: Path) -> dict:
    """One transcript file: header, summary lines, blank line, then the talk."""
    text = path.read_text(encoding="utf-8", errors="replace")
    head, _, body = text.partition("\n\n")
    first = head.splitlines()[0] if head else ""
    meta = dict(re.findall(r"(\w+)=(\S*)", first))
    m = re.search(r"Call ended after (\d+)s(?:, (\d+) turn)?", head)
    cost = re.search(r"cost: Rs ([\d.]+) total", head)
    lat = re.search(r"median ([\d.]+)s", head)
    stamp = re.match(r"(\d{8})-(\d{6})", path.name)
    started = None
    if stamp:
        d, t = stamp.groups()
        started = f"{d[:4]}-{d[4:6]}-{d[6:]} {t[:2]}:{t[2:4]}"
    lines = []
    for raw in body.splitlines():
        raw = raw.rstrip()
        if not raw:
            continue
        who, sep, said = raw.partition(": ")
        if sep and who in ("CALLER", "AGENT"):
            lines.append({"who": "caller" if who == "CALLER" else "dosth", "text": said})
        elif sep and who.isupper():
            lines.append({"who": "tool", "text": raw})  # OP SLOTS, OP BOOK, SEARCH, WEATHER ...
        elif lines:
            lines[-1]["text"] += " " + raw
    tools = sorted({l["text"].split(":")[0] for l in lines if l["who"] == "tool"})
    return {
        "file": path.name,
        "started": started,
        "phone": meta.get("phone") or None,
        "direction": meta.get("direction", "in"),
        "role": meta.get("role"),
        "secs": int(m.group(1)) if m else None,
        "turns": int(m.group(2)) if m and m.group(2) else 0,
        "cost_rs": float(cost.group(1)) if cost else None,
        "median_wait_s": float(lat.group(1)) if lat else None,
        "op_booking": any(t.startswith("OP ") for t in tools),
        "tools": tools,
        "lines": lines,
    }


def export():
    out = {"ok": True, "generated": ist(time.time()), "callers": [], "calls": [], "reminders": []}
    if DB.exists():
        with db() as con:
            for r in con.execute("SELECT * FROM callers ORDER BY last_call DESC"):
                out["callers"].append({
                    "phone": r["phone"], "name": r["name"], "notes": r["notes"], "calls": r["calls"],
                    "first_call": ist(r["first_call"]), "last_call": ist(r["last_call"]),
                })
            for r in con.execute("SELECT * FROM reminders ORDER BY due DESC LIMIT 300"):
                out["reminders"].append({
                    "id": r["id"], "phone": r["phone"], "due": ist(r["due"]), "kind": r["kind"], "reason": r["reason"],
                    "status": r["status"], "attempts": r["attempts"], "last_attempt": ist(r["last_attempt"]), "note": r["note"],
                })
    if CALLS.exists():
        files = sorted(CALLS.glob("*.txt"), reverse=True)[:MAX_CALLS]
        for f in files:
            try:
                out["calls"].append(parse_call(f))
            except Exception as e:  # one bad file must not hide the rest
                out["calls"].append({"file": f.name, "error": str(e)})
    emit(out)


def add_reminder(phone: str, when: str, reason: str):
    due = time.mktime(time.strptime(when, "%Y-%m-%d %H:%M"))
    if due < time.time():
        emit({"ok": False, "error": "time already passed"})
        return
    with db() as con:
        cur = con.execute(
            "INSERT INTO reminders (phone, due, kind, reason, created) VALUES (?, ?, 'reminder', ?, ?)",
            (phone, due, reason[:200], time.time()),
        )
        emit({"ok": True, "id": cur.lastrowid})


def cancel_reminder(rid: str):
    with db() as con:
        n = con.execute(
            "UPDATE reminders SET status = 'cancelled', note = 'OP booking cancelled in the admin panel' "
            "WHERE id = ? AND status = 'pending'", (int(rid),),
        ).rowcount
    emit({"ok": True, "cancelled": n})


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "export":
        export()
    elif cmd == "add-reminder" and len(sys.argv) == 5:
        add_reminder(sys.argv[2], sys.argv[3], sys.argv[4])
    elif cmd == "cancel-reminder" and len(sys.argv) == 3 and sys.argv[2].isdigit():
        cancel_reminder(sys.argv[2])
    else:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
