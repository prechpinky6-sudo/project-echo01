// PROJECT ECHO — secure remote-control relay. Zero dependencies (Node 18+).
//
// Roles
//   display    = the device showing ECHO. Owns a "room". Authenticates with roomId + secret.
//   controller = the owner's phone. Authenticates with a per-device token obtained by pairing.
//
// Transport: HTTPS (TLS terminates at your host) — server→device events use Server-Sent Events over a
// long-lived fetch, device→server uses POST. Credentials travel in headers, never in URLs.
// The relay can read commands in transit (TLS protects the network hops, not the relay itself).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const b64u = n => crypto.randomBytes(n).toString('base64url');
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const hex = s => sha(s).toString('hex');

const CMD_TYPES = new Set(['start', 'stop', 'speak', 'interrupt', 'instruct', 'mode', 'present', 'pres']);
const PRES_ACTIONS = new Set(['next', 'prev', 'pause', 'resume', 'stop']);

export function createRelay(opts = {}) {
  const cfg = {
    dataDir: opts.dataDir || null,                // null = memory only (tests)
    codeTtlMs: opts.codeTtlMs ?? 120000,
    ackTimeoutMs: opts.ackTimeoutMs ?? 6000,
    replayMaxAgeMs: opts.replayMaxAgeMs ?? 15000,
    heartbeatMs: opts.heartbeatMs ?? 20000,
    maxRooms: opts.maxRooms ?? 500,
    maxDevices: opts.maxDevices ?? 8,
    claimFailPerIp: opts.claimFailPerIp ?? 5,       // per 10 minutes
    claimFailGlobal: opts.claimFailGlobal ?? 15,    // per minute, all clients together
    cmdPerMin: opts.cmdPerMin ?? 120,
    registerPerHour: opts.registerPerHour ?? 10,
    authorisedRegister: opts.authorisedRegister || (() => true),
    trustProxy: opts.trustProxy ?? false,
    now: opts.now || Date.now,
  };
  const emit = opts.onEvent || (() => {}), graceMs = opts.graceMs ?? 30000, waiting = new Map();
  // alert only when a link stays down for graceMs, so brief network blips stay quiet
  const up = (k, text, name) => { if (waiting.has(k)) { clearTimeout(waiting.get(k)); waiting.delete(k); } else emit('status', text, name); };
  const down = (k, text, name) => { clearTimeout(waiting.get(k)); const t = setTimeout(() => { waiting.delete(k); emit('status', text, name); }, graceMs); t.unref?.(); waiting.set(k, t); };
  // ---------- persistence (hashed secrets only) ----------
  let data = { rooms: {} };
  const file = cfg.dataDir ? path.join(cfg.dataDir, 'remote.json') : null;
  if (file) { try { fs.mkdirSync(cfg.dataDir, { recursive: true }); data = JSON.parse(fs.readFileSync(file, 'utf8')); data.rooms ||= {}; } catch { } }
  let saveT = null;
  const save = () => { if (!file) return; clearTimeout(saveT); saveT = setTimeout(() => { try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 }); fs.renameSync(tmp, file); } catch (e) { console.error('remote: could not save pairing data:', e.message); } }, 50); saveT.unref?.(); };
  const saveNow = () => { if (!file) return; clearTimeout(saveT); try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 }); fs.renameSync(tmp, file); } catch { } };

  // ---------- runtime ----------
  const epoch = b64u(6);        // changes on every server start: command ids restart at 1, so clients must not dedupe across epochs
  const live = new Map();        // roomId -> { display:{res}|null, ctrl: Map(devId -> Set(res)), seq, buf:[], acks: Map, state:null }
  const codes = new Map();       // code -> { roomId, exp }
  const claimFailsIp = new Map(), claimFailsAll = [], regHits = new Map(), cmdHits = new Map();
  const rt = id => { let r = live.get(id); if (!r) live.set(id, r = { display: null, ctrl: new Map(), seq: 0, buf: [], acks: new Map(), state: null }); return r; };
  const json = (res, code, obj) => { if (res.headersSent) return; res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const ipOf = (req) => (cfg.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
  const prune = (arr, ms) => { const t = cfg.now(); while (arr.length && t - arr[0] > ms) arr.shift(); return arr; };
  const readBody = (req, max = 30000) => new Promise((ok, bad) => { const c = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { bad(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else c.push(d); }); req.on('end', () => { try { ok(c.length ? JSON.parse(Buffer.concat(c).toString('utf8')) : {}); } catch { bad(Object.assign(new Error('bad json'), { code: 400 })); } }); req.on('error', bad); });

  const eqHash = (stored, secret) => { try { return crypto.timingSafeEqual(Buffer.from(stored, 'hex'), sha(secret)); } catch { return false; } };
  function authDisplay(req) { const id = String(req.headers['x-room'] || ''), sec = String(req.headers['x-secret'] || ''); const room = Object.hasOwn(data.rooms, id) ? data.rooms[id] : null; if (!room || !sec) return null; return eqHash(room.secretHash, sec) ? { id, room } : null; }
  function authCtrl(req) {
    const tok = String(req.headers['x-token'] || ''); const [rid, did, sec] = tok.split('.'); if (!rid || !did || !sec) return null;
    const room = Object.hasOwn(data.rooms, rid) ? data.rooms[rid] : null, dev = room && Object.hasOwn(room.devices, did) ? room.devices[did] : null; if (!dev || !eqHash(dev.tokenHash, sec)) return null; return { id: rid, room, dev, did };
  }
  const sse = (res, id, event, obj) => { try { res.write(`${id != null ? 'id: ' + id + '\n' : ''}event: ${event}\ndata: ${JSON.stringify(obj)}\n\n`); } catch { } };
  const openStream = (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }); res.write('retry: 2000\n\n');
    const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch { } }, cfg.heartbeatMs); hb.unref?.(); return () => clearInterval(hb);
  };
  const toCtrls = (r, event, obj) => { for (const set of r.ctrl.values()) for (const res of set) sse(res, null, event, obj); };
  const deviceInfo = (r, roomId, did) => { const d = data.rooms[roomId].devices[did]; return { id: did, name: d.name, created: d.created, lastSeen: d.lastSeen, online: !!(r.ctrl.get(did) && r.ctrl.get(did).size) }; };
  const presence = (roomId) => { const r = rt(roomId); toCtrls(r, 'presence', { displayOnline: !!r.display }); };

  function removeDevice(roomId, did, why = 'removed') {
    const room = data.rooms[roomId]; if (!room || !room.devices[did]) return false; const name = room.devices[did].name; delete room.devices[did]; save(); emit('pairing', why.startsWith('unpaired') ? 'Device unpaired' : 'Device removed', name);
    const r = rt(roomId); const set = r.ctrl.get(did); if (set) { for (const res of set) { sse(res, null, 'revoked', { reason: why }); try { res.end(); } catch { } } r.ctrl.delete(did); }
    for (const [id, a] of r.acks) if (a.did === did) { clearTimeout(a.timer); r.acks.delete(id); a.resolve({ status: 410, body: { ok: false, error: 'This device was removed' } }); }
    if (r.display) sse(r.display, null, 'device-removed', { id: did, name }); return true;
  }

  // ---------- endpoints ----------
  async function register(req, res) {
    if (!cfg.authorisedRegister(req)) return json(res, 401, { error: 'Access token missing or wrong' });
    const ip = ipOf(req), hits = prune(regHits.get(ip) || [], 3600000); regHits.set(ip, hits); if (hits.length >= cfg.registerPerHour) return json(res, 429, { error: 'Too many registrations from this address' }); hits.push(cfg.now());
    if (Object.keys(data.rooms).length >= cfg.maxRooms) return json(res, 503, { error: 'Relay is full' });
    const roomId = b64u(12), secret = b64u(32); data.rooms[roomId] = { secretHash: hex(secret), created: cfg.now(), devices: {} }; saveNow(); json(res, 200, { roomId, secret });
  }
  async function pairCode(req, res) {
    const a = authDisplay(req); if (!a) return json(res, 401, { error: 'Display not recognised — re-register' });
    for (const [c, v] of codes) if (v.roomId === a.id || v.exp < cfg.now()) codes.delete(c);
    if (Object.keys(a.room.devices).length >= cfg.maxDevices) return json(res, 409, { error: `Maximum of ${cfg.maxDevices} paired devices — remove one first` });
    let code; do { code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); } while (codes.has(code));
    const exp = cfg.now() + cfg.codeTtlMs; codes.set(code, { roomId: a.id, exp }); json(res, 200, { code, expiresAt: exp, ttlMs: cfg.codeTtlMs });
  }
  async function pairCancel(req, res) { const a = authDisplay(req); if (!a) return json(res, 401, { error: 'Display not recognised' }); for (const [c, v] of codes) if (v.roomId === a.id) codes.delete(c); json(res, 200, { ok: true }); }
  async function claim(req, res) {
    const ip = ipOf(req), body = await readBody(req, 2000);
    const ipf = prune(claimFailsIp.get(ip) || [], 600000); claimFailsIp.set(ip, ipf); prune(claimFailsAll, 60000);
    if (ipf.length >= cfg.claimFailPerIp || claimFailsAll.length >= cfg.claimFailGlobal) return json(res, 429, { error: 'Too many wrong codes — wait a few minutes and try again' });
    const code = String(body.code || '').replace(/\s/g, ''), v = /^\d{6}$/.test(code) ? codes.get(code) : null;
    if (!v || v.exp < cfg.now() || !data.rooms[v.roomId]) { if (v) codes.delete(code); ipf.push(cfg.now()); claimFailsAll.push(cfg.now()); emit('pairing', 'Pairing attempt failed', body.name); return json(res, 403, { error: 'That code is wrong or has expired' }); }
    codes.delete(code); // single use
    const room = data.rooms[v.roomId]; if (Object.keys(room.devices).length >= cfg.maxDevices) return json(res, 409, { error: 'Too many paired devices' });
    const did = b64u(9), sec = b64u(32), name = String(body.name || 'Phone').replace(/[^\p{L}\p{N} ._'-]/gu, '').slice(0, 40) || 'Phone';
    room.devices[did] = { name, tokenHash: hex(sec), created: cfg.now(), lastSeen: cfg.now() }; save(); emit('pairing', 'New device paired', name);
    const r = rt(v.roomId); if (r.display) sse(r.display, null, 'device-added', { id: did, name }); json(res, 200, { token: `${v.roomId}.${did}.${sec}`, deviceId: did, name });
  }
  function stream(req, res) {
    const d = authDisplay(req), c = !d && authCtrl(req); if (!d && !c) emit('login', 'Rejected remote access attempt', 'Unrecognised device');
    if (!d && !c) return json(res, 401, { error: 'Not authorised' });
    if (d) {
      const r = rt(d.id); if (r.display) { try { sse(r.display, null, 'replaced', {}); r.display.end(); } catch { } } const stop = openStream(req, res); r.display = res; up(d.id, 'ECHO display came online', 'Display');
      const last = parseInt(req.headers['last-event-id'] || '-1', 10);
      sse(res, null, 'hello', { role: 'display', epoch, devices: Object.keys(d.room.devices).map(id => deviceInfo(r, d.id, id)) });
      for (const e of r.buf) if (e.id > last && cfg.now() - e.t <= cfg.replayMaxAgeMs && r.acks.has(e.id)) sse(res, e.id, 'cmd', e.payload); // replay only still-pending, fresh commands
      presence(d.id); res.on('close', () => { stop(); if (r.display === res) { r.display = null; presence(d.id); down(d.id, 'ECHO display went offline', 'Display'); } });
    } else {
      const r = rt(c.id), stop = openStream(req, res); if (!r.ctrl.has(c.did)) r.ctrl.set(c.did, new Set()); r.ctrl.get(c.did).add(res); up(c.did, 'Remote-control session started', c.dev.name); c.dev.lastSeen = cfg.now(); save();
      sse(res, null, 'hello', { role: 'controller', epoch, deviceId: c.did, name: c.dev.name, displayOnline: !!r.display, state: r.state });
      if (r.display) sse(r.display, null, 'device-online', { id: c.did, name: c.dev.name });
      res.on('close', () => { stop(); const s = r.ctrl.get(c.did); if (s) { s.delete(res); if (!s.size) { r.ctrl.delete(c.did); down(c.did, 'Remote-control session ended', c.dev.name); } } });
    }
  }
  async function cmd(req, res) {
    const c = authCtrl(req); if (!c) return json(res, 401, { error: 'This device is not paired (or was removed)' });
    const hits = prune(cmdHits.get(c.did) || [], 60000); cmdHits.set(c.did, hits); if (hits.length >= cfg.cmdPerMin) return json(res, 429, { error: 'Too many commands' }); hits.push(cfg.now());
    let b; try { b = await readBody(req, 8000); } catch (e) { return json(res, e.code || 400, { error: 'Bad request' }); }
    if (!CMD_TYPES.has(b.type)) return json(res, 400, { error: 'Unknown command' });
    const p = { type: b.type };
    if (b.type === 'speak' || b.type === 'instruct') { p.text = String(b.text || '').trim().slice(0, 1500); if (!p.text) return json(res, 400, { error: 'Text is empty' }); }
    if (b.type === 'mode') { if (b.mode !== 'ai' && b.mode !== 'live') return json(res, 400, { error: 'mode must be ai or live' }); p.mode = b.mode; }
    if (b.type === 'present') { p.docId = String(b.docId || '').slice(0, 40); if (!p.docId) return json(res, 400, { error: 'docId missing' }); }
    if (b.type === 'pres') { if (!PRES_ACTIONS.has(b.action)) return json(res, 400, { error: 'Unknown presentation action' }); p.action = b.action; }
    const r = rt(c.id); if (!r.display) return json(res, 503, { error: 'The display is offline right now' });
    const id = ++r.seq; c.dev.lastSeen = cfg.now();
    const payload = { ...p, id, epoch, from: { id: c.did, name: c.dev.name }, t: cfg.now() };
    const done = new Promise(resolve => { const timer = setTimeout(() => { r.acks.delete(id); resolve({ status: 504, body: { ok: false, error: 'The display did not respond in time' } }); }, cfg.ackTimeoutMs); r.acks.set(id, { resolve, timer, did: c.did }); });
    r.buf.push({ id, t: payload.t, payload }); if (r.buf.length > 50) r.buf.shift(); sse(r.display, id, 'cmd', payload);
    const out = await done; json(res, out.status, out.body);
  }
  async function ack(req, res) {
    const d = authDisplay(req); if (!d) return json(res, 401, { error: 'Display not recognised' }); let b; try { b = await readBody(req, 6000); } catch (e) { return json(res, e.code || 400, { error: 'Bad request' }); }
    const r = rt(d.id), a = r.acks.get(+b.id); if (!a) return json(res, 200, { ok: true, late: true }); clearTimeout(a.timer); r.acks.delete(+b.id);
    a.resolve(b.ok ? { status: 200, body: { ok: true, result: b.result ?? null } } : { status: 200, body: { ok: false, error: String(b.error || 'Rejected by the display').slice(0, 200) } }); json(res, 200, { ok: true });
  }
  async function state(req, res) {
    const d = authDisplay(req); if (!d) return json(res, 401, { error: 'Display not recognised' }); let b; try { b = await readBody(req, 30000); } catch (e) { return json(res, e.code || 400, { error: 'Bad request' }); }
    const r = rt(d.id); r.state = b.state && typeof b.state === 'object' ? b.state : null; toCtrls(r, 'state', r.state); json(res, 200, { ok: true });
  }
  async function devices(req, res) { const d = authDisplay(req); if (!d) return json(res, 401, { error: 'Display not recognised' }); const r = rt(d.id); json(res, 200, { devices: Object.keys(d.room.devices).map(id => deviceInfo(r, d.id, id)) }); }
  async function removeDev(req, res) {
    const d = authDisplay(req); if (!d) return json(res, 401, { error: 'Display not recognised' }); let b; try { b = await readBody(req, 1000); } catch (e) { return json(res, e.code || 400, { error: 'Bad request' }); }
    if (b.all) { for (const id of Object.keys(d.room.devices)) removeDevice(d.id, id, 'removed by owner'); return json(res, 200, { ok: true }); }
    json(res, removeDevice(d.id, String(b.deviceId || ''), 'removed by owner') ? 200 : 404, { ok: true });
  }
  async function unpair(req, res) { const c = authCtrl(req); if (!c) return json(res, 401, { error: 'Not paired' }); removeDevice(c.id, c.did, 'unpaired by the device itself'); json(res, 200, { ok: true }); }
  async function whoami(req, res) { const c = authCtrl(req); if (!c) return json(res, 401, { error: 'Not paired' }); json(res, 200, { name: c.dev.name, deviceId: c.did, displayOnline: !!rt(c.id).display }); }

  const routes = { 'POST /api/remote/register': register, 'POST /api/remote/pair/code': pairCode, 'POST /api/remote/pair/cancel': pairCancel, 'POST /api/remote/pair/claim': claim, 'GET /api/remote/stream': stream, 'POST /api/remote/cmd': cmd, 'POST /api/remote/ack': ack, 'POST /api/remote/state': state, 'POST /api/remote/devices': devices, 'POST /api/remote/devices/remove': removeDev, 'POST /api/remote/unpair': unpair, 'GET /api/remote/whoami': whoami };
  return {
    // returns true if the request was for the relay
    async handle(req, res, pathname) {
      if (!pathname.startsWith('/api/remote/')) return false; const f = routes[req.method + ' ' + pathname];
      if (!f) { json(res, 404, { error: 'Unknown endpoint' }); return true; }
      try { await f(req, res); } catch (e) { if (e && e.code === 413) json(res, 413, { error: 'Too large' }); else if (e && e.code === 400) json(res, 400, { error: 'Bad request' }); else { json(res, 500, { error: 'Server error' }); } } return true;
    },
    stats: () => ({ rooms: Object.keys(data.rooms).length, activeCodes: codes.size }),
    close() { saveNow(); for (const r of live.values()) { try { r.display && r.display.end(); } catch { } for (const s of r.ctrl.values()) for (const x of s) { try { x.end(); } catch { } } for (const a of r.acks.values()) clearTimeout(a.timer); } },
  };
}
