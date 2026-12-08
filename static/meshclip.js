// Clip check on real meshes: do two placed meshes cross, and how deep.
//
// Only triangles inside the region where the two meshes' bounds overlap are used. Both sides' triangles
// go into a uniform grid over that region; each of A's triangles is tested against the B triangles in
// the cells it touches. Two triangles cross when an edge of one passes through the other.
//
// Depth, where triangles cross:
// - a vertex of one shape is inside the other when it lies behind one of the other's triangles
//   (against its normal), sits over that triangle, is in the shared region, and nothing else of the
//   other shape lies between it and that triangle (so the far side of a beam a post passes through
//   doesn't count). The deepest such vertex, either way round, gives the depth;
// - when the shapes cross but no vertex is inside (a post through a beam), the depth is half the size
//   of the crossing.
// Meshes that only touch get a depth near 0.

const EPS = 1e-6;

// world-space vertices of a geometry placed with a 4x4 matrix (column-major, as THREE.Matrix4.elements)
export function placeVertices(geo, e) {
  const p = geo.attributes.position.array;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    out[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
    out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  return out;
}

export function bounds(v) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const c = v[i + k];
      if (c < lo[k]) lo[k] = c;
      if (c > hi[k]) hi[k] = c;
    }
  }
  return { lo, hi };
}

// triangles (9 floats each) of an indexed mesh whose bounds meet the box lo..hi
function trisIn(v, idx, lo, hi) {
  const out = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    let inside = true;
    for (let k = 0; k < 3 && inside; k++) {
      const mn = Math.min(v[a + k], v[b + k], v[c + k]), mx = Math.max(v[a + k], v[b + k], v[c + k]);
      if (mx < lo[k] || mn > hi[k]) inside = false;
    }
    if (inside) out.push(v[a], v[a + 1], v[a + 2], v[b], v[b + 1], v[b + 2], v[c], v[c + 1], v[c + 2]);
  }
  return new Float32Array(out);
}

// segment p0->p1 against triangle (t, o): parameter along the segment (0..1) where it hits, or -1
function segTri(p0x, p0y, p0z, p1x, p1y, p1z, t, o) {
  const ax = t[o], ay = t[o + 1], az = t[o + 2];
  const e1x = t[o + 3] - ax, e1y = t[o + 4] - ay, e1z = t[o + 5] - az;
  const e2x = t[o + 6] - ax, e2y = t[o + 7] - ay, e2z = t[o + 8] - az;
  const dx = p1x - p0x, dy = p1y - p0y, dz = p1z - p0z;
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det > -EPS && det < EPS) return -1;
  const inv = 1 / det;
  const sx = p0x - ax, sy = p0y - ay, sz = p0z - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return -1;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const w = (dx * qx + dy * qy + dz * qz) * inv;
  if (w < 0 || u + w > 1) return -1;
  const s = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return s < 0 || s > 1 ? -1 : s;
}

// a uniform grid of triangles over a region
class Grid {
  constructor(T, lo, hi) {
    this.T = T;
    this.lo = lo;
    const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    this.cs = Math.max(size / 12, 8);
    this.dims = [0, 1, 2].map((k) => Math.max(1, Math.ceil((hi[k] - lo[k]) / this.cs)));
    this.map = new Map();
    this.stamps = [new Int32Array(T.length / 9).fill(-1), new Int32Array(T.length / 9).fill(-1)];
    this.ticks = [0, 0];
    for (let j = 0; j < T.length / 9; j++) {
      const r = this.rangeOfTri(T, j * 9);
      this.each(r, (key) => {
        let l = this.map.get(key);
        if (!l) this.map.set(key, (l = []));
        l.push(j);
      });
    }
  }

  cell(x, k) { return Math.min(this.dims[k] - 1, Math.max(0, Math.floor((x - this.lo[k]) / this.cs))); }

  rangeOfTri(t, o) {
    const r = [];
    for (let k = 0; k < 3; k++) {
      const a = t[o + k], b = t[o + 3 + k], c = t[o + 6 + k];
      r.push(this.cell(Math.min(a, b, c), k), this.cell(Math.max(a, b, c), k));
    }
    return r;
  }

  each([x0, x1, y0, y1, z0, z1], fn) {
    const [, dy, dz] = this.dims;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) fn((x * dy + y) * dz + z);
  }

  // every triangle in the cells of a range, once; slot 1 is for searches made inside a slot-0 walk
  near(r, fn, slot = 0) {
    const tick = ++this.ticks[slot], stamp = this.stamps[slot];
    this.each(r, (key) => {
      const l = this.map.get(key);
      if (!l) return;
      for (const j of l) {
        if (stamp[j] === tick) continue;
        stamp[j] = tick;
        fn(j);
      }
    });
  }

  // does the segment p->q pass through any triangle but `skip`?
  blocked(px, py, pz, qx, qy, qz, skip) {
    const r = [];
    const p = [px, py, pz], q = [qx, qy, qz];
    for (let k = 0; k < 3; k++) r.push(this.cell(Math.min(p[k], q[k]), k), this.cell(Math.max(p[k], q[k]), k));
    let hit = false;
    this.near(r, (j) => {
      if (!hit && j !== skip && segTri(px, py, pz, qx, qy, qz, this.T, j * 9) >= 0) hit = true;
    }, 1);
    return hit;
  }
}

