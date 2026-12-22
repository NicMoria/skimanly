"""Parse the prose bulletins (German PDF, 2004 to autumn 2012): the danger map with its boxes, and the text.

read_maps(pdf) -> [{page, kind, regions: [(rings in LV03, level)], zone: [zone number per region], boxes: [...]}]
read_text(pdf) -> [{level, regions, body, elevs, ...}] paragraphs of the forecast
"""
import re
import subprocess

import numpy as np

from accident_bulletins_regions import BORDER, COLOURS, SECTORS
from accident_bulletins_svg import Page, area, bbox, inside

R = 360  # dpi used to read the numbers in the boxes


# Pixels (12 x 16, hexadecimal) of the characters in the map boxes, collected from the bulletins themselves; 7 and 9 never occurred.
GLYPHS = [
    ("0", "0f83fc7fe70e70f70ff0ff0ff0ff0f70f70e70e7fe3fc0f0"),
    ("m", "dcedfeffffffe77c63c63c63c63c63c63c63c63c63c63c63"),
    ("2", "1f87fe7fe70ff0ff0f00f01e03e0fc1f83e07c0780ffffff"),
    ("0", "3fc3fe79e70ef0ff07f07f07f07f07f0f70f70e7fe3fc1f8"),
    ("1", "00f01f07fffffff03f01f01f01f01f01f01f01f01f01f01f"),
    ("8", "1f83fe7fe70e70e70e7fe3fc7fe78ff0ff0f70f7fe7fe0f0"),
    ("2", "0f83fe78f78770700700f01e07c0f81f01e07c07ff7fffff"),
    ("0", "0603f87fe71e70ef0ee0fe0fe0fe0fe0ef0e70e79e7fc1f0"),
    ("4", "03c07c07c0fc0fc1dc39c71c71ce1cfffffffff01c01c01c"),
    ("0", "0201fc7fe78e70f70ff07f07f0770770f70f78e7fe1fc020"),
    ("6", "0f83fe7de78e7007007fcffef9ff0f70f70f70f7fe3fe0f0"),
    ("0", "1f07fc79e71ef0ee0ee0fe0fe0fe0ee0e70e71e7fe3f8060"),
    ("2", "0603fc7fe78ef0ff0f00f01e03e0fc3f03e07c07ffffffff"),
    ("8", "0f07fc79e70e70e71e3fc3fc7fe70ee07e07f0f79e7fe0f0"),
    ("2", "0001fc7fe70f70f00f00e01e03e0780f01e03c07ff7fffff"),
    ("6", "1fc3fe79e70f700f70ffeffef0ff0ff0770770f7fe3fe1f8"),
    ("2", "0f03fe7de70e70f00e00e03e03c0f81f03c07c07ff7ffffe"),
    ("8", "0703fe79e70e70678e3fe1fc3fe78f707f0770779f3fe0f8"),
    ("1", "00f01f03ffffffffff03f03f03f03f03f03f03f03f03f03f"),
    ("4", "07c07c0fc0fc1dc39c39c71c61ce1cffffff01c01c01c01c"),
    ("5", "3fe3fe3fe7007007007fc7fe71e00f00f00ff0e7fe7fc0f0"),
    ("5", "3fe3fe3fe7007007787fe7fe10f007007f0ff0e7fe7fc1f8"),
    ("6", "0201fc7fe78e700f00e78ffef8ef07f07f0778f7fe1fc020"),
    ("3", "0e03fc7fe71e70e01e0fe0fc0fe01e00ff0ff0e7fe7fc0e0"),
    ("6", "0f83fe79e786700f20ffefdef8ff077077877877fe1fe020"),
    ("0", "0401f87fe79e70ef0ef0ff0ff0ff0ff0e70e79e7fe1f8020"),
]
_TEMPLATES = np.array([[int(b) for b in f"{int(h, 16):0192b}"] for _, h in GLYPHS])


