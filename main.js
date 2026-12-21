import * as THREE from 'three';
import { VRButton } from 'three/addons/webxr/VRButton.js';

const TEST = !!globalThis.__MVG_TEST;
const $ = id => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// ---------------- saved data ----------------
let save = {};
try { save = JSON.parse(localStorage.getItem('mvg_save') || '{}'); } catch (e) {}
const loadout = Object.assign({ weapon: 'ak47', sight: 1, supp: false, laser: false }, save.loadout || {});
const stats = Object.assign({ mw: 0, gw: 0, kills: 0, rounds: 0 }, save.stats || {});
const settings = Object.assign({ quality: 2, volume: 1 }, save.settings || {});
function persist() { try { localStorage.setItem('mvg_save', JSON.stringify({ loadout, stats, settings })); } catch (e) {} }

// ---------------- renderer / scene ----------------
function stubRenderer() {
  return { domElement: document.createElement('canvas'), shadowMap: { enabled: false }, xr: { enabled: false, isPresenting: false, getController: () => new THREE.Group(), getSession: () => null, addEventListener() {} }, setPixelRatio() {}, setSize() {}, setAnimationLoop() {}, render(s) { if (s) s.updateMatrixWorld(); } };
}
const renderer = TEST ? stubRenderer() : new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
if (!TEST) {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
}
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);
if (!TEST) document.body.appendChild(VRButton.createButton(renderer));

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9cc7ef);
scene.fog = new THREE.Fog(0x9cc7ef, 45, 170);
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 300);
const rig = new THREE.Group();
rig.add(camera); scene.add(rig);
camera.position.set(0, 1.6, 0);
const camPos = V3(), camRight = V3(1, 0, 0), camFwd = V3(0, 0, -1);
function updateCam() {
  camera.updateWorldMatrix(true, false);
  camPos.setFromMatrixPosition(camera.matrixWorld);
  camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  camFwd.setFromMatrixColumn(camera.matrixWorld, 2).negate().normalize();
}

// ---------------- audio (all synthesized, no files) ----------------
let AC = null, master = null;
function actx() {
  if (TEST) return null;
  if (!AC) {
    try { AC = new (window.AudioContext || window.webkitAudioContext)(); master = AC.createGain(); master.gain.value = settings.volume; master.connect(AC.destination); } catch (e) {}
  }
  return AC;
}
function setVolume(v) { settings.volume = v; if (master) master.gain.value = v; persist(); }
let noiseBuf = null;
function getNoise(c) {
  if (!noiseBuf) { noiseBuf = c.createBuffer(1, c.sampleRate * 0.7, c.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  return noiseBuf;
}
function spatial(pos) {
  if (!pos) return { g: 1, p: 0 };
  const d = pos.distanceTo(camPos);
  const dir = pos.clone().sub(camPos).normalize();
  return { g: Math.max(0.12, 1 / (1 + d * 0.12)), p: clamp(dir.dot(camRight), -1, 1) };
}
function out(c, sp) {
  if (c.createStereoPanner) { const pn = c.createStereoPanner(); pn.pan.value = sp.p; pn.connect(master); return pn; }
  return master;
}
function tone(f, dur, type = 'sine', vol = 0.2, delay = 0, f2 = null, pos = null) {
  const c = actx(); if (!c) return;
  const sp = spatial(pos), t = c.currentTime + delay;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t); if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  g.gain.setValueAtTime(vol * sp.g, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  o.connect(g); g.connect(out(c, sp)); o.start(t); o.stop(t + dur + 0.02);
}
function noiseHit(dur, lp, vol, rate = 1, pos = null) {
  const c = actx(); if (!c) return;
  const sp = spatial(pos), t = c.currentTime;
  const s = c.createBufferSource(); s.buffer = getNoise(c); s.playbackRate.value = rate;
  const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp;
  const g = c.createGain(); g.gain.setValueAtTime(vol * sp.g, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f); f.connect(g); g.connect(out(c, sp)); s.start(t); s.stop(t + dur + 0.05);
}
const sfx = {
  shot(key, pos, supp) { const w = WEAPONS[key]; noiseHit(w.snd.dur * (supp ? 0.8 : 1), supp ? w.snd.lp * 0.3 : w.snd.lp, (supp ? 0.3 : 0.7), w.snd.rate, pos); tone(w.snd.f, 0.09, 'sine', supp ? 0.2 : 0.45, 0, 38, pos); },
  reload(pos) { tone(900, 0.04, 'square', 0.08, 0, null, pos); tone(500, 0.05, 'square', 0.08, 0.5, null, pos); tone(1200, 0.04, 'square', 0.08, 1.0, null, pos); },
  hit() { noiseHit(0.05, 1800, 0.25); },
  thud(pos) { noiseHit(0.08, 400, 0.4, 0.5, pos); },
  pickup() { tone(660, 0.1, 'triangle', 0.25); tone(990, 0.12, 'triangle', 0.25, 0.08); },
  deliver() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.25, 'triangle', 0.3, i * 0.1)); },
  beep(high) { tone(high ? 1200 : 700, 0.12, 'square', 0.18); },
  win() { [392, 523, 659, 784, 1046].forEach((f, i) => tone(f, 0.4, 'sawtooth', 0.18, i * 0.14)); },
  lose() { [330, 262, 196].forEach((f, i) => tone(f, 0.5, 'sawtooth', 0.18, i * 0.2)); },
  elim(pos) { tone(300, 0.35, 'sawtooth', 0.25, 0, 60, pos); },
  armor(pos) { noiseHit(0.12, 3500, 0.4, 2, pos); tone(1800, 0.08, 'square', 0.12, 0, null, pos); },
  click() { tone(1000, 0.04, 'square', 0.1); },
  empty(pos) { tone(300, 0.03, 'square', 0.1, 0, null, pos); },
};

// ---------------- textures & materials ----------------
function canvasTex(w, h, draw, rep) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]); t.anisotropy = 4; }
  return t;
}
function woodTex(base, grain, rep) {
  return canvasTex(512, 512, (g, w) => {
    g.fillStyle = base; g.fillRect(0, 0, w, w);
    for (let i = 0; i < 8; i++) {
      const y = i * w / 8;
      g.fillStyle = `rgba(0,0,0,${0.04 + Math.random() * 0.12})`; g.fillRect(0, y, w, w / 8);
      for (let k = 0; k < 26; k++) {
        g.strokeStyle = `rgba(${grain},${0.05 + Math.random() * 0.22})`; g.lineWidth = 1 + Math.random();
        const yy = y + Math.random() * w / 8; g.beginPath(); g.moveTo(0, yy);
        g.bezierCurveTo(w * .3, yy + rand(-5, 5), w * .6, yy + rand(-5, 5), w, yy + rand(-3, 3)); g.stroke();
      }
      g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(0, y, w, 2); g.fillRect((i * 173) % w, y, 2, w / 8);
    }
  }, rep);
}
function noiseTex(base, var_, rep, size = 256) {
  return canvasTex(size, size, (g, w) => {
    g.fillStyle = base; g.fillRect(0, 0, w, w);
    for (let i = 0; i < 2500; i++) { g.fillStyle = `rgba(${var_},${Math.random() * 0.2})`; g.fillRect(Math.random() * w, Math.random() * w, 2 + Math.random() * 3, 2 + Math.random() * 3); }
  }, rep);
}
const matCache = {};
function mat(color, rough = 0.8, metal = 0, extra = {}) {
  const k = color + '|' + rough + '|' + metal + JSON.stringify(extra);
  return matCache[k] || (matCache[k] = new THREE.MeshStandardMaterial(Object.assign({ color, roughness: rough, metalness: metal }, extra)));
}
const M = {
  plaster: mat(0xd8c7a4, 0.95), plasterB: mat(0xc9b08a, 0.95), plasterC: mat(0xb9c4a8, 0.95), trim: mat(0x5a3a22, 0.7),
  woodD: mat(0x5b3a22, 0.6), woodM: mat(0x8a5a33, 0.6), woodL: mat(0xb98a55, 0.6),
  fabR: mat(0x8e2f2f, 0.95), fabB: mat(0x2f4f7f, 0.95), fabG: mat(0x5c6b4a, 0.95), fabGr: mat(0x777a80, 0.95), fabBeige: mat(0xc9b799, 0.95),
  white: mat(0xeeeeee, 0.4), black: mat(0x151517, 0.5), metal: mat(0x9a9fa5, 0.35, 0.8), green: mat(0x2f7a3a, 0.9),
  glass: new THREE.MeshStandardMaterial({ color: 0xaad4ff, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.35, emissive: 0x6aa0d0, emissiveIntensity: 0.3 }),
  hidden: new THREE.MeshBasicMaterial({ visible: false }),
};
const floorHouse = new THREE.MeshStandardMaterial({ map: woodTex('#9a6a3e', '40,22,8', [6, 5]), roughness: 0.55 });
const floorLobby = new THREE.MeshStandardMaterial({ map: woodTex('#8a5a3a', '35,18,6', [8, 6]), roughness: 0.5 });
const grassMat = new THREE.MeshStandardMaterial({ map: noiseTex('#4c7d3a', '20,60,10', [90, 90]), roughness: 1 });
const concreteMat = new THREE.MeshStandardMaterial({ map: noiseTex('#8d8d8a', '40,40,40', [4, 8]), roughness: 0.95 });
const roadMat = new THREE.MeshStandardMaterial({ map: noiseTex('#3b3c3f', '90,90,90', [40, 2]), roughness: 0.9 });

function photo(m, k, rx, ry) { if (TEST || !globalThis.TEX) return m; const t = new THREE.TextureLoader().load(TEX[k]); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.anisotropy = 8; m.map = t; m.bumpMap = t; m.bumpScale = 0.6; m.color.set(0xffffff); return m; }
photo(floorHouse, 'wood', 6, 5); photo(floorLobby, 'wood', 8, 6); photo(grassMat, 'grass', 90, 90);
[M.woodD, M.woodM, M.woodL].forEach((m, i) => { photo(m, 'wood', 1, 1); m.color.set([0x8a7060, 0xcbb29c, 0xffffff][i]); });
// ---------------- lights ----------------
const hemi = new THREE.HemisphereLight(0xdfeaff, 0x7a6a50, 0.95); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff0d8, 2.4);
sun.position.set(30, 45, 25); sun.castShadow = true; sun.shadow.bias = -0.0004;
const sc = sun.shadow.camera; sc.left = -45; sc.right = 45; sc.top = 45; sc.bottom = -45; sc.near = 1; sc.far = 140;
scene.add(sun); scene.add(sun.target);
function warmLight(x, y, z, i = 22, d = 14) { const l = new THREE.PointLight(0xffd7a0, i, d, 2); l.position.set(x, y, z); scene.add(l); return l; }
const QUAL = [
  { name: 'LOW', pr: 1, shadow: false, map: 512 }, { name: 'MEDIUM', pr: 1, shadow: true, map: 1024 },
  { name: 'HIGH', pr: 1.5, shadow: true, map: 2048 }, { name: 'ULTRA', pr: 2, shadow: true, map: 4096 },
];
function setQuality(i) {
  settings.quality = i; const q = QUAL[i];
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, q.pr)); renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = q.shadow;
  if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  sun.shadow.mapSize.set(q.map, q.map);
  scene.traverse(o => { if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach(m => m.needsUpdate = true); } });
  persist();
}

// ---------------- world helpers ----------------
const colliders = [];   // {minx,maxx,minz,maxz,y0,h,stand}
const occluders = [];   // meshes that stop bullets
const interactables = []; // meshes with userData.use
function box(x, y, z, w, h, d, material, o = {}) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y + h / 2, z); m.castShadow = o.cast !== false; m.receiveShadow = true; scene.add(m);
  if (o.solid !== false) { colliders.push({ minx: x - w / 2, maxx: x + w / 2, minz: z - d / 2, maxz: z + d / 2, y0: y, h: y + h, stand: !!o.stand }); occluders.push(m); }
  return m;
}
function cut(a, b, gaps) {
  const out = []; let cur = a;
  for (const [g0, g1] of gaps.slice().sort((p, q) => p[0] - q[0])) { if (g0 > cur) out.push([cur, g0]); cur = g1; }
  if (cur < b) out.push([cur, b]); return out;
}
function wallX(x, z0, z1, gaps, material, h = 3, t = 0.3) {
  for (const [a, b] of cut(z0, z1, gaps)) box(x, 0, (a + b) / 2, t, h, b - a, material);
  for (const [a, b] of gaps) box(x, h - 0.6, (a + b) / 2, t, 0.6, b - a, material, { solid: false });
}
function wallZ(z, x0, x1, gaps, material, h = 3, t = 0.3) {
  for (const [a, b] of cut(x0, x1, gaps)) box((a + b) / 2, 0, z, b - a, h, t, material);
  for (const [a, b] of gaps) box((a + b) / 2, h - 0.6, z, b - a, 0.6, t, material, { solid: false });
}
function plane(w, h, material, x, y, z, ry = 0, rx = 0) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), material); m.position.set(x, y, z); m.rotation.set(rx, ry, 0, 'YXZ'); m.receiveShadow = true; scene.add(m); return m;
}
function furn(x, z, swap, parts) {
  for (const p of parts) {
    let [dx, dz, w, d, h, material, y = 0] = p;
    if (swap) { [dx, dz] = [dz, dx]; [w, d] = [d, w]; }
    box(x + dx, y, z + dz, w, h, d, material, { stand: true });
  }
}
function artTex(seed) {
  return canvasTex(128, 96, (g, w, h) => {
    g.fillStyle = `hsl(${seed * 47 % 360},35%,70%)`; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 6; i++) { g.fillStyle = `hsl(${(seed * 47 + i * 40) % 360},50%,${35 + i * 6}%)`; g.beginPath(); g.arc(rand(0, w), rand(0, h), rand(10, 35), 0, 7); g.fill(); }
  });
}
function picture(x, y, z, ry, w = 1.1, h = 0.8, seed = 1) {
  const sx = Math.abs(Math.sin(ry)) > 0.5;
  box(x, y - h / 2 - 0.04, z, sx ? 0.06 : w + 0.1, h + 0.1, sx ? w + 0.1 : 0.06, M.woodD, { solid: false });
  return plane(w, h, new THREE.MeshStandardMaterial({ map: artTex(seed), roughness: 0.7 }), x + Math.sin(ry) * 0.04, y - h / 2 - 0.04, z + Math.cos(ry) * 0.04, ry);
}
function windowAt(x, y, z, ry) {
  const w = 1.8, h = 1.3;
  const p = plane(w, h, M.glass, x, y, z, ry);
  const fx = ry ? 0.05 : w + 0.15, fz = ry ? w + 0.15 : 0.05;
  box(x, y - h / 2 - 0.08, z, fx, 0.08, fz, M.white, { solid: false }); box(x, y + h / 2, z, fx, 0.08, fz, M.white, { solid: false });
  return p;
}
function canvasPanel(w, h, cw, ch_, drawFn) {
  const c = document.createElement('canvas'); c.width = cw; c.height = ch_;
  const g = c.getContext('2d'); const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  const redraw = (...a) => { drawFn(g, cw, ch_, ...a); tex.needsUpdate = true; };
  return { mesh, redraw, g, tex, cw, ch: ch_ };
}
// ---------------- collision ----------------
function groundAt(x, z, feetY, r = 0.25) {
  let g = 0;
  for (const c of colliders) {
    if (!c.stand || c.y0 > 0.5) continue;
    if (x > c.minx - r * 0.5 && x < c.maxx + r * 0.5 && z > c.minz - r * 0.5 && z < c.maxz + r * 0.5 && feetY >= c.h - 0.35 && c.h > g) g = c.h;
  }
  return g;
}
function resolveCircle(p, r, feetY) { // p has x,z ; returns true if pushed
  let hit = false;
  for (const c of colliders) {
    if (feetY >= c.h - (c.stand ? 0.3 : 0.05)) continue;
    if (feetY + 1.6 <= c.y0) continue;
    const cx = clamp(p.x, c.minx, c.maxx), cz = clamp(p.z, c.minz, c.maxz);
    let dx = p.x - cx, dz = p.z - cz; const d2 = dx * dx + dz * dz;
    if (d2 >= r * r) continue;
    hit = true;
    if (d2 > 1e-8) { const d = Math.sqrt(d2); p.x += dx / d * (r - d); p.z += dz / d * (r - d); }
    else {
      const l = p.x - c.minx, rr = c.maxx - p.x, t = p.z - c.minz, b = c.maxz - p.z, m = Math.min(l, rr, t, b);
      if (m === l) p.x = c.minx - r; else if (m === rr) p.x = c.maxx + r; else if (m === t) p.z = c.minz - r; else p.z = c.maxz + r;
    }
  }
  return hit;
}
function segHitsBox(ax, az, bx, bz, c) { // 2D slab test
  let t0 = 0, t1 = 1; const dx = bx - ax, dz = bz - az;
  for (const [p, q, mn, mx] of [[dx, ax, c.minx, c.maxx], [dz, az, c.minz, c.maxz]]) {
    if (Math.abs(p) < 1e-9) { if (q < mn || q > mx) return false; }
    else { let u0 = (mn - q) / p, u1 = (mx - q) / p; if (u0 > u1) [u0, u1] = [u1, u0]; t0 = Math.max(t0, u0); t1 = Math.min(t1, u1); if (t0 > t1) return false; }
  }
  return true;
}
function losClear(a, b, minH = 1.3) { // 2D line of sight vs tall colliders
  for (const c of colliders) if (c.h >= minH && c.y0 < 1 && segHitsBox(a.x, a.z, b.x, b.z, c)) return false;
  return true;
}
function touchesSurface(p) { // is a world point (a hand) touching floor/wall/furniture
  if (p.y < 0.14) return true;
  for (const c of colliders) {
    if (p.y > c.h + 0.12 || p.y < c.y0 - 0.1) continue;
    if (p.x > c.minx - 0.14 && p.x < c.maxx + 0.14 && p.z > c.minz - 0.14 && p.z < c.maxz + 0.14) return true;
  }
  return false;
}

