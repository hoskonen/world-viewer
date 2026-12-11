"""Paths, and access to the esp toolkit (Ancestries-Codex/tools/esp), which does all plugin reading.

Override with environment variables:
  WV_ESP_TOOLS  folder of the esp toolkit
  WV_CACHE      cache folder (mesh, terrain and cell maps: rebuildable); never inside the MO2 folder or on C:

Your own work lives in the app folder, not the cache (both git-ignored; see userfiles.py):
  data/          disable lists and clips marked fine, per MO2 profile
  xedit/lists/   the ID files written for the xEdit script, next to the script
The esp toolkit's own variables (ESP_MO2_BASE, ESP_MO2_PROFILE, ...) choose the load order.
"""
import os
import sys

ESP_TOOLS = os.environ.get("WV_ESP_TOOLS", r"F:\Modding\Skyrim\Ancestries-Codex\tools\esp")
CACHE_DIR = os.environ.get("WV_CACHE", r"F:\ClaudeTemp\world-viewer")

if not os.path.isfile(os.path.join(ESP_TOOLS, "index.py")):
    sys.exit(f"esp toolkit not found at {ESP_TOOLS} (set WV_ESP_TOOLS)")
sys.path.insert(0, ESP_TOOLS)

import config  # noqa: E402  (esp toolkit)
import espfile  # noqa: E402
import placed  # noqa: E402
from index import Index, NotFound  # noqa: E402
import esp as esp_cli  # noqa: E402  (for compare(): what each copy of a record changed)


def check_cache_dir():
    """The viewer writes nothing but its cache; refuse a cache location in the game setup or on C:."""
    d = os.path.abspath(CACHE_DIR)
    low = d.lower()
    if low.startswith("c:"):
        sys.exit(f"cache folder must not be on C: ({d})")
    for bad in (config.MO2_BASE, config.GAME_DATA):
        b = os.path.abspath(bad).lower()
        if low == b or low.startswith(b + os.sep):
            sys.exit(f"cache folder must not be inside {bad}")
    os.makedirs(d, exist_ok=True)
    return d


# Plugins that count as the base game when deciding whether anyone "really" edits a ref.
VANILLA_LAST_POS = 4          # Skyrim, Update, Dawnguard, HearthFires, Dragonborn
TAMRIEL = ("skyrim.esm", 0x3C)
PARKED_Z = -20000.0          # below this a ref is parked: xEdit's "undelete and disable" moves refs to z = -30000
PLAYER = ("skyrim.esm", 0x14)  # PlayerRef: not in the placement cache, always enabled


def generated():
    return {g.lower() for g in config.GENERATED_PLUGINS}

__all__ = ["config", "espfile", "placed", "Index", "NotFound", "esp_cli"]
