"""Real shapes: finding models like the game does, reading archives and NIFs, the mesh cache.
Against the live load order (2026-12-08). Re-check a finding before changing a test.

    python tests/test_meshes.py
"""
import os
import random
import struct
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv import env, lz4, nif  # noqa: E402
from wv.assets import norm  # noqa: E402
from wv.bsa import Archive  # noqa: E402
from wv.scene import World  # noqa: E402

failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


w = World(env.check_cache_dir(), log=lambda *a: None)
assets = w.meshes.assets

# ---- paths and archives
ok(norm("Clutter/Bucket01.NIF") == "meshes\\clutter\\bucket01.nif" and norm("meshes\\a.nif") == "meshes\\a.nif",
   "model paths are normalised to meshes\\...")
ok(any(os.path.basename(a.path) == "Skyrim - Meshes0.bsa" for a, _ in assets.archives), "the INI archive list is read")

lz4._lz4frame = None   # always test the built-in decoder
meshes0 = next(a for a, _ in assets.archives if os.path.basename(a.path) == "Skyrim - Meshes0.bsa")
foff, size, comp = meshes0.files["meshes\\clutter\\bucket01.nif"]
with open(meshes0.path, "rb") as f:
    f.seek(foff)
    head = f.read(4)
expect, = struct.unpack("<I", head)
data = meshes0.read("meshes\\clutter\\bucket01.nif")
ok(comp and data.startswith(b"Gamebryo File Format") and len(data) == expect,
   f"a compressed file from Skyrim - Meshes0.bsa decodes to its stored size ({len(data)} bytes)")

road = assets.find("Landscape\\Roads\\RoadChunkL01.nif")
ok(road and not isinstance(road[0], Archive), f"a loose file in a mod beats the archives ({road[1] if road else None})")
ok(assets.find("meshes\\no\\such\\model.nif") is None, "a missing model is not found")

# ---- NIF geometry against the bounds the CK stores (OBND)
rows = w.ix.db.execute("SELECT owner, obj FROM records WHERE plugin='skyrim.esm' AND type IN ('STAT','FURN','CONT')").fetchall()
random.seed(7)
good = bad = 0
for key in random.sample(rows, 300):
    v = w.ix.winner(tuple(key))
    subs = dict(env.espfile.subrecords(w.ix.body(v)))
    m, ob = subs.get("MODL"), subs.get("OBND")
    if not m or not ob:
        continue
    b = struct.unpack("<6h", ob[:12])
    if not any(b) or (b[3] - b[0]) == (b[4] - b[1]) == (b[5] - b[2]):
        continue   # zero bounds, or a placeholder cube
    raw, _ = assets.read(m.split(b"\0")[0].decode("cp1252"))
    if not raw:
        continue
    pos, tris = nif.read(raw)
    if not tris:
        continue
    lo = [min(pos[i::3]) for i in range(3)]
    hi = [max(pos[i::3]) for i in range(3)]
    dev = max(max(abs(lo[i] - b[i]), abs(hi[i] - b[i + 3])) for i in range(3))
    if dev <= max(8, 0.05 * max(b[i + 3] - b[i] for i in range(3))):
        good += 1
    else:
        bad += 1
ok(good >= 0.85 * (good + bad), f"mesh extents match OBND for most vanilla models ({good} of {good + bad})")

pos, tris = nif.read(assets.read("Clutter\\Bucket01.nif")[0])
ok(len(tris) % 3 == 0 and max(tris) < len(pos) // 3, f"Bucket01: {len(tris) // 3} triangles, indices in range")

# ---- scene and cache
s = w.scene(at="110500,102500", radius=3000)
with_m = [r for r in s["refs"] if "m" in r]
ok(len(s["models"]) > 100 and len(with_m) > 0.8 * sum(r["kind"] == "object" for r in s["refs"]),
   f"Winterhold: {len(s['models'])} models for {len(with_m)} refs")
trig = [r for r in s["refs"] if r["bt"] == "ACTI" and "m" not in r]
ok(all(r["kind"] == "fx" for r in trig), f"activators without a model are volumes ({len(trig)})")

shield = w.ix.keys_for("ArmorGuardShieldWhiteRun")
ok(shield and (w.model(shield[0]) or "").endswith(".nif"), f"armour uses its ground model ({w.model(shield[0]) if shield else None})")

# ---- marker meshes the CK draws: editor-only geometry, flag 4 in the batch
nv, nt, _, src = w.meshes.get("meshes\\markerxheading.nif")
ok(nt > 0 and src.endswith("; EDITOR"), f"markerxheading.nif is read with its editor geometry ({nt} triangles)")
nv, nt, _, src = w.meshes.get("meshes\\marker_idle.nif")
ok(nt > 0, f"marker_idle.nif has a shape ({nt} triangles)")
blob = w.meshes.batch(["meshes\\markerxheading.nif", "meshes\\clutter\\bucket01.nif"])
f1 = struct.unpack_from("<III", blob, 0)[2]
ok(f1 & 4, "a marker mesh is flagged 4 in the batch")
idle = [r for r in s["refs"] if r["bt"] == "IDLM"]
ok(idle and all(s["models"][r["m"]] == "meshes\\marker_idle.nif" for r in idle if "m" in r)
   and sum("m" in r for r in idle) > 0.8 * len(idle), f"idle markers without a model use marker_idle.nif ({len(idle)})")

cw = [r for r in s["refs"] if "m" in r and "\\civilwarmarkers\\" in s["models"][r["m"]]]
ok(cw and all(r["kind"] == "marker" and r.get("mk") for r in cw),
   f"Civil War markers count as markers by their marker mesh, and keep the floating check ({len(cw)})")
perch = [r for r in s["refs"] if r["b"].startswith("DragonPerch")]
ok(perch and all(r["kind"] == "marker" for r in perch), f"dragon perches are markers ({len(perch)})")
trees = [r for r in s["refs"] if r["bt"] == "TREE"]
rocks = [r for r in s["refs"] if r["b"].startswith("RockS0")]
ok(trees and all(r.get("plant") and r.get("nat") for r in trees) and rocks and not any(r.get("plant") for r in rocks),
   f"trees are plants ({len(trees)}), rocks are natural but not plants ({len(rocks)})")

part = s["models"][:30]
w.meshes.batch(part)
t0 = time.time()
blob = w.meshes.batch(part)
o, parsed = 0, 0
for _ in part:
    nv, nt, flags = struct.unpack_from("<III", blob, o)
    o += 12 + nv * 12
    o += nt * 3 * (4 if flags & 1 else 2)
    o += -o % 4
    parsed += 1
ok(o == len(blob) and parsed == len(part), "the batch answer parses to its exact length")
ok(time.time() - t0 < 1.0, f"cached batch of {len(part)} models is quick ({time.time() - t0:.2f}s)")

print("\nall passed" if not failed else f"\n{failed} FAILED")
sys.exit(1 if failed else 0)
