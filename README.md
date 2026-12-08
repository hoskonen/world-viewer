# World viewer

A diagnostic 3D view of a part of the Skyrim SE world **as the current MO2 load order builds it**, with
every object coloured by the mod that placed it. Made for patching area mods that pile into the same
place (ClefJ's Winterhold, Winterhold - Expanded Ruins, Smithy Ruins, Obscure's College…): the CK shows
the result but not who placed what, and the game shows neither.

It isn't a game renderer. Objects are drawn as their bounding boxes (base `OBND` × scale, rotated), over
terrain from the winning `LAND` records. Every object has exact IDs to take to the CK or the console.

Author: hoskope

## Running it

```powershell
python viewer.py --at=110500,102500 --radius 4000      # Winterhold market
python viewer.py --ref 14008BF9                          # around a ref (also Plugin.esp:FORMID or an EditorID)
python viewer.py --plugin WinterholdDestruction.esm      # the area where a plugin places its refs
python viewer.py --ref 14008BF9 --dump scene.json        # write the scene JSON and exit
python viewer.py --report WinterholdSmithyRuins.esp "ClefJ's Winterhold.esp"   # patch effort, console
```

Or run a **World viewer** task in VS Code (`Terminal → Run Task`). The server opens the browser at
`http://localhost:8765` (or the next free port). Stop it with Ctrl+C or by ending the task.

Requires Python 3.10+ and nothing to install. The plugin reading comes from the esp toolkit in
`Ancestries-Codex/tools/esp`.

## What you can do

- **Colour by** the plugin that placed each ref, the winning plugin, or the last plugin that really
  edits it (ignoring Synthesis, DynDOLOD, Occlusion and Bashed Patch).
- **Plugin legend:**
  - a checkbox per plugin;
  - click a name to show only that plugin, click it again to show all;
  - *hide vanilla*, *hide generated*. Refs that generated plugins add, such as DynDOLOD's glow-window
    copies of buildings, start hidden.
- **Click an object** to see:
  - its game FormID and `Plugin:FormID`;
  - its base object and EditorID, and its cell;
  - position, rotation in degrees, scale and flags;
  - its enable parent, and which plugin placed or edited it and what each one changed;
  - the objects it clips into.

  Buttons copy `prid`, `player.moveto`, `prid …; disable`, the coordinates, `setpos` commands and
  `Plugin:FormID`.
- **Initially disabled refs.** Each ref's start state is worked out from its winning copy:
  - **own flag:** Initially Disabled is set on the ref itself;
  - **through enable parent:** the parent chain leaves it off at start. This includes a ref parented
    opposite to the player, a common way to disable something permanently. The panel names the
    ancestor that causes it;
  - **parked:** moved below z = −20000, as xEdit's "undelete and disable" does;
  - **deleted.**

  Disabled refs are drawn as ghosts by default. **Hide all initially disabled** removes them in one
  click. **List disabled** gives a copyable list in the same format as `disable_ids.txt`.
- **Problems** (tick *highlight problems*; everything else turns grey):
  - **clipping**: the boxes of two refs whose last real editors differ intersect by at least *min
    depth*. Vanilla refs nobody edits aren't checked against each other. Rocks, cliffs, drifts and trees
    can be left out, since their boxes are much bigger than their shapes. Pick two plugins to see only
    the clips between them, for example Expanded Ruins vs ClefJ's;
  - **floating**: the bottom is above the highest terrain under it, and nothing is under it;
  - **moved by 2+ plugins**: more than one plugin changes the ref's position or rotation.

  **List problems** gives a copyable list.
- **Terrain:** hover a cell to see which plugin's `LAND` wins and what every other plugin changes
  (heights, vertex colours, textures…). You can also tint the terrain by its winner, make it
  see-through, and turn the cell grid and labels on and off.
- **Search:** a FormID, `Plugin.esp:FORMID`, an EditorID (of a ref, a cell, or a base object; a base
  lists its refs in the scene), `x,y`, or `cell 27,25`. A ref outside the scene loads a new scene around
  it.
