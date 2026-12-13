# Dosth OP: notes for Claude

Voice OP booking for elders in Kozhikode, plus the admin panel. Plain Node (no packages), runs on Node 18 on the server (laptop has 22: do not use Node 20+/22-only APIs such as `node:sqlite`).

## Ground rules (from Sreejith)
- **Ask before every `git push`.** Commit locally is fine; pushing needs a yes in chat. The GitHub repo `sjputhukkattil/dosth-OP` looks **public** (it clones without login): never commit passwords, `.env`, `storage/` or caller data.
- **Ask before deploying** to the live server, and say what will restart.
- Clarify with Sreejith before larger changes; flag business, privacy and cost risks early (health data, real hospital name, outbound call costs).

## Where things are
| What | Where |
|---|---|
| This app (code) | this folder = git `sjputhukkattil/dosth-OP`, branch `main` |
| This app (live) | server `/opt/dosth-op`, systemd unit `dosth-op` (port 3000, runs as root), data `/opt/dosth-op/storage/db.json` |
| Secrets | server `/etc/dosth-op.env` (root 600): `ADMIN_PASSWORD`, `DEMO_PASSWORD`, `SESSION_SECRET`, `DOSTH_DIR`, `DOSTH_BRIDGE`; laptop copy `D:\Team tech\dosth vinkl\DOSTH-ADMIN-PASSWORDS.txt` |
| Admin panel | https://13-207-217-113.sslip.io/admin (Caddy sends only `/admin*` and `/api/admin/*` here; `/api/phone/*` must stay localhost-only) |
| Phone bot (Python, pipecat) | separate repo `D:\Team tech\dosth vinkl\dosth`; live in `/opt/caller-agent` (unit `caller-agent`, user `caller`). Its `op_booking.py` calls this app; `integrations/dosth-phone/op_booking.py` here is a copy, keep them in sync. Its `PROGRESS.md` is the running log. |
| Server access | `ssh ubuntu@13.207.217.113` (laptop key), sudo |

## How it fits together
- Phone call -> bot (`caller-agent`) -> tools `op_find_slots` / `op_book` -> `POST /api/phone/slots|book` here. Each transcript line -> `/api/phone/live`; end of call -> `/api/phone/end` (raises "needs a human" items).
- Bot `.env` switches: `OP_BOOKING_URL=http://localhost:3000` (tools on), `OP_BOOKING_GREETING=1` (every incoming call opens with "which doctor, which hospital?"). Both on since 2026-12-12.
- `tools/dosth_bridge.py` (stdlib Python, run as `caller` via `runuser`): `export` (bot's callers, calls, reminder calls for the panel), `add-reminder` (real 6 pm reminder call the day before each booking), `cancel-reminder`.
- Hospitals, doctors, OP days, holidays: `data/hospital.json` (demo data; Nilavu and Sahya are fictional, Medical College is a real name with a made-up schedule). The bot's tool enums (`kmch`, `nilavu`, `sahya`) must match the ids here.
- SMS are only recorded, not sent (no gateway yet).

## Test
`node --test test/booking.test.js` (16 tests; `npm test` uses a glob that fails on Windows only).
Local run with throwaway data: set `PORT`, `DEMO_SEED=0`, `DATA_FILE`, `ADMIN_PASSWORD`, `DEMO_PASSWORD`, `SESSION_SECRET`, and optionally `DOSTH_DIR` + `DOSTH_BRIDGE="python tools/dosth_bridge.py"` pointing at a fake bot folder; then `node server.js` and open `/admin/`.

## Deploy (after Sreejith says yes)
1. Back up: `sudo tar czf /opt/dosth-op-backup-$(date +%Y%m%d-%H%M%S).tgz -C /opt dosth-op`.
2. Copy code without `.git`, `storage`, `node_modules`: `tar czf` here, `scp` to `/tmp`, `sudo tar xzf ... -C /opt/dosth-op --no-same-owner`, `chown -R root:root`.
3. Check no call is live: `ss -Htn state established "( sport = :8000 )" | wc -l` is 0 (a restart mid-call breaks a booking).
4. `sudo systemctl restart dosth-op`, run the tests on the server, `curl localhost:3000/admin/`.
5. Bot changes go to `/opt/caller-agent` (owner `caller`) and restart only with `sudo bash /opt/caller-agent/deploy/safe-restart.sh`.
6. Log what was done in the bot repo's `PROGRESS.md`.

## State on 2026-12-13
- Local `main` is **ahead of GitHub, not pushed** (waiting for Sreejith). Booking hardening is committed locally in both repos and **not deployed**.
- Booking rules now live in code (`src/phone-api.js`): phone = caller ID only; one booking a day per number; read-back of everything before booking; the yes is judged from the caller's transcript words (`clearYes` in `src/nlu.js`); two unclear answers -> handoff to a person (`/api/phone/handoff`, follow-up type `needs_help`); only slots offered on this call can be booked; read-back and offered-slot state is in memory (lost on restart).
- Open: SMS not actually sent but the bot says it was (needs a gateway + DLT); landline numbers; holiday added over existing bookings; bad JSON gives 500; 7 old live-panel calls stuck "on the phone" and the 30 Nov reminder still "scheduled"; whole-file writes of `db.json`.
- Not yet tested on a real phone call: everything above, plus holiday answer and end-of-call report.
