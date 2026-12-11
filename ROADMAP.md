# World viewer: roadmap

Author: hoskope

Stage 1 (boxes and terrain, see TASK.md) is done. These items come next, roughly in the order they
pay off when patching area mods. Each one stands on its own.

## 1. Quick wins while patching

- ~~**Patch effort report.**~~ Done (README, "Patch effort report"). Follow-ups:
  - **One plugin against all the others** in its area, ranked by effort: "what does this new mod
    collide with?" Also for a mod that isn't enabled yet, as `esp conflicts` already allows.
  - ~~**Buried refs** after the other's terrain~~: done 2026-12-09, the report's "ground changed under
    the other's objects".
  - **Weights** tuned from real CK sessions: how long a hub, a clip or a navmesh cell actually takes.
  - **Navmesh detail**: whether the two navmeshes overlap in the cell, not only that both exist.
    The overlay's overlap check (README, "Navmesh") can feed it.
  - ~~**Clips on the real meshes**~~: done 2026-12-09, in the page (README, "Patch effort report").
  - **Generated-plugin noise**: the shared Tamriel WRLD header always shows up as "patched"; list it
    separately or hide it.
- ~~**Accept and ignore.**~~ Done for clips, 2026-12-09 (README, "Marking a clip fine"). Not done:
  marking a ref (floating, buried) fine, and a list of all marks to review or clear.
- ~~**Reload when plugins are saved.**~~ Done 2026-12-09 (README). Also follows the profile selected in
  MO2, or one picked in the page: the user's ER/ClefJ's patch was enabled only in the CK profile, so the
  viewer (fixed on Ancestries) didn't show what it disables.
- **Sharable views.** Camera, filters, plugin pair and selection in the URL, so a link reopens the
  exact view, for notes and bug reports.
