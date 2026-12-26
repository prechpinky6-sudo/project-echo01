// Live session signalling. Video goes device-to-device (WebRTC); this only introduces them.
import crypto from 'node:crypto';
const rnd = () => crypto.randomBytes(24).toString('base64url');
export function createLive({ authed, ice, max = 4, viewerMs = 15000, ownerMs = 300000 }) {
  let s = null; const tries = [];
  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  try { if (ice) iceServers = JSON.parse(ice); } catch { console.error('ICE_SERVERS is not valid JSON'); }
  const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  const sweep = () => { if (!s) return; if (Date.now() - s.seen > ownerMs) return void (s = null); for (const [k, v] of s.v) if (Date.now() - v.seen > viewerMs) s.v.delete(k); };
  return async function handle(req, res, p) {
    if (!p.startsWith('/api/live/')) return false;
    let b = {}; try { let t = ''; for await (const c of req) { t += c; if (t.length > 60000) throw 0; } b = JSON.parse(t || '{}') || {}; } catch { json(res, 400, { error: 'Bad request' }); return true; }
    sweep();
    if (p === '/api/live/owner') {
      if (!authed(req)) { json(res, 401, { error: 'Sign in first' }); return true; }
      if (b.op === 'start') s = { invite: rnd(), locked: false, v: new Map(), seen: Date.now() };
      if (b.op === 'end') s = null;
      if (!s) { json(res, 200, { live: false }); return true; }
      s.seen = Date.now();
      const v = [...s.v.values()].find(x => x.id === b.id);
      if (b.op === 'admit' && v) v.ok = true;
      if (b.op === 'remove' && v) for (const [k, x] of s.v) if (x === v) s.v.delete(k);
      if (b.op === 'lock') s.locked = !!b.locked;
      if (b.op === 'revoke') { s.invite = null; for (const [k, x] of s.v) if (!x.ok) s.v.delete(k); }
      if (b.op === 'newlink') s.invite = rnd();
      if (b.op === 'signal' && v?.ok) { v.out.push(b.data); }
      const list = [...s.v.values()].map(x => ({ id: x.id, name: x.name, ok: x.ok, in: x.in.splice(0) }));
      json(res, 200, { live: true, invite: s.invite, locked: s.locked, viewers: list, iceServers }); return true;
    }
    if (p === '/api/live/view') {
      if (b.invite) {
        while (tries.length && Date.now() - tries[0] > 60000) tries.shift();
        if (tries.length >= 30) json(res, 429, { error: 'Too many attempts, try again soon' });
        else if (tries.push(Date.now()), !s || b.invite !== s.invite) json(res, 403, { error: 'This link is not valid any more' });
        else if (s.locked) json(res, 403, { error: 'The session is locked' });
        else if (s.v.size >= max) json(res, 403, { error: 'The session is full' });
        else { const key = rnd(); s.v.set(key, { id: rnd().slice(0, 8), name: String(b.name || 'Guest').slice(0, 30), ok: false, in: [], out: [], seen: Date.now() }); json(res, 200, { key }); }
        return true;
      }
      const v = s?.v.get(String(b.key));
      if (!v) { json(res, 410, { error: s ? 'You are no longer in this session' : 'The session has ended' }); return true; }
      v.seen = Date.now(); if (v.ok && b.data) v.in.push(b.data);
      json(res, 200, v.ok ? { ok: true, out: v.out.splice(0), count: [...s.v.values()].filter(x => x.ok).length, iceServers } : { ok: false }); return true;
    }
    json(res, 404, { error: 'Unknown endpoint' }); return true;
  };
}
