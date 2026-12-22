"""Parse the "region" bulletins (PDF, late 2012 to October 2023): danger areas A, B, C... each with a small map.

parse(pdf) -> [{name, level, sub, page, y, sections: [{title, probs, elev, below, aspects, text}]}]
region_at(pdf, areas, lon, lat) -> names of the areas whose small map is coloured at that point
"""
import re
import subprocess
import xml.etree.ElementTree as ET

import numpy as np

from accident_bulletins_svg import Page, bbox

LEVELS = {"gering": 1, "mässig": 2, "erheblich": 3, "gross": 4, "sehr gross": 5}
COLOURS = {1: (204, 255, 102), 2: (255, 255, 0), 3: (255, 153, 0), 4: (255, 0, 0), 5: (128, 0, 0)}
SECTORS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
# outlined digits: (holes, points of the outer ring) -> character
DIGIT = {(1, 25): "0", (0, 13): "1", (0, 40): "2", (0, 58): "3", (0, 38): "5", (1, 11): "4", (1, 38): "6", (2, 33): "8", (0, 45): "m"}
PX = 300 / 72


def lines(pdf):
    """[{page, top, left, w, size, bold, text}] in reading order per page."""
    raw = subprocess.run(["pdftohtml", "-xml", "-i", "-stdout", "-zoom", "1", str(pdf)], capture_output=True, check=True).stdout
    raw = re.sub(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]", b"", raw)
    out, size = [], {}
    for page in ET.fromstring(raw).iter("page"):
        for f in page.iter("fontspec"):
            size[f.get("id")] = int(f.get("size"))
        rows = []
        for t in page.iter("text"):
            text = " ".join("".join(t.itertext()).split())
            if text:
                rows.append({"page": int(page.get("number")), "top": int(t.get("top")), "left": int(t.get("left")),
                             "w": int(t.get("width")), "h": int(t.get("height")), "size": size.get(t.get("font"), 0),
                             "bold": t.find("b") is not None, "text": text})
        out += sorted(rows, key=lambda r: (r["top"], r["left"]))
    return out


def digits(path):
    """Characters of an outlined "2200m". None when it is not such a text; '?' for an unknown shape."""
    out = []
    for s in sorted(path["subs"], key=lambda s: s[:, 0].min()):
        if out and s[:, 0].max() <= out[-1][1] + 0.05:
            out[-1][2] += 1
        else:
            out.append([len(s), s[:, 0].max(), 0])
    txt = "".join(DIGIT.get((h, n), "?") for n, _, h in out)
    return txt if txt.endswith("m") and 4 <= len(txt) <= 5 else None


