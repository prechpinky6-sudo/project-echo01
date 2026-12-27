#!/usr/bin/env node
// PROJECT ECHO backend — zero dependencies, Node 18+.
// Keeps every API key on the server. The browser only ever talks to /api/* here.
//   node server.js        (reads settings from environment variables or a .env file next to this file)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRelay } from './remote-relay.js';
import { createLive } from './live-server.js';
import { createAlerts } from './alerts-server.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
try { // minimal .env loader (never served to the browser)
  for (const line of fs.readFileSync(path.join(DIR, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { }
const E = process.env;
const CFG = {
  port: +E.PORT || 8787, host: E.HOST || '127.0.0.1',
  llmBase: (E.LLM_BASE_URL || 'http://localhost:11434/v1').replace(/\/$/, ''), llmKey: E.LLM_API_KEY || '', llmModel: E.LLM_MODEL || 'llama3.2',
  ttsBase: (E.TTS_BASE_URL || '').replace(/\/$/, ''), ttsKey: E.TTS_API_KEY || '', ttsModel: E.TTS_MODEL || 'tts-1', ttsVoice: E.TTS_VOICE || 'alloy',
  sttBase: (E.STT_BASE_URL || '').replace(/\/$/, ''), sttKey: E.STT_API_KEY || '', sttModel: E.STT_MODEL || 'whisper-1',
  searchKey: E.SEARCH_API_KEY || '', elKey: E.ELEVEN_API_KEY || '', elBase: (E.ELEVEN_BASE || 'https://api.elevenlabs.io/v1').replace(/\/$/, ''), elModel: E.ELEVEN_MODEL || 'eleven_multilingual_v2', elVoice: E.ELEVEN_VOICE_ID || '', elVoiceF: E.ELEVEN_VOICE_ID_F || '', elVoiceM: E.ELEVEN_VOICE_ID_M || '', elGender: E.ELEVEN_VOICE_GENDER || '',
  guest: E.GUEST_MODE === '1', dayChat: +E.DAILY_CHAT_LIMIT || 40, dayTts: +E.DAILY_TTS_CHARS || 3000, allChat: +E.GLOBAL_DAILY_CHAT || 1500, allTts: +E.GLOBAL_DAILY_TTS_CHARS || 30000, token: E.ECHO_ACCESS_TOKEN || '', origin: E.ALLOWED_ORIGIN || '', rate: +E.RATE_LIMIT_PER_MIN || 40
};
const alerts = createAlerts({ password: E.OWNER_PASSWORD, seed: E.ECHO_ACCESS_TOKEN, dataDir: E.REMOTE_DATA_DIR || path.join(DIR, 'data'), trustProxy: E.TRUST_PROXY === '1' });
const live = createLive({ authed: alerts.authed, ice: E.ICE_SERVERS });
const relay = createRelay({ onEvent: alerts.notify, graceMs: E.ALERT_GRACE_MS ? +E.ALERT_GRACE_MS : undefined, dataDir: E.REMOTE_DATA_DIR || path.join(DIR, 'data'), trustProxy: E.TRUST_PROXY === '1', authorisedRegister: req => authorised(req) });
const REQUIRE_HTTPS = E.REQUIRE_HTTPS === '1';
const hasEL = !!(CFG.elKey && (CFG.elVoice || CFG.elVoiceF || CFG.elVoiceM)); const hasTTS = hasEL || !!CFG.ttsBase, hasSTT = !!CFG.sttBase, hasSearch = !!CFG.searchKey;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.json': 'application/json', '.glb': 'model/gltf-binary', '.jpg': 'image/jpeg', '.txt': 'text/plain; charset=utf-8' };
const PUBLIC = new Set(['index.html', 'app.js', 'remote-client.js', 'remote-display.js', 'remote.html', 'remote.js', 'conversation.js', 'styles.css', 'sw.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'alerts.html', 'alerts.webmanifest', 'live.html', 'live-display.js', 'studio.js', 'multi-speech.js', 'voiceclone.js', 'customizer.js', 'customizer.css', 'charstudio.js', 'charstudio.css', 'rb-avatar.js', 'tpl-thumbs.jpg', 'anim-f.glb', 'anim-m.glb', 'ROCKETBOX-LICENSE.txt', 'tpl-f01.glb', 'tpl-f03.glb', 'tpl-f09.glb', 'tpl-f14.glb', 'tpl-m04.glb', 'tpl-m08.glb', 'tpl-m12.glb', 'tpl-m14.glb',  'echo-character.glb', 'models/echo-character.glb']);

const hits = new Map();
function limited(ip) { const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < 60000); a.push(now); hits.set(ip, a); return a.length > CFG.rate; }
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 60000)) hits.delete(k); }, 60000).unref();

const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
function readBody(req, max) {
  return new Promise((ok, bad) => { const c = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { bad(Object.assign(new Error('Request too large'), { code: 413 })); req.destroy(); } else c.push(d); }); req.on('end', () => ok(Buffer.concat(c))); req.on('error', bad); });
}
const day = () => new Date().toISOString().slice(0, 10), used = { d: day(), ip: new Map(), chat: 0, tts: 0 };
function clientIp(req) { if (E.TRUST_PROXY === '1') { const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (f) return f; } return req.socket.remoteAddress || '?'; }
function ownerToken(req) { if (!CFG.token) return false; const got = String(req.headers['x-echo-token'] || ''); const a = crypto.createHash('sha256').update(got).digest(), b = crypto.createHash('sha256').update(CFG.token).digest(); return crypto.timingSafeEqual(a, b); }
function spend(req, kind, amount) { // guests get a small daily allowance per person plus a global cap, so shared keys cannot be drained
  if (used.d !== day()) { used.d = day(); used.ip.clear(); used.chat = 0; used.tts = 0; }
  const ip = clientIp(req), u = used.ip.get(ip) || { chat: 0, tts: 0 }, lim = kind === 'chat' ? CFG.dayChat : CFG.dayTts, glim = kind === 'chat' ? CFG.allChat : CFG.allTts;
  if (u[kind] + amount > lim) return 'You have used your free allowance for today. It resets tomorrow.'; if (used[kind] + amount > glim) return 'ECHO has reached its daily limit for everyone. Please try again tomorrow.';
  u[kind] += amount; used[kind] += amount; used.ip.set(ip, u); return '';
}
function authorised(req) {
  if (!CFG.token) return true; const got = String(req.headers['x-echo-token'] || '');
  const a = crypto.createHash('sha256').update(got).digest(), b = crypto.createHash('sha256').update(CFG.token).digest(); return crypto.timingSafeEqual(a, b);
}
const upstreamHeaders = key => ({ 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) });
const short = s => String(s || '').slice(0, 300);

