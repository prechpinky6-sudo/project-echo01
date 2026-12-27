// PROJECT ECHO — Stage 1. See ARCHITECTURE.md for scope and honest limitations.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RemoteDisplay } from './remote-display.js';
import { isUserSpeech } from './conversation.js';
import { MultiRec, textLang } from './multi-speech.js';
import { createCustomizer } from './customizer.js';
import { createStudio } from './charstudio.js';
import * as VC from './voiceclone.js';

/* ============ utils ============ */
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200); }
const enc = new TextEncoder(), dec = new TextDecoder();
function toB64(buf) { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

/* ============ settings & encrypted store ============ */
const DEF = { mode: 'ai', owner: '', name: 'Echo', voiceURI: '', rate: 1, pitch: 1, lang: 'en-US', style: 'holo', holo: '#33e6ff', holoStrength: .8, scan: true, scale: 1, skin: '#c68a64', hair: '#2a1b12', hairStyle: 'short', top: '#1c2a44', bottom: '#10151f', autoRotate: false, platform: true, quality: 'auto', memoryOn: false, historyOn: true, autoLock: 5, brain: 'offline', mute: false, disconnected: false, micAuto: true, custom: {}, defaultCharacter: '', bioCred: '', remoteOn: false, remoteBase: '', remotePerms: { power: true, speak: true, present: true, mode: true } };
let settings = { ...DEF, ...JSON.parse(localStorage.getItem('echo.settings') || '{}') };
const saveSettings = () => localStorage.setItem('echo.settings', JSON.stringify(settings));
const SENSITIVE = new Set(['history', 'memory', 'docs', 'identity', 'secrets', 'remote']);
let vaultKey = null;
const vaultMeta = () => JSON.parse(localStorage.getItem('echo.vault') || 'null');
async function deriveKey(pw, salt) {
  const m = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' }, m, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encWith(key, str) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(str)); return 'enc:' + toB64(iv) + ':' + toB64(ct); }
async function decWith(key, s) { const [, iv, ct] = s.split(':'); return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct))); }
const store = {
  async get(k, d) {
    const raw = localStorage.getItem('echo.' + k); if (raw == null) return d;
    try { if (raw.startsWith('enc:')) return vaultKey ? JSON.parse(await decWith(vaultKey, raw)) : d; return JSON.parse(raw); } catch { return d; }
  },
  async set(k, v) {
    const j = JSON.stringify(v);
    try { localStorage.setItem('echo.' + k, SENSITIVE.has(k) && vaultKey ? await encWith(vaultKey, j) : j); }
    catch { toast('Device storage is full — delete a document or history.'); }
  }
};
let sessions = [], docs = [], memory = [], secrets = { url: '', model: '', key: '' }, identity = { photos: {} };
async function loadSecure() {
  sessions = await store.get('history', []); docs = await store.get('docs', []);
  memory = await store.get('memory', []); secrets = await store.get('secrets', secrets); identity = await store.get('identity', identity); remoteCreds = await store.get('remote', null);
  renderAll();
}
const saveAllSensitive = async () => { await store.set('history', sessions); await store.set('docs', docs); await store.set('memory', memory); await store.set('secrets', secrets); await store.set('identity', identity); await store.set('remote', remoteCreds); };

/* ============ IndexedDB (original 3D model bytes) ============ */
const idb = {
  db: null,
  open() { return this.db ? Promise.resolve(this.db) : new Promise((res, rej) => { const r = indexedDB.open('echo', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => res(this.db = r.result); r.onerror = () => rej(r.error); }); },
  async tx(m, fn) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('files', m); const rq = fn(t.objectStore('files')); t.oncomplete = () => res(rq && rq.result); t.onerror = () => rej(t.error); }); },
  put(k, v) { return this.tx('readwrite', s => s.put(v, k)); }, get(k) { return this.tx('readonly', s => s.get(k)); }, del(k) { return this.tx('readwrite', s => s.delete(k)); }, clear() { return this.tx('readwrite', s => s.clear()); }
};

/* ============ three.js scene ============ */
const canvas = $('#stage');
let renderer, scene, camera, controls, stageGroup, hasGL = true;
const holoU = { uColor: { value: new THREE.Color(settings.holo) }, uStrength: { value: .8 }, uScan: { value: 1 }, uTime: { value: 0 }, uOn: { value: 1 } };
const extras = [];
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
} catch (e) { hasGL = false; toast('WebGL is not available on this device — the 3D hologram cannot render.'); }
scene = new THREE.Scene();
camera = new THREE.PerspectiveCamera(35, 1, .1, 60);
if (hasGL) {
  controls = new OrbitControls(camera, canvas);
  controls.enablePan = false; controls.enableDamping = true; controls.minDistance = 1.6; controls.maxDistance = 8; controls.maxPolarAngle = Math.PI * .56; controls.minPolarAngle = Math.PI * .25; controls.autoRotateSpeed = 1.2;
}
stageGroup = new THREE.Group(); scene.add(stageGroup);
scene.add(new THREE.HemisphereLight(0xbfe9ff, 0x101828, 1.0));
const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(1.5, 3, 3); scene.add(key);
const rim = new THREE.DirectionalLight(0x33e6ff, 2.5); rim.position.set(-2, 2, -3); scene.add(rim);

function patchMaterial(mat) {
  if (!mat || mat.userData.holo || !(mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial) || mat.flatShading) return;
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, holoU);
    sh.fragmentShader = 'uniform vec3 uColor;uniform float uStrength,uScan,uTime,uOn;\n' + sh.fragmentShader.replace('#include <opaque_fragment>',
      `float hf=pow(1.0-saturate(abs(dot(normalize(vNormal),normalize(vViewPosition)))),2.5);
       float hs=0.5+0.5*sin(gl_FragCoord.y*1.1-uTime*5.0);
       outgoingLight=mix(outgoingLight,outgoingLight*(0.88+0.12*hs*uScan)+uColor*hf*uStrength*1.5+uColor*uStrength*0.035*hs*uScan,uOn);
       #include <opaque_fragment>`);
  };
  mat.userData.holo = true; mat.needsUpdate = true;
}

// Projector platform, beam and particles
const platform = new THREE.Group(); stageGroup.add(platform);
const ringMats = [];
[[.62, .66, .9], [.8, .82, .5], [.98, .99, .3]].forEach(([a, b, o]) => {
  const m = new THREE.MeshBasicMaterial({ color: settings.holo, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const r = new THREE.Mesh(new THREE.RingGeometry(a, b, 64), m); r.rotation.x = -Math.PI / 2; r.position.y = .004; platform.add(r); ringMats.push(m);
});
const discMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { c: { value: new THREE.Color(settings.holo) } },
  vertexShader: 'varying vec2 v;void main(){v=uv-.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: 'uniform vec3 c;varying vec2 v;void main(){float d=length(v)*2.;gl_FragColor=vec4(c,(1.-smoothstep(0.,1.,d))*.32);}' });
const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 64), discMat); disc.rotation.x = -Math.PI / 2; platform.add(disc);
const beamMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { c: { value: new THREE.Color(settings.holo) }, t: { value: 0 } },
  vertexShader: 'varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: 'uniform vec3 c;uniform float t;varying vec2 v;void main(){float a=pow(1.-v.y,2.)*.10*(.8+.2*sin(v.y*40.-t*3.));gl_FragColor=vec4(c,a);}' });
const beam = new THREE.Mesh(new THREE.CylinderGeometry(.85, .85, 2.4, 48, 1, true), beamMat); beam.position.y = 1.2; platform.add(beam);
const PN = 140, pPos = new Float32Array(PN * 3), pSeed = [];
for (let i = 0; i < PN; i++) { const a = Math.random() * 6.28, r = Math.sqrt(Math.random()) * .8; pPos.set([Math.cos(a) * r, Math.random() * 2.3, Math.sin(a) * r], i * 3); pSeed.push(.05 + Math.random() * .15); }
const pGeo = new THREE.BufferGeometry(); pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
const pMat = new THREE.PointsMaterial({ color: settings.holo, size: .014, transparent: true, opacity: .8, blending: THREE.AdditiveBlending, depthWrite: false });
const particles = new THREE.Points(pGeo, pMat); platform.add(particles);

/* ============ avatars ============ */
let avatar = null, avatarRoot = new THREE.Group(); stageGroup.add(avatarRoot);
function setAvatar(a) { if (avatar) { avatarRoot.remove(avatar.root); avatar.dispose && avatar.dispose(); } avatar = a; avatarRoot.add(a.root); applyLook(); window.echoAvatar = a; try { custom.attach(a); } catch (e) { console.error(e); } dispatchEvent(new Event('echo:avatar')); }
const custom = createCustomizer({ THREE, idb, settings, saveSettings, toast, go: n => go(n), getControls: () => controls, getCamera: () => camera, reframe: () => frameCamera(true) });
window.echoCustomizer = custom;
const studio = createStudio({ THREE, GLTFLoader, idb, settings, saveSettings, toast, go: n => go(n), setAvatar: a => { setAvatar(a); if (studio.isOpen) holoU.uOn.value = 0; const mi = $('#modelInfo'); if (mi) mi.textContent = a.info; }, getAvatar: () => avatar, patch: patchMaterial, getControls: () => controls, getCamera: () => camera, reframe: () => frameCamera(true), reloadPreferred: () => loadPreferred(), snapshotCanvas: () => { renderer.render(scene, camera); return renderer.domElement; }, speak: t => speakAsync(t), setTrueColor: on => { holoU.uOn.value = on ? 0 : (settings.style === 'holo' ? 1 : 0); } });
window.echoCharStudio = studio;
async function loadPreferred() { // Character Studio default → uploaded GLB → built-in character
  try { const a = await studio.loadDefault(); if (a) { setAvatar(a); $('#modelInfo').textContent = a.info; return a; } } catch (e) { console.error(e); }
  let saved = null; try { saved = await idb.get('avatar'); } catch (e) { }
  if (saved && saved.buf) { try { return await loadGLBBuffer(saved.buf, saved.name, false); } catch (e) { toast('Your saved 3D model could not be loaded; using the built-in character.'); } }
  return loadBuiltIn();
}

