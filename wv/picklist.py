"""The disable list: refs collected for a patch to disable, kept apart from the selection.

A selection is easy to lose (one plain click clears it); this list only changes on purpose. One JSON file
per MO2 profile in the app's data folder, picklist_<profile>.json, written on every change, so it survives a
reload, a scene change, a page refresh and a crash. Each change keeps the list before it on an undo
stack (in the same file).

An item is keyed by the ref's "Plugin.esp:FORMID" label, which doesn't depend on the load order. The
page sends what it shows for the item (load-order ID, base, winning plugin, place) so the list can show
refs that aren't in the current scene.
"""
import json
import os
import time

UNDO_MAX = 30
FIELDS = ("k", "id", "b", "bt", "w", "pos", "grid", "space", "st")


class PickList:
    def __init__(self, data_dir, profile, old_dir=None):
        self.profile = profile
        self.path = os.path.join(data_dir, f"picklist_{profile}.json")
        if old_dir:
            from .userfiles import moved_from
            moved_from(old_dir, self.path)

    def _load(self):
        """Read from the file each time, so two viewers on the same profile don't undo each other."""
        try:
            with open(self.path, encoding="utf-8") as f:
                d = json.load(f)
            return d.get("items", []), d.get("undo", [])
        except (OSError, ValueError, AttributeError):
            return [], []

    def _save(self, items, undo):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(dict(items=items, undo=undo[-UNDO_MAX:]), f, ensure_ascii=False, indent=1)
        os.replace(tmp, self.path)

    def state(self, note=None):
        items, undo = self._load()
        out = dict(items=items, undo=len(undo), profile=self.profile)
        if note:
            out["note"] = note
        return out

    def change(self, req):
        """req: {add: [item]} | {remove: [key]} | {clear: true} | {undo: true}."""
        items, undo = self._load()
        if req.get("undo"):
            if not undo:
                return self.state("nothing to undo")
            items = undo.pop()
            self._save(items, undo)
            return self.state(f"undone: {len(items)} in the list")
        before = [dict(i) for i in items]
        if "add" in req:
            have = {i["k"] for i in items}
            added = dup = 0
            now = time.strftime("%Y-%m-%d %H:%M")
            for it in req["add"]:
                k = it.get("k") if isinstance(it, dict) else None
                if not k or ":" not in k:
                    raise ValueError("an item needs k: 'Plugin.esp:FORMID'")
                if k in have:
                    dup += 1
                    continue
                item = {f: it[f] for f in FIELDS if f in it}
                item["at"] = now
                items.append(item)
                have.add(k)
                added += 1
            note = f"added {added}" + (f", {dup} already in the list" if dup else "")
            if not added:
                return self.state(note)
        elif "remove" in req:
            gone = set(req["remove"])
            items = [i for i in items if i["k"] not in gone]
            note = f"removed {len(before) - len(items)}"
            if len(items) == len(before):
                return self.state(note)
        elif req.get("clear"):
            if not items:
                return self.state("the list is empty")
            items = []
            note = f"cleared {len(before)} (Undo brings them back)"
        else:
            raise ValueError("expected add, remove, clear or undo")
        undo.append(before)
        self._save(items, undo)
        return self.state(note)
