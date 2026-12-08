// World viewer front end: draws the scene the server builds (wv/scene.py) and lets you filter and pick.
// Coordinates are game units, Z up, relative to scene.origin so float32 stays precise.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { placeVertices, bounds, checkPair } from './meshclip.js';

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
  nat: 'solid',          // rocks, cliffs, drifts, trees: 'solid' | 'outline' (see-through) | 'hidden'
  dis: { hideAll: false, disabled: true, parent: true, parked: false, deleted: false, ghost: true },
  prob: { on: false, clip: true, float: true, multi: true, depth: 16, nat: true, a: -1, b: -1, mesh: true },
  terrain: { on: true, grid: true, tint: false, opacity: 1 },
  boxOpacity: 1,
  shape: 'meshes',       // 'meshes' (real models) | 'boxes' (OBND)
  overlay: { key: true, names: false },
  visible: [],           // refs drawn right now (solid and ghost)
  off: [],               // plugin display names left out of the load order (server rebuilds the scene)
  diff: null,            // plugin display name whose effect is shown
  diffShow: { added: true, moved: true, disabled: true, enabled: true, deleted: true, edited: true, touched: true, rest: 'dim' },
  colorCache: new Map(), // plugin name -> colour, so colours stay put when plugins are turned off
  selected: null,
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
const PROB_COLORS = { clip: new THREE.Color('#ff2d2d'), float: new THREE.Color('#ff9f1a'), multi: new THREE.Color('#e040fb') };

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

const groups = { objects: new THREE.Group(), terrain: new THREE.Group(), grid: new THREE.Group(), overlay: new THREE.Group() };
Object.values(groups).forEach((g) => scene3.add(g));
const unitBox = new THREE.BoxGeometry(1, 1, 1);
unitBox.userData.keep = true;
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

const NAME_MAX = 40;
const namePool = [];
const nv = new THREE.Vector3();
function placeNames(w, h) {
  const box = $('objlabels');
  if (!S.overlay.names || !S.data) { namePool.forEach((el) => { el.style.display = 'none'; }); return; }
  const t = controls.target;
  const near = [];
  for (const r of S.visible) {
    const dx = r.c[0] - O.x - t.x, dy = r.c[1] - O.y - t.y, dz = r.c[2] - O.z - t.z;
    near.push([dx * dx + dy * dy + dz * dz, r]);
  }
  near.sort((a, b) => a[0] - b[0]);
  let n = 0;
  const taken = [];   // screen spots already labelled: nearer objects win, overlapping labels are skipped
  for (const [, r] of near) {
    if (n >= NAME_MAX) break;
    nv.set(r.c[0] - O.x, r.c[1] - O.y, r.c[2] - O.z + Math.max(...r.h) * 0.6).project(camera);
    if (nv.z > 1 || Math.abs(nv.x) > 1 || Math.abs(nv.y) > 1) continue;
    const sx = (nv.x + 1) / 2 * w, sy = (1 - nv.y) / 2 * h;
    if (taken.some(([x, y]) => Math.abs(x - sx) < 110 && Math.abs(y - sy) < 16)) continue;
    taken.push([sx, sy]);
    let el = namePool[n];
    if (!el) { el = document.createElement('div'); box.append(el); namePool.push(el); }
    const i = colorIdx(r);
    const c = S.data.diff ? (r.d ? DIFF_COLORS[r.d] : GRAY) : (S.colors[i] || GRAY);
    el.textContent = shortName(pluginName(i)) + (S.data.diff && r.d ? ` · ${r.d}` : '');
    el.style.color = '#' + c.getHexString();
    el.style.display = '';
    el.style.transform = `translate(-50%,-100%) translate(${sx}px, ${sy}px)`;
    n++;
  }
  for (let k = n; k < namePool.length; k++) namePool[k].style.display = 'none';
}
$('show-key').onchange = (e) => { S.overlay.key = e.target.checked; buildKey(); };
$('show-names').onchange = (e) => { S.overlay.names = e.target.checked; };

// ---- helpers ---------------------------------------------------------------------------------------
function status(msg, err = false) {
  const s = $('status');
  s.textContent = msg;
  s.className = err ? 'err' : '';
}

