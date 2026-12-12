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
    },
    hospitals: schedule(hospitals, store),
    holidays: allHolidays(hospitals, store),
    departmentNames: hospitals.departmentNames,
    bookings, reminders, followups, opCalls,
    sms: store.list('sms').sort((a, b) => b.at.localeCompare(a.at)),
  };
  if (role === 'admin') {
    out.dosth = dosth.ok ? { callers: dosth.callers, calls: dosth.calls, reminders: dosth.reminders, generated: dosth.generated } : { error: dosth.error };
    return out;
  }
  out.stats.dosthCalls = null;
  out.stats.callers = null;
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
