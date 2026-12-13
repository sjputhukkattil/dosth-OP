// Dosth OP browser app: the voice call on the left, the family screen on the right.
// Voice: Sarvam (server) when SARVAM_API_KEY is set, otherwise the browser's
// own free speech recognition. Typing always works as a fallback.

const $ = (s) => document.querySelector(s);
const api = async (url, body) => {
  const res = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { data });
  return data;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// English first for readers; the Malayalam that was actually spoken sits underneath.
const twoLang = (ml, en) => (en && en !== ml)
  ? `<div class="main">${esc(en)}</div><div class="sub ml">${esc(ml)}</div>`
  : `<div class="main ml">${esc(ml)}</div>`;

let config = null;
let dash = null;
let tab = 'bookings';
let call = null; // { id, done }
let seen = new Set();
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

// ---------- status ----------
function setStatus(kind, text) {
  $('#status').className = `status ${kind}`;
  $('#statusText').textContent = text;
  $('#micBtn').classList.toggle('live', kind === 'listening');
}

function bubble(who, ml, en) {
  const div = document.createElement('div');
  div.className = `bubble ${who}`;
  div.innerHTML = `<div class="who">${who === 'dosth' ? 'Dosth' : 'Elder'}</div>${twoLang(ml, en)}`;
  $('#transcript').append(div);
  $('#transcript').scrollTop = 1e9;
}

// ---------- speaking ----------
let audioEl = null;
function mlVoice() {
  return speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith('ml'));
}

async function speak(text) {
  setStatus('speaking', 'Dosth is speaking…');
  if (config.voice.sarvam) {
    try {
      const { audio } = await api('/api/voice/tts', { text });
      if (audio) {
        audioEl = new Audio(`data:audio/wav;base64,${audio}`);
        await new Promise((ok) => { audioEl.onended = ok; audioEl.onerror = ok; audioEl.play().catch(ok); });
        return;
      }
    } catch (e) { console.warn('TTS failed', e); }
  }
  const v = 'speechSynthesis' in window ? mlVoice() : null;
  if (v) {
    await new Promise((ok) => {
      const u = new SpeechSynthesisUtterance(text);
      u.voice = v; u.lang = v.lang; u.rate = 0.9;
      u.onend = ok; u.onerror = ok;
      speechSynthesis.speak(u);
    });
    return;
  }
  // No Malayalam voice: the reply stays on screen as text.
  await new Promise((ok) => setTimeout(ok, 600));
}

// ---------- listening ----------
let rec = null;
let listening = false;

function listen() {
  if (!call || call.done || listening) return;
  if (config.voice.sarvam && navigator.mediaDevices?.getUserMedia) return listenSarvam();
  if (SR) return listenBrowser();
  setStatus('', 'No speech recognition in this browser. Use Chrome, set SARVAM_API_KEY, or type below.');
}

function listenBrowser() {
  rec = new SR();
  rec.lang = $('#lang').value;
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  listening = true;
  setStatus('listening', 'Listening… speak now');
  let got = false;
  rec.onresult = (e) => { got = true; const t = e.results[0][0].transcript; listening = false; send(t, 'browser-speech'); };
  rec.onerror = (e) => { listening = false; setStatus('', e.error === 'not-allowed' ? 'Microphone blocked. Allow it, or type below.' : `Didn't catch that (${e.error}). Tap 🎤 to try again.`); };
  rec.onend = () => { if (!got && listening) { listening = false; setStatus('', 'Tap 🎤 and speak.'); } };
  rec.start();
}

// Sarvam: record until ~1.3 s of silence after speech (max 15 s), then send.
async function listenSarvam() {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { return setStatus('', 'Microphone blocked. Allow it, or type below.'); }
  listening = true;
  setStatus('listening', 'Listening… speak now');
  const mr = new MediaRecorder(stream);
  const chunks = [];
  mr.ondataavailable = (e) => chunks.push(e.data);
  const ctx = new AudioContext();
  const an = ctx.createAnalyser();
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Uint8Array(an.fftSize);
  let spoke = false, quietSince = performance.now();
  const started = performance.now();
  const stop = () => { if (mr.state !== 'inactive') mr.stop(); };
  rec = { stop };
  const tick = () => {
    if (mr.state === 'inactive') return;
    an.getByteTimeDomainData(buf);
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
    const now = performance.now();
    if (peak > 14) { spoke = true; quietSince = now; }
    if ((spoke && now - quietSince > 1300) || now - started > 15000 || (!spoke && now - started > 8000)) return stop();
    requestAnimationFrame(tick);
  };
  mr.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    ctx.close();
    listening = false;
    if (!spoke) return setStatus('', 'Didn\'t hear anything. Tap 🎤 and speak.');
    setStatus('thinking', 'Understanding…');
    const blob = new Blob(chunks, { type: mr.mimeType });
    try {
      const res = await fetch(`/api/voice/stt?lang=${$('#lang').value}`, { method: 'POST', headers: { 'content-type': mr.mimeType }, body: blob });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (!data.text) return setStatus('', 'Didn\'t catch that. Tap 🎤 and speak again.');
      send(data.text, 'sarvam');
    } catch (e) { setStatus('', `Speech error: ${e.message}. Type below.`); }
  };
  mr.start();
  requestAnimationFrame(tick);
}

