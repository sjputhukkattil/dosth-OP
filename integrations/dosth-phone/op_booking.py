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
import json
import os
import urllib.request

from pipecat.adapters.schemas.function_schema import FunctionSchema

OP_BOOKING_URL = os.getenv("OP_BOOKING_URL", "").rstrip("/")  # e.g. http://localhost:3000
ENABLED = bool(OP_BOOKING_URL)
TIMEOUT_SECS = 6


def _post(path: str, body: dict) -> dict:
    req = urllib.request.Request(
        OP_BOOKING_URL + path,
        data=json.dumps(body).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECS) as res:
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


def register(llm, caller_phone: str, transcript: list) -> None:
    """Add the two tools to this call's brain. caller_phone is the caller ID."""

    async def op_find_slots(params):
        a = dict(params.arguments)
        result = await call("/api/phone/slots", a)
        transcript.append(f"OP SLOTS: {json.dumps(a, ensure_ascii=False)} -> "
                          f"{[s.get('say_en') for s in result.get('slots', [])] or result.get('error') or result.get('note')}")
        await params.result_callback(result)

    async def op_book(params):
        a = dict(params.arguments)
        a.setdefault("phone", caller_phone)  # caller ID unless the caller gave another number
        if not a.get("phone"):
            a["phone"] = caller_phone
        result = await call("/api/phone/book", a)
        transcript.append(f"OP BOOK: {a.get('name')} {a.get('date')} {a.get('time')} -> "
                          f"{'token ' + str(result.get('token')) if result.get('ok') else result.get('error')}")
        await params.result_callback(result)

    llm.register_function("op_find_slots", op_find_slots, timeout_secs=TIMEOUT_SECS + 2)
    llm.register_function("op_book", op_book, timeout_secs=TIMEOUT_SECS + 2)


FLOW = (
    "Booking flow (government hospital OP in Kozhikode, for elders): "
    "1) get the department and hospital, asking only what is missing; "
    "2) call op_find_slots and offer ONLY the first slot, in Malayalam, slowly; "
    "if the caller says no, offer the next slot; if they want mornings or next week, call op_find_slots again; "
    "3) ask their name, then their age, one question at a time; "
    "4) read their phone number back digit by digit and ask if SMS should go there; "
    "5) ask if a son or daughter should be told, and take that number; "
    "6) call op_book, then say the say_ml text from the result. "
    "Never invent a day, time or token. Never give medical advice. "
    "Chest pain, breathing trouble or fainting: tell them to call 108 now."
)


def tools_schema_items():
    return [
        FunctionSchema(
            name="op_find_slots",
            description=(
                "Find free OP (outpatient) slots at a government hospital in Kozhikode when the caller wants "
                "to see a doctor or book an OP ticket. " + FLOW
            ),
            properties={
                "department": {"type": "string", "enum": ["eye", "diabetes", "cardiology", "ortho", "general"],
                               "description": "eye=കണ്ണ്, diabetes=ഷുഗർ/പ്രമേഹം, cardiology=ഹൃദയം/BP, ortho=എല്ല്/മുട്ട്, general=പനി/ജനറൽ"},
                "hospital": {"type": "string", "enum": ["kmch", "beach"],
                             "description": "kmch = Kozhikode Medical College, beach = Beach (General) Hospital"},
                "next_week": {"type": "boolean", "description": "true if the caller wants next week"},
                "weekday": {"type": "string", "enum": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]},
                "part_of_day": {"type": "string", "enum": ["morning", "afternoon"]},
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
                "hospital": {"type": "string", "enum": ["kmch", "beach"]},
                "date": {"type": "string", "description": "YYYY-MM-DD from op_find_slots"},
                "time": {"type": "string", "description": "HH:MM from op_find_slots"},
                "name": {"type": "string", "description": "the patient's name"},
                "age": {"type": "integer"},
                "phone": {"type": "string", "description": "10-digit number for the SMS; leave empty to use the caller's own number"},
                "family_relation": {"type": "string", "description": "son, daughter, wife, husband... if a family member should be told"},
                "family_phone": {"type": "string", "description": "the family member's 10-digit number, if given"},
            },
            required=["department", "hospital", "date", "time", "name", "age"],
        ),
    ]
