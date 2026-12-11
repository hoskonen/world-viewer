// World viewer front end: draws the scene the server builds (wv/scene.py) and lets you filter and pick.
// Coordinates are game units, Z up, relative to scene.origin so float32 stays precise.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { placeVertices, bounds, checkPair } from './meshclip.js';
import { HIGH, MEDIUM, LOW, SEV_NAMES, clipSeverity, groundSeverity, floatSeverity, sizeOf } from './severity.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---- state ------------------------------------------------------------------------------------
const S = {
  data: null,            // scene JSON
  params: {},            // how the scene was asked for
  byKey: new Map(),      // ref key -> ref
  colors: [],            // per plugin index: THREE.Color
  hidden: new Set(),     // plugin indices hidden (in the current colour mode)
  colorMode: 'p',
  show: { object: true, actor: true, marker: false, light: false, fx: false },
  nat: 'solid',          // rocks, cliffs, drifts: 'solid' | 'outline' (see-through) | 'hidden'
  plant: 'solid',        // trees, plants, grass: the same choices
  dis: { hideAll: false, disabled: true, parent: true, parked: false, deleted: false, ghost: true },
  prob: { on: false, sev: MEDIUM, clip: true, ground: true, float: true, multi: true, depth: 16, nat: true, a: -1, b: -1, mesh: true, hideFine: true },
  reviewed: null,        // clips marked fine, by pair key (from the server; kept between sessions)
  nav: { on: false, buried: true, overlap: true },
  back: [],              // camera and selection before each jump, for Back
  open: new Set(),       // list sections the user opened
  selNav: null,          // navmesh shown in the panel
  terrain: { on: true, grid: true, tint: false, opacity: 1 },
  boxOpacity: 1,
  shape: 'meshes',       // 'meshes' (real models) | 'boxes' (OBND)
  ckColors: true,        // marker meshes in the CK's colours, not the plugin's
  overlay: { key: true, names: true, group: true },
  visible: [],           // refs drawn right now (solid and ghost)
  off: [],               // plugin display names left out of the load order (server rebuilds the scene)
  diff: null,            // plugin display name whose effect is shown
  diffShow: { added: true, moved: true, disabled: true, enabled: true, deleted: true, edited: true, touched: true, rest: 'dim' },
  colorCache: new Map(), // plugin name -> colour, so colours stay put when plugins are turned off
  selected: null,
  picked: new Set(),     // keys of the selected refs (shift-click adds); S.selected is the one in the details card
  plist: { items: [], keys: new Set(), undo: 0, show: true, open: false, preview: false },   // the disable list (server, per profile)
};
const DIFF_COLORS = {
  added: new THREE.Color('#2ecc71'), moved: new THREE.Color('#3d8bff'), disabled: new THREE.Color('#ff3b3b'),
  deleted: new THREE.Color('#b31217'), enabled: new THREE.Color('#ffd400'), edited: new THREE.Color('#c86bff'),
  touched: new THREE.Color('#9fb0c0'),
};
const DIFF_TEXT = {
  added: 'adds', moved: 'moves', disabled: 'disables (directly or through an enable parent)', deleted: 'deletes',
  enabled: 'enables', edited: 'changes base, scale or enable parent', touched: 'edits, no visible change (other fields, or overridden later)',
};
const PROB_COLORS = { clip: new THREE.Color('#ff2d2d'), ground: new THREE.Color('#00c8ff'), float: new THREE.Color('#ff9f1a'), multi: new THREE.Color('#e040fb') };

