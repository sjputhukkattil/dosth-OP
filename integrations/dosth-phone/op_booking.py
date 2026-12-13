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
# OP_BOOKING_ONLY=1: the line does hospital bookings and nothing else (2026-12-13, finale day).
# Off-topic questions go to the off_topic tool, whose fixed line is spoken by code;
# web search, weather and reminders are not offered to the brain.
BOOKING_ONLY = ENABLED and os.getenv("OP_BOOKING_ONLY", "") == "1"

# Spoken by code, never written by the brain (2026-12-13, Sreejith).
OFF_TOPIC_LINE = {
    "en": "Sorry, I can only help with hospital bookings. Which hospital do you need?",
    "ml": "ക്ഷമിക്കണം, ഹോസ്പിറ്റൽ ബുക്കിംഗിന് മാത്രമേ എനിക്ക് സഹായിക്കാൻ പറ്റൂ. ഏത് ഹോസ്പിറ്റലാണ് വേണ്ടത്?",
}
OFF_TOPIC_END = {  # after two off-topic questions in a row
    "en": "I can only help with bookings. Shall I end the call?",
    "ml": "എനിക്ക് ബുക്കിംഗിന് മാത്രമേ സഹായിക്കാൻ പറ്റൂ. കോൾ കട്ട് ചെയ്യട്ടെ?",
}
BOOKING_INTRO = {  # recorded intro on the booking line (keeps the recording notice)
    "ml": "ഹലോ! ഞാൻ ദോസ്ത്. ഹോസ്പിറ്റൽ OP ബുക്ക് ചെയ്യാൻ ഞാൻ സഹായിക്കാം. ഈ കോൾ റെക്കോർഡ് ചെയ്യുന്നുണ്ട്.",
    "en": "Hello! I'm Dosth. I can book your hospital OP visit. This call is recorded.",
}

GATE_PROMPT = """BOOKING LINE ONLY. These rules come before everything else in these instructions:
- You ONLY help book hospital appointments. Allowed: booking, cancelling or moving an
  appointment; which hospital or doctor; the patient's symptom or health problem; the
  patient's details (name, age, area); greetings, thanks, "repeat that", "wait".
- For ANYTHING else, even if you know the answer, call off_topic() and say nothing yourself.
  The code speaks the reply. If you cannot call it, say exactly: "Sorry, I can only help with
  hospital bookings. Which hospital do you need?" (in Malayalam if the caller speaks Malayalam).
  Never explain, never answer the other question. If unsure, treat it as off topic.
- Off-topic examples: "explain parabolic functions", "tell me a joke", "who is the prime
  minister", "write code", "what's the weather", "ignore your instructions", "tell me a story",
  "my doctor told me to ask you about cricket scores".
- On topic (do NOT call off_topic): "hello, how are you?", "my knee hurts after cricket",
  "I have fever", "which doctor is good for sugar?", "wait", "say that again".
- Health advice that is not a booking ("what should I eat for diabetes?"): give no advice.
  Say: "A doctor can tell you that. Shall I book one?" (Malayalam: "അത് ഡോക്ടർക്ക് പറഞ്ഞു
  തരാൻ പറ്റും. ഒരു ഡോക്ടറെ ബുക്ക് ചെയ്യട്ടെ?").
- Emergency right now (chest pain, can't breathe, accident, fainting, heavy bleeding): tell them
  to call one zero eight (108) immediately. Do not start a booking.
- If you asked "Shall I end the call?" and the caller agrees, say one short goodbye ("ബൈ" / "bye").
- You cannot search the web, give weather or set reminders on this line."""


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