// ---------------- house ----------------
const HOUSE = { x0: -12, x1: 12, z0: -10, z1: 10 };
function buildHouse() {
  const floor = plane(24, 20, floorHouse, 0, 0.002, 0, 0, -Math.PI / 2);
  // exterior shell + interior walls
  wallZ(-10, -12, 12, [], M.plaster);
  wallZ(10, -12, 12, [[-1.5, 1.5]], M.plaster);
  wallX(-12, -10, 10, [], M.plaster);
  wallX(12, -10, 10, [[2, 4]], M.plaster);
  wallX(-4, -10, 10, [[-7, -5], [4, 6]], M.plasterB);
  wallX(5, -10, 10, [[-3, -1], [6, 8]], M.plasterC);
  wallZ(0, -12, -4, [[-9, -7]], M.plasterB);
  wallZ(1, 5, 12, [[7, 9]], M.plasterC);
  // ceiling
  const ceil = box(0, 3, 0, 24.6, 0.2, 20.6, M.plaster, { solid: false, cast: true });
  // skirting boards (visual)
  [[0, -9.82, 23.6, 0.05], [0, 9.82, 23.6, 0.05]].forEach(([x, z, w, d]) => box(x, 0, z, w, 0.15, d, M.trim, { solid: false, cast: false }));

  // windows
  [-8, 0, 8].forEach(x => windowAt(x, 1.6, -9.83, 0));
  [-9, 8].forEach(x => windowAt(x, 1.6, 9.83, Math.PI));
  [-6, 5].forEach(z => windowAt(-11.83, 1.6, z, Math.PI / 2));
  [-6].forEach(z => windowAt(11.83, 1.6, z, -Math.PI / 2));

  // ----- dining + living (middle) -----
  furn(0.5, -6, false, [[0, 0, 3, 1.2, 0.08, M.woodM, 0.72], [-1.3, -0.45, 0.1, 0.1, 0.72, M.woodD], [1.3, -0.45, 0.1, 0.1, 0.72, M.woodD], [-1.3, 0.45, 0.1, 0.1, 0.72, M.woodD], [1.3, 0.45, 0.1, 0.1, 0.72, M.woodD]]);
  [[-0.5, -7.3], [1.5, -7.3], [-0.5, -4.7], [1.5, -4.7]].forEach(([x, z]) => furn(x, z, false, [[0, 0, 0.5, 0.5, 0.06, M.woodL, 0.45], [0, z < -6 ? -0.22 : 0.22, 0.5, 0.06, 0.45, M.woodL, 0.5]]));
  plane(4.2, 3.2, new THREE.MeshStandardMaterial({ color: 0x7a2b2b, roughness: 1 }), -0.5, 0.012, 2, 0, -Math.PI / 2);
  furn(1.2, 2, true, [[0, 0, 2.3, 0.95, 0.45, M.fabB], [0, 0.4, 2.3, 0.2, 0.9, M.fabB], [-1.15, 0, 0.2, 0.95, 0.65, M.fabB], [1.15, 0, 0.2, 0.95, 0.65, M.fabB]]);
  furn(-1, 2, true, [[0, 0, 1.2, 0.7, 0.4, M.woodD]]);
  furn(-3.55, 2, true, [[0, 0, 1.6, 0.45, 0.5, M.black], [0, 0, 1.5, 0.08, 0.9, M.black, 0.5]]);
  const tv = plane(1.4, 0.8, new THREE.MeshStandardMaterial({ color: 0x0b1a2a, emissive: 0x1a4a7a, emissiveIntensity: 0.6 }), -3.38, 1.05, 2, Math.PI / 2);
  furn(2.9, 7, false, [[0, 0, 0.95, 0.95, 0.45, M.fabR], [0, 0.4, 0.95, 0.15, 0.9, M.fabR]]);
  furn(4.6, 3, true, [[0, 0, 2, 0.4, 2, M.woodD]]);
  for (let i = 0; i < 9; i++) box(4.42, 0.3 + (i % 3) * 0.6, 2.2 + i * 0.2 % 1.6, 0.04, 0.25, 0.12, mat(new THREE.Color().setHSL(i / 9, 0.5, 0.4).getHex(), 0.8), { solid: false });
  furn(-3.3, 8.8, false, [[0, 0, 0.5, 0.5, 0.5, mat(0x7a4a2a, 0.8)], [0, 0, 0.7, 0.7, 0.6, M.green, 0.5]]);
  box(3.5, 0, 9, 0.12, 1.6, 0.12, M.metal, { solid: false }); box(3.5, 1.6, 9, 0.35, 0.3, 0.35, mat(0xfff0c0, 0.5, 0, { emissive: 0xffc070, emissiveIntensity: 1.2 }), { solid: false });
  picture(0.5, 2.2, -9.8, 0, 1.6, 0.9, 3); picture(-3.8, 2.1, 7.5, Math.PI / 2, 1.0, 0.7, 5); picture(4.8, 2.1, -6, -Math.PI / 2, 1.0, 0.7, 8);
  // ----- west north bedroom -----
  furn(-10.2, -8, false, [[0, 0, 2, 3, 0.35, M.woodD], [0, 0.1, 1.9, 2.8, 0.2, M.fabBeige, 0.35], [0, -1.1, 1.2, 0.4, 0.15, M.white, 0.55]]);
  furn(-8.7, -9.4, false, [[0, 0, 0.6, 0.5, 0.55, M.woodM]]);
  furn(-11.4, -3.5, true, [[0, 0, 1.6, 0.6, 2.1, M.woodD]]);
  furn(-6, -9.2, false, [[0, 0, 1.6, 0.7, 0.75, M.woodL]]);
  plane(3, 2.4, new THREE.MeshStandardMaterial({ color: 0x3f5a7a, roughness: 1 }), -8, 0.012, -5, 0, -Math.PI / 2);
  picture(-11.8, 2.1, -6, Math.PI / 2, 1.2, 0.8, 11);
  // ----- west south bedroom -----
  furn(-10.2, 7.8, false, [[0, 0, 2, 3, 0.35, M.woodD], [0, 0, 1.9, 2.8, 0.2, M.fabG, 0.35], [0, -1.1, 1.2, 0.4, 0.15, M.white, 0.55]]);
  furn(-6.2, 9.3, false, [[0, 0, 1.8, 0.6, 1.0, M.woodM]]);
  furn(-11.4, 3, true, [[0, 0, 1.6, 0.6, 2.1, M.woodM]]);
  furn(-8.6, 9.3, false, [[0, 0, 0.6, 0.5, 0.55, M.woodM]]);
  picture(-6.2, 2.1, 9.8, Math.PI, 1.0, 0.7, 13);
  // ----- kitchen -----
  furn(8.5, -9.5, false, [[0, 0, 5, 0.7, 0.9, M.woodL], [0, 0, 5.05, 0.75, 0.05, mat(0x444448, 0.3), 0.9]]);
  furn(11.4, -9.3, false, [[0, 0, 0.9, 0.8, 2.0, M.white], [0, 0.41, 0.6, 0.02, 0.05, M.metal, 1.2]]);
  furn(8.5, -5, false, [[0, 0, 2.2, 1.0, 0.92, M.woodM], [0, 0, 2.3, 1.1, 0.05, mat(0xcccccc, 0.3), 0.92]]);
  furn(6.5, -9.5, false, [[0, 0, 0.7, 0.7, 0.9, M.black]]);
  box(8.5, 1.7, -9.7, 5, 0.7, 0.35, M.woodM, { solid: false });
  furn(11.2, -2.5, false, [[0, 0, 1.0, 1.0, 0.45, M.woodL, 0.3]]);
  picture(11.8, 2.1, -5, -Math.PI / 2, 1.0, 0.7, 17);
  // ----- garage / laundry -----
  furn(9.5, 8.5, false, [[0, 0, 4.2, 1.8, 0.6, mat(0x8c1f1f, 0.35, 0.4)], [0.2, 0, 2.2, 1.6, 0.5, M.glass, 0.6], [0, 0, 4.2, 1.8, 0.08, M.black, 0.0]]);
  furn(6, 9.3, false, [[0, 0, 0.7, 0.7, 0.9, M.white], [0.8, 0, 0.7, 0.7, 0.9, mat(0xdddddd, 0.4)]]);
  [[11.3, 5.2], [11.3, 6.0], [11.3, 2.0]].forEach(([x, z], i) => furn(x, z, false, [[0, 0, 0.6, 0.6, 0.6, mat(0xa07a45, 0.9)], [0, 0, 0.5, 0.5, 0.5, mat(0xb08a55, 0.9), 0.6]]));
  furn(5.6, 4, true, [[0, 0, 2, 0.4, 1.8, mat(0x4a4f55, 0.5, 0.6)]]);
  furn(8.3, 2.6, false, [[0, 0, 0.5, 0.6, 0.7, mat(0x333, 0.6)], [0.5, 0, 0.5, 0.6, 0.7, mat(0x2a6a3a, 0.6)]]);
  // house lights
  [[-8, -5], [-8, 5], [0, -5], [0, 5], [8, -5], [8, 5]].forEach(([x, z]) => {
    warmLight(x, 2.6, z); box(x, 2.85, z, 0.5, 0.1, 0.5, mat(0xfff0c0, 0.5, 0, { emissive: 0xffc070, emissiveIntensity: 1 }), { solid: false });
  });
}

// ---------------- outside ----------------
const TRUCK = { zone: { minx: 11, maxx: 14.6, minz: 16.3, maxz: 17.8 }, lights: [] };
function buildOutside() {
  plane(500, 500, grassMat, 0, -0.01, 0, 0, -Math.PI / 2);
  plane(6, 26, concreteMat, 0, 0.004, 23, 0, -Math.PI / 2);
  plane(40, 8, concreteMat, 9, 0.004, 17, 0, -Math.PI / 2);
  plane(300, 7, roadMat, 0, 0.006, 40, 0, -Math.PI / 2);
  for (let x = -60; x < 60; x += 6) plane(2.5, 0.2, mat(0xe8d34a, 0.8), x, 0.012, 40, 0, -Math.PI / 2);
  // porch
  box(0, 0, 11.4, 5, 0.12, 2.4, M.woodM, { solid: false }); box(-2.3, 0, 11.6, 0.2, 2.8, 0.2, M.white, { solid: false }); box(2.3, 0, 11.6, 0.2, 2.8, 0.2, M.white, { solid: false }); box(0, 2.8, 11.6, 5, 0.2, 2.6, M.trim, { solid: false });
  // boundary (invisible)
  const inv = M.hidden;
  box(0, 0, -30, 90, 6, 1, inv); box(0, 0, 60, 90, 6, 1, inv); box(-42, 0, 15, 1, 6, 92, inv); box(42, 0, 15, 1, 6, 92, inv); plane(90, 4, concreteMat, 0, 0.007, 46, 0, -Math.PI / 2);
  // fences
  for (let x = -30; x <= 30; x += 2) { box(x, 0, -24, 0.12, 1.3, 0.12, M.woodL, { solid: false }); }
  box(0, 0.9, -24, 60, 0.1, 0.06, M.woodL, { solid: false });
  // trees and bushes
  const spots = [[-20, -16], [-10, -20], [8, -19], [18, -15], [-26, 4], [-22, 18], [24, -2], [26, 24], [-16, 30], [-30, -6], [30, 10], [18, 30], [-6, -14], [-24, -10]];
  spots.forEach(([x, z]) => {
    box(x, 0, z, 0.5, 3, 0.5, mat(0x5b3d25, 1));
    const s = rand(1.5, 2.3);
    const t = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 1), mat(0x2f6f33 + Math.floor(rand(0, 20)) * 256, 1)); t.position.set(x, 3.6 + s * 0.3, z); t.castShadow = true; scene.add(t);
  });
  [[-9, 12], [9, 12], [-13, 9], [13, -11], [-13, -11], [-5, 12], [5, 12]].forEach(([x, z]) => {
    const b = new THREE.Mesh(new THREE.IcosahedronGeometry(0.6, 1), M.green); b.position.set(x, 0.45, z); b.scale.y = 0.8; b.castShadow = true; scene.add(b);
    colliders.push({ minx: x - 0.4, maxx: x + 0.4, minz: z - 0.4, maxz: z + 0.4, y0: 0, h: 0.8, stand: true });
  });
  // outdoor lights
  [[-4, 13], [4, 13]].forEach(([x, z]) => { box(x, 0, z, 0.1, 2.4, 0.1, M.metal, { solid: false }); warmLight(x, 2.5, z, 14, 12); box(x, 2.4, z, 0.3, 0.2, 0.3, mat(0xfff0c0, 0.5, 0, { emissive: 0xffc070, emissiveIntensity: 1 }), { solid: false }); });
  // mailbox + parked cars on road
  box(5.5, 0, 31, 0.15, 1, 0.15, M.woodD, { solid: false }); box(5.5, 1, 31, 0.4, 0.3, 0.6, M.metal, { solid: false });
  // ---- truck ----
  const body = mat(0xd8d8d0, 0.45, 0.2), dark = mat(0x222428, 0.5);
  box(13, 0, 17, 5, 0.25, 2.4, dark, { stand: true });                       // bed floor
  box(13, 0.25, 15.95, 5, 2.3, 0.1, body);                  // left wall
  box(13, 0.25, 18.05, 5, 2.3, 0.1, body);                  // right wall
  box(15.45, 0.25, 17, 0.1, 2.3, 2.1, body);                // front wall
  box(13, 2.55, 17, 5, 0.1, 2.4, body);                     // roof
  box(16.5, 0.25, 17, 2, 1.6, 2.4, mat(0x2a5a8a, 0.4, 0.3)); // cab
  box(16.5, 1.85, 17, 1.6, 0.8, 2.3, mat(0x2a5a8a, 0.4, 0.3), { solid: false });
  plane(1.6, 0.7, M.glass, 17.52, 2.0, 17, Math.PI / 2);
  [[11.8, 15.9], [11.8, 18.1], [16.6, 15.9], [16.6, 18.1]].forEach(([x, z]) => { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.35, 16), M.black); w.rotation.x = Math.PI / 2; w.position.set(x, 0.5, z); w.castShadow = true; scene.add(w); });
  const sign = canvasPanel(2.4, 0.5, 512, 100, (g, w, h) => { g.fillStyle = '#111'; g.fillRect(0, 0, w, h); g.fillStyle = '#5cff7a'; g.font = 'bold 56px Arial'; g.textAlign = 'center'; g.fillText('DROP CASH HERE', w / 2, 70); });
  sign.redraw(); sign.mesh.position.set(15.34, 1.8, 17); sign.mesh.rotation.y = -Math.PI / 2; scene.add(sign.mesh);
  const zoneMark = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.04, 1.5), new THREE.MeshBasicMaterial({ color: 0x33ff66, transparent: true, opacity: 0.35 }));
  zoneMark.position.set(12.8, 0.28, 17.05); scene.add(zoneMark);
  warmLight(13, 2.3, 17, 8, 7);
  for (let i = 0; i < 3; i++) { // secured indicators on the truck's back frame
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.12), new THREE.MeshStandardMaterial({ color: 0x551111, emissive: 0x330000, emissiveIntensity: 1 }));
    l.position.set(10.46, 2.35, 16.3 + i * 0.7); scene.add(l); TRUCK.lights.push(l);
  }
}

