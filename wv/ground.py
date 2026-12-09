"""Floating and sunk objects, and which plugin's terrain did it.

An object usually floats or sinks because a later mod changed the terrain under it. For an object, the
ground is looked up twice under points of its real mesh (or its box when there is no mesh):

- as its plugin saw it: per cell, the last LAND copy at or before the plugin that last positioned the
  object (or placed it, if no plugin moved it);
- as the game sees it: the winning LAND.

Then:

- lifted: the underside (the lowest point of the object in each 32-unit column) touched the plugin's
  ground, or was under it, and now hangs above the winning ground. Part of the object, or all of it,
  hangs in the air because the terrain was lowered. An object sunk deep into the ground still stands
  in it after the ground drops: only its newly visible part shows, so it doesn't count;
- sunk: a point that was on or above the plugin's ground is now under the winning ground. The terrain
  was raised over it (a floor at ground level counts even over a deep foundation).

The plugins whose LAND copies after it change the height at the worst point get the blame. "floating"
(the whole object above the winning ground, nothing under it) is kept as before, but measured on the
mesh: it can also be the plugin's own doing.
"""
import array
import math

from .terrain import CELL_SIZE, STEP, bilinear

CONTACT = 16.0          # a point this close to the ground (or under it) rests on it
LIFT_MIN = 24.0         # report a part hanging this far above the ground it used to touch
SINK_MIN = 24.0         # report a part buried this much deeper than its plugin left it
SINK_MIN_NATURAL = 64.0  # rocks, trees and drifts are meant to sit in the ground
FLOAT_MIN = 16.0        # whole object at least this far above the ground
BLAME_MIN = 4.0         # a plugin whose copy changes the height at the point by this much
COLUMN = 32.0           # points are reduced to the lowest one per column of this width
MAX_POINTS = 600        # models with more vertices than this are sampled
VOXELS = 32             # sampling grid cubes along the model's longest side


class Points:
    """Local sample points per model, cached by model path: one vertex per cube of a grid over the
    model (VOXELS cubes along its longest side), so every part of the shape is covered, plus the
    lowest vertices."""

    def __init__(self, meshes):
        self.meshes, self._cache, self._full = meshes, {}, {}

    def local(self, path, full=False):
        """full: every vertex (for objects whose ground changed: few, and the worst point matters)."""
        if full:
            if path not in self._full:
                self.local(path)
            return self._full.get(path)
        if path not in self._cache:
            pts = None
            try:
                nv, _, data, _ = self.meshes.get(path)
            except Exception:  # noqa: BLE001 - a broken mesh falls back to the box
                nv = 0
            if nv:
                a = array.array("f")
                a.frombytes(data[:nv * 12])
                allp = [(a[i], a[i + 1], a[i + 2]) for i in range(0, nv * 3, 3)]
                pts = allp if nv <= MAX_POINTS else sample(allp)
                self._full[path] = allp
            self._cache[path] = pts
        return self._cache[path]


def sample(allp):
    lo = [min(p[i] for p in allp) for i in range(3)]
    hi = [max(p[i] for p in allp) for i in range(3)]
    size = max(max(hi[i] - lo[i] for i in range(3)) / VOXELS, 1e-3)
    seen = {}
    for p in allp:
        k = (int((p[0] - lo[0]) / size), int((p[1] - lo[1]) / size), int((p[2] - lo[2]) / size))
        if k not in seen:
            seen[k] = p
    return list(seen.values()) + sorted(allp, key=lambda p: p[2])[:32]


def world_points(local, pos, rot, scale):
    r0, r1, r2 = rot
    out = []
    for x, y, z in local:
        x, y, z = x * scale, y * scale, z * scale
        out.append((pos[0] + r0[0] * x + r0[1] * y + r0[2] * z,
                    pos[1] + r1[0] * x + r1[1] * y + r1[2] * z,
                    pos[2] + r2[0] * x + r2[1] * y + r2[2] * z))
    return out


def box_points(box):
    """A 3x3x3 grid over the box."""
    out = []
    for a in (-1, 0, 1):
        for b in (-1, 0, 1):
            for c in (-1, 0, 1):
                out.append(tuple(box.center[i] + a * box.axes[0][i] * box.half[0] + b * box.axes[1][i] * box.half[1]
                                 + c * box.axes[2][i] * box.half[2] for i in range(3)))
    return out


def cells_of(lo, hi):
    gx0, gy0 = int(math.floor(lo[0] / CELL_SIZE)), int(math.floor(lo[1] / CELL_SIZE))
    gx1, gy1 = int(math.floor(hi[0] / CELL_SIZE)), int(math.floor(hi[1] / CELL_SIZE))
    return [(gx, gy) for gx in range(gx0, gx1 + 1) for gy in range(gy0, gy1 + 1)]


