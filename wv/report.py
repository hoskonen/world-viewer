"""Patch effort report: how much work it is to make two plugins fit, before opening the CK.

For plugins A and B it collects:
  shared      records both really edit (not just carry), with what each changes, who wins, which of the
              loser's changes are lost, and whether a later plugin (a patch) already wins over both
  disables    refs one plugin edits that the other disables, parks or deletes
  clips       box clip candidates between their refs, in the areas where both place or edit refs
  terrain     exterior cells whose LAND both edit, and what each changes
  navmesh     exterior cells where both have navmeshes (new or edited)
  patches     active plugins with both as masters
and adds the open items up into a rough size: small, medium or large.
"""
import collections
import math
import time

from .env import PARKED_Z, esp_cli, espfile, placed
from .terrain import CELL_SIZE
from . import severity

MOVE_EPS = 0.5
# subrecords of placed refs, in words
REF_FIELDS = {"DATA": "position/rotation", "XSCL": "scale", "NAME": "base object", "XESP": "enable parent",
              "XLKR": "linked refs", "XEZN": "encounter zone", "XOWN": "owner", "XLOC": "lock", "XTEL": "door teleport",
              "XNDP": "navmesh door", "XPRM": "primitive", "XLIG": "light data", "XRDS": "radius", "XLCN": "location",
              "XLRT": "location ref type", "XAPR": "activate parents", "XATR": "attach ref", "XMRK": "map marker",
              "FNAM": "marker flags", "FULL": "name", "TNAM": "marker type", "XRGD": "ragdoll", "XLRL": "location ref",
              "XCNT": "count", "XHTW": "head-tracking weight"}
SIZES = ((10, "small"), (40, "medium"), (10 ** 9, "large"))
HUB_MIN = 6   # a ref clipping this many of the other plugin's objects is grouped as one item
PLACED_TYPES = {t.decode() for t in placed.PLACED}


def _field_name(t, sig):
    return REF_FIELDS.get(sig, sig) if t in PLACED_TYPES else sig


def _changes(ix, prev, prev_subs, v, subs):
    c, a, r, f = esp_cli.compare(ix, prev, prev_subs, v, subs)
    out = list(dict.fromkeys(c + a + r))
    if f:
        out.append("(flags)")
    return out


def _lost(ix, mine, mine_subs, win, win_subs, fields):
    """Of `fields` changed in mine, those whose value the winning copy does not carry."""
    gm, gw = esp_cli._grouped(mine_subs), esp_cli._grouped(win_subs)
    out = []
    for s in fields:
        if s == "(flags)":
            if (mine["flags"] & 0x820) != (win["flags"] & 0x820):
                out.append(s)
            continue
        a, b = gm.get(s, []), gw.get(s, [])
        if len(a) != len(b) or not all(esp_cli._same(ix, s, x, mine["plugin"], y, win["plugin"]) for x, y in zip(a, b)):
            out.append(s)
    return out