// ---- three.js setup ------------------------------------------------------------------------------
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));   // sharper costs a lot on high-DPI screens
view.prepend(renderer.domElement);
const scene3 = new THREE.Scene();
scene3.background = new THREE.Color('#9fb3c8');
scene3.fog = new THREE.Fog('#9fb3c8', 20000, 60000);
const camera = new THREE.PerspectiveCamera(50, 1, 5, 200000);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement);
controls.screenSpacePanning = false;   // right-drag pans along the ground
controls.zoomToCursor = true;
controls.enableDamping = true;
controls.dampingFactor = 0.15;
controls.listenToKeyEvents(window);
controls.keyPanSpeed = 40;
scene3.add(new THREE.HemisphereLight(0xffffff, 0x5a5448, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(0.6, -0.8, 1.4);
scene3.add(sun);

const groups = { objects: new THREE.Group(), terrain: new THREE.Group(), grid: new THREE.Group(), overlay: new THREE.Group(), navmesh: new THREE.Group() };
Object.values(groups).forEach((g) => scene3.add(g));
const unitBox = new THREE.BoxGeometry(1, 1, 1);
unitBox.userData.keep = true;

function mergeParts(parts) {
  const n = parts.reduce((a, g) => a + g.attributes.position.count, 0);
  const pos = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) { pos.set(g.attributes.position.array, o); o += g.attributes.position.array.length; g.dispose(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  g.userData.keep = true;
  return g;
}

// actors (NPCs, levelled NPCs) as a standing figure: feet at the origin, about 133 units tall like a
// human in game, facing +Y (the nose shows which way)
const HUMAN = (() => {
  const parts = [];
  const add = (g, x, y, z, sx = 1, sy = 1, sz = 1) => {
    g.scale(sx, sy, sz);
    g.translate(x, y, z);
    parts.push(g.index ? g.toNonIndexed() : g);
  };
  const limb = (r, len) => new THREE.CapsuleGeometry(r, len, 3, 8).rotateX(Math.PI / 2);
  add(limb(7, 46), -8, 0, 33);                              // legs
  add(limb(7, 46), 8, 0, 33);
  add(limb(15, 28), 0, 0, 84, 1, 0.65, 1);                 // body
  add(limb(5, 44), -21, 0, 86);                             // arms
  add(limb(5, 44), 21, 0, 86);
  add(new THREE.SphereGeometry(11, 12, 8), 0, 0, 122);      // head
  add(new THREE.BoxGeometry(5, 8, 5), 0, 11, 122);          // nose
  return mergeParts(parts);
})();

// other actors (animals, monsters) as a four-legged figure filling their bounds (unit cube, head at +Y)
const CREATURE = (() => {
  const parts = [];
  const add = (g, x, y, z, sx = 1, sy = 1, sz = 1) => {
    g.scale(sx, sy, sz);
    g.translate(x, y, z);
    parts.push(g.index ? g.toNonIndexed() : g);
  };
  add(new THREE.SphereGeometry(0.5, 12, 8), 0, -0.05, 0.12, 0.8, 0.75, 0.42);   // body
  for (const [x, y] of [[-0.25, -0.28], [0.25, -0.28], [-0.25, 0.2], [0.25, 0.2]]) {
    add(new THREE.CylinderGeometry(0.07, 0.06, 0.5, 6).rotateX(Math.PI / 2), x, y, -0.25);   // legs
  }
  add(new THREE.SphereGeometry(0.5, 10, 8), 0, 0.38, 0.3, 0.38, 0.3, 0.32);     // head
  return mergeParts(parts);
})();
// an actor is drawn as a person when its bounds are about a person's size across
const humanLike = (r) => r.h[0] <= 35 && r.h[1] <= 35;
// real meshes, by model path: BufferGeometry, or null when the model has no visible triangles;
// absent while not loaded, and for models that were not found (those are drawn as boxes)
const meshGeo = new Map();
const meshMissing = new Set();
let meshLoading = 0;
// clip pairs checked on the real meshes, by pair key: { n: crossing points, d: depth }
const meshClip = new Map();
const placedCache = new Map();   // ref key -> { v, idx, b }: mesh vertices in the scene's frame
let clipRun = 0;
const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
let cellLabels = [];

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  invalidate();
}
new ResizeObserver(resize).observe(view);

const tmpV = new THREE.Vector3();
// draw only when something changed: the camera moved (controls report it), or the page asked
let dirty = true;
const invalidate = () => { dirty = true; };
controls.addEventListener('change', invalidate);
for (const ev of ['change', 'input', 'click', 'keydown', 'wheel']) document.addEventListener(ev, invalidate, true);

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  if (!dirty) return;
  dirty = false;
  renderer.render(scene3, camera);
  const w = view.clientWidth, h = view.clientHeight;
  for (const { el, pos } of cellLabels) {
    tmpV.copy(pos).project(camera);
    const vis = tmpV.z < 1 && Math.abs(tmpV.x) < 1.1 && Math.abs(tmpV.y) < 1.1 && S.terrain.grid;
    el.style.display = vis ? '' : 'none';
    if (vis) el.style.transform = `translate(-50%,-50%) translate(${(tmpV.x + 1) / 2 * w}px, ${(1 - tmpV.y) / 2 * h}px)`;
  }
  placeNames(w, h);
  placeGroundTip(w, h);
}

// for the selected object under the ground or high above it: where the surface is, and how far
function placeGroundTip(w, h) {
  const el = $('groundtip');
  const gs = S.selected && groundTipOf(S.selected);
  if (!gs) { el.hidden = true; return; }
  tmpV.set(S.selected.c[0] - O.x, S.selected.c[1] - O.y, gs.g - O.z).project(camera);
  if (tmpV.z > 1 || Math.abs(tmpV.x) > 1 || Math.abs(tmpV.y) > 1) { el.hidden = true; return; }
  el.hidden = false;
  el.className = gs.side;
  el.textContent = gs.side === 'under' ? `▼ ${gs.d} under the ground` : `▲ ${gs.d} above the ground`;
  el.style.transform = `translate(-50%, ${gs.side === 'under' ? '-130%' : '30%'}) translate(${(tmpV.x + 1) / 2 * w}px, ${(1 - tmpV.y) / 2 * h}px)`;
}
let groundTipCache = { r: null, data: null, v: null };
function groundTipOf(r) {
  if (groundTipCache.r !== r || groundTipCache.data !== S.data) groundTipCache = { r, data: S.data, v: groundSide(r) };
  return groundTipCache.v;
}


// ---- overlay: colour key and plugin names on objects -------------------------------------------------------------
const shortName = (s) => s.replace(/\.(esp|esm|esl)$/i, '');

function buildKey() {
  const key = $('key');
  if (!S.overlay.key || !S.data) { key.hidden = true; return; }
  key.hidden = false;
  let rows;
  if (S.data.diff) {
    const counts = {};
    for (const r of S.visible) if (r.d) counts[r.d] = (counts[r.d] || 0) + 1;
    rows = Object.keys(DIFF_COLORS).filter((k) => counts[k]).map((k) =>
      `<div class="row" title="${esc(DIFF_TEXT[k])}"><span class="sw" style="background:#${DIFF_COLORS[k].getHexString()}"></span><span class="t">${k}</span><span class="n">${counts[k]}</span></div>`);
    key.innerHTML = `<div class="more">${esc(shortName(S.data.diff.plugin))}</div>` + rows.join('');
    return;
  }
  const counts = new Map();
  for (const r of S.visible) counts.set(colorIdx(r), (counts.get(colorIdx(r)) || 0) + 1);
  const order = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
  const top = order.slice(0, 10);
  rows = top.map((i) => `<div class="row" data-i="${i}" title="${esc(S.data.plugins[i].display)}
click: show only this plugin (again: all)">
    <span class="sw" style="background:#${S.colors[i].getHexString()}"></span><span class="t">${esc(shortName(S.data.plugins[i].display))}</span><span class="n">${counts.get(i)}</span></div>`);
  const more = order.length - top.length;
  key.innerHTML = rows.join('') + (more > 0 ? `<div class="more">+ ${more} more in the legend</div>` : '') +
    (S.hidden.size ? `<div class="more">${S.hidden.size} plugin(s) hidden</div>` : '');
}
$('key').addEventListener('click', (e) => {
  const row = e.target.closest('[data-i]');
  if (!row) return;
  const i = +row.dataset.i;
  const present = new Set(S.data.refs.map(colorIdx));
  const solo = [...present].every((j) => j === i || S.hidden.has(j)) && !S.hidden.has(i);
  S.hidden = solo ? new Set() : new Set([...present].filter((j) => j !== i));
  buildLegend();
  rebuild();
});

// a cell of the worldspace grid: 4096 units, its terrain 33 x 33 points 128 apart
const CELL = 4096, CELL_STEP = 128;

const NAME_MAX = 40;
const GROUP_PX = 150;   // grouped names: objects of one plugin this close on screen share one name
const DISABLED_RED = new THREE.Color('#ff5a5a');   // names of objects off at the start
const namePool = [];
const nv = new THREE.Vector3();

function nameEl(n) {
  let el = namePool[n];
  if (!el) { el = document.createElement('div'); $('objlabels').append(el); namePool.push(el); }
  return el;
}

function placeNames(w, h) {
  if (!S.overlay.names || !S.data) { namePool.forEach((el) => { el.style.display = 'none'; }); return; }
  const t = controls.target;
  const near = [];
  for (const r of S.visible) {
    const dx = r.c[0] - O.x - t.x, dy = r.c[1] - O.y - t.y, dz = r.c[2] - O.z - t.z;
    near.push([dx * dx + dy * dy + dz * dz, r]);
  }
  near.sort((a, b) => a[0] - b[0]);
  const colorOf = (r) => {
    const i = colorIdx(r);
    if (offAtStart(r) && !S.data.diff) return DISABLED_RED;
    return S.data.diff ? (r.d ? DIFF_COLORS[r.d] : GRAY) : (S.colors[i] || GRAY);
  };
  // initially disabled refs get their own labels: a red ✕ and the name in red
  const offAtStart = (r) => (r.st !== 'enabled' && r.st !== 'unknown') || previewOff(r);
  const textOf = (r) => (offAtStart(r) ? '✕ ' : '') + shortName(pluginName(colorIdx(r))) + (S.data.diff && r.d ? ` · ${r.d}` : '');
  // where each object is on screen, nearest the orbit point first
  const spots = [];
  for (const [, r] of near) {
    nv.set(r.c[0] - O.x, r.c[1] - O.y, r.c[2] - O.z + Math.max(...r.h) * 0.6).project(camera);
    if (nv.z > 1 || Math.abs(nv.x) > 1 || Math.abs(nv.y) > 1) continue;
    spots.push([r, (nv.x + 1) / 2 * w, (1 - nv.y) / 2 * h]);
  }
  let labels;   // [x, y, text, colour, count]
  if (S.overlay.group) {
    // one name per plugin (per diff kind) for objects close together: a group starts at the nearest
    // object and takes the same plugin's objects within GROUP_PX; its name sits at their middle
    const groupsBy = new Map();
    for (const [r, x, y] of spots) {
      const key = textOf(r);
      const list = groupsBy.get(key) || [];
      if (!groupsBy.has(key)) groupsBy.set(key, list);
      const g = list.find((g) => Math.hypot(g.x0 - x, g.y0 - y) < GROUP_PX);
      if (g) { g.n++; g.sx += x; g.sy += y; }
      else list.push({ x0: x, y0: y, sx: x, sy: y, n: 1, r, order: spots.length });
    }
    labels = [];
    for (const [text, list] of groupsBy) for (const g of list) labels.push([g.sx / g.n, g.sy / g.n, text, colorOf(g.r), g.n]);
    labels.sort((a, b) => b[4] - a[4]);   // big groups first, so they win a crowded spot
  } else {
    labels = spots.map(([r, x, y]) => [x, y, textOf(r), colorOf(r), 1]);
  }
  let n = 0;
  const taken = [];   // screen spots already labelled: overlapping labels are skipped
  for (const [sx, sy, text, c, count] of labels) {
    if (n >= NAME_MAX) break;
    if (taken.some(([x, y]) => Math.abs(x - sx) < 110 && Math.abs(y - sy) < 16)) continue;
    taken.push([sx, sy]);
    const el = nameEl(n);
    el.innerHTML = esc(text) + (count > 1 ? `<span class="cnt">${count}</span>` : '');
    el.classList.toggle('grp', count > 1);
    el.classList.toggle('off', text.startsWith('✕'));
    el.style.color = '#' + c.getHexString();
    el.style.display = '';
    el.style.transform = `translate(-50%,-100%) translate(${sx}px, ${sy}px)`;
    n++;
  }
  for (let k = n; k < namePool.length; k++) namePool[k].style.display = 'none';
}
$('show-key').onchange = (e) => { S.overlay.key = e.target.checked; buildKey(); };
$('show-names').onchange = (e) => { S.overlay.names = e.target.checked; };
$('names-mode').onchange = (e) => { S.overlay.group = e.target.value === 'group'; if (!S.overlay.names) { S.overlay.names = $('show-names').checked = true; } };

// ---- helpers ---------------------------------------------------------------------------------------
function status(msg, err = false) {
  const s = $('status');
  s.textContent = msg;
  s.className = err ? 'err' : '';
}

async function api(path, opts) {
  const res = await fetch(path, { ...opts, headers: { 'X-WV': '1', ...opts?.headers } });   // the server's sign of its own page
  const j = await res.json();
  if (!res.ok) throw new Error(j.error || res.statusText);
  return j;
}

function copy(text, el) {
  navigator.clipboard.writeText(text);
  if (el) { el.classList.add('copied'); setTimeout(() => el.classList.remove('copied'), 600); }
  status(`copied: ${text.length > 80 ? text.slice(0, 80) + '…' : text}`);
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// Stable colours: a plugin's hue comes from its name; near collisions in one scene are pushed apart.
function assignColors(plugins, counts) {
  const order = plugins.map((p, i) => i).sort((a, b) => counts[b] - counts[a]);
  const used = [];
  const colors = [];
  for (const i of order) {   // colours already given in this session stay
    const c = S.colorCache.get(plugins[i].name);
    if (c) { colors[i] = c; const hsl = {}; c.getHSL(hsl); used.push([hsl.h * 360, hsl.l]); }
  }
  for (const i of order) {
    if (colors[i]) continue;
    const p = plugins[i];
    if (p.vanilla) { colors[i] = new THREE.Color('#8e8e8e'); continue; }
    if (p.generated) { colors[i] = new THREE.Color('#5c5c5c'); continue; }
    let hue = (hash(p.name) % 360);
    let light = 0.55, tries = 0;
    const clash = (h, l) => used.some(([uh, ul]) => Math.min(Math.abs(uh - h), 360 - Math.abs(uh - h)) < 22 && Math.abs(ul - l) < 0.12);
    while (clash(hue, light) && tries < 40) {
      hue = (hue + 137.5) % 360;
      if (++tries % 8 === 0) light = light === 0.55 ? 0.4 : light === 0.4 ? 0.7 : 0.55;
    }
    used.push([hue, light]);
    colors[i] = new THREE.Color().setHSL(hue / 360, 0.75, light);
  }
  plugins.forEach((p, i) => S.colorCache.set(p.name, colors[i]));
  return colors;
}

const colorIdx = (r) => r[S.colorMode];
// Colouring by "placed by", refs that generated plugins add (DynDOLOD glow copies, ...) start hidden.
const defaultHidden = () => new Set(S.colorMode === 'p' ? S.data.plugins.map((p, i) => p.generated ? i : -1).filter((i) => i >= 0) : []);
const pluginName = (i) => S.data.plugins[i]?.display ?? '?';

// ---- filtering -----------------------------------------------------------------------------------
// the mesh a ref uses: a geometry, null (nothing visible), or undefined (no model, or not loaded/found)
const meshOf = (r) => (r.m === undefined ? undefined : meshGeo.get(S.data.models[r.m]));

// clip partners passing the filters, as [key, depth, source]: source 'mesh' (measured on the real
// shapes), 'box' (bounds only: no mesh for one side) or 'pending' (mesh check not done yet)
// how much a problem matters (static/severity.js; classes come from the server as r.cls)
const pairSeverity = (r, o, d) => clipSeverity(r.cls, o.cls, d, sizeOf(r.h), sizeOf(o.h), r.bt === 'DOOR' || o.bt === 'DOOR');
const groundSev = (r) => (r.ground ? groundSeverity(r.cls, Math.max(r.ground.lift, r.ground.sink)) : 0);
const floatSev = (r) => (r.float ? floatSeverity(r.cls) : 0);
const MULTI_SEV = LOW;   // two plugins moving the same ref: mostly patches doing their job
const sevChip = (v) => `<span class="sev sev${v}" title="${SEV_NAMES[v]} severity">${SEV_NAMES[v][0].toUpperCase()}</span>`;
// the highest severity among an object's problems that are switched on
// preview: refs in the disable list count as disabled at start (drawn as ghosts, no problems of their own,
// and gone as the other side of a clip)
const previewOff = (r) => S.plist.preview && S.plist.keys.has(r.k);

function refSeverity(r) {
  if (previewOff(r)) return 0;
  let v = 0;
  if (S.prob.clip) for (const p of clipPairs(r)) v = Math.max(v, p[4]);
  if (S.prob.ground) v = Math.max(v, groundSev(r));
  if (S.prob.float) v = Math.max(v, floatSev(r));
  if (S.prob.multi && r.multimove) v = Math.max(v, MULTI_SEV);
  return v >= S.prob.sev ? v : 0;
}

function clipPairs(r) {
  if (!r.clip || previewOff(r)) return [];
  const out = [];
  for (const [k, boxDepth] of r.clip) {
    const o = S.byKey.get(k);
    if (!o || previewOff(o)) continue;
    if (S.prob.nat && (r.nat || o.nat)) continue;
    const { a, b } = S.prob;
    if (a >= 0 && b >= 0 && !((r.lr === a && o.lr === b) || (r.lr === b && o.lr === a))) continue;
    if ((a >= 0) !== (b >= 0)) { const x = a >= 0 ? a : b; if (r.lr !== x && o.lr !== x) continue; }
    let d = boxDepth, src = 'box';
    if (S.prob.mesh) {
      const res = meshClip.get(pairKey(r.k, k));
      if (res) {
        if (!res.n) continue;          // the shapes don't cross: the boxes only overlapped
        d = Math.round(res.d);
        src = 'mesh';
      } else if (meshOf(r) !== undefined && meshOf(o) !== undefined) src = 'pending';
    }
    if (d < S.prob.depth) continue;
    const sev = pairSeverity(r, o, d);
    if (sev < S.prob.sev) continue;
    const fine = fineMark(r, o);
    if (fine === 'fine' && S.prob.hideFine) continue;
    out.push([k, d, src, fine, sev]);
  }
  return out;
}

// ---- clips marked fine ---------------------------------------------------------------------------------
// A mark holds both refs' base and position when it was made; once either has moved or changed base
// it no longer applies ('stale') and the clip shows again.
const samePos = (p, q) => p && q && p.every((v, i) => Math.abs(v - q[i]) < 2);
function fineMark(r, o) {
  const m = S.reviewed?.[pairKey(r.k, o.k)];
  if (!m) return null;
  for (const x of [r, o]) {
    const was = m.refs?.[x.k];
    if (!was || was.base !== (x.b || x.bt) || !samePos(was.pos, x.pos)) return 'stale';
  }
  return 'fine';
}

async function setFine(ka, kb, on) {
  const r = S.byKey.get(ka), o = S.byKey.get(kb);
  const pair = pairKey(ka, kb);
  let body;
  if (on) {
    if (!r || !o) return;
    const side = (x) => ({ id: x.id, base: x.b || x.bt, pos: x.pos, plugin: pluginName(x.lr) });
    const c = (r.clip || []).find(([k]) => k === kb);
    const res = meshClip.get(pair);
    body = { pair, mark: { refs: { [ka]: side(r), [kb]: side(o) }, depth: res?.n ? Math.round(res.d) : c?.[1], src: res ? 'mesh' : 'box' } };
  } else body = { pair, remove: true };
  try {
    S.reviewed = await api('/api/reviewed', { method: 'POST', body: JSON.stringify(body) });
  } catch (e) { status(e.message, true); return; }
  status(on ? `marked fine: ${r.b || r.id} × ${o.b || o.id}` : 'mark removed');
  rebuild();
  // refresh what the panel shows
  const h = $('panel').hidden ? '' : $('panel-body').querySelector('h3')?.textContent;
  if (h === 'Problems') $('list-problems').click();
  if (S.selected && !$('details').hidden) select(S.selected);
}

// the clips of r that are marked fine and so hidden: [partner key, mark]
function hiddenFine(r) {
  return (r.clip || []).map(([k]) => S.byKey.get(k)).filter((o) => o && fineMark(r, o) === 'fine')
    .map((o) => [o.k, S.reviewed[pairKey(r.k, o.k)]]);
}
const fineBtn = (ka, kb) => `<button class="mini" data-fine="${esc(ka)}|${esc(kb)}" title="This clip is intended or doesn't show: hide it from now on (kept between sessions; comes back if either object moves)">fine</button>`;
const unfineBtn = (ka, kb) => `<button class="mini" data-unfine="${esc(ka)}|${esc(kb)}">undo</button>`;

function placed(r) {
  let p = placedCache.get(r.k);
  if (!p) {
    const g = meshOf(r);
    const v = placeVertices(g, meshMatrix(r, new THREE.Matrix4()).elements);
    p = { v, idx: g.index.array, b: bounds(v) };
    placedCache.set(r.k, p);
  }
  return p;
}

// check every box clip pair of the scene on the real meshes, in a worker so the view stays smooth
const clipWorker = new Worker(new URL('./clipworker.js', import.meta.url), { type: 'module' });
const sentModels = new Set();
let clipJob = null;   // { token, total, done, crossing, t0, lastDraw }

function runMeshClips() {
  if (!S.data || !S.prob.mesh) return;
  const token = ++clipRun;
  const pairs = [], models = {};
  const m = new THREE.Matrix4();
  const todo = [];
  for (const r of S.data.refs) for (const [k] of r.clip || []) {
    if (r.k > k) continue;
    const o = S.byKey.get(k);
    if (!o || meshClip.has(pairKey(r.k, k))) continue;
    const ga = meshOf(r), gb = meshOf(o);
    if (ga === undefined || gb === undefined) continue;
    if (ga === null || gb === null) { meshClip.set(pairKey(r.k, k), { n: 0, d: 0 }); continue; }
    todo.push([r, o, r.nat || o.nat ? 1 : 0]);
  }
  if (!todo.length) { clipWorker.postMessage({ type: 'cancel' }); return; }
  todo.sort((x, y) => x[2] - y[2]);   // rocks and trees last
  for (const [r, o] of todo) {
    for (const x of [r, o]) {
      const path = S.data.models[x.m];
      if (!sentModels.has(path)) {
        const g = meshOf(x);
        models[path] = { pos: g.attributes.position.array, idx: g.index.array };
        sentModels.add(path);
      }
    }
    pairs.push([pairKey(r.k, o.k), r.k, S.data.models[r.m], Array.from(meshMatrix(r, m).elements),
      o.k, S.data.models[o.m], Array.from(meshMatrix(o, m).elements)]);
  }
  if (Object.keys(models).length) clipWorker.postMessage({ type: 'models', models });
  clipJob = { token, total: pairs.length, done: 0, crossing: 0, lastDraw: performance.now() };
  clipWorker.postMessage({ type: 'check', token, pairs });
  status(`checking clips on the real meshes 0/${pairs.length}…`);
}

clipWorker.onmessage = (e) => {
  const m = e.data;
  const job = clipJob;
  if (!job || m.token !== job.token || m.token !== clipRun) return;   // an older scene's answer
  if (m.type === 'results') {
    for (const [pk, n, d, partial] of m.items) {
      meshClip.set(pk, partial ? { n, d, partial } : { n, d });
      if (n) job.crossing++;
    }
    job.done += m.items.length;
    const now = performance.now();
    if (now - job.lastDraw > 1500) { job.lastDraw = now; if (S.prob.on) rebuild(); else updateCounts(); }
    status(`checking clips on the real meshes ${job.done}/${job.total}…`);
  } else if (m.type === 'done') {
    clipJob = null;
    rebuild();
    status(`clip check on meshes: ${job.crossing} of ${job.total} box clips really cross (${(m.ms / 1000).toFixed(1)}s)`);
    if (S.selected && !$('details').hidden) select(S.selected);
  }
};

// the ground under it moved after the plugin that positioned it (server: wv/ground.py)
function groundText(r, html = true) {
  const g = r.ground;
  if (!g) return '';
  const name = (i) => (html ? `<b>${esc(pluginName(i))}</b>` : pluginName(i));
  const by = g.by.map(([i, d]) => `${name(i)} ${d > 0 ? 'raised' : 'lowered'} the ground ${Math.abs(d)}`).join(', ') || 'a later plugin changed the ground';
  return g.lift >= g.sink
    ? `hangs up to ${g.lift} above the ground: ${by} after ${name(g.seen)} put it there`
    : `sunk ${g.sink} deeper: ${by} after ${name(g.seen)} put it there`;
}
const groundShort = (r) => (r.ground.lift >= r.ground.sink ? `lifted ${r.ground.lift}` : `sunk ${r.ground.sink}`);

function problemOf(r) {
  if (previewOff(r)) return null;
  if (S.prob.clip && clipPairs(r).length) return 'clip';
  if (S.prob.ground && r.ground && groundSev(r) >= S.prob.sev) return 'ground';
  if (S.prob.float && r.float && floatSev(r) >= S.prob.sev) return 'float';
  if (S.prob.multi && r.multimove && MULTI_SEV >= S.prob.sev) return 'multi';
  return null;
}

// 'solid', 'ghost' or null (hidden)
function drawMode(r) {
  if (!S.show[r.kind]) return null;
  if (S.data.diff) {
    if (r.d ? !S.diffShow[r.d] : S.diffShow.rest === 'hide') return null;
    if (r.d === 'disabled' || r.d === 'deleted') return 'ghost';   // what the plugin takes away
  }
  if (S.hidden.has(colorIdx(r))) return null;
  const natMode = r.plant ? S.plant : r.nat ? S.nat : 'solid';
  if (natMode === 'hidden') return null;
  const shape = natMode === 'outline' ? 'ghost' : 'solid';
  if (previewOff(r)) return S.dis.hideAll || !S.dis.ghost ? null : 'ghost';
  if (r.st === 'enabled' || r.st === 'unknown') return shape;
  if (S.dis.hideAll || !S.dis[r.st]) return null;
  return S.dis.ghost ? 'ghost' : shape;
}

// ---- building the 3D scene ----------------------------------------------------------------------------
const O = new THREE.Vector3();   // scene origin
const m4 = new THREE.Matrix4();

function refMatrix(r, out) {
  const R = r.r, h = r.h;
  const sx = 2 * h[0], sy = 2 * h[1], sz = 2 * h[2];
  out.set(
    R[0] * sx, R[1] * sy, R[2] * sz, r.c[0] - O.x,
    R[3] * sx, R[4] * sy, R[5] * sz, r.c[1] - O.y,
    R[6] * sx, R[7] * sy, R[8] * sz, r.c[2] - O.z,
    0, 0, 0, 1);
  return out;
}

const CORNERS = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
const EDGES = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];

function corners(r) {
  const R = r.r, h = r.h;
  return CORNERS.map(([a, b, c]) => new THREE.Vector3(
    r.c[0] - O.x + R[0] * a * h[0] + R[1] * b * h[1] + R[2] * c * h[2],
    r.c[1] - O.y + R[3] * a * h[0] + R[4] * b * h[1] + R[5] * c * h[2],
    r.c[2] - O.z + R[6] * a * h[0] + R[7] * b * h[1] + R[8] * c * h[2]));
}

function edgeLines(refs, colorFn, material) {
  const pos = new Float32Array(refs.length * 24 * 3);
  const col = new Float32Array(refs.length * 24 * 3);
  let n = 0;
  for (const r of refs) {
    const cs = corners(r);
    const c = colorFn(r);
    for (const e of EDGES) {
      pos[n * 3] = cs[e].x; pos[n * 3 + 1] = cs[e].y; pos[n * 3 + 2] = cs[e].z;
      col[n * 3] = c.r; col[n * 3 + 1] = c.g; col[n * 3 + 2] = c.b;
      n++;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return new THREE.LineSegments(g, material);
}

function disposeGroup(g) {
  for (const o of [...g.children]) {
    g.remove(o);
    if (!o.geometry?.userData.keep) o.geometry?.dispose();
    o.material?.dispose?.();
  }
}

const GRAY = new THREE.Color('#b9bcc2');
// the colour the CK draws a marker mesh in, by its file name
const CK_COLORS = [
  ['markerxheading', '#e8322a'], ['marker_idle', '#3f6fff'], ['markerx', '#ff8a1e'],
  ['marker_light', '#ffd84a'], ['marker_sound', '#3fc46a'],
];
function ckColor(path) {
  const name = path.toLowerCase().split(/[\\/]/).pop();
  const hit = CK_COLORS.find(([k]) => name.startsWith(k));
  return new THREE.Color(hit ? hit[1] : '#c45cff');
}

function refColor(r, prob) {
  if (S.data.diff) return r.d ? DIFF_COLORS[r.d] : GRAY.clone().lerp(new THREE.Color('#ffffff'), 0.3);
  const ck = S.ckColors ? geoOf(r)?.userData?.ck : undefined;
  const c = ck || S.colors[colorIdx(r)] || GRAY;
  if (S.prob.on && !prob) return c.clone().lerp(GRAY, 0.8);
  return c;
}

// the geometry a ref is drawn with: a cached mesh, null (model has nothing visible), undefined (a box)
function geoOf(r) {
  if (S.shape !== 'meshes') return undefined;
  if (r.kind === 'actor') return humanLike(r) ? HUMAN : CREATURE;
  if (r.m === undefined) return undefined;
  return meshGeo.get(S.data.models[r.m]);
}

function meshMatrix(r, out) {
  const R = r.r, s = r.s;
  out.set(
    R[0] * s, R[1] * s, R[2] * s, r.pos[0] - O.x,
    R[3] * s, R[4] * s, R[5] * s, r.pos[1] - O.y,
    R[6] * s, R[7] * s, R[8] * s, r.pos[2] - O.z,
    0, 0, 0, 1);
  return out;
}

function addInstanced(geo, refs, mat, matrixFn, probs) {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(refs.length, 1));
  m.count = refs.length;
  refs.forEach((r, i) => {
    m.setMatrixAt(i, matrixFn(r, m4));
    m.setColorAt(i, refColor(r, probs.get(r)));
  });
  m.userData.refs = refs;
  if (m.instanceColor) m.instanceColor.needsUpdate = true;
  m.computeBoundingSphere();
  groups.objects.add(m);
  return m;
}

function buildObjects() {
  disposeGroup(groups.objects);
  const solid = [], ghost = [];
  for (const r of S.data.refs) {
    const m = drawMode(r);
    if (m === 'solid') solid.push(r); else if (m === 'ghost') ghost.push(r);
  }
  const probs = new Map(solid.concat(ghost).map((r) => [r, S.prob.on ? problemOf(r) : null]));

  const op = S.boxOpacity;
  const solidMat = new THREE.MeshLambertMaterial({ color: 0xffffff, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    transparent: op < 1, opacity: op, depthWrite: op >= 1 });
  const ghostMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.12, depthWrite: false });
  // one-sided, as the game draws them (back faces are culled there too)
  const meshMat = new THREE.MeshLambertMaterial({ color: 0xffffff,
    transparent: op < 1, opacity: op, depthWrite: op >= 1 });
  const meshGhostMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false });
  // marker meshes: see-through and two-sided, as the CK draws them
  const markerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide });

  // refs with a loaded mesh go into one instanced mesh per model; the rest are boxes
  const boxes = { solid: [], ghost: [] };
  const byModel = new Map();   // geometry -> { solid: [], ghost: [] }
  for (const [kind, list] of [['solid', solid], ['ghost', ghost]]) {
    for (const r of list) {
      const g = geoOf(r);
      if (g === undefined) { boxes[kind].push(r); continue; }
      if (g === null) continue;   // the model has nothing to draw (invisible furniture, hidden parts)
      if (!byModel.has(g)) byModel.set(g, { solid: [], ghost: [] });
      byModel.get(g)[kind].push(r);
    }
  }
  addInstanced(unitBox, boxes.solid, solidMat, refMatrix, probs);
  addInstanced(unitBox, boxes.ghost, ghostMat, refMatrix, probs);
  for (const [g, lists] of byModel) {
    const place = g === CREATURE ? refMatrix : meshMatrix;   // the creature figure fills the bounds
    if (lists.solid.length) addInstanced(g, lists.solid, g.userData?.editor ? markerMat : meshMat, place, probs);
    if (lists.ghost.length) addInstanced(g, lists.ghost, meshGhostMat, place, probs);
  }

  const edgeColor = (r) => {
    const p = probs.get(r);
    if (p) return PROB_COLORS[p];
    return refColor(r, false).clone().multiplyScalar(0.55);
  };
  // outlines: every box; for meshes only the see-through ones and those with a problem
  const meshed = (r) => geoOf(r) !== undefined;
  const solidEdges = boxes.solid.concat(solid.filter((r) => meshed(r) && probs.get(r)));
  const ghostEdges = boxes.ghost.concat(ghost.filter((r) => meshed(r) && (probs.get(r) || r.st !== 'enabled' || previewOff(r))));
  groups.objects.add(edgeLines(solidEdges, edgeColor, new THREE.LineBasicMaterial({ vertexColors: true })));
  groups.objects.add(edgeLines(ghostEdges, (r) => probs.get(r) ? PROB_COLORS[probs.get(r)] : refColor(r, false),
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.7 })));
  if (S.data.diff && S.diffShow.moved) buildMoveGhosts(solid.concat(ghost));
  S.visible = solid.concat(ghost);
  buildKey();
  updateCounts(solid.length, ghost.length);
}

