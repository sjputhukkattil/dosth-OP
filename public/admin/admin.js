// Dosth OP admin panel (2026-12-12). Plain JS, no build step.
// Everything people said on calls is shown with esc(): never as HTML.

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const state = { data: null, tab: location.hash.slice(1) || 'overview', filters: {} };

async function api(path, body) {
  const res = await fetch(path, body === undefined ? { credentials: 'same-origin' } : {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/admin/login') { showLogin(); throw new Error('Please log in.'); }
  if (!res.ok) throw new Error(out.error || `Error ${res.status}`);
  return out;
}

// ---------- login ----------
function showLogin() {
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#pw').focus();
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginErr').textContent = '';
  try {
    await api('/api/admin/login', { password: $('#pw').value });
    $('#pw').value = '';
    start();
  } catch (err) { $('#loginErr').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { await api('/api/admin/logout', {}).catch(() => {}); showLogin(); });
$('#refresh').addEventListener('click', () => load());

// ---------- helpers ----------
const isAdmin = () => state.data?.role === 'admin';
const fmtDate = (d) => {
  if (!d) return '';
  const x = new Date(`${d.slice(0, 10)}T00:00:00Z`);
  return x.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
};
const fmtTime = (t) => {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`;
};
// "2026-12-13 11:54" -> "Today, 11:54 am" / "Yesterday, 6:12 pm" / "Sat, 12 Dec, 6:12 pm"
const fmtWhen = (s) => {
  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return esc(s || '–');
  const d = s.slice(0, 10);
  const t = s.length >= 16 ? fmtTime(s.slice(11, 16)) : '';
  const today = state.data?.today;
  const yest = today ? new Date(Date.parse(`${today}T00:00:00Z`) - 864e5).toISOString().slice(0, 10) : '';
  const day = d === today ? 'Today' : d === yest ? 'Yesterday' : fmtDate(d);
  return t ? `${day}, ${t}` : day;
};
const fmtSecs = (n) => (n >= 60 ? `${Math.floor(n / 60)} min ${n % 60 ? (n % 60) + ' s' : ''}`.trim() : `${n} s`);
const hospName = (id) => state.data.hospitals.find((h) => h.id === id)?.name || id;
const deptName = (id) => state.data.departmentNames[id]?.en || id;
const tel = (p) => (p && /^\d{10}$/.test(p) ? `<a href="tel:+91${esc(p)}">${esc(p)}</a>` : esc(p || '-'));
const statusPill = (s) => {
  const cls = { booked: 'ok', cancelled: 'grey', open: 'bad', done: 'ok', answered: 'ok', pending: 'warn', planned: 'warn', dialing: 'warn', missed: 'bad', failed: 'bad', 'AI error': 'bad', 'AI silent': 'bad', 'not booked': 'warn', ended: 'grey' }[s] || 'grey';
  return `<span class="pill ${cls}">${esc(s)}</span>`;
};
const table = (head, rows, empty = 'Nothing here yet.') => rows.length
  ? `<div class="tablewrap"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : `<div class="card empty">${empty}</div>`;

function openDialog(html) {
  $('#dlgBody').innerHTML = html;
  $('#dlg').showModal();
  $('#dlgBody').querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => $('#dlg').close()));
}
const dlgHead = (title, sub = '') => `<div class="dlg-head"><div><h3>${title}</h3>${sub ? `<div class="muted small">${sub}</div>` : ''}</div><button class="ghost small" data-close>Close</button></div>`;

function transcriptHtml(lines) {
  if (state.data?.transcriptsHidden) return '<div class="empty">Transcripts are hidden in the demo view, to protect callers\' privacy.</div>';
  if (!lines?.length) return '<div class="empty">No transcript lines.</div>';
  return `<div class="talk">${lines.map((l) => {
    const who = l.who === 'elder' || l.who === 'caller' ? 'Caller' : l.who === 'tool' ? 'Tool' : 'Dosth';
    return `<div class="line ${esc(l.who)}"><span class="who">${who}${l.at ? ' · ' + esc(l.at) : ''}</span>${esc(l.text ?? l.ml)}${l.en && l.en !== l.ml ? `<span class="ml">${esc(l.en)}</span>` : ''}</div>`;
  }).join('')}</div>`;
}

// ---------- tabs ----------
const TABS = [
  ['overview', 'Overview'],
  ['followups', 'Needs a human'],
  ['bookings', 'Bookings'],
  ['hospitals', 'Hospitals & OP'],
  ['holidays', 'Holidays'],
  ['opcalls', 'OP calls'],
  ['reminders', 'Reminders & SMS'],
  ['calls', 'All Dosth calls'],
  ['callers', 'Callers'],
];

function renderTabs() {
  const open = state.data.stats.openFollowups;
  $('#tabs').innerHTML = TABS.filter(([, , adminOnly]) => !adminOnly || isAdmin()).map(([id, label]) =>
    `<button role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${label}${id === 'followups' && open ? ` <span class="badge bad">${open}</span>` : ''}</button>`).join('');
  $('#tabs').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    location.hash = state.tab;
    render(true);
  }));
}

function render(animate = false) {
  if (!TABS.some(([id, , a]) => id === state.tab && (!a || isAdmin()))) state.tab = 'overview';
  renderTabs();
  const views = { overview, followups, bookings, hospitals, holidays, opcalls, reminders, calls, callers };
  const v = $('#view');
  v.classList.toggle('animate', animate);
  v.innerHTML = views[state.tab]();
  bind[state.tab]?.();
  if (animate) countUp(v);
}

