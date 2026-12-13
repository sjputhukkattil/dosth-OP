// Full booking calls, run through the same engine the voice app uses.
// Run: npm test   (no keys, no network)

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BookingCall } from '../src/booking.js';
import { Store } from '../src/store.js';
import * as N from '../src/nlu.js';
import * as phone from '../src/phone-api.js';
import { Calls } from '../src/calls.js';

const hospitals = JSON.parse(fs.readFileSync(new URL('../data/hospital.json', import.meta.url), 'utf8'));
process.env.DEMO_TODAY = '2026-11-30'; // a Monday

function talk(lines, phone = '9847012345', store = new Store(null)) {
  const call = new BookingCall({ hospitals, store, callerPhone: phone });
  const replies = [call.start()];
  for (const l of lines) replies.push(call.turn(l).reply);
  return { call, replies, store };
}

test('Malayalam: one sentence gives doctor + hospital, then name, age, phone, slot, family SMS', () => {
  const { call, store, replies } = talk([
    'എനിക്ക് മെഡിക്കൽ കോളേജിൽ കണ്ണ് ഡോക്ടറെ കാണണം', 'എന്റെ പേര് രാധ', 'എഴുപത്തിരണ്ട് വയസ്സ്',
    'അതെ', 'ശരി', 'അതെ, മകൻ', 'ഒമ്പത് എട്ട് നാല് ഏഴ് പൂജ്യം 5 4 3 2 1', 'ശരി',
  ]);
  assert.equal(call.done, true);
  const [b] = store.list('bookings');
  assert.equal(b.name, 'രാധ');
  assert.equal(b.age, 72);
  assert.equal(b.dept, 'eye');
  assert.equal(b.date, '2026-12-01'); // Tuesday: eye OP day
  assert.equal(b.token, 1);
  assert.deepEqual(b.family, { relation: 'son', phone: '9847054321' });
  assert.equal(store.list('sms').length, 2);
  assert.equal(store.list('reminders')[0].due, '2026-11-30 18:00');
  assert.match(replies.at(-1).ml, /കുറിപ്പടി/); // "bring your old prescription"
});

test('asks only what is missing, one question at a time', () => {
  const { replies } = talk(['കണ്ണ്']);
  assert.match(replies[1].en, /Which hospital/);
});

test('"no" moves to the next OP day, "morning only" filters, "next week" jumps', () => {
  const { call, store } = talk(['diabetes, nilavu hospital', 'my name is Kumaran', '68', 'yes', 'no', 'morning only', 'yes', 'no']);
  const [b] = store.list('bookings');
  assert.equal(b.date, '2026-12-03'); // Nilavu diabetes: Tue 1 Dec refused -> Thu 3 Dec
  assert.equal(b.doctor, 'Dr. Faisal Rahman');
  assert.ok(Number(b.time.slice(0, 2)) < 12);
  assert.equal(call.done, true);

  const next = talk(['heart doctor next week, medical college', 'Mary', '75', 'yes', 'ok', 'no']);
  assert.equal(next.store.list('bookings')[0].date, '2026-12-09'); // Wednesday of next week
});

test('a wrong phone number is corrected by voice', () => {
  const { store } = talk(['ortho medical college', 'Ali', '70', 'no', '9 8 9 5 0 1 1 1 1 1', 'yes', 'yes', 'no']);
  assert.equal(store.list('bookings')[0].phone, '9895011111');
});

test('a day with no OP is explained', () => {
  const { replies } = talk(['eye medical college', 'Ravi', '66', 'yes', 'monday']);
  assert.match(replies.at(-1).en, /no Eye .* OP on Monday/);
});

test('tokens count up for the same slot', () => {
  const store = new Store(null);
  talk(['eye medical college', 'A', '70', 'yes', 'yes', 'no'], '9000000001', store);
  talk(['eye medical college', 'B', '71', 'yes', 'yes', 'no'], '9000000002', store);
  assert.deepEqual(store.list('bookings').map((b) => b.token), [1, 2]);
});

test('never gives medical advice; sends emergencies to 108', () => {
  const advice = talk(['എന്ത് മരുന്ന് കഴിക്കണം']);
  assert.match(advice.replies[1].en, /ask the doctor/);
  assert.equal(advice.call.done, false);
  const emergency = talk(['നെഞ്ചുവേദന ഉണ്ട്']);
  assert.match(emergency.replies[1].en, /108/);
  assert.equal(emergency.call.outcome, 'emergency');
});

