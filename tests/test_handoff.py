"""The hand-off to xEdit: which refs go into which file, what is left out and why, the file format.
Against the live load order (the profile selected in MO2), at Winterhold.

    python tests/test_handoff.py
"""
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv import env, handoff  # noqa: E402
from wv.scene import World  # noqa: E402

failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


w = World(env.check_cache_dir(), log=lambda *a: None)
s = w.scene(at="110500,102500", radius=3000)
refs = s["refs"]
plain = [r for r in refs if r["kind"] == "object" and r["st"] == "enabled" and not r.get("nat")
         and not w.pwinner(w.parse(r["k"]))["parent_owner"]]
by_w = {}
for r in plain:
    by_w.setdefault(r["w"], []).append(r)
two = sorted(by_w, key=lambda i: -len(by_w[i]))[:2]
picked = by_w[two[0]][:3] + by_w[two[1]][:2]
# a child enabled through its parent: its own flag would do nothing
child = next(r for r in refs if r["st"] == "enabled" and w.pwinner(w.parse(r["k"]))["parent_owner"])
off = next(r for r in refs if r["st"] == "disabled")
items = [dict(k=r["k"], b=r["b"], grid=[int(r["pos"][0] // 4096), int(r["pos"][1] // 4096)], space="Tamriel")
         for r in picked + [child, off]] + [dict(k="NoSuchPlugin.esp:000801", b="gone")]

last = max(w.ix.plugins.values(), key=lambda p: p.pos)
p = handoff.plan(w, items, last.display)
ok(p["exists"] and p["refs"] == 5, f"5 plain refs go to the files, patch = the last plugin ({last.display})")
ok(len(p["files"]) == 2 and sorted(len(g["refs"]) for g in p["files"]) == [2, 3],
   "one file per winning plugin (3 + 2)")
ok([r["k"] for r in p["parent"]] == [child["k"]] and p["parent"][0]["parent"].get("k"),
   f"a ref with an enable parent is left out, with its parent ({child['k']})")
ok([r["k"] for r in p["off"]] == [off["k"]], "a ref already disabled at start is left out")
ok(len(p["missing"]) == 1 and "not found" in p["missing"][0]["why"], "a ref from a plugin that isn't active is reported")
ok(not p["loses"], "nothing loses when the patch is last")

first_mod = min((pl for pl in w.ix.plugins.values() if pl.pos > 0), key=lambda pl: pl.pos)
early = handoff.plan(w, items, first_mod.display)
ok(early["refs"] + len(early["loses"]) == 5 and early["loses"],
   f"a patch early in the load order ({first_mod.display}) would lose to later winners: {len(early['loses'])} left out")
new = handoff.plan(w, items, "Not A Real Patch.esp")
ok(not new["exists"] and all(g["new_masters"] and g["new_masters"][0] == g["plugin"] for g in new["files"]),
   "a new patch: each file's plugin (and its masters) would become new masters")
try:
    handoff.plan(w, items, "no extension")
    ok(False, "a patch name without .esp is refused")
except ValueError:
    ok(True, "a patch name without .esp is refused")

with tempfile.TemporaryDirectory() as d:
    out = handoff.write(d, p)
    ok(len(out["paths"]) == 2 and all(os.path.isfile(f) for f in out["paths"]), f"two files written in {os.path.basename(out['folder'])}")
    got = {}
    for f in out["paths"]:
        patch, ids = handoff.read(f)
        ok(patch == last.display, f"{os.path.basename(f)} names the patch on its first line")
        got.update({i: f for i in ids})
    ok(sorted(got) == sorted(r["k"] for r in picked), "the IDs read back are the picked refs, each once")
    ok(all(w.parse(i) for i in got), "every ID parses back to its record (Plugin.esp:ID)")
    with open(out["paths"][0], encoding="utf-8") as f:
        text = f.read()
    ok("Tamriel" in text and " ; " in text, "lines keep the base and place as a comment after ' ; '")
    handoff.write(d, dict(p, files=p["files"][:1]))
    ok(len([f for f in os.listdir(out["folder"]) if f.endswith(".txt")]) == 1, "writing again removes the old files of that patch")

print("\nall passed" if not failed else f"\n{failed} FAILED")
sys.exit(1 if failed else 0)