async function webSearch(query) {
  const r = await fetch('https://api.tavily.com/search', { method: 'POST', headers: upstreamHeaders(CFG.searchKey), body: JSON.stringify({ query, max_results: 5, search_depth: 'basic' }), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('search HTTP ' + r.status); const j = await r.json();
  return (j.results || []).slice(0, 5).map(x => ({ title: short(x.title), url: x.url, content: String(x.content || '').slice(0, 700) }));
}

async function handleChat(req, res) {
  let body; try { body = JSON.parse((await readBody(req, 400000)).toString('utf8')); } catch (e) { return send(res, e.code || 400, { error: 'Bad request body' }); }
  let msgs = Array.isArray(body.messages) ? body.messages.filter(m => m && ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string').slice(-60) : [];
  if (!msgs.length || msgs.reduce((a, m) => a + m.content.length, 0) > 150000) return send(res, 400, { error: 'Invalid or oversized messages' });
  if (req.guest) { const why = spend(req, 'chat', 1); if (why) return send(res, 429, { error: why }); }
  const stream = body.stream !== false; if (!stream) body.research = false;
  let sources = [];
  if (body.research && hasSearch) {
    const q = [...msgs].reverse().find(m => m.role === 'user'); if (q) { try { sources = await webSearch(q.content.slice(0, 300)); } catch (e) { sources = []; } }
    if (sources.length) { const ctx = 'WEB SEARCH RESULTS (fetched just now). Use them for current facts, name the source out loud briefly, and say so if they do not answer the question:\n' + sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.content}`).join('\n\n'); msgs = [...msgs.slice(0, -1), { role: 'system', content: ctx }, msgs[msgs.length - 1]]; }
  }
  const ac = new AbortController(); res.on('close', () => ac.abort());
  let up; try {
    up = await fetch(CFG.llmBase + '/chat/completions', { method: 'POST', headers: upstreamHeaders(CFG.llmKey), signal: ac.signal, body: JSON.stringify({ model: CFG.llmModel, messages: msgs, stream, temperature: .5, max_tokens: Math.min(+body.maxTokens || 500, 1500) }) });
  } catch (e) { if (ac.signal.aborted) return; return send(res, 502, { error: 'Cannot reach the language model: ' + e.message }); }
  if (!up.ok) { const t = await up.text().catch(() => ''); return send(res, up.status === 401 || up.status === 403 ? 502 : up.status, { error: `Language model error ${up.status}: ${short(t)}` }); }
  if (!stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(Buffer.from(await up.arrayBuffer())); }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  if (sources.length) res.write('data: ' + JSON.stringify({ echo: { sources: sources.map(s => ({ title: s.title, url: s.url })) } }) + '\n\n');
  try { for await (const chunk of up.body) { if (!res.write(chunk)) await new Promise(r => res.once('drain', r)); } } catch { }
  res.end();
}

async function handleTTS(req, res) {
  if (!hasTTS) return send(res, 501, { error: 'Server text-to-speech is not configured' });
  let b; try { b = JSON.parse((await readBody(req, 20000)).toString('utf8')); } catch (e) { return send(res, e.code || 400, { error: 'Bad request body' }); }
  const text = String(b.text || '').slice(0, 1200); if (!text.trim()) return send(res, 400, { error: 'No text' });
  if (req.guest) { const why = spend(req, 'tts', text.length); if (why) return send(res, 429, { error: why }); }
  const ac = new AbortController(); res.on('close', () => ac.abort());
  if (hasEL) { try {
    const g = b.gender === 'm' ? 'm' : 'f', vid = g === 'm' ? (CFG.elVoiceM || CFG.elVoice || CFG.elVoiceF) : (CFG.elVoiceF || CFG.elVoice || CFG.elVoiceM);
    const up = await fetch(CFG.elBase + '/text-to-speech/' + encodeURIComponent(vid) + '?output_format=mp3_44100_64', { method: 'POST', headers: { 'Content-Type': 'application/json', 'xi-api-key': CFG.elKey, Accept: 'audio/mpeg' }, signal: ac.signal, body: JSON.stringify({ text, model_id: CFG.elModel }) });
    if (!up.ok) return send(res, 502, { error: `Voice service error ${up.status}` });
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); return res.end(Buffer.from(await up.arrayBuffer()));
  } catch (e) { if (!ac.signal.aborted) send(res, 502, { error: 'Voice service failed' }); return; } }
  try {
    const up = await fetch(CFG.ttsBase + '/audio/speech', { method: 'POST', headers: upstreamHeaders(CFG.ttsKey), signal: ac.signal, body: JSON.stringify({ model: CFG.ttsModel, voice: String(b.voice || CFG.ttsVoice).slice(0, 40), input: text, response_format: 'mp3' }) });
    if (!up.ok) return send(res, 502, { error: `Text-to-speech error ${up.status}: ${short(await up.text().catch(() => ''))}` });
    res.writeHead(200, { 'Content-Type': up.headers.get('content-type') || 'audio/mpeg' }); res.end(Buffer.from(await up.arrayBuffer()));
  } catch (e) { if (!ac.signal.aborted) send(res, 502, { error: 'Text-to-speech failed: ' + e.message }); }
}

async function handleSTT(req, res) {
  if (!hasSTT) return send(res, 501, { error: 'Server speech-to-text is not configured' });
  let buf; try { buf = await readBody(req, 8 * 1024 * 1024); } catch (e) { return send(res, e.code || 400, { error: 'Audio too large' }); }
  if (buf.length < 800) return send(res, 200, { text: '' });
  const type = String(req.headers['content-type'] || 'audio/webm').split(';')[0]; const ext = /ogg/.test(type) ? 'ogg' : /mp4|m4a/.test(type) ? 'm4a' : /wav/.test(type) ? 'wav' : 'webm';
  const fd = new FormData(); fd.append('file', new Blob([buf], { type }), 'speech.' + ext); fd.append('model', CFG.sttModel); const lang = String(req.headers['x-lang'] || '').slice(0, 2); if (/^[a-z]{2}$/.test(lang)) fd.append('language', lang);
  try {
    const up = await fetch(CFG.sttBase + '/audio/transcriptions', { method: 'POST', headers: CFG.sttKey ? { Authorization: 'Bearer ' + CFG.sttKey } : {}, body: fd, signal: AbortSignal.timeout(30000) });
    if (!up.ok) return send(res, 502, { error: `Speech-to-text error ${up.status}: ${short(await up.text().catch(() => ''))}` });
    const j = await up.json(); send(res, 200, { text: String(j.text || '').trim() });
  } catch (e) { send(res, 502, { error: 'Speech-to-text failed: ' + e.message }); }
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'; if (rel === '') rel = 'index.html';
  if (!PUBLIC.has(rel)) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(DIR, rel), (e, d) => { if (e) { res.writeHead(404); return res.end('Not found'); } res.writeHead(200, { 'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': rel.endsWith('.glb') ? 'public, max-age=3600' : 'no-cache' }); res.end(d); });
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const ip = req.socket.remoteAddress || '?';
  const reqOrigin = req.headers.origin; const okOrigins = CFG.origin.split(',').map(x => x.trim()).filter(Boolean);
  if (okOrigins.length && reqOrigin && okOrigins.includes(reqOrigin)) { res.setHeader('Access-Control-Allow-Origin', reqOrigin); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Echo-Token, X-Lang, X-Room, X-Secret, X-Token, Last-Event-ID'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS'); res.setHeader('Vary', 'Origin'); }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (REQUIRE_HTTPS && !/^(localhost|127\.0\.0\.1)(:|$)/.test(String(req.headers.host)) && req.headers['x-forwarded-proto'] !== 'https') { res.writeHead(426, { 'Content-Type': 'application/json' }); return res.end('{"error":"HTTPS required"}'); }
  if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);
  if (await alerts.handle(req, res, url.pathname)) return;
  if (await live(req, res, url.pathname)) return;
  if (await relay.handle(req, res, url.pathname)) return;
  if (url.pathname === '/api/config' && req.method === 'GET') return send(res, 200, { ok: true, remote: true, model: CFG.llmModel, tts: hasTTS, ttsOnly: hasEL ? ((CFG.elVoiceF && CFG.elVoiceM) ? '' : CFG.elVoiceM ? 'm' : CFG.elVoiceF ? 'f' : CFG.elGender) : '', guest: CFG.guest, stt: hasSTT, search: hasSearch, authRequired: !!CFG.token });
  const guestOk = CFG.guest && (url.pathname === '/api/chat' || url.pathname === '/api/tts'), owner = ownerToken(req) || !CFG.token;
  if (!authorised(req) && !guestOk) return send(res, 401, { error: 'Access token missing or wrong' });
  if (limited(clientIp(req))) return send(res, 429, { error: 'Too many requests — slow down a little' });
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  req.guest = CFG.guest && !ownerToken(req);
  try {
    if (url.pathname === '/api/chat') return await handleChat(req, res);
    if (url.pathname === '/api/tts') return await handleTTS(req, res);
    if (url.pathname === '/api/stt') return await handleSTT(req, res);
    send(res, 404, { error: 'Unknown endpoint' });
  } catch (e) { if (!res.headersSent) send(res, 500, { error: 'Server error' }); else res.end(); }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(CFG.port, CFG.host, () => {
    console.log(`PROJECT ECHO backend on http://${CFG.host === '0.0.0.0' ? 'localhost' : CFG.host}:${CFG.port}`);
    console.log(`  language model : ${CFG.llmModel} @ ${CFG.llmBase}${CFG.llmKey ? ' (key set)' : ' (no key)'}`);
    console.log(`  server TTS     : ${hasTTS ? CFG.ttsModel + ' @ ' + CFG.ttsBase : 'off (browser voices used)'}`);
    console.log(`  server STT     : ${hasSTT ? CFG.sttModel + ' @ ' + CFG.sttBase : 'off (browser recognition used)'}`);
    console.log(`  web research   : ${hasSearch ? 'on (Tavily)' : 'off'}`);
    console.log(`  access token   : ${CFG.token ? 'required' : 'NOT SET — fine on your own machine, but set ECHO_ACCESS_TOKEN before exposing this to the internet'}`);
  });
}
