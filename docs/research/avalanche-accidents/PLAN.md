# Plan: learn from past avalanche accidents

22 December 2026. Sources, licences and numbers: [SOURCES.md](SOURCES.md). **Steps 1–5 are done: results in
[BACKTEST.md](BACKTEST.md).** The rest of this page is the plan as written before, with the outcome noted.

## Goal

For each past ski-touring accident, know the bulletin, weather, snow and slope at that place and time. Use this to check
and improve the verdicts.

## What we can already say

1. **The app is not clearly too strict.** Of 1,170 recorded tour accidents with enough data, 530 fall where the app shows red,
   377 orange and **263 green**. 26 of the green ones were fatal. (Rough: the slope is only known as a 5° class.)
2. **The easing on 3− days is not backed by the risk data** (outcome: taken back). Relative risk inside the core zone, from two published studies
   multiplied together:

   | Slope and level | Relative risk | App colour |
   |---|---|---|
   | 3+ at 30–35° (riskiest normal orange) | 0.84 | orange |
   | 2− at 40–45° | 0.96 | orange, eased on 22 December |
   | **3− at 35–40°** | **1.90** | **orange, eased on 22 December** |
   | 2= at 40–45° (mildest red) | 1.92 | red |
   | 3= at 35–40° | 2.50 | red |

   SLF's chart puts 3− at 35–40° just on the orange side; the risk data puts it level with red. 23 recorded tour accidents
   (one fatal) happened there in three winters, against one for 2− at 40–45°. The file doesn't name the avalanche problem,
   so some of the 23 may be old-snow cases, which the app does not ease.
3. **Level 1 is too lenient at 40–45°,** and so is level 2 outside the core zone, which counts as level 1. SLF's chart is
   orange from about 40°, the app from 45°. 38 tour accidents fall there.
4. **Level 3, high enough but in another aspect,** is riskier (1.49) than level 2 inside the core zone (1). The app counts
   it as level 2.

### What each option would do

50 bulletin days, 158,950 ratings, compared with the app before 22 December:

| Option | Not today | Be careful | Favourable |
|---|---|---|---|
| Before | 62,710 | 66,032 | 27,777 |
| A. 2− and 3− eased | 60,897 | 67,845 | 27,777 |
| B. Only 2− eased | 62,413 | 66,329 | 27,777 |
| B, plus short steps with a way around, no relief where the bulletin has no level | 62,413 | 66,329 | 27,777 |
| The same, plus each problem at its own danger level (BACKTEST.md, section 6) | 57,235 | 70,460 | 28,881 |
| The same, plus up to 100 m of steep ground beside the route at effective level 1 | 57,235 | 68,228 | 31,052 |
| The same, with corrected heights and aspects | 57,857 | 68,446 | 30,241 |
| The same, with Be careful up to a height where only the top is red (BACKTEST.md, section 8) | 41,324 | 84,979, of which 16,533 up to a height | 30,241 |
| **The same, with the slope right above the track (BACKTEST.md, section 9; now)** | **41,755** | **88,064, of which 16,102 up to a height** | **26,825** |
| C. B, plus level 1 as in SLF's chart | 62,413 | 71,242 | 23,130 |

## Why accidents alone are not enough

Most accidents happen at levels 2 and 3 because most people are out then. Level 4 has only 11 tour accidents and would look
safe. So accident counts are never used directly as risk. We use published risk ratios, which include how many people were
out, as the yardstick, and the accidents as a test.

## Steps

| Step | What | Needs |
|---|---|---|
| 1. Accident table | One row per Swiss tour or off-piste accident since 2004/05 (2,914), with level, core zone, slope class, aspect, elevation | Nothing: data is in `data/` |
| 2. Add snow and wind | New snow (1 and 3 days), snow depth, wind and temperature from the nearest SLF stations at a similar height | Open data (CC BY 4.0) |
| 3. Add the bulletin | Avalanche problem, aspects, elevation. From winter 2023/24 through the bulletin service the app already uses; before that as PDFs back to 1998 | **Ask SLF for the archive as data** |
| 4. Test the app | Rate each accident site with the app's own rules. Report how many were green, orange and red, by level, slope and problem | Steps 1–3 |
| 5. Propose rule changes | One at a time, each with its effect on accidents caught and on tours open | Step 4, and a decision by the owner |
| 6. Other countries | Austria (LAWIS) first: it has all the fields we need | **Ask Tyrol for permission** |

Open: SLF's archive as data (step 3 now reads the public PDFs), the owner's decision on level 1, and step 6. The work
stays offline: the app itself gets only fixed rules, no scraping and no black box.

## Rules for using the results

- A change that makes verdicts stricter can go in on good evidence. A change that makes them more lenient needs both SLF's
  method and the risk data to support it.
- Hold back the last two winters. A rule found on the older winters must also work on those.
- Keep every rule explainable in one sentence in the app.
- Never store names or anything that identifies victims.

## Limits to keep in mind

- Slope is missing in 46 % of the records, and terrain data cannot fill it reliably (it matched in 37 % of a 60-accident test).
- Accidents without injuries are often not reported.
- The level is the forecast one, not what was found on site.
- Multiplying two studies assumes slope and level act independently. The slope study saw no sign against that.

## Open requests (nobody has been contacted)

1. SLF, data@slf.ch: past bulletins 1998–2023 as data, including the avalanche problem.
2. Tyrol, lawine@tirol.gv.at: use of the LAWIS incidents.
3. Open-Meteo: the free service is for non-commercial use only. Check this for the live app too.
