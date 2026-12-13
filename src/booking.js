// The booking conversation: one elder, one OP visit, by voice.
//
// Rules from the Round 1 idea:
// - Pick up everything the elder says in one sentence; ask only what is missing,
//   one question at a time.
// - Read the phone number back. Nothing is typed.
// - Offer the nearest OP day; handle "no", "morning only", "next week", a day name.
// - Repeat the booking once, tell a family member by SMS, remind the day before.
// - Never give medical advice. Emergencies go to 108.
// Every reply carries Malayalam (spoken) and English (for the family screen).

import * as N from './nlu.js';
import * as D from './dates.js';
import { holidayOn } from './holidays.js';

const say = (ml, en) => ({ ml, en });
const RELATION_ML = { son: 'മകൻ', daughter: 'മകൾ', wife: 'ഭാര്യ', husband: 'ഭർത്താവ്', grandchild: 'കൊച്ചുമകൻ/മകൾ', neighbour: 'അയൽക്കാരൻ', family: 'വീട്ടുകാർ' };

export class BookingCall {
  constructor({ hospitals, store, callerPhone = null }) {
    this.h = hospitals;
    this.store = store;
    this.slots = { dept: null, hospitalId: null, name: null, age: null, phone: callerPhone, phoneOk: false };
    this.prefs = { from: null, weekday: null, part: null };
    this.offer = { list: [], idx: 0 };
    this.rejected = new Set(); // days the elder already said "no" to
    this.family = { relation: null, phone: null };
    this.booking = null;
    this.step = 'start';
    this.misses = 0;
    this.closed = []; // holidays skipped by the last slot search, so they can be named
    this.source = 'web';
    this.last = null;
    this.done = false;
    this.outcome = 'in progress';
  }

  // ---------- helpers ----------
  hospital(id = this.slots.hospitalId) { return this.h.hospitals.find((x) => x.id === id); }
  deptName(d = this.slots.dept) { return this.h.departmentNames[d]; }
  deptInfo() { return this.hospital()?.departments[this.slots.dept]; }

  ask(step, reply) {
    if (step !== this.step) this.misses = 0;
    this.step = step;
    this.last = reply;
    return reply;
  }

  // Take every fact the elder gave, whatever we asked.
  absorb(t, raw) {
    const s = this.slots;
    s.dept ||= N.findDepartment(t);
    s.hospitalId ||= N.findHospital(t);
    s.name ||= N.findName(raw, false);
    s.age ||= N.findAge(t, false);
    if (!this.booking) this.readPrefs(t);
  }

  // Day and time wishes. Returns true when something changed.
  readPrefs(t) {
    const before = JSON.stringify(this.prefs);
    if (N.wantsNextWeek(t)) this.prefs.from = D.nextMonday(D.today());
    if (N.wantsTomorrow(t)) { this.prefs.from = D.addDays(D.today(), 1); this.prefs.weekday = null; }
    const wd = N.findWeekday(t);
    if (wd !== null) this.prefs.weekday = wd;
    if (N.wantsMorning(t)) this.prefs.part = 'morning';
    else if (N.wantsAfternoon(t)) this.prefs.part = 'afternoon';
    return JSON.stringify(this.prefs) !== before;
  }

  // Open slots from the earliest allowed day, for up to 3 weeks.
  findSlots() {
    const info = this.deptInfo();
    const out = [];
    this.closed = [];
    let day = this.prefs.from || D.addDays(D.today(), 1);
    if (day <= D.today()) day = D.addDays(D.today(), 1);
    for (let i = 0; i < 21 && out.length < (this.maxSlots || 12); i++, day = D.addDays(day, 1)) {
      const wd = D.weekday(day);
      if (!info.days.includes(wd) || this.rejected.has(day)) continue;
      if (this.prefs.weekday !== null && wd !== this.prefs.weekday) continue;
      const hol = holidayOn(this.h, this.store, this.slots.hospitalId, day);
      if (hol) { this.closed.push({ date: day, name: hol.name }); continue; }
      info.times.forEach((time, slotIndex) => {
        const hour = Number(time.slice(0, 2));
        if (this.prefs.part === 'morning' && hour >= 12) return;
        if (this.prefs.part === 'afternoon' && hour < 12) return;
        const taken = this.store.countBooked(this.slots.hospitalId, this.slots.dept, day, time);
        if (taken < info.perSlot) out.push({ date: day, time, token: nextToken(this.store, this.slots.hospitalId, this.slots.dept, day, time, slotIndex * info.perSlot) });
      });
    }
    return out;
  }

