// Admin panel (2026-12-12): one page to see everything and act on it.
//
// Two logins, passwords from the environment:
//   ADMIN_PASSWORD  sees everything and can book, mark follow-ups done, add holidays
//   DEMO_PASSWORD   for showing people: read only, phone numbers masked, no
//                   friend-chat calls or caller list
// Sessions are signed cookies (HMAC with SESSION_SECRET), 12 hours.
// Dosth phone-bot data (callers, all calls, reminder calls) comes from
// tools/dosth_bridge.py, run with DOSTH_BRIDGE (a command line).

import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import * as D from './dates.js';
import * as F from './followups.js';
import { allHolidays, holidayOn } from './holidays.js';
import * as phone from './phone-api.js';

const COOKIE = 'dosth_admin';
const SESSION_HOURS = 12;
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const PASSWORDS = { admin: process.env.ADMIN_PASSWORD || '', demo: process.env.DEMO_PASSWORD || '' };
// Reminder calls that failed before this day are history, not follow-ups.
const FOLLOWUP_SINCE = process.env.FOLLOWUP_SINCE || '2026-12-12';
const BRIDGE = (process.env.DOSTH_BRIDGE || '').trim().split(/\s+/).filter(Boolean);

export const enabled = () => Boolean(PASSWORDS.admin && PASSWORDS.demo);

// ---------- sessions ----------
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');

function makeCookie(role, secure) {
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const v = `${role}.${exp}`;
  return `${COOKIE}=${v}.${sign(v)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure ? '; Secure' : ''}`;
}

export function session(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!raw) return null;
  const [role, exp, mac] = raw.slice(COOKIE.length + 1).split('.');
  if (!role || !exp || !mac || !['admin', 'demo'].includes(role)) return null;
  const good = sign(`${role}.${exp}`);
  if (mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) return null;
  if (Number(exp) < Date.now()) return null;
  return { role };
}

const same = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

// Wrong passwords: at most 8 per address in 15 minutes.
const fails = new Map();
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

