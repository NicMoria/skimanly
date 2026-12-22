#!/usr/bin/env python3
"""Backtest: did accidents happen on the kind of tour the app calls "Not today"?  Prints the tables of BACKTEST.md.

    python3 -I backtest.py tours   <repo> <steps35.json>
    python3 -I backtest.py patches <repo> <gps patches.csv> <EnviDat .535 GPS points.csv>
    python3 -I backtest.py snow    <repo> <imis_daily_snow.csv> <rf2 weather.csv> <station days .pkl ...>

tours: for every touring accident since Oct 2004 with a good position, the app's tours within 100 m of it are compared
with the app's other tours within 10 km (same day, same weather, about the same bulletin): conditional logistic
regression on the kind of steep ground a tour has, adjusted for its length. This says which terrain had more accidents
than its neighbours on that day; it cannot see how many people were on each tour. Needs pandas, numpy, scipy.

snow: snow and weather on accident days against the same station on other days 8 to 45 days away, then against such days
(8 to 60 days away) with the same danger level (rf2 file: EnviDat, danger level per station and day, up to 2020).
"""
import glob
import json
import math
import sys

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from scipy.spatial import cKDTree

KX, KY = 76.3e3, 111.2e3
CAP = {"L": 1, "WS": 2, "ZS": 3, "S": 4}
STEP_METERS, RED_METERS = 130, 45  # src/lib/risk.ts
KINDS = ["below the limit", "avoidable steps only", "under 45 m", "45-130 m, no way around", "130-400 m", "over 400 m"]


def cap(grade):
    g = (grade or "").upper().strip()
    return next((CAP.get(k, 5) for k in ("SS", "AS", "EX", "ZS", "WS", "L", "S") if g.startswith(k)), 5)


def ci(b, se):
    return f"{math.exp(b):.2f} ({math.exp(b - 1.96 * se):.2f}–{math.exp(min(b + 1.96 * se, 9)):.2f})"


class Tours:
    def __init__(self, repo, steps):
        t = [json.load(open(f)) for f in sorted(glob.glob(f"{repo}/public/data/tours/st-*.json"))]
        st = json.load(open(steps))
        self.len = []
        for x in t:
            g = np.clip(np.diff(np.array(x["d"], float)), 0, None)
            self.len.append((np.r_[0, g] + np.r_[g, 0]) / 2)
        self.sc = [np.minimum(x["sc"], cap(x["difficulty"])) for x in t]
        self.st = [np.array(st.get(x["id"], [0] * len(x["sc"]))) for x in t]
        self.km = [math.log(v.sum()) for v in self.len]
        self.tree = cKDTree(np.concatenate([np.c_[np.array(x["lon"]) * KX, np.array(x["lat"]) * KY] for x in t]))
        self.own = np.concatenate([np.full(len(x["lat"]), k) for k, x in enumerate(t)])
        self.memo = {}

    def kind(self, k, T):
        """Kind of ground of class >= T on tour k (index into KINDS)."""
        if (k, T) not in self.memo:
            s = self.sc[k] >= T
            m = self.len[k][s].sum()
            step = m >= 1 and (self.st[k][s] > 0).all() and (self.st[k][s] <= T).all() and m <= STEP_METERS + 5
            self.memo[k, T] = 0 if m < 1 else 1 if step else 2 if m < RED_METERS else 3 if m <= STEP_METERS + 5 else 4 if m <= 400 else 5
        return self.memo[k, T]

    def eased(self, k, T):
        """0 = under 45 m of class >= T; 1 = 45 m or more of class T and nothing steeper; 2 = steeper ground too."""
        a, b = (self.len[k][self.sc[k] >= c].sum() for c in (T, T + 1))
        return 0 if a < RED_METERS else 1 if b < 1 else 2

    def near(self, a, r):
        return set(self.own[self.tree.query_ball_point((a.lon * KX, a.lat * KY), r)])