async function api(path, opts) {
  const res = await fetch(path, opts);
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
function clipPairs(r) {
  if (!r.clip) return [];
  const out = [];
  for (const [k, boxDepth] of r.clip) {
    const o = S.byKey.get(k);
    if (!o) continue;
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
    out.push([k, d, src]);
  }
  return out;
}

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
    if (S.selected && !$('panel').hidden) select(S.selected);
  }
};

function problemOf(r) {
  if (S.prob.clip && clipPairs(r).length) return 'clip';
  if (S.prob.float && r.float) return 'float';
  if (S.prob.multi && r.multimove) return 'multi';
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
  if (r.nat && S.nat === 'hidden') return null;
  const shape = r.nat && S.nat === 'outline' ? 'ghost' : 'solid';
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
function refColor(r, prob) {
  if (S.data.diff) return r.d ? DIFF_COLORS[r.d] : GRAY.clone().lerp(new THREE.Color('#ffffff'), 0.3);
  const c = S.colors[colorIdx(r)] || GRAY;
  if (S.prob.on && !prob) return c.clone().lerp(GRAY, 0.8);
  return c;
}

// the geometry a ref is drawn with: a cached mesh, null (model has nothing visible), undefined (a box)
function geoOf(r) {
  if (S.shape !== 'meshes' || r.m === undefined) return undefined;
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
    if (lists.solid.length) addInstanced(g, lists.solid, meshMat, meshMatrix, probs);
    if (lists.ghost.length) addInstanced(g, lists.ghost, meshGhostMat, meshMatrix, probs);
  }

  const edgeColor = (r) => {
    const p = probs.get(r);
    if (p) return PROB_COLORS[p];
    return refColor(r, false).clone().multiplyScalar(0.55);
  };
  // outlines: every box; for meshes only the see-through ones and those with a problem
  const meshed = (r) => geoOf(r) !== undefined;
  const solidEdges = boxes.solid.concat(solid.filter((r) => meshed(r) && probs.get(r)));
  const ghostEdges = boxes.ghost.concat(ghost.filter((r) => meshed(r) && (probs.get(r) || r.st !== 'enabled')));
  groups.objects.add(edgeLines(solidEdges, edgeColor, new THREE.LineBasicMaterial({ vertexColors: true })));
  groups.objects.add(edgeLines(ghostEdges, (r) => probs.get(r) ? PROB_COLORS[probs.get(r)] : refColor(r, false),
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.7 })));
  if (S.data.diff && S.diffShow.moved) buildMoveGhosts(solid.concat(ghost));
  S.visible = solid.concat(ghost);
  buildKey();
  updateCounts(solid.length, ghost.length);
}

// fetch the meshes of the scene's models that are not loaded yet, then draw them
async function loadMeshes() {
  if (S.shape !== 'meshes' || !S.data) return;
  const want = S.data.models.filter((m) => !meshGeo.has(m) && !meshMissing.has(m));
  if (!want.length) { runMeshClips(); return; }
  const token = ++meshLoading;
  const CHUNK = 40;
  let tris = 0;
  for (let i = 0; i < want.length; i += CHUNK) {
    status(`loading meshes ${i}/${want.length}…`);
    const part = want.slice(i, i + CHUNK);
    let buf;
    try {
      const res = await fetch('/api/meshes', { method: 'POST', body: JSON.stringify({ m: part }) });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      buf = await res.arrayBuffer();
    } catch (e) {
      status(`meshes: ${e.message}`, true);
      return;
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
      meshGeo.set(path, g);
      tris += nt;
    }
    if (token !== meshLoading) return;   // a newer scene took over
    rebuild();
  }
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

function buildTerrain() {
  invalidate();
  disposeGroup(groups.terrain);
  disposeGroup(groups.grid);
  $('labels').innerHTML = '';
  cellLabels = [];
  const N = 33, STEP = 128, CELL = 4096;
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
  const r = S.selected;
  if (!r) return;
  const onTop = () => new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true });
  const sel = edgeLines([r], () => new THREE.Color('#ffd24a'), onTop());
  sel.renderOrder = 10;
  groups.overlay.add(sel);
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
  buildSelection();
}

