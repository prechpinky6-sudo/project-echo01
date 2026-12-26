// Owner's Live controls. Streams ONLY the character canvas: no camera, microphone or screen.
(() => {
  const el = (t, text, on) => { const e = document.createElement(t); if (text) e.textContent = text; if (on) e.onclick = on; if (t === 'button') e.style.cssText = 'margin:3px;padding:8px 10px;border-radius:8px'; return e; };
  const box = el('div'); box.style.cssText = 'position:fixed;left:8px;top:76px;z-index:9999;background:#0b1626ee;color:#fff;border-radius:12px;padding:6px;max-width:82vw;max-height:60vh;overflow:auto;font:14px system-ui';
  const body = el('div'); body.hidden = true; const tab = el('button', '● Live', () => body.hidden = !body.hidden); box.append(tab, body); document.body.append(box);
  let token = '', st = { live: false }, timer, stream, muted = false, note = '';
  const peers = new Map();
  async function api(path, data) { const r = await fetch(path, { method: 'POST', headers: { 'x-alerts': token }, body: JSON.stringify(data) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; }
  const act = async (op, more) => { try { apply(await api('/api/live/owner', { op, ...more })); } catch (e) { note = e.message; draw(); } };
  const tell = m => { for (const p of peers.values()) if (p.ch.readyState === 'open') p.ch.send(JSON.stringify(m)); };
  addEventListener('echo:say', e => { if (!muted) tell({ say: e.detail }); });
  addEventListener('echo:hush', () => tell({ hush: true }));
  async function connect(id) {
    const pc = new RTCPeerConnection({ iceServers: st.iceServers }), ch = pc.createDataChannel('echo'), p = { pc, ch }; peers.set(id, p);
    stream ||= document.getElementById('stage').captureStream(24);
    for (const t of stream.getTracks()) pc.addTrack(t, stream);
    ch.onopen = () => ch.send(JSON.stringify({ muted }));
    pc.onicecandidate = e => e.candidate && act('signal', { id, data: { ice: e.candidate } });
    await pc.setLocalDescription(); act('signal', { id, data: { sdp: pc.localDescription } });
  }
  function apply(j) {
    st = j; note = ''; const ok = new Set((j.viewers || []).filter(v => v.ok).map(v => v.id));
    for (const [id, p] of peers) if (!ok.has(id)) { p.pc.close(); peers.delete(id); }
    for (const v of j.viewers || []) if (v.ok) {
      if (!peers.has(v.id)) connect(v.id).catch(e => { note = 'Stream failed: ' + e.message; draw(); });
      for (const m of v.in) { const pc = peers.get(v.id).pc; if (m.sdp) pc.setRemoteDescription(m.sdp); else if (m.ice) pc.addIceCandidate(m.ice).catch(() => {}); }
    }
    if (!j.live) { clearInterval(timer); timer = null; stream?.getTracks().forEach(t => t.stop()); stream = null; }
    draw();
  }
  let seen = '';
  function draw() {
    const key = JSON.stringify([!!token, st.live, st.locked, st.invite, muted, note, st.viewers?.map(v => [v.id, v.ok])]); if (key === seen) return; seen = key;
    body.replaceChildren(el('div', note));
    if (!token) { const pw = el('input'); pw.type = 'password'; pw.placeholder = 'Owner password';
      return body.append(pw, el('button', 'Sign in', async () => { try { token = (await api('/api/alerts/login', { password: pw.value, deviceId: (localStorage.dev ||= crypto.randomUUID()), name: 'Live display' })).token; note = ''; } catch (e) { note = e.message; } draw(); })); }
    if (!st.live) return body.append(el('button', 'Start Live Session', async () => { await act('start'); if (st.live) timer = setInterval(() => act('poll'), 1500); }));
    const link = st.invite && location.origin + '/live.html#' + st.invite;
    body.append(el('b', `LIVE · ${st.viewers.filter(v => v.ok).length} viewer(s)`), el('br'),
      el('button', 'End Live Session', () => act('end')), el('button', muted ? 'Unmute' : 'Mute', () => { muted = !muted; tell({ muted }); draw(); }),
      el('button', st.locked ? 'Unlock' : 'Lock', () => act('lock', { locked: !st.locked })));
    if (link) body.append(el('button', 'Copy invite link', () => navigator.clipboard.writeText(link)), el('button', 'Revoke link', () => act('revoke'))); else body.append(el('button', 'New link', () => act('newlink')));
    for (const v of st.viewers) { const row = el('div', v.name + (v.ok ? ' (watching) ' : ' wants to join ')); if (!v.ok) row.append(el('button', 'Allow', () => act('admit', { id: v.id }))); row.append(el('button', v.ok ? 'Remove' : 'Deny', () => act('remove', { id: v.id }))); body.append(row); }
  }
  draw();
})();
