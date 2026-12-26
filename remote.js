// PROJECT ECHO — owner's phone control panel. Every button sends a real command and shows the display's real answer.
import { Link, call, HttpError } from './remote-client.js';

const $ = s => document.querySelector(s);
const LS = { get: k => { try { return localStorage.getItem('echo.rc.' + k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem('echo.rc.' + k) : localStorage.setItem('echo.rc.' + k, v); } catch { } } };
let base = LS.get('base') || '', token = LS.get('token') || '', link = null, relayStatus = 'connecting', displayOnline = false, st = null, busy = false;

const setPill = (el, text, cls) => { el.textContent = text; el.className = 'pill ' + (cls || ''); };
function logLine(ok, text) { const l = $('#log'); if (l.classList.contains('muted')) { l.className = 'small'; l.textContent = ''; } const d = document.createElement('div'); d.className = ok ? 'ok' : 'er'; d.textContent = `${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}  ${ok ? '✔' : '✘'} ${text}`; l.prepend(d); while (l.children.length > 10) l.lastChild.remove(); }

async function sameOriginIsEcho() { try { const r = await fetch('/api/config', { cache: 'no-store' }); const j = await r.json(); return !!(j && j.remote); } catch { return false; } }

async function init() {
  if (!base) { if (await sameOriginIsEcho()) base = location.origin; }
  if (token && base) return showControl();
  showPair();
}

/* ---------- pairing ---------- */
function showPair() {
  $('#ctlView').classList.add('hidden'); $('#pairView').classList.remove('hidden');
  $('#serverRow').classList.toggle('hidden', base === location.origin); $('#server').value = base && base !== location.origin ? base : '';
  $('#devName').value = LS.get('name') || guessName();
  const m = location.hash.match(/code=(\d{6})/); if (m) $('#code').value = m[1];
  const sv = location.hash.match(/server=([^&]+)/); if (sv && base !== location.origin) { try { const u = decodeURIComponent(sv[1]); if (/^https:\/\//.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)/.test(u)) $('#server').value = u; } catch { } }
  if (m || sv) history.replaceState(null, '', location.pathname);
}
function guessName() { const ua = navigator.userAgent; return /Android/.test(ua) ? 'Android phone' : /iPhone|iPad/.test(ua) ? 'iPhone' : 'My phone'; }
$('#pairBtn').onclick = async () => {
  const msg = $('#pairMsg'); msg.className = 'small muted'; msg.textContent = 'Pairing…';
  const server = base === location.origin ? base : $('#server').value.trim().replace(/\/$/, '');
  if (!/^https?:\/\//.test(server)) { msg.className = 'small er'; msg.textContent = 'Enter the ECHO server address.'; return; }
  if (!/^https:/.test(server) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(server)) { msg.className = 'small er'; msg.textContent = 'The server address must start with https:// so the connection is encrypted.'; return; }
  const code = $('#code').value.replace(/\D/g, ''); if (code.length !== 6) { msg.className = 'small er'; msg.textContent = 'The code has 6 digits.'; return; }
  try {
    const r = await call(server, '/api/remote/pair/claim', { body: { code, name: $('#devName').value.trim() || guessName() } });
    base = server; token = r.token; LS.set('base', base); LS.set('token', token); LS.set('name', r.name); $('#code').value = ''; msg.textContent = ''; showControl();
  } catch (e) { msg.className = 'small er'; msg.textContent = e.message; }
};

/* ---------- control ---------- */
function showControl() {
  $('#pairView').classList.add('hidden'); $('#ctlView').classList.remove('hidden'); startLink();
}
function startLink() {
  link && link.stop(); st = null; displayOnline = false;
  link = new Link({
    base, headers: { 'X-Token': token },
    onStatus: (s, info) => {
      relayStatus = s; if (s === 'unauthorised') { LS.set('token', null); token = ''; showPair(); $('#pairMsg').className = 'small er'; $('#pairMsg').textContent = 'This phone is no longer paired (it was removed, or the server was reset). Pair it again.'; return; } render();
    },
    onEvent: (ev, d) => {
      if (ev === 'hello') { displayOnline = !!d.displayOnline; st = d.state || null; }
      if (ev === 'presence') displayOnline = !!d.displayOnline; if (ev === 'state') st = d; render();
    }
  }); link.start(); render();
}
function render() {
  const r = relayStatus; setPill($('#pRelay'), r === 'connected' ? 'Relay connected' : r === 'reconnecting' ? 'Reconnecting…' : 'Connecting…', r === 'connected' ? 'ok' : 'warn');
  const online = r === 'connected' && displayOnline; setPill($('#pDisp'), r !== 'connected' ? 'Display unknown' : displayOnline ? 'Display online' : 'Display offline', r !== 'connected' ? 'warn' : displayOnline ? 'ok' : 'bad');
  const s = online ? st : null; setPill($('#pPower'), s ? (s.power ? 'ECHO running' : 'ECHO stopped') : '—', s ? (s.power ? 'ok' : 'warn') : ''); setPill($('#pMode'), s ? (s.mode === 'ai' ? 'AI presence' : 'Live presence') : '—', s ? '' : '');
  setPill($('#pState'), s ? ({ idle: 'Idle', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' }[s.convState] || (s.speaking ? 'Speaking' : 'Idle')) : '—', s && s.speaking ? 'ok' : '');
  $('#banner').textContent = r !== 'connected' ? 'Connection to the relay is interrupted. Commands are unavailable until it is back; this page reconnects by itself.' : !displayOnline ? 'The display is not connected right now. Open ECHO on it and make sure remote control is switched on.' : (s && s.caption ? 'Last said: “' + s.caption + '”' : '');
  const can = online; ['bStart', 'bStop', 'bSpeak', 'bInstr', 'bAI', 'bLive', 'bPresent', 'bPrev', 'bPause', 'bNext', 'bResume', 'bPStop'].forEach(id => { $('#' + id).disabled = !can || busy; });
  $('#bInterrupt').disabled = r !== 'connected';
  $('#bAI').classList.toggle('sel', !!s && s.mode === 'ai'); $('#bLive').classList.toggle('sel', !!s && s.mode === 'live');
  const sel = $('#docSel'), docs = (s && s.docs) || [], key = docs.map(d => d.id + d.name).join('|'); if (sel.dataset.key !== key) { const cur = sel.value; sel.innerHTML = docs.length ? docs.map(d => `<option value="${d.id}"></option>`).join('') : '<option value="">No documents on the display</option>'; docs.forEach((d, i) => { sel.options[i].textContent = `${d.name} (${d.n} sections)`; }); sel.dataset.key = key; if (docs.some(d => d.id === cur)) sel.value = cur; }
  $('#bPresent').disabled = !can || busy || !docs.length;
  const p = s && s.presentation; $('#now').textContent = p ? `${p.name} — ${p.title || 'section ' + (p.i + 1)} (${Math.min(p.i + 1, p.n)}/${p.n})${p.paused ? ' — paused' : ''}` : 'No presentation running.';
  ['bPrev', 'bNext', 'bPause', 'bResume', 'bPStop'].forEach(id => { if (!p) $('#' + id).disabled = true; });
  if (p) { $('#bPause').disabled = !can || busy || p.paused; $('#bResume').disabled = !can || busy || !p.paused; }
}
async function send(body, label, btn) {
  if (btn) { busy = true; render(); }
  try { const r = await call(base, '/api/remote/cmd', { headers: { 'X-Token': token }, body, timeoutMs: 12000 }); logLine(!!r.ok, r.ok ? label : `${label} — ${r.error}`); return r.ok; }
  catch (e) { logLine(false, `${label} — ${e.message}`); if (e.status === 401) { link && link.stop(); LS.set('token', null); token = ''; showPair(); } return false; }
  finally { busy = false; render(); }
}
$('#bInterrupt').onclick = () => send({ type: 'interrupt' }, 'Interrupted speech');
$('#bStart').onclick = () => send({ type: 'start' }, 'Started ECHO', 1); $('#bStop').onclick = () => send({ type: 'stop' }, 'Stopped ECHO', 1);
$('#bSpeak').onclick = async () => { const t = $('#speakTxt').value.trim(); if (!t) return; if (await send({ type: 'speak', text: t }, 'Speaking', 1)) $('#speakTxt').value = ''; };
$('#bInstr').onclick = async () => { const t = $('#instrTxt').value.trim(); if (!t) return; if (await send({ type: 'instruct', text: t }, 'Sent to AI', 1)) $('#instrTxt').value = ''; };
$('#bAI').onclick = () => send({ type: 'mode', mode: 'ai' }, 'Switched to AI presence', 1); $('#bLive').onclick = () => send({ type: 'mode', mode: 'live' }, 'Switched to live presence', 1);
$('#bPresent').onclick = () => { const id = $('#docSel').value; if (id) send({ type: 'present', docId: id }, 'Started presentation', 1); };
[['bPrev', 'prev', 'Previous slide'], ['bNext', 'next', 'Next slide'], ['bPause', 'pause', 'Paused'], ['bResume', 'resume', 'Resumed'], ['bPStop', 'stop', 'Presentation ended']].forEach(([id, a, l]) => { $('#' + id).onclick = () => send({ type: 'pres', action: a }, l, 1); });
$('#bUnpair').onclick = async () => { if (!confirm('Unpair this phone? You will need a new code from the display to control ECHO again.')) return; try { await call(base, '/api/remote/unpair', { headers: { 'X-Token': token }, body: {} }); } catch { } link && link.stop(); LS.set('token', null); token = ''; showPair(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden && link && link.status !== 'stopped') link.ac && link.ac.abort(); }); // phones freeze background connections: reconnect at once on return
init();
