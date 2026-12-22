#!/usr/bin/env python3
"""One row per recorded recreational accident (tour or off-piste) since Oct 1997, with every data point we can attach.

    python3 -I enrich_accidents.py <repo> <patches.csv> <station-days.pkl ...> --snow <imis_daily_snow.csv> --stations <imis_stations.csv>

Joins: slope patch at the start zone (steep-patches.mjs), nearest route of the app, SLF warning region, snow and weather at
the nearest IMIS stations of similar height (24 h ending about noon on the day), and, if data/accident-bulletins.csv is
there, that day's bulletin (accident_bulletins*.py). Empty = not known; nothing is guessed. Needs pandas, numpy, scipy.
Data: SLF accident file and IMIS (CC BY 4.0, WSL-SLF), swisstopo slope classes.
"""
import argparse
import glob
import json
import os

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

KX, KY = 76.3e3, 111.2e3  # metres per degree at 46.6 N
ASP = {"N": 0, "NE": 45, "E": 90, "SE": 135, "S": 180, "SW": 225, "W": 270, "NW": 315}


def inside(x, y, ring):
    hit = False
    for (a, b), (c, d) in zip(ring[:-1], ring[1:]):
        if (b > y) != (d > y) and x < (c - a) * (y - b) / (d - b) + a:
            hit = not hit
    return hit


