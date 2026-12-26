// PROJECT ECHO — character customiser.
// Face photo (projected onto the model's own face UVs), hair, top, bottom, shoes: colours or uploaded fabric/photo.
// Works on the built-in character and on other Avaturn-style GLBs (parts are found by mesh / material name).
// Everything stays on this device: images live in IndexedDB, choices in settings.custom.

const S_DEFAULT = { skinTone: '', matchBody: true, face: null, hair: '', top: '', bottom: '', shoes: '', topImg: false, bottomImg: false, shoesImg: false, topSize: 1, bottomSize: 1, shoesSize: 1 };
const KEYS = { face: 'c-face', top: 'c-top', bottom: 'c-bottom', shoes: 'c-shoes' };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hex2rgb = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const rgb2hex = c => '#' + c.map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const tick = () => new Promise(r => setTimeout(r, 0));

// Solves X = a*x + c*y + e, Y = b*x + d*y + f from three point pairs (canvas matrix order [a b c d e f]).
export function affine3(src, dst) {
  const [[x0, y0], [x1, y1], [x2, y2]] = src, [[X0, Y0], [X1, Y1], [X2, Y2]] = dst;
  const det = x0 * (y1 - y2) + x1 * (y2 - y0) + x2 * (y0 - y1); if (Math.abs(det) < 1e-12) return null;
  const a = (X0 * (y1 - y2) + X1 * (y2 - y0) + X2 * (y0 - y1)) / det, c = (X0 * (x2 - x1) + X1 * (x0 - x2) + X2 * (x1 - x0)) / det, e = (X0 * (x1 * y2 - x2 * y1) + X1 * (x2 * y0 - x0 * y2) + X2 * (x0 * y1 - x1 * y0)) / det;
  const b = (Y0 * (y1 - y2) + Y1 * (y2 - y0) + Y2 * (y0 - y1)) / det, d = (Y0 * (x2 - x1) + Y1 * (x0 - x2) + Y2 * (x1 - x0)) / det, f = (Y0 * (x1 * y2 - x2 * y1) + Y1 * (x2 * y0 - x0 * y2) + Y2 * (x0 * y1 - x1 * y0)) / det;
  return [a, b, c, d, e, f];
}
const applyM = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// mean colour ignoring the darkest 25 % and brightest 3 % of pixels (eyes, lashes, teeth, highlights)
function trimmedMean(data, weight) {
  const hist = new Uint32Array(256), n = data.length >> 2; let tot = 0;
  for (let i = 0; i < n; i++) { if (weight && weight[i] < 200) continue; if (data[i * 4 + 3] < 200) continue; hist[(data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8]++; tot++; }
  if (!tot) return [128, 128, 128];
  let acc = 0, lo = 0, hi = 255; while (lo < 255 && (acc += hist[lo]) < tot * .25) lo++; acc = 0; while (hi > 0 && (acc += hist[hi]) < tot * .03) hi--;
  let r = 0, g = 0, b = 0, k = 0;
  for (let i = 0; i < n; i++) { if (weight && weight[i] < 200) continue; if (data[i * 4 + 3] < 200) continue; const l = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8; if (l < lo || l > hi) continue; r += data[i * 4]; g += data[i * 4 + 1]; b += data[i * 4 + 2]; k++; }
  return k ? [r / k, g / k, b / k] : [128, 128, 128];
}
const lumAvg = (data, mask) => { let s = 0, k = 0; for (let i = 0, n = data.length >> 2; i < n; i++) { if (mask && mask[i] < 200) continue; s += data[i * 4] * .299 + data[i * 4 + 1] * .587 + data[i * 4 + 2] * .114; k++; } return k ? Math.max(8, s / k) : 128; };

function components(geo) { // connected pieces of a mesh (by shared vertex)
  const nv = geo.attributes.position.count, I = geo.index, par = new Int32Array(nv); for (let i = 0; i < nv; i++) par[i] = i;
  const find = x => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let t = 0; t < I.count; t += 3) { const a = find(I.getX(t)), b = find(I.getX(t + 1)), c = find(I.getX(t + 2)); par[b] = a; par[find(c)] = a; }
  const root = new Int32Array(nv); for (let i = 0; i < nv; i++) root[i] = find(i); return root;
}