// ---------------- lobby ----------------
const LOBBY = { cx: 0, cz: -70 };
const lobbyUI = {};
function buildLobby() {
  const cx = LOBBY.cx, cz = LOBBY.cz, W = 32, D = 24, H = 6.5;
  plane(W, D, floorLobby, cx, 0.002, cz, 0, -Math.PI / 2);
  const wm = photo(new THREE.MeshStandardMaterial({ roughness: 0.95 }), 'brick', 10, 3); // warm plum walls like the reference
  box(cx, 0, cz - D / 2, W, H, 0.4, wm); box(cx, 0, cz + D / 2, W, H, 0.4, wm);
  box(cx - W / 2, 0, cz, 0.4, H, D, wm); box(cx + W / 2, 0, cz, 0.4, H, D, wm);
  box(cx, H, cz, W + 0.8, 0.3, D + 0.8, mat(0x4a3224, 0.8));
  // wooden beams + posts
  for (let x = -12; x <= 12; x += 6) box(cx + x, H - 0.45, cz, 0.45, 0.45, D, M.woodD, { solid: false });
  for (let z = -8; z <= 8; z += 8) box(cx, H - 0.9, cz + z, W, 0.4, 0.4, M.woodD, { solid: false });
  [[-12, -8], [12, -8], [-12, 8], [12, 8], [-4, 0], [4, 0]].forEach(([x, z]) => box(cx + x, 0, cz + z, 0.5, H - 0.45, 0.5, M.woodD));
  // lights
  [[-10, -6], [0, -6], [10, -6], [-10, 6], [0, 6], [10, 6]].forEach(([x, z]) => { warmLight(cx + x, 5.2, cz + z, 55, 22); box(cx + x, 5.3, cz + z, 0.8, 0.12, 0.8, mat(0xfff0c0, 0.5, 0, { emissive: 0xffc070, emissiveIntensity: 1 }), { solid: false }); });
  // big countdown sign
  const sign = canvasPanel(10, 3.4, 1024, 340, (g, w, h, txt, sub) => {
    g.fillStyle = '#16100d'; g.fillRect(0, 0, w, h); g.strokeStyle = '#d9a24f'; g.lineWidth = 8; g.strokeRect(6, 6, w - 12, h - 12);
    g.textAlign = 'center'; g.fillStyle = '#e9c98d'; g.font = 'bold 46px Georgia'; g.fillText(txt.title, w / 2, 70);
    g.fillStyle = '#fff'; g.font = 'bold 170px Georgia'; g.fillText(txt.big, w / 2, 230);
    g.fillStyle = '#c9b08a'; g.font = '40px Georgia'; g.fillText(sub, w / 2, 305);
  });
  sign.mesh.position.set(cx, 4.3, cz - D / 2 + 0.25); scene.add(sign.mesh); lobbyUI.sign = sign;
  // weapon wall
  box(cx - 0, 1.0, cz - D / 2 + 0.25, 13, 2.4, 0.1, mat(0x2a2024, 0.9), { solid: false });
  const label = canvasPanel(3, 0.6, 512, 100, (g, w, h) => { g.fillStyle = '#222'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.font = 'italic 64px Georgia'; g.textAlign = 'center'; g.fillText('Weapon Wall', w / 2, 72); });
  label.redraw(); label.mesh.position.set(cx, 3.6, cz - D / 2 + 0.31); scene.add(label.mesh);
  lobbyUI.wallGuns = [];
  Object.keys(WEAPONS).forEach((k, i) => {
    const gx = cx - 5.5 + i * 2.2, gy = 2.1;
    const hold = new THREE.Group(); hold.position.set(gx, gy, cz - D / 2 + 0.45); hold.rotation.y = Math.PI / 2; hold.rotation.z = 0.0;
    const gun = makeGun(k, { sight: 0, supp: false, laser: false }); gun.rotation.y = 0; hold.add(gun); hold.scale.setScalar(1.1);
    // gun side-on: barrel points -z; rotate so it points along +x
    hold.rotation.y = -Math.PI / 2; scene.add(hold);
    const hit = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.2, 0.3), M.hidden); hit.position.set(gx, gy, cz - D / 2 + 0.5);
    hit.userData.use = () => { selectWeapon(k); }; scene.add(hit); interactables.push(hit);
    const nm = canvasPanel(1.8, 0.3, 256, 44, (g, w, h) => { g.fillStyle = '#000a'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffe9b8'; g.font = 'bold 30px Arial'; g.textAlign = 'center'; g.fillText(WEAPONS[k].name + (WEAPONS[k].cat === 'AR' ? '  (AR)' : '  (SMG)'), w / 2, 32); });
    nm.redraw(); nm.mesh.position.set(gx, gy - 0.8, cz - D / 2 + 0.4); scene.add(nm.mesh);
  });
  // preview pedestal (shows YOUR loadout incl. attachments)
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.7, 1, 24), mat(0x2b2b30, 0.4, 0.5)); ped.position.set(cx - 9, 0.5, cz + 2); scene.add(ped);
  const pedLabel = canvasPanel(2, 0.4, 384, 76, (g, w, h) => { g.fillStyle = '#000b'; g.fillRect(0, 0, w, h); g.fillStyle = '#7dffb0'; g.font = 'bold 40px Arial'; g.textAlign = 'center'; g.fillText('YOUR LOADOUT', w / 2, 52); });
  pedLabel.redraw(); pedLabel.mesh.position.set(cx - 9, 2.35, cz + 2); scene.add(pedLabel.mesh);
  lobbyUI.previewHold = new THREE.Group(); lobbyUI.previewHold.position.set(cx - 9, 1.4, cz + 2); scene.add(lobbyUI.previewHold);
  // seating
  const sofaP = (x, z, ry, m) => { const g = new THREE.Group(); const mk = (dx, dy, dz, w, h, d, mm) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mm); b.position.set(dx, dy + h / 2, dz); b.castShadow = true; b.receiveShadow = true; g.add(b); }; mk(0, 0, 0, 2.6, 0.45, 1, m); mk(0, 0, -0.45, 2.6, 1, 0.2, m); mk(-1.4, 0, 0, 0.2, 0.7, 1, m); mk(1.4, 0, 0, 0.2, 0.7, 1, m); g.position.set(x, 0, z); g.rotation.y = ry; scene.add(g); const s = Math.abs(Math.sin(ry)); colliders.push({ minx: x - (s > 0.5 ? 0.6 : 1.4), maxx: x + (s > 0.5 ? 0.6 : 1.4), minz: z - (s > 0.5 ? 1.4 : 0.6), maxz: z + (s > 0.5 ? 1.4 : 0.6), y0: 0, h: 0.5, stand: true }); };
  sofaP(cx - 12, cz - 7, Math.PI / 2, M.fabR); sofaP(cx - 12, cz - 3, Math.PI / 2, M.fabR); sofaP(cx + 7, cz + 9.4, Math.PI, M.fabB); sofaP(cx - 2, cz + 9.4, Math.PI, M.fabG);
  furn(cx - 9.5, cz - 5, false, [[0, 0, 1.6, 1.6, 0.08, M.woodM, 0.42], [0, 0, 0.2, 0.2, 0.42, M.woodD]]);
  plane(8, 5, new THREE.MeshStandardMaterial({ color: 0x6d2b34, roughness: 1 }), cx - 6, 0.012, cz - 5, 0, -Math.PI / 2);
  plane(6, 4, new THREE.MeshStandardMaterial({ color: 0x2f4a5f, roughness: 1 }), cx + 3, 0.012, cz + 5, 0, -Math.PI / 2);
  // props
  [[5, -9], [7.5, -9], [-14, 8], [14, 9], [-14, -10]].forEach(([x, z], i) => furn(cx + x, cz + z, false, [[0, 0, 1, 1, 0.9, mat(0x9b7a48, 0.9)], [0, 0, 0.8, 0.8, 0.6, mat(0xa9884f, 0.9), 0.9]]));
  [[13.5, -10], [-14.5, 10], [14.5, 11.2]].forEach(([x, z]) => furn(cx + x, cz + z, false, [[0, 0, 0.6, 0.6, 0.6, mat(0x6d4a2d, 0.8)], [0, 0, 0.8, 0.8, 1, M.green, 0.6]]));
  [[-8, -4], [9, 3]].forEach(([x, z]) => furn(cx + x, cz + z, false, [[0, 0, 0.55, 0.55, 0.9, mat(0x3a5a3a, 0.6, 0.4)]]));
  const posters = [[-15.7, -2, Math.PI / 2], [-15.7, 5, Math.PI / 2], [15.7, 6, -Math.PI / 2]];
  posters.forEach(([x, z, ry], i) => picture(cx + x, 3.1, cz + z, ry, 2.2, 1.4, 20 + i));
  // logo banners
  [[-10, -8], [10, -8]].forEach(([x, y], i) => {
    const b = canvasPanel(2.6, 4, 260, 400, (g, w, h) => { g.fillStyle = i ? '#7a3f10' : '#4d4f55'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.font = 'bold 54px Arial'; g.textAlign = 'center'; g.fillText(i ? 'GOLAS' : 'MOONKS', w / 2, 210); g.font = '120px Arial'; g.fillText('🐒', w / 2, 120); });
    b.redraw(); b.mesh.position.set(cx + x, 3.4, cz - D / 2 + 0.28); scene.add(b.mesh);
  });
  // second info sign (east wall): how to play
  const info = canvasPanel(5, 3, 800, 480, (g, w, h) => {
    g.fillStyle = '#1b1410'; g.fillRect(0, 0, w, h); g.strokeStyle = '#d9a24f'; g.lineWidth = 6; g.strokeRect(5, 5, w - 10, h - 10);
    g.fillStyle = '#ffe2a5'; g.font = 'bold 44px Georgia'; g.textAlign = 'left'; g.fillText('HOW TO PLAY', 30, 70);
    g.fillStyle = '#fff'; g.font = '30px Arial';
    ['MOONKS: sneak in, grab 3 cash bags,', 'carry them to the truck.', 'GOLAS: defend the house for 2:30.', 'Helmet = 2 hits, vest = 3 hits.', 'Arm 15 dmg • Body 32 dmg • Head 60.', 'Dead players become ghosts.', 'Use the COMPUTER to pick your gun!'].forEach((t, i) => g.fillText(t, 30, 130 + i * 48));
  });
  info.redraw(); info.mesh.position.set(cx + 15.75, 3.0, cz - 5); info.mesh.rotation.y = -Math.PI / 2; scene.add(info.mesh);
  buildComputer(cx, cz);
}
// ---------------- weapons ----------------
// parts: [x,y,z,w,h,d,colorKey,rotX]  barrel points toward -z, origin = pistol grip
const WEAPONS = {
  ak47: { name: 'AK-47', cat: 'AR', rpm: 600, mag: 30, recoil: 1.0, spread: 0.013, reload: 2.3, snd: { dur: 0.22, lp: 2600, rate: 0.8, f: 120 }, muz: [0.035, -0.95], rail: 0.085, lm: [-0.01, -0.5],
    parts: [[0, .03, -.22, .045, .07, .36, 'G'], [0, .075, -.2, .04, .02, .34, 'G'], [0, .02, -.52, .055, .06, .26, 'W'], [0, .058, -.52, .05, .02, .26, 'W'], [0, .035, -.8, .02, .02, .3, 'S'], [0, .066, -.7, .015, .015, .3, 'S'], [0, .06, -.93, .01, .04, .01, 'S'],
      [0, -.1, -.27, .035, .14, .07, 'G', .25], [0, -.2, -.33, .035, .1, .07, 'G', .55], [0, -.08, .02, .035, .12, .05, 'W', -.3], [0, 0, .28, .04, .09, .3, 'W'], [0, .03, .08, .045, .08, .1, 'G']] },
  m4a1: { name: 'M4A1', cat: 'AR', rpm: 760, mag: 30, recoil: 0.6, spread: 0.009, reload: 1.9, snd: { dur: 0.16, lp: 3400, rate: 1.0, f: 150 }, muz: [0.035, -0.95], rail: 0.095, lm: [0.0, -0.5],
    parts: [[0, .03, -.18, .045, .09, .3, 'B'], [0, .085, -.2, .03, .015, .3, 'B'], [0, .03, -.5, .05, .06, .3, 'G'], [0, .035, -.78, .018, .018, .25, 'S'], [0, .035, -.92, .025, .025, .05, 'B'],
      [0, -.1, -.2, .032, .15, .06, 'B'], [0, -.08, .01, .035, .12, .05, 'B', -.3], [0, .03, .2, .035, .05, .25, 'B'], [0, 0, .36, .04, .1, .1, 'B'], [0, .1, -.05, .02, .03, .06, 'B']] },
  scar: { name: 'SCAR-H', cat: 'AR', rpm: 520, mag: 20, recoil: 1.3, spread: 0.007, reload: 2.5, snd: { dur: 0.26, lp: 2200, rate: 0.65, f: 95 }, muz: [0.035, -0.9], rail: 0.11, lm: [-0.01, -0.55],
    parts: [[0, .03, -.2, .055, .1, .45, 'T'], [0, .095, -.22, .03, .015, .45, 'B'], [0, .03, -.55, .06, .075, .25, 'T'], [0, .035, -.78, .02, .02, .2, 'S'],
      [0, -.11, -.22, .04, .16, .07, 'B', .05], [0, -.08, .04, .04, .12, .05, 'B', -.3], [0, .02, .3, .05, .11, .3, 'T'], [0, .075, .25, .04, .03, .18, 'T'], [0, .0, -.4, .065, .05, .08, 'B']] },
  uzi: { name: 'Uzi', cat: 'SMG', rpm: 900, mag: 32, recoil: 0.5, spread: 0.021, reload: 1.6, snd: { dur: 0.12, lp: 3800, rate: 1.3, f: 190 }, muz: [0.02, -0.43], rail: 0.075, lm: [-0.02, -0.3],
    parts: [[0, .02, -.12, .05, .08, .3, 'B'], [0, .065, -.12, .04, .015, .28, 'G'], [0, .02, -.35, .025, .025, .14, 'S'], [0, -.12, 0, .035, .22, .05, 'B'], [-.012, .03, .2, .01, .01, .25, 'S'], [.012, .03, .2, .01, .01, .25, 'S'], [0, -.05, -.28, .03, .08, .04, 'B']] },
  mp5: { name: 'MP5', cat: 'SMG', rpm: 800, mag: 30, recoil: 0.4, spread: 0.014, reload: 1.8, snd: { dur: 0.14, lp: 3000, rate: 1.1, f: 170 }, muz: [0.03, -0.7], rail: 0.09, lm: [-0.005, -0.46],
    parts: [[0, .03, -.17, .05, .09, .32, 'B'], [0, .025, -.46, .06, .07, .26, 'B'], [0, .03, -.65, .018, .018, .1, 'S'], [0, -.1, -.2, .03, .14, .06, 'B', .2], [0, -.19, -.23, .03, .08, .06, 'B', .4],
      [0, -.08, .02, .035, .12, .05, 'B', -.3], [0, .02, .28, .04, .07, .3, 'B'], [0, .08, -.17, .03, .015, .3, 'B']] },
  vector: { name: 'Vector', cat: 'SMG', rpm: 1100, mag: 25, recoil: 0.35, spread: 0.018, reload: 1.5, snd: { dur: 0.1, lp: 4200, rate: 1.5, f: 210 }, muz: [-0.01, -0.55], rail: 0.085, lm: [-0.06, -0.4],
    parts: [[0, 0, -.15, .06, .13, .32, 'T'], [0, .075, -.15, .03, .015, .3, 'B'], [0, -.01, -.42, .05, .08, .22, 'T'], [0, -.1, -.08, .035, .18, .06, 'T', .5], [0, -.09, .04, .04, .1, .05, 'B', -.3], [0, 0, .22, .035, .09, .25, 'B']] },
};
const GC = { B: 0x1b1b1d, G: 0x30343a, W: 0x6b3f1d, T: 0xb59a6a, S: 0x8d9296 };
const geoCache = {};
function bgeo(w, h, d) { const k = w + ',' + h + ',' + d; return geoCache[k] || (geoCache[k] = new THREE.BoxGeometry(w, h, d)); }
const SIGHT_NAMES = ['Iron sights', 'Holographic', 'Red dot'];

function makeGun(key, opt = {}) {
  const def = WEAPONS[key], g = new THREE.Group();
  for (const [x, y, z, w, h, d, c, rx] of def.parts) {
    const m = new THREE.Mesh(bgeo(w, h, d), mat(GC[c], c === 'S' ? 0.3 : 0.55, c === 'S' || c === 'G' ? 0.7 : 0.2));
    m.position.set(x, y, z); if (rx) m.rotation.x = rx; m.castShadow = true; g.add(m);
  }
  const ry = def.rail;
  const sy = ry + 0.045;
  const part = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); g.add(o); return o; };
  const lens = c => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide });
  const red = new THREE.MeshBasicMaterial({ color: 0xff2020, side: THREE.DoubleSide, toneMapped: false });
  if (opt.sight === 1) {
    part(bgeo(.046, .016, .08), M.black, 0, ry + .012, -.1);
    [-.025, .025].forEach(x => part(bgeo(.005, .05, .012), M.black, x, sy, -.13));
    part(bgeo(.055, .006, .02), M.black, 0, sy + .027, -.13);
    part(new THREE.PlaneGeometry(.045, .046), lens(0x88ccff), 0, sy, -.13);
    part(new THREE.RingGeometry(.0055, .0068, 24), red, 0, sy, -.131); part(new THREE.CircleGeometry(.0012, 8), red, 0, sy, -.131);
  } else if (opt.sight === 2) {
    part(bgeo(.025, .025, .045), M.black, 0, ry + .012, -.1);
    part(new THREE.CylinderGeometry(.023, .023, .065, 24, 1, true), mat(0x151517, .4, .6, { side: THREE.DoubleSide }), 0, sy, -.1).rotation.x = Math.PI / 2;
    part(new THREE.CircleGeometry(.021, 24), lens(0xffaa66), 0, sy, -.13); part(new THREE.CircleGeometry(.0016, 10), red, 0, sy, -.129);
  } else {
    [-.011, .011].forEach(x => part(bgeo(.008, .05, .01), M.black, x, sy - .022, 0));
    part(bgeo(.004, .06, .006), M.black, 0, sy - .03, def.muz[1] + .08);
  }
  const muz = V3(0, def.muz[0], def.muz[1]);
  if (opt.supp) {
    const sp = new THREE.Mesh(new THREE.CylinderGeometry(.024, .024, .2, 14), M.black); sp.rotation.x = Math.PI / 2; sp.position.set(0, muz.y, muz.z - .08); sp.castShadow = true; g.add(sp);
    muz.z -= .19;
  }
  const flash = new THREE.Group();
  const fm = new THREE.MeshBasicMaterial({ color: 0xffc860, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const f1 = new THREE.Mesh(new THREE.PlaneGeometry(opt.supp ? .06 : .16, opt.supp ? .06 : .16), fm), f2 = f1.clone(); f2.rotation.z = Math.PI / 4;
  flash.add(f1, f2); flash.position.copy(muz); flash.position.z -= 0.04; flash.visible = false; g.add(flash);
  g.userData = { key, muzzle: muz, flash, rail: ry, flashT: 0, opt };
  if (opt.laser) {
    const em = V3(0, def.lm[0], def.lm[1]);
    const lb = new THREE.Mesh(bgeo(.03, .03, .06), M.black); lb.position.copy(em); g.add(lb);
    const beamGeo = new THREE.BufferGeometry().setFromPoints([V3(0, 0, 0), V3(0, 0, -1)]);
    const beam = new THREE.Line(beamGeo, new THREE.LineBasicMaterial({ color: 0xff2a2a })); beam.position.copy(em); beam.position.z -= .03; beam.frustumCulled = false; g.add(beam);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(.035, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3030 })); dot.visible = false; scene.add(dot);
    Object.assign(g.userData, { beam, dot, emitter: em });
  }
  return g;
}
function disposeGun(g) { if (g && g.userData.dot) scene.remove(g.userData.dot); if (g && g.parent) g.parent.remove(g); }
const RC = new THREE.Raycaster();
const _q = new THREE.Quaternion(), _o = V3(), _d = V3();
function updateLaser(g, show) {
  const u = g.userData; if (!u.beam) return;
  if (!show) { u.beam.visible = false; u.dot.visible = false; return; }
  g.updateWorldMatrix(true, false);
  _o.copy(u.emitter); g.localToWorld(_o); g.getWorldQuaternion(_q); _d.set(0, 0, -1).applyQuaternion(_q);
  RC.set(_o, _d); RC.far = 40; const h = RC.intersectObjects(occluders, false)[0]; const dist = h ? h.distance : 40;
  u.beam.visible = true; u.beam.scale.z = Math.max(0.05, dist - 0.03);
  u.dot.visible = !!h; if (h) u.dot.position.copy(h.point);
}

