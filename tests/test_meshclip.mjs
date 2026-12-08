// The mesh clip check on shapes with known answers.   node tests/test_meshclip.mjs
import { bounds, checkPair } from '../static/meshclip.js';

let failed = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failed++; };

// an axis-aligned box as a closed mesh, faces wound outwards
function box(lo, hi) {
  const v = [];
  for (let i = 0; i < 8; i++) v.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
  const idx = [0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5];
  const va = new Float32Array(v);
  return { v: va, idx: new Uint16Array(idx), b: bounds(va) };
}
const check = (a, b, pts) => checkPair(a.v, a.idx, a.b, b.v, b.idx, b.b, pts);

const A = box([0, 0, 0], [100, 100, 100]);

let r = check(A, box([90, 20, 20], [190, 80, 80]));
ok(r.n > 0 && Math.abs(r.d - 10) < 1, `a box pushed 10 into another: depth ${r.d.toFixed(1)}`);
const r2 = check(box([90, 20, 20], [190, 80, 80]), A);
ok(r2.n === r.n && Math.abs(r2.d - r.d) < 1e-6, 'the same either way round');

r = check(A, box([110, 20, 20], [210, 80, 80]));
ok(r.n === 0, 'boxes 10 apart do not cross');

r = check(A, box([40, 40, 99], [60, 60, 140]));
ok(r.n > 0 && Math.abs(r.d - 1) < 0.6, `a box sunk 1 into the top: depth ${r.d.toFixed(1)} (below the default minimum of 16)`);

// a thin post through a slab: no corner of either is inside the other
const slab = box([0, 0, 90], [200, 200, 110]);
const post = box([95, 95, 0], [105, 105, 300]);
const pts = [];
r = check(slab, post, pts);
ok(r.n > 0 && Math.abs(r.d - 10) < 1, `a post through a slab: depth from the crossing size (${r.d.toFixed(1)})`);
ok(pts.length > 0 && pts.every((c, i) => i % 3 !== 2 || (c >= 89 && c <= 111)), 'crossing points lie on the slab');

// a post from floor to ceiling, 10 into each. Its top is also behind the floor's underside, 190 away,
// but the floor's top surface lies in between, so that doesn't count
const room = [box([0, 0, 0], [200, 200, 20]), box([0, 0, 180], [200, 200, 200])];
const merged = (() => {   // floor and ceiling as one mesh
  const v = new Float32Array([...room[0].v, ...room[1].v]);
  const idx = new Uint16Array([...room[0].idx, ...[...room[1].idx].map((i) => i + 8)]);
  return { v, idx, b: bounds(v) };
})();
r = check(merged, box([95, 95, 10], [105, 105, 190]));
ok(r.n > 0 && Math.abs(r.d - 10) < 1, `a post 10 into both floor and ceiling: depth ${r.d.toFixed(1)}, not 190`);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