def number(glyphs):
    """The height written in a box: 2200 for "2200m"; None when a character is not recognised."""
    txt = ""
    for *_, g in glyphs:
        d = np.abs(_TEMPLATES - g.ravel()).mean(1)
        txt += GLYPHS[int(d.argmin())][0] if d.min() < .15 else "?"
    m = re.search(r"(?<!\d)(\d{3,4})m$", txt)
    return int(m[1]) if m and 500 <= int(m[1]) <= 4000 and int(m[1]) % 50 == 0 else None


def level_of(rgb):
    for lv, c in COLOURS.items():
        if rgb and max(abs(a - b) for a, b in zip(rgb, c)) < 12:
            return lv
    return 0


def gray(pdf, page, x, y, w, h, res):
    k = res / 72
    raw = subprocess.run(["pdftoppm", "-gray", "-r", str(res), "-f", str(page), "-l", str(page), "-x", str(round(x * k)), "-y",
                          str(round(y * k)), "-W", str(round(w * k)), "-H", str(round(h * k)), str(pdf)], capture_output=True, check=True).stdout
    m = re.match(rb"P5\s+(\d+)\s+(\d+)\s+255\s", raw)
    return np.frombuffer(raw[m.end():], np.uint8).reshape(int(m[2]), int(m[1])) < 128


def _runs(on):
    """[(start, end)] of the True stretches."""
    d = np.diff(np.concatenate([[0], on.astype(int), [0]]))
    return list(zip(np.where(d == 1)[0], np.where(d == -1)[0]))


def glyph_images(img, icon):
    """Characters of the last text line of a box as 12x16 bitmaps, left to right."""
    h, w = img.shape
    part = img[int(.74 * h):int(.985 * h), int((.5 if icon else .02) * w):int(.97 * w)].copy()
    rows = part.mean(1)
    if icon:
        part[rows > .55] = False  # the line under the number
    lines = [(a, b) for a, b in _runs(part.any(1)) if b - a >= 12]
    if not lines:
        return []
    a, b = max(lines, key=lambda r: r[1] if not icon else part[r[0]:r[1]].sum())
    text = part[a:b]
    out = []
    for c0, c1 in _runs(text.any(0)):
        g = text[:, c0:c1]
        r = np.where(g.any(1))[0]
        g = g[r[0]:r[-1] + 1]
        if g.shape[0] < 6:
            continue
        yy = (np.arange(16) + .5) * g.shape[0] / 16
        xx = (np.arange(12) + .5) * g.shape[1] / 12
        out.append((c0, c1, g.shape[0], g[yy.astype(int)][:, xx.astype(int)]))
    return out


def pie(img, cx, cy, rad):
    """Aspects of a black pie or star. The black part spans whole ranges (W to SE), so a direction counts if either side is black."""
    h, w = img.shape
    on = []
    for k, s in enumerate(SECTORS):
        hit = False
        for off in (-22.5, 22.5):
            t = np.radians(45 * k + off)
            px, py = int(cx + rad * np.sin(t)), int(cy - rad * np.cos(t))
            hit |= bool(img[max(py - 2, 0):py + 3, max(px - 2, 0):px + 3].mean() > .6)
        if hit:
            on.append(s)
    return on


def to_lv03(outline):
    """Affine page -> LV03, from the extent of the Swiss border drawn on the map."""
    x0, y0, x1, y1 = outline
    w, e, s, n = BORDER
    return lambda p: np.column_stack([w + (p[:, 0] - x0) / (x1 - x0) * (e - w), n - (p[:, 1] - y0) / (y1 - y0) * (n - s)])


def pages(pdf):
    return int(re.search(rb"Pages:\s+(\d+)", subprocess.run(["pdfinfo", str(pdf)], capture_output=True).stdout)[1])