  daysText() {
    const days = this.deptInfo().days;
    return say(days.map(D.dayNameMl).join(', '), days.map(D.dayNameEn).join(', '));
  }

  // ---------- the questions ----------
  next(prefix = null) {
    const s = this.slots;
    const join = (r) => (prefix ? say(`${prefix.ml} ${r.ml}`, `${prefix.en} ${r.en}`) : r);
    if (!s.dept) return this.ask('dept', join(say('ഏത് ഡോക്ടറെ ആണ് കാണേണ്ടത്? കണ്ണ്, പ്രമേഹം, ഹൃദയം, എല്ല്, അല്ലെങ്കിൽ ജനറൽ?', 'Which doctor do you need to see? Eye, diabetes, heart, bones, or general?')));
    if (!s.hospitalId) return this.ask('hospital', join(say(`${this.deptName().ml} ഡോക്ടർ. ഏത് ആശുപത്രി? മെഡിക്കൽ കോളേജോ, നിലാവ് ഹോസ്പിറ്റലോ, സഹ്യ ഹോസ്പിറ്റലോ?`, `${this.deptName().en}. Which hospital: Medical College, Nilavu Hospital or Sahya Hospital?`)));
    if (!s.name) return this.ask('name', join(say('ശരി. നിങ്ങളുടെ പേര് പറയാമോ?', 'Okay. May I have your name?')));
    if (!s.age) return this.ask('age', join(say(`${s.name}, നിങ്ങൾക്ക് എത്ര വയസ്സായി?`, `${s.name}, how old are you?`)));
    if (!s.phoneOk) {
      if (!s.phone) return this.ask('phone', join(say('SMS അയക്കാൻ നിങ്ങളുടെ ഫോൺ നമ്പർ പറയാമോ?', 'Please tell me your phone number for the SMS.')));
      return this.ask('phoneConfirm', join(say(`ഈ നമ്പറിലേക്ക് ആണോ SMS അയക്കേണ്ടത്: ${D.spellPhone(s.phone)}?`, `Shall I send the SMS to this number: ${D.spellPhone(s.phone)}?`)));
    }
    if (!this.booking) return this.offerSlot(prefix);
    return this.ask('family', join(say('വീട്ടിൽ ആരെയെങ്കിലും ഇത് അറിയിക്കണോ? മകനെയോ മകളെയോ?', 'Shall I tell someone at home? Your son or daughter?')));
  }

  offerSlot(prefix = null, fresh = true) {
    if (fresh) this.offer = { list: this.findSlots(), idx: 0 };
    const slot = this.offer.list[this.offer.idx];
    const pre = prefix || say('', '');
    if (!slot) {
      const wanted = this.prefs.weekday !== null ? D.dayNameMl(this.prefs.weekday) : null;
      const reply = wanted && !this.deptInfo().days.includes(this.prefs.weekday)
        ? say(`${wanted} ${this.deptName().ml} OP ഇല്ല. OP ഉള്ളത് ${this.daysText().ml} ആണ്. അതിൽ ഏത് ദിവസം വേണം?`, `There is no ${this.deptName().en} OP on ${D.dayNameEn(this.prefs.weekday)}. OP days are ${this.daysText().en}. Which day would you like?`)
        : say('ആ സമയത്ത് ഒഴിവില്ല. വേറെ ഒരു ദിവസം നോക്കട്ടെ?', 'No free slot for that. Shall I look at another day?');
      this.prefs.weekday = null;
      this.prefs.part = null;
      return this.ask('offer', say(`${pre.ml} ${reply.ml}`.trim(), `${pre.en} ${reply.en}`.trim()));
    }
    const ml = `${this.hospital().ml}, ${this.deptName().ml} OP, ${D.dateMl(slot.date)} ${D.timeMl(slot.time)}. അത് മതിയോ?`;
    const en = `${this.hospital().name}, ${this.deptName().en} OP, ${D.dateEn(slot.date)} at ${D.timeEn(slot.time)}. Is that okay?`;
    return this.ask('offer', say(`${pre.ml} ${ml}`.trim(), `${pre.en} ${en}`.trim()));
  }

