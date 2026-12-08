"""LZ4 frame decompression for Skyrim SE archives.

Uses the lz4 package when it is installed; otherwise a small pure-Python decoder.
Each mesh is decoded once and then cached, so the slower path is acceptable.
"""
import struct

try:
    import lz4.frame as _lz4frame
except ImportError:  # pragma: no cover - depends on the machine
    _lz4frame = None

FRAME_MAGIC = 0x184D2204


def _block(src, out):
    """Decode one LZ4 block from src, appending to out (which holds earlier history)."""
    i, n = 0, len(src)
    while i < n:
        token = src[i]
        i += 1
        lit = token >> 4
        if lit == 15:
            while True:
                b = src[i]
                i += 1
                lit += b
                if b != 255:
                    break
        out += src[i:i + lit]
        i += lit
        if i >= n:  # the last sequence has literals only
            break
        off = src[i] | (src[i + 1] << 8)
        i += 2
        ml = token & 15
        if ml == 15:
            while True:
                b = src[i]
                i += 1
                ml += b
                if b != 255:
                    break
        ml += 4
        start = len(out) - off
        if off >= ml:
            out += out[start:start + ml]
        else:  # overlapping copy: repeat the pattern
            pat = bytes(out[start:])
            reps, rest = divmod(ml, off)
            out += pat * reps + pat[:rest]


def decompress_frame(data):
    if _lz4frame is not None:
        return _lz4frame.decompress(data)
    magic, = struct.unpack_from("<I", data, 0)
    if magic != FRAME_MAGIC:
        raise ValueError("not an LZ4 frame")
    flg = data[4]
    i = 6
    if flg & 0x08:
        i += 8  # content size
    if flg & 0x01:
        i += 4  # dictionary id
    i += 1  # header checksum
    block_sum = 4 if flg & 0x10 else 0
    out = bytearray()
    while True:
        size, = struct.unpack_from("<I", data, i)
        i += 4
        if size == 0:
            break
        raw = size & 0x80000000
        size &= 0x7FFFFFFF
        chunk = data[i:i + size]
        i += size + block_sum
        if raw:
            out += chunk
        else:
            _block(chunk, out)
    return bytes(out)
