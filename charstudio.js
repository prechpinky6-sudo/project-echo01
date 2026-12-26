/* PROJECT ECHO — Character Studio (page, saved characters, link to the ECHO stage) */
import { createRB, TEMPLATES, SKIN_TONES, EXPRESSIONS, defaults } from './rb-avatar.js';

const HAIR_COLORS = ['#0d0a09', '#2a1c14', '#4a2f1d', '#7a4a26', '#a5612b', '#c9a15a', '#e6d28a', '#8a8a8a', '#e8e8e8', '#8f2a1d', '#2c4a9a', '#b04a9a'];
const CLOTH_COLORS = ['#ffffff', '#111111', '#2f6fed', '#0ea5a4', '#16a34a', '#eab308', '#f97316', '#dc2626', '#be185d', '#7c3aed', '#8b5a2b', '#64748b'];
const HAIRS = [['template', 'Original'], ['none', 'None'], ['buzz', 'Buzz'], ['short', 'Short'], ['natural', 'Natural'], ['curly', 'Curly'], ['straight', 'Straight'], ['long', 'Long'], ['braids', 'Braids'], ['bun', 'Bun']];
const TOPS = [['none', 'Original'], ['tshirt', 'T-shirt'], ['longsleeve', 'Long sleeve'], ['tank', 'Tank'], ['crop', 'Blouse'], ['jacket', 'Jacket'], ['dashiki', 'Dashiki']];
const BOTTOMS = [['none', 'Original'], ['trousers', 'Trousers'], ['shorts', 'Shorts'], ['skirt', 'Skirt'], ['longskirt', 'Wrapper / long skirt']];
const FULLS = [['none', 'None'], ['dress', 'Dress'], ['gown', 'Long gown'], ['kaftan', 'Kaftan'], ['agbada', 'Agbada']];
const SHOES = [['none', 'Original'], ['sneakers', 'Sneakers'], ['formal', 'Formal'], ['boots', 'Boots']];
const PATTERNS = [['solid', 'Plain'], ['stripes', 'Stripes'], ['plaid', 'Plaid'], ['ankara', 'Ankara'], ['kente', 'Kente-style']];
const ACC = { glasses: ['Glasses', [['none', 'None'], ['round', 'Round'], ['square', 'Square'], ['sun', 'Sunglasses']]], hat: ['Headwear', [['none', 'None'], ['cap', 'Cap'], ['beanie', 'Beanie'], ['fila', 'Fila cap'], ['gele', 'Gele']]], ear: ['Earrings', [['none', 'None'], ['stud', 'Studs'], ['hoop', 'Hoops']]], neck: ['Necklace', [['none', 'None'], ['chain', 'Chain']]], wrist: ['Wrist', [['none', 'None'], ['watch', 'Watch'], ['bracelet', 'Bracelet']]] };
const FACE_SL = [['width', 'Face width'], ['jaw', 'Jaw width'], ['chin', 'Chin length'], ['eyeSize', 'Eye size'], ['eyeSpace', 'Eye spacing'], ['noseW', 'Nose width'], ['noseL', 'Nose length'], ['lips', 'Lip fullness'], ['mouthW', 'Mouth width'], ['brow', 'Brow height'], ['cheek', 'Cheek fullness']];
const BEARDS = [['none', 'None'], ['stubble', 'Stubble'], ['moustache', 'Moustache'], ['goatee', 'Goatee'], ['full', 'Full beard']];
const LIPS = [null, '#c0394f', '#8f1d3a', '#d97706', '#6d28d9', '#7a3b2e'], SHADOWS = [null, '#6d4aa0', '#3b6fa8', '#8a5a3a', '#2f7d5a', '#b04a7a'];
const ICON = {"template": "🧑", "none": "⛔", "buzz": "✂️", "short": "💇", "natural": "🌀", "curly": "➰", "straight": "💁", "long": "👩‍🦰", "braids": "🪢", "bun": "🍙", "tshirt": "👕", "longsleeve": "🧥", "tank": "🎽", "crop": "👚", "jacket": "🕴️", "dashiki": "👘", "trousers": "👖", "shorts": "🩳", "skirt": "👗", "longskirt": "🥻", "dress": "👗", "gown": "👰", "kaftan": "👘", "agbada": "🥻", "sneakers": "👟", "formal": "👞", "boots": "🥾"};
const clone = o => JSON.parse(JSON.stringify(o));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function createStudio(env) {
  const { THREE, idb, settings, saveSettings, toast } = env;
  const rb = createRB({ THREE, GLTFLoader: env.GLTFLoader, patch: env.patch });
  let el = null, tab = 'tpl', gender = 'all', draft = null, avatar = null, building = 0, pending = null, busy = false, selected = null, saved = [], previewTimer = null, shown = false, onStage = false;
  const q = s => el.querySelector(s), qa = s => [...el.querySelectorAll(s)];

  /* ---------------- storage ---------------- */
  const loadSaved = async () => { try { const r = await idb.get('cs-chars'); saved = Array.isArray(r) ? r : []; } catch (e) { saved = []; } return saved; };
  const persist = async () => { await idb.put('cs-chars', saved); };
  async function loadDefault() { // used at boot by app.js: returns the default character as a live avatar, or null
    const id = settings.defaultCharacter; if (!id) return null; await loadSaved(); const rec = saved.find(c => c.id === id); if (!rec) return null;
    try { const a = await rb.build(rec.params); a.charId = rec.id; a.info = `Character Studio · “${rec.name}”\n` + a.info; return a; } catch (e) { console.error(e); window.__echoModelError = 'Character Studio: ' + (e.message || e); return null; }
  }

  /* ---------------- avatar lifecycle ---------------- */
  const newDraft = (tpl, name) => ({ id: null, name: name || nextName(), params: defaults(tpl) });
  const nextName = () => { let n = saved.length + 1; while (saved.some(c => c.name === 'Character ' + n)) n++; return 'Character ' + n; };
  async function rebuild() { // full rebuild when the template changes or a saved character is loaded
    const my = ++building; setBusy(true);
    try { const a = await rb.build(draft.params).catch(e => { alert('Could not load the 3D character files (' + (e.message || e) + '). Upload all tpl-*.glb and anim-*.glb files and the new server.js.'); throw e; }); if (my !== building) { a.dispose(); return; } avatar = a; draft.params = a.params; env.setAvatar(a); onStage = false; frameStudio(); syncUI(); }
    catch (e) { console.error(e); toast('Could not build this character: ' + (e.message || e)); }
    finally { if (my === building) setBusy(false); }
  }
  let timer = 0;
  function changed() { clearTimeout(timer); timer = setTimeout(flush, 90); markDirty(); }
  async function flush() {
    if (busy && avatar === null) return; if (running) { pending = true; return; } running = true;
    try { do { pending = false; if (avatar) await avatar.set(draft.params); } while (pending); } catch (e) { console.error(e); toast('Update failed: ' + (e.message || e)); } finally { running = false; }
  }
  let running = false, dirty = false;
  const markDirty = () => { dirty = true; q('#csDirty').textContent = '● unsaved'; };
  function setBusy(b) { busy = b; q('#csBusy').classList.toggle('hidden', !b); }

  /* ---------------- camera ---------------- */
  function frameStudio(face) {
    const ctl = env.getControls(), cam = env.getCamera(); if (!ctl || !cam || !el) return; const ph = el.querySelector('.cs-panel').offsetHeight / innerHeight, hide = el.classList.contains('cs-pv');
    const H = (draft && draft.params.height || 172) / 100, vis = hide ? 1 : 1 - ph, fov = cam.fov * Math.PI / 180;
    const span = face ? .45 : H * 1.12, dist = Math.max(face ? .8 : 1.8, span / 2 / Math.tan(fov / 2) / Math.max(.3, vis)), cy = face ? H * .9 : H * .5;
    const visH = 2 * dist * Math.tan(fov / 2), lift = (.5 - (1 - vis) / 2) * visH * (hide ? 0 : 1);
    ctl.minDistance = Math.min(ctl.minDistance || 1, .6); ctl.target.set(0, cy - lift, 0); cam.position.set(0, cy - lift + .05, dist); cam.lookAt(ctl.target); ctl.update();
  }

  /* ---------------- UI building ---------------- */
  const chips = (items, cur, key) => items.map(([v, l]) => `<button class="cs-chip${cur === v ? ' on' : ''}" data-k="${key}" data-v="${v}">${esc(l)}</button>`).join('');
  const cards = (items, cur, key) => `<div class="cs-items">${items.map(([v, l]) => `<button class="cs-item${cur === v ? ' on' : ''}" data-k="${key}" data-v="${v}"><i>${ICON[v] || '•'}</i><span>${esc(l)}</span></button>`).join('')}</div>`;
  const swatches = (list, cur, key, withNone) => `<div class="cs-sw">${withNone ? `<button class="cs-s none${cur == null ? ' on' : ''}" data-sw="${key}" data-v="" title="Original">∅</button>` : ''}${list.map(c => c ? `<button class="cs-s${cur === c ? ' on' : ''}" style="background:${c}" data-sw="${key}" data-v="${c}"></button>` : '').join('')}<label class="cs-s pick" title="Custom colour"><input type="color" data-cp="${key}" value="${cur || '#888888'}">＋</label></div>`;
  const slider = (key, label, min, max, step, val) => `<label class="cs-sl"><span>${label}</span><input type="range" data-sl="${key}" min="${min}" max="${max}" step="${step}" value="${val}"><output>${val}</output></label>`;
  const get = (o, p) => p.split('.').reduce((a, k) => a && a[k], o), set = (o, p, v) => { const ks = p.split('.'); const last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; };
  const T = () => TEMPLATES.find(t => t.id === draft.params.tpl);
  function panel() {
    const P = draft.params, box = q('#csBody'); let h = '';
    if (tab === 'tpl') {
      h += `<div class="cs-row">${[['all', 'All'], ['f', 'Female'], ['m', 'Male']].map(([v, l]) => `<button class="cs-chip${gender === v ? ' on' : ''}" data-g="${v}">${l}</button>`).join('')}</div><div class="cs-tpls">`;
      TEMPLATES.filter(t => gender === 'all' || t.g === gender).forEach(t => h += `<button class="cs-tpl${P.tpl === t.id ? ' on' : ''}" data-tpl="${t.id}"><i style="background-image:url(tpl-thumbs.jpg);background-position:${t.face[0] * 100 / 3}% ${t.face[1] * 100}%"></i><b>${t.name}</b><small>${t.g === 'f' ? 'Female' : 'Male'} · ${esc(t.desc)}</small></button>`);
      h += `</div><p class="cs-hint">Each template is a real, fully rigged 3D human (Microsoft Rocketbox, MIT licence). Pick one, then change everything on the other tabs. Templates come with their own default clothes, which the Clothes tab covers or recolours.</p>`;
    } else if (tab === 'body') {
      h += slider('height', 'Height (cm)', 150, 200, 1, P.height || avatar?.baseHeight || 172) + slider('build', 'Build (slim ↔ broad)', -1, 1, .05, P.build) + `<p class="cs-hint">Skin tone, face shape, hair and clothes are on the next tabs.</p>`;
    } else if (tab === 'face') {
      h += `<h4>Skin tone</h4><div class="cs-sw">${SKIN_TONES.map(c => `<button class="cs-s${P.skin === c ? ' on' : ''}" style="background:${c}" data-sw="skin" data-v="${c}"></button>`).join('')}<button class="cs-s none${P.skin == null ? ' on' : ''}" data-sw="skin" data-v="" title="Template original">∅</button><label class="cs-s pick"><input type="color" data-cp="skin" value="${P.skin || '#c0834f'}">＋</label></div><p class="cs-hint">Re-colours the skin of the head and body while keeping the shading. Clothes with skin-like colours may shift slightly.</p><h4>Face shape</h4>`;
      FACE_SL.forEach(([k, l]) => h += slider('face.' + k, l, -1, 1, .05, P.face[k]));
      h += `<h4>Facial details</h4>` + slider('det.freckles', 'Freckles', 0, 1, .05, P.det.freckles) + slider('det.blush', 'Blush', 0, 1, .05, P.det.blush) + slider('det.brows', 'Darker brows', 0, 1, .05, P.det.brows) + `<div class="cs-lbl">Lip colour</div><div class="cs-sw">${LIPS.map(c => `<button class="cs-s${P.det.lip === c ? ' on' : ''}${c ? '' : ' none'}" ${c ? `style="background:${c}"` : ''} data-sw="det.lip" data-v="${c || ''}">${c ? '' : '∅'}</button>`).join('')}</div><div class="cs-lbl">Eye shadow</div><div class="cs-sw">${SHADOWS.map(c => `<button class="cs-s${P.det.shadow === c ? ' on' : ''}${c ? '' : ' none'}" ${c ? `style="background:${c}"` : ''} data-sw="det.shadow" data-v="${c || ''}">${c ? '' : '∅'}</button>`).join('')}</div><div class="cs-lbl">Facial hair</div><div class="cs-row">${chips(BEARDS, P.beard.style, 'beard.style')}</div>`;
    } else if (tab === 'hair') {
      const fixed = T().fixedHair;
      h += fixed ? `<p class="cs-hint">This template’s hair is part of its head model, so it can’t be swapped. Choose another template for a different hairstyle, or put a hat on it (Accessories).</p>` : `<h4>Choose a hairstyle</h4>${cards(HAIRS, P.hair.style, 'hair.style')}`;
      if (!fixed) h += `<div class="cs-lbl">Hair colour</div>` + swatches(HAIR_COLORS, P.hair.color, 'hair.color', true) + `<p class="cs-hint">“Original” keeps the template’s own hair. Hairstyles other than Original are built in 3D on top of the head (stylised, not strand-level).</p>`;
    } else if (tab === 'clothes') {
      const slotUI = (slot, title, list, pat) => { const o = P.outfit[slot]; return `<h4>${title}</h4>${cards(list, o.t, `outfit.${slot}.t`)}` + (o.t !== 'none' ? `<div class="cs-lbl">Colour</div>${swatches(CLOTH_COLORS, o.c, `outfit.${slot}.c`)}` + (pat ? `<div class="cs-lbl">Pattern</div><div class="cs-row">${chips(PATTERNS, o.p, `outfit.${slot}.p`)}</div>` + (o.p !== 'solid' ? `<div class="cs-lbl">Pattern colour</div>${swatches(CLOTH_COLORS, o.c2, `outfit.${slot}.c2`)}` : '') : '') : ''); };
      h += `<div class="cs-row"><button class="cs-chip" data-suit="1">👔 Business suit</button><button class="cs-chip" data-clear="1">Reset clothes</button></div>` + slotUI('full', '👗 Dresses &amp; traditional wear (covers top and bottom)', FULLS, true) + slotUI('top', '👕 Tops', TOPS, true) + slotUI('bottom', '👖 Trousers &amp; skirts', BOTTOMS, true) + slotUI('shoes', '👟 Shoes', SHOES, false) + `<p class="cs-hint">Clothes are fitted 3D garments that move with the character. The template’s own outfit stays underneath, so it can’t be removed — only covered.</p>`;
    } else if (tab === 'acc') {
      for (const [k, [title, list]] of Object.entries(ACC)) { const o = P.acc[k]; h += `<h4>${title}</h4><div class="cs-row">${chips(list, o.t, `acc.${k}.t`)}</div>` + (o.t !== 'none' && !(o.t === 'sun') ? `<div class="cs-lbl">Colour</div>${swatches(CLOTH_COLORS.concat(['#d4af37', '#c0c0c0']), o.c, `acc.${k}.c`)}` : ''); }
    } else if (tab === 'photo') {
      h += `<p class="cs-hint"><b>Use my photo.</b> Your face is projected onto this 3D character’s head as a texture, and the skin tone is matched to yours. The head <b>shape</b> stays the template’s — adjust it on the Face tab. This is <b>not</b> full photo-to-3D reconstruction (that needs a paid cloud service; you can import such a model as a GLB on the Appearance screen).</p><div class="cs-row"><label class="cs-btn primary">📷 Choose / take photo<input id="csPhoto" type="file" accept="image/*" hidden></label>${P.photo ? '<button class="cs-btn" data-act="adjust">Adjust placement</button><button class="cs-btn danger" data-act="rmphoto">Remove photo</button>' : ''}</div>` + (P.photo ? `<label class="cs-chk"><input type="checkbox" id="csMatch" ${P.photo.match !== false ? 'checked' : ''}> Match skin tone of the whole body to my photo</label><img class="cs-ph" src="${P.photo.src}" alt="">` : '') + `<p class="cs-hint">Tips: a front-facing, evenly lit photo with no glasses works best. The photo stays on this device.</p>`;
    } else if (tab === 'anim') {
      const cur = avatar ? avatar.action() : 'auto';
      h += `<h4>Movement</h4><div class="cs-row">${[['auto', 'Auto (follows ECHO)'], ['stand', 'Standing'], ['walk', 'Walking'], ['talk', 'Talking + gestures'], ['wave', 'Wave']].map(([v, l]) => `<button class="cs-chip${(cur === v || (v === 'auto' && !['stand', 'walk', 'talk', 'wave'].includes(cur)) ) ? ' on' : ''}" data-act2="${v}">${l}</button>`).join('')}</div><h4>Expression</h4><div class="cs-row">${Object.keys(EXPRESSIONS).map(n => `<button class="cs-chip${avatar && avatar.expression === n ? ' on' : ''}" data-ex="${n}">${n}</button>`).join('')}</div><h4>Lip-sync test</h4><div class="cs-row"><button class="cs-btn primary" data-act="say">🗣 Make it speak</button></div><p class="cs-hint">Uses ECHO’s real voice + lip-sync. Every character also blinks, looks around, breathes and moves its head by itself. (Use your phone’s volume if you can’t hear it.)</p>`;
    } else if (tab === 'saved') {
      h += saved.length ? saved.map(c => `<div class="cs-card${selected === c.id ? ' sel' : ''}" data-sel="${c.id}"><img src="${c.thumb || ''}" alt=""><div><b>${esc(c.name)}</b>${settings.defaultCharacter === c.id ? ' <span class="cs-badge">ECHO default</span>' : ''}<small>${esc((TEMPLATES.find(t => t.id === c.params.tpl) || {}).name || '')} · ${new Date(c.updated).toLocaleDateString()}</small></div></div>`).join('') + `<p class="cs-hint">Tap a character, then use Edit, Delete or Set as Default above.</p>` : `<p class="cs-hint">No saved characters yet. Customise one and press Save.</p>`;
    }
    const st = box.scrollTop; box.innerHTML = h; box.scrollTop = st; qa('.cs-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  }
  function syncUI() { panel(); q('#csName').value = draft.name; q('#csDirty').textContent = dirty ? '● unsaved' : (draft.id ? '✓ saved' : ''); q('#csDef').classList.toggle('on', !!draft.id && settings.defaultCharacter === draft.id); }

  function build() {
    el = document.createElement('div'); el.id = 'csPage'; el.className = 'cs hidden'; el.style.cssText = 'position:fixed;inset:0;z-index:8500;';
    el.innerHTML = `<div class="cs-top"><button id="csBack" class="cs-btn">← Back</button><input id="csName" maxlength="30" aria-label="Character name"><span id="csDirty"></span><button id="csFace" class="cs-btn" title="Face / body view">◎</button></div>
    <div id="csBusy" class="cs-busy hidden">Building character…</div><div class="cs-pvbar hidden"><button class="cs-btn" id="csPvExit">✕ Exit preview</button><button class="cs-btn primary" id="csPvStage">Show on ECHO stage</button></div>
    <div class="cs-panel"><div class="cs-actions"><button data-a="create">＋<span>Create</span></button><button data-a="preview">▶<span>Preview</span></button><button data-a="save" class="pri">💾<span>Save</span></button><button data-a="edit">✎<span>Edit</span></button><button data-a="delete">🗑<span>Delete</span></button><button data-a="default" id="csDef">★<span>Set default</span></button></div>
    <div class="cs-tabs">${[['tpl', 'Templates'], ['body', 'Body'], ['face', 'Face'], ['hair', 'Hairstyles'], ['clothes', 'Wardrobe'], ['acc', 'Accessories'], ['photo', 'My photo'], ['anim', 'Animate'], ['saved', 'Saved']].map(([k, l]) => `<button data-tab="${k}">${l}</button>`).join('')}</div><div id="csBody" class="cs-body"></div></div><div id="csModal" class="cs-modal hidden"></div>`;
    document.body.append(el); wire(); if (getComputedStyle(el.querySelector('.cs-panel')).position !== 'absolute') setTimeout(() => alert('Character Studio style file (charstudio.css) is not loading. Upload charstudio.css to the repo root and check server.js is the new one.'), 300);
  }
  /* ---------------- events ---------------- */
  function wire() {
    q('#csBack').onclick = () => close(); q('#csName').oninput = e => { draft.name = e.target.value; markDirty(); }; q('#csFace').onclick = e => { e.currentTarget.classList.toggle('on'); frameStudio(e.currentTarget.classList.contains('on')); };
    q('#csPvExit').onclick = () => preview(false); q('#csPvStage').onclick = () => { preview(false); onStage = true; close(true); toast('Showing on the ECHO stage. Press Set as Default to keep it for every session.'); };
    qa('.cs-tabs button').forEach(b => b.onclick = () => { tab = b.dataset.tab; panel(); });
    qa('.cs-actions button').forEach(b => b.onclick = () => action(b.dataset.a));
    const body = q('#csBody');
    body.addEventListener('click', async e => {
      const t = e.target.closest('button,label.cs-card,.cs-card'); if (!t) return; const P = draft.params;
      if (t.dataset.g) { gender = t.dataset.g; panel(); }
      else if (t.dataset.tpl) { if (t.dataset.tpl !== P.tpl) { if (dirty && !confirm('Switch template? Your changes to this character will be reset.')) return; draft.params = defaults(t.dataset.tpl); dirty = true; await rebuild(); } }
      else if (t.dataset.k) { set(P, t.dataset.k, t.dataset.v); if (t.dataset.k.endsWith('.t') || t.dataset.k.endsWith('.style') || t.dataset.k.endsWith('.p')) {} changed(); panel(); }
      else if (t.dataset.sw !== undefined) { const v = t.dataset.v || null; set(P, t.dataset.sw, v); if (t.dataset.sw === 'skin' && P.photo) P.photo.match = false; changed(); panel(); }
      else if (t.dataset.suit) { Object.assign(P.outfit.top, { t: 'jacket', c: '#1f2937', p: 'solid' }); Object.assign(P.outfit.bottom, { t: 'trousers', c: '#1f2937', p: 'solid' }); P.outfit.full.t = 'none'; Object.assign(P.outfit.shoes, { t: 'formal', c: '#111111' }); changed(); panel(); }
      else if (t.dataset.clear) { P.outfit = defaults(P.tpl).outfit; changed(); panel(); }
      else if (t.dataset.act2) { avatar && avatar.setAction(t.dataset.act2); panel(); }
      else if (t.dataset.ex) { avatar && avatar.setExpression(t.dataset.ex); panel(); }
      else if (t.dataset.act === 'say') { const msg = `Hello, I am ${draft.name}. This is how I look and sound on the ECHO stage.`; if (env.speak) env.speak(msg); else toast('Speech is not available here.'); }
      else if (t.dataset.act === 'adjust') openPlacement(P.photo.src, P.photo.mk);
      else if (t.dataset.act === 'rmphoto') { P.photo = null; changed(); panel(); }
      else if (t.dataset.sel !== undefined || t.closest('[data-sel]')) { selected = (t.closest('[data-sel]') || t).dataset.sel; panel(); }
    });
    body.addEventListener('input', e => { const t = e.target, P = draft.params;
      if (t.dataset.sl) { let v = +t.value; set(P, t.dataset.sl, v); t.nextElementSibling.textContent = v; changed(); }
      else if (t.dataset.cp) { set(P, t.dataset.cp, t.value); if (t.dataset.cp === 'skin' && P.photo) P.photo.match = false; changed(); } });
    body.addEventListener('change', async e => { const t = e.target;
      if (t.id === 'csPhoto' && t.files[0]) { try { await loadPhoto(t.files[0]); } catch (er) { toast('Could not read that photo.'); } t.value = ''; }
      else if (t.id === 'csMatch') { draft.params.photo.match = t.checked; if (t.checked && draft.params.photo.skin) draft.params.skin = draft.params.photo.skin; else if (!t.checked) draft.params.skin = null; changed(); }
      else if (t.dataset.cp) panel(); });
  }
  /* ---------------- photo ---------------- */
  async function loadPhoto(file) {
    const url = URL.createObjectURL(file); const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const sc = Math.min(1, 800 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
    const src = c.toDataURL('image/jpeg', .86), w = c.width, h = c.height, mk = [[w * .66, h * .4], [w * .34, h * .4], [w * .5, h * .62]]; openPlacement(src, mk, true);
  }
  function openPlacement(src, mk0, fresh) {
    const m = q('#csModal'); m.classList.remove('hidden'); m.innerHTML = `<div class="cs-mcard"><h3>Place the markers</h3><p>Drag the three dots onto the <b>eye on the right of the picture</b> (green), the <b>eye on the left</b> (blue) and the <b>centre of the mouth</b> (red). Zoom the picture with the buttons if needed.</p><div class="cs-edwrap"><canvas id="csEd"></canvas></div><div class="cs-row"><button class="cs-btn primary" id="csOk">Apply to my character</button><button class="cs-btn" id="csCancel">Cancel</button></div></div>`;
    const cv = m.querySelector('#csEd'), cx = cv.getContext('2d'), img = new Image(); let mk = clone(mk0), drag = -1;
    img.onload = () => { const mw = Math.min(innerWidth - 60, 520), s = Math.min(mw / img.width, (innerHeight * .5) / img.height); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s); cv.style.touchAction = 'none'; draw(); }; img.src = src;
    const cols = ['#22c55e', '#38bdf8', '#ef4444'];
    const draw = () => { const s = cv.width / img.width; cx.clearRect(0, 0, cv.width, cv.height); cx.drawImage(img, 0, 0, cv.width, cv.height); mk.forEach((p, i) => { cx.fillStyle = cols[i]; cx.strokeStyle = '#fff'; cx.lineWidth = 2; cx.beginPath(); cx.arc(p[0] * s, p[1] * s, 11, 0, 7); cx.fill(); cx.stroke(); }); };
    const pt = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * img.width, (e.clientY - r.top) / r.height * img.height]; };
    cv.onpointerdown = e => { const p = pt(e), s = img.width / cv.width * 26; let b = -1, bd = 1e9; mk.forEach((m2, i) => { const d = Math.hypot(m2[0] - p[0], m2[1] - p[1]); if (d < bd) { bd = d; b = i; } }); if (bd < s * 1.6) { drag = b; cv.setPointerCapture(e.pointerId); } };
    cv.onpointermove = e => { if (drag < 0) return; mk[drag] = pt(e); draw(); }; cv.onpointerup = () => { drag = -1; };
    m.querySelector('#csCancel').onclick = () => m.classList.add('hidden');
    m.querySelector('#csOk').onclick = async () => { m.classList.add('hidden'); const P = draft.params; let skin = null;
      try { const cc = document.createElement('canvas'); cc.width = img.width; cc.height = img.height; const x = cc.getContext('2d'); x.drawImage(img, 0, 0); let r = 0, g = 0, b = 0, n = 0; const eye = Math.hypot(mk[0][0] - mk[1][0], mk[0][1] - mk[1][1]); [[mk[0][0], mk[0][1] + eye * .55], [mk[1][0], mk[1][1] + eye * .55], [(mk[0][0] + mk[1][0]) / 2, mk[0][1] - eye * .5]].forEach(([px, py]) => { const sz = Math.max(4, Math.round(eye * .18)); const d = x.getImageData(Math.max(0, px - sz / 2), Math.max(0, py - sz / 2), sz, sz).data; for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; } }); const t = v => Math.round(v / n).toString(16).padStart(2, '0'); skin = '#' + t(r) + t(g) + t(b); } catch (e) { }
      const match = fresh ? true : P.photo ? P.photo.match !== false : true; P.photo = { src, mk, skin, match }; if (match && skin) P.skin = skin; changed(); panel(); toast('Photo applied to the character’s face.'); };
  }
  /* ---------------- actions ---------------- */
  async function action(a) {
    if (a === 'create') { draft = newDraft(draft ? draft.params.tpl : 'f01'); dirty = false; selected = null; tab = 'tpl'; await rebuild(); toast('New character — pick a template and customise it.'); }
    else if (a === 'preview') preview(true);
    else if (a === 'save') await save();
    else if (a === 'edit') { const rec = saved.find(c => c.id === selected) || (!selected && saved.length === 1 ? saved[0] : null); if (!rec) { tab = 'saved'; panel(); toast(saved.length ? 'Tap the character you want to edit, then press Edit.' : 'Nothing saved yet.'); return; } draft = { id: rec.id, name: rec.name, params: clone(rec.params) }; dirty = false; tab = 'tpl'; await rebuild(); toast('Editing “' + rec.name + '”.'); }
    else if (a === 'delete') { const rec = saved.find(c => c.id === (selected || draft.id)); if (!rec) { tab = 'saved'; panel(); toast('Tap a saved character first.'); return; } if (!confirm('Delete “' + rec.name + '”? This cannot be undone.')) return; saved = saved.filter(c => c.id !== rec.id); await persist(); if (settings.defaultCharacter === rec.id) { settings.defaultCharacter = ''; saveSettings(); } if (draft.id === rec.id) draft.id = null; selected = null; syncUI(); toast('Deleted.'); }
    else if (a === 'default') { if (!draft.id || dirty) { if (!(await save())) return; } settings.defaultCharacter = draft.id; saveSettings(); onStage = false; avatar.charId = draft.id; syncUI(); toast('“' + draft.name + '” is now your ECHO character — it appears on the stage and in live sessions.'); }
  }
  async function save() {
    const P = draft.params; draft.name = (q('#csName').value || draft.name || 'Character').trim().slice(0, 30);
    let thumb = ''; try { await new Promise(r => requestAnimationFrame(r)); const cvs = env.snapshotCanvas(); const W = cvs.width, H = cvs.height, sh = H * .5, sw = sh * .62, c = document.createElement('canvas'); c.width = 124; c.height = 200; c.getContext('2d').drawImage(cvs, (W - sw) / 2, H * .04, sw, sh * .98, 0, 0, 124, 200); thumb = c.toDataURL('image/jpeg', .8); } catch (e) { }
    const rec = { id: draft.id || 'c' + Date.now().toString(36), name: draft.name, params: clone(P), thumb, updated: Date.now() };
    try { const i = saved.findIndex(c => c.id === rec.id); if (i >= 0) { if (!thumb) rec.thumb = saved[i].thumb; saved[i] = rec; } else saved.push(rec); await persist(); } catch (e) { toast('Could not save: ' + (e.message || e)); return false; }
    draft.id = rec.id; selected = rec.id; dirty = false; avatar && (avatar.charId = rec.id); if (settings.defaultCharacter === rec.id) { /* keep ECHO in sync (stage already shows this avatar) */ } syncUI(); toast('Saved “' + rec.name + '”.'); return true;
  }
  /* preview: hides the panel and runs a demo of the animations */
  function preview(on) {
    el.classList.toggle('cs-pv', on); q('.cs-pvbar').classList.toggle('hidden', !on); clearInterval(previewTimer); previewTimer = null; frameStudio();
    if (on) { const seq = [['stand', 'smile'], ['walk', 'neutral'], ['talk', 'happy'], ['wave', 'smile'], ['talk', 'surprised'], ['stand', 'thinking']]; let i = 0; const step = () => { const [a, e] = seq[i++ % seq.length]; avatar.setAction(a); avatar.setExpression(e); }; step(); previewTimer = setInterval(step, 4200); }
    else if (avatar) { avatar.setAction('auto'); avatar.setExpression('neutral'); }
  }
  /* ---------------- open / close ---------------- */
  async function open() { try { await open2(); } catch (e) { console.error(e); const m = 'Character Studio could not open: ' + (e && e.message || e); try { toast(m); } catch (x) { } alert(m); } }
  async function open2() {
    if (!el) build(); env.go('stage'); env.setTrueColor && env.setTrueColor(true); el.classList.remove('hidden'); document.body.classList.add('cs-open'); shown = true; await loadSaved();
    if (!draft) { const rec = saved.find(c => c.id === settings.defaultCharacter); draft = rec ? { id: rec.id, name: rec.name, params: clone(rec.params) } : newDraft('f01', 'My character'); if (rec) selected = rec.id; dirty = false; }
    syncUI(); if (!avatar || !avatar.studio || onStage === false && env.getAvatar() !== avatar) await rebuild(); else { frameStudio(); }
  }
  async function close(keep) {
    if (!el) return; preview(false); el.classList.add('hidden'); document.body.classList.remove('cs-open'); shown = false; env.setTrueColor && env.setTrueColor(false); env.reframe && env.reframe(); const ctl = env.getControls(); ctl && (ctl.minDistance = ctl.minDistance);
    if (!keep) { const isDef = avatar && avatar.charId && avatar.charId === settings.defaultCharacter && !dirty; if (!isDef) { building++; try { await env.reloadPreferred(); } catch (e) { console.error(e); } avatar = null; } }
  }
  // always-visible launcher, independent of index.html
  (function fab() { if (document.getElementById('csFab')) return; const b = document.createElement('button'); b.id = 'csFab'; b.type = 'button'; b.textContent = '✨ Character Studio'; b.onclick = () => { const d = document.getElementById('drawer'); d && d.classList.add('hidden'); open(); }; document.body.append(b); })();
  const nav = document.getElementById('csNav'); if (nav) nav.onclick = () => { const d = document.getElementById('drawer'); d && d.classList.add('hidden'); open(); };
  return { open, close, loadDefault, get isOpen() { return shown; }, _debug: { get draft() { return draft; }, get avatar() { return avatar; }, get saved() { return saved; }, flush, rb } };
}
