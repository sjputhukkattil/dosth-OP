"""Hospital OP booking tools for the Dosth phone line.

Copy this file next to bot.py. It is OFF unless OP_BOOKING_URL is set in .env,
so without that line Dosth behaves exactly as before.

Dosth's brain keeps talking to the caller in Malayalam; when it needs facts it
calls two tools, which ask the Dosth OP app (this repo, `docker compose up`):
  op_find_slots -> real OP days and free slots from the hospital schedule
  op_book       -> books the slot: token number, SMS to elder + family, reminder call
So the brain can never invent a slot, a day or a token.

Only Python's standard library is used: no new packages.
"""

import asyncio
import itertools
import json
import os
import threading
import time
import urllib.request
import uuid

from pipecat.adapters.schemas.function_schema import FunctionSchema

OP_BOOKING_URL = os.getenv("OP_BOOKING_URL", "").rstrip("/")  # e.g. http://localhost:3000
ENABLED = bool(OP_BOOKING_URL)
TIMEOUT_SECS = 6
GRACE_SECS = int(os.getenv("OP_BOOKING_GRACE_SECS", "") or 120)  # extra call time while a booking is under way


def _post(path: str, body: dict, timeout: float = TIMEOUT_SECS) -> dict:
    req = urllib.request.Request(
        OP_BOOKING_URL + path,
        data=json.dumps(body).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as e:  # 400 = the app explains what to fix
        try:
            return json.loads(e.read().decode("utf-8"))
        except Exception:
            return {"ok": False, "error": f"booking app error {e.code}"}
    except Exception as e:  # app down: say so, never guess
        return {"ok": False, "error": f"booking system not reachable ({e.__class__.__name__}). "
                                      "Tell the caller you cannot book right now and will call back."}


async def call(path: str, body: dict) -> dict:
    return await asyncio.to_thread(_post, path, body)


class LiveTranscript(list):
    """Dosth's normal transcript list, which also sends each caller/agent line to the
    family screen as it happens (fire and forget, in a thread: never slows the call)."""

    def __init__(self, caller_phone, direction="in"):
        super().__init__()
        self.live_id = uuid.uuid4().hex[:12]
        self.caller_phone = caller_phone
        self.direction = direction
        self._seq = itertools.count(1)
        self.op_state = "idle"  # idle -> booking (slots looked up) -> booked
        self.op_booked_at = 0.0

    def append(self, line):
        super().append(line)
        for prefix, who in (("CALLER: ", "elder"), ("AGENT: ", "dosth")):
            if isinstance(line, str) and line.startswith(prefix) and line[len(prefix):].strip():
                body = {"live_id": self.live_id, "phone": self.caller_phone, "who": who,
                        "text": line[len(prefix):].strip(), "seq": next(self._seq), "direction": self.direction}
                threading.Thread(target=_post, args=("/api/phone/live", body), daemon=True).start()


def report_end(transcript, secs: float, turns: int, error: str = "") -> None:
    """Tell the OP app how the call ended (2026-12-12), so the admin panel can list
    calls that need a human: AI error, AI silent, booking not finished.
    Blocking, but only after the call is over; never raises."""
    if not ENABLED or not getattr(transcript, "live_id", None):
        return
    caller_spoke = any(isinstance(l, str) and l.startswith("CALLER: ") for l in transcript)
    _post("/api/phone/end", {
        "live_id": transcript.live_id, "phone": transcript.caller_phone, "direction": transcript.direction,
        "secs": round(secs), "turns": turns, "error": error[:300],
        "caller_spoke": caller_spoke, "silent": bool(caller_spoke and turns == 0 and not error),
    })


def busy(transcript) -> bool:
    """True while a booking is under way or its confirmation is still being spoken,
    so the call-length limit waits instead of cutting it (2026-12-12: the 18:07 call
    was cut right after booking, before the token was said)."""
    state = getattr(transcript, "op_state", "idle")
    return state == "booking" or (state == "booked" and time.time() - transcript.op_booked_at < 25)


def register(llm, caller_phone: str, transcript: list) -> None:
    """Add the two tools to this call's brain. caller_phone is the caller ID."""

    async def op_find_slots(params):
        a = dict(params.arguments)
        a["phone"] = caller_phone  # one booking a day per number: the app checks it
        if getattr(transcript, "live_id", None):
            a["live_id"] = transcript.live_id  # the app books only slots it offered on this call
        if getattr(transcript, "op_state", None) == "idle":
            transcript.op_state = "booking"
        result = await call("/api/phone/slots", a)
        transcript.append(f"OP SLOTS: {json.dumps(a, ensure_ascii=False)} -> "
                          f"{[s.get('say_en') for s in result.get('slots', [])] or result.get('error') or result.get('note')}")
        await params.result_callback(result)

    async def op_book(params):
        a = dict(params.arguments)
        if getattr(transcript, "live_id", None):
            a["live_id"] = transcript.live_id  # attach the booking to the live call
        # Always the number they are calling from: no number is asked or read out (2026-12-12, Sreejith).
        a["phone"] = caller_phone
        result = await call("/api/phone/book", a)
        if result.get("ok") and hasattr(transcript, "op_state"):
            transcript.op_state, transcript.op_booked_at = "booked", time.time()
        elif result.get("handed_off") and hasattr(transcript, "op_state"):
            transcript.op_state = "handed off"
        transcript.append(f"OP BOOK: {a.get('name')} {a.get('date')} {a.get('time')} -> "
                          f"{'token ' + str(result.get('token')) if result.get('ok') else result.get('error')}")
        await params.result_callback(result)

    async def op_handoff(params):
        a = dict(params.arguments)
        body = {"live_id": getattr(transcript, "live_id", None), "phone": caller_phone,
                "name": a.get("name"), "reason": a.get("reason")}
        result = await call("/api/phone/handoff", body)
        transcript.append(f"OP HANDOFF: {a.get('reason')}")
        if hasattr(transcript, "op_state"):
            transcript.op_state = "handed off"
        await params.result_callback(result)

    llm.register_function("op_handoff", op_handoff, timeout_secs=TIMEOUT_SECS + 2)
    llm.register_function("op_find_slots", op_find_slots, timeout_secs=TIMEOUT_SECS + 2)
    llm.register_function("op_book", op_book, timeout_secs=TIMEOUT_SECS + 2)


# Optional: OP_BOOKING_GREETING=1 makes Dosth open every incoming call with the booking
# question instead of its usual friendly small talk (for demos of the booking flow).
GREETING_FIRST = ENABLED and os.getenv("OP_BOOKING_GREETING", "") == "1"


def greeting_instruction(name=None, caller_phone=None) -> str:
    who = f" {name}" if name else ""
    # Already booked today from this number? Say so at once (one booking a day per number).
    if caller_phone:
        today = _post("/api/phone/today", {"phone": caller_phone}, timeout=1.0)
        if today.get("booked_today") and today.get("say_ml"):
            return (
                f"Greet the caller{who} in one short Malayalam sentence (namaskaram, you are Dosth), then say "
                f"exactly this: \"{today['say_ml']}\" Then ask if there is anything else. Do not book again "
                "today and do not call op_find_slots for a new booking."
            )
    return (
        f"Greet the caller{who} in one short Malayalam sentence: say namaskaram, that you are Dosth, "
        "and ask which doctor and which hospital they want to book an OP visit at. "
        "No small talk: do not ask about food, health, weather or how their day is."
    )


FLOW = (
    "Booking flow (hospital OP in Kozhikode, for elders). Hospitals: kmch = Government Medical College, "
    "nilavu = Nilavu Hospital on Mavoor Road, sahya = Sahya Multispeciality Hospital in Kallai. "
    "1) get the department and hospital, asking only what is missing. If the caller names a symptom, "
    "suggest one department once and let them choose; do not judge symptoms further; "
    "2) call op_find_slots and offer ONLY the first slot, in Malayalam, slowly. If the caller asks for a time "
    "(\"10 മണിക്ക്\"), call op_find_slots with time, or pick it from day_times, which lists EVERY free time "
    "on each day: never say a time is not free when day_times has it. If they say no, offer the next slot; "
    "for mornings, a weekday or next week, call op_find_slots again; "
    "closed_days in the result are holidays: if the caller asks for one, say OP is closed that day and why; "
    "if the result has already_booked, say its say_ml and do not book; "
    "3) ask their name and say it back to check it (\"രാധ, ശരിയല്ലേ?\"); then ask their age and say it back the same way; "
    "one question at a time; "
    "4) NEVER ask for a phone number and never read a number out: the booking and its SMS go to the "
    "number they are calling from; "
    "5) ask once if a son or daughter should also get the SMS, and take that number only if they say yes; "
    "6) call op_book: the first call only returns needs_confirmation with say_ml, which reads back the name, age, "
    "hospital, department, doctor, day and time: say it exactly. When the caller answers, call op_book again with the "
    "same details, confirmed=true and caller_answer = the caller's exact words. The app decides if it was a clear yes. "
    "If the result is booked, say its say_ml exactly (it starts with the token number). "
    "7) if you still cannot understand the caller after two tries at any question (department, hospital, name, age), "
    "do not guess: call op_handoff, say its say_ml and end the call politely. Do the same when op_book returns handed_off. "
    "Never invent a day, time or token. Never give medical advice. "
    "Chest pain, breathing trouble or fainting: tell them to call 108 now."
)


def tools_schema_items():
    return [
        FunctionSchema(
            name="op_find_slots",
            description=(
                "Find free OP (outpatient) slots at a hospital in Kozhikode when the caller wants "
                "to see a doctor or book an OP ticket. " + FLOW
            ),
            properties={
                "department": {"type": "string", "enum": ["eye", "diabetes", "cardiology", "ortho", "general"],
                               "description": "eye=കണ്ണ്, diabetes=ഷുഗർ/പ്രമേഹം, cardiology=ഹൃദയം/BP, ortho=എല്ല്/മുട്ട്, general=പനി/ജനറൽ"},
                "hospital": {"type": "string", "enum": ["kmch", "nilavu", "sahya"],
                             "description": "kmch = Government Medical College Kozhikode, nilavu = Nilavu Hospital (Mavoor Road), "
                                            "sahya = Sahya Multispeciality Hospital (Kallai)"},
                "next_week": {"type": "boolean", "description": "true if the caller wants next week"},
                "weekday": {"type": "string", "enum": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]},
                "part_of_day": {"type": "string", "enum": ["morning", "afternoon"]},
                "time": {"type": "string", "description": "HH:MM, if the caller asked for a time, e.g. 10:00"},
            },
            required=["department", "hospital"],
        ),
        FunctionSchema(
            name="op_book",
            description=(
                "Book the OP slot the caller agreed to (date and time exactly as returned by op_find_slots). "
                "Sends the SMS and plans the reminder call. Then say the returned say_ml to the caller."
            ),
            properties={
                "department": {"type": "string", "enum": ["eye", "diabetes", "cardiology", "ortho", "general"]},
                "hospital": {"type": "string", "enum": ["kmch", "nilavu", "sahya"]},
                "date": {"type": "string", "description": "YYYY-MM-DD from op_find_slots"},
                "time": {"type": "string", "description": "HH:MM from op_find_slots"},
                "name": {"type": "string", "description": "the patient's name"},
                "age": {"type": "integer"},
                "family_relation": {"type": "string", "description": "son, daughter, wife, husband... if a family member should be told"},
                "family_phone": {"type": "string", "description": "the family member's 10-digit number, if given"},
                "confirmed": {"type": "boolean", "description": "true only after you read back say_ml and the caller answered"},
                "caller_answer": {"type": "string", "description": "the caller's exact words after the read-back"},
            },
            required=["department", "hospital", "date", "time", "name", "age"],
        ),
        FunctionSchema(
            name="op_handoff",
            description=(
                "Use when you cannot understand the caller after two tries during an OP booking. Do not guess. "
                "A person from the team will call them back to finish the booking. Then say the returned say_ml."
            ),
            properties={
                "reason": {"type": "string", "description": "what you could not understand, in English"},
                "name": {"type": "string", "description": "the caller's name, if known"},
            },
            required=["reason"],
        ),
    ]