// fetch the meshes of the scene's models that are not loaded yet, then draw them
// fetch models into meshGeo / meshMissing, 40 at a time; onChunk(done, total) after each chunk
// (returning false stops). Returns the number of triangles loaded, or null on an error.
async function fetchModels(want, onChunk) {
  const CHUNK = 40;
  let tris = 0;
  for (let i = 0; i < want.length; i += CHUNK) {
    const part = want.slice(i, i + CHUNK);
    let buf;
    try {
      const res = await fetch('/api/meshes', { method: 'POST', headers: { 'X-WV': '1' }, body: JSON.stringify({ m: part }) });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      buf = await res.arrayBuffer();
    } catch (e) {
      status(`meshes: ${e.message}`, true);
      return null;
    }
    const dv = new DataView(buf);
    let o = 0;
    for (const path of part) {
      const nv = dv.getUint32(o, true), nt = dv.getUint32(o + 4, true), flags = dv.getUint32(o + 8, true);
      o += 12;
      if (flags & 2) { meshMissing.add(path); continue; }
      if (!nv || !nt) { meshGeo.set(path, null); continue; }
      const pos = new Float32Array(buf, o, nv * 3);
      o += nv * 12;
      const wide = flags & 1;
      const idx = wide ? new Uint32Array(buf, o, nt * 3) : new Uint16Array(buf, o, nt * 3);
      o += nt * 3 * (wide ? 4 : 2);
      o += (4 - (o % 4)) % 4;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      g.userData.keep = true;
      g.userData.editor = !!(flags & 4);   // a marker mesh the CK draws (idle, heading, light, sound)
      if (g.userData.editor) g.userData.ck = ckColor(path);
      meshGeo.set(path, g);
      tris += nt;
    }
    if (onChunk && onChunk(Math.min(i + CHUNK, want.length), want.length) === false) return tris;
  }
  return tris;
}

async function loadMeshes() {
  if (S.shape !== 'meshes' || !S.data) return;
  const want = S.data.models.filter((m) => !meshGeo.has(m) && !meshMissing.has(m));
  if (!want.length) { runMeshClips(); return; }
  const token = ++meshLoading;
  status(`loading meshes 0/${want.length}…`);
  const tris = await fetchModels(want, (done, total) => {
    if (token !== meshLoading) return false;   // a newer scene took over
    rebuild();
    status(`loading meshes ${done}/${total}…`);
  });
  if (tris === null || token !== meshLoading) return;
  status(`${want.length} models loaded (${tris.toLocaleString()} triangles)`);
  runMeshClips();
}

// where the plugin moved refs from: an outline of the old box and a line to the new one
function buildMoveGhosts(shown) {
  const moved = shown.filter((r) => r.from);
  const old = moved.map((r) => r.from).concat(S.data.diff.moved_out);
  if (!old.length) return;
  const blue = DIFF_COLORS.moved;
  groups.objects.add(edgeLines(old, () => blue, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45 })));
  const pts = [];
  for (const r of moved) pts.push(r.from.c[0] - O.x, r.from.c[1] - O.y, r.from.c[2] - O.z, r.c[0] - O.x, r.c[1] - O.y, r.c[2] - O.z);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
  groups.objects.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: blue, transparent: true, opacity: 0.8 })));
}

// terrain height at a world x, y from the scene's cells (33 x 33 points, 128 apart), or null outside them
let cellIndex = null;
function groundAt(x, y) {
  if (!S.data) return null;
  if (!cellIndex || cellIndex.data !== S.data) {
    cellIndex = { data: S.data, m: new Map(S.data.cells.map((c) => [c.gx + ',' + c.gy, c])) };
  }
  const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
  const c = cellIndex.m.get(gx + ',' + gy);
  if (!c) return null;
  const fx = (x - gx * CELL) / CELL_STEP, fy = (y - gy * CELL) / CELL_STEP;
  const k = Math.min(31, Math.floor(fx)), r = Math.min(31, Math.floor(fy));
  const u = fx - k, v = fy - r, H = c.heights, i = r * 33 + k;
  return H[i] * (1 - u) * (1 - v) + H[i + 1] * u * (1 - v) + H[i + 33] * (1 - u) * v + H[i + 34] * u * v;
}

// the top and bottom of a ref's box, in world z
function zRange(r) {
  const zs = corners(r).map((p) => p.z + O.z);
  return [Math.min(...zs), Math.max(...zs)];
}

// how a ref sits against the terrain: 'under' (all of it below the ground), 'above' (its bottom well over
// the ground) or null, with the distance
const GROUND_TIP_MIN = 64;
function groundSide(r) {
  const g = groundAt(r.c[0], r.c[1]);
  if (g === null) return null;
  const [lo, hi] = zRange(r);
  if (hi < g - 8) return { side: 'under', d: Math.round(g - hi), g };
  if (lo > g + GROUND_TIP_MIN) return { side: 'above', d: Math.round(lo - g), g };
  return null;
}

// keep the camera out of the ground: raise it to 300 above the terrain under it
function cameraAboveGround() {
  const g = groundAt(camera.position.x + O.x, camera.position.y + O.y);
  if (g === null) return;
  const z = g + 300 - O.z;
  if (camera.position.z < z) camera.position.z = z;
}

function buildTerrain() {
  invalidate();
  disposeGroup(groups.terrain);
  disposeGroup(groups.grid);
  $('labels').innerHTML = '';
  cellLabels = [];
  const N = 33, STEP = CELL_STEP;
  const base = new THREE.Color('#b8b2a6');
  for (const cell of S.data.cells) {
    const pos = new Float32Array(N * N * 3), col = new Float32Array(N * N * 3);
    const tint = S.terrain.tint && !S.data.plugins[cell.winner].vanilla ? S.colors[cell.winner] : null;
    const c = tint ? base.clone().lerp(tint, 0.45) : base;
    for (let r = 0; r < N; r++) for (let k = 0; k < N; k++) {
      const i = r * N + k;
      pos[i * 3] = cell.gx * CELL + k * STEP - O.x;
      pos[i * 3 + 1] = cell.gy * CELL + r * STEP - O.y;
      pos[i * 3 + 2] = cell.heights[i] - O.z;
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    const idx = [];
    for (let r = 0; r < N - 1; r++) for (let k = 0; k < N - 1; k++) {
      const a = r * N + k, b = a + 1, d = a + N, e = d + 1;
      idx.push(a, b, e, a, e, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const op = S.terrain.opacity;
    const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({
      vertexColors: true, transparent: op < 1, opacity: op, depthWrite: op >= 1, side: THREE.DoubleSide }));
    mesh.userData.cell = cell;
    groups.terrain.add(mesh);

    // cell border (south and west edges; neighbours draw the rest) and a label
    const line = [];
    const at = (r, k) => [pos[(r * N + k) * 3], pos[(r * N + k) * 3 + 1], pos[(r * N + k) * 3 + 2] + 6];
    for (let k = 0; k < N - 1; k++) line.push(...at(0, k), ...at(0, k + 1));
    for (let r = 0; r < N - 1; r++) line.push(...at(r, 0), ...at(r + 1, 0));
    for (let k = 0; k < N - 1; k++) line.push(...at(N - 1, k), ...at(N - 1, k + 1));
    for (let r = 0; r < N - 1; r++) line.push(...at(r, N - 1), ...at(r + 1, N - 1));
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(line), 3));
    groups.grid.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x30343c, transparent: true, opacity: 0.6 })));
    const el = document.createElement('div');
    el.textContent = `${cell.gx}, ${cell.gy}${cell.edid ? ' ' + cell.edid : ''}`;
    $('labels').append(el);
    const mid = 16 * N + 16;
    cellLabels.push({ el, pos: new THREE.Vector3(pos[mid * 3], pos[mid * 3 + 1], pos[mid * 3 + 2] + 40) });
  }
  groups.terrain.visible = S.terrain.on;
  groups.grid.visible = S.terrain.grid;
}

function buildSelection() {
  invalidate();
  disposeGroup(groups.overlay);
  updatePickCount();
  const onTop = () => new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true });
  if (S.plist.show && S.plist.items.length) {
    const inList = S.plist.items.map((i) => S.byKey.get(i.k)).filter(Boolean);
    if (inList.length) {
      const l = edgeLines(inList, () => PLIST_COLOR, onTop());
      l.renderOrder = 8;
      groups.overlay.add(l);
    }
  }
  const more = [...S.picked].map((k) => S.byKey.get(k)).filter((o) => o && o !== S.selected);
  if (more.length) {
    const l = edgeLines(more, () => new THREE.Color('#ffd24a'), onTop());
    l.renderOrder = 10;
    groups.overlay.add(l);
  }
  const r = S.selected;
  if (!r) return;
  const sel = edgeLines([r], () => new THREE.Color('#ffd24a'), onTop());
  sel.renderOrder = 10;
  groups.overlay.add(sel);
  // under the ground or high above it: a line down (or up) to the surface, drawn over everything
  const gs = groundTipOf(r);
  if (gs) {
    const [lo, hi] = zRange(r);
    const from = gs.side === 'under' ? hi : lo;
    const g = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(r.c[0] - O.x, r.c[1] - O.y, from - O.z), new THREE.Vector3(r.c[0] - O.x, r.c[1] - O.y, gs.g - O.z)]);
    const line = new THREE.Line(g, new THREE.LineDashedMaterial({ color: gs.side === 'under' ? 0xff9b5a : 0xffd24a, dashSize: 16, gapSize: 10, depthTest: false, transparent: true }));
    line.computeLineDistances();
    line.renderOrder = 10;
    groups.overlay.add(line);
  }
  const partners = clipPairs(r).map(([k]) => S.byKey.get(k)).filter(Boolean);
  if (partners.length) {
    const l = edgeLines(partners, () => PROB_COLORS.clip, onTop());
    l.renderOrder = 9;
    groups.overlay.add(l);
  }
  // where the shapes cross: points drawn over everything
  if (S.prob.mesh && meshOf(r)) {
    const pts = [];
    for (const o of partners) {
      if (!meshOf(o)) continue;
      const a = placed(r), b = placed(o);
      checkPair(a.v, a.idx, a.b, b.v, b.idx, b.b, pts);
    }
    if (pts.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
      const p = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xfff23a, size: 4, sizeAttenuation: false, depthTest: false, transparent: true }));
      p.renderOrder = 11;
      groups.overlay.add(p);
    }
  }
}

function rebuild() {
  invalidate();
  if (!S.data) return;
  buildObjects();
  buildNavmesh();
  buildSelection();
}

// ---- navmesh ------------------------------------------------------------------------------------------------
const NAV_BURIED = new THREE.Color('#ff2d2d'), NAV_OVER = new THREE.Color('#ff3df2');
const navSunk = (n) => n.buried.length === n.t.length / 3;   // all of it under the terrain: usually on purpose
const navShown = (n) => !S.hidden.has(colorIdx(n));

function navCenter(n) {
  if (!n._c) {
    const b = bounds3(n.v);
    n._c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
    n._r = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2;
  }
  return n._c;
}
function bounds3(v) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 3) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], v[i + k]); b[k + 3] = Math.max(b[k + 3], v[i + k]); }
  return b;
}

