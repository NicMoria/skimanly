"""Shared pieces: accident list, SLF warning regions (point in polygon, inner sample points)."""
import json

import numpy as np
import pandas as pd

from accident_bulletins_regions import lv03
from accident_bulletins_svg import inside


def accidents(path):
    a = pd.read_csv(path, skiprows=3)
    a = a[a["activity"].str.contains("tour|offpiste", na=False) & (a["date"] >= "2004-10-01")].copy()
    return a.rename(columns={"avalanche.id": "id", "start.zone.coordinates.latitude": "lat", "start.zone.coordinates.longitude": "lon",
                             "start.zone.elevation": "elev", "start.zone.slope.aspect": "aspect",
                             "forecasted.dangerlevel.rating1": "level1", "forecasted.dangerlevel.rating1.subdivision": "sub1",
                             "forecasted.dangerlevel.rating2": "level2",
                             "forecasted.most.dangerous.aspect.and.elevation": "core"}).reset_index(drop=True)


class Regions:
    """The app's SLF warning regions (public/data/regions.geojson)."""

    def __init__(self, path):
        self.poly = {}
        for f in json.load(open(path))["features"]:
            g = f["geometry"]
            parts = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
            self.poly[f["properties"]["id"]] = [np.array(r, float)[:, :2] for p in parts for r in p]
        self._pts = {}

    def at(self, lon, lat, km=6):
        """Region id at a point; outside all regions the nearest one within `km`, else None."""
        for k, rings in self.poly.items():
            if inside((lon, lat), rings):
                return k
        best = (km, None)
        for k, rings in self.poly.items():
            for r in rings:
                d = np.hypot((r[:, 0] - lon) * 76.5, (r[:, 1] - lat) * 111.2).min()
                if d < best[0]:
                    best = (d, k)
        return best[1]

    def points(self, k):
        """Inner sample points of a region in LV03 (0.01 degree grid)."""
        if k not in self._pts:
            p = np.concatenate(self.poly[k])
            g = [(x, y) for x in np.arange(p[:, 0].min(), p[:, 0].max(), 0.01) for y in np.arange(p[:, 1].min(), p[:, 1].max(), 0.007)
                 if inside((x, y), self.poly[k])] or [tuple(p.mean(0))]
            self._pts[k] = lv03(*np.array(g).T)
        return self._pts[k]
