// Run: node test-conversation.mjs   — exercises the barge-in logic with simulated microphone, voice and AI.
import { Conversation, Emitter, SpeechChunker, splitSentences, isUserSpeech, stripMarkers } from './conversation.js';
import assert from 'node:assert/strict';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const T = async (name, fn) => { try { await fn(); passed++; console.log('  ✔', name); } catch (e) { console.log('  ✘', name, '\n     ', e.message); process.exitCode = 1; } };

class FakeEar extends Emitter { start() { this.on_ = true; } stop() { this.on_ = false; } }
class FakeVoice extends Emitter {
  constructor(msPerSentence = 120) { super(); this.ms = msPerSentence; this.q = []; this.speaking = false; this.gen = 0; this.idle = []; this.spoken = []; this.cancelled = 0; this._recent = ''; this._lastEnd = 0; }
  enqueue(t) { this.q.push(t); this._pump(); }
  cancel() { this.gen++; this.q = []; if (this.speaking) this.cancelled++; this.speaking = false; this._res && this._res(); this._flush(); }
  recentText() { return this.speaking || Date.now() - this._lastEnd < 400 ? this._recent : ''; }
  whenIdle() { return !this.speaking && !this.q.length ? Promise.resolve() : new Promise(r => this.idle.push(r)); }
  _flush() { const a = this.idle; this.idle = []; a.forEach(r => r()); }
  async _pump() {
    if (this.pumping) return; this.pumping = true; const g = this.gen;
    while (this.q.length && g === this.gen) { const t = this.q.shift(); this.speaking = true; this._recent = (this._recent + ' ' + t).split(' ').slice(-40).join(' '); this.spoken.push(t); this.emit('start', t); await new Promise(r => { this._res = r; setTimeout(r, this.ms); }); }
    if (g === this.gen) { this.speaking = false; this._lastEnd = Date.now(); this._flush(); } this.pumping = false; if (this.q.length) this._pump();
  }
}
class FakeBrain {
  constructor(script, startDelay = 0) { this.script = script; this.calls = []; this.aborted = 0; this.startDelay = startDelay; }
  async stream(msgs, { signal, onDelta }) {
    this.calls.push(JSON.parse(JSON.stringify(msgs))); if (this.startDelay) await sleep(this.startDelay); const r = typeof this.script === 'function' ? this.script(msgs) : this.script; if (r instanceof Error) throw r; let full = '';
    for (const tok of r.match(/.{1,7}/gs)) { if (signal.aborted) { this.aborted++; throw Object.assign(new Error('aborted'), { name: 'AbortError' }); } await sleep(8); full += tok; onDelta(tok); }
    return full;
  }
}
const make = (brainScript, opts = {}) => {
  const ear = new FakeEar(), voice = new FakeVoice(opts.ms), brain = new FakeBrain(brainScript, opts.startDelay || 0), events = [];
  const c = new Conversation({ ear, voice, brain, buildMessages: async h => [{ role: 'system', content: 'sys' }, ...h], pauseMs: 60, interimIdleMs: 150, mergeWindowMs: 400, ...opts });
  ['state', 'barge', 'error', 'done', 'user', 'retract'].forEach(e => c.on(e, (...a) => events.push([e, ...a])));
  return { ear, voice, brain, c, events };
};
const LONG = 'The capital of France is Paris. It sits on the river Seine. It has about two million residents. Many tourists visit every year.';

console.log('Chunker');
await T('splits sentences, keeps abbreviations and decimals', () => { assert.deepEqual(splitSentences('Dr. Smith paid 3.14 dollars. Then he left! Really?'), ['Dr. Smith paid 3.14 dollars.', 'Then he left!', 'Really?']); });
await T('extracts markers split across deltas and never speaks them', () => {
  const c = new SpeechChunker(); const ev = []; for (const d of ['[[EXPR:sm', 'ile]] Hello the', 're. How are you? [[ACT:face_', 'user]]']) ev.push(...c.push(d)); ev.push(...c.flush());
  assert.deepEqual(ev.map(e => e.raw || e.text), ['EXPR:smile', 'Hello there.', 'How are you?', 'ACT:face_user']); assert.equal(stripMarkers('Hi [[EXPR:x]] there [[AC'), 'Hi there');
});
await T('echo filter: own words are echo, new words are the user', () => {
  assert.equal(isUserSpeech('the capital of France', 'The capital of France is Paris'), false);
  assert.equal(isUserSpeech('no that is wrong', 'The capital of France is Paris'), true);
  assert.equal(isUserSpeech('stop', 'The capital of France is Paris'), true);
  assert.equal(isUserSpeech('Paris', 'The capital of France is Paris'), false);
});