test('understanding helpers', () => {
  assert.equal(N.yesOrNo('വേണ്ട'), 'no'); // "don't want" must not read as "want"
  assert.equal(N.yesOrNo('ശരി'), 'yes');
  assert.equal(N.findPhone('+91 98470 12345'), '9847012345');
  assert.equal(N.findPhone('nine eight double four seven zero one two three four'), '9844701234');
  assert.equal(N.findAge('എൺപത്തിയഞ്ച് വയസ്സ്', true), 85);
  assert.equal(N.findName('my name is mary joseph', true), 'Mary Joseph');
});

// 2026-12-12: holidays, fictional hospitals, "needs a human" follow-ups.
test('holidays are never offered or booked', () => {
  const store = new Store(null);
  // Sahya general OP is Mon-Sat; Sat 19 Dec is its training day, Fri 25 Dec is Christmas for all.
  const r = phone.findSlots({ hospitals, store }, { department: 'general', hospital: 'sahya', from: '2026-12-19', all: true });
  assert.ok(r.slots.every((s) => s.date !== '2026-12-19' && s.date !== '2026-12-25'));
  assert.equal(r.closed_days[0].date, '2026-12-19');
  const b = phone.book({ hospitals, store }, { department: 'general', hospital: 'kmch', date: '2026-12-25', time: '09:00', name: 'A', age: 70, phone: '9847012345', source: 'manual' });
  assert.equal(b.ok, false);
  store.add('holidays', { date: '2026-12-21', name: 'Strike', hospitals: ['nilavu'] });
  const n = phone.findSlots({ hospitals, store }, { department: 'general', hospital: 'nilavu', from: '2026-12-21', all: true });
  assert.ok(n.slots.every((s) => s.date !== '2026-12-21'));
});

test('fictional hospitals are understood by name', () => {
  assert.equal(N.findHospital(N.normalize('നിലാവ് ഹോസ്പിറ്റൽ')), 'nilavu');
  assert.equal(N.findHospital(N.normalize('sahya hospital kallai')), 'sahya');
  assert.equal(N.findHospital(N.normalize('medical college')), 'kmch');
});

test('calls that need a human raise one follow-up each, and a booking closes them', () => {
  const store = new Store(null);
  phone.liveLine({ store }, { live_id: 'a1', phone: '9847012345', who: 'elder', text: 'nenju vedana, chest pain', seq: 1 });
  phone.endCall({ store }, { live_id: 'a1', phone: '9847012345', direction: 'in', secs: 30, turns: 2 });
  phone.endCall({ store }, { live_id: 'a1', phone: '9847012345', direction: 'in', secs: 30, turns: 2 }); // repeat: no duplicate
  phone.endCall({ store }, { live_id: 'b2', phone: '9895011111', direction: 'in', secs: 9, turns: 0, error: '401 invalid key' });
  const types = store.list('followups').map((f) => f.type).sort();
  assert.deepEqual(types, ['ai_error', 'booking_unfinished', 'emergency']);
  const r = phone.book({ hospitals, store }, { department: 'eye', hospital: 'nilavu', date: '2026-12-02', time: '09:30', name: 'Radha', age: 72, phone: '9847012345', source: 'manual' });
  assert.equal(r.ok, true);
  const open = store.list('followups').filter((f) => f.status === 'open').map((f) => f.type).sort();
  assert.deepEqual(open, ['ai_error', 'emergency']); // emergencies stay open for a person to check
});

// ---------- 2026-12-12: from the 18:07 test call and the stress test ----------

test('the voice can ask for a time: 10 am is offered when it is free, with every free time per day', () => {
  const store = new Store(null);
  const plain = phone.findSlots({ hospitals, store }, { department: 'general', hospital: 'kmch' });
  assert.equal(plain.slots[0].time, '08:00'); // no wish: earliest
  assert.deepEqual(plain.day_times[0].free_times, ['08:00', '09:00', '10:00', '11:00', '14:00']);
  const ten = phone.findSlots({ hospitals, store }, { department: 'general', hospital: 'kmch', time: '10' });
  assert.equal(ten.slots[0].time, '10:00');
  assert.equal(ten.slots[0].date, '2026-12-01');
  const half = phone.findSlots({ hospitals, store }, { department: 'eye', hospital: 'nilavu', time: '10:00' });
  assert.match(half.note, /no 10 am time/); // Nilavu eye runs at 9:30, 10:30, 11:30
  assert.equal(phone.parseTime('2'), '14:00');
  assert.equal(phone.parseTime('10.30 am'), '10:30');
  assert.equal(phone.parseTime('ten'), null);
});

