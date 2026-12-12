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
const hospName = (id) => state.data.hospitals.find((h) => h.id === id)?.name || id;
const deptName = (id) => state.data.departmentNames[id]?.en || id;
const tel = (p) => (p && /^\d{10}$/.test(p) ? `<a href="tel:+91${esc(p)}">${esc(p)}</a>` : esc(p || '-'));
const statusPill = (s) => {
  const cls = { booked: 'ok', cancelled: 'grey', open: 'bad', done: 'ok', answered: 'ok', pending: 'warn', planned: 'warn', dialing: 'warn', missed: 'bad', failed: 'bad', 'AI error': 'bad', 'AI silent': 'bad', 'not booked': 'warn', ended: 'grey' }[s] || 'grey';
  return `<span class="pill ${cls}">${esc(s)}</span>`;
};
const table = (head, rows, empty = 'Nothing yet.') => rows.length
  ? `<div class="tablewrap"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : `<div class="card empty">${empty}</div>`;

function openDialog(html) {
  $('#dlgBody').innerHTML = html;
  $('#dlg').showModal();
  $('#dlgBody').querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => $('#dlg').close()));
}
const dlgHead = (title, sub = '') => `<div class="dlg-head"><div><h3>${title}</h3>${sub ? `<div class="muted small">${sub}</div>` : ''}</div><button class="ghost small" data-close>Close</button></div>`;

function transcriptHtml(lines) {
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
  ['calls', 'All Dosth calls', true],
  ['callers', 'Callers', true],
];

function renderTabs() {
  const open = state.data.stats.openFollowups;
  $('#tabs').innerHTML = TABS.filter(([, , adminOnly]) => !adminOnly || isAdmin()).map(([id, label]) =>
    `<button role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${label}${id === 'followups' && open ? ` <span class="badge bad">${open}</span>` : ''}</button>`).join('');
  $('#tabs').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    location.hash = state.tab;
    render();
  }));
}

function render() {
  if (!TABS.some(([id, , a]) => id === state.tab && (!a || isAdmin()))) state.tab = 'overview';
  renderTabs();
  const views = { overview, followups, bookings, hospitals, holidays, opcalls, reminders, calls, callers };
  $('#view').innerHTML = views[state.tab]();
  bind[state.tab]?.();
}

// ---------- views ----------
function overview() {
  const s = state.data.stats;
  const stat = (n, l, alert) => `<div class="card stat${alert ? ' alert' : ''}"><div class="n">${n ?? '-'}</div><div class="l">${l}</div></div>`;
  const t = state.data.today;
  const upcoming = state.data.bookings.filter((b) => b.status === 'booked' && b.date >= t).sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`)).slice(0, 8);
  const open = state.data.followups.filter((f) => f.status === 'open').slice(0, 5);
  return `
    <div class="grid stats">
      ${stat(s.openFollowups, 'Need a human', s.openFollowups > 0)}
      ${stat(s.upcoming, 'Upcoming OP visits')}
      ${stat(s.bookings, 'Bookings in total')}
      ${stat(s.opCalls, 'OP booking calls')}
      ${stat(state.data.hospitals.length, 'Hospitals')}
      ${isAdmin() ? stat(s.dosthCalls, 'Dosth calls (all)') : ''}
      ${isAdmin() ? stat(s.callers, 'Callers') : ''}
    </div>
    <div class="grid two" style="margin-top:1rem">
      <div><h2>Needs a human</h2>${open.length ? open.map(fuCard).join('<div style="height:.5rem"></div>') : '<div class="card empty">Nothing waiting. 🎉</div>'}</div>
      <div><h2>Next OP visits</h2>${table(['When', 'Patient', 'Hospital · OP', 'Token'], upcoming.map((b) => `
        <tr class="click" data-booking="${esc(b.id)}"><td class="nowrap">${fmtDate(b.date)}<span class="ml">${fmtTime(b.time)}</span></td>
        <td>${esc(b.name)} <span class="ml">${esc(b.age)} yrs</span></td><td>${esc(b.hospital)}<span class="ml">${esc(deptName(b.dept))}${b.doctor ? ' · ' + esc(b.doctor) : ''}</span></td><td><b>${esc(b.token)}</b></td></tr>`), 'No upcoming visits.')}</div>
    </div>`;
}