def matched(tours, acc, T, near=100, fn="kind", names=KINDS, label=""):
    n = len(names)
    sets, cnt = [], np.zeros((n, 2))
    for a in acc.itertuples():
        case = tours.near(a, near)
        ctl = tours.near(a, 10_000) - tours.near(a, 500)
        if not case or len(ctl) < 3:
            continue
        x = []
        for group, col in ((case, 0), (ctl, 1)):
            for k in group:
                c = getattr(tours, fn)(k, T)
                cnt[c, col] += 1 / len(group)
                x.append([*(c == j for j in range(1, n)), tours.km[k]])
        sets.append((np.array(x, float), len(case)))
    if len(sets) < 15:
        print(f"\n**{label}**: only {len(sets)} accidents, not analysed.")
        return

    def nll(b):
        f, g = 0.005 * b @ b, 0.01 * b  # a trace of shrinkage keeps empty groups finite
        for x, m in sets:
            w = np.exp(x @ b - (x @ b).max())
            f -= math.log(w[:m].sum() / w.sum())
            g = g - (w[:m] @ x[:m] / w[:m].sum() - w @ x / w.sum())
        return f, g

    r = minimize(nll, np.zeros(n), jac=True, method="BFGS")
    se = np.sqrt(np.diag(r.hess_inv))
    N = len(sets)
    print(f"\n**{label}** ({N} accidents)\n\n| tours with ... | accident tours | other tours nearby | odds (95 %) |\n|---|---|---|---|")
    for j, name in enumerate(names):
        print(f"| {name} | {cnt[j, 0] / N * 100:.0f} % ({cnt[j, 0]:.0f}) | {cnt[j, 1] / N * 100:.0f} % | {'1' if j == 0 else ci(r.x[j - 1], se[j - 1])} |")


def cmd_tours(repo, steps):
    t = Tours(repo, steps)
    a = pd.read_csv(f"{repo}/docs/research/avalanche-accidents/data/accidents-enriched.csv", low_memory=False)
    a = a[(a.date >= "2004-10-01") & a.activity.str.contains("tour") & a.coord_accuracy_m.isin([0, 100])]
    core = a.in_core_zone.astype(str).str.lower() == "true"
    out = a.in_core_zone.astype(str).str.lower() == "false"
    L2, L3 = a.level == 2, a.level == 3
    print("## Steep ground from the red limit on: 40° at level 2 in the core zone and level 3 outside it, 35° at level 3 in it")
    matched(t, a[L2 & core], 3, label="level 2, core zone, from 40°")
    for r in (50, 200):
        matched(t, a[L2 & core], 3, r, label=f"same, tours within {r} m")
    matched(t, a[L2 & core & (a.date < "2015-10-01")], 3, 200, label="same, within 200 m, winters 2004/05–2014/15")
    matched(t, a[L2 & core & (a.date >= "2015-10-01")], 3, 200, label="same, within 200 m, winters from 2015/16")
    matched(t, a[L3 & core], 2, label="level 3, core zone, from 35°")
    matched(t, a[L3 & out], 3, label="level 3, outside the core zone, from 40°")
    if "bulletin_problems" in a:
        p = a.bulletin_problems.fillna("")
        for label, sel in {
            "old snow named": p.str.contains("persistent"), "no old snow named": (p != "") & ~p.str.contains("persistent"),
            "gliding snow named": p.str.contains("gliding"), "neither old, wet nor gliding snow": (p != "") & ~p.str.contains("persistent|wet|gliding"),
        }.items():
            matched(t, a[L2 & core & sel], 3, 200, label=f"level 2, core zone, from 40°, within 200 m, {label}")
    print("\n## The minus sub-levels: is the class that a minus would ease as bad as at the plain level?")
    names = ["under 45 m in red", "only the eased class", "steeper ground too"]
    for label, sel, T in (("3−, core zone, eased = 35–40°", L3 & core & (a.sublevel == "-"), 2), ("3= and 3+, same classes", L3 & core & a.sublevel.isin(["=", "+"]), 2)):
        matched(t, a[sel], T, 200, "eased", names, f"{label}, within 200 m")
    s = a[(a.date >= "2022-10-01") & core & a.sublevel.notna()].copy()
    s["slope"] = s.slope_recorded.fillna(s.map_slope_class.map({0: "0_30", 1: "30_35", 2: "35_40", 3: "40_45", 4: "45_90", 5: "45_90"}))
    print("\n**Touring accidents in the core zone by sub-level and slope, winters from 2022/23**\n")
    print(s.groupby([s.level.astype(int).astype(str) + s.sublevel, "slope"]).size().unstack(fill_value=0).to_string())


