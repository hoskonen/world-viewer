"""Stage 1 checks against the live load order, pinned to the Winterhold findings checked by hand on 2026-12-08
(TASK.md, "Done means"). Re-check a finding in game or the CK before changing a test.

    python tests/test_stage1.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv import env  # noqa: E402
from wv.scene import World  # noqa: E402

ER = "WinterholdDestruction.esm"
CLEFJ = "ClefJ's Winterhold.esp"
failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


cache = env.check_cache_dir()
ok(os.path.abspath(cache).lower() == r"f:\claudetemp\world-viewer", f"cache folder is F:\\ClaudeTemp\\world-viewer ({cache})")

w = World(cache, log=lambda *a: None)
s = w.scene(at="110500,102500", radius=4000)
pl = s["plugins"]
refs = {r["id"]: r for r in s["refs"]}
keys = {r["k"]: r for r in s["refs"]}
placed_by = {pl[r["p"]]["display"] for r in s["refs"]}

for name in (ER, CLEFJ, "WinterholdSmithyRuins.esp", "OCW_Obscure's_CollegeofWinterhold.esp"):
    ok(name in placed_by, f"market area has refs placed by {name}")

# Plugin:ID labels, not game FormIDs: the load index changes whenever the load order does
for obj, base in (("01D77F", "MrkMarketStall01"), ("01D785", "MrkMarketStall01"), ("01D788", "MrkMarketStall01"),
                  ("008BEB", "CaveIDirtMound01snow"), ("01D77D", "CaveIDirtMound01snow"),
                  ("008BF9", "NorDwelling03ExtCourtCap01Snow")):
    k = f"{ER}:{obj}"
    r = keys.get(k)
    ok(r is not None and pl[r["p"]]["display"] == ER and r["b"] == base, f"{k} is {base}, placed by {ER}")

CAP = f"{ER}:008BF9"
d = w.details(CAP)
ok(d["chain"][0]["plugin"] == ER and d["base"]["edid"] == "NorDwelling03ExtCourtCap01Snow", f"{CAP} details: plugin and base")
ok(abs(d["rot"][0] - 7.61) < 0.05 and abs(d["rot"][1] - 355.44) < 0.05, f"{CAP} tilt {d['rot'][:2]}")


def clips_clefj(k, min_depth=16):
    r = keys[k]
    return [(k, dep) for k, dep in r.get("clip", [])
            if pl[keys[k]["lr"]]["display"] == CLEFJ and not keys[k].get("nat") and dep >= min_depth]


# The ER + ClefJ's patch (on since 2026-12-09) disables these roads; without it they clip ClefJ's graveyard
PATCH = "Winterhold - Expanded Ruins - No Dungeon - ClefJ Winterhold - Patch.esp"
patch_on = PATCH.lower() in w.ix.plugins
for k in (f"{ER}:0033B3", f"{ER}:0028BD"):
    if patch_on:
        ok(keys[k]["st"] != "enabled" and not clips_clefj(k), f"road {k} is disabled by the patch, so it clips nothing")
    else:
        c = clips_clefj(k)
        ok(len(c) > 0, f"road {k} clips ClefJ's objects ({len(c)}, deepest {max((d for _, d in c), default=0)})")

road = keys[f"{ER}:0033B3"]
ok(road["h"][2] * 2 < 100, f"road box is flat ({road['h'][2] * 2:.0f} high): Update.esm's placeholder cube OBND is not used")

states = {r["st"] for r in s["refs"]}
ok({"enabled", "disabled"} <= states, f"start states found: {sorted(states)}")
ok(all(r.get("cause") for r in s["refs"] if r["st"] == "parent"), "every ref disabled through a parent names the cause")
ok(not any(r.get("clip") for r in s["refs"] if pl[r["p"]]["generated"]), "refs placed by generated plugins are not clip-checked")

ok(len(s["cells"]) >= 9 and all(len(c["heights"]) == 33 * 33 for c in s["cells"]), f"terrain: {len(s['cells'])} cells of 33x33")
hf_ok = all(-20000 < h < 20000 for c in s["cells"] for h in c["heights"])
ok(hf_ok, "terrain heights are plausible")

print(f"\n{'all passed' if not failed else f'{failed} FAILED'}")
sys.exit(1 if failed else 0)