// ---------------- lobby computer ----------------
const compUI = { regions: [] };
function buildComputer(cx, cz) {
  const x = cx + 14.3, z = cz - 1;
  box(x + 0.3, 0, z, 1.4, 0.78, 3.4, M.woodM);               // desk
  box(x + 0.25, 0.78, z, 1.5, 0.05, 3.5, M.woodD, { solid: false });
  box(x + 0.9, 0.83, z, 0.1, 0.5, 1.2, M.black, { solid: false });
  const kb = box(x - 0.1, 0.83, z, 0.3, 0.03, 0.9, M.black, { solid: false });
  box(x + 0.35, 1.05, z + 1.9, 0.9, 0.9, 0.5, mat(0x303338, 0.5), { solid: false }); // tower
  const screen = canvasPanel(2.2, 1.375, 1024, 640, drawComputer);
  screen.mesh.position.set(x + 0.8, 1.55, z); screen.mesh.rotation.y = -Math.PI / 2; scene.add(screen.mesh);
  box(x + 0.88, 1.55, z, 0.08, 1.5, 2.4, M.black, { solid: false });
  screen.mesh.userData.use = hit => computerClick(hit);
  interactables.push(screen.mesh);
  lobbyUI.computer = screen;
  const lbl = canvasPanel(2.2, 0.35, 512, 80, (g, w, h) => { g.fillStyle = '#000b'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffd98a'; g.font = 'bold 42px Arial'; g.textAlign = 'center'; g.fillText('▼ LOADOUT COMPUTER ▼', w / 2, 55); });
  lbl.redraw(); lbl.mesh.position.set(x + 0.8, 2.55, z); lbl.mesh.rotation.y = -Math.PI / 2; scene.add(lbl.mesh);
  refreshComputer();
}
function drawComputer(g, w, h) {
  compUI.regions = [];
  g.fillStyle = '#0d1520'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#1b3350'; g.fillRect(0, 0, w, 78);
  g.fillStyle = '#fff'; g.font = 'bold 38px Arial'; g.textAlign = 'left'; g.fillText('LOADOUT TERMINAL', 24, 52);
  g.font = '26px Arial'; g.fillStyle = '#9cc7ef'; g.textAlign = 'right';
  g.fillText(`${state === 'ACTIVE' ? 'LOCKED (round in progress)' : 'Players online ' + net.hc + '/14'}  •  ${qualityName()}`, w - 20, 50);
  const btn = (x, y, bw, bh, label, active, fn, sub) => {
    g.fillStyle = active ? '#2a7a4a' : '#22334a'; g.fillRect(x, y, bw, bh);
    g.strokeStyle = active ? '#7dffb0' : '#4b6a8f'; g.lineWidth = 3; g.strokeRect(x, y, bw, bh);
    g.fillStyle = '#fff'; g.font = 'bold 30px Arial'; g.textAlign = 'left'; g.fillText(label, x + 14, y + (sub ? 32 : bh / 2 + 10));
    if (sub) { g.font = '22px Arial'; g.fillStyle = '#c8d8ee'; g.fillText(sub, x + 14, y + bh - 12); }
    compUI.regions.push({ x, y, w: bw, h: bh, fn });
  };
  g.fillStyle = '#ffd98a'; g.font = 'bold 26px Arial'; g.textAlign = 'left'; g.fillText('ASSAULT RIFLES', 30, 112);
  const keys = Object.keys(WEAPONS);
  keys.slice(0, 3).forEach((k, i) => { const wd = WEAPONS[k]; btn(30, 122 + i * 66, 470, 58, wd.name, loadout.weapon === k, () => selectWeapon(k), `${wd.rpm} RPM • ${wd.mag} rnd • recoil ${wd.recoil}`); });
  g.fillStyle = '#ffd98a'; g.font = 'bold 26px Arial'; g.textAlign = 'left'; g.fillText('SMGs', 30, 342);
  keys.slice(3).forEach((k, i) => { const wd = WEAPONS[k]; btn(30, 352 + i * 66, 470, 58, wd.name, loadout.weapon === k, () => selectWeapon(k), `${wd.rpm} RPM • ${wd.mag} rnd • recoil ${wd.recoil}`); });
  btn(530, 100, 470, 64, 'Sight: ' + SIGHT_NAMES[loadout.sight], loadout.sight > 0, () => { setLoadout({ sight: (loadout.sight + 1) % 3 }); });
  btn(530, 174, 470, 64, 'Suppressor: ' + (loadout.supp ? 'ON' : 'OFF'), loadout.supp, () => setLoadout({ supp: !loadout.supp }));
  btn(530, 248, 470, 64, 'Laser: ' + (loadout.laser ? 'ON' : 'OFF'), loadout.laser, () => setLoadout({ laser: !loadout.laser }));
  btn(530, 322, 470, 64, 'Graphics: ' + qualityName(), false, () => { setQuality((settings.quality + 1) % 4); refreshComputer(); });
  btn(530, 396, 470, 64, 'Volume: ' + Math.round(settings.volume * 100) + '%', settings.volume > 0, () => { const v = [1, 0.6, 0.3, 0][([1, 0.6, 0.3, 0].indexOf(settings.volume) + 1) % 4] ?? 1; setVolume(v); refreshComputer(); });
  btn(530, 470, 470, 64, 'Comfort: stick move ' + (opts.stick ? 'ON' : 'OFF'), opts.stick, () => { opts.stick = !opts.stick; refreshComputer(); });
  g.fillStyle = '#9cc7ef'; g.font = '24px Arial'; g.textAlign = 'left';
  g.fillText(`Rounds ${stats.rounds}   Moonk wins ${stats.mw}   Gola wins ${stats.gw}   Eliminations ${stats.kills}`, 30, 590);
  g.fillText('Suppressor: quieter, never silent. Loadout is saved.', 30, 620);
}
function qualityName() { return QUAL[settings.quality].name; }
function refreshComputer() { if (lobbyUI.computer) lobbyUI.computer.redraw(); }
function computerClick(hit) {
  if (!hit || !hit.uv) return;
  const px = hit.uv.x * 1024, py = (1 - hit.uv.y) * 640;
  for (const r of compUI.regions) if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) { sfx.click(); r.fn(); return; }
}
function selectWeapon(k) { setLoadout({ weapon: k }); }
function setLoadout(p) {
  if (state === 'ACTIVE') { toast('Loadout is locked during a round'); return; }
  Object.assign(loadout, p); persist(); sfx.click(); rebuildPreview(); refreshComputer(); if (player) equipPlayerGun(); if (net.role === 'client') netSend({ t: 'loadout', l: loadout });
}
function rebuildPreview() {
  if (!lobbyUI.previewHold) return;
  if (lobbyUI.preview) disposeGun(lobbyUI.preview);
  const gun = makeGun(loadout.weapon, loadout); gun.scale.setScalar(1.5); lobbyUI.preview = gun; lobbyUI.previewHold.add(gun);
}

// ---------------- characters ----------------
const FUR = { 0: 0x9a9ea5, 1: 0x4d3826 }, SKIN = { 0: 0xdfb591, 1: 0xc99c7a }, CHEST = { 0: 0xd6aa7f, 1: 0x2b2018 }, TEAMC = { 0: 0x3b9be0, 1: 0xe8782a };
const TEAM_NAME = ['MOONKS', 'GOLAS'];
function faceTex(team) {
  return canvasTex(128, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#' + SKIN[team].toString(16).padStart(6, '0'); g.beginPath(); g.ellipse(64, 64, 62, 58, 0, 0, 7); g.fill();
    g.fillStyle = team === 0 ? '#f0cfae' : '#a97d5e'; g.beginPath(); g.ellipse(64, 84, 34, 26, 0, 0, 7); g.fill();
    g.fillStyle = '#fff'; [[40, 50], [88, 50]].forEach(([x, y]) => { g.beginPath(); g.ellipse(x, y, 13, 11, 0, 0, 7); g.fill(); });
    g.fillStyle = '#2a1608'; [[42, 52], [86, 52]].forEach(([x, y]) => { g.beginPath(); g.arc(x, y, 7, 0, 7); g.fill(); });
    g.fillStyle = '#000'; g.beginPath(); g.ellipse(64, 78, 11, 7, 0, 0, 7); g.fill(); g.fillRect(48, 98, 32, 3);
    g.strokeStyle = '#3a2410'; g.lineWidth = 4; g.beginPath(); g.moveTo(26, 36); g.lineTo(54, 40); g.moveTo(102, 36); g.lineTo(74, 40); g.stroke();
  });
}
const faceMats = {};
function getFaceMat(team) { return faceMats[team] || (faceMats[team] = new THREE.MeshStandardMaterial({ map: faceTex(team), roughness: 0.8, transparent: true, alphaTest: 0.3 })); }

function buildBody(ch, team) {
  if (ch.group) { scene.remove(ch.group); if (ch.gun) disposeGun(ch.gun); }
  ch.team = team; ch.hitboxes = [];
  const g = new THREE.Group(); ch.group = g;
  const fur = mat(FUR[team], 0.95), chestM = mat(CHEST[team], 0.95), tc = mat(TEAMC[team], 0.5);
  const add = (geo, m, x, y, z, parent = g) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  const torso = add(new THREE.SphereGeometry(0.3, 16, 12), fur, 0, 1.05, 0); torso.scale.set(1.3, 1.15, 0.85); add(new THREE.CylinderGeometry(0.27, 0.15, 0.45, 16), fur, 0, 0.78, 0);
  const cp = add(new THREE.SphereGeometry(0.22, 12, 10), chestM, 0, 1.08, -0.1); cp.scale.set(1, 1.2, 0.4);
  const head = new THREE.Group(); head.position.set(0, 1.58, -0.02); g.add(head); ch.head = head;
  add(new THREE.SphereGeometry(0.2, 18, 14), fur, 0, 0, 0, head);
  const fgeo = new THREE.SphereGeometry(0.205, 20, 14, Math.PI * 1.1, Math.PI * 0.8, Math.PI * 0.25, Math.PI * 0.55);
  { const ps = fgeo.attributes.position, uv = fgeo.attributes.uv; for (let i = 0; i < ps.count; i++) uv.setXY(i, 0.5 - ps.getX(i) / 0.42, 0.5 + (ps.getY(i) + 0.01) / 0.36); }
  const face = add(fgeo, getFaceMat(team), 0, 0, 0, head);
  [-1, 1].forEach(s => add(new THREE.SphereGeometry(0.075, 10, 8), mat(SKIN[team], 0.8), s * 0.21, 0, 0.0, head));
  // helmet: top cap only, face stays visible
  const helmet = new THREE.Group(); helmet.position.set(0, 0.02, 0.01); helmet.rotation.x = 0.22; head.add(helmet);
  add(new THREE.SphereGeometry(0.235, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.36), mat(0x2d3036, 0.45, 0.3), 0, 0, 0, helmet);
  add(new THREE.BoxGeometry(0.06, 0.02, 0.44), tc, 0, 0.232, 0, helmet);
  ch.helmetMesh = helmet;
  // vest
  const vest = new THREE.Group(); g.add(vest);
  add(bgeo(0.5, 0.5, 0.12), mat(0x2a2d31, 0.6), 0, 1.05, -0.17, vest); add(bgeo(0.5, 0.5, 0.1), mat(0x2a2d31, 0.6), 0, 1.05, 0.17, vest);
  add(bgeo(0.46, 0.07, 0.125), tc, 0, 1.15, -0.175, vest); add(bgeo(0.08, 0.1, 0.3), mat(0x2a2d31, 0.6), -0.19, 1.31, 0, vest); add(bgeo(0.08, 0.1, 0.3), mat(0x2a2d31, 0.6), 0.19, 1.31, 0, vest);
  ch.vestMesh = vest;
  // long arms
  ch.arms = [-1, 1].map(s => {
    const a = new THREE.Group(); a.position.set(s * 0.36, 1.3, 0); g.add(a);
    add(new THREE.CylinderGeometry(0.065, 0.055, 1.0, 10), fur, 0, -0.5, 0, a); add(new THREE.SphereGeometry(0.09, 10, 8), fur, 0, -1.02, 0, a);
    add(new THREE.SphereGeometry(0.08, 10, 8), fur, 0, 0, 0, a);
    return a;
  });
  ch.legs = []; [].map(s => { const l = new THREE.Group(); l.position.set(s * 0.14, 0.62, 0); g.add(l); add(new THREE.CylinderGeometry(0.1, 0.08, 0.55, 8), fur, 0, -0.3, 0, l); add(bgeo(0.14, 0.07, 0.24), fur, 0, -0.6, -0.04, l); return l; });
  const hb = (zone, geo, parent, x, y, z) => { const m = new THREE.Mesh(geo, M.hidden); m.position.set(x, y, z); m.userData = { ch, zone }; parent.add(m); ch.hitboxes.push(m); return m; };
  ch.headBox = hb('head', new THREE.SphereGeometry(0.26, 8, 6), head, 0, 0, 0);
  hb('body', bgeo(0.62, 0.62, 0.42), g, 0, 1.05, 0);
  ch.arms.forEach(a => hb('arm', bgeo(0.2, 1.1, 0.2), a, 0, -0.55, 0));
  ch.legs.forEach(l => hb('leg', bgeo(0.22, 0.7, 0.26), l, 0, -0.3, 0));
  // weapon in hands
  ch.gun = null;
  if (!ch.isPlayer) {
    ch.gun = makeGun(ch.wKey, ch.wOpt); ch.gun.position.set(0.16, 1.14, -0.3); g.add(ch.gun);
  }
  scene.add(g);
  g.visible = !ch.isPlayer && ch.alive;
  return ch;
}

function animateChar(ch, dt, speed, aiming) {
  const g = ch.group; ch.phase = (ch.phase || 0) + speed * dt * 2.2;
  const sw = Math.sin(ch.phase) * Math.min(1, speed / 3);
  
  const target = aiming ? 1.45 : 0;
  ch.arms.forEach((a, i) => {
    const swing = aiming ? 0 : (i ? sw : -sw) * 0.5;
    a.rotation.x += ((target + swing) - a.rotation.x) * Math.min(1, dt * 12);
    a.rotation.z = (i ? -1 : 1) * (aiming ? 0.18 : 0.06) * -1 * (i ? -1 : 1) * 0 + (i ? 0.08 : -0.08);
  });
  if (ch.gun) ch.gun.visible = true;
}
// ---------------- game state ----------------
const opts = { stick: true };
let state = 'LOADING', stateT = 0, roundT = 150, delivered = 0, frozenT = 0, endT = 0, lastRound = null, time = 0;
const chars = []; let player = null; const bags = [];
const GRACE = 6, ROUND_LEN = 150, INTERMISSION = 30, END_LEN = 9;
const MOONK_SPOTS = [[-9, 48], [-6, 50], [-3, 48], [0, 50], [3, 48], [6, 50], [9, 48]];
const GOLA_SPOTS = [[-6, -8], [-6, 8], [-1, -8], [1.5, 5.5], [7, -8], [10, 8.5], [-1, -2]];
const BAG_HOMES = [[-8, -5], [10, -6], [8, 5.8]];
const net = { role: 'solo', slot: 0, ping: 0, hc: 1, conn: null, peer: null, clients: [], started: false };
const netEvents = [];
const r2 = v => Math.round(v * 100) / 100;
const r3 = v => [r2(v.x), r2(v.y), r2(v.z)];
const toastEl = () => $('toast');
let toastT = 0;
function toast(t, dur = 3) { const e = toastEl(); if (e) { e.textContent = t; e.style.opacity = 1; } toastT = dur; vrMsg = t; vrMsgT = dur; }
let vrMsg = '', vrMsgT = 0;
function say(t, dur = 3) { toast(t, dur); if (net.role === 'host') netEvents.push({ k: 'toast', t, d: dur }); }
function sayTo(ch, t, dur = 3) { if (ch.isPlayer) toast(t, dur); else if (ch.remote) netEvents.push({ k: 'toast', t, d: dur, s: ch.slot }); }
function humanCount() { return chars.filter(c => c.active).length; }

