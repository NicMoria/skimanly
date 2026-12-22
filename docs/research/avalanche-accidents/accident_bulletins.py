#!/usr/bin/env python3
"""What the SLF bulletin said at the place of every Swiss recreational avalanche accident since 1 October 2004.

Usage:  python3 -I accident_bulletins.py <repo> <cache dir of accident_bulletins_fetch.py> <EnviDat .535 forecast csv>

Writes docs/research/avalanche-accidents/data/accident-bulletins.csv (one row per accident, derived fields only) and, in the
cache, accident-bulletins-detail.csv with one entry per problem (level, upper and lower limit, aspects).
Parsed PDFs are kept in <cache>/parsed; delete that folder after changing a parser.
"""
import json
import math
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent))

import pandas as pd

import accident_bulletins_fetch as fetch
from accident_bulletins_common import Regions, accidents
from accident_bulletins_places import applies, places
from accident_bulletins_problems import from_text, from_title, sentences
from accident_bulletins_prose import at_place, directions, heights, read_maps, read_text, upper_limits
from accident_bulletins_regions import SECTORS, SmallMaps, lv03, parse

COLS = ["avalanche_id", "date", "source", "issue", "level", "sublevel", "problems", "problems_basis", "core_elev_min_m",
        "core_aspects", "match", "region_text"]
LEVEL = {"low": 1, "moderate": 2, "considerable": 3, "high": 4, "very_high": 5}
SUB = {"minus": "-", "neutral": "=", "plus": "+"}
WET = ("wet_snow", "gliding_snow")
SUBNUM = {0: "=", 33: "+", 67: "-"}
FIRST_REGIONS = "2012-11-01"  # the search for "Gebiet" headers starts here; earlier bulletins are prose


def row(a, **kw):
    return {"avalanche_id": a.id, "date": a.date, "match": "none"} | kw


def zone_text(probs, level, lo, hi, asp):
    return f"{'+'.join(probs) or 'none'}@{level or '?'}>{lo or ''}<{hi or ''}[{','.join(asp)}]"


# --- structured bulletins, from 31 October 2023 -------------------------------------------------------------------------