function stopListening() {
  try { rec?.stop(); } catch { /* already stopped */ }
  listening = false;
}

// ---------- the call ----------
async function startCall() {
  $('#callBtn').disabled = true;
  try {
    const r = await api('/api/calls', { callerPhone: $('#callerPhone').value });
    call = { id: r.callId, done: false };
    $('#transcript').innerHTML = '';
    $('#preCall').classList.add('hidden');
    $('#inCall').classList.remove('hidden');
    await dosthSays(r.reply, false);
  } catch (e) { alertInline(e.message); }
  $('#callBtn').disabled = false;
}

async function dosthSays(reply, done) {
  bubble('dosth', reply.ml, reply.en);
  refresh();
  await speak(reply.ml);
  if (done) return endCall('Call ended. See the family screen →');
  setStatus('', 'Your turn. Tap 🎤 and speak.');
  if ($('#handsFree').checked) listen();
}

async function send(text, source) {
  if (!call || call.done || !text.trim()) return;
  bubble('elder', text);
  setStatus('thinking', 'Dosth is thinking…');
  try {
    const r = await api(`/api/calls/${call.id}/say`, { text, source });
    if (r.done) call.done = true;
    await dosthSays(r.reply, r.done);
  } catch (e) { setStatus('', e.message); }
}

function endCall(msg) {
  stopListening();
  if (audioEl) audioEl.pause();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  if (call && !call.done) api(`/api/calls/${call.id}/hangup`, {}).catch(() => {});
  call = null;
  setStatus('', msg);
  setTimeout(() => {
    if (call) return;
    $('#inCall').classList.add('hidden');
    $('#preCall').classList.remove('hidden');
  }, 2500);
  refresh();
}

function alertInline(msg) { $('.hint').textContent = msg; }

// ---------- family screen ----------
let lastJson = '';
async function refresh() {
  const next = await api('/api/dashboard');
  // Only redraw when something changed, so open transcripts and scroll stay put.
  const json = JSON.stringify(next);
  if (json === lastJson) return;
  lastJson = json;
  dash = next;
  const s = dash.stats;
  $('#stats').innerHTML = [
    [s.bookings, 'OP tokens'], [s.upcoming, 'upcoming'], [s.smsSent, 'SMS sent'],
    [s.remindersDue, 'reminders due'], [s.calls, 'calls'],
  ].map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join('');
  render();
  showPhoneLive();
}

// A real phone call on the Dosth line takes over the centre panel while it is on.
let phoneLiveId = null;
function showPhoneLive() {
  const live = dash.calls.find((c) => c.live && String(c.channel).includes('phone'));
  const show = Boolean(live) && !call;
  $('#phoneLive').classList.toggle('hidden', !show);
  if (!call) $('#preCall').classList.toggle('hidden', show);
  const h2 = document.querySelector('.call .block-head h2');
  const kicker = document.querySelector('.call .block-head .kicker');
  h2.textContent = show ? 'Live call' : 'Try the call';
  kicker.textContent = show ? 'on the phone line' : 'in your browser';
  if (!show) { phoneLiveId = null; return; }
  const who = live.name ? `${live.name} · ` : '';
  const num = live.callerPhone ? `…${String(live.callerPhone).slice(-4)}` : '';
  $('#phoneLiveText').textContent = `Live on the Dosth phone line · ${who}${num}`;
  const box = $('#phoneTranscript');
  if (phoneLiveId !== live.id) { box.innerHTML = ''; phoneLiveId = live.id; }
  const have = box.children.length;
  live.lines.slice(have).forEach((l) => {
    const div = document.createElement('div');
    div.className = `bubble ${l.who}`;
    div.innerHTML = `<div class="who">${l.who === 'dosth' ? 'Dosth' : 'Caller'} · ${esc(l.at)}</div>${twoLang(l.ml, l.en)}`;
    box.append(div);
  });
  box.scrollTop = 1e9;
}

const fmtDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = (t) => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`; };
let loadedOnce = false;
const isNew = (id) => { const n = !seen.has(id); seen.add(id); return n && loadedOnce ? ' new' : ''; };

function render() {
  const p = $('#panel');
  if (tab === 'bookings') {
    p.innerHTML = dash.bookings.length ? dash.bookings.map((b) => `
      <div class="row${isNew(b.id)}">
        <div class="token"><small>TOKEN</small>${b.token}</div>
        <div>
          <div class="title">${esc(b.name)}, ${b.age} <span class="muted">· ${esc(b.phone)}</span></div>
          <div class="meta">${esc(b.deptName)} OP · ${esc(b.hospital)}${b.problem ? ` · ${esc(b.problem)}` : ''}</div>
          <div class="meta">${b.family ? `Family told: ${esc(b.family.relation)} (${esc(b.family.phone)})` : 'No family contact'}</div>
        </div>
        <div style="text-align:right"><div class="title">${fmtDate(b.date)}</div><div class="meta">${fmtTime(b.time)}</div></div>
      </div>`).join('') : '<div class="empty">No bookings yet. Call Dosth to book one.</div>';
  }
  if (tab === 'reminders') {
    const today = dash.today;
    p.innerHTML = dash.reminders.length ? dash.reminders.map((r) => {
      const due = r.due.slice(0, 10);
      const label = r.status === 'called' ? '<span class="tag">Called ✓</span>' : due <= today ? '<span class="tag warn">Due today</span>' : `<span class="tag warn">Due ${fmtDate(due)}, 6 pm</span>`;
      return `<div class="row${isNew(r.id)}">
        <div class="token"><small>CALL</small>📞</div>
        <div>
          <div class="title">${esc(r.name)} <span class="muted">· ${esc(r.phone)}</span> ${label}</div>
          <div class="meta">${esc(r.en)}</div>
          <div class="meta sub ml">${esc(r.ml)}</div>
        </div>
        <div><button class="btn small" data-remind="${r.id}">▶ Play call</button></div>
      </div>`;
    }).join('') : '<div class="empty">No reminder calls scheduled.</div>';
  }
  if (tab === 'sms') {
    p.innerHTML = dash.sms.length ? dash.sms.map((m) => `
      <div class="sms${isNew(m.id)}">
        <div class="meta">To ${esc(m.to)} (${esc(m.toWho)}) · ${esc(m.at)}</div>
        <div class="main">${esc(m.en)}</div>
        <div class="sub ml">${esc(m.ml)}</div>
      </div>`).join('') : '<div class="empty">No SMS yet.</div>';
  }
  if (tab === 'calls') {
    p.innerHTML = dash.calls.length ? dash.calls.map((c) => `
      <details class="call${isNew(c.id)}">
        <summary>
          <span><b>${esc(c.name || 'Unknown caller')}</b> <span class="muted">· ${esc(c.callerPhone || 'no number')} · ${c.kind === 'reminder' ? 'reminder call (outgoing)' : 'booking call'}</span></span>
          <span class="muted">${esc(c.startedAt)} · <span class="tag${c.outcome === 'booked' || c.outcome === 'reminded' ? '' : c.outcome === 'emergency' ? ' red' : ' warn'}">${esc(c.outcome)}</span></span>
        </summary>
        <div class="transcript">${c.lines.map((l) => `<div class="bubble ${l.who}"><div class="who">${l.who === 'dosth' ? 'Dosth' : 'Elder'} · ${esc(l.at)}</div>${twoLang(l.ml, l.en)}</div>`).join('')}</div>
      </details>`).join('') : '<div class="empty">No calls yet.</div>';
  }
  loadedOnce = true;
}

async function playReminder(id, btn) {
  btn.disabled = true;
  try {
    const { script } = await api(`/api/reminders/${id}/call`, {});
    btn.textContent = '🔊 Calling…';
    const keepStatus = $('#statusText').textContent;
    await speak(script.ml);
    $('#statusText').textContent = keepStatus;
  } catch (e) { btn.textContent = e.message; }
  refresh();
}

// ---------- wiring ----------
$('#callBtn').onclick = startCall;
$('#hangBtn').onclick = () => endCall('You hung up.');
$('#micBtn').onclick = () => (listening ? stopListening() : listen());
$('#typeForm').onsubmit = (e) => { e.preventDefault(); const t = $('#typeInput').value; $('#typeInput').value = ''; stopListening(); send(t, 'typed'); };
document.querySelectorAll('.tab').forEach((b) => (b.onclick = () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
  tab = b.dataset.tab;
  if (dash) render();
}));
$('#panel').onclick = (e) => { const b = e.target.closest('[data-remind]'); if (b) playReminder(b.dataset.remind, b); };
$('#resetBtn').onclick = async () => { await api('/api/demo/reset', {}); seen = new Set(); loadedOnce = false; refresh(); };
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => {};

(async () => {
  config = await api('/api/config');
  const pill = $('#voicePill');
  if (config.voice.sarvam) { pill.textContent = 'Sarvam Malayalam voice on'; pill.classList.add('on'); }
  else pill.textContent = `Voice key not set · browser speech${SR ? '' : ' (use Chrome)'}`;
  pill.title = config.voice.note;
  await refresh();
  // Bookings made on the phone line show up by themselves, every 2 seconds.
  setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 2000);
})();