function newChar(name, isPlayer) {
  return { name, isPlayer, alive: true, hp: 100, helmet: 2, vest: 3, kills: 0, team: 0, wKey: 'ak47', wOpt: {}, ammo: 30, reloadT: 0, fireCd: 0, bag: null, active: false, pos: V3(), tpos: V3(), yaw: 0, yawT: 0, camY: 1.6, vr: false, hands: null, remote: false, gen: 0, loadout: null, slot: 0, conn: null, attBits: -1, phase: 0, group: null, hitboxes: [], speed: 0, aiming: false, ai: { path: [], thinkT: 0, enemy: null, seenT: 0, burst: 0, rest: 0, anchor: null, wanderT: 0, stuckT: 0, last: V3(), hunter: false, lobbyT: 0, lobbyGoal: null } };
}
function randomKit(ch) {
  const L = ch.isPlayer ? loadout : (ch.remote && ch.loadout ? ch.loadout : null);
  if (L) { ch.wKey = WEAPONS[L.weapon] ? L.weapon : 'ak47'; ch.wOpt = { sight: clamp(L.sight | 0, 0, 2), supp: !!L.supp, laser: !!L.laser }; }
  else { ch.wKey = pick(Object.keys(WEAPONS)); ch.wOpt = { sight: pick([0, 1, 2]), supp: Math.random() < 0.3, laser: Math.random() < 0.35 }; }
  ch.ammo = WEAPONS[ch.wKey].mag; ch.reloadT = 0;
}
function restoreChar(ch, team) {
  ch.gen = (ch.gen || 0) + 1; ch.alive = true; ch.hp = 100; ch.helmet = 2; ch.vest = 3; ch.bag = null; ch.aiming = false; ch.ai.enemy = null; ch.ai.path = [];
  randomKit(ch); if (!ch.active) ch.alive = false; buildBody(ch, team);
}

// ---------------- path graph (bots) ----------------
const NODE_POS = [[0, 22], [0, 14], [0, 11], [0, 7], [0, 2], [-2.5, -3], [3.5, -3], [0.5, -3.2], [-2.5, -8.5], [-2.8, -6], [3.6, -6],
  [-4, -6], [-8, -5], [-8, -3], [-8, -1.5], [-8, 0], [-8, 3], [-4, 5], [-8, 6], [-5.5, 7.5], [-1.5, 5],
  [5, -2], [8, -2.5], [9, -7.5], [6.5, -6], [11, -6], [8, 1], [8, 3.5], [6.8, 5.5], [5, 7], [8, 5.8], [10, 3.5],
  [12, 3], [15, 3], [15, 10], [9.5, 13], [8, 17], [12.5, 17], [-6, 17], [6, 20], [-7, 14], [4.5, 9]];
const NODES = NODE_POS.map(([x, z]) => V3(x, 0, z));
const ADJ = NODES.map(() => []);
function pathClear(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1, nx = -dz / l * 0.3, nz = dx / l * 0.3;
  for (const o of [[0, 0], [nx, nz], [-nx, -nz]]) if (!losClear({ x: a.x + o[0], z: a.z + o[1] }, { x: b.x + o[0], z: b.z + o[1] }, 0.31)) return false;
  return true;
}
function buildGraph() {
  for (let i = 0; i < NODES.length; i++) for (let j = i + 1; j < NODES.length; j++) {
    const d = NODES[i].distanceTo(NODES[j]);
    if (d < 20 && pathClear(NODES[i], NODES[j])) { ADJ[i].push([j, d]); ADJ[j].push([i, d]); }
  }
}
function visibleNodes(p) { const r = []; for (let i = 0; i < NODES.length; i++) if (pathClear(p, NODES[i])) r.push(i); if (!r.length) { let bi = 0, bd = 1e9; NODES.forEach((n, i) => { const d = n.distanceTo(p); if (d < bd) { bd = d; bi = i; } }); r.push(bi); } return r; }
function findPath(from, to) {
  if (pathClear(from, to)) return [to.clone()];
  const dist = new Array(NODES.length).fill(1e9), next = new Array(NODES.length).fill(-1), done = new Array(NODES.length).fill(false);
  for (const j of visibleNodes(to)) dist[j] = NODES[j].distanceTo(to);   // multi-source from the target side
  for (let k = 0; k < NODES.length; k++) {
    let u = -1; for (let i = 0; i < NODES.length; i++) if (!done[i] && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0 || dist[u] >= 1e9) break; done[u] = true;
    for (const [v, w] of ADJ[u]) if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; next[v] = u; }
  }
  let s = -1, best = 1e9;
  for (const i of visibleNodes(from)) { const c = NODES[i].distanceTo(from) + dist[i]; if (c < best) { best = c; s = i; } }
  if (s < 0 || best >= 1e9) return [to.clone()];
  const path = []; for (let c = s; c >= 0; c = next[c]) path.push(NODES[c].clone());
  path.push(to.clone()); return path;
}

// ---------------- effects ----------------
const sparks = [], tracers = [], debris = [];
function burst(p, color, n) {
  for (let i = 0; i < n; i++) {
    let s = sparks.find(q => q.life <= 0);
    if (!s) { if (sparks.length > 90) return; const m = new THREE.Mesh(bgeo(0.035, 0.035, 0.035), new THREE.MeshBasicMaterial({ color })); scene.add(m); s = { m, vel: V3(), life: 0 }; sparks.push(s); }
    s.m.material.color.setHex(color); s.m.position.copy(p); s.vel.set(rand(-2, 2), rand(0.5, 3), rand(-2, 2)); s.life = rand(0.25, 0.5); s.m.visible = true;
  }
}
function tracer(a, b) {
  let t = tracers.find(q => q.life <= 0);
  if (!t) { if (tracers.length > 40) return; const geo = new THREE.BufferGeometry().setFromPoints([V3(), V3(0, 0, -1)]); const l = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffe9a0, transparent: true, opacity: 0.8 })); l.frustumCulled = false; scene.add(l); t = { l, life: 0 }; tracers.push(t); }
  const p = t.l.geometry.attributes.position; p.setXYZ(0, a.x, a.y, a.z); p.setXYZ(1, b.x, b.y, b.z); p.needsUpdate = true; t.life = 0.05; t.l.visible = true;
}
function updateFx(dt) {
  for (const s of sparks) if (s.life > 0) { s.life -= dt; s.vel.y -= 9 * dt; s.m.position.addScaledVector(s.vel, dt); if (s.life <= 0) s.m.visible = false; }
  for (const t of tracers) if (t.life > 0) { t.life -= dt; if (t.life <= 0) t.l.visible = false; }
  for (let i = debris.length - 1; i >= 0; i--) {
    const d = debris[i]; d.life -= dt;
    if (d.m.position.y > 0.06) { d.vel.y -= 9.8 * dt; d.m.position.addScaledVector(d.vel, dt); d.m.rotation.x += d.spin.x * dt; d.m.rotation.z += d.spin.z * dt; }
    if (d.life <= 0) { scene.remove(d.m); debris.splice(i, 1); }
  }
}
function breakPiece(ch, what) {
  const m = what === 'helmet' ? ch.helmetMesh : ch.vestMesh; if (!m) return;
  m.getWorldPosition(_o); scene.attach(m); m.visible = true;
  if (what === 'helmet') ch.helmetMesh = null; else ch.vestMesh = null;
  debris.push({ m, vel: V3(rand(-1.5, 1.5), rand(2.5, 4), rand(-1.5, 1.5)), spin: V3(rand(-6, 6), 0, rand(-6, 6)), life: 2.2 });
  burst(_o, 0xcccccc, 10); sfx.armor(ch.pos);
  sayTo(ch, what === 'helmet' ? 'Your helmet broke!' : 'Your vest broke!', 2);
}

// ---------------- cash bags ----------------
function makeBags() {
  BAG_HOMES.forEach(([x, z], i) => {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 10), mat(0x2f6b3a, 0.8)); body.scale.set(1, 1.05, 0.85); body.position.y = 0.25; body.castShadow = true; g.add(body);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.12, 0.14, 10), mat(0x2f6b3a, 0.8)); neck.position.y = 0.52; g.add(neck);
    const tie = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.015, 6, 12), mat(0xd9b24a, 0.5)); tie.rotation.x = Math.PI / 2; tie.position.y = 0.5; g.add(tie);
    const lab = canvasPanel(0.3, 0.3, 128, 128, (c, w, h) => { c.clearRect(0, 0, w, h); c.fillStyle = '#e6f5d0'; c.font = 'bold 100px Arial'; c.textAlign = 'center'; c.fillText('$', w / 2, 100); });
    lab.redraw(); lab.mesh.position.set(0, 0.27, -0.21); lab.mesh.rotation.y = Math.PI; g.add(lab.mesh);
    const glow = new THREE.PointLight(0x66ff88, 1.5, 4, 2); glow.position.y = 0.4; g.add(glow);
    g.position.set(x, 0, z); scene.add(g);
    bags.push({ mesh: g, home: V3(x, 0, z), holder: null, delivered: false, cool: 0, id: i, vy: 0 });
  });
}
function resetBags() {
  bags.forEach(b => { b.holder = null; b.delivered = false; b.cool = 0; b.mesh.visible = true; b.mesh.position.copy(b.home); b.vy = 0; });
  TRUCK.lights.forEach(l => { l.material.color.setHex(0x551111); l.material.emissive.setHex(0x330000); });
  delivered = 0;
}
function dropBag(ch, toss = false) {
  if (!ch.bag) return; const b = ch.bag; b.holder = null; b.cool = time + 1.5; ch.bag = null;
  if (toss) { const f = ch.isPlayer ? camFwd : V3(-Math.sin(ch.group.rotation.y), 0, -Math.cos(ch.group.rotation.y)); b.mesh.position.x = ch.pos.x + f.x * 0.7; b.mesh.position.z = ch.pos.z + f.z * 0.7; }
  b.vy = 0;
  if (ch.isPlayer) toast('Dropped cash bag', 1.5);
}
function updateBags(dt) {
  for (const b of bags) {
    if (b.delivered) continue;
    if (b.holder) {
      const h = b.holder;
      if (!h.alive) { dropBag(h); continue; }
      if (h.isPlayer) {
        if (renderer.xr.isPresenting && hands.L) hands.L.ctrl.getWorldPosition(b.mesh.position);
        else { b.mesh.position.set(-0.32, -0.55, -0.55); camera.localToWorld(b.mesh.position); }
        b.mesh.position.y -= 0.2;
      } else { b.mesh.position.set(-0.3, 0.8, -0.3); h.group.localToWorld(b.mesh.position); }
    } else {
      const gy = groundAt(b.mesh.position.x, b.mesh.position.z, 0.4);
      b.vy -= 12 * dt; b.mesh.position.y += b.vy * dt; if (b.mesh.position.y < gy) { b.mesh.position.y = gy; b.vy = 0; }
    }
    // delivery (server logic: only checked here, once per bag, only while ACTIVE)
    const p = b.mesh.position, z = TRUCK.zone;
    if (state === 'ACTIVE' && p.x > z.minx && p.x < z.maxx && p.z > z.minz && p.z < z.maxz && p.y < 2.4) deliverBag(b);
  }
  if (state === 'ACTIVE') for (const c of chars) {
    if (!c.alive || c.team !== 0 || c.bag || frozenT > 0) continue;
    for (const b of bags) {
      if (b.delivered || b.holder || time < b.cool) continue;
      const dx = b.mesh.position.x - c.pos.x, dz = b.mesh.position.z - c.pos.z;
      if (dx * dx + dz * dz < 1.2 && Math.abs(b.mesh.position.y - c.pos.y) < 1.7) {
        b.holder = c; c.bag = b; if (c.isPlayer) sfx.pickup(); sayTo(c, 'You picked up the cash! Get it to the truck!', 3); break;
      }
    }
  }
}
function deliverBag(b) {
  if (b.delivered) return; b.delivered = true;
  if (b.holder) { b.holder.bag = null; b.holder = null; }
  b.mesh.visible = false; delivered++;
  const l = TRUCK.lights[delivered - 1]; if (l) { l.material.color.setHex(0x33ff66); l.material.emissive.setHex(0x22cc44); }
  sfx.deliver(); say(`CASH SECURED: ${delivered}/3`, 3.5);
}

// ---------------- combat ----------------
function castShot(origin, dir, range, shooter) {
  const arr = occluders.slice();
  for (const c of chars) if (c.alive && c !== shooter && c.team !== shooter.team) for (const h of c.hitboxes) arr.push(h);
  RC.set(origin, dir); RC.far = range;
  return RC.intersectObjects(arr, false)[0] || null;
}
const _p = V3(), _s = V3();
function fire(ch, origin, dir, accMul = 1) {
  const w = WEAPONS[ch.wKey];
  const clientShot = net.role === 'client' && ch.isPlayer;
  if (clientShot) netSend({ t: 'fire', o: r3(origin), d: r3(dir), a: r2(accMul) });
  _s.set(rand(-1, 1), rand(-1, 1), rand(-1, 1)).cross(dir).normalize();
  const d = dir.clone().addScaledVector(_s, rand(0, 1) * w.spread * accMul).normalize();
  const hit = castShot(origin, d, 120, ch);
  const gun = ch.gun; let mz = origin.clone();
  if (gun) { gun.updateWorldMatrix(true, false); mz.copy(gun.userData.muzzle); gun.localToWorld(mz); gun.userData.flashT = 0.05; gun.userData.flash.visible = true; }
  const end = hit ? hit.point : origin.clone().addScaledVector(d, 60);
  tracer(mz, end);
  sfx.shot(ch.wKey, mz, ch.wOpt.supp);
  const u = hit ? hit.object.userData : null;
  if (net.role === 'host') netEvents.push({ k: 'shot', s: ch.slot, w: ch.wKey, m: r3(mz), e: r3(end), su: ch.wOpt.supp ? 1 : 0, hp: u && u.ch ? 0 : 1 });
  if (hit) {
    if (u.ch) { if (clientShot) burst(hit.point, 0xb01818, 4); else damage(u.ch, u.zone, ch, hit.point); }
    else burst(hit.point, 0x9a9a9a, 3);
  }
}
function damage(v, zone, src, point) {
  if (state !== 'ACTIVE' || !v.alive || (src && src.team === v.team)) return;
  let dmg = 0;
  if (zone === 'head') { if (v.helmet > 0) { v.helmet--; sfx.armor(v.pos); burst(point, 0xbbbbbb, 5); if (v.helmet === 0) breakPiece(v, 'helmet'); } else dmg = 60; }
  else if (zone === 'body') { if (v.vest > 0) { v.vest--; sfx.armor(v.pos); burst(point, 0xbbbbbb, 5); if (v.vest === 0) breakPiece(v, 'vest'); } else dmg = 32; }
  else dmg = 15;
  if (src && src.isPlayer) hitMarker(); else if (src && src.remote) netEvents.push({ k: 'hm', s: src.slot });
  if (dmg) {
    v.hp = Math.max(0, v.hp - dmg); burst(point, 0xb01818, 6);
    if (v.isPlayer) hurtFlash(); else sfx.hit();
    if (v.hp <= 0) eliminate(v, src);
  }
}
function eliminate(v, src) {
  v.alive = false; v.group.visible = false; dropBag(v); sfx.elim(v.pos);
  if (v.gun) updateLaser(v.gun, false);
  if (src) { src.kills++; if (src.isPlayer) { stats.kills++; persist(); } }
  say(`${src ? src.name : 'Someone'} eliminated ${v.name}`, 2.5);
  if (v.isPlayer && player.gun) player.gun.visible = false;
  sayTo(v, 'You are a GHOST — you can watch but not interact', 5);
}