test('no limit per day: more bookings from one number are fine, only the same patient twice is refused', () => {
  const store = new Store(null);
  const ctx = { hospitals, store, calls: new Calls({ hospitals, store }) };
  const details = { department: 'general', hospital: 'kmch', date: '2026-12-01', time: '10:00', name: 'Radha', age: 72, phone: '9847012345', live_id: 'x' };
  phone.book(ctx, details); // read-back first
  const first = phone.book(ctx, { ...details, confirmed: true, caller_answer: 'ശരി' });
  assert.equal(first.ok, true);
  assert.match(first.say_ml, /^ബുക്ക് ചെയ്തു\. ടോക്കൺ നമ്പർ/); // token first
  assert.doesNotMatch(first.say_ml, /\d \d \d/); // the number is never read out
  const slots = phone.findSlots({ hospitals, store }, { department: 'eye', hospital: 'kmch', phone: '9847012345' });
  assert.ok(slots.slots.length > 0); // a second booking can be looked up
  const twice = phone.book(ctx, { ...details, time: '11:00', live_id: 'y' });
  assert.equal(twice.duplicate, true); // same patient, same OP, same day
  assert.match(twice.say_en, /Radha already has this booking/);
  const other = { department: 'eye', hospital: 'nilavu', date: '2026-12-02', time: '10:30', name: 'Gopi', age: 70, phone: '9847012345', live_id: 'z' };
  phone.book(ctx, other);
  assert.equal(phone.book(ctx, { ...other, confirmed: true, caller_answer: 'yes' }).ok, true);
  assert.equal(store.list('bookings').filter((b) => b.status === 'booked').length, 2);
  // No caller number: no booking, and a clear line for the bot.
  const anon = phone.book({ hospitals, store }, { department: 'eye', hospital: 'kmch', date: '2026-12-04', time: '09:00', name: 'X', age: 70 });
  assert.match(anon.error, /No caller number/);
});

test('a cancelled token is reused, never handed out twice; far-future dates are refused', () => {
  const store = new Store(null);
  const book = (n, p) => phone.book({ hospitals, store }, { department: 'eye', hospital: 'kmch', date: '2026-12-01', time: '11:00', name: n, age: 70, phone: p, source: 'manual' });
  const [a, b, c] = [book('A', '9847000001'), book('B', '9847000002'), book('C', '9847000003')];
  assert.deepEqual([a.token, b.token, c.token], [21, 22, 23]);
  store.update('bookings', a.booking_id, { status: 'cancelled' });
  const d = book('D', '9847000004');
  assert.equal(d.token, 21);
  const far = phone.book({ hospitals, store }, { department: 'eye', hospital: 'kmch', date: '2030-01-01', time: '09:00', name: 'F', age: 70, phone: '9847000005', source: 'manual' });
  assert.equal(far.ok, false);
});