def roses(page):
    """Aspect roses: [{x, y, aspects, elev, below}]. The later drawing wins where a rose is painted twice."""
    wedges = []
    for q in page.paths:
        if q["fill"] in ((0, 0, 0), (255, 255, 255)) and q["stroke"] and max(abs(c - 171) for c in q["stroke"]) < 8 \
                and len(q["subs"]) == 1 and 4 <= len(q["subs"][0]) <= 5:
            wedges.append((q["subs"][0], q["fill"] == (0, 0, 0)))
    groups = []
    for pts, black in wedges:
        c = pts.mean(0)
        for g in groups:
            if np.hypot(*(g["pts"][0].mean(0) - c)) < 1.3 * max(np.ptp(pts, 0).max(), 5) * 1.6:
                g["pts"].append(pts)
                g["black"].append(black)
                break
        else:
            groups.append({"pts": [pts], "black": [black]})
    out = []
    for g in groups:
        if len(g["pts"]) < 8:
            continue
        p = np.concatenate(g["pts"])
        cx, cy = (p.min(0) + p.max(0)) / 2
        on = {}
        for pts, black in zip(g["pts"], g["black"]):
            dx, dy = pts.mean(0) - (cx, cy)
            on[round(np.degrees(np.arctan2(dx, -dy)) / 22.5) % 16] = black
        # Until 2022 a wedge spans two directions (N to NE), so both ends count; since then a petal is one direction.
        star = sum(k % 2 for k in on) > len(on) / 2
        act = {((k + s) // 2) % 8 for k, b in on.items() if b for s in ((-1, 1) if star else (0,))}
        out.append({"x": float(cx), "y": float(cy), "r": float(np.ptp(p[:, 0]) / 2),
                    "aspects": [SECTORS[k] for k in sorted(act)], "elev": None, "below": False})
    for r in out:
        for q in page.paths:
            b = bbox(q)
            near = r["x"] + r["r"] < b[0] < r["x"] + 6 * r["r"] and abs((b[1] + b[3]) / 2 - r["y"]) < 1.2 * r["r"]
            if not near or q["fill"] is None:
                continue
            if q["fill"] == (0, 0, 0) and q["stroke"] is None and len(q["subs"]) >= 5:
                t = digits(q)
                if t:
                    r["elev"] = int(t[:-1]) if "?" not in t else t
            n = len(q["subs"][0])
            if n in (4, 5) and len(q["subs"]) == 1 and b[2] - b[0] > 2.5 * (b[3] - b[1]) and b[0] < r["x"] + 3 * r["r"]:
                r["below"] = q["fill"] == (0, 0, 0)  # the foot of the mountain is painted black: "below this height"
    return out


def parse(pdf):
    rows = lines(pdf)
    heads = []
    for r in rows:
        m = re.fullmatch(r"(?:(Trocken|Nass)\w*)?(?:, )?(?:Gebiet ([A-Z]\d?))?", r["text"])
        if m and (m[1] or m[2]) and r["bold"] and r["left"] < 40:
            heads.append(r | {"name": m[2] or "all", "map": {"Trocken": "dry", "Nass": "wet"}.get(m[1], "")})
    pages = {}
    areas = []
    for i, h in enumerate(heads):
        nxt = heads[i + 1] if i + 1 < len(heads) else None
        a = {"name": h["name"], "map": h["map"], "level": None, "sub": "", "page": h["page"], "y": h["top"], "sections": []}
        body = []
        for r in rows:
            if (r["page"], r["top"]) < (h["page"], h["top"] - 3) or (nxt and (r["page"], r["top"]) >= (nxt["page"], nxt["top"] - 3)):
                continue
            if r["page"] > h["page"] and r["top"] < 60 or r["top"] > 780:
                continue
            body.append(r)
        for k, r in enumerate(body):  # the area list ends where the snowpack chapter starts
            if r["text"].startswith(("Schneedecke und Wetter", "Schneedecke, Wetter")) or (r["size"] >= 14 and k > 1):
                body = body[:k]
                break
        for r in body:
            m = re.search(r"\b(Gering|Mässig|Erheblich|Sehr gross|Gross)\b.*Stufe (\d)\s*([-=+−–]?)", r["text"], re.I)
            if m and abs(r["top"] - h["top"]) < 6 and r["page"] == h["page"]:
                a["level"], a["sub"] = int(m[2]), m[3].replace("−", "-").replace("–", "-")
        cur = None
        for r in body:
            if r["text"].startswith("Weitere Gefahr:"):
                cur = None
            elif r["bold"] and r["size"] >= 11 and abs(r["top"] - h["top"]) >= 6 and r["left"] > 150:
                if cur and not cur["text"] and r["top"] - cur["last"] < 20 and r["page"] == cur["page"]:
                    cur["title"] += " " + r["text"]  # a title over two lines
                    cur["last"] = r["top"]
                else:
                    cur = {"title": r["text"], "text": [], "page": r["page"], "top": r["top"], "last": r["top"]}
                    a["sections"].append(cur)
            elif cur and r["left"] > 150 and r["text"] not in ("Gefahrenstellen", "Gefahrenbeschrieb"):
                cur["text"].append(r["text"])
        for s in a["sections"]:
            s["text"] = " ".join(s["text"])
            s.pop("last")
            s["elev"], s["below"], s["aspects"] = None, False, []
        for pg in {h["page"]} | {s["page"] for s in a["sections"]}:
            if pg not in pages:
                pages[pg] = Page(pdf, pg)
                pages[pg].roses = roses(pages[pg])
            words = [r for r in rows if r["page"] == pg]
            for ro in pages[pg].roses:
                if ro["r"] < 11 and pg == 1 and ro["y"] < heads[0]["top"]:
                    continue
                own = [s for s in a["sections"] if s["page"] == pg and s["top"] < ro["y"]]
                lim = nxt["top"] if nxt and nxt["page"] == pg else 1e9
                if pg == h["page"] and ro["y"] < h["top"] or ro["y"] > lim or not own:
                    continue
                s = own[-1]
                s["aspects"] = ro["aspects"]
                s["elev"], s["below"], s["rose"] = ro["elev"], ro["below"], True
                if ro["elev"] is None:
                    for w in words:
                        m = re.fullmatch(r"(\d{3,4}) ?m", w["text"])
                        if m and 0 < w["left"] - ro["x"] < 110 and abs(w["top"] + w["h"] / 2 - ro["y"]) < 20:
                            s["elev"] = int(m[1])
        areas.append(a)
    return areas


# --- where is a point? -------------------------------------------------------------------------------------------------

def lv03(lon, lat):
    """swisstopo's approximate formula WGS84 -> LV03 (about 1 m)."""
    p, q = (lat * 3600 - 169028.66) / 1e4, (lon * 3600 - 26782.5) / 1e4
    e = 600072.37 + 211455.93 * q - 10938.51 * q * p - 0.36 * q * p * p - 44.54 * q**3
    n = 200147.07 + 308807.95 * p + 3745.25 * q * q + 76.63 * p * p - 194.56 * q * q * p + 119.79 * p**3
    return e, n


def crop(pdf, page, x, y, w, h):
    """RGB array of a part of a page at 300 dpi (x, y, w, h in points)."""
    raw = subprocess.run(["pdftoppm", "-r", "300", "-f", str(page), "-l", str(page), "-x", str(int(x * PX)), "-y", str(int(y * PX)),
                          "-W", str(int(w * PX)), "-H", str(int(h * PX)), str(pdf)], capture_output=True, check=True).stdout
    head = re.match(rb"P6\s+(\d+)\s+(\d+)\s+255\s", raw)
    return np.frombuffer(raw[head.end():], np.uint8).reshape(int(head[2]), int(head[1]), 3).astype(int)


def levels_of(img):
    """Danger level of every pixel by colour, 0 = something else."""
    out = np.zeros(img.shape[:2], int)
    for lv, c in COLOURS.items():
        out[np.abs(img - np.array(c)).max(2) < 40] = lv
    return out


# Swiss border in the small map, in points: x range, y range below the top of the black "Gebiet" bar. The map is linear in LV03.
SMALL_MAP = {"fop": (31.2, 167.0, 33.0, 118.8), "pdfkit": (22.9, 166.7, 34.4, 125.2)}
BORDER = (485410, 833840, 75270, 295935)  # Switzerland's extent in LV03: west, east, south, north


class SmallMaps:
    """Tells which danger area of a bulletin covers a point, from the colour of the small maps."""

    def __init__(self, pdf, areas):
        self.maps = []
        for pg in sorted({a["page"] for a in areas}):
            bars = []
            for q in Page(pdf, pg).paths:
                b = bbox(q)
                if q["fill"] == (0, 0, 0) and q["stroke"] is None and len(q["subs"]) == 1 and 90 < b[2] - b[0] < 160 \
                        and 12 < b[3] - b[1] < 30:
                    bars.append(b)
            img = crop(pdf, pg, 0, 0, 175, 842)
            lev = levels_of(img)
            white = (img > 235).all(2)
            for a in [a for a in areas if a["page"] == pg]:
                bar = min(bars, key=lambda b: abs(b[1] - a["y"]), default=None)
                if bar is None or abs(bar[1] - a["y"]) > 25:
                    continue
                x0, x1, y0, y1 = SMALL_MAP["pdfkit" if bar[0] < 23 else "fop"]
                self.maps.append((a, lev, white, x0, x1, bar[1] + y0, bar[1] + y1))

    @staticmethod
    def _px(m, e, n):
        _, _, _, x0, x1, y0, y1 = m
        w, ea, s, no = BORDER
        return (x0 + (e - w) / (ea - w) * (x1 - x0)) * PX, (y0 + (no - n) / (no - s) * (y1 - y0)) * PX

    def shares(self, e, n, ring_pts=None):
        """[(area, coloured share near the point, coloured share of the warning region)]; e, n in LV03 metres."""
        out = []
        for m in self.maps:
            a, lev, white = m[:3]
            px, py = self._px(m, e, n)
            yy, xx = np.mgrid[int(py) - 3:int(py) + 4, int(px) - 3:int(px) + 4]
            ok = (yy >= 0) & (xx >= 0) & (yy < lev.shape[0]) & (xx < lev.shape[1])
            yy, xx = yy[ok], xx[ok]
            c, w = (lev[yy, xx] > 0).sum(), white[yy, xx].sum()
            near = c / (c + w) if c + w else 0.0
            reg = np.nan
            if ring_pts is not None and len(ring_pts[0]):
                ring_pts = [np.asarray(v, float) for v in ring_pts]
                qx, qy = self._px(m, *ring_pts)
                qx, qy = qx.astype(int), qy.astype(int)
                c, w = (lev[qy, qx] > 0).sum(), white[qy, qx].sum()
                reg = c / (c + w) if c + w else 0.0
            out.append((a, float(near), float(reg)))
        return out
