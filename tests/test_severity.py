"""Severity of problems (wv/severity.py), and that the page's copy (static/severity.js) agrees with it.

Then against the live load order, on the Winterhold market: AI Overhaul's idle markers and the Civil War
spawn points are markers, so their clips are low; icicles hang by design and rank like rocks.

    python tests/test_severity.py      (needs node for the page's copy)
"""
import itertools
import json
import os
import pathlib
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from wv import env, severity as sv  # noqa: E402
from wv.scene import World  # noqa: E402

failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


H, M, L = sv.HIGH, sv.MEDIUM, sv.LOW

# ---- classes ----------------------------------------------------------------------------------------
ok(sv.classify("IDLM", "AIOStandhere", "object", False, (20, 20, 60)) == "marker", "AI Overhaul's idle marker is a marker")
ok(sv.classify("STAT", "CW3SpawnDefender", "object", False, (30, 30, 60)) == "marker", "a Civil War spawn point is a marker")
ok(sv.classify("STAT", "IcicleThinStrip_DLC1", "object", False, (300, 20, 80)) == "natural", "icicles rank like rocks")
ok(sv.classify("STAT", "Farmhouse01Snow", "object", False, (600, 400, 300)) == "structure", "a farmhouse is a structure")
ok(sv.classify("STAT", "BasketSmall01", "object", False, (20, 20, 10)) == "clutter", "a small static is clutter")
ok(sv.classify("FURN", "CraftingBlacksmithAnvil", "object", False, (40, 30, 40)) == "furniture", "an anvil is furniture")
ok(sv.classify("DOOR", "NorDoorSmall01", "object", False, (60, 10, 100)) == "structure", "a door is a structure")
ok(sv.classify("TREE", "TreePineForestSnow03", "object", True, (300, 300, 900)) == "natural", "a tree is natural")

# ---- clips ------------------------------------------------------------------------------------------
ok(sv.clip("marker", "clutter", 50, 60, 40) == L, "an idle marker in a firepit is low")
ok(sv.clip("structure", "structure", 120, 800, 600) == H, "two buildings 120 into each other is high")
ok(sv.clip("structure", "structure", 20, 800, 600) == M, "two buildings barely touching is medium")
ok(sv.clip("clutter", "clutter", 10, 30, 40) == M, "10 into a cup is a lot (medium)")
ok(sv.clip("clutter", "clutter", 4, 30, 40) == L, "a cup barely touching a plate is low")
ok(sv.clip("furniture", "structure", 30, 80, 900) == H, "an anvil 30 into a wall can't be used (high)")
ok(sv.clip("clutter", "structure", 30, 80, 900, door=True) == H, "anything in a door is high")
ok(sv.clip("natural", "natural", 500, 900, 300) == L, "rocks and trees into each other are low")
ok(sv.clip("natural", "structure", 100, 900, 600) == M, "a rock deep in a house is medium")

# ---- the page's copy gives the same answers ------------------------------------------------------------
classes = ["structure", "furniture", "clutter", "natural", "marker"]
cases = [[a, b, d, sa, sb, door] for a, b in itertools.product(classes, classes)
         for d in (4, 10, 20, 32, 50, 64, 120) for sa, sb in ((30, 40), (80, 900), (800, 600)) for door in (False, True)]
gcases = [[c, amt] for c in classes for amt in (24, 40, 64, 200)]
py = dict(clip=[sv.clip(*c) for c in cases], ground=[sv.ground(*g) for g in gcases],
          float=[sv.floating(c) for c in classes])
js = f"""
import {{ clipSeverity, groundSeverity, floatSeverity }} from '{pathlib.Path(ROOT, 'static', 'severity.js').as_uri()}';
const cases = {json.dumps(cases)}, gcases = {json.dumps(gcases)}, classes = {json.dumps(classes)};
console.log(JSON.stringify({{ clip: cases.map((c) => clipSeverity(...c)), ground: gcases.map((g) => groundSeverity(...g)),
  float: classes.map((c) => floatSeverity(c)) }}));
"""
try:
    # the script goes in on stdin: the cases make it too long for a Windows command line
    out = subprocess.run([shutil.which("node") or "node", "--input-type=module"], input=js,
                         capture_output=True, text=True, timeout=60)
    got = json.loads(out.stdout) if out.returncode == 0 else None
    if got is None:
        print(out.stderr)
    for k in ("clip", "ground", "float"):
        diff = [i for i, (a, b) in enumerate(zip(py[k], got[k] if got else [])) if a != b]
        ok(got is not None and len(got[k]) == len(py[k]) and not diff,
           f"page and server agree on {k} severity ({len(py[k])} cases" + (f"; first differing: {diff[:3]})" if diff else ")"))
except FileNotFoundError:
    ok(False, "node is needed to check the page's copy")

# ---- live load order ----------------------------------------------------------------------------------
w = World(env.check_cache_dir(), log=lambda *a: None)
s = w.scene(at="110500,102500", radius=4000)
by_base = {}
for r in s["refs"]:
    by_base.setdefault(r["b"], r)
for base, cls in (("AIOStandhere", "marker"), ("CW3SpawnDefender", "marker"), ("IcicleThinStrip_DLC1", "natural"),
                  ("WHstonequarter", "structure")):
    r = by_base.get(base)
    ok(r is not None and r["cls"] == cls, f"{base} is {cls} ({r and r['cls']})")

print("\nall passed" if not failed else f"\n{failed} failed")
sys.exit(1 if failed else 0)
