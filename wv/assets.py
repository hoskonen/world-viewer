"""Find game files the way the game does under MO2: loose files beat archives.

Loose files: the active mods in modlist.txt order (Overwrite highest, game Data lowest).
Archives: the INI lists (sResourceArchiveList, sResourceArchiveList2), then each active plugin's
"<plugin>.bsa" in load order; a later archive wins over an earlier one.
Only meshes are indexed. Read-only.
"""
import configparser
import hashlib
import json
import os
import time

from .bsa import Archive
from .env import config

INI_KEYS = ("sResourceArchiveList", "sResourceArchiveList2")
DEFAULT_ARCHIVES = ["Skyrim - Misc.bsa", "Skyrim - Meshes0.bsa", "Skyrim - Meshes1.bsa", "Skyrim - Patch.bsa"]


def _lines(path):
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            return [l.rstrip("\r\n") for l in f]
    except OSError:
        return []


def norm(path):
    """'Clutter/Bucket.NIF' -> 'meshes\\clutter\\bucket.nif'."""
    p = path.strip().replace("/", "\\").lower().lstrip("\\")
    if p.startswith("data\\"):
        p = p[5:]
    if not p.startswith("meshes\\"):
        p = "meshes\\" + p
    return p


class Assets:
    def __init__(self, ix, log=print, cache_dir=None, fresh=False):
        """cache_dir: keep the file index of the mods there between starts (not Overwrite, which is
        walked every time). fresh: ignore the kept index ("Re-read load order")."""
        t0 = time.time()
        self.log = log
        pdir = config.profile_dir(ix.profile)
        mods = [l[1:] for l in _lines(os.path.join(pdir, "modlist.txt")) if l.startswith("+")]
        # Lowest priority first: game Data, then mods bottom-up, then Overwrite.
        roots = [(config.GAME_DATA, "Data")]
        roots += [(os.path.join(config.MODS_DIR, m), m) for m in reversed(mods)]
        kept = os.path.join(cache_dir, f"files_{ix.profile}.json") if cache_dir else None
        sig = self._signature(roots)
        data = None
        if kept and not fresh:
            try:
                with open(kept, encoding="utf-8") as f:
                    data = json.load(f)
                if data.get("sig") != sig:
                    data = None
            except (OSError, ValueError):
                data = None
        how = "kept index"
        if data is None:
            how = "scanned"
            loose, top = {}, {}
            for root, mod in roots:
                self._walk(root, mod, loose, top)
            data = dict(sig=sig, loose=loose, top=top)
            if kept:
                tmp = kept + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(data, f)
                os.replace(tmp, kept)
        self.loose = {k: tuple(v) for k, v in data["loose"].items()}   # "meshes\\..." -> (path, mod)
        top_files = {k: tuple(v) for k, v in data["top"].items()}     # "x.bsa" -> (path, mod)
        self._walk(config.OVERWRITE_DIR, "Overwrite", self.loose, top_files)

        names = self._ini_archives(pdir)
        for p in sorted(ix.plugins.values(), key=lambda p: p.pos):
            names.append(os.path.splitext(p.display)[0] + ".bsa")
        self.archives = []   # (Archive, mod), lowest priority first
        seen = set()
        for n in names:
            hit = top_files.get(n.lower())
            if not hit or n.lower() in seen:
                continue
            seen.add(n.lower())
            try:
                a = Archive(hit[0])
            except (OSError, ValueError) as e:
                log(f"skipping archive {hit[0]}: {e}")
                continue
            if any(k.startswith("meshes\\") for k in a.files):
                self.archives.append((a, hit[1]))
        self.log(f"meshes: {len(self.loose)} loose, {len(self.archives)} archives, {how} ({time.time() - t0:.1f}s)")

    @staticmethod
    def _walk(root, mod, loose, top):
        try:
            names = os.listdir(root)
        except OSError:
            return
        for n in names:
            full = os.path.join(root, n)
            if n.lower() == "meshes" and os.path.isdir(full):
                for dp, _, fn in os.walk(full):
                    rel = os.path.relpath(dp, root).lower()
                    for f in fn:
                        if f.lower().endswith(".nif"):
                            loose[rel + "\\" + f.lower()] = (os.path.join(dp, f), mod)
            elif n.lower().endswith(".bsa"):
                top[n.lower()] = (full, mod)

    @staticmethod
    def _signature(roots):
        """Changes when the mod list or order changes, or a mod folder (or its meshes folder) is
        replaced or gets new entries at the top. Deeper edits inside a mod need "Re-read load order"."""
        h = hashlib.sha1()
        for root, mod in roots:
            h.update(mod.encode("utf-8", "replace"))
            for d in (root, os.path.join(root, "meshes")):
                try:
                    h.update(str(os.stat(d).st_mtime_ns).encode())
                except OSError:
                    h.update(b"-")
        return h.hexdigest()

    @staticmethod
    def _ini_archives(pdir):
        out = []
        for ini in ("skyrim.ini", "skyrimcustom.ini"):
            cp = configparser.RawConfigParser(strict=False)
            try:
                cp.read(os.path.join(pdir, ini), encoding="utf-8-sig")
            except (configparser.Error, UnicodeDecodeError):
                continue
            if cp.has_section("Archive"):
                for k in INI_KEYS:
                    if cp.has_option("Archive", k):
                        vals = [v.strip() for v in cp.get("Archive", k).split(",") if v.strip()]
                        out = [v for v in out if v not in vals] + vals
        return out or list(DEFAULT_ARCHIVES)

    def find(self, path):
        """(where, mod) for a mesh path, or None. where is a file path or an Archive."""
        p = norm(path)
        if p in self.loose:
            return self.loose[p]
        for a, mod in reversed(self.archives):
            if p in a:
                return a, mod
        return None

    def read(self, path):
        """(bytes, source text) or (None, None)."""
        hit = self.find(path)
        if not hit:
            return None, None
        where, mod = hit
        p = norm(path)
        if isinstance(where, Archive):
            return where.read(p), f"{mod}: {os.path.basename(where.path)}"
        with open(where, "rb") as f:
            return f.read(), f"{mod} (loose)"

    def stamp(self, path):
        """Identifies the current copy of a file, for the mesh cache."""
        hit = self.find(path)
        if not hit:
            return None
        where, mod = hit
        if isinstance(where, Archive):
            off, size, _ = where.files[norm(path)]
            st = os.stat(where.path)
            return f"{where.path}|{st.st_mtime_ns}|{off}|{size}"
        try:
            st = os.stat(where)
        except OSError:   # removed since the index was made
            return None
        return f"{where}|{st.st_mtime_ns}|{st.st_size}"