// Numbers count up when a tab opens (2026-12-13). Skipped for reduced-motion users.
function countUp(root) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  root.querySelectorAll('[data-count]').forEach((el) => {
    const end = Number(el.dataset.count);
    const suffix = el.dataset.suffix || '';
    if (!end) return;
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 700);
      el.textContent = Math.round(end * (1 - (1 - p) ** 3)) + suffix;
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

// ---------- views ----------
// ---------- charts (plain SVG, no library) ----------
const C = { brand: '#0b4a36', team: '#bdbdbd', manual: '#111111', ok: '#0b4a36', warn: '#6f6f6f', bad: '#111111', grey: '#d0d0d0', violet: '#3d7a63', blue: '#8fb8a8' };
const dayLabel = (d) => String(Number(d.slice(8, 10)));

function stackedBars(series, keys, colors, names) {
  const W = 440, H = 170, top = 18, bottom = 24, n = series.length;
  const max = Math.max(1, ...series.map((s) => keys.reduce((a, k) => a + s[k], 0)));
  const bw = (W - 8) / n;
  const y = (v) => ((H - top - bottom) * v) / max;
  const bars = series.map((s, i) => {
    let base = H - bottom;
    const x = 4 + i * bw + bw * 0.15;
    const parts = keys.map((k, j) => {
      const h = y(s[k]);
      base -= h;
      return h > 0 ? `<rect x="${x.toFixed(1)}" y="${base.toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${h.toFixed(1)}" class="grow" style="animation-delay:${(i * 0.03).toFixed(2)}s" fill="${colors[j]}"><title>${fmtDate(s.date)}: ${keys.map((kk, jj) => `${s[kk]} ${names[jj]}`).join(', ')}</title></rect>` : '';
    }).join('');
    const total = keys.reduce((a, k) => a + s[k], 0);
    const label = total ? `<text x="${(x + bw * 0.35).toFixed(1)}" y="${(base - 4).toFixed(1)}" text-anchor="middle" class="v">${total}</text>` : '';
    const tick = i % 2 === n % 2 || i === n - 1 ? `<text x="${(x + bw * 0.35).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="t">${dayLabel(s.date)}</text>` : '';
    return parts + label + tick;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${names.join(' and ')} per day"><line x1="0" x2="${W}" y1="${H - bottom}" y2="${H - bottom}" class="axis"/>${bars}</svg>
    <div class="legend">${names.map((nm, j) => `<span><i style="background:${colors[j]}"></i>${nm}</span>`).join('')}</div>`;
}

const OUTCOME_COLORS = { booked: '#0b4a36', 'not booked': '#6f6f6f', 'handed to a person': '#3d7a63', 'AI error': '#111111', 'AI silent': '#111111', emergency: '#000000', ended: '#d0d0d0', 'on the phone': '#8fb8a8', 'already booked today': '#5e9c84', 'cancelled a booking': '#a3a3a3' };
function donut(counts) {  // a square, segmented 100% bar (no round shapes)
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((a, [, n]) => a + n, 0);
  if (!total) return '<div class="empty small">No phone booking calls yet. They show up here as soon as someone calls.</div>';
  const booked = counts.booked || 0;
  return `<div class="share"><div class="big-n" data-count="${Math.round((100 * booked) / total)}" data-suffix="%">${Math.round((100 * booked) / total)}%</div><div class="muted small">of booking calls ended with a token</div>
    <div class="segbar">${entries.map(([k, n], i) => `<i class="grow-x" style="width:${((100 * n) / total).toFixed(2)}%;background:${OUTCOME_COLORS[k] || C.grey};animation-delay:${(i * 0.08).toFixed(2)}s" title="${esc(k)}: ${n}"></i>`).join('')}</div>
    <div class="legend col">${entries.map(([k, n]) => `<span><i style="background:${OUTCOME_COLORS[k] || C.grey}"></i>${esc(k)} <b>${n}</b></span>`).join('')}</div></div>`;
}

function hbars(rows) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return `<div class="hbars">${rows.map((r) => `<div class="hbar"><span>${esc(r.name)}</span><div class="track"><i class="grow-x" style="width:${Math.max(2, (100 * r.n) / max)}%"></i></div><b>${r.n}</b></div>`).join('')}</div>`;
}

function fullness(days) {
  return `<div class="full">${days.map((d) => {
    const pct = d.cap ? Math.round((100 * d.booked) / d.cap) : 0;
    return `<div class="fday${d.closed && !d.cap ? ' closed' : ''}" title="${fmtDate(d.date)}: ${d.cap ? `${d.booked} of ${d.cap} tokens booked` : d.closed ? 'closed' : 'no OP'}">
      <div class="col"><i class="grow" style="height:${d.cap ? Math.max(3, pct) : 0}%"></i></div><b>${d.cap ? pct + '%' : d.closed ? 'shut' : '–'}</b><span>${fmtDate(d.date).split(',')[0]}<br>${dayLabel(d.date)}</span></div>`;
  }).join('')}</div>`;
}

// ---------- overview ----------
function greeting() {
  const h = Number((state.data.now || '').slice(11, 13));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function overview() {
  const s = state.data.stats;
  const ch = state.data.charts;
  const t = state.data.today;
  const stat = (n, l, hint = '', alert = false) => `<div class="card stat${alert ? ' alert' : ''}" ${hint ? `title="${esc(hint)}"` : ''}><div class="n" ${typeof n === 'number' ? `data-count="${n}"` : ''}>${n ?? '–'}</div><div class="l">${l}</div></div>`;
  const upcoming = state.data.bookings.filter((b) => b.status === 'booked' && b.date >= t).sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`)).slice(0, 6);
  const open = state.data.followups.filter((f) => f.status === 'open').slice(0, 4);
  const live = state.data.live || [];
  const teamHint = s.teamNumbers ? `Leaves out the team's ${s.teamNumbers} test number(s).` : 'Set TEAM_PHONES on the server to leave out the team\'s own test numbers.';
  return `
    <section class="hero card">
      <div class="hero-text">
        <div class="muted">${greeting()}</div>
        <h1>Today on the Dosth line</h1>
        <p class="lead"><b>${s.callsToday}</b> call${s.callsToday === 1 ? '' : 's'} today · <b>${s.bookingsToday}</b> booking${s.bookingsToday === 1 ? '' : 's'} made today · ${s.openFollowups ? `<b class="bad-t">${s.openFollowups}</b> need${s.openFollowups === 1 ? 's' : ''} a human` : 'nobody waiting for a human'}</p>
        <ol class="steps">
          <li><span>01</span><div><b>An elder calls</b><small>Any phone, in Malayalam or English. No app.</small></div></li>
          <li><span>02</span><div><b>Dosth books the OP</b><small>Real slots, read back, a token number.</small></div></li>
          <li><span>03</span><div><b>Reminder call</b><small>The evening before, at 6 pm.</small></div></li>
        </ol>
      </div>
      <img src="/admin/elders.png" alt="Three elders outside a hospital; one books his OP visit on the phone">
    </section>
    ${live.length ? `<section class="live card">${live.map((c) => `<div class="click" data-call="${esc(c.id)}"><span class="pulse"></span><b>On the phone now:</b> ${esc(c.name || 'a caller')} <span class="muted">${esc(c.phone || '')} · since ${fmtWhen(c.startedAt)} · ${c.lines} lines</span>${c.last ? `<div class="small muted">“${esc(String(c.last).slice(0, 120))}”</div>` : ''}</div>`).join('')}</section>`
      : '<div class="quiet muted small">No call on the line right now. A live call shows up here, with what is being said.</div>'}
    <div class="grid stats">
      ${stat(s.openFollowups, 'Need a human', 'Calls the AI could not finish', s.openFollowups > 0)}
      ${stat(s.callsToday, 'Calls today')}
      ${stat(s.uniqueCallers, 'Unique callers', 'Different phone numbers that called')}
      ${stat(s.otherCallers, 'Callers outside the team', teamHint)}
      ${stat(s.callsFromOthers, 'Calls from others', teamHint)}
      ${stat(s.upcoming, 'Upcoming OP visits')}
      ${stat(s.bookings, 'Bookings in total')}
    </div>
    <div class="grid charts">
      <div class="card"><h3>Calls per day <span class="muted small">last 14 days</span></h3>${stackedBars(ch.callsByDay, ['others', 'team'], [C.brand, C.team], ['from others', 'team tests'])}</div>
      <div class="card"><h3>Bookings made per day <span class="muted small">last 14 days</span></h3>${stackedBars(ch.bookingsByDay, ['ai', 'manual'], [C.brand, C.manual], ['by Dosth on the phone', 'by hand'])}</div>
      <div class="card"><h3>How booking calls ended</h3>${donut(ch.outcomes)}</div>
      <div class="card"><h3>OP fullness <span class="muted small">next 7 days, all hospitals</span></h3>${fullness(ch.fullness)}
        <h3 style="margin-top:1rem">Upcoming visits by hospital</h3>${hbars(ch.byHospital)}</div>
    </div>
    <div class="grid two" style="margin-top:1rem">
      <div><h2>Needs a human</h2>${open.length ? open.map(fuCard).join('<div style="height:.5rem"></div>') : '<div class="card empty">Nothing waiting. Every call so far was handled by Dosth.</div>'}</div>
      <div><h2>Next OP visits</h2>${table(['When', 'Patient', 'Hospital · OP', 'Token'], upcoming.map((b) => `
        <tr class="click" data-booking="${esc(b.id)}" tabindex="0"><td class="nowrap">${fmtDate(b.date)}<span class="ml">${fmtTime(b.time)}</span></td>
        <td>${esc(b.name)} <span class="ml">${esc(b.age)} yrs${b.problem ? ' · ' + esc(b.problem) : ''}</span></td><td>${esc(b.hospital)}<span class="ml">${esc(deptName(b.dept))}${b.doctor ? ' · ' + esc(b.doctor) : ''}</span></td><td><b>${esc(b.token)}</b></td></tr>`), 'No upcoming visits yet. Bookings made on the phone appear here.')}</div>
    </div>`;
}

function fuCard(f) {
  const call = f.ref ? state.data.opCalls.find((c) => c.id === f.ref) : null;
  return `<div class="card fu t-${esc(f.type)} ${f.status === 'done' ? 'done' : ''}">
    <div>
      <div><span class="pill ${f.type === 'emergency' || f.type === 'ai_error' ? 'bad' : 'warn'}">${esc(f.label)}</span>
        <b style="margin-left:.4rem">${esc(f.name || 'Unknown caller')}</b> · ${tel(f.phone)}</div>
      <div style="margin-top:.35rem">${esc(f.reason)}</div>
      <div class="muted small" style="margin-top:.3rem">${fmtWhen(f.at)}${f.status === 'done' ? ` · done ${esc(f.doneAt)} by ${esc(f.doneBy)}${f.note ? ` · “${esc(f.note)}”` : ''}` : ''}</div>
    </div>
    <div class="actions">
      ${call ? `<button class="ghost small" data-call="${esc(call.id)}">Transcript</button>` : ''}
      ${isAdmin() && f.status === 'open' ? `<button class="small" data-book="${esc(f.id)}">Book manually</button><button class="ghost small" data-done="${esc(f.id)}">Mark done</button>` : ''}
      ${isAdmin() && f.status === 'done' ? `<button class="ghost small" data-reopen="${esc(f.id)}">Reopen</button>` : ''}
    </div>
  </div>`;
}

function followups() {
  const show = state.filters.fu || 'open';
  const list = state.data.followups.filter((f) => show === 'all' || f.status === show);
  return `<div class="toolbar"><h2 style="margin:0;flex:1">Needs a human</h2>
      <select id="fuFilter"><option value="open">Open</option><option value="done">Done</option><option value="all">All</option></select>
      ${isAdmin() ? '<button id="newBook">New manual booking</button>' : ''}</div>
    <p class="muted small">Calls where the AI could not finish: booking not finished, AI error or silence, a reminder call that failed, or emergency words. Call the person back, then book by hand or mark it done.</p>
    <div class="grid">${list.length ? list.map(fuCard).join('') : `<div class="card empty">${show === 'open' ? 'Nobody is waiting for a call back. Calls the AI could not finish will appear here.' : 'Nothing here yet.'}</div>`}</div>`;
}

function bookings() {
  const f = state.filters;
  const q = (f.q || '').toLowerCase();
  const list = state.data.bookings.filter((b) => (!f.hosp || b.hospitalId === f.hosp) && (!f.bst || b.status === f.bst)
    && (!q || `${b.name} ${b.phone} ${b.token}`.toLowerCase().includes(q)));
  return `<div class="toolbar"><h2 style="margin:0;flex:1">Bookings <span class="muted small">(${list.length})</span></h2>
      <input id="bq" placeholder="Search name, phone, token" value="${esc(f.q || '')}">
      <select id="bh"><option value="">All hospitals</option>${state.data.hospitals.map((h) => `<option value="${h.id}" ${f.hosp === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select>
      <select id="bs"><option value="">Any status</option><option value="booked" ${f.bst === 'booked' ? 'selected' : ''}>Booked</option><option value="cancelled" ${f.bst === 'cancelled' ? 'selected' : ''}>Cancelled</option></select>
      ${isAdmin() ? '<button id="newBook">New manual booking</button>' : ''}</div>
    ${table(['OP date', 'Token', 'Patient', 'Hospital · OP · Doctor', 'Phone', 'Family told', 'Booked by', 'Status'], list.map((b) => `
      <tr class="click" data-booking="${esc(b.id)}" tabindex="0"><td class="nowrap">${fmtDate(b.date)}<span class="ml">${fmtTime(b.time)}</span></td><td><b>${esc(b.token)}</b></td>
      <td>${esc(b.name)}<span class="ml">${esc(b.age)} yrs${b.problem ? ' · ' + esc(b.problem) : ''}</span></td><td>${esc(b.hospital)}<span class="ml">${esc(deptName(b.dept))}${b.doctor ? ' · ' + esc(b.doctor) : ''}</span></td>
      <td class="nowrap">${tel(b.phone)}</td><td>${b.family ? `${esc(b.family.relation)}<span class="ml">${esc(b.family.phone)}</span>` : '-'}</td>
      <td>${esc(b.bookedBy || (b.source || 'Dosth AI'))}<span class="ml">${fmtWhen(b.createdAt)}</span></td><td>${statusPill(b.status)}</td></tr>`), 'No bookings yet. Every booking made on the phone or by hand shows up here.')}`;
}

function bookingDialog(id) {
  const b = state.data.bookings.find((x) => x.id === id);
  if (!b) return;
  const sms = state.data.sms.filter((s) => s.bookingId === id);
  const r = state.data.reminders.find((x) => x.bookingId === id);
  const call = b.callId ? state.data.opCalls.find((c) => c.id === b.callId) : null;
  openDialog(`${dlgHead(`Token ${esc(b.token)} · ${esc(b.name)}, ${esc(b.age)}`, `${esc(b.hospital)} · ${esc(deptName(b.dept))}${b.doctor ? ' · ' + esc(b.doctor) : ''}`)}
    <div class="grid two">
      <div><b>${fmtDate(b.date)}, ${fmtTime(b.time)}</b><div class="muted small">Booked ${esc(b.createdAt)} by ${esc(b.bookedBy || b.source || 'Dosth AI')}</div>
        <p>Phone: ${tel(b.phone)}${b.family ? `<br>Family: ${esc(b.family.relation)} ${tel(b.family.phone)}` : ''}</p>${statusPill(b.status)}</div>
      <div><b>Reminder call</b><div>${r ? `${esc(r.due)} · ${statusPill(r.dialStatus)}${r.dialNote ? `<div class="muted small">${esc(r.dialNote)}</div>` : ''}` : '-'}</div></div>
    </div>
    <h3 style="margin-top:1rem">SMS <span class="muted small">(recorded; no SMS gateway is connected yet)</span></h3>
    ${sms.map((s) => `<div class="card" style="margin-bottom:.4rem"><div class="muted small">to ${esc(s.toWho)} ${esc(s.to)} · ${esc(s.at)}</div>${esc(s.ml)}<span class="ml muted small">${esc(s.en)}</span></div>`).join('') || '<div class="muted">None.</div>'}
    ${call ? `<h3 style="margin-top:1rem">Call</h3>${transcriptHtml(call.lines)}` : ''}
    ${isAdmin() && b.status === 'booked' ? `<div style="margin-top:1rem;text-align:right"><button class="danger" id="cancelB">Cancel booking</button></div>` : ''}`);
  $('#cancelB')?.addEventListener('click', async () => {
    if (!confirm(`Cancel token ${b.token} for ${b.name}?`)) return;
    try { const r2 = await api(`/api/admin/bookings/${b.id}/cancel`, {}); alert(r2.note); $('#dlg').close(); load(); } catch (e) { alert(e.message); }
  });
}

function hospitals() {
  return `<p class="muted small">${esc(state.data.note)}</p>` + state.data.hospitals.map((h) => `
    <div class="card hosp">
      <div class="hosp-head"><h2 style="margin:0">${esc(h.name)}</h2><span class="muted">${esc(h.ml)}</span>
        <span class="pill ${h.fictional ? 'warn' : 'grey'}">${esc(h.kind)}</span><span class="muted small">${esc(h.area)}</span></div>
      ${h.departments.map((d) => `<div class="dept">
        <div><b>${esc(d.name)}</b> <span class="muted">${esc(d.ml)}</span><div>${esc(d.doctor)}</div>
          <div class="muted small">OP: ${esc(d.days.join(', '))}<br>${d.times.map(fmtTime).join(', ')} · ${d.perSlot} tokens each</div></div>
        <div class="days">${d.opDays.map((day) => {
          if (day.holiday) return `<div class="day hol"><b>${fmtDate(day.date)}</b>Closed: ${esc(day.holiday)}</div>`;
          const booked = day.slots.reduce((a, s) => a + s.booked, 0);
          const cap = day.slots.reduce((a, s) => a + s.cap, 0);
          return `<div class="day" title="${day.slots.map((s) => `${fmtTime(s.time)}: ${s.booked}/${s.cap}`).join('\n')}"><b>${fmtDate(day.date)}</b>${booked}/${cap} booked<div class="bar"><i style="width:${Math.round(100 * booked / cap)}%"></i></div></div>`;
        }).join('') || '<span class="muted small">No OP days in the next 2 weeks.</span>'}</div>
      </div>`).join('')}
    </div>`).join('');
}

function holidays() {
  const t = state.data.today;
  const list = state.data.holidays;
  return `<div class="toolbar"><h2 style="margin:0;flex:1">Holidays & OP closures</h2></div>
    <p class="muted small">No slot is offered on these days, by phone or by hand. Sundays have no OP anyway.</p>
    ${isAdmin() ? `<form id="holForm" class="card form" style="margin-bottom:1rem">
      <label>Date <input type="date" name="date" min="${t}" required></label>
      <label>Name <input name="name" placeholder="e.g. Onam, doctors' strike" required></label>
      <label>Hospital <select name="hospitals"><option value="all">All hospitals</option>${state.data.hospitals.map((h) => `<option value="${h.id}">${esc(h.name)}</option>`).join('')}</select></label>
      <label>&nbsp;<button type="submit">Add closure</button></label></form>` : ''}
    ${table(['Date', 'Holiday', 'Hospitals', 'Added', ''], list.map((h) => `<tr style="${h.date < t ? 'opacity:.55' : ''}">
      <td class="nowrap">${fmtDate(h.date)} <span class="ml">${esc(h.date)}</span></td><td>${esc(h.name)}</td>
      <td>${h.hospitals === 'all' ? 'All hospitals' : h.hospitals.map((id) => esc(hospName(id))).join(', ')}</td>
      <td>${h.source === 'admin' ? `here, ${esc(h.addedAt)}` : '<span class="muted">fixed list</span>'}</td>
      <td>${isAdmin() && h.source === 'admin' ? `<button class="danger small" data-delhol="${esc(h.id)}">Remove</button>` : ''}</td></tr>`))}`;
}

function opcalls() {
  const list = state.data.opCalls;
  return `<h2>OP booking calls <span class="muted small">(${list.length}, phone line)</span></h2>
    ${table(['Started', 'Caller', 'Lines', 'Outcome'], list.map((c) => `<tr class="click" data-call="${esc(c.id)}" tabindex="0">
      <td class="nowrap">${fmtWhen(c.startedAt)}${c.live ? ' <span class="pill bad">LIVE</span>' : ''}</td><td>${esc(c.name || '-')}<span class="ml">${esc(c.callerPhone || '')}</span></td>
      <td>${c.lineCount ?? c.lines.length}</td><td>${statusPill(c.outcome)}${c.error ? `<span class="ml">${esc(c.error)}</span>` : ''}</td></tr>`), 'No phone booking calls yet. Call the Dosth number and the call appears here live.')}`;
}

function reminders() {
  return `<h2>OP reminder calls <span class="muted small">(the evening before, 6 pm)</span></h2>
    ${table(['Due', 'Patient', 'Booking', 'Call status'], state.data.reminders.map((r) => {
      const b = state.data.bookings.find((x) => x.id === r.bookingId);
      return `<tr class="click" data-booking="${esc(r.bookingId)}" tabindex="0"><td class="nowrap">${fmtWhen(r.due)}</td><td>${esc(r.name)}<span class="ml">${esc(r.phone)}</span></td>
        <td>${b ? `${esc(b.hospital)}<span class="ml">token ${esc(b.token)}, ${fmtDate(b.date)} ${fmtTime(b.time)}</span>` : '-'}</td>
        <td>${statusPill(r.status === 'cancelled' ? 'cancelled' : r.dialStatus)}${r.dialNote ? `<span class="ml">${esc(r.dialNote)}</span>` : ''}</td></tr>`;
    }), 'No reminder calls yet.')}
    <h2>SMS <span class="muted small">(recorded; no SMS gateway is connected yet, so these are not delivered)</span></h2>
    ${table(['When', 'To', 'Message'], state.data.sms.map((s) => `<tr><td class="nowrap">${fmtWhen(s.at)}</td><td>${esc(s.toWho)}<span class="ml">${esc(s.to)}</span></td><td>${esc(s.ml)}<span class="ml">${esc(s.en)}</span></td></tr>`), 'No SMS yet.')}`;
}

// ---------- all Dosth calls: a page at a time from the server ----------
const callsState = { page: 1, data: null, loading: false, error: null };

function calls() {
  const f = state.filters;
  return `<div class="toolbar"><h2 style="margin:0;flex:1">All Dosth calls <span class="muted small" id="ccount"></span></h2>
      <input id="cq" type="search" placeholder="${state.data?.transcriptsHidden ? 'Search name or phone' : 'Search name, phone or words said'}" value="${esc(f.cq || '')}">
      <select id="crange"><option value="">Any date</option><option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option></select>
      <select id="cwho"><option value="">Everyone</option><option value="others">Others only (not the team)</option><option value="team">Team test calls</option></select>
      <select id="ckind"><option value="">All calls</option><option value="op">OP booking calls</option><option value="booked">Booked a token</option><option value="silent">No reply / silent</option></select>
      <select id="cdir"><option value="">In and out</option><option value="in">Incoming</option><option value="out">Outgoing (callbacks, reminders)</option></select></div>
    <div id="clist"><div class="card empty">Loading calls…</div></div>`;
}

function callsList() {
  const d = callsState.data;
  if (callsState.error) return `<div class="card empty">Could not load the calls: ${esc(callsState.error)}</div>`;
  if (!d) return '<div class="card empty">Loading calls…</div>';
  const rows = d.rows.map((c) => `<tr class="click" data-dcall="${esc(c.file)}" tabindex="0">
      <td class="nowrap">${fmtWhen(c.started)}</td>
      <td>${esc(c.name || 'Unknown')}${c.team ? ' <span class="pill grey">team</span>' : ''}<span class="ml">${esc(c.phone || 'no number')}</span></td>
      <td>${c.direction === 'in' ? 'Incoming' : esc(c.direction)}</td>
      <td>${c.secs != null ? fmtSecs(c.secs) : '–'}<span class="ml">${esc(c.turns)} turns</span></td>
      <td>${c.median_wait_s != null ? c.median_wait_s + ' s' : '–'}</td>
      <td class="nowrap">${c.cost_rs != null ? '₹' + c.cost_rs.toFixed(2) : '–'}</td>
      <td>${c.booked ? '<span class="pill ok">booked</span> ' : c.op_booking ? '<span class="pill">OP</span> ' : ''}${!c.turns ? '<span class="pill warn">silent</span> ' : ''}<span class="small muted">${esc(c.tools.join(', '))}</span></td></tr>`);
  const pager = d.pages > 1 ? `<div class="pager">
      <button class="ghost small" data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>Newer</button>
      <span class="muted small">Page ${d.page} of ${d.pages}</span>
      <button class="ghost small" data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>Older</button></div>` : '';
  return table(['When', 'Caller', 'Direction', 'Length', 'AI wait', 'Cost', 'What happened'], rows,
    'No call matches. Try another word, or clear the filters.') + pager;
}

let callsTimer = null;
async function loadCalls(resetPage = false) {
  const f = state.filters;
  if (resetPage) callsState.page = 1;
  const p = new URLSearchParams({ page: callsState.page, q: f.cq || '', range: f.crange || '', who: f.cwho || '', kind: f.ckind || '', dir: f.cdir || '' });
  try {
    callsState.data = await api(`/api/admin/calls?${p}`);
    callsState.error = null;
  } catch (e) { callsState.error = e.message; }
  if (state.tab !== 'calls' || !$('#clist')) return;
  $('#clist').innerHTML = callsList();
  const d = callsState.data;
  $('#ccount').textContent = d ? `(${d.total} of the last ${d.all})` : '';
  $('#clist').querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => { callsState.page = Number(b.dataset.page); loadCalls(); window.scrollTo(0, 0); }));
  $('#clist').querySelectorAll('[data-dcall]').forEach((el) => {
    const open = async () => {
      try {
        const { call: c } = await api(`/api/admin/call?file=${encodeURIComponent(el.dataset.dcall)}`);
        openDialog(`${dlgHead(`Call · ${esc(c.name || c.phone || 'caller')}`, `${fmtWhen(c.started)} · ${c.direction === 'in' ? 'incoming' : esc(c.direction)} · ${c.secs != null ? fmtSecs(c.secs) : '?'} · ${c.turns} turns${c.cost_rs != null ? ` · ₹${c.cost_rs.toFixed(2)}` : ''}`)}${transcriptHtml(c.lines)}`);
      } catch (e) { openDialog(`${dlgHead('Call')}<div class="err">${esc(e.message)}</div>`); }
    };
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  });
}

function callers() {
  const d = state.data.dosth;
  if (!d || d.error) return `<div class="card empty">Caller memory is not connected yet${isAdmin() ? `: ${esc(d?.error || '')}` : '.'}</div>`;
  const others = d.callers.filter((c) => !c.team).length;
  return `<h2>Callers <span class="muted small">(${d.callers.length} numbers · ${others} outside the team)</span></h2>
    <p class="muted small">Everyone who has called Dosth, newest first. Dosth greets them by name next time.</p>
    ${table(['Name', 'Phone', 'Calls', 'First call', 'Last call', ...(isAdmin() ? ['What Dosth remembers'] : [])], d.callers.map((c) => `<tr>
      <td>${esc(c.name || 'Not given yet')}${c.team ? ' <span class="pill grey">team</span>' : ''}</td><td class="nowrap">${tel(c.phone)}</td><td>${esc(c.calls)}</td>
      <td class="nowrap">${fmtWhen(c.first_call)}</td><td class="nowrap">${fmtWhen(c.last_call)}</td>
      ${isAdmin() ? `<td class="small">${esc(c.notes || '')}</td>` : ''}</tr>`), 'Nobody has called yet.')}`;
}

// ---------- manual booking ----------
function manualBook(fu = null) {
  const h0 = state.data.hospitals[0];
  openDialog(`${dlgHead('Book manually', fu ? `Follow-up: ${esc(fu.label)} · ${esc(fu.name || '')} ${esc(fu.phone || '')}` : 'After calling the person back')}
    <form id="mb" class="form">
      <label>Hospital <select name="hospital">${state.data.hospitals.map((h) => `<option value="${h.id}">${esc(h.name)}</option>`).join('')}</select></label>
      <label>Department <select name="department">${h0.departments.map((d) => `<option value="${d.dept}">${esc(d.name)}</option>`).join('')}</select></label>
      <label>Time of day <select name="part_of_day"><option value="">Any</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option></select></label>
      <div style="grid-column:1/-1"><div class="muted small" id="mbDoc"></div><div class="slotpick" id="mbSlots" style="margin-top:.4rem"></div></div>
      <label>Patient name <input name="name" required value="${esc(fu?.name || '')}"></label>
      <label>Age <input name="age" type="number" min="1" max="120" required></label>
      <label>Phone (10 digits) <input name="phone" required pattern="[6-9][0-9]{9}" value="${esc(fu?.phone || '')}"></label>
      <label>Family member <input name="family_relation" placeholder="son, daughter… (optional)"></label>
      <label>Family phone <input name="family_phone" pattern="[6-9][0-9]{9}" placeholder="optional"></label>
      <div style="grid-column:1/-1;display:flex;gap:.6rem;align-items:center"><button type="submit">Book</button><span id="mbErr" class="err"></span></div>
    </form>`);
  const form = $('#mb');
  let pick = null;
  const loadSlots = async () => {
    pick = null;
    $('#mbSlots').innerHTML = '<span class="muted small">Loading…</span>';
    try {
      const r = await api('/api/admin/slots', { hospital: form.hospital.value, department: form.department.value, part_of_day: form.part_of_day.value || undefined, all: true });
      $('#mbDoc').textContent = `${r.doctor || ''} · OP ${r.op_days_en}${r.closed_days?.length ? ` · closed: ${r.closed_days.map((c) => `${c.say_en} (${c.name})`).join(', ')}` : ''}`;
      $('#mbSlots').innerHTML = r.slots.map((s, i) => `<button type="button" data-i="${i}">${fmtDate(s.date)} ${fmtTime(s.time)} · #${s.token}</button>`).join('') || '<span class="muted small">No free slot in the next 3 weeks.</span>';
      $('#mbSlots').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
        $('#mbSlots').querySelectorAll('button').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        pick = r.slots[Number(b.dataset.i)];
      }));
    } catch (e) { $('#mbSlots').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  };
  form.hospital.addEventListener('change', () => {
    const h = state.data.hospitals.find((x) => x.id === form.hospital.value);
    form.department.innerHTML = h.departments.map((d) => `<option value="${d.dept}">${esc(d.name)}</option>`).join('');
    loadSlots();
  });
  form.department.addEventListener('change', loadSlots);
  form.part_of_day.addEventListener('change', loadSlots);
  loadSlots();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pick) { $('#mbErr').textContent = 'Pick a slot first.'; return; }
    const v = Object.fromEntries(new FormData(form));
    try {
      const r = await api('/api/admin/book', { ...v, age: Number(v.age), date: pick.date, time: pick.time, followup_id: fu?.id });
      $('#dlg').close();
      await load();
      alert(`Booked: token ${r.token}. The reminder call is planned for the evening before.`);
    } catch (err) { $('#mbErr').textContent = err.message; }
  });
}

