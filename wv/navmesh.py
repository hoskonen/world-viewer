"""Navmeshes in an area: their triangles, which plugin they come from, and two checks.

The CK shows the navmesh that ends up loaded, not which plugin it comes from; here each navmesh keeps the
plugin that added it, the winner and every plugin that edits it.

Checks:
- buried: triangles whose three corners all lie more than BURY_DEPTH under the terrain (exteriors);
- overlap: triangles lying on another navmesh, at about the same height (OVERLAP_DZ). Two navmeshes on
  the same ground is the classic conflict when two mods navmesh one place.

NVNM layout (Skyrim, version 12): version, magic, parent (worldspace + grid, or cell), vertices
(count, then x y z floats), triangles (count, then 16 bytes: 3 vertex indices, 3 edge links, flags,
cover flags). The rest (edge links to other navmeshes, doors, cover, grid) is not needed here.
"""
import struct

BURY_DEPTH = 16
OVERLAP_DZ = 40
GRID = 256


def parse(nvnm):
    """(vertices [x, y, z, ...], triangles [(a, b, c, flags), ...]) or None."""
    if len(nvnm) < 20:
        return None
    nv, = struct.unpack_from("<I", nvnm, 16)
    o = 20
    if o + nv * 12 + 4 > len(nvnm):
        return None
    verts = list(struct.unpack_from(f"<{nv * 3}f", nvnm, o))
    o += nv * 12
    nt, = struct.unpack_from("<I", nvnm, o)
    o += 4
    if o + nt * 16 > len(nvnm):
        return None
    tris = []
    for i in range(nt):
        a, b, c, _, _, _, flags, _ = struct.unpack_from("<6hHH", nvnm, o + i * 16)
        if 0 <= a < nv and 0 <= b < nv and 0 <= c < nv:
            tris.append((a, b, c, flags))
    return verts, tris


def _in_tri(px, py, ax, ay, bx, by, cx, cy):
    """Barycentric weights of (px, py) in the triangle, or None when outside."""
    d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if abs(d) < 1e-9:
        return None
    u = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d
    v = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d
    w = 1 - u - v
    if u < -1e-6 or v < -1e-6 or w < -1e-6:
        return None
    return u, v, w


def check(navs, height_at):
    """Fill in 'buried' (triangle indices) and 'overlap' ({other k: triangle count}) on each navmesh.
    navs: dicts with k, v (vertices), t (flat a, b, c triangle indices). height_at(x, y): terrain or None."""
    grid = {}
    for ni, n in enumerate(navs):
        v, t = n["v"], n["t"]
        n["buried"] = []
        for ti in range(len(t) // 3):
            ids = t[ti * 3:ti * 3 + 3]
            xs = [v[i * 3] for i in ids]
            ys = [v[i * 3 + 1] for i in ids]
            zs = [v[i * 3 + 2] for i in ids]
            hs = [height_at(x, y) for x, y in zip(xs, ys)]
            if all(h is not None for h in hs) and all(z < h - BURY_DEPTH for z, h in zip(zs, hs)):
                n["buried"].append(ti)
            for gx in range(int(min(xs) // GRID), int(max(xs) // GRID) + 1):
                for gy in range(int(min(ys) // GRID), int(max(ys) // GRID) + 1):
                    grid.setdefault((gx, gy), []).append((ni, ti))
    for ni, n in enumerate(navs):
        v, t = n["v"], n["t"]
        over = {}
        tris = []
        for ti in range(len(t) // 3):
            ids = t[ti * 3:ti * 3 + 3]
            px = sum(v[i * 3] for i in ids) / 3
            py = sum(v[i * 3 + 1] for i in ids) / 3
            pz = sum(v[i * 3 + 2] for i in ids) / 3
            for nj, tj in grid.get((int(px // GRID), int(py // GRID)), ()):
                if nj == ni:
                    continue
                m = navs[nj]
                a, b, c = m["t"][tj * 3:tj * 3 + 3]
                mv = m["v"]
                bw = _in_tri(px, py, mv[a * 3], mv[a * 3 + 1], mv[b * 3], mv[b * 3 + 1], mv[c * 3], mv[c * 3 + 1])
                if not bw:
                    continue
                z = bw[0] * mv[a * 3 + 2] + bw[1] * mv[b * 3 + 2] + bw[2] * mv[c * 3 + 2]
                if abs(z - pz) < OVERLAP_DZ:
                    over[m["k"]] = over.get(m["k"], 0) + 1
                    tris.append(ti)
                    break
        n["overlap"] = over
        n["overlap_tris"] = sorted(set(tris))
