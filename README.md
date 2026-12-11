# World viewer

A diagnostic 3D view of a part of the Skyrim SE world **as the current MO2 load order builds it**, with
every object coloured by the mod that placed it. Made for patching area mods that pile into the same
place (ClefJ's Winterhold, Winterhold - Expanded Ruins, Smithy Ruins, Obscure's College…): the CK shows
the result but not who placed what, and the game shows neither.

![Winterhold in the world viewer, every object coloured by the mod that placed it](https://i.imgur.com/xlf9P7k.jpeg)

It isn't a game renderer. Objects are drawn as their real meshes, or as their bounding boxes (base
`OBND` × scale, rotated), over terrain from the winning `LAND` records. Every object has exact IDs to take to the CK or the console.

Author: hoskope

## Running it

**Where files go.** Your own work stays in the app folder, out of git: `data\` holds the disable lists
and the clips marked fine (per MO2 profile), and `xedit\lists\` the ID files for the xEdit script.
Caches (meshes, terrain and cell maps, about 90 MB, all rebuilt when missing) go to
`F:\ClaudeTemp\world-viewer` (`WV_CACHE` to change it; never inside the MO2 folder or on C:). Lists
and marks kept in the cache before 2026-12-11 are copied over the first time they're read.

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
  - **ground changed by a later mod** (blue): a later plugin raised or lowered the ground under the
    object, so part of it hangs in the air or is buried. Names the plugin whose terrain did it. See
    "Floating and sunk" below;
  - **floating**: the whole object is above the ground (measured on its mesh), and nothing is under
    it. Unlike the one above, this can be the object's own plugin's doing;
  - **moved by 2+ plugins**: more than one plugin changes the ref's position or rotation.

  **Severity** (high only / medium and high / all) filters every problem by how much it matters;
  medium and high is the default. See "Severity" below. **List problems** gives a copyable list, most
  severe first, each marked H, M or L.
- **Terrain:** hover a cell to see which plugin's `LAND` wins and what every other plugin changes
  (heights, vertex colours, textures…). You can also tint the terrain by its winner, make it
  see-through, and turn the cell grid and labels on and off.
- **Search:** a FormID, `Plugin.esp:FORMID`, an EditorID (of a ref, a cell, or a base object; a base
  lists its refs in the scene), `x,y`, or `cell 27,25`. A ref outside the scene loads a new scene around
  it.
- **Load here** rebuilds the scene around the point the camera orbits. **Re-read load order** picks up
  changes made in MO2 without restarting the server.
- **Profile:** which MO2 profile's load order is shown. **follow MO2** (the default) uses the profile
  selected in MO2 and switches when you select another there; or pick one to stay on it. Use the profile
  you run the CK with to see the patch you're working on: a patch enabled only in the CK profile does
  nothing in the others. `--profile NAME` on the command line fixes it from the start.
- **Reload when plugins are saved** (on by default): save a plugin in the CK or xEdit, or change the
  profile in MO2, and the scene rebuilds by itself, keeping the camera and the selection. See below.

Camera: drag to orbit, right-drag to pan, wheel to zoom (towards the cursor), double-click to orbit
around a point, F to focus the selection, Esc to clear it, and the arrow keys to pan.

**Layout.** Lists and reports (problems, initially disabled, navmesh, the patch report) open in the
panel on the right and stay open until you close them with ×. Their sections are folded: you see each
category with its count and its high, medium and low counts, and open the one you want. The details of
the selected object or navmesh open in a card at the left of the view, so the list stays in sight while
you work down it. Clicking a row flies the camera there. **← Back** in the card (or Backspace) returns
to where the camera was and what was selected before the jump, step by step. Esc closes the card and
clears the selection, but leaves the list open.

**Under the ground or up in the air.** Jumping to an object (search, a list row, F) keeps the camera at
least 300 units above the terrain, so an object below the surface is seen from above with its outline
showing through. When the selected object is entirely under the ground, or its bottom is more than 64
units over it, a dashed line runs from it to the surface with a label there (`▼ 284 under the ground`,
`▲ 120 above the ground`), and the details card has a **Height** row. If the selected object isn't drawn
with the current settings, the card says why (for example "**markers** is off in Show"); its outline
still shows where it is.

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
- **What counts as a marker.** Besides EditorIDs with "marker" and bases without bounds: idle and sound
  markers (`IDLM`, `SOUN`), and anything whose model is one of the CK's marker meshes
  (`meshes\markers\...`, `marker*.nif`, the dragon perches in `furniture\dragonfurniture`). That moves
  the Civil War spawn, range and melee markers and the dragon perches from objects to **markers**. They
  no longer count in clips, but keep the floating and ground checks (a spawn point in the air drops its
  NPCs).
- **Trees, plants, grass** have their own row in **Show**, apart from **rocks, cliffs, drifts**: `TREE`
  and `FLOR` bases and EditorIDs with tree, shrub, bush, fern, plant, grass, flower, thicket, ivy, vine,
  moss or mushroom. Each row is solid, see-through or hidden. The grass the game scatters from landscape
  textures isn't placed as objects, so it can't be shown.
- **Markers as the CK draws them.** A model with nothing visible is read again with its editor-only
  geometry, the shape the CK shows: `markerxheading.nif` (heading marker), `markerx.nif` (X-marker),
  the Civil War spawn and missile markers. Idle markers, lights and sound markers have no model in
  their record; they use the CK's `marker_idle.nif`, `marker_light.nif` and `marker_sound.nif`.
  These are drawn see-through and two-sided. With **markers in CK colours** (on by default) they take
  the CK's colours: idle blue, heading red, X-marker orange, light yellow, sound green, other markers
  purple. Turn it off to colour them by plugin like everything else. Show them with **markers** and
  **lights**.
- **Fallbacks.** A model that can't be found or read is drawn as its box. That happens when a mod points
  at a file that isn't there; the game can't load it either. A model with nothing visible (invisible
  chairs) draws nothing. Activators without a model are trigger volumes; they now count as
  "effects, volumes" and are hidden by default.
- **Actors** have no model of their own here (the game builds them from race, body and outfit), so they
  are drawn as figures in their plugin's colour. Actors with bounds about a person's size across get a
  standing figure about 133 units tall, scaled by the ref's scale, with a nose showing which way they
  face. Others (animals, monsters) get a four-legged figure filling their bounds, head forward.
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

## Severity

Not every clip is the same level of problem: an idle marker touching a firepit isn't two buildings
inside each other. Each object gets a class from its base type, EditorID and size:

- **structure:** doors, and statics, moveable statics and activators 256+ units across (houses, walls,
  roads, stairs, platforms);
- **furniture:** `FURN`: benches, crafting stations, beds;
- **natural:** rocks, cliffs, drifts, trees and plants, and things hung on or grown over others by
  design (icicles, cobwebs, ivy, banners);
- **marker:** idle markers (`IDLM`, such as AI Overhaul's), Civil War spawn and missile points, and
  anything else not drawn in game;
- **clutter:** everything else.

A clip's severity comes from the two classes and from its depth relative to the smaller object's
longest side, since 10 units into a cup is a lot and into a castle wall it is nothing:

| | structure | furniture | clutter | natural | marker |
|---|---|---|---|---|---|
| **structure** | high if 32+ deep and 5%+ of the smaller, else medium | high if 25%+, else medium | medium | medium if 64+ deep, else low | low |
| **furniture** | | medium | medium if 25%+, else low | medium | low |
| **clutter** | | | medium if 25%+, else low | low | low |
| **natural** | | | | low | low |

Anything in a door is high, unless the other side is natural. Ground changed by a later mod is high
for structure and furniture, medium for clutter and markers (a spawn point in the air drops its NPCs),
and medium for rocks and trees only from 64 units. Floating is medium for structure and furniture,
otherwise low: icicles, lights and wall pieces float by design. Moved by 2+ plugins is low: mostly
patches doing their job.

The page measures depths again on the real meshes, so a clip's severity can change when its mesh
depth comes in. The patch effort report scores only medium and high clips and ground changes; low
ones are counted on their own line. On 2026-12-09 at the Winterhold market, after the mesh check:
38 objects with a high problem, 72 medium, 16 more low. The same rules are in `wv/severity.py` and
`static/severity.js`; `tests/test_severity.py` checks that they agree.

## Floating and sunk: which mod's terrain did it

An object usually floats or sinks because a *later* mod changed the terrain under it, not because of
the mod that placed it. So for each object the ground is looked up twice:

- **as its plugin saw it:** per cell, the last `LAND` copy at or before the plugin that put the object
  there. That is the last plugin that moved it, or the one that placed it, or a later one that gave
  its base object a new model (a mod that replaces a building's mesh and reshapes the ground for it
  knew its own terrain);
- **as the game sees it:** the winning `LAND`.

Then, on the object's real mesh (all its vertices; the box when there is no mesh):

- **lifted:** the underside (the lowest point in each 32-unit column) touched the plugin's ground, and
  now hangs 24+ above the winning ground. An object sunk deep into the ground still stands in it after
  the ground drops, so a rock's newly visible base doesn't count;
- **sunk:** a part that was on or above the plugin's ground is now 24+ under the winning ground (64+
  for rocks, trees and drifts, which are meant to sit in the ground). A floor at ground level counts
  even over a deep foundation.

The plugins whose `LAND` copies after it change the height at the worst point are named, with how
much each raised or lowered it. Only objects where the ground under them moved 24 units or more are
measured, so a mod re-saving a cell with the same heights costs nothing.

Found on 2026-12-09:
- **Winterhold:** ClefJ's Winterhold lowers the ground under a vanilla pine (it hangs 38) and raises
  it over two destroyed vanilla farmhouses (sunk 33 and 36).
- **Whiterun (radius 8000):** Restored Whiterun Defences lowers the ground under vanilla Civil War
  siege spawn points (up to 469 in the air), a Landscape and Water Fixes road (377) and a vanilla
  road (133), and raises it over a scaffold.

The whole-object **floating** check now uses the mesh too: its lowest clearance over the winning
ground, with the box only as a first filter. Winterhold builds in about 0.9 s warm with these checks;
the first scene after a start takes about 1 s more while the mesh points are read.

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
- **Plugin names on objects** (on by default, grouped), in the plugin's colour. Initially disabled
  refs get their own labels, in red with a ✕ (`✕ ClefJ's Winterhold 12`). In Δ mode it adds what the
  plugin does to the object. Two ways:
  - **grouped** (the default): one name per plugin for its objects close together on screen (within
    150 pixels), at their middle, with how many (`ClefJ's Winterhold 42`). Zoom in and the groups split.
    Big groups win a crowded spot.
  - **each object:** one name per object, the 40 nearest the point the camera orbits.

  Overlapping labels are skipped either way.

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

