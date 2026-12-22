# Past avalanche accidents: what data exists and how it can be joined

Research, 22 December 2026. What came out of it, and what changed in the app: [BACKTEST.md](BACKTEST.md).

**checked** = I opened the page or file. **reported** = search result, abstract or memory only.
"Tour" = backcountry touring. "Core zone" = the aspects *and* elevations named in the bulletin.

## 1. Short version

1. **Switzerland is well covered and open.** SLF publishes 4,868 accidents since 1970 (CC BY 4.0). Danger level and a
   core-zone flag are already in the file from 2004/05, sub-levels from 2022/23.
2. **Bulletins can be joined back to 1 January 1998**, but as PDFs. The JSON (CAAML) endpoint the app uses only starts in
   winter 2023/24.
3. **Slope angle is the weak point.** It is a class, not degrees, is missing in 46 % of records, and cannot be repaired
   reliably from terrain data (section 5).
4. **Accidents alone do not give risk.** They need a denominator (how many people were out there). I found no open
   denominator that covers many winters; published studies have done that work (section 6).
5. Most accidents happen where the official method already says "caution" or "not recommended". About one in five recorded
   tour accidents falls in the green zone of the app's slope table (section 4).

## 2. Accident data

### 2.1 Switzerland (use these first)

| Dataset | Years, records | Licence, access | Status |
|---|---|---|---|
| [All accidents since 1970/71](https://doi.org/10.16904/envidat.411) | 1970-10-05 to 2025-05-24, 4,868 | CC BY 4.0, CSV | checked, downloaded |
| [Fatal accidents since 1936/37](https://doi.org/10.16904/envidat.412) | 1936-11-15 to 2025-05-24, 1,419 | CC BY 4.0, CSV | checked, downloaded |
| [Current season](https://www.slf.ch/avalanche/accidents/avalanche_accidents_all_switzerland_current_season.csv) | 2026/27, updated on the day I looked | same terms, linked from the [accident data page](https://www.slf.ch/en/avalanches/avalanches-and-avalanche-accidents/accident-data/) | checked, downloaded |
| [Older fatal set](https://doi.org/10.16904/13) | 1995/96 to 2020/21, 455 | ODbL/DbCL, CSV | checked, downloaded; no longer updated |
| Accident chapters of the SLF winter reports | selected cases | PDF, German; no open licence seen | page checked, reports not read |

**Fields (the first three share one format):** avalanche.id, date, date.quality, hydrological.year, canton, municipality,
start-zone latitude/longitude, coordinates.quality (metres), start-zone elevation, aspect (8 sectors), inclination
(**class**: 0_30, 30_35, 35_40, 40_45, 45_90; steepest point in the start zone), forecast danger level 1 and sub-level
(-, =, +), forecast danger level 2 and sub-level (the second sub-level column is always empty), inside the most dangerous
aspect and elevation (true/false), number dead, caught, fully buried, activity.

**Not in the file:** avalanche problem, weather, snowpack, avalanche size, trigger, names.

**The older fatal set is still useful:** all 455 records match the new set, it gives slope in degrees, and it has a danger
level for 109 fatal accidents where the new set has none (mostly 1997/98 to 2003/04). Its `local.name` column holds place
names.

**Terms** ([SLF data service](https://www.slf.ch/en/services-and-products/slf-data-service/), checked): CC BY 4.0, visible
credit to "WSL Institute for Snow and Avalanche Research SLF" with a link in digital products; do not overload the servers.

#### Missing values, % of records (all accidents since 1970)

| Field | All (4,868) | 1970/71-1994/95 (1,027) | 1995/96-2003/04 (752) | 2004/05-2021/22 (2,590) | 2022/23-2024/25 (499) |
|---|---|---|---|---|---|
| Coordinates | 0 | 0 | 0 | 0 | 0 |
| Stated coordinate accuracy | 6.8 | 2.6 | 3.1 | 8.8 | 11.0 |
| Elevation | 4.6 | 0.6 | 1.7 | 7.6 | 1.4 |
| Aspect | 5.0 | 1.4 | 2.0 | 8.0 | 1.0 |
| **Slope class** | **45.6** | 80.7 | 32.3 | 38.0 | 33.1 |
| Danger level | 39.9 | 100 | 100 | 5.4 | 4.2 |
| Sub-level | 90.5 | 100 | 100 | 100 | 7.2 |

Slope is uneven by year: about 77 % missing in 2019/20 and 2023/24, only 5-8 % in 2022/23 and 2024/25.
Stated accuracy (recreational accidents): 0 m 64 %, 100 m 19 %, 250 m 7 %, 500 m 4 %, missing 6 %. The file does not say
whether "0" means exact or simply not stated.

### 2.2 Other countries

| Source | What it holds | Slope, aspect, elevation, coordinates, danger level | Access and terms | Status |
|---|---|---|---|---|
| **Austria, [LAWIS](https://lawis.at/)** | Incidents and snow profiles | All in the schema, plus avalanche problem, size, type, moisture, release, fracture height, people involved. Fill rates unknown | Public JSON/CAAML API ([definition](https://lawis.at/lawis_api/public/swagger/)). The incident list answered HTTP 500 on both tries. No licence and no robots.txt found: **ask lawine@tirol.gv.at first** | schema checked, data not seen |
| **Norway, [regObs](https://api.regobs.no/v5/)** | Observations incl. incidents: 310 (2014/15), 608 (2019/20), 626 (2023/24) registrations | Start coordinates, aspect, elevation, size, trigger, people harmed or dead. No slope angle in the avalanche or incident record | Open search API without a key. Data on api.nve.no is under NLOD (compatible with CC BY 3.0) per [NVE](https://api.nve.no/doc/regobs/) | schema, counts and licence checked; no records downloaded |
| **USA, [CAIC](https://avalanche.state.co.us/accidents/statistics-and-reporting)** | 1,016 fatal accidents, 1951-2025 | Coordinates 100 %. **No** slope, aspect, elevation or danger level | XLSX offered for download; "please cite"; no formal licence | checked, downloaded |
| **Canada, [Avalanche Canada](https://incidents.avalanche.ca/)** | Fatal incidents since 1782 | Not seen | [Data policy](https://avalanche.ca/data-sharing-policy): incident API "coming soon", otherwise by request. [Site terms](https://avalanche.ca/terms-of-use) forbid copying without consent | policy checked |
| **France, [data-avalanche.org](https://www.data-avalanche.org/) and [ANENA](https://anena.org/)** | ANENA: deaths since 1971; digital records leave out accidents before 1980/81 and non-fatal ones before 1998/99 | ANENA reports chart slope angle; no raw data found | data-avalanche robots.txt **bans** scripts (curl, Python, scrapers, AI crawlers). Do not scrape; ask | robots.txt checked, rest reported |
| **Italy, [AINEVA](https://aineva.it/)** | National database, about 40 winters; yearly PDF tables with date, place, region, danger level, people caught/injured/dead | No slope, aspect or coordinates mentioned for the tables | Site unreachable from here (connection dropped, then 401). No open licence found | reported; one [regional talk](https://www.arpa.piemonte.it/sites/default/files/media/2023-11/07.40anni_incidenti_Stefano.pdf) checked |
| **Tyrol, South Tyrol, Trentino** | No separate accident set found; Tyrol uses LAWIS | - | Bulletins are available as files, see 3.1 | - |
| **Bavaria, [warning service](https://lawinenwarndienst.bayern.de/)** | Descriptions of fatal accidents since 1991 | Prose | robots.txt allows; no dataset or licence found | robots.txt checked, rest reported |
| **Europe, [EAWS fatalities](https://www.avalanches.org/fatalities/)** | Fatal accidents per season since 2017/18 | Table: location, country, date, problems 1 and 2, dead, group size, type. No slope or elevation | Rights reserved to the Province of Tyrol; reuse beyond personal information needs a request ([imprint](https://www.avalanches.org/imprint/)) | checked |
| **European Alps, [EnviDat](https://doi.org/10.16904/envidat.26)** | Yearly death totals 1969/70-2014/15 | None | ODbL | checked, downloaded |

Of the sources I could inspect outside Switzerland, only LAWIS has the full set of fields we need.

## 3. Conditions to join on

### 3.1 Bulletins

| Source | Reach | Gives | Status |
|---|---|---|---|
| **[SLF bulletin archive](https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/archive/)** | "all avalanche bulletins since 1 January 1998" | PDF per issue. 1998 and 2004 samples: German prose with regions, aspects, elevations, level. 2015: English available, problem named, regions as a picture. 2023: level with sub-level, problem, elevation as text; region outline and aspects drawn | 6 dates queried, 4 PDFs read |
| SLF CAAML `activeAt` (as in the app) | Winter 2023/24 onwards: data for 2023-10-31, empty for five earlier dates | Everything, structured | checked |
| [EnviDat .535](https://doi.org/10.16904/envidat.535) | 2022-12-07 to 2024-05-18 | Level, sub-level, elevation, aspects per region; no problem | checked, downloaded |
| [EnviDat .426](https://doi.org/10.16904/envidat.426) | 2001/02-2023/24, selected region-days (45,049 rows) | *Re-analysed* dry-snow level, elevation, coarse aspects | checked, downloaded |
| [EnviDat .266](https://doi.org/10.16904/envidat.266) | 2012-11-27 to 2020-02-13 | 10,427 German danger texts with level; **WSL Data Policy**, not an open licence | checked, downloaded |
| [EnviDat .53](https://doi.org/10.16904/envidat.53) | 2011-2015, whole Alps | Highest level per region and day | checked, downloaded |
| Tyrol/South Tyrol/Trentino CAAML files (`static.avalanche.report/bulletins/<date>/<date>_EUREGIO_en_CAAMLv6.json`) | 2018-12-05 works, 2018-11-20 does not | Structured: level, problems, aspects, elevation | checked; licence not confirmed |

How many Swiss recreational accidents each one can serve (tour in brackets): PDFs since 1998 **3,435 (2,256)**; core-zone flag
since 2004/05 2,914 (1,960); .535 since December 2022 488 (364); CAAML since 31 October 2023 347 (254).

Reading PDFs in bulk is a scraping job. robots.txt allows the pages, but I saw no licence on the archive page. **Ask SLF
(data@slf.ch) for the archive as data first**; they list special requests at CHF 162 per hour (2023).

### 3.2 Snow and weather

| Source | Reach and resolution | Notes | Status |
|---|---|---|---|
| [SLF IMIS stations](https://measurement-data.slf.ch/) | 30 minutes. 5 stations in winter 1992/93, 54 in 1997/98, 110 in 2004/05, 134 now | Wind, temperature, humidity, snow depth, snow temperatures, radiation. CC BY 4.0. Rain gauges are unheated, so not usable in winter | checked; daily file downloaded |
| SLF manual plots (same site, `study-plot/`) | Daily; at least one series from October 1930 | Snow depth, new snow, water equivalent. 91 MB | first lines checked |
| [EnviDat .330](https://doi.org/10.16904/envidat.330) | From 2001-12-01, 29,296 rows | Weather and SNOWPACK features next to the re-analysed level. **WSL Data Policy** | checked, downloaded |
| [SPASS snow grids](https://doi.org/10.16904/envidat.580) | 1 km, daily, 1962-2023 | Snow depth and water equivalent, 1.7 + 1.8 GB. **WSL Data Policy** | metadata checked |
| [Observed and simulated profiles](https://doi.org/10.16904/envidat.351) | 742 pairs | Stability tests with SNOWPACK profiles; ODbL | metadata checked |
| [MeteoSwiss stations](https://opendatadocs.meteoswiss.ch/a-data-groundbased/a1-automatic-weather-stations) | 10 minutes, automatic since 1981 | Free, credit "Source: MeteoSwiss" | documentation checked |
| [MeteoSwiss grids](https://opendatadocs.meteoswiss.ch/c-climate-data/c3-ground-based-climate-data) | 1 km, daily precipitation and temperature, several decades | Daily start year not confirmed | documentation checked |
| [Open-Meteo archive](https://open-meteo.com/en/docs/historical-weather-api) | ERA5 25 km from 1940; ERA5-Land about 11 km from 1950; ECMWF IFS 9 km from 2017 | Coarse for single slopes. Data CC BY 4.0; the free API is **non-commercial**, under 10,000 calls a day | documentation checked; API not tested (daily limit reached) |
| [Open-Meteo past forecasts](https://open-meteo.com/en/docs/historical-forecast-api) | "Around 2022" onwards, incl. MeteoSwiss ICON | Archived forecasts rather than measured weather | documentation checked |

## 4. What the Swiss data shows

Counts, not risk. Tour accidents 2004/05 to 2024/25 (1,960); off-piste (954) where it differs.

**Danger level:** 1: 82 (4.5 %), 2: 801 (43.7 %), 3: 939 (51.2 %), 4: 11 (0.6 %). Off-piste: 78 % at level 3, 7 % at level 4.
Tour accidents with a death: 7 / 81 / 124 / 2.

**Core zone:** 85 % of accidents at level 2 and 83 % at level 3 were inside it. The flag means little at level 1.

**Sub-level (2022/23 to 2024/25):** 2-: 31, 2=: 63, 2+: 70, 3-: 78, 3=: 74, 3+: 15. "3-" has the most accidents.

**Slope class by level (tour):**

| Slope | Level 1 | Level 2 | Level 3 | Level 4 | All, incl. no level |
|---|---|---|---|---|---|
| < 30° | 0 | 8 | 5 | 0 | 14 |
| 30-35° | 15 | 105 | 160 | 0 | 296 |
| 35-40° | 13 | 248 | 268 | 2 | 553 |
| 40-45° | 16 | 136 | 120 | 3 | 291 |
| ≥ 45° | 4 | 31 | 35 | 1 | 85 |
| missing | 34 | 273 | 351 | 5 | 721 |

**Aspect:** N 371, NE 344, NW 313, E 208, SE 178, W 166, S 135, SW 118.

**Elevation:** < 1500 m 30, 1500-1800 105, 1800-2100 242, 2100-2400 383, 2400-2700 473, 2700-3000 369, ≥ 3000 241.

**Where they fall in the app's slope table** (1,170 tour accidents with level, core flag and slope; one level lower outside the
core zone; sub-levels, nearby slopes and SAC grade ignored): red 530 (45 %), orange 377 (32 %), **green 263 (22 %)**. Of 183
fatal ones: red 115, orange 42, green 26. Slope classes are noisy, so treat this as a rough picture.

## 5. Can slope angle be derived from terrain?

Only roughly. [swissALTI3D](https://www.swisstopo.admin.ch/en/height-model-swissalti3d) (0.5 or 2 m grid, free, source must be
named) is precise enough; the accident positions are not. Test on 60 random tour accidents with stated accuracy 0 or 100 m
(`slope_vs_position.py`):

- Position check: terrain and recorded elevation agree within 4 m (median).
- Terrain slope class equals the recorded class in **37 %** of cases (steepest value within 20 m; 42 % within 8 m), and is
  within one class in 77 %. Move the point 100 m and the match drops to 25 %.
- Moving the point changes the slope by 6.6° (50 m), 9.0° (100 m) or 11.3° (250 m) on average. A class is 5° wide.
- The recorded class is itself uncertain: against degrees in the older fatal set it agrees in 185 of 276 cases and is lower in 67.

Use the recorded class where it exists; use terrain-derived slope only as a range.

## 6. Risk relative to use (the denominator)

**By danger level** ([Winkler et al. 2021](https://doi.org/10.1016/j.coldregions.2021.103299), Table 1, p. 6; checked; 784
accidents, 2.14 million GPS points, 2005/06-2018/19): compared with level 1, level 2 is ×5.5 (3.7-8.0), level 3 ×17.5
(12.0-25.4), level 4 ×17.4 (2.4-127; one accident). On average about ×4 per level.

**By sub-level** ([Techel et al. 2022](https://doi.org/10.5194/nhess-22-1911-2022), section 5.2.3 and Fig. 7f, pp. 1920-1922;
checked; 379 accidents, 976,087 points): risk rises at every step from 1 to 3+, ×33 in total; ×2.5 from 2- to 2+ and ×2.8 from
3- to 3+. Figure labels, accidents per 1,000 points:

| | 1 | 2- | 2= | 2+ | 3- | 3= | 3+ |
|---|---|---|---|---|---|---|---|
| All | 0.074 | 0.2 | 0.3 | 0.5 | 0.9 | 1.3 | 2.5 |
| Inside the core zone | - | 0.3 | 0.6 | 0.8 | 1.9 | 2.5 | 4.1 |

So 3- inside the core zone is about 2.4 times as risky as 2+. It is not "almost a 2".

**By slope angle** ([Degraeuwe et al., ISSW 2024](https://arc.lib.montana.edu/snow-science/objects/ISSW2024_P12.2.pdf), Table 1,
p. 1648; checked; 1,250 accidents, 57,800 km of tracks; steepest slope within about 40 m): 30 vs 25° ×3.3, **35 vs 30° ×4.9**
(4.1-5.8), **40 vs 35° ×3.2** (2.8-3.6), 45 vs 40° ×1.4, 50 vs 45° ×1.0. No sign that the slope effect depends on the level.
The journal version (doi 10.1016/j.coldregions.2024.104169) is reported only.

**Inside vs outside the core zone** (Winkler et al. 2021, section 4.3.5 p. 8 and Table 2 p. 10): inside is ×7.3 (5.6-9.4) riskier at
level 2 and ×5.4 (4.3-6.8) at level 3. Relative to level 2 inside = 1:

| Position | Level 1 | Level 2 | Level 3 |
|---|---|---|---|
| Inside (elevation and aspect) | 0.15 | 1 | 2.90 |
| High enough, other aspect | 0.03 | 0.25 | **1.49** |
| Right aspect, too low | 0.02 | 0.13 | 0.49 |
| Neither | 0.03 | 0.04 | 0.09 |

The "one level lower" rule fits on average. It is weakest **above the named elevation in another aspect**: at level 3 the risk
there is higher than at level 2 inside.

**Own check on open data** (`sublevel_ratio.py`, EnviDat .535, winter 2023/24 only, triggered avalanches per 1,000 GPS points):
inside, 2-/2=/2+ 13/46/101 and 3-/3=/3+ 226/297/357; outside 6/8/18 and 53/84/207. Inside vs outside: about ×6 at level 2 and
×3.6 at level 3. Level 3 outside (71) is about the same as level 2 inside (60). One winter, small numbers; same direction as
the studies.

**How well the methods do** (Degraeuwe et al. 2024, Tables 2-3): staying below the graphical method's border between "slight" and
"elevated" prevents 84 % of accidents and gives up 13 % of the terrain; avoiding only red prevents 60 % and gives up 5 %.

**A possible future denominator:** [Schäfer et al. 2026](https://doi.org/10.5194/nhess-26-1537-2026) model touring activity in the
Swiss Alps (downloaded, not read in detail).

## 7. The official method, exact wording

**Current edition:** "Caution Avalanches!", ninth, fully revised edition, 2026 (PDF created 20 October 2026).
[Page](https://www.slf.ch/en/publications/caution-avalanches/), [English PDF](https://www.dora.lib4ri.ch/wsl/dload/wsl:44588/PDF/). Checked.

**How large an area to consider** (chart "Danger levels with range where slope angle is considered"):

| Level | Area |
|---|---|
| Low, moderate | "vicinity of tracks" |
| Considerable | "entire slope" |
| High | "entire slope incl. runout zone" |

I found no distance in metres for these areas. The slope angle is the "Steepest relevant section of the slope (20 m x 20 m)".

**Outside the core zone**

- Leaflet 2026: "In this example, the danger level applies to north-facing slopes above about 2200 m a.s.l. (coloured). In the
  remaining terrain, the danger is approximately one danger level lower."
- [SLF Interpretation Guide](https://www.slf.ch/fileadmin/user_upload/SLF/Lawinenbulletin_Schneesituation/Wissen_zum_Lawinenbulletin/Interpretationshilfe/Interpretationshilfe_EN.pdf),
  November 2025, p. 32: "For slopes that do not satisfy both criteria (altitude zone and aspect), it has become customary in
  backcountry touring to assume the danger to be one danger level lower. This rule of thumb has proven reliable but, like every
  rule, is subject to exceptions."
- Page 33 adds that the edges are not sharp: often about 200 m up or down, and about one eighth of the compass.

**Sub-levels.** The leaflet shows -, =, + under its danger curve but gives no instruction for the chart. The instruction is in
[SLF news, 28 November 2022](https://www.slf.ch/en/news/subdivision-of-danger-levels-in-the-avalanche-bulletin/) (checked):

> "For an approximate assessment, the danger level can still be used in such cases. Alternatively, based on the subdivision, the
> user can enter the diagram on the left or right side of the column representing the danger level and then use the diagonal
> colour code."

The same page warns: "A 3-minus remains a level 3 … it is not to be taken lightly or treated as though it were a 2."
Sub-levels exist only for dry-snow danger, from level 2.

**What the chart's colours say.** My pixel reading of a blurred gradient (`grm_chart_colours.py`), good to a degree or two at
best, not a published table:

| Level | Green turns orange: left / middle / right | Orange turns red: left / middle / right |
|---|---|---|
| Low | 41 / 40 / 38° | - / - / 44° |
| Moderate | 36 / 35 / 33° | 43 / 41 / 39° |
| Considerable | 31 / 30 / 28° | 38 / 36 / 34° |
| High | orange or worse from about 25° | 33 / 31 / 29° |

People with limited experience should stay below 40° at low, 35° at moderate and 30° at considerable (dashed line). Green
means "Generally safe if no signs of instability are present", not safe.

## 8. Points that touch the current app rules

For a decision, not changed by me. Compared with `ARCHITECTURE.md` and `src/lib/risk.ts` as of commit 0dc597a.

1. **Level 1 is looser than the official chart.** The app turns orange only from 45° at effective level 1 (from 40° with "plus");
   the chart turns orange at about 40°, which is also the limit for people with limited experience. This also applies outside the
   core zone at level 2. The accident file has 38 tour accidents on 40-45° slopes in exactly those two situations (16 + 22).
2. **"High enough, other aspect" at level 3** is where the one-level reduction is least supported (section 6).
3. The app's "minus" and "plus" rules point the same way as the SLF instruction, and the 43°/41° and 38°/36° noted in `risk.ts`
   match my reading.
4. "Entire slope" at level 3 has no official distance that I could find. The app looks about 75 m around the track. The study in
   section 6 used 40 m at level 2, 70 m at level 3 and 100 m at level 4 when it tested the method.

## 9. Gaps and biases

- **Reporting:** deaths are recorded far more completely than harmless accidents. Minor ones are over-reported around Davos.
- **Exposure:** the GPS data in Winkler et al. has almost three times as many points at level 2 as at level 3, and very few at
  level 4. Counts alone would make level 4 look safe (11 tour accidents).
- **Forecast, not truth:** the danger level is the one forecast. EnviDat .426 holds a re-analysed level for some days.
- **Avalanche problem:** in no Swiss accident file; only from bulletin PDFs or, since 2023/24, CAAML. Now read for
  2,614 of 2,914 accidents since 2004/05 (`data/accident-bulletins.csv`).
- **Slope angle:** see section 5.
- **Definitions differ** between countries, so pooling needs care.

## 10. Suggested order of work

1. Join the Swiss accidents since 2004/05 with IMIS daily snow and wind. Everything needed is open.
2. Ask SLF for the 1998-2023 bulletins as data, including avalanche problems.
3. Ask Tyrol for permission to use LAWIS incidents and for the terms of the bulletin files.
4. Use the published risk ratios (section 6) as the yardstick instead of deriving risk from accident counts.

## 11. Files

The two CC BY 4.0 accident files are kept in `data/`. Credit: WSL Institute for Snow and Avalanche Research SLF,
[envidat.411](https://doi.org/10.16904/envidat.411) and [envidat.412](https://doi.org/10.16904/envidat.412). The other raw
files were only in the temporary session folder and must be downloaded again when needed.

| File | Bytes | Licence | Commit? |
|---|---|---|---|
| `data/slf-accidents-since-1970.csv` | 639,531 | CC BY 4.0 | In the repo |
| `data/slf-fatal-accidents-since-1936.csv` | 185,227 | CC BY 4.0 | In the repo |
| `data/accidents-enriched.csv` | about 1 MB | Derived from CC BY 4.0 data (SLF accidents, IMIS), swisstopo open data and facts from SLF bulletins | In the repo |
| `data/accident-bulletins.csv` | about 0.4 MB | Facts read from SLF bulletins (level, problem, core zone), no bulletin text | In the repo |
| `slf-stations/by_station/` (251 files) | about 7 GB | CC BY 4.0 | No, large |
| `envidat/ch_accidents_all_1970_v2.csv` | 614,070 | CC BY 4.0 | No, superseded |
| `envidat/ch_accidents_fatal_1995.csv` | 48,835 | ODbL/DbCL | Possible; share-alike for derived databases |
| `envidat/dqc_2001_2020.csv`, `dqc_2020_2023.csv`, `dqc_2023_2024.csv` | 1,100,352 / 428,629 / 190,996 | CC BY-SA | Possible; share-alike |
| `envidat/tracks_and_avalanches_2022_2024.csv` | 291,620 | CC BY-SA | Possible; share-alike |
| `envidat/human_triggered_2022_2023.csv`, `_2023_2024.csv` | 41,461 / 38,243 | CC BY-SA | No: free-text remarks |
| `envidat/human_triggered_2016_2021.csv` | 96,836 | CC BY-SA | Not needed; no locations |
| `envidat/forecast_2022_2024.csv` | 10,232,922 | CC BY-SA | No, large |
| `envidat/alps_dmax_2011_2015.csv` | 4,052,358 | ODbL | No, large |
| `envidat/fatalities_european_alps.txt` | 753 | ODbL | Not needed |
| `envidat/rf2_weather_snowpack_dqc.csv` | 17,378,680 | WSL Data Policy | No |
| `envidat/danger_descriptions_2012_2020.csv` | 2,190,851 | WSL Data Policy | No |
| `envidat/imis_stations_metadata.csv` | 11,294 | "Other" | No; use the next row |
| `slf-stations/imis_daily_snow.csv`, `imis_stations.csv` | 54,524,483 / 15,273 | CC BY 4.0 | Stations yes; daily file too large |
| `slf-current/current_season.csv` | 2,790 | CC BY 4.0 | No, changes often |
| `caic/us_accidents.xlsx` | 163,238 | "please cite" | No; free-text descriptions, no clear licence |
| `swissalti3d/` (59 tiles) | about 65 MB | swisstopo open data | No |
| `papers/`, `slf-bulletin-samples/` | about 100 MB | mixed or none seen | No |

**Scripts in this folder:** `profile_accidents.py` (sections 2.1 and 4), `sublevel_ratio.py` (section 6), `slope_vs_position.py`
(section 5), `grm_chart_colours.py` (section 7), `app_table_check.py` (app-table count in section 4, PLAN.md). For BACKTEST.md:
`accident_bulletins*.py`, `steep-patches.mjs`, `station_days.py`, `enrich_accidents.py`, `steps-from-35.mjs`, `backtest.py`,
`replay-verdicts.mjs`. These
numbers came from one-off commands and are not in a script: the coverage counts in 3.1, the comparison with the older fatal set, and in section 5 the
elevation check, the 8 m radius and the 25 % match after a 100 m shift.

## 12. How the data was collected, and what I could not reach

- **EnviDat:** robots.txt disallows `/dataset` for crawlers. I fetched 17 hand-picked, published files through their download
  links, with pauses, plus some API calls. Do not crawl it.
- **SLF bulletin archive:** 1,183 public PDFs, one for almost every accident day since October 2004, were fetched once, at
  most one request every 0.6 s. robots.txt allows the pages, but I saw no licence there. So only facts (level, problem,
  elevation, aspects) are kept, no text, and the PDFs are not in the repo. For more days, ask SLF for the data.
- **data-avalanche.org:** I opened the home page once with curl before reading that its robots.txt bans curl. Nothing else
  was requested.
- **Not reached:** AINEVA; the LAWIS incident list (HTTP 500); the Open-Meteo archive API (daily limit); one ANENA report
  (404); two bergundsteigen articles (404). Skitourenguru's accident dataset (ARPD) is not public.
- **Not read:** SLF winter reports, Techel 2015 and Winkler 2016 on absolute risk.
- I did not extract names or other details identifying victims. The US file and two EnviDat files contain free text that I did
  not analyse.