// ---- legend and counts ------------------------------------------------------------------------------------
function updateCounts() {
  const refs = S.data.refs;
  const by = (f) => refs.filter(f).length;
  for (const k of ['object', 'actor', 'marker', 'light', 'fx']) $('n-' + k).textContent = by((r) => r.kind === k);
  $('n-nat').textContent = by((r) => r.nat);
  for (const k of ['disabled', 'parent', 'parked', 'deleted']) $('n-' + k).textContent = by((r) => r.st === k);
  const shown = refs.filter((r) => drawMode(r));
  $('n-clip').textContent = S.prob.clip ? shown.filter((r) => clipPairs(r).length).length : '';
  $('n-float').textContent = shown.filter((r) => r.float).length;
  $('n-multi').textContent = shown.filter((r) => r.multimove).length;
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
  loadScene({ ...S.params, radius: $('radius').value }, { keepCamera: true, select: sel });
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
async function loadScene(params, { keepCamera = false, keepPanel = null, select: selectKey = null } = {}) {
  status(S.diff ? `comparing with and without ${S.diff}…` : 'building scene…');
  params = { ...params, off: S.off.join('|') || undefined, diff: S.diff || undefined };
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  let data;
  try {
    data = await api('/api/scene?' + q);
  } catch (e) {
    status(e.message, true);
    return;
  }
  S.data = data;
  S.params = params;
  meshClip.clear();
  placedCache.clear();
  clipRun++;
  clipJob = null;
  clipWorker.postMessage({ type: 'cancel' });
  $('panel').hidden = true;   // lists and details belong to the previous scene
  if (keepPanel) openPanel(keepPanel);   // ...except a patch report, which is about plugins, not the scene
  history.replaceState(null, '', '/?' + q);
  S.byKey = new Map(data.refs.map((r) => [r.k, r]));
  const counts = data.plugins.map(() => 0);
  for (const r of data.refs) counts[r.p]++, counts[r.w]++, counts[r.lr]++;
  S.colors = assignColors(data.plugins, counts);
  S.hidden = defaultHidden();
  S.selected = null;
  O.set(...data.origin);
  $('radius').value = Math.round(data.radius);
  $('scene-title').textContent = `${data.title} · ${data.space.edid || data.space.label} · profile ${data.profile}`;
  document.title = `World viewer · ${data.title}`;
  buildTerrain();
  buildLegend();
  rebuild();
  if (selectKey && S.byKey.get(selectKey)) select(S.byKey.get(selectKey));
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
      (r.float && S.prob.float ? `<br><span style="color:#ffb347">floats ${r.float} above the ground</span>` : '') +
      (r.multimove && S.prob.multi ? `<br><span style="color:#ea80fc">moved by ${r.moved.map(pluginName).map(esc).join(', ')}</span>` : '');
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
  if (h?.ref) select(h.ref);
});
renderer.domElement.addEventListener('dblclick', (ev) => {
  const h = pick(ev);
  if (h) controls.target.copy(h.point);
});
window.addEventListener('keydown', (ev) => {
  if (ev.target.tagName === 'INPUT' || ev.target.tagName === 'SELECT') return;
  if (ev.key === 'Escape') { S.selected = null; buildSelection(); $('panel').hidden = true; }
  if ((ev.key === 'f' || ev.key === 'F') && S.selected) focusRef(S.selected);
});

function focusRef(r) {
  const t = new THREE.Vector3(r.c[0] - O.x, r.c[1] - O.y, r.c[2] - O.z);
  const off = camera.position.clone().sub(controls.target);
  const want = Math.max(400, Math.hypot(...r.h) * 4);
  off.setLength(want);
  controls.target.copy(t);
  camera.position.copy(t).add(off);
}

