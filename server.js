// Dosth OP: voice OP booking for elders in Kerala.
// Plain Node.js, no packages. Starts with no keys: `node server.js`.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './src/store.js';
import { Calls, seed } from './src/calls.js';
import { sarvamReady, speechToText, textToSpeech, KeyNotSet } from './src/voice.js';
import * as D from './src/dates.js';
import * as phone from './src/phone-api.js';
import * as admin from './src/admin.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'storage', 'db.json');

const hospitals = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'hospital.json'), 'utf8'));
const store = new Store(DATA_FILE);
const calls = new Calls({ hospitals, store });
// Demo data on first start (set DEMO_SEED=0 for an empty screen, e.g. before recording a real call).
if (store.isEmpty() && process.env.DEMO_SEED !== '0') seed(calls);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function send(res, status, body, extra = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

const readJson = async (req) => {
  const b = await readBody(req, 64 * 1024);
  return b.length ? JSON.parse(b.toString('utf8')) : {};
};

function dashboard() {
  const t = D.today();
  const bookings = store.list('bookings').sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const reminders = store.list('reminders').sort((a, b) => a.due.localeCompare(b.due));
  // A phone call is 'live' while Dosth sent a line in the last 45 seconds (copies: nothing is saved).
  const callList = store.list('calls').reverse().sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map((c) => {
    const live = Boolean(c.lastAt && Date.now() - c.lastAt < 45000);
    return { ...c, live, outcome: !live && c.outcome === 'on the phone' ? 'ended' : c.outcome };
  });
  return {
    today: t,
    stats: {
      bookings: bookings.filter((b) => b.status === 'booked').length,
      upcoming: bookings.filter((b) => b.date > t).length,
      smsSent: store.list('sms').length,
      remindersDue: reminders.filter((r) => r.status === 'scheduled' && r.due.slice(0, 10) <= D.addDays(t, 1)).length,
      calls: callList.length,
    },
    bookings,
    sms: store.list('sms').sort((a, b) => b.at.localeCompare(a.at)),
    reminders,
    calls: callList,
  };
}

const routes = {
  'GET /api/config': () => ({
    today: D.today(),
    voice: { sarvam: sarvamReady(), note: sarvamReady() ? 'Sarvam Malayalam voice is on.' : 'SARVAM_API_KEY not set: using the browser\'s free speech.' },
    hospitals: hospitals.hospitals.map((h) => ({ id: h.id, name: h.name, ml: h.ml, departments: Object.keys(h.departments) })),
    departmentNames: hospitals.departmentNames,
  }),
  'GET /api/dashboard': () => dashboard(),
  'GET /api/hospitals': () => hospitals,
  'POST /api/calls': async (req) => {
    const body = await readJson(req);
    const num = String(body.callerPhone || '').replace(/\D/g, '').slice(-10) || null;
    return calls.start({ callerPhone: num && num.length === 10 ? num : null, channel: 'web' });
  },
  'POST /api/calls/:id/say': async (req, { id }) => {
    const { text, source } = await readJson(req);
    const r = calls.say(id, String(text || '').slice(0, 500), source || 'text');
    return r || { error: 'Call not found or already ended.', status: 404 };
  },
  'POST /api/calls/:id/hangup': (req, { id }) => { calls.hangUp(id); return { ok: true }; },
  'POST /api/reminders/:id/call': (req, { id }) => calls.runReminder(id) || { error: 'Reminder not found.', status: 404 },
  'POST /api/voice/stt': async (req) => {
    const audio = await readBody(req);
    const lang = new URL(req.url, 'http://x').searchParams.get('lang') || 'ml-IN';
    return { text: await speechToText(audio, req.headers['content-type'] || 'audio/webm', lang) };
  },
  'POST /api/voice/tts': async (req) => {
    const { text } = await readJson(req);
    return { audio: await textToSpeech(String(text || '')), format: 'wav' };
  },
  // For the Dosth phone line (see integrations/dosth-phone/).
  'POST /api/phone/slots': async (req) => phone.findSlots({ hospitals, store }, await readJson(req)),
  'POST /api/phone/book': async (req) => {
    const r = phone.book({ hospitals, store, calls }, await readJson(req));
    // The real call the evening before (2026-12-12). Planned after the reply, not
    // before it: a slow plan made the bot time out on a booking that was made.
    if (r.ok) setImmediate(() => admin.planReminder(store, hospitals, r.booking_id).catch((e) => console.error(e)));
    return r;
  },
  'POST /api/phone/mine': async (req) => phone.mine({ hospitals, store }, await readJson(req)),
  'POST /api/phone/cancel': async (req) => phone.cancel({ hospitals, store }, await readJson(req), admin.cancelBooking),
  'POST /api/phone/handoff': async (req) => phone.handoff({ store }, await readJson(req)),
  'POST /api/phone/today': async (req) => phone.callerToday({ hospitals, store }, await readJson(req)),
  'POST /api/phone/live': async (req) => phone.liveLine({ store }, await readJson(req)),
  'POST /api/phone/end': async (req) => phone.endCall({ store }, await readJson(req)),

  // Admin panel (2026-12-12). Every route but login checks the session; see ADMIN_ROUTES below.
  'POST /api/admin/login': async (req) => admin.login(req, await readJson(req)),
  'POST /api/admin/logout': () => admin.logout(),
  'GET /api/admin/me': (req) => ({ role: req.session.role }),
  'GET /api/admin/data': (req) => admin.data(req.session.role, { hospitals, store }),
  'GET /api/admin/calls': (req) => admin.callsPage(req.session.role, new URL(req.url, 'http://x').searchParams),
  'GET /api/admin/call': (req) => admin.callDetail(req.session.role, new URL(req.url, 'http://x').searchParams.get('file')),
  'POST /api/admin/slots': async (req) => admin.slots({ hospitals, store }, await readJson(req)),
  'POST /api/admin/book': async (req) => admin.book({ hospitals, store, calls }, await readJson(req)),
  'POST /api/admin/followups/:id/done': async (req, { id }) => admin.followupDone({ store }, id, await readJson(req)),
  'POST /api/admin/followups/:id/reopen': (req, { id }) => admin.followupReopen({ store }, id),
  'POST /api/admin/holidays': async (req) => admin.addHoliday({ hospitals, store }, await readJson(req)),
  'POST /api/admin/holidays/:id/delete': (req, { id }) => admin.deleteHoliday({ store }, id),
  'POST /api/admin/bookings/:id/cancel': (req, { id }) => admin.cancelBooking({ store }, id),
  'POST /api/demo/reset': () => { store.reset(); seed(calls); return { ok: true }; },
};

function match(method, url) {
  for (const key of Object.keys(routes)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;
    const names = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([\\w-]+)'; })}$`);
    const found = url.match(re);
    if (found) return { handler: routes[key], params: Object.fromEntries(names.map((n, i) => [n, found[i + 1]])) };
  }
  return null;
}

function serveStatic(req, res, url) {
  if (url === '/admin') { res.writeHead(302, { location: '/admin/' }); return res.end(); }
  if (url === '/admin/') url = '/admin/index.html';
  const file = path.normalize(path.join(ROOT, 'public', url === '/' ? 'index.html' : url));
  if (!file.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (!url.startsWith('/api/')) return serveStatic(req, res, url);
  const m = match(req.method, url);
  if (!m) return send(res, 404, { error: 'Unknown API route.' });
  if (url.startsWith('/api/admin/') && url !== '/api/admin/login') {
    req.session = admin.session(req);
    if (!req.session) return send(res, 401, { error: 'Please log in.' });
    // The demo login only looks; every change needs the admin login.
    if (req.method !== 'GET' && req.session.role !== 'admin' && url !== '/api/admin/logout') {
      return send(res, 403, { error: 'The demo login is read-only.' });
    }
    if (req.method === 'POST' && !String(req.headers['content-type'] || '').includes('application/json')) {
      return send(res, 415, { error: 'JSON only.' });
    }
  }
  try {
    const out = await m.handler(req, m.params);
    const status = out?.status || 200;
    const headers = out?.headers || {};
    if (out && out.status) delete out.status;
    if (out && out.headers) delete out.headers;
    send(res, status, out, headers);
  } catch (err) {
    if (err instanceof KeyNotSet) return send(res, 503, { error: `${err.key} not set`, keyNotSet: err.key });
    console.error(err);
    send(res, err.status || 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`Dosth OP running on http://localhost:${PORT}`);
  console.log(sarvamReady() ? 'Sarvam voice: ON' : 'Sarvam voice: key not set (browser speech is used; the app works without it)');
});