class Report:
    def __init__(self, world, a, b, clip_depth=16):
        self.w, self.ix = world, world.ix
        self.a, self.b = self.ix.plugin(a), self.ix.plugin(b)
        if self.a.name == self.b.name:
            raise ValueError("pick two different plugins")
        if self.a.pos > self.b.pos:
            self.a, self.b = self.b, self.a   # A loads first
        self.clip_depth = clip_depth

    def build(self):
        t0 = time.time()
        out = dict(a=self._pinfo(self.a), b=self._pinfo(self.b))
        out["shared"] = self._shared()
        out["patches"] = self._patches(out["shared"])
        out["areas"], out["clips"], out["floating"], out["ground"] = self._areas()
        out["touching"] = self._touching()
        out["terrain"] = self._terrain()
        out["navmesh"] = self._navmesh()
        out["summary"] = self._summary(out)
        out["seconds"] = round(time.time() - t0, 1)
        return out

    # ---- pieces ------------------------------------------------------------------------
    def _pinfo(self, p):
        return dict(name=p.display, loid=p.loid, pos=p.pos, mod=p.mod, masters=p.masters)

    def _patches(self, shared):
        """Plugins that patch the pair: masters both, or masters one of them and edits a record both edit
        after both (a patch for a ref the two share, like Smithy Ruins - ClefJ's Winterhold - Patch)."""
        a, b = self.a.name, self.b.name
        wins = collections.Counter(p for s in shared for p in s["later"])
        out = []
        for p in sorted(self.ix.plugins.values(), key=lambda p: p.pos):
            ms = {m.lower() for m in p.masters}
            both = a in ms and b in ms
            if p.name in self.w.gen:
                continue
            if both or (wins.get(p.display) and (a in ms or b in ms)):
                out.append(dict(name=p.display, loid=p.loid, mod=p.mod, masters_both=both, wins=wins.get(p.display, 0)))
        return out

    def _shared(self):
        ix = self.ix
        a, b = self.a, self.b
        gen = self.w.gen
        keys = ix.db.execute(
            "SELECT owner, obj FROM records WHERE plugin IN (?, ?) GROUP BY owner, obj "
            "HAVING COUNT(DISTINCT plugin) = 2", (a.name, b.name)).fetchall()
        rows = []
        for key in map(tuple, keys):
            vers = ix.versions(key)
            subs = [espfile.subrecords(ix.body(v)) for v in vers]
            idx = {v["plugin"].name: i for i, v in enumerate(vers)}
            ia, ib = idx.get(a.name), idx.get(b.name)
            if ia is None or ib is None:
                continue
            ch = {}
            for name, i in ((a.name, ia), (b.name, ib)):
                ch[name] = ["(new)"] if i == 0 else _changes(ix, vers[i - 1], subs[i - 1], vers[i], subs[i])
            if not ch[a.name] or not ch[b.name]:
                continue   # one of them only carries the record (CELL/WRLD parents of their refs, ITMs)
            t = vers[-1]["type"]
            # the copy that decides: the last one, unless that is generated output (Synthesis, DynDOLOD, ...)
            real = [i for i, v in enumerate(vers) if v["plugin"].name not in gen]
            iw = real[-1] if real else len(vers) - 1
            win = vers[iw]["plugin"]
            lost_a = [] if ch[a.name] == ["(new)"] else _lost(ix, vers[ia], subs[ia], vers[iw], subs[iw], ch[a.name])
            lost_b = [] if ch[b.name] == ["(new)"] else _lost(ix, vers[ib], subs[ib], vers[iw], subs[iw], ch[b.name])
            both = [s for s in ch[a.name] if s in ch[b.name]]
            patched_by = win.display if win.name not in (a.name, b.name) and win.pos > b.pos else None
            # real plugins after both that change a field A or B changes: patches, or plugins to check.
            # Worldspace headers are left out: dozens of plugins touch Tamriel's.
            fields = set(ch[a.name] + ch[b.name])
            later = [] if t == "WRLD" else [
                vers[i]["plugin"].display for i in range(max(ia, ib) + 1, len(vers))
                if vers[i]["plugin"].name not in gen
                and fields & set(_changes(ix, vers[i - 1], subs[i - 1], vers[i], subs[i]))]
            if patched_by:
                status = "patched"
            elif lost_a or lost_b:
                status = "conflict"
            else:
                status = "fine"   # the later one carries the earlier one's changes forward
            row = dict(type=t, k=ix.label(key), id=ix.loid(key), edid=vers[-1]["edid"] or "",
                       a=[_field_name(t, s) for s in ch[a.name]], b=[_field_name(t, s) for s in ch[b.name]],
                       both=[_field_name(t, s) for s in both], winner=win.display,
                       lost_a=[_field_name(t, s) for s in lost_a], lost_b=[_field_name(t, s) for s in lost_b],
                       status=status, patched_by=patched_by, later=later)
            if t in PLACED_TYPES:
                self._ref_detail(row, key, vers, ia, ib)
            elif t == "CELL":
                c = self.w.cell_center(key)
                if c:
                    row["at"] = f"{round(c[0])},{round(c[1])}"
            rows.append(row)
        order = {"conflict": 0, "patched": 1, "fine": 2}
        rows.sort(key=lambda r: (order[r["status"]], r["type"], r["k"]))
        return rows

    def _ref_detail(self, row, key, vers, ia, ib):
        """For placed refs: base, place, and whether either plugin disables or moves it."""
        ix = self.ix
        pv = {v["plugin"]: v for v in placed.versions(ix, key)}
        w = placed.winner(ix, key)
        if not w:
            return
        if w["base_owner"]:
            bt, be, _, _ = self.w.base((w["base_owner"], w["base_obj"]))
            row["base"] = f"{bt} {be}".strip()
        if w["x"] is not None:
            row["pos"] = [round(w["x"]), round(w["y"]), round(w["z"])]
        acts = {}
        for who, i in (("a", ia), ("b", ib)):
            v = pv.get(vers[i]["plugin"].name)
            prev = pv.get(vers[i - 1]["plugin"].name) if i > 0 else None
            if not v:
                continue
            act = []
            if v["flags"] & 0x800 and not (prev and prev["flags"] & 0x800):
                act.append("disables")
            if v["flags"] & 0x20:
                act.append("deletes")
            if v["z"] is not None and v["z"] < PARKED_Z and not (prev and prev["z"] is not None and prev["z"] < PARKED_Z):
                act.append("parks")
            if v["parent_owner"] and (not prev or (prev["parent_owner"], prev["parent_obj"]) != (v["parent_owner"], v["parent_obj"])):
                act.append("sets enable parent")
            if prev and v["x"] is not None and prev["x"] is not None and math.dist(
                    (v["x"], v["y"], v["z"]), (prev["x"], prev["y"], prev["z"])) > MOVE_EPS:
                act.append("moves")
            if act:
                acts[who] = act
        if acts:
            row["acts"] = acts
        state, _ = self.w.start_state(key)
        row["state"] = state

    def _touching(self):
        """Other plugins that edit A's or B's own refs in the cells where both are: patches made for the
        pair (Smithy Ruins - ClefJ's Winterhold - Patch moves a ClefJ's ref), lighting and LOD patches..."""
        ix = self.ix
        contact = self._contact_cells()
        counts = collections.defaultdict(lambda: [0, 0])
        for plugin, owner, wo, wb, x, y in ix.db.execute(
                "SELECT plugin, owner, world_owner, world_obj, x, y FROM placed WHERE owner IN (?, ?) "
                "AND plugin NOT IN (?, ?) AND x IS NOT NULL",
                (self.a.name, self.b.name, self.a.name, self.b.name)):
            if plugin not in ix.plugins or plugin in self.w.gen or not wo:
                continue
            if ((wo, wb), int(math.floor(x / CELL_SIZE)), int(math.floor(y / CELL_SIZE))) in contact:
                counts[plugin][0 if owner == self.a.name else 1] += 1
        out = []
        for name, (na, nb) in sorted(counts.items(), key=lambda kv: ix.plugins[kv[0]].pos):
            p = ix.plugins[name]
            out.append(dict(name=p.display, loid=p.loid, mod=p.mod, a=na, b=nb))
        return out

    def _contact_cells(self):
        """Exterior grid cells (per worldspace) where both plugins place or edit refs."""
        ix = self.ix
        cells = {}
        for p in (self.a, self.b):
            for wo, wb, x, y in ix.db.execute(
                    "SELECT world_owner, world_obj, x, y FROM placed WHERE plugin=? AND world_owner IS NOT NULL "
                    "AND x IS NOT NULL", (p.name,)):
                if x is None:
                    continue
                c = ((wo, wb), int(math.floor(x / CELL_SIZE)), int(math.floor(y / CELL_SIZE)))
                cells.setdefault(c, set()).add(p.name)
        return {c for c, who in cells.items() if len(who) == 2}

    def _areas(self):
        """Cluster the contact cells into areas, build a scene for each, and collect A-vs-B problems."""
        contact = self._contact_cells()
        clusters, seen = [], set()
        for c in sorted(contact):
            if c in seen:
                continue
            todo, group = [c], []
            seen.add(c)
            while todo:
                cur = todo.pop()
                group.append(cur)
                world, gx, gy = cur
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        n = (world, gx + dx, gy + dy)
                        if n in contact and n not in seen:
                            seen.add(n)
                            todo.append(n)
            clusters.append(group)
        areas, clips, floats, ground = [], [], [], []
        seen_pairs = set()
        a, b = self.a.name, self.b.name
        for group in sorted(clusters, key=len, reverse=True):
            world = group[0][0]
            gxs = [g[1] for g in group]
            gys = [g[2] for g in group]
            x0, x1 = min(gxs) * CELL_SIZE, (max(gxs) + 1) * CELL_SIZE
            y0, y1 = min(gys) * CELL_SIZE, (max(gys) + 1) * CELL_SIZE
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            radius = max(x1 - x0, y1 - y0) / 2 * 1.15
            wl = self.ix.label(world)
            s = self.w.scene(at=f"{cx},{cy}", radius=radius, world=wl)
            pl = s["plugins"]
            refs = {r["k"]: r for r in s["refs"]}
            ia = next((i for i, p in enumerate(pl) if p["name"] == a), -1)
            ib = next((i for i, p in enumerate(pl) if p["name"] == b), -1)
            n_clip = n_nat = 0
            for r in s["refs"]:
                for k2, dep in r.get("clip", []):
                    o = refs[k2]
                    if {r["lr"], o["lr"]} != {ia, ib} or dep < self.clip_depth:
                        continue
                    pair = tuple(sorted((r["k"], k2)))
                    if pair in seen_pairs:
                        continue
                    seen_pairs.add(pair)
                    first, second = (r, o) if r["lr"] == ia else (o, r)
                    nat = bool(r.get("nat") or o.get("nat"))
                    n_nat += nat
                    n_clip += not nat
                    # model and placement, so the page can check the pair on the real meshes
                    side = lambda x: dict(k=x["k"], id=x["id"], base=x["b"] or x["bt"], pos=x["pos"],
                                          m=s["models"][x["m"]] if "m" in x else None, r=x["r"], s=x["s"],
                                          cls=x["cls"], size=round(severity.size(x["h"]), 1), door=x["bt"] == "DOOR")
                    sa, sb = side(first), side(second)
                    sev = severity.clip(sa["cls"], sb["cls"], dep, sa["size"], sb["size"], sa["door"] or sb["door"])
                    clips.append(dict(depth=dep, natural=nat, sev=sev, a=sa, b=sb))
                # one plugin's object left hanging or buried by the other's terrain
                g = r.get("ground")
                if g and g["seen"] in (ia, ib):
                    other = ib if g["seen"] == ia else ia
                    by = [d for i, d in g["by"] if i == other]
                    if by:
                        ground.append(dict(k=r["k"], id=r["id"], base=r["b"] or r["bt"], pos=r["pos"],
                                           natural=bool(r.get("nat")), lift=g["lift"], sink=g["sink"],
                                           sev=severity.ground(r["cls"], max(g["lift"], g["sink"])),
                                           plugin=pl[g["seen"]]["display"], by=pl[other]["display"], change=by[-1]))
                if r.get("float") and r["lr"] in (ia, ib):
                    floats.append(dict(k=r["k"], id=r["id"], base=r["b"] or r["bt"], gap=r["float"], pos=r["pos"],
                                       plugin=pl[r["lr"]]["display"]))
            areas.append(dict(world=wl, world_edid=s["space"]["edid"], cells=sorted([g[1], g[2]] for g in group),
                              at=f"{round(cx)},{round(cy)}", radius=round(radius),
                              refs_a=sum(r["lr"] == ia for r in s["refs"]), refs_b=sum(r["lr"] == ib for r in s["refs"]),
                              clips=n_clip, clips_natural=n_nat))
        clips.sort(key=lambda c: (c["natural"], -c["sev"], -c["depth"]))
        floats.sort(key=lambda f: -f["gap"])
        ground.sort(key=lambda g: (-g["sev"], -max(g["lift"], g["sink"])))
        return areas, clips, floats, ground

    @staticmethod
    def clip_groups(clips, hub_min=None):
        """Big objects whose box overlaps many of the other plugin's objects (a platform, a castle wall) are
        one thing to check, not dozens. Returns (hubs, other pairs). Natural pieces and low-severity clips
        (markers, small clutter barely touching) are left out: they are listed, not scored."""
        hub_min = hub_min or HUB_MIN
        real = [c for c in clips if not c["natural"] and c.get("sev", severity.MEDIUM) >= severity.MEDIUM]
        partners = collections.Counter()
        info = {}
        for c in real:
            for side in ("a", "b"):
                partners[c[side]["k"]] += 1
                info[c[side]["k"]] = (side, c[side])
        hubs = {k for k, n in partners.items() if n >= hub_min}
        out = []
        for k in sorted(hubs, key=lambda k: -partners[k]):
            side, ref = info[k]
            mine = [c for c in real if c[side]["k"] == k]
            out.append(dict(ref, side=side, partners=len(mine), deepest=max(c["depth"] for c in mine)))
        rest = [c for c in real if c["a"]["k"] not in hubs and c["b"]["k"] not in hubs]
        return out, rest

    def _cells_of(self, kind):
        rows = self.w.terrain.db.execute(
            "SELECT plugin, world_owner, world_obj, gx, gy FROM cellrec WHERE type=? AND plugin IN (?, ?)",
            (kind, self.a.name, self.b.name)).fetchall()
        by = collections.defaultdict(set)
        for plugin, wo, wb, gx, gy in rows:
            by[((wo, wb), gx, gy)].add(plugin)
        return sorted(c for c, who in by.items() if len(who) == 2)

    def _terrain(self):
        out = []
        for world, gx, gy in self._cells_of("LAND"):
            cells = self.w.terrain.cells(world, gx * CELL_SIZE + 1, gy * CELL_SIZE + 1, gx * CELL_SIZE + 2, gy * CELL_SIZE + 2)
            if not cells:
                continue
            c = cells[0]
            eds = {e["plugin"]: e["changes"] for e in c["editors"]}
            ca, cb = eds.get(self.a.name, []), eds.get(self.b.name, [])
            if ca in ([], ["identical"]) or cb in ([], ["identical"]):
                continue
            out.append(dict(world=self.ix.label(world), cell=[gx, gy], edid=c["edid"],
                            winner=self.ix.plugins[c["winner"]].display, a=ca, b=cb,
                            heights=("heights" in ca or "origin" in ca) and "heights" in cb))
        return out

    def _navmesh(self):
        out = []
        db = self.w.terrain.db
        for world, gx, gy in self._cells_of("NAVM"):
            n = {}
            for p in (self.a, self.b):
                rows = db.execute("SELECT rec_owner FROM cellrec WHERE type='NAVM' AND plugin=? AND world_owner=? "
                                  "AND world_obj=? AND gx=? AND gy=?", (p.name, *world, gx, gy)).fetchall()
                n[p.name] = dict(new=sum(r[0] == p.name for r in rows), edited=sum(r[0] != p.name for r in rows))
            out.append(dict(world=self.ix.label(world), cell=[gx, gy], a=n[self.a.name], b=n[self.b.name]))
        return out

    def _summary(self, r):
        conflicts = [s for s in r["shared"] if s["status"] == "conflict"]
        disables = [s for s in r["shared"] if s.get("acts") and any(
            x in ("disables", "deletes", "parks") for acts in s["acts"].values() for x in acts)]
        hubs, rest = self.clip_groups(r["clips"])
        r["clip_hubs"] = hubs
        land_h = [t for t in r["terrain"] if t["heights"]]
        nav = r["navmesh"]
        # rough weights: a conflicting record or clip is one decision; a reshaped cell or a navmesh
        # overlap is CK work on a whole cell
        open_items = [
            dict(key="conflicts", what="records both edit where one's changes are lost", n=len(conflicts), weight=1),
            dict(key="disables", what="refs one disables/deletes/parks that the other edits", n=len(disables), weight=1),
            dict(key="hubs", what="big objects overlapping many of the other's (one check each)", n=len(hubs), weight=1),
            dict(key="clips", what="other clip candidates between their objects (medium and high; not rocks/trees)",
                 n=len(rest), weight=1),
            dict(key="ground", what="objects one's terrain change leaves hanging or buried (medium and high)",
                 n=sum(g["sev"] >= severity.MEDIUM for g in r["ground"]), weight=1),
            dict(key="terrain", what="cells whose terrain heights both change", n=len(land_h), weight=3),
            dict(key="navmesh", what="cells where both have navmesh", n=len(nav), weight=4),
        ]
        score = sum(i["n"] * i["weight"] for i in open_items)
        size = next(name for limit, name in SIZES if score < limit)
        return dict(score=score, size=size, items=open_items, sizes=SIZES, hub_min=HUB_MIN,
                    shared=len(r["shared"]), patched=sum(s["status"] == "patched" for s in r["shared"]),
                    fine=sum(s["status"] == "fine" for s in r["shared"]),
                    clips_natural=sum(c["natural"] for c in r["clips"]),
                    clips_low=sum(not c["natural"] and c["sev"] < severity.MEDIUM for c in r["clips"]),
                    clips_high=sum(not c["natural"] and c["sev"] == severity.HIGH for c in r["clips"]),
                    floating=len(r["floating"]),
                    areas=len(r["areas"]), patches=len(r["patches"]))


