// PROJECT ECHO — shared remote-control client (runs in browsers and in Node for tests).
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export async function call(base, path, { method = 'POST', headers = {}, body, signal, timeoutMs = 15000, fetchImpl } = {}) {
  const f = fetchImpl || globalThis.fetch.bind(globalThis);
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs); signal && signal.addEventListener('abort', () => ac.abort(), { once: true });
  try {
    const r = await f(base.replace(/\/$/, '') + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined, signal: ac.signal });
    let j = null; try { j = await r.json(); } catch { }
    if (!r.ok) throw new HttpError(r.status, (j && j.error) || 'HTTP ' + r.status);
    return j;
  } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(0, e.name === 'AbortError' ? 'No response from the server' : 'Cannot reach the server (' + (e.message || e) + ')'); }
  finally { clearTimeout(t); }
}

// Long-lived Server-Sent-Events stream over fetch (so credentials go in headers, not the URL).
// Reconnects with backoff and resumes with Last-Event-ID. Never pretends: status reflects reality.
export class Link {
  constructor({ base, headers, onEvent, onStatus, silenceMs = 50000, minBackoff = 500, maxBackoff = 15000, fetchImpl }) {
    Object.assign(this, { base: base.replace(/\/$/, ''), headers, onEvent, onStatus, silenceMs, minBackoff, maxBackoff });
    this.f = fetchImpl || globalThis.fetch.bind(globalThis); this.lastId = null; this.stopped = true; this.status = 'stopped'; this.attempt = 0; this.ac = null; this.watch = null; this.retryT = null;
  }
  _set(s, info) { if (this.status !== s) { this.status = s; } this.onStatus && this.onStatus(s, info); }
  start() { if (!this.stopped) return; this.stopped = false; this.attempt = 0; this._connect(); }
  stop() { this.stopped = true; clearTimeout(this.retryT); clearTimeout(this.watch); this.ac && this.ac.abort(); this._set('stopped'); }
  _arm() { clearTimeout(this.watch); this.watch = setTimeout(() => { this.ac && this.ac.abort(); }, this.silenceMs); }
  async _connect() {
    if (this.stopped) return; this._set(this.attempt ? 'reconnecting' : 'connecting'); const ac = this.ac = new AbortController(); let fatal = false;
    try {
      const r = await this.f(this.base + '/api/remote/stream', { headers: { ...this.headers, ...(this.lastId != null ? { 'Last-Event-ID': String(this.lastId) } : {}) }, signal: ac.signal });
      if (r.status === 401 || r.status === 403 || r.status === 410) { fatal = true; this.stopped = true; this._set('unauthorised', { status: r.status }); return; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      this._arm(); const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
      for (; ;) {
        const { value, done } = await rd.read(); if (done) break; this._arm(); buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let i; while ((i = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2); this._block(block); if (this.stopped) return; }
      }
    } catch (e) { if (this.stopped) return; }
    clearTimeout(this.watch); if (fatal || this.stopped) return;
    this.attempt++; this._set('reconnecting'); const d = Math.min(this.maxBackoff, this.minBackoff * 2 ** Math.min(this.attempt - 1, 6)) * (0.7 + Math.random() * .6); this.retryT = setTimeout(() => this._connect(), d);
  }
  _block(b) {
    let ev = 'message', id = null; const data = []; for (const line of b.split('\n')) { if (!line || line[0] === ':') continue; const k = line.indexOf(':'); const f = k < 0 ? line : line.slice(0, k), v = k < 0 ? '' : line.slice(k + 1).replace(/^ /, ''); if (f === 'event') ev = v; else if (f === 'data') data.push(v); else if (f === 'id') id = v; }
    if (!data.length) return; let obj; try { obj = JSON.parse(data.join('\n')); } catch { return; }
    if (id != null && /^\d+$/.test(id)) this.lastId = +id;
    if (ev === 'hello') { if (obj.epoch) { if (this.epoch && this.epoch !== obj.epoch) this.lastId = null; this.epoch = obj.epoch; } this.attempt = 0; this._set('connected', obj); }
    if (ev === 'revoked') { this.stopped = true; this.ac && this.ac.abort(); this._set('unauthorised', { status: 410, reason: obj.reason }); }
    this.onEvent && this.onEvent(ev, obj, id);
  }
}
