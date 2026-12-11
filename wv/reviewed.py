"""Clips you have looked at and accepted ("fine"), kept between sessions.

One JSON file per MO2 profile in the app's data folder: reviewed_<profile>.json. A mark is keyed by the two
refs' "Plugin.esp:FORMID" labels (sorted, joined by "|"), which don't depend on the load order. Each mark
keeps both refs' base and position at the time; the page ignores a mark once either ref has moved or
changed base, so a real change shows the clip again.
"""
import json
import os
import time


class Reviewed:
    def __init__(self, data_dir, profile, old_dir=None):
        self.profile = profile
        self.path = os.path.join(data_dir, f"reviewed_{profile}.json")
        if old_dir:
            from .userfiles import moved_from
            moved_from(old_dir, self.path)

    @property
    def marks(self):
        """Read from the file each time, so two viewers on the same profile don't undo each other."""
        try:
            with open(self.path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def _save(self, marks):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(marks, f, ensure_ascii=False, indent=1, sort_keys=True)
        os.replace(tmp, self.path)

    def change(self, req):
        """req: {pair, mark} to set a mark, {pair, remove: true} to take it away."""
        pair = req["pair"]
        if "|" not in pair:
            raise ValueError("pair must be 'Plugin.esp:ID|Plugin.esp:ID'")
        marks = self.marks
        if req.get("remove"):
            marks.pop(pair, None)
        else:
            mark = dict(req["mark"])
            mark["at"] = time.strftime("%Y-%m-%d %H:%M")
            marks[pair] = mark
        self._save(marks)
        return marks
