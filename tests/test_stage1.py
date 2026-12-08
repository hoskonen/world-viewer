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

for rid, base in (("1401D77F", "MrkMarketStall01"), ("1401D785", "MrkMarketStall01"), ("1401D788", "MrkMarketStall01"),
                  ("14008BEB", "CaveIDirtMound01snow"), ("1401D77D", "CaveIDirtMound01snow"),
                  ("14008BF9", "NorDwelling03ExtCourtCap01Snow")):
    r = refs.get(rid)
    ok(r is not None and pl[r["p"]]["display"] == ER and r["b"] == base, f"{rid} is {base}, placed by {ER}")

d = w.details("14008BF9")
ok(d["chain"][0]["plugin"] == ER and d["base"]["edid"] == "NorDwelling03ExtCourtCap01Snow", "14008BF9 details: plugin and base")
ok(abs(d["rot"][0] - 7.61) < 0.05 and abs(d["rot"][1] - 355.44) < 0.05, f"14008BF9 tilt {d['rot'][:2]}")


def clips_clefj(rid, min_depth=16):
    r = refs[rid]
    return [(k, dep) for k, dep in r.get("clip", [])
            if pl[keys[k]["lr"]]["display"] == CLEFJ and not keys[k].get("nat") and dep >= min_depth]


for rid in ("140033B3", "140028BD"):
    c = clips_clefj(rid)
    ok(len(c) > 0, f"road {rid} clips ClefJ's objects ({len(c)}, deepest {max((d for _, d in c), default=0)})")

road = refs["140033B3"]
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
