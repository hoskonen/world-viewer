"""Navmesh overlay checks against the live load order, pinned to the Winterhold findings of 2026-12-09:
ClefJ's Winterhold sinks three vanilla navmeshes in cell 27,24 far below the world, and a vanilla
navmesh in 26,26 lies on WinterholdDestruction's by one triangle. Plus the NVNM parser on a made-up record.

    python tests/test_navmesh.py
"""
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv import env, navmesh  # noqa: E402
from wv.scene import World  # noqa: E402

CLEFJ = "ClefJ's Winterhold.esp"
failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


# a made-up NVNM: one triangle
body = struct.pack("<IIIhh", 12, 0xA5E9A03C, 0x3C, 24, 27) + struct.pack("<I", 3) + \
    struct.pack("<9f", 0, 0, 0, 100, 0, 0, 0, 100, 0) + struct.pack("<I", 1) + struct.pack("<6hHH", 0, 1, 2, -1, -1, -1, 0, 0)
p = navmesh.parse(body)
ok(p is not None and len(p[0]) == 9 and p[1] == [(0, 1, 2, 0)], "a one-triangle NVNM parses")

w = World(env.check_cache_dir(), log=lambda *a: None)
s = w.scene(at="110500,102500", radius=4000)
pl = s["plugins"]
navs = {n["id"]: n for n in s["navmeshes"]}
ok(len(navs) > 50, f"the Winterhold market has navmeshes ({len(navs)})")
for nid in ("000DB005", "000DB003", "000DB001"):
    n = navs.get(nid)
    ok(n is not None and len(n["buried"]) == len(n["t"]) // 3, f"{nid} is sunk entirely")
    ok(n is not None and pl[n["w"]]["display"] == CLEFJ and pl[n["p"]]["display"] == "Skyrim.esm",
       f"{nid} is vanilla, won by {CLEFJ}")
    ok(n is not None and max(n["v"][2::3]) < -10000, f"{nid} is far below the world")
n = navs.get("0010C05C")
ok(n is not None and any(k.startswith("WinterholdDestruction.esm:") for k in n["overlap"]),
   "0010C05C lies on WinterholdDestruction's navmesh")
ok(sum(len(n["buried"]) for n in navs.values() if len(n["buried"]) < len(n["t"]) // 3) < 50,
   "only a few triangles are partly buried (no false alarms from the height lookup)")

print("\nall passed" if not failed else f"\n{failed} failed")
sys.exit(1 if failed else 0)
