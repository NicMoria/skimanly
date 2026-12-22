"""How much does the slope angle change when the accident coordinates are off by 50-250 m?

Usage: python slope_vs_position.py <accidents.csv> <tile cache dir> [n]
Needs numpy, pandas, tifffile, imagecodecs. Downloads one 2 m swissALTI3D tile (~1 MB, swisstopo open data) per
sampled tour accident. Slope is measured on a 10 m grid; "steepest nearby" = maximum within 20 m of the point.
"""
import json, os, sys, time, urllib.request
import numpy as np, pandas as pd, tifffile

CSV, CACHE = sys.argv[1], sys.argv[2]
N = int(sys.argv[3]) if len(sys.argv) > 3 else 30
os.makedirs(CACHE, exist_ok=True)
STAC = "https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissalti3d/items?bbox={},{},{},{}&limit=20"
CLASSES = [(0, 30, "0_30"), (30, 35, "30_35"), (35, 40, "35_40"), (40, 45, "40_45"), (45, 91, "45_90")]


def lv95(lat, lon):                       # swisstopo approximate formulas, about 1 m accuracy
    p, l = (lat * 3600 - 169028.66) / 1e4, (lon * 3600 - 26782.5) / 1e4
    return (2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l ** 3,
            1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p ** 3)


def get(url, path=None):
    time.sleep(0.5)
    with urllib.request.urlopen(url, timeout=90) as r:
        b = r.read()
    if path:
        open(path, "wb").write(b)
    return b


def tile(lat, lon, e, n):
    key = f"{int(e // 1000)}-{int(n // 1000)}"
    path = os.path.join(CACHE, key + ".tif")
    if not os.path.exists(path):
        d = json.loads(get(STAC.format(lon - 1e-5, lat - 1e-5, lon + 1e-5, lat + 1e-5)))
        urls = sorted(a["href"] for f in d["features"] for k, a in f["assets"].items()
                      if key in k and "_2_2056" in k and k.endswith(".tif"))
        if not urls:
            return None
        get(urls[-1], path)
    z = tifffile.imread(path).astype(float)
    return z if z.shape == (500, 500) else None


def cls(v):
    return next(c for lo, hi, c in CLASSES if lo <= v < hi)


a = pd.read_csv(CSV, skiprows=3)
a = a[a.activity.eq("tour") & a["start.zone.inclination"].notna() & (a["hydrological.year"].str[:4].astype(int) >= 2004)
      & (a["coordinates.quality"] <= 100)].sample(frac=1, random_state=1)
rows = []
for r in a.to_dict("records"):
    if len(rows) >= N:
        break
    lat, lon = r["start.zone.coordinates.latitude"], r["start.zone.coordinates.longitude"]
    e, n = lv95(lat, lon)
    x, y = e % 1000, 1000 - n % 1000      # metres from the tile's west and north edge
    if not (280 < x < 720 and 280 < y < 720):   # keep the whole 250 m circle inside one tile
        continue
    z = tile(lat, lon, e, n)
    if z is None or z.min() < 100:
        continue
    g = z.reshape(100, 5, 100, 5).mean(axis=(1, 3))          # 10 m grid
    dy, dx = np.gradient(g, 10.0)
    s = np.degrees(np.arctan(np.hypot(dx, dy)))
    gy, gx = np.mgrid[5:1000:10, 5:1000:10]

    def near(px, py):
        return s[np.hypot(gx - px, gy - py) <= 20].max()

    here = near(x, y)
    off = {}
    for dist in (50, 100, 250):
        off[dist] = [near(x + dist * np.sin(t), y + dist * np.cos(t)) for t in np.arange(0, 2 * np.pi, np.pi / 8)]
    rows.append(dict(rec=r["start.zone.inclination"], here=here, q=r["coordinates.quality"],
                     **{f"sd{d}": np.mean(np.abs(np.array(v) - here)) for d, v in off.items()},
                     **{f"chg{d}": np.mean([cls(i) != cls(here) for i in v]) for d, v in off.items()}))
d = pd.DataFrame(rows)
print(f"{len(d)} tour accidents, coordinate accuracy 0 m: {(d.q == 0).sum()}, 100 m: {(d.q == 100).sum()}")
order = [c for *_, c in CLASSES]
d["der"] = d.here.map(cls)
diff = d.der.map(order.index) - d.rec.map(order.index)
print(f"derived class = recorded class: {(diff == 0).mean():.0%}; within one class: {(diff.abs() <= 1).mean():.0%}; "
      f"derived lower {(diff < 0).mean():.0%}, higher {(diff > 0).mean():.0%}")
for dist in (50, 100, 250):
    print(f"moved {dist} m: mean change {d[f'sd{dist}'].mean():.1f} degrees, class changes in {d[f'chg{dist}'].mean():.0%} of directions")
