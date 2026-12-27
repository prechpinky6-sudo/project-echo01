/* Voice cloning through ElevenLabs. The user's own API key and recording are used; nothing is sent anywhere until they create the voice. */
const API = 'https://api.elevenlabs.io/v1';
const hdr = key => ({ 'xi-api-key': key });
async function err(r) { let m = ''; try { const j = await r.json(); m = (j.detail && (j.detail.message || (typeof j.detail === 'string' ? j.detail : ''))) || j.message || ''; } catch { } return new Error((m || 'request failed') + ' (HTTP ' + r.status + ')'); }

export async function checkKey(key) { // what the key's plan allows
  const r = await fetch(API + '/user/subscription', { headers: hdr(key) }); if (!r.ok) throw await err(r); const j = await r.json();
  return { tier: j.tier || 'unknown', canClone: !!j.can_use_instant_voice_cloning, left: Math.max(0, (j.character_limit || 0) - (j.character_count || 0)), limit: j.character_limit || 0 };
}
export async function cloneVoice(key, name, wavBlob) {
  const f = new FormData(); f.append('name', name); f.append('files', wavBlob, 'my-voice.wav'); f.append('remove_background_noise', 'true'); f.append('description', 'Created in PROJECT ECHO by the voice owner');
  const r = await fetch(API + '/voices/add', { method: 'POST', headers: hdr(key), body: f }); if (!r.ok) throw await err(r); return (await r.json()).voice_id;
}
export async function deleteVoice(key, id) { const r = await fetch(API + '/voices/' + encodeURIComponent(id), { method: 'DELETE', headers: hdr(key) }); if (!r.ok && r.status !== 404) throw await err(r); }
export async function ttsBlob(key, id, text) {
  const r = await fetch(API + '/text-to-speech/' + encodeURIComponent(id) + '?output_format=mp3_44100_64', { method: 'POST', headers: { ...hdr(key), 'Content-Type': 'application/json', Accept: 'audio/mpeg' }, body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }) });
  if (!r.ok) throw await err(r); return r.blob();
}

/* playing one sentence in the cloned voice; resolves true when it finished, false when it could not play */
let cur = null;
export function stopClone() { if (cur) { try { cur.pause(); } catch { } cur.onended = cur.onerror = null; const u = cur.src; cur = null; try { URL.revokeObjectURL(u); } catch { } } }
function playBlob(blob, onStart, cancelled) {
  return new Promise(res => {
    if (cancelled()) return res(true);
    stopClone(); const a = new Audio(URL.createObjectURL(blob)); cur = a;
    const done = ok => { if (cur === a) { stopClone(); } res(ok); };
    a.onended = () => done(true); a.onerror = () => { playClone.lastError = 'audio could not play'; done(false); };
    a.onplaying = () => onStart && onStart(a.duration);
    a.play().catch(e => { playClone.lastError = e.message; done(false); });
  });
}
export async function playClone(key, id, text, onStart, cancelled) {
  let blob; try { blob = await ttsBlob(key, id, text); } catch (e) { playClone.lastError = e.message; return false; }
  return playBlob(blob, onStart, cancelled);
}
/* the shared ECHO voice: the owner's server holds the voice key, so visitors need none */
export async function playServer(base, token, gender, text, onStart, cancelled) {
  let blob; try {
    const r = await fetch(base + '/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Echo-Token': token } : {}) }, body: JSON.stringify({ text, gender }) });
    if (!r.ok) { let m = ''; try { m = (await r.json()).error; } catch { } throw new Error(m || 'HTTP ' + r.status); } blob = await r.blob();
  } catch (e) { playClone.lastError = e.message; return false; }
  return playBlob(blob, onStart, cancelled);
}

/* recording: any browser format -> 16-bit mono WAV at 22.05 kHz, which cloning services accept */
export async function toWav(blob) {
  const ab = await blob.arrayBuffer(), ctx = new (window.AudioContext || window.webkitAudioContext)(); const buf = await ctx.decodeAudioData(ab); ctx.close && ctx.close();
  const sr = 22050, n = Math.max(1, Math.ceil(buf.duration * sr)), off = new OfflineAudioContext(1, n, sr), src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  const d = (await off.startRendering()).getChannelData(0), out = new DataView(new ArrayBuffer(44 + d.length * 2)), w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + d.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, sr, true); out.setUint32(28, sr * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, d.length * 2, true);
  for (let i = 0; i < d.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, d[i])) * 32767, true);
  return { blob: new Blob([out], { type: 'audio/wav' }), seconds: buf.duration };
}
export function createRecorder() {
  let mr = null, chunks = [], stream = null, t0 = 0;
  return {
    async start() { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); chunks = []; mr = new MediaRecorder(stream); mr.ondataavailable = e => e.data.size && chunks.push(e.data); mr.start(); t0 = performance.now(); },
    stop() { return new Promise(res => { mr.onstop = () => { stream.getTracks().forEach(t => t.stop()); res(new Blob(chunks, { type: mr.mimeType || 'audio/webm' })); }; mr.stop(); }); },
    get seconds() { return (performance.now() - t0) / 1000; }
  };
}
