"""Read the colour borders off the official GRM chart (rendered crop of the 2026 leaflet, page 1).

Usage: python3 -I grm_chart_colours.py <crop.png>
The pixel positions below belong to the crop described in SOURCES.md. The chart prints labels at 30, 35 and
40 degrees only; the rows are equally high, so values outside 30-40 are extrapolated. This is a reading of a
blurred colour gradient, not a published threshold table.
"""
import colorsys
import sys
from PIL import Image

img = Image.open(sys.argv[1]).convert("RGB")
COL = [248, 418, 589, 760, 931]          # left/right edges of low, moderate, considerable, high
Y30, Y40 = 673, 474
TOP, BOTTOM = 378, 771
NAMES = ["1 low", "2 moderate", "3 considerable", "4 high"]


def angle(y):
    return 30 + (Y30 - y) * 10 / (Y30 - Y40)


def hue(x, y):
    r, g, b = [c / 255 for c in img.getpixel((x, y))]
    h, s, _ = colorsys.rgb_to_hsv(r, g, b)
    return h * 360 if s > 0.5 else None   # white lines and text are skipped


print("| column | position | green turns orange at | orange turns red at |\n|---|---|---|---|")
for c, name in enumerate(NAMES):
    for label, f in (("left (-)", 1 / 6), ("middle (=)", 1 / 2), ("right (+)", 5 / 6)):
        x = round(COL[c] + f * (COL[c + 1] - COL[c]))
        green = red = None
        for y in range(BOTTOM, TOP, -1):
            h = hue(x, y)
            if h is None:
                continue
            h = 0 if h > 330 else h
            if green is None and h < 75:   # half way between chart green (~150) and orange (~30), by eye
                green = angle(y)
            if red is None and h < 15:     # half way between orange (~30) and red (~0)
                red = angle(y)
        fmt = lambda v: "not in chart" if v is None else f"{v:.0f}°"
        print(f"| {name} | {label} | {fmt(green)} | {fmt(red)} |")