def read_maps(pdf):
    """[{page, kind: dry|wet|"" , regions, zone, boxes}]. From December 2008 page 3 holds the map as updated next morning.

    On spring days a page holds two maps: dry avalanches on top, wet avalanches in the course of the day below.
    """
    out = []
    for pg in range(2, pages(pdf) + 1):
        p = Page(pdf, pg)
        frames = []
        for q in p.paths:
            c = bbox(q)
            w, h = c[2] - c[0], c[3] - c[1]
            if q["stroke"] == (0, 0, 0) and len(q["subs"][0]) in (4, 5) and w > 300 and 1.38 < w / h < 1.46:
                if not any(abs(f[0] - c[0]) < 3 and abs(f[1] - c[1]) < 3 for f in frames):
                    frames.append(c)
        frames.sort(key=lambda c: c[1])
        for i, c in enumerate(frames):
            m = _read_map(pdf, pg, p, c)
            if m and len(m["regions"]) > 60:
                m["kind"] = "" if len(frames) == 1 else "dry" if i == 0 else "wet"
                out.append(m)
    return out


def _read_map(pdf, pg, p, frame):
    s = (frame[2] - frame[0]) / 754  # everything below is measured in the units of the usual full-page map
    o = np.array(frame[:2])
    paths = []
    for q in p.paths:
        c = bbox(q)
        if c[0] > frame[0] - 2 and c[1] > frame[1] - 2 and c[2] < frame[2] + 2 and c[3] < frame[3] + 2:
            paths.append({"fill": q["fill"], "stroke": q["stroke"], "width": q["width"] / s, "subs": [(x - o) / s for x in q["subs"]]})
    late = any(q["stroke"] == (156, 156, 156) and q["width"] > 2 for q in paths)  # the drawing style of winter 2011/12 onwards
    border = [q for q in paths if q["fill"] is None and q["stroke"] and
              (q["stroke"] == (156, 156, 156) and q["width"] > 2 if late else abs(q["width"] - 1.45) < .1)]
    if not border and s < .9:  # some two-map pages keep the line widths of the full-page map
        for q in paths:
            q["width"] *= s
        border = [q for q in paths if q["fill"] is None and q["stroke"] and abs(q["width"] - 1.45) < .1]
    if not border:
        return None
    b = np.array([bbox(q) for q in border])
    outline = (b[:, 0].min(), b[:, 1].min(), b[:, 2].max(), b[:, 3].max())
    conv = to_lv03(outline)
    regs = []
    for q in paths:
        lv = level_of(q["fill"])
        if lv and not q["stroke"] and max(area(x) for x in q["subs"]) > 20:
            c = bbox(q)
            if c[0] > outline[0] - 5 and c[2] < outline[2] + 5 and c[1] > outline[1] - 5 and c[3] < outline[3] + 5:
                regs.append((q["subs"], lv))
    # zone borders: thick black lines that are neither the country border nor a leader line (2 points, thinner)
    cuts = [x for q in paths if q["stroke"] == (0, 0, 0) and q["fill"] is None and 1.1 < q["width"] < 2 and abs(q["width"] - 1.45) > .1
            for x in q["subs"]]
    zone = _zones(regs, np.concatenate([_dense(x) for x in cuts]) if cuts else np.zeros((0, 2)))
    leaders = [q["subs"][0] for q in paths if q["stroke"] == (0, 0, 0) and q["fill"] is None and .85 < q["width"] < 1.1
               and len(q["subs"]) == 1 and len(q["subs"][0]) in (2, 3)]
    boxes = []
    for q in paths:
        c = bbox(q)
        if q["fill"] == (255, 255, 255) and q["stroke"] and len(q["subs"][0]) in (4, 5) and 80 < c[2] - c[0] < 130 and 80 < c[3] - c[1] < 140:
            bx = _box(pdf, pg, np.array(c), s, o)
            boxes.append(bx)
            for ln in leaders:
                d = [max(c[0] - x, x - c[2], c[1] - y, y - c[3]) for x, y in ln]
                if min(d) < 3 and max(d) > 3:
                    bx["tips"] += _follow(ln, int(np.argmax(d)), leaders)
    _assign(regs, zone, boxes)
    return {"page": pg, "regions": [([conv(x) for x in subs], lv) for subs, lv in regs], "zone": zone, "boxes": boxes}


