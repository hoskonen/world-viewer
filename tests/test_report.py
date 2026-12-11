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

# The ER + ClefJ's patch: off in the profile on 2026-12-08, on since 2026-12-09. It disables the road below.
PATCH = "Winterhold - Expanded Ruins - No Dungeon - ClefJ Winterhold - Patch.esp"
patch_on = PATCH.lower() in w.ix.plugins
ROAD = "WinterholdDestruction.esm:0033B3"

r = Report(w, ER, CLEFJ).build()
ok(r["a"]["name"] == CLEFJ and r["b"]["name"] == ER, "A is the plugin that loads first")
ok(len(r["areas"]) == 1 and r["areas"][0]["world_edid"] == "Tamriel", "they meet in one Tamriel area")
cell = next((s for s in r["shared"] if s["k"] == "Skyrim.esm:008EC2"), None)
# ClefJ's XLCN is lost to ER; since 2026-12-11 the ER + ClefJ's patch wins the cell, so it counts as patched
want = ("conflict", "patched") if patch_on else ("conflict",)
ok(cell is not None and cell["status"] in want and "XLCN" in cell["lost_a"],
   f"ClefJ's loses its XLCN on the shared cell ({cell and cell['status']})")
hubs = {h["k"]: h for h in r["clip_hubs"]}
quarter = "ClefJ's Winterhold.esp:01A16D"
if not patch_on:
    # it overlapped 50+ of ER's objects on 2026-12-08
    ok(quarter in hubs and hubs[quarter]["partners"] >= r["summary"]["hub_min"],
       f"WHstonequarter is a big object overlapping many ({hubs.get(quarter, {}).get('partners')})")
else:
    # the patch has since disabled what it overlapped (2026-12-11); other big objects still group
    ok(hubs and all(h["partners"] >= r["summary"]["hub_min"] for h in hubs.values()),
       f"big objects overlapping many are grouped ({len(hubs)})")
road_clips = ROAD in hubs or any(c["b"]["k"] == ROAD for c in r["clips"])
if patch_on:
    ok(any(p["name"] == PATCH for p in r["patches"]), "the ER + ClefJ's patch is listed as an existing patch")
    ok(not road_clips, f"road {ROAD}, disabled by the patch, is no longer a clip")
else:
    ok(road_clips, f"road {ROAD} shows up in the clips")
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