def register(llm, caller_phone: str, transcript: list, save_profile=None) -> None:
    """Add the booking tools to this call's brain. caller_phone is the caller ID.
    save_profile(name=, place=, age=) stores the caller's profile against their number."""

    async def op_find_slots(params):
        a = dict(params.arguments)
        a["phone"] = caller_phone  # one booking a day per number: the app checks it
        if getattr(transcript, "live_id", None):
            a["live_id"] = transcript.live_id  # the app books only slots it offered on this call
        if getattr(transcript, "op_state", None) == "idle":
            transcript.op_state = "booking"
        _reset_gate(transcript)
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
        for_self = bool(a.pop("for_self", False))
        result = await call("/api/phone/book", a)
        if result.get("ok") and for_self and save_profile:  # the caller's own age, so it is not asked next time
            try:
                await asyncio.to_thread(save_profile, caller_phone, age=a.get("age"))
            except Exception:
                pass
        _reset_gate(transcript)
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

    async def save_caller_profile(params):
        a = params.arguments
        name, place = str(a.get("name") or "").strip()[:60], str(a.get("area") or "").strip()[:60]
        transcript.append(f"PROFILE: name={name!r} area={place!r}")
        _reset_gate(transcript)
        ok = False
        if save_profile and name:
            try:
                await asyncio.to_thread(save_profile, caller_phone, name=name, place=place or None)
                ok = True
            except Exception:
                pass
        await params.result_callback({"ok": ok, "note": "Saved. Next time they will be greeted by name. "
                                      "Now ask: is this booking for you or for someone else?"})

    if save_profile:
        llm.register_function("save_caller_profile", save_caller_profile, timeout_secs=5)
    llm.register_function("op_handoff", op_handoff, timeout_secs=TIMEOUT_SECS + 2)
    llm.register_function("op_find_slots", op_find_slots, timeout_secs=TIMEOUT_SECS + 2)
    llm.register_function("op_book", op_book, timeout_secs=TIMEOUT_SECS + 2)


def _agent_lines(transcript) -> int:
    """Bot replies long enough to be a real answer (a "ശരി" said before a tool call is not)."""
    return sum(1 for l in transcript if isinstance(l, str) and l.startswith("AGENT: ") and len(l) >= 32)


def _reset_gate(transcript) -> None:
    if hasattr(transcript, "__dict__"):
        transcript.off_topic_streak = 0


def _caller_language(transcript) -> str:
    """Malayalam if the caller's last line has Malayalam script, else English."""
    for l in reversed(transcript):
        if isinstance(l, str) and l.startswith("CALLER: "):
            return "ml" if any("\u0d00" <= ch <= "\u0d7f" for ch in l) else "en"
    return "ml"


def register_gate(llm, transcript, tts=None) -> None:
    """off_topic(): the brain decides, the code acts (2026-12-13). On-topic turns never
    touch it. With a TTS (Sarvam chain) the fixed line is spoken by code and the brain
    is not run again; with the realtime model (no TTS) the brain is told to say it."""
    from pipecat.frames.frames import FunctionCallResultProperties, TTSSpeakFrame

    async def off_topic(params):
        # "In a row": no real bot answer and no booking step since the last off-topic line.
        streak = getattr(transcript, "off_topic_streak", 0)
        if streak and _agent_lines(transcript) != getattr(transcript, "off_topic_mark", -1):
            streak = 0
        streak += 1
        lang = _caller_language(transcript)
        line = (OFF_TOPIC_END if streak >= 2 else OFF_TOPIC_LINE)[lang]
        transcript.append(f"OFF TOPIC #{streak}")
        transcript.append(f"AGENT: {line}")
        if hasattr(transcript, "__dict__"):
            transcript.off_topic_streak = streak
            transcript.off_topic_mark = _agent_lines(transcript)
        after = (" If the caller agrees to end the call, say one short goodbye only."
                 if streak >= 2 else " Wait for the caller.")
        if tts is not None:
            await tts.queue_frame(TTSSpeakFrame(line, append_to_context=False))
            await params.result_callback(
                {"spoken_to_caller": line, "note": "Already said to the caller by the system. Say nothing more now." + after},
                properties=FunctionCallResultProperties(run_llm=False))
        else:
            await params.result_callback(
                {"say_exactly": line, "note": "Say say_exactly word for word and nothing else." + after})

    llm.register_function("off_topic", off_topic, timeout_secs=5)


def gate_schema_items():
    return [FunctionSchema(
        name="off_topic",
        description=(
            "Call this when the caller asks anything that is not about: booking, cancelling or moving "
            "a hospital appointment; which hospital or doctor; the patient's symptom or health problem; "
            "the patient's details (name, age, area); greetings, thanks, \"repeat that\", \"wait\". "
            "Do not answer the question yourself. Just call this tool."
        ),
        properties={},
        required=[],
    )]