### Marking a clip fine

Some clips are meant to be there: a post through a floor, a wall built into a rock. Press **fine** next
to a clip (in an object's details or in **List problems**) and it drops out of the problems, the counts
and the patch effort report. **hide clips marked fine** (under Problems, on by default) turns that off,
so marked clips show again with an **unmark** button.

- Marks are kept in `data\reviewed_<profile>.json` in the app folder, so they last between sessions and
  double as a record of what was checked. Each pair is stored by its two `Plugin.esp:ID` labels, with
  each ref's base and position at the time.
- **A mark lapses** when either ref changes base or moves more than 2 units: the clip is no longer the
  one you looked at, so it shows again.
- Two viewers on the same profile share the file; each re-reads it before changing it.

In the Winterhold market, ClefJ's Winterhold adds 742 refs, moves 177 vanilla refs and disables 87
(mostly vanilla clutter such as firewood piles, barrels and trees). Expanded Ruins only adds 75 there.

## Disable list

Refs collected for a patch to disable, kept apart from the selection, so one wrong click can't lose a
long pick.

- **Select several:** shift-click adds an object to the selection, or takes it out. **Shift-drag**
  draws a rectangle and adds every object whose middle is inside it; **alt-shift-drag** takes them out.
  The rectangle takes only objects drawn now and enabled at start, not markers, lights, effects or
  actors. It doesn't know what's hidden behind a wall, so look at the outlines before adding. To leave
  trees or rocks out, hide their row in **Show** first. A plain click or Esc starts over. The details
  card shows the last one picked.
- **Disable list** (top right of the view): **Add selected (n)** puts the selection in the list. The
  card also has **+ disable list**. Refs already disabled at start are skipped, since there is nothing
  for a patch to do, and so are refs already in the list.
- The list is grouped by winning plugin. Click a row to fly there; a row from another area (greyed, with
  its worldspace and grid) loads a scene around it. × removes a row, **Undo** takes back the last add,
  remove or clear (up to 30 steps), and **Clear** asks first.
- **Preview disabled** draws the area as if everything in the list were disabled at start. They become
  ghosts, or vanish with **draw as ghosts** off, and get the red ✕ name labels. Their clips and other
  problems go away, and so do clips other objects have with them. The status line gives the count of
  refs with a problem before and after (`43 → 37`). The window's border turns pink while it's on.
  Nothing is written anywhere. Objects resting on a previewed one don't start floating; the floating
  check is done on the server and doesn't know about the preview.
- Refs in the list get pink outlines in the view (**outline**). **Select these** selects the ones
  in the scene, and **Copy** gives `Plugin.esp:ID ; base · plugin · place` per line.
- Kept on disk for each MO2 profile, in `data\picklist_<profile>.json` in the app folder. Every change is
  written at once, so the list survives a reload, a scene change, a page refresh and a crash.
  Items are keyed by `Plugin.esp:ID`, so a load order change doesn't break them.

### For xEdit: writing the list for a patch

**For xEdit…** in the disable list window opens a panel. Pick the patch (any active plugin, or type a new
name), then **Check** shows what would be written, and **Write files** writes it.

- **One file per winning plugin**, in `xedit\lists\<patch>\<plugin>.txt` in the app folder (next to the script; **Open folder** opens it), so each
  run in xEdit adds one plugin's records and you can check it before the next. The winning plugin is
  the one the override is copied from, so its edits are kept; the patch needs it as a master.
- File format: the patch on the first line, then one `Plugin.esp:ID ; base · place` per ref. IDs name
  the plugin that placed the ref, so they don't depend on the load order and work for light plugins.
- **Left out, with the reason:** refs with an **enable parent** (the parent decides their state and the
  game ignores their own flag; disable the parent instead, or handle them in the CK), refs whose winning
  plugin loads **after** the patch (its override would lose), refs already off at start, and refs not
  found. Each file also lists the **new masters** the patch would gain.
- The viewer writes only these text files, never a plugin.

**The xEdit script** is in this repo: `xedit/hoskope - Disable refs into patch.pas`. Copy it into
SSEEdit's `Edit Scripts` folder. It has the same name as the older copy there, which it replaces; the
old one read load-order IDs from a fixed file, had the patch name built in, and also moved refs to
Z −30000 with PlayerRef as enable parent. To run it: load the plugins (the patch too, if it exists), right-click in the left pane, **Apply
Script**, pick the script, pick one file. **A new patch:** type a new name in the viewer's patch box; when
the script doesn't find it loaded, it offers to create it (as the CK does on its first save), with
`hoskope` as author. xEdit saves it into MO2's Overwrite; move it into a mod of its own and enable it. For
each ref it copies the winning record into the patch and sets **Initially Disabled**, nothing else, so
the refs stay where they are and visible in the CK. A ref the patch already overrides only gets the
flag. It skips refs with an enable parent and refs whose winner loads after the patch, and reports each
line (OK, DONE, SKIP with why). Save in xEdit; the viewer reloads by itself.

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
  - **ground changed under the other's objects**: one plugin's object hangs or is buried because the
    other changed the terrain after it (see "Floating and sunk"). Each counts as one thing to check;
    rocks and trees are listed but not scored;
  - floating refs, listed but not scored, since icicles and lights float by design.
- **Terrain** cells both edit, and what each changes.
- **Navmesh**: cells where both have navmeshes. That is CK work.
- **Existing patches**: plugins with both as masters, or with one as master that change the same fields
  of a shared record later. Also **other plugins editing their refs where they meet**, which catches
  spatial patches such as *Winterhold Smithy Ruins - ClefJ's Winterhold - Patch* (it moves one ClefJ's
  ref) and the lighting and LOS patches touching the same spot.