test('everything is read back before a phone booking; the booking needs the same details and a yes', () => {
  const store = new Store(null);
  const ctx = { hospitals, store, calls: new Calls({ hospitals, store }) };
  const d = { department: 'eye', hospital: 'nilavu', date: '2026-12-02', time: '10:30', name: 'Radha', age: 72, phone: '9847012345', live_id: 'rb', family_relation: 'son', family_phone: '9847054321' };
  // Straight to confirmed=true without a read-back: not booked, read-back returned.
  const skipped = phone.book(ctx, { ...d, confirmed: true, caller_answer: 'ശരി' });
  assert.equal(skipped.needs_confirmation, true);
  assert.equal(store.list('bookings').length, 0);
  for (const part of [/Radha, 72 വയസ്സ്/, /നിലാവ്|Nilavu/, /Dr\. Anjali Menon/, /ബുധനാഴ്ച, ഡിസംബർ 2 രാവിലെ 10\.30 മണിക്ക്/, /ഈ നമ്പറിൽ/, /മകനും SMS/]) assert.match(skipped.say_ml, part);
  assert.doesNotMatch(skipped.say_ml, /9847|9 8 4 7/); // no number read out
  // Caller changed the time: the old read-back does not count.
  const changed = phone.book(ctx, { ...d, time: '11:30', confirmed: true, caller_answer: 'ശരി' });
  assert.equal(changed.needs_confirmation, true);
  // Unclear answers ("ആ", "10 മണിക്ക് okay") are not a yes.
  const unclear = phone.book(ctx, { ...d, time: '11:30', confirmed: true, caller_answer: 'ആ' });
  assert.equal(unclear.needs_confirmation, true);
  assert.match(unclear.say_ml, /^ക്ഷമിക്കണം, മനസ്സിലായില്ല/);
  // A clear yes books it.
  const done = phone.book(ctx, { ...d, time: '11:30', confirmed: true, caller_answer: 'അതെ, ബുക്ക് ചെയ്തോ' });
  assert.equal(done.ok, true);
  assert.equal(store.list('bookings')[0].time, '11:30');
  assert.equal(store.list('sms').length, 2); // elder + son
});

test('the yes is taken from the caller\'s own words; two unclear answers go to a person; no made-up slots', () => {
  const store = new Store(null);
  const ctx = { hospitals, store, calls: new Calls({ hospitals, store }) };
  const live = (who, text, seq) => phone.liveLine({ store }, { live_id: 'h1', phone: '9895011111', who, text, seq });
  live('elder', 'കണ്ണ് ഡോക്ടർ, മെഡിക്കൽ കോളേജ്', 1);
  phone.findSlots({ hospitals, store }, { department: 'eye', hospital: 'kmch', live_id: 'h1', phone: '9895011111' });
  const d = { department: 'eye', hospital: 'kmch', date: '2026-12-01', time: '09:00', name: 'Ammu', age: 80, phone: '9895011111', live_id: 'h1' };
  // A slot never offered on this call is refused.
  const madeUp = phone.book(ctx, { ...d, date: '2026-12-29' });
  assert.match(madeUp.error, /not offered/);
  phone.book(ctx, d); // read-back
  // The caller said "ആ"; the AI claims "yes": the transcript wins.
  live('elder', 'ആ', 2);
  const r1 = phone.book(ctx, { ...d, confirmed: true, caller_answer: 'yes' });
  assert.equal(r1.needs_confirmation, true);
  live('elder', 'എന്താ?', 3);
  const r2 = phone.book(ctx, { ...d, confirmed: true, caller_answer: 'yes' });
  assert.equal(r2.handed_off, true);
  assert.match(r2.say_ml, /തിരിച്ചു വിളിച്ച്/);
  assert.equal(store.list('bookings').length, 0);
  const help = store.list('followups').filter((f) => f.type === 'needs_help');
  assert.equal(help.length, 1);
  assert.equal(help[0].phone, '9895011111');
  // End of call: no second "booking not finished" item for the same call.
  phone.endCall({ store }, { live_id: 'h1', phone: '9895011111', direction: 'in', secs: 90, turns: 6 });
  assert.equal(store.list('followups').length, 1);
});

test('the read-back includes the patient\'s problem, and the booking keeps it; a changed problem needs a new read-back', () => {
  const store = new Store(null);
  const ctx = { hospitals, store, calls: new Calls({ hospitals, store }) };
  const d = { department: 'eye', hospital: 'nilavu', date: '2026-12-02', time: '10:30', name: 'Jyothi', age: 58, phone: '9847099999', problem: 'knee pain' };
  const rb = phone.book(ctx, d);
  assert.equal(rb.needs_confirmation, true);
  assert.match(rb.say_en, /Jyothi, 58 years.*, for knee pain\./);
  assert.match(rb.say_ml, /Jyothi, 58 വയസ്സ്.*, knee pain\./);
  const changed = phone.book(ctx, { ...d, problem: 'back pain', confirmed: true, caller_answer: 'yes' });
  assert.equal(changed.needs_confirmation, true);
  const done = phone.book(ctx, { ...d, problem: 'back pain', confirmed: true, caller_answer: 'yes' });
  assert.equal(done.ok, true);
  assert.equal(store.list('bookings')[0].problem, 'back pain');
});