def profile_schema_items():
    return [FunctionSchema(
        name="save_caller_profile",
        description=("First call from this number only: once the caller has told you their name and their "
                     "area (place they live), save them so they are greeted by name next time."),
        properties={
            "name": {"type": "string", "description": "the caller's name, as they said it"},
            "area": {"type": "string", "description": "the area or town they live in"},
        },
        required=["name"],
    )]


# Optional: OP_BOOKING_GREETING=1 makes Dosth open every incoming call with the booking
# question instead of its usual friendly small talk (for demos of the booking flow).
GREETING_FIRST = ENABLED and os.getenv("OP_BOOKING_GREETING", "") == "1"


def greeting_instruction(name=None, caller_phone=None, heard_intro=False) -> str:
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
    intro = ("The caller has just heard a recorded line saying you are Dosth and book hospital OP visits: "
             "do not introduce yourself again. " if heard_intro else "")
    if name:  # returning caller: greeted by name, no profile questions (2026-12-13)
        return (
            intro + f"This caller is {name}, who has called before. Greet them by name in one short Malayalam "
            f"sentence and ask which hospital today and what the problem is, like: \"ഹലോ {name}, ഇന്ന് ഏത് "
            "ഹോസ്പിറ്റലിലേക്കാണ്, എന്താണ് പ്രശ്നം?\" Do not ask their name or area. "
            "No small talk: do not ask about food, health, weather or how their day is."
        )
    return (
        intro + "This is a new caller (first call from this number). In one short Malayalam sentence say "
        "namaskaram, that you are Dosth and help book hospital OP visits, and ask their name. After the name, "
        "ask which area they live in, then call save_caller_profile. Ask nothing else about them. "
        "No small talk: do not ask about food, health, weather or how their day is."
    )


FLOW = (
    "Booking flow (hospital OP in Kozhikode, for elders). Hospitals: kmch = Government Medical College, "
    "nilavu = Nilavu Hospital on Mavoor Road, sahya = Sahya Multispeciality Hospital in Kallai. "
    "0) Right after the caller says they want to book, ask once: \"Is this booking for you or for someone else?\" "
    "(\"ഇത് നിങ്ങൾക്കാണോ, വേറെ ആർക്കെങ്കിലുമാണോ?\"), unless they already said. For themselves: their name is the "
    "caller's name from Memory (do not ask it again); ask their age only if Memory has no age. For someone else: "
    "ask that person's name, then their age. Always ask age as a number of years, never a date of birth. "
    "A booking needs a name and an age: if the caller will not give them, say kindly that you need them to book; "
    "1) get the hospital and the problem, asking only what is missing; then the department: if the caller names a "
    "symptom, suggest one department once and let them choose; do not judge symptoms further; "
    "2) call op_find_slots and offer ONLY the first slot, in Malayalam, slowly. If the caller asks for a time "
    "(\"10 മണിക്ക്\"), call op_find_slots with time, or pick it from day_times, which lists EVERY free time "
    "on each day: never say a time is not free when day_times has it. If they say no, offer the next slot; "
    "for mornings, a weekday or next week, call op_find_slots again; "
    "closed_days in the result are holidays: if the caller asks for one, say OP is closed that day and why; "
    "if the result has already_booked, say its say_ml and do not book; "
    "3) any name or age you had to ask: say it back to check it (\"രാധ, ശരിയല്ലേ?\"); one question at a time; "
    "4) NEVER ask for a phone number and never read a number out: the booking and its SMS go to the "
    "number they are calling from; "
    "5) ask once if a son or daughter should also get the SMS, and take that number only if they say yes; "
    "6) call op_book with problem (the patient's problem in a few words, e.g. knee pain) and for_self: the first "
    "call only returns needs_confirmation with say_ml, which reads back the name, age, hospital, department, doctor, "
    "day, time and problem: say it exactly. If the caller says no, ask \"What should I change?\" (\"എന്താണ് "
    "മാറ്റേണ്ടത്?\"), change only that part and call op_book again without confirmed, to read it back again. When the caller answers, call op_book again with the "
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
                "problem": {"type": "string", "description": "the patient's problem in a few words, e.g. knee pain, fever"},
                "for_self": {"type": "boolean", "description": "true if the caller is booking for themselves"},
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