def terrain_changed(ground, box, seen_pos, need=min(LIFT_MIN, SINK_MIN)):
    """Whether the ground under the box moved by `need` or more since seen_pos. A part can only lift or
    sink as far as the ground under it moved, so anything less can't be reported. The terrain is linear
    between its grid points, so the grid points under the box and its corners are enough."""
    lo, hi = box.lo, box.hi
    cells = [c for c in cells_of(lo, hi) if ground.changed_after(c[0], c[1], seen_pos)]
    if not cells:
        return False
    xs = [lo[0], hi[0]] + [x * STEP for x in range(math.ceil(lo[0] / STEP), math.floor(hi[0] / STEP) + 1)]
    ys = [lo[1], hi[1]] + [y * STEP for y in range(math.ceil(lo[1] / STEP), math.floor(hi[1] / STEP) + 1)]
    for gx, gy in cells:
        hw = ground.terrain.heights(*ground.version(gx, gy))
        s = ground.version(gx, gy, seen_pos)
        ho = ground.terrain.heights(*s) if s else None
        if hw is None or ho is None or hw is ho or hw == ho:
            continue
        x0, y0 = gx * CELL_SIZE, gy * CELL_SIZE
        for x in xs:
            if not x0 <= x <= x0 + CELL_SIZE:
                continue
            for y in ys:
                if y0 <= y <= y0 + CELL_SIZE and abs(bilinear(hw, gx, gy, x, y) - bilinear(ho, gx, gy, x, y)) >= need:
                    return True
    return False


def check(points, ground, seen_pos, natural=False, changed=True):
    """Measure points against the winning ground and the ground as seen at seen_pos. changed=False:
    the terrain under it didn't change, so only the clearance is needed (stops once it touches).

    Returns dict(clear=lowest clearance above the winning ground or None, lift, lift_at, sink, sink_at),
    with lift/sink 0 when not found."""
    tw, to = {}, {}   # per cell: winning heights, heights as seen

    def heights(gx, gy):
        if (gx, gy) not in tw:
            v = ground.version(gx, gy)
            s = ground.version(gx, gy, seen_pos)
            tw[(gx, gy)] = ground.terrain.heights(*v) if v else None
            to[(gx, gy)] = ground.terrain.heights(*s) if s else None
        return tw[(gx, gy)], to[(gx, gy)]

    # lifted: only the object's underside counts, the lowest point in each column. A pillar sunk deep into
    # the ground still stands in it after the ground drops; it doesn't hang.
    # sunk: every point that sat on or above the plugin's ground (a floor at ground level over a deep
    # foundation is still buried when the ground rises).
    low = {}
    for p in points:
        k = (int(p[0] // COLUMN), int(p[1] // COLUMN))
        if k not in low or p[2] < low[k][2]:
            low[k] = p
    clear, known = math.inf, True
    lift, lift_at, sink, sink_at = 0.0, None, 0.0, None
    for x, y, z in low.values():
        gx, gy = int(math.floor(x / CELL_SIZE)), int(math.floor(y / CELL_SIZE))
        hw, ho = heights(gx, gy)
        if hw is None:
            known = False
            continue
        w = bilinear(hw, gx, gy, x, y)
        clear = min(clear, z - w)
        if not changed:
            if clear < FLOAT_MIN:
                break
            continue
        if ho is None:
            continue
        o = bilinear(ho, gx, gy, x, y)
        if z <= o + CONTACT:
            v = (z - w) - max(z - o, 0.0)
            if v > lift:
                lift, lift_at = v, (x, y, z)
    if changed:
        for x, y, z in points:
            gx, gy = int(math.floor(x / CELL_SIZE)), int(math.floor(y / CELL_SIZE))
            hw, ho = heights(gx, gy)
            if hw is None or ho is None:
                continue
            o = bilinear(ho, gx, gy, x, y)
            if z < o - CONTACT:
                continue
            v = bilinear(hw, gx, gy, x, y) - max(z, o)
            if v > sink:
                sink, sink_at = v, (x, y, z)
    return dict(clear=clear if known and clear != math.inf else None,
                lift=lift, lift_at=lift_at, sink=sink, sink_at=sink_at)


def blame(ground, at, seen_pos, sign):
    """[(plugin, change)] of the LAND copies after seen_pos that move the ground at `at` in the direction
    of sign (-1: lowered, +1: raised)."""
    chain = ground.chain(at[0], at[1], seen_pos)
    out = []
    for (_, h0), (plugin, h1) in zip(chain, chain[1:]):
        d = h1 - h0
        if d * sign >= BLAME_MIN:
            out.append((plugin, d))
    return out


def measure(points, ground, seen_pos, natural=False, changed=True):
    """check() plus the verdict: dict(clear, lift, sink, by=[(plugin, change)]) with lift/sink rounded,
    or 0 when under the thresholds."""
    c = check(points, ground, seen_pos, natural, changed)
    lift = c["lift"] if c["lift"] >= LIFT_MIN else 0
    sink = c["sink"] if c["sink"] >= (SINK_MIN_NATURAL if natural else SINK_MIN) else 0
    by = []
    if lift >= sink and lift:
        by = blame(ground, c["lift_at"], seen_pos, -1)
    elif sink:
        by = blame(ground, c["sink_at"], seen_pos, +1)
    return dict(clear=c["clear"], lift=round(lift), sink=round(sink), by=by)
