# Connect Dosth OP to the Dosth phone line

Dosth is a Malayalam voice assistant that people phone on a normal number. With this file in place, Dosth can book government-hospital OP visits during a call. The elder talks to Dosth as usual. Dosth's brain uses two tools, `op_find_slots` and `op_book`, and both answer from the Dosth OP app. That means the days, slots, tokens, SMS and reminders are always real data from the app, never invented.

```
caller's phone -> Vobiz -> Dosth (speech + brain) -> op_booking.py -> Dosth OP app (/api/phone/*)
                                                                    -> family screen updates live
```

## Steps (on the server that runs Dosth)
1. Start Dosth OP next to Dosth: `docker compose up -d --build` in this repo. It listens on port 3000 and is not exposed to the internet.
2. Copy `op_booking.py` next to Dosth's `bot.py`.
3. Add these lines to `bot.py`:
   - with the other imports: `import op_booking`
   - in `run_bot`, just before `context = LLMContext(...)`:
     ```python
     if AGENT_ROLE == "assistant" and op_booking.ENABLED:  # off unless OP_BOOKING_URL is set
         op_booking.register(llm, caller_phone, transcript)
         tools += op_booking.tools_schema_items()
     ```
4. Add `OP_BOOKING_URL=http://localhost:3000` to Dosth's `.env`, then restart Dosth.

To switch it off, remove `OP_BOOKING_URL` and restart. Dosth then runs exactly as it did before.

## What the API gives the brain
- `POST /api/phone/slots` `{department, hospital, next_week?, weekday?, part_of_day?}` returns the OP days and up to 3 nearest free slots, one per day, with Malayalam text to speak.
- `POST /api/phone/book` `{department, hospital, date, time, name, age, phone, family_relation?, family_phone?}` returns the token and `say_ml`. It also sends the SMS to the elder and family and schedules the reminder call. A date or time that isn't an open OP slot is refused.
