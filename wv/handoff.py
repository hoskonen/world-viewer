"""Hand the disable list to xEdit: one ID file per winning plugin, for xedit/hoskope - Disable refs into patch.pas.

The viewer stays read-only towards the game: it writes only text files, in the cache folder
(xedit/lists/<patch>/<plugin>.txt in the app, next to the script). The xEdit script copies each ref's winning record into the patch
as an override and sets Initially Disabled on it. That is all it changes.

plan() checks the list against the current load order before anything is written:
- the patch loads before a ref's winning plugin: its override would lose, so the ref is left out;
- the ref has an enable parent: the parent decides its state and the game ignores its own flag, so the
  flag alone does nothing; it is left out and listed with its parent;
- the ref is already disabled at start, or isn't found: left out;
- masters the patch would gain (the winning plugin and its masters, as xEdit adds them).
"""
import os
import re
import time

FILE_HEADER = "; patch: "
SAFE = re.compile(r'[<>:"/\\|?*]')


def file_name(plugin_display):
    """The ID file for one winning plugin: its name without the extension, safe for Windows."""
    return SAFE.sub("_", os.path.splitext(plugin_display)[0]) + ".txt"


def folder(lists_dir, patch):
    return os.path.join(lists_dir, SAFE.sub("_", os.path.splitext(patch)[0]))


def find_plugin(ix, name):
    low = name.strip().lower()
    for p in ix.plugins.values():
        if p.display.lower() == low or p.name == low:
            return p
    return None


def plan(world, items, patch_name):
    """What writing the list for `patch_name` would do. items: the disable list's items ({k, b, ...})."""
    ix = world.ix
    patch_name = patch_name.strip()
    if not patch_name or not re.search(r"\.es[pml]$", patch_name, re.I):
        raise ValueError("the patch name must end in .esp, .esm or .esl")
    patch = find_plugin(ix, patch_name)
    have = {m.lower() for m in patch.masters} | {patch.name} if patch else set()
    groups, parent, loses, off, missing = {}, [], [], [], []
    for it in items:
        k = it["k"]
        try:
            key = world.parse(k)
        except Exception:  # noqa: BLE001 - a ref from a plugin no longer active, or a bad label
            missing.append(dict(k=k, b=it.get("b", ""), why="not found in this load order"))
            continue
        pv = world.pversions(key)
        if not pv:
            missing.append(dict(k=k, b=it.get("b", ""), why="not a placed reference"))
            continue
        w = pv[-1]
        win = ix.plugins[w["plugin"]]
        row = dict(k=ix.label(key), id=ix.loid(key), b=it.get("b", ""), w=win.display,
                   grid=it.get("grid"), space=it.get("space", ""))
        state, cause = world.start_state(key)
        if state != "enabled":   # first: a ref disabled xEdit's way has the flag and an enable parent too
            row["state"] = state
            off.append(row)
            continue
        if w["parent_owner"]:
            pkey = (w["parent_owner"], w["parent_obj"])
            row["parent"] = dict(world._ref_brief(pkey), opposite=bool(w["opposite"]), state=world.start_state(pkey)[0])
            parent.append(row)
            continue
        if patch and win.pos > patch.pos:
            loses.append(row)
            continue
        g = groups.setdefault(win.display, dict(plugin=win.display, refs=[], in_patch=bool(patch) and win is patch))
        g["refs"].append(row)
    files = []
    for g in sorted(groups.values(), key=lambda g: find_plugin(ix, g["plugin"]).pos):
        win = find_plugin(ix, g["plugin"])
        need = [win.display] + list(win.masters)
        g["new_masters"] = [] if g["in_patch"] else [m for m in need if m.lower() not in have]
        g["file"] = file_name(g["plugin"])
        files.append(g)
    return dict(patch=patch.display if patch else patch_name, exists=bool(patch),
                patch_pos=patch.pos if patch else None, profile=ix.profile,
                files=files, parent=parent, loses=loses, off=off, missing=missing,
                refs=sum(len(g["refs"]) for g in files))


def write(lists_dir, p):
    """Write the files of a plan; old .txt files for the same patch are removed first."""
    out = folder(lists_dir, p["patch"])
    os.makedirs(out, exist_ok=True)
    for f in os.listdir(out):
        if f.lower().endswith(".txt"):
            os.remove(os.path.join(out, f))
    now = time.strftime("%Y-%m-%d %H:%M")
    paths = []
    for g in p["files"]:
        lines = [FILE_HEADER + p["patch"],
                 f"; from: {g['plugin']} ({len(g['refs'])} refs)   profile {p['profile']}   {now}",
                 "; written by the world viewer; run 'hoskope - Disable refs into patch' in xEdit on this file",
                 "; each line: Plugin.esp:ID (the plugin that placed the ref), then a comment"]
        for r in g["refs"]:
            where = f" · {r['space']} {r['grid'][0]},{r['grid'][1]}" if r.get("grid") else ""
            lines.append(f"{r['k']} ; {r['b']}{where}")
        path = os.path.join(out, g["file"])
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        paths.append(path)
    return dict(folder=out, paths=paths)


def read(path):
    """The patch name and the IDs in a file, read the way the xEdit script reads it (for tests)."""
    patch, ids = None, []
    with open(path, encoding="utf-8") as f:
        for raw in f:
            s = raw.strip()
            if s.startswith(FILE_HEADER) and patch is None:
                patch = s[len(FILE_HEADER):].strip()
                continue
            if not s or s[0] in ";#":
                continue
            ids.append(s.split(";", 1)[0].strip())
    return patch, ids

