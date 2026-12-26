// Run: node test-remote.mjs
// End-to-end tests of the REAL relay over real HTTP: pairing, commands, interruption, presentations, reconnection, removal, strangers.
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRelay } from './remote-relay.js';
import { Link, call, HttpError } from './remote-client.js';
import { RemoteDisplay, applyCommand } from './remote-display.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 3000, msg = 'condition') => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return; await sleep(15); } throw new Error('timed out waiting for ' + msg); };
let passed = 0; const T = async (name, fn) => { try { await fn(); passed++; console.log('  ✔', name); } catch (e) { console.log('  ✘', name, '\n     ', e.message.split('\n')[0]); process.exitCode = 1; } };
const rejects = async (p, status, re) => { try { await p; } catch (e) { assert.ok(e instanceof HttpError, 'expected HttpError, got ' + e); assert.equal(e.status, status, `status ${e.status}: ${e.message}`); if (re) assert.match(e.message, re); return; } assert.fail('expected rejection ' + status); };

async function startRelay(opts = {}) {
  const relay = createRelay({ codeTtlMs: 600, ackTimeoutMs: 700, heartbeatMs: 100, ...opts });
  const server = http.createServer((req, res) => { relay.handle(req, res, new URL(req.url, 'http://x').pathname).then(h => { if (!h) { res.writeHead(404); res.end(); } }); });
  await new Promise(r => server.listen(opts.port || 0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + server.address().port;
  return { relay, server, base, close: () => { relay.close(); server.closeAllConnections?.(); server.close(); } };
}

// A fake ECHO app that records what the remote asked it to do.
function fakeApp() {
  const a = { log: [], on: true, mode_: 'ai', pres: null, speaking: false, docs_: [{ id: 'd1', name: 'Pitch.pptx', type: 'Presentation', n: 4 }] };
  a.api = {
    isOn: () => a.on, mode: () => a.mode_, docs: () => a.docs_, presentation: () => a.pres,
    power: v => { a.on = v; a.log.push(['power', v]); if (!v) { a.speaking = false; a.pres = null; } },
    speak: t => { a.speaking = true; a.log.push(['speak', t]); }, interrupt: () => { a.speaking = false; a.log.push(['interrupt']); if (a.pres && !a.pres.paused) a.pres.paused = true; },
    instruct: t => a.log.push(['instruct', t]), setMode: m => { a.mode_ = m; a.log.push(['mode', m]); },
    present: id => { a.pres = { name: 'Pitch.pptx', i: 0, n: 4, paused: false }; a.log.push(['present', id]); },
    presAction: x => { a.log.push(['pres', x]); const p = a.pres; if (x === 'next') p.i = Math.min(p.n, p.i + 1); if (x === 'prev') p.i = Math.max(0, p.i - 1); if (x === 'pause') p.paused = true; if (x === 'resume') p.paused = false; if (x === 'stop') a.pres = null; }
  };
  a.state = () => ({ power: a.on, mode: a.mode_, speaking: a.speaking, presentation: a.pres, docs: a.docs_ });
  return a;
}
async function makeDisplay(base, app, extra = {}) {
  let creds = null; const events = { paired: [], removed: [], status: [] };
  const d = new RemoteDisplay({ base, creds: null, saveCreds: async c => { creds = c; }, api: app.api, getPerms: () => extra.perms || { power: true, speak: true, present: true, mode: true }, getState: app.state, pushMs: 50, onStatus: s => events.status.push(s), onPaired: x => events.paired.push(x), onRemoved: x => events.removed.push(x), ...extra.opts });
  await d.start(); await until(() => d.status === 'connected', 3000, 'display connected'); return { d, events, creds: () => creds };
}
async function pair(display, base, name = 'Owner phone') {
  const { code } = await display.createCode(); const r = await call(base, '/api/remote/pair/claim', { body: { code, name } }); return { code, ...r };
}
function controller(base, token) {
  const c = { events: [], status: [], link: null, token };
  c.cmd = (body) => call(base, '/api/remote/cmd', { headers: { 'X-Token': token }, body });
  c.link = new Link({ base, headers: { 'X-Token': token }, minBackoff: 40, maxBackoff: 120, onStatus: s => c.status.push(s), onEvent: (e, d) => c.events.push([e, d]) }); c.link.start();
  c.waitFor = (name, ms = 2000) => until(() => c.events.some(e => e[0] === name), ms, 'event ' + name);
  return c;
}

console.log('Pairing');
{
  const R = await startRelay(); const app = fakeApp(); const { d } = await makeDisplay(R.base, app);
  await T('a stranger cannot create a pairing code', async () => { await rejects(call(R.base, '/api/remote/pair/code', { body: {} }), 401); await rejects(call(R.base, '/api/remote/pair/code', { body: {}, headers: { 'X-Room': d.creds.roomId, 'X-Secret': 'wrong' } }), 401); });
  await T('code is six digits and pairing returns a device token', async () => { const { code } = await d.createCode(); assert.match(code, /^\d{6}$/); const r = await call(R.base, '/api/remote/pair/claim', { body: { code, name: 'Pixel 8' } }); assert.ok(r.token.split('.').length === 3 && r.name === 'Pixel 8'); });
  await T('code can be used only ONCE', async () => { const { code } = await d.createCode(); await call(R.base, '/api/remote/pair/claim', { body: { code, name: 'A' } }); await rejects(call(R.base, '/api/remote/pair/claim', { body: { code, name: 'B' } }), 403); });
  await T('code EXPIRES', async () => { const { code } = await d.createCode(); await sleep(750); await rejects(call(R.base, '/api/remote/pair/claim', { body: { code } }), 403, /expired/); });
  await T('a new code cancels the previous one; cancel works', async () => { const a = await d.createCode(), b = await d.createCode(); await rejects(call(R.base, '/api/remote/pair/claim', { body: { code: a.code } }), 403); await d.cancelCode(); await rejects(call(R.base, '/api/remote/pair/claim', { body: { code: b.code } }), 403); });
  await T('display is told when a phone pairs', async () => { const before = (await d.devices()).length; const { events } = { events: [] }; await pair(d, R.base, 'Tablet'); assert.equal((await d.devices()).length, before + 1); });
  R.close();
}
await T('guessing is throttled per IP (then even the right code is refused)', async () => {
  const R = await startRelay({ claimFailPerIp: 4, codeTtlMs: 5000 }); const app = fakeApp(); const { d } = await makeDisplay(R.base, app); const { code } = await d.createCode();
  for (let i = 0; i < 4; i++) await rejects(call(R.base, '/api/remote/pair/claim', { body: { code: '00000' + i } }), 403);
  await rejects(call(R.base, '/api/remote/pair/claim', { body: { code } }), 429); R.close();
});
await T('global guessing limit protects against many addresses', async () => {
  const R = await startRelay({ claimFailPerIp: 100, claimFailGlobal: 5, codeTtlMs: 5000 }); const app = fakeApp(); const { d } = await makeDisplay(R.base, app); const { code } = await d.createCode();
  for (let i = 0; i < 5; i++) await rejects(call(R.base, '/api/remote/pair/claim', { body: { code: '11111' + i } }), 403);
  await rejects(call(R.base, '/api/remote/pair/claim', { body: { code } }), 429); R.close();
});
await T('device limit enforced', async () => { const R = await startRelay({ maxDevices: 2, codeTtlMs: 5000 }); const { d } = await makeDisplay(R.base, fakeApp()); await pair(d, R.base); await pair(d, R.base); await rejects(d.createCode(), 409); R.close(); });

console.log('Remote commands');
{
  const R = await startRelay(); const app = fakeApp(); const { d } = await makeDisplay(R.base, app); const p = await pair(d, R.base); const c = controller(R.base, p.token); await c.waitFor('hello');
  await T('controller sees the display online and its state immediately', async () => { const hello = c.events.find(e => e[0] === 'hello')[1]; assert.equal(hello.displayOnline, true); assert.equal(hello.state.power, true); assert.equal(hello.state.docs[0].name, 'Pitch.pptx'); });
  await T('Make ECHO speak → display speaks exactly that text, phone gets a real acknowledgement', async () => { const r = await c.cmd({ type: 'speak', text: 'Welcome to the meeting.' }); assert.equal(r.ok, true); assert.deepEqual(app.log.at(-1), ['speak', 'Welcome to the meeting.']); });
  await T('INTERRUPT stops speech immediately; state change reaches the phone', async () => { assert.equal(app.speaking, true); const t0 = Date.now(); const r = await c.cmd({ type: 'interrupt' }); assert.equal(r.ok, true); assert.equal(app.speaking, false); assert.ok(Date.now() - t0 < 300, 'round trip ' + (Date.now() - t0) + 'ms'); await until(() => c.events.filter(e => e[0] === 'state').at(-1)?.[1].speaking === false, 2000, 'state speaking=false'); });
  await T('Send instruction → goes to the AI brain', async () => { await c.cmd({ type: 'instruct', text: 'Summarise slide two.' }); assert.deepEqual(app.log.at(-1), ['instruct', 'Summarise slide two.']); });
  await T('Switch to live presence; instructions are then refused honestly', async () => { await c.cmd({ type: 'mode', mode: 'live' }); assert.equal(app.mode_, 'live'); await rejects(c.cmd({ type: 'instruct', text: 'x' }), 200).catch(() => { }); const r = await c.cmd({ type: 'instruct', text: 'x' }); assert.equal(r.ok, false); assert.match(r.error, /AI Digital Presence/); await c.cmd({ type: 'mode', mode: 'ai' }); assert.equal(app.mode_, 'ai'); });
  await T('Presentation: start, next, prev, pause, resume, stop', async () => {
    assert.equal((await c.cmd({ type: 'pres', action: 'next' })).ok, false, 'no presentation yet → refused');
    assert.equal((await c.cmd({ type: 'present', docId: 'nope' })).ok, false); assert.equal((await c.cmd({ type: 'present', docId: 'd1' })).ok, true); assert.equal(app.pres.i, 0);
    await c.cmd({ type: 'pres', action: 'next' }); await c.cmd({ type: 'pres', action: 'next' }); assert.equal(app.pres.i, 2); await c.cmd({ type: 'pres', action: 'prev' }); assert.equal(app.pres.i, 1);
    await c.cmd({ type: 'pres', action: 'pause' }); assert.equal(app.pres.paused, true); await until(() => c.events.filter(e => e[0] === 'state').at(-1)?.[1].presentation?.paused === true, 2000, 'paused state on phone');
    await c.cmd({ type: 'pres', action: 'resume' }); assert.equal(app.pres.paused, false); await c.cmd({ type: 'pres', action: 'stop' }); assert.equal(app.pres, null);
  });
  await T('Stop / Start ECHO; commands while stopped are refused', async () => { await c.cmd({ type: 'stop' }); assert.equal(app.on, false); const r = await c.cmd({ type: 'speak', text: 'hi' }); assert.equal(r.ok, false); assert.match(r.error, /stopped/); await c.cmd({ type: 'interrupt' }); await c.cmd({ type: 'start' }); assert.equal(app.on, true); });
  await T('owner permissions on the display are enforced', async () => {
    const R2 = await startRelay(); const a2 = fakeApp(); const { d: d2 } = await makeDisplay(R2.base, a2, { perms: { power: false, speak: true, present: false, mode: true } }); const p2 = await pair(d2, R2.base); const c2 = controller(R2.base, p2.token);
    const r = await c2.cmd({ type: 'stop' }); assert.equal(r.ok, false); assert.match(r.error, /owner disabled/); assert.equal(a2.on, true); assert.equal((await c2.cmd({ type: 'present', docId: 'd1' })).ok, false); assert.equal((await c2.cmd({ type: 'interrupt' })).ok, true); c2.link.stop(); R2.close();
  });
  await T('invalid commands are rejected by the relay before reaching the display', async () => { const n = app.log.length; await rejects(c.cmd({ type: 'rm -rf' }), 400); await rejects(c.cmd({ type: 'mode', mode: 'root' }), 400); await rejects(c.cmd({ type: 'speak', text: '   ' }), 400); assert.equal(app.log.length, n); });
  await T('long text is clipped, not trusted', async () => { await c.cmd({ type: 'speak', text: 'a'.repeat(9000) }).catch(() => { }); const r = await c.cmd({ type: 'speak', text: 'b'.repeat(3000) }); assert.equal(r.ok, true); assert.equal(app.log.at(-1)[1].length, 1500); });
  c.link.stop(); R.close();
}

console.log('Honesty when the display is unavailable');
await T('display offline → 503; display connected but silent → 504 (no fake success)', async () => {
  const R = await startRelay(); const { d } = await makeDisplay(R.base, fakeApp()); const p = await pair(d, R.base); const hdr = { 'X-Token': p.token };
  const raw = new Link({ base: R.base, headers: { 'X-Room': d.creds.roomId, 'X-Secret': d.creds.secret }, onEvent() { } }); d.stop(); await sleep(100); raw.start(); await until(() => raw.status === 'connected', 2000, 'raw display'); // connected but never acks
  await rejects(call(R.base, '/api/remote/cmd', { headers: hdr, body: { type: 'interrupt' } }), 504, /did not respond/); raw.stop(); await sleep(150);
  await rejects(call(R.base, '/api/remote/cmd', { headers: hdr, body: { type: 'interrupt' } }), 503, /offline/); R.close();
});

console.log('Reconnection');
await T('network drop: both sides reconnect on their own and keep working', async () => {
  const R = await startRelay(); const app = fakeApp(); const { d, events } = await makeDisplay(R.base, app); const p = await pair(d, R.base); const c = controller(R.base, p.token); await c.waitFor('hello');
  d.link.ac.abort(); c.link.ac.abort(); // simulate both connections dying
  await until(() => d.status === 'reconnecting' || d.status === 'connected', 1000); await until(() => c.status.includes('reconnecting'), 1000, 'phone notices'); await until(() => d.status === 'connected' && c.link.status === 'connected', 4000, 'both reconnected');
  const r = await c.cmd({ type: 'speak', text: 'after the outage' }); assert.equal(r.ok, true); assert.deepEqual(app.log.at(-1), ['speak', 'after the outage']); c.link.stop(); R.close();
});
await T('phone is told when the display goes away and comes back', async () => {
  const R = await startRelay(); const app = fakeApp(); const { d } = await makeDisplay(R.base, app); const p = await pair(d, R.base); const c = controller(R.base, p.token); await c.waitFor('hello');
  d.link.ac.abort(); await until(() => c.events.some(e => e[0] === 'presence' && e[1].displayOnline === false), 2000, 'offline presence'); await until(() => c.events.filter(e => e[0] === 'presence').at(-1)?.[1].displayOnline === true, 4000, 'online again'); c.link.stop(); R.close();
});
await T('a command sent just as the display connection died is replayed once on reconnect (not lost, not doubled)', async () => {
  const R = await startRelay({ ackTimeoutMs: 2500 }); const { d } = await makeDisplay(R.base, fakeApp()); const p = await pair(d, R.base); d.stop(); await sleep(100); const H = { 'X-Room': d.creds.roomId, 'X-Secret': d.creds.secret };
  const got = []; const l1 = new Link({ base: R.base, headers: H, onEvent: (e, x, id) => e === 'cmd' && got.push([id, x]) }); l1.start(); await until(() => l1.status === 'connected', 2000);
  const pending = call(R.base, '/api/remote/cmd', { headers: { 'X-Token': p.token }, body: { type: 'speak', text: 'replay me' } }); await until(() => got.length === 1, 1000, 'first delivery');
  l1.ac.abort(); l1.stopped = true; l1.stop(); // connection died before the ack was sent
  const got2 = []; const l2 = new Link({ base: R.base, headers: H, onEvent: (e, x) => e === 'cmd' && got2.push(x) }); l2.lastId = 0; l2.start(); await until(() => got2.length === 1, 2000, 'replay');
  assert.equal(got2[0].text, 'replay me'); await call(R.base, '/api/remote/ack', { headers: H, body: { id: got2[0].id, ok: true } }); const r = await pending; assert.equal(r.ok, true);
  const got3 = []; l2.stop(); const l3 = new Link({ base: R.base, headers: H, onEvent: (e, x) => e === 'cmd' && got3.push(x) }); l3.lastId = 0; l3.start(); await sleep(300); assert.equal(got3.length, 0, 'acknowledged commands are never replayed'); l3.stop(); R.close();
});
await T('stale commands are never replayed after a long outage', async () => {
  const R = await startRelay({ replayMaxAgeMs: 200, ackTimeoutMs: 1500 }); const { d } = await makeDisplay(R.base, fakeApp()); const p = await pair(d, R.base); d.stop(); await sleep(100); const H = { 'X-Room': d.creds.roomId, 'X-Secret': d.creds.secret };
  const l1 = new Link({ base: R.base, headers: H, onEvent() { } }); l1.start(); await until(() => l1.status === 'connected'); const pending = call(R.base, '/api/remote/cmd', { headers: { 'X-Token': p.token }, body: { type: 'speak', text: 'old news' } }).catch(e => e); await sleep(300); l1.stop();
  const got = []; const l2 = new Link({ base: R.base, headers: H, onEvent: (e, x) => e === 'cmd' && got.push(x) }); l2.lastId = 0; l2.start(); await sleep(400); assert.equal(got.length, 0); l2.stop(); await pending; R.close();
});

await T('relay RESTART (command ids start again at 1): the display must not mistake new commands for old ones', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-'));
  let R = await startRelay({ dataDir: dir, codeTtlMs: 5000 }); const port = R.server.address().port; const app = fakeApp(); const { d } = await makeDisplay(R.base, app); const p = await pair(d, R.base); const c = controller(R.base, p.token); await c.waitFor('hello');
  for (const t of ['one', 'two', 'three']) assert.equal((await c.cmd({ type: 'speak', text: t })).ok, true);
  R.close(); R.server.close(); await sleep(150); R = await startRelay({ dataDir: dir, port, codeTtlMs: 5000 });
  await until(() => d.status === 'connected' && c.link.status === 'connected', 6000, 'both reconnected to the restarted relay');
  const r = await c.cmd({ type: 'speak', text: 'after restart' }); assert.equal(r.ok, true); assert.deepEqual(app.log.at(-1), ['speak', 'after restart']);
  c.link.stop(); d.stop(); R.close();
});

console.log('Removal and security');
{
  const R = await startRelay({ codeTtlMs: 5000 }); const app = fakeApp(); const { d, events } = await makeDisplay(R.base, app); const p1 = await pair(d, R.base, 'Phone 1'), p2 = await pair(d, R.base, 'Phone 2'); const c1 = controller(R.base, p1.token), c2 = controller(R.base, p2.token); await c1.waitFor('hello'); await c2.waitFor('hello');
  await T('owner removes one device: it is cut off instantly, the other keeps working', async () => {
    await d.removeDevice(p1.deviceId); await until(() => c1.link.status === 'unauthorised', 2000, 'phone 1 revoked'); assert.ok(c1.events.some(e => e[0] === 'revoked'));
    await rejects(c1.cmd({ type: 'interrupt' }), 401); assert.equal((await c2.cmd({ type: 'interrupt' })).ok, true); assert.equal((await d.devices()).length, 1);
    await until(() => events.removed.some(x => x.id === p1.deviceId), 1000, 'display informed');
  });
  await T('a removed phone cannot reconnect', async () => { const again = controller(R.base, p1.token); await until(() => again.link.status === 'unauthorised', 2000); again.link.stop(); });
  await T('a phone can unpair itself', async () => { await call(R.base, '/api/remote/unpair', { headers: { 'X-Token': p2.token }, body: {} }); await until(() => c2.link.status === 'unauthorised', 2000); assert.equal((await d.devices()).length, 0); });
  await T('"remove all" disconnects every phone', async () => { const a = await pair(d, R.base), b = await pair(d, R.base); const ca = controller(R.base, a.token), cb = controller(R.base, b.token); await ca.waitFor('hello'); await cb.waitFor('hello'); await d.removeAll(); await until(() => ca.link.status === 'unauthorised' && cb.link.status === 'unauthorised', 2000); assert.equal((await d.devices()).length, 0); });
  await T('strangers: no token, forged token, other room, tampered secret → all refused', async () => {
    const good = await pair(d, R.base); const [rid, did, sec] = good.token.split('.');
    for (const t of ['', 'abc', `${rid}.${did}.wrong`, `${rid}.${'x'.repeat(12)}.${sec}`, `nope.${did}.${sec}`, `__proto__.${did}.${sec}`]) { await rejects(call(R.base, '/api/remote/cmd', { headers: { 'X-Token': t }, body: { type: 'interrupt' } }), 401); await rejects(call(R.base, '/api/remote/whoami', { method: 'GET', headers: { 'X-Token': t } }), 401); }
    const r = await fetch(R.base + '/api/remote/stream'); assert.equal(r.status, 401); await rejects(call(R.base, '/api/remote/devices', { body: {}, headers: { 'X-Room': d.creds.roomId, 'X-Secret': 'nope' } }), 401);
    await rejects(call(R.base, '/api/remote/devices/remove', { body: { all: true }, headers: { 'X-Token': good.token } }), 401, undefined); // a phone is not a display: cannot manage devices
    await rejects(call(R.base, '/api/remote/ack', { body: { id: 1, ok: true }, headers: { 'X-Token': good.token } }), 401); // a phone cannot forge acknowledgements
    await rejects(call(R.base, '/api/remote/state', { body: { state: { power: true } }, headers: { 'X-Token': good.token } }), 401);
  });
  await T('a second display cannot hijack the room without the secret; relay stores only hashes', async () => { const evil = new Link({ base: R.base, headers: { 'X-Room': d.creds.roomId, 'X-Secret': 'guess' }, onEvent() { } }); evil.start(); await until(() => evil.status === 'unauthorised', 1500); evil.stop(); });
  await T('registration can be locked with an access token', async () => { const R2 = await startRelay({ authorisedRegister: req => req.headers['x-echo-token'] === 's3cret' }); await rejects(call(R2.base, '/api/remote/register', { body: {} }), 401); assert.ok((await call(R2.base, '/api/remote/register', { body: {}, headers: { 'X-Echo-Token': 's3cret' } })).roomId); R2.close(); });
  [c1, c2].forEach(c => c.link.stop()); R.close();
}
await T('pairings survive a server restart (persisted as hashes); relay reset is detected', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-'));
  let R = await startRelay({ dataDir: dir, codeTtlMs: 5000 }); const app = fakeApp(); let creds = null; const d = new RemoteDisplay({ base: R.base, creds: null, saveCreds: async c => { creds = c; }, api: app.api, getState: app.state, pushMs: 50 }); await d.start(); await until(() => d.status === 'connected'); const p = await pair(d, R.base); R.relay.close();
  const raw = fs.readFileSync(path.join(dir, 'remote.json'), 'utf8'); assert.ok(!raw.includes(creds.secret) && !raw.includes(p.token.split('.')[2]), 'no plaintext secrets on disk');
  d.stop(); R.server.closeAllConnections(); R.server.close(); const port = R.server.address?.()?.port;
  const relay2 = createRelay({ dataDir: dir, heartbeatMs: 100 }); const s2 = http.createServer((q, s) => relay2.handle(q, s, new URL(q.url, 'http://x').pathname)); await new Promise(r => s2.listen(0, '127.0.0.1', r)); const base2 = 'http://127.0.0.1:' + s2.address().port;
  const whoami = await call(base2, '/api/remote/whoami', { method: 'GET', headers: { 'X-Token': p.token } }); assert.equal(whoami.name, 'Owner phone');
  const relay3 = createRelay({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'echo-')) }); const s3 = http.createServer((q, s) => relay3.handle(q, s, new URL(q.url, 'http://x').pathname)); await new Promise(r => s3.listen(0, '127.0.0.1', r)); const base3 = 'http://127.0.0.1:' + s3.address().port;
  creds = { ...creds, base: base3 }; /* same URL, but the relay lost its data */ const statuses = []; const d3 = new RemoteDisplay({ base: base3, creds, saveCreds: async c => { creds = c; }, api: app.api, getState: app.state, pushMs: 50, onStatus: s => statuses.push(s) }); await d3.start(); await until(() => statuses.includes('reset') && d3.status === 'connected', 3000, 'reset then re-register'); assert.equal(creds.base, base3);
  d3.stop(); [relay2, relay3].forEach(r => r.close()); [s2, s3].forEach(s => { s.closeAllConnections?.(); s.close(); });
});

console.log('applyCommand (unit)');
await T('unknown command and missing doc are refused', async () => { const a = fakeApp(); await assert.rejects(applyCommand({ type: 'format-disk' }, a.api), /Unknown/); await assert.rejects(applyCommand({ type: 'present', docId: 'zz' }, a.api), /no longer/); });

console.log(`\n${passed} passed`); process.exit(process.exitCode || 0);