// one mesh per navmesh, coloured by plugin; buried and overlapping triangles in their own colours.
// Buried triangles are drawn again over everything, so they show through the terrain.
function buildNavmesh() {
  disposeGroup(groups.navmesh);
  if (!S.nav.on || !S.data) return;
  const lift = 4;   // just above the ground, as the CK draws it
  for (const n of S.data.navmeshes) {
    if (!navShown(n)) continue;
    const nt = n.t.length / 3;
    const buried = new Set(S.nav.buried ? n.buried : []), over = new Set(S.nav.overlap ? n.overlap_tris : []);
    const base = S.colors[colorIdx(n)] || GRAY;
    const pos = new Float32Array(nt * 9), col = new Float32Array(nt * 9), edge = [], under = [];
    for (let t = 0; t < nt; t++) {
      const c = buried.has(t) ? NAV_BURIED : over.has(t) ? NAV_OVER : base;
      for (let k = 0; k < 3; k++) {
        const i = n.t[t * 3 + k] * 3, o = t * 9 + k * 3;
        pos[o] = n.v[i] - O.x; pos[o + 1] = n.v[i + 1] - O.y; pos[o + 2] = n.v[i + 2] - O.z + lift;
        col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
      }
      for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) edge.push(...pos.slice(t * 9 + a * 3, t * 9 + a * 3 + 3), ...pos.slice(t * 9 + b * 3, t * 9 + b * 3 + 3));
      if (buried.has(t)) under.push(...pos.slice(t * 9, t * 9 + 9));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45,
      depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    mesh.userData.nav = n;
    mesh.renderOrder = 2;
    groups.navmesh.add(mesh);
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(edge), 3));
    const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: base.clone().multiplyScalar(0.6), transparent: true, opacity: 0.8 }));
    lines.renderOrder = 3;
    groups.navmesh.add(lines);
    if (under.length) {
      const ug = new THREE.BufferGeometry();
      ug.setAttribute('position', new THREE.BufferAttribute(new Float32Array(under), 3));
      const um = new THREE.Mesh(ug, new THREE.MeshBasicMaterial({ color: NAV_BURIED, transparent: true, opacity: 0.35,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
      um.renderOrder = 6;
      groups.navmesh.add(um);
    }
  }
  if (S.selNav && navShown(S.selNav)) {
    const n = S.selNav, e = [];
    for (let t = 0; t < n.t.length / 3; t++) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
      for (const k of [a, b]) { const i = n.t[t * 3 + k] * 3; e.push(n.v[i] - O.x, n.v[i + 1] - O.y, n.v[i + 2] - O.z + lift + 1); }
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(e), 3));
    const sel = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: 0xffd24a, depthTest: false, transparent: true }));
    sel.renderOrder = 12;
    groups.navmesh.add(sel);
  }
}

function navText(n) {
  const nt = n.t.length / 3;
  if (navSunk(n)) return 'all of it under the terrain (sunk; usually done on purpose, to retire a navmesh without deleting it)';
  const bits = [];
  if (n.buried.length) bits.push(`${n.buried.length} of ${nt} triangles under the terrain`);
  const over = Object.values(n.overlap).reduce((a, b) => a + b, 0);
  if (over) bits.push(`${over} triangles on top of another navmesh`);
  return bits.join(' · ');
}

function selectNav(n, focus = false) {
  S.selNav = n;
  S.selected = null;
  buildSelection();
  buildNavmesh();
  const nt = n.t.length / 3;
  const chain = [n.p, ...n.eds].map((i, j, a) => `<tr class="${j === a.length - 1 ? 'win' : ''}"><td>${j === a.length - 1 ? 'WIN' : ''}</td><td>${esc(pluginName(i))}${j === 0 ? ' <span class="muted">added it</span>' : ''}</td></tr>`).join('');
  const byK = new Map(S.data.navmeshes.map((x) => [x.k, x]));
  const overs = Object.entries(n.overlap).map(([k, c]) => {
    const o = byK.get(k);
    return `<div data-nav="${esc(k)}"><span class="id">${o ? o.id : ''}</span><span>${esc(o ? pluginName(o.p) : k)}${o && o.w !== o.p ? ` <span class="muted">won by ${esc(pluginName(o.w))}</span>` : ''}</span><span class="d">${c} tris</span></div>`;
  }).join('');
  const note = navText(n);
  openDetails(`
    <h3>Navmesh ${n.id}</h3>
    <div class="ids"><b>${n.id}</b> · ${esc(n.k)}</div>
    <div class="note">The CK shows only the navmesh that ends up loaded; this is which plugin it comes from.</div>
    <div class="btns">${btn('FormID', n.id)}${btn('Plugin:ID', n.k)}</div>
    <table>
      <tr><td>Cell</td><td>${n.cell ? n.cell.join(', ') : 'interior'}</td></tr>
      <tr><td>Added by</td><td>${esc(pluginName(n.p))}</td></tr>
      <tr><td>Winner</td><td>${esc(pluginName(n.w))}</td></tr>
      <tr><td>Triangles</td><td>${nt}</td></tr>
      <tr><td>Height</td><td>${(() => { const b = bounds3(n.v); return `z ${Math.round(b[2]).toLocaleString()} … ${Math.round(b[5]).toLocaleString()}`; })()}</td></tr>
      ${note ? `<tr><td>Check</td><td>${esc(note)}</td></tr>` : ''}
    </table>
    <h4>Who added and edited it</h4><table class="chain">${chain}</table>
    ${overs ? `<h4>Lies on top of</h4><div class="list">${overs}</div>` : ''}
  `);
  if (focus) {
    pushBack();
    const c = navCenter(n);
    const t = new THREE.Vector3(c[0] - O.x, c[1] - O.y, c[2] - O.z);
    // look down steeply: navmesh hugs the ground, and a shallow view of a buried one ends up inside a hill
    const off = camera.position.clone().sub(controls.target).setZ(0).normalize().multiplyScalar(0.5).setZ(1).setLength(Math.max(900, n._r * 2.5));
    controls.target.copy(t);
    camera.position.copy(t).add(off);
  }
}

// ---- legend and counts ------------------------------------------------------------------------------------
function updateCounts() {
  const refs = S.data.refs;
  const by = (f) => refs.filter(f).length;
  for (const k of ['object', 'actor', 'marker', 'light', 'fx']) $('n-' + k).textContent = by((r) => r.kind === k);
  $('n-nat').textContent = by((r) => r.nat && !r.plant);
  $('n-plant').textContent = by((r) => r.plant);
  for (const k of ['disabled', 'parent', 'parked', 'deleted']) $('n-' + k).textContent = by((r) => r.st === k);
  const shown = refs.filter((r) => drawMode(r) && !previewOff(r));
  $('n-clip').textContent = S.prob.clip ? shown.filter((r) => clipPairs(r).length).length : '';
  let fine = 0;
  for (const r of refs) for (const [k] of r.clip || []) if (r.k < k && S.byKey.get(k) && fineMark(r, S.byKey.get(k)) === 'fine') fine++;
  $('n-fine').textContent = fine || '';
  const navs = S.data.navmeshes || [];
  $('n-nav').textContent = navs.length || '';
  $('n-nav-buried').textContent = navs.filter((n) => n.buried.length && !navSunk(n)).length + ' + ' + navs.filter(navSunk).length + ' sunk';
  $('n-nav-overlap').textContent = navs.filter((n) => n.overlap_tris.length).length || '';
  $('n-float').textContent = shown.filter((r) => r.float && floatSev(r) >= S.prob.sev).length;
  $('n-ground').textContent = shown.filter((r) => r.ground && groundSev(r) >= S.prob.sev).length;
  const bySev = [0, 0, 0, 0];
  for (const r of shown) bySev[refSeverity(r)]++;
  $('n-sev').textContent = `${bySev[HIGH]} high · ${bySev[MEDIUM]} medium` + (S.prob.sev <= LOW ? ` · ${bySev[LOW]} low` : '');
  $('n-multi').textContent = MULTI_SEV >= S.prob.sev ? shown.filter((r) => r.multimove).length : 0;
  status(`${S.data.title} · ${shown.length} of ${refs.length} refs shown · ${S.data.cells.length} cells · built in ${S.data.seconds}s`);
}

function buildLegend() {
  const counts = S.data.plugins.map(() => 0), dis = S.data.plugins.map(() => 0);
  for (const r of S.data.refs) {
    if (!S.show[r.kind]) continue;
    counts[colorIdx(r)]++;
    if (r.st !== 'enabled') dis[colorIdx(r)]++;
  }
  const order = S.data.plugins.map((p, i) => i).filter((i) => counts[i]).sort((a, b) => counts[b] - counts[a]);
  $('legend').innerHTML = order.map((i) => {
    const p = S.data.plugins[i];
    return `<div class="item ${S.hidden.has(i) ? 'off' : ''}" data-i="${i}">
      <input type="checkbox" ${S.hidden.has(i) ? '' : 'checked'}>
      <span class="sw" style="background:#${S.colors[i].getHexString()}"></span>
      <span class="name" title="${esc(p.display)} [${p.loid}]\n${esc(p.mod || 'game Data')}\nclick: show only this plugin">${esc(p.display)}</span>
      <span class="n">${counts[i]}${dis[i] ? ` (${dis[i]} off)` : ''}</span>
      <span class="acts">${p.pos === 0 ? '' : `<button class="mini ${S.diff === p.display ? 'on' : ''}" data-act="diff" title="What this plugin does here: compare the area with and without it">Δ</button><button class="mini" data-act="off" title="Turn this plugin off: rebuild the area as if it weren't in the load order">off</button>`}</span></div>`;
  }).join('');
  buildOffBar();
  buildDiffBar();
  // the clip pair selectors list the plugins that have refs here, by "last real edit"
  const lrCounts = S.data.plugins.map(() => 0);
  for (const r of S.data.refs) lrCounts[r.lr]++;
  const opts = S.data.plugins.map((p, i) => i).filter((i) => lrCounts[i]).sort((a, b) => lrCounts[b] - lrCounts[a])
    .map((i) => `<option value="${i}">${esc(S.data.plugins[i].display)}</option>`).join('');
  for (const id of ['clip-a', 'clip-b']) {
    const v = S.prob[id === 'clip-a' ? 'a' : 'b'];
    $(id).innerHTML = `<option value="-1">any plugin</option>${opts}`;
    $(id).value = String(v);
    if ($(id).value !== String(v)) { $(id).value = '-1'; S.prob[id === 'clip-a' ? 'a' : 'b'] = -1; }
  }
}

$('legend').addEventListener('click', (e) => {
  const item = e.target.closest('.item');
  if (!item) return;
  const i = +item.dataset.i;
  const act = e.target.dataset.act;
  if (act === 'off') {
    const name = S.data.plugins[i].display;
    S.off = [...S.off, name];
    if (S.diff === name) S.diff = null;
    reloadSame();
    return;
  }
  if (act === 'diff') {
    const name = S.data.plugins[i].display;
    S.diff = S.diff === name ? null : name;
    reloadSame();
    return;
  }
  if (e.target.classList.contains('name')) {
    const all = [...$('legend').querySelectorAll('.item')].map((el) => +el.dataset.i);
    const solo = all.every((j) => j === i || S.hidden.has(j)) && !S.hidden.has(i);
    S.hidden = solo ? new Set() : new Set(all.filter((j) => j !== i));
  } else if (e.target.type === 'checkbox') {
    if (e.target.checked) S.hidden.delete(i); else S.hidden.add(i);
  } else return;
  buildLegend();
  rebuild();
});
function legendSet(fn) {
  return (e) => { e.preventDefault(); fn(); buildLegend(); rebuild(); };
}
$('lg-all').onclick = legendSet(() => S.hidden.clear());
$('lg-none').onclick = legendSet(() => { S.hidden = new Set(S.data.plugins.map((p, i) => i)); });
$('lg-vanilla').onclick = legendSet(() => S.data.plugins.forEach((p, i) => p.vanilla && S.hidden.add(i)));
$('lg-gen').onclick = legendSet(() => S.data.plugins.forEach((p, i) => p.generated && S.hidden.add(i)));

// ---- turning plugins off, and what a plugin does -----------------------------------------------------------------
function reloadSame() {
  const sel = S.selected?.k;
  const picked = [...S.picked];
  loadScene({ ...S.params, radius: $('radius').value }, { keepCamera: true, select: sel, picked });
}

function buildOffBar() {
  const bar = $('offbar');
  if (!S.off.length) { bar.hidden = true; return; }
  bar.hidden = false;
  const deps = S.data.off_dependents || [];
  bar.innerHTML = `<div class="title">Turned off <a href="#" data-on="*">all on</a></div>` +
    S.off.map((n) => `<div class="offitem"><span>${esc(n)}</span><button class="mini" data-on="${esc(n)}">on</button></div>`).join('') +
    (deps.length ? `<div class="note" title="${esc(deps.join('\n'))}">${deps.length} active plugin(s) have it as master: in game they would not load</div>` : '');
}
$('offbar').addEventListener('click', (e) => {
  const on = e.target.dataset.on;
  if (on === undefined) return;
  e.preventDefault();
  S.off = on === '*' ? [] : S.off.filter((n) => n !== on);
  reloadSame();
});

function buildDiffBar() {
  const bar = $('diffbar');
  const d = S.data.diff;
  if (!d) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.innerHTML = `<h2>What ${esc(d.plugin)} does <a href="#" id="diff-exit" style="float:right;text-transform:none">exit</a></h2>
    <div class="checks">` + Object.keys(DIFF_COLORS).map((k) => `<label title="${esc(DIFF_TEXT[k])}">
      <input type="checkbox" data-diff="${k}" ${S.diffShow[k] ? 'checked' : ''}>
      <span class="sw" style="background:#${DIFF_COLORS[k].getHexString()}"></span>${k} <span class="n">${d.counts[k]}${k === 'moved' && d.moved_out.length ? ` (+${d.moved_out.length} out of the area)` : ''}</span></label>`).join('') +
    `<label class="slider">the rest <select id="diff-rest"><option value="dim">grey</option><option value="hide">hidden</option></select></label>
    <div class="note">disabled refs show as ghosts; blue outlines and lines mark where moved refs were</div></div>`;
  $('diff-rest').value = S.diffShow.rest;
}
$('diffbar').addEventListener('change', (e) => {
  if (e.target.dataset.diff) S.diffShow[e.target.dataset.diff] = e.target.checked;
  if (e.target.id === 'diff-rest') S.diffShow.rest = e.target.value;
  rebuild();
});
$('diffbar').addEventListener('click', (e) => {
  if (e.target.id !== 'diff-exit') return;
  e.preventDefault();
  S.diff = null;
  reloadSame();
});

// ---- loading a scene ----------------------------------------------------------------------------------------
let sceneLoad = 0;   // a newer loadScene makes an older one's answer stale
async function loadScene(params, { keepCamera = false, keepPanel = null, select: selectKey = null, picked = [] } = {}) {
  const token = ++sceneLoad;
  status(S.diff ? `comparing with and without ${S.diff}…` : 'building scene…');
  params = { ...params, off: S.off.join('|') || undefined, diff: S.diff || undefined };
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  let data;
  try {
    data = await api('/api/scene?' + q);
  } catch (e) {
    if (token === sceneLoad) status(e.message, true);
    return;
  }
  if (token !== sceneLoad) return;
  if (!S.reviewed) { try { S.reviewed = await api('/api/reviewed'); } catch { S.reviewed = {}; } }
  if (token !== sceneLoad) return;
  loadPlist();   // per profile, and another viewer may have changed it
  S.data = data;
  S.params = params;
  meshClip.clear();
  placedCache.clear();
  clipRun++;
  clipJob = null;
  clipWorker.postMessage({ type: 'cancel' });
  $('panel').hidden = true;   // lists and details belong to the previous scene
  $('details').hidden = true;
  S.back = [];
  if (keepPanel) openPanel(keepPanel);   // ...except a patch report, which is about plugins, not the scene
  history.replaceState(null, '', '/?' + q);
  S.byKey = new Map(data.refs.map((r) => [r.k, r]));
  const counts = data.plugins.map(() => 0);
  for (const r of data.refs) counts[r.p]++, counts[r.w]++, counts[r.lr]++;
  S.colors = assignColors(data.plugins, counts);
  S.hidden = defaultHidden();
  S.selected = null;
  S.picked = new Set(picked.filter((k) => S.byKey.has(k)));
  S.selNav = null;
  O.set(...data.origin);
  $('radius').value = Math.round(data.radius);
  $('scene-title').textContent = `${data.title} · ${data.space.edid || data.space.label} · profile ${data.profile}`;
  document.title = `World viewer · ${data.title}`;
  buildTerrain();
  buildLegend();
  rebuild();
  if (selectKey && S.byKey.get(selectKey)) select(S.byKey.get(selectKey), { keep: true });
  renderPlist();
  loadMeshes();
  if (!keepCamera) {
    const f = data.focus && S.byKey.get(data.focus);
    // look at the median height of the objects, from far enough out to clear tall buildings
    const zs = data.refs.filter((r) => r.kind === 'object').map((r) => r.c[2] - O.z).sort((a, b) => a - b);
    const midZ = zs.length ? zs[zs.length >> 1] : 0;
    const t = f ? new THREE.Vector3(f.c[0] - O.x, f.c[1] - O.y, f.c[2] - O.z) : new THREE.Vector3(data.center[0] - O.x, data.center[1] - O.y, midZ);
    const d = f ? 2500 : data.radius * 2.2;
    controls.target.copy(t);
    camera.position.set(t.x, t.y - d * 0.75, t.z + d * 0.75);
    cameraAboveGround();
    controls.update();
    if (f && keepPanel) { S.selected = f; buildSelection(); } else if (f) select(f);
  }
}