  book() {
    const slot = this.offer.list[this.offer.idx];
    // Someone may have taken the slot while we were talking: re-check.
    const info = this.deptInfo();
    if (holidayOn(this.h, this.store, this.slots.hospitalId, slot.date)) return this.offerSlot(say('ക്ഷമിക്കണം, ആ ദിവസം OP ഇല്ല.', 'Sorry, there is no OP that day.'));
    const taken = this.store.countBooked(this.slots.hospitalId, this.slots.dept, slot.date, slot.time);
    if (taken >= info.perSlot) return this.offerSlot(say('ക്ഷമിക്കണം, ആ സമയം ഇപ്പോൾ നിറഞ്ഞു.', 'Sorry, that time just filled up.'));
    const s = this.slots;
    const token = nextToken(this.store, s.hospitalId, s.dept, slot.date, slot.time, info.times.indexOf(slot.time) * info.perSlot);
    this.booking = this.store.add('bookings', {
      createdAt: D.nowIST(), name: s.name, age: s.age, phone: s.phone,
      hospitalId: s.hospitalId, hospital: this.hospital().name, hospitalMl: this.hospital().ml,
      dept: s.dept, deptName: this.deptName().en, doctor: info.doctor || null, date: slot.date, time: slot.time, token,
      status: 'booked', family: null, callId: this.callId || null, source: this.source, bookedBy: this.bookedBy || null,
    });
    const b = this.booking;
    this.store.add('sms', {
      at: D.nowIST(), to: s.phone, toWho: 'elder', bookingId: b.id,
      ml: `ദോസ്ത്: ${s.name}, ${b.hospitalMl}, ${this.deptName().ml} OP, ${D.dateMl(b.date)} ${D.timeMl(b.time)}. ടോക്കൺ ${token}. പഴയ കുറിപ്പടി കൊണ്ടുവരിക.`,
      en: `Dosth: ${s.name}, ${b.hospital}, ${this.deptName().en} OP, ${D.dateEn(b.date)} ${D.timeEn(b.time)}. Token ${token}. Bring your old prescription.`,
    });
    this.store.add('reminders', {
      bookingId: b.id, name: s.name, phone: s.phone, due: `${D.addDays(b.date, -1)} 18:00`, status: 'scheduled',
      ml: reminderScript(b, this.h).ml, en: reminderScript(b, this.h).en,
    });
    this.outcome = 'booked';
    const summary = say(
      `ബുക്ക് ചെയ്തു. ${b.hospitalMl}, ${this.deptName().ml} OP, ${D.dateMl(b.date)} ${D.timeMl(b.time)}. ടോക്കൺ നമ്പർ ${token}. SMS അയച്ചിട്ടുണ്ട്.`,
      `Booked. ${b.hospital}, ${this.deptName().en} OP, ${D.dateEn(b.date)} at ${D.timeEn(b.time)}. Token number ${token}. SMS sent.`,
    );
    return this.next(summary);
  }

  finish(prefix = null) {
    const p = prefix || say('', '');
    this.done = true;
    this.step = 'done';
    return say(
      `${p.ml} OP യുടെ തലേദിവസം വൈകിട്ട് ഞാൻ വിളിച്ച് ഓർമ്മിപ്പിക്കാം. പഴയ കുറിപ്പടി എടുക്കാൻ മറക്കരുത്. നമസ്കാരം!`.trim(),
      `${p.en} I will call you the evening before to remind you. Please bring your old prescription. Goodbye!`.trim(),
    );
  }

  sendFamilySms() {
    const b = this.booking;
    const rel = this.family.relation || 'family';
    this.store.update('bookings', b.id, { family: { relation: rel, phone: this.family.phone } });
    this.store.add('sms', {
      at: D.nowIST(), to: this.family.phone, toWho: rel, bookingId: b.id,
      ml: `ദോസ്ത്: ${b.name} (${b.age}) ന് ${b.hospitalMl}, ${this.deptName(b.dept).ml} OP ബുക്ക് ചെയ്തു. ${D.dateMl(b.date)} ${D.timeMl(b.time)}, ടോക്കൺ ${b.token}.`,
      en: `Dosth: ${b.name} (${b.age}) is booked at ${b.hospital}, ${this.deptName(b.dept).en} OP, ${D.dateEn(b.date)} ${D.timeEn(b.time)}, token ${b.token}.`,
    });
  }

