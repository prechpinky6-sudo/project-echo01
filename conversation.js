// PROJECT ECHO — conversation orchestrator (no browser dependencies, so it can be unit-tested in Node).
// One brain, one turn at a time. The user can interrupt (barge-in) at any moment.

export class Emitter {
  constructor() { this._h = {}; }
  on(e, f) { (this._h[e] || (this._h[e] = [])).push(f); return this; }
  emit(e, ...a) { (this._h[e] || []).forEach(f => { try { f(...a); } catch (err) { console.error(err); } }); }
}

const words = s => (String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[\p{L}\p{N}']+/gu) || []);
export const overlap = (a, b) => { const A = words(a), B = new Set(words(b)); return A.length ? A.filter(w => B.has(w)).length / A.length : 0; };
const CMD = new Set(['stop', 'wait', 'no', 'hold', 'sorry', 'actually', 'pause', 'enough', 'cancel', 'hang', 'quiet', 'shush']);

// Is `heard` the user talking, or the hologram's own voice coming back through the microphone?
export function isUserSpeech(heard, spoken, { minForeign = 2, minRatio = 0 } = {}) {
  const hw = words(heard); if (!hw.length) return false; if (!spoken) return true;
  const sw = new Set(words(spoken)); const foreign = hw.filter(w => !sw.has(w));
  if (hw.some(w => CMD.has(w) && !sw.has(w))) return true;
  return foreign.length >= minForeign && foreign.length / hw.length >= minRatio;
}

export const stripMarkers = t => String(t).replace(/\[\[[^\]]*\]\]/g, '').replace(/\[\[[^\]]*$/, '').replace(/\s+/g, ' ').trim();

// Splits a streamed reply into speakable sentences and pulls out [[TAG: ...]] control markers.
const ABBR = /\b(mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|no|inc|ltd)\.$/i;
export class SpeechChunker {
  constructor() { this.buf = ''; this.text = ''; this.first = true; }
  push(d) {
    this.buf += d; const ev = [];
    for (; ;) {
      const i = this.buf.indexOf('[[');
      if (i < 0) { this.text += this.buf; this.buf = ''; break; }
      const j = this.buf.indexOf(']]', i);
      if (j < 0) { if (this.buf.length - i > 120) { this.text += this.buf.slice(0, i + 2); this.buf = this.buf.slice(i + 2); continue; } this.text += this.buf.slice(0, i); this.buf = this.buf.slice(i); break; }
      this.text += this.buf.slice(0, i); const raw = this.buf.slice(i + 2, j).trim(); this.buf = this.buf.slice(j + 2);
      this._sentences(ev); ev.push({ type: 'marker', raw });
    }
    this._sentences(ev); return ev;
  }
  flush() { const ev = []; this.text += this.buf; this.buf = ''; const s = this.text.trim(); this.text = ''; if (s) ev.push({ type: 'sentence', text: s }); return ev; }
  _end(t) {
    const re = /[.!?…]+["')\]”’]*(\s+)|[。！？]+|\n+/g; let m;
    while ((m = re.exec(t))) {
      const idx = m.index + m[0].length, head = t.slice(0, m.index + m[0].replace(/\s+$/, '').length);
      if (/^[.!?…]/.test(m[0]) && (ABBR.test(head) || /(^|\s)[A-Za-z0-9]\.$/.test(head))) continue;
      return idx;
    }
    if (this.first && t.length >= 60) { const c = t.lastIndexOf(', ', 120); if (c >= 40) return c + 2; } // start speaking sooner
    return -1;
  }
  _sentences(ev) {
    let k; while ((k = this._end(this.text)) !== -1) { const s = this.text.slice(0, k).trim(); this.text = this.text.slice(k); if (s) { ev.push({ type: 'sentence', text: s }); this.first = false; } }
  }
}
export function splitSentences(text) { const c = new SpeechChunker(); return [...c.push(text), ...c.flush()].filter(e => e.type === 'sentence').map(e => e.text); }

export class Conversation extends Emitter {
  constructor({ ear, voice, brain, buildMessages, pauseMs = 800, interimIdleMs = 1300, bargeMinWords = 2, maxHistory = 24, mergeWindowMs = 4000, now = () => Date.now() }) {
    super(); Object.assign(this, { ear, voice, brain, buildMessages, pauseMs, interimIdleMs, bargeMinWords, maxHistory, mergeWindowMs, now });
    this.state = 'idle'; this.micOn = false; this.handsFree = true; this.history = []; this.pending = ''; this.partial = ''; this.timer = null; this.cur = null; this.seq = 0; this.lastCommit = null;
    ear.on('interim', t => this._interim(t)); ear.on('final', t => this._final(t)); ear.on('speechstart', () => this._speechStart()); ear.on('error', (m, c) => this.emit('error', m, c));
    voice.on('start', text => { const c = this.cur; if (c) { c.spoken.push(text); this._set('speaking'); } });
  }
  _set(s) { if (this.state !== s) { this.state = s; this.emit('state', s); } }
  _idle() { return this.micOn ? 'listening' : 'idle'; }
  busy() { return this.state === 'thinking' || this.state === 'speaking' || !!this.voice.speaking; }
  start(handsFree = true) { this.handsFree = handsFree; this.micOn = true; this.ear.start(); if (!this.busy()) this._set('listening'); }
  stopMic() { this.micOn = false; clearTimeout(this.timer); this.timer = null; this.pending = this.partial = ''; this.ear.stop(); if (this.state === 'listening') this._set('idle'); }
  reset() { this.interrupt('reset'); this.history = []; this.lastCommit = null; this.pending = this.partial = ''; }

  _recent() { return this.voice.recentText ? this.voice.recentText() : ''; }
  _speechStart() { if (this.busy()) this.interrupt('voice'); this.emit('hearing'); }
  _interim(t) {
    t = String(t).trim(); if (!t) return;
    const recent = this._recent(), lc = this.lastCommit;
    if (this.state === 'thinking' && this.cur && !this.cur.spoken.length && !this.voice.speaking && lc && this.now() - lc.t < this.mergeWindowMs) { this._takeBack(t); }
    else if (this.busy()) { if (!isUserSpeech(t, recent, { minForeign: this.bargeMinWords })) return; this.interrupt('speech'); }
    else if (recent && !isUserSpeech(t, recent, { minForeign: this.bargeMinWords })) return; // echo tail just after speaking
    this.partial = t; this.emit('hearing'); this.emit('interim', (this.pending + ' ' + t).trim()); this._arm(this.interimIdleMs);
  }
  _final(t) {
    t = String(t).trim(); if (!t) return; const recent = this._recent(), lc = this.lastCommit;
    if (lc && lc.fromInterim && this.now() - lc.t < 6000 && overlap(t, lc.text) >= .8 && overlap(lc.text, t) >= .6) return; // late final of an utterance we already acted on
    if (recent && !isUserSpeech(t, recent, { minForeign: 1, minRatio: .5 })) return; // the hologram hearing itself
    if (this.state === 'thinking' && this.cur && !this.cur.spoken.length && !this.voice.speaking && lc && this.now() - lc.t < this.mergeWindowMs) this._takeBack(t);
    else if (this.busy()) this.interrupt('speech');
    this.partial = ''; this.pending = (this.pending + ' ' + t).trim(); this.emit('hearing'); this.emit('interim', this.pending); this._arm(this.pauseMs);
  }
  _arm(ms) { clearTimeout(this.timer); this.timer = setTimeout(() => this._commit(), ms); }
  _commit() {
    const text = (this.pending + ' ' + this.partial).trim(), fromInterim = !!this.partial && !this.pending; this.pending = this.partial = ''; this.timer = null; if (!text) return;
    this.lastCommit = { text, t: this.now(), fromInterim }; if (!this.handsFree) { this.micOn = false; this.ear.stop(); } this._turn(text);
  }
  // The user kept talking right after we committed their sentence, before any answer was spoken: take the turn back and merge.
  _takeBack(next) {
    const c = this.cur, lc = this.lastCommit; if (c) { c.interrupted = true; c.ac.abort(); this.cur = null; } this.voice.cancel();
    if (this.history.length && this.history[this.history.length - 1].role === 'user') this.history.pop();
    this.pending = overlap(lc.text, next) >= .6 ? '' : lc.text; this.lastCommit = null; this._set(this._idle()); this.emit('retract');
  }
  interrupt(src = 'speech') {
    if (!this.busy()) return false; const c = this.cur;
    if (c) { c.interrupted = true; c.ac.abort(); const spoken = c.spoken.join(' ').trim(); if (spoken) this.history.push({ role: 'assistant', content: spoken + ' [interrupted by the user]' }); this.cur = null; }
    this.voice.cancel(); this._set(this._idle()); this.emit('barge', src); return true;
  }
  submit(text) { text = String(text).trim(); if (!text) return Promise.resolve(); if (this.busy()) this.interrupt('typed'); clearTimeout(this.timer); this.pending = this.partial = ''; this.lastCommit = null; return this._turn(text); }

  async _turn(text) {
    this.history.push({ role: 'user', content: text }); if (this.history.length > this.maxHistory) this.history.splice(0, this.history.length - this.maxHistory);
    this.emit('user', text);
    const cur = this.cur = { id: ++this.seq, ac: new AbortController(), spoken: [], full: '', interrupted: false }; this._set('thinking');
    const chunker = new SpeechChunker();
    const handle = evs => { for (const e of evs) { if (cur.interrupted) return; if (e.type === 'sentence') this.voice.enqueue(e.text); else this.emit('marker', e.raw); } };
    try {
      const msgs = await this.buildMessages(this.history);
      const full = await this.brain.stream(msgs, { signal: cur.ac.signal, onDelta: d => { if (cur.interrupted) return; cur.full += d; handle(chunker.push(d)); }, onMeta: m => this.emit('meta', m) });
      if (cur.interrupted) return; handle(chunker.flush()); await this.voice.whenIdle(); if (cur.interrupted || this.cur !== cur) return;
      const reply = stripMarkers(full || cur.full); this.history.push({ role: 'assistant', content: reply }); this.cur = null; this._set(this._idle()); this.emit('done', reply);
    } catch (e) {
      if (cur.interrupted || e.name === 'AbortError') return;
      if (this.cur === cur) { this.cur = null; this.voice.cancel(); if (this.history.length && this.history[this.history.length - 1].role === 'user') this.history.pop(); this._set(this._idle()); this.emit('error', e.message || String(e)); }
    }
  }
}