// ---- picking, hover, selection --------------------------------------------------------------------------------
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function pick(ev) {
  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const objs = groups.objects.children.filter((m) => m.isInstancedMesh && m.count);
  const hit = ray.intersectObjects(objs, false)[0];
  const terr = S.terrain.on ? ray.intersectObjects(groups.terrain.children, false)[0] : null;
  const nav = S.nav.on ? ray.intersectObjects(groups.navmesh.children.filter((m) => m.userData.nav), false)[0] : null;
  // navmesh lies on the ground: it wins over the terrain and over objects behind it
  if (nav && (!hit || nav.distance <= hit.distance + 8) && (!terr || nav.distance <= terr.distance + 16)) {
    return { nav: nav.object.userData.nav, point: nav.point };
  }
  // an object behind opaque terrain is not under the cursor
  if (hit && (!terr || S.terrain.opacity < 1 || hit.distance <= terr.distance + 1)) {
    return { ref: hit.object.userData.refs[hit.instanceId], point: hit.point };
  }
  if (terr) return { cell: terr.object.userData.cell, point: terr.point };
  return null;
}

const tip = $('tip');
let hoverEv = null;
renderer.domElement.addEventListener('pointermove', (ev) => {
  if (ev.buttons) { tip.style.display = 'none'; return; }
  if (!hoverEv) requestAnimationFrame(() => { hover(hoverEv); hoverEv = null; });
  hoverEv = ev;
});
renderer.domElement.addEventListener('pointerleave', () => { tip.style.display = 'none'; });

function stateText(st) {
  return { enabled: '', disabled: 'initially disabled', parent: 'disabled through enable parent', parked: 'parked below the world', deleted: 'deleted', unknown: 'enable parent not found' }[st];
}

function hover(ev) {
  if (!ev || !S.data) return;
  const h = pick(ev);
  if (!h) { tip.style.display = 'none'; return; }
  let html;
  if (h.ref) {
    const r = h.ref;
    const p = problemOf(r);
    html = `<b>${esc(r.b || r.bt)}</b> <span class="muted">${r.bt}</span><br>${r.id} · placed by <b>${esc(pluginName(r.p))}</b>` +
      (r.w !== r.p ? `<br>winner ${esc(pluginName(r.w))}` : '') +
      (r.st !== 'enabled' ? `<br><i>${stateText(r.st)}</i>` : '') +
      (p === 'clip' ? `<br><span style="color:#ff6b6b">clips ${clipPairs(r).length} object(s)</span>` : '') +
      (r.ground && S.prob.ground ? `<br><span style="color:#7fdcff">${groundText(r)}</span>` : '') +
      (r.float && S.prob.float ? `<br><span style="color:#ffb347">floats ${r.float} above the ground</span>` : '') +
      (r.multimove && S.prob.multi ? `<br><span style="color:#ea80fc">moved by ${r.moved.map(pluginName).map(esc).join(', ')}</span>` : '');
  } else if (h.nav) {
    const n = h.nav;
    html = `<b>Navmesh ${n.id}</b> · added by <b>${esc(pluginName(n.p))}</b>` + (n.w !== n.p ? `<br>winner ${esc(pluginName(n.w))}` : '') +
      `<br><span class="muted">${n.t.length / 3} triangles${n.cell ? ` · cell ${n.cell.join(', ')}` : ''}</span>` +
      (navText(n) ? `<br><span style="color:#ff8a8a">${esc(navText(n))}</span>` : '');
  } else {
    const c = h.cell;
    html = `<b>cell ${c.gx}, ${c.gy}</b> ${esc(c.edid)}<br>LAND wins: <b>${esc(pluginName(c.winner))}</b>` +
      c.editors.map((e) => `<br>&nbsp; ${esc(pluginName(e.plugin))}: <span class="muted">${esc(e.changes.join(', '))}</span>`).join('') +
      `<br><span class="muted">${Math.round(h.point.x + O.x)}, ${Math.round(h.point.y + O.y)}, ${Math.round(h.point.z + O.z)}</span>`;
  }
  tip.innerHTML = html;
  tip.style.display = 'block';
  const rect = view.getBoundingClientRect();
  let x = ev.clientX - rect.left + 14, y = ev.clientY - rect.top + 14;
  if (x + tip.offsetWidth > rect.width) x -= tip.offsetWidth + 28;
  if (y + tip.offsetHeight > rect.height) y -= tip.offsetHeight + 28;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}

let downAt = null;
renderer.domElement.addEventListener('pointerdown', (ev) => { downAt = [ev.clientX, ev.clientY]; });
renderer.domElement.addEventListener('click', (ev) => {
  if (downAt && Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) > 4) return;   // a drag, not a click
  const h = pick(ev);
  if (h?.ref && ev.shiftKey) togglePick(h.ref);
  else if (h?.ref) { S.selNav = null; buildNavmesh(); select(h.ref); }
  else if (h?.nav) selectNav(h.nav);
});
renderer.domElement.addEventListener('dblclick', (ev) => {
  const h = pick(ev);
  if (h) controls.target.copy(h.point);
});
window.addEventListener('keydown', (ev) => {
  if (ev.target.tagName === 'INPUT' || ev.target.tagName === 'SELECT') return;
  if (ev.key === 'Escape') closeDetails();
  if (ev.key === 'Backspace') { ev.preventDefault(); goBack(); }
  if ((ev.key === 'f' || ev.key === 'F') && S.selected) focusRef(S.selected);
});

function focusRef(r) {
  const t = new THREE.Vector3(r.c[0] - O.x, r.c[1] - O.y, r.c[2] - O.z);
  const off = camera.position.clone().sub(controls.target);
  const want = Math.max(400, Math.hypot(...r.h) * 4);
  off.setLength(want);
  controls.target.copy(t);
  camera.position.copy(t).add(off);
  cameraAboveGround();   // an object under the ground: look at it from above, its outline shows through
  invalidate();
}

// shift-drag: select every object whose middle is inside a rectangle (alt-shift-drag takes them out).
// Only objects drawn now, enabled at start (a disabled one has nothing left for a patch to do), and not
// markers, lights or effects, which sit in and around everything.
let rect = null;
view.addEventListener('pointerdown', (ev) => {
  if (!ev.shiftKey || ev.button !== 0 || ev.target !== renderer.domElement || !S.data) return;
  controls.enabled = false;   // OrbitControls would pan on shift-drag
  const b = view.getBoundingClientRect();
  rect = { x0: ev.clientX - b.left, y0: ev.clientY - b.top, x1: ev.clientX - b.left, y1: ev.clientY - b.top, sub: ev.altKey };
}, true);
window.addEventListener('pointermove', (ev) => {
  if (!rect) return;
  const b = view.getBoundingClientRect();
  rect.x1 = ev.clientX - b.left; rect.y1 = ev.clientY - b.top;
  const el = $('rect');
  el.hidden = Math.hypot(rect.x1 - rect.x0, rect.y1 - rect.y0) < 5;
  el.classList.toggle('sub', rect.sub);
  Object.assign(el.style, { left: Math.min(rect.x0, rect.x1) + 'px', top: Math.min(rect.y0, rect.y1) + 'px',
    width: Math.abs(rect.x1 - rect.x0) + 'px', height: Math.abs(rect.y1 - rect.y0) + 'px' });
});
window.addEventListener('pointerup', () => {
  if (!rect) return;
  const r0 = rect;
  rect = null;
  $('rect').hidden = true;
  setTimeout(() => { controls.enabled = true; });
  if (Math.hypot(r0.x1 - r0.x0, r0.y1 - r0.y0) < 5) return;   // a shift-click: the click handler has it
  const [xa, xb] = [Math.min(r0.x0, r0.x1), Math.max(r0.x0, r0.x1)];
  const [ya, yb] = [Math.min(r0.y0, r0.y1), Math.max(r0.y0, r0.y1)];
  const w = view.clientWidth, h = view.clientHeight;
  const hits = [];
  for (const r of S.visible) {
    if (r.kind !== 'object' || (r.st !== 'enabled' && r.st !== 'unknown')) continue;
    nv.set(r.c[0] - O.x, r.c[1] - O.y, r.c[2] - O.z).project(camera);
    if (nv.z > 1) continue;
    const sx = (nv.x + 1) / 2 * w, sy = (1 - nv.y) / 2 * h;
    if (sx >= xa && sx <= xb && sy >= ya && sy <= yb) hits.push(r);
  }
  pickMany(hits, r0.sub);
});

function pickMany(refs, sub = false) {
  if (S.selNav) { S.selNav = null; buildNavmesh(); }
  const before = S.picked.size;
  for (const r of refs) sub ? S.picked.delete(r.k) : S.picked.add(r.k);
  const changed = Math.abs(S.picked.size - before);
  status(sub ? `took ${changed} out of the selection (${S.picked.size} selected)` : `selected ${changed} more (${S.picked.size} selected)`);
  if (S.selected && !S.picked.has(S.selected.k)) S.selected = null;
  const last = S.selected || [...S.picked].map((k) => S.byKey.get(k)).filter(Boolean).pop();
  if (last && last !== S.selected) select(last, { keep: true });
  else if (!last) closeDetails();
  else buildSelection();
}

// shift-click: add to the selection or take out of it
function togglePick(r) {
  if (S.selNav) { S.selNav = null; buildNavmesh(); }
  if (S.picked.has(r.k)) {
    S.picked.delete(r.k);
    if (S.selected === r) {
      const last = [...S.picked].map((k) => S.byKey.get(k)).filter(Boolean).pop();
      if (last) select(last, { keep: true });
      else closeDetails();
      return;
    }
    buildSelection();
    return;
  }
  select(r, { keep: true });
}

async function select(r, { keep = false } = {}) {
  if (!keep) S.picked = new Set();
  S.picked.add(r.k);
  S.selected = r;
  buildSelection();
  openDetails(`<h3>${esc(r.b || r.bt)}</h3><div class="ids"><b>${r.id}</b> · ${esc(r.k)}</div><div class="muted">loading…</div>`);
  let d;
  try {
    d = await api('/api/ref?k=' + encodeURIComponent(r.k) + (S.off.length ? '&off=' + encodeURIComponent(S.off.join('|')) : ''));
  } catch (e) {
    openDetails(`<h3>${esc(r.k)}</h3><div class="err">${esc(e.message)}</div>`);
    return;
  }
  if (S.selected !== r) return;
  renderDetails(r, d);
}

// ---- the side panel ---------------------------------------------------------------------------------------------
function openPanel(html) {
  $('panel').hidden = false;
  $('panel-body').innerHTML = html;
  resize();
}
$('panel-close').onclick = () => { $('panel').hidden = true; resize(); };

// object details: a card on the left of the view, apart from the lists in the panel
function openDetails(html) {
  $('details').hidden = false;
  $('details-body').innerHTML = html;
  $('det-back').disabled = !S.back.length;
}
function closeDetails() {
  S.selected = null;
  S.picked = new Set();
  if (S.selNav) { S.selNav = null; buildNavmesh(); }
  buildSelection();
  $('details').hidden = true;
}
$('det-close').onclick = closeDetails;

// Back: where the camera was and what was selected before the last jump to an object
function pushBack() {
  S.back.push({ pos: camera.position.clone(), target: controls.target.clone(), sel: S.selected, nav: S.selNav });
  if (S.back.length > 50) S.back.shift();
  $('det-back').disabled = false;
}
function goBack() {
  const b = S.back.pop();
  if (!b) return;
  camera.position.copy(b.pos);
  controls.target.copy(b.target);
  controls.update();
  if (b.sel) { S.selNav = null; buildNavmesh(); select(b.sel); }
  else if (b.nav) selectNav(b.nav);
  else closeDetails();
  $('det-back').disabled = !S.back.length;
  invalidate();
}
$('det-back').onclick = goBack;

// list sections as accordions, closed at first; which are open is kept while the page is open
function sec(id, title, n, body, extra = '') {
  return `<details class="sec" data-sec="${id}"${S.open.has(id) ? ' open' : ''}><summary>${title} <span class="cnt">(${n})</span>${extra ? `<span class="sevs">${extra}</span>` : ''}</summary>${body}</details>`;
}
$('panel').addEventListener('toggle', (e) => {
  const d = e.target;
  if (d.dataset?.sec) d.open ? S.open.add(d.dataset.sec) : S.open.delete(d.dataset.sec);
}, true);
// severity chips with counts for a section's summary line
function sevCounts(sevs) {
  return [HIGH, MEDIUM, LOW].map((v) => [v, sevs.filter((x) => x === v).length]).filter(([, c]) => c)
    .map(([v, c]) => `<span class="sev sev${v}" title="${SEV_NAMES[v]}">${c}</span>`).join('');
}

function btn(label, text) {
  return `<button data-copy="${esc(text)}" title="${esc(text)}">${esc(label)}</button>`;
}
function onListClick(e) {
  const pa = e.target.closest('[data-plist-add]');
  if (pa) { const r = S.byKey.get(pa.dataset.plistAdd); if (r) plistAdd([r]); return; }
  const pr = e.target.closest('[data-plist-remove]');
  if (pr) { plistChange({ remove: [pr.dataset.plistRemove] }); return; }
  const b = e.target.closest('[data-copy]');
  if (b) { copy(b.dataset.copy, b); return; }
  const nv = e.target.closest('[data-nav]');
  if (nv) {
    const n = S.data.navmeshes.find((x) => x.k === nv.dataset.nav);
    if (n) selectNav(n, true);
    return;
  }
  const f = e.target.closest('[data-fine],[data-unfine]');
  if (f) {
    const [ka, kb] = (f.dataset.fine || f.dataset.unfine).split('|');
    setFine(ka, kb, !!f.dataset.fine);
    return;
  }
  const row = e.target.closest('[data-key]');
  if (row) {
    const r = S.byKey.get(row.dataset.key);
    if (r) { pushBack(); select(r); focusRef(r); } else status(`${row.dataset.key} is not in this scene`, true);
    return;
  }
  // report rows: a ref (select it, or load a scene around it, keeping the report open) or a place
  const ref = e.target.closest('[data-ref]');
  if (ref) {
    const r = S.byKey.get(ref.dataset.ref);
    if (r) { pushBack(); select(r); focusRef(r); return; }
    const body = $('panel-body').innerHTML;
    loadScene({ ref: ref.dataset.ref, radius: $('radius').value }, { keepPanel: body });
    return;
  }
  const at = e.target.closest('[data-at]');
  if (at) loadScene({ at: at.dataset.at, radius: at.dataset.radius || $('radius').value, world: S.params.world }, { keepPanel: $('panel-body').innerHTML });
}
$('panel').addEventListener('click', onListClick);
$('details').addEventListener('click', onListClick);