export function login(req, body) {
  if (!enabled()) return { error: 'Admin panel is not set up (ADMIN_PASSWORD / DEMO_PASSWORD).', status: 503 };
  const ip = clientIp(req);
  const now = Date.now();
  const recent = (fails.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (recent.length >= 8) return { error: 'Too many wrong passwords. Try again in 15 minutes.', status: 429 };
  const pw = String(body.password || '');
  const role = same(pw, PASSWORDS.admin) ? 'admin' : same(pw, PASSWORDS.demo) ? 'demo' : null;
  if (!role) {
    fails.set(ip, [...recent, now]);
    return { error: 'Wrong password.', status: 401 };
  }
  fails.delete(ip);
  const secure = req.headers['x-forwarded-proto'] === 'https';
  return { ok: true, role, headers: { 'set-cookie': makeCookie(role, secure) } };
}

export const logout = () => ({ ok: true, headers: { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` } });

// ---------- the Dosth phone bot's data ----------
let cache = { at: 0, data: null, error: null };

function runBridge(args, timeout = 8000) {
  return new Promise((resolve) => {
    if (!BRIDGE.length) return resolve({ ok: false, error: 'DOSTH_BRIDGE not set: Dosth call data is not connected.' });
    execFile(BRIDGE[0], [...BRIDGE.slice(1), ...args], { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, error: `bridge failed: ${(stderr || err.message).slice(0, 300)}` });
      try { resolve(JSON.parse(stdout)); } catch { resolve({ ok: false, error: 'bridge gave bad JSON' }); }
    });
  });
}

async function dosthData() {
  if (cache.data && Date.now() - cache.at < 15000) return cache.data;
  const out = await runBridge(['export']);
  cache = { at: Date.now(), data: out };
  return out;
}

// Plan the real reminder call (evening before, 6 pm) on the bot's dialer.
export async function planReminder(store, hospitals, bookingId) {
  const b = store.get('bookings', bookingId);
  const r = store.list('reminders').find((x) => x.bookingId === bookingId);
  if (!b || !r) return;
  const due = `${D.addDays(b.date, -1)} 18:00`;
  if (due <= D.nowIST()) { store.update('reminders', r.id, { dial: 'too late to plan' }); return; }
  const dept = hospitals.departmentNames[b.dept]?.en || b.deptName;
  const reason = `OP visit tomorrow, ${D.dateEn(b.date)} at ${D.timeEn(b.time)}, ${b.hospital}, ${dept} OP`
    + `${b.doctor ? ` (${b.doctor})` : ''}, token ${b.token}. Remind them to bring the old prescription and medicine list.`;
  const res = await runBridge(['add-reminder', b.phone, due, reason]);
  store.update('reminders', r.id, res.ok ? { dial: 'planned', dosthReminderId: res.id } : { dial: `not planned: ${res.error}` });
  cache.at = 0;
}

// Failed reminder/callback calls since FOLLOWUP_SINCE become follow-ups.
function syncReminderFailures(store, dosth) {
  for (const r of dosth.reminders || []) {
    if (!['missed', 'failed'].includes(r.status) || r.kind === 'checkin' || !r.due || r.due < FOLLOWUP_SINCE) continue;
    const name = (dosth.callers || []).find((c) => c.phone === r.phone)?.name || null;
    F.raise(store, {
      key: `reminder:${r.id}`, type: 'reminder_failed', phone: r.phone, name, at: r.last_attempt || r.due,
      reason: `${r.kind} call due ${r.due} was ${r.status}${r.note ? ` (${r.note})` : ''}. Reason: ${r.reason || '-'}`,
    });
  }
}

// ---------- the panel's data ----------
function schedule(hospitals, store, days = 14) {
  const t = D.today();
  return hospitals.hospitals.map((h) => ({
    id: h.id, name: h.name, ml: h.ml, area: h.area, kind: h.kind, fictional: h.fictional,
    departments: Object.entries(h.departments).map(([dept, info]) => {
      const opDays = [];
      for (let i = 1; i <= days; i++) {
        const date = D.addDays(t, i);
        if (!info.days.includes(D.weekday(date))) continue;
        const hol = holidayOn(hospitals, store, h.id, date);
        opDays.push({
          date, label: D.dateEn(date), holiday: hol ? hol.name : null,
          slots: info.times.map((time) => ({ time, booked: store.countBooked(h.id, dept, date, time), cap: info.perSlot })),
        });
      }
      return {
        dept, name: hospitals.departmentNames[dept].en, ml: hospitals.departmentNames[dept].ml, doctor: info.doctor,
        days: info.days.map(D.dayNameEn), times: info.times, perSlot: info.perSlot, opDays,
      };
    }),
  }));
}

const mask = (p) => (p ? `xxxxxx${String(p).slice(-4)}` : p);
const PHONE_KEYS = new Set(['phone', 'callerPhone', 'to']);

function maskAll(v) {
  if (Array.isArray(v)) return v.map(maskAll);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, PHONE_KEYS.has(k) && typeof x === 'string' ? mask(x) : maskAll(x)]));
  }
  return v;
}

// The team's own numbers (TEAM_PHONES, comma separated, in the server env, never in
// git): their test calls are counted apart, so the panel shows real callers (2026-12-13).
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const TEAM = new Set(String(process.env.TEAM_PHONES || '').split(',').map(last10).filter((p) => p.length === 10));
const isTeam = (p) => TEAM.has(last10(p));

// A Dosth call without its transcript (the list sends 25 of these; lines on open).
function callSummary(c, names) {
  return {
    file: c.file, started: c.started, date: String(c.started || '').slice(0, 10), phone: c.phone,
    name: names.get(c.phone) || null, team: isTeam(c.phone), direction: c.direction, secs: c.secs, turns: c.turns,
    cost_rs: c.cost_rs, median_wait_s: c.median_wait_s, op_booking: c.op_booking,
    booked: (c.lines || []).some((l) => l.who === 'tool' && /^OP BOOK:.*-> token/.test(l.text)),
    tools: (c.tools || []).filter((t) => !t.startsWith('OP ')),
  };
}

function lastDays(n, end) {
  return Array.from({ length: n }, (_, i) => D.addDays(end, i - n + 1));
}

// Numbers and chart series for the Overview (2026-12-13).
function insights(store, hospitals, sched, opCalls, dosth, t) {
  const inCalls = dosth.ok ? dosth.calls.filter((c) => !c.error && c.direction === 'in') : [];
  const phones = new Set([...inCalls.map((c) => last10(c.phone)), ...opCalls.map((c) => last10(c.callerPhone))].filter((p) => p.length === 10));
  const others = [...phones].filter((p) => !TEAM.has(p));
  const days = lastDays(14, t);
  const callsByDay = days.map((d) => {
    const list = dosth.ok ? inCalls.filter((c) => String(c.started).startsWith(d)) : opCalls.filter((c) => String(c.startedAt).startsWith(d));
    const team = list.filter((c) => isTeam(c.phone || c.callerPhone)).length;
    return { date: d, team, others: list.length - team };
  });
  const bookings = store.list('bookings');
  const bookingsByDay = days.map((d) => {
    const list = bookings.filter((b) => String(b.createdAt || '').startsWith(d));
    const manual = list.filter((b) => String(b.source || '').startsWith('manual')).length;
    return { date: d, ai: list.length - manual, manual };
  });
  const outcomes = {};
  for (const c of opCalls) outcomes[c.outcome || 'ended'] = (outcomes[c.outcome || 'ended'] || 0) + 1;
  const byHospital = hospitals.hospitals.map((h) => ({
    id: h.id, name: h.name, n: bookings.filter((b) => b.hospitalId === h.id && b.status === 'booked' && b.date >= t).length,
  }));
  const fullness = lastDays(7, D.addDays(t, 7)).map((d) => {
    let booked = 0, cap = 0, closed = false;
    for (const h of sched) for (const dep of h.departments) for (const day of dep.opDays) {
      if (day.date !== d) continue;
      if (day.holiday) closed = true;
      for (const sl of day.slots || []) { booked += sl.booked; cap += sl.cap; }
    }
    return { date: d, booked, cap, closed };
  });
  const live = opCalls.filter((c) => c.live).map((c) => ({
    id: c.id, name: c.name, phone: c.callerPhone, startedAt: c.startedAt, lines: c.lines.length,
    last: c.lines.at(-1)?.ml || c.lines.at(-1)?.en || '',
  }));
  return {
    stats: {
      uniqueCallers: phones.size, otherCallers: others.length, teamNumbers: TEAM.size,
      callsFromOthers: inCalls.length ? inCalls.filter((c) => c.phone && !isTeam(c.phone)).length : opCalls.filter((c) => c.callerPhone && !isTeam(c.callerPhone)).length,
      callsToday: (dosth.ok ? inCalls : opCalls).filter((c) => String(c.started || c.startedAt).startsWith(t)).length,
      bookingsToday: bookings.filter((b) => String(b.createdAt || '').startsWith(t)).length,
    },
    charts: { callsByDay, bookingsByDay, outcomes, byHospital, fullness },
    live,
  };
}

// The Dosth calls list, a page at a time, searchable in the transcript too (2026-12-13).
export async function callsPage(role, query) {
  const dosth = await dosthData();
  if (!dosth.ok) return { error: dosth.error || 'Dosth call data is not available.', status: 503 };
  const names = new Map(dosth.callers.map((c) => [c.phone, c.name]));
  const q = String(query.get('q') || '').trim().toLowerCase();
  const dir = query.get('dir') || '';
  const kind = query.get('kind') || '';
  const who = query.get('who') || '';
  const range = query.get('range') || '';
  const per = 25;
  const t = D.today();
  const from = range === 'today' ? t : range === '7' ? D.addDays(t, -6) : range === '30' ? D.addDays(t, -29) : '';
  let list = dosth.calls.filter((c) => !c.error);
  if (from) list = list.filter((c) => String(c.started) >= from);
  if (dir) list = list.filter((c) => (dir === 'in' ? c.direction === 'in' : c.direction !== 'in'));
  if (who) list = list.filter((c) => (who === 'team' ? isTeam(c.phone) : !isTeam(c.phone)));
  let rows = list.map((c) => ({ c, s: callSummary(c, names) }));
  if (kind === 'op') rows = rows.filter((r) => r.s.op_booking);
  if (kind === 'booked') rows = rows.filter((r) => r.s.booked);
  if (kind === 'silent') rows = rows.filter((r) => !r.s.turns);
  if (q) {
    // The demo login cannot search what was said: transcripts are admin only (2026-12-13).
    const said = (c) => (role === 'admin' ? (c.lines || []).map((l) => l.text).join(' ') : '');
    rows = rows.filter(({ c, s }) => `${s.phone || ''} ${s.name || ''} ${s.started} ${said(c)}`
      .toLowerCase().includes(q));
  }
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const page = Math.min(pages, Math.max(1, Number(query.get('page')) || 1));
  const out = {
    ok: true, total: rows.length, all: dosth.calls.length, page, pages, per, teamNumbers: TEAM.size,
    rows: rows.slice((page - 1) * per, page * per).map((r) => r.s),
  };
  return role === 'admin' ? out : maskAll(out);
}

export async function callDetail(role, file) {
  const dosth = await dosthData();
  if (!dosth.ok) return { error: dosth.error || 'Dosth call data is not available.', status: 503 };
  const c = dosth.calls.find((x) => x.file === file && !x.error);
  if (!c) return { error: 'Call not found.', status: 404 };
  const names = new Map(dosth.callers.map((x) => [x.phone, x.name]));
  if (role !== 'admin') return maskAll({ ok: true, hidden: true, call: { ...callSummary(c, names), lines: [] } });
  const out = { ok: true, call: { ...callSummary(c, names), lines: c.lines } };
  return role === 'admin' ? out : maskAll(out);
}

export async function data(role, { hospitals, store }) {
  const dosth = await dosthData();
  if (dosth.ok) syncReminderFailures(store, dosth);
  const t = D.today();
  const dialById = new Map((dosth.reminders || []).map((r) => [r.id, r]));
  const bookings = store.list('bookings').sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
  const reminders = store.list('reminders').map((r) => {
    const d = r.dosthReminderId ? dialById.get(r.dosthReminderId) : null;
    return { ...r, dialStatus: d ? d.status : r.dial || 'not planned (made before 12 Dec)', dialNote: d?.note || null };
  }).sort((a, b) => b.due.localeCompare(a.due));
  const followups = store.list('followups').map((f) => ({ ...f, label: F.LABELS[f.type] || f.type }))
    .sort((a, b) => (a.status === b.status ? b.at.localeCompare(a.at) : a.status === 'open' ? -1 : 1));
  const opCalls = store.list('calls').filter((c) => c.kind === 'booking' && String(c.channel).startsWith('phone'))
    .map((c) => {
      const live = Boolean(c.lastAt && Date.now() - c.lastAt < 45000);
      return { ...c, live, outcome: !live && c.outcome === 'on the phone' ? 'ended' : c.outcome };
    })
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const sched = schedule(hospitals, store);
  const more = insights(store, hospitals, sched, opCalls, dosth, t);
  const out = {
    role, today: t, now: D.nowIST(),
    note: hospitals._note,
    stats: {
      bookings: bookings.filter((b) => b.status === 'booked').length,
      upcoming: bookings.filter((b) => b.status === 'booked' && b.date >= t).length,
      openFollowups: followups.filter((f) => f.status === 'open').length,
      opCalls: opCalls.length,
      sms: store.list('sms').length,
      dosthCalls: dosth.ok ? dosth.calls.length : null,
      callers: dosth.ok ? dosth.callers.length : null,
      ...more.stats,
    },
    charts: more.charts,
    live: more.live,
    hospitals: sched,
    holidays: allHolidays(hospitals, store),
    departmentNames: hospitals.departmentNames,
    bookings, reminders, followups, opCalls,
    sms: store.list('sms').sort((a, b) => b.at.localeCompare(a.at)),
  };
  // Calls are no longer sent here (up to 400 transcripts every 20 s): the Dosth calls
  // tab asks /api/admin/calls a page at a time (2026-12-13).
  const callers = dosth.ok ? dosth.callers.map((c) => ({ ...c, team: isTeam(c.phone) })) : [];
  if (role === 'admin') {
    out.dosth = dosth.ok ? { callers, reminders: dosth.reminders, generated: dosth.generated } : { error: dosth.error };
    return out;
  }
  // Demo login (mentors): sees the calls and callers too, with numbers masked, no memory
  // notes and no transcripts (2026-12-13, Sreejith).
  out.transcriptsHidden = true;
  out.opCalls = out.opCalls.map((c) => ({ ...c, lineCount: c.lines.length, lines: [] }));
  out.live = out.live.map((c) => ({ ...c, last: '' }));
  out.followups = out.followups.map((f) => ({ ...f, reason: String(f.reason || '').replace(/(["“])[^"”]*["”]/g, '"…"') }));
  out.dosth = dosth.ok ? { callers: callers.map(({ notes, ...c }) => c), generated: dosth.generated } : { error: dosth.error };
  return maskAll(out);
}

// ---------- admin actions ----------
export const slots = (ctx, body) => phone.findSlots(ctx, body);

export async function book(ctx, body) {
  const r = phone.book(ctx, { ...body, source: 'manual', booked_by: 'admin' });
  if (r.ok) await planReminder(ctx.store, ctx.hospitals, r.booking_id);
  return r;
}

export function followupDone({ store }, id, body) {
  const f = store.get('followups', id);
  if (!f) return { error: 'Not found.', status: 404 };
  return store.update('followups', id, { status: 'done', doneAt: D.nowIST(), doneBy: 'admin', note: String(body.note || '').slice(0, 300) || f.note });
}

export function followupReopen({ store }, id) {
  return store.update('followups', id, { status: 'open', doneAt: null, doneBy: null }) || { error: 'Not found.', status: 404 };
}

export function addHoliday({ hospitals, store }, body) {
  const date = String(body.date || '');
  const name = String(body.name || '').trim().slice(0, 80);
  const ids = hospitals.hospitals.map((h) => h.id);
  const which = body.hospitals === 'all' ? 'all' : [].concat(body.hospitals || []).filter((x) => ids.includes(x));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name || (which !== 'all' && !which.length)) {
    return { error: 'Give a date, a name and the hospital(s).', status: 400 };
  }
  const clash = store.list('bookings').filter((b) => b.status === 'booked' && b.date === date && (which === 'all' || which.includes(b.hospitalId)));
  const h = store.add('holidays', { date, name, hospitals: which, addedAt: D.nowIST() });
  return { ok: true, holiday: h, bookingsThatDay: clash.length };
}

export function deleteHoliday({ store }, id) {
  return store.remove('holidays', id) ? { ok: true } : { error: 'Only holidays added here can be removed; fixed ones live in data/hospital.json.', status: 400 };
}

export async function cancelBooking({ store }, id) {
  const b = store.get('bookings', id);
  if (!b) return { error: 'Not found.', status: 404 };
  store.update('bookings', id, { status: 'cancelled', cancelledAt: D.nowIST() });
  const r = store.list('reminders').find((x) => x.bookingId === id);
  let call = 'no reminder call was planned';
  if (r && r.dosthReminderId) {
    const res = await runBridge(['cancel-reminder', String(r.dosthReminderId)]);
    call = res.ok && res.cancelled ? 'its reminder call is cancelled' : 'its reminder call was already made or could not be cancelled';
    cache.at = 0;
  }
  if (r) store.update('reminders', r.id, { status: 'cancelled' });
  return { ok: true, note: `Booking cancelled; ${call}.` };
}