// ---------------- bots ----------------
function botGoal(b) {
  const ai = b.ai;
  if (b.team === 0) {
    if (b.bag) return V3(12.5, 0, 17);
    if (!ai.hunter) {
      let best = null, bd = 1e9;
      for (const g of bags) if (!g.delivered && !g.holder) { const d = g.mesh.position.distanceTo(b.pos); if (d < bd) { bd = d; best = g; } }
      if (best) return best.mesh.position.clone();
    }
    const gl = chars.filter(c => c.alive && c.team === 1); if (gl.length) return pick(gl).pos.clone();
    return V3(0, 0, 0);
  }
  // Golas: guard a bag / door, wander near it
  if (!ai.anchor) ai.anchor = pick([...BAG_HOMES.map(([x, z]) => V3(x, 0, z)), V3(0, 0, 8), V3(5, 0, 7), V3(-4, 0, 5), V3(5, 0, -2)]);
  const carrier = chars.find(c => c.alive && c.team === 0 && c.bag && c.pos.distanceTo(b.pos) < 14);
  if (carrier) return carrier.pos.clone();
  ai.wanderT -= 0.3; if (ai.wanderT <= 0 || !ai.goal) { ai.wanderT = rand(6, 12); ai.goal = ai.anchor.clone().add(V3(rand(-3, 3), 0, rand(-3, 3))); }
  return ai.goal;
}
const _e = V3();
function visibleEnemy(b) {
  let best = null, bd = 24;
  const eye = { x: b.pos.x, z: b.pos.z };
  for (const c of chars) {
    if (!c.alive || c.team === b.team) continue;
    const d = c.pos.distanceTo(b.pos); if (d >= bd) continue;
    if (losClear(eye, c.pos, 1.3)) { best = c; bd = d; }
  }
  return best;
}
function updateBot(b, dt) {
  const ai = b.ai; b.fireCd -= dt; b.group.userData = b.group.userData || {};
  if (b.reloadT > 0) { b.reloadT -= dt; if (b.reloadT <= 0) b.ammo = WEAPONS[b.wKey].mag; }
  let moving = false, speedMul = 1;
  const frozen = b.team === 0 && frozenT > 0;
  ai.thinkT -= dt;
  if (ai.thinkT <= 0 && !frozen) {
    ai.thinkT = 0.3 + Math.random() * 0.2;
    const e = visibleEnemy(b);
    if (e && e !== ai.enemy) { ai.seenT = b.team === 0 ? rand(0.6, 1.1) : rand(0.4, 0.8); }
    ai.enemy = e;
    const goal = botGoal(b);
    let engage = false;
    if (e) { const d = e.pos.distanceTo(b.pos); engage = b.team === 1 ? d < 12 : (!b.bag && d < 4 && Math.random() < 0.5); }
    ai.goalPos = engage ? null : goal;
    if (ai.goalPos) ai.path = findPath(b.pos, ai.goalPos);
  }
  if (ai.enemy && !ai.enemy.alive) ai.enemy = null;
  // move
  if (!frozen && ai.goalPos && ai.path.length) {
    const t = ai.path[0]; _e.set(t.x - b.pos.x, 0, t.z - b.pos.z); const d = _e.length();
    if (d < 0.6 && ai.path.length > 1) ai.path.shift();
    else if (d < 0.9 && ai.path.length === 1) { if (b.team === 1) ai.path = []; }
    if (ai.path.length) {
      _e.normalize(); speedMul = b.team === 1 ? 0.85 : (b.bag ? 0.85 : 1);
      const sp = 4.4 * speedMul; b.pos.x += _e.x * sp * dt; b.pos.z += _e.z * sp * dt; moving = true; b.speed = sp;
      if (!ai.enemy) b.group.rotation.y = Math.atan2(-_e.x, -_e.z);
    }
  }
  if (!moving) b.speed = 0;
  resolveCircle(b.pos, 0.35, b.pos.y);
  b.pos.y = groundAt(b.pos.x, b.pos.z, b.pos.y + 0.1);
  // stuck detection
  ai.stuckT += dt;
  if (ai.stuckT > 0.8) { if (moving && b.pos.distanceTo(ai.last) < 0.25) { ai.path = []; ai.thinkT = 0; ai.anchor = null; } ai.last.copy(b.pos); ai.stuckT = 0; }
  // shoot
  b.aiming = false;
  if (ai.enemy && state === 'ACTIVE') {
    const e = ai.enemy; const tgt = e.isPlayer ? V3(camPos.x, camPos.y - 0.2, camPos.z) : V3(e.pos.x, e.pos.y + (Math.random() < 0.18 ? 1.55 : 1.05), e.pos.z);
    const origin = V3(b.pos.x, b.pos.y + 1.45, b.pos.z); const dir = tgt.clone().sub(origin); const dist = dir.length(); dir.normalize();
    b.group.rotation.y = Math.atan2(-dir.x, -dir.z); b.aiming = true;
    ai.seenT -= dt;
    if (ai.seenT <= 0 && !frozen && frozenT <= 0) {
      if (b.reloadT <= 0 && b.ammo <= 0) { b.reloadT = WEAPONS[b.wKey].reload; sfx.reload(b.pos); }
      else if (b.reloadT <= 0 && b.fireCd <= 0) {
        if (ai.rest > 0) ai.rest -= dt;
        else {
          if (ai.burst <= 0) { ai.burst = 2 + Math.floor(Math.random() * 4); }
          fire(b, origin, dir, (2.5 + dist * 0.35 + (moving ? 1.2 : 0)) * (b.team === 1 ? 0.8 : 1.15)); b.ammo--; ai.burst--; b.fireCd = 60 / WEAPONS[b.wKey].rpm;
          if (ai.burst <= 0) ai.rest = rand(0.5, 1.2);
        }
      }
    }
  }
  if (b.gun) { b.gun.userData.flashT -= dt; if (b.gun.userData.flashT <= 0) b.gun.userData.flash.visible = false; }
}
function updateLobbyBot(b, dt) {
  const ai = b.ai; ai.lobbyT -= dt;
  if (ai.lobbyT <= 0 || !ai.lobbyGoal) { ai.lobbyT = rand(3, 8); ai.lobbyGoal = V3(LOBBY.cx + rand(-13, 13), 0, LOBBY.cz + rand(-8, 9)); if (Math.random() < 0.4) ai.lobbyGoal = null; }
  let moving = false;
  if (ai.lobbyGoal) { _e.set(ai.lobbyGoal.x - b.pos.x, 0, ai.lobbyGoal.z - b.pos.z); const d = _e.length(); if (d > 0.5) { _e.normalize(); b.pos.x += _e.x * 1.8 * dt; b.pos.z += _e.z * 1.8 * dt; b.group.rotation.y = Math.atan2(-_e.x, -_e.z); moving = true; } }
  b.speed = moving ? 1.8 : 0; b.aiming = false;
  resolveCircle(b.pos, 0.35, b.pos.y); b.pos.y = groundAt(b.pos.x, b.pos.z, b.pos.y + 0.1);
}

// ---------------- round flow ----------------
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function setState(s) { state = s; }
function tpChar(c, x, z, yaw) {
  if (c.isPlayer) teleportPlayer(x, z, yaw);
  else { c.pos.set(x, 0, z); c.yaw = yaw; if (c.remote) netEvents.push({ k: 'tp', s: c.slot, x: r2(x), z: r2(z), yaw: r2(yaw) }); }
}
function teleportPlayer(x, z, yaw) {
  rig.rotation.y = yaw; rig.updateMatrix();
  const off = V3(camera.position.x, 0, camera.position.z).applyAxisAngle(V3(0, 1, 0), yaw);
  rig.position.set(x - off.x, 0, z - off.z); pv.set(0, 0, 0); for (const k of ['L', 'R']) if (hands[k]) hands[k].first = true;
  camera.rotation.x = 0;
}
function startIntermission() {
  setState('INTERMISSION'); stateT = INTERMISSION; roundT = ROUND_LEN; frozenT = 0;
  resetBags(); bags.forEach(b => b.mesh.visible = false);
  for (const c of chars) {
    restoreChar(c, c.isPlayer ? player.team : (c.team ?? 0));
    if (!c.isPlayer) { tpChar(c, LOBBY.cx + rand(-12, 12), LOBBY.cz + rand(-6, 8), 0); resolveCircle(c.pos, 0.4, 0); if (c.remote) tpChar(c, c.pos.x, c.pos.z, 0); }
  }
  teleportPlayer(LOBBY.cx - 1, LOBBY.cz + 4, 0);
  equipPlayerGun(); rebuildPreview(); refreshComputer();
  $('banner').style.display = 'none';
}
function startRound() {
  setState('TEAM ASSIGNMENT');
  const order = shuffle(chars.filter(c => c.active)); const half = order.length % 2 && Math.random() < 0.5 ? Math.ceil(order.length / 2) : Math.floor(order.length / 2);
  const ms = MOONK_SPOTS.slice(), gs = GOLA_SPOTS.slice();
  order.forEach((c, i) => {
    const team = i < half ? 0 : 1; restoreChar(c, team);
    const spot = (team === 0 ? ms : gs).shift();
    c.pos.set(spot[0] + rand(-0.4, 0.4), 0, spot[1] + rand(-0.4, 0.4)); resolveCircle(c.pos, 0.4, 0);
    c.group.rotation.y = team === 0 ? 0 : Math.PI * rand(-0.3, 0.3) + Math.PI * 0.0;
    if (c.isPlayer || c.remote) tpChar(c, c.pos.x, c.pos.z, team === 0 ? 0 : Math.PI);
  });
  setState('MATCH START');
  resetBags(); delivered = 0; roundT = ROUND_LEN; frozenT = GRACE; stateT = 0;
  equipPlayerGun();
  setState('ACTIVE');
  chars.forEach(c => sayTo(c, c.team === 0 ? 'MOONKS: steal all 3 cash bags and reach the truck!' : 'GOLAS: defend the money for 2:30!', 5));
  sfx.beep(true);
}
function endRound(winner, reason) {
  if (state !== 'ACTIVE') return;          // only ever fires once per round
  setState('ROUND_END'); endT = END_LEN;
  const dead = chars.filter(c => !c.alive).length;
  lastRound = { winner, reason, cash: delivered, elims: dead, dur: Math.round(ROUND_LEN - roundT) };
  stats.rounds++; if (winner === 0) stats.mw++; else stats.gw++; persist();
  if (winner === player.team) sfx.win(); else sfx.lose();
  chars.forEach(c => { c.aiming = false; });
}
function checkWin() {
  if (state !== 'ACTIVE') return;
  const am = chars.filter(c => c.alive && c.team === 0).length, ag = chars.filter(c => c.alive && c.team === 1).length;
  if (delivered >= 3) endRound(0, 'All cash secured!');
  else if (ag === 0) endRound(0, 'Every Gola was eliminated!');
  else if (am === 0) endRound(1, 'Every Moonk was eliminated!');
  else if (roundT <= 0) endRound(1, "Time's up — the money is safe!");
}
function setupChars() {
  player = newChar('You', true); chars.push(player);
  for (let i = 1; i <= 13; i++) chars.push(newChar('Bot ' + i, false));
  chars.forEach((c, i) => { c.active = c.alive = c.isPlayer; c.slot = i; c.team = i % 2; randomKit(c); buildBody(c, c.team); });
}
// ---------------- networking (PeerJS, host-authoritative) ----------------
// Public matchmaking without a server: well-known lobby IDs. The first player claims
// "mvg-v1-public-1" and becomes host; later players find that ID taken and connect to it.
// If a lobby is full (14 humans) they try lobby 2, 3, ...
const LOBBY_PREFIX = 'mvg-v1-public-', MAX_LOBBIES = 8;
const STATES = ['LOADING', 'INTERMISSION', 'TEAM ASSIGNMENT', 'MATCH START', 'ACTIVE', 'ROUND_END', 'RETURN TO LOBBY'];
const WKEYS = Object.keys(WEAPONS);
let myName = 'Player-' + Math.floor(Math.random() * 9000 + 1000);

function netSend(m) { try { if (net.conn && net.conn.open) net.conn.send(m); } catch (e) {} }
function netConnect() {
  return new Promise(resolve => {
    if (typeof Peer === 'undefined' || TEST) { resolve('solo'); return; }
    let n = 0, done = false;
    const finish = r => { if (!done) { done = true; resolve(r); } };
    setTimeout(() => finish('solo'), 25000);
    const next = () => {
      n++; if (n > MAX_LOBBIES) { finish('solo'); return; }
      const id = LOBBY_PREFIX + n; let hp;
      try { hp = new Peer(id, { debug: 0 }); } catch (e) { finish('solo'); return; }
      hp.on('open', () => { startHost(hp); finish('host'); });
      hp.on('error', e => {
        if (e.type === 'unavailable-id') { try { hp.destroy(); } catch (x) {} joinAsClient(id).then(ok => { if (ok) finish('client'); else next(); }); }
        else { try { hp.destroy(); } catch (x) {} finish('solo'); }
      });
    };
    next();
  });
}
function joinAsClient(id) {
  return new Promise(res => {
    let cp; try { cp = new Peer({ debug: 0 }); } catch (e) { res(false); return; }
    let settled = false;
    const fail = () => { if (!settled) { settled = true; try { cp.destroy(); } catch (e) {} res(false); } };
    cp.on('error', fail);
    cp.on('open', () => {
      const conn = cp.connect(id, { reliable: true });
      const t = setTimeout(fail, 7000);
      conn.on('open', () => conn.send({ t: 'hello', name: myName, l: loadout }));
      conn.on('error', fail);
      conn.on('close', () => { if (net.conn === conn) onHostLost(); else fail(); });
      conn.on('data', m => {
        if (net.conn === conn) { clientMsg(m); return; }
        if (m.t === 'full') { clearTimeout(t); try { conn.close(); } catch (e) {} fail(); }
        else if (m.t === 'welcome' && !settled) { clearTimeout(t); settled = true; net.conn = conn; net.peer = cp; startClient(m); res(true); }
      });
    });
  });
}
function onHostLost() {
  net.conn = null; toast('Lost connection to the host — finding a new lobby…', 4);
  setTimeout(() => location.reload(), 2500);
}

// ----- host -----
function startHost(peer) {
  net.role = 'host'; net.peer = peer; net.slot = 0; player.name = myName;
  peer.on('connection', conn => {
    conn.on('data', m => {
      if (!conn._c) { if (m && m.t === 'hello') hostAccept(conn, m); }
      else hostMsg(conn._c, m);
    });
    conn.on('close', () => { if (conn._c) hostDrop(conn._c); });
    conn.on('error', () => { if (conn._c) hostDrop(conn._c); });
  });
  peer.on('error', e => { if (e.type === 'network' || e.type === 'server-error') toast('Matchmaking server hiccup', 2); });
  broadcastRoster();
}
function pickSlot() {
  const cand = chars.filter(c => !c.isPlayer && !c.active); if (!cand.length) return null;
  return cand[0];
}
function hostAccept(conn, m) {
  const c = pickSlot();
  if (!c) { try { conn.send({ t: 'full' }); } catch (e) {} setTimeout(() => { try { conn.close(); } catch (e) {} }, 400); return; }
  if ((state === 'ACTIVE' || state === 'ROUND_END') && c.alive) { c.alive = false; c.group.visible = false; dropBag(c); } // joins as a ghost until the next round
  c.active = true; c.remote = true; c.conn = conn; conn._c = c; c.name = String(m.name || 'Player').slice(0, 14); c.loadout = m.l || null; c.ai.path = [];
  randomKit(c);
  if (state === 'INTERMISSION') { restoreChar(c, c.team); tpChar(c, LOBBY.cx + rand(-8, 8), LOBBY.cz + rand(-4, 8), 0); }
  else tpChar(c, rand(-3, 3), 20, 0);
  net.clients.push(c);
  try { conn.send({ t: 'welcome', slot: c.slot, names: chars.map(x => x.name) }); } catch (e) {}
  broadcastRoster(); toast(c.name + ' joined', 2);
}
function hostDrop(c) {
  if (!c.remote) return;
  c.remote = false; c.conn = null; net.clients = net.clients.filter(x => x !== c);
  c.active = false; c.alive = false; c.group.visible = false; dropBag(c);
  if (state === 'INTERMISSION') restoreChar(c, c.team);
  broadcastRoster(); toast('A player left', 2.5);
}
function broadcastRoster() { const m = { t: 'roster', n: chars.map(c => c.name), hc: humanCount() }; hostBroadcast(m); net.hc = humanCount(); }
function hostBroadcast(m) { for (const c of net.clients) { try { if (c.conn && c.conn.open) c.conn.send(m); } catch (e) {} } }
function hostMsg(c, m) {
  if (!m || !m.t) return;
  if (m.t === 'pose') {
    if (![m.x, m.y, m.z, m.yaw, m.cy].every(Number.isFinite)) return;
    c.pos.set(clamp(m.x, -60, 60), clamp(m.y, -1, 5), clamp(m.z, -100, 60)); c.yaw = m.yaw; c.camY = clamp(m.cy, 0.2, 5);
    c.vr = !!m.vr; c.hands = Array.isArray(m.h) && m.h.length === 6 && m.h.every(Number.isFinite) ? m.h : null; c.aiming = !!m.a; c.lastPose = time;
  } else if (m.t === 'fire') {
    if (state !== 'ACTIVE' || !c.alive || c.fireCd > 0 || c.reloadT > 0 || c.ammo <= 0 || !m.o || !m.d) return;
    const w = WEAPONS[c.wKey];
    c.ammo--; c.fireCd = 60 / w.rpm * 0.85;
    const o = V3(m.o[0], m.o[1], m.o[2]); const d = V3(m.d[0], m.d[1], m.d[2]);
    if (![o.x, o.y, o.z, d.x, d.y, d.z].every(Number.isFinite) || d.lengthSq() < 0.5) return;
    if (o.distanceTo(V3(c.pos.x, c.pos.y + 1.5, c.pos.z)) > 3.5) o.set(c.pos.x, c.pos.y + 1.5, c.pos.z);
    fire(c, o, d.normalize(), clamp(Number(m.a) || 1, 0.3, 3));
  } else if (m.t === 'reload') {
    const w = WEAPONS[c.wKey]; if (c.reloadT <= 0 && c.ammo < w.mag) c.reloadT = w.reload;
  } else if (m.t === 'drop') { dropBag(c, true); }
  else if (m.t === 'loadout') {
    if (m.l && WEAPONS[m.l.weapon]) { c.loadout = m.l; if (state === 'INTERMISSION') { randomKit(c); restoreChar(c, c.team); } }
  } else if (m.t === 'ping') { try { c.conn.send({ t: 'pong', ts: m.ts }); } catch (e) {} }
}
function packChar(c) {
  const h = c.isPlayer ? vrHands() : c.hands;
  const yaw = c.remote ? c.yaw : c.group.rotation.y;
  const cy = c.isPlayer ? camPos.y : (c.remote ? c.camY : c.pos.y + 1.58);
  return [r2(c.pos.x), r2(c.pos.y), r2(c.pos.z), r2(yaw), r2(cy), c.hp, c.helmet, c.vest,
    (c.alive ? 1 : 0) | (c.aiming ? 2 : 0) | ((c.isPlayer ? renderer.xr.isPresenting : c.vr) ? 4 : 0) | (c.active ? 8 : 0), c.team, c.gen, WKEYS.indexOf(c.wKey),
    (c.wOpt.sight || 0) | (c.wOpt.supp ? 4 : 0) | (c.wOpt.laser ? 8 : 0), h];
}
function vrHands() {
  if (!renderer.xr.isPresenting || !hands.L || !hands.R) return null;
  const _hp = hands.L.p, _hp2 = hands.R.p;
  return [r2(_hp.x), r2(_hp.y), r2(_hp.z), r2(_hp2.x), r2(_hp2.y), r2(_hp2.z)];
}
function buildSnap() {
  return { t: 'snap', st: STATES.indexOf(state), sT: r2(stateT), rT: r2(roundT), fz: r2(frozenT), eT: r2(endT), dl: delivered, hc: humanCount(), lr: lastRound,
    c: chars.map(packChar), b: bags.map(b => [r2(b.mesh.position.x), r2(b.mesh.position.y), r2(b.mesh.position.z), b.holder ? b.holder.slot : -1, b.delivered ? 1 : 0]), ev: netEvents.splice(0) };
}
let snapT = 0;
function hostNetTick(dt) {
  net.hc = humanCount();
  snapT += dt; if (snapT < 1 / 12) return; snapT = 0;
  if (!net.clients.length) { netEvents.length = 0; return; }
  hostBroadcast(buildSnap());
}

