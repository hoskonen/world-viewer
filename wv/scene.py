"""A scene: every placed ref in an area as a box, coloured by plugin, with its start state and problems.

Everything is read from the winning copy of each ref, so a ref moved or disabled by a later plugin is
shown as the game will load it.
"""
import math
import os
import re
import struct
import time

from . import geom
from .env import (PLAYER, TAMRIEL, VANILLA_LAST_POS, Index, NotFound, config, espfile, esp_cli, generated, placed)
from .assets import norm as norm_mesh
from .meshes import Meshes
from . import navmesh
from .terrain import CELL_SIZE, GroundAsOf, HeightField, Terrain
from . import ground as groundcheck
from . import severity

# Base types drawn as solid objects; everything else with bounds is still drawn but counted as "other".
SOLID = {"STAT", "MSTT", "SCOL", "TREE", "FURN", "CONT", "DOOR", "ACTI", "MISC", "FLOR", "WEAP", "ARMO",
         "BOOK", "INGR", "ALCH", "KEYM", "SLGM", "AMMO", "LVLI", "NPC_", "LVLN", "TACT", "MOVABLE"}
# EditorID fragments of bases that are effects or volumes rather than objects (clip.py's list)
FX_WORDS = ("fx", "loadscreen", "blackplane", "collision", "trigger", "dust", "mist", "fog", "water", "cloud", "smoke")
MARKER_WORDS = ("marker",)
# the CK draws these base types with a marker mesh when they have no model of their own
EDITOR_MODELS = {"IDLM": "meshes\\marker_idle.nif", "LIGH": "meshes\\marker_light.nif",
                 "SOUN": "meshes\\marker_sound.nif"}
# Bases that are markers whatever their EditorID says: idle and sound markers, and anything whose model is
# one of the CK's marker meshes (Civil War spawn and missile markers, dragon perches, impact markers)
MARKER_TYPES = ("IDLM", "SOUN")
MARKER_MODEL_DIRS = ("\\markers\\", "\\dragonfurniture\\")


def is_marker_model(m):
    r"""A model the CK draws as a marker: meshes\markers\..., meshes\marker*.nif, dragon perches."""
    low = m.lower()
    return any(d in low for d in MARKER_MODEL_DIRS) or low.rsplit("\\", 1)[-1].startswith("marker")


# Plants: trees, shrubs, flowers, grass mounds. Shown apart from rocks and drifts ("trees, grass")
PLANT_TYPES = ("TREE", "FLOR")
PLANT_WORDS = ("tree", "shrub", "bush", "fern", "plant", "grass", "flower", "thicket", "ivy", "vine", "moss", "mushroom")
# Natural pieces: their boxes are much bigger than their shapes, so their clips are mostly noise.
NATURAL_WORDS = ("rock", "cliff", "boulder", "drift", "mountain", "glacier", "iceberg", "shrub", "bush", "fern", "plant")
CLIP_MIN_DEPTH = 8.0       # game units; shallower overlaps are normal contact
FLOAT_MIN_GAP = 16.0       # bottom above the highest terrain under it
PARKED_Z = -20000.0        # xEdit's "undelete and disable" moves refs to z = -30000
ORIGIN_EPS = 0.5           # position change that counts as a move
ROT_EPS = 0.002            # radians


def is_cube(b):
    """OBND with (almost) equal extents on all three axes: a cube around a bounding sphere, not real bounds.
    Only replaced when an earlier copy of the base has non-cube bounds (see World._obnd)."""
    ext = [b[i + 3] - b[i] for i in range(3)]
    return min(ext) > 64 and max(ext) - min(ext) <= max(4, max(ext) * 0.01)


def _mo2_ini():
    """MO2's ModOrganizer.ini for this MO2 base folder: a portable one in the base folder, or the
    instance in %LOCALAPPDATA%\\ModOrganizer whose base_directory is it. None if not found."""
    base = os.path.normcase(os.path.normpath(config.MO2_BASE))
    portable = os.path.join(config.MO2_BASE, "ModOrganizer.ini")
    if os.path.isfile(portable):
        return portable
    root = os.path.join(os.environ.get("LOCALAPPDATA", ""), "ModOrganizer")
    try:
        names = os.listdir(root)
    except OSError:
        return None
    for name in names:
        ini = os.path.join(root, name, "ModOrganizer.ini")
        try:
            with open(ini, encoding="utf-8", errors="replace") as f:
                text = f.read()
        except OSError:
            continue
        m = re.search(r"^base_directory=(.*)$", text, re.M)
        if m and os.path.normcase(os.path.normpath(m.group(1).strip())) == base:
            return ini
    return None


def mo2_selected_profile(ini):
    """The profile MO2 has selected (it writes it on switching), or None."""
    try:
        with open(ini, encoding="utf-8", errors="replace") as f:
            m = re.search(r"^selected_profile=(?:@ByteArray\((.*)\)|(.*))$", f.read(), re.M)
    except (OSError, TypeError):
        return None
    name = m and (m.group(1) or m.group(2) or "").strip()
    return name if name and name in mo2_profiles() else None


def mo2_profiles():
    pdir = os.path.join(config.MO2_BASE, "profiles")
    try:
        return sorted(n for n in os.listdir(pdir) if os.path.isfile(os.path.join(pdir, n, "plugins.txt")))
    except OSError:
        return []


