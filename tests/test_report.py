"""Patch effort report checks against the live load order, pinned to the Winterhold pairs looked at on
2026-12-08. Re-check a finding before changing a test.

    python tests/test_report.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv import env  # noqa: E402
from wv.report import Report  # noqa: E402
from wv.scene import World  # noqa: E402

ER, CLEFJ, SMITHY = "WinterholdDestruction.esm", "ClefJ's Winterhold.esp", "WinterholdSmithyRuins.esp"
failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


w = World(env.check_cache_dir(), log=lambda *a: None)

r = Report(w, ER, CLEFJ).build()
ok(r["a"]["name"] == CLEFJ and r["b"]["name"] == ER, "A is the plugin that loads first")
ok(len(r["areas"]) == 1 and r["areas"][0]["world_edid"] == "Tamriel", "they meet in one Tamriel area")
cell = next((s for s in r["shared"] if s["k"] == "Skyrim.esm:008EC2"), None)
ok(cell is not None and cell["status"] == "conflict" and "XLCN" in cell["lost_a"], "ClefJ's loses its XLCN on the shared cell")
hubs = {h["id"]: h for h in r["clip_hubs"]}
ok("1001A16D" in hubs and hubs["1001A16D"]["partners"] > 50, "WHstonequarter is a big object overlapping many")
ok("140033B3" in hubs or any(c["b"]["id"] == "140033B3" for c in r["clips"]), "road 140033B3 shows up in the clips")
ok(r["summary"]["size"] == "large", f"ER + ClefJ's is large (score {r['summary']['score']})")
ok(not r["patches"], "no patch for ER + ClefJ's is active")

r = Report(w, SMITHY, CLEFJ).build()
ok(r["summary"]["size"] == "small", f"Smithy Ruins + ClefJ's is small (score {r['summary']['score']})")
ok(any(t["name"] == "Winterhold Smithy Ruins - ClefJ's Winterhold - Patch.esp" for t in r["touching"]),
   "the Smithy Ruins - ClefJ's patch is listed as editing their refs where they meet")
ok(all(s["type"] != "WRLD" or not s["later"] for s in r["shared"]), "worldspace headers do not make patches")

try:
    Report(w, ER, ER)
    ok(False, "same plugin twice is refused")
except ValueError:
    ok(True, "same plugin twice is refused")

print(f"\n{'all passed' if not failed else f'{failed} FAILED'}")
sys.exit(1 if failed else 0)