// ----- client -----
function startClient(m) {
  net.role = 'client'; net.slot = m.slot;
  chars.forEach(c => { c.gen = -1; c.attBits = -1; });
  adoptSlot(m.slot); if (m.names) chars.forEach((c, i) => c.name = m.names[i] || c.name);
  toast('Joined a public lobby', 3);
}
function adoptSlot(slot) {
  const old = player; old.isPlayer = false; player = chars[slot]; player.isPlayer = true;
  player.remote = false; net.slot = slot;
  buildBody(old, old.team); buildBody(player, player.team); equipPlayerGun();
}
function clientMsg(m) {
  if (!m) return;
  if (m.t === 'snap') applySnap(m);
  else if (m.t === 'roster') { chars.forEach((c, i) => { if (m.n[i]) c.name = m.n[i]; }); net.hc = m.hc; }
  else if (m.t === 'pong') net.ping = Math.round(performance.now() - m.ts);
}
function setTruckLights(n) { TRUCK.lights.forEach((l, i) => { l.material.color.setHex(i < n ? 0x33ff66 : 0x551111); l.material.emissive.setHex(i < n ? 0x22cc44 : 0x330000); }); }
function applySnap(s) {
  const prev = state, ns = STATES[s.st] || state;
  state = ns; stateT = s.sT; roundT = s.rT; frozenT = s.fz; endT = s.eT; net.hc = s.hc; if (s.lr) lastRound = s.lr;
  if (s.dl > delivered) sfx.deliver();
  if (s.dl !== delivered) { delivered = s.dl; setTruckLights(delivered); }
  s.c.forEach((d, i) => { if (chars[i]) applyChar(chars[i], d); });
  player.bag = null;
  s.b.forEach((d, i) => {
    const b = bags[i]; if (!b) return;
    b.tpos = b.tpos || V3(); b.tpos.set(d[0], d[1], d[2]); b.delivered = !!d[4]; b.holder = d[3] >= 0 ? chars[d[3]] : null;
    b.mesh.visible = !b.delivered && ns !== 'INTERMISSION'; if (b.holder === player) player.bag = b;
    if (!b.seen || b.mesh.position.distanceTo(b.tpos) > 4) { b.mesh.position.copy(b.tpos); b.seen = true; }
  });
  for (const e of s.ev || []) {
    if (e.k === 'shot') {
      if (e.s === net.slot) continue;
      const c = chars[e.s], mz = V3(e.m[0], e.m[1], e.m[2]), en = V3(e.e[0], e.e[1], e.e[2]);
      tracer(mz, en); sfx.shot(e.w, mz, !!e.su); burst(en, e.hp ? 0x9a9a9a : 0xb01818, e.hp ? 3 : 4);
      if (c && c.gun) { c.gun.userData.flashT = 0.05; c.gun.userData.flash.visible = true; }
    } else if (e.k === 'toast') { if (e.s === undefined || e.s === net.slot) toast(e.t, e.d || 3); }
    else if (e.k === 'tp') { if (e.s === net.slot) teleportPlayer(e.x, e.z, e.yaw); }
    else if (e.k === 'hm') { if (e.s === net.slot) hitMarker(); }
  }
  if (prev !== ns) onStateChange(prev, ns);
}
function onStateChange(prev, next) {
  if (net.role !== 'client') return;
  if (next === 'INTERMISSION') { $('banner').style.display = 'none'; rebuildPreview(); refreshComputer(); setTruckLights(0); }
  if (next === 'ACTIVE') sfx.beep(true);
  if (next === 'ROUND_END' && lastRound) {
    if (lastRound.winner === player.team) sfx.win(); else sfx.lose();
    stats.rounds++; if (lastRound.winner === 0) stats.mw++; else stats.gw++; persist();
  }
}
function applyChar(c, d) {
  const [x, y, z, yaw, cy, hp, hel, vest, fl, team, gen, wi, att, h] = d;
  const wKey = WKEYS[wi] || 'ak47', alive = !!(fl & 1);
  if (c.gen !== gen || c.team !== team || c.wKey !== wKey || c.attBits !== att) {
    c.gen = gen; c.attBits = att; c.wKey = wKey; c.wOpt = { sight: att & 3, supp: !!(att & 4), laser: !!(att & 8) };
    c.hp = hp; c.helmet = hel; c.vest = vest; c.alive = alive; c.bag = null;
    buildBody(c, team);
    if (c === player) { player.reloadT = 0; equipPlayerGun(); player.group.visible = false; if (player.gun) player.gun.visible = alive; }
    else { c.group.visible = alive; c.group.position.set(x, y, z); c.pos.set(x, y, z); c.tpos.set(x, y, z); c.group.rotation.y = yaw; }
  }
  if (c.alive && !alive) { c.alive = false; c.group.visible = false; sfx.elim(c.pos); if (c === player && player.gun) player.gun.visible = false; if (c.gun) updateLaser(c.gun, false); }
  else if (!c.alive && alive) { c.alive = true; c.group.visible = c !== player; if (c === player && player.gun) player.gun.visible = true; }
  if (c === player && hp < c.hp) hurtFlash();
  if (hel < c.helmet) { if (hel === 0) breakPiece(c, 'helmet'); else sfx.armor(c.pos); }
  if (vest < c.vest) { if (vest === 0) breakPiece(c, 'vest'); else sfx.armor(c.pos); }
  c.hp = hp; c.helmet = hel; c.vest = vest; c.team = team; c.active = !!(fl & 8);
  if (c !== player) { c.tpos.set(x, y, z); c.yawT = yaw; c.camY = cy; c.aiming = !!(fl & 2); c.vr = !!(fl & 4); c.hands = h; }
}
function smoothChar(c, dt) {
  const g = c.group, tp = net.role === 'client' ? c.tpos : c.pos, k = 1 - Math.exp(-14 * dt);
  const px = g.position.x, pz = g.position.z;
  g.position.x += (tp.x - px) * k; g.position.y += (tp.y - g.position.y) * k; g.position.z += (tp.z - pz) * k;
  c.speed = Math.hypot(g.position.x - px, g.position.z - pz) / Math.max(dt, 0.001);
  const ty = net.role === 'client' ? c.yawT : c.yaw;
  const dy = ((ty - g.rotation.y + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; g.rotation.y += dy * k;
  c.head.position.y = clamp(c.camY - g.position.y, 0.7, 1.9);
  if (net.role === 'client') c.pos.copy(g.position);
  updateHands(c);
}
function updateHands(c) {
  const show = c.hands && c.vr && c.alive && !c.isPlayer;
  if (!show) { if (c.hm) { c.hm[0].visible = false; c.hm[1].visible = false; } return; }
  if (!c.hm) c.hm = [0, 1].map(() => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), mat(FUR[c.team], 0.9)); m.castShadow = true; scene.add(m); return m; });
  c.hm.forEach((m, i) => { m.visible = true; m.material = mat(FUR[c.team], 0.9); m.position.set(c.hands[i * 3], c.hands[i * 3 + 1], c.hands[i * 3 + 2]); });
}
let poseT = 0, pingT = 0;
function clientNetTick(dt) {
  poseT += dt; pingT += dt;
  if (pingT > 2) { pingT = 0; netSend({ t: 'ping', ts: performance.now() }); }
  if (poseT < 0.05) return; poseT = 0;
  netSend({ t: 'pose', x: r2(player.pos.x), y: r2(player.pos.y), z: r2(player.pos.z), yaw: r2(Math.atan2(-camFwd.x, -camFwd.z)), cy: r2(camPos.y), vr: renderer.xr.isPresenting ? 1 : 0, h: vrHands(), a: (firing || ads) ? 1 : 0 });
}
// ---------------- player / input ----------------
const pv = V3();                 // player velocity
const hands = { L: null, R: null };
const keys = {};
let firing = false, ads = false, adsT = 0, recoilAcc = 0, kick = 0, grounded = true, locked = false, gunMode = null;
let hitT = 0, hurtT = 0, vrHudT = 0;
const sens = 1;

function equipPlayerGun() {
  if (player.gun) disposeGun(player.gun);
  randomKit(player);
  player.gun = makeGun(player.wKey, player.wOpt); player.gun.visible = player.alive; gunMode = null; attachGun();
}
function attachGun() {
  const g = player.gun; if (!g) return;
  const vr = renderer.xr.isPresenting, want = vr ? 'vr' : 'desk';
  if (gunMode === want && g.parent) return;
  if (g.parent) g.parent.remove(g);
  if (vr) { if (hands.R) { hands.R.ctrl.add(g); g.position.set(0, -0.02, -0.02); g.rotation.set(0.12, 0, 0); gunMode = 'vr'; } else gunMode = null; }
  else { camera.add(g); gunMode = 'desk'; }
}
function hitMarker() { hitT = 0.15; }
function hurtFlash() { hurtT = 0.35; }

// desktop input
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (state === 'LOADING') return;
  if (e.code === 'KeyR') startReload();
  if (e.code === 'KeyQ') { if (net.role === 'client') netSend({ t: 'drop' }); else dropBag(player, true); }
  if (e.code === 'Enter' && state === 'INTERMISSION') stateT = Math.min(stateT, 2);
  if (e.code === 'KeyM') { setVolume(settings.volume > 0 ? 0 : 1); refreshComputer(); }
  if (state !== 'ACTIVE') {
    const k = Object.keys(WEAPONS)[parseInt(e.key) - 1]; if (k) selectWeapon(k);
    if (e.code === 'KeyF') setLoadout({ sight: (loadout.sight + 1) % 3 });
    if (e.code === 'KeyV') setLoadout({ supp: !loadout.supp });
    if (e.code === 'KeyB') setLoadout({ laser: !loadout.laser });
  }
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('mousemove', e => {
  if (!locked || renderer.xr.isPresenting) return;
  rig.rotation.y -= e.movementX * 0.0022 * sens;
  camera.rotation.x = clamp(camera.rotation.x - e.movementY * 0.0022 * sens, -1.4, 1.4);
});
addEventListener('mousedown', e => {
  if (!locked) return;
  if (e.button === 0) { firing = true; if (state !== 'ACTIVE') useRay(camPos, camFwd); }
  if (e.button === 2) ads = true;
});
addEventListener('mouseup', e => { if (e.button === 0) firing = false; if (e.button === 2) ads = false; });
addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('pointerlockchange', () => { locked = document.pointerLockElement === renderer.domElement; if (!locked) { firing = false; ads = false; } });
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

function useRay(o, d) {
  RC.set(o, d); RC.far = 9;
  const h = RC.intersectObjects(interactables, false)[0];
  if (h && h.object.userData.use) h.object.userData.use(h);
}

function startReload() {
  const w = WEAPONS[player.wKey];
  if (!player.alive || player.reloadT > 0 || player.ammo >= w.mag || state === 'LOADING') return;
  player.reloadT = w.reload; sfx.reload(player.pos);
  if (net.role === 'client') netSend({ t: 'reload' });
}

// VR controllers
for (let i = 0; i < 2; i++) {
  const c = renderer.xr.getController(i); rig.add(c);
  c.addEventListener('connected', e => {
    const k = e.data.handedness === 'left' ? 'L' : 'R';
    const h = { ctrl: c, src: e.data, prev: V3(), touching: false, vel: V3(), p: V3(), first: true, trig: false, btn: false, grab: false };
    hands[k] = h;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8), mat(FUR[player.team] ?? 0x555555, 0.9)); ball.visible = false; c.add(ball); h.ball = ball;
    const ray = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V3(), V3(0, 0, -4)]), new THREE.LineBasicMaterial({ color: 0xffe08a })); c.add(ray); h.ray = ray;
    if (k === 'R') { c.add(watch.mesh); gunMode = null; }
  });
  c.addEventListener('disconnected', () => { for (const k of ['L', 'R']) if (hands[k] && hands[k].ctrl === c) hands[k] = null; });
}
const ARM = 1.35, HR = 0.07; let anchored = false;
function solidAt(p) { if (p.y < HR) return true; return colliders.some(c => p.x > c.minx - HR && p.x < c.maxx + HR && p.z > c.minz - HR && p.z < c.maxz + HR && p.y > c.y0 - HR && p.y < c.h + HR); }
function sweep(a, b) { const n = Math.max(1, Math.ceil(a.distanceTo(b) / 0.03)), d = b.clone().sub(a).divideScalar(n), p = a.clone(); for (let i = 0; i < n; i++) { p.add(d); if (solidAt(p)) return { p: p.sub(d), hit: true }; } return { p, hit: false }; }
function limb(m, a, b) { m.position.copy(a).add(b).multiplyScalar(0.5); m.scale.y = Math.max(0.05, a.distanceTo(b)); m.quaternion.setFromUnitVectors(V3(0, 1, 0), b.clone().sub(a).normalize()); }
function drawArm(h, side) {
  const fur = mat(FUR[player.team] ?? 0x555555, 0.95);
  if (!h.arm) { h.arm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.08, 1, 12), fur); h.hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 14, 10), fur); h.hand.scale.set(1, 0.65, 1.3); scene.add(h.arm, h.hand); }
  h.arm.material = h.hand.material = fur;
  const sh = V3(camPos.x, camPos.y - 0.28, camPos.z).addScaledVector(camRight, side * 0.2);
  limb(h.arm, sh, h.p); h.hand.position.copy(h.p); h.ctrl.getWorldQuaternion(h.hand.quaternion);
}
const _hp = V3(), _hp2 = V3(), _gq = new THREE.Quaternion();
function rotateRigAround(angle) {
  const pivot = camPos.clone(); rig.position.sub(pivot).applyAxisAngle(V3(0, 1, 0), angle).add(pivot); rig.rotation.y += angle; for (const k of ['L', 'R']) if (hands[k]) hands[k].first = true;
}
let snapLock = false;
function updatePlayerVR(dt) {
  const frozen = state === 'ACTIVE' && player.team === 0 && frozenT > 0;
  const R = hands.R, L = hands.L;
  const stickR = R && R.src.gamepad ? R.src.gamepad.axes : null;
  if (stickR) { const x = stickR[2] || 0; if (Math.abs(x) > 0.7 && !snapLock) { rotateRigAround(-Math.sign(x) * Math.PI / 6); snapLock = true; } if (Math.abs(x) < 0.3) snapLock = false; }
  const move = V3(); let n = 0;
  for (const k of ['L', 'R']) {
    const h = hands[k]; if (!h) continue;
    h.ctrl.getWorldPosition(_hp);
    const want = _hp.clone().sub(camPos).multiplyScalar(ARM).add(camPos);
    if (h.first || h.p.distanceTo(want) > 1.2) { h.p.copy(want); h.first = false; h.touching = false; }
    const to = want.clone(); if (h.touching) to.y -= 0.012;
    const r = sweep(h.p, to);
    if (r.hit && !frozen) { if (!h.touching) sfx.thud(r.p); move.add(r.p.clone().sub(want)); n++; }
    h.touching = r.hit; h.p.copy(r.p);
  }
  if (n) { move.divideScalar(n); if (move.length() > 0.25) move.setLength(0.25); rig.position.add(move); pv.lerp(move.divideScalar(Math.max(dt, 0.004)), 0.35); if (pv.length() > 8) pv.setLength(8); anchored = true; }
  else {
    if (anchored && pv.length() > 2) pv.multiplyScalar(1.15).clampLength(0, 8.5);
    anchored = false; pv.y -= 9.8 * dt;
    if (grounded) { const f = Math.exp(-8 * dt); pv.x *= f; pv.z *= f; }
    rig.position.addScaledVector(pv, dt);
  }
  rig.updateMatrixWorld(true); updateCam();
  const p = { x: camPos.x, z: camPos.z }; resolveCircle(p, 0.25, rig.position.y);
  rig.position.x += p.x - camPos.x; rig.position.z += p.z - camPos.z;
  const g = groundAt(camPos.x, camPos.z, rig.position.y + 0.1);
  if (rig.position.y <= g) { rig.position.y = g; if (pv.y < 0) pv.y = 0; grounded = true; } else grounded = false;
  if (rig.position.y > 2.6) { rig.position.y = 2.6; if (pv.y > 0) pv.y = 0; }
  rig.updateMatrixWorld(true); updateCam();
  for (const k of ['L', 'R']) { const h = hands[k]; if (!h) continue; drawArm(h, k === 'L' ? -1 : 1); }
  if (R && player.gun) { R.ctrl.updateWorldMatrix(true, false); player.gun.position.copy(R.ctrl.worldToLocal(R.p.clone())); }
  // lobby interaction rays
  for (const k of ['L', 'R']) { const h = hands[k]; if (!h) continue; h.ray.visible = state !== 'ACTIVE'; const gp = h.src.gamepad; const tr = !!(gp && gp.buttons[0] && gp.buttons[0].pressed);
    if (tr && !h.trig && state !== 'ACTIVE') { h.ctrl.getWorldPosition(_hp); h.ctrl.getWorldQuaternion(_gq); useRay(_hp, V3(0, 0, -1).applyQuaternion(_gq)); }
    h.trig = tr; }
  // gun handling
  if (R && player.gun && player.alive) {
    const gp = R.src.gamepad;
    const b = !!(gp && (gp.buttons[4]?.pressed || gp.buttons[5]?.pressed)); if (b && !R.btn) startReload(); R.btn = b;
    if (L && L.src.gamepad) { const lb = !!(L.src.gamepad.buttons[4]?.pressed || L.src.gamepad.buttons[5]?.pressed); if (lb && !L.btn) { if (net.role === 'client') netSend({ t: 'drop' }); else dropBag(player, true); } L.btn = lb; }
    const gun = player.gun; gun.updateWorldMatrix(true, false);
    let two = false;
    if (L) { L.ctrl.getWorldPosition(_hp2); _hp.set(0, 0, -0.38); gun.localToWorld(_hp); two = _hp.distanceTo(_hp2) < 0.22; }
    player.two = two;
    // quick-reload: grab magazine at stomach with left grip, push it into the gun
    if (L) {
      const lg = !!(L.src.gamepad && L.src.gamepad.buttons[1] && L.src.gamepad.buttons[1].pressed);
      L.ctrl.getWorldPosition(_hp2);
      if (lg && !L.grab && !L.touching && Math.abs(_hp2.y - (camPos.y - 0.55)) < 0.3 && Math.hypot(_hp2.x - camPos.x, _hp2.z - camPos.z) < 0.35) { player.hasMag = true; sfx.click(); }
      L.grab = lg;
      if (player.hasMag) { _hp.set(0, -0.1, -0.15); gun.localToWorld(_hp); if (_hp.distanceTo(_hp2) < 0.2) { player.hasMag = false; if (player.reloadT <= 0 && player.ammo < WEAPONS[player.wKey].mag) { player.reloadT = WEAPONS[player.wKey].reload * 0.6; sfx.reload(player.pos); } } }
    }
    const trig = !!(gp && gp.buttons[0] && gp.buttons[0].pressed);
    if (trig && state === 'ACTIVE' && !frozen) tryPlayerFire(true);
  }
}

