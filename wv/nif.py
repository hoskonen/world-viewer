"""Read the visible triangles of a Skyrim NIF (SE meshes; old NiTriShape meshes too).

Only what the viewer draws: positions and triangles of every visible shape, in the model's space
(node transforms applied, the root's own transform left out as the game replaces it with the ref's).
Collision (Havok) is not read.
"""
import struct

NODE_TYPES = {
    "NiNode", "BSFadeNode", "BSLeafAnimNode", "BSTreeNode", "BSMultiBoundNode", "BSOrderedNode",
    "BSValueNode", "BSRangeNode", "BSDamageStage", "BSBlastNode", "BSDebrisNode", "NiBillboardNode",
    "NiSwitchNode", "NiLODNode", "NiSortAdjustNode", "BSMasterParticleSystem", "NiBone", "BSFaceGenNiNode",
}
TRI_SHAPES = {"BSTriShape", "BSSubIndexTriShape", "BSMeshLODTriShape", "BSDynamicTriShape"}
OLD_SHAPES = {"NiTriShape"}
SKIP_NAMES = ("editormarker", "markerx", "collision")
IDENT = ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))


class NifError(ValueError):
    pass


class _Nif:
    def __init__(self, data):
        self.d = data
        nl = data.find(b"\n")
        if nl < 0 or not data.startswith(b"Gamebryo File Format"):
            raise NifError("not a NIF")
        i = nl + 1
        self.version, _, self.user, nblocks = struct.unpack_from("<IBII", data, i)
        i += 13
        if self.version != 0x14020007:
            raise NifError(f"unsupported NIF version {self.version:#x}")
        self.bsver, = struct.unpack_from("<I", data, i)
        i += 4
        for _ in range(3):  # author, process script, export script
            i += 1 + data[i]
        if self.bsver > 130:
            raise NifError(f"unsupported NIF (Fallout 4/76, bs version {self.bsver})")
        ntypes, = struct.unpack_from("<H", data, i)
        i += 2
        types = []
        for _ in range(ntypes):
            n, = struct.unpack_from("<I", data, i)
            types.append(data[i + 4:i + 4 + n].decode("latin-1"))
            i += 4 + n
        idx = struct.unpack_from(f"<{nblocks}H", data, i)
        i += 2 * nblocks
        sizes = struct.unpack_from(f"<{nblocks}I", data, i)
        i += 4 * nblocks
        nstr, _ = struct.unpack_from("<II", data, i)
        i += 8
        self.strings = []
        for _ in range(nstr):
            n, = struct.unpack_from("<I", data, i)
            self.strings.append(data[i + 4:i + 4 + n].decode("latin-1"))
            i += 4 + n
        ngroups, = struct.unpack_from("<I", data, i)
        i += 4 + 4 * ngroups
        self.blocks = []  # (type, start, end)
        for t, s in zip(idx, sizes):
            self.blocks.append((types[t & 0x7FFF], i, i + s))
            i += s

    def name(self, si):
        return self.strings[si] if 0 <= si < len(self.strings) else ""

    def av(self, start):
        """NiObjectNET + NiAVObject: (name, flags, translation, rotation, scale, offset after)."""
        d = self.d
        si, nextra = struct.unpack_from("<iI", d, start)
        i = start + 8 + 4 * nextra + 4  # extra data refs, controller
        flags, = struct.unpack_from("<I", d, i)
        i += 4
        t = struct.unpack_from("<3f", d, i)
        m = struct.unpack_from("<9f", d, i + 12)
        s, = struct.unpack_from("<f", d, i + 48)
        i += 52 + 4  # collision object ref
        rot = (m[0:3], m[3:6], m[6:9])
        return self.name(si), flags, t, rot, s, i


def _compose(parent, local):
    """Transforms as (R, t, s); world = parent applied after local."""
    pr, pt, ps = parent
    lr, lt, ls = local
    r = tuple(tuple(sum(pr[i][k] * lr[k][j] for k in range(3)) for j in range(3)) for i in range(3))
    t = tuple(pt[i] + ps * sum(pr[i][k] * lt[k] for k in range(3)) for i in range(3))
    return r, t, ps * ls


