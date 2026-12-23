# Backtest: the app's rules against 3,451 recorded accidents

22 December 2026, sections 2, 6 and 7 updated and 8 and 9 added on 23 December. Data: `data/accidents-enriched.csv`. Scripts: `backtest.py`, `replay-verdicts.mjs`. Sources: [SOURCES.md](SOURCES.md).

## Result in short

| Question | Answer | What the app does now |
|---|---|---|
| Is a tour whose only too-steep part is a short, avoidable step safer than one with more of it? | Not shown. Only 5 to 8 accident tours are of this kind | Orange instead of red at levels 1–2, under strict limits, because the way around itself is not too steep. Never green |
| Is a small steep slope less dangerous to step on than a big one? | Not shown, unless the whole ≥ 30° slope is small | Size alone gives no relief; there must be a way around |
| May 35–40° be orange on a 3− day? | Not supported | The easing of 22 December is taken back |
| Is the slope right above the track the danger, even when the track is gentle? | **Yes.** Tours with 100 m or more of it had 2.9 times the odds of other green tours | Be careful from level 2; a turnaround never lies below a slope that is too steep that day |
| Does snow or wind at the nearest station add to the bulletin? | Not at level 3. At level 2 maybe, too few cases | Nothing; a lead for later |

"Odds" compare tours: 1.7 means that tours of this kind turned up at accident sites 1.7 times as often as tours without
such ground, on the same days in the same area. The range in brackets is the 95 % range. If it includes 1, the
difference may be chance.

## The table

One row per tour or off-piste accident from October 1997 to May 2025. Empty means not known; nothing is guessed.

| Data | Filled | Source |
|---|---|---|
| Place, date, activity, people caught, buried, dead | 100 % | SLF accident file |
| Elevation, aspect | 95 % | SLF accident file |
| Slope class as recorded | 66 % | SLF accident file |
| Slope class at the mapped point; size of the ≥ 30/35/40/45° patch around it | 100 % | swisstopo slope map |
| Nearest tour of the app and distance | 100 % | our tracks |
| Danger level, inside the core zone or not | 80 % (2004/05 on) | SLF accident file |
| Sub-level (−, =, +) | 13 % (2022/23 on) | SLF accident file |
| Snow depth, temperature, wind of the 24 h before noon | 94 % | nearest SLF station of similar height |
| New snow in 24 and 72 h | 80 % | same |
| Lee slope or not, from the wind of the last 72 h | 84 % | same |
| Avalanche problems of that day | 76 % (2004/05 on) | SLF bulletins |
| Core zone (lowest elevation, aspects) of that day | 78 % | SLF bulletins |

## 1. Short steps with a way around

Method: each touring accident since October 2004 with a good position is matched with the app's tours within 100 m of it.
These are compared with the app's other tours within 10 km: same day, same weather, nearly the same bulletin.

| Too-steep ground on the tour | Level 2, core zone, ≥ 40° (214 accidents) | Level 3, core zone, ≥ 35° (253) | Level 3, outside, ≥ 40° (40) |
|---|---|---|---|
| none | 1 | 1 | 1 |
| **only one or two short, avoidable steps** | **1.30 (0.43–3.95)** | **2.62 (1.23–5.58)** | **3.44 (0.78–15.26)** |
| 45–130 m, no way around | 1.69 (1.12–2.54) | 2.03 (1.31–3.15) | 1.25 (0.38–4.11) |
| 130–400 m | 1.63 (1.06–2.49) | 1.53 (1.00–2.34) | 1.28 (0.42–3.91) |

- **Level 3:** no relief. Tours with avoidable steps turn up at accidents as often as the others.
- **Level 2: the data does not settle it.** 1.30 is lower than 1.69, but it rests on 5 accident tours. With tours within
  200 m it is 1.79 (0.80–4.00) from 8, and since autumn 2015 alone 2.88 (1.23–6.77) from 7. The last figure speaks
  against a relief.
- **Why the app still has the rule:** it does not say that the step is fine. It rates the tour along the way around, which
  stays ~13 m clear of ground that is too steep that day, with the same limits as any other tour. This is what SLF's
  method does at level 2: it looks at the ground near the track. The data can't test this, because nobody recorded which
  line people took. So the tour becomes orange, never green, and the text says to go around or turn back.