function buildProcedural() {
  const g = new THREE.Group(), m = {};
  const mk = (c, r = .6) => { const x = new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: 0 }); patchMaterial(x); return x; };
  m.skin = mk(settings.skin, .55); m.hair = mk(settings.hair, .8); m.top = mk(settings.top, .75); m.bottom = mk(settings.bottom, .8);
  m.eye = mk('#f4f4f4', .2); m.iris = mk('#2b1d12', .3); m.mouth = mk('#5a1620', .6); m.shoe = mk('#0b0d12', .5);
  const M = (geo, mat, x = 0, y = 0, z = 0, parent = g) => { const o = new THREE.Mesh(geo, mat); o.position.set(x, y, z); parent.add(o); return o; };
  const torso = M(new THREE.CapsuleGeometry(.16, .34, 8, 16), m.top, 0, 1.2, 0); torso.scale.set(1.2, 1, .72);
  M(new THREE.CapsuleGeometry(.075, .72, 6, 12), m.bottom, -.1, .48, 0); M(new THREE.CapsuleGeometry(.075, .72, 6, 12), m.bottom, .1, .48, 0);
  M(new THREE.BoxGeometry(.11, .07, .26), m.shoe, -.1, .035, .05); M(new THREE.BoxGeometry(.11, .07, .26), m.shoe, .1, .035, .05);
  M(new THREE.CylinderGeometry(.05, .058, .1, 16), m.skin, 0, 1.55, 0);
  const arms = [-1, 1].map(side => {
    const sh = new THREE.Group(); sh.position.set(side * .245, 1.42, 0); g.add(sh);
    M(new THREE.CapsuleGeometry(.045, .22, 6, 12), m.top, 0, -.155, 0, sh);
    const el = new THREE.Group(); el.position.y = -.31; sh.add(el);
    M(new THREE.CapsuleGeometry(.038, .2, 6, 12), m.skin, 0, -.13, 0, el);
    const h = M(new THREE.SphereGeometry(.04, 16, 12), m.skin, 0, -.29, 0, el); h.scale.set(1, 1.25, .7);
    return { sh, el, side };
  });
  const head = new THREE.Group(); head.position.y = 1.58; g.add(head);
  const skull = M(new THREE.SphereGeometry(.105, 32, 24), m.skin, 0, .1, 0, head); skull.scale.set(.92, 1.15, 1);
  const eyes = [-1, 1].map(s => {
    const grp = new THREE.Group(); grp.position.set(s * .037, .12, .085); head.add(grp);
    M(new THREE.SphereGeometry(.014, 16, 12), m.eye, 0, 0, 0, grp);
    const iris = M(new THREE.SphereGeometry(.0085, 12, 10), m.iris, 0, 0, .0105, grp);
    const lid = M(new THREE.SphereGeometry(.0158, 16, 12), m.skin, 0, 0, .001, grp); lid.scale.y = 0;
    return { grp, iris, lid };
  });
  const brows = [-1, 1].map(s => M(new THREE.BoxGeometry(.036, .006, .01), m.hair, s * .037, .147, .083, head));
  const nose = M(new THREE.SphereGeometry(.014, 12, 10), m.skin, 0, .092, .098, head); nose.scale.set(1, 1.25, 1);
  const mouth = M(new THREE.SphereGeometry(.02, 16, 10), m.mouth, 0, .05, .088, head); mouth.scale.set(1.3, .1, .5);
  const hairG = new THREE.Group(); head.add(hairG);
  const short = M(new THREE.SphereGeometry(.108, 32, 20, 0, Math.PI * 2, 0, Math.PI * .56), m.hair, 0, .105, -.006, hairG); short.rotation.x = -.25; short.scale.set(1, 1.12, 1.06);
  const long = M(new THREE.CapsuleGeometry(.09, .2, 8, 12), m.hair, 0, .0, -.075, hairG); long.scale.set(1.05, 1, .6);
  const afro = M(new THREE.SphereGeometry(.145, 24, 18), m.hair, 0, .15, -.012, hairG);
  const mouthS = { o: 0, w: 0, r: 0 };
  return {
    kind: 'proc', root: g, info: 'Built-in procedural figure (stylised placeholder). Lip-sync: jaw/mouth shapes. Gestures: arms, head, blink, eye movement.', lipSync: true,
    setMouth(o, w, r) { mouthS.o = o; mouth.scale.set(1.3 * (1 + w * .35 - r * .45), .1 + o * .75, .5 + o * .35); mouth.position.y = .05 - o * .008; },
    setBlink(b) { eyes.forEach(e => { e.lid.scale.y = b; }); },
    setLook(x, y) { eyes.forEach(e => { e.iris.position.x = x * .006; e.iris.position.y = y * .005; }); },
    pose(p) {
      head.rotation.set(p.hx, p.hy, p.hz); torso.scale.y = 1 + p.breath; torso.position.y = 1.2 + p.breath * .2;
      brows.forEach((b, i) => { b.position.y = .147 + p.brow * .01; b.rotation.z = (i ? -1 : 1) * p.brow * .25; });
      arms.forEach(a => { const ph = a.side > 0 ? 0 : 1.7; const g = p.gest;
        a.sh.rotation.x = -(g * (.35 + .25 * Math.sin(p.t * 1.9 + ph)) + p.beat * .5); a.sh.rotation.z = a.side * (.07 + g * .12 + p.breath * 2);
        a.el.rotation.x = -(.12 + g * (.55 + .35 * Math.sin(p.t * 2.4 + ph + 1)) + p.beat * .4); });
    },
    apply() {
      m.skin.color.set(settings.skin); m.hair.color.set(settings.hair); m.top.color.set(settings.top); m.bottom.color.set(settings.bottom);
      short.visible = settings.hairStyle === 'short' || settings.hairStyle === 'long'; long.visible = settings.hairStyle === 'long'; afro.visible = settings.hairStyle === 'afro';
      return 'Built-in figure: colours, hairstyle and outfit applied.';
    }
  };
}

const MORPH = {
  open: ['jawopen', 'mouthopen', 'viseme_aa'], round: ['mouthfunnel', 'mouthpucker', 'viseme_o', 'viseme_u'],
  wide: ['mouthsmile', 'mouthsmileleft', 'mouthsmileright', 'viseme_e', 'viseme_i'], blink: ['eyeblinkleft', 'eyeblinkright', 'eyesclosed', 'blink', 'eyeblink_l', 'eyeblink_r']
};
function buildGLB(gltf, label) {
  const root = new THREE.Group(), model = gltf.scene; root.add(model);
  const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
  const s = 1.75 / (size.y || 1); model.scale.setScalar(s); model.position.set(-ctr.x * s, -box.min.y * s, -ctr.z * s);
  const meshes = [], bones = {}, mats = new Set(); let tris = 0;
  model.traverse(o => {
    if (o.isMesh || o.isSkinnedMesh) { o.frustumCulled = false; tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; [].concat(o.material).forEach(x => { mats.add(x); patchMaterial(x); });
      if (o.morphTargetDictionary) { const d = {}; Object.keys(o.morphTargetDictionary).forEach(k => d[k.toLowerCase()] = o.morphTargetDictionary[k]); meshes.push({ o, d }); } }
    if (o.isBone) { if (/^(mixamorig:?)?head$/i.test(o.name) || /head$/i.test(o.name) && !bones.head) bones.head = o; if (/jaw/i.test(o.name) && !bones.jaw) bones.jaw = o; if (/spine2?$|chest/i.test(o.name)) bones.spine = bones.spine || o; }
  });
  const setM = (list, v) => { let n = 0; meshes.forEach(({ o, d }) => list.forEach(k => { if (k in d) { o.morphTargetInfluences[d[k]] = v; n++; } })); return n; };
  const have = l => meshes.some(({ d }) => l.some(k => k in d));
  const lipSync = have(MORPH.open) || !!bones.jaw;
  const base = {}; Object.entries(bones).forEach(([k, b]) => base[k] = b.quaternion.clone());
  let mixer = null; const clip = gltf.animations.find(a => /idle/i.test(a.name)) || gltf.animations[0];
  if (clip) { mixer = new THREE.AnimationMixer(model); mixer.clipAction(clip).play(); }
  const morphNames = [...new Set(meshes.flatMap(m => Object.keys(m.d)))];
  const info = `${label}\nMeshes/triangles: ${tris | 0} tris, ${mats.size} materials\nMorph targets: ${morphNames.length ? morphNames.slice(0, 18).join(', ') + (morphNames.length > 18 ? '…' : '') : 'none'}\nLip sync: ${have(MORPH.open) ? 'morph targets ✔' : bones.jaw ? 'jaw bone (basic)' : '✘ none found — mouth will not move (model needs viseme/jawOpen morphs or a jaw bone)'}\nBlink: ${have(MORPH.blink) ? '✔' : '✘'}   Head bone: ${bones.head ? '✔' : '✘'}   Animations: ${gltf.animations.length ? gltf.animations.map(a => a.name).join(', ') : 'none (static pose)'}`;
  const e = new THREE.Euler(), q = new THREE.Quaternion();
  const rot = (k, x, y, z) => { if (bones[k]) { e.set(x, y, z); q.setFromEuler(e); bones[k].quaternion.copy(base[k]).multiply(q); } };
  return {
    kind: 'glb', root, info, lipSync, update(dt) { mixer && mixer.update(dt); },
    setMouth(o, w, r) { setM(MORPH.open, o * .8); setM(['mouthfunnel', 'mouthpucker', 'viseme_o', 'viseme_u'], r * .8); setM(['mouthsmile', 'mouthsmileleft', 'mouthsmileright'], w * .4); setM(['viseme_e', 'viseme_i'], w * .5); if (bones.jaw && !have(MORPH.open)) rot('jaw', o * .25, 0, 0); },
    setBlink(b) { setM(MORPH.blink, b); }, setLook() { },
    pose(p) { rot('head', p.hx, p.hy, p.hz); rot('spine', p.breath * 2, 0, 0); },
    apply() { return 'This is a 3D character. Tap “Customise” to change its face (from your photo), hair, clothes, shoes and colours. The pickers below only affect the simple placeholder figure.'; },
    dispose() { mixer && mixer.stopAllAction(); }
  };
}
async function loadGLBBuffer(buf, label, persist) {
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buf, '', res, rej));
  const a = buildGLB(gltf, label); window.echoModel = { label, buf }; window.echoLoad = (b, n) => loadGLBBuffer(b, n, true); window.echoPatch = m => [].concat(m).forEach(patchMaterial); setAvatar(a); $('#modelInfo').textContent = a.info;
  if (persist) { await idb.put('avatar', { name: label, buf }); if (settings.defaultCharacter) { settings.defaultCharacter = ''; saveSettings(); } }
  return a;
}

const BUILTIN = { urls: ['echo-character.glb', 'models/echo-character.glb'], name: 'Built-in character (echo-character.glb)' };
async function loadBuiltIn() { // looks next to index.html first (no folder needed), then in models/
  const errs = [];
  for (const u of BUILTIN.urls) { try { const r = await fetch(u); if (!r.ok) { errs.push(u + ': HTTP ' + r.status); continue; } const buf = await r.arrayBuffer(); if (buf.byteLength < 1000) { errs.push(u + ': file is empty'); continue; } window.__echoModelError = ''; return await loadGLBBuffer(buf, BUILTIN.name, false); } catch (e) { errs.push(u + ': ' + (e.message || e)); } }
  window.__echoModelError = errs.join(' | '); throw new Error(errs.join(' | '));
}

/* ============ look / quality ============ */
function applyLook() {
  holoU.uColor.value.set(settings.holo); holoU.uStrength.value = settings.holoStrength; holoU.uScan.value = settings.scan ? 1 : 0; holoU.uOn.value = settings.style === 'holo' ? 1 : 0;
  [...ringMats, pMat].forEach(m => m.color.set(settings.holo)); discMat.uniforms.c.value.set(settings.holo); beamMat.uniforms.c.value.set(settings.holo); rim.color.set(settings.holo);
  platform.visible = settings.platform && settings.style === 'holo'; particles.visible = platform.visible && !lowPerf;
  stageGroup.scale.setScalar(settings.scale); if (controls) controls.autoRotate = settings.autoRotate;
  $('#rotBtn').classList.toggle('on', settings.autoRotate);
  if (avatar && avatar.apply) $('#lookNote').textContent = avatar.apply();
  { const pp = $('#procPickers'); if (pp && avatar) pp.classList.toggle('hidden', avatar.kind === 'glb'); }
  setPixelRatio(); frameCamera();
}
let lowPerf = false;
function setPixelRatio() { if (!renderer) return; const d = window.devicePixelRatio || 1; const pr = settings.quality === 'low' || lowPerf ? 1 : settings.quality === 'high' ? Math.min(d, 3) : Math.min(d, 1.75); renderer.setPixelRatio(pr); resize(); }
function frameCamera(reset) {
  if (!controls) return; const asp = innerWidth / innerHeight, dist = asp < .8 ? 5.6 : asp < 1.3 ? 4.6 : 4.0;
  if (reset || !frameCamera.done) { camera.position.set(0, 1.25, dist); controls.target.set(0, 0.98, 0); controls.update(); frameCamera.done = true; }
}
function resize() { if (!renderer) return; renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }
addEventListener('resize', () => { resize(); frameCamera(true); });

