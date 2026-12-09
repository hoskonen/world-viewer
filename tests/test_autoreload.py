"""Reloading after a save, without touching any game file: the remembered stamps are made old instead.

    python tests/test_autoreload.py
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv import env  # noqa: E402
from wv.scene import World  # noqa: E402

failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


w = World(env.check_cache_dir(), log=lambda *a: None)
c = w.changes()
ok(not c["plugins"] and not c["profile"], "nothing changed right after reading")

name = "ClefJ's Winterhold.esp"
w._stamps[name] = (0, 0.0)          # as if the file had been saved since
c = w.changes()
ok(c["plugins"] == [name] and not c["profile"] and not c["settling"], f"a saved plugin is reported: {c['plugins']}")

meshes = w.meshes
_ = meshes.assets
t0 = time.time()
w.reload(auto=True)
took = time.time() - t0
ok(w._meshes is meshes and meshes.ix is w.ix, "after a plugin save the mods' file list is kept")
ok(not w.changes()["plugins"], f"and the change is taken in ({took:.1f}s)")

w._stamps["profile:modlist.txt"] = (0, 0.0)   # as if MO2 had changed the mod list
ok(w.changes()["profile"], "a changed MO2 profile is reported")
w.reload(auto=True)
ok(w._meshes is None, "after a profile change the mods' files are listed again")

# following MO2: pretend MO2 switched to the CK profile (MO2's own file is never written)
start = w.ix.profile
other = next(n for n in ("CK", "Default", "Ancestries") if n != start)
w.follow = True
w._mo2_profile = lambda: other
ok(w.changes(settle=0)["switch"] == other, f"MO2 switching to {other} is reported")
w.reload(auto=True)
ok(w.ix.profile == other and not w.changes(settle=0)["switch"], f"and the load order is now {other}'s")
w.follow = False
w._mo2_profile = lambda: start
ok(not w.changes(settle=0)["switch"], "a fixed profile doesn't follow MO2")
w.set_profile(follow=True)
ok(w.ix.profile == start and w.follow, f"following again goes back to MO2's ({start})")

print("\nall passed" if not failed else f"\n{failed} FAILED")
sys.exit(1 if failed else 0)