// ---------- events per view ----------
// Re-render after typing in a search box without moving the cursor (2026-12-13).
function keepCaret(id, fn) {
  const el = $(id);
  const pos = el.selectionStart;
  fn();
  const again = $(id);
  if (again) { again.focus(); again.setSelectionRange(pos, pos); }
}

function bindCommon() {
  const v = $('#view');
  v.querySelectorAll('tr[tabindex]').forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.click(); }));
  v.querySelectorAll('[data-booking]').forEach((el) => el.addEventListener('click', () => bookingDialog(el.dataset.booking)));
  v.querySelectorAll('[data-call]').forEach((el) => el.addEventListener('click', (e) => {
    e.stopPropagation();
    const c = state.data.opCalls.find((x) => x.id === el.dataset.call);
    if (c) openDialog(`${dlgHead(`OP call · ${esc(c.name || c.callerPhone || 'caller')}`, `${esc(c.startedAt)} · ${esc(c.outcome)}`)}${transcriptHtml(c.lines)}`);
  }));
  v.querySelectorAll('[data-book]').forEach((el) => el.addEventListener('click', () => manualBook(state.data.followups.find((f) => f.id === el.dataset.book))));
  v.querySelectorAll('[data-done]').forEach((el) => el.addEventListener('click', async () => {
    const note = prompt('What happened? (optional)', '');
    if (note === null) return;
    try { await api(`/api/admin/followups/${el.dataset.done}/done`, { note }); load(); } catch (e) { alert(e.message); }
  }));
  v.querySelectorAll('[data-reopen]').forEach((el) => el.addEventListener('click', async () => {
    try { await api(`/api/admin/followups/${el.dataset.reopen}/reopen`, {}); load(); } catch (e) { alert(e.message); }
  }));
  $('#newBook')?.addEventListener('click', () => manualBook());
}

