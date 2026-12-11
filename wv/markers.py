"""What counts as a marker: every rule in one place, so they change together. No game access.

Three questions use these rules, and their lists differ on purpose:

1. Is the base drawn and counted as a marker (scene.py, World.base and the scene's refs)?
   Its EditorID has "marker" in it, or it has no bounds; or it is an idle or sound marker (TYPES), or its
   model is one of the CK's marker meshes (is_marker_model). The last two keep the floating and ground
   checks they had as objects (a spawn point in the air drops its NPCs) but leave the clip checks.
2. Does the page draw its mesh see-through, as the CK does (meshes.py)? Only the CK's own marker meshes
   at the top of meshes\\ (is_ck_marker_mesh), and meshes with editor-only geometry.
3. Does a clip with it matter (severity.py)? Wider: spawn points, triggers and other things the game
   doesn't draw also rate as markers (SEVERITY_TYPES, SEVERITY_WORDS), though they are drawn as objects.
"""

# 1. drawn and counted as a marker
KIND_WORDS = ("marker",)                 # in the base's EditorID
TYPES = ("IDLM", "SOUN")                 # base types that are markers whatever their EditorID says
MODEL_DIRS = ("\\markers\\", "\\dragonfurniture\\")   # Civil War spawn and missile markers, dragon perches


def is_marker_model(m):
    r"""A model the CK draws as a marker: meshes\markers\..., meshes\marker*.nif, dragon perches."""
    low = m.lower()
    return any(d in low for d in MODEL_DIRS) or low.rsplit("\\", 1)[-1].startswith("marker")


# 2. drawn see-through
def is_ck_marker_mesh(p):
    r"""The CK's own marker meshes: meshes\marker*.nif at the top (marker_idle, markerxheading, ...).
    p: a normalised path ('meshes\\...', see assets.norm)."""
    return p.count("\\") == 1 and p.split("\\")[1].startswith("marker")


# 3. rated as a marker for severity
SEVERITY_TYPES = {"IDLM", "SOUN", "TXST", "SPEL", "HAZD", "EXPL", "PROJ", "ASPC", "IDLE"}
SEVERITY_WORDS = ("marker", "spawn", "standhere", "missile", "meleewide", "trigger", "xmarker")