test('only_if_clear leaves unclear answers to the AI; cancel needs a read-back and a clear yes', async () => {
  const store = new Store(null);
  const ctx = { hospitals, store, calls: new Calls({ hospitals, store }) };
  const d = { department: 'eye', hospital: 'nilavu', date: '2026-12-02', time: '10:30', name: 'Ammu', age: 70, phone: '9847011111', problem: 'blurred eyes' };
  phone.book(ctx, d);
  const unclear = phone.book(ctx, { ...d, confirmed: true, caller_answer: 'change the age to 60', only_if_clear: true });
  assert.equal(unclear.unclear, true);
  assert.equal(phone.book(ctx, { ...d, confirmed: true, caller_answer: 'ആ അതെ', only_if_clear: true }).ok, true);
  let cancelled = null;
  const fakeCancel = async ({ store: s }, id) => { cancelled = id; s.update('bookings', id, { status: 'cancelled' }); return { ok: true }; };
  const none = await phone.cancel({ hospitals, store }, { phone: '9847022222' }, fakeCancel);
  assert.equal(none.none, true);
  const skip = await phone.cancel({ hospitals, store }, { phone: '9847011111', confirmed: true, caller_answer: 'yes' }, fakeCancel);
  assert.equal(skip.needs_confirmation, true); // no read-back yet
  assert.match(skip.say_en, /Shall I cancel this booking: Ammu/);
  assert.equal((await phone.cancel({ hospitals, store }, { phone: '9847011111', confirmed: true, caller_answer: 'mm', only_if_clear: true }, fakeCancel)).unclear, true);
  const no = await phone.cancel({ hospitals, store }, { phone: '9847011111', confirmed: true, caller_answer: 'വേണ്ട' }, fakeCancel);
  assert.equal(no.caller_said_no, true);
  assert.equal(cancelled, null);
  await phone.cancel({ hospitals, store }, { phone: '9847011111' }, fakeCancel);
  const yes = await phone.cancel({ hospitals, store }, { phone: '9847011111', confirmed: true, caller_answer: 'yes cancel it' }, fakeCancel);
  assert.equal(yes.cancelled, true);
  assert.equal(store.list('bookings')[0].status, 'cancelled');
});

test('a call that ends without a booking raises no alert when the number already booked today or cancelled', async () => {
  const store = new Store(null);
  const ctx = { hospitals, store, calls: new Calls({ hospitals, store }) };
  const open = () => store.list('followups').filter((f) => f.type === 'booking_unfinished' && f.status !== 'done').length;
  const line = (id) => phone.liveLine({ store }, { live_id: id, phone: '9847033333', who: 'elder', text: 'hello', seq: 1 });
  line('a1'); phone.endCall({ store }, { live_id: 'a1', phone: '9847033333', secs: 40, turns: 3 });
  assert.equal(open(), 1); // nothing booked yet: a person should follow up
  const d = { department: 'eye', hospital: 'nilavu', date: '2026-12-02', time: '10:30', name: 'Ammu', age: 70, phone: '9847033333' };
  phone.book(ctx, d); phone.book(ctx, { ...d, confirmed: true, caller_answer: 'yes' });
  assert.equal(open(), 0); // the booking closes it
  line('a2'); assert.equal(phone.endCall({ store }, { live_id: 'a2', phone: '9847033333', secs: 61, turns: 3 }).outcome, 'already booked today');
  assert.equal(open(), 0);
  const fakeCancel = async ({ store: s }, id) => { s.update('bookings', id, { status: 'cancelled' }); return { ok: true }; };
  line('a3');
  await phone.cancel({ hospitals, store }, { phone: '9847033333', live_id: 'a3' }, fakeCancel);
  await phone.cancel({ hospitals, store }, { phone: '9847033333', live_id: 'a3', confirmed: true, caller_answer: 'yes' }, fakeCancel);
  assert.equal(phone.endCall({ store }, { live_id: 'a3', phone: '9847033333', secs: 50, turns: 4 }).outcome, 'cancelled a booking');
  assert.equal(open(), 0);
});