function renderDetails(r, d) {
  const fmt = (v) => v.map((x) => x.toFixed(1)).join(', ');
  const stateBadge = `<span class="badge ${d.state}">${d.state === 'enabled' ? 'enabled at start' : stateText(d.state)}</span>`;
  const probs = [];
  const clips = clipPairs(r);
  if (clips.length) probs.push(`<span class="badge clip">clips ${clips.length}</span>`);
  const rs = refSeverity(r);
  if (rs) probs.unshift(`<span class="badge sevb${rs}">${SEV_NAMES[rs]}</span>`);
  if (r.ground) probs.push(`<span class="badge ground">${groundShort(r)}</span>`);
  if (r.float) probs.push(`<span class="badge float">floats ${r.float}</span>`);
  if (r.multimove) probs.push(`<span class="badge multi">moved by ${r.moved.length} plugins</span>`);
  const ep = d.enable_parent;
  const rows = [
    ['Base', `${esc(d.base.type)} ${esc(d.base.edid)}<br><span class="mono">${esc(d.base.id || '')} · ${esc(d.base.record || '')}</span>`],
    ['Placed by', esc(d.chain[0]?.plugin)],
    ['Winner', esc(d.chain[d.chain.length - 1]?.plugin)],
    ...(r.ground ? [['Ground', groundText(r)]] : []),
    ['Cell', d.cell ? `${esc(d.cell_edid)} <span class="mono">${esc(d.cell)}</span>${d.grid ? ` · grid ${d.grid.join(', ')}` : ''}` : esc(d.space_edid)],
    ['Position', `<span class="mono">${fmt(d.pos)}</span>`],
    ...(() => {
      const gs = groundSide(r);
      return gs ? [['Height', gs.side === 'under' ? `<b>${gs.d} under the ground</b> (all of it; ground at z ${Math.round(gs.g)})`
        : `bottom ${gs.d} above the ground (ground at z ${Math.round(gs.g)})`]] : [];
    })(),
    ['Rotation', `<span class="mono">${d.rot.map((x) => x.toFixed(2)).join('°, ')}°</span>`],
    ['Scale', d.scale],
    ['Flags', esc(d.flags.join(', ') || 'none')],
  ];
  if (ep) rows.push(['Enable parent', `<span class="mono" data-key="${esc(ep.k)}" style="cursor:pointer">${esc(ep.id)}</span> ${esc(ep.base || '')}` +
    `${ep.opposite ? ' <b>(opposite)</b>' : ''}<br><span class="muted">${esc(ep.plugin || '')} · parent starts ${esc(ep.state)}</span>`]);
  if (d.cause) rows.push(['Disabled by', `<span class="mono" data-key="${esc(d.cause.k)}" style="cursor:pointer">${esc(d.cause.id)}</span> ${esc(d.cause.base || '')} <span class="muted">${esc(d.cause.plugin || '')}</span>`]);
  if (d.state !== 'enabled' && d.state_set_by) rows.push(['State set by', esc(d.state_set_by)]);

  const chain = d.chain.map((c, i) => `<tr class="${i === d.chain.length - 1 ? 'win' : ''} ${c.generated ? 'gen' : ''}">
      <td>${i === d.chain.length - 1 ? 'WIN' : ''}</td><td>${esc(c.plugin)} <span class="muted">[${c.loid}]</span><br>
      <span class="muted">${esc(c.changes.join('; '))}</span>${c.pos && i > 0 && JSON.stringify(c.pos) !== JSON.stringify(d.chain[i - 1].pos) ? `<br>moved to <span class="mono">${fmt(c.pos)}</span>` : ''}</td></tr>`).join('');

  const clipList = clips.sort((a, b) => b[4] - a[4] || b[1] - a[1]).map(([k, dep, src, fine, sev]) => {
    const o = S.byKey.get(k);
    const mark = fine === 'fine' ? `<span class="muted">marked fine</span>${unfineBtn(r.k, k)}`
      : (fine === 'stale' ? '<span class="muted" title="One of the two has moved or changed since">moved since marked</span>' : '') + fineBtn(r.k, k);
    return `<div data-key="${esc(k)}"><span class="id">${o.id}</span><span>${sevChip(sev)} ${esc(o.b || o.bt)} <span class="muted">${esc(pluginName(o.lr))}</span></span><span class="d">${dep} <span class="muted">${src}</span>${mark}</span></div>`;
  }).join('');
  const fineList = S.prob.hideFine ? hiddenFine(r).map(([k, m]) => {
    const o = S.byKey.get(k);
    return `<div data-key="${esc(k)}"><span class="id">${o.id}</span><span>${esc(o.b || o.bt)} <span class="muted">${esc(pluginName(o.lr))} · ${esc(m.at || '')}</span></span><span class="d">${unfineBtn(r.k, k)}</span></div>`;
  }).join('') : '';

  const pos = d.pos.map((x) => x.toFixed(0)).join(', ');
  openDetails(`
    <h3>${esc(d.base.edid || d.base.type)}</h3>
    <div class="ids"><b>${d.id}</b> · ${esc(d.k)}</div>
    <div class="note">CK: same object ID; its load index is the plugin's slot among the files the CK loaded.</div>
    ${notDrawn(r) ? `<div class="note">Not drawn now: ${notDrawn(r)}. Its outline shows where it is.</div>` : ''}
    <div>${stateBadge}${probs.join('')}${r.d ? `<span class="badge" style="background:#${DIFF_COLORS[r.d].clone().multiplyScalar(0.55).getHexString()}">${esc(S.data.diff.plugin)} ${esc(DIFF_TEXT[r.d].split(' (')[0])} it</span>` : ''}</div>
    ${S.off.length ? `<div class="note">computed without: ${esc(S.off.join(', '))}</div>` : ''}
    <div class="btns">
      ${btn('prid', 'prid ' + d.id)}
      ${btn('moveto', 'player.moveto ' + d.id)}
      ${btn('prid + disable', `prid ${d.id}; disable`)}
      ${btn('coords', pos)}
      ${btn('setpos', `player.setpos x ${d.pos[0].toFixed(0)}; player.setpos y ${d.pos[1].toFixed(0)}; player.setpos z ${(d.pos[2] + 100).toFixed(0)}`)}
      ${btn('Plugin:ID', d.k)}
      ${plistHas(r.k) ? `<button data-plist-remove="${esc(r.k)}" title="Take it out of the disable list">✓ in disable list (remove)</button>`
        : `<button data-plist-add="${esc(r.k)}" title="Add to the disable list">+ disable list</button>`}
    </div>
    <table>${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>
    <h4>Who placed and edited it</h4>
    <table class="chain">${chain}</table>
    ${clips.length ? `<h4>Clips into (depth, game units)</h4><div class="note">mesh: measured on the real shapes (yellow points: where they cross) · box: bounds only · pending: mesh check not done yet</div><div class="list">${clipList}</div>` : ''}
    ${fineList ? `<h4>Marked fine (hidden)</h4><div class="list">${fineList}</div>` : ''}
    ${r.multimove ? `<h4>Moved by</h4><div>${r.moved.map(pluginName).map(esc).join(' → ')}</div>` : ''}
  `);
}

// why a ref isn't drawn with the current settings, or '' when it is
const KIND_ROWS = { object: 'objects', actor: 'actors', marker: 'markers', light: 'lights', fx: 'effects, volumes' };
function notDrawn(r) {
  if (drawMode(r)) return '';
  if (!S.show[r.kind]) return `<b>${KIND_ROWS[r.kind] || r.kind}</b> is off in Show`;
  if (S.hidden.has(colorIdx(r))) return `its plugin is hidden in the legend`;
  if (r.plant && S.plant === 'hidden') return '<b>trees, plants, grass</b> are hidden in Show';
  if (r.nat && S.nat === 'hidden') return '<b>rocks, cliffs, drifts</b> are hidden in Show';
  if (previewOff(r)) return 'the disable list preview hides it';
  if (r.st !== 'enabled') return `it is ${stateText(r.st)}, and those are hidden under Initially disabled`;
  return 'the current filters hide it';
}

function line(r, extra = '') {
  return `${r.id}  ${r.b || r.bt} (${pluginName(r.lr)})${extra ? ' - ' + extra : ''}`;
}

$('list-disabled').onclick = () => {
  const groupsOf = { disabled: 'Own Initially Disabled flag', parent: 'Through enable parent', parked: 'Parked below the world', deleted: 'Deleted', unknown: 'Enable parent not found' };
  let html = '<h3>Initially disabled</h3><div class="note">Everything in this scene that is off when the game loads it, whatever the filters.</div>';
  const all = [];
  for (const [st, title] of Object.entries(groupsOf)) {
    const refs = S.data.refs.filter((r) => r.st === st).sort((a, b) => a.lr - b.lr || a.id.localeCompare(b.id));
    if (!refs.length) continue;
    html += sec('dis-' + st, title, refs.length, '<div class="list">' + refs.map((r) =>
      `<div data-key="${esc(r.k)}"><span class="id">${r.id}</span><span>${esc(r.b || r.bt)} <span class="muted">${esc(pluginName(r.lr))}${r.cause ? ' · via ' + esc(r.cause) : ''}</span></span></div>`).join('') + '</div>');
    all.push(...refs.map((r) => line(r, st === 'parent' ? `off via ${r.cause}` : title.toLowerCase())));
  }
  html = html.replace('</div>', `</div><div class="btns">${btn('Copy list', '; Initially disabled in ' + S.data.title + '\n' + all.join('\n'))}</div>`);
  openPanel(html);
};

// ---- patch effort report ----------------------------------------------------------------------------------------
$('patch-report').onclick = async () => {
  const { a, b } = S.prob;
  if (a < 0 || b < 0 || a === b) { status('pick two different plugins under "clipping with another plugin" first', true); return; }
  const A = S.data.plugins[a].name, B = S.data.plugins[b].name;
  openPanel(`<h3>Patch effort</h3><div class="muted">${esc(S.data.plugins[a].display)} + ${esc(S.data.plugins[b].display)}: working…</div>`);
  let r;
  try {
    r = await api(`/api/report?a=${encodeURIComponent(A)}&b=${encodeURIComponent(B)}&depth=${S.prob.depth}`);
  } catch (e) { openPanel(`<h3>Patch effort</h3><div class="err">${esc(e.message)}</div>`); return; }
  renderReport(r);
  meshCheckReport(r);
  // show the pair's problems in the view
  if (!S.prob.on) { $('prob-on').checked = true; S.prob.on = true; rebuild(); }
};

// The report's clip candidates come from boxes; check them on the real meshes (in a worker of their
// own), drop pairs whose shapes don't cross or that are marked fine, then count hubs and the score again.
const reportWorker = new Worker(new URL('./clipworker.js', import.meta.url), { type: 'module' });
const reportSent = new Set();
let reportToken = 0;

function placeMatrix(x, origin) {
  const R = x.r, s = x.s;
  return [R[0] * s, R[3] * s, R[6] * s, 0, R[1] * s, R[4] * s, R[7] * s, 0, R[2] * s, R[5] * s, R[8] * s, 0,
    x.pos[0] - origin[0], x.pos[1] - origin[1], x.pos[2] - origin[2], 1];   // column-major, as Matrix4.elements
}

function clipGroups(clips, hubMin) {   // as Report.clip_groups on the server
  const real = clips.filter((c) => !c.natural && (c.sev ?? MEDIUM) >= MEDIUM);   // low severity: listed, not scored
  const partners = new Map(), info = new Map();
  for (const c of real) for (const side of ['a', 'b']) {
    partners.set(c[side].k, (partners.get(c[side].k) || 0) + 1);
    info.set(c[side].k, [side, c[side]]);
  }
  const hubs = [...partners.keys()].filter((k) => partners.get(k) >= hubMin).sort((x, y) => partners.get(y) - partners.get(x));
  const out = hubs.map((k) => {
    const [side, ref] = info.get(k);
    const mine = real.filter((c) => c[side].k === k);
    return { ...ref, side, partners: mine.length, deepest: Math.max(...mine.map((c) => c.depth)) };
  });
  const hubSet = new Set(hubs);
  return [out, real.filter((c) => !hubSet.has(c.a.k) && !hubSet.has(c.b.k))];
}

function reportFine(c) {   // marked fine, and neither side has moved or changed since
  const m = S.reviewed?.[pairKey(c.a.k, c.b.k)];
  return !!m && [c.a, c.b].every((x) => m.refs?.[x.k] && m.refs[x.k].base === x.base && samePos(m.refs[x.k].pos, x.pos));
}

async function meshCheckReport(r) {
  const token = ++reportToken;
  const todo = r.clips.filter((c) => !c.natural && c.a.m && c.b.m);
  const want = [...new Set(todo.flatMap((c) => [c.a.m, c.b.m]))].filter((m) => !meshGeo.has(m) && !meshMissing.has(m));
  r.mesh = { state: 'loading', total: todo.length };
  renderReport(r);
  if (want.length && (await fetchModels(want, () => token === reportToken)) === null) return;
  if (token !== reportToken) return;
  const pairs = [], models = {};
  for (const c of todo) {
    const ga = meshGeo.get(c.a.m), gb = meshGeo.get(c.b.m);
    if (!ga || !gb) { c.check = ga === null || gb === null ? { n: 0, d: 0 } : null; continue; }   // nothing visible / not found
    for (const [path, g] of [[c.a.m, ga], [c.b.m, gb]]) {
      if (!reportSent.has(path)) { models[path] = { pos: g.attributes.position.array, idx: g.index.array }; reportSent.add(path); }
    }
    pairs.push([pairKey(c.a.k, c.b.k), c.a.k, c.a.m, placeMatrix(c.a, c.a.pos), c.b.k, c.b.m, placeMatrix(c.b, c.a.pos)]);
  }
  if (Object.keys(models).length) reportWorker.postMessage({ type: 'models', models });
  r.mesh.state = 'checking';
  renderReport(r);
  const results = new Map();
  await new Promise((done) => {
    reportWorker.onmessage = (e) => {
      if (e.data.token !== token) return;
      if (e.data.type === 'results') for (const [pk, n, d] of e.data.items) results.set(pk, { n, d });
      else done();
    };
    if (pairs.length) reportWorker.postMessage({ type: 'check', token, pairs });
    else done();
  });
  if (token !== reportToken) return;
  // keep: no mesh for a side (box), or shapes that cross at least as deep as the report's depth
  const depth = r.depth || S.prob.depth;
  let crossing = 0, fine = 0;
  const kept = r.clips.filter((c) => {
    if (c.natural) return true;
    const res = c.check !== undefined ? c.check : results.get(pairKey(c.a.k, c.b.k));
    if (res) {
      if (!res.n || res.d < depth) return false;
      crossing++;
      c.depth = Math.round(res.d);
      c.src = 'mesh';
      if (c.a.cls) c.sev = clipSeverity(c.a.cls, c.b.cls, c.depth, c.a.size, c.b.size, c.a.door || c.b.door);
    } else c.src = 'box';
    if (reportFine(c)) { fine++; return false; }
    return true;
  });
  r.mesh = { state: 'done', total: todo.length, crossing, fine, boxClips: r.clips.filter((c) => !c.natural).length };
  r.clips = kept.sort((x, y) => (x.natural - y.natural) || (y.depth - x.depth));
  const [hubs, rest] = clipGroups(r.clips, r.summary.hub_min || 6);
  r.clip_hubs = hubs;
  const s = r.summary;
  for (const i of s.items) {
    if (i.key === 'hubs') i.n = hubs.length;
    if (i.key === 'clips') { i.n = rest.length; i.what = 'other clips between their objects (not rocks/trees)'; }
  }
  s.score = s.items.reduce((a, i) => a + i.n * i.weight, 0);
  s.size = (s.sizes || [[10, 'small'], [40, 'medium'], [1e9, 'large']]).find(([limit]) => s.score < limit)[1];
  renderReport(r);
}

function meshNote(r) {
  const m = r.mesh;
  if (!m) return 'Clips: box candidates.';
  if (m.state === 'loading') return `Loading meshes to check ${m.total} box clips…`;
  if (m.state === 'checking') return `Checking ${m.total} box clips on the real meshes…`;
  return `Clips checked on the real meshes: ${m.crossing} of ${m.total} cross at depth ${r.depth || S.prob.depth}+` +
    (m.fine ? `; ${m.fine} marked fine left out` : '') + '. Score and lists count those.';
}