async function select(r) {
  S.selected = r;
  buildSelection();
  openPanel(`<h3>${esc(r.b || r.bt)}</h3><div class="ids"><b>${r.id}</b> · ${esc(r.k)}</div><div class="muted">loading…</div>`);
  let d;
  try {
    d = await api('/api/ref?k=' + encodeURIComponent(r.k) + (S.off.length ? '&off=' + encodeURIComponent(S.off.join('|')) : ''));
  } catch (e) {
    openPanel(`<h3>${esc(r.k)}</h3><div class="err">${esc(e.message)}</div>`);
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

function btn(label, text) {
  return `<button data-copy="${esc(text)}" title="${esc(text)}">${esc(label)}</button>`;
}
$('panel').addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (b) { copy(b.dataset.copy, b); return; }
  const row = e.target.closest('[data-key]');
  if (row) {
    const r = S.byKey.get(row.dataset.key);
    if (r) { select(r); focusRef(r); } else status(`${row.dataset.key} is not in this scene`, true);
    return;
  }
  // report rows: a ref (select it, or load a scene around it, keeping the report open) or a place
  const ref = e.target.closest('[data-ref]');
  if (ref) {
    const r = S.byKey.get(ref.dataset.ref);
    if (r) { S.selected = r; buildSelection(); focusRef(r); return; }
    const body = $('panel-body').innerHTML;
    loadScene({ ref: ref.dataset.ref, radius: $('radius').value }, { keepPanel: body });
    return;
  }
  const at = e.target.closest('[data-at]');
  if (at) loadScene({ at: at.dataset.at, radius: at.dataset.radius || $('radius').value, world: S.params.world }, { keepPanel: $('panel-body').innerHTML });
});