/* ============ speech output + lip sync ============ */
const synth = window.speechSynthesis; let voices = [];
const lip = { text: '', active: false, aIdx: 0, aT: 0, cps: 14 };
let speakRes = null, state = 'idle', beat = 0;
function setState(s) { state = s; document.body.dataset.state = s; $('#statusTxt').textContent = { idle: 'Idle', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking…' }[s]; }
function loadVoices() { voices = synth ? synth.getVoices() : []; renderVoices(); }
if (synth) { synth.onvoiceschanged = loadVoices; }
const MALE_RE = /\b(male|david|mark|guy|george|james|daniel|ryan|alex|fred|tom|paul|richard|christopher|eric|liam|oliver|matthew|stefan|jorge|diego|thomas|hans|luca|klaus)\b|x-(iol|iom|tpd|rjs|gbb|gbd|afm|efm|ird)\b/i, FEMALE_RE = /\b(female|zira|samantha|susan|hazel|karen|moira|victoria|fiona|kate|serena|aria|jenny|libby|sonia|catherine|helena|laura|paulina|amelie|anna|elsa|alice)\b|x-(sfg|iob|iog|tpc|tpf|gba|gbc|gbg|afn|efn|ird)\b/i;
const charGender = () => (window.echoAvatar && window.echoAvatar.gender) || null; // 'm' | 'f' of the Character Studio character on stage
function voiceFor(lg) { // manual choice wins; otherwise prefer a voice whose gender matches the character
  const man = settings.voiceURI && voices.find(v => v.voiceURI === settings.voiceURI); if (man && lg === settings.lang) return man;
  const lp = lg.slice(0, 2).toLowerCase(), list = voices.filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(lp)), g = charGender();
  if (g) { const rx = g === 'm' ? MALE_RE : FEMALE_RE, c = list.filter(v => rx.test(v.name + ' ' + v.voiceURI)); if (c.length) return c.find(v => v.lang.replace('_', '-').toLowerCase() === lg.toLowerCase()) || c[0]; }
  return (lg === settings.lang ? pickVoice() : list[0]) || null;
}
function pitchFor(v) { // when no voice of the right gender exists, shift pitch so a male character does not sound female
  const g = charGender(), p = settings.pitch; if (!g || (settings.voiceURI && v && v.voiceURI === settings.voiceURI)) return p;
  const nm = v ? v.name + ' ' + v.voiceURI : ''; if (g === 'm') return MALE_RE.test(nm) ? p : Math.max(.1, p * .72); return MALE_RE.test(nm) && !FEMALE_RE.test(nm) ? Math.min(2, p * 1.3) : p;
}
const HOST = /github\.io$/.test(location.hostname) ? 'https://project-echo-4srn.onrender.com' : '';
const hostBase = () => (settings.serverBase || HOST).replace(/\/$/, '');
let guestCfg = null; // what the shared ECHO server offers to visitors (AI brain, voice)
async function loadGuestCfg() { try { const ac = new AbortController(); setTimeout(() => ac.abort(), 9000); const r = await fetch(hostBase() + '/api/config', { signal: ac.signal }); const j = r.ok ? await r.json() : null; guestCfg = j && j.guest ? j : null; } catch { guestCfg = null; } const lb = $('#elHostedRow'); if (lb) lb.classList.toggle('hidden', !(guestCfg && guestCfg.tts)); }
const personalLLM = () => settings.brain === 'llm' && !!(secrets.url && secrets.model), hostedLLM = () => !personalLLM() && !!guestCfg;
const hostedVoice = () => !!(guestCfg && guestCfg.tts) && settings.hostedVoice !== false && !(guestCfg.ttsOnly && charGender() && guestCfg.ttsOnly !== charGender());
const cloneActive = () => !!(settings.cloneOn && secrets.elKey && secrets.elVoiceId);
function pickVoice() { return voices.find(v => v.voiceURI === settings.voiceURI) || voices.find(v => v.lang === settings.lang) || voices.find(v => v.lang.startsWith(settings.lang.slice(0, 2))) || null; }
function stopSpeaking() { VC.stopClone(); llmAbort?.abort(); llmAbort = null; if (speakRes) saidEnd = performance.now(); const r = speakRes; speakRes = null; if (synth) synth.cancel(); lip.active = false; dispatchEvent(new Event('echo:hush')); if (state === 'speaking') setState('idle'); if (r) r(); }
function speakAsync(text) {
  stopSpeaking();
  const clean = text.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim(); if (!clean) return Promise.resolve();
  return new Promise(res => {
    speakRes = res; said = clean; saidParts = ''; setState('speaking');
    const parts = clean.match(/[^.!?\n。！？]+[.!?。！？]*\s*/g) || [clean]; let i = 0;
    let cloneBad = false; const finish = () => { if (speakRes !== res) return; speakRes = null; saidEnd = performance.now(); lip.active = false; setState(handsFree ? 'listening' : 'idle'); res(); };
    const startLip = (t) => { saidParts += t; dispatchEvent(new CustomEvent('echo:say', { detail: { t, lang: settings.lang, rate: settings.rate } })); lip.text = t.toLowerCase(); lip.aIdx = 0; lip.aT = performance.now(); lip.cps = 14 * settings.rate; lip.active = true; };
    if (!synth || settings.mute) { // silent captions-only mode: simulate timing so the avatar still "speaks"
      const step = () => { if (speakRes !== res) return; if (i >= parts.length) return finish(); const t = parts[i++]; startLip(t); setTimeout(step, t.length / (14 * settings.rate) * 1000 + 150); }; step(); return;
    }
    const next = () => {
      if (speakRes !== res) return; if (i >= parts.length) return finish();
      if ((cloneActive() || hostedVoice()) && !cloneBad) { const t0 = parts[i++]; (cloneActive() ? VC.playClone(secrets.elKey, secrets.elVoiceId, t0, d => { startLip(t0); if (d > .3) lip.cps = clamp(t0.length / d, 6, 30); beat = 1; }, () => speakRes !== res) : VC.playServer(hostBase(), secrets.remoteAccess, charGender(), t0, d => { startLip(t0); if (d > .3) lip.cps = clamp(t0.length / d, 6, 30); beat = 1; }, () => speakRes !== res)).then(ok => { if (speakRes !== res) return; lip.active = false; if (!ok) { cloneBad = true; toast('Cloned voice failed (' + (VC.playClone.lastError || 'unknown') + '). Using the phone voice.'); i--; } next(); }); return; }
      const t = parts[i++], u = new SpeechSynthesisUtterance(t), lg = speechLang(clean), v = voiceFor(lg); if (v) u.voice = v; u.lang = v ? v.lang : lg; u.rate = settings.rate; u.pitch = pitchFor(v);
      let wd = null, moved = false; // a voice engine that stalls must never leave ECHO stuck "speaking" (that would mute the microphone for good)
      const advance = () => { if (moved) return; moved = true; clearTimeout(wd); lip.active = false; next(); };
      u.onstart = () => { startLip(t); clearTimeout(wd); wd = setTimeout(advance, Math.max(5000, t.length / (5 * settings.rate) * 1000 + 3000)); };
      u.onboundary = e => { const now = performance.now(); if (lip.aIdx !== e.charIndex && now > lip.aT) { const dt = (now - lip.aT) / 1000, di = e.charIndex - lip.aIdx; if (dt > .05 && di > 0) lip.cps = lerp(lip.cps, clamp(di / dt, 6, 30), .4); } lip.aIdx = e.charIndex; lip.aT = now; beat = 1; };
      u.onend = advance; u.onerror = ev => { if (ev.error === 'canceled' || ev.error === 'interrupted') return; advance(); };
      wd = setTimeout(() => { if (speakRes !== res || moved) return; try { synth.cancel(); } catch { } advance(); }, 6000); // the engine never started this sentence
      try { synth.resume(); } catch { } synth.speak(u);
    }; next();
  });
}
const speak = t => { if (settings.disconnected) return Promise.resolve(); return speakAsync(t); };
const VOW = { a: [.95, .3, 0], e: [.55, .8, 0], i: [.3, .9, 0], o: [.65, 0, .9], u: [.35, 0, 1], y: [.3, .6, 0] };
function shapeFor(ch) {
  if (VOW[ch]) return VOW[ch];
  if ('bmp'.includes(ch)) return [0, 0, 0]; if ('fv'.includes(ch)) return [.12, .3, 0]; if ('wq'.includes(ch)) return [.3, 0, .8];
  if (/[a-z]/.test(ch)) return [.3, .2, 0]; if (/\d/.test(ch)) return [.35, .2, .2]; return [.04, 0, 0];
}

/* ============ live mic mirror (Live Human Presence) ============ */
const live = { on: false, ctx: null, an: null, buf: null, stream: null, level: 0 };
async function liveStart() {
  try {
    live.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    live.ctx = new (window.AudioContext || window.webkitAudioContext)(); live.an = live.ctx.createAnalyser(); live.an.fftSize = 512; live.buf = new Uint8Array(live.an.fftSize);
    live.ctx.createMediaStreamSource(live.stream).connect(live.an); live.on = true; $('#micBtn').classList.add('on'); setState('speaking'); $('#statusTxt').textContent = 'Live — mirroring your voice';
  } catch (e) { toast('Microphone unavailable: ' + e.message); }
}
function liveStop() { live.on = false; live.stream && live.stream.getTracks().forEach(t => t.stop()); live.ctx && live.ctx.close(); live.stream = live.ctx = null; $('#micBtn').classList.remove('on'); setState('idle'); }
function liveLevel() { live.an.getByteTimeDomainData(live.buf); let s = 0; for (const v of live.buf) { const d = (v - 128) / 128; s += d * d; } live.level = lerp(live.level, Math.sqrt(s / live.buf.length), .5); return live.level; }

/* ============ animation loop ============ */
const clock = new THREE.Clock(); const mouth = { o: 0, w: 0, r: 0 }; const gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 0 }; const blink = { v: 0, next: 2, t: -1 };
let gest = 0, frames = 0, fpsT = 0, fps = 60, lowCount = 0;
function frame() {
  requestAnimationFrame(frame); if (!hasGL) return;
  const dt = Math.min(clock.getDelta(), .1), t = clock.elapsedTime; const now = performance.now();
  holoU.uTime.value = t; beamMat.uniforms.t.value = t;
  if (settings.style === 'holo') { const fl = Math.random() < .004 ? .75 : 1; holoU.uStrength.value = lerp(holoU.uStrength.value, settings.holoStrength * fl, .5); }
  if (platform.visible) { const a = pPos; for (let i = 0; i < PN; i++) { a[i * 3 + 1] += pSeed[i] * dt; if (a[i * 3 + 1] > 2.3) a[i * 3 + 1] = 0; } pGeo.attributes.position.needsUpdate = true; ringMats[0].opacity = .75 + .2 * Math.sin(t * 2); }
  if (avatar) {
    avatar.update && avatar.update(dt);
    // mouth
    let tg = [0, 0, 0];
    if (live.on) { const a = clamp(liveLevel() * 5, 0, 1); tg = [a, .2, a > .5 ? .2 : 0]; }
    else if (lip.active) { const idx = Math.floor(lip.aIdx + (now - lip.aT) / 1000 * lip.cps); if (idx < lip.text.length) tg = shapeFor(lip.text[idx]).slice(); else tg = [0, 0, 0]; tg[0] *= .85 + .15 * Math.sin(t * 18); }
    const k = 1 - Math.pow(.0005, dt); mouth.o = lerp(mouth.o, tg[0], k); mouth.w = lerp(mouth.w, tg[1], k); mouth.r = lerp(mouth.r, tg[2], k); avatar.setMouth(mouth.o, mouth.w, mouth.r);
    // blink
    blink.next -= dt; if (blink.next <= 0 && blink.t < 0) { blink.t = 0; blink.next = 2 + Math.random() * 4; if (Math.random() < .15) blink.next = .25; }
    if (blink.t >= 0) { blink.t += dt; const p = blink.t / .16; blink.v = p < 1 ? Math.sin(p * Math.PI) : 0; if (p >= 1) blink.t = -1; } else blink.v = 0; avatar.setBlink(blink.v);
    // gaze
    gaze.next -= dt; if (gaze.next <= 0) { gaze.tx = (Math.random() - .5) * 1.4; gaze.ty = (Math.random() - .5) * .8; if (Math.random() < .6) { gaze.tx = 0; gaze.ty = 0; } gaze.next = .6 + Math.random() * 2.2; } gaze.x = lerp(gaze.x, gaze.tx, .2); gaze.y = lerp(gaze.y, gaze.ty, .2); avatar.setLook(gaze.x, gaze.y);
    // body language
    const speaking = state === 'speaking' && (lip.active || live.on), listening = state === 'listening';
    gest = lerp(gest, speaking ? 1 : 0, 1 - Math.pow(.02, dt)); beat = Math.max(0, beat - dt * 3.5);
    avatar.pose({ t, gest, beat, breath: Math.sin(t * 1.5) * .008, brow: listening ? .8 : speaking ? .3 + .3 * Math.sin(t * 3) : 0,
      hx: Math.sin(t * .7) * .03 + (listening ? .06 : 0) + (speaking ? Math.sin(t * 2.2) * .04 + mouth.o * .03 : 0), hy: Math.sin(t * .45) * .06 + gaze.x * .04 + (speaking ? Math.sin(t * 1.3) * .06 : 0), hz: Math.sin(t * .5) * .02 + (listening ? .05 : 0) });
  }
  controls && controls.update(); renderer.render(scene, camera);
  frames++; fpsT += dt; if (fpsT >= 1) { fps = frames / fpsT; frames = 0; fpsT = 0; if (fps < 24 && settings.quality === 'auto' && !lowPerf && ++lowCount >= 3) { lowPerf = true; setPixelRatio(); applyLook(); toast('Slow device detected — switched to lighter graphics.'); } else if (fps >= 24) lowCount = 0; if (document.body.dataset.screen === 'dash') renderDash(); }
}

