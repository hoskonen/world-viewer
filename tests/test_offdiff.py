"""Turning plugins off and showing what one plugin does, against the live load order (Winterhold market,
2026-12-08). Re-check a finding before changing a test.

    python tests/test_offdiff.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv import env  # noqa: E402
from wv.scene import World  # noqa: E402

ER, CLEFJ = "WinterholdDestruction.esm", "ClefJ's Winterhold.esp"
AREA = dict(at="110500,102500", radius=4000)
failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


w = World(env.check_cache_dir(), log=lambda *a: None)
full = w.scene(**AREA)
ids = {r["id"]: r for r in full["refs"]}

s = w.scene(off=[ER], **AREA)
pl = s["plugins"]
ok(not any(pl[r["p"]]["display"] == ER for r in s["refs"]), "with Expanded Ruins off, none of its refs remain")
ok(len(s["refs"]) == len(full["refs"]) - sum(full["plugins"][r["p"]]["display"] == ER for r in full["refs"]),
   "and nothing else changes in the count")
ok(s["off"] == [ER], "the scene says what is off")

s = w.scene(off=[CLEFJ], **AREA)
tree = next((r for r in s["refs"] if r["id"] == "0001B8B9"), None)
ok(ids["0001B8B9"]["st"] == "disabled" and tree is not None and tree["st"] == "enabled",
   "vanilla tree 0001B8B9: disabled by ClefJ's, enabled with ClefJ's off")
ok(len(s["off_dependents"]) > 0, f"plugins needing ClefJ's as master are listed ({len(s['off_dependents'])})")

s = w.scene(diff=CLEFJ, **AREA)
c = s["diff"]["counts"]
ok(c["added"] == sum(full["plugins"][r["p"]]["display"] == CLEFJ for r in full["refs"]), f"ClefJ's adds {c['added']}")
ok(c["moved"] > 100 and c["disabled"] > 50, f"ClefJ's moves {c['moved']} and disables {c['disabled']} refs here")
ok(next(r for r in s["refs"] if r["id"] == "0001B8B9").get("d") == "disabled", "the tree is marked as disabled by ClefJ's")
ok(all("from" in r for r in s["refs"] if r.get("d") == "moved"), "moved refs carry their old box")

s = w.scene(diff=ER, **AREA)
ok(s["diff"]["counts"]["added"] == 75 and s["diff"]["counts"]["moved"] == 0, "Expanded Ruins here only adds (75 refs)")

try:
    w.scene(off=["Skyrim.esm"], **AREA)
    ok(False, "Skyrim.esm can't be turned off")
except ValueError:
    ok(True, "Skyrim.esm can't be turned off")

print(f"\n{'all passed' if not failed else f'{failed} FAILED'}")
sys.exit(1 if failed else 0)
