// The phone line's door into the booking engine.
// Dosth (the Malayalam phone assistant) talks to the elder; when it needs facts
// it calls these two endpoints. The facts (OP days, free slots, token numbers,
// SMS, reminder) always come from the same engine as the web call, so the phone
// brain can never invent a slot or a token.

import { BookingCall } from './booking.js';
import * as N from './nlu.js';
import * as D from './dates.js';
import { holidayOn } from './holidays.js';
import * as F from './followups.js';

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// Accept ids ("eye", "kmch") or plain words in any language ("കണ്ണ്", "medical college").
function pick(value, finder, known) {
  const v = String(value || '').trim().toLowerCase();
  if (known.includes(v)) return v;
  return finder(N.normalize(v));
}

function resolve(hospitals, q) {
  const deptIds = Object.keys(hospitals.departmentNames);
  const hospIds = hospitals.hospitals.map((h) => h.id);
  const dept = pick(q.department ?? q.dept, N.findDepartment, deptIds);
  const hospitalId = pick(q.hospital, N.findHospital, hospIds);
  return { dept, hospitalId };
}

const err = (message) => ({ ok: false, error: message, status: 400 });

// Read-backs waiting for the caller's yes, by live call id (or phone). In memory:
// a restart only means the bot reads the details back once more.
const readBacks = new Map();
// Slots offered on each live call: a phone booking must be one of them, so the AI
// can never book a slot it made up (2026-12-12). After a restart there is no list,
// and the normal checks (OP day, OP time, holiday, room left) still apply.
const offered = new Map();
// "... also gets the SMS": son -> മകനും (to the son too).
const ALSO_ML = { son: 'മകനും', daughter: 'മകൾക്കും', wife: 'ഭാര്യയ്ക്കും', husband: 'ഭർത്താവിനും', grandchild: 'കൊച്ചുമക്കൾക്കും', neighbour: 'അയൽക്കാരനും', family: 'വീട്ടുകാർക്കും' };

