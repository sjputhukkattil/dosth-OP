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

export function findSlots({ hospitals, store }, q) {
  const { dept, hospitalId } = resolve(hospitals, q);
  if (!dept) return err('Unknown department. Use one of: eye, diabetes, cardiology, ortho, general.');
  if (!hospitalId) return err('Unknown hospital. Use: kmch (Govt Medical College), nilavu (Nilavu Hospital, Mavoor Road) or sahya (Sahya Multispeciality, Kallai).');
  const call = new BookingCall({ hospitals, store });
  call.slots.dept = dept;
  call.slots.hospitalId = hospitalId;
  if (q.next_week === true || q.next_week === 'true') call.prefs.from = D.nextMonday(D.today());
  if (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) call.prefs.from = q.from;
  const wd = DAY_NAMES.indexOf(String(q.weekday || '').toLowerCase());
  if (wd !== -1) call.prefs.weekday = wd;
  if (['morning', 'afternoon'].includes(q.part_of_day)) call.prefs.part = q.part_of_day;
  if (q.all) call.maxSlots = 40;

  const info = call.deptInfo();
  const h = call.hospital();
  const names = hospitals.departmentNames[dept];
  // One slot per day, nearest first: easy for a voice to offer one at a time.
  const seen = new Set();
  const found = call.findSlots();
  const closed = call.closed.slice(0, 3).map((c) => ({ date: c.date, name: c.name, say_en: D.dateEn(c.date), say_ml: D.dateMl(c.date) }));
  // The admin panel's manual booking asks for every slot (all: true); the voice gets one per day.
  const picked = q.all ? found.slice(0, 40) : found.filter((s) => !seen.has(s.date) && seen.add(s.date)).slice(0, 3);
  const slots = picked.map((s) => ({
    date: s.date, time: s.time, token: s.token,
    say_en: `${D.dateEn(s.date)} at ${D.timeEn(s.time)}`,
    say_ml: `${D.dateMl(s.date)} ${D.timeMl(s.time)}`,
  }));
  return {
    ok: true,
    hospital: { id: hospitalId, name: h.name, ml: h.ml },
    department: { id: dept, en: names.en, ml: names.ml },
    doctor: info.doctor || null,
    closed_days: closed,
    op_days_en: info.days.map(D.dayNameEn).join(', '),
    op_days_ml: info.days.map(D.dayNameMl).join(', '),
    slots,
    note: (slots.length ? 'Offer the first slot. If the caller says no, offer the next one.' : `No free slot for that choice. ${names.en} OP days are ${info.days.map(D.dayNameEn).join(', ')}.`)
      + (closed.length ? ` OP is closed on ${closed.map((c) => `${c.say_en} (${c.name})`).join(', ')}: if the caller asks for that day, say it is a holiday.` : ''),
  };
}

export function book({ hospitals, store, calls }, q) {
  const { dept, hospitalId } = resolve(hospitals, q);
  if (!dept || !hospitalId) return err('Unknown department or hospital.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date || '') || !/^\d{2}:\d{2}$/.test(q.time || '')) return err('date must be YYYY-MM-DD and time HH:MM, from find slots.');
  const name = String(q.name || '').trim().slice(0, 60);
  const age = Number(q.age);
  const phone = N.findPhone(String(q.phone || ''));
  if (!name) return err('name is required.');
  if (!(age >= 1 && age <= 120)) return err('age is required (a number).');
  if (!phone) return err('phone must be a 10-digit Indian mobile number.');

  const call = new BookingCall({ hospitals, store, callerPhone: phone });
  Object.assign(call.slots, { dept, hospitalId, name, age, phone, phoneOk: true });
  const info = call.deptInfo();
  if (!info.days.includes(D.weekday(q.date)) || !info.times.includes(q.time) || q.date <= D.today()) {
    return err('That is not an open OP slot. Call find slots again and offer one of those.');
  }
  const hol = holidayOn(hospitals, store, hospitalId, q.date);
  if (hol) return err(`OP is closed on ${D.dateEn(q.date)} (${hol.name}). Call find slots again.`);
  const manual = q.source === 'manual';
  call.source = manual ? 'manual (admin)' : 'phone (Dosth line)';
  call.bookedBy = manual ? String(q.booked_by || 'admin').slice(0, 40) : 'Dosth AI';
  if (manual) return manualBook({ hospitals, store }, call, q);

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
  return {
    ok: true,
    token: b.token,
    booking_id: b.id,
    family_told: Boolean(famPhone),
    say_en: `Booked. ${b.hospital}, ${b.deptName} OP, ${D.dateEn(b.date)} at ${D.timeEn(b.time)}. Token number ${b.token}. SMS sent${famPhone ? ' to you and your family' : ''}. I will call you the evening before. Bring your old prescription.`,
    say_ml: `ബുക്ക് ചെയ്തു. ${b.hospitalMl}, ${hospitals.departmentNames[b.dept].ml} OP, ${D.dateMl(b.date)} ${D.timeMl(b.time)}. ടോക്കൺ നമ്പർ ${b.token}. SMS അയച്ചിട്ടുണ്ട്. തലേദിവസം വൈകിട്ട് ഞാൻ വിളിച്ച് ഓർമ്മിപ്പിക്കാം. പഴയ കുറിപ്പടി എടുക്കാൻ മറക്കരുത്.`,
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
  } else if (!booked && direction === 'in' && (callerSpoke || secs >= 8)) {
    F.raise(store, { ...base, key: `unfinished:${liveId}`, type: 'booking_unfinished',
      reason: callerSpoke ? `Call ended without a booking after ${secs}s, ${turns} turn(s).` : `Hung up after ${secs}s without saying anything.` });
  }
  if (rec) store.update('calls', rec.id, { outcome, endedAt: D.nowIST(), secs, turns, direction, lastAt: null, error: error || null });
  return { ok: true, outcome };
}