/* ============ speech input ============ */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition; let rec = null;
/* hands-free conversation with barge-in: the mic stays on while ECHO talks */
let handsFree = false, said = '', saidParts = '', saidEnd = 0, llmAbort = null, barged = false;
const STOP_ONLY = /^(ok(ay)? )?(stop|wait|pause|hold on|be quiet|enough|shush)[.!]?$/i;
const headphones = () => localStorage.getItem('echo.headphones') === '1';
const busyNow = () => state === 'speaking' || state === 'thinking';
// is this the user, or ECHO's own voice coming back through the speaker?
function fromUser(t, opts) { const recent = state === 'speaking' || performance.now() - saidEnd < 1500 ? said : ''; return headphones() || !recent || isUserSpeech(t, recent, opts); }
function bargeIn() {
  const last = session.messages[session.messages.length - 1];
  if (state === 'speaking' && last?.role === 'echo') last.cut = saidParts.trim(); // the AI is told where it was cut off
  turnId++; if (pres && !pres.paused) pres.act = 'pause';
  stopSpeaking(); if (state === 'thinking') setState('idle');
}
function micOff() { handsFree = false; const r = rec; rec = null; r && r.abort(); $$('.mic').forEach(b => b.classList.remove('on')); if (state === 'listening') setState('idle'); }
const anyLang = () => localStorage.getItem('echo.anylang') === '1';
let heardLang = '';
const speechLang = t => anyLang() ? textLang(t, heardLang, settings.lang) : settings.lang;
function startRec() {
  if (!handsFree || rec || document.hidden || performance.now() < recWait) return;
  const r = rec = anyLang() ? new MultiRec({ url: secrets.url, key: secrets.key, isBusy: busyNow, headphones, onVoice: () => { if (busyNow() && headphones()) { barged = true; bargeIn(); } } }) : new SR(); r.lang = settings.lang;
  r.onfail = m => toast('Speech service failed (' + m + '). Check your Groq key.'); r.interimResults = true; r.continuous = true;
  r.onstart = () => { if (!busyNow()) setState('listening'); $$('.mic').forEach(b => b.classList.add('on')); micNoteClear(); };
  r.onresult = e => {
    micFails = 0; let interim = '', final = '';
    for (let i = e.resultIndex; i < e.results.length; i++) { const x = e.results[i]; if (x.isFinal) final += x[0].transcript; else interim += x[0].transcript; }
    const heard = (final || interim).trim(); if (!heard) return;
    if (e.language) heardLang = e.language;
    if (busyNow() && (headphones() || (rec?.whisper && fromUser(heard, { minForeign: 1, minRatio: .5 })) || (fromUser(heard, { minForeign: 2 }) && (state === 'speaking' || STOP_ONLY.test(heard) || heard.includes(' '))))) { barged = true; bargeIn(); }
    if (busyNow()) return;
    $('#caption').textContent = '🎤 ' + heard; setState('listening');
    if (final.trim()) { const mine = barged || fromUser(final, { minForeign: 1, minRatio: .5 }); barged = false; if (mine && !STOP_ONLY.test(final.trim())) send(final.trim()); }
  };
  r.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { micOff(); micGate(); }
    else if (e.error === 'audio-capture') { micOff(); setMicNote('🎤 No microphone found, or another app is using it. Tap here to try again.'); }
    else if (e.error === 'network') { if (performance.now() - netToast > 30000) { netToast = performance.now(); toast('Speech service unreachable — retrying. Check your internet connection.'); } }
  };
  r.onend = () => { if (rec !== r) return; rec = null; const quick = performance.now() - (r.t0 || 0) < 1200; micFails = quick ? Math.min(micFails + 1, 5) : 0; const wait = quick ? Math.min(250 * 2 ** micFails, 4000) : 250; recWait = performance.now() + wait - 30; setTimeout(startRec, wait); };
  r.t0 = performance.now(); try { r.start(); } catch (e) { rec = null; setTimeout(startRec, 1000); }
}
function listen() { // the mic button is now a mute / unmute switch: listening starts by itself
  if (settings.disconnected) return toast('Identity is disconnected.');
  if (settings.mode === 'live') { if (live.on) { settings.micAuto = false; saveSettings(); return liveStop(); } settings.micAuto = true; saveSettings(); return liveStart(); }
  if (handsFree) { settings.micAuto = false; saveSettings(); setMicNote(''); return micOff(); }
  if (anyLang() && !(secrets.url && secrets.key)) return toast('Any-language mode needs your Groq endpoint and key in the AI brain settings.');
  if (!anyLang() && !SR) return toast('Speech recognition is not supported in this browser. Use Chrome, or type instead.');
  settings.micAuto = true; saveSettings(); setMicNote(''); bargeIn(); handsFree = true; startRec();
}
/* ---- microphone that turns itself on and keeps itself on ---- */
let recWait = 0, booted = false, micFails = 0, netToast = 0, micNoteEl = null, thinkSince = 0;
function setMicNote(txt) {
  if (!micNoteEl) { micNoteEl = document.createElement('button'); micNoteEl.id = 'micNote'; micNoteEl.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);top:92px;z-index:9996;max-width:92vw;padding:10px 16px;border-radius:20px;border:1px solid #33e6ff;background:#0b1626f2;color:#e8f4ff;font:14px system-ui;display:none'; micNoteEl.onclick = () => { settings.micAuto = true; saveSettings(); ensureMic(true); }; document.body.append(micNoteEl); }
  micNoteEl.textContent = txt || ''; micNoteEl.style.display = txt ? 'block' : 'none';
}
const userActive = () => !navigator.userActivation || navigator.userActivation.hasBeenActive;
const micNoteClear = () => { if (userActive()) setMicNote(''); };
const micWanted = () => booted && settings.micAuto !== false && !settings.disconnected && $('#lock').classList.contains('hidden') && !document.hidden;
async function micPerm() { try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch { return 'unknown'; } }
function micGate() { micPerm().then(p => setMicNote(p === 'denied' ? '🎤 The microphone is blocked for this site. Allow it in the browser’s site settings, then tap here.' : '🎤 Tap here to turn on the microphone')); }
async function ensureMic(gesture) {
  if (!micWanted()) return;
  if (settings.mode === 'live') { if (document.body.dataset.screen === 'stage' && !live.on) { if ((await micPerm()) === 'denied') return micGate(); await liveStart(); } return; }
  if (handsFree && rec) return;
  if (anyLang() ? !(secrets.url && secrets.key) : !SR) { setMicNote(anyLang() ? '🎤 Any-language listening needs your Groq endpoint and key (Security → AI brain).' : '🎤 This browser has no speech recognition — type to Echo, or use Chrome.'); return; }
  const p = await micPerm(); if (p === 'denied') return micGate();
  if (!gesture && p !== 'granted' && !userActive()) return micGate(); // first visit: the browser needs one tap before it will ask for the microphone
  handsFree = true; startRec(); if (!userActive()) setMicNote('🔈 Tap anywhere once so Echo is allowed to speak aloud.'); else setMicNote('');
}
['pointerup', 'keydown', 'touchend', 'click'].forEach(ev => addEventListener(ev, e => { if (e.target.closest && e.target.closest('.mic')) return; micNoteClear(); if (booted && !handsFree && micWanted()) ensureMic(true); try { synth && synth.resume(); } catch { } }, { capture: true, passive: true }));
setInterval(() => { // watchdog: never stay "thinking" for ever, and bring the microphone back if it silently died
  if (!booted) return; const now = performance.now();
  if (state === 'thinking') { thinkSince ||= now; if (now - thinkSince > 45000) { thinkSince = 0; turnId++; llmAbort?.abort(); setState(handsFree ? 'listening' : 'idle'); toast('No reply from the AI brain — I am listening again.'); } } else thinkSince = 0;
  if (!micWanted()) return;
  if (settings.mode === 'live') { if (!live.on && document.body.dataset.screen === 'stage') ensureMic(); return; }
  if (handsFree && !rec) startRec(); else if (!handsFree) ensureMic();
}, 1500);
document.addEventListener('visibilitychange', () => { if (document.hidden) { const r = rec; rec = null; r && r.abort(); } else { startRec(); setTimeout(ensureMic, 300); } });
{ // a small round Stop button on the edge of the screen (only while Echo is busy), so it never covers the typing bar
  const stop = document.createElement('button'); stop.id = 'bargeBar'; stop.textContent = '■'; stop.title = 'Stop'; stop.setAttribute('aria-label', 'Stop');
  stop.style.cssText = 'position:fixed;right:12px;top:46%;z-index:9997;width:46px;height:46px;border-radius:50%;background:#b3203a;color:#fff;border:2px solid #fff3;font:20px system-ui;padding:0;box-shadow:0 4px 14px #0008'; stop.onclick = bargeIn; document.body.append(stop);
  setInterval(() => { stop.hidden = !busyNow(); }, 150);
  // "Any language" and "Headphones" are settings, so they live on the Voice settings screen instead of floating over the stage
  const mk = (id, label, checked, onchange) => { const l = document.createElement('label'); l.className = 'check'; const c = document.createElement('input'); c.type = 'checkbox'; c.id = id; c.checked = checked; c.onchange = () => onchange(c); l.append(c, ' ' + label); return l; };
  const hp = mk('hpSwitch', '🎧 I am wearing headphones (lets you interrupt Echo by talking)', headphones(), c => localStorage.setItem('echo.headphones', c.checked ? '1' : '0'));
  const al = mk('anySwitch', '🌍 Any language (sends short recordings of your speech to your Groq provider)', anyLang(), c => { if (c.checked && !confirm('Any-language mode sends short recordings of your speech to your AI provider (Groq) to be written as text. Allow?')) { c.checked = false; return; } localStorage.setItem('echo.anylang', c.checked ? '1' : '0'); micOff(); setTimeout(ensureMic, 300); });
  const host = $('#allVoices') && $('#allVoices').closest('label'); if (host) host.after(al, hp); else $('#s-voice .panel').append(al, hp);
}