export function createCustomizer(env) {
  const { THREE, idb, settings, saveSettings, toast, go, getControls, getCamera, reframe } = env;
  const $ = s => document.querySelector(s);
  const st = () => (settings.custom = { ...S_DEFAULT, ...(settings.custom || {}) });
  let avatar = null, P = null, token = 0, busy = false, dirty = new Set(), flushT = null, focused = false;
  const made = {}; // textures we created, so they can be disposed
  const orig = {}; // original texture canvases / data per part
  let geo = null;  // face and clothing geometry analysis
  let facePhoto = null, faceLayer = null, faceVer = 0, faceLayerVer = -1; const patImg = {};

  /* ---------- finding the parts ---------- */
  function discover(av) {
    const p = { body: null, hairs: [], shoes: null, look: null };
    av.root.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.uv) return; const n = (o.name + ' ' + (o.material?.name || '')).toLowerCase();
      if (/hair/.test(n)) p.hairs.push(o); else if (/shoe|boot|sneaker/.test(n)) p.shoes ||= o; else if (/look|cloth|outfit|dress|shirt|jacket|suit/.test(n)) p.look ||= o; else if (/body|skin/.test(n)) p.body ||= o;
    });
    return p;
  }
  const imgOf = m => m && m.map && m.map.image;
  function snap(img) { const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight, c = mkCanvas(w, h); c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0); return c; }
  const data = c => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);

  function tris(mesh, pick) { // list of triangles as [x,y,u,v ×3]
    const g = mesh.geometry, Pp = g.attributes.position, U = g.attributes.uv, I = g.index, out = [];
    for (let t = 0; t < I.count; t += 3) { const a = I.getX(t), b = I.getX(t + 1), c = I.getX(t + 2); if (pick && !pick(a, b, c)) continue; out.push([Pp.getX(a), Pp.getY(a), U.getX(a), U.getY(a), Pp.getX(b), Pp.getY(b), U.getX(b), U.getY(b), Pp.getX(c), Pp.getY(c), U.getX(c), U.getY(c)]); }
    return out;
  }
  function analyse() {
    geo = {};
    if (P.body) { // face = the piece of the body mesh that holds the nose tip (highest-z vertex in the upper head)
      const g = P.body.geometry, Pp = g.attributes.position, N = g.attributes.normal, root = components(g); let ymax = -1e9; for (let i = 0; i < Pp.count; i++) ymax = Math.max(ymax, Pp.getY(i));
      let best = -1, bz = -1e9; for (let i = 0; i < Pp.count; i++) if (Pp.getY(i) > ymax * .88 && Pp.getZ(i) > bz) { bz = Pp.getZ(i); best = i; }
      const fr = root[best]; let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (let i = 0; i < Pp.count; i++) if (root[i] === fr) { x0 = Math.min(x0, Pp.getX(i)); x1 = Math.max(x1, Pp.getX(i)); y0 = Math.min(y0, Pp.getY(i)); y1 = Math.max(y1, Pp.getY(i)); }
      const w = x1 - x0, h = y1 - y0, cx = (x0 + x1) / 2;
      geo.face = { tris: tris(P.body, (a, b, c) => root[a] === fr && N.getZ(a) + N.getZ(b) + N.getZ(c) > .6), cx, y0, h, w,
        // where the eyes and mouth sit on this face (as fractions of the face piece)
        lm: [[cx - .24 * w, y0 + .598 * h], [cx + .24 * w, y0 + .598 * h], [cx, y0 + .236 * h]],
        ell: { cx, cy: y0 + .47 * h, rx: .54 * w, ry: .66 * h } };
    }
    if (P.look) { // top / bottom garments: pieces that end below 67 % of the body height are the lower garment
      const g = P.look.geometry, Pp = g.attributes.position, root = components(g); let H = 0; { const a = (P.body || P.look).geometry.attributes.position; for (let i = 0; i < a.count; i++) H = Math.max(H, a.getY(i)); } const cut = H * .67;
      const top = {}; for (let i = 0; i < Pp.count; i++) { const k = root[i]; top[k] = Math.max(top[k] ?? -1e9, Pp.getY(i)); }
      const low = new Set(Object.keys(top).filter(k => top[k] < cut).map(Number)), I = g.index;
      geo.bottom = tris(P.look, (a, b, c) => low.has(root[a])); geo.top = tris(P.look, (a, b, c) => !low.has(root[a]));
    }
  }

  /* ---------- original textures ---------- */
  function prepare() {
    for (const k of Object.keys(orig)) delete orig[k];
    if (P.body && imgOf(P.body.material)) { orig.body = { map: P.body.material.map, cv: snap(imgOf(P.body.material)) }; }
    if (P.look && imgOf(P.look.material)) { orig.look = { map: P.look.material.map, cv: snap(imgOf(P.look.material)) }; }
    if (P.shoes && imgOf(P.shoes.material)) { orig.shoes = { map: P.shoes.material.map, cv: snap(imgOf(P.shoes.material)) }; }
    orig.hair = P.hairs.map(m => ({ m, color: m.material.color.clone() }));
    if (P.hairs[0] && imgOf(P.hairs[0].material)) { const c = snap(imgOf(P.hairs[0].material)), d = data(c).data; let r = 0, g = 0, b = 0, k = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { r += d[i]; g += d[i + 1]; b += d[i + 2]; k++; } orig.hairAvg = k ? [r / k, g / k, b / k] : [70, 50, 40]; }
  }
  function maskOf(trisList, W, H, whole) { // alpha 0-255 per pixel, slightly grown so texture edges never show through
    if (whole) return new Uint8Array(W * H).fill(255);
    const c = mkCanvas(W, H), x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = x.strokeStyle = '#fff'; x.lineWidth = 3; x.lineJoin = 'round';
    for (const t of trisList) { x.beginPath(); x.moveTo(t[2] * W, t[3] * H); x.lineTo(t[6] * W, t[7] * H); x.lineTo(t[10] * W, t[11] * H); x.closePath(); x.fill(); x.stroke(); }
    const d = x.getImageData(0, 0, W, H).data, m = new Uint8Array(W * H); for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3]; return m;
  }

  /* ---------- face projection ---------- */
  function drawProjected(ctx, src, sw, sh, trisList, toSrc, W, H, skip) {
    for (const t of trisList) {
      const m = [[t[0], t[1]], [t[4], t[5]], [t[8], t[9]]], uv = [[t[2] * W, t[3] * H], [t[6] * W, t[7] * H], [t[10] * W, t[11] * H]];
      if (skip && skip(m)) continue; const sp = m.map(p => toSrc(p[0], p[1])), T = affine3(sp, uv); if (!T) continue;
      const mnx = Math.max(0, Math.floor(Math.min(sp[0][0], sp[1][0], sp[2][0]))), mxx = Math.min(sw, Math.ceil(Math.max(sp[0][0], sp[1][0], sp[2][0]))), mny = Math.max(0, Math.floor(Math.min(sp[0][1], sp[1][1], sp[2][1]))), mxy = Math.min(sh, Math.ceil(Math.max(sp[0][1], sp[1][1], sp[2][1])));
      if (mxx <= mnx || mxy <= mny) continue;
      const cx = (uv[0][0] + uv[1][0] + uv[2][0]) / 3, cy = (uv[0][1] + uv[1][1] + uv[2][1]) / 3;
      ctx.save(); ctx.beginPath(); uv.forEach(([x, y], i) => { const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1, X = x + dx / d * .8, Y = y + dy / d * .8; i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); }); ctx.closePath(); ctx.clip();
      ctx.setTransform(T[0], T[1], T[2], T[3], T[4], T[5]); ctx.drawImage(src, mnx, mny, mxx - mnx, mxy - mny, mnx, mny, mxx - mnx, mxy - mny); ctx.restore();
    }
  }
  function buildFaceLayer() {
    const c = st(), f = geo.face, W = orig.body.cv.width, H = orig.body.cv.height; if (!f || !facePhoto || !c.face) return null;
    const pw = facePhoto.width, ph = facePhoto.height, taps = c.face.taps.map(([x, y]) => [x * pw, y * ph]);
    const M = affine3(f.lm, taps); if (!M) return null;
    const layer = mkCanvas(W, H), lx = layer.getContext('2d', { willReadFrequently: true });
    drawProjected(lx, facePhoto, pw, ph, f.tris, (x, y) => applyM(M, x, y), W, H);
    // soft oval so the photo's edges (hair, background) fade into the model's own skin
    const mk = mkCanvas(256, 256), mx = mk.getContext('2d'), g = mx.createRadialGradient(128, 128, 0, 128, 128, 128); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.72, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)'); mx.fillStyle = g; mx.fillRect(0, 0, 256, 256);
    const E = f.ell, mc = mkCanvas(W, H), mcx = mc.getContext('2d');
    drawProjected(mcx, mk, 256, 256, f.tris, (x, y) => [(x - E.cx) / E.rx * 128 + 128, (y - E.cy) / E.ry * 128 + 128], W, H);
    lx.globalCompositeOperation = 'destination-in'; lx.drawImage(mc, 0, 0); lx.globalCompositeOperation = 'source-over';
    // in the outer ring only keep pixels that look like the person's skin, so hair and background around the face never get painted on
    const pk = mkCanvas(256, 256), pkx = pk.getContext('2d'), pg = pkx.createRadialGradient(128, 128, 0, 128, 128, 128); pg.addColorStop(0, 'rgba(255,255,255,1)'); pg.addColorStop(.55, 'rgba(255,255,255,1)'); pg.addColorStop(.8, 'rgba(255,255,255,0)'); pkx.fillStyle = pg; pkx.fillRect(0, 0, 256, 256);
    const prc = mkCanvas(W, H); drawProjected(prc.getContext('2d'), pk, 256, 256, f.tris, (x, y) => [(x - E.cx) / E.rx * 128 + 128, (y - E.cy) / E.ry * 128 + 128], W, H);
    const id = lx.getImageData(0, 0, W, H), d = id.data, pr = prc.getContext('2d').getImageData(0, 0, W, H).data, inner = new Uint8Array(W * H); for (let i = 0; i < inner.length; i++) inner[i] = pr[i * 4 + 3];
    const ref = trimmedMean(d, inner);
    for (let i = 0; i < inner.length; i++) { const a = d[i * 4 + 3]; if (!a || inner[i] > 250) continue; const dr = d[i * 4] - ref[0], dg = d[i * 4 + 1] - ref[1], db = d[i * 4 + 2] - ref[2], sim = clamp(1 - (Math.sqrt(dr * dr + dg * dg + db * db) - 55) / 75, 0, 1), p = inner[i] / 255; d[i * 4 + 3] = a * (p + (1 - p) * sim); }
    lx.putImageData(id, 0, 0);
    const w = new Uint8Array(W * H); for (let i = 0; i < w.length; i++) w[i] = d[i * 4 + 3];
    return { canvas: layer, avg: trimmedMean(d, w) };
  }
  function skinAvgOrig() {
    if (orig.skinAvg) return orig.skinAvg; const f = geo.face, W = orig.body.cv.width, H = orig.body.cv.height; const m = maskOf(f.tris, W, H);
    return orig.skinAvg = trimmedMean(data(orig.body.cv).data, m);
  }

  /* ---------- texture building ---------- */
  function setMap(mesh, key, canvas) {
    const mat = mesh.material, o = orig[key]; if (made[key]) { made[key].dispose(); made[key] = null; }
    if (!canvas) { mat.map = o.map; mat.needsUpdate = true; return; }
    const t = new THREE.CanvasTexture(canvas); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = o.map.wrapS; t.wrapT = o.map.wrapT; t.anisotropy = 8; t.needsUpdate = true; made[key] = t; mat.map = t; mat.needsUpdate = true;
  }
  async function buildSkin() {
    if (!P.body || !orig.body) return; const c = st();
    if (c.face && facePhoto && geo.face) { if (faceLayerVer !== faceVer) { faceLayer = buildFaceLayer(); faceLayerVer = faceVer; } } else faceLayer = null;
    let target = null; if (faceLayer && c.matchBody) target = faceLayer.avg; else if (c.skinTone) target = hex2rgb(c.skinTone);
    if (!faceLayer && !target) return setMap(P.body, 'body', null);
    const W = orig.body.cv.width, H = orig.body.cv.height, cv = mkCanvas(W, H), x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(orig.body.cv, 0, 0);
    if (target) { // shift the skin of the whole body toward the target tone; non-skin pixels (eyes, teeth, lashes) move less
      const sa = skinAvgOrig(), ratio = sa.map((v, i) => clamp(target[i] / Math.max(v, 1), .35, 2.8)), id = x.getImageData(0, 0, W, H), d = id.data;
      for (let i = 0; i < d.length; i += 4) { const dr = d[i] - sa[0], dg = d[i + 1] - sa[1], db = d[i + 2] - sa[2], dist = Math.sqrt(dr * dr + dg * dg + db * db), w = clamp(1 - (dist - 45) / 110, 0, 1); if (!w) continue; d[i] += (d[i] * ratio[0] - d[i]) * w; d[i + 1] += (d[i + 1] * ratio[1] - d[i + 1]) * w; d[i + 2] += (d[i + 2] * ratio[2] - d[i + 2]) * w; }
      x.putImageData(id, 0, 0);
    }
    if (faceLayer) x.drawImage(faceLayer.canvas, 0, 0);
    setMap(P.body, 'body', cv);
  }
  function patternData(part, W, H) {
    const img = patImg[part]; if (!img) return null; const s = Math.max(.2, st()[part + 'Size']) * 256, c = mkCanvas(W, H), x = c.getContext('2d', { willReadFrequently: true });
    const tile = mkCanvas(Math.round(s), Math.round(s)); tile.getContext('2d').drawImage(img, 0, 0, tile.width, tile.height); x.fillStyle = x.createPattern(tile, 'repeat'); x.fillRect(0, 0, W, H); return x.getImageData(0, 0, W, H).data;
  }
  function paint(out, src, mask, avgL, rgb, pat) {
    for (let i = 0, n = src.length >> 2; i < n; i++) {
      const a = mask[i]; if (!a) continue; const j = i * 4, k = clamp((src[j] * .299 + src[j + 1] * .587 + src[j + 2] * .114) / avgL, 0, 1.7), t = a / 255;
      const R = (pat ? pat[j] : rgb[0]) * k, G = (pat ? pat[j + 1] : rgb[1]) * k, B = (pat ? pat[j + 2] : rgb[2]) * k;
      out[j] = src[j] * (1 - t) + R * t; out[j + 1] = src[j + 1] * (1 - t) + G * t; out[j + 2] = src[j + 2] * (1 - t) + B * t;
    }
  }
  const wants = part => { const c = st(); return !!(c[part] || (c[part + 'Img'] && patImg[part])); };
  async function buildLook() {
    if (!P.look || !orig.look) return; const W = orig.look.cv.width, H = orig.look.cv.height, parts = ['top', 'bottom'].filter(p => geo[p] && wants(p));
    if (!parts.length) return setMap(P.look, 'look', null);
    const cv = mkCanvas(W, H), x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(orig.look.cv, 0, 0); const id = x.getImageData(0, 0, W, H), src = orig.look.cv.getContext('2d').getImageData(0, 0, W, H).data;
    for (const p of parts) {
      orig.regions ||= {}; const r = orig.regions[p] ||= (() => { const m = maskOf(geo[p], W, H); return { m, l: lumAvg(src, m) }; })(); const c = st();
      const pat = c[p + 'Img'] && patImg[p] ? patternData(p, W, H) : null; paint(id.data, src, r.m, r.l, pat ? null : hex2rgb(c[p]), pat); await tick();
    }
    x.putImageData(id, 0, 0); setMap(P.look, 'look', cv);
  }
  async function buildShoes() {
    if (!P.shoes || !orig.shoes) return; if (!wants('shoes')) return setMap(P.shoes, 'shoes', null);
    const W = orig.shoes.cv.width, H = orig.shoes.cv.height, cv = mkCanvas(W, H), x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(orig.shoes.cv, 0, 0); const id = x.getImageData(0, 0, W, H), src = orig.shoes.cv.getContext('2d').getImageData(0, 0, W, H).data;
    orig.regions ||= {}; const r = orig.regions.shoes ||= { m: maskOf(null, W, H, true), l: lumAvg(src) }; const c = st(), pat = c.shoesImg && patImg.shoes ? patternData('shoes', W, H) : null;
    paint(id.data, src, r.m, r.l, pat ? null : hex2rgb(c.shoes), pat); x.putImageData(id, 0, 0); setMap(P.shoes, 'shoes', cv);
  }
  function buildHair() { // hair keeps its own texture and shading; a colour gain does the recolouring instantly
    const c = st(); if (!orig.hairAvg) return; const tgt = hex2rgb(c.hair);
    for (const h of orig.hair) { if (!tgt) { h.m.material.color.copy(h.color); continue; } const a = new THREE.Color().setRGB(orig.hairAvg[0] / 255, orig.hairAvg[1] / 255, orig.hairAvg[2] / 255, THREE.SRGBColorSpace), t = new THREE.Color().setRGB(tgt[0] / 255, tgt[1] / 255, tgt[2] / 255, THREE.SRGBColorSpace); h.m.material.color.setRGB(clamp(t.r / Math.max(a.r, .004), 0, 30), clamp(t.g / Math.max(a.g, .004), 0, 30), clamp(t.b / Math.max(a.b, .004), 0, 30)); }
  }
  const BUILD = { skin: buildSkin, look: buildLook, shoes: buildShoes, hair: async () => buildHair() };
  function queue(...k) { k.forEach(x => dirty.add(x)); clearTimeout(flushT); flushT = setTimeout(flush, 90); }
  async function flush() {
    if (busy) { flushT = setTimeout(flush, 60); return; } busy = true; const my = token;
    try { while (dirty.size && my === token) { const k = [...dirty][0]; dirty.delete(k); await BUILD[k](); await tick(); } } catch (e) { console.error(e); toast('Could not apply that change: ' + (e.message || e)); }
    busy = false; if (my === token) refreshUI();
  }

  /* ---------- stored images ---------- */
  async function toBitmap(blobOrFile) { try { return await createImageBitmap(blobOrFile, { imageOrientation: 'from-image' }); } catch { return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(blobOrFile); }); } }
  function fit(img, max, square) { // downscale (and optionally centre-crop to a square) into a canvas
    const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight; if (square) { const s = Math.min(w, h), o = Math.min(max, s), c = mkCanvas(o, o); c.getContext('2d').drawImage(img, (w - s) / 2, (h - s) / 2, s, s, 0, 0, o, o); return c; }
    const k = Math.min(1, max / Math.max(w, h)), c = mkCanvas(Math.round(w * k), Math.round(h * k)); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c;
  }
  const toBlob = c => new Promise(r => c.toBlob(r, 'image/jpeg', .9));
  async function loadStored(my) {
    for (const p of ['top', 'bottom', 'shoes']) { delete patImg[p]; if (st()[p + 'Img']) { try { const r = await idb.get(KEYS[p]); if (r?.blob) patImg[p] = fit(await toBitmap(r.blob), 512, true); else st()[p + 'Img'] = false; } catch { st()[p + 'Img'] = false; } } }
    facePhoto = null; faceVer++; if (st().face) { try { const r = await idb.get(KEYS.face); if (r?.blob) facePhoto = fit(await toBitmap(r.blob), 1024); else st().face = null; } catch { st().face = null; } }
    return my === token;
  }

  /* ---------- face placement editor ---------- */
  function openEditor(canvasPhoto, taps0, onOk) {
    const wrap = document.createElement('div'); wrap.className = 'cz-modal';
    wrap.innerHTML = `<div class="cz-card"><h3>Place your face</h3><p>Drag the three dots onto your <b>left eye</b> and <b>right eye</b> (as they look in the picture) and the <b>middle of your mouth</b>. A close, straight-on, well-lit photo works best.</p><div class="cz-edwrap"><canvas class="cz-ed"></canvas></div><div class="cz-row"><button class="cz-ok cz-primary">Apply to character</button><button class="cz-cancel">Cancel</button></div></div>`;
    document.body.append(wrap);
    const cv = wrap.querySelector('canvas'), x = cv.getContext('2d'), pw = canvasPhoto.width, ph = canvasPhoto.height, maxW = Math.min(innerWidth - 56, 520), maxH = Math.max(180, innerHeight * .52), k = Math.min(maxW / pw, maxH / ph);
    cv.width = Math.round(pw * k); cv.height = Math.round(ph * k); cv.style.width = cv.width + 'px'; cv.style.height = cv.height + 'px';
    const pts = taps0.map(p => [...p]), names = ['L', 'R', 'M'], colors = ['#33e6ff', '#ffd23f', '#ff5c8a']; let drag = -1;
    const draw = () => { x.clearRect(0, 0, cv.width, cv.height); x.drawImage(canvasPhoto, 0, 0, cv.width, cv.height); pts.forEach((p, i) => { const X = p[0] * cv.width, Y = p[1] * cv.height; x.beginPath(); x.arc(X, Y, 13, 0, 7); x.fillStyle = colors[i] + 'aa'; x.fill(); x.lineWidth = 2; x.strokeStyle = '#fff'; x.stroke(); x.fillStyle = '#000'; x.font = 'bold 12px system-ui'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(names[i], X, Y + 1); }); };
    const pos = e => { const r = cv.getBoundingClientRect(); return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)]; };
    cv.style.touchAction = 'none';
    cv.addEventListener('pointerdown', e => { const q = pos(e); let b = 0, bd = 1e9; pts.forEach((p, i) => { const d = Math.hypot((p[0] - q[0]) * cv.width, (p[1] - q[1]) * cv.height); if (d < bd) { bd = d; b = i; } }); drag = b; pts[b] = q; cv.setPointerCapture(e.pointerId); draw(); });
    cv.addEventListener('pointermove', e => { if (drag < 0) return; pts[drag] = pos(e); draw(); }); cv.addEventListener('pointerup', () => { drag = -1; }); cv.addEventListener('pointercancel', () => { drag = -1; });
    wrap.querySelector('.cz-cancel').onclick = () => wrap.remove(); wrap.querySelector('.cz-ok').onclick = () => { wrap.remove(); onOk(pts); }; draw();
  }
  async function guessTaps(c) { // use the browser's face detector when it has one; otherwise a sensible starting guess
    let t = [[.36, .42], [.64, .42], [.5, .65]];
    try { if ('FaceDetector' in window) { const f = (await new window.FaceDetector({ fastMode: true }).detect(c))[0]; const L = f?.landmarks; if (L) { const eyes = L.filter(l => l.type === 'eye').map(l => l.locations[0]), mouth = L.find(l => l.type === 'mouth')?.locations[0]; if (eyes.length === 2 && mouth) { eyes.sort((a, b) => a.x - b.x); t = [[eyes[0].x / c.width, eyes[0].y / c.height], [eyes[1].x / c.width, eyes[1].y / c.height], [mouth.x / c.width, mouth.y / c.height]]; } } } } catch { }
    return t;
  }
  async function newFace(file) {
    try {
      const c = fit(await toBitmap(file), 1024); const taps = await guessTaps(c);
      openEditor(c, taps, async pts => { try { await idb.put(KEYS.face, { blob: await toBlob(c), name: file.name || 'photo' }); } catch { toast('Photo could not be saved for next time, but it is applied now.'); } facePhoto = c; faceVer++; const s = st(); s.face = { taps: pts }; saveSettings(); queue('skin'); toast('Face applied. Use Adjust if the eyes or mouth are off.'); });
    } catch (e) { toast('Could not open that picture: ' + (e.message || e)); }
  }
  async function patternFile(part, file) {
    try { const c = fit(await toBitmap(file), 512, true); try { await idb.put(KEYS[part], { blob: await toBlob(c), name: file.name || 'fabric' }); } catch { toast('Image could not be saved for next time, but it is applied now.'); } patImg[part] = c; const s = st(); s[part + 'Img'] = true; saveSettings(); queue(part === 'shoes' ? 'shoes' : 'look'); }
    catch (e) { toast('Could not open that picture: ' + (e.message || e)); }
  }

  /* ---------- user interface ---------- */
  const PARTS = [['top', 'Top / shirt', 'look'], ['bottom', 'Skirt / trousers', 'look'], ['shoes', 'Shoes', 'shoes']];
  function build() {
    const el = document.createElement('div'); el.id = 'czSheet'; el.className = 'cz-sheet hidden';
    el.innerHTML = `<div class="cz-head"><b>🎨 Customise character</b><span><button id="czFocus" title="Zoom to the face">🔍 Face</button><button id="czClose" aria-label="Close">✕</button></span></div>
<div class="cz-body"><p class="cz-note" id="czNote"></p>
<section id="czFaceSec"><h4>Face</h4><p class="cz-hint">Upload a photo of your face. It is wrapped onto the character's own face and stays on this device.</p>
<div class="cz-row"><label class="cz-btn cz-primary">📷 Take photo<input id="czCam" type="file" accept="image/*" capture="user" hidden></label><label class="cz-btn cz-primary">🖼 Choose photo<input id="czPic" type="file" accept="image/*" hidden></label></div>
<div class="cz-row"><button id="czAdj">Adjust eyes &amp; mouth</button><button id="czFaceRm">Remove photo</button></div>
<label class="cz-chk"><input id="czMatch" type="checkbox"> Match the body's skin colour to my photo</label>
<label class="cz-line">Skin tone <input id="czSkin" type="color"><button id="czSkinRst">Original</button></label></section>
<section><h4>Hair</h4><label class="cz-line">Colour <input id="czHair" type="color"><button id="czHairRst">Original</button></label></section>
${PARTS.map(([k, t]) => `<section data-part="${k}"><h4>${t}</h4><label class="cz-line">Colour <input data-c="${k}" type="color"><button data-rst="${k}">Original</button></label><div class="cz-row"><label class="cz-btn">⬆ Upload fabric / photo<input data-i="${k}" type="file" accept="image/*" hidden></label><button data-rmi="${k}">Remove image</button></div><label class="cz-line cz-sz" data-sz="${k}">Pattern size <input data-s="${k}" type="range" min=".3" max="3" step=".05"></label></section>`).join('')}
<button id="czAll" class="cz-danger">Reset everything to the original look</button></div>`;
    document.body.append(el);
    const q = s => el.querySelector(s), S = () => st();
    q('#czClose').onclick = close; q('#czFocus').onclick = () => focus(!focused);
    q('#czCam').onchange = q('#czPic').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) newFace(f); };
    q('#czAdj').onclick = () => { if (!facePhoto || !S().face) return toast('Choose a photo first.'); openEditor(facePhoto, S().face.taps, pts => { S().face = { taps: pts }; faceVer++; saveSettings(); queue('skin'); }); };
    q('#czFaceRm').onclick = async () => { S().face = null; facePhoto = null; faceVer++; try { await idb.del(KEYS.face); } catch { } saveSettings(); queue('skin'); refreshUI(); };
    q('#czMatch').onchange = e => { S().matchBody = e.target.checked; saveSettings(); queue('skin'); };
    q('#czSkin').oninput = e => { S().skinTone = e.target.value; saveSettings(); queue('skin'); }; q('#czSkinRst').onclick = () => { S().skinTone = ''; saveSettings(); queue('skin'); refreshUI(); };
    q('#czHair').oninput = e => { S().hair = e.target.value; saveSettings(); queue('hair'); }; q('#czHairRst').onclick = () => { S().hair = ''; saveSettings(); queue('hair'); refreshUI(); };
    PARTS.forEach(([k, , b]) => {
      q(`[data-c="${k}"]`).oninput = e => { S()[k] = e.target.value; S()[k + 'Img'] = false; saveSettings(); queue(b); };
      q(`[data-rst="${k}"]`).onclick = async () => { S()[k] = ''; S()[k + 'Img'] = false; delete patImg[k]; try { await idb.del(KEYS[k]); } catch { } saveSettings(); queue(b); refreshUI(); };
      q(`[data-i="${k}"]`).onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) patternFile(k, f); };
      q(`[data-rmi="${k}"]`).onclick = async () => { S()[k + 'Img'] = false; delete patImg[k]; try { await idb.del(KEYS[k]); } catch { } saveSettings(); queue(b); refreshUI(); };
      q(`[data-s="${k}"]`).oninput = e => { S()[k + 'Size'] = +e.target.value; saveSettings(); queue(b); };
    });
    q('#czAll').onclick = async () => { if (!confirm('Remove your face photo, colours and uploaded fabrics?')) return; settings.custom = { ...S_DEFAULT }; saveSettings(); for (const k of Object.values(KEYS)) { try { await idb.del(k); } catch { } } for (const p of ['top', 'bottom', 'shoes']) delete patImg[p]; facePhoto = null; faceVer++; queue('skin', 'look', 'shoes', 'hair'); refreshUI(); };
    return el;
  }
  let sheet = null; const sq = s => sheet && sheet.querySelector(s);
  function refreshUI() {
    if (!sheet) return; const c = st(), ok = !!(P && (P.body || P.look || P.shoes || P.hairs.length));
    sq('#czNote').textContent = !avatar ? '' : avatar.kind !== 'glb' ? 'The 3D character did not load, so there is nothing to customise yet. ' + (window.__echoModelError ? 'Reason: ' + window.__echoModelError + '. Upload echo-character.glb next to index.html on your server.' : '') : ok ? '' : 'This 3D model has no recognisable face, hair, clothes or shoes parts, so it cannot be customised here. The built-in character can.';
    sheet.classList.toggle('cz-off', !ok);
    sq('#czFaceSec').style.display = P && P.body && geo?.face ? '' : 'none';
    sq('#czMatch').checked = !!c.matchBody; sq('#czAdj').disabled = !c.face; sq('#czFaceRm').disabled = !c.face;
    const avg = orig.skinAvg || (orig.body && geo?.face ? skinAvgOrig() : null);
    sq('#czSkin').value = c.skinTone || (avg ? rgb2hex(avg) : '#a06848'); sq('#czHair').value = c.hair || (orig.hairAvg ? rgb2hex(orig.hairAvg) : '#4a3228');
    PARTS.forEach(([k]) => {
      const sec = sq(`[data-part="${k}"]`), have = k === 'shoes' ? !!P?.shoes : !!(P?.look && geo?.[k]); sec.style.display = have ? '' : 'none';
      const r = orig.regions?.[k]; sq(`[data-c="${k}"]`).value = c[k] || '#808080'; sq(`[data-sz="${k}"]`).style.display = c[k + 'Img'] ? '' : 'none'; sq(`[data-s="${k}"]`).value = c[k + 'Size']; sq(`[data-rmi="${k}"]`).disabled = !c[k + 'Img'];
    });
  }
  function open() {
    if (!sheet) sheet = build(); go && go('stage'); sheet.classList.remove('hidden'); document.body.classList.add('cz-open'); refreshUI();
  }
  function close() { if (!sheet) return; sheet.classList.add('hidden'); document.body.classList.remove('cz-open'); if (focused) focus(false); }
  function focus(on) {
    const ctl = getControls && getControls(), cam = getCamera && getCamera(); if (!ctl || !cam) return; focused = on; sq('#czFocus').classList.toggle('on', on);
    if (!on) return reframe && reframe();
    const f = geo?.face, m = P?.body; if (!f || !m) return; m.updateWorldMatrix(true, false); const v = new THREE.Vector3(f.cx, f.y0 + f.h * .5, .05).applyMatrix4(m.matrixWorld);
    const d = .85, visH = 2 * d * Math.tan(cam.fov * Math.PI / 360), sh = sheet ? sheet.offsetHeight / innerHeight : .4, lift = (.5 - (1 - sh) / 2) * visH; // keep the face in the part of the screen the sheet does not cover
    ctl.minDistance = Math.min(ctl.minDistance, .55); v.y -= lift; ctl.target.copy(v); cam.position.set(v.x, v.y + lift, v.z + d); cam.lookAt(v); ctl.update();
  }

  /* ---------- hooks called by app.js ---------- */
  async function attach(av) {
    token++; const my = token; avatar = av; if (av && av.studio) { dirty.clear(); P = null; geo = null; refreshUI(); return; } dirty.clear(); Object.keys(made).forEach(k => { made[k]?.dispose(); made[k] = null; }); P = null; geo = null; faceLayer = null; faceLayerVer = -1; delete orig.regions; delete orig.skinAvg;
    if (!av || av.kind !== 'glb') { refreshUI(); return; }
    P = discover(av); try { prepare(); analyse(); } catch (e) { console.error(e); P = null; refreshUI(); return; }
    if (!(await loadStored(my))) return; st(); refreshUI();
    const c = st(); if (c.face || c.skinTone) queue('skin'); if (c.top || c.bottom || c.topImg || c.bottomImg) queue('look'); if (c.shoes || c.shoesImg) queue('shoes'); if (c.hair) queue('hair');
  }
  return { attach, open, close, get isOpen() { return !!sheet && !sheet.classList.contains('hidden'); }, _debug: { st, get geo() { return geo; }, get P() { return P; }, queue, flush, get facePhoto() { return facePhoto; }, setPhoto(c, taps) { facePhoto = c; faceVer++; st().face = { taps }; queue('skin'); } } };
}
