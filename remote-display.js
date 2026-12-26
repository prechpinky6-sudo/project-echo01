// PROJECT ECHO — display-side remote control (the device that shows ECHO).
// Pure logic: all app behaviour comes in through `api`, so it is testable without a browser/3D.
import { Link, call, HttpError } from './remote-client.js';

export const DEFAULT_PERMS = { power: true, speak: true, present: true, mode: true };
const clip = (s, n) => String(s || '').slice(0, n);

// Execute one command. Throws Error(message) for anything that must be refused — the message goes back to the owner's phone.
export async function applyCommand(c, api, perms = DEFAULT_PERMS) {
  const allow = k => { if (perms[k] === false) throw new Error('Not allowed: the owner disabled this on the display'); };
  const needOn = () => { if (!api.isOn()) throw new Error('ECHO is stopped — press Start first'); };
  switch (c.type) {
    case 'interrupt': api.interrupt(); return { interrupted: true };                 // always allowed (safety)
    case 'stop': allow('power'); api.power(false); return { power: false };
    case 'start': allow('power'); api.power(true); return { power: true };
    case 'speak': allow('speak'); needOn(); if (!clip(c.text, 1500).trim()) throw new Error('Nothing to say'); api.speak(clip(c.text, 1500)); return { speaking: true };
    case 'instruct':
      allow('speak'); needOn(); if (api.mode() !== 'ai') throw new Error('Instructions go to the AI — switch to AI Digital Presence first');
      if (!clip(c.text, 1500).trim()) throw new Error('Nothing to send'); api.instruct(clip(c.text, 1500)); return { sent: true };
    case 'mode': allow('mode'); needOn(); if (c.mode !== 'ai' && c.mode !== 'live') throw new Error('Unknown mode'); api.setMode(c.mode); return { mode: c.mode };
    case 'present': {
      allow('present'); needOn(); const d = api.docs().find(x => x.id === c.docId); if (!d) throw new Error('That document is no longer on the display');
      api.present(c.docId); return { presenting: d.name };
    }
    case 'pres': {
      allow('present'); const p = api.presentation(); if (!p) throw new Error('No presentation is running'); api.presAction(c.action);
      return { action: c.action };
    }
    default: throw new Error('Unknown command');
  }
}

export class RemoteDisplay {
  // opts: { base, creds, saveCreds(creds|null), api, getPerms(), getState(), accessToken, onStatus(s,info), onDevices(), onPaired(dev), onRemoved(dev), pushMs, fetchImpl }
  constructor(o) {
    Object.assign(this, o); this.status = 'off'; this.link = null; this.handled = new Set(); this.lastSent = ''; this.lastPush = 0; this.timer = null; this.pushMs = o.pushMs ?? 700;
    this.f = o.fetchImpl;
  }
  _h() { return { 'X-Room': this.creds.roomId, 'X-Secret': this.creds.secret }; }
  _call(path, body, extra = {}) { return call(this.base, path, { headers: this._h(), body: body ?? {}, fetchImpl: this.f, ...extra }); }
  _set(s, info) { this.status = s; this.onStatus && this.onStatus(s, info); }

  async start() {
    this.stop(true); if (!this.base) return this._set('off');
    if (!this.creds || this.creds.base !== this.base) {
      try {
        const r = await call(this.base, '/api/remote/register', { body: {}, headers: this.accessToken ? { 'X-Echo-Token': this.accessToken } : {}, fetchImpl: this.f });
        this.creds = { base: this.base, roomId: r.roomId, secret: r.secret }; await this.saveCreds(this.creds);
      } catch (e) { return this._set('error', { message: e.message }); }
    }
    this.link = new Link({
      base: this.base, headers: this._h(), fetchImpl: this.f, silenceMs: this.silenceMs ?? 50000,
      onStatus: (s, info) => {
        if (s === 'unauthorised' && info.status !== 410) { // relay forgot us (restart without disk) → start fresh, owner must re-pair
          this.creds = null; this.saveCreds(null); this._set('reset', { message: 'The relay was reset. Paired phones must be paired again.' }); setTimeout(() => this.start(), 100); return;
        }
        this._set(s, info);
        if (s === 'connected') { this.lastSent = ''; this.push(); }
      },
      onEvent: (ev, d) => this._event(ev, d)
    });
    this.link.start(); this.timer = setInterval(() => this.push(), this.pushMs); this.timer.unref?.();
  }
  stop(quiet) { clearInterval(this.timer); this.timer = null; this.link && this.link.stop(); this.link = null; if (!quiet) this._set('off'); }

  _event(ev, d) {
    if (ev === 'cmd') return this._cmd(d);
    if (ev === 'device-added') { this.onPaired && this.onPaired(d); this.onDevices && this.onDevices(); }
    if (ev === 'device-removed' || ev === 'hello') { ev === 'device-removed' && this.onRemoved && this.onRemoved(d); this.onDevices && this.onDevices(d.devices); }
    if (ev === 'device-online') this.onDevices && this.onDevices();
    if (ev === 'replaced') this._set('replaced', { message: 'ECHO was opened on another display with the same identity' });
  }
  async _cmd(c) {
    const key = (c.epoch || '') + ':' + c.id; if (this.handled.has(key)) return; this.handled.add(key); if (this.handled.size > 200) this.handled.delete(this.handled.values().next().value);
    let ok = true, error, result; try { result = await applyCommand(c, this.api, this.getPerms ? this.getPerms() : DEFAULT_PERMS); } catch (e) { ok = false; error = e.message || String(e); }
    try { await this._call('/api/remote/ack', { id: c.id, ok, error, result }); } catch { /* the phone will see a timeout instead of a false success */ }
    this.push(true);
  }
  async push(force) {
    if (!this.link || this.link.status !== 'connected') return; const s = JSON.stringify(this.getState()); const now = Date.now();
    if (!force && s === this.lastSent && now - this.lastPush < 15000) return; this.lastSent = s; this.lastPush = now;
    try { await this._call('/api/remote/state', { state: JSON.parse(s) }); } catch { this.lastSent = ''; }
  }

  // ----- owner actions (the app must have authenticated the owner before calling these) -----
  async createCode() { return this._call('/api/remote/pair/code', {}); }
  async cancelCode() { return this._call('/api/remote/pair/cancel', {}); }
  async devices() { return (await this._call('/api/remote/devices', {})).devices; }
  async removeDevice(id) { return this._call('/api/remote/devices/remove', { deviceId: id }); }
  async removeAll() { return this._call('/api/remote/devices/remove', { all: true }); }
}
export { HttpError };