  // ---------- one turn ----------
  start() {
    return this.ask('dept', say(
      'നമസ്കാരം, ഞാൻ ദോസ്ത് ആണ്. ഏത് ആശുപത്രിയിൽ, ഏത് ഡോക്ടറെ ആണ് കാണേണ്ടത്?',
      'Namaskaram, this is Dosth. Which doctor do you want to see, and at which hospital?',
    ));
  }

  turn(raw) {
    if (this.done) return { reply: say('നമസ്കാരം!', 'Goodbye!'), done: true };
    const t = N.normalize(raw);
    const reply = this.handle(t, raw);
    return { reply, done: this.done };
  }

  handle(t, raw) {
    if (!t) return this.again();
    if (N.isEmergency(t)) {
      this.outcome = 'emergency';
      this.done = true;
      return say('ഇത് അത്യാവശ്യമാണ്. ദയവായി ഉടനെ 108 ൽ വിളിക്കൂ, അല്ലെങ്കിൽ അടുത്തുള്ള ആശുപത്രിയിലെ അത്യാഹിത വിഭാഗത്തിൽ പോകൂ.',
        'This sounds like an emergency. Please call 108 now, or go to the nearest hospital casualty.');
    }
    if (N.asksMedicalAdvice(t) && !N.findDepartment(t)) {
      return say(`മരുന്നിന്റെ കാര്യം ഡോക്ടറോട് തന്നെ ചോദിക്കണം. ഞാൻ ബുക്കിങ് ചെയ്തു തരാം. ${this.last.ml}`,
        `Please ask the doctor about medicines. I can do the booking for you. ${this.last.en}`);
    }
    if (N.wantsRepeat(t) && this.last) return this.last;

    const before = JSON.stringify(this.slots);
    if (this.step !== 'offer') this.absorb(t, raw);
    const yn = N.yesOrNo(t);

    switch (this.step) {
      case 'dept':
      case 'hospital':
        if (this.step === 'hospital' && !this.slots.hospitalId && yn === 'yes') this.slots.hospitalId = 'kmch';
        return JSON.stringify(this.slots) === before ? this.again() : this.next();
      case 'name':
        this.slots.name ||= N.findName(raw, true);
        return this.slots.name ? this.next() : this.again();
      case 'age':
        this.slots.age ||= N.findAge(t, true);
        return this.slots.age ? this.next() : this.again();
      case 'phone': {
        const p = N.findPhone(t);
        if (!p) return this.again(say('പത്ത് അക്കം, ഓരോന്നായി പറയൂ.', 'Please say the ten digits one by one.'));
        this.slots.phone = p;
        return this.next();
      }
      case 'phoneConfirm': {
        const p = N.findPhone(t);
        if (p && p !== this.slots.phone) { this.slots.phone = p; return this.next(); }
        if (yn === 'yes') { this.slots.phoneOk = true; return this.next(say('ശരി.', 'Okay.')); }
        if (yn === 'no') { this.slots.phone = null; return this.next(); }
        return this.again();
      }
      case 'offer': {
        const changed = this.readPrefs(t);
        const dept = N.findDepartment(t);
        if (dept && dept !== this.slots.dept) { this.slots.dept = dept; return this.offerSlot(); }
        if (changed) return this.offerSlot();
        if (yn === 'yes' && this.offer.list[this.offer.idx]) return this.book();
        if (yn === 'yes' || yn === 'no') {
          if (!this.offer.list[this.offer.idx]) { this.prefs.from = null; this.rejected.clear(); return this.offerSlot(); }
          // "No" usually means "not that day": jump to the next day with OP.
          const list = this.offer.list;
          const curDate = list[this.offer.idx].date;
          this.rejected.add(curDate);
          let i = this.offer.idx + 1;
          while (list[i] && list[i].date === curDate) i += 1;
          this.offer.idx = i;
          return this.offerSlot(say('ശരി.', 'Okay.'), false);
        }
        return this.again(say('ആ സമയം മതിയോ? വേണ്ടെങ്കിൽ, രാവിലെ മാത്രം, അടുത്ത ആഴ്ച, എന്നിങ്ങനെ പറയാം.', 'Is that time okay? If not, you can say "morning only" or "next week".'));
      }
      case 'family': {
        this.family.relation ||= N.findRelation(t);
        this.family.phone ||= N.findPhone(t);
        if (yn === 'no' && !this.family.relation && !this.family.phone) return this.finish(say('ശരി.', 'Okay.'));
        if (yn === 'yes' || this.family.relation || this.family.phone) {
          if (!this.family.phone) {
            const who = this.family.relation ? RELATION_ML[this.family.relation] : 'അവരുടെ';
            return this.ask('familyPhone', say(`${who} ഫോൺ നമ്പർ പറയൂ.`, `Please tell me their phone number.`));
          }
          return this.ask('familyConfirm', say(`${D.spellPhone(this.family.phone)}. ഈ നമ്പർ ശരിയാണോ?`, `${D.spellPhone(this.family.phone)}. Is this number right?`));
        }
        return this.again();
      }
      case 'familyPhone': {
        this.family.relation ||= N.findRelation(t);
        const p = N.findPhone(t);
        if (!p) return this.again(say('പത്ത് അക്കം, ഓരോന്നായി പറയൂ.', 'Please say the ten digits one by one.'));
        this.family.phone = p;
        return this.ask('familyConfirm', say(`${D.spellPhone(p)}. ഈ നമ്പർ ശരിയാണോ?`, `${D.spellPhone(p)}. Is this number right?`));
      }
      case 'familyConfirm': {
        const p = N.findPhone(t);
        if (p) { this.family.phone = p; return this.ask('familyConfirm', say(`${D.spellPhone(p)}. ഈ നമ്പർ ശരിയാണോ?`, `${D.spellPhone(p)}. Is this number right?`)); }
        if (yn === 'yes') { this.sendFamilySms(); return this.finish(say('അവർക്കും SMS അയച്ചു.', 'I have sent them an SMS too.')); }
        if (yn === 'no') { this.family.phone = null; return this.ask('familyPhone', say('ശരി, നമ്പർ ഒന്നുകൂടി പറയൂ.', 'Okay, please say the number again.')); }
        return this.again();
      }
      default:
        return this.next();
    }
  }

