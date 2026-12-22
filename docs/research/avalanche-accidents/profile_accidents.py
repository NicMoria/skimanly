#!/usr/bin/env python3
"""Profile the SLF avalanche-accident CSVs from EnviDat (doi 10.16904/envidat.411 and .412).

Usage:  python3 -I profile_accidents.py <accidents.csv>      (needs pandas; prints Markdown)

Counts only. Accident counts are NOT risk: they carry no information on how many people were out.
"""
import sys

import pandas as pd

SHORT = {
    "start.zone.coordinates.latitude": "coordinates",
    "coordinates.quality": "coordinate accuracy (m)",
    "start.zone.elevation": "elevation",
    "start.zone.slope.aspect": "aspect",
    "start.zone.inclination": "slope angle class",
    "forecasted.dangerlevel.rating1": "danger level",
    "forecasted.dangerlevel.rating1.subdivision": "sub-level (-, =, +)",
    "forecasted.most.dangerous.aspect.and.elevation": "inside core zone (true/false)",
    "activity": "activity",
    "municipality": "municipality",
}
SLOPE = ["0_30", "30_35", "35_40", "40_45", "45_90"]
ASPECT = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
CORE = "forecasted.most.dangerous.aspect.and.elevation"
DL = "forecasted.dangerlevel.rating1"


def table(df):
    head = [str(df.index.name or "")] + [str(c) for c in df.columns]
    rows = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    rows += ["| " + " | ".join(str(v) for v in r) + " |" for r in df.itertuples()]
    print("\n".join(rows) + "\n")


def with_share(s):
    return pd.DataFrame({"n": s, "%": (100 * s / s.sum()).round(1)})


def main(path):
    with open(path, encoding="utf-8") as fh:  # the header line follows a few title lines
        skip = next(i for i, line in enumerate(fh) if line.startswith("avalanche.id"))
    d = pd.read_csv(path, skiprows=skip, dtype={CORE: "string"})
    d["winter"] = d["hydrological.year"].str[:4].astype(int)  # 2004 = winter 2004/05
    act = d["activity"].fillna("")
    d["tour"], d["off"] = act.str.contains("tour"), act.str.contains("offpiste")
    rec = d[d["tour"] | d["off"]]
    print(f"## {len(d)} accidents, {d['date'].min()} to {d['date'].max()}\n")
    print(f"Recreational (tour or off-piste): {len(rec)}; tour: {d['tour'].sum()}; off-piste: {d['off'].sum()}; "
          f"with a death: {(d['number.dead'] > 0).sum()}\n")

    print("### Missing values, % of records\n")
    last = d["winter"].max()
    cuts = {f"all ({len(d)})": d}
    for a, b in ((1900, 1994), (1995, 2003), (2004, 2021), (2022, last)):
        part = d[d["winter"].between(a, b)]
        cuts[f"{max(a, d['winter'].min())}/-{b}/ ({len(part)})"] = part
    miss = pd.DataFrame({k: [round(100 * v[c].isna().mean(), 1) for c in SHORT] for k, v in cuts.items()},
                        index=pd.Index(SHORT.values(), name="field"))
    table(miss)

    print("### Stated coordinate accuracy, recreational\n")
    q = rec["coordinates.quality"].fillna(-1).astype(int).replace({-1: "missing"})
    table(with_share(q.value_counts().rename_axis("metres")))

    era = rec[rec["winter"] >= 2004]
    for name, r in (("tour", era[era["tour"]]), ("off-piste", era[era["off"] & ~era["tour"]])):
        print(f"## {name}, winters 2004/05 onwards (danger level recorded): {len(r)}\n")
        print("### Danger level\n")
        t = with_share(r[DL].value_counts().sort_index().rename_axis("level"))
        t["with a death"] = r[r["number.dead"] > 0][DL].value_counts().reindex(t.index).fillna(0).astype(int)
        t.index = t.index.astype(int)
        t.index.name = "level"
        table(t)
        print("### Inside the core zone, by danger level\n")
        c = pd.crosstab(r[DL].dropna().astype(int), r[CORE])
        c["% inside"] = (100 * c.get("true", c.get("True")) / c.sum(axis=1)).round(1)
        c.index.name = "level"
        table(c)
        print("### Sub-level (published since 2022/23)\n")
        s = r[(r["winter"] >= 2022) & r[DL].notna()]
        lab = s[DL].astype(int).astype(str) + s["forecasted.dangerlevel.rating1.subdivision"].fillna(" (none)")
        order = ["1 (none)", "2-", "2=", "2+", "2 (none)", "3-", "3=", "3+", "3 (none)", "4-", "4=", "4+", "4 (none)"]
        vc = lab.value_counts()
        table(with_share(vc.reindex([o for o in order if o in vc.index]).rename_axis("sub-level")))
        print("### Slope angle (steepest point in the start zone) by danger level\n")
        x = pd.crosstab(r["start.zone.inclination"].fillna("missing"),
                        r[DL].fillna(0).astype(int).replace({0: "no level"}), margins=True)
        x = x.reindex([i for i in SLOPE + ["missing", "All"] if i in x.index])
        x.index.name = "degrees"
        table(x)
        print("### Aspect\n")
        table(with_share(r["start.zone.slope.aspect"].value_counts().reindex(ASPECT).fillna(0).astype(int)
                         .rename_axis("aspect")))
        print("### Elevation\n")
        e = pd.cut(r["start.zone.elevation"], [0, 1500, 1800, 2100, 2400, 2700, 3000, 5000], right=False)
        table(with_share(e.value_counts().sort_index().rename_axis("metres")))


if __name__ == "__main__":
    main(sys.argv[1])