- **Old, wet and gliding snow:** no relief. SLF says the method applies there only defensively or not at all. The data
  agrees for old snow: on level 2 days with old snow in the bulletin (135 accidents, within 200 m), tours with ≥ 40°
  ground had no more accidents than tours without it (45–130 m: 1.01, 0.57–1.79). On the other level 2 days (172) they
  had: 2.22 (1.37–3.59). So with old snow, staying below 40° helps less.

The rule opens few tours: 16 of 3,179 on a level 2 day with only wind slab, 4 tour-days on 50 real bulletin days.

A first version looked for the way around on a smoothed slope map and let through some that crossed a narrow rock band. It
eased 65 tours on such a level 2 day, and its odds looked better (1.05). A review found the mistake before release.

## 2. Replay with the real engine

The app's own engine rated the tours within 100 m of each touring accident for that day, with the rules before 22 December
and with the rules now (all of section 6 included). For the 510 accidents since December 2004 the bulletin is rebuilt from
the table; for 77 of the accidents since November 2023 the original bulletin was used as well.

| Tours | Favourable | Be careful | Not today |
|---|---|---|---|
| At the 510 accidents, before / now | 9 / 9 % | 45 / 44 % | 46 / 46 % |
| Others within 10 km, before / now | 16 / 17 % | 44 / 43 % | 39 / 39 % |
| At the 77 accidents with the original bulletin, before / now | 4 / 7 % | 44 / 48 % | 52 / 44 % |
| Others within 10 km, before / now | 9 / 14 % | 45 / 48 % | 45 / 38 % |

- **What the new rules eased at accidents:** 5 tours from orange to green in this run (steep ground beside the route). With
  the original bulletins of the 77 accidents: 8 from red to orange, 7 from orange to green. The tours nearby were eased about
  as much. Section 6 weighs the two against each other.
- **The verdict carries information.** At level 2, 20 % of the accident tours were green, against 32 % of their
  neighbours, and 26 % red against 19 %. At level 3 it separates less: 63 % red against 57 %.
- **Green is not safe.** About one accident tour in eleven was green that day.

## 3. Small slope or small exposure?

At equal steepness, accident sites compared with up to 683 points of GPS tracks at ≥ 35° (2022–2024):

| Steep ground | Odds (95 %) |
|---|---|
| The whole ≥ 30° slope is at most 200 m across | 0.39 (0.19–0.78) |
| A ≥ 35° patch of at most 60 m inside a larger slope | 0.70 (0.44–1.10) |

A small steep patch in a big slope is not clearly safer: the big slope can still release. So size alone gives no relief. What
counts is how much of it a tour crosses, and whether you can stay out of it.

## 4. Taking back the 3− easing

From 22 December the branch rated 35–40° as orange on 3− days, because SLF's chart puts it just on that side. The data:

- Published risk ratios put 3− at 35–40° (1.90) level with 2= at 40–45° (1.92), which is red.
- 26 touring accidents happened on such slopes in the core zone in three winters, as many as on 2+ (25) and more than
  on 2= (15). (Recorded slope class, or the slope map where none was recorded.)
- The matched test neither supports nor refutes it: 1.10 (0.43–2.81), from 32 accidents.

The rule in PLAN.md is that a milder verdict needs both SLF's method and the data. Here the data is missing. The easing on
2− days (40–45°) stays: risk ratio 0.96, 3 accidents.

## 5. Snow, wind, temperature

Accident days compared with other days at the same station, then only with days of the same danger level:

| | All accidents | Level 2, against level 2 days | Level 3, against level 3 days |
|---|---|---|---|
| 20–40 cm new snow in 72 h, against under 5 cm | ×2.1 | ×2.9 (19 accidents) | ×1.1 |
| Over 40 cm | ×2.0 | ×0.4 (1) | ×1.0 |
| Mean wind 3–6 m/s, against under 3 m/s | ×1.3 | ×2.4 (12) | ×1.2 |
| Above 0 °C, against under −10 °C | ×0.5 | ×2.2 (9) | ×0.9 |

At level 3 the bulletin already contains what the stations show. At level 2, a day with 20–40 cm of new snow looks worse than
the level says. That rests on 19 accidents, so it is a lead, not a rule. 43 % of accidents were on lee slopes; chance
would give 38 %.

## 6. Which strict rules can be loosened?

Every strict rule was loosened alone and the freed tours compared with the tours already in the milder class: same method as
section 1, tours within 200 m, 760 accidents since December 2004. The bar was set before looking: the freed tours do no
worse (odds at most about 1), in the winters before and after 2014, and SLF's method does not say otherwise.