// ---------- one booking a day per number (2026-12-12, Sreejith) ----------
// A caller who already booked today hears that booking again instead of a new one.
// At most 3 upcoming bookings per number (2026-12-13, Sreejith): a family can book for a
// few people, but one number cannot fill a doctor's OP day. Staff can still book by hand.
export const MAX_UPCOMING = 3;
export function upcomingFor(store, phone) {
  if (!phone) return [];
  return store.list('bookings')
    .filter((b) => b.phone === phone && b.status === 'booked' && b.date >= D.today())
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

function listWords(hospitals, list) {
  const ws = list.map((b) => ({ name: b.name, ...bookingWords(hospitals, b) }));
  return { en: ws.map((w) => `${w.name}, ${w.en}`).join('; '), ml: ws.map((w) => `${w.name}, ${w.ml}`).join('; ') };
}

function limitReached(hospitals, store, phone, liveId) {
  const list = upcomingFor(store, phone);
  if (list.length < MAX_UPCOMING) return null;
  const w = listWords(hospitals, list);
  F.raise(store, { key: `limit:${phone}:${D.today()}`, type: 'booking_limit', phone, name: list[0].name,
    reason: `Tried to book a ${list.length + 1}th upcoming booking on this number${liveId ? '' : ''}. Check it is genuine, not spam.` });
  return {
    ok: false, limit_reached: true, status: 200,
    error: `This number already has ${list.length} upcoming bookings (the limit). Do not book: say say_ml.`,
    say_en: `This number already has ${list.length} upcoming bookings: ${w.en}. That is the limit. You can cancel one, or our team will call you back.`,
    say_ml: `ഈ നമ്പറിൽ ഇപ്പോൾ തന്നെ ${list.length} ബുക്കിംഗുകൾ ഉണ്ട്: ${w.ml}. അതാണ് പരമാവധി. ഒന്ന് ക്യാൻസൽ ചെയ്യാം, അല്ലെങ്കിൽ ഞങ്ങളുടെ ടീം തിരിച്ചു വിളിക്കും.`,
  };
}

// "Do I have a booking?" (2026-12-13): the caller's upcoming bookings, read out by the bot.
export function mine({ hospitals, store }, q) {
  const phone = N.findPhone(String(q.phone || ''));
  const list = upcomingFor(store, phone);
  if (!list.length) {
    return { ok: true, count: 0, say_en: 'There is no upcoming booking on this number.', say_ml: 'ഈ നമ്പറിൽ വരാനുള്ള ബുക്കിംഗ് ഒന്നും ഇല്ല.' };
  }
  const w = listWords(hospitals, list);
  return { ok: true, count: list.length,
    say_en: `You have ${list.length} upcoming booking${list.length > 1 ? 's' : ''}: ${w.en}.`,
    say_ml: `നിങ്ങൾക്ക് ${list.length} ബുക്കിംഗ് ഉണ്ട്: ${w.ml}.` };
}

export function bookedToday(store, phone) {
  if (!phone) return null;
  const t = D.today();
  return store.list('bookings')
    .filter((b) => b.phone === phone && b.status === 'booked' && String(b.createdAt || '').slice(0, 10) === t)
    .at(-1) || null;
}

function bookingWords(hospitals, b) {
  const dept = hospitals.departmentNames[b.dept];
  return {
    en: `${b.hospital}, ${dept.en} OP, ${D.dateEn(b.date)} at ${D.timeEn(b.time)}, token number ${b.token}`,
    ml: `${b.hospitalMl}, ${dept.ml} OP, ${D.dateMl(b.date)} ${D.timeMl(b.time)}, ടോക്കൺ നമ്പർ ${b.token}`,
  };
}

function alreadyBooked(hospitals, b) {
  const w = bookingWords(hospitals, b);
  return {
    ok: false,
    already_booked: true,
    status: 409,
    booking: { date: b.date, time: b.time, token: b.token, hospital: b.hospital, department: b.dept },
    error: 'This number already made a booking today. Do not book again: say say_ml to the caller.',
    say_en: `You already have a booking from this number today: ${w.en}. Sorry, only one booking a day can be made on one number.`,
    say_ml: `ഈ നമ്പറിൽ ഇന്ന് ഒരു ബുക്കിംഗ് ഉണ്ട്: ${w.ml}. ക്ഷമിക്കണം, ഒരു നമ്പറിൽ ഒരു ദിവസം ഒരു ബുക്കിംഗ് മാത്രമേ ചെയ്യാൻ പറ്റൂ.`,
  };
}

// Asked by the bot as the call opens, so the greeting can say it straight away.
export function callerToday({ hospitals, store }, q) {
  const phone = N.findPhone(String(q.phone || ''));
  const b = bookedToday(store, phone);
  if (!b) return { ok: true, booked_today: false };
  const { booking, say_en, say_ml } = alreadyBooked(hospitals, b);
  return { ok: true, booked_today: true, booking, say_en, say_ml };
}

// "10", "10:00", "10.30", "10 am", "2 pm", "2" (= 2 pm: no OP at 2 am) -> "HH:MM".
export function parseTime(v) {
  const m = String(v || '').trim().toLowerCase().match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  if (!m[3] && h >= 1 && h <= 6) h += 12;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export function findSlots({ hospitals, store }, q) {
  const { dept, hospitalId } = resolve(hospitals, q);
  if (!dept) return err('Unknown department. Use one of: eye, diabetes, cardiology, ortho, general.');
  if (!hospitalId) return err('Unknown hospital. Use: kmch (Govt Medical College), nilavu (Nilavu Hospital, Mavoor Road) or sahya (Sahya Multispeciality, Kallai).');
  if (q.source !== 'manual') {
    const full = limitReached(hospitals, store, N.findPhone(String(q.phone || '')), q.live_id);
    if (full) return full;
  }
  const call = new BookingCall({ hospitals, store });
  call.slots.dept = dept;
  call.slots.hospitalId = hospitalId;
  if (q.next_week === true || q.next_week === 'true') call.prefs.from = D.nextMonday(D.today());
  if (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) call.prefs.from = q.from;
  const wd = DAY_NAMES.indexOf(String(q.weekday || '').toLowerCase());
  if (wd !== -1) call.prefs.weekday = wd;
  if (['morning', 'afternoon'].includes(q.part_of_day)) call.prefs.part = q.part_of_day;
  call.maxSlots = 60; // every time on the next days, not just the first 12 slots

  const info = call.deptInfo();
  const h = call.hospital();
  const names = hospitals.departmentNames[dept];
  const found = call.findSlots();
  const closed = call.closed.slice(0, 3).map((c) => ({ date: c.date, name: c.name, say_en: D.dateEn(c.date), say_ml: D.dateMl(c.date) }));
  const sayIt = (s) => ({
    date: s.date, time: s.time, token: s.token,
    say_en: `${D.dateEn(s.date)} at ${D.timeEn(s.time)}`,
    say_ml: `${D.dateMl(s.date)} ${D.timeMl(s.time)}`,
  });
  // The admin panel's manual booking asks for every slot (all: true).
  if (q.all) return { ok: true, slots: found.slice(0, 40).map(sayIt), closed_days: closed, doctor: info.doctor || null };

  // The voice: one slot per day, nearest day first, at the time the caller asked
  // for (or the closest free time that day). Before 2026-12-12 it was always the
  // earliest time, so "10 o'clock?" got "only 8 am" while 10:00 was empty.
  const wanted = parseTime(q.time);
  const byDay = new Map();
  for (const s of found) (byDay.get(s.date) || byDay.set(s.date, []).get(s.date)).push(s);
  const days = [...byDay.values()].slice(0, 3);
  const pick = (list) => (wanted
    ? [...list].sort((a, b) => Math.abs(minutes(a.time) - minutes(wanted)) - Math.abs(minutes(b.time) - minutes(wanted)) || a.time.localeCompare(b.time))[0]
    : list[0]);
  const slots = days.map((list) => sayIt(pick(list)));
  const dayTimes = days.map((list) => ({
    date: list[0].date,
    say_en: D.dateEn(list[0].date),
    say_ml: D.dateMl(list[0].date),
    free_times: list.map((s) => s.time),
    free_times_en: list.map((s) => D.timeEn(s.time)).join(', '),
    free_times_ml: list.map((s) => D.timeMl(s.time)).join(', '),
  }));

  let note;
  if (!slots.length) {
    note = `No free slot for that choice. ${names.en} OP days are ${info.days.map(D.dayNameEn).join(', ')}; OP times are ${info.times.map(D.timeEn).join(', ')}.`;
  } else if (wanted && !info.times.includes(wanted)) {
    note = `This OP has no ${D.timeEn(wanted)} time. Its times are ${info.times.map(D.timeEn).join(', ')}. Say so, then offer the first slot (the nearest time).`;
  } else if (wanted && slots[0].time !== wanted) {
    note = `${D.timeEn(wanted)} is full on ${slots[0].say_en.split(' at ')[0]}. Offer the first slot (the nearest free time), or another day from day_times that has ${D.timeEn(wanted)}.`;
  } else {
    note = 'Offer the first slot. If the caller wants another time or day, choose it from day_times (every free time on each day) and offer that. Never say a time is not free if day_times lists it.';
  }
  if (closed.length) note += ` OP is closed on ${closed.map((c) => `${c.say_en} (${c.name})`).join(', ')}: if the caller asks for that day, say it is a holiday.`;

  if (q.live_id) {
    const k = String(q.live_id);
    const set = offered.get(k) || new Set();
    for (const s of found) set.add(`${hospitalId}|${dept}|${s.date}|${s.time}`);
    offered.set(k, set);
  }
  return {
    ok: true,
    hospital: { id: hospitalId, name: h.name, ml: h.ml },
    department: { id: dept, en: names.en, ml: names.ml },
    doctor: info.doctor || null,
    closed_days: closed,
    op_days_en: info.days.map(D.dayNameEn).join(', '),
    op_days_ml: info.days.map(D.dayNameMl).join(', '),
    op_times_en: info.times.map(D.timeEn).join(', '),
    slots,
    day_times: dayTimes,
    note,
  };
}

export function book({ hospitals, store, calls }, q) {
  const { dept, hospitalId } = resolve(hospitals, q);
  if (!dept || !hospitalId) return err('Unknown department or hospital.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date || '') || !/^\d{2}:\d{2}$/.test(q.time || '')) return err('date must be YYYY-MM-DD and time HH:MM, from find slots.');
  const name = String(q.name || '').trim().slice(0, 60);
  const age = Number(q.age);
  // The patient's problem in the caller's words, read back and kept on the booking (2026-12-13).
  const problem = String(q.problem || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const phone = N.findPhone(String(q.phone || ''));
  if (!name) return err('name is required.');
  if (!(age >= 1 && age <= 120)) return err('age is required (a number).');
  if (!phone) return err(q.source === 'manual' ? 'phone must be a 10-digit Indian mobile number.'
    : 'No caller number on this call, so the booking cannot be made. Ask the caller to call again from their own mobile.');
  // No limit per day any more (2026-12-13, Sreejith): only the same patient at the same
  // hospital OP on the same day is refused, so a booking is never made twice.
  const twice = store.list('bookings').find((b) => b.phone === phone && b.status === 'booked'
    && b.hospitalId === hospitalId && b.dept === dept && b.date === q.date
    && String(b.name).trim().toLowerCase() === name.toLowerCase());
  if (!twice && q.source !== 'manual') {
    const full = limitReached(hospitals, store, phone, q.live_id);
    if (full) return full;
  }
  if (twice) {
    const w = bookingWords(hospitals, twice);
    return {
      ok: false, already_booked: true, duplicate: true, status: 200,
      booking: { date: twice.date, time: twice.time, token: twice.token, hospital: twice.hospital, department: twice.dept },
      error: 'This patient already has this booking. Do not book it again.',
      say_en: `${twice.name} already has this booking: ${w.en}. I will not book it twice.`,
      say_ml: `${twice.name}ക്ക് ഈ ബുക്കിംഗ് ഇപ്പോൾ തന്നെ ഉണ്ട്: ${w.ml}. രണ്ടു തവണ ബുക്ക് ചെയ്യില്ല.`,
    };
  }

  const call = new BookingCall({ hospitals, store, callerPhone: phone });
  Object.assign(call.slots, { dept, hospitalId, name, age, phone, phoneOk: true });
  const info = call.deptInfo();
  if (!info.days.includes(D.weekday(q.date)) || !info.times.includes(q.time) || q.date <= D.today() || q.date > D.addDays(D.today(), 60)) {
    return err('That is not an open OP slot. Call find slots again and offer one of those.');
  }
  const hol = holidayOn(hospitals, store, hospitalId, q.date);
  if (hol) return err(`OP is closed on ${D.dateEn(q.date)} (${hol.name}). Call find slots again.`);
  const manual = q.source === 'manual';
  call.source = manual ? 'manual (admin)' : 'phone (Dosth line)';
  call.bookedBy = manual ? String(q.booked_by || 'admin').slice(0, 40) : 'Dosth AI';
  if (manual) return manualBook({ hospitals, store }, call, q);

  // Read everything back before booking (2026-12-12, Sreejith). The first op_book
  // for these details only returns the read-back; the booking is made when the bot
  // calls again with the same details and confirmed=true after the caller said yes.
  // So the AI cannot skip the read-back or book details it never read out.
  if (store.countBooked(hospitalId, dept, q.date, q.time) >= info.perSlot) {
    return err('That time just filled up. Call find slots again.');
  }
  const offer = q.live_id ? offered.get(String(q.live_id)) : null;
  if (offer && !offer.has(`${hospitalId}|${dept}|${q.date}|${q.time}`)) {
    return err('That slot was not offered on this call. Call op_find_slots and offer one of its slots.');
  }
  const famPhoneAsked = N.findPhone(String(q.family_phone || ''));
  const famRel = famPhoneAsked ? (N.findRelation(N.normalize(String(q.family_relation || ''))) || 'family') : null;
  const sig = JSON.stringify([hospitalId, dept, q.date, q.time, name, age, phone, famPhoneAsked, problem]);
  const key = String(q.live_id || phone);
  const held = readBacks.get(key);
  const fresh = held && held.sig === sig && Date.now() - held.at < 15 * 60 * 1000;
  const names = hospitals.departmentNames[dept];
  const h = call.hospital();
  const doc = info.doctor && /^Dr/.test(info.doctor) ? info.doctor : null; // "OP Unit I" is not a name to read out
  const readBack = {
    en: `Let me check: ${name}, ${age} years. ${h.name}, ${names.en} OP${doc ? `, ${doc}` : ''}, ${D.dateEn(q.date)} at ${D.timeEn(q.time)}${problem ? `, for ${problem}` : ''}. The booking will be on this number${famRel ? `, and your ${famRel} will also get the SMS` : ''}. Is that right? Shall I book it?`,
    ml: `ഒന്ന് ഉറപ്പാക്കട്ടെ: ${name}, ${age} വയസ്സ്. ${h.ml}, ${names.ml} OP${doc ? `, ${doc}` : ''}, ${D.dateMl(q.date)} ${D.timeMl(q.time)}${problem ? `, ${problem}` : ''}. ബുക്കിംഗ് ഈ നമ്പറിൽ ആണ്${famRel ? `, ${ALSO_ML[famRel] || ALSO_ML.family} SMS അയക്കും` : ''}. ഇത് ശരിയാണോ? ബുക്ക് ചെയ്യട്ടെ?`,
  };
  const liveRec = q.live_id ? store.list('calls').find((c) => c.liveId === String(q.live_id)) : null;
  if (!(q.confirmed === true || q.confirmed === 'true') || !fresh) {
    for (const [k, v] of readBacks) if (Date.now() - v.at > 15 * 60 * 1000) readBacks.delete(k);
    readBacks.set(key, { sig, at: Date.now(), lineCount: liveRec ? liveRec.lines.length : 0, misses: 0 });
    return {
      ok: false, needs_confirmation: true, status: 200,
      note: 'Not booked yet. Read say_ml to the caller exactly. When they answer, call op_book again with the same details, confirmed=true and caller_answer = their exact words. If they change anything, call op_book with the new details and without confirmed.',
      say_en: readBack.en, say_ml: readBack.ml,
    };
  }
  // The yes is judged here, from what the caller said after the read-back (the
  // live transcript), not from the AI's reading of it. caller_answer is used only
  // when the transcript line has not arrived.
  const after = liveRec ? liveRec.lines.filter((l, i) => i >= held.lineCount && l.who === 'elder').map((l) => l.ml) : [];
  const answer = after.length ? after.join(' ') : String(q.caller_answer || ''); // every fragment since the read-back
  const verdict = N.clearYes(N.normalize(answer));
  if (verdict === 'no') {
    readBacks.delete(key);
    return { ok: false, caller_said_no: true, status: 200, note: 'Not booked: the caller said no. Ask "What should I change?" and change ONLY that part (keep everything else the same), then call op_book again without confirmed, to read it back again.' };
  }
  // The bot's code asks with only_if_clear on every caller answer after a read-back
  // (2026-12-13): an unclear answer is then left to the AI and is not counted as a miss.
  if (verdict !== 'yes' && (q.only_if_clear === true || q.only_if_clear === 'true')) {
    return { ok: false, unclear: true, status: 200, note: 'Not a clear yes or no. Nothing booked.' };
  }
  if (verdict !== 'yes') {
    held.misses += 1;
    held.lineCount = liveRec ? liveRec.lines.length : 0;
    if (held.misses >= 2) {
      readBacks.delete(key);
      return handoff({ store }, { live_id: q.live_id, phone, name, reason: `Could not get a clear yes to: ${readBack.en} Caller said: "${answer.slice(0, 120)}".` });
    }
    return {
      ok: false, needs_confirmation: true, status: 200,
      note: 'Not booked: the answer was not a clear yes. Say say_ml, then call op_book again with confirmed=true and caller_answer.',
      say_en: `Sorry, I did not catch that. ${readBack.en} Please say yes or no.`,
      say_ml: `ക്ഷമിക്കണം, മനസ്സിലായില്ല. ${readBack.ml.replace('ഒന്ന് ഉറപ്പാക്കട്ടെ: ', '')} അതെ, അല്ലെങ്കിൽ വേണ്ട എന്ന് പറയൂ.`,
    };
  }
  readBacks.delete(key);

  // Keep a record on the family screen, marked as a phone call.
  const live = q.live_id ? store.list('calls').find((c) => c.liveId === String(q.live_id)) : null;
  const rec = live || store.add('calls', {
    kind: 'booking', channel: 'phone (Dosth line)', callerPhone: phone, name,
    startedAt: D.nowIST(), endedAt: D.nowIST(), outcome: 'in progress', lines: [],
  });
  if (live) store.update('calls', live.id, { name });
  call.callId = rec.id;
  call.offer = { list: [{ date: q.date, time: q.time }], idx: 0 };
  const reply = call.book();
  if (!call.booking) {
    store.update('calls', rec.id, { outcome: 'slot full' });
    return err('That time just filled up. Call find slots again.');
  }
  const famPhone = N.findPhone(String(q.family_phone || ''));
  if (famPhone) {
    call.family = { relation: N.findRelation(N.normalize(String(q.family_relation || ''))) || 'family', phone: famPhone };
    call.sendFamilySms();
  }
  const b = store.get('bookings', call.booking.id);
  if (!live) calls.log(rec.id, 'dosth', { ml: reply.ml.split(' വീട്ടിൽ')[0], en: reply.en.split(' Shall I')[0] });
  store.update('calls', rec.id, { outcome: 'booked', bookingId: b.id });
  F.closeForBooking(store, phone, b.id, 'Dosth AI');
  if (problem) store.update('bookings', b.id, { problem });
  // Token first, so a call that ends early still gave it (2026-12-12: the 5-minute
  // limit cut the 18:07 call before the token was said). No phone number is read
  // out: the booking and its SMS go to the number the caller is calling from.
  const bn = hospitals.departmentNames[b.dept];
  return {
    ok: true,
    token: b.token,
    booking_id: b.id,
    family_told: Boolean(famPhone),
    say_en: `Booked. Your token number is ${b.token}. ${b.hospital}, ${bn.en} OP, ${D.dateEn(b.date)} at ${D.timeEn(b.time)}. The booking is made on this number. I will call you the evening before to remind you. Please bring your old prescription.`,
    say_ml: `ബുക്ക് ചെയ്തു. ടോക്കൺ നമ്പർ ${b.token}. ${b.hospitalMl}, ${bn.ml} OP, ${D.dateMl(b.date)} ${D.timeMl(b.time)}. ഈ നമ്പറിലാണ് ബുക്കിംഗ്. തലേദിവസം വൈകിട്ട് ഞാൻ വിളിച്ച് ഓർമ്മിപ്പിക്കാം. പഴയ കുറിപ്പടി എടുക്കാൻ മറക്കരുത്.`,
  };
}

// Cancel from the phone (2026-12-13): read back the caller's latest upcoming booking,
// cancel it only after a clear yes. Only up to 12 hours before the visit; changing the
// day or time is not offered (2026-12-13, Sreejith).
const cancelAsks = new Map(); // phone -> { id, at }
export const CANCEL_MIN_HOURS = 12;
// Hours from now (IST) to a booking's date and time; both strings are IST wall time.
export function hoursUntil(date, time, now = D.nowIST()) {
  return (Date.parse(`${date}T${time}:00Z`) - Date.parse(`${now.replace(' ', 'T')}:00Z`)) / 3.6e6;
}
export async function cancel({ hospitals, store }, q, cancelBooking) {
  const phone = N.findPhone(String(q.phone || ''));
  if (!phone) return err('No caller number on this call.');
  const upcoming = store.list('bookings')
    .filter((b) => b.phone === phone && b.status === 'booked' && b.date >= D.today())
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const b = upcoming.at(-1);
  if (!b) {
    return { ok: false, none: true, status: 200,
      say_en: 'I cannot find an upcoming booking on this number.',
      say_ml: 'ഈ നമ്പറിൽ വരാനുള്ള ബുക്കിംഗ് ഒന്നും കാണുന്നില്ല.' };
  }
  const w = bookingWords(hospitals, b);
  if (hoursUntil(b.date, b.time) < CANCEL_MIN_HOURS) {
    cancelAsks.delete(phone);
    return { ok: false, too_late: true, status: 200,
      note: 'Not cancelled: less than 12 hours before the visit. Changing the day or time is not possible either.',
      say_en: `Sorry, a booking can only be cancelled up to ${CANCEL_MIN_HOURS} hours before the visit. Your booking is ${w.en}, so it can no longer be cancelled.`,
      say_ml: `ക്ഷമിക്കണം, ഡോക്ടറെ കാണുന്നതിന് ${CANCEL_MIN_HOURS} മണിക്കൂർ മുൻപ് വരെ മാത്രമേ ബുക്കിംഗ് ക്യാൻസൽ ചെയ്യാൻ പറ്റൂ. നിങ്ങളുടെ ബുക്കിംഗ് ${w.ml} ആണ്, അതുകൊണ്ട് ഇനി ക്യാൻസൽ ചെയ്യാൻ പറ്റില്ല.` };
  }
  const ask = {
    en: `Shall I cancel this booking: ${b.name}, ${w.en}? Please say yes or no.`,
    ml: `ഈ ബുക്കിംഗ് ക്യാൻസൽ ചെയ്യട്ടെ: ${b.name}, ${w.ml}? അതെ, അല്ലെങ്കിൽ വേണ്ട എന്ന് പറയൂ.`,
  };
  const held = cancelAsks.get(phone);
  const fresh = held && held.id === b.id && Date.now() - held.at < 15 * 60 * 1000;
  if (!(q.confirmed === true || q.confirmed === 'true') || !fresh) {
    cancelAsks.set(phone, { id: b.id, at: Date.now() });
    return { ok: false, needs_confirmation: true, status: 200, say_en: ask.en, say_ml: ask.ml,
      note: 'Not cancelled yet. The read-back is said to the caller; cancel only after a clear yes.' };
  }
  const verdict = N.clearYes(N.normalize(String(q.caller_answer || '')));
  if (verdict === 'no') {
    cancelAsks.delete(phone);
    return { ok: false, caller_said_no: true, status: 200, say_en: 'Okay, I have not cancelled it.', say_ml: 'ശരി, ക്യാൻസൽ ചെയ്തിട്ടില്ല.' };
  }
  if (verdict !== 'yes') {
    if (q.only_if_clear === true || q.only_if_clear === 'true') return { ok: false, unclear: true, status: 200 };
    return { ok: false, needs_confirmation: true, status: 200, say_en: ask.en, say_ml: ask.ml };
  }
  cancelAsks.delete(phone);
  const res = await cancelBooking({ store }, b.id);
  if (!res.ok) return err('Could not cancel. Say a person from the team will call back.');
  // Mark the live call, so its end is not reported as an unfinished booking (2026-12-13).
  const live = q.live_id ? store.list('calls').find((c) => c.liveId === String(q.live_id)) : null;
  if (live) store.update('calls', live.id, { cancelledBookingId: b.id });
  return { ok: true, cancelled: true, token: b.token, status: 200,
    say_en: `Cancelled: ${w.en}.`,
    say_ml: `ക്യാൻസൽ ചെയ്തു: ${w.ml}.` };
}

// Dosth could not understand the caller after two tries: it does not guess. A
// person on the team calls back and finishes the booking (2026-12-12).
export function handoff({ store }, q) {
  const liveId = String(q.live_id || '').slice(0, 40);
  const phone = N.findPhone(String(q.phone || '')) || null;
  const rec = liveId ? store.list('calls').find((c) => c.liveId === liveId) : null;
  F.raise(store, {
    key: `help:${liveId || phone}`, type: 'needs_help', phone, name: q.name || rec?.name || null, ref: rec?.id || null,
    reason: String(q.reason || 'Dosth could not understand the caller.').slice(0, 300),
  });
  if (rec) store.update('calls', rec.id, { outcome: 'handed to a person' });
  return {
    ok: false, handed_off: true, status: 200,
    note: 'Not booked. Say say_ml, then end the call politely. Do not try to book again on this call.',
    say_en: 'Sorry, I could not follow you clearly. Someone from our team will call you back on this number to finish the booking.',
    say_ml: 'ക്ഷമിക്കണം, എനിക്ക് ശരിക്ക് മനസ്സിലായില്ല. ഞങ്ങളുടെ ടീമിലെ ഒരാൾ ഈ നമ്പറിലേക്ക് തിരിച്ചു വിളിച്ച് ബുക്കിംഗ് പൂർത്തിയാക്കി തരും.',
  };
}

// One line of a phone call, sent by Dosth as it happens.
export function liveLine({ store }, q) {
  const liveId = String(q.live_id || '').slice(0, 40);
  const text = String(q.text || '').trim().slice(0, 1000);
  if (!liveId || !text || !['elder', 'dosth'].includes(q.who)) return err('live_id, who and text are required.');
  let rec = store.list('calls').find((c) => c.liveId === liveId);
  if (!rec) {
    const phone = N.findPhone(String(q.phone || ''));
    const past = phone && store.list('bookings').filter((b) => b.phone === phone).at(-1);
    rec = store.add('calls', {
      kind: 'booking', channel: 'phone (Dosth line)', liveId, callerPhone: phone, name: past ? past.name : null,
      startedAt: D.nowIST(), outcome: 'on the phone', lines: [],
    });
  }
  const lines = [...rec.lines, { who: q.who, at: D.nowIST().slice(11), ml: text, en: null, seq: Number(q.seq) || rec.lines.length + 1 }]
    .sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const patch = { lines, lastAt: Date.now(), endedAt: D.nowIST() };
  if (q.direction) patch.direction = String(q.direction).slice(0, 20);
  store.update('calls', rec.id, patch);
  if (q.who === 'elder' && N.isEmergency(N.normalize(text))) {
    F.raise(store, { key: `emergency:${liveId}`, type: 'emergency', phone: rec.callerPhone, name: rec.name, ref: rec.id,
      reason: `Caller said: "${text.slice(0, 160)}". Dosth tells them to call 108; check on them.` });
  }
  return { ok: true };
}

// A booking made by a person from the admin panel, after calling the elder back.
// Same engine, same token, SMS and reminder; no call record.
function manualBook({ hospitals, store }, call, q) {
  call.offer = { list: [{ date: q.date, time: q.time }], idx: 0 };
  call.book();
  if (!call.booking) return err('That time just filled up. Pick another slot.');
  const famPhone = N.findPhone(String(q.family_phone || ''));
  if (famPhone) {
    call.family = { relation: N.findRelation(N.normalize(String(q.family_relation || ''))) || 'family', phone: famPhone };
    call.sendFamilySms();
  }
  const b = store.get('bookings', call.booking.id);
  if (q.followup_id) {
    store.update('followups', String(q.followup_id), { status: 'done', doneAt: D.nowIST(), doneBy: call.bookedBy, bookingId: b.id, note: 'booked by hand' });
  }
  F.closeForBooking(store, b.phone, b.id, call.bookedBy);
  return { ok: true, token: b.token, booking_id: b.id, booking: b };
}

// End of a phone call, reported by the Dosth bot (2026-12-12). Raises the
// "needs a human" items: AI error, AI silent, booking not finished.
export function endCall({ store }, q) {
  const liveId = String(q.live_id || '').slice(0, 40);
  const phone = N.findPhone(String(q.phone || '')) || null;
  const secs = Math.round(Number(q.secs) || 0);
  const turns = Number(q.turns) || 0;
  const direction = String(q.direction || 'in');
  let rec = liveId ? store.list('calls').find((c) => c.liveId === liveId) : null;
  if (!rec && liveId) {
    rec = store.add('calls', {
      kind: 'booking', channel: 'phone (Dosth line)', liveId, callerPhone: phone, name: null,
      startedAt: D.nowIST(), outcome: 'on the phone', lines: [],
    });
  }
  const booked = Boolean(rec && rec.bookingId);
  const error = String(q.error || '').slice(0, 300);
  const callerSpoke = rec ? rec.lines.some((l) => l.who === 'elder') : Boolean(q.caller_spoke);
  let outcome = booked ? 'booked' : 'not booked';
  const base = { phone, name: rec?.name || null, ref: rec?.id || null };
  if (error) {
    outcome = 'AI error';
    F.raise(store, { ...base, key: `err:${liveId}`, type: 'ai_error', reason: `${direction === 'in' ? 'Incoming' : 'Outgoing ' + direction} call, ${secs}s: ${error}` });
  } else if (q.silent) {
    outcome = 'AI silent';
    F.raise(store, { ...base, key: `silent:${liveId}`, type: 'ai_silent', reason: `The caller spoke but Dosth never answered (${secs}s call).` });
  } else if (rec?.outcome === 'handed to a person') {
    outcome = 'handed to a person'; // its "needs help" item is already raised
  } else if (!booked && rec?.cancelledBookingId) {
    outcome = 'cancelled a booking'; // the caller rang to cancel: nothing left to do
  } else if (!booked && phone && bookedToday(store, phone)) {
    // Already booked today from this number (one a day): a later call that ends without a
    // new booking is not a failed booking (2026-12-13: two false alerts after token 9).
    outcome = 'already booked today';
  } else if (!booked && direction === 'in' && (callerSpoke || secs >= 8)) {
    F.raise(store, { ...base, key: `unfinished:${liveId}`, type: 'booking_unfinished',
      reason: callerSpoke ? `Call ended without a booking after ${secs}s, ${turns} turn(s).` : `Hung up after ${secs}s without saying anything.` });
  }
  if (rec) store.update('calls', rec.id, { outcome, endedAt: D.nowIST(), secs, turns, direction, lastAt: null, error: error || null });
  return { ok: true, outcome };
}
