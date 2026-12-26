/* PROJECT ECHO — Character Studio avatar engine.
   Loads a converted Microsoft Rocketbox template (MIT licence, see ROCKETBOX-LICENSE.txt) and applies a parameter set:
   body/face deformation, skin tone, face photo + facial details, hair, clothes (shell garments skinned to the same skeleton),
   accessories, and runs animation (stand / walk / talk gestures / wave), blinking, expressions and lip-sync. */
import { affine3 } from './customizer.js';

export const TEMPLATES = [
  { id: 'f01', g: 'f', name: 'Anna', desc: 'Fair skin · blond hair · 30s', face: [0, 0] },
  { id: 'f03', g: 'f', name: 'Mei', desc: 'Light-olive skin · long dark hair', face: [1, 0] },
  { id: 'f09', g: 'f', name: 'Helen', desc: 'Light skin · mature · cardigan', face: [2, 0] },
  { id: 'f14', g: 'f', name: 'Claire', desc: 'Light skin · short brown hair', face: [3, 0] },
  { id: 'm04', g: 'm', fixedHair: true, name: 'Marcus', desc: 'Brown skin · natural hair · jacket', face: [0, 1] },
  { id: 'm08', g: 'm', name: 'Daniel', desc: 'Fair skin · short hair · young', face: [1, 1] },
  { id: 'm12', g: 'm', name: 'Kwame', desc: 'Dark skin · short hair · denim', face: [2, 1] },
  { id: 'm14', g: 'm', name: 'Robert', desc: 'Light skin · bald · mature', face: [3, 1] },
];
export const SKIN_TONES = ['#f3d2b8', '#e9bd96', '#d9a074', '#c0834f', '#9b6238', '#7a4a2a', '#5a3420', '#3e2415'];
export const EXPRESSIONS = {
  neutral: {}, smile: { mouthSmileLeft: .6, mouthSmileRight: .6, cheekSquintLeft: .25, cheekSquintRight: .25 },
  happy: { mouthSmileLeft: .95, mouthSmileRight: .95, cheekSquintLeft: .5, cheekSquintRight: .5, eyeSquintLeft: .25, eyeSquintRight: .25, browInnerUp: .15 },
  sad: { mouthFrownLeft: .6, mouthFrownRight: .6, browInnerUp: .8, browDownLeft: .15, browDownRight: .15, mouthLowerDownLeft: .1 },
  surprised: { eyeWideLeft: .8, eyeWideRight: .8, browInnerUp: .8, browOuterUpLeft: .7, browOuterUpRight: .7, jawOpen: .35 },
  angry: { browDownLeft: .95, browDownRight: .95, eyeSquintLeft: .4, eyeSquintRight: .4, noseSneerLeft: .45, noseSneerRight: .45, mouthFrownLeft: .3, mouthFrownRight: .3 },
  thinking: { browOuterUpLeft: .7, browDownRight: .3, mouthPucker: .25, eyeSquintRight: .2, mouthSmileLeft: .1 },
};
export const defaults = id => ({
  tpl: id, height: null, build: 0, skin: null,
  face: { width: 0, jaw: 0, chin: 0, eyeSize: 0, eyeSpace: 0, noseW: 0, noseL: 0, lips: 0, mouthW: 0, brow: 0, cheek: 0 },
  hair: { style: 'template', color: null }, beard: { style: 'none', color: '#2a1a10' },
  det: { freckles: 0, lip: null, blush: 0, shadow: null, brows: 0 },
  outfit: { top: { t: 'none', c: '#2f6fed', p: 'solid', c2: '#ffffff' }, bottom: { t: 'none', c: '#222a38', p: 'solid', c2: '#ffffff' }, full: { t: 'none', c: '#c0392b', p: 'solid', c2: '#f5c542' }, shoes: { t: 'none', c: '#1c1c1c' } },
  acc: { glasses: { t: 'none', c: '#111111' }, hat: { t: 'none', c: '#c0392b' }, ear: { t: 'none', c: '#d4af37' }, neck: { t: 'none', c: '#d4af37' }, wrist: { t: 'none', c: '#9aa3ad' } },
  photo: null,
});

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hex = c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
const toHex = (r, g, b) => '#' + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');