def text(r, limit=30):
    """The report as plain text for the console."""
    A, B = r["a"]["name"], r["b"]["name"]
    s = r["summary"]
    L = [f"Patch effort: {A} [{r['a']['loid']}]  +  {B} [{r['b']['loid']}]   ({B} loads later)",
         f"  size: {s['size'].upper()} (score {s['score']})", ""]
    for i in s["items"]:
        L.append(f"  {i['n']:5}  {i['what']}" + (f"  (x{i['weight']})" if i["weight"] != 1 else ""))
    L.append(f"\n  {s['shared']} records both edit: {s['patched']} already patched, {s['fine']} fine, "
             f"{s['shared'] - s['patched'] - s['fine']} conflicting")
    L.append(f"  {s['clips_high']} of the scored clips are high severity; {s['clips_low']} low-severity clips "
             f"(markers, small clutter) and {s['clips_natural']} with rocks/cliffs/drifts/trees not scored; "
             f"{s['floating']} floating refs")
    if r["patches"]:
        L.append("  existing patches:")
        for p in r["patches"]:
            why = ["both as masters"] if p["masters_both"] else []
            if p["wins"]:
                why.append(f"edits {p['wins']} of the shared records after both")
            L.append(f"    {p['name']} [{p['loid']}]: {', '.join(why)}")
    else:
        L.append("  no active patch for the pair")

    if r["areas"]:
        L.append("\nAREAS where both place or edit refs")
        if r["touching"]:
            L.insert(len(L) - 1, "  other plugins editing their refs where they meet (patches, lighting, LOD...):")
            for t in r["touching"]:
                L.insert(len(L) - 1, f"    {t['name']} [{t['loid']}]: {t['a']} of {A}'s, {t['b']} of {B}'s refs")
        for a in r["areas"]:
            L.append(f"  {a['world_edid']} at {a['at']} r {a['radius']}: {len(a['cells'])} cell(s), "
                     f"{a['refs_a']} / {a['refs_b']} refs, {a['clips']} clips (+{a['clips_natural']} natural)"
                     f"   viewer: --at={a['at']} --radius {a['radius']}")
    conflicts = [x for x in r["shared"] if x["status"] == "conflict"]
    if conflicts:
        L.append(f"\nCONFLICTS: records both edit, with changes lost ({len(conflicts)})")
        for x in conflicts[:limit]:
            what = x.get("base") or f"{x['type']} {x['edid']}"
            L.append(f"  {x['id']}  {what}  [{x['k']}]  wins: {x['winner']}")
            if x["lost_a"]:
                L.append(f"      {A} loses: {', '.join(x['lost_a'])}")
            if x["lost_b"]:
                L.append(f"      {B} loses: {', '.join(x['lost_b'])}")
            for who, acts in x.get("acts", {}).items():
                L.append(f"      {A if who == 'a' else B} {', '.join(acts)} it")
        if len(conflicts) > limit:
            L.append(f"  … {len(conflicts) - limit} more (--json for all)")
    hubs, rest = Report.clip_groups(r["clips"])
    if hubs:
        L.append(f"\nBIG OBJECTS overlapping many of the other plugin's objects ({len(hubs)})")
        for h in hubs:
            L.append(f"  {h['id']} {h['base']} ({A if h['side'] == 'a' else B}): "
                     f"{h['partners']} objects, deepest {h['deepest']}")
    if rest:
        L.append(f"\nOTHER CLIP CANDIDATES ({len(rest)}, deepest first; boxes, not shapes)")
        L.append(f"  depth  {A[:40]:<40}  {B}")
        for c in rest[:limit]:
            L.append(f"  {c['depth']:5}  {(c['a']['id'] + ' ' + c['a']['base'])[:40]:<40}  {c['b']['id']} {c['b']['base']}")
        if len(rest) > limit:
            L.append(f"  … {len(rest) - limit} more")
    if r["ground"]:
        L.append(f"\nGROUND CHANGED UNDER THE OTHER'S OBJECTS ({len(r['ground'])}; rocks and trees last, not scored)")
        for g in r["ground"][:limit]:
            what = f"hangs {g['lift']}" if g["lift"] >= g["sink"] else f"sunk {g['sink']}"
            L.append(f"  {what:>10}  {g['id']} {g['base']} ({g['plugin']}): {g['by']} {g['change']:+d}"
                     + ("  [natural]" if g["natural"] else ""))
    if r["floating"]:
        L.append(f"\nFLOATING in these areas ({len(r['floating'])}; not scored: icicles, lights and wall pieces "
                 f"float by design)")
        for f in r["floating"][:limit]:
            L.append(f"  {f['gap']:5}  {f['id']} {f['base']} ({f['plugin']})")
    if r["terrain"]:
        L.append(f"\nTERRAIN both edit ({len(r['terrain'])} cells)")
        for t in r["terrain"]:
            L.append(f"  {t['cell'][0]:4},{t['cell'][1]:4} {t['edid']:<28} wins: {t['winner']}"
                     f"   {A}: {', '.join(t['a'])} / {B}: {', '.join(t['b'])}")
    if r["navmesh"]:
        L.append(f"\nNAVMESH in the same cells ({len(r['navmesh'])})")
        for n in r["navmesh"]:
            L.append(f"  {n['cell'][0]:4},{n['cell'][1]:4}   {A}: {n['a']['new']} new, {n['a']['edited']} edited"
                     f" / {B}: {n['b']['new']} new, {n['b']['edited']} edited")
    L.append(f"\n({r['seconds']}s)")
    return "\n".join(L)
