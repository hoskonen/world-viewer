"""Terrain from the winning LAND records: which LAND belongs to which exterior cell, and its heights.

A LAND or NAVM record's cell is only known from the group it sits in, so each plugin with such records
is walked once (only its WRLD top group) and the result is cached in <cache>/cellmap_<profile>.sqlite,
refreshed per plugin from file size and mtime like the esp index.
"""
import math
import os
import sqlite3
import struct
import zlib

from .env import espfile, esp_cli, generated, VANILLA_LAST_POS

LAND_SUBS = {"VHGT": "heights", "VNML": "normals", "VCLR": "vertex colours", "BTXT": "textures",
             "ATXT": "textures", "VTXT": "textures", "VTEX": "textures", "DATA": "flags"}
CELL_SIZE = 4096.0
GRID = 33          # vertices per cell side
STEP = CELL_SIZE / (GRID - 1)

CELL_TYPES = (b"LAND", b"NAVM")   # exterior cell children mapped to their grid cell
SCHEMA = """
CREATE TABLE IF NOT EXISTS cellmap_plugins(name TEXT PRIMARY KEY, size INT, mtime REAL);
CREATE TABLE IF NOT EXISTS cellrec(
    plugin TEXT, type TEXT, rec_owner TEXT, rec_obj INT, cell_owner TEXT, cell_obj INT,
    world_owner TEXT, world_obj INT, gx INT, gy INT, off INT);
CREATE INDEX IF NOT EXISTS c_grid ON cellrec(type, world_owner, world_obj, gx, gy);
CREATE INDEX IF NOT EXISTS c_plugin ON cellrec(plugin, type);
"""


