"""Oriented bounding boxes from OBND x scale, placed with a ref's DATA rotation, and an SAT overlap test.

Plain Python (no numpy). A matrix is a tuple of 3 rows; its columns are the box's local axes in world space.
The rotation convention is the one in F:\\ClaudeTemp\\winterhold\\clip.py (checked by hand in game):
R = Rz(-rz) . Ry(-ry) . Rx(-rx), angles in radians as stored in the ref.
"""
import math


def rotation(rx, ry, rz):
    cx, sx = math.cos(-rx), math.sin(-rx)
    cy, sy = math.cos(-ry), math.sin(-ry)
    cz, sz = math.cos(-rz), math.sin(-rz)
    rxm = ((1, 0, 0), (0, cx, -sx), (0, sx, cx))
    rym = ((cy, 0, sy), (0, 1, 0), (-sy, 0, cy))
    rzm = ((cz, -sz, 0), (sz, cz, 0), (0, 0, 1))
    return mul(mul(rzm, rym), rxm)


def mul(a, b):
    return tuple(tuple(sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)) for i in range(3))


def apply(m, v):
    return tuple(m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2] for i in range(3))


def col(m, j):
    return (m[0][j], m[1][j], m[2][j])


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


class Box:
    """center (world), rot (3x3, columns = local axes), half (half extents along the local axes)."""
    __slots__ = ("center", "rot", "half", "axes", "radius", "lo", "hi")

    def __init__(self, center, rot, half):
        self.center, self.rot, self.half = center, rot, half
        self.axes = [col(rot, j) for j in range(3)]
        # world-axis-aligned extent, for the spatial grid and quick rejects
        ext = [sum(abs(self.axes[j][i]) * half[j] for j in range(3)) for i in range(3)]
        self.lo = tuple(center[i] - ext[i] for i in range(3))
        self.hi = tuple(center[i] + ext[i] for i in range(3))
        self.radius = math.sqrt(dot(half, half))

    @classmethod
    def from_ref(cls, pos, rot_rad, obnd, scale=1.0):
        """pos: ref DATA position; obnd: (x1, y1, z1, x2, y2, z2) of the base object."""
        r = rotation(*rot_rad)
        lo = [obnd[i] * scale for i in range(3)]
        hi = [obnd[i + 3] * scale for i in range(3)]
        local_c = tuple((lo[i] + hi[i]) / 2 for i in range(3))
        half = tuple(max((hi[i] - lo[i]) / 2, 0.5) for i in range(3))
        wc = apply(r, local_c)
        return cls(tuple(pos[i] + wc[i] for i in range(3)), r, half)

    @property
    def bottom(self):
        return self.lo[2]

    def footprint(self):
        """The four corners of the box's lowest face projected to the ground (x, y), for terrain sampling."""
        pts = []
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    p = tuple(self.center[i] + sx * self.axes[0][i] * self.half[0] + sy * self.axes[1][i] * self.half[1]
                              + sz * self.axes[2][i] * self.half[2] for i in range(3))
                    pts.append(p)
        pts.sort(key=lambda p: p[2])
        return [(p[0], p[1]) for p in pts[:4]]


def overlap_depth(a, b):
    """Smallest penetration depth over the 15 SAT axes, or 0 if the boxes do not intersect."""
    d = tuple(b.center[i] - a.center[i] for i in range(3))
    if dot(d, d) > (a.radius + b.radius) ** 2:
        return 0.0
    axes = a.axes + b.axes + [cross(x, y) for x in a.axes for y in b.axes]
    best = 1e18
    for ax in axes:
        n = math.sqrt(dot(ax, ax))
        if n < 1e-6:
            continue
        ax = (ax[0] / n, ax[1] / n, ax[2] / n)
        ra = sum(a.half[i] * abs(dot(a.axes[i], ax)) for i in range(3))
        rb = sum(b.half[i] * abs(dot(b.axes[i], ax)) for i in range(3))
        ov = ra + rb - abs(dot(d, ax))
        if ov <= 0:
            return 0.0
        best = min(best, ov)
    return best


class Grid:
    """Spatial hash over world-aligned extents, for finding box pairs that may intersect."""

    def __init__(self, cell=512.0):
        self.cell, self.buckets = cell, {}

    def _span(self, lo, hi):
        c = self.cell
        for gx in range(int(math.floor(lo[0] / c)), int(math.floor(hi[0] / c)) + 1):
            for gy in range(int(math.floor(lo[1] / c)), int(math.floor(hi[1] / c)) + 1):
                yield gx, gy

    def add(self, item, box):
        for k in self._span(box.lo, box.hi):
            self.buckets.setdefault(k, []).append((item, box))

    def near(self, lo, hi):
        seen = set()
        for k in self._span(lo, hi):
            for item, box in self.buckets.get(k, ()):
                if id(item) in seen:
                    continue
                seen.add(id(item))
                if box.hi[0] >= lo[0] and box.lo[0] <= hi[0] and box.hi[1] >= lo[1] and box.lo[1] <= hi[1] \
                        and box.hi[2] >= lo[2] and box.lo[2] <= hi[2]:
                    yield item, box
