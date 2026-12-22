#!/usr/bin/env python3
"""Human-triggered avalanches vs GPS touring points by forecast sub-level, winter 2023/24.

Open data: EnviDat doi 10.16904/envidat.535 (CC BY-SA): "GPS data and human-triggered avalanches" and
"Avalanche forecast".  Usage (needs pandas + numpy):
    python3 -I sublevel_ratio.py <tracksavalanches_parametersubset.csv> <bulletinprepared.csv> <regions.geojson>

The GPS points are a sample, so only ratios BETWEEN rows mean anything. One winter: small numbers, wide intervals.
"""
import json
import math
import sys

import numpy as np
import pandas as pd

NAMES = {1.0: "1", 1.67: "2-", 2.0: "2=", 2.33: "2+", 2.67: "3-", 3.0: "3=", 3.33: "3+", 3.67: "4-", 4.0: "4=", 4.33: "4+"}


def to_wgs84(e, n):
    """swisstopo's approximate formula, LV03 coordinates (about 1 m)."""
    y, x = (e - 600000) / 1e6, (n - 200000) / 1e6
    lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y**3
    lat = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.0140 * x**3
    return lon * 100 / 36, lat * 100 / 36


def inside(px, py, ring):
    r = np.asarray(ring)
    x1, y1, x2, y2 = r[:-1, 0], r[:-1, 1], r[1:, 0], r[1:, 1]
    hit = np.zeros(len(px), bool)
    for a, b, c, d in zip(x1, y1, x2, y2):
        if b != d:
            hit ^= ((b > py) != (d > py)) & (px < (c - a) * (py - b) / (d - b) + a)
    return hit


def wilson(k, n, z=1.96):
    if n == 0:
        return float("nan"), float("nan")
    p, q = k / n, 1 + z * z / n
    mid, half = (p + z * z / (2 * n)) / q, z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / q
    return mid - half, mid + half


def main(points, forecast, regions):
    t = pd.read_csv(points)
    f = pd.read_csv(forecast)
    lon, lat = to_wgs84(t["X"].to_numpy(), t["Y"].to_numpy())
    t["sector_id"] = -1
    for ft in json.load(open(regions))["features"]:
        g = ft["geometry"]
        for poly in g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]:
            t.loc[inside(lon, lat, poly[0]), "sector_id"] = int(ft["properties"]["id"].split("-")[1])
    print(f"points {len(t)}, outside every region {(t['sector_id'] < 0).sum()}, {t['date'].min()} to {t['date'].max()}")
    t["aspect"] = t["aspect"].astype(int)
    f = f.drop_duplicates(["sector_id", "date", "aspect"])
    m = t.merge(f, on=["sector_id", "date", "aspect"], how="left")
    known = m["level_detail_numeric"].notna()
    print(f"with a dry-snow forecast of level 2 or more: {known.sum()}; without (level 1 or none): {(~known).sum()} "
          f"(events {m.loc[~known, 'event'].sum()})\n")
    k = m[known & (m["level_detail_numeric"] > 1)].copy()
    k["core"] = (k["aspectActive"] == 1) & (k["ele"] >= k["altitude"])
    k["sub"] = k["level_detail_numeric"].round(2).map(NAMES)

    def show(groups, title, base=None):
        groups = [(n, g) for n, g in groups if len(g)]
        print(f"### {title}\n\n| group | avalanches | GPS points | avalanches per 1000 points (95 % CI) | relative |\n|---|---|---|---|---|")
        rate = {n: g["event"].mean() for n, g in groups}
        ref = rate[base] if base else next(iter(rate.values()))
        for n, g in groups:
            e, c = int(g["event"].sum()), len(g)
            lo, hi = wilson(e, c)
            print(f"| {n} | {e} | {c - e} | {1000 * e / c:.0f} ({1000 * lo:.0f}-{1000 * hi:.0f}) | {rate[n] / ref:.1f} |")
        print()

    order = [s for s in NAMES.values() if s in set(k["sub"])]
    show([(s, k[(k["sub"] == s) & k["core"]]) for s in order], "Inside the core zone, by published sub-level", "2=")
    show([(s, k[(k["sub"] == s) & ~k["core"]]) for s in order], "Outside the core zone, by published sub-level", "2=")
    k["lvl"] = k["sub"].str[0]
    show([(f"level {v} {w}", k[(k["lvl"] == v) & (k["core"] == c)]) for v in "23" for w, c in (("outside", False), ("core", True))],
         "Core zone or not, by level", "level 2 outside")
    k["where"] = np.select(
        [k["core"], (k["ele"] >= k["altitude"]), (k["aspectActive"] == 1)],
        ["core zone", "right elevation, other aspect", "right aspect, too low"], "neither")
    show([(f"level {v}, {w}", k[(k["lvl"] == v) & (k["where"] == w)]) for v in "23"
          for w in ("core zone", "right elevation, other aspect", "right aspect, too low", "neither")],
         "Which part of the core zone is missed", "level 2, core zone")


if __name__ == "__main__":
    main(*sys.argv[1:4])
