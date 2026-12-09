"""Meshes for the page: find the model the game would load, read its triangles, cache the result.

Cache: meshes_v1.sqlite in the cache folder, one row per model path, keyed by which copy of the
file was read (path, size and time of the loose file or archive), so a changed mod is re-read.

A model with no visible geometry is read again with its editor-only geometry: that is a marker mesh the
CK draws (markerxheading.nif, marker_idle.nif, marker_light.nif). Its source ends in EDITOR, and the page
draws it see-through, as the CK does.
"""
import array
import os
import sqlite3
import struct
import time

from . import nif
from .assets import Assets, norm

EDITOR = "; EDITOR"      # only editor-marker geometry: a marker mesh
NOTHING = "; nothing"     # no geometry at all, not even for the editor

SCHEMA = """CREATE TABLE IF NOT EXISTS mesh(
    path TEXT PRIMARY KEY, stamp TEXT, source TEXT, nv INT, nt INT, data BLOB)"""


def is_marker_mesh(path):
    r"""The CK's own marker meshes: meshes\marker*.nif at the top (marker_idle, markerxheading, ...)."""
    p = norm(path)
    return p.count("\\") == 1 and p.split("\\")[1].startswith("marker")


class Meshes:
    def __init__(self, ix, cache_dir, log=print, fresh=False):
        self.ix, self.log, self.cache_dir, self.fresh = ix, log, cache_dir, fresh
        self._assets = None
        self.db = sqlite3.connect(os.path.join(cache_dir, "meshes_v1.sqlite"))
        self.db.execute(SCHEMA)

    @property
    def assets(self):
        if self._assets is None:
            self._assets = Assets(self.ix, self.log, self.cache_dir, self.fresh)
        return self._assets

    def get(self, path):
        """(nv, nt, data, source): data is float32 positions then uint16/uint32 triangle indices."""
        p = norm(path)
        stamp = self.assets.stamp(p)
        if stamp is None:
            return 0, 0, b"", "not found"
        row = self.db.execute("SELECT stamp, source, nv, nt, data FROM mesh WHERE path=?", (p,)).fetchone()
        # rows without geometry from before marker meshes were read are read once more
        if row and row[0] == stamp and (row[2] or "unreadable" in row[1] or row[1].endswith(NOTHING)):
            return row[2], row[3], row[4], row[1]
        raw, source = self.assets.read(p)
        try:
            pos, tris = nif.read(raw)
            if not tris:
                pos, tris = nif.read(raw, editor=True)
                source += EDITOR if tris else NOTHING
        except Exception as e:  # noqa: BLE001 - one broken mesh must not stop the rest
            pos, tris, source = [], [], f"{source}; unreadable: {e}"
        nv, nt = len(pos) // 3, len(tris) // 3
        data = array.array("f", pos).tobytes()
        idx = array.array("H" if nv <= 0xFFFF else "I", tris).tobytes()
        data += idx + b"\0" * (-len(idx) % 4)
        self.db.execute("INSERT OR REPLACE INTO mesh VALUES (?,?,?,?,?,?)", (p, stamp, source, nv, nt, data))
        self.db.commit()
        return nv, nt, data, source

    def batch(self, paths):
        """Binary answer for the page: per path, u32 vertex count, u32 triangle count, u32 flags
        (1: 32-bit indices, 2: model not found or unreadable, draw a box, 4: a marker mesh, editor-only
        geometry), then the data (see get)."""
        t0 = time.time()
        out = bytearray()
        tris = 0
        for p in paths:
            nv, nt, data, source = self.get(p)
            flags = (1 if nv > 0xFFFF else 0) | (2 if source == "not found" or "unreadable" in source else 0) \
                | (4 if source.endswith(EDITOR) or is_marker_mesh(p) else 0)
            out += struct.pack("<III", nv, nt, flags) + data
            tris += nt
        self.log(f"meshes: {len(paths)} models, {tris} triangles, {len(out) // 1024} KB ({time.time() - t0:.1f}s)")
        return bytes(out)

    def source(self, path):
        return self.get(path)[3]
