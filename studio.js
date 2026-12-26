// Character Studio: edits the loaded 3D human live; everything stays on this device.
(() => {
  const PARTS = { skin: [/body|head|skin/i, 'Skin tone'], hair: [/hair/i, 'Hair colour'], outfit: [/look|outfit|cloth|shirt|top|bottom/i, 'Clothing colour'], shoes: [/shoe|footwear/i, 'Shoe colour'] };
  const TONES = { Original: '#ffffff', Lighter: '#fff0e0', 'Light warm': '#ffe0c0', Deeper: '#c9b8b0', Deepest: '#a08c84' };
  let look = {}, current = null;
  const el = (t, text, on) => { const e = document.createElement(t); if (text) e.textContent = text; if (on) e.onclick = on; if (t === 'button') e.style.cssText = 'margin:3px;padding:8px 10px;border-radius:8px'; return e; };
  const db = () => new Promise((ok, no) => { const r = indexedDB.open('echoStudio', 1); r.onupgradeneeded = () => r.result.createObjectStore('c', { keyPath: 'name' }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const store = async (fn, mode = 'readonly') => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction('c', mode), r = fn(t.objectStore('c')); t.oncomplete = () => ok(r.result); t.onerror = () => no(t.error); }); };
  const key = () => 'echoLook:' + window.echoModel?.label;
  // wardrobe: hair, clothes and shoes borrowed from other .glb files that share the same skeleton
  const WEAR = { hair: 'Hairstyle', outfit: 'Outfit', shoes: 'Shoes' };
  const wdb = () => new Promise((ok, no) => { const r = indexedDB.open('echoWardrobe', 1); r.onupgradeneeded = () => r.result.createObjectStore('w', { keyPath: 'name' }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const wstore = async (fn, mode = 'readonly') => { const d = await wdb(); return new Promise((ok, no) => { const t = d.transaction('w', mode), r = fn(t.objectStore('w')); t.oncomplete = () => ok(r.result); t.onerror = () => no(t.error); }); };
  const isPart = (o, k) => PARTS[k][0].test(o.name + ' ' + (o.parent?.name || ''));
  let turn = 0;
  async function dress() {
    const a = window.echoAvatar; if (a?.kind !== 'glb') return; const mine = ++turn;
    for (const k in WEAR) {
      const want = look.wear?.[k] || ''; a.worn ||= {}; if ((a.worn[k]?.name || '') === want) continue;
      let add = [];
      if (want) {
        const item = await wstore(s => s.get(want)); if (!item) continue;
        const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
        const donor = await new GLTFLoader().parseAsync(item.buf.slice(0), '');
        const bones = {}; let host; a.root.traverse(o => { if (o.isBone) bones[o.name] = o; if (o.isSkinnedMesh && !o.userData.worn) host ||= o; });
        const found = []; donor.scene.traverse(o => { if (o.isSkinnedMesh && isPart(o, k)) found.push(o); });
        if (!host || !found.length || found.some(o => o.skeleton.bones.some(b => !bones[b.name]))) throw new Error('“' + want + '” has no ' + k + ' that fits this character');
        if (mine !== turn) return;
        const Skeleton = found[0].skeleton.constructor;
        add = found.map(o => { const id = o.name + ' ' + (o.parent?.name || ''); o.name = id; o.userData.worn = true; o.frustumCulled = false;
          o.bind(new Skeleton(o.skeleton.bones.map(b => bones[b.name]), o.skeleton.boneInverses), o.bindMatrix); window.echoPatch?.(o.material); host.parent.add(o); return o; });
      }
      a.worn[k]?.add.forEach(o => o.removeFromParent());
      a.root.traverse(o => { if (o.isMesh && !o.userData.worn && isPart(o, k)) o.visible = !want; });
      a.worn[k] = { name: want, add };
    }
  }
  function apply() {
    const a = window.echoAvatar; if (!a || a.kind !== 'glb') return;
    a.root.traverse(o => {
      if (!o.material) return; const id = o.name + ' ' + (o.parent?.name || '');
      const part = Object.keys(PARTS).find(k => PARTS[k][0].test(id)); if (!part) return;
      for (const m of [].concat(o.material)) { m.userData.base ||= m.color.clone(); m.color.copy(m.userData.base); const v = look[part]; if (v) { const t = m.color.clone().set(v.c); m.color.multiply(t).multiplyScalar(v.b || 1); } }
    });
    const h = look.height || 1, w = look.width || 1; a.root.scale.set(h * w, h, h * w);
  }
  const save = () => { apply(); localStorage.setItem(key(), JSON.stringify(look)); };
  const box = el('div'); box.style.cssText = 'position:fixed;right:8px;top:130px;z-index:9998;background:#0b1626ee;color:#fff;border-radius:12px;padding:6px;max-width:80vw;max-height:45vh;overflow:auto;font:14px system-ui;text-align:right';
  const body = el('div'); body.hidden = true; body.style.textAlign = 'left';
  box.append(el('button', '✦ Studio', () => { body.hidden = !body.hidden; if (!body.hidden) draw(); }), body); document.body.append(box);
  async function draw(note = '') {
    if (window.echoAvatar?.kind !== 'glb') return body.replaceChildren(el('div', 'First load your .glb character with “Choose model”.'));
    body.replaceChildren(el('b', window.echoModel.label), el('div', note));
    const row = (label, input) => { const l = el('label', label + ' '); l.style.display = 'block'; l.append(input); body.append(l); };
    const tone = el('select'); for (const [n, c] of Object.entries(TONES)) tone.add(new Option(n, c)); tone.value = look.skin?.c || '#ffffff';
    tone.onchange = () => { look.skin = { c: tone.value }; save(); }; row('Skin tone', tone);
    const cx = el('input'); cx.type = 'range'; cx.min = .4; cx.max = 1.8; cx.step = .05; cx.value = look.skin?.b || 1; cx.oninput = () => { look.skin = { c: look.skin?.c || '#ffffff', b: +cx.value }; save(); }; row('Complexion (dark → light)', cx);
    const closet = await wstore(s => s.getAll());
    for (const [k, label] of Object.entries(WEAR)) { const sel = el('select'); sel.add(new Option('Own', '')); for (const i of closet) sel.add(new Option(i.name, i.name)); sel.value = look.wear?.[k] || '';
      sel.onchange = async () => { const old = look.wear?.[k] || ''; look.wear = { ...look.wear, [k]: sel.value }; try { await dress(); save(); draw(); } catch (e) { look.wear[k] = old; draw(e.message); } }; row(label, sel); }
    const pick = el('input'); pick.type = 'file'; pick.accept = '.glb'; pick.onchange = async () => { const file = pick.files[0]; if (!file) return; try { const buf = await file.arrayBuffer(); await wstore(s => s.put({ name: file.name.replace(/\.glb$/i, ''), buf }), 'readwrite'); draw('Added to wardrobe.'); } catch { draw('Could not add it: storage may be full.'); } };
    row('Add to wardrobe', pick);
    for (const k of ['hair', 'outfit', 'shoes']) { const i = el('input'); i.type = 'color'; i.value = look[k]?.c || '#ffffff'; i.oninput = () => { look[k] = { c: i.value, b: look[k]?.b || 1 }; save(); }; row(PARTS[k][1], i);
      const s = el('input'); s.type = 'range'; s.min = .3; s.max = 3; s.step = .1; s.value = look[k]?.b || 1; s.oninput = () => { look[k] = { c: look[k]?.c || '#ffffff', b: +s.value }; save(); }; row('↳ brightness', s); }
    for (const [k, label] of [['height', 'Height'], ['width', 'Body width']]) { const s = el('input'); s.type = 'range'; s.min = .88; s.max = 1.12; s.step = .01; s.value = look[k] || 1; s.oninput = () => { look[k] = +s.value; save(); }; row(label, s); }
    const name = el('input'); name.placeholder = 'Character name';
    body.append(el('button', 'Reset', () => { look = {}; dress().then(() => { save(); draw(); }); }), el('hr'), name, el('button', 'Save character', async () => {
      const n = name.value.trim(); if (!n) return draw('Type a name first.');
      try { await store(s => s.put({ name: n, label: window.echoModel.label, buf: window.echoModel.buf, look }), 'readwrite'); draw('Saved ' + n); } catch { draw('Could not save: storage may be full.'); } }));
    for (const c of await store(s => s.getAll())) { const r = el('div', c.name + ' '); r.append(el('button', 'Use', async () => { localStorage.setItem('echoLook:' + c.label, JSON.stringify(c.look)); await window.echoLoad(c.buf, c.label); draw(c.name + ' is now your default.'); }), el('button', 'Delete', async () => { await store(s => s.delete(c.name), 'readwrite'); draw(); })); body.append(r); }
  }
  const onAvatar = async () => { try { look = JSON.parse(localStorage.getItem(key())) || {}; } catch { look = {}; } try { await dress(); } catch (e) { console.warn(e); } apply(); if (!body.hidden) draw(); };
  addEventListener('echo:avatar', onAvatar); if (window.echoAvatar) onAvatar();
})();