def _follow(first, end, leaders):
    """Ends of a leader line that is drawn in several pieces and may branch to more than one zone."""
    todo, done, tips = [(first, end)], [first], []
    while todo:
        ln, k = todo.pop()
        pts, more = _dense(ln, 1), False
        for o in leaders:
            if any(o is x for x in done):
                continue
            d = [np.hypot(*(pts - x).T).min() for x in (o[0], o[-1])]
            if min(d) < 1.5 < max(d):
                done.append(o)
                j = 0 if d[0] > d[1] else len(o) - 1
                todo.append((o, j))
                more |= np.hypot(*(ln[k] - o[int(np.argmin(d)) and len(o) - 1])) < 2
        if not more:
            tips.append(tuple(float(v) for v in ln[k]))
    return tips


def _dense(s, step=.8):
    out = [s[:1]]
    for a, b in zip(s[:-1], s[1:]):
        n = max(int(np.hypot(*(b - a)) / step), 1)
        out.append(a + (b - a) * (np.arange(1, n + 1) / n)[:, None])
    return np.concatenate(out)


def _near(p, q, d):
    """For every point of p: is there a point of q within d?"""
    if not len(q) or not len(p):
        return np.zeros(len(p), bool)
    return (((p[:, None] - q[None]) ** 2).sum(2) < d * d).any(1)


def _zones(regs, cut):
    """Connected warning regions of one level that no thick line separates."""
    pts = [np.concatenate([_dense(np.vstack([s, s[:1]])) for s in subs]) for subs, _ in regs]
    box = [np.concatenate([p.min(0) - 1, p.max(0) + 1]) for p in pts]
    par = list(range(len(regs)))

    def root(i):
        while par[i] != i:
            i = par[i]
        return i
    for i in range(len(regs)):
        for j in range(i):
            if regs[i][1] != regs[j][1] or root(i) == root(j) or (box[i][:2] > box[j][2:]).any() or (box[j][:2] > box[i][2:]).any():
                continue
            q = pts[i][(pts[i] >= box[j][:2]).all(1) & (pts[i] <= box[j][2:]).all(1)]
            shared = q[_near(q, pts[j], .6)]
            if len(shared) >= 4 and _near(shared, cut, 1.2).mean() < .5:
                par[root(i)] = root(j)
    ids = {}
    return [ids.setdefault(root(i), len(ids)) for i in range(len(regs))]


def _box(pdf, pg, c, s, o):
    x0, y0, x1, y1 = c * s + np.tile(o, 2)
    img = gray(pdf, pg, x0, y0, x1 - x0, y1 - y0, R / s)
    h, w = img.shape
    g = glyph_images(img, False)
    icon = len(g) < 9
    if icon:
        g = glyph_images(img, True)
    cy = (.455 if icon else .577) * h
    return {"rect": [float(v) for v in c], "icon": icon, "elev": number(g[-5:]), "below": _below(img, icon), "aspects": pie(img, w / 2, cy, (.10 if icon else .13) * h),
            "tips": [], "zones": []}


def _below(img, icon):
    """The foot of the drawn mountain is black (instead of its top) when the zone lies below the height."""
    if not icon:
        return False
    h, w = img.shape
    return bool(img[int(.90 * h):int(.93 * h), int(.18 * w):int(.32 * w)].mean() > .6)