function renderReport(r) {
  // later updates only while the report is still what the panel shows
  if (r.mesh && ($('panel').hidden || $('panel-body').querySelector('h3')?.textContent !== 'Patch effort')) return;
  const A = r.a.name, B = r.b.name, s = r.summary;
  const refRow = (x, extra) => `<div data-ref="${esc(x.k)}"><span class="id">${x.id}</span><span>${esc(x.base || '')}</span>${extra ? `<span class="d">${extra}</span>` : ''}</div>`;
  const sizeColor = { small: '#1f4d2b', medium: '#5a3d10', large: '#7a1c1c' }[s.size];
  const items = s.items.map((i) => `<tr><td style="text-align:right">${i.n}</td><td>${esc(i.what)}${i.weight !== 1 ? ` <span class="muted">×${i.weight}</span>` : ''}</td></tr>`).join('');
  const conflicts = r.shared.filter((x) => x.status === 'conflict');
  const other = r.shared.filter((x) => x.status !== 'conflict');
  const shared = (x) => `<div ${x.at ? `data-at="${x.at}"` : x.pos ? `data-ref="${esc(x.k)}"` : ''}><span class="id">${x.id}</span><span>${esc(x.base || `${x.type} ${x.edid}`)}
      <br><span class="muted">wins: ${esc(x.winner)}${x.lost_a.length ? ` · ${esc(A)} loses ${esc(x.lost_a.join(', '))}` : ''}${x.lost_b.length ? ` · ${esc(B)} loses ${esc(x.lost_b.join(', '))}` : ''}${x.acts ? ' · ' + Object.entries(x.acts).map(([w, a]) => `${esc(w === 'a' ? A : B)} ${esc(a.join(', '))} it`).join(', ') : ''}</span></span></div>`;
  const hubs = r.clip_hubs.map((h) => refRow(h, `${h.partners} objects · ${esc(h.side === 'a' ? A : B)}`)).join('');
  const hubKeys = new Set(r.clip_hubs.map((h) => h.k));
  const rest = r.clips.filter((c) => !c.natural && !hubKeys.has(c.a.k) && !hubKeys.has(c.b.k));
  const clipRows = rest.sort((x, y) => (y.sev || 0) - (x.sev || 0) || y.depth - x.depth).map((c) => `<div data-ref="${esc(c.a.k)}"><span class="id">${c.a.id}</span><span>${c.sev ? sevChip(c.sev) + ' ' : ''}${esc(c.a.base)} × ${esc(c.b.base)} <span class="muted">${c.b.id}</span></span><span class="d">${c.depth}${c.src ? ` <span class="muted">${c.src}</span>` : ''}</span></div>`).join('');
  const areas = r.areas.map((x) => `<div data-at="${x.at}" data-radius="${x.radius}"><span>${esc(x.world_edid)} at ${x.at}</span><span class="d">${x.cells.length} cells · ${x.clips} clips</span></div>`).join('');
  const terr = r.terrain.map((t) => `<div data-at="${(t.cell[0] + 0.5) * CELL},${(t.cell[1] + 0.5) * CELL}"><span class="id">${t.cell.join(',')}</span><span>${esc(t.edid)} <span class="muted">wins ${esc(t.winner)} · ${esc(A)}: ${esc(t.a.join(', '))} · ${esc(B)}: ${esc(t.b.join(', '))}</span></span></div>`).join('');
  const nav = r.navmesh.map((n) => `<div data-at="${(n.cell[0] + 0.5) * CELL},${(n.cell[1] + 0.5) * CELL}"><span class="id">${n.cell.join(',')}</span><span class="muted">${esc(A)}: ${n.a.new} new, ${n.a.edited} edited · ${esc(B)}: ${n.b.new} new, ${n.b.edited} edited</span></div>`).join('');
  const patches = r.patches.length ? r.patches.map((p) => `<div>${esc(p.name)} <span class="muted">[${p.loid}] ${p.masters_both ? 'both as masters' : ''}${p.wins ? ` · edits ${p.wins} shared` : ''}</span></div>`).join('') : '<div class="muted">none</div>';
  openPanel(`
    <h3>Patch effort</h3>
    <div>${esc(A)} <span class="muted">[${r.a.loid}]</span> + ${esc(B)} <span class="muted">[${r.b.loid}], loads later</span></div>
    <div style="margin:8px 0"><span class="badge" style="background:${sizeColor};font-size:13px">${s.size.toUpperCase()}</span> <span class="muted">score ${s.score} · ${r.seconds}s</span></div>
    <table>${items}</table>
    <div class="note" style="margin-top:6px">${meshNote(r)}</div>
    <div class="note" style="margin-top:6px">${s.shared} records both edit (${s.patched} patched, ${s.fine} fine) · ${s.clips_natural} more clips with rocks/trees · ${s.floating} floating</div>
    <div class="btns">${btn('Copy report', (r.mesh?.state === 'done' ? `${meshNote(r)}\nScore with mesh clips: ${s.score} (${s.size}); the lines below count box clips.\n\n` : '') + r.text)}</div>
    <h4>Existing patches</h4>${patches}
    ${r.touching.length ? `<h4>Other plugins editing their refs where they meet</h4>${r.touching.map((t) => `<div>${esc(t.name)} <span class="muted">[${t.loid}] · ${t.a} of ${esc(A)}'s, ${t.b} of ${esc(B)}'s</span></div>`).join('')}` : ''}
    <h4>Areas (${r.areas.length})</h4><div class="list">${areas || '<div class="muted">they never meet</div>'}</div>
    ${conflicts.length ? `<h4>Conflicts: records both edit (${conflicts.length})</h4><div class="list">${conflicts.map(shared).join('')}</div>` : ''}
    ${hubs ? `<h4>Big objects overlapping many (${r.clip_hubs.length})</h4><div class="list">${hubs}</div>` : ''}
    ${clipRows ? `<h4>Other ${r.mesh?.state === 'done' ? 'clips' : 'clip candidates'} (${rest.length})</h4><div class="list">${clipRows}</div>` : ''}
    ${(r.ground || []).length ? `<h4>Ground changed under the other's objects (${r.ground.length})</h4><div class="note">One plugin's object hangs in the air or is buried because the other changed the terrain after it. Rocks and trees last, not scored.</div><div class="list">${r.ground.map((g) => refRow(g, `${g.lift >= g.sink ? `hangs ${g.lift}` : `sunk ${g.sink}`} · ${esc(g.by)} ${g.change > 0 ? '+' : ''}${g.change}${g.natural ? ' · natural' : ''}`)).join('')}</div>` : ''}
    ${terr ? `<h4>Terrain both edit (${r.terrain.length})</h4><div class="list">${terr}</div>` : ''}
    ${nav ? `<h4>Navmesh in the same cells (${r.navmesh.length})</h4><div class="list">${nav}</div>` : ''}
    ${other.length ? `<h4>Shared records already patched or fine (${other.length})</h4><div class="list">${other.map(shared).join('')}</div>` : ''}
  `);
}

$('list-problems').onclick = () => {
  const shown = S.data.refs.filter((r) => drawMode(r) && !previewOff(r));
  const seen = new Set(), pairs = [];
  for (const r of shown) for (const [k, d, src, , sev] of clipPairs(r)) {
    const key = [r.k, k].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([d, r, S.byKey.get(k), src, sev]);
  }
  pairs.sort((a, b) => b[4] - a[4] || b[0] - a[0]);
  const fineShown = [];
  if (S.prob.hideFine) {
    for (const r of shown) for (const [k, m] of hiddenFine(r)) if (r.k < k) fineShown.push([r, S.byKey.get(k), m]);
  }
  const floats = shown.filter((r) => r.float && floatSev(r) >= S.prob.sev).sort((a, b) => floatSev(b) - floatSev(a) || b.float - a.float);
  const grounds = shown.filter((r) => r.ground && groundSev(r) >= S.prob.sev)
    .sort((a, b) => groundSev(b) - groundSev(a) || Math.max(b.ground.lift, b.ground.sink) - Math.max(a.ground.lift, a.ground.sink));
  const multi = MULTI_SEV >= S.prob.sev ? shown.filter((r) => r.multimove) : [];
  const row = (r, extra) => `<div data-key="${esc(r.k)}"><span class="id">${r.id}</span><span>${esc(r.b || r.bt)} <span class="muted">${esc(pluginName(r.lr))}</span></span>${extra ? `<span class="d">${extra}</span>` : ''}</div>`;
  const text = [
    ...pairs.map(([d, a, b, src, sev]) => `[${SEV_NAMES[sev]}] ${line(a)}  x  ${line(b)}  depth ${d} (${src})`),
    ...grounds.map((r) => line(r, groundText(r, false))),
    ...floats.map((r) => line(r, `floats ${r.float}`)),
    ...multi.map((r) => line(r, 'moved by ' + r.moved.map(pluginName).join(', '))),
  ];
  openPanel(`<h3>Problems</h3><div class="note">Among the refs shown, with the current clip filters and severity (${S.prob.sev === HIGH ? 'high only' : S.prob.sev === MEDIUM ? 'medium and high' : 'all'}), most severe first. Depth source: mesh = measured on the real shapes; box = bounds only, a candidate; pending = mesh check still running.</div>
    <div class="btns">${btn('Copy list', text.join('\n'))}</div>
    ${sec('clips', 'Clipping pairs', pairs.length, `<div class="list">${pairs.slice(0, 400).map(([d, a, b, src, sev]) =>
      `<div data-key="${esc(a.k)}"><span class="id">${a.id}</span><span>${sevChip(sev)} ${esc(a.b)} <span class="muted">${esc(pluginName(a.lr))}</span> × ${esc(b.b)} <span class="muted">${esc(pluginName(b.lr))}</span></span><span class="d">${d} <span class="muted">${src}</span>${fineMark(a, b) === 'fine' ? unfineBtn(a.k, b.k) : fineBtn(a.k, b.k)}</span></div>`).join('')}</div>`, sevCounts(pairs.map((x) => x[4])))}
    ${fineShown.length ? sec('fine', 'Marked fine, hidden', fineShown.length, `<div class="list">${fineShown.map(([a, b, m]) =>
      `<div data-key="${esc(a.k)}"><span class="id">${a.id}</span><span>${esc(a.b)} × ${esc(b.b)} <span class="muted">${esc(m.at || '')}</span></span><span class="d">${unfineBtn(a.k, b.k)}</span></div>`).join('')}</div>`) : ''}
    ${sec('ground', 'Ground changed by a later mod', grounds.length, `<div class="note">The ground under it moved after the plugin that put it there. The plugin named is the one whose terrain did it.</div><div class="list">${grounds.map((r) => row(r, `${sevChip(groundSev(r))} ${groundShort(r)} · ${r.ground.by.map(([i, d]) => `${esc(pluginName(i))} ${d > 0 ? '+' : ''}${d}`).join(', ')}`)).join('')}</div>`, sevCounts(grounds.map(groundSev)))}
    ${sec('float', 'Floating', floats.length, `<div class="list">${floats.map((r) => row(r, `${sevChip(floatSev(r))} ${r.float}`)).join('')}</div>`, sevCounts(floats.map(floatSev)))}
    ${sec('multi', 'Moved by 2+ plugins', multi.length, `<div class="list">${multi.map((r) => row(r, r.moved.map(pluginName).join(' → '))).join('')}</div>`, sevCounts(multi.map(() => MULTI_SEV)))}`);
};

// ---- the disable list -----------------------------------------------------------------------------------------
const PLIST_COLOR = new THREE.Color('#ff4fd8');
const plistHas = (k) => S.plist.items.some((i) => i.k === k);

function plistItem(r) {
  return {
    k: r.k, id: r.id, b: r.b || r.bt, bt: r.bt, w: pluginName(r.w), st: r.st,
    pos: r.pos.map((x) => Math.round(x)), grid: [Math.floor(r.pos[0] / CELL), Math.floor(r.pos[1] / CELL)],
    space: S.data.space?.edid || S.data.space?.label || '',
  };
}

async function plistChange(body) {
  let res;
  try {
    res = await api('/api/picklist', { method: 'POST', body: JSON.stringify(body) });
  } catch (e) { status(e.message, true); return; }
  setPlist(res);
  if (res.note) status('disable list: ' + res.note);
}

function plistAdd(refs) {
  // already off at the start: nothing for a patch to do
  const off = refs.filter((r) => r.st && r.st !== 'enabled');
  const on = refs.filter((r) => !off.includes(r));
  if (!on.length) { status(`not added: ${off.length === 1 ? 'it is' : 'they are'} already disabled at start`, true); return; }
  plistChange({ add: on.map(plistItem) }).then(() => {
    if (off.length) status(`disable list: added ${on.length}; skipped ${off.length} already disabled at start`);
  });
}

function setPlist(res) {
  S.plist.items = res.items || [];
  S.plist.keys = new Set(S.plist.items.map((i) => i.k));
  if (S.plist.preview && S.data) rebuild();
  S.plist.undo = res.undo || 0;
  renderPlist();
  buildSelection();
  // the details card's add / remove button
  if (S.selected && !$('details').hidden) {
    const b = $('details-body').querySelector('[data-plist-add],[data-plist-remove]');
    if (b) {
      const has = plistHas(S.selected.k);
      b.outerHTML = has ? `<button data-plist-remove="${esc(S.selected.k)}" title="Take it out of the disable list">✓ in disable list (remove)</button>`
        : `<button data-plist-add="${esc(S.selected.k)}" title="Add to the disable list">+ disable list</button>`;
    }
  }
}

function updatePickCount() {
  const n = [...S.picked].filter((k) => S.byKey.has(k)).length;
  $('pl-add').textContent = n ? `Add selected (${n})` : 'Add selected';
  $('pl-add').disabled = !n;
}

function renderPlist() {
  const items = S.plist.items;
  $('pl-n').textContent = items.length ? `(${items.length})` : '';
  $('pl-undo').disabled = !S.plist.undo;
  $('plist').classList.toggle('open', S.plist.open);
  $('pl-body').hidden = !S.plist.open;
  $('pl-select').disabled = !items.some((i) => S.byKey.has(i.k));
  $('pl-copy').disabled = $('pl-clear').disabled = $('pl-xedit').disabled = !items.length;
  if (!S.plist.open) return;
  if (!items.length) {
    $('pl-rows').innerHTML = '<div class="empty">Empty. Select objects (shift-click for more), then <b>Add selected</b>. The list is saved for this profile and stays until you change it.</div>';
    return;
  }
  const byW = new Map();
  for (const i of items) byW.set(i.w, (byW.get(i.w) || []).concat([i]));
  $('pl-rows').innerHTML = [...byW].map(([w, list]) => `<div class="grp">${esc(w)} (${list.length})</div>` + list.map((i) => {
    const here = S.byKey.get(i.k);
    const where = here ? '' : ` <span class="muted">· ${esc(i.space || '')} ${i.grid ? i.grid.join(',') : ''}</span>`;
    return `<div class="it${here ? '' : ' away'}" data-pl="${esc(i.k)}" title="${esc(i.k)}${here ? '' : ' (not in this scene: click to load around it)'}"><span class="id">${esc(here ? here.id : i.id)}</span><span class="b">${esc(i.b)}${where}</span><button class="x" data-pl-x="${esc(i.k)}" title="Remove from the list">×</button></div>`;
  }).join('')).join('');
}

$('pl-toggle').onclick = () => { S.plist.open = !S.plist.open; renderPlist(); };
$('pl-add').onclick = () => {
  const refs = [...S.picked].map((k) => S.byKey.get(k)).filter(Boolean);
  if (refs.length) { plistAdd(refs); S.plist.open = true; renderPlist(); }
};
$('pl-undo').onclick = () => plistChange({ undo: true });
$('pl-clear').onclick = () => { if (confirm(`Empty the disable list (${S.plist.items.length})? Undo brings it back.`)) plistChange({ clear: true }); };
$('pl-show').onchange = (e) => { S.plist.show = e.target.checked; buildSelection(); };
// how many refs have a problem (at the current filters), with the preview as it is now
function problemCount() {
  return S.data.refs.filter((r) => drawMode(r) && !previewOff(r) && refSeverity(r)).length;
}
$('pl-preview').onchange = (e) => {
  const before = problemCount();
  S.plist.preview = e.target.checked;
  $('plist').classList.toggle('preview', S.plist.preview);
  rebuild();
  const after = problemCount();
  const here = S.data.refs.filter((r) => S.plist.keys.has(r.k)).length;
  status(S.plist.preview ? `preview: ${here} ref(s) from the disable list drawn as disabled; refs with a problem ${before} → ${after}`
    : `preview off; refs with a problem ${before} → ${after}`);
};
$('pl-select').onclick = () => {
  const here = S.plist.items.map((i) => S.byKey.get(i.k)).filter(Boolean);
  if (!here.length) return;
  S.picked = new Set(here.map((r) => r.k));
  select(here[here.length - 1], { keep: true });
};
$('pl-copy').onclick = (e) => copy(S.plist.items.map((i) => `${i.k} ; ${i.b} · ${i.w}${i.grid ? ' · ' + (i.space || '') + ' ' + i.grid.join(',') : ''}`).join('\n'), e.target);
$('pl-rows').addEventListener('click', (e) => {
  const x = e.target.closest('[data-pl-x]');
  if (x) { plistChange({ remove: [x.dataset.plX] }); return; }
  const row = e.target.closest('[data-pl]');
  if (!row) return;
  const r = S.byKey.get(row.dataset.pl);
  if (r) { pushBack(); select(r); focusRef(r); }
  else loadScene({ ref: row.dataset.pl, radius: $('radius').value }, { select: row.dataset.pl });
});
// ---- the hand-off to xEdit: one ID file per winning plugin, for xedit/hoskope - Disable refs into patch.pas
let allPlugins = null;
$('pl-xedit').onclick = async () => {
  if (!allPlugins) { try { allPlugins = await api('/api/plugins'); } catch (e) { status(e.message, true); return; } }
  const last = localStorage.getItem('wv.patch') || '';
  openPanel(`<h3>Write for xEdit</h3>
    <div class="note">The disable list (${S.plist.items.length}) as ID files for the xEdit script <b>hoskope - Disable refs into patch</b>,
    one file per winning plugin, so each run adds one plugin's records and you can check it before the next. The script copies each
    ref's winning record into the patch and sets <b>Initially Disabled</b>; nothing else changes.</div>
    <div class="row" style="margin-top:8px"><label>Patch <input id="xe-patch" list="xe-plugins" style="width:280px" value="${esc(last)}" placeholder="My Patch.esp"></label></div>
    <datalist id="xe-plugins">${allPlugins.slice().reverse().map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>
    <div class="btns"><button id="xe-check">Check</button><button id="xe-write" disabled>Write files</button></div>
    <div id="xe-out"></div>`);
  $('xe-check').onclick = () => xeditCheck();
  $('xe-write').onclick = () => xeditWrite();
  $('xe-patch').onkeydown = (e) => { if (e.key === 'Enter') xeditCheck(); };
  if (last) xeditCheck();
};