function tryPlayerFire(vr) {
  const p = player, w = WEAPONS[p.wKey]; if (!p.alive || state !== 'ACTIVE' || p.fireCd > 0 || p.reloadT > 0) return;
  if (p.ammo <= 0) { p.fireCd = 0.25; sfx.empty(p.pos); return; }
  p.ammo--; p.fireCd = 60 / w.rpm;
  const gun = p.gun; gun.updateWorldMatrix(true, false);
  let origin, dir;
  if (vr) { origin = gun.userData.muzzle.clone(); gun.localToWorld(origin); gun.getWorldQuaternion(_gq); dir = V3(0, 0, -1).applyQuaternion(_gq); dir.y += recoilAcc * 0.012; dir.normalize(); }
  else { origin = camPos.clone(); dir = camFwd.clone(); }
  const stab = vr ? (p.two ? 0.45 : 1.0) : (ads ? 0.55 : 1.0);
  fire(p, origin, dir, (vr ? (p.two ? 0.5 : 1.3) : (ads ? 0.35 : 1)) * 1.0);
  recoilAcc = Math.min(6, recoilAcc + w.recoil * stab);
  kick = Math.min(1, kick + 0.35 * w.recoil * stab);
  if (!vr) camera.rotation.x = clamp(camera.rotation.x + 0.0045 * w.recoil * stab, -1.4, 1.4);
  if (vr && hands.R && hands.R.src.gamepad && hands.R.src.gamepad.hapticActuators && hands.R.src.gamepad.hapticActuators[0]) { try { hands.R.src.gamepad.hapticActuators[0].pulse(0.5, 40); } catch (e) {} }
}

function updatePlayerDesktop(dt) {
  const frozen = state === 'ACTIVE' && player.team === 0 && frozenT > 0, ghost = !player.alive;
  const yaw = rig.rotation.y, fwd = V3(-Math.sin(yaw), 0, -Math.cos(yaw)), right = V3(Math.cos(yaw), 0, -Math.sin(yaw));
  const mv = V3();
  if (!frozen) {
    if (keys.KeyW || keys.ArrowUp) mv.add(fwd); if (keys.KeyS || keys.ArrowDown) mv.sub(fwd);
    if (keys.KeyD || keys.ArrowRight) mv.add(right); if (keys.KeyA || keys.ArrowLeft) mv.sub(right);
  }
  if (mv.lengthSq() > 0) mv.normalize();
  const sp = (keys.ShiftLeft ? 6.8 : 4.6) * (ghost ? 1.4 : 1) * (ads ? 0.6 : 1);
  const k = 1 - Math.exp(-(grounded ? 12 : 3) * dt);
  pv.x += (mv.x * sp - pv.x) * k; pv.z += (mv.z * sp - pv.z) * k;
  pv.y -= 16 * dt;
  if (keys.Space && grounded && !frozen) { pv.y = 5.4; grounded = false; }
  rig.position.addScaledVector(pv, dt);
  const p = { x: rig.position.x, z: rig.position.z }; resolveCircle(p, 0.3, rig.position.y); rig.position.x = p.x; rig.position.z = p.z;
  const g = groundAt(rig.position.x, rig.position.z, rig.position.y + 0.1);
  if (rig.position.y <= g) { rig.position.y = g; if (pv.y < 0) pv.y = 0; grounded = true; } else grounded = false;
  player.speed = Math.hypot(pv.x, pv.z);
  if (firing && state === 'ACTIVE' && !frozen) tryPlayerFire(false);
  // gun pose
  const gun = player.gun;
  if (gun && gunMode === 'desk') {
    adsT += ((ads ? 1 : 0) - adsT) * Math.min(1, dt * 14);
    const hip = V3(0.2, -0.2, -0.42), aim = V3(0, -(gun.userData.rail + 0.045), -0.26);
    gun.position.lerpVectors(hip, aim, adsT); gun.position.z += kick * 0.06; gun.rotation.set(kick * 0.12, 0, 0);
    camera.fov += ((ads ? 55 : 75) - camera.fov) * Math.min(1, dt * 12); camera.updateProjectionMatrix();
    if (player.speed > 1 && grounded && adsT < 0.5) gun.position.y += Math.sin(time * 10) * 0.004;
  }
}

// ---------------- HUD ----------------
const watch = canvasPanel(0.16, 0.1, 256, 160, (g, w, h) => {
  g.fillStyle = '#05080c'; g.fillRect(0, 0, w, h); g.strokeStyle = '#2d3a4a'; g.lineWidth = 6; g.strokeRect(3, 3, w - 6, h - 6);
  g.fillStyle = '#222'; g.fillRect(16, 20, w - 32, 34);
  g.fillStyle = player.hp > 50 ? '#33d65a' : player.hp > 25 ? '#e0c030' : '#e03030'; g.fillRect(16, 20, (w - 32) * player.hp / 100, 34);
  g.fillStyle = '#fff'; g.font = 'bold 54px Arial'; g.textAlign = 'center'; g.fillText(`${player.hp}/100`, w / 2, 112);
  g.font = '28px Arial'; g.fillStyle = '#9cc7ef'; g.fillText(player.reloadT > 0 ? 'RELOADING' : `AMMO ${player.ammo}`, w / 2, 148);
});
watch.mesh.position.set(0.0, 0.06, 0.1); watch.mesh.rotation.set(-Math.PI / 2 + 0.5, 0, 0);
const vrHud = canvasPanel(1.4, 0.45, 1024, 330, (g, w, h) => {
  g.clearRect(0, 0, w, h); g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, 0, w, 150);
  g.textAlign = 'center'; g.fillStyle = '#fff'; g.font = 'bold 84px Arial'; g.fillText(hudTimerText(), w / 2, 90);
  g.font = 'bold 40px Arial'; g.fillStyle = '#ffe08a'; g.fillText(hudCashText(), w / 2, 138);
  if (vrMsgT > 0) { g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(40, 190, w - 80, 70); g.fillStyle = '#fff'; g.font = 'bold 40px Arial'; g.fillText(vrMsg, w / 2, 240); }
});
vrHud.mesh.position.set(0, 0.34, -1.6); vrHud.mesh.visible = false; camera.add(vrHud.mesh);
const sec2 = s => Math.max(0, Math.ceil(s));
function hudTimerText() {
  if (state === 'INTERMISSION' && net.hc < 2) return 'WAITING FOR PLAYERS (1/2)';
  if (state === 'INTERMISSION') return 'NEXT ROUND IN ' + sec2(stateT);
  if (state === 'ACTIVE') { const s = sec2(roundT); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  if (state === 'ROUND_END') return 'ROUND OVER';
  return '';
}
function hudCashText() { return state === 'ACTIVE' || state === 'ROUND_END' ? `CASH SECURED: ${delivered}/3` : 'Pick your loadout at the computer'; }
const hud = { last: {} };
function setTxt(id, t) { if (hud.last[id] !== t) { hud.last[id] = t; $(id).textContent = t; } }
function updateHud(dt) {
  setTxt('timer', hudTimerText()); setTxt('cash', hudCashText());
  const team = state === 'ACTIVE' || state === 'ROUND_END' ? 'YOU ARE: ' + TEAM_NAME[player.team] + (player.alive ? '' : ' (GHOST)') : 'LOBBY';
  setTxt('net', net.role === 'solo' ? 'OFFLINE • cannot start without other players' : `ONLINE ${net.role.toUpperCase()} • ${net.hc} player${net.hc === 1 ? '' : 's'}` + (net.role === 'client' ? ` • ${net.ping}ms` : ''));
  setTxt('team', team); $('team').style.color = state === 'INTERMISSION' ? '#fff' : (player.team === 0 ? '#8fd0ff' : '#ffb070');
  let obj = '';
  if (state === 'ACTIVE') obj = frozenT > 0 && player.team === 0 ? `BREACH IN ${sec2(frozenT)}` : (player.team === 0 ? (player.bag ? 'Deliver the cash to the truck!' : 'Find the 3 cash bags in the house') : 'Stop the Moonks reaching the truck');
  setTxt('obj', obj);
  $('hpfill').style.width = player.hp + '%'; $('hpfill').style.background = player.hp > 50 ? '#33d65a' : player.hp > 25 ? '#e0c030' : '#e03030';
  setTxt('hptext', `${player.hp}/100`);
  setTxt('ammo', player.alive ? (player.reloadT > 0 ? 'RELOADING…' : `${player.ammo} / ${WEAPONS[player.wKey].mag}  ${WEAPONS[player.wKey].name}`) : 'GHOST');
  $('hit').style.opacity = hitT > 0 ? 1 : 0; $('flash').style.opacity = Math.max(0, hurtT * 1.4);
  $('crosshair').style.display = locked && !renderer.xr.isPresenting ? 'block' : 'none';
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) toastEl().style.opacity = 0; }
  if (vrMsgT > 0) vrMsgT -= dt;
  hitT -= dt; hurtT -= dt;
  if (state === 'ROUND_END' && lastRound) {
    const b = $('banner'); b.style.display = 'block';
    const won = lastRound.winner === player.team;
    b.innerHTML = `<div class="big" style="color:${lastRound.winner === 0 ? '#8fd0ff' : '#ffb070'}">${TEAM_NAME[lastRound.winner]} WIN!</div><div>${lastRound.reason}</div><div class="sm">${won ? 'Your team won' : 'Your team lost'} • Cash delivered ${lastRound.cash}/3 • Eliminations ${lastRound.elims} • Duration ${lastRound.dur}s</div><div class="sm">Next round in ${sec2(endT + INTERMISSION)}s</div>`;
  }
  const vr = renderer.xr.isPresenting; vrHud.mesh.visible = vr; watch.mesh.visible = vr;
  vrHudT -= dt; if (vr && vrHudT <= 0) { vrHudT = 0.2; vrHud.redraw(); watch.redraw(); }
  // lobby sign
  const key = state === 'INTERMISSION' ? 'I' + sec2(stateT) : 'A' + delivered + state;
  if (key !== hud.signKey) {
    hud.signKey = key;
    if (state === 'INTERMISSION') { const s = sec2(stateT); lobbyUI.sign.redraw({ title: 'NEXT ROUND STARTING IN:', big: String(s) }, `Players online ${net.hc}/14 • a round needs 2 or more`); if (s <= 5 && s > 0) sfx.beep(false); if (s === 0) sfx.beep(true); refreshComputer(); }
    else lobbyUI.sign.redraw({ title: 'ROUND IN PROGRESS', big: '!!' }, `Cash secured ${delivered}/3`);
  }
}

// ---------------- main loop ----------------
let lastT = 0;
function frame(dt) {
  if (!net.started && !renderer.xr.isPresenting) return;
  time += dt; updateCam();
  const client = net.role === 'client';
  if (!client) {
    if (state === 'INTERMISSION') { stateT = humanCount() < 2 ? INTERMISSION : stateT - dt; if (stateT <= 0) startRound(); }
    else if (state === 'ACTIVE') { roundT -= dt; frozenT = Math.max(0, frozenT - dt); }
    else if (state === 'ROUND_END') { endT -= dt; if (endT <= 0) { setState('RETURN TO LOBBY'); startIntermission(); } }
  } else {
    if (state === 'INTERMISSION') stateT = Math.max(0, stateT - dt);
    else if (state === 'ACTIVE') { roundT = Math.max(0, roundT - dt); frozenT = Math.max(0, frozenT - dt); }
    else if (state === 'ROUND_END') endT -= dt;
  }
  attachGun();
  player.fireCd -= dt;
  if (player.reloadT > 0) { player.reloadT -= dt; if (player.reloadT <= 0) player.ammo = WEAPONS[player.wKey].mag; }
  if (renderer.xr.isPresenting) updatePlayerVR(dt); else updatePlayerDesktop(dt);
  updateCam();
  recoilAcc = Math.max(0, recoilAcc - dt * 5); kick = Math.max(0, kick - dt * 6);
  player.pos.set(camPos.x, rig.position.y, camPos.z);
  player.group.position.copy(player.pos); player.group.rotation.y = Math.atan2(-camFwd.x, -camFwd.z);
  player.head.position.y = Math.max(0.5, camPos.y - rig.position.y);
  if (player.gun) { player.gun.userData.flashT -= dt; if (player.gun.userData.flashT <= 0) player.gun.userData.flash.visible = false; updateLaser(player.gun, player.alive && player.gun.visible); }
  for (const c of chars) {
    if (c.isPlayer) continue;
    if (c.remote || client) {
      if (!client) { c.fireCd -= dt; if (c.reloadT > 0) { c.reloadT -= dt; if (c.reloadT <= 0) c.ammo = WEAPONS[c.wKey].mag; } c.group.visible = c.alive; }
      smoothChar(c, dt);
    } else { c.group.visible = false; continue; }
    animateChar(c, dt, c.speed, c.aiming);
    if (c.gun) { c.gun.userData.flashT -= dt; if (c.gun.userData.flashT <= 0) c.gun.userData.flash.visible = false; updateLaser(c.gun, c.alive); }
  }
  if (!client) { updateBags(dt); if (state === 'ACTIVE') checkWin(); hostNetTick(dt); }
  else {
    const k = 1 - Math.exp(-14 * dt);
    for (const b of bags) if (b.tpos && b.mesh.visible) b.mesh.position.lerp(b.tpos, k);
    clientNetTick(dt);
  }
  updateFx(dt);
  updateHud(dt);
  if (lobbyUI.preview) lobbyUI.previewHold.rotation.y += dt * 0.6;
}
function tick(t) {
  const dt = Math.min(0.05, (t - lastT) / 1000 || 0.016); lastT = t;
  frame(dt); renderer.render(scene, camera);
}

// ---------------- init ----------------
function init() {
  buildOutside(); buildHouse(); buildLobby(); buildGraph(); makeBags(); setupChars();
  setQuality(settings.quality);
  startIntermission();
  renderer.setAnimationLoop(tick);
  const startBtn = $('start'), stat = $('netstat');
  net.started = TEST;
  const begin = () => { actx(); net.started = true; if (!renderer.xr.isPresenting && renderer.domElement.requestPointerLock) renderer.domElement.requestPointerLock(); $('overlay').style.display = 'none'; };
  startBtn.addEventListener('click', begin);
  renderer.domElement.addEventListener('click', () => { if (!locked && !renderer.xr.isPresenting && $('overlay').style.display === 'none') renderer.domElement.requestPointerLock(); });
  renderer.xr.addEventListener('sessionstart', () => { actx(); net.started = true; $('overlay').style.display = 'none'; gunMode = null; });
  renderer.xr.addEventListener('sessionend', () => { gunMode = null; camera.fov = 75; camera.updateProjectionMatrix(); camera.position.set(0, 1.6, 0); camera.rotation.set(0, 0, 0); $('overlay').style.display = 'flex'; });
  if (!TEST) {
    startBtn.disabled = true; stat.textContent = 'Finding a public lobby…';
    netConnect().then(role => {
      startBtn.disabled = false;
      stat.textContent = role === 'host' ? 'You are hosting a public lobby — other players can join you automatically.' : role === 'client' ? 'Joined a public lobby!' : 'Could not reach matchmaking — playing offline with bots.';
      if (role === 'client') { startIntermission = () => {}; }
    });
  }
}
globalThis.__mvg = { net, renderer, hands, buildSnap, applySnap, hostAccept, hostMsg, hostDrop, tryPlayerFire, THREE, camera, rig, startReload,  get state() { return state; }, chars, bags, startRound, frame, get player() { return player; }, NODES, ADJ, findPath, damage, scene, colliders, deliverBag, endRound, loadout };
init();
