# World viewer: roadmap

Author: hoskope

Stage 1 (boxes and terrain, see TASK.md) is done. These items come next, roughly in the order they
pay off when patching area mods. Each one stands on its own.

## 1. Quick wins while patching

- ~~**Patch effort report.**~~ Done (README, "Patch effort report"). Follow-ups:
  - **One plugin against all the others** in its area, ranked by effort: "what does this new mod
    collide with?" Also for a mod that isn't enabled yet, as `esp conflicts` already allows.
  - **Buried refs** after the other's terrain (top below the ground), next to floating.
  - **Weights** tuned from real CK sessions: how long a hub, a clip or a navmesh cell actually takes.
  - **Navmesh detail**: whether the two navmeshes overlap in the cell, not only that both exist.
  - **Generated-plugin noise**: the shared Tamriel WRLD header always shows up as "patched"; list it
    separately or hide it.
- **Accept and ignore.** Mark a clip or a ref as checked and fine, kept in a small JSON file per
  area. Lists shrink as the work goes on, and the file doubles as a record of what was checked.
- **Sharable views.** Camera, filters, plugin pair and selection in the URL, so a link reopens the
  exact view, for notes and bug reports.
- **Export.** Problem and disabled lists as CSV or JSON, and as input for the xEdit script
  "hoskope - Disable refs into patch".
- **Hide one object** (H) to look behind it, and a "selection and its neighbours" mode.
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
   tree. Not done: the patch effort report still counts box clips (it could take the page's results,
   or the check could move to the server). Was: The server's box test stays as the first filter, and only
   its candidates get the triangle test. It runs in JavaScript, which is much faster than Python for
   this and already has the meshes, so it can check the pairs you're looking at as you look at them.
   Each mesh gets a bounding-volume tree (or a uniform grid), so only triangles in the overlapping
   region are tested. The result is a real penetration depth, or "touching only", and the report
   can use it once computed. The fallback is numpy in Python, added on purpose (TASK.md).
5. **Floating check against the real underside** instead of a box corner.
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
- **Navmesh overlay.** NAVM triangles by plugin, since navmesh conflicts are the other classic
  area-mod problem. Flag navmesh that lies under the terrain (seen in a real case on 2026-12-08: a
  navmesh probably buried under landscape a later mod raised). Later: how the overlay can help when
  patching, for example which plugin's navmesh to keep in a cell.
- **LOD and occlusion hints.** Refs that DynDOLOD or Occlusion.esp touch but that are now disabled or
  moved.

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