**Clips on the real meshes.** With real meshes on, the report re-checks its clip candidates on the
meshes in the page (in its own background worker), the same way as in the view. Pairs whose shapes
don't cross, or cross less than the depth, and pairs marked fine drop out; the hubs, the clip count and
the size are worked out again, and the report says how many of the box clips really cross. A pair where
either side has no mesh stays a box clip. On 2026-12-09, ER and ClefJ's Winterhold went from **large**
(53) to **medium** (27): 95 of 401 box clips cross. **Copy** puts the same line at the top of the text.

The open items add up to a rough size: **small** (score under 10), **medium** (under 40) or **large**.
Conflicts and clips count 1 each, a cell whose heights both change counts 3, and a cell where both
have navmesh counts 4. Click any line to jump to it; the report stays open.

## Reload when plugins are saved

The server notes the size and time of the profile's `plugins.txt`, `loadorder.txt` and `modlist.txt`
and of every active plugin. The page asks every 2.5 s whether any changed (about 20 ms). When one did,
and the file has been quiet for 2 s (the CK writes a plugin in several steps), it re-reads the load
order and rebuilds the scene with the camera and selection kept. The mods' file list is kept unless the
profile itself changed. On Winterhold the server side takes about 0.4 s, then the scene and its meshes
load as usual. Turn it off with **reload when plugins are saved**.