// crossing points between two triangles (edges of each through the other)
function crossPoints(a, ao, b, bo, box, pts) {
  let n = 0;
  for (const [t, o, u, uo] of [[a, ao, b, bo], [b, bo, a, ao]]) {
    for (let e = 0; e < 3; e++) {
      const i = o + e * 3, j = o + ((e + 1) % 3) * 3;
      const s = segTri(t[i], t[i + 1], t[i + 2], t[j], t[j + 1], t[j + 2], u, uo);
      if (s < 0) continue;
      n++;
      for (let k = 0; k < 3; k++) {
        const c = t[i + k] + (t[j + k] - t[i + k]) * s;
        if (c < box[k]) box[k] = c;
        if (c > box[k + 3]) box[k + 3] = c;
        if (pts) pts.push(c);
      }
    }
  }
  return n;
}

// deepest vertex of triangle (t, o) that is inside the other shape through its triangle u (see top)
function inside(t, o, other, u, lo, hi, best) {
  const U = other.T, uo = u * 9;
  const ax = U[uo], ay = U[uo + 1], az = U[uo + 2];
  const e1x = U[uo + 3] - ax, e1y = U[uo + 4] - ay, e1z = U[uo + 5] - az;
  const e2x = U[uo + 6] - ax, e2y = U[uo + 7] - ay, e2z = U[uo + 8] - az;
  let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  if (len < EPS) return best;
  nx /= len; ny /= len; nz /= len;
  const d11 = e1x * e1x + e1y * e1y + e1z * e1z, d12 = e1x * e2x + e1y * e2y + e1z * e2z, d22 = e2x * e2x + e2y * e2y + e2z * e2z;
  const den = d11 * d22 - d12 * d12;
  if (Math.abs(den) < EPS) return best;
  for (let k = 0; k < 3; k++) {
    const vx = t[o + k * 3], vy = t[o + k * 3 + 1], vz = t[o + k * 3 + 2];
    if (vx < lo[0] || vx > hi[0] || vy < lo[1] || vy > hi[1] || vz < lo[2] || vz > hi[2]) continue;
    const px = vx - ax, py = vy - ay, pz = vz - az;
    const sd = -(px * nx + py * ny + pz * nz);   // distance behind the triangle
    if (sd <= best) continue;
    const d1 = px * e1x + py * e1y + pz * e1z, d2 = px * e2x + py * e2y + pz * e2z;
    const bu = (d22 * d1 - d12 * d2) / den, bw = (d11 * d2 - d12 * d1) / den;
    if (bu < -0.02 || bw < -0.02 || bu + bw > 1.02) continue;
    // from the vertex towards the triangle, stopping just short of it: nothing of the shape in between
    const reach = Math.max(sd - 0.5, 0);
    if (other.blocked(vx, vy, vz, vx + nx * reach, vy + ny * reach, vz + nz * reach, u)) continue;
    best = sd;
  }
  return best;
}

// Test two placed meshes. va/vb: world vertices (placeVertices), ia/ib: index arrays, ba/bb: their bounds.
// Returns { n: crossing points, d: depth } and fills pts with crossing points when given.
export function checkPair(va, ia, ba, vb, ib, bb, pts = null, budget = 4e6) {
  const lo = [0, 1, 2].map((k) => Math.max(ba.lo[k], bb.lo[k]) - 1);
  const hi = [0, 1, 2].map((k) => Math.min(ba.hi[k], bb.hi[k]) + 1);
  if (lo.some((x, k) => x > hi[k])) return { n: 0, d: 0 };
  const A = trisIn(va, ia, lo, hi), B = trisIn(vb, ib, lo, hi);
  const na = A.length / 9, nb = B.length / 9;
  if (!na || !nb) return { n: 0, d: 0 };
  const gb = new Grid(B, lo, hi);
  let ga = null;   // A's grid, built when first needed
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let n = 0, d = 0, work = 0, partial = false;
  for (let i = 0; i < na && !partial; i++) {
    gb.near(gb.rangeOfTri(A, i * 9), (j) => {
      if (partial) return;
      if (++work > budget) { partial = true; return; }
      const c = crossPoints(A, i * 9, B, j * 9, box, pts);
      if (!c) return;
      n += c;
      if (!ga) ga = new Grid(A, lo, hi);
      d = inside(A, i * 9, gb, j, lo, hi, d);
      d = inside(B, j * 9, ga, i, lo, hi, d);
    });
  }
  if (n && d < 0.5) d = Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2]) / 2;
  return partial ? { n, d, partial } : { n, d };
}