def _assign(regs, zone, boxes):
    """Zone(s) of each box: the region under the tip of its leader line, else the zone it overlaps most."""
    for bx in boxes:
        hit = {z for tip in bx["tips"] for (subs, _), z in zip(regs, zone) if inside(tip, subs)}
        if hit:
            bx["zones"], bx["how"] = sorted(hit), "line"
            continue
        x0, y0, x1, y1 = bx["rect"]
        gx, gy = (v.ravel() for v in np.meshgrid(np.arange(x0 - 6, x1 + 7, 4), np.arange(y0 - 6, y1 + 7, 4)))
        n = {}
        for (subs, _), z in zip(regs, zone):
            hit = np.zeros(len(gx), bool)
            for s in subs:
                if s[:, 0].max() < x0 - 6 or s[:, 0].min() > x1 + 6 or s[:, 1].max() < y0 - 6 or s[:, 1].min() > y1 + 6:
                    continue
                for (ax, ay), (cx, cy) in zip(s, np.roll(s, -1, 0)):
                    if ay != cy:
                        hit ^= ((ay > gy) != (cy > gy)) & (gx < (cx - ax) * (gy - ay) / (cy - ay) + ax)
            if hit.any():
                n[z] = n.get(z, 0) + int(hit.sum())
        bx["zones"] = sorted(n, key=lambda z: -n[z])
        bx["how"] = "overlap"


# --- text --------------------------------------------------------------------------------------------------------------

WORDS = {"gering": 1, "mässig": 2, "erheblich": 3, "gross": 4, "sehr gross": 5}
LEVEL_LINE = re.compile(r"^(Geringe|Mässige|Erhebliche|Grosse|Sehr grosse)\s+(?:Lawinengefahr|(?:Lawinen)?[Gg]efahr\b.*?|Gefahr für .*?)"
                        r"\s*(?:\(\s*(?:Gefahrens|S)tufe (\d)\s*\))?\s*:?$")


def read_text(pdf):
    """{"areas": [{level, wet, regions, body}], "common": text valid for all areas, "general": text of a bulletin without levels}."""
    raw = subprocess.run(["pdftotext", "-layout", "-l", str(max(1, pages(pdf) - 1) if pages(pdf) > 1 else 1), str(pdf), "-"],
                         capture_output=True).stdout.decode("utf8", "replace")
    rows = [(len(x) - len(x.lstrip()), " ".join(x.split())) for x in raw.replace("\f", "\n").split("\n") if x.strip()]
    start = next((i for i, (_, x) in enumerate(rows) if re.match(r"(Vorhersage der (Lawinen)?[Gg]efahr|Hinweise zur Lawinengefahr|Lawinengefahr$|Vorhersage$)", x)), None)
    if start is None:
        return {"areas": [], "common": "", "general": ""}
    end = next((i for i in range(start + 1, len(rows)) if re.match(r"(Weitere |Allgemeine )?(Tendenz\b|Aussichten|Information$|Hinweis)|Zusätzliche Informationen|Das nächste Lawinenbulletin|Schneedecke und Wetter|Schneedecke$|Wetter ", rows[i][1])), len(rows))
    rows = rows[start + 1:end]
    lv = [i for i, (_, x) in enumerate(rows) if LEVEL_LINE.match(x)]
    if not lv:
        return {"areas": [], "common": "", "general": " ".join(x for _, x in rows)}
    heads = []
    for k, i in enumerate(lv):
        j = i
        low = lv[k - 1] + 1 if k else 0
        while j > low and not (j < i and re.search(r"[.!]$", rows[j - 1][1])):
            j -= 1
        heads.append(j)
    areas, common = [], []
    for k, i in enumerate(lv):
        m = LEVEL_LINE.match(rows[i][1])
        stop = heads[k + 1] if k + 1 < len(lv) else len(rows)
        body = rows[i + 1:stop]
        if k + 1 == len(lv):  # sentences set back to the margin after the last area hold for all areas
            cut = next((n for n, (ind, x) in enumerate(body) if ind < rows[i][0] - 1 or re.match(r"(Gefahr für nasse|NASS|Nassschneelawinen:)", x)), len(body))
            common = [x for _, x in body[cut:]]
            body = body[:cut]
        level = WORDS[m[1].lower().rstrip("e")]
        areas.append({"level": level, "wet": bool(re.search(r"nass|feucht", rows[i][1], re.I)),
                      "regions": " ".join(x for _, x in rows[heads[k]:i]).rstrip(": "), "body": join(x for _, x in body)})
        if m[2] and int(m[2]) != level:
            areas[-1]["mismatch"] = int(m[2])
    return {"areas": areas, "common": join(common), "general": ""}


