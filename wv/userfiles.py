"""Folders for your own files, kept in the app (git-ignored): data/ and xedit/lists/. No game access."""
import os
import shutil

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(APP_DIR, "data")                 # disable lists, clips marked fine, per profile
LISTS_DIR = os.path.join(APP_DIR, "xedit", "lists")     # ID files for the xEdit script, next to it


def app_dir(path):
    """A folder of the app for your own files, made if missing."""
    os.makedirs(path, exist_ok=True)
    return path


def moved_from(old_dir, new_path):
    """Copy a file kept in the cache before 2026-12-11 to its place in the app, once (the old one stays)."""
    old = os.path.join(old_dir, os.path.basename(new_path)) if old_dir else None
    if old and not os.path.exists(new_path) and os.path.isfile(old):
        shutil.copy2(old, new_path)