export function createRB(env) {
  const { THREE, GLTFLoader } = env; const base = env.base || '';
  const bufCache = new Map(), animCache = new Map(), imgCache = new Map();
  const fetchBuf = async url => { if (!bufCache.has(url)) { bufCache.set(url, fetch(base + url).then(async r => { if (!r.ok) throw new Error(url + ': HTTP ' + r.status); const b = await r.arrayBuffer(); if (b.byteLength < 1000) throw new Error(url + ' is empty'); return b; })); } try { return await bufCache.get(url); } catch (e) { bufCache.delete(url); throw e; } };
  const parse = buf => new Promise((res, rej) => new GLTFLoader().parse(buf.slice(0), '', res, rej));
  async function loadAnims(g) { const k = g === 'f' ? 'anim-f.glb' : 'anim-m.glb'; if (!animCache.has(k)) animCache.set(k, fetchBuf(k).then(parse).then(x => x.animations)); return animCache.get(k); }
  const loadImg = src => { if (!imgCache.has(src)) imgCache.set(src, new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('image')); i.src = src; })); return imgCache.get(src); };
  const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const patch = m => { try { env.patch && env.patch(m); } catch (e) { } return m; };

  /* ------- procedural textures ------- */
  const hairBump = (() => { let t; return () => { if (t) return t; const c = mkCanvas(128, 128); const x = c.getContext('2d'); x.fillStyle = '#808080'; x.fillRect(0, 0, 128, 128); for (let i = 0; i < 900; i++) { const g = 60 + Math.random() * 140; x.fillStyle = `rgb(${g},${g},${g})`; x.beginPath(); x.arc(Math.random() * 128, Math.random() * 128, 1 + Math.random() * 3, 0, 7); x.fill(); } t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(5, 5); return t; }; })();
  const braidBump = (() => { let t; return () => { if (t) return t; const c = mkCanvas(32, 16), x = c.getContext('2d'); x.fillStyle = '#777'; x.fillRect(0, 0, 32, 16); x.strokeStyle = '#eee'; x.lineWidth = 3; x.beginPath(); for (let i = -1; i < 3; i++) { x.moveTo(i * 16, 0); x.lineTo(i * 16 + 8, 8); x.lineTo(i * 16, 16); } x.stroke(); t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 1); return t; }; })();
  function patternTex(p, c1, c2) {
    if (p === 'solid') return null;
    const S = 256, c = mkCanvas(S, S), x = c.getContext('2d'); x.fillStyle = c1; x.fillRect(0, 0, S, S); x.fillStyle = c2; x.strokeStyle = c2;
    if (p === 'stripes') { for (let i = 0; i < 8; i++) x.fillRect(0, i * 32 + 8, S, 12); }
    else if (p === 'plaid') { x.globalAlpha = .55; for (let i = 0; i < 4; i++) { x.fillRect(i * 64 + 8, 0, 18, S); x.fillRect(0, i * 64 + 8, S, 18); } x.globalAlpha = 1; x.fillStyle = '#000'; x.globalAlpha = .25; for (let i = 0; i < 4; i++) { x.fillRect(i * 64 + 40, 0, 4, S); x.fillRect(0, i * 64 + 40, S, 4); } }
    else if (p === 'ankara') { x.lineWidth = 5; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const cx = i * 64 + 32, cy = j * 64 + 32; x.beginPath(); x.arc(cx, cy, 22, 0, 7); x.stroke(); x.beginPath(); x.arc(cx, cy, 10, 0, 7); x.fill(); x.fillStyle = '#111'; for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; x.beginPath(); x.arc(cx + Math.cos(a) * 29, cy + Math.sin(a) * 29, 3, 0, 7); x.fill(); } x.fillStyle = c2; } }
    else if (p === 'kente') { const cols = [c2, '#1e8a3a', '#111111', '#d92b2b']; for (let i = 0; i < 8; i++) { x.fillStyle = cols[i % 4]; x.fillRect(i * 32, 0, 32, S); } x.globalAlpha = .5; x.fillStyle = c1; for (let j = 0; j < 8; j += 2) x.fillRect(0, j * 32, S, 16); x.globalAlpha = 1; }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
  }

  /* ------- skin / hair recolouring of baked textures ------- */
  class Tinted {
    constructor(mat, kind) { this.mat = mat; this.kind = kind; const img = mat.map.image; this.W = img.width; this.H = img.height; this.cv = mkCanvas(this.W, this.H); this.cx = this.cv.getContext('2d', { willReadFrequently: true }); this.cx.drawImage(img, 0, 0); this.orig = this.cx.getImageData(0, 0, this.W, this.H); this.tex = new THREE.CanvasTexture(this.cv); this.tex.flipY = false; this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 4; this.tex.wrapS = mat.map.wrapS; this.tex.wrapT = mat.map.wrapT; mat.map = this.tex; mat.needsUpdate = true; this.ref = null; this.computeMask(); }
    computeMask() {
      const d = this.orig.data, n = this.W * this.H, m = this.mask = new Uint8Array(n); let sr = 0, sg = 0, sb = 0, c = 0;
      for (let i = 0; i < n; i++) {
        const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], a = d[i * 4 + 3]; let v = 0;
        if (this.kind === 'hair') v = a > 128 ? 255 : 0;
        else { const rb = r - b; if (r > g && rb > 10 && g >= b * .9) { const q = (g - b) / Math.max(1, rb), lum = (r + g + b) / 765; v = clamp((rb - 10) / 25, 0, 1) * (q > .1 && q < .66 ? 1 : q < .1 ? q / .1 : clamp(1 - (q - .66) / .12, 0, 1)) * clamp((.92 - lum) * 12, 0, 1) * 255; } }
        m[i] = v; if (v > 200) { sr += r; sg += g; sb += b; c++; }
      }
      this.ref = c ? [sr / c, sg / c, sb / c] : [150, 110, 90];
    }
    strip(m) { // paint baked clothes areas (mask m, 1 byte per pixel, or null) with the skin colour
      if (!this.base) { this.base = new Uint8ClampedArray(this.orig.data); this.baseMask = this.mask.slice(); }
      const d = this.orig.data; d.set(this.base); this.mask.set(this.baseMask);
      if (m) { const R = this.ref; for (let i = 0; i < m.length; i++) if (m[i]) { const j = i * 4; d[j] = R[0]; d[j + 1] = R[1]; d[j + 2] = R[2]; d[j + 3] = 255; this.mask[i] = 255; } }
    }
    tint(target) { // target hex or null (restore). Keeps shading: pixel * target / reference
      const o = this.orig.data, out = this.cx.createImageData(this.W, this.H), d = out.data, n = this.W * this.H;
      if (!target) d.set(o);
      else { const t = hex(target), R = this.ref, kr = t[0] / R[0], kg = t[1] / R[1], kb = t[2] / R[2], hairK = this.kind === 'hair'; const lumRef = (R[0] * .299 + R[1] * .587 + R[2] * .114);
        for (let i = 0; i < n; i++) { const j = i * 4, m = this.mask[i] / 255; d[j + 3] = o[j + 3]; if (!m) { d[j] = o[j]; d[j + 1] = o[j + 1]; d[j + 2] = o[j + 2]; continue; }
          let r, g, b; if (hairK) { const k = (o[j] * .299 + o[j + 1] * .587 + o[j + 2] * .114) / lumRef; r = t[0] * k; g = t[1] * k; b = t[2] * k; } else { r = o[j] * kr; g = o[j + 1] * kg; b = o[j + 2] * kb; }
          d[j] = o[j] + (clamp(r, 0, 255) - o[j]) * m; d[j + 1] = o[j + 1] + (clamp(g, 0, 255) - o[j + 1]) * m; d[j + 2] = o[j + 2] + (clamp(b, 0, 255) - o[j + 2]) * m; } }
      this.cx.putImageData(out, 0, 0); this.tex.needsUpdate = true;
    }
  }

  /* =========================================================== build =========================================================== */
  async function build(params0, hooks = {}) {
    const P = JSON.parse(JSON.stringify(params0)); const T = TEMPLATES.find(t => t.id === P.tpl) || TEMPLATES[0]; P.tpl = T.id;
    const [buf, anims] = await Promise.all([fetchBuf('tpl-' + T.id + '.glb'), loadAnims(T.g).catch(() => [])]);
    const gltf = await parse(buf), model = gltf.scene;
    model.updateMatrixWorld(true);
    const bones = {}, skins = [], morphMeshes = []; const parts = {};
    model.traverse(o => { if (o.isBone) bones[o.name] = o; if (o.isSkinnedMesh) { o.frustumCulled = false; skins.push(o); parts[o.name] = o; if (o.morphTargetDictionary) morphMeshes.push(o); } });
    const skeleton = skins[0].skeleton, boneIdx = n => skeleton.bones.indexOf(bones[n]);
    const wp = n => new THREE.Vector3().setFromMatrixPosition(bones[n].matrixWorld);
    const matOf = k => skins.map(s => s.material).find(m => m.name === k);
    const bodyMeshes = skins.filter(s => s.material.name === 'body'), headMeshes = skins.filter(s => s.material.name === 'head');
    [...new Set(skins.map(s => s.material))].forEach(m => { m.side = m.name === 'hair' ? THREE.DoubleSide : THREE.FrontSide; patch(m); });

    /* landmarks (bind pose, cm) */
    const eL = wp('LEye'), eR = wp('REye'), nose = wp('MNose'), mU = wp('MUpperLip'), mB = wp('MBottomLip'), neck = wp('Neck'), headP = wp('Head'), pelvis = wp('Pelvis');
    const mouth = mU.clone().add(mB).multiplyScalar(.5), eyeY = (eL.y + eR.y) / 2, u = Math.max(.6, (eyeY - mouth.y) / 6.8);
    const allPos = m => m.geometry.attributes.position.array;
    let top = -1e9, minY = 1e9, hx0 = 1e9, hx1 = -1e9, hz0 = 1e9, hz1 = -1e9;
    headMeshes.forEach(m => { const a = allPos(m); for (let i = 0; i < a.length; i += 3) { if (a[i + 1] > top) top = a[i + 1]; if (a[i + 1] > eyeY - u) { hx0 = Math.min(hx0, a[i]); hx1 = Math.max(hx1, a[i]); hz0 = Math.min(hz0, a[i + 2]); hz1 = Math.max(hz1, a[i + 2]); } } });
    skins.forEach(m => { const a = allPos(m); for (let i = 1; i < a.length; i += 3) if (a[i] < minY) minY = a[i]; });
    const H0 = top - minY;
    const faceZ = (x, y) => { let z = -1e9; headMeshes.forEach(m => { const a = allPos(m); for (let i = 0; i < a.length; i += 3) if (Math.abs(a[i] - x) < 1.4 * u && Math.abs(a[i + 1] - y) < 1.4 * u && a[i + 2] > z) z = a[i + 2]; }); return z < -1e8 ? 8 : z; };
    const chin = new THREE.Vector3(0, mouth.y - 5.5 * u, 0); chin.z = faceZ(0, chin.y);
    const L = { eL, eR, nose, mouth, chin, neck, u, eyeY };
    const skull = { c: new THREE.Vector3((hx0 + hx1) / 2, eyeY + (top - eyeY) * .42, (hz0 + hz1) / 2), rx: (hx1 - hx0) / 2, ry: (top - eyeY) * .58 + .2 * u, rz: (hz1 - hz0) / 2, top };
    const brw = new THREE.Vector3(0, eyeY + .9 * u, faceZ(0, eyeY + .9 * u));
    const cheekL = new THREE.Vector3(3.5 * u, mouth.y + .9 * u, faceZ(3.5 * u, mouth.y + .9 * u) - .3);

    const restPos = new Map(); skeleton.bones.forEach(b => restPos.set(b, new THREE.Vector3().setFromMatrixPosition(b.matrixWorld))); const restM = new Map(); skeleton.bones.forEach(b => restM.set(b, new THREE.Matrix4().copy(b.matrixWorld).invert())); const restInv = b => restM.get(b);
    const root = new THREE.Group(); root.add(model);
    const avatar = { kind: 'glb', studio: true, root, params: P, template: T, lipSync: true, info: `Character Studio · ${T.name} (${T.g === 'f' ? 'female' : 'male'} template) · Microsoft Rocketbox (MIT)\nFace expressions: ${46} morph targets · Lip sync: visemes · Animations: stand, walk, talk gestures, wave · Blink · Head & eye movement` };

    /* ---- deformable geometry registry ---- */
    const reg = []; const regGeo = (geo, skip) => { reg.push({ geo, orig: geo.attributes.position.array.slice() }); };
    skins.forEach(s => regGeo(s.geometry));
    function deform() {
      const F = P.face, b = P.build, g2 = (a, r) => Math.exp(-a / (r * r)), d2 = (x, y, z, c) => (x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2;
      const flat = Object.values(F).every(v => !v) && !b;
      reg.forEach(({ geo, orig }) => {
        const pos = geo.attributes.position, a = pos.array; if (flat) { a.set(orig); pos.needsUpdate = true; return; }
        for (let i = 0; i < a.length; i += 3) {
          let x = orig[i], y = orig[i + 1], z = orig[i + 2];
          const hm = sstep(neck.y + 2, neck.y + 8, y);
          if (hm > 0) {
            x *= 1 + .07 * F.width * hm;
            const wj = hm * Math.pow(clamp((eyeY - y) / (eyeY - chin.y), 0, 1), 1.3); x *= 1 + .14 * F.jaw * wj;
            if (F.chin) { const w = g2(d2(x, y, z, chin), 2.8 * u); y -= 1.0 * u * F.chin * w; z += .35 * F.chin * w; }
            for (const e of [eL, eR]) { const d = d2(x, y, z, e); if (F.eyeSize) { const w = g2(d, 1.9 * u), s = 1 + .35 * F.eyeSize * w; x = e.x + (x - e.x) * s; y = e.y + (y - e.y) * s; } if (F.eyeSpace) x += Math.sign(e.x) * .55 * u * F.eyeSpace * g2(d, 2.4 * u); }
            { const d = d2(x, y, z, nose); if (F.noseW) { const w = g2(d, 1.9 * u); x = nose.x + (x - nose.x) * (1 + .5 * F.noseW * w); } if (F.noseL) { const w = g2(d, 2.2 * u); z += .7 * u * F.noseL * w; y -= .25 * u * F.noseL * w; } }
            { const d = d2(x, y, z, mouth); if (F.lips) { const w = g2(d, 1.7 * u); y = mouth.y + (y - mouth.y) * (1 + .5 * F.lips * w); z += .25 * F.lips * w; } if (F.mouthW) { const w = g2(d, 3.4 * u); x = mouth.x + (x - mouth.x) * (1 + .28 * F.mouthW * w); } }
            if (F.brow) y += .55 * u * F.brow * g2(d2(x, y, z, brw), 2.6 * u) * (Math.abs(x) < 6 * u ? 1 : .4);
            if (F.cheek) for (const sx of [1, -1]) { const c = { x: sx * cheekL.x, y: cheekL.y, z: cheekL.z }, w = g2(d2(x, y, z, c), 2.4 * u); z += .6 * u * F.cheek * w; x += sx * .35 * u * F.cheek * w; }
          }
          if (b) { const wb = 1 - sstep(neck.y - 3, neck.y + 2, y); x *= 1 + .13 * b * wb; z = (z - pelvis.z) * (1 + .1 * b * wb) + pelvis.z; }
          a[i] = x; a[i + 1] = y; a[i + 2] = z;
        }
        pos.needsUpdate = true; geo.computeBoundingSphere();
      });
    }
    const setHeight = () => { const h = P.height || H0; const s = h / H0 * .01; model.scale.setScalar(s); model.position.set(0, -minY * s, 0); root.updateMatrixWorld(true); };

    /* ---- skin & face layers ---- */
    let headT = null, bodyT = null, hairT = null; const mustHead = () => headT || (matOf('head') && (headT = new Tinted(matOf('head'), 'skin'))), mustBody = () => bodyT || (bodyT = new Tinted(matOf('body'), 'skin')), mustHair = () => hairT || (matOf('hair') && matOf('hair').map && (hairT = new Tinted(matOf('hair'), 'hair')));
    const FW = 512, FH = 640, toFace = [[eL.x, eL.y], [eR.x, eR.y], [mouth.x, mouth.y]], faceDst = [[.7 * FW, .38 * FH], [.3 * FW, .38 * FH], [.5 * FW, .72 * FH]];
    const mFace = affine3(toFace, faceDst);
    function faceLayer(photoImg) {
      const c = mkCanvas(FW, FH), x = c.getContext('2d', { willReadFrequently: true }); let any = false; const rnd = (() => { let s = 12345; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
      if (photoImg && P.photo) {
        const mk = P.photo.mk, mp = affine3([[mk[0][0], mk[0][1]], [mk[1][0], mk[1][1]], [mk[2][0], mk[2][1]]], faceDst);
        if (mp) {
          x.save(); x.setTransform(...mp); x.drawImage(photoImg, 0, 0); x.restore();
          // tone-match the photo to the skin colour of this character
          const tgt = P.skin ? hex(P.skin) : null; const patches = [[.3, .62], [.7, .62], [.5, .5]]; let sr = 0, sg = 0, sb = 0, n = 0;
          patches.forEach(([px, py]) => { const d = x.getImageData(px * FW - 14, py * FH - 14, 28, 28).data; for (let i = 0; i < d.length; i += 4) { sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; n++; } });
          if (tgt && n) { const g = [tgt[0] / (sr / n), tgt[1] / (sg / n), tgt[2] / (sb / n)].map(v => 1 + (clamp(v, .6, 1.6) - 1) * .85); const id = x.getImageData(0, 0, FW, FH), d = id.data; for (let i = 0; i < d.length; i += 4) { d[i] = clamp(d[i] * g[0], 0, 255); d[i + 1] = clamp(d[i + 1] * g[1], 0, 255); d[i + 2] = clamp(d[i + 2] * g[2], 0, 255); } x.putImageData(id, 0, 0); }
          x.globalCompositeOperation = 'destination-in'; x.save(); x.translate(.5 * FW, .56 * FH); x.scale(.4 * FW, .43 * FH); const gr = x.createRadialGradient(0, 0, .55, 0, 0, 1); gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = gr; x.beginPath(); x.arc(0, 0, 1, 0, 7); x.fill(); x.restore(); x.globalCompositeOperation = 'source-over'; any = true;
        }
      }
      const D = P.det, dots = (n, f, col, a, r) => { x.fillStyle = col; for (let i = 0; i < n; i++) { const px = rnd() * FW, py = rnd() * FH; if (!f(px / FW, py / FH)) continue; x.globalAlpha = a * (.5 + rnd() * .5); x.beginPath(); x.arc(px, py, r * (.6 + rnd() * .8), 0, 7); x.fill(); } x.globalAlpha = 1; };
      if (D.blush > 0) { [[.3, .58], [.7, .58]].forEach(([px, py]) => { const g = x.createRadialGradient(px * FW, py * FH, 0, px * FW, py * FH, .13 * FW); g.addColorStop(0, `rgba(225,90,110,${.38 * D.blush})`); g.addColorStop(1, 'rgba(225,90,110,0)'); x.fillStyle = g; x.fillRect(0, 0, FW, FH); }); any = true; }
      if (D.shadow) { const c3 = hex(D.shadow); [[.3, .335], [.7, .335]].forEach(([px, py]) => { const g = x.createRadialGradient(px * FW, py * FH, 0, px * FW, py * FH, .11 * FW); g.addColorStop(0, `rgba(${c3},.5)`); g.addColorStop(1, `rgba(${c3},0)`); x.fillStyle = g; x.fillRect(0, 0, FW, FH); }); any = true; }
      if (D.lip) { const c3 = hex(D.lip); x.fillStyle = `rgba(${c3},.62)`; x.beginPath(); x.ellipse(.5 * FW, .722 * FH, .078 * FW, .026 * FH, 0, 0, 7); x.fill(); any = true; }
      if (D.freckles > 0) { dots(Math.round(900 * D.freckles), (a, b) => ((a - .5) / .27) ** 2 + ((b - .54) / .12) ** 2 < 1 && !(Math.abs(a - .5) < .05 && b > .45 && b < .6), '#8a4f2b', .5, 2.2); any = true; }
      if (D.brows > 0) { x.strokeStyle = `rgba(30,18,10,${.55 * D.brows})`; x.lineWidth = 9 * D.brows + 2; x.lineCap = 'round'; [[.2, .3, .45, .3]].forEach(() => { x.beginPath(); x.moveTo(.2 * FW, .31 * FH); x.quadraticCurveTo(.3 * FW, .275 * FH, .4 * FW, .295 * FH); x.stroke(); x.beginPath(); x.moveTo(.6 * FW, .295 * FH); x.quadraticCurveTo(.7 * FW, .275 * FH, .8 * FW, .31 * FH); x.stroke(); }); any = true; }
      const B = P.beard; if (B.style !== 'none') {
        const reg2 = { stubble: (a, b) => ((a - .5) / .3) ** 2 + ((b - .78) / .24) ** 2 < 1 && b > .62 && !(((a - .5) / .09) ** 2 + ((b - .722) / .03) ** 2 < 1), full: (a, b) => ((a - .5) / .36) ** 2 + ((b - .74) / .3) ** 2 < 1 && b > .6 && !(((a - .5) / .09) ** 2 + ((b - .722) / .03) ** 2 < 1), goatee: (a, b) => ((a - .5) / .12) ** 2 + ((b - .83) / .09) ** 2 < 1 || (((a - .5) / .15) ** 2 + ((b - .66) / .035) ** 2 < 1), moustache: (a, b) => ((a - .5) / .17) ** 2 + ((b - .665) / .035) ** 2 < 1 };
        const dens = B.style === 'stubble' ? 5000 : 9000, al = B.style === 'stubble' ? .22 : .55; dots(dens, reg2[B.style], B.color, al, B.style === 'stubble' ? 1.1 : 1.8); any = true;
      }
      return any ? c : null;
    }
    let headBusy = false, headDirty = false;
    async function refreshHead() {
      if (headBusy) { headDirty = true; return; } headBusy = true;
      try { do { headDirty = false; const H = mustHead(); if (!H) break; H.tint(P.skin);
        let img = null; if (P.photo) { try { img = await loadImg(P.photo.src); } catch (e) { } }
        const fl = faceLayer(img);
        if (fl && mFace) { const ctx = H.cx; ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); const W = H.W, Hh = H.H;
          headMeshes.forEach(m => { const pos = allPosOrig(m), nrm = m.geometry.attributes.normal.array, uv = m.geometry.attributes.uv.array, idx = m.geometry.index.array;
            for (let t = 0; t < idx.length; t += 3) { const v = [idx[t], idx[t + 1], idx[t + 2]]; if ((nrm[v[0] * 3 + 2] + nrm[v[1] * 3 + 2] + nrm[v[2] * 3 + 2]) / 3 < .3) continue;
              const src = v.map(i => { const q = mFaceApply(pos[i * 3], pos[i * 3 + 1]); return q; }); if (src.some(s => s[0] < -20 || s[0] > FW + 20 || s[1] < -20 || s[1] > FH + 20)) continue;
              const dst = v.map(i => [uv[i * 2] * W, uv[i * 2 + 1] * Hh]); const m3 = affine3(src, dst); if (!m3) continue;
              const cx0 = (dst[0][0] + dst[1][0] + dst[2][0]) / 3, cy0 = (dst[0][1] + dst[1][1] + dst[2][1]) / 3;
              ctx.save(); ctx.beginPath(); dst.forEach((p, k) => { const dx = p[0] - cx0, dy = p[1] - cy0, l = Math.hypot(dx, dy) || 1, q = [p[0] + dx / l * .7, p[1] + dy / l * .7]; k ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath(); ctx.clip(); ctx.setTransform(...m3); ctx.drawImage(fl, 0, 0); ctx.restore(); } });
          ctx.restore(); H.tex.needsUpdate = true; }
        if (hooks.onFace) hooks.onFace(); } while (headDirty); } finally { headBusy = false; }
    }
    const mFaceApply = (x, y) => [mFace[0] * x + mFace[2] * y + mFace[4], mFace[1] * x + mFace[3] * y + mFace[5]];
    const origPos = new Map(); const allPosOrig = m => { if (!origPos.has(m)) origPos.set(m, m.geometry.attributes.position.array.slice()); return origPos.get(m); };
    headMeshes.forEach(allPosOrig); // pristine (pre-deform) positions for UV projection

    /* ---- hair ---- */
    const headBone = bones.Head; const toLocal = (bone, geo) => { geo.applyMatrix4(restInv(bone)); return geo; };
    const dispose = o => { o.traverse(n => { if (n.geometry) n.geometry.dispose(); }); };
    const bump = (dx, dy, dz, f, a) => a * Math.sin(f * dx * 1.7 + 1.3) * Math.sin(f * dy * 1.3 + .7) * Math.sin(f * dz * 1.9 + 2.1);
    function capGeo(sx, sy, sz, lift, tF, tB, noise, nf, ring = 14, seg = 40) {
      const pos = [], idx = [], uv = [], c = skull.c;
      for (let j = 0; j <= ring; j++) for (let i = 0; i <= seg; i++) { uv.push(i / seg * 3, j / ring * 3);
        const ph = i / seg * Math.PI * 2, tm = (tF + (tB - tF) * Math.pow((1 - Math.cos(ph)) / 2, .6)) * Math.PI / 180, th = j / ring * tm;
        const dx = Math.sin(th) * Math.sin(ph), dy = Math.cos(th), dz = Math.sin(th) * Math.cos(ph), nz = noise ? bump(dx, dy, dz, nf, noise) + noise * .5 : 0;
        pos.push(c.x + skull.rx * sx * dx * (1 + nz), c.y + lift + skull.ry * sy * dy * (1 + nz * .6), c.z + skull.rz * sz * dz * (1 + nz));
      }
      for (let j = 0; j < ring; j++) for (let i = 0; i < seg; i++) { const a = j * (seg + 1) + i, b = a + 1, d = a + seg + 1, e = d + 1; idx.push(a, d, b, b, d, e); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
    }
    function curtainGeo(len, w0, w1, front = .9) {
      const pos = [], idx = [], uv = [], c = skull.c, seg = 36, rings = 14, yTop = c.y - skull.ry * .05;
      for (let j = 0; j <= rings; j++) { const t = j / rings; for (let i = 0; i <= seg; i++) { uv.push(i / seg * 3, t * 6); const ph = front + (Math.PI * 2 - 2 * front) * i / seg, y = yTop - t * len, wide = w0 + (w1 - w0) * t, sway = Math.sin(t * 3 + ph * 2) * .25 * t;
        pos.push(c.x + skull.rx * wide * Math.sin(ph) * (1 + sway * .2), y, c.z - 1.2 * t + skull.rz * (1.07 + .06 * t) * Math.cos(ph) * (Math.cos(ph) > 0 ? .8 : 1)); } }
      for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) { const a = j * (seg + 1) + i, b = a + 1, d = a + seg + 1, e = d + 1; idx.push(a, d, b, b, d, e); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
    }
    function braidsGeo(n, len) {
      const geos = [], c = skull.c;
      for (let k = 0; k < n; k++) {
        const ph = 1.0 + (Math.PI * 2 - 2.0) * (k + .5) / n, th = (58 + 22 * ((k * 7) % 5) / 4) * Math.PI / 180, sx = Math.sin(th) * Math.sin(ph), sz = Math.sin(th) * Math.cos(ph), sy = Math.cos(th);
        const p0 = new THREE.Vector3(c.x + skull.rx * 1.06 * sx, c.y + skull.ry * 1.06 * sy, c.z + skull.rz * 1.06 * sz), pts = [p0];
        for (let s = 1; s <= 8; s++) { const t = s / 8; pts.push(new THREE.Vector3(p0.x * (1 + .08 * t) + Math.sin(t * 5 + k) * .4, p0.y - t * len, Math.min(p0.z, neck.z + 4) - t * 1.5 - (sz > 0 ? 2.5 * t : 0))); }
        geos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 28, .62, 6, false));
      }
      return geos;
    }
    let hairGroup = null;
    function applyHair() {
      if (hairGroup) { headBone.remove(hairGroup); dispose(hairGroup); hairGroup = null; }
      const H = P.hair, st = H.style, tpl = parts.hair; if (tpl) tpl.visible = st === 'template';
      const hm = mustHair(); if (hm) hm.tint(st === 'template' ? H.color : null);
      if (st === 'template' || st === 'none') return;
      const col = H.color || '#2a1c14', m = patch(new THREE.MeshStandardMaterial({ color: col, roughness: .9, metalness: 0, side: THREE.DoubleSide, bumpMap: hairBump(), bumpScale: 1.2 }));
      const g = new THREE.Group(), add = (geo, mat = m) => { const me = new THREE.Mesh(geo, mat); me.frustumCulled = false; g.add(me); return me; };
      if (st === 'buzz') add(capGeo(1.015, 1.015, 1.015, 0, 70, 128, 0, 1));
      else if (st === 'short') add(capGeo(1.06, 1.07, 1.06, .1, 72, 135, .01, 9));
      else if (st === 'natural') add(capGeo(1.45, 1.3, 1.4, .6, 80, 125, .07, 7, 22, 56));
      else if (st === 'curly') add(capGeo(1.25, 1.18, 1.22, .4, 76, 128, .09, 13, 24, 64));
      else if (st === 'bun') { add(capGeo(1.06, 1.07, 1.06, .1, 72, 135, .01, 9)); const sg = new THREE.SphereGeometry(skull.rx * .42, 20, 14); sg.translate(skull.c.x, skull.c.y + skull.ry * .95, skull.c.z - skull.rz * .45); add(sg); }
      else if (st === 'straight' || st === 'long') { add(capGeo(1.07, 1.08, 1.08, .1, 72, 138, .005, 6)); add(curtainGeo(st === 'long' ? skull.c.y - pelvis.y - 3 : skull.c.y - neck.y + 9, 1.1, st === 'long' ? 1.55 : 1.4)); }
      else if (st === 'braids') { add(capGeo(1.06, 1.07, 1.06, .1, 72, 135, .01, 9)); const bm = patch(new THREE.MeshStandardMaterial({ color: col, roughness: .85, bumpMap: braidBump(), bumpScale: 2.5 })); braidsGeo(14, skull.c.y - neck.y + 14).forEach(geo => add(geo, bm)); }
      g.children.forEach(c => toLocal(headBone, c.geometry));
      hairGroup = g; headBone.add(g);
    }
    /* the bun sphere is positioned in model space; fix by baking inside applyHair above (translate before toLocal) */

    /* ---- clothes (shell garments sharing the skeleton) ---- */
    const BM = bodyMeshes; const grpOf = n => /Clavicle/.test(n) ? 'clav' : /UpperArm/.test(n) ? 'uarm' : /Forearm/.test(n) ? 'farm' : /Hand|Finger/.test(n) ? 'hand' : /Thigh/.test(n) ? 'thigh' : /Calf/.test(n) ? 'calf' : /Foot|Toe/.test(n) ? 'foot' : /^(Spine|Spine1|Spine2)$/.test(n) ? 'spine' : /Pelvis|^Root$/.test(n) ? 'pelvis' : /Neck|Head/.test(n) ? 'neck' : 'other';
    const wpS = n => bones[n] ? restPos.get(bones[n]).clone() : new THREE.Vector3();
    const lim = { L_UpperArm: wpS('L_UpperArm'), L_Forearm: wpS('L_Forearm'), L_Hand: wpS('L_Hand'), R_UpperArm: wpS('R_UpperArm'), R_Forearm: wpS('R_Forearm'), R_Hand: wpS('R_Hand'), L_Thigh: wpS('L_Thigh'), L_Calf: wpS('L_Calf'), L_Foot: wpS('L_Foot'), R_Thigh: wpS('R_Thigh'), R_Calf: wpS('R_Calf'), R_Foot: wpS('R_Foot') };
    const seg01 = (p, a, b) => { const d = b.clone().sub(a), l2 = d.lengthSq() || 1; return clamp(p.clone().sub(a).dot(d) / l2, -1, 3); };
    const waistY = pelvis.y + 9, kneeY = lim.L_Calf.y, ankleY = lim.L_Foot.y;
    // per-vertex info of body meshes
    const vinfo = BM.map(m => { const g = m.geometry, p = g.attributes.position.array, si = g.attributes.skinIndex.array, sw = g.attributes.skinWeight.array, n = p.length / 3, grp = new Array(n), arm = new Float32Array(n); const v = new THREE.Vector3();
      for (let i = 0; i < n; i++) { let bi = si[i * 4], bw = sw[i * 4]; for (let k = 1; k < 4; k++) if (sw[i * 4 + k] > bw) { bw = sw[i * 4 + k]; bi = si[i * 4 + k]; } const nm = skeleton.bones[bi].name, gr = grpOf(nm); grp[i] = gr; v.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]); const sd = /^L_/.test(nm) ? 'L_' : /^R_/.test(nm) ? 'R_' : (p[i * 3] > 0 ? 'L_' : 'R_');
        arm[i] = gr === 'uarm' ? seg01(v, lim[sd + 'UpperArm'], lim[sd + 'Forearm']) : gr === 'farm' ? seg01(v, lim[sd + 'Forearm'], lim[sd + 'Hand']) : gr === 'thigh' ? seg01(v, lim[sd + 'Thigh'], lim[sd + 'Calf']) : gr === 'calf' ? seg01(v, lim[sd + 'Calf'], lim[sd + 'Foot']) : 0; }
      return { m, grp, arm, p }; });
    const hipBox = (() => { let mx = 0, mz = 0, n = 0; vinfo.forEach(({ p }) => { for (let i = 0; i < p.length; i += 3) if (p[i + 1] > pelvis.y - 6 && p[i + 1] < pelvis.y + 4 && Math.abs(p[i]) < 30) { mx = Math.max(mx, Math.abs(p[i])); mz = Math.max(mz, Math.abs(p[i + 2] - pelvis.z)); n++; } }); return { rx: mx || 16, rz: mz || 11 }; })();
    const tor = (g, y, hem) => (g === 'spine' || g === 'clav' || g === 'pelvis' || g === 'thigh') && y > hem || g === 'clav';
    const garmentDefs = {
      tshirt: { f: (g, a, y) => tor(g, y, pelvis.y - 3) || (g === 'uarm' && a < .55), off: 1.1 },
      longsleeve: { f: (g, a, y) => tor(g, y, pelvis.y - 3) || (g === 'uarm') || (g === 'farm' && a < .93), off: 1.1 },
      tank: { f: (g, a, y) => tor(g, y, pelvis.y - 3) && g !== 'clav', off: 1.0 },
      jacket: { f: (g, a, y) => tor(g, y, pelvis.y - 9) || (g === 'uarm') || (g === 'farm' && a < .95), off: 1.7 },
      crop: { f: (g, a, y) => tor(g, y, waistY - 1) || (g === 'uarm' && a < .5), off: 1.0 },
      dashiki: { f: (g, a, y) => tor(g, y, waistY - 10) || (g === 'uarm' && a < .75), off: 1.9, skirt: { to: 'thigh', flare: .22, extra: 1.9 } },
      kaftan: { f: (g, a, y) => tor(g, y, waistY - 10) || (g === 'uarm') || (g === 'farm' && a < .6), off: 2.2, skirt: { to: 'ankle', flare: .3, extra: 2.2 } },
      agbada: { f: (g, a, y) => tor(g, y, waistY - 10) || (g === 'uarm') || (g === 'farm' && a < .98), off: 3.4, skirt: { to: 'ankle', flare: .5, extra: 3.4 } },
      dress: { f: (g, a, y) => tor(g, y, waistY - 10) || (g === 'uarm' && a < .35), off: 1.0, skirt: { to: 'knee', flare: .35, extra: 1.0 } },
      gown: { f: (g, a, y) => tor(g, y, waistY - 10) || (g === 'uarm' && a < .35), off: 1.0, skirt: { to: 'ankle', flare: .3, extra: 1.0 } },
      trousers: { f: (g, a, y) => (g === 'pelvis' && y < waistY) || (g === 'spine' && y < waistY) || (g === 'thigh') || (g === 'calf' && a < .97), off: .85 },
      shorts: { f: (g, a, y) => (g === 'pelvis' && y < waistY) || (g === 'spine' && y < waistY) || (g === 'thigh' && a < .5), off: .9 },
      skirt: { f: () => false, off: 0, skirt: { to: 'knee', flare: .35, extra: .9 } },
      longskirt: { f: () => false, off: 0, skirt: { to: 'ankle', flare: .15, extra: .9 } },
      sneakers: { f: (g, a, y) => g === 'foot' || (g === 'calf' && y < ankleY + 6), off: .8 },
      formal: { f: (g, a, y) => g === 'foot' || (g === 'calf' && y < ankleY + 4.5), off: .55, rough: .3 },
      boots: { f: (g, a, y) => g === 'foot' || (g === 'calf' && y < ankleY + 26), off: .85, rough: .6 },
    };
    function shell(def) {
      const out = []; const pos = [], nrm = [], uvs = [], si = [], sw = []; const S = 40;
      vinfo.forEach(({ m, grp, arm, p }) => { const g = m.geometry, idx = g.index.array, n = g.attributes.normal.array, sI = g.attributes.skinIndex.array, sW = g.attributes.skinWeight.array;
        for (let t = 0; t < idx.length; t += 3) { const v = [idx[t], idx[t + 1], idx[t + 2]]; if (!v.every(i => def.f(grp[i], arm[i], p[i * 3 + 1]))) continue;
          const fn = new THREE.Vector3(); v.forEach(i => fn.add(new THREE.Vector3(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]))); const ax = Math.abs(fn.x) > Math.abs(fn.z) && Math.abs(fn.x) > Math.abs(fn.y) ? 0 : Math.abs(fn.y) > Math.abs(fn.z) ? 1 : 2;
          v.forEach(i => { const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2]; pos.push(x + n[i * 3] * def.off, y + n[i * 3 + 1] * def.off, z + n[i * 3 + 2] * def.off); nrm.push(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]); uvs.push(ax === 0 ? z / S : x / S, ax === 1 ? z / S : y / S); for (let k = 0; k < 4; k++) { si.push(sI[i * 4 + k]); sw.push(sW[i * 4 + k]); } }); } });
      if (!pos.length) return null;
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4)); return geo;
    }
    function skirtGeo(sk) {
      const rings = 12, seg = 32, pos = [], uvs = [], si = [], sw = [], idx = [], wI = boneIdx('Pelvis'), lI = boneIdx('L_Thigh'), rI = boneIdx('R_Thigh');
      const hemY = sk.to === 'thigh' ? pelvis.y - 18 : sk.to === 'knee' ? kneeY + 2 : ankleY + 8, wr = { x: hipBox.rx * .85 + sk.extra, z: hipBox.rz * .85 + sk.extra }, hr = { x: hipBox.rx + sk.extra * .8, z: hipBox.rz + sk.extra * .8 };
      for (let j = 0; j <= rings; j++) { const t = j / rings, y = waistY + (hemY - waistY) * t, k = sstep(0, .22, t), fl = 1 + sk.flare * Math.pow(t, 1.3), rx = (wr.x + (hr.x - wr.x) * k) * fl, rz = (wr.z + (hr.z - wr.z) * k) * fl;
        for (let i = 0; i <= seg; i++) { const a = i / seg * Math.PI * 2, x = Math.sin(a) * rx, z = pelvis.z + Math.cos(a) * rz; pos.push(x, y, z); uvs.push(i / seg * 2.4, -y / S2); const sl = sstep(-.3, .3, Math.sin(a)), tt = sstep(.15, 1, t) * .88; si.push(wI, lI, rI, 0); sw.push(1 - tt, tt * sl, tt * (1 - sl), 0); } }
      for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) { const a = j * (seg + 1) + i, b = a + 1, d = a + seg + 1, e = d + 1; idx.push(a, d, b, b, d, e); }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4)); geo.setIndex(idx); geo.computeVertexNormals(); return geo;
    }
    const S2 = 40;
    const garments = { top: null, bottom: null, full: null, shoes: null };
    function clearGarment(slot) { const g = garments[slot]; if (!g) return; g.forEach(m => { m.parent && m.parent.remove(m); m.geometry.dispose(); const r = reg.findIndex(x => x.geo === m.geometry); if (r >= 0) reg.splice(r, 1); m.material.map && m.material.map.dispose(); m.material.dispose(); }); garments[slot] = null; }
    const bm0 = BM[0] || skins[0];
    function applyGarment(slot) {
      clearGarment(slot); const o = P.outfit[slot]; const def = garmentDefs[o.t]; if (!def) return; if ((slot === 'top' || slot === 'bottom') && P.outfit.full.t !== 'none') return;
      const meshes = [], mk = geo => { const tex = slot === 'shoes' ? null : patternTex(o.p || 'solid', o.c, o.c2 || '#ffffff'); const mat = patch(new THREE.MeshStandardMaterial({ color: tex ? 0xffffff : o.c, map: tex, roughness: def.rough ?? .85, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); const sm = new THREE.SkinnedMesh(geo, mat); sm.name = 'garment_' + slot; sm.frustumCulled = false; model.add(sm); sm.bind(skeleton, bm0.bindMatrix); regGeo(geo); meshes.push(sm); };
      const g1 = def.off ? shell(def) : null; if (g1) mk(g1); if (def.skirt) mk(skirtGeo(def.skirt)); garments[slot] = meshes; deform();
    }
    const applyOutfit = () => ['top', 'bottom', 'full', 'shoes'].forEach(applyGarment);
    /* the template's own clothes are painted into its skin texture: wherever a new garment covers, repaint that area as bare skin so the old clothes cannot show through */
    function stripBaked() {
      const B = mustBody(); if (!B) return; const defs = [];
      const TOP = (g, a, y) => g === 'spine' || g === 'clav' || g === 'uarm' || g === 'farm' || (g === 'pelvis' && y > waistY), BOT = (g, a, y) => g === 'pelvis' || g === 'thigh' || g === 'calf', FOOT = (g, a, y) => g === 'foot' || (g === 'calf' && y < ankleY + 5);
      ['top', 'bottom', 'full', 'shoes'].forEach(sl => { if (!garments[sl] || !garmentDefs[P.outfit[sl].t]) return; if (sl === 'top') defs.push(TOP); else if (sl === 'bottom') defs.push(BOT); else if (sl === 'full') defs.push(TOP, BOT); else defs.push(FOOT); });
      if (!defs.length) { B.strip(null); B.tint(P.skin); return; }
      const cv = mkCanvas(B.W, B.H), cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.strokeStyle = '#fff'; cx.lineWidth = 3; cx.lineJoin = 'round';
      vinfo.forEach(({ m, grp, arm, p }) => { if (m.material.name !== 'body' || !m.geometry.attributes.uv) return; const idx = m.geometry.index.array, uv = m.geometry.attributes.uv.array;
        for (let t = 0; t < idx.length; t += 3) { const v = [idx[t], idx[t + 1], idx[t + 2]]; if (!defs.some(f => v.every(i => f(grp[i], arm[i], p[i * 3 + 1])))) continue;
          cx.beginPath(); v.forEach((i, k) => { const x = uv[i * 2] * B.W, y = uv[i * 2 + 1] * B.H; k ? cx.lineTo(x, y) : cx.moveTo(x, y); }); cx.closePath(); cx.fill(); cx.stroke(); } });
      const id = cx.getImageData(0, 0, B.W, B.H).data, mk = new Uint8Array(B.W * B.H); for (let i = 0; i < mk.length; i++) mk[i] = id[i * 4 + 3] > 60 ? 1 : 0;
      B.strip(mk); B.tint(P.skin);
    }
    avatar.gender = T.g; avatar.setSlot = null;

    /* ---- accessories ---- */
    const accObjs = {}; const stdM = (c, o = {}) => patch(new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: .4, metalness: .6 }, o)));
    function clearAcc(k) { const a = accObjs[k]; if (a) { a.parent && a.parent.remove(a); dispose(a); accObjs[k] = null; } }
    const bake = (bone, group) => { group.traverse(n => { if (n.geometry) { n.updateMatrix(); n.geometry.applyMatrix4(n.matrix); n.position.set(0, 0, 0); n.rotation.set(0, 0, 0); n.scale.set(1, 1, 1); n.updateMatrix(); n.geometry.applyMatrix4(restInv(bone)); n.frustumCulled = false; } }); bone.add(group); return group; };
    function earPts() { const r = []; for (const s of [1, -1]) { let mx = 0; headMeshes.forEach(m => { const a = allPosOrig(m); for (let i = 0; i < a.length; i += 3) if (a[i] * s > mx && Math.abs(a[i + 1] - eyeY) < 6 * u) mx = a[i] * s; }); let ly = 1e9, zs = 0, n = 0; headMeshes.forEach(m => { const a = allPosOrig(m); for (let i = 0; i < a.length; i += 3) if (a[i] * s > mx * .93 && Math.abs(a[i + 1] - eyeY) < 6 * u) { if (a[i + 1] < ly) ly = a[i + 1]; zs += a[i + 2]; n++; } }); r.push(new THREE.Vector3(s * mx * .97, ly + .5, n ? zs / n : 0)); } return r; }
    function applyAcc(k) {
      clearAcc(k); const A = P.acc[k]; if (!A || A.t === 'none') return; const g = new THREE.Group(); const m = stdM(A.c);
      if (k === 'glasses') { const z = faceZ(0, eyeY) + 1.2, dark = A.t === 'sun', lm = patch(new THREE.MeshStandardMaterial({ color: dark ? 0x05070a : 0xbfe6ff, transparent: true, opacity: dark ? .82 : .16, roughness: .1, metalness: .1 }));
        const w = 2.55 * u * 1.0, h = (A.t === 'square' ? 1.75 : 2.2) * u; for (const e of [eL, eR]) { if (A.t === 'square') { [[0, h, 2 * w, .22], [0, -h, 2 * w, .22], [w, 0, .22, 2 * h], [-w, 0, .22, 2 * h]].forEach(([dx, dy, bw, bh]) => { const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, .3), m); b.position.set(e.x + dx, eyeY + dy, z); g.add(b); }); const l = new THREE.Mesh(new THREE.PlaneGeometry(2 * w, 2 * h), lm); l.position.set(e.x, eyeY, z); g.add(l); } else { const t = new THREE.Mesh(new THREE.TorusGeometry(w, .17, 8, 28), m); t.scale.set(1, h / w, 1); t.position.set(e.x, eyeY, z); g.add(t); const l = new THREE.Mesh(new THREE.CircleGeometry(w, 24), lm); l.scale.set(1, h / w, 1); l.position.set(e.x, eyeY, z); g.add(l); }
          const s = Math.sign(e.x), tp = new THREE.Mesh(new THREE.BoxGeometry(.22, .22, 11.5), m); tp.position.set(e.x + s * (w + .1) + s * .4, eyeY + h * .35, z - 5.7); g.add(tp); }
        const br = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(eL.x - eR.x) - 2 * 2.5 * u + .6, .22, .3), m); br.position.set(0, eyeY + .5, z); g.add(br); accObjs[k] = bake(headBone, g); }
      else if (k === 'hat') {
        if (A.t === 'cap' || A.t === 'beanie') { const cm = patch(new THREE.MeshStandardMaterial({ color: A.c, roughness: .85, side: THREE.DoubleSide })), cap = new THREE.Mesh(capGeo(A.t === 'cap' ? 1.1 : 1.12, A.t === 'cap' ? 1.08 : 1.12, 1.1, .3, A.t === 'cap' ? 70 : 88, A.t === 'cap' ? 118 : 128, 0, 1), cm); g.add(cap);
          if (A.t === 'cap') { const sh = new THREE.Shape(); sh.absarc(0, 0, 1, 0, Math.PI, false); const bg = new THREE.ShapeGeometry(sh, 20); bg.rotateX(Math.PI / 2); const br = new THREE.Mesh(bg, cm); br.scale.set(skull.rx * 1.0, 1, skull.rz * .85); br.position.set(skull.c.x, skull.c.y + skull.ry * .3, skull.c.z + skull.rz * .55); br.rotation.x = .18; g.add(br); } }
        else if (A.t === 'fila') { const cm = patch(new THREE.MeshStandardMaterial({ color: A.c, roughness: .9, side: THREE.DoubleSide })), cy = new THREE.Mesh(new THREE.CylinderGeometry(skull.rx * .98, skull.rx * 1.08, 9, 28, 1, true), cm); cy.scale.z = skull.rz / skull.rx * 1.05; cy.position.set(skull.c.x, skull.c.y + skull.ry * .55, skull.c.z); cy.rotation.x = -.12; g.add(cy); const tp = new THREE.Mesh(new THREE.CircleGeometry(skull.rx * .98, 28), cm); tp.rotation.x = -Math.PI / 2; tp.scale.y = skull.rz / skull.rx * 1.05; tp.position.set(skull.c.x, skull.c.y + skull.ry * .55 + 4.5, skull.c.z - .5); g.add(tp); }
        else if (A.t === 'gele') { const cm = patch(new THREE.MeshStandardMaterial({ color: A.c, roughness: .55, metalness: .1 })); const base = new THREE.Mesh(new THREE.TorusGeometry(skull.rx * 1.12, 2.1, 12, 36), cm); base.rotation.x = Math.PI / 2; base.scale.set(1, skull.rz / skull.rx * 1.05, 1); base.position.set(skull.c.x, skull.c.y + skull.ry * .3, skull.c.z); g.add(base); for (let i = 0; i < 4; i++) { const f = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12), cm); f.scale.set(skull.rx * (1.6 - i * .2), 2.6, skull.rz * (1.3 - i * .12)); f.position.set(skull.c.x + (i % 2 ? 1 : -1) * 1.2, skull.c.y + skull.ry * .45 + i * 1.7, skull.c.z - .5); f.rotation.z = (i % 2 ? .12 : -.12); g.add(f); } }
        accObjs[k] = bake(headBone, g); }
      else if (k === 'ear') { earPts().forEach(p => { const mesh = A.t === 'hoop' ? new THREE.Mesh(new THREE.TorusGeometry(1.35, .16, 8, 20), m) : new THREE.Mesh(new THREE.SphereGeometry(.45, 12, 10), m); mesh.position.copy(p); if (A.t === 'hoop') { mesh.rotation.y = Math.PI / 2; mesh.position.y -= 1.3; } else mesh.position.y -= .2; g.add(mesh); }); accObjs[k] = bake(headBone, g); }
      else if (k === 'neck') { let mx = 0, mz = 0, cz = 0, n = 0; skins.forEach(s => { const a = allPosOrig(s); for (let i = 0; i < a.length; i += 3) if (a[i + 1] > neck.y + .5 && a[i + 1] < neck.y + 3.5 && Math.abs(a[i]) < 9) { mx = Math.max(mx, Math.abs(a[i])); cz += a[i + 2]; n++; } }); cz = n ? cz / n : neck.z; mz = mx * .9;
        const t = new THREE.Mesh(new THREE.TorusGeometry(1, .22 / Math.max(mx, 1), 6, 40), m); const tr = new THREE.Mesh(new THREE.TorusGeometry(1, .24, 8, 40), m); tr.geometry.scale(mx + .9, mz + .9, 1); tr.rotation.x = Math.PI / 2; tr.position.set(0, neck.y + 1.5, cz); g.add(tr); const pd = new THREE.Mesh(new THREE.SphereGeometry(.8, 12, 10), m); pd.position.set(0, neck.y - 4.5, cz + mz + 2.6); g.add(pd);
        const ch = new THREE.Mesh(new THREE.CylinderGeometry(.05, .05, 8, 4), m); ch.position.set(0, neck.y - 1.5, cz + mz + 1.8); ch.rotation.x = .22; g.add(ch); accObjs[k] = bake(bones.Spine2, g); }
      else if (k === 'wrist') { const f = wpS('L_Forearm'), h = wpS('L_Hand'), dir = h.clone().sub(f).normalize(), p = h.clone().addScaledVector(dir, -3.4), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
        const band = new THREE.Mesh(new THREE.TorusGeometry(A.t === 'bracelet' ? 3.0 : 2.8, A.t === 'bracelet' ? .3 : .55, 8, 24), m); band.quaternion.copy(q); band.position.copy(p); g.add(band);
        if (A.t === 'watch') { const fc = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, .7, 20), stdM('#111419', { metalness: .3 })); const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q); fc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)); fc.position.copy(p).addScaledVector(new THREE.Vector3(0, 1, 0), 3.2); g.add(fc); }
        accObjs[k] = bake(bones.L_Forearm, g); }
    }
    const applyAccAll = () => Object.keys(P.acc).forEach(applyAcc);

    /* ---- animation / expression runtime ---- */
    const mixer = anims.length ? new THREE.AnimationMixer(model) : null; const act = {}; anims.forEach(c => { act[c.name] = mixer.clipAction(c); act[c.name].setLoop(THREE.LoopRepeat); });
    let curName = null, manual = 'auto', autoT = 0, talkIdx = 0, idleIdx = 0, waveT = 0; const TALK = ['talk1', 'talk2', 'talk3', 'talkL', 'talk4', 'talkR'];
    function play(name, fade = .5) { if (!act[name] || curName === name) return; const n = act[name]; n.reset().setEffectiveWeight(1).fadeIn(fade).play(); if (curName && act[curName]) act[curName].fadeOut(fade); curName = name; }
    avatar.setAction = (a, once) => { manual = a; if (a === 'wave') { play('wave', .3); waveT = (anims.find(c => c.name === 'wave')?.duration || 3) + .2; manual = 'wave'; } else if (a === 'auto') { curName && act[curName] && act[curName].fadeOut(.3); curName = null; autoT = 0; } };
    avatar.action = () => manual === 'auto' ? (curName || 'stand') : manual;
    let speakW = 0; const cur = {}, tgt = {}, ext = { o: 0, w: 0, r: 0, blink: 0, brow: 0 }; let exprName = 'neutral';
    avatar.setExpression = n => { exprName = EXPRESSIONS[n] ? n : 'neutral'; avatar.expression = exprName; }; avatar.expression = 'neutral';
    const dictIdx = []; morphMeshes.forEach(m => dictIdx.push(m));
    const setMorphs = vals => morphMeshes.forEach(m => { const d = m.morphTargetDictionary, inf = m.morphTargetInfluences; for (const k in d) inf[d[k]] = vals[k] || 0; });
    const eyeBones = { l: bones.LEye, r: bones.REye }; const eyeBase = { l: eyeBones.l && eyeBones.l.quaternion.clone(), r: eyeBones.r && eyeBones.r.quaternion.clone() }, look = { x: 0, y: 0 };
    const eul = new THREE.Euler(), qq = new THREE.Quaternion(); let t0 = 0;
    avatar.update = dt => {
      t0 += dt; if (mixer) {
        if (manual === 'wave') { waveT -= dt; if (waveT <= 0) avatar.setAction('auto'); }
        else if (manual === 'auto') { autoT -= dt; const talking = speakW > .5; if (autoT <= 0 || (talking !== (curName && TALK.includes(curName)))) { if (talking) { play(TALK[talkIdx++ % TALK.length], .6); autoT = 7 + Math.random() * 3; } else { play(idleIdx++ % 3 === 2 ? 'idle2' : 'idle', .6); autoT = 9; } } }
        else if (manual === 'talk') { autoT -= dt; if (autoT <= 0 || !TALK.includes(curName)) { autoT = 8; play(TALK[talkIdx++ % TALK.length], .6); } }
        else play(manual === 'stand' ? 'idle' : manual, .4);
        mixer.update(dt);
      }
      const e = EXPRESSIONS[exprName], keys = new Set([...Object.keys(e), ...Object.keys(cur)]); keys.forEach(k => { const goal = e[k] || 0; cur[k] = (cur[k] || 0) + (goal - (cur[k] || 0)) * Math.min(1, dt * 7); if (Math.abs(cur[k]) < .002 && !goal) delete cur[k]; });
      const v = Object.assign({}, cur), add = (k, x) => { v[k] = clamp((v[k] || 0) + x, 0, 1); };
      add('viseme_aa', ext.o * .55); add('jawOpen', ext.o * .4); add('viseme_O', ext.r * .55); add('mouthFunnel', ext.r * .3); add('viseme_E', ext.w * .3); add('mouthSmileLeft', ext.w * .2); add('mouthSmileRight', ext.w * .2);
      v.eyeBlinkLeft = clamp(Math.max(v.eyeBlinkLeft || 0, ext.blink), 0, 1); v.eyeBlinkRight = clamp(Math.max(v.eyeBlinkRight || 0, ext.blink), 0, 1); add('browInnerUp', ext.brow * .35); add('browOuterUpLeft', ext.brow * .25); add('browOuterUpRight', ext.brow * .25);
      setMorphs(v);
    };
    avatar.setMouth = (o, w, r) => { ext.o = o; ext.w = w; ext.r = r; };
    avatar.setBlink = b => { ext.blink = b; };
    avatar.setLook = (x, y) => { look.x = x; look.y = y; };
    const AX = { nod: 'x', turn: 'y', tilt: 'z' };
    avatar.pose = p => {
      speakW = p.gest || 0; ext.brow = p.brow || 0;
      if (headBone) { eul.set(p.hx * .8, p.hy * .8, p.hz * .8); qq.setFromEuler(eul); headBone.quaternion.multiply(qq); }
      if (bones.Spine1 && p.breath) { eul.set(p.breath * 1.5, 0, 0); qq.setFromEuler(eul); bones.Spine1.quaternion.multiply(qq); }
      for (const s of ['l', 'r']) if (eyeBones[s]) { eul.set(-look.y * .25, look.x * .3, 0); qq.setFromEuler(eul); eyeBones[s].quaternion.copy(eyeBase[s]).multiply(qq); }
    };
    avatar.apply = () => 'This character was made in Character Studio (open it from the menu → Character Studio) to change its face, hair, clothes and more.';
    avatar.dispose = () => { mixer && mixer.stopAllAction(); [headT, bodyT, hairT].forEach(t => t && t.tex.dispose()); dispose(model); };

    /* ---- public: update with changed params ---- */
    let last = {};
    const sec = { geom: p => [p.height, p.build, p.face], skin: p => p.skin, head: p => [p.skin, p.photo && p.photo.src.length + ':' + JSON.stringify(p.photo.mk), p.det, p.beard], hair: p => p.hair, top: p => [p.outfit.top, p.outfit.full.t], bottom: p => [p.outfit.bottom, p.outfit.full.t], full: p => p.outfit.full, shoes: p => p.outfit.shoes };
    avatar.set = async np => {
      Object.assign(P, JSON.parse(JSON.stringify(np))); const ch = {}; for (const k in sec) { const s = JSON.stringify(sec[k](P)); ch[k] = last[k] !== s; last[k] = s; }
      if (ch.geom) { deform(); setHeight(); applyOutfit(); }
      else { if (ch.top) applyGarment('top'); if (ch.bottom) applyGarment('bottom'); if (ch.full) applyGarment('full'); if (ch.shoes) applyGarment('shoes'); }
      if (ch.geom || ch.top || ch.bottom || ch.full || ch.shoes) stripBaked(); else if (ch.skin) { const B = mustBody(); B && B.tint(P.skin); }
      if (ch.skin && (ch.geom || ch.top || ch.bottom || ch.full || ch.shoes)) { /* tint already applied */ }
      if (ch.hair) applyHair(); if (ch.head) await refreshHead();
      for (const k of Object.keys(P.acc)) { const s = JSON.stringify(P.acc[k]) + (ch.geom ? 'g' : ''); if (last['a' + k] !== s) { last['a' + k] = s; applyAcc(k); } }
    };
    avatar._acc = accObjs; avatar._bones = bones; avatar.baseHeight = Math.round(H0 * 1); avatar.faceZ = faceZ; avatar.landmarks = L; avatar.skull = skull;
    if (!P.height) P.height = Math.round(H0);
    // initial application
    setHeight(); await avatar.set(P);
    return avatar;
  }
  return { build, TEMPLATES, defaults, SKIN_TONES, EXPRESSIONS };
}
