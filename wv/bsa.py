"""Read Skyrim SE archives (BSA version 105): file list and file contents. Read-only."""
import struct
import zlib

from . import lz4

ARCH_DIR_NAMES = 0x1
ARCH_FILE_NAMES = 0x2
ARCH_COMPRESSED = 0x4
ARCH_EMBED_NAMES = 0x100
SIZE_TOGGLE = 0x40000000


class Archive:
    def __init__(self, path):
        self.path = path
        self.files = {}  # lower-case "folder\name" -> (offset, size, compressed)
        with open(path, "rb") as f:
            head = f.read(36)
            magic, version, off, self.flags, nfold, nfile, foldlen, filelen, _ = struct.unpack("<4sIIIIIIII", head)
            if magic != b"BSA\0" or version not in (104, 105):
                raise ValueError(f"{path}: not a Skyrim archive")
            rec = 24 if version == 105 else 16
            folders = []
            for _ in range(nfold):
                r = f.read(rec)
                count = struct.unpack_from("<I", r, 8)[0]
                folders.append(count)
            entries = []
            for count in folders:
                name = ""
                if self.flags & ARCH_DIR_NAMES:
                    n = f.read(1)[0]
                    name = f.read(n).rstrip(b"\0").decode("cp1252", "replace")
                for _ in range(count):
                    _, size, foff = struct.unpack("<QII", f.read(16))
                    entries.append((name, size, foff))
            names = f.read(filelen).split(b"\0") if self.flags & ARCH_FILE_NAMES else []
        default = bool(self.flags & ARCH_COMPRESSED)
        for i, (folder, size, foff) in enumerate(entries):
            fname = names[i].decode("cp1252", "replace") if i < len(names) else f"#{i}"
            comp = default ^ bool(size & SIZE_TOGGLE)
            key = (folder + "\\" + fname).lower().replace("/", "\\")
            self.files[key] = (foff, size & 0x3FFFFFFF, comp)
        self.version = version

    def __contains__(self, name):
        return name in self.files

    def read(self, name):
        foff, size, comp = self.files[name]
        with open(self.path, "rb") as f:
            f.seek(foff)
            data = f.read(size)
        i = 0
        if self.flags & ARCH_EMBED_NAMES:
            i = 1 + data[0]
        if not comp:
            return data[i:]
        # The first four bytes give the original size.
        body = data[i + 4:]
        if self.version == 105:
            return lz4.decompress_frame(body)
        return zlib.decompress(body)