const bind = {
  overview: bindCommon,
  followups() {
    bindCommon();
    $('#fuFilter').value = state.filters.fu || 'open';
    $('#fuFilter').addEventListener('change', (e) => { state.filters.fu = e.target.value; render(); });
  },
  bookings() {
    bindCommon();
    $('#bq').addEventListener('input', (e) => { state.filters.q = e.target.value; keepCaret('#bq', render); });
    $('#bh').addEventListener('change', (e) => { state.filters.hosp = e.target.value; render(); });
    $('#bs').addEventListener('change', (e) => { state.filters.bst = e.target.value; render(); });
  },
  hospitals: bindCommon,
  holidays() {
    $('#holForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(e.target));
      try {
        const r = await api('/api/admin/holidays', v);
        if (r.bookingsThatDay) alert(`Added. Note: ${r.bookingsThatDay} booking(s) already exist on that day. Call those people.`);
        load();
      } catch (err) { alert(err.message); }
    });
    $('#view').querySelectorAll('[data-delhol]').forEach((el) => el.addEventListener('click', async () => {
      if (!confirm('Remove this closure?')) return;
      try { await api(`/api/admin/holidays/${el.dataset.delhol}/delete`, {}); load(); } catch (e) { alert(e.message); }
    }));
  },
  opcalls: bindCommon,
  reminders: bindCommon,
  calls() {
    const f = state.filters;
    for (const [id, key] of [['#crange', 'crange'], ['#cwho', 'cwho'], ['#ckind', 'ckind'], ['#cdir', 'cdir']]) {
      $(id).value = f[key] || '';
      $(id).addEventListener('change', (e) => { f[key] = e.target.value; loadCalls(true); });
    }
    $('#cq').addEventListener('input', (e) => {
      f.cq = e.target.value;
      clearTimeout(callsTimer);
      callsTimer = setTimeout(() => loadCalls(true), 300);
    });
    if (callsState.data) $('#clist').innerHTML = callsList(); // last page at once, fresh one follows
    loadCalls();
  },
  callers: () => {},
};