function renderDetails(r, d) {
  const fmt = (v) => v.map((x) => x.toFixed(1)).join(', ');
  const stateBadge = `<span class="badge ${d.state}">${d.state === 'enabled' ? 'enabled at start' : stateText(d.state)}</span>`;
  const probs = [];
  const clips = clipPairs(r);
  if (clips.length) probs.push(`<span class="badge clip">clips ${clips.length}</span>`);
  if (r.float) probs.push(`<span class="badge float">floats ${r.float}</span>`);
  if (r.multimove) probs.push(`<span class="badge multi">moved by ${r.moved.length} plugins</span>`);
  const ep = d.enable_parent;
  const rows = [
    ['Base', `${esc(d.base.type)} ${esc(d.base.edid)}<br><span class="mono">${esc(d.base.id || '')} · ${esc(d.base.record || '')}</span>`],
    ['Placed by', esc(d.chain[0]?.plugin)],
    ['Winner', esc(d.chain[d.chain.length - 1]?.plugin)],
    ['Cell', d.cell ? `${esc(d.cell_edid)} <span class="mono">${esc(d.cell)}</span>${d.grid ? ` · grid ${d.grid.join(', ')}` : ''}` : esc(d.space_edid)],
    ['Position', `<span class="mono">${fmt(d.pos)}</span>`],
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

  const clipList = clips.sort((a, b) => b[1] - a[1]).map(([k, dep, src]) => {
    const o = S.byKey.get(k);
    return `<div data-key="${esc(k)}"><span class="id">${o.id}</span><span>${esc(o.b || o.bt)} <span class="muted">${esc(pluginName(o.lr))}</span></span><span class="d">${dep} <span class="muted">${src}</span></span></div>`;
  }).join('');

  const pos = d.pos.map((x) => x.toFixed(0)).join(', ');
  openPanel(`
    <h3>${esc(d.base.edid || d.base.type)}</h3>
    <div class="ids"><b>${d.id}</b> · ${esc(d.k)}</div>
    <div class="note">CK: same object ID; its load index is the plugin's slot among the files the CK loaded.</div>
    <div>${stateBadge}${probs.join('')}${r.d ? `<span class="badge" style="background:#${DIFF_COLORS[r.d].clone().multiplyScalar(0.55).getHexString()}">${esc(S.data.diff.plugin)} ${esc(DIFF_TEXT[r.d].split(' (')[0])} it</span>` : ''}</div>
    ${S.off.length ? `<div class="note">computed without: ${esc(S.off.join(', '))}</div>` : ''}
    <div class="btns">
      ${btn('prid', 'prid ' + d.id)}
      ${btn('moveto', 'player.moveto ' + d.id)}
      ${btn('prid + disable', `prid ${d.id}; disable`)}
      ${btn('coords', pos)}
      ${btn('setpos', `player.setpos x ${d.pos[0].toFixed(0)}; player.setpos y ${d.pos[1].toFixed(0)}; player.setpos z ${(d.pos[2] + 100).toFixed(0)}`)}
      ${btn('Plugin:ID', d.k)}
    </div>
    <table>${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>
    <h4>Who placed and edited it</h4>
    <table class="chain">${chain}</table>
    ${clips.length ? `<h4>Clips into (depth, game units)</h4><div class="note">mesh: measured on the real shapes (yellow points: where they cross) · box: bounds only · pending: mesh check not done yet</div><div class="list">${clipList}</div>` : ''}
    ${r.multimove ? `<h4>Moved by</h4><div>${r.moved.map(pluginName).map(esc).join(' → ')}</div>` : ''}
  `);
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
    html += `<h4>${title} (${refs.length})</h4><div class="list">` + refs.map((r) =>
      `<div data-key="${esc(r.k)}"><span class="id">${r.id}</span><span>${esc(r.b || r.bt)} <span class="muted">${esc(pluginName(r.lr))}${r.cause ? ' · via ' + esc(r.cause) : ''}</span></span></div>`).join('') + '</div>';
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
  // show the pair's problems in the view
  if (!S.prob.on) { $('prob-on').checked = true; S.prob.on = true; rebuild(); }
};

function renderReport(r) {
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
  const clipRows = rest.map((c) => `<div data-ref="${esc(c.a.k)}"><span class="id">${c.a.id}</span><span>${esc(c.a.base)} × ${esc(c.b.base)} <span class="muted">${c.b.id}</span></span><span class="d">${c.depth}</span></div>`).join('');
  const areas = r.areas.map((x) => `<div data-at="${x.at}" data-radius="${x.radius}"><span>${esc(x.world_edid)} at ${x.at}</span><span class="d">${x.cells.length} cells · ${x.clips} clips</span></div>`).join('');
  const terr = r.terrain.map((t) => `<div data-at="${(t.cell[0] + 0.5) * 4096},${(t.cell[1] + 0.5) * 4096}"><span class="id">${t.cell.join(',')}</span><span>${esc(t.edid)} <span class="muted">wins ${esc(t.winner)} · ${esc(A)}: ${esc(t.a.join(', '))} · ${esc(B)}: ${esc(t.b.join(', '))}</span></span></div>`).join('');
  const nav = r.navmesh.map((n) => `<div data-at="${(n.cell[0] + 0.5) * 4096},${(n.cell[1] + 0.5) * 4096}"><span class="id">${n.cell.join(',')}</span><span class="muted">${esc(A)}: ${n.a.new} new, ${n.a.edited} edited · ${esc(B)}: ${n.b.new} new, ${n.b.edited} edited</span></div>`).join('');
  const patches = r.patches.length ? r.patches.map((p) => `<div>${esc(p.name)} <span class="muted">[${p.loid}] ${p.masters_both ? 'both as masters' : ''}${p.wins ? ` · edits ${p.wins} shared` : ''}</span></div>`).join('') : '<div class="muted">none</div>';
  openPanel(`
    <h3>Patch effort</h3>
    <div>${esc(A)} <span class="muted">[${r.a.loid}]</span> + ${esc(B)} <span class="muted">[${r.b.loid}], loads later</span></div>
    <div style="margin:8px 0"><span class="badge" style="background:${sizeColor};font-size:13px">${s.size.toUpperCase()}</span> <span class="muted">score ${s.score} · ${r.seconds}s</span></div>
    <table>${items}</table>
    <div class="note" style="margin-top:6px">${s.shared} records both edit (${s.patched} patched, ${s.fine} fine) · ${s.clips_natural} more clips with rocks/trees · ${s.floating} floating</div>
    <div class="btns">${btn('Copy report', r.text)}</div>
    <h4>Existing patches</h4>${patches}
    ${r.touching.length ? `<h4>Other plugins editing their refs where they meet</h4>${r.touching.map((t) => `<div>${esc(t.name)} <span class="muted">[${t.loid}] · ${t.a} of ${esc(A)}'s, ${t.b} of ${esc(B)}'s</span></div>`).join('')}` : ''}
    <h4>Areas (${r.areas.length})</h4><div class="list">${areas || '<div class="muted">they never meet</div>'}</div>
    ${conflicts.length ? `<h4>Conflicts: records both edit (${conflicts.length})</h4><div class="list">${conflicts.map(shared).join('')}</div>` : ''}
    ${hubs ? `<h4>Big objects overlapping many (${r.clip_hubs.length})</h4><div class="list">${hubs}</div>` : ''}
    ${clipRows ? `<h4>Other clip candidates (${rest.length})</h4><div class="list">${clipRows}</div>` : ''}
    ${terr ? `<h4>Terrain both edit (${r.terrain.length})</h4><div class="list">${terr}</div>` : ''}
    ${nav ? `<h4>Navmesh in the same cells (${r.navmesh.length})</h4><div class="list">${nav}</div>` : ''}
    ${other.length ? `<h4>Shared records already patched or fine (${other.length})</h4><div class="list">${other.map(shared).join('')}</div>` : ''}
  `);
}

$('list-problems').onclick = () => {
  const shown = S.data.refs.filter((r) => drawMode(r));
  const seen = new Set(), pairs = [];
  for (const r of shown) for (const [k, d, src] of clipPairs(r)) {
    const key = [r.k, k].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([d, r, S.byKey.get(k), src]);
  }
  pairs.sort((a, b) => b[0] - a[0]);
  const floats = shown.filter((r) => r.float).sort((a, b) => b.float - a.float);
  const multi = shown.filter((r) => r.multimove);
  const row = (r, extra) => `<div data-key="${esc(r.k)}"><span class="id">${r.id}</span><span>${esc(r.b || r.bt)} <span class="muted">${esc(pluginName(r.lr))}</span></span>${extra ? `<span class="d">${extra}</span>` : ''}</div>`;
  const text = [
    ...pairs.map(([d, a, b, src]) => `${line(a)}  x  ${line(b)}  depth ${d} (${src})`),
    ...floats.map((r) => line(r, `floats ${r.float}`)),
    ...multi.map((r) => line(r, 'moved by ' + r.moved.map(pluginName).join(', '))),
  ];
  openPanel(`<h3>Problems</h3><div class="note">Among the refs shown, with the current clip filters. Depth source: mesh = measured on the real shapes; box = bounds only, a candidate; pending = mesh check still running.</div>
    <div class="btns">${btn('Copy list', text.join('\n'))}</div>
    <h4>Clipping pairs (${pairs.length})</h4><div class="list">${pairs.slice(0, 400).map(([d, a, b, src]) =>
      `<div data-key="${esc(a.k)}"><span class="id">${a.id}</span><span>${esc(a.b)} <span class="muted">${esc(pluginName(a.lr))}</span> × ${esc(b.b)} <span class="muted">${esc(pluginName(b.lr))}</span></span><span class="d">${d} <span class="muted">${src}</span></span></div>`).join('')}</div>
    <h4>Floating (${floats.length})</h4><div class="list">${floats.map((r) => row(r, r.float)).join('')}</div>
    <h4>Moved by 2+ plugins (${multi.length})</h4><div class="list">${multi.map((r) => row(r, r.moved.map(pluginName).join(' → '))).join('')}</div>`);
};

// for the headless test driver and the browser console
window.wv = { S, meshClip, meshOf, placed, checkPair, clipPairs };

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
$('dis-ghost').onchange = (e) => { S.dis.ghost = e.target.checked; rebuild(); };
$('prob-on').onchange = (e) => { S.prob.on = e.target.checked; rebuild(); };
document.querySelectorAll('[data-prob]').forEach((el) => el.addEventListener('change', () => { S.prob[el.dataset.prob] = el.checked; rebuild(); }));
$('clip-depth').oninput = (e) => { S.prob.depth = +e.target.value; $('clip-depth-v').textContent = e.target.value; rebuild(); };
$('clip-nat').onchange = (e) => { S.prob.nat = e.target.checked; rebuild(); };
$('clip-mesh').onchange = (e) => { S.prob.mesh = e.target.checked; rebuild(); runMeshClips(); };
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
$('reload').onclick = async () => {
  status('re-reading the load order…');
  try {
    await api('/api/reload', { method: 'POST' });
  } catch (e) { status(e.message, true); return; }
  const sel = S.selected?.k;
  await loadScene({ ...S.params, radius: $('radius').value }, { keepCamera: true });
  if (sel && S.byKey.get(sel)) select(S.byKey.get(sel));
};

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
    loadScene({ at: `${Math.round(r.x)},${Math.round(r.y)}`, radius, world: S.params.world });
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
