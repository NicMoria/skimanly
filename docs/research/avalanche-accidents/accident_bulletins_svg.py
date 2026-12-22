"""Read the vector drawings of an SLF bulletin PDF page (maps, aspect roses, outlined digits). Needs poppler's pdftocairo."""
import re
import subprocess
import xml.etree.ElementTree as ET

import numpy as np

NS = "{http://www.w3.org/2000/svg}"
HREF = "{http://www.w3.org/1999/xlink}href"
NUM = re.compile(r"[MLCZ]|-?\d+(?:\.\d+)?(?:e-?\d+)?")


def _matrix(s):
    if not s:
        return np.eye(3)
    v = [float(x) for x in re.findall(r"-?[\d.]+(?:e-?\d+)?", s)]
    if s.startswith("translate"):
        return np.array([[1, 0, v[0]], [0, 1, v[1] if len(v) > 1 else 0], [0, 0, 1.0]])
    a, b, c, d, e, f = v
    return np.array([[a, c, e], [b, d, f], [0, 0, 1.0]])


def _subpaths(d):
    """Path string to a list of (n,2) arrays; curves are reduced to their end points plus the midpoint."""
    out, cur, tok, i, op = [], [], NUM.findall(d), 0, None
    while i < len(tok):
        t = tok[i]
        if t in "MLCZ":
            op = t
            i += 1
            if op == "Z":
                if len(cur) > 1:
                    out.append(cur)
                cur = []
            continue
        if op == "M":
            if len(cur) > 1:
                out.append(cur)
            cur = [(float(tok[i]), float(tok[i + 1]))]
            i += 2
            op = "L"
        elif op == "L":
            cur.append((float(tok[i]), float(tok[i + 1])))
            i += 2
        elif op == "C":
            p = [float(x) for x in tok[i:i + 6]]
            if cur:
                x0, y0 = cur[-1]
                cur.append(((x0 + 3 * p[0] + 3 * p[2] + p[4]) / 8, (y0 + 3 * p[1] + 3 * p[3] + p[5]) / 8))
            cur.append((p[4], p[5]))
            i += 6
    if len(cur) > 1:
        out.append(cur)
    return [np.array(c) for c in out]


def _rgb(s):
    if not s or s == "none":
        return None
    v = re.findall(r"[\d.]+", s)
    return tuple(int(round(float(x) * 2.55)) for x in v[:3]) if len(v) >= 3 else None


def _shape_key(d):
    """Translation- and scale-free signature of an outline, so the same letter always gets the same key."""
    subs = _subpaths(d)
    if not subs:
        return None
    p = np.concatenate(subs)
    lo, h = p.min(0), np.ptp(p[:, 1])
    if h <= 0:
        return None
    return ";".join(f"{x:.1f},{y:.1f}" for s in subs for x, y in (s - lo) / h)


class Page:
    """paths: dicts with fill, stroke, width (page units), subs (page coordinates), d (raw). glyphs: (x, y, path, fill)."""

    def __init__(self, pdf, page):
        raw = subprocess.run(["pdftocairo", "-svg", "-f", str(page), "-l", str(page), str(pdf), "-"],
                             capture_output=True, check=True).stdout
        root = ET.fromstring(raw)
        self.w, self.h = (float(x) for x in root.get("viewBox").split()[2:])
        self.paths, self.glyphs, self.images = [], [], []
        self._sym = {}
        for g in root.iter(NS + "g"):
            if (g.get("id") or "").startswith("glyph"):
                p = g.find(NS + "path")
                self._sym[g.get("id")] = p.get("d") if p is not None else ""
        self._walk(root, np.eye(3), None)

    def _walk(self, node, m, fill):
        for e in node:
            tag = e.tag.replace(NS, "")
            if tag == "defs" or tag == "clipPath":
                continue
            t = m @ _matrix(e.get("transform"))
            f = _rgb(e.get("fill")) if e.get("fill") else fill
            if tag == "path":
                scale = abs(np.linalg.det(t[:2, :2])) ** 0.5
                subs = [s @ t[:2, :2].T + t[:2, 2] for s in _subpaths(e.get("d") or "")]
                if subs:
                    self.paths.append({"fill": f if e.get("fill") != "none" else None, "stroke": _rgb(e.get("stroke")),
                                       "width": float(e.get("stroke-width") or 0) * scale, "subs": subs, "d": e.get("d")})
            elif tag == "use":
                ref = (e.get(HREF) or "")[1:]
                if ref in self._sym:
                    x, y = (
                        t @ np.array([float(e.get("x") or 0), float(e.get("y") or 0), 1.0]))[:2]
                    self.glyphs.append((x, y, self._sym[ref], f))
            else:
                self._walk(e, t, f)


def bbox(p):
    a = np.concatenate(p["subs"])
    return (*a.min(0), *a.max(0))


def area(s):
    x, y = s[:, 0], s[:, 1]
    return abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))) / 2


def inside(pt, subs):
    """Even-odd point-in-polygon over all rings."""
    hit = False
    for s in subs:
        x1, y1 = s[:, 0], s[:, 1]
        x2, y2 = np.roll(x1, -1), np.roll(y1, -1)
        c = (y1 > pt[1]) != (y2 > pt[1])
        with np.errstate(divide="ignore", invalid="ignore"):
            hit ^= bool(np.count_nonzero(c & (pt[0] < (x2 - x1) * (pt[1] - y1) / (y2 - y1) + x1)) % 2)
    return hit
