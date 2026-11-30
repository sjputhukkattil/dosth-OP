// Full booking calls, run through the same engine the voice app uses.
// Run: npm test   (no keys, no network)

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BookingCall } from '../src/booking.js';
import { Store } from '../src/store.js';
import * as N from '../src/nlu.js';

const hospitals = JSON.parse(fs.readFileSync(new URL('../data/hospital.json', import.meta.url), 'utf8'));
process.env.DEMO_TODAY = '2026-11-30'; // a Monday

function talk(lines, phone = '9000000101', store = new Store(null)) {
  const call = new BookingCall({ hospitals, store, callerPhone: phone });
  const replies = [call.start()];
  for (const l of lines) replies.push(call.turn(l).reply);
  return { call, replies, store };
}

test('Malayalam: one sentence gives doctor + hospital, then name, age, phone, slot, family SMS', () => {
  const { call, store, replies } = talk([
    'എനിക്ക് മെഡിക്കൽ കോളേജിൽ കണ്ണ് ഡോക്ടറെ കാണണം', 'എന്റെ പേര് രാധ', 'എഴുപത്തിരണ്ട് വയസ്സ്',
    'അതെ', 'ശരി', 'അതെ, മകൻ', 'ഒമ്പത് പൂജ്യം പൂജ്യം പൂജ്യം പൂജ്യം 0 0 1 0 2', 'ശരി',
  ]);
  assert.equal(call.done, true);
  const [b] = store.list('bookings');
  assert.equal(b.name, 'രാധ');
  assert.equal(b.age, 72);
  assert.equal(b.dept, 'eye');
  assert.equal(b.date, '2026-12-01'); // Tuesday: eye OP day
  assert.equal(b.token, 1);
  assert.deepEqual(b.family, { relation: 'son', phone: '9000000102' });
  assert.equal(store.list('sms').length, 2);
  assert.equal(store.list('reminders')[0].due, '2026-11-30 18:00');
  assert.match(replies.at(-1).ml, /കുറിപ്പടി/); // "bring your old prescription"
});

test('asks only what is missing, one question at a time', () => {
  const { replies } = talk(['കണ്ണ്']);
  assert.match(replies[1].en, /Which hospital/);
});

test('"no" moves to the next OP day, "morning only" filters, "next week" jumps', () => {
  const { call, store } = talk(['diabetes, beach hospital', 'my name is Kumaran', '68', 'yes', 'no', 'morning only', 'yes', 'no']);
  const [b] = store.list('bookings');
  assert.equal(b.date, '2026-12-04'); // Tue 1 Dec refused -> Fri 4 Dec
  assert.ok(Number(b.time.slice(0, 2)) < 12);
  assert.equal(call.done, true);

  const next = talk(['heart doctor next week, medical college', 'Mary', '75', 'yes', 'ok', 'no']);
  assert.equal(next.store.list('bookings')[0].date, '2026-12-09'); // Wednesday of next week
});

test('a wrong phone number is corrected by voice', () => {
  const { store } = talk(['ortho medical college', 'Ali', '70', 'no', '9 0 0 0 0 0 0 2 0 1', 'yes', 'yes', 'no']);
  assert.equal(store.list('bookings')[0].phone, '9000000201');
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
  assert.equal(N.findPhone('+91 90000 00101'), '9000000101');
  assert.equal(N.findPhone('nine eight double four seven zero one two three four'), '9844701234');
  assert.equal(N.findAge('എൺപത്തിയഞ്ച് വയസ്സ്', true), 85);
  assert.equal(N.findName('my name is mary joseph', true), 'Mary Joseph');
});
