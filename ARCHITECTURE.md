# Skitour v2 — architecture brief

Mobile-first Swiss ski-touring guide. Static, pre-analysed tours + live avalanche/weather/snow data → per-tour risk verdict.
Shared types: `src/lib/types.ts` (the contract — do not change field names without updating every user).

## Data flow
```
build time (scripts/build-tours.mjs, run locally, output committed)
  swisstopo ski routes (gpkg) ─┬─ densify track ~30 m
  terrain tiles (elevation, aspect) ─┤
  swisstopo slope-class tiles (≥30°) ─┤→ public/data/tours-index.json + tours/{id}.json + regions.geojson
  EAWS/SLF micro-regions ─┤
  GeoAdmin wildlife rest zones ─┘
run time
  /api/bulletin (SLF CAAML JSON → BulletinSummary)
  /api/ratings  (server: rateTour on every tour of src/data/tours-index.full.json → verdict per tour id,
                 same bulletin publication as /api/bulletin) → list + map colours
  tap a tour → load tours/{id}.json → rateTrack (browser) → coloured route, profile, reasons
  /api/snow     (SLF IMIS stations + daily new snow → SnowReport; snow per tour (estimateSnow) for the list rows,
                 the snow filters and the detail view, station flags)
  /api/weather  (Open-Meteo at summit → WeatherForecast, 7 days from today plus the 3 past days (`past`); only for
                 tour summits from the index and the tops of network sections (src/data/section-summits.json),
                 ~4,400 upstream keys, plus a per-IP limit on upstream calls)
  /api/guide    (Claude briefing; OFF unless GUIDE_ENABLED=1 and ANTHROPIC_API_KEY are set)
```
The browser only gets the slim index (`public/data/tours-index.json`, no terrain fingerprint `f`, no crossed
regions `rr`); the full index stays on the server. While `/api/ratings` and `/api/bulletin` disagree on the
publication time, list and map verdicts show as unknown ("Updating…"), never as a stale green.