def region_of(x, y, regs):
    for rid, polys, (a, b, c, d) in regs:
        if a <= x <= c and b <= y <= d and any(inside(x, y, p[0]) for p in polys):
            return rid
    return ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("repo")
    ap.add_argument("patches")
    ap.add_argument("days", nargs="+")
    ap.add_argument("--snow", required=True)
    ap.add_argument("--stations", required=True)
    a = ap.parse_args()
    data = os.path.join(a.repo, "docs/research/avalanche-accidents/data")
    d = pd.read_csv(f"{data}/slf-accidents-since-1970.csv", skiprows=3)
    d = d[(d.date >= "1997-10-01") & d.activity.fillna("").str.contains("tour|offpiste")].reset_index(drop=True)
    o = pd.DataFrame({
        "avalanche_id": d["avalanche.id"], "date": d.date, "winter": d["hydrological.year"], "canton": d.canton,
        "activity": d.activity, "lat": d["start.zone.coordinates.latitude"], "lon": d["start.zone.coordinates.longitude"],
        "coord_accuracy_m": d["coordinates.quality"], "elevation_m": d["start.zone.elevation"],
        "aspect": d["start.zone.slope.aspect"], "slope_recorded": d["start.zone.inclination"],
        "dead": d["number.dead"], "caught": d["number.caught"], "buried": d["number.fully.buried"],
        "level": d["forecasted.dangerlevel.rating1"], "sublevel": d["forecasted.dangerlevel.rating1.subdivision"],
        "in_core_zone": d["forecasted.most.dangerous.aspect.and.elevation"],
    })
    p = pd.read_csv(a.patches).set_index("id")
    p.columns = ["map_slope_class"] + [f"{k}_{t}" for t in (30, 35, 40, 45) for k in ("patch_area_m2", "patch_extent_m", "patch_larger")]
    o = o.join(p, on="avalanche_id")

    pts, own, ids = [], [], []
    for f in sorted(glob.glob(f"{a.repo}/public/data/tours/st-*.json")):
        t = json.load(open(f))
        pts.append(np.c_[np.array(t["lon"]) * KX, np.array(t["lat"]) * KY])
        own += [len(ids)] * len(t["lat"])
        ids.append(t["id"])
    tree = cKDTree(np.concatenate(pts))
    has = o.lat.notna()
    dist, i = tree.query(np.c_[o.lon[has] * KX, o.lat[has] * KY])
    o.loc[has, "nearest_route"] = [ids[own[k]] for k in i]
    o.loc[has, "route_distance_m"] = dist.round()

    regs = []
    for g in json.load(open(f"{a.repo}/public/data/regions.geojson"))["features"]:
        c = g["geometry"]["coordinates"]
        polys = [c] if g["geometry"]["type"] == "Polygon" else c
        q = np.concatenate([np.array(x[0]) for x in polys])
        regs.append((g["properties"]["id"], polys, (*q.min(0), *q.max(0))))
    o["slf_region"] = [region_of(x, y, regs) if x == x else "" for x, y in zip(o.lon, o.lat)]

    # snow and weather: the station with data that day that is closest in distance and height
    st = pd.read_csv(a.stations).set_index("station_code")
    w = pd.concat([pd.read_pickle(f) for f in a.days])
    w = w[w.n >= 20]
    s = pd.read_csv(a.snow)
    s["day"] = pd.to_datetime(s.measure_date.str.slice(0, 10))
    s = s.sort_values(["station_code", "day"])
    s["hn3"] = s.groupby("station_code").HN_1D.transform(lambda x: x.rolling(3, min_periods=3).sum())
    byday_s = {k: g for k, g in s[s.HS.notna()].groupby("day")}
    byday_w = {k: g for k, g in w[w.vw_mean.notna()].groupby("day")}
    byday_t = {k: g for k, g in w[w.ta_mean.notna()].groupby("day")}
    w3 = w.set_index(["st", "day"])[["u", "v"]].sort_index()

    def nearest(tab, code, lat, lon, el):
        if tab is None:
            return None
        m = st.reindex(tab[code])
        km = np.hypot((m.lon.to_numpy() - lon) * KX, (m.lat.to_numpy() - lat) * KY) / 1000
        dz = np.abs(m.elevation.to_numpy() - el)
        cost = km / 10 + dz / 300
        cost[(km > 30) | (dz > 900) | np.isnan(cost)] = np.inf
        k = int(np.argmin(cost)) if len(cost) else 0
        return None if not len(cost) or not np.isfinite(cost[k]) else (tab.iloc[k], km[k], dz[k])

    rows = []
    for r in o.itertuples():
        x = {}
        day = pd.Timestamp(r.date)
        if r.lat == r.lat and r.elevation_m == r.elevation_m:
            n = nearest(byday_s.get(day), "station_code", r.lat, r.lon, r.elevation_m)
            if n:
                x |= {"snow_station": n[0].station_code, "snow_station_km": round(n[1], 1), "snow_station_dz_m": round(n[2]),
                      "snow_depth_cm": n[0].HS, "new_snow_24h_cm": n[0].HN_1D, "new_snow_72h_cm": n[0].hn3}
            n = nearest(byday_t.get(day), "st", r.lat, r.lon, r.elevation_m)
            if n:
                x |= {"temp_station": n[0].st, "temp_mean_24h_c": round(n[0].ta_mean, 1), "temp_max_24h_c": round(n[0].ta_max, 1)}
                y = byday_t.get(day - pd.Timedelta(days=1))
                y = y[y.st == n[0].st] if y is not None else []
                if len(y):
                    x["temp_change_24h_c"] = round(n[0].ta_mean - y.iloc[0].ta_mean, 1)
            n = nearest(byday_w.get(day), "st", r.lat, r.lon, r.elevation_m + 200)  # wind: rather higher than lower
            if n:
                x |= {"wind_station": n[0].st, "wind_mean_24h_ms": round(n[0].vw_mean, 1), "wind_gust_24h_ms": n[0].vw_max}
                u = v = 0.0
                for k in range(3):
                    key = (n[0].st, day - pd.Timedelta(days=k))
                    if key in w3.index:
                        u += np.nan_to_num(w3.loc[key, "u"])
                        v += np.nan_to_num(w3.loc[key, "v"])
                if u or v:  # snow drift goes with the cube of the wind speed above 4 m/s
                    frm = np.degrees(np.arctan2(u, v)) % 360
                    x["drift_wind_from_deg_72h"] = round(frm)
                    if r.aspect in ASP:
                        x["lee_slope"] = int(abs((ASP[r.aspect] - (frm + 180) + 180) % 360 - 180) <= 67.5)
        rows.append(x)
    o = pd.concat([o, pd.DataFrame(rows)], axis=1)
    f = f"{data}/accident-bulletins.csv"
    if os.path.exists(f):
        b = pd.read_csv(f).drop(columns=["date"]).set_index("avalanche_id").add_prefix("bulletin_")
        o = o.join(b, on="avalanche_id")
    for c in o.columns:
        if o[c].dtype == float and (o[c].dropna() % 1 == 0).all():
            o[c] = o[c].astype("Int64")
    o.to_csv(f"{data}/accidents-enriched.csv", index=False)
    print(len(o), "accidents;", o.shape[1], "fields; filled share (%):")
    print((o.notna() & (o != "")).mean().mul(100).round().astype(int).to_string())


main()