When following MO2, it also reads the profile MO2 has selected, from MO2's `ModOrganizer.ini` (the
portable one in the MO2 folder, or the instance in `%LOCALAPPDATA%\ModOrganizer` whose base directory is
the MO2 folder). Selecting another profile in MO2 switches the viewer to it. Marks of clips marked fine
are kept per profile.

## Navmesh

The Creation Kit shows only the navmesh that ends up loaded, the result of whatever plugins you have
open, and can't tell you which mod a navmesh comes from. The viewer can. **show navmesh** (under
Navmesh) draws every navmesh in the area just above the ground, in the colour of its plugin by the
**Colour by** choice, with its triangle edges. Hover one for its plugin, winner and size; click one for:

- its FormID and `Plugin:ID` to copy, its cell, the plugin that added it and the one whose copy wins;
- the whole chain of plugins that edit it, so you can see which mod's version the game uses;
- the navmeshes it lies on top of, each clickable.

Two checks run on the server:

- **Under the terrain** (red, drawn over everything so it shows through the ground): triangles whose
  three corners are all more than 16 units below the winning terrain. Actors can't reach them. This
  happens when a later mod raises the landscape over someone else's navmesh. A navmesh that is
  *entirely* under the ground is listed as **sunk**: that is usually deliberate, since deleting a vanilla
  navmesh crashes the game, so mods drop it far below the world instead (ClefJ's Winterhold sinks three
  vanilla navmeshes in cell 27,24 about 19,000 units down).