## Build pipeline and data contract (`scripts/build-tours.mjs`)
Run `npm run build:tours` from the project root (cached under `scripts/.cache`, resumable with `--max-minutes=N`: exit code 75 = time budget used up, run it again). Writes `public/data/tours-index.json` (public, slim), `src/data/tours-index.full.json` (server only), `public/data/tours/{id}.json` (tours `st-<fid>` and network sections `sn-<fid>`), `public/data/tour-lines.json`, `src/data/section-summits.json` (server only), `public/data/sections-search.json`, `public/data/regions.geojson`, all from one build. `npm run build:lines` only re-simplifies `tour-lines.json` (and rewrites `section-summits.json` and `sections-search.json` from its sections) from the committed detail files.
- **Region indexes never move** (`regionOrder`): every `ri`, fingerprint and `rr` regionIdx in every file indexes the one `regions` list, and a phone keeps the index it loaded for the whole session while it fetches detail files of a newer deploy. So the build reads the `regions` list of the `tours-index.json` it replaces (before writing anything; a dev run into a fresh `--out` reads `public/data`'s) and keeps it exactly as it is (also regions nothing uses any more), then appends region ids new to this build, sorted among themselves. A previous index that does not parse stops the build. `regionNames` covers every listed region (a region without a current name keeps the previous build's). `validate()` accepts unused regions and checks names, unique ids, and that the previous list stays in place.
- **Network sections** (`sn-<smallest fid>`): the swisstopo lines without route info (no `target_name`) that are not listed as unnamed tours — connectors and side variants. Their ends are snapped within 25 m (single linkage) and lines are chained only through nodes where exactly two ends meet, so a section runs between junctions / free ends (or round a loop) and no gap wider than 25 m is bridged; lines shorter than 25 m are left out. A chain is kept when it is ≥ 150 m long, inside the SLF regions (≥ half of its samples and its top, as for unnamed tours) and not already shown by an index tour (< 80 % of its samples within 60 m of any tour's track). Sections go through the same terrain steps as tours (DEM, orientation low end → high end / inner top, regions, slope classes, aspect, wildlife zones, stations; no summit spur); one that fails a step, including the wildlife lookup, is dropped. Name without lookups: `Route near <nearest SAC target name within 8 km of the top>`, else `Ski route section`; no route text, grade, time or SAC link (an empty grade means no grade cap in the risk engine). Sections are **not tours**: they are never in `tours-index.json`, the full index or `/api/ratings`; their entries (public entry fields + `x: 1`, no `f` / `rr`) live in `tour-lines.json`, and the detail view rates them from the track like a tour. The shared `regions` list includes the regions sections cross (appended, see above), so every `ri` / regionIdx in every file indexes the same list. Their tops (`[lat, lon, el]` of every section entry, same rounding, same order) go to `src/data/section-summits.json` (`{ v: 1, generatedAt, points }`, written atomically with the same `generatedAt` as `tour-lines.json`): `/api/weather` serves those points next to the tour summits, still only known points. The sections named `Route near <summit>` also go to `public/data/sections-search.json` (contract `SectionSearchFile`: `{ v: 1, generatedAt, names, s }`, `names` = the summit names, rows `[n, nameIdx, lat, lon, el, lo, g]` for id `sn-<n>`, values as in the entry; same `generatedAt` as `tour-lines.json`, written atomically by both scripts; `Ski route section` is left out, there is nothing to search it by). The swisstopo fids of each section (in track direction) are a build record in `scripts/.cache/sections-fids.json`, which `--validate-only` never touches (it also keeps the last build's stats in `build-report.json`). The steep-aspect counts of sections are reported apart from the tours'. `--no-sections` skips them (then `tour-lines.json` holds the tours only).
- **Map lines** (`tour-lines.json`, contract `TourLinesFile`): `{ v: 1, generatedAt, lines: [id, encoded polyline][], sections }` — every tour, then every section, simplified (Douglas–Peucker ~10 m, Google polyline 1e-5°, `scripts/lines.mjs`). `validate()` checks one line per tour and section (≥ 2 points, between the track's ends), section ids `sn-` and not in the index, every section detail file with the same checks as a tour's, and that `section-summits.json` matches the sections and `sections-search.json` holds exactly the `Route near` sections (same ids and values, valid name indexes, same `generatedAt`).
- **Dev runs**: `--limit=N` / `--only=st-1,st-2` need `--out=<scratch dir>` outside `public/data` and `src` (the script refuses otherwise, also for another spelling of the same folder such as `Public/Data` on macOS or a symlink, and for a `--limit` that is not a whole number > 0). A limited run writes a partial set and prunes detail files, so it must never touch the real outputs. It still runs every stage that decides which tours exist (DEM, summit spurs, start places, orientation, unnamed-tour filters and names) on all routes, so which lines are sections, what covers them and what names them are those of a full build, and a chosen tour or section (`--only=sn-…`) comes out as in a full build; only slope classes, aspect, wildlife zones, stations and the output are limited (on a cold cache that means the DEM tiles and lookups of every route first).
- **Slope tile cache**: opened slope tiles are cached; one computed while a neighbour tile was not downloaded yet is edge-clamped there, so every slope download drops the cached opened tiles next to each newly downloaded tile (the sections' download after the tours' pass) and they are recomputed.
- **Track chaining**: multi-part SAC lines are chained greedily by nearest ends from the longest part. A part that joins the inside of the chain (Y-shaped route) is kept as a branch. If a branch climbs clearly higher than the track and closer to `target_altitude` (≥ 50 m; ≥ 100 m without a target), it is the summit spur. It is attached out and back at its junction (or extends the track at an end), so no terrain is dropped and the summit is a track sample.
- **Orientation (sample 0 = start)**: the goal is, in order: an inner top (local max with ≥ 40 m prominence) that fits `target_altitude` better than both ends; the end within 100 m of the target when the other end is clearly farther (hut approaches from a lift above end at the low end); an inner top that beats the end opposite the geocoded start place. Without a usable target: an inner top > 100 m above both ends, else the end opposite the start place, else the high end. With an inner goal, the start is the geocoded start place, else the side whose DEM climb fits the SAC ascent (descent metres only when there is no ascent figure), else the low end. A target at the bottom of a same-way round trip (Pfaffe) is ignored.
- **Start place**: parsed from the route text (`Von X`, also after `Traversierung/Überschreitung/Querung/Rundtour …`), cut at path words (über, via, durch, nach, mit, …), split into alternatives on oder/bzw./und/ou/et. Each place is geocoded with GeoAdmin SearchServer (cached) and counts only within 3 km of one track end and clearly away from the other. Label = the place found at the start, else the unlocated place(s) ("A or B"), else `Start`.
- **Summit**: `summit` is the goal sample. `summit.el` = `target_altitude`, unless it is implausible or > 300 m below the summit sample (then the track elevation; logged in the report). `km` = ascent distance (start → summit sample), not the track length. `g` = SAC ascent metres, else the DEM climb to the summit.
- **Aspect**: 8 sectors from a 3×3 Horn gradient of the z12 Terrarium DEM (≈ 26 m). The DEM says flat (< 5°) → −1. A steep sample (`sc ≥ 1`) where the DEM is flat takes the aspect of the steepest gradient (≥ 10°) within 2 px, but only if no comparably steep ground in that window faces ≥ 90° away (ridge, gully) and the track's own DEM aspects within 3 samples before and after are within 45° of it (no crest crossing or sharp bend). Otherwise it stays −1: on steep ground that means ANY aspect (the engine treats it as inside every aspect-restricted rating and core zone). The ±1 mode filter never turns a steep sample into −1, nor a steep −1 into a neighbour's aspect.
- **Index fields**: `f` = fingerprint groups `[regionIdx, band, aspect, sc, nc, metres]` for samples with `nc ≥ 1`. `rr` = every SLF region the track crosses, as flat groups `[regionIdx, minBand, maxBand]` (100 m bands of the samples in that region, sorted by regionIdx; same as `regionRangesFromDetail` on the detail file). This includes regions crossed only on gentle terrain, so their danger level still counts. Both are server-only: the public index omits `f` and `rr`. `validate()` checks that `rr` matches the detail track, covers every `f` cell and the summit region, and that `km`, `summit` and `start` are track samples.

## Risk engine — SLF Graphical Reduction Method (GRM) style rules (`src/lib/risk.ts`)
Per terrain cell (fingerprint group or track sample) with region r, elevation e, aspect a, slope class on track sc, near-track class nc:
1. Bulletin b = bulletins[regionToBulletin[r]]. No bulletin for any region of the route → `unknown`. A cell that
   today's bulletin does not cover — in an SLF region it leaves out (often low ground without snow) or outside every
   SLF region (regionIdx −1, across the border) — is rated with the route's base bulletin (summit region, else the
   region with the most fingerprint metres), which can only add caution, but the tour is **never green**: a green
   result becomes `unknown` ("Part of this route is in a region today's SLF bulletin doesn't rate" / "… is outside the
   SLF bulletin area"). The same holds when the summit region is unrated. Such a no-verdict tour keeps its level,
   problems and warnings (short steep sections, start early) and its track colours; only the "fits today's level"
   line is dropped, and uncovered samples are never drawn green. A region crossed only on gentle terrain (`rr`, no
   slope ≥ 30° on or near the track) does not block a green verdict.
2. Danger level L: max level over danger ratings whose elevation bounds contain e (lo ≤ e < hi; missing bound = open) and whose aspects (if any) contain a, over all periods. If no rating matches by elevation, use (max level − 1, min 1).
3. Core zone: some problem (excluding `no_distinct_avalanche_problem`, `favourable_situation`) with aspects ∋ a (or aspects empty) and elevation bounds ∋ e. Unknown aspect (a = −1: flat, or not resolved by the DEM) counts as **any** aspect — for the danger level and for the core zone — so steep cells are never skipped.
4. Effective level Le = core ? L : max(1, L − 1).
5. Classify on sc (slope class on the track):
   | Le | orange from | red from | extra |
   |----|-------------|----------|-------|
   | 1  | class 4 (≥45°) | — | |
   | 2  | class 2 (35–40°) | class 3 (≥40°) | |
   | 3  | class 1 (30–35°) | class 2 (≥35°) | nc ≥ 2 and not red → orange (steep slopes ≥35° within ~75 m) |
   | 4  | — | class 1 (≥30°) | nc ≥ 1 and not red → orange (runout / exposure) |
   | 5  | red everywhere | | |
   Subdivision `plus` lowers the orange threshold by one class (more cautious); never relaxes.
5b. **SAC grade caps the route's own steepness.** The mapped lines are accurate to ~10–20 m, so in narrow valleys a
   line can lie on the steep side slope while the real track runs on the gentle ground at its foot. The grade bounds
   how steep the route itself goes: L → class 1 (≤35°), WS → 2 (≤40°), ZS → 3 (≤45°), S → 4 (≤50°),
   SS/AS/EX/unknown → 5 (no cap). Where sc > cap **and the cell's level L ≤ 3**, the cell is rated at the capped
   class: red there stays red; otherwise the cell is **orange** ("right beside 40–50° N slopes … stay on the gentle
   line, off and away from them") — never green — and if the uncapped cell would have been red, `besideRed` keeps
   the whole tour at least orange. From level 4 there is no relief: large avalanches from the slopes beside a route
   reach it.
6. Tour: redM / orangeM = summed metres. cls = red if any L5, or redM ≥ 45; orange if redM > 0, besideRed, orangeM ≥ 30 or max L ≥ 4; else green. Summit-region bulletin decides L for tours whose fingerprint is empty (no ≥30° terrain nearby). **Regions crossed** (`rr`, flat `[regionIdx, minBand, maxBand]` groups of 100 m bands) also raise the tour level, so a level-4/5 region crossed only on gentle terrain still makes the tour orange/red and its bulletin is listed.
   `rateTour` (index fingerprint) and `rateTrack` (full track) must agree; `index-consistency.test.ts` checks it on the real data.
7. Wet-snow / gliding problems with period `later` → reason "start early, be off steep slopes before midday".
Reasons are short, concrete, most severe first ("≈220 m of 35–40° N/NE slopes at 2400–2700 m inside today's core zone (persistent weak layers, level 3)"). A green tour only says "within today's limits" when nothing on the route exceeds them, and names the level where its steepest sections lie (not a higher level from a region crossed on gentle terrain); short orange bits (< 30 m) are listed and the wording says so.
This is a decision aid, never a guarantee: the UI always shows the disclaimer and links to the official SLF bulletin / White Risk.

## Colours
- Verdict: green `#16a34a` (Favourable), orange `#f59e0b` (Be careful), red `#e11d48` (Not today), unknown `#94a3b8`.
- EAWS danger levels: 1 `#ccff66`, 2 `#ffff00`, 3 `#ff9900`, 4 `#ff0000`, 5 `#9102ff` (5 also uses black/red checker in print — solid is fine here).

## Map (MapLibre GL v5)
Base: swisstopo winter national map `ch.swisstopo.pixelkarte-farbe-winter` (jpeg). Winter only: no summer or aerial map.
Overlays (png): `ch.swisstopo.hangneigung-ueber_30`, `ch.bafu.wrz-wildruhezonen_portal`.
Snow depth overlay ("Snow depth" in the Map sheet; `map/snow-layer.ts`, `map/SnowMapPanel.tsx`): the `/api/snow`
stations only, one disc each coloured by depth class (0, 1–24, 25–49, 50–99, 100–149, 150–199, 200+ cm, light blue →
violet, `SNOW_DEPTH_COLORS`) and labelled with the depth plus, from 1 cm, the 24 h new snow ("52 +23": the higher of
`hs24` and the last `hn`, `hn` only while `dailySnowCurrent`). While SLF's daily data is current this is the station
flags' figure; when it is out of date or didn't load, "+N" is the measured change only (the station flags and the
tour page still count the last `hn`), the legend says so ("…is out of date" / "…didn't load: +N is the measured change
only") and the card adds "Measured change only" plus SLF's last daily value with its date ("SLF model, 24 h to 07:00
Tue 8 Dec: +23 cm"). Slope stations (`SNOW_SLOPE`, less representative) are rings in their class colour, not filled
discs, with a legend row. Nothing is interpolated
between stations; there is no keyless snow-depth tile service (none at swisstopo, no API for SLF's maps, no scraping),
so the legend links SLF's snow maps. A measurement older than `STATION_MAX_AGE_H` (or without a time) is a small grey
disc without numbers. Colliding labels drop out (most new snow placed first), discs never do; they sit under the route
lines, the open route and the tours, which also win a tap over a station's invisible 44 px hit disc. A tap opens a
card (name, elevation, depth, 24 h new snow, "SLF, 25 min ago", "Measured on a slope, less representative" for
`SNOW_SLOPE`); Escape (unless a menu, the search or a modal is in front) or a tap elsewhere closes it. The collapsible
legend ("SLF stations, 25 min ago", link "SLF snow map") sits top left under the search bar, clear of the map buttons
and above the sheet; its body scrolls when the space is short. It folds to its title while a station card is open and
whenever a tour opens (so it doesn't cover the framed route); tapping the title opens it. Attribution: "Avalanche and
snow data © SLF".
Route lines: our own vector layer from `public/data/tour-lines.json` (`TourLinesFile`: every index tour plus every
network section as a ~10 m Douglas–Peucker, Google-encoded polyline), drawn swisstopo-blue from zoom 10 with a
finger-wide transparent hit layer. It replaces the `ch.swisstopo-karto.skitouren` raster, which could not be tapped.
A tap opens the line's route; several lines under the finger open a "Routes here" picker (tours first). The file
loads once the route layer is on and the map is zoomed in past 9.5 (or a section is opened), and goes to the map
worker in batches of 400 lines while the page is idle. Sections (`x: 1`, id `sn-…`) open and are rated from their
track like tours, but never appear in the list, clusters or `/api/ratings`. Search lists them after the tours
(`src/lib/search.ts`, data from `sections-search.json`, loaded once search is used): up to 3 groups per query, one per
summit name (`Route near X`, every query word must match X, at least 3 characters), with no verdict mark; each member
shows its distance and direction from its own nearest index tour named X within 8.5 km (an SAC route, i.e. one with
an SAC grade or time, first: the build named the section after one; else any tour of that name; else none) and the
members are sorted by it, unknown last. A group header and "Show all N" keep the focus in the search field, and the
keys (arrows, Enter, Escape) work anywhere in the panel. Picking a section opens it like a
tapped line and centres the map on its top; "Show all on map" turns the route lines on and frames the group. A
section is only a piece of a route, so it is **never shown as Favourable** (`src/lib/section.ts`): only its own
terrain is rated, not the way to and from it. A green section shows "No verdict — only this section is rated";
orange and red stay (its own terrain already makes the outing at least that bad).

## Your version of a tour (`src/lib/trim.ts`) and favourites (`src/lib/favorites.ts`)
A cut = where you turn around (`b`, metres along the track); your route always starts at the tour's start. There is
deliberately no "start later": the part below a later start is still travelled (on the way up, or skiing back down),
so leaving it out would rate a route green while you cross red terrain below it. `rateCut` rates the travelled part
with `rateTrack` and the same bulletin; rules that can only make it more cautious: at least 300 m, 60 m past the
turnaround included (so the turnaround weighs fully and the slope just above it counts), the turnaround's region is
the route's summit region, and any travelled point the bulletin doesn't cover means no verdict instead of
Favourable. The detail view shows your route's verdict, the full tour's verdict right below it and a note that
slopes above can still release; the list, map markers and the summit marker always keep the full tour's verdict.
Favourites (`skitour.favorites.v2`, `{id, b?}[]`, carried over once from the old `skitour.saved.v1` id list) keep
your turnaround; GPX exports your part, its end labelled "Turn around (… m)" with your part's ascent.
In the verdict card a full-width "Turn around before the top" button (scissors; "Edit your route" once set) opens
the editor: a slider plus a draggable handle on the profile. **One-tap suggestion** (`suggestTurn`, pure): when the
full route rates Not today or Be careful and has red samples, the highest turnaround below the first red sample
whose own `rateCut` rating is Favourable or Be careful (never red, never no verdict), with no red sample anywhere
in its padded rated range (full route or the cut's own rating), and never at the foot of the red part: the
turnaround and its padding at least 50 m lower than the first red sample (`SUGGEST_MIN_DROP_M`), with no ground on
or within ≈75 m of the track (`sc`/`nc`) as steep as the gentlest red sample (the engine ignores ground beside the
track at level 2). Search: the last sample at least 100 m before the
first red sample, then 50 m further back per try; gives up below 200 m of climb (from the lowest point before the
turnaround), under 300 m, or more than 2 km before the red part. Never for sections (`sn-*`). The card offers it
("Turn around at 2450 m, before the red part", its verdict, "Slopes above can still release onto you.", "Use") only
with no cut of your own, not while editing or rating, never with an out-of-date bulletin or for a day the bulletin
doesn't cover (`dayCovered`: a later day picked before the next bulletin is out), and only next to a full verdict
of Not today or Be careful; the editor has a "Before the red part" quick pick (like "Full tour", `aria-disabled`
rather than `disabled` once there, so keyboard focus stays). "Use" sets the cut exactly as the editor does
(`cutFromTurn`), so favourites, map and GPX behave the same, and the full tour's verdict stays shown below with the
note about slopes above. Memoised on (detail, regions, bulletin, section, day covered) in `SkitourApp`; `suggestTurn`
rates the full track itself (`rateTrack`).
Tile URL: `https://wmts.geo.admin.ch/1.0.0/{layer}/default/current/3857/{z}/{x}/{y}.{fmt}` (CORS ok, no key, attribution "© swisstopo").
3D terrain: raster-dem `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, encoding `terrarium`, maxzoom 15 (attribution "Terrain: Mapzen / AWS Open Data").

## Snow (`src/lib/routes.ts`, `src/lib/conditions.ts`, `src/lib/powder.ts`)
Live snow data never changes a verdict. It is shown next to it, in sky and slate, never in the verdict colours.
- **`/api/snow` → `SnowReport`** (`src/lib/server/snow.ts`): every IMIS station that measures snow depth, with `hs`
  (depth now), `hs24` (depth change over 24 h), `ta`, `vw`, `vwMax`, `time` (latest measurement), `type`
  (`SNOW_FLAT` flat field, `SNOW_SLOPE` on a slope, `FLOWCAPT`) and the 24 h maxima `taMax`, `gustMax` (km/h) and
  `tssMax` (snow-surface temperature, clamped to ≤ 0; null without a sensor or under 5 cm of snow). New snow per day
  comes from SLF's daily snow (`/imis/daily-snow?period_in_days=7`, `HN_1D` of the SNOWPACK model at the station):
  `hn[i]` is the 24 h to ≈07:00 local of `dailyDates[i]` (7 consecutive dates, oldest first, ending at the newest date
  SLF returns; a date SLF skipped is null). SLF reports under 2 cm as 0; null is "no value" and is never read as 0.
  The daily snow is optional: if it fails the report has no `dailyDates` / `hn` and still loads, but is kept only
  60 s (server memo, and `CACHE_SHORT` at the CDN instead of `CACHE_LIVE`) so the daily fetch is soon retried; it
  never gives way to an older full report (only the newest report is kept as the fallback). The ≈3.3 MB
  measurements have their own 10 min memo, so these retries fetch only the daily snow; `fetchedAt` is when they were
  fetched. When a load fails the newest report (≤ 6 h old) is served and nothing is retried for 60 s
  (`RETRY_AFTER_FAILURE_MS`), so a broken or hanging upstream isn't hit, or waited for, on every request.
- **`WeatherForecast.past`** (`src/lib/server/weather.ts`, Open-Meteo `past_days=3`): the 72 model hours before today
  00:00 (Europe/Zurich) at the same point and elevation (temperature, gusts, freezing level, snowfall, precipitation,
  sunshine). `days[0]` and `hourly` still start today; `hourly` gains `precip` and `sun`, each only when it has values
  for ≥ 90 % of the hours from today (Open-Meteo sends a variable it can't give as nulls). `past` is left out unless
  each of its six series has a value for every past hour and every hour of today up to 3 h after now (the hour in
  progress plus cache time), and `hourly` has `precip` and `sun`, so a filled gap never reads as "no rain", "no sun"
  or "little wind". The client refetches a snow report without daily snow after 2 min.
- **One estimate everywhere** (`estimateSnow`): the list rows, the snow filters and the detail view all use it, so
  their numbers agree. Flat-field stations only (no `SNOW_SLOPE`), within 25 km of the start–summit midpoint, with a
  depth no older than 36 h, ranked by distance + |station − mean route elevation| / 100 (100 m ≈ 1 km). Depth and new
  snow (`hn1` last day, `hn3` 3 days, `hn7` 7 days; a sum is null if any day is null) are the mean of the best 2;
  `hnMax3` is the highest 3-day sum of up to 3 stations (for warnings). null = no station in reach. The app works it
  out once per tour, report and hour (a resume within the hour keeps them; at the next hour stations older than
  36 h drop out), when first needed: the list rows on screen (`rowSnow`, not every tour in view), every tour while a
  snow filter is on, and the open tour.
- **List**: rows show "❄ 45 cm · +12 new" (3-day new snow, from 1 cm) once the report is in; sorting stays verdict
  first. The Snow chip (second in the row) opens `SnowFilterSheet`: depth 30/60/100 cm and new snow in 3 days
  10/20/40 cm. While one is on, tours without a station in reach are hidden; until the report is in (or if it fails)
  the filters are not applied, and the new-snow filter is off without SLF's daily snow. SLF's daily snow whose last
  date is more than a day before today (Europe/Zurich, `dailySnowCurrent`, the same rule as `powderEstimate`) counts
  as missing: the rows show the depth only and the new-snow filter is off. The list and the sheet say which (didn't
  load / out of date).
- **Detail** ("Snow on this tour"): the estimate (depth, the stations' elevations, new snow 24 h / 3 / 7 days "to
  07:00"), the station flags, the snow-quality estimate, the forecast new snow at the top for tomorrow and the next
  3 days, and the stations. Flags and the guide's `snow` use the route file's build-time `stations` (nearest first)
  **plus** the estimate's stations (deduplicated), so no tour loses a station warning. A station row's "in 24 h" is
  the higher of `hs24` and the last `hn`, as in the flags (a model day to 07:00 never hides a larger measured rise).
  The estimate's new snow keeps its dated caption ("to 07:00 Tue") even when SLF's data is old. Measured values are
  for now, whatever day is picked; the section says so on another day.
- **Station flags** (`snowFlags`): new snow in 24 h = the higher of `hs24` and the last `hn`; a 3-day flag (sum of a
  station's last 3 `hn`, nulls left out as a lower bound) when it is more severe; 20 cm orange, 40 cm red. Wind = the
  higher of `vwMax` and `gustMax`. Thin snow (< 30 cm) from the lowest of the flat-field stations and the nearest
  station with a depth, whatever its type (other slope stations don't count; all stations when no flat-field one has a
  depth). Data older than 36 h is ignored.
- **Forecast new snow** (`forecastNewSnowCm`): Open-Meteo's snowfall uses a fixed 0.7 cm per mm of water and
  under-reads cold new snow 1.4–4× against SLF. The water is converted back with a temperature-dependent density
  (Hedstrom & Pomeroy 1998, day mean of tMin/tMax clamped to −20…2 °C), never below the model's own figure. It feeds
  the weather flags (20 / 40 cm), the weather "New snow" stat ("≈") and the forecast line of the snow section.
- **Snow quality** (`powderEstimate`, "is it still powder?"): `likely`, `maybe`, `unlikely`, `none` or `unknown`
  from the estimate's new snow and the model's hours since the last snowfall at the summit (`recentWeather(forecast,
  now, snow)` on `past` + today so far, including the hour in progress: sums are labelled with their hour's end). The
  window is anchored to SLF: the snowfall is the model's snowfalls ≥ 1 cm that overlap SLF's storm (its days ≥ 2 cm,
  from 07:00 the day before its first day, 6 h slack) — else its last one ≥ 1 cm; "since it snowed" starts at the
  earlier of that snowfall's end + 1 h and 07:00 of SLF's last ≥ 5 cm day; gusts count from the earlier of its start
  and the storm's start; rain, warmth, freezing level and sun count from the storm's start wherever less than 10
  model-cm (≈ 15–40 cm measured) fell after the hour — only model snow up to SLF's storm end buries, since SLF saw
  under 5 cm a day after it — so a warm or rainy tail counts and a later flurry hides nothing. Rain or +1 °C before
  the storm's start under less than that is a crust under the new snow (maybe, unless SLF has ≥ 20 cm on it). The
  window is incomplete (maybe) when its hours don't reach back to 07:00 the day before SLF's last snow day or end
  more than 2 h before now. Unknown without new-snow data or when SLF's daily data is more than a day old. None when no
  day had ≥ 5 cm (mean of the 2 stations) in the last 6 days and the last 3 days add up to under 5 cm (else maybe,
  "only ≈N cm") — unless snow may have fallen that SLF's daily figures (24 h to ≈07:00 of their newest day, which is
  yesterday until SLF publishes today's) don't show yet: the model has ≥ 2 cm after 07:00 of SLF's newest day, a
  station's depth rose ≥ 5 cm in 24 h, or no model history covers the hours since then up to now. Then unknown ("check again after 07:00" before 07:00): Open-Meteo may
  withhold "no snow", never support it. Otherwise every doubt caps the result, and
  `unlikely` beats `maybe`: unlikely after ≥ 1 mm of rain, +1 °C at the top, a snow surface reaching −0.5 °C at a
  station at most 300 m below the summit, model gusts ≥ 70 km/h, or spring sun (Apr–Oct, ≥ 2 h); maybe when the
  freezing level reached the route, a lower station's surface got moist, model gusts ≥ 45 km/h, station gusts
  ≥ 50 km/h, sun on the snow (Nov–Jan ≥ 3 h and ≥ −4 °C, Feb ≥ 3 h and ≥ −10 °C, Mar ≥ 2 h), the snow is ≥ 3 days old,
  the storm total is under 10 cm or unknown, there is no weather history, or snow may have fallen that SLF hasn't
  counted yet (≥ 2 model-cm after its newest day ended; while SLF is a day behind also a ≥ 5 cm depth rise or no
  model history for those hours). `likely` needs every input and no doubt.
  It **never feeds the verdict**, never sorts, and the best powder comes with the most danger: the UI always adds
  "Snow quality estimate, not a safety check. New snow and wind make avalanches more likely.", it waits for the
  verdict, and on a Not today tour, one without a verdict (sections included), or one whose own data is red — a red
  station or weather flag, or ≥ 40 cm of new snow in the estimate's `hn1`, `hn3` or `hnMax3` (`powderCaution`) — it
  never says powder (likely/maybe become "New snow — ≈N cm in the last days raises avalanche danger today").

## External APIs (all keyless)
- SLF bulletin: `https://aws.slf.ch/api/bulletin/caaml/{lang}/json` (≈2.4 MB, 130+ bulletins, CAAML v6 JSON; region ids `CH-1243`).
- SLF IMIS: `https://measurement-api.slf.ch/public/api/imis/stations` (206 stations), `/imis/measurements` (last 24 h, all stations, ≈3.3 MB; fields HS, TA_30MIN_MEAN, VW_30MIN_MEAN, VW_30MIN_MAX, TSS_30MIN_MEAN …) and `/imis/daily-snow?period_in_days=7` (HS and HN_1D per station and day). The old `/station?type=snow` endpoint is gone (404). SLF data is CC BY 4.0: every place that shows it names SLF.
- Open-Meteo: `https://api.open-meteo.com/v1/forecast` (supports `elevation=` downscaling; `past_days=3`, hourly `precipitation` and `sunshine_duration` for the snow-quality estimate).
- GeoAdmin search: `https://api3.geo.admin.ch/rest/services/ech/SearchServer`.
Note: Next.js' fetch data cache refuses items > 2 MB → fetch big upstream payloads with `cache: 'no-store'` and cache OUR compact response at the CDN with `Cache-Control: public, s-maxage=…, stale-while-revalidate=…`.