def cmd_patches(repo, gps, points):
    a = pd.read_csv(f"{repo}/docs/research/avalanche-accidents/data/accidents-enriched.csv", low_memory=False)
    a = a[a.activity.str.contains("tour") & (a.coord_accuracy_m == 0)].rename(columns={"map_slope_class": "class", "patch_extent_m_30": "extent30", "patch_extent_m_35": "extent35", "patch_larger_30": "more30"})
    g = pd.read_csv(gps)
    u = g[pd.read_csv(points).reset_index().set_index("index").event.reindex(g.id).to_numpy() == 0]
    print("| steep ground (class ≥ 35°) | accidents | GPS points | odds at equal steepness (95 %) |\n|---|---|---|---|")
    for name, f, dom in (
        ("whole ≥ 30° slope up to 200 m", lambda x: (x.extent30 <= 200) & (x.more30 == 0), lambda x: x["class"] >= 2),
        ("patch ≥ 35° up to 60 m in a larger slope", lambda x: x.extent35 <= 60, lambda x: (x["class"] >= 2) & (x.extent30 > 200)),
    ):
        A, U = a[dom(a)], u[dom(u)]
        n = d = P = Q = RS = 0.0
        for c in range(2, 6):  # Mantel-Haenszel over the slope class
            w, x = f(A[A["class"] == c]).sum(), (~f(A[A["class"] == c])).sum()
            y, z = f(U[U["class"] == c]).sum(), (~f(U[U["class"] == c])).sum()
            N = w + x + y + z
            if N:
                r, s, p, q = w * z / N, x * y / N, (w + z) / N, (x + y) / N
                n, d, P, Q, RS = n + r, d + s, P + p * r, Q + p * s + q * r, RS + q * s
        se = math.sqrt(P / (2 * n * n) + Q / (2 * n * d) + RS / (2 * d * d))
        print(f"| {name} | {f(A).sum()} of {len(A)} | {f(U).sum()} of {len(U)} | {ci(math.log(n / d), se)} |")


def cmd_snow(repo, snow, levels, *days):
    a = pd.read_csv(f"{repo}/docs/research/avalanche-accidents/data/accidents-enriched.csv", low_memory=False)
    a = a[a.activity.str.contains("tour")]
    s = pd.read_csv(snow)
    s["day"] = pd.to_datetime(s.measure_date.str.slice(0, 10))
    s = s.sort_values(["station_code", "day"])
    s["hn3"] = s.groupby("station_code").HN_1D.transform(lambda v: v.rolling(3, min_periods=3).sum())
    w = pd.concat([pd.read_pickle(f) for f in days])
    w = w[w.n >= 20]
    r = pd.read_csv(levels, usecols=["datum", "station_code", "dangerLevel"])
    days_at = {k: pd.DatetimeIndex(pd.to_datetime(g.datum).unique()) for k, g in r.groupby(["station_code", "dangerLevel"])}
    for col, st, tab, edges, names in (
        ("new_snow_72h_cm", "snow_station", s.set_index(["station_code", "day"]).hn3, [5, 20, 40], ["under 5 cm", "5–20", "20–40", "over 40 cm"]),
        ("wind_mean_24h_ms", "wind_station", w.set_index(["st", "day"]).vw_mean, [3, 6, 10], ["under 3 m/s", "3–6", "6–10", "over 10 m/s"]),
        ("temp_mean_24h_c", "temp_station", w.set_index(["st", "day"]).ta_mean, [-10, -5, 0], ["under −10 °C", "−10…−5", "−5…0", "over 0 °C"]),
    ):
        tab = tab.dropna().sort_index()
        for label, level, far, least in (("all accidents", None, 45, 20), ("level 2, against level 2 days", 2, 60, 8), ("level 3, against level 3 days", 3, 60, 8)):
            obs, exp = np.zeros(4), np.zeros(4)
            for r in a[a[col].notna() & a[st].notna() & ((level is None) | (a.level == level))].itertuples():
                q = tab.loc[getattr(r, st)]
                dd = np.abs((q.index - pd.Timestamp(r.date)).days)
                m = (dd >= 8) & (dd <= far)
                if level:
                    m &= q.index.isin(days_at.get((getattr(r, st), level), []))
                c = q[m].to_numpy()
                if len(c) >= least:
                    obs[np.digitize(getattr(r, col), edges)] += 1
                    exp += np.bincount(np.digitize(c, edges), minlength=4) / len(c)
            k = obs / exp / (obs[0] / exp[0])
            print(f"\n{col}, {label}: " + "; ".join(f"{n} {o:.0f} accidents, {e:.0f} expected (×{x:.1f})" for n, o, e, x in zip(names, obs, exp, k)))
    v = a[a.lee_slope.notna()]
    print(f"\nlee slope: {v.lee_slope.mean() * 100:.0f} % of {len(v)} accidents (3 of 8 aspects = 38 %)")


{"tours": cmd_tours, "patches": cmd_patches, "snow": cmd_snow}[sys.argv[1]](*sys.argv[2:])