function fuCard(f) {
  const call = f.ref ? state.data.opCalls.find((c) => c.id === f.ref) : null;
  return `<div class="card fu t-${esc(f.type)} ${f.status === 'done' ? 'done' : ''}">
    <div>
      <div><span class="pill ${f.type === 'emergency' || f.type === 'ai_error' ? 'bad' : 'warn'}">${esc(f.label)}</span>
        <b style="margin-left:.4rem">${esc(f.name || 'Unknown caller')}</b> · ${tel(f.phone)}</div>
      <div style="margin-top:.35rem">${esc(f.reason)}</div>
      <div class="muted small" style="margin-top:.3rem">${esc(f.at)}${f.status === 'done' ? ` · done ${esc(f.doneAt)} by ${esc(f.doneBy)}${f.note ? ` · “${esc(f.note)}”` : ''}` : ''}</div>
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
    <div class="grid">${list.length ? list.map(fuCard).join('') : '<div class="card empty">Nothing here.</div>'}</div>`;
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
      <tr class="click" data-booking="${esc(b.id)}"><td class="nowrap">${fmtDate(b.date)}<span class="ml">${fmtTime(b.time)}</span></td><td><b>${esc(b.token)}</b></td>
      <td>${esc(b.name)}<span class="ml">${esc(b.age)} yrs</span></td><td>${esc(b.hospital)}<span class="ml">${esc(deptName(b.dept))}${b.doctor ? ' · ' + esc(b.doctor) : ''}</span></td>
      <td class="nowrap">${tel(b.phone)}</td><td>${b.family ? `${esc(b.family.relation)}<span class="ml">${esc(b.family.phone)}</span>` : '-'}</td>
      <td>${esc(b.bookedBy || (b.source || 'Dosth AI'))}<span class="ml">${esc(b.createdAt)}</span></td><td>${statusPill(b.status)}</td></tr>`), 'No bookings yet.')}`;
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
    ${table(['Started', 'Caller', 'Lines', 'Outcome'], list.map((c) => `<tr class="click" data-call="${esc(c.id)}">
      <td class="nowrap">${esc(c.startedAt)}${c.live ? ' <span class="pill bad">LIVE</span>' : ''}</td><td>${esc(c.name || '-')}<span class="ml">${esc(c.callerPhone || '')}</span></td>
      <td>${c.lines.length}</td><td>${statusPill(c.outcome)}${c.error ? `<span class="ml">${esc(c.error)}</span>` : ''}</td></tr>`), 'No phone booking calls yet.')}`;
}

function reminders() {
  return `<h2>OP reminder calls <span class="muted small">(the evening before, 6 pm)</span></h2>
    ${table(['Due', 'Patient', 'Booking', 'Call status'], state.data.reminders.map((r) => {
      const b = state.data.bookings.find((x) => x.id === r.bookingId);
      return `<tr class="click" data-booking="${esc(r.bookingId)}"><td class="nowrap">${esc(r.due)}</td><td>${esc(r.name)}<span class="ml">${esc(r.phone)}</span></td>
        <td>${b ? `${esc(b.hospital)}<span class="ml">token ${esc(b.token)}, ${fmtDate(b.date)} ${fmtTime(b.time)}</span>` : '-'}</td>
        <td>${statusPill(r.status === 'cancelled' ? 'cancelled' : r.dialStatus)}${r.dialNote ? `<span class="ml">${esc(r.dialNote)}</span>` : ''}</td></tr>`;
    }), 'No reminder calls yet.')}
    <h2>SMS <span class="muted small">(recorded; no SMS gateway is connected yet, so these are not delivered)</span></h2>
    ${table(['When', 'To', 'Message'], state.data.sms.map((s) => `<tr><td class="nowrap">${esc(s.at)}</td><td>${esc(s.toWho)}<span class="ml">${esc(s.to)}</span></td><td>${esc(s.ml)}<span class="ml">${esc(s.en)}</span></td></tr>`), 'No SMS yet.')}`;
}

function calls() {
  const d = state.data.dosth;
  if (!d || d.error) return `<div class="card empty">Dosth call data is not available: ${esc(d?.error || 'not connected')}</div>`;
  const f = state.filters;
  const q = (f.cq || '').toLowerCase();
  const names = new Map(d.callers.map((c) => [c.phone, c.name]));
  const list = d.calls.filter((c) => !c.error && (!f.cdir || c.direction === f.cdir || (f.cdir === 'out' && c.direction !== 'in')) && (!f.cop || c.op_booking)
    && (!q || `${c.phone} ${names.get(c.phone) || ''}`.toLowerCase().includes(q)));
  return `<div class="toolbar"><h2 style="margin:0;flex:1">All Dosth calls <span class="muted small">(${list.length} of the last ${d.calls.length})</span></h2>
      <input id="cq" placeholder="Search phone or name" value="${esc(f.cq || '')}">
      <select id="cdir"><option value="">In and out</option><option value="in" ${f.cdir === 'in' ? 'selected' : ''}>Incoming</option><option value="out" ${f.cdir === 'out' ? 'selected' : ''}>Outgoing (callbacks, reminders)</option></select>
      <label style="display:flex;align-items:center;gap:.3rem;color:var(--ink)"><input type="checkbox" id="cop" style="width:auto" ${f.cop ? 'checked' : ''}> OP booking only</label></div>
    ${table(['Started', 'Caller', 'Direction', 'Length', 'Turns', 'Wait', 'Cost', 'Tools'], list.map((c, i) => `<tr class="click" data-dcall="${esc(c.file)}">
      <td class="nowrap">${esc(c.started)}</td><td>${esc(names.get(c.phone) || '-')}<span class="ml">${tel(c.phone)}</span></td><td>${esc(c.direction)}</td>
      <td>${c.secs != null ? `${c.secs}s` : '-'}</td><td>${esc(c.turns)}</td><td>${c.median_wait_s != null ? c.median_wait_s + 's' : '-'}</td>
      <td class="nowrap">${c.cost_rs != null ? 'Rs ' + c.cost_rs.toFixed(2) : '-'}</td><td>${c.op_booking ? '<span class="pill">OP</span> ' : ''}<span class="small muted">${esc(c.tools.filter((t) => !t.startsWith('OP ')).join(', '))}</span></td></tr>`))}`;
}

function callers() {
  const d = state.data.dosth;
  if (!d || d.error) return `<div class="card empty">Dosth caller data is not available: ${esc(d?.error || 'not connected')}</div>`;
  return `<h2>Callers <span class="muted small">(${d.callers.length})</span></h2>
    ${table(['Name', 'Phone', 'Calls', 'First call', 'Last call', 'What Dosth remembers'], d.callers.map((c) => `<tr>
      <td>${esc(c.name || '-')}</td><td class="nowrap">${tel(c.phone)}</td><td>${esc(c.calls)}</td><td class="nowrap">${esc(c.first_call)}</td><td class="nowrap">${esc(c.last_call)}</td>
      <td class="small">${esc(c.notes || '')}</td></tr>`))}`;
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
function bindCommon() {
  const v = $('#view');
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
    $('#bq').addEventListener('input', (e) => { state.filters.q = e.target.value; render(); $('#bq').focus(); $('#bq').setSelectionRange(99, 99); });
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
    $('#cq').addEventListener('input', (e) => { state.filters.cq = e.target.value; render(); $('#cq').focus(); $('#cq').setSelectionRange(99, 99); });
    $('#cdir').addEventListener('change', (e) => { state.filters.cdir = e.target.value; render(); });
    $('#cop').addEventListener('change', (e) => { state.filters.cop = e.target.checked; render(); });
    $('#view').querySelectorAll('[data-dcall]').forEach((el) => el.addEventListener('click', () => {
      const c = state.data.dosth.calls.find((x) => x.file === el.dataset.dcall);
      if (c) openDialog(`${dlgHead(`Call · ${esc(c.phone || '')}`, `${esc(c.started)} · ${esc(c.direction)} · ${c.secs ?? '?'}s · ${c.turns} turns${c.cost_rs != null ? ` · Rs ${c.cost_rs.toFixed(2)}` : ''}`)}${transcriptHtml(c.lines)}`);
    }));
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
  if (!$('#dlg').open) render();
}

async function start() {
  try { await api('/api/admin/me'); } catch { return; }
  $('#login').hidden = true;
  $('#app').hidden = false;
  await load();
}

setInterval(() => { if (!$('#app').hidden && document.visibilityState === 'visible') load(); }, 20000);
start();