/* ============ documents, retrieval ============ */
const STOP = new Set('the a an and or of to in on for with is are was were be it this that what who how when where why do does did you your i me my we can could would should about from at by as not no yes please tell'.split(' '));
const toks = s => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(w => w.length > 2 && !STOP.has(w));
function retrieve(q) {
  const qt = toks(q); if (!qt.length || !docs.length) return [];
  const all = docs.flatMap(d => d.chunks.map((c, i) => ({ d, c, i, t: toks(c.text + ' ' + (c.title || '')) })));
  const df = {}; qt.forEach(w => df[w] = all.filter(x => x.t.includes(w)).length);
  return all.map(x => ({ ...x, s: qt.reduce((a, w) => a + (x.t.filter(y => y === w).length ? (1 + Math.log(1 + x.t.filter(y => y === w).length)) * Math.log(1 + all.length / (1 + df[w])) : 0), 0) / Math.sqrt(qt.length) })).filter(x => x.s > 1.2).sort((a, b) => b.s - a.s).slice(0, 3);
}
function chunkText(text, title) {
  const paras = text.split(/\n{2,}|\r\n{2,}/).map(s => s.trim()).filter(Boolean), out = []; let cur = '';
  for (const p of paras) { if ((cur + p).length > 700 && cur) { out.push({ title, text: cur }); cur = ''; } cur += (cur ? '\n\n' : '') + p; while (cur.length > 1200) { const cut = cur.lastIndexOf('. ', 900); const n = cut > 200 ? cut + 1 : 900; out.push({ title, text: cur.slice(0, n).trim() }); cur = cur.slice(n).trim(); } }
  if (cur) out.push({ title, text: cur }); return out.map((c, i) => ({ ...c, title: `${title} · part ${i + 1}` }));
}
let jszipP; const getJSZip = () => jszipP || (jszipP = import('https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm').then(m => m.default));
const xmlText = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'g'))].map(m => m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
async function parseFile(f) {
  const n = f.name, ext = n.split('.').pop().toLowerCase();
  if (ext === 'pptx') {
    const Z = await getJSZip(), z = await Z.loadAsync(await f.arrayBuffer());
    const sl = Object.keys(z.files).filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => +a.match(/\d+/)[0] - +b.match(/\d+/)[0]);
    const chunks = []; for (const k of sl) { const num = k.match(/\d+/)[0]; const text = xmlText(await z.file(k).async('string'), 'a:t').join(' ').trim(); const nk = `ppt/notesSlides/notesSlide${num}.xml`; let notes = ''; if (z.file(nk)) notes = xmlText(await z.file(nk).async('string'), 'a:t').join(' ').replace(/^\d+\s*$/, '').trim(); chunks.push({ title: `Slide ${num}`, text: text || '(no text on this slide)', narration: notes && notes.length > 3 ? notes : (text || null) }); }
    return { type: 'Presentation', chunks };
  }
  if (ext === 'docx') { const Z = await getJSZip(), z = await Z.loadAsync(await f.arrayBuffer()); const xml = await z.file('word/document.xml').async('string'); const text = xml.split('</w:p>').map(p => xmlText(p, 'w:t').join('')).filter(Boolean).join('\n\n'); return { type: 'Document', chunks: chunkText(text, n) }; }
  if (ext === 'pdf') {
    const base = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.379/build/'; const pdfjs = await import(base + 'pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([await (await fetch(base + 'pdf.worker.min.mjs')).text()], { type: 'text/javascript' }));
    const pdf = await pdfjs.getDocument({ data: await f.arrayBuffer() }).promise, chunks = [];
    for (let p = 1; p <= pdf.numPages; p++) { const tc = await (await pdf.getPage(p)).getTextContent(); const text = tc.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim(); if (text) chunks.push({ title: `Page ${p}`, text }); }
    if (!chunks.length) throw new Error('No selectable text found (scanned PDFs need OCR, which is not in Stage 1).'); return { type: 'PDF', chunks };
  }
  if (['txt', 'md', 'csv', 'json'].includes(ext)) return { type: 'Text', chunks: chunkText(await f.text(), n) };
  throw new Error('Unsupported file type: .' + ext);
}
const media = []; // session-only video/image
async function addFiles(files) {
  for (const f of files) {
    if (/^(video|image)\//.test(f.type)) { media.push({ id: uid(), name: f.name, kind: f.type.startsWith('video') ? 'Video' : 'Image', url: URL.createObjectURL(f) }); continue; }
    $('#docMsg').textContent = 'Reading ' + f.name + '…';
    try { const r = await parseFile(f); let total = 0; r.chunks = r.chunks.filter(c => (total += c.text.length) < 400000); docs.push({ id: uid(), name: f.name, type: r.type, added: Date.now(), chunks: r.chunks }); toast(`Added ${f.name} (${r.chunks.length} sections)`); }
    catch (e) { toast(f.name + ': ' + e.message); }
  }
  $('#docMsg').textContent = ''; await store.set('docs', docs); renderDocs();
}

/* ============ presentation ============ */
let pres = null;
function renderSlide() { const c = pres.doc.chunks[pres.i]; $('#presTitle').textContent = `${pres.doc.name} — ${c.title} (${pres.i + 1}/${pres.doc.chunks.length})`; $('#presSlide').textContent = c.text; $('#presPause').textContent = pres.paused ? '▶ Resume' : '⏸ Pause'; }
async function startPres(doc, from = 0) {
  if (settings.disconnected) return toast('Identity is disconnected.');
  if (pres) endPres(); pres = { doc, i: from, id: uid(), act: null, paused: false, resume: null }; go('stage'); $('#presBar').classList.remove('hidden');
  const id = pres.id; if (settings.mode === 'ai' && !session.introDone) await announce();
  while (pres && pres.id === id && pres.i < doc.chunks.length) {
    renderSlide(); const c = doc.chunks[pres.i]; await speakAsync(c.narration || c.text); if (!pres || pres.id !== id) return;
    const a = pres.act; pres.act = null;
    if (a === 'next') pres.i++; else if (a === 'prev') pres.i = Math.max(0, pres.i - 1); else if (a === 'stop') return;
    else if (a === 'pause') { pres.paused = true; renderSlide(); for (; ;) { await new Promise(r => pres && (pres.resume = r)); if (!pres || pres.id !== id) return; if (pres.stay) { pres.stay = false; renderSlide(); continue; } break; } pres.paused = false; } else pres.i++;
  }
  if (pres && pres.id === id) { addMsg('echo', `That was the end of “${doc.name}”. Ask me anything about it.`); endPres(); }
}
function endPres() { if (!pres) return; const r = pres.resume; pres = null; stopSpeaking(); r && r(); $('#presBar').classList.add('hidden'); $('#presVideo').classList.add('hidden'); }
const presCtl = a => { if (!pres) return; if (a === 'stop') { pres.act = 'stop'; endPres(); return; }
  if (pres.paused && (a === 'next' || a === 'prev')) { pres.i = clamp(pres.i + (a === 'next' ? 1 : -1), 0, pres.doc.chunks.length - 1); pres.stay = true; const r = pres.resume; pres.resume = null; r && r(); return; } if (a === 'pause' && pres.paused) { const r = pres.resume; pres.resume = null; r && r(); return; } pres.act = a; stopSpeaking(); };

/* ============ conversation ============ */
let session = { id: uid(), start: Date.now(), mode: settings.mode, messages: [], introDone: false };
const ownerName = () => settings.owner || 'the owner';
async function announce() {
  session.introDone = true; const t = `Hello, I'm ${settings.name}, an AI representative of ${ownerName()}. ${settings.owner ? settings.owner + ' is not here in person.' : 'The owner is not here in person.'} How can I help?`;
  addMsg('echo', t); return speak(t);
}
function addMsg(role, text) {
  session.messages.push({ role, text, t: Date.now() });
  if (settings.historyOn && !sessions.includes(session)) sessions.unshift(session);
  if (sessions.length > 100) sessions.length = 100; if (settings.historyOn) store.set('history', sessions);
  renderChat(); $('#caption').textContent = role === 'echo' ? text : '';
}
async function send(text) {
  text = text.trim(); if (!text) return; if (settings.disconnected) return toast('Identity is disconnected.');
  stopSpeaking(); const myTurn = ++turnId;
  if (settings.mode === 'live') { addMsg('user', text); return speak(text); } // owner typed a line for their avatar to say aloud
  if (pres && !pres.paused) { pres.act = 'pause'; }
  if (!session.introDone) { session.introDone = true; }
  addMsg('user', text); setState('thinking'); let reply;
  try { reply = await think(text); } catch (e) { if (myTurn !== turnId || e.name === 'AbortError') { if (myTurn === turnId) setState('idle'); return; } reply = 'I could not reach my language model (' + e.message + '). Check the AI brain settings in Security.'; }
  if (myTurn !== turnId) return; addMsg('echo', reply); await speak(reply);
}
async function think(q) {
  const ctx = retrieve(q);
  if (personalLLM() || hostedLLM()) return llm(q, ctx);
  return offline(q, ctx);
}
function offline(q, ctx) {
  const s = q.toLowerCase().trim();
  const mem = s.match(/^(please )?remember (that )?(.+)/);
  if (mem) { if (!settings.memoryOn) return 'Memory is switched off. You can allow it in Security → Permissions & memory, and then I will remember it.'; memory.push({ id: uid(), text: mem[3], t: Date.now() }); store.set('memory', memory); renderMem(); return 'Okay, I will remember that: ' + mem[3] + '.'; }
  if (/what do you remember|what have you remembered/.test(s)) return !settings.memoryOn ? 'Memory is off, so I am not storing anything.' : memory.length ? 'I remember: ' + memory.map(m => m.text).join('; ') + '.' : 'I have not been asked to remember anything yet.';
  if (/forget (everything|all)/.test(s)) { memory = []; store.set('memory', memory); renderMem(); return 'Done. I have forgotten everything I was asked to remember.'; }
  if (/who are you|what are you|are you (a )?(real|human|ai)|are you (him|her|the owner)/.test(s)) return `I am ${settings.name}, an AI digital representative of ${ownerName()}. I am not ${ownerName()} and I am not a human.`;
  if (/^(hi|hello|hey|good (morning|afternoon|evening))\b/.test(s)) return `Hello! I am ${settings.name}, an AI representative of ${ownerName()}. How can I help?`;
  if (/\b(time|date|day)\b/.test(s) && /what|tell/.test(s)) return 'It is ' + new Date().toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }) + ' on your device.';
  const mathm = s.replace(/^(what('| i)?s|calculate|compute)\s+/, '').replace(/[?=]/g, '').replace(/\bx\b/g, '*').replace(/\^/g, '**').trim();
  if (/^[\d\s+\-*/().%]+$/.test(mathm) && /\d\s*[-+*/%]/.test(mathm)) { try { const v = Function('"use strict";return (' + mathm + ')')(); if (Number.isFinite(v)) return `${mathm} = ${+v.toFixed(10)}.`; } catch { } }
  if (/translat/.test(s)) return 'Translation needs a real language model. Connect one in Security → AI brain (a free local Ollama works) and I can translate. I will not guess.';
  if (ctx.length) { const top = ctx[0]; const sn = top.c.text.length > 420 ? top.c.text.slice(0, 420).replace(/\s+\S*$/, '') + '…' : top.c.text; return `From “${top.d.name}” (${top.c.title}): ${sn}`; }
  if (docs.length) return 'I could not find that in the uploaded materials, and I would rather not guess. Could you rephrase, or upload a document that covers it?';
  return 'I do not know that. My built-in brain is limited (greetings, maths, notes, and answers from documents you upload). Connect a language model in Security → AI brain for open questions, research and analysis.';
}
async function llm(q, ctx) {
  const sys = `You are ${settings.name}, an AI digital representative of ${ownerName()}. You are an AI: never claim to be ${ownerName()} or a human, and say so if asked. Your replies are spoken aloud: answer concisely in plain text, no markdown, in the language the user speaks. If you are not sure or do not know, say so plainly — never invent facts, figures, quotes or sources. When CONTEXT excerpts from uploaded documents are provided, rely on them and name the document; if they do not contain the answer, say it is not in the materials.` +
    (settings.memoryOn && memory.length ? '\nFacts the user asked you to remember: ' + memory.map(m => m.text).join('; ') : '') + (ctx.length ? '\nCONTEXT:\n' + ctx.map(x => `[${x.d.name} · ${x.c.title}]\n${x.c.text.slice(0, 1500)}`).join('\n\n') : '');
  const msgs = [{ role: 'system', content: sys + (anyLang() ? '\nReply in the same language and native script as the latest user message, even if the language changed. If it mixes languages, mix naturally. Do not translate unless asked.' : '') }, ...session.messages.slice(-14).map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.cut !== undefined ? m.cut + ' [interrupted by the user]' : m.text }))];
  llmAbort = new AbortController(); const shared = !personalLLM();
  const r = shared ? await fetch(hostBase() + '/api/chat', { signal: llmAbort.signal, method: 'POST', headers: { 'Content-Type': 'application/json', ...(secrets.remoteAccess ? { 'X-Echo-Token': secrets.remoteAccess } : {}) }, body: JSON.stringify({ messages: msgs, stream: false, maxTokens: 400 }) })
    : await fetch(secrets.url.replace(/\/$/, '') + '/chat/completions', { signal: llmAbort.signal, method: 'POST', headers: { 'Content-Type': 'application/json', ...(secrets.key ? { Authorization: 'Bearer ' + secrets.key } : {}) }, body: JSON.stringify({ model: secrets.model, messages: msgs, temperature: .3 }) });
  if (!r.ok) { let m = ''; if (shared) { try { m = (await r.json()).error; } catch { } } throw new Error(m || 'HTTP ' + r.status); } const j = await r.json(); const t = j.choices?.[0]?.message?.content; if (!t) throw new Error('empty reply'); return t.trim();
}

