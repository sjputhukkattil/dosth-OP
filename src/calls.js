// Live calls: one BookingCall per conversation, with every line saved as a
// transcript the family can read later.

import crypto from 'node:crypto';
import { BookingCall, reminderScript } from './booking.js';
import * as D from './dates.js';

export class Calls {
  constructor({ hospitals, store }) {
    this.hospitals = hospitals;
    this.store = store;
    this.live = new Map();
  }

  start({ callerPhone = null, channel = 'web' } = {}) {
    const call = new BookingCall({ hospitals: this.hospitals, store: this.store, callerPhone });
    const record = this.store.add('calls', {
      kind: 'booking', channel, callerPhone, startedAt: D.nowIST(), outcome: 'in progress', lines: [],
    });
    call.callId = record.id;
    const reply = call.start();
    this.log(record.id, 'dosth', reply);
    this.live.set(record.id, call);
    this.sweep();
    return { callId: record.id, reply, done: false };
  }

  say(callId, text, source = 'text') {
    const call = this.live.get(callId);
    if (!call) return null;
    this.log(callId, 'elder', { ml: text }, source);
    const { reply, done } = call.turn(text);
    this.log(callId, 'dosth', reply);
    const patch = { outcome: call.outcome, step: call.step, bookingId: call.booking?.id || null, name: call.slots.name };
    if (done) { patch.endedAt = D.nowIST(); this.live.delete(callId); }
    this.store.update('calls', callId, patch);
    return { reply, done, step: call.step, booking: call.booking };
  }

  hangUp(callId) {
    const call = this.live.get(callId);
    if (!call) return;
    this.live.delete(callId);
    this.store.update('calls', callId, { endedAt: D.nowIST(), outcome: call.booking ? call.outcome : 'hung up' });
  }

  log(callId, who, reply, source) {
    const rec = this.store.get('calls', callId);
    if (!rec) return;
    rec.lines.push({ who, at: D.nowIST().slice(11), ml: reply.ml, en: reply.en || null, source: source || null });
    this.store.save();
  }

  // The reminder call the day before. Here it is played in the browser; on the
  // phone line the same script is spoken on an outgoing call.
  runReminder(reminderId) {
    const r = this.store.get('reminders', reminderId);
    if (!r) return null;
    const b = this.store.get('bookings', r.bookingId);
    const script = b ? reminderScript(b, this.hospitals) : { ml: r.ml, en: r.en };
    const rec = this.store.add('calls', {
      kind: 'reminder', channel: 'outgoing', callerPhone: r.phone, name: r.name, bookingId: r.bookingId,
      startedAt: D.nowIST(), endedAt: D.nowIST(), outcome: 'reminded', lines: [],
    });
    this.log(rec.id, 'dosth', script);
    this.store.update('reminders', r.id, { status: 'called', calledAt: D.nowIST() });
    return { script, callId: rec.id };
  }

  // Calls left open for 30 minutes are closed so memory does not grow.
  sweep() {
    for (const [id] of this.live) {
      const rec = this.store.get('calls', id);
      if (rec && Date.now() - Date.parse(`${rec.startedAt.replace(' ', 'T')}:00+05:30`) > 30 * 60 * 1000) this.hangUp(id);
    }
  }
}

// Demo data: three elders who already called, made by running real scripted
// conversations through the same booking engine.
export function seed(calls) {
  const scripts = [
    { phone: '9847012345', lines: ['എനിക്ക് മെഡിക്കൽ കോളേജിൽ കണ്ണ് ഡോക്ടറെ കാണണം', 'എന്റെ പേര് രാധ', 'എഴുപത്തിരണ്ട് വയസ്സ്', 'അതെ', 'ശരി', 'അതെ, മകൻ', '9 8 4 7 0 5 4 3 2 1', 'ശരി'] },
    { phone: '9895011111', lines: ['ഷുഗർ ഡോക്ടറെ കാണണം, നിലാവ് ഹോസ്പിറ്റൽ', 'കുമാരൻ', '68', 'ശരി', 'വേണ്ട', 'രാവിലെ മതി', 'ശരി', 'മകൾ', '9 4 4 7 3 2 1 0 9 8', 'അതെ'] },
    { phone: '9746055555', lines: ['heart doctor next week, medical college', 'my name is Mary Joseph', '75', 'yes', 'ok', 'no'] },
  ];
  for (const s of scripts) {
    const { callId } = calls.start({ callerPhone: s.phone, channel: 'demo' });
    for (const line of s.lines) {
      const r = calls.say(callId, line, 'demo');
      if (!r || r.done) break;
    }
  }
}