test('cancel only up to 12 hours before the visit', async () => {
  assert.equal(phone.hoursUntil('2026-12-15', '10:00', '2026-12-14 22:00'), 12);
  assert.ok(phone.hoursUntil('2026-12-15', '10:00', '2026-12-14 22:01') < 12);
  const store = new Store(null);
  // A booking later "today" (DEMO_TODAY) at 00:00 has already passed: too late.
  store.add('bookings', { phone: '9847044444', status: 'booked', date: process.env.DEMO_TODAY, time: '00:00', token: 3, name: 'Ravi', hospital: 'Nilavu Hospital, Mavoor Road', hospitalMl: 'നിലാവ്', dept: 'eye', createdAt: '2026-11-29 10:00' });
  let called = false;
  const r = await phone.cancel({ hospitals, store }, { phone: '9847044444' }, async () => { called = true; return { ok: true }; });
  assert.equal(r.too_late, true);
  assert.match(r.say_en, /only be cancelled up to 12 hours/);
  assert.equal(called, false);
  assert.equal(store.list('bookings')[0].status, 'booked');
});

test('the demo login gets no transcripts or quoted caller words', async () => {
  const admin = await import('../src/admin.js');
  const store = new Store(null);
  phone.liveLine({ store }, { live_id: 'd1', phone: '9847055555', who: 'elder', text: 'എനിക്ക് നെഞ്ചുവേദന', seq: 1 });
  phone.endCall({ store }, { live_id: 'd1', phone: '9847055555', secs: 30, turns: 2 });
  store.add('followups', { type: 'emergency', status: 'open', phone: '9847055555', reason: 'Caller said: "I have chest pain". Check on them.', at: '2026-11-30 10:00' });
  const demo = await admin.data('demo', { hospitals, store });
  assert.equal(demo.transcriptsHidden, true);
  assert.ok(demo.opCalls.length && demo.opCalls.every((c) => c.lines.length === 0 && c.lineCount >= 1));
  assert.ok(demo.followups.every((f) => !/chest pain/.test(f.reason)));
  assert.ok(!JSON.stringify(demo).includes('നെഞ്ചുവേദന'));
  assert.ok(!JSON.stringify(demo).includes('9847055555'));
  const adm = await admin.data('admin', { hospitals, store });
  assert.ok(adm.opCalls[0].lines.length >= 1);
});

test('at most 3 upcoming bookings per number; the 4th is refused with an alert; "my bookings" lists them; no SMS claim', () => {
  const store = new Store(null);
  const ctx = { hospitals, store, calls: new Calls({ hospitals, store }) };
  const ph = '9847066666';
  const names = ['Ammu', 'Gopi', 'Lakshmi'];
  for (const [i, name] of names.entries()) {
    const d = { department: 'eye', hospital: 'nilavu', date: '2026-12-02', time: '10:30', name, age: 60 + i, phone: ph, live_id: `l${i}` };
    phone.book(ctx, d);
    const r = phone.book(ctx, { ...d, confirmed: true, caller_answer: 'yes' });
    assert.equal(r.ok, true);
    assert.doesNotMatch(r.say_en, /SMS/);
    assert.doesNotMatch(r.say_ml, /SMS/);
  }
  const slots = phone.findSlots({ hospitals, store }, { department: 'general', hospital: 'kmch', phone: ph });
  assert.equal(slots.limit_reached, true);
  assert.match(slots.say_en, /already has 3 upcoming bookings/);
  const fourth = phone.book(ctx, { department: 'general', hospital: 'kmch', date: '2026-12-01', time: '10:00', name: 'Ravi', age: 70, phone: ph });
  assert.equal(fourth.limit_reached, true);
  assert.equal(store.list('followups').filter((f) => f.type === 'booking_limit').length, 1); // one alert, not one per try
  const m = phone.mine({ hospitals, store }, { phone: ph });
  assert.equal(m.count, 3);
  assert.match(m.say_en, /You have 3 upcoming bookings: Ammu/);
  assert.equal(phone.mine({ hospitals, store }, { phone: '9847077777' }).count, 0);
  // Staff can still book by hand.
  const manual = phone.book({ hospitals, store }, { department: 'eye', hospital: 'nilavu', date: '2026-12-02', time: '10:30', name: 'Ravi', age: 70, phone: ph, source: 'manual' });
  assert.equal(manual.ok, true);
});
