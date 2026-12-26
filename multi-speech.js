// Any-language listening: records each phrase and has Whisper detect and write it in its own script.
// Same shape as the browser's SpeechRecognition, so the barge-in logic works unchanged.
export class MultiRec {
  constructor({ url, key, isBusy, headphones, onVoice }) { Object.assign(this, { url, key, isBusy, headphones, onVoice }); this.whisper = true; this.dead = false; }
  async start() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (this.dead) return this._close();
      this.ctx = new (window.AudioContext || window.webkitAudioContext)(); await this.ctx.resume();
      const an = this.ctx.createAnalyser(); an.fftSize = 1024; this.ctx.createMediaStreamSource(this.stream).connect(an);
      const buf = new Float32Array(an.fftSize); let noise = .008, loud = 0, voiceAt = 0, began = 0, quietSince = performance.now();
      const fresh = () => {
        const chunks = [], m = new MediaRecorder(this.stream); began = performance.now(); voiceAt = 0;
        m.ondataavailable = e => chunks.push(e.data);
        m.onstop = () => { if (!this.dead && m.send) this._transcribe(new Blob(chunks, { type: m.mimeType })); }; m.start(); this.rec = m;
      };
      const cut = send => { this.rec.send = send; this.rec.stop(); fresh(); };
      fresh(); this.onstart?.();
      this.timer = setInterval(() => {
        an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; const level = Math.sqrt(s / buf.length), now = performance.now();
        const talking = level > Math.max(.018, noise * 3);
        if (talking) { loud++; if (loud === 3) { voiceAt ||= now; this.onVoice?.(); } if (voiceAt) quietSince = now; }
        else { loud = 0; noise = noise * .95 + level * .05; }
        const age = now - began, speakerBusy = this.isBusy() && !this.headphones();
        if (voiceAt && (now - quietSince > 800 || age > (speakerBusy ? 3500 : 15000))) cut(true);
        else if (!voiceAt && age > 4000) cut(false); // drop silence, nothing is uploaded
      }, 50);
    } catch (e) { this.onerror?.({ error: e.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture' }); this._close(); this.onend?.(); }
  }
  async _transcribe(blob) {
    const form = new FormData(), ext = /mp4|aac/.test(blob.type) ? 'mp4' : /ogg/.test(blob.type) ? 'ogg' : 'webm';
    form.append('file', blob, 'speech.' + ext); form.append('model', 'whisper-large-v3'); form.append('response_format', 'verbose_json'); form.append('temperature', '0');
    try {
      const r = await fetch(this.url.replace(/\/$/, '') + '/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + this.key }, body: form });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json(), text = (j.text || '').trim();
      // Whisper can invent words from noise; skip segments it marks as probably silent
      if (this.dead || !text || (j.segments?.length && j.segments.every(x => x.no_speech_prob > .6))) return;
      this.onresult?.({ resultIndex: 0, language: j.language, results: [Object.assign([{ transcript: text }], { isFinal: true })] });
    } catch (e) { if (!this.dead) this.onfail?.(e.message); }
  }
  _close() { clearInterval(this.timer); if (this.rec?.state === 'recording') this.rec.stop(); this.stream?.getTracks().forEach(t => t.stop()); this.ctx?.close().catch(() => {}); this.ctx = null; }
  abort() { if (this.dead) return; this.dead = true; this._close(); setTimeout(() => this.onend?.()); }
  stop() { this.abort(); }
}
// which voice should read this text? The script decides first, then what Whisper heard.
const NAMES = { english: 'en-US', korean: 'ko-KR', french: 'fr-FR', spanish: 'es-ES', yoruba: 'yo-NG', hausa: 'ha-NG', chinese: 'zh-CN', japanese: 'ja-JP', arabic: 'ar-SA', german: 'de-DE', portuguese: 'pt-PT' };
export function textLang(text, heard, fallback) {
  if (/[\uac00-\ud7af]/.test(text)) return 'ko-KR';
  if (/[\u3040-\u30ff]/.test(text)) return 'ja-JP';
  if (/[\u4e00-\u9fff]/.test(text)) return 'zh-CN';
  if (/[\u0600-\u06ff]/.test(text)) return 'ar-SA';
  return NAMES[String(heard || '').toLowerCase()] || fallback;
}