- **Load here** rebuilds the scene around the point the camera orbits. **Re-read load order** picks up
  changes made in MO2 without restarting the server.

Camera: drag to orbit, right-drag to pan, wheel to zoom (towards the cursor), double-click to orbit
around a point, F to focus the selection, Esc to clear it, and the arrow keys to pan.

## Real shapes

**Shapes: real meshes** (the default) draws each object as its model, in its plugin's colour, the way the
boxes were. **Boxes** switches back to the bounds (OBND).

- **Which file.** The model is found the way the game finds it under MO2. A loose file in the
  highest-priority mod (or Overwrite) wins. Otherwise the last archive that has it wins: first the INI
  list (`sResourceArchiveList`, `sResourceArchiveList2` in the profile's `skyrim.ini`), then each active
  plugin's `<plugin>.bsa` in load order. Armour uses its ground model (`MOD2`).
- **What is drawn.** Only the visible triangles: `BSTriShape` and its variants, plus old `NiTriShape`
  meshes. Node transforms are applied, and hidden parts and editor markers are left out. Havok collision
  is not read.
- **Fallbacks.** A model that can't be found or read is drawn as its box. That happens when a mod points
  at a file that isn't there; the game can't load it either. A model with nothing visible (invisible
  chairs, idle markers) draws nothing. Activators without a model are trigger volumes; they now count as
  "effects, volumes" and are hidden by default.
- **Outlines.** A solid mesh gets no box outline, unless it has a problem in **Problems** mode.
  See-through meshes (disabled refs as ghosts, natural pieces set to "see-through") keep their box
  outline so they stay findable. Rocks, drifts and trees are solid by default now that they have their
  real shapes.
- **Drawing cost.** Meshes are one-sided, as the game draws them. The view is drawn only when something
  changes, and the pixel ratio is capped at 1.5. The Winterhold market draws about 1.5 M triangles.
- **Speed.** Meshes load after the scene, 40 models at a time, and appear as they arrive. Reading a
  model the first time is slow; after that it comes from the cache (`meshes_v1.sqlite`). The list of
  the mods' loose files is kept between starts too (`files_<profile>.json`). It is re-made when the mod
  list changes, or when a mod folder or its `meshes` folder changes at the top. A file added deeper
  inside an existing mod is picked up with **Re-read load order**, which always scans again. Overwrite
  is scanned at every start. The cache entry
  is renewed when the file or archive changes. Measured on 2026-12-08: Winterhold, 250 models and 0.5 M
  triangles, took 7.5 s the first time (3.8 s of it indexing the mods' files, once per server start) and
  0.1 s after. Whiterun at radius 8000, 522 models and 1.2 M triangles, took about 6 s the first time.
- The floating check still uses boxes.

## Clips on the real meshes

With real meshes loaded, **check on real meshes** (under Problems, on by default) re-checks every clip
the box test found. The check runs in the page in the background; the status line counts it down and ends
with how many box clips really cross. It runs in a background worker, so the view stays smooth while
it works. Pairs whose shapes don't cross are dropped. Pairs where one side
has no mesh (box fallback) stay box clips.

- **How.** Only triangles in the region where the two shapes' bounds overlap are tested, through a grid,
  for an edge of one passing through the other.
- **Depth** is how far one shape goes into the other. A vertex counts as inside when it is behind one of
  the other shape's triangles, sits over it, is in the shared region, and nothing else of that shape lies
  in between. So a post's top doesn't count as "inside" the underside of a beam it passes through. When
  the shapes cross but no vertex is inside (a post right through a beam), the depth is half the size of
  the crossing. **min depth** filters on this depth, so shapes that only touch (depth near 0) drop out.
- **Seeing it.** Select an object: yellow points, drawn over everything, show where it crosses its
  partners. The details panel and **List problems** mark each depth `mesh` (measured), `box` (bounds
  only) or `pending` (still being checked).
- **Measured on 2026-12-08** in headless Edge with software rendering, so it's slower than on a real
  GPU. At the Winterhold market (radius 4000), 1,373 box pairs were checked in 1.4 s and 527 really
  cross; the objects flagged went from 237 to 108 at depth 16. At Whiterun (radius 8000), 1,136 pairs
  took 1.7 s; flagged objects went from 422 to 85.
- **What it can't tell.** A post planted through a floor and a wall poking through another wall both
  measure as deep clips. The depth ranks how much the shapes overlap, not whether it shows in game.
  The patch effort report still uses the box clips.

## Colour key and names in the view

- **Colour key in the view** (on by default): a small key in the bottom-right corner of the 3D view
  lists the plugins shown, by colour and count, top 10. Click a row to show only that plugin; click it
  again to show all. In Δ mode it lists the change classes instead.
- **Plugin names on objects** (off by default): the plugin name is written on the 40 objects nearest
  the point the camera orbits, in the plugin's colour. In Δ mode it adds what the plugin does to the
  object. Overlapping labels are skipped, nearer objects first.

## Turning a mod off, and what a mod does

Hover a plugin in the legend for two buttons:

- **off** rebuilds the area as if the plugin weren't in the load order:
  - its refs disappear;
  - refs it moved go back to where the previous plugin put them;
  - refs it disabled come back;
  - its terrain edits are gone.

  Turned-off plugins are listed above the legend, each with an **on** button, plus a warning when
  active plugins have one as master (in game they wouldn't load). Several plugins can be off at once,
  and the click panel, problems and lists all follow. The URL keeps the list (`&off=A|B`).
- **Δ** shows what the plugin does here. The area is compared with and without it, and each ref is
  coloured by what the plugin does to it:
  - **added** (green): its own new refs;
  - **moved** (blue), with an outline where the ref was and a line to where it is now;
  - **disabled** (red, as ghosts): off at start with the plugin, on without it, either directly or
    through an enable parent;
  - **deleted** (dark red), **enabled** (yellow);
  - **edited** (purple): base object, scale or enable parent changed;
  - **touched** (grey-blue): edited, but nothing visible changes (other fields, or a later plugin
    overrides it).

  Everything else is grey, or hidden. Each class can be toggled. **exit** leaves the mode.

In the Winterhold market, ClefJ's Winterhold adds 742 refs, moves 177 vanilla refs and disables 87
(mostly vanilla clutter such as firewood piles, barrels and trees). Expanded Ruins only adds 75 there.

## Patch effort report

How much work is it to make two mods fit? Pick two plugins under *clipping with another plugin* and
press **Patch effort report**, or run `viewer.py --report A B` (`--json` for everything). For the pair it
lists:

- **Records both really edit.** Plugins that only carry a record (CELL/WRLD parents, ITMs) don't
  count. For each record it shows:
  - what each plugin changes and which plugin wins;
  - which of the loser's changes are lost;
  - whether either plugin disables, deletes, parks or moves it;
  - whether a later plugin already handles it.
- **Areas** where both place or edit refs (exterior cells), each built as a scene. Within them:
  - **big objects** whose box overlaps many of the other plugin's objects, such as ClefJ's stone
    quarter platform. Each counts as one thing to check;
  - **other clip candidates**, deepest first;
  - floating refs, listed but not scored, since icicles and lights float by design.
- **Terrain** cells both edit, and what each changes.
- **Navmesh**: cells where both have navmeshes. That is CK work.
- **Existing patches**: plugins with both as masters, or with one as master that change the same fields
  of a shared record later. Also **other plugins editing their refs where they meet**, which catches
  spatial patches such as *Winterhold Smithy Ruins - ClefJ's Winterhold - Patch* (it moves one ClefJ's
  ref) and the lighting and LOS patches touching the same spot.

The open items add up to a rough size: **small** (score under 10), **medium** (under 40) or **large**.
Conflicts and clips count 1 each, a cell whose heights both change counts 3, and a cell where both
have navmesh counts 4. Click any line to jump to it; the report stays open.

## Read-only

The viewer reads the MO2 profile, the plugins and the esp toolkit's index. It writes only its cache: the
LAND and NAVM cell map and the mesh cache in `F:\ClaudeTemp\world-viewer`. It refuses a cache location on C: or inside the MO2 or game
folders. Paths can be overridden with `WV_ESP_TOOLS` (the esp toolkit) and `WV_CACHE`. The toolkit's own
variables (`ESP_MO2_BASE`, `ESP_MO2_PROFILE`, …) choose the load order.

## Bounds and their limits

- A box is the base object's `OBND` × the ref's `XSCL`, rotated as `Rz(−z)·Ry(−y)·Rx(−x)`, the same
  convention as the clip check of 2026-12-08.
- **Placeholder cubes.** Update.esm replaced the `OBND` of many landscape statics (roads, cliffs, snow
  drifts) with a cube; RoadStraight01Snow, a flat road, becomes ±653 on every axis. The game doesn't
  draw from `OBND`, so nobody notices in game, but it ruins box checks. When the winning `OBND` is such
  a cube and an earlier copy of the base has real bounds, the viewer uses the latest real one.
- Clips are **candidates**: boxes are bounds, not shapes. The view draws real meshes now, but the
  checks still use boxes; mesh clip checks are next.
- Bases without bounds (markers, most lights) are drawn as 24-unit cubes and are hidden by default.

## Tests

```powershell
python tests/test_stage1.py
python tests/test_report.py
python tests/test_offdiff.py
python tests/test_meshes.py
node tests/test_meshclip.mjs
```

These run against the live load order and are pinned to the Winterhold findings checked by hand on
2026-12-08:

- the market stalls, dirt mounds and court cap come from WinterholdDestruction.esm;
- the court cap has its tilt;
- the roads through ClefJ's graveyard clip ClefJ's objects;
- the terrain loads.

`test_meshes.py` covers the real shapes. It decodes a compressed file from `Skyrim - Meshes0.bsa` with
the built-in LZ4 decoder, checks that a loose file in a mod beats the archives, and compares mesh extents
with `OBND` for a sample of vanilla models (249 of 274 matched on 2026-12-08; the rest are effects and
models whose bounds the CK got wrong). It also checks that activators without a model are volumes, that
armour uses its ground model, and that the binary mesh answer parses to its exact length.
`test_meshclip.mjs` runs the mesh clip check on boxes with known answers: 10 into another, 10 apart,
sunk 1, a post through a slab, and a post 10 into floor and ceiling whose depth must be 10, not 190.

## Files

- `viewer.py`: command line and HTTP server (localhost, single-threaded)
- `wv/scene.py`: refs, boxes, start states, problems, details, search
- `wv/report.py`: the patch effort report
- `tests/`: `test_stage1.py`, `test_report.py`, `test_offdiff.py`, `test_meshes.py` (all against the
  live load order), `test_meshclip.mjs` (Node, no game data)
- `wv/terrain.py`: LAND and NAVM → cell map (cached) and VHGT heights
- `wv/assets.py`: finds a model as the game would (loose files by MO2 mod priority, then archives)
- `wv/bsa.py`, `wv/lz4.py`: SSE archive reader, and LZ4 frame decoding (uses the `lz4` package if
  installed, otherwise its own decoder)
- `wv/nif.py`: visible triangles of a NIF
- `wv/meshes.py`: the mesh cache and the binary answer for the page
- `static/meshclip.js`, `static/clipworker.js`: the clip check on real meshes, run in a worker
- `wv/geom.py`: oriented boxes and SAT overlap test (plain Python)
- `wv/env.py`: paths and access to the esp toolkit
- `static/`: the page (`index.html`, `app.js`, `style.css`) and three.js r170 in `static/vendor`
  (MIT, see `static/vendor/LICENSE`)
- `TASK.md`: the task and its stages
- `ROADMAP.md`: what comes next