- **On top of another navmesh** (magenta): a triangle whose middle lies inside another navmesh's
  triangle at about the same height (within 40 units), so two mods navmeshed the same ground. At
  Winterhold, a vanilla navmesh in 26,26 overlaps WinterholdDestruction's by one triangle.

**List navmeshes** lists the partly buried ones, the overlapping ones and the sunk ones, then how many
each plugin adds, and every navmesh a mod adds or whose vanilla copy a mod edits. On Winterhold (radius
4000): 68 navmeshes, 6,703 triangles, about 250 KB added to the scene.

## Read-only

The viewer reads the MO2 profile, the plugins and the esp toolkit's index. It writes only its cache: the
LAND and NAVM cell map, the mesh cache, the mods' file list and the clips marked fine, all in
`F:\ClaudeTemp\world-viewer`. It refuses a cache location on C: or inside the MO2 or game
folders. Paths can be overridden with `WV_ESP_TOOLS` (the esp toolkit) and `WV_CACHE`. The toolkit's own
variables (`ESP_MO2_BASE`, `ESP_MO2_PROFILE`, …) choose the load order.

## Bounds and their limits

- A box is the base object's `OBND` × the ref's `XSCL`, rotated as `Rz(−z)·Ry(−y)·Rx(−x)`, the same
  convention as the clip check of 2026-12-08.