def read(data, editor=False):
    """(positions [x, y, z, ...], triangles [a, b, c, ...]) of the visible geometry. editor: also the
    editor-only marker geometry, for marker meshes the CK draws (marker_idle.nif, markerxheading.nif)."""
    nif = _Nif(data)
    pos, tris = [], []
    if not nif.blocks:
        return pos, tris
    seen = set()

    def visit(bi, xf, root):
        if bi < 0 or bi >= len(nif.blocks) or bi in seen:
            return
        seen.add(bi)
        typ, start, end = nif.blocks[bi]
        if typ not in NODE_TYPES and typ not in TRI_SHAPES and typ not in OLD_SHAPES:
            return
        name, flags, t, r, s, i = nif.av(start)
        skip = ("collision",) if editor else SKIP_NAMES
        if (flags & 1 and not editor) or any(w in name.lower() for w in skip):
            return  # hidden, or an editor-only marker
        here = xf if root else _compose(xf, (r, t, s))
        if typ in NODE_TYPES:
            n, = struct.unpack_from("<I", nif.d, i)
            for c in struct.unpack_from(f"<{n}i", nif.d, i + 4):
                visit(c, here, False)
            return
        if typ in TRI_SHAPES:
            v, f = _bstrishape(nif, i, end)
        else:
            ref, = struct.unpack_from("<i", nif.d, i)
            v, f = _old_shape(nif, ref)
        if not v or not f:
            return
        base = len(pos) // 3
        (r0, r1, r2), (tx, ty, tz), sc = here
        for j in range(0, len(v), 3):
            x, y, z = v[j] * sc, v[j + 1] * sc, v[j + 2] * sc
            pos.extend((r0[0] * x + r0[1] * y + r0[2] * z + tx,
                    r1[0] * x + r1[1] * y + r1[2] * z + ty,
                    r2[0] * x + r2[1] * y + r2[2] * z + tz))
        tris.extend(base + k for k in f)

    visit(0, (IDENT, (0.0, 0.0, 0.0), 1.0), True)
    return pos, tris


def _bstrishape(nif, i, end):
    d = nif.d
    i += 16 + 12  # bounding sphere; skin, shader and alpha property refs
    desc, = struct.unpack_from("<Q", d, i)
    i += 8
    ntri, nvert, size = struct.unpack_from("<HHI", d, i)
    i += 8
    if not size or not nvert:
        return None, None  # skinned or dynamic: no static vertex data
    vsize = (desc & 0xF) * 4
    attrs = desc >> 44
    if not attrs & 0x1 or vsize < 12:
        return None, None
    pos = []
    for k in range(nvert):
        pos += struct.unpack_from("<3f", d, i + k * vsize)
    i += nvert * vsize
    if i + ntri * 6 > end:
        raise NifError("triangle data past the end of a block")
    return pos, list(struct.unpack_from(f"<{ntri * 3}H", d, i))


def _old_shape(nif, ref):
    if ref < 0 or ref >= len(nif.blocks):
        return None, None
    typ, start, end = nif.blocks[ref]
    if typ != "NiTriShapeData":
        return None, None
    d = nif.d
    nvert, = struct.unpack_from("<H", d, start + 4)
    has_v = d[start + 8]
    if not has_v or not nvert:
        return None, None
    pos = list(struct.unpack_from(f"<{nvert * 3}f", d, start + 9))
    # The triangles sit at the end of the block, before the match groups; the fields in between
    # vary by game version, so find them from the end: N, 3N, has-triangles, N triangles, 0 groups.
    e = end - 2
    if struct.unpack_from("<H", d, e)[0] != 0:
        return None, None
    for n in range(min((e - start) // 6, 65535), 0, -1):
        t0 = e - 6 * n
        p = t0 - 7
        if p < start + 9:
            continue
        cnt, pts, has = struct.unpack_from("<HIB", d, p)
        if cnt == n and pts == 3 * n and has == 1:
            return pos, list(struct.unpack_from(f"<{n * 3}H", d, t0))
    return None, None