// ---------- load ----------
async function load() {
  try {
    state.data = await api('/api/admin/data');
  } catch (e) {
    if (!$('#app').hidden) $('#updated').textContent = `Could not refresh: ${e.message}`;
    return;
  }
  $('#role').textContent = state.data.role === 'admin' ? 'Admin' : 'Demo';
  $('#demoBanner').hidden = state.data.role === 'admin';
  $('#updated').textContent = `Updated ${state.data.now.slice(11)}`;
  $('#foot').textContent = state.data.note;
  const typing = document.activeElement && $('#view').contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
  if ($('#dlg').open || typing) { renderTabs(); return; } // do not pull the page from under someone typing
  if (state.tab === 'calls' && $('#clist')) { renderTabs(); loadCalls(); return; }
  render(Boolean(state.firstLoad));
  state.firstLoad = false;
}

async function start() {
  try { await api('/api/admin/me'); } catch { return; }
  $('#login').hidden = true;
  $('#app').hidden = false;
  state.firstLoad = true;
  await load();
}

// Back/forward and links with #tab switch the tab too.
window.addEventListener('hashchange', () => {
  const t = location.hash.slice(1);
  if (t && t !== state.tab && state.data) { state.tab = t; render(true); }
});
setInterval(() => { if (!$('#app').hidden && document.visibilityState === 'visible') load(); }, 20000);
start();