| Rule loosened | Freed tours against the milder class | Before / from 2014 | Result |
|---|---|---|---|
| **A problem below the region's level no longer makes a core zone of that level** (343 accidents) | red → orange **0.90 (0.55–1.46)**, orange → green **0.65 (0.26–1.64)** | 1.04 / 0.79, 0.71 / 0.63 | **In.** SLF's own wording |
| Steep ground beside the route, up to 100 m, at effective level 1 | 0.55 (0.14–2.12) | 0.06 / 0.72 | **In, by the owner's decision,** although SLF says to look at the "vicinity of tracks" at levels 1–2. Built stricter than tested: not near old, wet or gliding snow |
| Orange from 45 m instead of 30 m | 1.68 (0.92–3.07) | 2.66 / 0.73 | No: fails on the older winters |
| Orange from 100 m | 2.24 (1.54–3.27) | 2.52 / 2.04 | No |
| Red from 100 m instead of 45 m | 1.59 (1.26–2.01) | 1.20 / 1.81 | No |
| 35–40° green at level 2 | 2.63 (1.88–3.66) | 2.75 / 2.54 | No |
| Level 3 outside the core zone: red from 45° | 1.16 (0.60–2.23) | 1.33 / 1.07 | No |
| Level 3: steep slopes close by no longer count | 2.59 (1.46–4.59) | 3.11 / 2.36 | No |
| "+" levels counted like "=" | 0.65 (0.10–4.35) | – / 0.69 | No: 3 accidents, sub-levels only since 2022/23 |

The first two rows are tested against the rules before them, the others against the rules now. All with the corrected heights
(section 7). With the old ones no row had another result.

How the first row was tested: bulletins before November 2023 name wet and gliding snow without a level. They were given one
level less than the region. Since then SLF states it, and on level 3 days with dry snow it was lower in 351 of 387 cases (at
level 2 in only 140 of 645, so the level 3 result counts most: red → orange 0.68, 0.36–1.29). With the stated levels alone
(112 accidents since November 2023) the freed red tours had 1.81 (0.80–4.10), from 10 accidents: too few to settle anything,
and worth another look after this winter.

The same reading makes the app stricter where SLF gives a zone with "no distinct avalanche problem": it used to be ignored.

These tests were one-off scripts and are not in the repo.

## 7. Corrected heights and aspects

Until 23 December the tours' heights and aspects came from a coarse worldwide terrain model. It put the last metres of a route
a median 46 m too low, often on the wrong side of the crest. They now come from swisstopo's 10 m model. What changed:

- 50 bulletin days, 158,950 ratings: 4,893 other verdicts: 3,093 stricter, 1,717 milder, 83 to or from "no verdict". Red 57,235 →
  57,857, orange 68,228 → 68,446, green 31,052 → 30,241.
- The verdicts separate accident tours from their neighbours as well as before (within 200 m, against green): orange 2.17 →
  2.21, red 2.82 → 2.85.
- No rule can be loosened because of it. "Red from 100 m instead of 45 m" looks worse than before (1.43 → 1.59; at level 3
  1.82, 1.34–2.48).
- Sections 1, 3, 4 and 5 don't use the tours' heights or aspects.

## 8. Only the top is red

A tour used to be red as a whole, even when only its last step is too steep. Could it be orange? Same method as section 6 (760
accidents since December 2004, tours within 200 m), for red tours whose suggested turnaround keeps at least two thirds of
the climb, compared with orange tours:

| | All | Before / from 2014 | Level 2 | Level 3 |
|---|---|---|---|---|
| Accidents near the part **up to the turnaround** | **0.67 (0.49–0.90)** | 0.57 / 0.72 | 0.40 | 0.85 (0.59–1.21) |
| Accidents near the **whole tour, top included** | **1.65 (1.32–2.06)** | 1.45 / 1.76 | 1.08 | 2.17 (1.62–2.91) |

- **In, with the height.** Up to the turnaround these tours do at least as well as orange ones, in both periods and at both
  levels. The app shows "Be careful up to X m" and says that the rest is Not today.
- **Not without the height.** With the top included they do clearly worse than orange tours, above all at level 3.
- The share was not picked for its result: with 80, 75, 60 and 50 % of the climb the first row gives 0.77, 0.75, 0.58 and 0.54,
  the second 1.53, 1.65, 1.50 and 1.52.