- **Placeholder cubes.** Update.esm replaced the `OBND` of many landscape statics (roads, cliffs, snow
  drifts) with a cube; RoadStraight01Snow, a flat road, becomes ±653 on every axis. The game doesn't
  draw from `OBND`, so nobody notices in game, but it ruins box checks. When the winning `OBND` is such
  a cube and an earlier copy of the base has real bounds, the viewer uses the latest real one.
- The server's clip check uses boxes as **candidates**; the page then checks them on the real meshes
  (see "Clips on the real meshes"). The floating and sunk checks use the meshes on the server.
- Bases without bounds (markers, most lights) are drawn as 24-unit cubes in box mode, and as their CK
  marker meshes in mesh mode. They are hidden by default.

## Tests

```powershell
python tests/test_stage1.py
python tests/test_report.py
python tests/test_offdiff.py
python tests/test_meshes.py
node tests/test_meshclip.mjs
python tests/test_autoreload.py
python tests/test_navmesh.py
python tests/test_ground.py
python tests/test_severity.py
python tests/test_picklist.py
python tests/test_handoff.py
```

These run against the live load order (the profile selected in MO2, as the viewer follows it) and are pinned to the Winterhold findings checked by hand on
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
`test_autoreload.py` fakes saved files and checks that a change is seen, reported as settling while
new, and cleared after a reload. `test_severity.py` checks the classes and severities on known cases (an idle marker in a firepit is
low; two buildings 120 into each other is high; an anvil in a wall is high), then runs the page's copy
in Node on 1,500 cases and checks that it gives the same answers. `test_ground.py` runs the floating and sunk check on made-up terrain with known answers (a post left
hanging, a deep pillar that isn't, a floor buried, the right plugin blamed), then checks the Winterhold
pine and farmhouses. The stage 1 and report tests use `Plugin.esp:ID` labels, so a load order change
doesn't break them, and follow whether the ER + ClefJ's patch is active. `test_navmesh.py` parses a made-up navmesh record and checks the
Winterhold navmesh findings: the three vanilla navmeshes ClefJ's sinks in 27,24, and the overlap in 26,26.
`test_picklist.py` checks the disable list store on a temporary folder: duplicates skipped, remove,
clear, undo, one file per profile, a damaged file read as empty. `test_handoff.py` plans and writes the
xEdit files for refs at Winterhold: one file per winning plugin, a child of an enable parent left out with
its parent, a disabled ref and a missing one left out, a patch early in the load order losing, new
masters for a new patch, and the files read back the way the script reads them.

## Files

- `viewer.py`: command line and HTTP server (localhost, single-threaded)
- `wv/scene.py`: refs, boxes, start states, problems, details, search
- `wv/report.py`: the patch effort report
- `wv/navmesh.py`: NAVM geometry, and the buried and overlap checks
- `wv/ground.py`: floating and sunk objects on their meshes, and which plugin's terrain did it
- `wv/severity.py`, `static/severity.js`: object classes and problem severity (the same rules twice)
- `wv/markers.py`: what counts as a marker, for drawing, see-through meshes and severity, in one place
- `wv/reviewed.py`: clips marked fine (`data\reviewed_<profile>.json`)
- `wv/picklist.py`: the disable list (`data\picklist_<profile>.json`), with undo
- `wv/userfiles.py`: where your own files go (`data\`, `xedit\lists\`)
- `wv/handoff.py`: the disable list as ID files for xEdit, with the checks
- `xedit/hoskope - Disable refs into patch.pas`: the xEdit script that reads them
- `tests/`: `test_stage1.py`, `test_report.py`, `test_offdiff.py`, `test_meshes.py` (all against the
  live load order), `test_meshclip.mjs` (Node, no game data), `test_autoreload.py` (fake files), `test_navmesh.py`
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
