# Dosth OP: book a government hospital OP visit by voice, in Malayalam

**Scaler x Wispr "India Runs on Voice": Round 2 prototype. Track 05, everyday access for all.**

An elder in Kerala speaks one sentence in Malayalam: *"എനിക്ക് മെഡിക്കൽ കോളേജിൽ കണ്ണ് ഡോക്ടറെ കാണണം"* ("I need to see the eye doctor at Medical College"). Dosth picks out the doctor and the hospital, asks only for what is missing, offers the nearest OP day and gives a token number. It sends an SMS to the elder and to a family member, and calls the elder the evening before as a reminder. The elder never types, never needs an OTP and never fills in a form.

Kerala already has online OP booking (eHealth Kerala), but it needs a smartphone, an OTP and a form. Very few elders use it. Dosth is the voice front door to it.

## Run it (no keys needed)

```bash
docker compose up --build
```

Open **http://localhost:3000**. The main screen opens with demo data, and no keys are needed.

Without Docker, run `node server.js`. It needs Node 20 or newer and has no packages to install.

### Optional: Sarvam Malayalam voice
```bash
SARVAM_API_KEY=your_key docker compose up --build
```
- **Without the key:** the app works fully. The microphone uses Chrome's free speech recognition for Malayalam (`ml-IN`). Dosth's replies show as text, and the screen says `SARVAM_API_KEY not set`. Typing also works, for browsers without speech.
- **With the key:** Sarvam hears the elder (`saarika`) and Dosth speaks Malayalam aloud (`bulbul`), slowly.

## The core flow (end to end)
1. **Greeting:** "Namaskaram, this is Dosth. Which doctor do you want to see, and at which hospital?"
2. **One sentence is enough:** the doctor, the hospital and the week are picked out of whatever the elder says, in Malayalam, English or Manglish.
3. **Only what is missing is asked for**, one question at a time: name, then age. Spoken Malayalam numbers such as "എഴുപത്തിരണ്ട്" (72) are understood.
4. **The phone number is read back** digit by digit to confirm it. A wrong number is corrected by voice.
5. **The nearest OP day is offered**, from the department's real OP days. Dosth handles "no", "morning only", "next week", "tomorrow", a day name, and a day with no OP ("There is no Eye OP on Monday. OP days are Tuesday, Friday").
6. **The booking is repeated once**, with the hospital, department, day, time and **token number**.
7. **Family:** "Shall I tell your son or daughter?" Dosth takes their number by voice, reads it back and sends them an SMS.
8. **Close:** "I will call you the evening before. Bring your old prescription."
9. **Reminder call the day before**, with the token and time. It is listed under *Reminder calls*. **▶ Play call** plays it.

**Safety rules:** Dosth never gives medical advice ("please ask the doctor about medicines"). Words such as "chest pain" or "can't breathe" end the booking and say **call 108 now**. After 4 failed tries, Dosth asks a family member to call back with the elder.

## The family screen (main screen)
It is for children living away and for the Dosth team, not for the elder:
- **Bookings:** token, elder, hospital, department, date and time, and which family member was told
- **Reminder calls:** due time, the exact script, and a play button
- **SMS sent:** every message in Malayalam with an English line
- **Call transcripts:** every call, line by line, in Malayalam with English, and how it ended (booked / emergency / hung up)

## How it is built
| Part | File |
|---|---|
| Understanding speech (keywords in Malayalam, English and Manglish, plus numbers, phone numbers, yes/no, days) | `src/nlu.js` |
| The booking conversation (state machine) | `src/booking.js` |
| Calls, transcripts, reminder calls, demo seed | `src/calls.js` |
| Sarvam speech-to-text and text-to-speech (optional) | `src/voice.js` |
| JSON-file storage | `src/store.js` |
| India-time dates, Malayalam day, month and time words | `src/dates.js` |
| API + static server (Node built-ins only) | `server.js` |
| Voice call UI + family screen | `public/` |
| Demo hospitals: OP days, times, tokens per slot | `data/hospital.json` |

**Why no AI model in the booking logic:** a booking must never invent a doctor, a day or a token. Keyword rules are predictable, free, fast and work offline. The AI is used where it is strongest: hearing and speaking Malayalam.

## API
| Method | Path | |
|---|---|---|
| GET | `/api/config` | Voice status (key set or not), hospitals |
| GET | `/api/dashboard` | Bookings, SMS, reminders, calls, stats |
| POST | `/api/calls` | Start a call `{callerPhone}` and get the greeting |
| POST | `/api/calls/:id/say` | `{text}` is what the elder said; returns Dosth's reply `{ml, en}` |
| POST | `/api/calls/:id/hangup` | End a call |
| POST | `/api/reminders/:id/call` | Run the reminder call |
| POST | `/api/voice/stt?lang=ml-IN` | Audio to text (Sarvam; `503 key not set` without a key) |
| POST | `/api/voice/tts` | `{text}` to Malayalam audio (Sarvam) |
| POST | `/api/demo/reset` | Reset the demo data |

## Tests
```bash
npm test
```
There are 8 tests covering full calls: a Malayalam booking with family SMS; English with "no", "morning only" and "next week"; correcting a phone number; a day with no OP; token counting; refusing medical advice; and an emergency going to 108. They need no keys and no network.

## Honest limits of this prototype
- The **hospital data is a demo**, with made-up OP days and slots. There is no public eHealth Kerala API. The real connection needs Health Department permission, and that is the plan after the finale.
- The **SMS and the reminder call are shown on screen**, not sent. On the real Dosth phone line (Malayalam voice calls, already live with real callers), the same booking engine sits behind the phone number.

## Admin panel (`/admin`), added 2026-12-12
One page to see and run everything: bookings, hospitals and their OP schedule, holidays, every phone call, and a **Needs a human** list.

- **Two logins** (`ADMIN_PASSWORD`, `DEMO_PASSWORD`). Admin sees everything and can act. Demo is for showing people: read only, phone numbers shown as `xxxxxx1234`, no friend-chat calls or caller list. Wrong passwords are limited to 8 per 15 minutes per address.
- **Hospitals & OP:** Government Medical College Kozhikode plus two fictional hospitals, Nilavu Hospital (Mavoor Road) and Sahya Multispeciality (Kallai), each with doctors, OP days, times and tokens per slot, and how full the next 2 weeks are. All schedules are demo data (`data/hospital.json`).
- **Holidays:** fixed ones in `data/hospital.json`, more added from the panel. No slot is ever offered or booked on a closed day, by phone or by hand.
- **Needs a human:** booking not finished, AI error, AI silent, a reminder or callback call that failed, emergency words. Each can be called back (tap the number), booked by hand (same token, SMS record and reminder call as the phone bot) or marked done with a note.
- **Reminder calls are real:** every booking plans a call on the Dosth phone bot's dialer for 6 pm the evening before (`tools/dosth_bridge.py add-reminder`). Cancelling a booking cancels that call.
- **SMS are recorded, not sent:** no SMS gateway is connected yet.
- **Dosth data** (all calls, transcripts, callers) is read by `tools/dosth_bridge.py export` from the phone bot's SQLite file and `calls/` folder (`DOSTH_DIR`, `DOSTH_BRIDGE`).

The phone bot reports each call's end to `POST /api/phone/end`; `/api/phone/*` must stay on localhost. Only `/admin*` and `/api/admin/*` are exposed through Caddy.
