"""How much a problem matters: high, medium or low.

Not every clip is the same level of problem. An idle marker touching a firepit isn't two buildings inside
each other. Each object gets a class, from its base type, EditorID and size:

- structure: doors, and statics at least STRUCTURE_SIZE across (houses, walls, roads, stairs, platforms);
- furniture: FURN (benches, crafting stations, beds): something an NPC or the player uses;
- natural: rocks, cliffs, drifts, trees, plants (the scene's "nat" flag), and things hung on or grown
  over others by design (icicles, cobwebs, ivy, banners);
- marker: idle markers (IDLM), spawn and AI points, and anything else that isn't drawn in game;
- clutter: everything else (barrels, crates, small statics, containers, lights with a model).

A clip's severity comes from the two classes and from how deep it goes relative to the smaller of the
two objects: 10 units into a cup is a lot, into a castle wall it is nothing.

static/severity.js has the same rules for the page, which re-measures depths on the real meshes;
tests/test_severity.py checks that both give the same answers.
"""
HIGH, MEDIUM, LOW = 3, 2, 1
NAMES = {HIGH: "high", MEDIUM: "medium", LOW: "low"}

STRUCTURE_SIZE = 256.0   # a static this big along its longest side is part of the architecture
MARKER_TYPES = {"IDLM", "SOUN", "TXST", "SPEL", "HAZD", "EXPL", "PROJ", "ASPC", "IDLE"}
MARKER_WORDS = ("marker", "spawn", "standhere", "missile", "meleewide", "trigger", "xmarker")
STRUCTURE_TYPES = {"DOOR"}
# hung on or grown over other things by design: ranks like rocks and trees
ATTACHED_WORDS = ("icicle", "cobweb", "ivy", "vine", "moss", "banner", "hangingmoss", "roots")

# depth relative to the smaller object's longest side
REL_DEEP = 0.25     # a quarter of it is inside the other
REL_SOME = 0.05


def classify(bt, edid, kind, natural, half):
    """Class of an object: bt base type, edid base EditorID, kind from the scene, natural flag, half
    extents (world units)."""
    low = (edid or "").lower()
    if kind in ("marker", "fx") or bt in MARKER_TYPES or any(w in low for w in MARKER_WORDS):
        return "marker"
    if natural or any(w in low for w in ATTACHED_WORDS):
        return "natural"
    if bt in STRUCTURE_TYPES:
        return "structure"
    if bt == "FURN":
        return "furniture"
    if bt in ("STAT", "MSTT", "ACTI") and 2 * max(half) >= STRUCTURE_SIZE:
        return "structure"
    return "clutter"


def clip(ca, cb, depth, size_a, size_b, door=False):
    """Severity of a clip between classes ca and cb. size_*: longest side of each object. door: one side
    is a door (anything in a door blocks it)."""
    a, b = sorted((ca, cb))
    rel = depth / max(min(size_a, size_b), 1.0)
    if "marker" in (a, b):
        return LOW
    if door and "natural" not in (a, b):
        return HIGH
    pair = (a, b)
    if pair == ("natural", "natural") or pair == ("clutter", "natural"):
        return LOW
    if pair == ("furniture", "natural"):
        return MEDIUM
    if pair == ("natural", "structure"):
        return MEDIUM if depth >= 64 else LOW
    if pair == ("clutter", "clutter") or pair == ("clutter", "furniture"):
        return MEDIUM if rel >= REL_DEEP else LOW
    if pair == ("clutter", "structure"):
        return MEDIUM
    if pair == ("furniture", "structure"):
        return HIGH if rel >= REL_DEEP else MEDIUM
    if pair == ("furniture", "furniture"):
        return MEDIUM
    if pair == ("structure", "structure"):
        return HIGH if depth >= 32 and rel >= REL_SOME else MEDIUM
    return MEDIUM


def ground(cls, amount):
    """Severity of an object left hanging or buried by a later plugin's terrain (amount in units)."""
    if cls in ("structure", "furniture"):
        return HIGH
    if cls in ("clutter", "marker"):
        return MEDIUM   # a spawn point in the air drops its NPCs
    return MEDIUM if amount >= 64 else LOW


def floating(cls):
    """Severity of a whole object above the ground with nothing under it. Icicles, lights and wall pieces
    float by design, so only structure and furniture rate higher."""
    return MEDIUM if cls in ("structure", "furniture") else LOW


def size(half):
    return 2 * max(half)
