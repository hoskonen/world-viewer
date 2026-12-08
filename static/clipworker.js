// Runs the mesh clip check (meshclip.js) off the page's main thread, so the view stays smooth.
//
// in:  { type: 'models', models: { path: { pos, idx } } }      meshes, sent once per model
//      { type: 'check', token, pairs: [[pairKey, keyA, pathA, matA, keyB, pathB, matB], ...] }
//      { type: 'cancel' }
// out: { type: 'results', token, items: [[pairKey, n, d, partial], ...] }   every ~150 ms
//      { type: 'done', token, ms }
import { placeVertices, bounds, checkPair } from './meshclip.js';

const models = new Map();   // path -> { pos, idx }
let job = null;

function placed(cache, key, path, mat) {
  let p = cache.get(key);
  if (!p) {
    const m = models.get(path);
    const v = placeVertices({ attributes: { position: { array: m.pos } } }, mat);
    p = { v, idx: m.idx, b: bounds(v) };
    cache.set(key, p);
  }
  return p;
}

function step() {
  if (!job) return;
  const { token, pairs, cache, t0 } = job;
  const items = [];
  const until = performance.now() + 150;
  while (job.i < pairs.length && performance.now() < until) {
    const [pk, ka, pa, ma, kb, pb, mb] = pairs[job.i++];
    const a = placed(cache, ka, pa, ma), b = placed(cache, kb, pb, mb);
    const r = checkPair(a.v, a.idx, a.b, b.v, b.idx, b.b);
    items.push([pk, r.n, r.d, !!r.partial]);
  }
  postMessage({ type: 'results', token, items });
  if (job.i < pairs.length) setTimeout(step, 0);   // let 'cancel' and new jobs in
  else {
    postMessage({ type: 'done', token, ms: performance.now() - t0 });
    job = null;
  }
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'models') for (const [path, g] of Object.entries(m.models)) models.set(path, g);
  else if (m.type === 'cancel') job = null;
  else if (m.type === 'check') {
    const running = job;
    job = { token: m.token, pairs: m.pairs, i: 0, cache: new Map(), t0: performance.now() };
    if (!running) step();
  }
};