function xeditRows(list, extra) {
  return `<div class="list">${list.map((r) => `<div data-key="${esc(r.k)}"><span class="id">${esc(r.id || '')}</span><span>${esc(r.b || '')} <span class="muted">${esc(r.k)}</span></span>${extra ? `<span class="d">${extra(r)}</span>` : ''}</div>`).join('')}</div>`;
}

function xeditPlanHtml(p, written) {
  const where = p.exists ? `<b>${esc(p.patch)}</b> (in the load order at ${p.patch_pos})` : `<b>${esc(p.patch)}</b>: <b>a new patch</b> (not in this load order). The script offers to create it in xEdit, as the CK does on its first save, with hoskope as author; the plugins below become its masters. xEdit saves it into MO2's Overwrite: move it into a mod of its own and enable it, and the viewer picks it up`;
  let h = `<div class="note" style="margin-top:8px">${where}. ${p.refs} ref(s) in ${p.files.length} file(s).</div>`;
  if (!written) h += `<div class="note"><b>Check</b> only shows what would be written. <b>Write files</b> writes them to <span class="mono">${esc(p.folder || '')}</span></div>`;
  if (written) h += `<div class="xe-done">✓ Wrote ${written.paths.length} file(s) to <span class="mono">${esc(written.folder)}</span></div>
    <div class="btns"><button id="xe-open">Open folder</button>${btn('Copy folder', written.folder)}</div>
    <div class="note">In xEdit: load the plugins, right-click in the left pane, <b>Apply Script</b>, pick <b>hoskope - Disable refs into patch</b>, then pick one file.
    Check the result, run the next file, and save. The viewer reloads by itself after the save.</div>`;
  for (const g of p.files) {
    const masters = g.new_masters.length ? `<div class="note" style="color:#e0b46a">new masters for the patch: ${g.new_masters.map(esc).join(', ')}</div>` : '';
    h += `<h4>${esc(g.plugin)} (${g.refs.length})${g.in_patch ? ' · already in the patch: only the flag is set' : ''}</h4><div class="note mono">${esc(g.file)}</div>${masters}${xeditRows(g.refs)}`;
  }
  if (p.parent.length) h += `<h4>Left out: have an enable parent (${p.parent.length})</h4><div class="note">The parent decides their state and the game ignores their own flag. Disable the parent instead, or handle them in the CK.</div>` +
    xeditRows(p.parent, (r) => `parent ${esc(r.parent.id || '')} ${esc(r.parent.base || '')}${r.parent.opposite ? ' (opposite)' : ''} · ${esc(r.parent.state)}`);
  if (p.loses.length) h += `<h4>Left out: the patch loads before their winner (${p.loses.length})</h4><div class="note">Its override would lose. Move the patch after these plugins, or pick another patch.</div>` + xeditRows(p.loses, (r) => esc(r.w));
  if (p.off.length) h += `<h4>Left out: already off at start (${p.off.length})</h4>` + xeditRows(p.off, (r) => esc(stateText(r.state)));
  if (p.missing.length) h += `<h4>Left out: not found (${p.missing.length})</h4>` + xeditRows(p.missing, (r) => esc(r.why));
  return h;
}

async function xeditCheck() {
  const patch = $('xe-patch').value.trim();
  if (!patch) return;
  $('xe-out').innerHTML = '<div class="muted">checking…</div>';
  let p;
  try { p = await api('/api/handoff?patch=' + encodeURIComponent(patch)); } catch (e) { $('xe-out').innerHTML = `<div class="err">${esc(e.message)}</div>`; $('xe-write').disabled = true; return; }
  localStorage.setItem('wv.patch', patch);
  $('xe-out').innerHTML = xeditPlanHtml(p);
  $('xe-write').disabled = !p.files.length;
}

async function xeditWrite() {
  const patch = $('xe-patch').value.trim();
  let p;
  try { p = await api('/api/handoff', { method: 'POST', body: JSON.stringify({ patch }) }); } catch (e) { status(e.message, true); return; }
  $('xe-out').innerHTML = xeditPlanHtml(p, p);
  $('xe-open').onclick = async () => {
    try { await api('/api/open-folder', { method: 'POST', body: JSON.stringify({ patch }) }); } catch (e) { status(e.message, true); }
  };
  status(`wrote ${p.refs} ref(s) in ${p.files.length} file(s) for xEdit`);
}

async function loadPlist() {
  try { setPlist(await api('/api/picklist')); } catch (e) { status(e.message, true); }
}

// for the headless test driver and the browser console
window.wv = { S, meshClip, meshOf, placed, checkPair, clipPairs, selectNav, select, focusRef, goBack, togglePick, pickMany, plistChange };

// ---- controls ------------------------------------------------------------------------------------------------
document.querySelectorAll('input[name=color]').forEach((el) => el.addEventListener('change', () => {
  S.colorMode = el.value;
  S.hidden = defaultHidden();
  buildLegend();
  rebuild();
  if (S.terrain.tint) buildTerrain();
}));
document.querySelectorAll('[data-show]').forEach((el) => el.addEventListener('change', () => {
  S.show[el.dataset.show] = el.checked;
  buildLegend();
  rebuild();
}));
document.querySelectorAll('[data-dis]').forEach((el) => el.addEventListener('change', () => { S.dis[el.dataset.dis] = el.checked; rebuild(); }));
$('dis-hide-all').onchange = (e) => { S.dis.hideAll = e.target.checked; $('dis-sub').classList.toggle('off', e.target.checked); rebuild(); };
$('box-opacity').oninput = (e) => { S.boxOpacity = +e.target.value; rebuild(); };
$('shape-mode').onchange = (e) => { S.shape = e.target.value; rebuild(); loadMeshes(); };
$('nat-mode').onchange = (e) => { S.nat = e.target.value; rebuild(); };
$('plant-mode').onchange = (e) => { S.plant = e.target.value; rebuild(); };
$('ck-colors').onchange = (e) => { S.ckColors = e.target.checked; rebuild(); };
$('dis-ghost').onchange =(e) => { S.dis.ghost = e.target.checked; rebuild(); };
$('prob-on').onchange = (e) => { S.prob.on = e.target.checked; rebuild(); };
document.querySelectorAll('[data-prob]').forEach((el) => el.addEventListener('change', () => { S.prob[el.dataset.prob] = el.checked; rebuild(); }));
$('prob-sev').onchange = (e) => { S.prob.sev = +e.target.value; rebuild(); };
$('clip-depth').oninput = (e) => { S.prob.depth = +e.target.value; $('clip-depth-v').textContent = e.target.value; rebuild(); };
$('clip-nat').onchange = (e) => { S.prob.nat = e.target.checked; rebuild(); };
$('clip-mesh').onchange = (e) => { S.prob.mesh = e.target.checked; rebuild(); runMeshClips(); };
$('nav-on').onchange = (e) => { S.nav.on = e.target.checked; buildNavmesh(); invalidate(); };
$('nav-buried').onchange = (e) => { S.nav.buried = e.target.checked; buildNavmesh(); invalidate(); };
$('nav-overlap').onchange = (e) => { S.nav.overlap = e.target.checked; buildNavmesh(); invalidate(); };
$('list-nav').onclick = () => {
  if (!S.nav.on) { $('nav-on').checked = true; S.nav.on = true; buildNavmesh(); }
  const navs = S.data.navmeshes;
  const row = (n, extra) => `<div data-nav="${esc(n.k)}"><span class="id">${n.id}</span><span>${esc(pluginName(n.p))}${n.w !== n.p ? ` <span class="muted">won by ${esc(pluginName(n.w))}</span>` : ''}${n.cell ? ` <span class="muted">· ${n.cell.join(',')}</span>` : ''}</span><span class="d">${extra}</span></div>`;
  const partly = navs.filter((n) => n.buried.length && !navSunk(n)).sort((a, b) => b.buried.length - a.buried.length);
  const sunk = navs.filter(navSunk);
  const over = navs.filter((n) => n.overlap_tris.length).sort((a, b) => b.overlap_tris.length - a.overlap_tris.length);
  const byPlugin = new Map();
  for (const n of navs) { const k = pluginName(n.p); byPlugin.set(k, (byPlugin.get(k) || []).concat([n])); }
  const plugins = [...byPlugin].sort((a, b) => b[1].length - a[1].length).map(([name, list]) => {
    const edited = list.filter((n) => n.w !== n.p).length;
    return `<div><span>${esc(name)}</span><span class="d">${list.length}${edited ? ` · ${edited} won by others` : ''}</span></div>`;
  }).join('');
  const added = navs.filter((n) => !S.data.plugins[n.p].vanilla);
  const editedVanilla = navs.filter((n) => S.data.plugins[n.p].vanilla && !S.data.plugins[n.w].vanilla);
  openPanel(`<h3>Navmesh</h3>
    <div class="note">${navs.length} navmeshes in this area: ${added.length} added by mods, ${editedVanilla.length} vanilla ones a mod edits. The CK shows only the loaded result; this shows which plugin each comes from.</div>
    ${partly.length ? sec('nav-partly', 'Partly under the terrain', partly.length, `<div class="note">Triangles more than 16 units under the ground: unreachable, often after a landscape change.</div><div class="list">${partly.map((n) => row(n, `${n.buried.length} of ${n.t.length / 3}`)).join('')}</div>`) : ''}
    ${over.length ? sec('nav-over', 'On top of another navmesh', over.length, `<div class="list">${over.map((n) => row(n, `${n.overlap_tris.length} tris`)).join('')}</div>`) : ''}
    ${sunk.length ? sec('nav-sunk', 'Sunk entirely', sunk.length, `<div class="note">All of it under the terrain: usually done on purpose, to retire a navmesh without deleting it.</div><div class="list">${sunk.map((n) => row(n, `${n.t.length / 3} tris`)).join('')}</div>`) : ''}
    ${sec('nav-by', 'Added by', byPlugin.size, `<div class="list">${plugins}</div>`)}
    ${sec('nav-mods', "Mods' navmeshes and edits", added.length + editedVanilla.length, `<div class="list">${added.concat(editedVanilla).map((n) => row(n, `${n.t.length / 3} tris`)).join('')}</div>`)}`);
};
$('clip-hide-fine').onchange = (e) => { S.prob.hideFine = e.target.checked; rebuild(); };
$('clip-a').onchange = (e) => { S.prob.a = +e.target.value; rebuild(); };
$('clip-b').onchange = (e) => { S.prob.b = +e.target.value; rebuild(); };
$('show-terrain').onchange = (e) => { S.terrain.on = e.target.checked; groups.terrain.visible = e.target.checked; };
$('show-grid').onchange = (e) => { S.terrain.grid = e.target.checked; groups.grid.visible = e.target.checked; };
$('tint-terrain').onchange = (e) => { S.terrain.tint = e.target.checked; buildTerrain(); };
$('terrain-opacity').oninput = (e) => {
  S.terrain.opacity = +e.target.value;
  for (const m of groups.terrain.children) {
    m.material.opacity = S.terrain.opacity;
    m.material.transparent = S.terrain.opacity < 1;
    m.material.depthWrite = S.terrain.opacity >= 1;
    m.material.needsUpdate = true;
  }
};

$('load-here').onclick = () => {
  const t = controls.target;
  loadScene({ at: `${Math.round(t.x + O.x)},${Math.round(t.y + O.y)}`, radius: $('radius').value, world: S.params.world, cell: S.params.cell });
};
// re-read the load order and rebuild the same scene; auto: after a save, with what changed
let reloading = false;
async function reloadLoadOrder(auto = null) {
  if (reloading) return;
  reloading = true;
  status(auto ? `${auto} changed: re-reading…` : 're-reading the load order…');
  try {
    await api('/api/reload' + (auto ? '?auto=1' : ''), { method: 'POST' });
    S.reviewed = null;   // marks are kept per profile
    loadProfiles();
    const sel = S.selected?.k;
    const report = !$('panel').hidden && $('panel-body').querySelector('h3')?.textContent === 'Patch effort' ? $('panel-body').innerHTML : null;
    await loadScene({ ...S.params, radius: $('radius').value }, { keepCamera: true, keepPanel: report });
    if (sel && S.byKey.get(sel) && !report) select(S.byKey.get(sel));
    if (auto) status(`rebuilt after ${auto} changed (${new Date().toLocaleTimeString()})`);
  } catch (e) {
    status(e.message, true);
  } finally {
    reloading = false;
  }
}
$('reload').onclick = () => reloadLoadOrder();

// MO2 profile: follow MO2's selection, or a fixed one
async function loadProfiles() {
  let p;
  try { p = await api('/api/profiles'); } catch { return; }
  $('profile').innerHTML = `<option value="">follow MO2${p.mo2 ? ` (${esc(p.mo2)})` : ''}</option>` +
    p.profiles.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  $('profile').value = p.follow ? '' : p.current;
}
$('profile').onchange = async (e) => {
  if (reloading) return;
  const v = e.target.value;
  reloading = true;
  status(v ? `switching to profile ${v}…` : 'following the profile selected in MO2…');
  try {
    await api('/api/profile', { method: 'POST', body: JSON.stringify(v ? { profile: v } : { follow: true }) });
    S.reviewed = null;
    const sel = S.selected?.k;
    await loadScene({ ...S.params, radius: $('radius').value }, { keepCamera: true });
    if (sel && S.byKey.get(sel)) select(S.byKey.get(sel));
  } catch (err) {
    status(err.message, true);
  } finally {
    reloading = false;
    loadProfiles();
  }
};
loadProfiles();

// watch for saved plugins: the server compares file sizes and times with when it read them
setInterval(async () => {
  if (!$('auto-reload').checked || !S.data || reloading || document.hidden) return;
  let c;
  try { c = await api('/api/changes'); } catch { return; }
  if (!c.plugins.length && !c.profile && !c.switch) return;
  if (c.settling && !c.switch) { status('a plugin is being saved…'); return; }   // wait until the file is complete
  const what = c.switch ? `MO2's profile (now ${c.switch})` :
    c.plugins.length ? (c.plugins.length > 3 ? `${c.plugins.length} plugins` : c.plugins.join(', ')) : 'the MO2 profile';
  reloadLoadOrder(what);
}, 2500);

$('search-form').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('search').value.trim();
  if (!q) return;
  const box = $('search-results');
  // a ref already in the scene: select it without asking the server
  const local = S.data?.refs.find((r) => r.id.toLowerCase() === q.toLowerCase() || r.k.toLowerCase() === q.toLowerCase());
  if (local) { box.innerHTML = ''; select(local); focusRef(local); return; }
  // a base object's EditorID: list its refs in this scene
  const ofBase = S.data?.refs.filter((r) => r.b.toLowerCase() === q.toLowerCase()) || [];
  if (ofBase.length) {
    box.innerHTML = ofBase.map((r) => `<div data-key="${esc(r.k)}">${r.id} ${esc(r.b)} <span class="muted">${esc(pluginName(r.lr))}${r.st !== 'enabled' ? ' · off' : ''}</span></div>`).join('');
    box.onclick = (ev) => { const r = S.byKey.get(ev.target.closest('[data-key]')?.dataset.key); if (r) { select(r); focusRef(r); } };
    return;
  }
  box.innerHTML = '<div class="muted">searching…</div>';
  let res;
  try { res = await api('/api/find?q=' + encodeURIComponent(q)); } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (!res.results.length) { box.innerHTML = '<div class="err">nothing found</div>'; return; }
  box.innerHTML = res.results.map((r, i) => `<div data-i="${i}">${esc(r.label)}</div>`).join('');
  box.onclick = (ev) => {
    const r = res.results[ev.target.closest('[data-i]')?.dataset.i];
    if (r) go(r);
  };
  if (res.results.length === 1) go(res.results[0]);
};

function go(r) {
  const radius = $('radius').value;
  if (r.kind === 'ref') {
    const local = S.byKey.get(r.k);
    if (local) { select(local); focusRef(local); return; }
    loadScene({ ref: r.k, radius });
  } else if (r.kind === 'point') {
    loadScene({ at: `${Math.round(r.x)},${Math.round(r.y)}`, radius, world: r.world || S.params.world });
  } else {
    status(`${r.label}: not a place to show`, true);
  }
}

// ---- start ---------------------------------------------------------------------------------------------------------
resize();
animate();
(async () => {
  const q = Object.fromEntries(new URLSearchParams(location.search));
  const params = (q.at || q.ref || q.plugin) ? q : await api('/api/start');
  delete params.profile;
  S.off = (params.off || '').split('|').filter(Boolean);
  S.diff = params.diff || null;
  loadScene(params);
})();