def caaml(a, cache, regions):
    f = cache / "caaml" / f"{a.date}.json"
    bulletins = json.loads(f.read_bytes()).get("bulletins", []) if f.exists() else []
    if not bulletins:
        return None
    reg = regions.at(a.lon, a.lat)
    hit = [b for b in bulletins if any(r["regionID"] == reg for r in b["regions"])]
    if not hit:
        return row(a, source="caaml", region_text=reg)
    b = hit[0]
    # The first problem listed is the main one. On spring days dry avalanches come first and wet ones have their own, often higher,
    # level later in the day; the accident file's first rating then is the dry one.
    rated = [p for p in b["avalancheProblems"] if p.get("dangerRatingValue") in LEVEL]
    lead = [p for p in rated if (p["problemType"] in WET) == (rated[0]["problemType"] in WET)]
    best = max(lead, key=lambda p: LEVEL[p["dangerRatingValue"]], default=None)
    if best:
        level, sub = LEVEL[best["dangerRatingValue"]], best
    else:
        sub = max(b["dangerRatings"], key=lambda r: LEVEL.get(r["mainValue"], 0), default={})
        level = LEVEL.get(sub.get("mainValue"))
    sub = SUB.get(sub.get("customData", {}).get("CH", {}).get("subdivision"), "")
    probs, zones, core = [], [], None
    for p in b["avalancheProblems"]:
        name = "none" if p["problemType"].startswith(("no_distinct", "favourable")) else p["problemType"]
        el = p.get("elevation", {})
        lo, hi = (2000 if v == "treeline" else int(v) if v else None for v in (el.get("lowerBound"), el.get("upperBound")))
        asp = [s for s in SECTORS if s in (p.get("aspects") or [])]
        if name not in probs:
            probs.append(name)
        pl = LEVEL.get(p.get("dangerRatingValue"))
        zones.append(zone_text([name], pl, lo, hi, asp))
        if core is None and pl == level and (lo or asp and not hi) and p in lead:
            core = (lo, asp)
    probs = [p for p in probs if p != "none"] or probs[:1]
    start = datetime.fromisoformat(b["validTime"]["startTime"].replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/Zurich"))
    return row(a, source="caaml", issue=start.strftime("%Y-%m-%dT%H:%M"), level=level,
               sublevel=sub,
               problems=";".join(probs), problems_basis="stated" if probs else "", core_elev_min_m=core and core[0],
               core_aspects=";".join(core[1]) if core else "", match="unique",
               region_text=reg + " " + next(r["name"] for r in b["regions"] if r["regionID"] == reg), zones=" ".join(zones))


# --- PDF with danger areas and small maps, December 2012 to October 2023 --------------------------------------------------

def pdf_day(job):
    """Areas of the bulletin in force and, per accident of the day, how much of each small map is coloured there."""
    day, issue, pdf, acc, cache = job
    out = Path(cache) / "parsed" / f"{day}.json"
    if out.exists():
        return day, json.loads(out.read_text())
    areas = parse(pdf)
    res = {"issue": issue, "pdf": pdf, "areas": areas, "shares": {}}
    if areas:
        maps = SmallMaps(pdf, areas)
        for i, lon, lat, pts in acc:
            res["shares"][i] = [(areas.index(ar), n, r) for ar, n, r in maps.shares(*lv03(lon, lat), pts) if n > 0 or r > .05]
    out.write_text(json.dumps(res, default=float))
    return day, res


def pick(shares, areas, kinds):
    """The area covering the accident on one map. Most of the warning region decides; the spot itself only breaks ties."""
    c = [(r if r == r else 0, n, areas[i]) for i, n, r in shares if areas[i]["map"] in kinds]
    c = sorted((x for x in c if max(x[0], x[1]) >= .3), key=lambda x: (-x[0], -x[1]))
    if not c:
        return [], ""
    if len(c) > 1 and c[1][0] > .35 and abs(c[0][0] - c[1][0]) < .3:
        near = [x for x in c[:2] if x[1] > .6]
        if len(near) != 1:
            return [x[2] for x in c[:2]], "ambiguous"
        c = near
    return [c[0][2]], "unique"


PLACE = re.compile(r"([^.:]{3,90}): ")


def region_pdf(a, res, regions):
    areas, sh = res["areas"], res["shares"].get(a.id, [])
    main, match = pick(sh, areas, ("", "dry"))
    wet, wet_match = pick(sh, areas, ("wet",))
    if not main and not wet:
        return row(a, source="pdf_regions", issue=res["issue"])
    out = row(a, source="pdf_regions", issue=res["issue"], match=match or wet_match)
    probs, zones, cores = [], [], []
    for ar in main + wet:
        got = False
        for k, s in enumerate(ar["sections"]):
            p = from_title(s["title"])
            if p is None:
                continue
            m = PLACE.match(s["text"])  # "Engadin: ..." - an additional problem of a part of the area only
            if k and m and applies(m[1], regions.at(a.lon, a.lat) or "") is False:
                continue
            got = True
            probs += [x for x in p if x not in probs]
            lo, hi = (None, s["elev"]) if s["below"] else (s["elev"], None)
            zones.append(zone_text(p, ar["level"] if k == 0 else None, lo, hi, s["aspects"]))
            if k == 0 and ar in (main or wet):
                cores.append((lo, [] if s["below"] else s["aspects"]))  # a zone below a height does not fit the columns
        if not got and ar["level"] == 1:
            zones.append(zone_text([], 1, None, None, []))
    first = (main or wet)
    levels = {(x["level"], x["sub"]) for x in first}
    if len(levels) == 1:
        out["level"], out["sublevel"] = levels.pop()
    if not probs and all(x["level"] == 1 for x in main + wet):
        probs = ["none"]
    elif not probs and any(from_title(s["title"]) == [] for x in main + wet for s in x["sections"]):
        probs = ["none"]
    lows = [c[0] for c in cores if isinstance(c[0], (int, float))]
    out |= {"problems": ";".join(probs), "problems_basis": "stated" if probs else "",
            "core_elev_min_m": min(lows) if lows and len(lows) == len(cores) else None,
            "core_aspects": ";".join(s for s in SECTORS if any(s in c[1] for c in cores)),
            "region_text": " / ".join(f"{ {'dry': 'Trocken ', 'wet': 'Nass '}.get(x['map'], '')}Gebiet {x['name']}" for x in main + wet),
            "zones": " ".join(zones)}
    return out


# --- prose bulletins with a danger map, 2004 to autumn 2012 ---------------------------------------------------------------

def prose_day(job):
    day, issue, pdf, acc, cache = job
    out = Path(cache) / "parsed" / f"{day}.json"
    if out.exists():
        return day, json.loads(out.read_text())
    maps = read_maps(pdf)
    res = {"issue": issue, "pdf": pdf, "text": read_text(pdf), "maps": []}
    for m in maps:
        res["maps"].append({"page": m["page"], "kind": m["kind"], "at": {i: at_place(m, *lv03(lon, lat)) for i, lon, lat, _ in acc}})
    out.write_text(json.dumps(res, default=lambda v: v.item()))
    return day, json.loads(out.read_text())


EVERYWHERE = re.compile(r"\b(?:in|an) allen (?:\w+ )?(?:gebiete|regionen)", re.I)


def for_place(text, region):
    """The sentences of a paragraph that are meant for the region.

    Sentences naming other places are left out. A sentence without a place that follows them belongs to them as well if the
    region has a passage of its own later on, or had one before that already names a problem.
    """
    marks, before = [], []
    for s in sentences(text):
        marks.append((s, applies(s, region, before) if region else None))
        before += places(s)
    keep, last = [], None
    for i, (s, a) in enumerate(marks):
        if a is not None or EVERYWHERE.search(s):
            last = a
        if a is None and last is False and (any(b for _, b in marks[i:]) or
                                            any(f for _, f in keep) and from_text(x for x, _ in keep)):
            continue
        if a is not False:
            keep.append((s, a))
    return keep


def prose_pdf(a, res, regions):
    """Level and core zone from the map (morning update if there is one), problems from the paragraph of that level."""
    text, day = res["text"], a.date
    dry = [m for m in res["maps"] if m["kind"] in ("", "dry") and m["at"].get(a.id)]
    wet = [m for m in res["maps"] if m["kind"] == "wet" and m["at"].get(a.id)]
    now = max(dry, key=lambda m: m["page"], default=None)
    issue = f"{day}T08:00" if now and now["page"] >= 3 else res["issue"]
    out = row(a, source="pdf_prose", issue=issue)
    reg = regions.at(a.lon, a.lat)
    if not now:
        if text["areas"] or not text["general"]:
            return prose_text_only(out, text, reg) if text["areas"] else out
        return out  # shoulder-season text without levels or areas: too vague to assign a problem to a place
    here = now["at"][a.id]
    level = here["level"]
    paras = [p for p in text["areas"] if p["level"] == level and not p["wet"]]
    if not paras:  # one map for wet avalanches only
        paras = [p for p in text["areas"] if p["level"] == level]
    if not paras:  # the morning map changed the level: use the paragraph that held here the evening before
        eve = min(dry, key=lambda m: m["page"])["at"][a.id]["level"]
        paras = [p for p in text["areas"] if p["level"] == eve and not p["wet"]]
    out |= {"level": level, "match": "unique"}
    out |= fill(paras, text, reg, here["boxes"], level, wet and max(wet, key=lambda m: m["page"])["at"][a.id])
    return out


def fill(paras, text, reg, boxes, level, wet):
    out, keep = {}, []
    for p in paras:
        keep += for_place(p["body"], reg)
    probs = from_text(x for x, _ in keep)
    if not probs and level >= 2:  # the paragraph names no problem: unknown, even if a general remark mentions wet or gliding snow
        text = {**text, "common": ""}
        wet = None
    more = from_text(x for x, _ in for_place(text["common"], reg))
    probs += [p for p in more if p in WET and p not in probs]
    if wet and wet["level"] >= 2 and not set(probs) & set(WET):
        probs.append("wet_snow")
    if not probs and level == 1:
        probs = ["none"]
    own = [x for x, f in keep if f] or [x for x, _ in keep]
    h = sorted(set(heights(own)))
    # the written boxes ("unterhalb etwa 3000m", wet snow in spring) do not show whether the height is a lower or an upper limit
    boxes = [{**b, "below": b["below"] or (b["elev"] in upper_limits(own) and b["elev"] not in h)} for b in boxes]
    if len(boxes) > 1:  # several boxes in one zone: the text may tell which one is meant here
        fit = [b for b in boxes if b["elev"] in h]
        d = directions(own)
        fit = [b for b in fit if set(b["aspects"]) == set(d)] or fit
        if len(fit) == 1:
            boxes = fit
    if len(boxes) == 1:
        b = boxes[0]
        out["core_elev_min_m"] = None if b["below"] else b["elev"]
        out["core_aspects"] = "" if b["below"] else ";".join(b["aspects"])
    elif boxes:
        e = [b["elev"] for b in boxes if b["elev"] and not b["below"]]
        out["core_elev_min_m"] = min(e) if len(e) == len(boxes) else None
        out["core_aspects"] = ";".join(s for s in SECTORS if any(s in b["aspects"] for b in boxes))
        out["match"] = "ambiguous"
    elif level >= 2:
        if len(h) == 1:
            out["core_elev_min_m"] = h[0]
        out["core_aspects"] = ";".join(directions(own))
    names = " / ".join(p["regions"] for p in paras)
    out |= {"problems": ";".join(probs), "problems_basis": "derived" if probs else "", "region_text": names[:117] + "..." if len(names) > 120 else names}
    dry = [p for p in probs if p not in WET and p != "none"]
    z = [zone_text(dry or probs[:1], level, out.get("core_elev_min_m"), None, (out.get("core_aspects") or "").split(";") if out.get("core_aspects") else [])]
    if set(probs) & set(WET):
        z.append(zone_text([p for p in probs if p in WET], wet["level"] if wet else None, None, None, []))
    out["zones"] = " ".join(z)
    return out


def prose_text_only(out, text, reg):
    """No map in the file: find the paragraph by the names of its regions."""
    hit = [p for p in text["areas"] if reg and applies(p["regions"], reg, [x for q in text["areas"] if q is not p for x in places(q["regions"])])]
    if len(text["areas"]) == 1:
        hit = text["areas"]
    if not hit:
        return out
    levels = {p["level"] for p in hit}
    out |= fill(hit, text, reg, [], max(levels), None)
    out["match"] = "unique" if len(hit) == 1 else "ambiguous"
    if len(levels) == 1:
        out["level"] = levels.pop()
    return out


def overlay_envidat(out, a, env, regions):
    """Level, sub-level, height and aspects from EnviDat .535 where it has the day; the problem stays the one of the PDF.

    EnviDat holds the evening forecast. Where the 08:00 bulletin of the day changed it, the 08:00 PDF counts.
    """
    reg = regions.at(a.lon, a.lat)
    e = env.get((int(reg.split("-")[1]), a.date)) if reg else None
    if e is None:
        return out
    x, alt, asp = e
    new = (math.floor(x + .34), SUBNUM.get(round(x % 1 * 100), ""), alt, ";".join(asp))
    old = tuple(out.get(k) or None for k in ("level", "sublevel", "core_elev_min_m", "core_aspects"))
    if out["issue"].endswith("T08:00") and old != tuple(v or None for v in new):
        return out
    out |= {"source": "envidat535", "level": math.floor(x + .34), "sublevel": SUBNUM.get(round(x % 1 * 100), ""), "match": "unique",
            "core_elev_min_m": alt, "core_aspects": ";".join(asp)}
    out["region_text"] = " / ".join(t for t in (reg, out.get("region_text")) if t)
    return out


def load_envidat(path):
    f = pd.read_csv(path)
    f = f[f["level_detail_numeric"].notna()]
    out = {}
    for k, g in f.groupby(["sector_id", "date"]):
        alt = g["altitude"].iloc[0]
        out[k] = (float(g["level_detail_numeric"].iloc[0]), None if alt != alt else int(alt),
                  [SECTORS[int(v) // 45] for v in sorted(g.loc[g["aspectActive"] == 1, "aspect"])])
    return out


def one_day(job):
    """A bulletin is a "region" bulletin if it has "Gebiet" headers with small maps, else prose."""
    if job[0] >= FIRST_REGIONS:
        day, res = pdf_day(job)
        if res.get("areas"):
            return day, res
        (Path(job[4]) / "parsed" / f"{day}.json").unlink(missing_ok=True)
    return prose_day(job)


def region_names(cache):
    """Region id -> name, from the structured bulletins in the cache."""
    out = {}
    for f in sorted((cache / "caaml").glob("*.json")):
        for b in json.loads(f.read_bytes() or b"{}").get("bulletins", []):
            out.update({r["regionID"]: r["name"] for r in b["regions"]})
    return out


def main(repo, cache, envidat):
    repo, cache = Path(repo), Path(cache)
    (cache / "parsed").mkdir(exist_ok=True)
    acc = accidents(repo / "docs/research/avalanche-accidents/data/slf-accidents-since-1970.csv")
    regions = Regions(repo / "public/data/regions.geojson")
    env = load_envidat(envidat)
    hits, jobs = {}, []
    for day, g in acc.groupby("date"):
        f = cache / "lookup" / f"{day}.json"
        hit = fetch.in_force(f, day) if f.exists() else None
        pdf = cache / "pdf" / hit[1].rsplit("/", 1)[1] if hit else None
        if pdf is None or not pdf.exists() or not pdf.stat().st_size:
            continue
        hits[day] = hit
        jobs.append((day, hit[0], str(pdf), [(r.id, r.lon, r.lat, tuple(v.tolist() for v in regions.points(k)) if (k := regions.at(r.lon, r.lat)) else None)
                                                 for r in g.itertuples()], str(cache)))
    with ProcessPoolExecutor() as pool:
        parsed = dict(pool.map(one_day, jobs))
    out = []
    for a in acc.itertuples():
        r = None
        if a.date >= fetch.FIRST_CAAML:
            r = caaml(a, cache, regions)
        if r:
            pass
        elif a.date in parsed and "maps" in parsed[a.date]:
            r = prose_pdf(a, parsed[a.date], regions)
        elif a.date in parsed:
            r = overlay_envidat(region_pdf(a, parsed[a.date], regions), a, env, regions)
        out.append(r or row(a, issue=hits[a.date][0] if a.date in hits else ""))
    d = pd.DataFrame(out)
    d["area"] = d["region_text"]  # heading or letter of the danger area, for checking only
    names = region_names(cache)
    d["region_text"] = [f"{r} {names.get(r, '')}".strip() if (r := regions.at(a.lon, a.lat)) else "" for a in acc.itertuples()]
    d.loc[d["match"] == "none", "region_text"] = ""
    for c in ("level", "core_elev_min_m"):
        d[c] = d[c].astype("Int64")
    d = d.sort_values(["date", "avalanche_id"])
    d[COLS].to_csv(repo / "docs/research/avalanche-accidents/data/accident-bulletins.csv", index=False)
    d[COLS + ["area", "zones"]].to_csv(cache / "accident-bulletins-detail.csv", index=False)
    print(d.assign(year=d["date"].str[:4]).groupby(["source", "match"], dropna=False).size())


if __name__ == "__main__":
    main(*sys.argv[1:4])