- Level 4 stays Not today: only 4 of the 760 accidents, none near such a tour.

## 9. The slope right above the track

The app knew how steep the ground is within 75 m, but not whether it lies above or below the track. At level 2 it ignored
it. Now each track point also has the steepest ground (≥ 35°) that would slide onto it.

**Along the same tour**, how much more often did accidents happen at stretches of gentle track (< 35°) with such ground above
than elsewhere (749 accidents)?

| Ground above | Within 50 m | 50–100 m | 100–200 m |
|---|---|---|---|
| 35–40° | 13.3 (9.8–18.0) | 7.1 | 2.7 for both (1.9–3.7) |
| ≥ 40° | 14.4 (9.7–21.3) | 7.6 | |

It holds at level 2 and at level 3. Part of it is built in: accident points mark the slope that slid.

**Between tours** (same method as section 6, 760 accidents): green tours that become orange, against those that stay green.

| Rule, from effective level 2, ≤ 50 m above, by the way the slope faces | Odds | Before / from 2014 | Green ratings |
|---|---|---|---|
| ≥ 35°, 30 m of track or more | 2.26 (1.34–3.81) | 2.14 / 2.33 | −23 % |
| **≥ 35°, 100 m of track or more** | **2.91 (1.70–4.99)** | **2.40 / 3.29** | **−11 %** |
| ≥ 35°, 200 m of track or more | 2.10 (0.99–4.44) | 1.32 / 2.80 | −5 % |
| ≥ 40°, 30 m of track or more | 1.09 (0.51–2.30) | 1.30 / 0.97 | −9 % |

- **In: the second row.** These tours do as badly as the ones that were orange already (2.86). The first row costs twice as
  many green tours, and those with only 30–99 m can't be told from green ones (1.55, 0.79–3.03): they stay green, with a
  warning.
- 100 m was the best of six lengths tried (30, 60, 100, 150, 200, 300 m), so 2.91 is probably a bit too high. All six give 1.9
  to 2.9.
- **Not in: red at level 3** for 35° right above. 1.33 (0.95–1.86) against orange, and a fifth more red tours (measured with a first version, without the
  direction of the slope).
- **Nothing got milder.** Steep ground beside or below the track still counts at level 3: tours freed by "only what is above"
  did 2.97 times as badly as green ones (1.59–5.55). A small slope above is no safer than a big one.

**Turnarounds** ("Be careful up to X m"): 3,377 of 16,533 lay within 100 m below ground that was red that day. Now none does:
2,946 moved to another height (mostly lower, by 18 m in the middle), 431 tours are Not today again. Up to the new turnarounds the
tours still do at least as well as orange ones (0.67, 0.49–0.91).

50 bulletin days: green 30,241 → 26,825, orange 68,446 → 71,962, red unchanged.

## Still open

**Level 1 at 40–45°** is green in the app (when nothing else is steeper), but orange in SLF's chart; so is level 2 outside the
core zone. 38 touring accidents fall there. Following SLF would turn about 4,650 of 27,777 green tour-days orange. That
is stricter, so it needs a decision by the owner.

## Limits

- The match compares tours, not people. If tours with steps are less popular, their odds look too good.
- A tour within 100 m of an accident is not always the one the people were on.
- Accidents without injuries are often not reported.
- Problems before autumn 2012 come from keywords in the German text. In a check of 24 rows, 21 were right. If a bulletin
  named no problem, the field is empty; that does not mean there was no old snow.
- The replay before November 2023 uses one core zone for all problems of a day.
- The slope map has 5 m pixels. It does not show cornices, rocks or a way around that is buried or icy.

## Run it again

```bash
# station files: https://measurement-data.slf.ch/imis/data/by_station/ ; other inputs: SOURCES.md, section 11
npm run build:steps -- --check                     # loads the slope tiles
node steps-from-35.mjs steps35.json
python3 -I station_days.py <station dir> days.pkl
python3 -I enrich_accidents.py <repo> <patches.csv> days.pkl --snow imis_daily_snow.csv --stations imis_stations.csv
python3 -I backtest.py tours <repo> steps35.json   # sections 1 and 4
```

`steep-patches.mjs` makes the patch sizes, `accident_bulletins.py` the bulletin columns; `replay-verdicts.mjs` and
`backtest.py patches` / `snow` give the rest. Each file starts with its own instructions.