/* ============ security ============ */
let lockResolve = null, idleT = null;
const hasBio = () => !!settings.bioCred;
function askAuth(cancelable) {
  return new Promise(res => {
    micOff(); lockResolve = res; $('#lock').classList.remove('hidden'); $('#pinIn').value = ''; $('#lockMsg').textContent = '';
    $('#pinIn').classList.toggle('hidden', !vaultMeta()); $('#pinGo').classList.toggle('hidden', !vaultMeta()); $('#bioGo').classList.toggle('hidden', !(hasBio() && (!vaultMeta() || vaultKey))); $('#lockCancel').classList.toggle('hidden', !cancelable);
    if (vaultMeta()) setTimeout(() => $('#pinIn').focus(), 50);
  });
}
const unlockDone = ok => { $('#lock').classList.add('hidden'); const r = lockResolve; lockResolve = null; r && r(ok); setTimeout(ensureMic, 300); };
async function tryPin() {
  const pw = $('#pinIn').value, meta = vaultMeta(); if (!meta) return;
  try { const k = await deriveKey(pw, fromB64(meta.salt)); if (await decWith(k, meta.check) !== 'echo-ok') throw 0; vaultKey = k; unlockDone(true); } catch { $('#lockMsg').textContent = 'Wrong password.'; }
}
async function tryBio() {
  try { await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ id: fromB64(settings.bioCred), type: 'public-key' }], userVerification: 'required', timeout: 60000 } }); unlockDone(true); }
  catch (e) { $('#lockMsg').textContent = 'Biometric check failed or was cancelled.'; }
}
async function lockApp() { if (!vaultMeta() && !hasBio()) return toast('Set a password or enable biometrics first (Security).'); await askAuth(false); }
function resetIdle() { clearTimeout(idleT); if (settings.autoLock > 0 && (vaultMeta() || hasBio())) idleT = setTimeout(() => { if ($('#lock').classList.contains('hidden')) { stopSpeaking(); askAuth(false); } }, settings.autoLock * 60000); }
['pointerdown', 'keydown', 'touchstart'].forEach(e => addEventListener(e, resetIdle, { passive: true }));
async function setPassword() {
  const nw = $('#pinNew').value; if (nw.length < 6) return toast('Use at least 6 characters.');
  const meta = vaultMeta(); if (meta) { try { const k = await deriveKey($('#pinOld').value, fromB64(meta.salt)); if (await decWith(k, meta.check) !== 'echo-ok') throw 0; } catch { return toast('Current password is wrong.'); } }
  const salt = crypto.getRandomValues(new Uint8Array(16)); const k = await deriveKey(nw, salt); vaultKey = k;
  localStorage.setItem('echo.vault', JSON.stringify({ salt: toB64(salt), check: await encWith(k, 'echo-ok') })); await saveAllSensitive(); $('#pinNew').value = $('#pinOld').value = ''; renderSecurity(); toast('Password set. Your private data is now encrypted.');
}
async function removePassword() {
  const meta = vaultMeta(); if (!meta) return; try { const k = await deriveKey($('#pinOld').value, fromB64(meta.salt)); if (await decWith(k, meta.check) !== 'echo-ok') throw 0; } catch { return toast('Enter your current password in the first box.'); }
  vaultKey = null; localStorage.removeItem('echo.vault'); await saveAllSensitive(); $('#pinOld').value = ''; renderSecurity(); toast('Password removed. Data is no longer encrypted.');
}
async function bioEnable() {
  if (!window.PublicKeyCredential) return toast('This browser does not support biometric / device unlock.');
  try { const c = await navigator.credentials.create({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: 'PROJECT ECHO' }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'echo-owner', displayName: 'Echo owner' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000 } });
    settings.bioCred = toB64(c.rawId); saveSettings(); renderSecurity(); toast('Biometric unlock enabled.'); } catch (e) { toast('Could not enable: ' + (e.message || e.name)); }
}
async function setDisconnected(flag) {
  if (!flag && (vaultMeta() || hasBio())) { const ok = await askAuth(true); if (!ok) return; }
  settings.disconnected = flag; saveSettings(); if (flag) { stopSpeaking(); micOff(); live.on && liveStop(); endPres(); } renderDisc(); if (!flag) setTimeout(ensureMic, 300);
}
function renderDisc() { const d = settings.disconnected; $('#disc').classList.toggle('hidden', !d); $('#dock').classList.toggle('hidden', d); avatarRoot.visible = !d; platform.visible = !d && settings.platform && settings.style === 'holo'; $('#disconnectBtn').textContent = d ? 'Reconnect identity' : 'Disconnect identity'; }

/* ============ camera scan ============ */
let scanStream = null, scanStep = 0; const STEPS = [['front', 'Look straight at the camera, face inside the oval.'], ['left', 'Slowly turn your head to show your LEFT side.'], ['right', 'Now turn to show your RIGHT side.']];
async function scanStart() {
  try { scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 720, height: 960 } }); $('#scanVid').srcObject = scanStream; await $('#scanVid').play(); scanStep = 0; $('#scanShot').disabled = false; $('#scanStop').disabled = false; $('#scanStep').textContent = 'Step 1/3: ' + STEPS[0][1]; }
  catch (e) { toast('Camera unavailable: ' + e.message); }
}
function scanStop() { scanStream && scanStream.getTracks().forEach(t => t.stop()); scanStream = null; $('#scanVid').srcObject = null; $('#scanShot').disabled = true; $('#scanStop').disabled = true; }
async function scanShot() {
  const v = $('#scanVid'); if (!v.videoWidth) return; const c = document.createElement('canvas'); c.width = 240; c.height = Math.round(240 * v.videoHeight / v.videoWidth); const x = c.getContext('2d'); x.drawImage(v, 0, 0, c.width, c.height);
  const [name] = STEPS[scanStep]; identity.photos[name] = c.toDataURL('image/jpeg', .7);
  if (name === 'front') { const w = c.width, h = c.height, d = x.getImageData(w * .4, h * .42, w * .2, h * .1).data; let r = 0, g = 0, b = 0, n = d.length / 4; for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; } identity.skinSample = '#' + [r, g, b].map(v => Math.round(v / n).toString(16).padStart(2, '0')).join(''); }
  await store.set('identity', identity); scanStep++; renderIdentity();
  if (scanStep >= 3) { $('#scanStep').textContent = 'Scan complete. Photos are stored only on this device.'; scanStop(); } else $('#scanStep').textContent = `Step ${scanStep + 1}/3: ` + STEPS[scanStep][1];
}

