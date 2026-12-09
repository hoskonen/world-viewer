"""Floating and sunk objects, and blaming the plugin whose terrain did it (wv/ground.py).

First on made-up terrain with known answers, then against the live load order, pinned to the Winterhold
findings of 2026-12-09: ClefJ's Winterhold lowers the ground under a vanilla pine (it hangs about 40) and
raises it over two destroyed vanilla farmhouses (sunk about 35).

    python tests/test_ground.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv import env, ground  # noqa: E402
from wv.scene import World  # noqa: E402
from wv.terrain import GRID, GroundAsOf  # noqa: E402

failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


# ---- made-up terrain: cell 0,0 flat at 0 (plugin A), then lowered to -50 by C; B in between leaves it --------
class P:
    def __init__(self, name, pos):
        self.name, self.pos = name, pos


class FakeTerrain:
    def __init__(self, heights):
        self.h = heights

    def heights(self, plugin, off):
        return self.h[plugin.name]


A, B, C = P("A.esp", 1), P("B.esp", 5), P("C.esp", 9)
flat = [0.0] * (GRID * GRID)
low = [-50.0] * (GRID * GRID)
g = GroundAsOf(FakeTerrain({"A.esp": flat, "B.esp": flat, "C.esp": low}), {(0, 0): [(A, 0), (B, 0), (C, 0)]})

post = [(1000, 1000, z) for z in range(0, 201, 20)]           # a post standing on A's ground
m = ground.measure(post, g, seen_pos=B.pos)
ok(m["lift"] == 50 and m["sink"] == 0, f"a post on the old ground hangs 50 after C lowers it ({m['lift']})")
ok([p.name for p, _ in m["by"]] == ["C.esp"] and round(m["by"][0][1]) == -50, "C gets the blame, not B")
ok(round(m["clear"]) == 50, "its clearance over the winning ground is 50")

sunk_in = [(1000, 1000, z) for z in range(-200, 201, 20)]      # a pillar sunk deep into A's ground
m = ground.measure(sunk_in, g, seen_pos=B.pos)
ok(m["lift"] == 0, "a pillar sunk 200 into the old ground doesn't hang after a 50 drop")

g2 = GroundAsOf(FakeTerrain({"A.esp": low, "C.esp": flat}), {(0, 0): [(A, 0), (C, 0)]})
floor = [(1000 + x, 1000, -50) for x in range(0, 200, 20)] + [(1000, 1000, 100)]
m = ground.measure(floor, g2, seen_pos=A.pos)
ok(m["sink"] == 50 and m["lift"] == 0, f"a floor on the old ground is sunk 50 after C raises it ({m['sink']})")
ok([p.name for p, _ in m["by"]] == ["C.esp"], "C gets the blame for raising it")
m = ground.measure(floor, g2, seen_pos=C.pos)
ok(m["sink"] == 0 and m["lift"] == 0, "placed by C itself: nothing to blame")

# ---- live load order: Winterhold market ----------------------------------------------------------------
w = World(env.check_cache_dir(), log=lambda *a: None)
s = w.scene(at="110500,102500", radius=4000)
pl = s["plugins"]
refs = {r["id"]: r for r in s["refs"]}
CLEFJ = "ClefJ's Winterhold.esp"


def by(r):
    return [pl[i]["display"] for i, _ in r["ground"]["by"]] if r and r.get("ground") else []


r = refs.get("000DAEEF")
ok(r and r.get("ground") and 30 <= r["ground"]["lift"] <= 55 and by(r) == [CLEFJ],
   f"TreePineForestSnow03 000DAEEF hangs ~40, lowered by {CLEFJ} ({r and r.get('ground')})")
for rid in ("000DAEC5", "000DAEC0"):
    r = refs.get(rid)
    ok(r and r.get("ground") and 25 <= r["ground"]["sink"] <= 50 and by(r) == [CLEFJ],
       f"destroyed farmhouse {rid} sunk ~35, raised by {CLEFJ} ({r and r.get('ground')})")
n = sum(1 for r in s["refs"] if r.get("ground"))
ok(n < 40, f"only a few objects reported in the market ({n}), not every one in a cell ClefJ's re-saves")

print("\nall passed" if not failed else f"\n{failed} failed")
sys.exit(1 if failed else 0)