  // Didn't catch it: ask the same thing again, a little simpler each time.
  again(hint = null) {
    this.misses += 1;
    if (this.misses >= 4) {
      this.done = true;
      this.outcome = 'handed to family';
      return say('ക്ഷമിക്കണം, എനിക്ക് ശരിക്ക് കേൾക്കാൻ പറ്റുന്നില്ല. വീട്ടിലെ ആരെയെങ്കിലും കൊണ്ട് ഒന്നുകൂടി വിളിപ്പിക്കാമോ? നമസ്കാരം.',
        'Sorry, I cannot hear you clearly. Could someone at home call me again with you? Goodbye.');
    }
    const h = hint || say('ക്ഷമിക്കണം, ഒന്നുകൂടി പറയാമോ?', 'Sorry, could you say that again?');
    return say(`${h.ml} ${this.last ? this.last.ml : ''}`.trim(), `${h.en} ${this.last ? this.last.en : ''}`.trim());
  }
}

// Lowest token in this slot's range that nobody holds. Counting bookings gave a
// token twice after a cancellation (stress test 2026-12-12: 21, 22, 23, cancel 21 -> 23 again).
export function nextToken(store, hospitalId, dept, date, time, base) {
  const held = new Set(store.list('bookings')
    .filter((b) => b.status !== 'cancelled' && b.hospitalId === hospitalId && b.dept === dept && b.date === date && b.time === time)
    .map((b) => b.token));
  let token = base + 1;
  while (held.has(token)) token += 1;
  return token;
}

export function reminderScript(b, h) {
  const dept = h.departmentNames[b.dept];
  return say(
    `നമസ്കാരം ${b.name}, ഞാൻ ദോസ്ത് ആണ്. നാളെ ${D.timeMl(b.time)} ${b.hospitalMl}, ${dept.ml} OP യിൽ ഡോക്ടറെ കാണാൻ ഉണ്ട്. ടോക്കൺ നമ്പർ ${b.token}. പഴയ കുറിപ്പടിയും മരുന്നിന്റെ ലിസ്റ്റും എടുക്കാൻ മറക്കരുത്. നമസ്കാരം!`,
    `Namaskaram ${b.name}, this is Dosth. Tomorrow at ${D.timeEn(b.time)} you see the ${dept.en} doctor at ${b.hospital}. Token number ${b.token}. Please bring your old prescription and medicine list. Goodbye!`,
  );
}
