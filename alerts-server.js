// Owner security alerts. Zero dependencies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
export const CATS = ['login', 'pairing', 'status'];
export function createAlerts({ password = '', seed = '', dataDir, trustProxy, push = fetch }) {
  const file = dataDir && path.join(dataDir, 'alerts.json');
  let d = { log: [], on: {}, known: [], subs: [] };
  try { d = { ...d, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { }
  const save = () => { if (file) try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(d), { mode: 0o600 }); } catch { } };
  // push signing key: stable across restarts because it is derived from a server secret
  const ec = crypto.createECDH('prime256v1'); ec.setPrivateKey(sha('vapid:' + (seed || password)));
  const pub = ec.getPublicKey();
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: ec.getPrivateKey('base64url'), x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  const sessions = new Map(), fails = new Map();
  async function sendPush(sub) {
    const body = b64({ typ: 'JWT', alg: 'ES256' }) + '.' + b64({ aud: new URL(sub).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: 'https://github.com' });
    const jwt = body + '.' + crypto.sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    try { // no payload: the lock screen never receives names or details
      const r = await push(sub, { method: 'POST', headers: { TTL: '3600', Urgency: 'high', Authorization: `vapid t=${jwt}, k=${pub.toString('base64url')}` } });
      if (r.status === 404 || r.status === 410) { d.subs = d.subs.filter(s => s !== sub); save(); }
    } catch { }
  }
  function notify(cat, text, device = 'Unknown device') {
    if (d.on[cat] === false) return;
    d.log.unshift({ id: crypto.randomUUID(), t: Date.now(), cat, text, device: String(device).slice(0, 60) }); d.log.length = Math.min(d.log.length, 200); save();
    for (const s of d.subs) sendPush(s);
  }
  const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  async function handle(req, res, p) {
    if (!p.startsWith('/api/alerts/')) return false;
    if (password.length < 10) { json(res, 503, { error: 'Set OWNER_PASSWORD (10+ characters) on the server' }); return true; }
    let b = {}; try { let s = ''; for await (const c of req) { s += c; if (s.length > 4000) throw 0; } b = JSON.parse(s || '{}') || {}; } catch { json(res, 400, { error: 'Bad request' }); return true; }
    const ip = (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;
    if (p === '/api/alerts/login' && req.method === 'POST') {
      const name = String(b.name || 'Browser').slice(0, 60), f = (fails.get(ip) || []).filter(t => Date.now() - t < 600000); fails.set(ip, f);
      const id = sha(String(b.deviceId || '')).toString('hex'), known = d.known.includes(id);
      if (f.length >= 5) { json(res, 429, { error: 'Too many attempts. Wait 10 minutes.' }); return true; }
      if (!crypto.timingSafeEqual(sha(b.password || ''), sha(password))) {
        f.push(Date.now()); if (f.length === 1 && !known) notify('login', 'Unfamiliar device failed to sign in', name);
        if (f.length === 3) notify('login', 'Repeated failed sign-ins', name);
        json(res, 401, { error: 'Wrong password' }); return true;
      }
      if (!known && b.deviceId) { d.known = [...d.known, id].slice(-30); notify('login', 'New device signed in', name); save(); }
      const token = crypto.randomBytes(32).toString('base64url'); sessions.set(token, Date.now() + 43200000); json(res, 200, { token }); return true;
    }
    const tok = String(req.headers['x-alerts'] || '');
    if (!(sessions.get(tok) > Date.now())) { json(res, 401, { error: 'Sign in first' }); return true; }
    if (p === '/api/alerts/settings' && req.method === 'POST') { for (const c of CATS) if (typeof b[c] === 'boolean') d.on[c] = b[c]; save(); }
    if (p === '/api/alerts/subscribe' && req.method === 'POST') { if (!/^https:\/\//.test(b.endpoint)) { json(res, 400, { error: 'Bad subscription' }); return true; } d.subs = [...new Set([...d.subs, String(b.endpoint)])].slice(-5); save(); }
    if (p === '/api/alerts/logout') sessions.delete(tok);
    json(res, 200, { log: d.log, on: Object.fromEntries(CATS.map(c => [c, d.on[c] !== false])), key: pub.toString('base64url') }); return true;
  }
  const authed = req => sessions.get(String(req.headers['x-alerts'] || '')) > Date.now();
  return { notify, handle, authed };
}