class Terrain:
    def __init__(self, ix, cache_dir):
        self.ix = ix
        self.db = sqlite3.connect(os.path.join(cache_dir, f"cellmap_{ix.profile}.sqlite"))
        self.db.executescript(SCHEMA)
        self._heights = {}   # (plugin, off) -> 33x33 list

    # ---- cache ------------------------------------------------------------
    def ensure(self, log=print):
        ix = self.ix
        with_land = {r[0] for r in ix.db.execute("SELECT DISTINCT plugin FROM records WHERE type IN ('LAND', 'NAVM')")}
        known = {r[0]: (r[1], r[2]) for r in self.db.execute("SELECT name, size, mtime FROM cellmap_plugins")}
        for gone in set(known) - with_land:
            self.db.execute("DELETE FROM cellrec WHERE plugin=?", (gone,))
            self.db.execute("DELETE FROM cellmap_plugins WHERE name=?", (gone,))
        todo = []
        for name in with_land:
            p = ix.plugins.get(name)
            if not p:
                continue
            st = os.stat(p.path)
            if known.get(name) != (st.st_size, st.st_mtime):
                todo.append((p, st))
        if todo:
            log(f"mapping terrain and navmesh of {len(todo)} plugin(s)...")
        for p, st in todo:
            self.db.execute("DELETE FROM cellrec WHERE plugin=?", (p.name,))
            self.db.executemany("INSERT INTO cellrec VALUES (?,?,?,?,?,?,?,?,?,?,?)", self._rows(p))
            self.db.execute("INSERT OR REPLACE INTO cellmap_plugins VALUES (?,?,?)", (p.name, st.st_size, st.st_mtime))
        if todo:
            self.db.commit()
        self._heights.clear()

    def _rows(self, p):
        ix = self.ix
        with open(p.path, "rb") as f:
            b = f.read()
        n = len(b)
        masters = [m.lower() for m in p.masters]

        def key(fid):
            return ix._owner(fid, masters, p.name)

        grid = {}    # cell fid -> (gx, gy), from this plugin's CELL copies
        stack = []   # (end, gtype, label)
        i = 24 + struct.unpack_from("<I", b, 4)[0]
        while i < n:
            while stack and i >= stack[-1][0]:
                stack.pop()
            t = b[i:i + 4]
            size = struct.unpack_from("<I", b, i + 4)[0]
            if t == b"GRUP":
                gtype = struct.unpack_from("<i", b, i + 12)[0]
                if gtype == 0 and b[i + 8:i + 12] != b"WRLD":
                    i += size          # only worldspaces hold exterior LAND
                    continue
                stack.append((i + size, gtype, struct.unpack_from("<I", b, i + 8)[0]))
                i += 24
                continue
            flags, fid = struct.unpack_from("<II", b, i + 8)
            start, i = i + 24, i + 24 + size
            if t != b"CELL" and t not in CELL_TYPES:
                continue
            world = next((g[2] for g in stack if g[1] == 1), 0)
            if not world:
                continue
            if t == b"CELL":
                body = b[start:start + size]
                if flags & espfile.FLAG_COMPRESSED:
                    try:
                        body = zlib.decompress(body[4:])
                    except zlib.error:
                        continue
                for sig, d in espfile.subrecords(body):
                    if sig == "XCLC" and len(d) >= 8:
                        grid[fid] = struct.unpack_from("<ii", d)
                        break
                continue
            cell = next((g[2] for g in reversed(stack) if g[1] in (6, 8, 9, 10)), 0)
            if cell not in grid:
                continue
            gx, gy = grid[cell]
            lo, lb = key(fid)
            co, cb = key(cell)
            wo, wb = key(world)
            yield (p.name, t.decode(), lo, lb, co, cb, wo, wb, gx, gy, start - 24)

    # ---- queries ------------------------------------------------------------
    def cells(self, world, x0, y0, x1, y1, skip=frozenset(), versions=None):
        """Winning LAND per exterior cell overlapping the rectangle: list of dicts with heights and editors.
        versions: a dict to fill with every plugin's copy per cell, {(gx, gy): [(plugin, off), ...]} in
        load order (for GroundAsOf)."""
        ix = self.ix
        g0x, g0y = int(math.floor(x0 / CELL_SIZE)), int(math.floor(y0 / CELL_SIZE))
        g1x, g1y = int(math.floor(x1 / CELL_SIZE)), int(math.floor(y1 / CELL_SIZE))
        rows = self.db.execute(
            "SELECT plugin, rec_owner, rec_obj, cell_owner, cell_obj, gx, gy, off FROM cellrec "
            "WHERE type='LAND' AND world_owner=? AND world_obj=? AND gx BETWEEN ? AND ? AND gy BETWEEN ? AND ?",
            (*world, g0x, g1x, g0y, g1y)).fetchall()
        by_cell = {}
        for plugin, lo, lb, co, cb, gx, gy, off in rows:
            if plugin not in ix.plugins or plugin in skip:
                continue
            by_cell.setdefault((gx, gy), []).append(dict(plugin=ix.plugins[plugin], land=(lo, lb), cell=(co, cb), off=off))
        out = []
        for (gx, gy), vers in sorted(by_cell.items()):
            vers.sort(key=lambda v: v["plugin"].pos)
            if versions is not None:
                versions[(gx, gy)] = [(v["plugin"], v["off"]) for v in vers]
            win = vers[-1]
            h = self.heights(win["plugin"], win["off"])
            if h is None:
                continue
            editors, prev = [], None
            for v in vers:
                v["flags"] = 0
                subs = espfile.subrecords(self._record(v["plugin"], v["off"]))
                if prev is None:
                    editors.append(dict(plugin=v["plugin"].name, changes=["origin"]))
                else:
                    c, a, r, _ = esp_cli.compare(self.ix, prev[0], prev[1], v, subs)
                    editors.append(dict(plugin=v["plugin"].name,
                                        changes=[LAND_SUBS.get(s, s) for s in dict.fromkeys(c + a + r)] or ["identical"]))
                prev = (v, subs)
            cw = ix.winner(win["cell"])
            out.append(dict(gx=gx, gy=gy, heights=h, winner=win["plugin"].name, editors=editors,
                            land=ix.label(win["land"]), cell=ix.label(win["cell"]),
                            edid=(cw["edid"] if cw else None) or ""))
        return out

    def _record(self, plugin, off):
        return espfile.read_record(plugin.path, off)[3]

    def _vhgt_raw(self, plugin, off):
        for sig, d in espfile.subrecords(self._record(plugin, off)):
            if sig == "VHGT":
                return d[:4 + GRID * GRID]
        return None

    def heights(self, plugin, off):
        k = (plugin.name, off)
        if k not in self._heights:
            self._heights[k] = decode_vhgt(self._vhgt_raw(plugin, off))
        return self._heights[k]


