#!/usr/bin/env python3
"""IMIS station files (30 min values) -> one row per station and day: the 24 h ending 11:00 UTC (about noon) of that day.

    python3 -I station_days.py <dir with <STATION>.csv files> <out.pkl> [shard/of]

Files: https://measurement-data.slf.ch/imis/data/by_station/ (WSL-SLF, CC BY 4.0; 251 files, about 7 GB). u and v are the
wind vector weighted with the cube of the speed above 4 m/s (snow drift).
"""
import glob
import os
import sys

import numpy as np
import pandas as pd

COLS = ["TA_30MIN_MEAN", "VW_30MIN_MEAN", "VW_30MIN_MAX", "DW_30MIN_MEAN", "HS"]
i, n = map(int, (sys.argv[3] if len(sys.argv) > 3 else "0/1").split("/"))
out = []
for f in sorted(glob.glob(os.path.join(sys.argv[1], "*.csv")), key=os.path.getsize)[i::n]:
    with open(f) as fh:
        head = fh.readline().strip().split(",")
    use = [c for c in COLS if c in head]
    if not {"TA_30MIN_MEAN", "VW_30MIN_MEAN"} & set(use):
        continue
    d = pd.read_csv(f, usecols=["measure_date", *use]).reindex(columns=["measure_date", *COLS])
    t = pd.to_datetime(d.measure_date.str.slice(0, 19))
    keep = (t.dt.month >= 10) | (t.dt.month <= 6)
    d, t = d[keep], t[keep]
    if not len(d):
        continue
    w = d.VW_30MIN_MEAN.where(d.VW_30MIN_MEAN.between(0, 60))
    r = np.deg2rad(d.DW_30MIN_MEAN)
    g = pd.DataFrame({
        "day": (t + pd.Timedelta(hours=13)).dt.floor("D"),
        "ta": d.TA_30MIN_MEAN.where(d.TA_30MIN_MEAN.between(-45, 35)), "vw": w,
        "vx": d.VW_30MIN_MAX.where(d.VW_30MIN_MAX.between(0, 90)),
        "u": w.where(w > 4) ** 3 * np.sin(r), "v": w.where(w > 4) ** 3 * np.cos(r), "hs": d.HS.where(d.HS.between(0, 900)),
    }).groupby("day")
    a = g.agg(n=("ta", "size"), ta_mean=("ta", "mean"), ta_max=("ta", "max"), vw_mean=("vw", "mean"), vw_max=("vx", "max"),
              u=("u", "sum"), v=("v", "sum"), hs=("hs", "last")).reset_index()
    a.insert(0, "st", os.path.basename(f)[:-4])
    out.append(a)
pd.concat(out).to_pickle(sys.argv[2])
