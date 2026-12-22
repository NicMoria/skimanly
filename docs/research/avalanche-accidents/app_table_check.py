"""Where recorded tour accidents fall in the app's slope table, and which ones the "minus" rule eases.

    python3 app_table_check.py data/slf-accidents-since-1970.csv

Rough picture only: slope is a 5 degree class, and nearby slopes, SAC grade, avalanche problem and "plus" are ignored.
Accident counts are not risk (see PLAN.md).
"""
import collections
import csv
import sys

CLASS = {"0_30": 0, "30_35": 1, "35_40": 2, "40_45": 3, "45_90": 4}
NEVER = 9
RED_FROM = {1: NEVER, 2: 3, 3: 2, 4: 1, 5: 0}
ORANGE_FROM = {1: 4, 2: 2, 3: 1, 4: NEVER, 5: 0}

lines = open(sys.argv[1], encoding="utf-8-sig").read().splitlines()
start = next(i for i, line in enumerate(lines) if line.startswith("avalanche.id"))
table, fatal, minus = collections.Counter(), collections.Counter(), collections.Counter()
steep_at_1 = 0
for r in csv.DictReader(lines[start:]):
    level, slope = r["forecasted.dangerlevel.rating1"], r["start.zone.inclination"]
    core = r["forecasted.most.dangerous.aspect.and.elevation"].lower()
    if r["activity"] != "tour" or slope not in CLASS or not level.isdigit() or core not in ("true", "false"):
        continue
    level, sc = int(level), CLASS[slope]
    le = level if core == "true" else max(1, level - 1)
    verdict = "red" if sc >= RED_FROM[le] else "orange" if sc >= ORANGE_FROM[le] else "green"
    table[verdict] += 1
    fatal[verdict] += int(r["number.dead"] or 0) > 0
    steep_at_1 += le == 1 and sc == 3
    if r["forecasted.dangerlevel.rating1.subdivision"] == "-" and level <= 3 and (le, sc) in ((3, 2), (2, 3)):
        minus[f"{level}- {'inside' if core == 'true' else 'outside'} core zone, {slope.replace('_', '-')} deg"] += 1

print("tour accidents by app colour:", dict(table))
print("of these with a death:       ", dict(fatal))
print("40-45 deg at effective level 1 (green in the app):", steep_at_1)
print("eased from red to orange by the minus rule:", dict(minus))

# Published risk ratios combined (SOURCES.md section 6): sub-level inside the core zone x slope, 35-40 deg = 1.
SUB = {"2-": 0.3, "2=": 0.6, "2+": 0.8, "3-": 1.9, "3=": 2.5, "3+": 4.1}  # Techel et al. 2022, Fig. 7f
SLOPE = {"30-35": 1 / 4.9, "35-40": 1.0, "40-45": 3.2}  # Degraeuwe et al. 2024, Table 1
print("\nrelative risk inside the core zone")
for risk, s, a in sorted((SUB[s] * SLOPE[a], s, a) for s in SUB for a in SLOPE):
    print(f"  {risk:5.2f}  {s}  {a} deg")