def decode_vhgt(d):
    """33x33 heights in game units, row-major from the south-west corner (row = y, column = x)."""
    if not d or len(d) < 4 + GRID * GRID:
        return None
    base = struct.unpack_from("<f", d)[0]
    deltas = struct.unpack_from(f"<{GRID * GRID}b", d, 4)
    out = []
    row_start = base
    for r in range(GRID):
        row_start += deltas[r * GRID]
        v = row_start
        out.append(v * 8)
        for c in range(1, GRID):
            v += deltas[r * GRID + c]
            out.append(v * 8)
    return out


def bilinear(h, gx, gy, x, y):
    """Height at (x, y) in cell (gx, gy) from its 33x33 heights."""
    fx = (x - gx * CELL_SIZE) / STEP
    fy = (y - gy * CELL_SIZE) / STEP
    c0, r0 = min(int(fx), GRID - 2), min(int(fy), GRID - 2)
    tx, ty = fx - c0, fy - r0
    h00, h10 = h[r0 * GRID + c0], h[r0 * GRID + c0 + 1]
    h01, h11 = h[(r0 + 1) * GRID + c0], h[(r0 + 1) * GRID + c0 + 1]
    return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty


class HeightField:
    """Bilinear terrain height lookup over a scene's cells."""

    def __init__(self, cells):
        self.cells = {(c["gx"], c["gy"]): c["heights"] for c in cells}

    def at(self, x, y):
        gx, gy = int(math.floor(x / CELL_SIZE)), int(math.floor(y / CELL_SIZE))
        h = self.cells.get((gx, gy))
        return None if h is None else bilinear(h, gx, gy, x, y)


class GroundAsOf:
    """The terrain as a plugin saw it: per cell, the last LAND copy at or before a load-order position.

    versions: from Terrain.cells(..., versions=...)."""

    def __init__(self, terrain, versions):
        self.terrain, self.versions = terrain, versions

    def version(self, gx, gy, pos=None):
        """(plugin, off) of the copy in effect for a plugin at load-order position pos (None: the winner)."""
        vers = self.versions.get((gx, gy))
        if not vers:
            return None
        if pos is None:
            return vers[-1]
        seen = [v for v in vers if v[0].pos <= pos]
        return seen[-1] if seen else None

    def changed_after(self, gx, gy, pos):
        """Whether a plugin after pos changes this cell's LAND (the winner differs from what pos saw)."""
        vers = self.versions.get((gx, gy))
        return bool(vers) and vers[-1][0].pos > pos

    def at(self, x, y, pos=None):
        gx, gy = int(math.floor(x / CELL_SIZE)), int(math.floor(y / CELL_SIZE))
        v = self.version(gx, gy, pos)
        if v is None:
            return None
        h = self.terrain.heights(*v)
        return None if h is None else bilinear(h, gx, gy, x, y)

    def chain(self, x, y, pos):
        """[(plugin, height)] at (x, y): the copy pos saw, then every later copy in load order."""
        gx, gy = int(math.floor(x / CELL_SIZE)), int(math.floor(y / CELL_SIZE))
        seen, later = None, []
        for v in self.versions.get((gx, gy), ()):
            if v[0].pos <= pos:
                seen = v
            else:
                later.append(v)
        out = []
        for plugin, off in ([seen] if seen else []) + later:
            h = self.terrain.heights(plugin, off)
            if h is not None:
                out.append((plugin, bilinear(h, gx, gy, x, y)))
        return out


def is_vanilla(plugin):
    return plugin.pos <= VANILLA_LAST_POS


def is_generated(plugin):
    return plugin.name in generated()