- **Export.** Problem and disabled lists as CSV or JSON.
- **Disable selected, and a disable list** (memo, 2026-12-09). Making refs go away is the main thing an
  area patch does. Plan, in steps:
  1. ~~**Disable selected (preview).**~~ Done 2026-12-09 as **preview disabled** in the disable list
     window (README, "Disable list"): every ref in the list at once. Not done: refs resting on a
     previewed ref don't start floating. Was: In the details panel, "disable" draws the ref as if it were
     initially disabled. This lasts for the session only, like turning a plugin **off**, and
     problem counts and clips update. It answers "does the area look right without it?" before any
     plugin is touched.
  2. **Pick many, then keep them in a saved list** (the user's idea, 2026-12-09). Done 2026-12-09,
     with the rectangle (README, "Disable list"). Two separate things,
     so one slip can't lose a long pick:
     - **Selection:** short-lived. Shift-click adds to it or removes from it, and shift-drag selects
       everything in a rectangle (not markers). A plain click or Esc clears it, as now.
     - **Disable list:** a small window that stays on screen, with "**Add selected (5)**" (and "add"
       in an object's details). Clearing or losing the selection never touches it. Rows are grouped by
       plugin, each with a remove button. It has **Undo** for the last add or remove, and "select
       these" to draw them again. Already-disabled refs and duplicates are skipped with a note.
     - **Saved on the server**, per profile, like the clip marks (`reviewed.py`). It survives a
       reload, a scene change, a page refresh and a crash. Refs from other areas stay in it
       (Plugin:ID), and the list shows which ones aren't in the current scene.
     - "**Disable all (preview)**" draws the whole list as disabled (step 1), and the list's IDs feed
       the hand-off (step 4).
  3. **Warnings before handing off**, per picked ref:
     - children through an enable parent (they go too, or stay floating);
     - linked refs (`XLKR`) from other refs;
     - refs a later plugin already edits (the patch must load after it);
     - navmesh under the object, which needs a CK pass after (a navmesh cut by a now-disabled
       object);
     - refs already disabled, which can be skipped.
  4. **Hand-off: three paths, from classic to direct.**
     - **Classic:** copy the IDs (load-order FormIDs for the CK, `Plugin.esp:ID` for xEdit) and set
       the flag one by one in the CK or xEdit. This works today, one ref at a time.
     - **Middle ground (do this first): the xEdit hand-off.** Built 2026-12-10 (README, "For xEdit").
       Run in xEdit by the user on 2026-12-11 and it works, including creating a new patch when the
       named one isn't loaded. The user's verdict: the round trip is long, but well worth it for
       big patching jobs; for a couple of objects the CK is quicker. Planned with the user, 2026-12-09:
       - **The script lives in this repo**, as `xedit/hoskope - Disable refs into patch.pas`, so the
         script and the list format change together. It's copied into SSEEdit's `Edit Scripts`
         folder to run (the README says how). The copy there now becomes the old version.
       - **One file per plugin.** A run handles one source plugin's refs, so each run adds just that
         plugin as a master and can be checked in xEdit before the next. The viewer writes
         `xedit\lists\<patch>\<plugin>.txt` (in the app since 2026-12-11), one per winning plugin in the
         list. "Plugin" means the **winning** plugin: the override is copied from the winning
         record, so its edits are kept, and the patch needs it as a master.
       - **The target patch is named in the file.** The disable list window gets "Write for xEdit"
         with a patch picker: the active plugins, or a new name. File layout:
         ```
         ; patch: Winterhold - ER - ClefJ - Patch.esp
         ; from: ClefJ's Winterhold.esp (12 refs)   profile CK   2026-12-09 18:40
         ClefJ's Winterhold.esp:01F3E9 ; aaaCJWDLC2RRDoorLoad1 · WinterholdExterior05 27,24
         Skyrim.esm:0DAEC5 ; Farmhouse05Destroyed02Snow · 26,25
         ```
         IDs are `Plugin.esp:ID` (origin plugin), which don't depend on the load order and work for
         light plugins. The script finds the file by name, builds the file-relative FormID
         (`MasterCount(f) shl 24` + ID; light plugins by their own index), then takes the winning
         override.
       - **Checks before writing, in the viewer** (it can read the patch's masters and load order):
         - the patch loads **before** the winning plugin: its override would lose. Refuse;
         - new masters the patch would gain: list them, and confirm;
         - refs whose winning copy is already the patch: they're only updated (fine);
         - refs already disabled at start: skipped (already done when added);
         - refs with an **enable parent** (`XESP`): the parent decides their state and the game
           ignores their own Initially Disabled flag, so the flag alone does nothing. List them apart
           (with the parent and what it is), leave them out of the file, and let the user decide:
           disable the parent instead, or handle them in the CK;
         - step 3's warnings: children through an enable parent, linked refs, navmesh under it.
       - **Script changes:** read the patch name from the first line (stop if it isn't loaded, or
         offer to create it); read `Plugin.esp:ID` and still accept load-order IDs; ask which file to
         run (`OpenDialog` in the `disable` folder); report per line (OK, SKIP with why) and a total.
         **Disabling = the Initially Disabled flag only**, as ticking it in the CK does (the user,
         2026-12-09: the patches are about normal objects). Position and enable parent are left as
         they are. The old script also set enable parent PlayerRef (opposite) and Z −30000, which is
         xEdit's way for *deleted* refs. That's not needed here, and it hides the objects in the CK.
         The script skips a ref that has an enable parent, with a note, as a second guard.
       - **After the run:** save in xEdit. Auto-reload shows the result, and the patch's Δ lists
         what it disables now. Later the viewer could also mark list items as done (in the patch
         and disabled) and offer to clear them.
       - **Tests:** the viewer side writes the files from a made-up list and checks the format, the
         grouping and the warnings. The script can't run outside xEdit; a small parser test (Python
         reading the same lines the same way) keeps the two in step.
     - **Direct:** the esp toolkit's `patch.py` builds the patch from the list (`Patch.copy()` +
       the Initially Disabled flag) into `F:\ClaudeTemp`, for the user to install. Good for a new patch. Extending an
       existing patch in place is riskier (it may be open in the CK), so leave that to xEdit.
     - **Later idea: start xEdit from the viewer** (the user, 2026-12-11: "if there was something like
       xEdit CLI this could be done inside the viewer"). To look into, unverified: xEdit has
       command-line options (game mode, `-autoload`, a script to run), and MO2 can start one of its
       executables from the command line so xEdit gets the virtual Data folder. The viewer could then
       write the list and launch xEdit with the script and file, leaving only the save to the user.
       Check what xEdit 4.1.5f really accepts before planning.
  The viewer itself stays read-only: it writes only the list, never a plugin.
- **Hidden objects: a view-only list** (the user, 2026-12-09). To reveal a big part of an area (look
  behind a wall, under a roof, into a crowded corner), hide a few meshes, keep them hidden while working,
  and bring them all back with one click. Separate from the disable list: it changes only the view and
  never goes to a patch.
  - **H** (and a button in the details card) hides the selection; **Shift+H** or "Unhide all" brings
    everything back. A small "Hidden (5)" chip in the view lists them, with unhide per row.
  - Kept while the page is open and over reloads (by `Plugin.esp:ID`). Saving it per profile like the
    disable list is cheap if it turns out useful.
  - Hidden refs drop out of picking, the rectangle and the name labels, but problems still count them
    (they're still in the game).
  - Also: a "selection and its neighbours" mode that hides everything else.
- **Shortcuts and a short how-to in the page** (the user, 2026-12-10). One place that lists every
  mouse and key action (click, shift-click, shift-drag, alt-shift-drag, double-click, F, Backspace,
  Esc, arrows, drag and right-drag), plus two or three lines on the main jobs (find a problem, see what
  a mod does, collect a disable list). A **?** button in the view's corner and the **?** key open it as a
  small overlay. The bottom help line gets too long already; it could shrink to "? for help".
- **Code audit** (the user, 2026-12-09). The project grew fast. Do a review pass for code quality:
  - `static/app.js` is over 2,000 lines: split it into modules (state, scene building, selection and
    picking, panels and lists, disable list, problems, overlay);
  - repeated patterns: panel HTML built in strings, the same row markup in several lists, `S.byKey`
    lookups with filters;
  - dead code and old names (`openPanel` vs the details card, `S.selected` vs `S.picked`);
  - `wv/scene.py` (the scene builder and `_problems` are long);
  - error handling at the HTTP boundary;
  - test coverage of the page code: only `severity.js` and the mesh clip worker are tested now.
  Fix what the review finds in small steps, with the tests passing after each.
  **First pass done 2026-12-11.** Fixed:
  - a searched exterior cell of another worldspace opened in the current one;
  - an older scene answer could replace a newer one;
  - any web page could POST to the viewer: now a POST needs the page's `X-WV` header and every request
    a localhost Host;
  - a bad line stopped the xEdit script midway: now it is skipped;
  - two out-of-date report test checks;
  - the marker rules now live in one place, `wv/markers.py`;
  - `PARKED_Z` and the cell size are each defined once;
  - `World.gen`, `cell_center` and `ref_brief` are public;
  - `viewer.py` reads POST bodies through one helper;
  - out-of-date docstrings.

  Not done:
  - **Keep the viewer's own mesh stack** (`wv/nif.py`, `bsa.py`, `lz4.py`, `assets.py`), although
    nif-tools has merged copies. The user, 2026-12-11: switching would make every user install nif-tools,
    so the viewer stays self-contained. A fix in one copy may be worth carrying to the other.
  - **Speed, not measured:**
    - the grouped plugin names are recomputed every redrawn frame;
    - `World.base` and `_model` query the database even on a cache hit;
    - the report finds the contact cells twice.

    Look at these if big scenes stutter.
  - **Still open:** the `app.js` split, and report.py's use of `esp_cli._grouped` and `_same` (the esp
    toolkit's private helpers).
- **Measure.** Distance and height difference between two picked points.
- **Compare two refs.** Distance, overlap, and which plugin changed which field.
- **Large areas.** Cache built scenes by load-order state, and load refs by cell when the radius is
  big.

## 2. Real shapes (stage 2)

Steps 1–3 are done (2026-12-08): the view draws real meshes. The checks still use boxes, so clips
are still only candidates.

### Measured (2026-12-08)

- Winterhold, radius 3000: 250 unique models and 510k triangles (8 MB binary). The first load took
  7.5 s, of which 3.8 s indexed the mods' files (28k loose NIFs, 72 archives with meshes; done once per
  server start). Cached, it took 0.1 s.
- Whiterun, radius 8000: 522 models and 1.16M triangles; about 6 s the first time.
- Hover picking on the meshes costs about 3 ms a frame at that size.
- No `lz4` package was needed: the built-in decoder handles a typical mesh in a few milliseconds.

### Where the cost is (estimates from before the work)

- **Drawing: fine.** The Winterhold scene has about 1,500 refs but probably only 300–500 different
  meshes, because rubble, walls and stalls repeat. Each unique mesh is loaded once and drawn once per
  placement (instanced, as the boxes are now). That's roughly 1–5 million triangles, which WebGL
  handles on an ordinary GPU. If large areas get slow, distant objects stay boxes and only nearby ones
  get meshes.
- **First load: slower once, then fast.**
  - Meshes are read from BSAs through the archive index; whole archives are never unpacked.
  - SSE archives use LZ4, which is slow in pure Python, so `pip install lz4` is worth it.
  - Each mesh is converted once into a compact binary file in `F:\ClaudeTemp\world-viewer` and reused.
    A first visit to a new area might take 10–30 s; later visits should be about as fast as now.
  - Meshes go to the browser as binary data, not JSON.
- **Clip checks: the real cost.** A box test is a few dozen operations, but mesh against mesh means
  triangle against triangle. Two buildings with 5,000 triangles each could take millions of tests
  per pair in the worst case. Pure Python without numpy is far too slow for Winterhold's ~400
  candidate pairs.
- **Visible meshes, not collision.** The game's Havok collision shapes differ from the visible
  meshes. For "does it look like it clips" the visible mesh is the right one, and it's much easier to
  read.

### Steps

1. ~~**BSA reader.**~~ Done (`wv/bsa.py`, `wv/lz4.py`, `wv/assets.py`). SSE v105 with LZ4 (`pip install lz4`, or a small reader in `tools/esp`), starting
   from `F:\ClaudeTemp\ocw\bsa_overlap.py`. It reads only the files a scene needs, through the archive
   index. Loose files override archives, following MO2's mod order.
2. ~~**NIF reader.**~~ Done (`wv/nif.py`, `wv/meshes.py`; one SQLite cache instead of a file per
   mesh). Not done: SCOL bases use their combined mesh if it exists, otherwise a box; their parts are
   not assembled. BSTriShape / BSSubIndexTriShape positions and indices only; SCOL bases resolve
   to their parts. Each mesh is converted once to a binary cache file per mesh path in
   `F:\ClaudeTemp\world-viewer`, keyed by the source file's size and mtime.
3. ~~**Meshes for display only.**~~ Done; see README "Real shapes". Each object is drawn as its mesh in its plugin colour, one instanced
   mesh per unique model, served as binary. Missing or unreadable meshes fall back to the box.
   Problem checks stay on boxes. This step alone makes the view far easier to read.
4. ~~**Mesh clip check in the browser.**~~ Done; see README "Clips on the real meshes". Grid, not a
   tree. The patch effort report re-checks its clips on the meshes in the page (2026-12-09). Was: The server's box test stays as the first filter, and only
   its candidates get the triangle test. It runs in JavaScript, which is much faster than Python for
   this and already has the meshes, so it can check the pairs you're looking at as you look at them.
   Each mesh gets a bounding-volume tree (or a uniform grid), so only triangles in the overlapping
   region are tested. The result is a real penetration depth, or "touching only", and the report
   can use it once computed. The fallback is numpy in Python, added on purpose (TASK.md).
5. ~~**Floating check against the real underside**~~, and **sunk** objects: done 2026-12-09 (README,
   "Floating and sunk").
6. **Placeholder bounds stop mattering**: Update.esm's cube OBNDs no longer affect any check.
7. **Level of detail for large areas** if needed: boxes beyond a distance, meshes near the camera.

### Optimisation pass (2026-12-08), done

One-sided meshes, pixel ratio capped at 1.5, drawing only on change, rocks and trees solid by default,
the clip check in a worker (Winterhold went from 2.7 s to 1.4 s), and the mods' file list kept between
starts (1.4 s to 0.5 s warm). If orbiting is still slow: draw simplified meshes (vertex clustering)
for objects far from the camera.

## 3. Deeper diagnostics

- ~~**Turn a plugin off**~~ and ~~**what a plugin does**~~ (Δ): done, see README. Follow-ups:
  - **Move a plugin** in the load order (before/after another) instead of only turning it off.
  - **Preview a plugin that isn't active** ("what if I enable this patch"): add an installed but
    inactive plugin to the scene, with Δ showing what it changes. Came up on 2026-12-08, when the
    installed "Expanded Ruins - No Dungeon - ClefJ Winterhold" patch wasn't in the profile.
  - **Not-yet-enabled plugins**: see a mod before installing it, by placing the file at a load-order
    position (as `esp conflicts --after` does).
  - **Diff against a group**: what a mod and its patches do together (Δ on several plugins).
  - **Terrain in the diff**: tint cells whose heights or textures the plugin changes.
  - **Diff in the report**: one line per plugin in the patch effort report linking to its Δ view.
- **Before/after for patches.** Load a patch built with `patch.py` as if it were installed, and show
  what it changes.
- **Enable-parent graph.** Lines from parents to children; which refs one quest marker toggles
  together.
- **Terrain diff.** A heat map of where LAND heights differ between plugins, which catches objects
  left floating or buried after landscape mods.
- ~~**Navmesh overlay.**~~ Done 2026-12-09 (README, "Navmesh"): navmesh by plugin, buried and sunk
  navmesh, navmesh on top of another. The CK can't show which mod a navmesh comes from, only the
  loaded result; this is one of the viewer's main uses there. Follow-ups:
  - **Which plugin's navmesh to keep** in a cell when two mods navmesh it, and what a patch must merge.
  - **Edge links**: triangles whose edge links point at a navmesh that is gone, sunk or disabled
    (broken connections between cells and mods).
  - **Navmesh off/Δ**: show the navmesh of an area as if a plugin were off, like refs.
  - **Objects on navmesh**: a mod's new object sitting on another mod's navmesh with no cut-out.
- **LOD and occlusion hints.** Refs that DynDOLOD or Occlusion.esp touch but that are now disabled or
  moved. Also **LOD ghosts**: a ref with the "visible when distant" flag (REFR 0x8000) that a later
  mod moves or disables. The distant LOD still shows the old one until LOD is regenerated.

### Ideas reviewed on 2026-12-09

From a discussion on what would help most. Already there: terrain tinted by its `LAND` winner (Show,
"tint terrain by LAND winner"); deleted refs (Initially disabled, "deleted"); navmesh from different
mods on top of each other (Navmesh); copying `Plugin:FormID` for xEdit (details panel); and who added
and edited a ref, with what each changed (details panel). New:

~~**Floating and sunk: blame the terrain.**~~ Done 2026-12-09 (README, "Floating and sunk"). Was: An object usually floats or sinks because *another* mod
changed the terrain under it. For each floating or sunk ref, compare the ground height under it in
two cases:
- with the winning `LAND`;
- with the `LAND` as the ref's own last positioning plugin saw it: the last copy of that cell's
  `LAND` up to that plugin in the load order.

If the difference accounts for the gap, the message names the plugin: "Rock from Mod A floats
40 units because Mod B lowered the terrain here". Use the real mesh underside (stage 2 step 5), not
the box. Everything needed is already loaded: the per-plugin `LAND` records are in the cell map. This
also gives the report's "buried refs after the other's terrain" item.

**Terrain and water:**
- **Seams:** a height step along a cell border where the two cells take their `LAND` from different
  plugins. Draw the border edge red, with the step in units.
- **Water height:** cells where plugins disagree on the water level (`CELL` `XCLW`), which leaves
  floating or missing water. Show both levels and which plugin wins.

**Crash and stability risks (a "crash risk" group in Problems):**
- **Deleted refs** shown as a problem, not only as a start state, when a later plugin or a script
  needs them. That means refs other refs point at: enable parent, linked ref, teleport.
- **Deleted navmesh** from a mod (the `NAVM` with the deleted flag), a classic crash. It belongs with
  the navmesh overlay.
- **Missing meshes:** the model is in no archive and no loose file. The view already falls back to
  the box; draw it as a red wireframe and list it. It costs nothing extra, since models are resolved
  anyway.

**Data checks (cheap, from data already loaded):**
- **Duplicates:** the same base object placed twice at almost the same place, rotation and scale
  (within a few units), causing z-fighting. Usually two mods adding the same thing.
- **Wrong cell:** a ref stored in one exterior cell but positioned in another. It loads and unloads
  with the wrong cell. Leave out persistent refs, which live in the worldspace's persistent cell.
- **Odd transforms:** scale above 10 or below 0.01, or a position or rotation that isn't a number.
- **Lights:** each light's radius as a sphere, and hotspots where more than 4 shadow-casting lights
  overlap, which flickers in game.

**Navmesh follow-ups (with those above):**
- **Doors:** a door's teleport marker that lies off the navmesh, or a door link (`XTEL`) to a
  missing or disabled door.
- Objects that another mod added sitting on a navmesh with no cut-out (already listed as "Objects
  on navmesh").

**Workflow:**
- **Values side by side:** the details panel's plugin chain as an xEdit-style table, one column per
  plugin and one row per field, with the winning value and lost changes marked.
- **Load-order slider:** scrub through the load order and watch the area build up plugin by plugin.
  This generalises "off" and Δ, and shows where things go wrong.
- **Conflict heat map:** a top-down view of each cell, coloured by how many refs, clips and terrain
  or navmesh conflicts it has, to choose where to look first in a big area. Goes with "Large areas"
  and the terrain diff.
- **Export many IDs to xEdit:** see "Disable selected, and a disable list".

### Notes from the user, 2026-12-09 (to look into later)

- ~~**Back to where I was.**~~ Done 2026-12-09, with the user's layout idea: details in a card at the
  left of the view, lists on the right staying open, list sections folded (README, "Layout"). Was:
  Clicking an object in a list flies the camera to it. Add a **Back** button
  (and a key, e.g. Backspace) that returns to the previous camera position, target and selection,
  as a short history stack, like a browser's back button. Useful when working down a problem list.
- **CK-like shapes for important non-mesh objects.** NPCs, markers (idle, xmarker, heading, map) and
  lights could be drawn the way the CK draws them, so they're recognised at a glance:
  - ~~markers~~: done 2026-12-09 from the user's CK photos (README, "Markers as the CK draws them"):
    the CK's own marker meshes from the archives, in CK colours;
  - lights: a bulb symbol plus the radius sphere (see "Lights" above);
  - NPCs: the current figures are kept; the user finds them close enough to the CK's.

  The user can take photos of how the CK shows them.
- ~~**Not all clips are equal.**~~ Done 2026-12-09 (README, "Severity"). Tune the table from real
  cases as they come up. Was: An idle marker touching a firepit isn't the same level of problem as
  two buildings inside each other. Give each problem a **severity** from what is involved, and sort
  and filter by it. A first cut, to tune from real cases:
  - **high:** architecture and big statics (houses, walls, cliffs, roads), and anything that blocks a
    path or door;
  - **medium:** furniture and clutter that shows (tables, barrels, firepits);
  - **low:** markers and furniture markers, effects, small clutter, rocks and trees into each other.

  Also by depth relative to size (10 units into a cup is a lot; into a castle wall it's nothing).
  The patch report's score should count by severity too.
- **Floating: too many false alarms.** The user, 2026-12-09: at Winterhold most "floating" items are
  not problems. Example: ClefJ's `NorRmShaftBeam01sn_light` 100437B6, a beam laid along a wall top,
  "floats 2238" (medium). The check measures only to the terrain, so anything resting on another
  object (walls, rocks, platforms, beams on posts) looks like it floats. To look into later: count
  support from other meshes below (the clip check's mesh data), skip pieces whose base is meant to
  hang (beams, banners, lanterns), or only report floating for things that sat on the ground before a
  terrain change (that part is the ground check, which is right more often).
- **Rethink the UX.** The page grew by adding checkboxes to the side panel. The main jobs should be up
  front, not under "Show":
  1. what's wrong here (problems by severity, with ground and navmesh);
  2. what a mod does (Δ, off, which plugin wins);
  3. two mods together (the patch report);
  4. fixing (pick, disable list, xEdit hand-off).

  Possibly a top bar with these modes, each with its own small panel. View settings (shapes, opacity,
  colour key, grid) can move to a collapsible "View" section. Decide after the severity work, since
  it changes what the problems view shows.

### Next (agreed 2026-12-09: start with 1)

1. ~~**Floating and sunk, blaming the terrain**, on the real mesh underside.~~ Done 2026-12-09.
   Follow-ups: draw the old and new ground under a selected object (a ghost of the plugin's terrain),
   and mark the object fine like a clip.
2. **Crash risk and data checks:**
   - missing meshes, deleted refs that something needs, deleted navmesh;
   - duplicates, wrong cell, odd transforms.

   All cheap and in one pass.
3. **Pick many and the disable list**, with the xEdit script changes.

### Done on 2026-12-09 (the order agreed on 2026-12-08)

1. ~~Auto-reload when a plugin changes.~~
2. ~~"Reviewed / intended" list for clips.~~
3. ~~Patch effort report on mesh clips.~~
4. ~~Navmesh overlay, with buried-navmesh detection.~~

### Following the CK (idea)

The CK has no API, so the viewer can't follow what it has loaded. Ways around it, roughly by effort:
- The viewer already gives a ref's IDs and coordinates to copy into the CK.
- Watching saved plugins (auto-reload, above) covers "I changed something, show me".
- A CK plugin DLL (like the community CK fixes) could write the current cell or selection to a file
  for the viewer to follow. That's a C++ project of its own; only worth it if the rest proves out.

## 4. Scope

- **Interiors** (`--cell`): the backend already handles cell space; needs testing and camera
  defaults.
- **Other worldspaces** (Solstheim, Blackreach, …): mostly works with `--world`; needs testing.
- **Textures (stage 3).** DDS diffuse only, and a "true colours" toggle, only if shapes alone aren't
  enough.

## 5. Housekeeping

- **Move the box overlap check into `tools/esp`** as `esp near --overlap` (TASK.md), so the command
  line and the viewer share it.
- **UI tests.** Turn the headless-Edge driver used during stage 1 into a test task.
- **Packaging.** A portable folder or single exe, if the viewer is ever shared on Nexus.

## Known limits of stage 1
- Skinned meshes and NiTriStrips are not read (box fallback). They are rare in placed statics.

- Clips come from bounding boxes, so they are candidates. Natural pieces (rocks, cliffs, drifts,
  trees) are left out by default.
- Update.esm replaced many landscape statics' bounds with placeholder cubes. The viewer falls back to
  an earlier copy's real bounds when there is one.
- Refs that generated plugins add (DynDOLOD glow-window copies, …) start hidden and are not
  problem-checked.
- CK load indices are not computed. IDs are shown as the game FormID and `Plugin.esp:FormID`.
