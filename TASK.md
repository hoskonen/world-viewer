# World Viewer: introductory task

Author: hoskope

## Goal

A tool that shows a part of the Skyrim world **as the current MO2 load order
builds it**, and makes it obvious **which mod every object comes from**. It's
meant for patching complicated area mods (for example ClefJ's Winterhold, Winterhold -
Expanded Ruins, Smithy Ruins, Obscure's College), where the CK shows the
result but not who placed what, and the game shows neither.

It isn't a game renderer. It's a diagnostic view: good-enough shapes, strong
colours by mod, and exact IDs to take to the CK or the console.

## How it works

It's not an exe. It's a small local web app:

```
MO2 profile + plugins + BSAs
        │  (read-only)
        ▼
Python server (localhost)  ── reuses Ancestries-Codex/tools/esp:
        │                     record index, placement cache, who/conflicts, clip check
        │  JSON + mesh data over HTTP
        ▼
Browser page (three.js)    ── 3D view, colour by plugin, click for details
```

- Started from a VS Code task (`python viewer.py --at=112200,100550 --radius 3000`
  or `--ref 14008BF9`, or `--plugin WinterholdDestruction.esm`). It opens the
  browser at `http://localhost:<port>`.
- The server only reads files. Caches and extracted meshes go in
  `F:\ClaudeTemp\world-viewer`, never in the mods folder or on C:.
- Why a browser and not an exe: the data side already exists in Python
  (`tools/esp`); three.js gives the 3D camera, picking and UI for free;
  there's nothing to install or build. It could be packaged later if it
  turns out to be needed.

## What you see and can do

- **Objects coloured by the plugin that placed them**, or by the winning plugin
  (toggle). Legend with show/hide per plugin, so "hide ClefJ's" or "only
  Expanded Ruins" is one click.
- **Click an object:**
  - its game FormID, `Plugin.esp:FormID` and the CK form (load index note);
  - base object and EditorID;
  - who placed it and who edited it (the `esp who` chain);
  - flags (disabled, persistent), enable parent, scale, position and rotation.
  - Buttons copy the console command (`prid …`) and the coordinates.
- **Problems highlighted:**
  - objects whose bounds intersect objects of another plugin (the `clip.py`
    check from 2026-12-08, `F:\ClaudeTemp\winterhold`);
  - floating objects (bottom above the terrain);
  - refs moved by more than one plugin.
- **Terrain** from the winning LAND records, with a tooltip saying which plugin's
  LAND wins and who else edits it. Cell borders and labels.
- **Search / jump:** to a FormID, an EditorID, coordinates or a cell.

## Stages

Each stage is usable on its own; stop when it's good enough.

1. **Boxes + terrain.** Every ref as its real bounding box (base OBND ×
   scale, rotated). Terrain heightmap from VHGT. Colour by plugin, the click
   panel, the plugin legend, and clip highlighting. Needs no meshes, so no BSA
   or NIF work. *This alone answers "which mod is this object from".*
2. **Real shapes, untextured.** Read the SSE NIF geometry (BSTriShape /
   BSSubIndexTriShape: positions and indices only) from loose files and BSAs.
   This needs BSA v105 extraction with LZ4 (`pip install lz4`, or
   `tools/esp` grows a small reader). Each object is drawn as its mesh in its
   plugin colour. Meshes are cached per path.
3. **Optional: textures** (DDS diffuse only, BC1/BC3/BC7 through WebGL
   compressed-texture extensions) and a "true colours" toggle. Only if 1–2
   aren't enough.

Later ideas, not part of the task:
- show a patch built with `patch.py` before installing it (the "after" view);
- interiors (`--cell`);
- navmesh overlay.

## Done means (stage 1)

- Opening the Winterhold market area shows Expanded Ruins, ClefJ's,
  Smithy Ruins and OCW objects in distinct colours, matching the IDs found by
  hand on 2026-12-08:
  - the stalls `1401D77F` / `1401D785` / `1401D788`;
  - the dirt mounds `14008BEB` / `1401D77D`;
  - the court cap `14008BF9`.
- Clicking `14008BF9` shows WinterholdDestruction.esm, its base
  NorDwelling03ExtCourtCap01Snow and its tilt.
- The road pieces `140033B3` / `140028BD` through ClefJ's graveyard are
  highlighted as clipping.
- It is read-only, its caches live in `F:\ClaudeTemp\world-viewer`, and it
  starts from a VS Code task.

## Starting points

- `Ancestries-Codex/tools/esp`: `index.py` (records, winners, versions),
  `placed.py` (placement cache: position, rotation, enable parent, plugin),
  `espfile.py` (subrecords), `config.py` (paths).
- `F:\ClaudeTemp\winterhold\clip.py`: oriented bounding boxes from
  OBND + DATA + XSCL, with an SAT intersection test. Move it into
  `tools/esp` as `near --overlap` first, and the viewer reuses it.
- `F:\ClaudeTemp\ocw\bsa_overlap.py`: a BSA v105 file list reader (stage 2
  starts from it).
- No numpy in the Python install; keep the math plain or add it deliberately.
- Reference for the idea only: Nexus mod 198117 renders the load order in 3D in
  a browser. It publishes no source, so take nothing from it but the idea.

## Open questions for the user

- Where should the code live: in `Ancestries-Codex/tools/viewer` (next to
  `tools/esp`, simplest imports) or as its own repository here?
- How should the CK FormID be shown: the CK's load indices differ from the
  game's (for example `0C008BF9` in the CK is `14008BF9` in game). Showing
  `Plugin:FormID` is unambiguous; computing the CK index needs to know which files
  the CK loaded.