console.log('Conversation');
await T('normal turn: speech → pause → AI → spoken → back to listening', async () => {
  const { ear, voice, c, events } = make(LONG); c.start(); ear.emit('final', 'what is the capital of France'); await sleep(700);
  assert.equal(voice.spoken.length, 4); assert.equal(c.state, 'listening'); assert.deepEqual(c.history.map(h => h.role), ['user', 'assistant']);
  assert.ok(events.some(e => e[0] === 'done')); assert.deepEqual(events.filter(e => e[0] === 'state').map(e => e[1]), ['listening', 'thinking', 'speaking', 'listening']);
});
await T('pauses are merged: two fragments become ONE question', async () => {
  const { ear, brain, c } = make('Sure.'); c.start(); ear.emit('final', 'what is'); await sleep(30); ear.emit('final', 'the weather like'); await sleep(400);
  assert.equal(brain.calls.length, 1); assert.equal(brain.calls[0].at(-1).content, 'what is the weather like');
});
await T('BARGE-IN by speech: stops audio, cancels reply, answers the latest input', async () => {
  const { ear, voice, brain, c, events } = make(m => /Berlin|Germany/.test(m.at(-1).content) ? 'Berlin is the capital of Germany.' : LONG);
  c.start(); ear.emit('final', 'tell me about France'); await sleep(250); assert.equal(c.state, 'speaking');
  const t0 = Date.now(); ear.emit('interim', 'no wait I meant Germany'); assert.equal(c.state, 'listening', 'state flips immediately'); assert.ok(Date.now() - t0 < 20);
  assert.equal(voice.speaking, false); assert.ok(voice.cancelled >= 1); assert.ok(events.some(e => e[0] === 'barge' && e[1] === 'speech'));
  const spokenBefore = voice.spoken.length; ear.emit('final', 'no wait I meant Germany'); await sleep(700);
  assert.equal(voice.spoken.length, spokenBefore + 1, 'old answer must NOT continue'); assert.equal(voice.spoken.at(-1), 'Berlin is the capital of Germany.');
  const last = brain.calls.at(-1); assert.ok(last.some(m => m.role === 'assistant' && m.content.includes('[interrupted by the user]')), 'brain is told it was interrupted');
  assert.equal(last.at(-1).content, 'no wait I meant Germany'); assert.equal(c.state, 'listening');
});
await T('BARGE-IN by voice-activity (no words needed) stops audio instantly', async () => {
  const { ear, voice, c } = make(LONG); c.start(); ear.emit('final', 'tell me something'); await sleep(250); assert.equal(voice.speaking, true);
  ear.emit('speechstart'); assert.equal(voice.speaking, false); assert.equal(c.state, 'listening');
});
await T('barge-in during THINKING (before any audio) aborts the model request', async () => {
  const { ear, brain, c } = make(LONG, { startDelay: 500 }); c.start(); ear.emit('final', 'long question please'); await sleep(200); assert.equal(c.state, 'thinking'); ear.emit('speechstart'); await sleep(450);
  assert.ok(brain.aborted >= 1); assert.equal(c.state, 'listening');
});
await T('does NOT interrupt itself on its own echo (final or interim)', async () => {
  const { ear, voice, c, events } = make(LONG, { ms: 200 }); c.start(); ear.emit('final', 'tell me about France'); await sleep(260);
  ear.emit('interim', 'the capital of France'); ear.emit('final', 'the capital of France is Paris'); await sleep(900);
  assert.ok(!events.some(e => e[0] === 'barge')); assert.equal(voice.spoken.length, 4); assert.equal(c.history.filter(h => h.role === 'user').length, 1);
});
await T('user keeps talking right after commit → turn is taken back and merged (no half-question answered)', async () => {
  const { ear, brain, voice, c } = make(m => 'Answer to: ' + m.at(-1).content + '.'); c.start();
  ear.emit('interim', 'what is the weather'); await sleep(190); assert.equal(c.state, 'thinking');
  ear.emit('interim', 'what is the weather in Lagos today'); await sleep(900);
  assert.equal(brain.calls.at(-1).at(-1).content, 'what is the weather in Lagos today'); assert.equal(c.history.filter(h => h.role === 'user').length, 1); assert.equal(voice.spoken.length, 1);
});
await T('interim end-pointing acts on silence; the late duplicate final is ignored', async () => {
  const { ear, brain, c } = make('Okay.'); c.start(); ear.emit('interim', 'hello there my friend'); await sleep(330); ear.emit('final', 'hello there my friend'); await sleep(300);
  assert.equal(brain.calls.length, 1);
});
await T('typed message interrupts a reply in progress', async () => {
  const { ear, voice, c } = make(LONG); c.start(); ear.emit('final', 'tell me'); await sleep(250); c.submit('actually, just say yes'); assert.equal(voice.speaking, false); await sleep(600); assert.equal(c.history.at(-2).content, 'actually, just say yes');
});
await T('brain failure: error is reported, state recovers, no dangling user turn', async () => {
  const { ear, c, events } = make(new Error('HTTP 429')); c.start(); ear.emit('final', 'hello'); await sleep(300);
  assert.ok(events.some(e => e[0] === 'error' && /429/.test(e[1]))); assert.equal(c.state, 'listening'); assert.equal(c.history.length, 0);
});
await T('push-to-talk mode: mic closes after the utterance', async () => {
  const { ear, c } = make('Hi.'); c.start(false); ear.emit('final', 'hello'); await sleep(200); assert.equal(ear.on_, false); assert.equal(c.micOn, false);
});
console.log(`\n${passed} passed`);
process.exit(process.exitCode || 0);