/* ============ rendering / UI ============ */
function go(name) {
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === 's-' + name)); document.body.dataset.screen = name;
  $$('#tabs button[data-go]').forEach(b => b.classList.toggle('on', b.dataset.go === name)); $$('#drawer button').forEach(b => b.classList.toggle('on', b.dataset.go === name));
  $('#drawer').classList.add('hidden'); if (name !== 'stage' && live.on) liveStop(); if (name === 'dash') renderDash(); if (name !== 'identity') scanStop(); if (name === 'stage' && settings.mode === 'live') setTimeout(ensureMic, 150); history.replaceState(null, '', '#' + name);
}
function renderMode() {
  const ai = settings.mode === 'ai'; $('#modeChip').textContent = ai ? 'AI PRESENCE' : 'LIVE HUMAN'; $('#modeChip').className = 'chip ' + (ai ? 'ai' : 'live');
  $('#aiBanner').className = ai ? '' : 'live'; $('#aiBanner').textContent = ai ? `AI digital presence — not ${ownerName()} in person` : `Live presence — ${settings.owner || 'owner'} (mirrors your microphone)`;
  $$('.modecard').forEach(b => b.classList.toggle('sel', b.dataset.mode === settings.mode));
  $('#chatHint').textContent = ai ? 'AI mode: Echo answers using its brain and your documents.' : 'Live mode: lines you type are spoken aloud by your avatar. Tap the mic on the Echo screen to mirror your real voice.';
  $('#stageIn').placeholder = ai ? 'Type to Echo…' : 'Type a line for your avatar to speak…'; $('#micBtn').title = ai ? 'Talk to Echo' : 'Mirror my voice';
}
async function setMode(m, announceIt) {
  if (m === settings.mode && !announceIt) return; if (live.on) liveStop(); stopSpeaking(); micOff(); settings.mode = m; saveSettings(); session = { id: uid(), start: Date.now(), mode: m, messages: [], introDone: false }; renderMode(); renderChat();
  if (m === 'ai' && announceIt) { go('stage'); announce(); } else if (announceIt) { go('stage'); toast('Live mode: your voice is mirrored automatically. Tap 🎤 to mute.'); }
  setTimeout(ensureMic, 600);
}
function renderChat() { $('#chatLog').innerHTML = session.messages.map(m => `<div class="msg ${m.role}">${esc(m.text)}<small>${m.role === 'user' ? 'You' : (settings.mode === 'ai' ? settings.name + ' (AI)' : settings.owner || 'Owner')} · ${new Date(m.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></div>`).join(''); const l = $('#chatLog'); l.scrollTop = l.scrollHeight; }
function renderVoices() {
  const sel = $('#voiceSel'); if (!sel) return; const all = $('#allVoices').checked, lp = settings.lang.slice(0, 2); const list = voices.filter(v => all || v.lang.toLowerCase().startsWith(lp));
  sel.innerHTML = `<option value="">Automatic (best match)</option>` + list.map(v => `<option value="${esc(v.voiceURI)}" ${v.voiceURI === settings.voiceURI ? 'selected' : ''}>${esc(v.name)} — ${esc(v.lang)}</option>`).join('');
  $('#voiceInfo').textContent = !synth ? 'Speech synthesis is not supported here.' : `${voices.length} voice(s) installed on this device; ${list.length} shown. More voices/languages can be installed in Android Settings → Text-to-speech.`;
}
const LANGS = [['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['en-NG', 'English (Nigeria)'], ['en-IN', 'English (India)'], ['en-ZA', 'English (South Africa)'], ['fr-FR', 'Français'], ['es-ES', 'Español'], ['pt-BR', 'Português (Brasil)'], ['de-DE', 'Deutsch'], ['it-IT', 'Italiano'], ['ar-SA', 'العربية'], ['hi-IN', 'हिन्दी'], ['zh-CN', '中文'], ['ja-JP', '日本語'], ['sw-KE', 'Kiswahili'], ['ha-NG', 'Hausa (device support varies)'], ['yo-NG', 'Yorùbá (device support varies)'], ['ig-NG', 'Igbo (device support varies)']];
function renderDocs() {
  $('#docList').innerHTML = (docs.map(d => `<div class="item" data-id="${d.id}"><div class="t"><b>${esc(d.name)}</b><br><span class="muted small">${d.type} · ${d.chunks.length} sections</span></div><div class="row"><button data-act="present">Present</button><button data-act="del">Delete</button></div></div>`).join('') +
    media.map(m => `<div class="item" data-id="${m.id}"><div class="t"><b>${esc(m.name)}</b><br><span class="muted small">${m.kind} · this session only</span></div><div class="row"><button data-act="show">Show</button><button data-act="rm">Remove</button></div></div>`).join('')) || '<p class="muted small">Nothing uploaded yet.</p>';
}
function renderHist() {
  $('#histList').innerHTML = sessions.map(s => `<details class="item" style="display:block"><summary>${new Date(s.start).toLocaleString()} · ${s.mode === 'ai' ? 'AI presence' : 'Live'} · ${s.messages.length} msgs</summary>${s.messages.map(m => `<div class="msg ${m.role}" style="max-width:100%;margin:6px 0">${esc(m.text)}</div>`).join('')}<button data-del="${s.id}" class="danger">Delete session</button></details>`).join('') || '<p class="muted small">No saved sessions.</p>';
}
function renderMem() { $('#memList').innerHTML = memory.map(m => `<div class="item"><span class="t">${esc(m.text)}</span><button data-mem="${m.id}">✕</button></div>`).join('') || '<p class="muted small">Nothing remembered.</p>'; }
function renderIdentity() {
  $('#thumbs').innerHTML = Object.entries(identity.photos || {}).map(([k, v]) => `<div><img src="${v}" alt="${k}"><div class="small muted">${k}</div></div>`).join(''); $('#useSkin').classList.toggle('hidden', !identity.skinSample);
  if (identity.skinSample) $('#useSkin').textContent = 'Apply my skin tone (' + identity.skinSample + ')';
}
function renderSecurity() {
  $('#pinState').textContent = vaultMeta() ? 'on · data encrypted' : 'off'; $('#pinState').className = 'tag' + (vaultMeta() ? ' ok' : ''); $('#bioState').textContent = hasBio() ? 'enabled' : 'off'; $('#bioState').className = 'tag' + (hasBio() ? ' ok' : '');
  $('#llmUrl').value = secrets.url || ''; $('#llmModel').value = secrets.model || ''; $('#llmKey').value = secrets.key || ''; if ($('#elKey')) { $('#elKey').value = secrets.elKey || ''; $('#elUse').checked = !!settings.cloneOn; $('#elHosted').checked = settings.hostedVoice !== false; if ($('#elStatus')) $('#elStatus').textContent = secrets.elVoiceId ? 'You have a cloned voice saved.' : 'No cloned voice yet.'; } renderMem(); renderDisc();
}
const caps = () => [
  ['3D rendering (WebGL)', hasGL ? 'y' : 'n', hasGL ? 'Working' : 'Missing — hologram cannot render'],
  ['Speech output (TTS)', synth ? 'y' : 'n', synth ? voices.length + ' voices' : 'Unsupported'], ['Speech recognition', SR ? 'y' : 'n', SR ? 'Available (Chrome may use Google servers)' : 'Unsupported — use typing'],
  ['Microphone / camera API', navigator.mediaDevices ? 'y' : 'n', navigator.mediaDevices ? 'Available (permission asked on use)' : 'Needs https or localhost'], ['Encryption (WebCrypto)', crypto.subtle ? 'y' : 'n', crypto.subtle ? 'AES-GCM / PBKDF2' : 'Needs https or localhost'],
  ['Biometric unlock (WebAuthn)', window.PublicKeyCredential ? 'y' : 'n', window.PublicKeyCredential ? 'API present' : 'Unsupported'], ['Installable PWA', matchMedia('(display-mode: standalone)').matches ? 'y' : ('serviceWorker' in navigator ? 'p' : 'n'), matchMedia('(display-mode: standalone)').matches ? 'Running installed' : 'Use browser menu → Install app'],
  ['Live streaming to others', 'n', 'Stage 2 (needs WebRTC + server)'], ['Remote owner control', remoteStatus === 'connected' ? 'y' : settings.remoteOn ? 'p' : 'n', remoteStatus === 'connected' ? remoteDevices.length + ' paired phone(s), relay connected' : settings.remoteOn ? 'Enabled — ' + remoteStatus : 'Off (enable in Remote control)'], ['Alerts to other devices (push/email)', 'n', 'Not built — display only shows a notice when a phone pairs'], ['Voice cloning', 'n', 'Stage 3 (consent-gated)'], ['Photo → 3D face mesh', 'n', 'Stage 2 (reconstruction model)']
];
function renderDash() {
  const msgs = sessions.reduce((a, s) => a + s.messages.length, 0) + (sessions.includes(session) ? 0 : session.messages.length);
  $('#stats').innerHTML = [[fps.toFixed(0), 'FPS'], [settings.mode === 'ai' ? 'AI' : 'Live', 'Mode'], [sessions.length, 'Saved sessions'], [msgs, 'Messages'], [docs.length, 'Documents'], [memory.length, 'Memories'], [vaultMeta() ? 'On' : 'Off', 'Encryption'], [settings.disconnected ? 'Off' : 'On', 'Identity link']].map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join('');
  $('#caps').innerHTML = caps().map(([n, s, d]) => `<div class="cap"><span>${n}</span><i class="${s}">${s === 'y' ? '✔' : s === 'p' ? '◐' : '✘'} ${d}</i></div>`).join('');
}
function renderAll() { renderRemote(); renderMode(); renderChat(); renderDocs(); renderHist(); renderIdentity(); renderSecurity(); renderVoices(); }

/* ============ wiring ============ */
function bindSettings() {
  $$('[data-set]').forEach(el => {
    const k = el.dataset.set; if (el.type === 'checkbox') el.checked = !!settings[k]; else el.value = settings[k];
    el.addEventListener('input', () => { settings[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' || el.type === 'number' ? +el.value : el.value; saveSettings(); if (k === 'lang') { renderVoices(); } if (k === 'owner' || k === 'name') renderMode(); applyLook(); resetIdle(); });
  });
  $('#langSel').innerHTML = LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join(''); $('#langSel').value = settings.lang;
}
function wire() {
  document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) go(g.dataset.go); const m = e.target.closest('.modecard'); if (m) setMode(m.dataset.mode, true); });
  $('#menuBtn').onclick = () => $('#drawer').classList.toggle('hidden'); $('#moreBtn').onclick = () => $('#drawer').classList.toggle('hidden'); $('#modeChip').onclick = () => setMode(settings.mode === 'ai' ? 'live' : 'ai', true);
  $('#micBtn').onclick = $('#micBtn2').onclick = listen;
  ['#czBtn', '#czBtn2'].forEach(q => { const b = $(q); if (b) b.onclick = () => studio.open(); });
  ['#csNav', '#csHome'].forEach(q => { const b = $(q); if (b) b.onclick = () => { $('#drawer').classList.add('hidden'); studio.open(); }; });
  const sendFrom = (i) => () => { const v = i.value; i.value = ''; send(v); }; $('#stageSend').onclick = sendFrom($('#stageIn')); $('#chatSend').onclick = sendFrom($('#chatIn'));
  [['#stageIn', '#stageSend'], ['#chatIn', '#chatSend']].forEach(([a, b]) => $(a).addEventListener('keydown', e => { if (e.key === 'Enter') $(b).click(); }));
  $('#stopSpeak').onclick = () => { bargeIn(); }; $('#muteBtn').onclick = () => { settings.mute = !settings.mute; saveSettings(); $('#muteBtn').textContent = settings.mute ? '🔇 Voice off (captions)' : '🔊 Voice on'; stopSpeaking(); };
  $('#muteBtn').textContent = settings.mute ? '🔇 Voice off (captions)' : '🔊 Voice on';
  $('#rotBtn').onclick = () => { settings.autoRotate = !settings.autoRotate; saveSettings(); bindSync(); applyLook(); }; $('#resetCam').onclick = () => frameCamera(true);
  $('#presPrev').onclick = () => presCtl('prev'); $('#presNext').onclick = () => presCtl('next'); $('#presPause').onclick = () => presCtl('pause'); $('#presStop').onclick = () => presCtl('stop');
  $('#glbIn').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { const buf = await f.arrayBuffer(); await loadGLBBuffer(buf, f.name, true); toast('Model loaded and saved on this device.'); } catch (err) { toast('Could not load model: ' + (err.message || err)); } e.target.value = ''; };
  $('#glbReset').onclick = async () => { await idb.del('avatar'); settings.defaultCharacter = ''; saveSettings(); try { await loadBuiltIn(); toast('Using the built-in character. Your uploaded model file was removed from this device.'); } catch (e) { setAvatar(buildProcedural()); $('#modelInfo').textContent = avatar.info; toast('Built-in character could not be loaded; showing the simple figure.'); } };
  $('#scanStart').onclick = scanStart; $('#scanShot').onclick = scanShot; $('#scanStop').onclick = scanStop; $('#useSkin').onclick = () => { settings.skin = identity.skinSample; saveSettings(); bindSync(); applyLook(); toast('Skin tone applied to the built-in figure.'); };
  $('#voiceSel').onchange = e => { settings.voiceURI = e.target.value; saveSettings(); }; $('#allVoices').onchange = renderVoices;
  $('#testVoice').onclick = () => speakAsync(`Hello, I'm ${settings.name}, an AI representative of ${ownerName()}. This is how I sound.`);
  $('#testMic').onclick = async () => { try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); toast('Microphone permission granted ✔'); } catch (e) { toast('Microphone blocked: ' + e.message); } };
  $('#docIn').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  $('#docList').onclick = async e => {
    const b = e.target.closest('button'); if (!b) return; const id = b.closest('.item').dataset.id, d = docs.find(x => x.id === id), m = media.find(x => x.id === id);
    if (b.dataset.act === 'present') startPres(d);
    if (b.dataset.act === 'del') { docs = docs.filter(x => x !== d); await store.set('docs', docs); renderDocs(); }
    if (b.dataset.act === 'show') { go('stage'); $('#presBar').classList.remove('hidden'); const v = $('#presVideo'); $('#presTitle').textContent = m.name; $('#presSlide').textContent = ''; if (m.kind === 'Video') { v.classList.remove('hidden'); v.src = m.url; v.play().catch(() => { }); } else { $('#presSlide').innerHTML = `<img src="${m.url}" style="max-width:100%;max-height:30vh;border-radius:10px">`; } }
    if (b.dataset.act === 'rm') { media.splice(media.indexOf(m), 1); renderDocs(); }
  };
  $('#histList').onclick = async e => { const id = e.target.dataset.del; if (!id) return; sessions = sessions.filter(s => s.id !== id); await store.set('history', sessions); renderHist(); };
  $('#histClear').onclick = async () => { if (!confirm('Delete all saved sessions?')) return; sessions = []; await store.set('history', sessions); renderHist(); };
  $('#histExport').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(sessions, null, 2)], { type: 'application/json' })); a.download = 'echo-history.json'; a.click(); };
  $('#pinSet').onclick = setPassword; $('#pinRemove').onclick = removePassword; $('#bioOn').onclick = bioEnable; $('#bioOff').onclick = () => { settings.bioCred = ''; saveSettings(); renderSecurity(); };
  $('#lockNow').onclick = lockApp; $('#disconnectBtn').onclick = () => setDisconnected(!settings.disconnected); $('#reconnect').onclick = () => setDisconnected(false);
  $('#pinGo').onclick = tryPin; $('#pinIn').addEventListener('keydown', e => e.key === 'Enter' && tryPin()); $('#bioGo').onclick = tryBio; $('#lockCancel').onclick = () => unlockDone(false);
  $('#memList').onclick = async e => { const id = e.target.dataset.mem; if (!id) return; memory = memory.filter(m => m.id !== id); await store.set('memory', memory); renderMem(); };
  $('#memClear').onclick = async () => { memory = []; await store.set('memory', memory); renderMem(); };
  $('#llmSave').onclick = async () => { secrets = { ...secrets, url: $('#llmUrl').value.trim(), model: $('#llmModel').value.trim(), key: $('#llmKey').value.trim() }; await store.set('secrets', secrets); toast(vaultMeta() ? 'Saved (encrypted).' : 'Saved. Tip: set a password to encrypt the key.'); };
  /* voice cloning (ElevenLabs) */
  { let sample = null, recorder = null, recTimer = 0; const planEl = $('#elPlan'), stEl = $('#elStatus'), smEl = $('#elSample'), mk = $('#elMake');
    const refresh = () => { $('#elUse').checked = !!settings.cloneOn; stEl.textContent = secrets.elVoiceId ? 'You have a cloned voice saved.' : 'No cloned voice yet.'; mk.disabled = !(sample && $('#elConsent').checked && (secrets.elKey || $('#elKey').value.trim())); };
    const setSample = (b, sec) => { sample = b; smEl.textContent = b ? 'Sample ready: ' + Math.round(sec) + ' seconds' + (sec < 30 ? ' (short: 1 minute or more clones better)' : '') + '.' : 'No sample yet.'; refresh(); };
    const saveKey = async () => { const k = $('#elKey').value.trim(); if (k !== (secrets.elKey || '')) { secrets = { ...secrets, elKey: k }; await store.set('secrets', secrets); } return k; };
    $('#elCheck').onclick = async () => { const k = await saveKey(); if (!k) return toast('Paste your ElevenLabs key first.'); planEl.textContent = 'Checking…'; try { const p = await VC.checkKey(k); planEl.textContent = 'Key works. Plan: ' + p.tier + '. ' + (p.canClone ? 'Your plan allows voice cloning.' : 'Your plan does NOT allow voice cloning, so you would need to upgrade on the ElevenLabs website.') + ' Credits left this month: ' + p.left + ' of ' + p.limit + '.'; } catch (e) { planEl.textContent = 'Could not check the key: ' + e.message; } refresh(); };
    $('#elRec').onclick = async () => { const b = $('#elRec'); try { if (!recorder) { recorder = VC.createRecorder(); await recorder.start(); b.textContent = '■ Stop'; recTimer = setInterval(() => smEl.textContent = 'Recording… ' + Math.round(recorder.seconds) + ' s', 500); } else { const r = recorder; recorder = null; clearInterval(recTimer); b.textContent = '● Record'; smEl.textContent = 'Processing…'; const raw = await r.stop(), w = await VC.toWav(raw); setSample(w.blob, w.seconds); } } catch (e) { recorder = null; clearInterval(recTimer); b.textContent = '● Record'; smEl.textContent = 'Recording failed: ' + e.message; } };
    $('#elFileBtn').onclick = () => $('#elFile').click();
    $('#elFile').onchange = async e => { const f = e.target.files[0]; if (!f) return; smEl.textContent = 'Processing…'; try { const w = await VC.toWav(f); setSample(w.blob, w.seconds); } catch (er) { smEl.textContent = 'Could not read that audio file: ' + er.message; } };
    $('#elConsent').onchange = refresh; $('#elKey').oninput = refresh;
    mk.onclick = async () => { const k = await saveKey(); if (!k || !sample || !$('#elConsent').checked) return; mk.disabled = true; stEl.textContent = 'Creating your voice…'; try { if (secrets.elVoiceId) { try { await VC.deleteVoice(k, secrets.elVoiceId); } catch { } } const id = await VC.cloneVoice(k, (settings.owner || 'My') + ' ECHO voice', sample); secrets = { ...secrets, elVoiceId: id }; await store.set('secrets', secrets); settings.cloneOn = true; saveSettings(); stEl.textContent = 'Done. Your cloned voice is ready and switched on.'; toast('Cloned voice created.'); } catch (e) { stEl.textContent = 'Could not create the voice: ' + e.message; } refresh(); };
    $('#elDel').onclick = async () => { if (!secrets.elVoiceId) return toast('No cloned voice to delete.'); try { if (secrets.elKey) await VC.deleteVoice(secrets.elKey, secrets.elVoiceId); } catch (e) { stEl.textContent = 'ElevenLabs could not delete it (' + e.message + '). Removed from ECHO only.'; } secrets = { ...secrets, elVoiceId: '' }; await store.set('secrets', secrets); settings.cloneOn = false; saveSettings(); refresh(); };
    $('#elHosted').onchange = e => { settings.hostedVoice = e.target.checked; saveSettings(); };
    $('#elUse').onchange = e => { if (e.target.checked && !(secrets.elKey && secrets.elVoiceId)) { e.target.checked = false; return toast('Create your cloned voice first.'); } settings.cloneOn = e.target.checked; saveSettings(); };
    $('#elKey').value = secrets.elKey || ''; refresh(); }
  $('#llmTest').onclick = async () => { await $('#llmSave').onclick(); try { toast('Reply: ' + (await llm('Say "connected" in one word.', [])).slice(0, 60)); } catch (e) { toast('Connection failed: ' + e.message + ' (CORS? For Ollama set OLLAMA_ORIGINS)'); } };
  $('#eraseAll').onclick = async () => { if (!confirm('Erase ALL Echo data (settings, history, documents, model, photos) on this device?')) return; Object.keys(localStorage).filter(k => k.startsWith('echo.')).forEach(k => localStorage.removeItem(k)); await idb.clear().catch(() => { }); location.reload(); };
  wireRemote();
  let dip; addEventListener('beforeinstallprompt', e => { e.preventDefault(); dip = e; $('#installBtn').classList.remove('hidden'); }); $('#installBtn').onclick = async () => { if (dip) { dip.prompt(); dip = null; $('#installBtn').classList.add('hidden'); } };
  document.addEventListener('visibilitychange', () => { if (document.hidden) { stopSpeaking(); live.on && liveStop(); } });
}
const bindSync = () => $$('[data-set]').forEach(el => { const v = settings[el.dataset.set]; if (el.type === 'checkbox') el.checked = !!v; else el.value = v; });