def join(lines):
    """Undo hyphenation at line ends."""
    out = ""
    for x in lines:
        out = out[:-1] + x if re.search(r"[a-zäöü]-$", out) and re.match(r"[a-zäöü]", x) and not re.match(r"(und|oder|bis)\b", x) else (out + " " + x).strip()
    return out


# --- the bulletin at one place -------------------------------------------------------------------------------------------

def at_place(m, e, n):
    """What a map says at a point (LV03): {level, boxes: [{elev, below, aspects}], how}. None outside the coloured regions."""
    p = np.array([e, n], float)
    hit = next((i for i, (subs, _) in enumerate(m["regions"]) if inside(p, subs)), None)
    if hit is None:
        d = [min(np.hypot(*(s - p).T).min() for s in subs) for subs, _ in m["regions"]]
        hit = int(np.argmin(d))
        if d[hit] > 6000:
            return None
    level, zone = m["regions"][hit][1], m["zone"][hit]
    lv = dict(zip(m["zone"], (r[1] for r in m["regions"])))
    first = [b for b in m["boxes"] if zone in (b["zones"] if b["how"] == "line" else b["zones"][:1])]
    how = "zone"
    if not first:  # a box can hang over two zones; it is ours if it is not clearly the other one's
        first, how = [b for b in m["boxes"] if zone in b["zones"][1:]], "zone2"
    if not first:  # no box: the zones of the same level usually share one
        first, how = [b for b in m["boxes"] if any(lv[z] == level for z in b["zones"][:1])], "level"
    seen = {}
    for b in first:
        seen[(b["elev"], b["below"], tuple(b["aspects"]))] = {"elev": b["elev"], "below": b["below"], "aspects": b["aspects"]}
    return {"level": level, "boxes": list(seen.values()), "how": how if first else ""}


HEIGHT = re.compile(r"(ober|unter)halb (?:von )?(?:rund |etwa |ca\. |ungefähr )?(\d{3,4})(?: (?:m )?bis (\d{3,4}))? m\b")


def upper_limits(sents):
    """Upper limits named in the sentences ("unterhalb von rund 3000 m")."""
    return [int(m[2]) for s in sents for m in HEIGHT.finditer(s) if m[1] == "unter"]


def heights(sents):
    """Lower limits named in the sentences ("oberhalb von rund 2200 m"); of a range the lower end."""
    return [int(m[2]) for s in sents for m in HEIGHT.finditer(s) if m[1] == "ober"]


DIRS = {"nord": 0, "nordost": 1, "ost": 2, "südost": 3, "süd": 4, "südwest": 5, "west": 6, "nordwest": 7}
_D = r"(nordwest|nordost|südwest|südost|nord|süd|west|ost)"
SPAN = re.compile(_D + r"(?:en|hängen|exponierten)?,? (?:über|ueber) " + _D + r"(?:en)? (?:bis|nach) (?:nach )?" + _D, re.I)


def directions(sents):
    """Aspects of the core zone from wording such as "der Expositionen West über Nord bis Südost" or "aller Expositionen"."""
    for s in sents:
        m = SPAN.search(s)
        if m:
            a, v, b = (DIRS[x.lower()] for x in m.groups())
            up = [(a + k) % 8 for k in range((b - a) % 8 + 1)]
            if v not in up:
                up = [(b + k) % 8 for k in range((a - b) % 8 + 1)]
            return [SECTORS[k] for k in sorted(up)]
        if re.search(r"(?:aller|allen|alle) (?:Expositionen|Hangrichtungen)", s):
            return list(SECTORS)
    return []