class World:
    """Long-lived state for the server: the index, caches of base objects and terrain.

    profile: a fixed MO2 profile, or None to follow the profile selected in MO2 (falling back to the
    esp toolkit's default when MO2's choice can't be read)."""

    def __init__(self, cache_dir, profile=None, log=print):
        self.cache_dir, self.log = cache_dir, log
        self.follow = profile is None
        self.mo2_ini = _mo2_ini()
        self.profile = profile or self._mo2_profile() or None
        self._reloads = 0
        self.reload()

    def _mo2_profile(self):
        return mo2_selected_profile(self.mo2_ini) if self.mo2_ini else None

    def set_profile(self, profile=None, follow=False):
        """Switch to a profile (follow=False) or back to following MO2's selection, and reload."""
        if follow:
            self.follow, profile = True, self._mo2_profile() or config.MO2_PROFILE
        else:
            if profile not in mo2_profiles():
                raise NotFound(f"no MO2 profile {profile!r}")
            self.follow = False
        self.profile = profile
        self.reload()

    def profiles(self):
        return dict(profiles=mo2_profiles(), current=self.ix.profile, follow=self.follow, mo2=self._mo2_profile())

    def reload(self, auto=False):
        """Read the load order again; only changed plugins are re-read. auto: after a plugin was
        saved (see changes()); the mods' file list is kept unless the profile itself changed."""
        t0 = time.time()
        self._reloads += 1
        keep_meshes = None
        if auto and getattr(self, "_meshes", None) and not self.changes(settle=0)["profile"]:
            keep_meshes = self._meshes
        if auto and self.follow:
            sel = self._mo2_profile()
            if sel and sel != self.ix.profile:
                self.log(f"MO2 switched to profile {sel}")
                self.profile, keep_meshes = sel, None
        self.ix = Index(self.profile)
        placed.ensure(self.ix)
        self.terrain = Terrain(self.ix, self.cache_dir)
        self.terrain.ensure(self.log)
        self._stamps = self._file_stamps()
        self._bases = {}
        self._models = {}
        self._meshes = keep_meshes
        self._points = None   # mesh sample points for the ground check, per model
        if keep_meshes:
            keep_meshes.ix = self.ix
        self._scales = {}
        self._gen = generated()
        self.off = frozenset()   # plugins left out of the load order for the current request
        self._states = {}
        self.log(f"load order ready: {len(self.ix.plugins)} plugins ({time.time() - t0:.1f}s)")

    # ---- watching for saves -------------------------------------------------------
    PROFILE_FILES = ("plugins.txt", "loadorder.txt", "modlist.txt")

    def _file_stamps(self):
        """(size, mtime) of the profile's load order files and of every active plugin."""
        out = {}
        pdir = config.profile_dir(self.ix.profile)
        paths = [("profile:" + n, os.path.join(pdir, n)) for n in self.PROFILE_FILES]
        paths += [(p.display, p.path) for p in self.ix.plugins.values()]
        for k, path in paths:
            try:
                st = os.stat(path)
                out[k] = (st.st_size, st.st_mtime)
            except OSError:
                out[k] = None
        return out

    def changes(self, settle=2.0):
        """What changed on disk since the load order was read: plugin names, whether the profile's
        files changed, and whether a change is younger than `settle` seconds (still being written)."""
        now = time.time()
        cur = self._file_stamps()
        changed = [k for k, v in cur.items() if self._stamps.get(k) != v]
        settling = any(cur[k] and now - cur[k][1] < settle for k in changed)
        sel = self._mo2_profile() if self.follow else None
        switch = sel if sel and sel != self.ix.profile else None
        return dict(plugins=sorted(k for k in changed if not k.startswith("profile:")),
                    profile=any(k.startswith("profile:") for k in changed), settling=settling, switch=switch)

    # ---- names -------------------------------------------------------------
    def key_str(self, key):
        return self.ix.label(key)

    def parse(self, text):
        keys = self.ix.keys_for(text)
        if len(keys) != 1:
            raise NotFound(f"{text!r} matches {len(keys)} records; use Plugin.esp:FORMID")
        return keys[0]

    # ---- turning plugins off -------------------------------------------------------
    def off_set(self, names):
        """Plugin names (any case) -> frozenset of index names. The base game master can't be turned off."""
        out = set()
        for n in names or ():
            if not n:
                continue
            p = self.ix.plugin(n)
            if p.pos == 0:
                raise ValueError(f"{p.display} can't be turned off")
            out.add(p.name)
        return frozenset(out)

    def using(self, off):
        """Context: compute as if the plugins in `off` were not in the load order."""
        world = self

        class _Using:
            def __enter__(self):
                self.prev = world.off
                world.off = off
                world._states = {}

            def __exit__(self, *exc):
                world.off = self.prev
                world._states = {}
        return _Using()

    def pversions(self, key):
        """Placement rows of a ref, in load order, without plugins that are off ([] if its owner is off)."""
        if key[0] in self.off:
            return []
        return [v for v in placed.versions(self.ix, key) if v["plugin"] not in self.off]

    def pwinner(self, key):
        v = self.pversions(key)
        return v[-1] if v else None

    def _keys_in(self, space, x, y, radius):
        col = "world" if space[0] == "world" else "cell"
        return [tuple(k) for k in self.ix.db.execute(
            f"SELECT DISTINCT owner, obj FROM placed WHERE {col}_owner=? AND {col}_obj=? "
            "AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?",
            (*space[1], x - radius, x + radius, y - radius, y + radius)).fetchall()]

    def around(self, space, x, y, radius):
        """{key: versions} of refs whose winning copy (with plugins off left out) is within radius."""
        out = {}
        for key in self._keys_in(space, x, y, radius):
            vers = self.pversions(key)
            if not vers or vers[-1]["x"] is None:
                continue
            w = vers[-1]
            if placed.space_of(w) != space:
                continue
            if math.dist((x, y), (w["x"], w["y"])) <= radius:
                out[key] = vers
        return out

    # ---- base objects ---------------------------------------------------------
    def base(self, key):
        """(type, edid, obnd or None, kind) of a base object's winning copy, cached."""
        ck = (key, self.off & self._base_editors(key)) if key and key[0] else key
        if ck in self._bases:
            return self._bases[ck]
        out = ("?", "", None, "marker")
        vers = [v for v in self.ix.versions(key) if v["plugin"].name not in self.off] if key and key[0] else []
        w = vers[-1] if vers else None
        if w:
            ed = w["edid"] or ""
            low = ed.lower()
            ob = self._obnd(vers)
            if w["type"] == "LIGH":
                kind = "light"
            elif any(s in low for s in MARKER_WORDS) or ob is None:
                kind = "marker"
            elif any(s in low for s in FX_WORDS):
                kind = "fx"
            elif w["type"] in ("NPC_", "LVLN"):
                kind = "actor"
            else:
                kind = "object"
            out = (w["type"], ed, ob, kind)
        self._bases[ck] = out
        return out

    def model(self, key):
        """Model path of a base object's winning copy (normalised, 'meshes\\...'), or None."""
        return self._model(key)[0]

    def model_setter(self, key):
        """The plugin that gave the base object its current model (the first of the copies at the end of
        its chain that all have it), or None."""
        return self._model(key)[1]

    def _model(self, key):
        if not key or not key[0]:
            return None, None
        ck = (key, self.off & self._base_editors(key))
        if ck not in self._models:
            m = setter = None
            vers = [v for v in self.ix.versions(key) if v["plugin"].name not in self.off]
            for v in vers:
                subs = dict(espfile.subrecords(self.ix.body(v)))
                # armour: MODL is the armature, the ground model is MOD2 (male) or MOD4 (female)
                d = subs.get("MOD2") or subs.get("MOD4") if v["type"] == "ARMO" else subs.get("MODL")
                mv = norm_mesh(d.split(b"\0")[0].decode("cp1252", "replace")) if d and d.strip(b"\0") else None
                if mv != m or setter is None:
                    m, setter = mv, v["plugin"].name
            if not m and vers and vers[-1]["type"] in EDITOR_MODELS:
                self._models[ck] = (EDITOR_MODELS[vers[-1]["type"]], None)   # what the CK draws for it
            else:
                self._models[ck] = (m, setter if m else None)
        return self._models[ck]

    @property
    def meshes(self):
        if self._meshes is None:
            # the first start may use the kept file index; "Re-read load order" scans the mods again
            self._meshes = Meshes(self.ix, self.cache_dir, self.log, fresh=self._reloads > 1)
        return self._meshes

    def _base_editors(self, key):
        return frozenset(r[0] for r in self.ix.db.execute("SELECT plugin FROM records WHERE owner=? AND obj=?", key))

    def _obnd(self, vers):
        """The winning OBND, unless it is a placeholder cube and an earlier copy has a real one.

        Update.esm (and patches that copy from it) replaced the OBND of many landscape statics (roads,
        cliffs, snow drifts) with a cube, e.g. +-653 on every axis for a flat road.
        The game does not draw from OBND, so this goes unnoticed in game but ruins box checks.
        """
        found = []
        for v in reversed(vers):
            d = dict(espfile.subrecords(self.ix.body(v))).get("OBND")
            if not d or len(d) < 12:
                continue
            b = struct.unpack("<6h", d[:12])
            if not any(b[i + 3] - b[i] > 0 for i in range(3)):
                continue
            if not is_cube(b):
                return b
            found.append(b)
        return found[0] if found else None

    def scale(self, row):
        """XSCL of the winning copy of a ref (1.0 if absent)."""
        k = (row["plugin"], row["owner"], row["obj"])
        if k not in self._scales:
            s = 1.0
            for v in self.ix.versions((row["owner"], row["obj"])):
                if v["plugin"].name == row["plugin"]:
                    d = dict(espfile.subrecords(self.ix.body(v))).get("XSCL")
                    if d and len(d) >= 4:
                        s = struct.unpack("<f", d[:4])[0]
            self._scales[k] = s
        return self._scales[k]

    # ---- start state -----------------------------------------------------------
    def start_state(self, key, _seen=None):
        """How a ref starts when the game loads it, from its winning copy and its enable-parent chain.

        Returns (state, cause): state is 'enabled', 'disabled' (own flag), 'parent' (through its enable
        parent), 'deleted', 'parked' (moved below the world), or 'unknown' (parent not found);
        cause is the ref key responsible (itself, or the ancestor that is disabled / enabled-opposite).
        """
        if key == PLAYER:
            return "enabled", key
        if _seen is None and key in self._states:
            return self._states[key]
        out = self._start_state(key, _seen)
        if _seen is None:
            self._states[key] = out
        return out

    def _start_state(self, key, _seen):
        w = self.pwinner(key)
        if not w:
            return "unknown", key
        if w["flags"] & 0x20:
            return "deleted", key
        if w["flags"] & 0x800:
            return "disabled", key
        if w["z"] is not None and w["z"] < PARKED_Z:
            return "parked", key
        if not w["parent_owner"]:
            return "enabled", key
        seen = _seen or set()
        if key in seen:
            return "unknown", key   # enable-parent loop
        seen.add(key)
        pkey = (w["parent_owner"], w["parent_obj"])
        pstate, pcause = self.start_state(pkey, seen)
        if pstate == "unknown":
            return "unknown", pcause
        parent_on = pstate == "enabled"
        on = (not parent_on) if w["opposite"] else parent_on
        if on:
            return "enabled", key
        return "parent", (pkey if w["opposite"] else pcause)

    # ---- scenes ----------------------------------------------------------------
    def resolve_area(self, at=None, ref=None, plugin=None, radius=3000.0, world=None, cell=None):
        """(space, x, y, radius, title) for the ways a scene can be asked for."""
        ix = self.ix
        if ref:
            key = self.parse(ref)
            w = self.pwinner(key) or placed.winner(ix, key)
            if not w or w["x"] is None:
                raise NotFound(f"{ref} is not a placed reference with a position")
            return placed.space_of(w), w["x"], w["y"], radius, f"around {ix.label(key)}", key
        if plugin:
            p = ix.plugin(plugin)
            rows = ix.db.execute(
                "SELECT world_owner, world_obj, cell_owner, cell_obj, x, y FROM placed "
                "WHERE plugin=? AND x IS NOT NULL", (p.name,)).fetchall()
            if not rows:
                raise NotFound(f"{p.display} places no references")
            spaces = {}
            for wo, wb, co, cb, x, y in rows:
                sp = ("world", (wo, wb)) if wo else ("cell", (co, cb))
                spaces.setdefault(sp, []).append((x, y))
            sp, pts = max(spaces.items(), key=lambda kv: len(kv[1]))
            xs, ys = sorted(p[0] for p in pts), sorted(p[1] for p in pts)
            # robust extent: ignore the outer 2% so one stray ref far away doesn't zoom the view out
            cut = len(xs) // 50
            x0, x1, y0, y1 = xs[cut], xs[-1 - cut], ys[cut], ys[-1 - cut]
            r = max(x1 - x0, y1 - y0) / 2 + 500
            return sp, (x0 + x1) / 2, (y0 + y1) / 2, min(r, 12000.0), f"{p.display}", None
        if at:
            parts = [float(v) for v in at.replace(" ", "").split(",")]
            if cell:
                sp = ("cell", self.parse(cell))
            else:
                sp = ("world", self.parse(world) if world else TAMRIEL)
            return sp, parts[0], parts[1], radius, f"at {parts[0]:.0f}, {parts[1]:.0f}", None
        raise NotFound("give at, ref or plugin")

    def scene(self, off=(), diff=None, **kw):
        """The scene for an area. off: plugins to leave out of the load order. diff: a plugin whose
        effect is shown, by comparing the area with and without it (on top of `off`)."""
        off = self.off_set(off)
        with self.using(off):
            s = self._scene(**kw)
        s["off"] = sorted(self.ix.plugins[n].display for n in off)
        s["off_dependents"] = sorted({p.display for p in self.ix.plugins.values() if p.name not in off
                                      and any(m.lower() in off for m in p.masters)})
        if diff:
            self._diff(s, off, self.ix.plugin(diff).name, kw)
        return s

    def _box(self, w):
        """(box, base type, base edid, obnd, kind) for a placement row."""
        btype, bedid, obnd, kind = self.base((w["base_owner"], w["base_obj"])) if w["base_owner"] \
            else ("?", "", None, "marker")
        if w["type"] == "ACHR":
            kind = "actor" if obnd else "marker"
        pos = (w["x"], w["y"], w["z"])
        rot = (w["rx"], w["ry"], w["rz"])
        if obnd:
            box = geom.Box.from_ref(pos, rot, obnd, self.scale(w))
        else:
            box = geom.Box(pos, geom.rotation(*rot), (12.0, 12.0, 12.0))
        return box, btype, bedid, obnd, kind

    def _diff(self, s, off, x, kw):
        """Mark what plugin x does in the scene: each ref's class with x against without it."""
        ix = self.ix
        if x in off:
            raise ValueError(f"{ix.plugins[x].display} is turned off")
        space, cx, cy, radius, _, _ = self.resolve_area(**kw)
        with_x = {r["k"]: r for r in s["refs"]}
        counts = dict(added=0, moved=0, disabled=0, enabled=0, deleted=0, edited=0, touched=0)
        moved_out = []
        with self.using(off | {x}):
            without = self.around(space, cx, cy, radius)
            keys = set(self._keys_in(space, cx, cy, radius))
            for key in keys:
                label = ix.label(key)
                r = with_x.get(label)
                vers_with = None
                if r is None:
                    # in the area only without x: x moved it out of the area, or x deletes it outright
                    if key in without:
                        w0 = without[key][-1]
                        box0 = self._box(w0)[0]
                        moved_out.append(dict(k=label, id=ix.loid(key), b=self._box(w0)[2],
                                              c=[round(v, 2) for v in box0.center],
                                              r=[round(v, 5) for row in box0.rot for v in row],
                                              h=[round(v, 2) for v in box0.half]))
                    continue
                has_x = any(e == x for e in self._editor_names(s, r))
                if key[0] == x:
                    d = "added"
                else:
                    st0, _ = self.start_state(key)
                    w0 = without.get(key, [None])[-1] or self.pwinner(key)
                    st1 = r["st"]
                    on0, on1 = st0 in ("enabled", "unknown"), st1 in ("enabled", "unknown")
                    d = None
                    if on0 and not on1:
                        d = "deleted" if st1 == "deleted" else "disabled"
                    elif on1 and not on0:
                        d = "enabled"
                    elif has_x and w0 is not None:
                        box0, bt0, be0, _, _ = self._box(w0)
                        if math.dist(box0.center, r["c"]) > ORIGIN_EPS or any(
                                abs(a - b) > 1e-3 for a, b in zip([v for row in box0.rot for v in row], r["r"])):
                            d = "moved"
                            r["from"] = dict(c=[round(v, 2) for v in box0.center],
                                             r=[round(v, 5) for row in box0.rot for v in row],
                                             h=[round(v, 2) for v in box0.half])
                        elif be0 != r["b"] or abs(self.scale(w0) - r["s"]) > 1e-3 or \
                                (w0["parent_owner"], w0["parent_obj"], w0["opposite"]) != self._parent_of(key, off):
                            d = "edited"
                        else:
                            d = "touched"
                    elif has_x:
                        d = "touched"
                if d:
                    r["d"] = d
                    counts[d] += 1
        s["diff"] = dict(plugin=ix.plugins[x].display, name=x, counts=counts, moved_out=moved_out)

    def _editor_names(self, s, r):
        names = [s["plugins"][r["p"]]["name"]] + [s["plugins"][i]["name"] for i in r["eds"]]
        return names

    def _parent_of(self, key, off):
        with self.using(off):
            w = self.pwinner(key)
        return (w["parent_owner"], w["parent_obj"], w["opposite"]) if w else (None, None, 0)

    def _scene(self, **kw):
        t0 = time.time()
        ix = self.ix
        space, cx, cy, radius, title, focus = self.resolve_area(**kw)
        hits = [(0, vers[-1]) for vers in self.around(space, cx, cy, radius).values()]

        plugins, pidx = [], {}

        def pi(name):
            if name not in pidx:
                p = ix.plugins[name]
                pidx[name] = len(plugins)
                plugins.append(dict(name=p.name, display=p.display, mod=p.mod, loid=p.loid,
                                    vanilla=p.pos <= VANILLA_LAST_POS, generated=p.name in self._gen, pos=p.pos))
            return pidx[name]

        refs, boxes = [], {}
        geo = {}   # key -> (position, scale, model, plugin that last positioned it)
        models, midx = [], {}
        for _, w in hits:
            key = (w["owner"], w["obj"])
            vers = self.pversions(key)
            box, btype, bedid, obnd, kind = self._box(w)
            real = [v["plugin"] for v in vers if v["plugin"] not in self._gen]
            last_real = real[-1] if real else vers[-1]["plugin"]
            # who moved it: copies whose position or rotation differs from the copy before
            movers = []
            for a, b in zip(vers, vers[1:]):
                if a["x"] is None or b["x"] is None:
                    continue
                if math.dist((a["x"], a["y"], a["z"]), (b["x"], b["y"], b["z"])) > ORIGIN_EPS or \
                        max(abs(a[r] - b[r]) for r in ("rx", "ry", "rz")) > ROT_EPS:
                    movers.append(b["plugin"])
            state, cause = self.start_state(key)
            m = self.model((w["base_owner"], w["base_obj"])) if w["base_owner"] else None
            if not m and btype == "ACTI" and kind == "object":
                kind = "fx"   # an activator without a model is a trigger volume
            # a marker by its type or its marker mesh; it keeps the floating and ground checks it had as
            # an object (a spawn point in the air drops its NPCs) but no longer counts in clips
            marker_mesh = kind == "object" and (btype in MARKER_TYPES or (m and is_marker_model(m)))
            if marker_mesh:
                kind = "marker"
            s = self.scale(w)
            pos = (w["x"], w["y"], w["z"])
            r = dict(k=ix.label(key), id=ix.loid(key), t=w["type"], bt=btype, b=bedid, kind=kind,
                     p=pi(vers[0]["plugin"]), w=pi(w["plugin"]), lr=pi(last_real),
                     eds=[pi(v["plugin"]) for v in vers[1:]],
                     c=[round(v, 2) for v in box.center], r=[round(v, 5) for row in box.rot for v in row],
                     h=[round(v, 2) for v in box.half], pos=[round(v, 1) for v in pos], s=round(s, 3),
                     st=state, persistent=bool(w["flags"] & 0x400))
            if m:
                if m not in midx:
                    midx[m] = len(models)
                    models.append(m)
                r["m"] = midx[m]
            if marker_mesh:
                r["mk"] = True
            if btype in PLANT_TYPES or any(x in bedid.lower() for x in PLANT_WORDS):
                r["nat"] = r["plant"] = True
            elif any(x in bedid.lower() for x in NATURAL_WORDS):
                r["nat"] = True
            r["cls"] = severity.classify(btype, bedid, kind, r.get("nat"), box.half)
            if state not in ("enabled",) and cause != key:
                r["cause"] = ix.label(cause)
            if movers:
                r["moved"] = [pi(m) for m in movers]
            # who saw the ground: the last plugin that moved it, placed it, or gave its base a new model
            seen = next((p for p in reversed(movers) if p not in self._gen), vers[0]["plugin"])
            setter = self.model_setter((w["base_owner"], w["base_obj"])) if w["base_owner"] else None
            if setter and setter not in self._gen and ix.plugins[setter].pos > ix.plugins[seen].pos:
                seen = setter
            geo[r["k"]] = (pos, s, m, seen)
            refs.append(r)
            boxes[r["k"]] = (box, r, vers, real)

        # terrain for the cells under the area (worldspaces only), one cell of margin
        cells, land_versions = [], {}
        if space[0] == "world":
            m = radius + CELL_SIZE / 2
            cells = self.terrain.cells(space[1], cx - m, cy - m, cx + m, cy + m, skip=self.off, versions=land_versions)
        hf = HeightField(cells)
        ground = GroundAsOf(self.terrain, land_versions)

        self._problems(refs, boxes, hf, ground, geo, pi)
        navs = self._navmeshes(space, cx, cy, radius, hf, pi)

        for c in cells:
            c["winner"] = pi(c["winner"])
            for e in c["editors"]:
                e["plugin"] = pi(e["plugin"])
        if focus:
            focus = ix.label(focus)
        sw = ix.winner(space[1])
        oz = hf.at(cx, cy)
        if oz is None:
            zs = sorted(r["pos"][2] for r in refs) or [0]
            oz = zs[len(zs) // 2]
        return dict(title=title, space=dict(kind=space[0], label=ix.label(space[1]),
                                            edid=(sw["edid"] if sw else "") or "", type=sw["type"] if sw else ""),
                    center=[cx, cy], radius=radius, origin=[round(cx), round(cy), round(oz)], focus=focus,
                    plugins=plugins, refs=refs, cells=cells, models=models, navmeshes=navs, profile=ix.profile,
                    seconds=round(time.time() - t0, 2))

    def _navmeshes(self, space, cx, cy, radius, hf, pi):
        """The winning copy of each navmesh in the area's cells (or the interior cell), with who added and
        edited it, and the buried / overlap checks (see navmesh.py)."""
        ix = self.ix
        if space[0] == "world":
            m = radius + CELL_SIZE / 2
            g0x, g1x = int(math.floor((cx - m) / CELL_SIZE)), int(math.floor((cx + m) / CELL_SIZE))
            g0y, g1y = int(math.floor((cy - m) / CELL_SIZE)), int(math.floor((cy + m) / CELL_SIZE))
            rows = self.terrain.db.execute(
                "SELECT DISTINCT rec_owner, rec_obj, gx, gy FROM cellrec WHERE type='NAVM' AND world_owner=? "
                "AND world_obj=? AND gx BETWEEN ? AND ? AND gy BETWEEN ? AND ?", (*space[1], g0x, g1x, g0y, g1y)).fetchall()
        else:
            rows = self.terrain.db.execute(
                "SELECT DISTINCT rec_owner, rec_obj, gx, gy FROM cellrec WHERE type='NAVM' AND cell_owner=? AND cell_obj=?",
                space[1]).fetchall()
        out, seen = [], set()
        for ro, rb, gx, gy in rows:
            key = (ro, rb)
            if key in seen:
                continue
            seen.add(key)
            vers = [v for v in ix.versions(key) if v["plugin"].name not in self.off]
            if not vers or vers[-1]["flags"] & 0x20:
                continue   # all copies left out, or deleted
            w = vers[-1]
            d = dict(espfile.subrecords(ix.body(w))).get("NVNM")
            parsed = navmesh.parse(d) if d else None
            if not parsed or not parsed[1]:
                continue
            verts, tris = parsed
            real = [v["plugin"].name for v in vers if v["plugin"].name not in self._gen]
            out.append(dict(k=ix.label(key), id=ix.loid(key), cell=[gx, gy] if gx is not None else None,
                            p=pi(vers[0]["plugin"].name), w=pi(w["plugin"].name), lr=pi(real[-1] if real else w["plugin"].name),
                            eds=[pi(v["plugin"].name) for v in vers[1:]],
                            v=[round(x, 1) for x in verts], t=[i for a, b, c, _ in tris for i in (a, b, c)]))
        navmesh.check(out, hf.at if space[0] == "world" else (lambda x, y: None))
        return out

    def _problems(self, refs, boxes, hf, ground=None, geo=None, pi=None):
        """Clipping between plugins, floating and sunk objects (with the plugin whose terrain did it),
        refs moved by more than one plugin."""
        ix = self.ix
        grid = geom.Grid()
        live = []
        for k, (box, r, vers, real) in boxes.items():
            if r["st"] != "enabled" or (r["kind"] not in ("object", "actor") and not r.get("mk")):
                continue
            if vers[0]["plugin"] in self._gen:
                continue   # DynDOLOD's glow-window copies and the like duplicate other refs on purpose
            live.append(k)
            grid.add(k, box)
        # clipping: pairs whose "responsible" plugin (last non-generated editor) differs,
        # skipping pairs where both sides are vanilla refs nobody edits
        for k in live:
            box, r, vers, real = boxes[k]
            if r["kind"] != "object":
                continue
            vanilla_a = all(ix.plugins[p].pos <= VANILLA_LAST_POS for p in real)
            for k2, box2 in grid.near(box.lo, box.hi):
                if k2 <= k:
                    continue
                _, r2, _, real2 = boxes[k2]
                if r2["kind"] != "object" or r["lr"] == r2["lr"]:
                    continue
                if vanilla_a and all(ix.plugins[p].pos <= VANILLA_LAST_POS for p in real2):
                    continue
                d = geom.overlap_depth(box, box2)
                if d >= CLIP_MIN_DEPTH:
                    r.setdefault("clip", []).append([k2, round(d)])
                    r2.setdefault("clip", []).append([k, round(d)])
        # floating: the whole object above the ground and nothing under it; lifted or sunk: the ground
        # under it changed after the plugin that placed it there (see ground.py). Measured on the mesh
        # when there is one, on the box otherwise.
        if geo and (self._points is None or self._points.meshes is not self.meshes):
            self._points = groundcheck.Points(self.meshes)
        points = self._points if geo else None
        for k in live:
            box, r, vers, real = boxes[k]
            if r["kind"] != "object" and not r.get("mk"):
                continue
            hs = [hf.at(x, y) for x, y in box.footprint()]
            if any(h is None for h in hs):
                continue
            pos, scale, model, seen = geo[k] if geo else (None, 1, None, None)
            seen_pos = self.ix.plugins[seen].pos if seen else None
            changed = ground is not None and seen and groundcheck.terrain_changed(ground, box, seen_pos)
            if box.bottom - max(hs) < 0 and not changed:
                continue   # the box reaches below the ground somewhere: can't float as a whole
            local = points.local(model, full=bool(changed)) if (points and model) else None
            gap = box.bottom - max(hs)
            if ground is not None and seen:
                pts = groundcheck.world_points(local, pos, box.rot, scale) if local else groundcheck.box_points(box)
                res = groundcheck.measure(pts, ground, seen_pos, natural=bool(r.get("nat")), changed=bool(changed))
                if local and res["clear"] is not None:
                    gap = res["clear"]
                if changed and (res["lift"] or res["sink"]):
                    r["ground"] = dict(lift=res["lift"], sink=res["sink"], seen=pi(seen),
                                       by=[[pi(p.name), round(d)] for p, d in res["by"]])
            if gap < FLOAT_MIN_GAP:
                continue
            # a probe slab just under the box: anything there supports it
            lo = (box.lo[0] + 2, box.lo[1] + 2, box.bottom - 24)
            hi = (box.hi[0] - 2, box.hi[1] - 2, box.bottom + 8)
            probe = geom.Box(tuple((lo[i] + hi[i]) / 2 for i in range(3)), ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
                             tuple(max((hi[i] - lo[i]) / 2, 1) for i in range(3)))
            supported = any(k2 != k and geom.overlap_depth(probe, b2) > 0 for k2, b2 in grid.near(probe.lo, probe.hi))
            if not supported:
                r["float"] = round(gap)
        for r in refs:
            if len(r.get("moved", ())) >= 2:
                r["multimove"] = True

    # ---- one ref in detail ---------------------------------------------------------
    def details(self, text, off=()):
        off = self.off_set(off)
        with self.using(off):
            return self._details(text)

    def _details(self, text):
        ix = self.ix
        key = self.parse(text)
        vers = [v for v in ix.versions(key) if v["plugin"].name not in self.off]
        pvers = self.pversions(key)
        if not vers or not pvers:
            raise NotFound(f"{text} is not a placed reference")
        w = pvers[-1]
        subs = [espfile.subrecords(ix.body(v)) for v in vers]
        chain = []
        for i, v in enumerate(vers):
            row = dict(plugin=v["plugin"].display, mod=v["plugin"].mod, loid=v["plugin"].loid,
                       generated=v["plugin"].name in self._gen)
            pv = next((p for p in pvers if p["plugin"] == v["plugin"].name), None)
            if pv and pv["x"] is not None:
                row["pos"] = [round(pv["x"], 1), round(pv["y"], 1), round(pv["z"], 1)]
                row["rot"] = [round(math.degrees(pv[a]), 2) for a in ("rx", "ry", "rz")]
            row["flags"] = esp_cli.flag_text(v["flags"])
            if i == 0:
                row["changes"] = ["origin"]
            else:
                c, a, r, f = esp_cli.compare(ix, vers[i - 1], subs[i - 1], v, subs[i])
                ch = [f"changed {' '.join(c)}"] if c else []
                ch += [f"added {' '.join(a)}"] if a else []
                ch += [f"removed {' '.join(r)}"] if r else []
                if f:
                    ch.append(f"flags {esp_cli.flag_text(f[0])} -> {esp_cli.flag_text(f[1])}")
                c0, a0, r0, f0 = esp_cli.compare(ix, vers[0], subs[0], v, subs[i])
                if not (c0 or a0 or r0 or f0):
                    ch.append("identical to origin (ITM)")
                elif not ch:
                    ch.append("identical to previous")
                row["changes"] = ch
            chain.append(row)

        base_key = (w["base_owner"], w["base_obj"]) if w["base_owner"] else None
        btype, bedid, obnd, kind = self.base(base_key) if base_key else ("?", "", None, "marker")
        state, cause = self.start_state(key)
        d = dict(k=ix.label(key), id=ix.loid(key), type=w["type"],
                 base=dict(type=btype, edid=bedid, record=ix.label(base_key) if base_key else None,
                           id=ix.loid(base_key) if base_key else None, obnd=list(obnd) if obnd else None, kind=kind),
                 pos=[round(w["x"], 2), round(w["y"], 2), round(w["z"], 2)],
                 rot=[round(math.degrees(w[a]), 3) for a in ("rx", "ry", "rz")],
                 scale=round(self.scale(w), 4),
                 flags=[n for b, n in placed.FLAGS.items() if w["flags"] & b],
                 state=state, chain=chain,
                 space=ix.label(placed.space_of(w)[1]))
        cw = ix.winner(placed.space_of(w)[1])
        d["space_edid"] = (cw["edid"] if cw else "") or ""
        if w["cell_owner"]:
            cw = ix.winner((w["cell_owner"], w["cell_obj"]))
            d["cell"] = ix.label((w["cell_owner"], w["cell_obj"]))
            d["cell_edid"] = (cw["edid"] if cw else "") or ""
        if w["x"] is not None:
            d["grid"] = [int(math.floor(w["x"] / CELL_SIZE)), int(math.floor(w["y"] / CELL_SIZE))]
        if cause != key:
            d["cause"] = self._ref_brief(cause)
        if w["parent_owner"]:
            pkey = (w["parent_owner"], w["parent_obj"])
            ps, _ = self.start_state(pkey)
            d["enable_parent"] = dict(self._ref_brief(pkey), opposite=bool(w["opposite"]), state=ps)
        # which plugin decided the start state: the last copy that changed the flag or the parent
        d["state_set_by"] = self._state_setter(pvers)
        return d

    def _ref_brief(self, key):
        ix = self.ix
        if key == PLAYER:
            return dict(k=ix.label(key), id=ix.loid(key), base="PlayerRef")
        w = placed.winner(ix, key)
        out = dict(k=ix.label(key), id=ix.loid(key))
        if w and w["base_owner"]:
            bt, be, _, _ = self.base((w["base_owner"], w["base_obj"]))
            out["base"] = f"{bt} {be}".strip()
            out["plugin"] = ix.plugins[w["plugin"]].display
        return out

    def _state_setter(self, pvers):
        ix = self.ix
        setter = None
        prev = None
        for v in pvers:
            cur = (v["flags"] & 0x820, v["parent_owner"], v["parent_obj"], v["opposite"],
                   v["z"] is not None and v["z"] < PARKED_Z)
            if prev is None or cur != prev:
                setter = ix.plugins[v["plugin"]].display
            prev = cur
        return setter

    # ---- search ---------------------------------------------------------------------
    def find(self, q):
        """What a search box text means: a ref, a cell, a point, or a list of EditorID matches."""
        ix = self.ix
        q = q.strip()
        parts = q.replace(" ", "").split(",")
        if q.lower().startswith("cell "):
            g = [int(v) for v in q[5:].replace(" ", "").split(",")]
            return dict(kind="point", x=(g[0] + 0.5) * CELL_SIZE, y=(g[1] + 0.5) * CELL_SIZE, label=f"cell {g[0]}, {g[1]}")
        if len(parts) in (2, 3):
            try:
                v = [float(p) for p in parts]
                return dict(kind="point", x=v[0], y=v[1], label=f"{v[0]:.0f}, {v[1]:.0f}")
            except ValueError:
                pass
        keys = ix.keys_for(q)
        if not keys:
            rows = ix.db.execute("SELECT DISTINCT owner, obj FROM records WHERE edid LIKE ? COLLATE NOCASE LIMIT 30",
                                 (f"%{q}%",)).fetchall()
            keys = [tuple(r) for r in rows]
        out = []
        for key in keys:
            pw = placed.winner(ix, key)
            if pw and pw["x"] is not None:
                sp = placed.space_of(pw)
                out.append(dict(kind="ref", k=ix.label(key), x=pw["x"], y=pw["y"], label=ix.label(key),
                                world=ix.label(sp[1]) if sp[0] == "world" else None,
                                cell=ix.label(sp[1]) if sp[0] == "cell" else None))
                continue
            rw = ix.winner(key)
            if rw and rw["type"] == "CELL":
                c = self._cell_center(key)
                if c:
                    out.append(dict(kind="point", x=c[0], y=c[1], label=f"CELL {rw['edid'] or ''} {ix.label(key)}"))
                else:
                    out.append(dict(kind="cell", k=ix.label(key), label=f"interior CELL {rw['edid'] or ''}"))
            elif rw:
                out.append(dict(kind="record", k=ix.label(key), label=f"{rw['type']} {rw['edid'] or ''} (not placed)"))
        return dict(results=out)

    def _cell_center(self, key):
        w = self.ix.winner(key)
        if not w:
            return None
        for sig, d in espfile.subrecords(self.ix.body(w)):
            if sig == "XCLC" and len(d) >= 8:
                gx, gy = struct.unpack_from("<ii", d)
                return (gx + 0.5) * CELL_SIZE, (gy + 0.5) * CELL_SIZE
        return None