/* ============ remote control (this device is the display) ============ */
let remote = null, remoteCreds = null, remoteStatus = 'off', remoteInfo = {}, remoteDevices = [], codeTimer = null, turnId = 0;
const clipS = (s, n) => String(s || '').slice(0, n);
const remoteApi = {
  isOn: () => !settings.disconnected,
  mode: () => settings.mode,
  docs: () => docs.map(d => ({ id: d.id, name: d.name, type: d.type, n: d.chunks.length })),
  presentation: () => pres ? { name: pres.doc.name, i: pres.i, n: pres.doc.chunks.length, paused: !!pres.paused, title: (pres.doc.chunks[Math.min(pres.i, pres.doc.chunks.length - 1)] || {}).title || '' } : null,
  power(on) {
    if (on) { settings.disconnected = false; saveSettings(); renderDisc(); toast('ECHO started from your remote.'); setTimeout(ensureMic, 300); return; }
    settings.disconnected = true; saveSettings(); turnId++; stopSpeaking(); micOff(); live.on && liveStop(); endPres(); renderDisc(); toast('ECHO stopped from your remote.');
  },
  speak(t) { go('stage'); addMsg(settings.mode === 'live' ? 'user' : 'echo', t); speak(t); },
  interrupt() { turnId++; if (pres && !pres.paused) presCtl('pause'); else stopSpeaking(); },     // also cancels an answer that is still being thought up
  instruct(t) { go('stage'); send(t); },
  setMode(m) { setMode(m, true); },
  present(id) { const d = docs.find(x => x.id === id); if (d) startPres(d); },
  presAction(a) { if (!pres) return; if (a === 'pause') { if (!pres.paused) presCtl('pause'); } else if (a === 'resume') { if (pres.paused) presCtl('pause'); } else presCtl(a); },
};
const remoteState = () => {
  const lastEcho = [...session.messages].reverse().find(m => m.role === 'echo');
  return { power: !settings.disconnected, mode: settings.mode, convState: state, speaking: state === 'speaking', presentation: remoteApi.presentation(), docs: remoteApi.docs(), caption: lastEcho ? clipS(lastEcho.text, 160) : '', name: settings.name };
};
function remoteBase() { const b = (settings.remoteBase || '').trim().replace(/\/$/, ''); return b || (/^https?:/.test(location.protocol) ? location.origin : ''); }
async function remoteStart() {
  if (remote) { remote.stop(true); remote = null; }
  if (!settings.remoteOn) { remoteStatus = 'off'; remoteInfo = {}; return renderRemote(); }
  const base = remoteBase(); if (!base) { remoteStatus = 'error'; remoteInfo = { message: 'Enter the address of your ECHO server.' }; return renderRemote(); }
  if (location.protocol === 'https:' && base.startsWith('http:') && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(base)) { remoteStatus = 'error'; remoteInfo = { message: 'This page is secure (https) so the server address must be https too.' }; return renderRemote(); }
  if (!/^https:/.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(base)) { remoteStatus = 'error'; remoteInfo = { message: 'Use an https:// server address so commands are encrypted in transit.' }; return renderRemote(); }
  remote = new RemoteDisplay({
    base, creds: remoteCreds, accessToken: secrets.remoteAccess || '', api: remoteApi, getPerms: () => settings.remotePerms || {}, getState: remoteState,
    saveCreds: async c => { remoteCreds = c; await store.set('remote', c); },
    onStatus: (s, info) => { remoteStatus = s; remoteInfo = info || {}; if (s === 'reset') toast('The relay was reset — paired phones must be paired again.'); if (s === 'connected') refreshDevices(); renderRemote(); },
    onDevices: () => refreshDevices(), onPaired: d => { hideCode(); toast(`New device paired: ${d.name}`); }, onRemoved: d => toast(`Device removed: ${d.name}`)
  });
  remote.start();
}
async function refreshDevices() { if (!remote || remoteStatus !== 'connected') { remoteDevices = []; return renderRemote(); } try { remoteDevices = await remote.devices(); } catch { } renderRemote(); }
async function ownerAuth() {
  if (!vaultMeta() && !hasBio()) { toast('Remote control needs owner authentication: set a password or enable biometrics in Security first.'); return false; }
  return askAuth(true);
}
function hideCode() { clearInterval(codeTimer); codeTimer = null; $('#pairBox').classList.add('hidden'); }
async function pairDevice() {
  if (!remote || remoteStatus !== 'connected') return toast('Connect to the relay first (see the status above).');
  if (!(await ownerAuth())) return;
  try {
    const r = await remote.createCode(); const base = remoteBase(); $('#pairBox').classList.remove('hidden'); $('#pairCode').textContent = r.code.slice(0, 3) + ' ' + r.code.slice(3);
    const url = `${location.origin}/remote.html#code=${r.code}` + (base !== location.origin ? `&server=${encodeURIComponent(base)}` : ''); $('#pairLink').value = url;
    clearInterval(codeTimer); const tick = () => { const s = Math.max(0, Math.round((r.expiresAt - Date.now()) / 1000)); $('#pairLeft').textContent = s ? `Expires in ${s}s · works once` : 'Expired'; if (!s) { clearInterval(codeTimer); $('#pairCode').textContent = '— — —'; } }; tick(); codeTimer = setInterval(tick, 500);
  } catch (e) { toast(e.message); }
}
async function removeDevice(id) { if (!(await ownerAuth())) return; try { await remote.removeDevice(id); toast('Device removed. It can no longer control ECHO.'); } catch (e) { toast(e.message); } refreshDevices(); }
async function removeAllDevices() { if (!remoteDevices.length) return; if (!(await ownerAuth())) return; try { await remote.removeAll(); toast('All devices removed.'); } catch (e) { toast(e.message); } refreshDevices(); }
function renderRemote() {
  const sT = { off: 'Remote control is off.', connecting: 'Connecting to the relay…', connected: 'Connected — this display can be controlled by paired phones.', reconnecting: 'Connection lost — reconnecting automatically…', error: 'Cannot start: ' + (remoteInfo.message || 'unknown error'), reset: 'Relay was reset — registering again…', replaced: remoteInfo.message || 'Another display took over this identity.', unauthorised: 'The relay rejected this display.', stopped: 'Stopped.' };
  const el = $('#remoteStatus'); if (!el) return; el.textContent = sT[remoteStatus] || remoteStatus; el.className = 'tag' + (remoteStatus === 'connected' ? ' ok' : ''); el.style.marginLeft = '0';
  $('#remoteOn').checked = !!settings.remoteOn; $('#remoteBase').value = settings.remoteBase || ''; $('#remoteAccess').value = secrets.remoteAccess || '';
  const p = settings.remotePerms || {}; [['rpPower', 'power'], ['rpSpeak', 'speak'], ['rpPresent', 'present'], ['rpMode', 'mode']].forEach(([id, k]) => { $('#' + id).checked = p[k] !== false; });
  $('#pairBtn').disabled = remoteStatus !== 'connected';
  $('#devList').innerHTML = remoteStatus !== 'connected' ? '<p class="muted small">Connect to the relay to see paired devices.</p>' : remoteDevices.map(d => `<div class="item"><div class="t"><b>${esc(d.name)}</b> <span class="tag ${d.online ? 'ok' : ''}">${d.online ? 'online' : 'offline'}</span><br><span class="muted small">Paired ${new Date(d.created).toLocaleDateString()} · last seen ${new Date(d.lastSeen).toLocaleString()}</span></div><button data-rm="${esc(d.id)}" class="danger">Remove</button></div>`).join('') || '<p class="muted small">No phones paired yet.</p>';
}
function wireRemote() {
  $('#remoteSave').onclick = async () => { settings.remoteOn = $('#remoteOn').checked; settings.remoteBase = $('#remoteBase').value.trim(); secrets = { ...secrets, remoteAccess: $('#remoteAccess').value.trim() }; saveSettings(); await store.set('secrets', secrets); hideCode(); remoteStart(); };
  $('#remoteOn').onchange = () => { $('#remoteSave').click(); };
  [['rpPower', 'power'], ['rpSpeak', 'speak'], ['rpPresent', 'present'], ['rpMode', 'mode']].forEach(([id, k]) => { $('#' + id).onchange = e => { settings.remotePerms = { ...(settings.remotePerms || {}), [k]: e.target.checked }; saveSettings(); }; });
  $('#pairBtn').onclick = pairDevice;
  $('#pairCancel').onclick = async () => { hideCode(); try { await remote.cancelCode(); } catch { } };
  $('#pairCopy').onclick = async () => { try { await navigator.clipboard.writeText($('#pairLink').value); toast('Link copied'); } catch { $('#pairLink').select(); } };
  $('#devList').onclick = e => { const id = e.target.dataset.rm; if (id) removeDevice(id); };
  $('#devAll').onclick = removeAllDevices;
}

/* ============ boot ============ */
async function boot() {
  window.__echoBoot = true;
  bindSettings(); wire(); resize(); setAvatar(buildProcedural());
  loadGuestCfg();
  if (synth) { loadVoices(); setTimeout(loadVoices, 600); }
  avatarRoot.visible = false; // no placeholder flash while the real character loads (renderDisc shows it again)
  try { await loadPreferred(); } catch (e) { $('#modelInfo').textContent = 'The built-in 3D character could not be loaded: ' + (e.message || e) + '\nUpload echo-character.glb next to index.html (and the new server.js), then reload.'; toast('3D character not found on the server (' + (e.message || e) + '). Showing the simple figure.'); }
  if (vaultMeta() || hasBio()) await askAuth(false);
  await loadSecure(); applyLook(); renderMode(); renderDisc(); resetIdle(); remoteStart();
  go(location.hash.slice(1) && $('#s-' + location.hash.slice(1)) ? location.hash.slice(1) : 'home'); frame();
  booted = true; ensureMic();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => { });
}
boot();
