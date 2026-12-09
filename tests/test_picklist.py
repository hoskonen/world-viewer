"""The disable list store: add, skip duplicates, remove, clear, undo, kept on disk per profile.
Needs no game data.

    python tests/test_picklist.py
"""
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from wv.picklist import UNDO_MAX, PickList  # noqa: E402

failed = 0


def ok(cond, msg):
    global failed
    print(("PASS " if cond else "FAIL ") + msg)
    failed += not cond


def item(n, **kw):
    return dict(k=f"ClefJ's Winterhold.esp:{n:06X}", id=f"10{n:06X}", b=f"Base{n}", w="ClefJ's Winterhold.esp", **kw)


with tempfile.TemporaryDirectory() as d:
    pl = PickList(d, "CK")
    ok(pl.state()["items"] == [] and pl.state()["undo"] == 0, "a new list is empty, with nothing to undo")

    r = pl.change(dict(add=[item(i) for i in range(5)]))
    ok(len(r["items"]) == 5 and r["note"] == "added 5", "adding 5 selected keeps 5")
    ok(os.path.exists(os.path.join(d, "picklist_CK.json")), "the list is written to picklist_<profile>.json")

    r = pl.change(dict(add=[item(3), item(4), item(5)]))
    ok(len(r["items"]) == 6 and "2 already in the list" in r["note"], "duplicates are skipped and counted")
    r = pl.change(dict(add=[item(1)]))
    ok(len(r["items"]) == 6 and r["undo"] == 2, "adding only duplicates changes nothing, and leaves no undo step")

    ok(PickList(d, "CK").state()["items"] == r["items"], "a new store on the same file (a restart) sees the same list")
    ok(PickList(d, "Ancestries").state()["items"] == [], "each profile has its own list")

    r = pl.change(dict(remove=[item(0)["k"]]))
    ok(len(r["items"]) == 5 and item(0)["k"] not in {i["k"] for i in r["items"]}, "remove takes one out")
    r = pl.change(dict(clear=True))
    ok(r["items"] == [], "clear empties it")
    r = pl.change(dict(undo=True))
    ok(len(r["items"]) == 5, "undo after clear brings the 5 back")
    r = pl.change(dict(undo=True))
    ok(len(r["items"]) == 6, "undo again brings back the removed one")
    ok(all("at" in i and i["b"].startswith("Base") for i in r["items"]), "items keep what the page sent, and when they were added")

    r = pl.change(dict(add=[dict(item(90), extra="x")]))
    ok("extra" not in r["items"][-1], "unknown fields are not stored")
    for bad in (dict(add=[dict(id="1")]), dict(nothing=True)):
        try:
            pl.change(bad)
            ok(False, f"refused: {bad}")
        except ValueError:
            ok(True, f"refused: {bad}")

    for i in range(UNDO_MAX + 10):
        pl.change(dict(add=[item(1000 + i)]))
    ok(pl.state()["undo"] == UNDO_MAX, f"the undo stack keeps the last {UNDO_MAX} steps")

    with open(os.path.join(d, "picklist_Broken.json"), "w") as f:
        f.write("{not json")
    ok(PickList(d, "Broken").state()["items"] == [], "a damaged file reads as empty instead of failing")

print("\nall passed" if not failed else f"\n{failed} FAILED")
sys.exit(1 if failed else 0)
