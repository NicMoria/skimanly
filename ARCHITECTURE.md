# Skitour v2 — architecture brief

Mobile-first Swiss ski-touring guide. Static, pre-analysed tours + live avalanche/weather/snow data → per-tour risk verdict.
Shared types: `src/lib/types.ts` (the contract — do not change field names without updating every user).

## Data flow
```
build time (scripts/build-tours.mjs, run locally, output committed)
  swisstopo ski routes (gpkg) ─┬─ densify track ~30 m
  swissALTIRegio 10 m (heights, aspects) ─┤
  swisstopo slope-class tiles (≥30°) ─┤→ public/data/tours-index.json + tours/{id}.json + regions.geojson
  EAWS/SLF micro-regions ─┤
  GeoAdmin wildlife rest zones ─┘
build time, rarely (scripts/build-snow-grid.mjs, `npm run build:snowgrid`, output committed)
  regions.geojson + terrarium z10 tiles + MeteoSwiss ICON-CH1/CH2 cell centres → src/data/snowgrid/* (server-only)
run time
  /api/bulletin (SLF CAAML JSON → BulletinSummary)
  /api/ratings  (server: rateTour on every tour of src/data/tours-index.full.json → verdict per tour id,
                 same bulletin publication as /api/bulletin; for Not today tours also their route file → `upTo`,
                 the height up to which a tour is Be careful when only its top is red) → list + map colours
  tap a tour → load tours/{id}.json → rateTrack (browser) → coloured route, profile, reasons
  /api/snow     (SLF IMIS stations + daily new snow → SnowReport; snow per tour (estimateSnow) for the list rows,
                 the snow filters and the detail view, station flags)
  /api/weather  (Open-Meteo at summit → WeatherForecast, 7 days from today plus the 3 past days (`past`); only for
                 tour summits from the index and the tops of network sections (src/data/section-summits.json),
                 ~4,400 upstream keys, plus a per-IP limit on upstream calls)
  /api/snowmap  (?layer=depth|past24|past72|next24|next48 → SnowMapGrid: the snow map raster. MeteoSwiss KENDA-CH1
                 snow depth corrected by SLF's IMIS flat-field stations (the same getSnowReport as /api/snow) /
                 ICON-CH2 forecast new snow, or SLF's bulletin new snow per region spread by height.
                 Display only: never an input to rateTour / rateTrack or any verdict)
  /api/guide    (Claude briefing; OFF unless GUIDE_ENABLED=1 and ANTHROPIC_API_KEY are set)
  /api/my-tours (the owner's Garmin tours; OFF unless GARMIN_PERSONAL_API_KEY and MY_TOURS_PASSWORD are set)
```
The browser only gets the slim index (`public/data/tours-index.json`, no terrain fingerprint `f`, no crossed
regions `rr`); the full index stays on the server. While `/api/ratings` and `/api/bulletin` disagree on the
publication time, list and map verdicts show as unknown ("Updating…"), never as a stale green.
**Day picker**: the weather follows the picked day, but verdicts (list, map pins and clusters, route lines, the
detail's verdict card, profile and route colours) are shown only for days the bulletin covers. A later day picked
before the next bulletin is out shows no verdict: everything is grey, the verdict card says "No verdict yet" /
"No SLF bulletin for tomorrow yet. Verdicts show once it’s out, usually at 17:00 the day before." (the open tour leaves
the list's same day note out; the turnaround editor and its suggestion are hidden), and the "Favourable only" filter
is paused without clearing it (faded, not tappable, and neither drawn nor announced as pressed: it is not in effect). The risk engine is not involved (the app uses `EMPTY_RATINGS` and the track's
unknown rating), so `rateTour` and `rateTrack` still agree.
**Open tour in the URL** (`?tour=<id>`, `src/lib/history.ts`): opening a tour with none open (list, map or search) pushes
one history entry, so the phone's Back button or edge swipe closes it instead of leaving the app; switching routes in the
sheet replaces that entry, and closing steps back over it (`history.back()`) only when it is ours. Our entries carry
`{ skimanlyTour, skimanlyDoc }`, where `skimanlyDoc` is a per-page-load id: after a reload `history.state` survives,
but the entry below belongs to the old page, so it no longer counts as ours and closing replaces instead. A shared
link's first load already shows `?tour`, so nothing is pushed and Back leaves the app as expected. A `popstate`
listener opens or closes the sheet to match the URL. Closing a tour eases the map back (300 ms) to where it was when
the tour opened from none, unless it was moved by hand meanwhile (`TourMap`). Camera work that waits for the map to
stop (the sheet's padding, the 3D route refinement) never starts inside MapLibre's own `moveend`
(`map/camera-queue.ts`): that event fires synchronously when a new flight interrupts a running one, and a move started
there leaves an orphan animation frame that freezes the map for good; it runs on a microtask once the map is still.

## Build pipeline and data contract (`scripts/build-tours.mjs`)
Run `npm run build:tours` from the project root (cached under `scripts/.cache`, resumable with `--max-minutes=N`: exit code 75 = time budget used up, run it again). Writes `public/data/tours-index.json` (public, slim), `src/data/tours-index.full.json` (server only), `public/data/tours/{id}.json` (tours `st-<fid>` and network sections `sn-<fid>`), `public/data/tour-lines.json`, `src/data/section-summits.json` (server only), `public/data/sections-search.json`, `public/data/regions.geojson`, all from one build. `npm run build:lines` (`scripts/build-lines.mjs`, offline, a few seconds) only re-simplifies `tour-lines.json` (and rewrites `section-summits.json` and `sections-search.json` from its sections, same `generatedAt`) from the committed detail files, and regenerates the section texts (below): each section's `r` in `tour-lines.json`, and the `route` and `joins` of its `tours/sn-*.json` — only those two keys, only in the files where they change; it never touches `st-*.json`, `tours-index.json` or the full index, and it writes nothing if a text fails the checks (exit code 1). Use it, not a full rebuild, to refresh the section texts: a full `build:tours` after the cache's 7 days refreshes the bulletin and IMIS downloads and rewrites every detail file.
- **Region indexes never move** (`regionOrder`): every `ri`, fingerprint and `rr` regionIdx in every file indexes the one `regions` list, and a phone keeps the index it loaded for the whole session while it fetches detail files of a newer deploy. So the build reads the `regions` list of the `tours-index.json` it replaces (before writing anything; a dev run into a fresh `--out` reads `public/data`'s) and keeps it exactly as it is (also regions nothing uses any more), then appends region ids new to this build, sorted among themselves. A previous index that does not parse stops the build. `regionNames` covers every listed region (a region without a current name keeps the previous build's). `validate()` accepts unused regions and checks names, unique ids, and that the previous list stays in place.
- **Avoidable steps** (`st` per track sample, omitted when the track has none; `scripts/steep-steps.mjs`): 0 = not one, else the lowest slope class (3–5) the way around stays clear of. Computed from the slope tiles at z14; a missing tile counts as ≥ 50°, so unknown ground is never a way around. `npm run build:steps` (`scripts/build-steps.mjs`, about a minute with the tiles cached; `--check` writes nothing) recomputes only `st` in the detail files and `fs` in the full index and leaves everything else as it is. `validate()` checks both.
- **The slope above the track** (`up`, `up100` per track sample; `scripts/above.mjs`): the steepest ground that would slide onto the sample, within 50 m and within 100 m. 0 = nothing from 35° up, else slope class (2–5) + 8 × a bit mask of the ways that ground faces (bit 0 = N … 7 = NW). From the sample's 3×3 height pixels (swissALTIRegio, 10 m) it goes uphill: a neighbour pixel is added when it is higher and its fall line points back, ± 45°. A pixel counts from 35° on the smoothed slope map (z14) and when it is seen from the track at 25° or more (what lies flatter runs out before); the 15 m around the sample always count. A missing height or slope tile is an error, never "nothing above". `npm run build:above` (`scripts/build-above.mjs`, about 3 minutes with the tiles cached; `--check` writes nothing) recomputes only these two fields and `fu`: run it after `build:heights` when the terrain model changed. `validate()` checks all three.
- **Network sections** (`sn-<smallest fid>`): the swisstopo lines without route info (no `target_name`) that are not listed as unnamed tours — connectors and side variants. Their ends are snapped within 25 m (single linkage) and lines are chained only through nodes where exactly two ends meet, so a section runs between junctions / free ends (or round a loop) and no gap wider than 25 m is bridged; lines shorter than 25 m are left out. A chain is kept when it is ≥ 150 m long, inside the SLF regions (≥ half of its samples and its top, as for unnamed tours) and not already shown by an index tour (< 80 % of its samples within 60 m of any tour's track). Sections go through the same terrain steps as tours (DEM, orientation low end → high end / inner top, regions, slope classes, aspect, wildlife zones, stations; no summit spur); one that fails a step, including the wildlife lookup, is dropped. Name without lookups: `Route near <nearest SAC target name within 8 km of the top>`, else `Ski route section`; no grade, time or SAC link (an empty grade means no grade cap in the risk engine). **Route text**: one short line generated from the geometry (`scripts/section-text.mjs`, `describeSections`; offline, deterministic, whatever the input order) is the entry's `r` and the detail's `route`, e.g. "Branches off the Wildhorn route at 2050 m", "From Trifthütte at 2420 m up to the Hinter Tierberg route", "2130–2360 m, 1.2 km SE of the Les Ecorcheresses route". It states only what our own tracks show: which described route an end touches (≤ 20 m of its track, away from that tour's summit), an SAC summit at the top (≤ 150 m, at most 100 m below the SAC height), an SAC tour's start place at an end (≤ 300 m, ≤ 80 m in height; not "Start" or a label with " or "), DEM heights rounded to 10 m, and else the distance and compass direction to the nearest route within 1.5 km. Unnamed tours never supply a summit or place claim (some end well below the peak they are named after). Never direction of travel, grade, time or safety. Rules in order: over an inner top ("Over a 2720 m top, ends at 2520 m and 2580 m" / "both ends at 2520 m" when neither end is linked), traverse (the whole track spans < 40 m), up to an SAC summit, up to a route, up to a start place, branches off a route, from a start place, then meets / near / alone. The detail also gets `joins` (omitted when none): up to 3 `st-` ids of the tours the text relies on — those whose track an end touches, the SAC tour whose summit the top is, the SAC tour whose start place an end is at, the tour a "meets" section touches on the way. The tours the text names come first, in its order (a named route: its SAC-first nearest tour at that end), so every route the line names can be opened from the sheet (a test checks it on the committed data); the rest follow, SAC tours first, then nearest. Both `build-tours.mjs` (after the section loop, before writing) and `build-lines.mjs` write them. Display text only: never an input to a verdict. `validate()` requires every section `r` to be non-empty, ≤ 120 characters (`SECTION_TEXT_MAX`) and free of the deny-list (`SECTION_TEXT_DENY`: safe, easy, recommended, best, avalanche), `d` and `t` empty, the detail's `route` = `r` (`detailProblems`), and `joins`, when present, 1–3 distinct ids of index tours (never on a tour's detail). Sections are **not tours**: they are never in `tours-index.json`, the full index or `/api/ratings`; their entries (public entry fields + `x: 1`, no `f` / `rr`) live in `tour-lines.json`, and the detail view rates them from the track like a tour. The shared `regions` list includes the regions sections cross (appended, see above), so every `ri` / regionIdx in every file indexes the same list. Their tops (`[lat, lon, el]` of every section entry, same rounding, same order) go to `src/data/section-summits.json` (`{ v: 1, generatedAt, points }`, written atomically with the same `generatedAt` as `tour-lines.json`): `/api/weather` serves those points next to the tour summits, still only known points. The sections named `Route near <summit>` also go to `public/data/sections-search.json` (contract `SectionSearchFile`: `{ v: 1, generatedAt, names, s }`, `names` = the summit names, rows `[n, nameIdx, lat, lon, el, lo, g]` for id `sn-<n>`, values as in the entry; same `generatedAt` as `tour-lines.json`, written atomically by both scripts; `Ski route section` is left out, there is nothing to search it by). The swisstopo fids of each section (in track direction) are a build record in `scripts/.cache/sections-fids.json`, which `--validate-only` never touches (it also keeps the last build's stats in `build-report.json`). The steep-aspect counts of sections are reported apart from the tours'. `--no-sections` skips them (then `tour-lines.json` holds the tours only).
- **Map lines** (`tour-lines.json`, contract `TourLinesFile`): `{ v: 1, generatedAt, lines: [id, encoded polyline][], sections }` — every tour, then every section, simplified (Douglas–Peucker ~10 m, Google polyline 1e-5°, `scripts/lines.mjs`). `validate()` checks one line per tour and section (≥ 2 points, between the track's ends), section ids `sn-` and not in the index, every section's route text and `joins` (above), every section detail file with the same checks as a tour's, and that `section-summits.json` matches the sections and `sections-search.json` holds exactly the `Route near` sections (same ids and values, valid name indexes, same `generatedAt`).
- **Dev runs**: `--limit=N` / `--only=st-1,st-2` need `--out=<scratch dir>` outside `public/data` and `src` (the script refuses otherwise, also for another spelling of the same folder such as `Public/Data` on macOS or a symlink, and for a `--limit` that is not a whole number > 0). A limited run writes a partial set and prunes detail files, so it must never touch the real outputs. It still runs every stage that decides which tours exist (DEM, summit spurs, start places, orientation, unnamed-tour filters and names) on all routes, so which lines are sections, what covers them and what names them are those of a full build, and a chosen tour or section (`--only=sn-…`) comes out as in a full build; only slope classes, aspect, wildlife zones, stations and the output are limited (on a cold cache that means the DEM tiles and lookups of every route first).
- **Slope tile cache**: opened slope tiles are cached; one computed while a neighbour tile was not downloaded yet is edge-clamped there, so every slope download drops the cached opened tiles next to each newly downloaded tile (the sections' download after the tours' pass) and they are recomputed.
- **Track chaining**: multi-part SAC lines are chained greedily by nearest ends from the longest part. A part that joins the inside of the chain (Y-shaped route) is kept as a branch. If a branch climbs clearly higher than the track and closer to `target_altitude` (≥ 50 m; ≥ 100 m without a target), it is the summit spur. It is attached out and back at its junction (or extends the track at an end), so no terrain is dropped and the summit is a track sample.
- **Orientation (sample 0 = start)**: the goal is, in order: an inner top (local max with ≥ 40 m prominence) that fits `target_altitude` better than both ends; the end within 100 m of the target when the other end is clearly farther (hut approaches from a lift above end at the low end); an inner top that beats the end opposite the geocoded start place. Without a usable target: an inner top > 100 m above both ends, else the end opposite the start place, else the high end. With an inner goal, the start is the geocoded start place, else the side whose DEM climb fits the SAC ascent (descent metres only when there is no ascent figure), else the low end. A target at the bottom of a same-way round trip (Pfaffe) is ignored.
- **Start place**: parsed from the route text (`Von X`, also after `Traversierung/Überschreitung/Querung/Rundtour …`), cut at path words (über, via, durch, nach, mit, …), split into alternatives on oder/bzw./und/ou/et. Each place is geocoded with GeoAdmin SearchServer (cached) and counts only within 3 km of one track end and clearly away from the other. Label = the place found at the start, else the unlocated place(s) ("A or B"), else `Start`.
- **Summit**: `summit` is the goal sample. `summit.el` = `target_altitude`, unless it is implausible or > 300 m below the summit sample (then the track elevation; logged in the report). `km` = ascent distance (start → summit sample), not the track length. `g` = SAC ascent metres, else the climb of `el` to the summit.
- **Heights and aspects** (`el`, `asp`; `scripts/heights.mjs`): swisstopo's swissALTIRegio, 10 m. `el` = height at the sample, whole metres. `asp` = 8 sectors from a 3×3 Horn gradient. Gentle samples (`sc` 0): the direction at the sample, −1 below 5°, and one that differs from two equal neighbours takes theirs. Steep samples (`sc ≥ 1`): the direction of the steepest ground within 8 m, because that is what the slope class describes; the sample itself may lie on a shelf. When ground facing ≥ 90° away is about as steep (crest, gully) it is −1, and on steep ground that means ANY aspect: the engine treats it as inside every aspect-restricted rating and core zone. Steep samples are never smoothed. The coarse Terrarium DEM (z12, ≈ 26 m) only decides which lines are tours, their direction and summit sample, and the snow stations. Until 23 December 2026 it gave the heights and aspects too: it smooths summits away (summit samples a median 46 m below SAC's height, now 2 m) and put 43 % of the ≥ 35° samples in another aspect sector. At 2,169 accident sites with a recorded height and aspect: height off by a median 4 m (Terrarium 13 m), aspect two or more sectors off at 3 % (7 %).
- **Refresh without a rebuild**: `npm run build:heights` (`scripts/build-heights.mjs`, under a minute; `--check` writes nothing) recomputes heights, aspects and everything that follows from them (summit height and climb where SAC gives none, `lo` / `hi`, `f` / `rr` / `fs` / `fu`, section entries, texts and search) in the committed files, with the same functions as the full build. Lines, direction, slope classes, names and stations stay. It stops when swisstopo has published newer routes: then the full build is due.
- **Index fields**: `f` = fingerprint groups `[regionIdx, band, aspect, sc, nc, metres]` for samples with `nc ≥ 1`. `rr` = every SLF region the track crosses, as flat groups `[regionIdx, minBand, maxBand]` (100 m bands of the samples in that region, sorted by regionIdx; same as `regionRangesFromDetail` on the detail file). This includes regions crossed only on gentle terrain, so their danger level still counts. `fs` = the tour's avoidable steps (rule 6b) as groups `[regionIdx, band, aspect, sc, st, metres]`, omitted when none; same as `stepsFromDetail` on the detail file. `fu` = where the track is under 35° with ≥ 35° right above it (rule 5d), as groups `[regionIdx, band, aspect, sc, class above, directions above, metres]`, omitted when none; same as `aboveFromDetail`. All four are server-only: the public index omits `f`, `rr`, `fs` and `fu`. `validate()` checks that `rr` matches the detail track, covers every `f` cell and the summit region, and that `km`, `summit` and `start` are track samples.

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
3. Core zone: some problem **that has the level L** (`dangerRatingValue`; missing = L) with aspects ∋ a (or aspects empty) and elevation bounds ∋ e. SLF rates about one problem in six below the region's level, mostly gliding or wet snow on a level 3 day, often for all aspects. Such a problem does not put its slopes in the core zone of L; like SLF's "Other slopes about one danger level less" they count as L − 1 (never less, even if the problem is two levels lower). It is still listed on the tour and still rules out the reliefs of 5 and 6b. `favourable_situation` has no zone; `no_distinct_avalanche_problem` has one only when SLF gives it aspects or elevations ("moderate (2−) in … aspects above 2000 m"). Unknown aspect (a = −1: flat, or not resolved by the DEM) counts as **any** aspect — for the danger level and for the core zone — so steep cells are never skipped.
4. Effective level Le = core ? L : max(1, L − 1).
5. Classify on sc (slope class on the track):
   | Le | orange from | red from | extra |
   |----|-------------|----------|-------|
   | 1  | class 4 (≥45°) | — | |
   | 2  | class 2 (35–40°) | class 3 (≥40°) | |
   | 3  | class 1 (30–35°) | class 2 (≥35°) | nc ≥ 2 and not red → orange (steep slopes ≥35° within ~75 m) |
   | 4  | — | class 1 (≥30°) | nc ≥ 1 and not red → orange (runout / exposure) |
   | 5  | red everywhere | | |
   Subdivision `plus` lowers the orange threshold by one class (more cautious).
   Subdivision `minus` raises the **red** threshold by one class at Le 2 (40° → 45°), nothing else. Source: SLF says
   to enter the method's chart on the left (−) or right (+) side of the level's column (slf.ch news, 28.11.2022,
   "Subdivision of danger levels"). Read off the chart in the leaflet "Caution – Avalanches!" (8th ed. 2022), orange
   turns red at ≈ 42.7° / 41.0° / 39.5° for 2− / 2= / 2+; a 5° class takes the chart's colour at its middle. The
   margin is thin, so the relief is fenced in:
   - it turns red into orange, **never anything into green**: such metres keep the tour at least orange, however few;
   - only in regions today's bulletin rates: the base bulletin's `minus` says nothing about another region;
   - only where the forecast level L ≤ 2. The chart would also allow 35–40° at 3− (37.9° instead of 36.2°), and an
     earlier version did; the accident data does not support it (`docs/research/avalanche-accidents/BACKTEST.md`), so
     a 3− is rated like a 3;
   - not inside the zone of an old-snow (`persistent_weak_layers`), wet-snow or gliding-snow problem (the leaflet:
     apply the method "defensively" / "not really applicable" / "not applicable");
   - it does not add to the SAC-grade relief of 5b;
   - the reason text says "at the upper limit for a “−” level: judge each slope on site".
5b. **SAC grade caps the route's own steepness.** The mapped lines are accurate to ~10–20 m, so in narrow valleys a
   line can lie on the steep side slope while the real track runs on the gentle ground at its foot. The grade bounds
   how steep the route itself goes: L → class 1 (≤35°), WS → 2 (≤40°), ZS → 3 (≤45°), S → 4 (≤50°),
   SS/AS/EX/unknown → 5 (no cap). Where sc > cap **and the cell's level L ≤ 3**, the cell is rated at the capped
   class: red there stays red; otherwise the cell is **orange** ("right beside 40–50° N slopes … stay on the gentle
   line, off and away from them"), and if the uncapped cell would have been red, `wasRed` keeps
   the whole tour at least orange (the same flag as for `minus` metres). From level 4 there is no relief: large avalanches from the slopes beside a route
   reach it.
5c. **Short stretches beside the route** (`BESIDE_METERS` 100). 'beside' cells at effective level 1 (level 1, or level 2
   outside the core zone), at most 100 m in total, don't count towards the 30 m of rule 6: the tour can be green. The
   reason text, `orangeM` and the colour on the map stay. Not in the zone of an old-snow, wet-snow or gliding problem
   (`NO_RELIEF`). SLF's leaflet says to look at the "vicinity of tracks" at levels 1–2, so this is milder than SLF's
   method; the owner decided it on 22 December 2026, on the data in BACKTEST.md, section 6.
5d. **The slope right above** (`slopeAbove`, `ABOVE_METERS` 100). A track under 35° that runs right below (≤ 50 m) ground of
   35° or more (`up`, `fu`) is exposed when that slope is in play: effective level ≥ 2 at the track's elevation **and the
   way the slope faces** (any of its directions; the track's own aspect says nothing about it). At least 100 m of it in
   total make the tour "Be careful"; less is said ("Short section: … run right below 35–40° N slopes …") and drawn, but
   doesn't count towards the 30 m of rule 6. It never makes a tour red and never replaces a stricter rule. Metres that are
   orange anyway because steep ground is close by (level 3) move from that reason to this one, so nothing is counted twice.
   Steep ground beside or below the track keeps its own rules: the data gives no reason to loosen them. A track file
   without `up` (older than December 2026) counts all of `nc` as above. Why 35°, 50 m and 100 m: BACKTEST.md, section 9.
6. Tour: redM / orangeM = summed metres. cls = red if any L5, or redM ≥ 45; orange if redM > 0, wasRed, orangeM ≥ 30 (without what 5c and 5d leave out) or max L ≥ 4; else green. Summit-region bulletin decides L for tours whose fingerprint is empty (no ≥30° terrain nearby). **Regions crossed** (`rr`, flat `[regionIdx, minBand, maxBand]` groups of 100 m bands) also raise the tour level, so a level-4/5 region crossed only on gentle terrain still makes the tour orange/red and its bulletin is listed.
   `rateTour` (index fingerprint) and `rateTrack` (full track) must agree; `index-consistency.test.ts` checks it on the real data.
6b. **Short steep steps with a way around** (`isStep`, `STEP_METERS` 130). One short step you can walk around is not the
   same as one steep slope after another. The build marks *avoidable steps* on every track (`st`, `fs`;
   `scripts/steep-steps.mjs`): ≤ 65 m of ground ≥ 40° along the track, ≥ 200 m of track from the next one, at most two
   per tour, not at the start, end, summit or a turning point, and there is a line past it at most 75 m to the side and
   at most 250 m long that stays two pixels (~13 m) clear of ≥ 40° on the smoothed **and** the original slope map (the
   smoothing alone hides rock bands narrower than ~33 m). If **all** of a tour's red metres are such steps, ≤ 130 m in
   total, the tour is orange instead of red ("Short steep step: … — the map shows gentler ground beside it: go around,
   or turn back if you can't"). In effect the tour is rated along the way around. Limits:
   - only where the level L ≤ 2. SLF's method looks at the ground next to the track at levels 1–2, but at the whole
     slope from level 3, where avalanches also start from far away;
   - only if the way around avoids every class that is red that day (`st` ≤ the cell's red threshold);
   - not inside an old-snow, wet-snow or gliding-snow zone;
   - these three must also hold 100 m of height up and down and in the next aspect on both sides, because the way
     around runs beside the track;
   - not where today's bulletin has no level;
   - **never green**: a tour with a step stays at least orange, and the map still draws the step red;
   - any other red metre on the tour (≥ 5 m) → the normal rule.

   It opens few tours: 16 of 3,179 on a plain level 2 day, 4 tour-days on 50 real bulletin days. The accident data
   neither confirms nor refutes it (BACKTEST.md), so do not widen it without new evidence.
7. Wet-snow / gliding problems with period `later` → reason "start early, be off steep slopes before midday".
Reasons are short, concrete, most severe first ("≈220 m of 35–40° N/NE slopes at 2400–2700 m inside today's core zone (persistent weak layers, level 3)"). A green tour only says "within today's limits" when nothing on the route exceeds them, and names the level where its steepest sections lie (not a higher level from a region crossed on gentle terrain); short orange bits (< 30 m) are listed and the wording says so.
This is a decision aid, never a guarantee: the UI always shows the disclaimer and links to the official SLF bulletin / White Risk.

## Colours
- Verdict: green `#16a34a` (Favourable), orange `#f59e0b` (Be careful), red `#e11d48` (Not today), unknown `#94a3b8`.
- EAWS danger levels: 1 `#ccff66`, 2 `#ffff00`, 3 `#ff9900`, 4 `#ff0000`, 5 `#9102ff` (5 also uses black/red checker in print — solid is fine here).

## Map (MapLibre GL v5)
Base: swisstopo winter national map `ch.swisstopo.pixelkarte-farbe-winter` (jpeg). Winter only: no summer or aerial map.
The Map sheet (`LayersSheet.tsx`) has two groups of switches: **Avalanche** — Avalanche danger map, Slopes over 30°
(`ch.swisstopo.hangneigung-ueber_30`), Snow map — and **Getting around** — Ski touring routes, Lifts, huts and stops,
Wildlife and firing areas. Saved in `LayerPrefs.overlays` (`map/layer-prefs.ts`); `restricted` and `access` are new
keys, on by default, and the old `wildlife` key (off by default and saved with every change) is ignored, so old prefs
don't turn the new switches off. Layer order, bottom → top (`style.ts`, a test checks it): base → hillshade →
restricted areas → snow raster → slope → danger fill / outline / snow-map edge → lifts, huts, stops →
our route network, the open route, tours and labels. The restricted areas sit under the snow raster and the danger
fill on purpose (below): their colours must never change a danger level or a snow class.
The Map sheet's hints say what shows only zoomed in: "Lifts and huts open in winter, bus and train stops — shown as you
zoom in", "Wildlife zones and reserves, military firing — shown as you zoom in".
- **Danger** (`danger-fill`, `danger-line`, `danger-edge`; `style.ts dangerLayers`): on the plain map the fill fades with
  zoom (`DANGER_FILL_OPACITY`: 0.36 at z7, 0.3 at z9, a faint 0.045 tint from z12.5 so the map and slope classes stay
  readable when zoomed in); the region outlines stay at every zoom. While the snow map's raster is drawn there is no
  fill (it shifted the snow classes 1–3 classes lighter, i.e. less snow): each region gets an outline in its danger
  colour, 2–3 px, drawn just inside it (`line-offset` half its width, so both colours show on a shared border;
  `line-sort-key` = level, the higher on top). It goes by the raster, not the switch (`style.ts snowMapVisibility`,
  applied by `TourMap` with the raster's own visibility; the style starts with the placeholder image, so with the
  fill): while the snow map loads, or when it failed, the fill stays — before, the switch alone hid it, and a snow map
  that never loaded left no danger colours. Tests composite the whole stack bottom up — white → a restricted area's
  tint as geo.admin draws it (binding zones and reserves salmon 251,51,23 and recommended zones amber 251,201,0, both
  at alpha 0.5; firing areas pink 255,217,217 opaque; × the layer's 0.65) → the class at 0.7 → every area layer
  above — and check (1) with the raster drawn, no snow class reads lower than its own legend swatch or as the no-value
  grey, at every danger level, zoom (7–16) and tint; (2) on the plain map and on the snow map before its raster is in,
  every danger level reads as itself under every tint wherever the fill carries the level (opacity ≥
  `DANGER_FILL_CARRIES_LEVEL` 0.15, i.e. to ~z11.1); slope and lifts/huts/stops are partial overlays with their own
  switch and are exempt. A third test shows the old order would fail: the areas on top from z8 read a level 5 as 4
  and new-snow classes lower.
- **Wildlife and firing areas** (`restricted`; `map/restricted.ts`): `ch.bafu.wrz-jagdbanngebiete_select`,
  `ch.bafu.wrz-wildruhezonen_portal` and `ch.vbs.schiessanzeigen` as ONE WMS GetMap per 256 px tile
  (`wms.geo.admin.ch`, EPSG:3857, `{bbox-epsg-3857}`), from map zoom 11.5 (`RESTRICTED_MIN_ZOOM`; the source from 11),
  opacity 0.65 (0.25 while the snow raster is drawn: `restrictedOpacity`, set by `TourMap.applySnowVisibility` — the
  raster is only 0.7 opaque, so at 0.65 a salmon zone showed through and every class read one deeper inside it; a
  test composites it and checks each class reads as itself), drawn under the snow raster and the danger fill. Their
  visibility stays with the switch, so the snow card's "Wildlife or firing area here" line still finds them. geo.admin
  draws them in danger-like colours (salmon,
  amber, pink): on top of the stack from z8 they made a level 5 read as 4 (amber z9–13, salmon from z11) and new-snow
  classes read lower or as "no numbers" grey. Under the raster they never change a class; under the fill they can
  only where it is a faint tint, so they start at z11.5, where the fill is 0.118 (it carries the level up to ~z11.1;
  beyond, the tours' colours and the bottom panel carry it). Zoomed out they are hidden (the Map sheet says "shown as
  you zoom in"). Measured when they started at z8 (Dec 2026, 375×812 phone
  view): WMTS would be 3 requests per tile (24 at z8–11, 36 at z12–13), WMS is 1 (8–12); cold WMS tiles take ~220–340
  ms median vs WMTS ~70–135 ms but WMTS had ~1.1 s CloudFront misses in 4 of 6 views, so a view completed in 230–370 ms
  (WMS) vs 105–1130 ms (WMTS); warm both ~35 ms; WMS bytes are smaller. WMS renders polygons identically and seamlessly
  across tiles, but cuts point symbols at tile edges, so the point layers stay WMTS. A tap on an area (lowest priority:
  after tours, routes, lines, a card to close, anything to dismiss and the snow-map spot card;
  `map/map-tap.ts`) reads the alpha of that tile's pixel (same URL, normally from the browser cache, 2.5 s limit). With
  the snow map on, its spot card takes nearly every tap, so where the areas are drawn the spot tap reads that pixel
  too (`spotLooksForArea`, abortable; only the latest spot's answer counts) and, on an area, the spot card adds a 44 px
  line "Wildlife or firing area here · Rules" that opens the area's card in its place. Without the snow map: no
  area → a plain tap; an area → a "Loading the rules…" card, then the geo.admin identify API (client-side, CORS `*`,
  6 s timeout, `lang=en`, no geometry), parsed into a small card (`RestrictedCard.tsx`): what it is ("Wildlife rest
  zone", "(recommended)" for `schutzs_de: empfohlen`, "Wildlife reserve", "Military firing area"), its name without
  the register number, the rule in plain English from the `bestimmung` code (R10…R900, E10…E900: every code in a
  census of 1,591 area features in identify answers, Dec 2026, incl. R40 "No entry; crossing on the marked route
  allowed" and R140 "No winter sports"; a code without English shows FOEN's German `best_de` verbatim, never a vaguer
  line, and only without that "Rules apply: check them before you go"; "other rules" R900 / E900 → "Special rules, may
  be no entry: check them before you go" plus the canton's own words from `zusatzinformation` in their language, in
  quotes — its first sentence, two if the first is under 40 characters, ≤ 200 characters, cut at a word; often
  "Zutrittsverbot …"), the dates from `schutzzeit` ("20 Dec – 30 Apr", "All year", "… – end of ski season"; free text
  is left out), for firing areas "Check the published firing dates before you go." and the next
  listed firing day (`belegungsdatum`, `zeit_von/bis`, `kein_schiessen`; today's counts until its end time, so a
  finished one never hides the next), and a link (the canton's page / the VBS firing notice, https only; a wildlife
  area without a canton page links "Details on map.geo.admin.ch": `map.geo.admin.ch/#/map?lang=en&center=E,N&z=8&
  layers=<its layer>&crosshair=marker` at the tapped point, LV95 from swisstopo's approximate formulas, ~1 m — its full
  rules are a tap away there). If identify fails or times out: "Restricted area — Check the rules on site.". The card
  sits with the snow map's cards (legend folds) or alone top left; Escape, a tap elsewhere or switching the layer off
  closes it.
- **Lifts, huts and stops** (`access`): WMTS `ch.swisstopo.bahnen-winter` and `ch.swisstopo.unterkuenfte-winter` from
  map zoom 11, `ch.bav.haltestellen-oev` from zoom 14 (minzoom on the layers, not the switch: +16 tile requests per
  view at z11–12, +24 at z13–14 with stops).
- Credits: "Wildlife areas © cantons / FOEN" (the rest zones are the cantons' data, compiled by FOEN), "firing areas ©
  Swiss Armed Forces", "Stops © FOT" (source attribution, also in the Map sheet footer and the About sheet's sources:
  "FOEN and cantons via geo.admin.ch").
- **Summit labels**: tours sharing a summit (summits within 150 m, or the same name and height within 300 m —
  `SUMMIT_LABEL_RADIUS_M`, `SUMMIT_NAME_RADIUS_M`; `geo.ts summitGroups`, union-find over a grid) get one label:
  `toursToGeoJSON` sets `sg` (the group's id) and `lb` = 1 on one carrier (the most common name|height, then the dot
  most tours share, then a name|height with no tours outside the group, then the higher, then the smallest id — never
  the input order; the third rule keeps the Wildhornhütte's label on its dot, which an Iffighore tour with the hut's
  coordinates shares — Iffighore is labelled at its own summit). Members of a chain more than 300 m
  from the carrier are labelled among themselves, so every dot has its label within 300 m. A name never joins summits
  far apart: before, same name|height merged at any distance and chained with the 150 m rule, so 39 dot locations had
  no label at all (e.g. near the Gotthard one "Pizzo Centrale" tour ending on Rotstock's dot took Rotstock's and
  Fortünéi's labels 2.7 km away). Now 1,990 labels, every tour's carrier within 286 m, none bare (a test checks the
  real index). Every tour keeps its dot. While a tour is open its group's label is hidden (`tourLabelFilter`), as the
  selected label is drawn separately.
Snow map ("Snow map" in the Map sheet, hint "Depth, new snow and forecast"; `map/snow-layer.ts`, `map/snowmap-*.ts`,
`map/SnowLayerChips.tsx`, `map/SnowMapPanel.tsx`): one raster layer at a time from `/api/snowmap` (see "Snow map"
below). **No station discs on any layer**: the measurements are one tap away, in the spot card's station row (below),
and in every tour's Snow section. The layer (Depth · Last 24 h · Last 72 h · Next 24 h · Next 48 h, 44 px chips) is
chosen in the Map sheet or in the legend and saved in `LayerPrefs.snowLayer` (default `depth`, validated on load,
`map/layer-prefs.ts`). The grid is fetched while the snow map is on, and the depth layer also while a tour is open
(its "Little snow at the start" card, below; same cache) (`map/snowmap-data.ts`: per-layer promise cache, 10 min;
failures not cached; a grid of another layer is rejected; 55 s timeout, longer than the server's 45 s build budget so
a cold build is not cut off and retried), drawn into a canvas → PNG data URL (`map/snowmap-image.ts`) and shown
through one MapLibre `image` source that the style builds once with a 1×1 placeholder and `updateImage` swaps (raster
opacity `SNOW_GRID_OPACITY` 0.7 at every zoom, linear resampling). The image is drawn at `gridUpsample` image pixels
per cell and side (`GRID_UPSAMPLE` 4, fewer only if a side would pass 4096 px: 1432 × 936 for the 358 × 234 grid,
drawn once per grid): each image pixel takes the bilinear interpolation of the 2 × 2 nearest cells that hold a value
(`smoothValue`; the weights are renormalised over those cells only), and is then classified. The masks stay per
cell: a pixel whose own cell is outside the mask (255) stays transparent and one whose own cell has no value stays
grey, so no value is ever extrapolated into a no-data or no-value cell, and a smoothed value never leaves the range of
the cells it comes from. The spot card reads the same smoothed value under the finger (`gridValueAt`: null only
outside the bbox, `missing` on a no-value cell), so its number and swatch are what is drawn there. The raster sits
right above the base map/hillshade and the restricted areas, under the slope overlay, the danger outlines, lifts,
huts and stops, routes, tours and labels. Depth uses `SNOW_DEPTH_COLORS` from 1 cm; new snow (past and forecast) uses
its own teal ramp `NEW_SNOW_COLORS` (1–4, 5–9, 10–19, 20–29, 30–49, 50–79, 80+ cm); under 1 cm and outside the mask
are transparent; a pixel inside the mask without a value (`noValue`, below) is a neutral grey, never transparent like
"under 1 cm" (a per-pixel hatch stopped reading as one from z11 once the ~1.45 km pixels are resampled): on Depth
`NO_VALUE_COLOR` `#7c7c7c`, opaque in the image (0.7 on the map, like the classes); on the new-snow layers a lighter
`NEW_SNOW_NO_VALUE_COLOR` `#888888` at pixel alpha 200 (`NEW_SNOW_NO_VALUE_ALPHA`; ≈ 0.55 on the map, ≈ `#bebebe` on
white), calmer where SLF gives no numbers for whole regions; the depth grey stays darker, as the lighter one would sit
too close to the depth blues. Each grey stays far from every class of its layer in OKLab (new snow ≥ 0.083), from
white and from the page background (tested); `noValueSwatch(layer)` gives the legend's grey row. The legend, the
folded pill and the card show each class as the raster draws it: its colour at 0.7 over white (`layerSwatches`), so
a colour on the map matches its own class, not a lower one (a test checks every class in OKLab; on the map's darker
greys it reads darker, i.e. more snow, never less; the danger regions are outlines over it, see above). Over the
snow map the route network gets a wider, more opaque white casing (`netPaint`) from z11 (`NET_SNOW_CASING_ZOOM`;
below it, where the network is a dense mesh, the plain casing, ramping in from 10.5), so the blue lines keep at least
their plain-map contrast on the blue-violet depth classes. The legend shows the layer title (past layers "New snow,
24 h / 72 h (cm)", never "last": SLF's day ends at 17:00, up to ~15 h before now; the chips keep "Last 24 h"), the
ramp from 1 cm, a source/time line in Europe/Zurich time ("SLF stations + MeteoSwiss model · Sat 12:00" — "Model
only — not corrected by stations · …" for a grid with `stations: 0`: true whether the stations failed or their
readings are just over the blend's 6 h, while the spot card's station row still shows them up to 36 h —, "SLF, per
region · Wed 17:00 – Sat 17:00 · partly forecast", "Forecast, MeteoSwiss ICON · Sat 16:00 – Mon 16:00") with "Try
again" when the grid didn't load, a grey row only when the grid has no-value pixels (`snowNoValueText`: "Grey: no SLF
numbers for these days" / "Grey: no model value"), one caveat line (`snowLayerCaveat`: depth "Estimates: can be well
off, even next to a station. Tap the map for the nearest measurement. No colour: under 1 cm." — "Estimates. Snow
varies a lot over short distances. Model only: it can differ a lot from the stations. Tap the map for the nearest
measurement. No colour: under 1 cm." given a model-only grid —; Last 24 h "Estimates. Snow varies a lot over short
distances. Tap the map for the nearest measurement. No colour: under 1 cm."; Last 72 h "Estimates. Snow varies a lot
over short distances. No colour: under 1 cm."; the forecasts "Estimates. Snow varies a lot over short distances.
1 mm of water ≈ 1 cm of snow. No colour: under 1 cm.") and the SLF snow map link. **On a phone the legend starts
folded** (narrower than 768 px; open on a wider screen): folded, it shows the layer's short name and the ramp, or on
past layers when SLF's window ends ("New snow 24 h · to Sat 17:00"), never a number; tapping it opens it. The layer
chips are a radio group (`role="radiogroup"` / `radio`, `aria-checked`, one tab stop, arrow keys move the choice). A
tap on the map that hits nothing of higher priority (tours, route lines and the open route win) goes, in order
(`map/map-tap.ts`): to close a spot card on screen (only that); to the app's `onMapClick` when it has something to
dismiss (`mapTapDismisses`: the search, an open tour, the full sheet), so the snow map never takes that tap; else,
where the grid has a value or a grey no-value, it opens a "Snow at this spot" card ("≈ 35 cm", "Under 1 cm", "253 cm
or more" at the cap, or "No data here", a ring on the map; rounded to the cm as the image and the classes round it, so
a blended 0.5–0.99 cm drawn in the first class reads "≈ 1 cm" next to that swatch). The card carries its own caveat (the legend folds
meanwhile): depth "Estimate from SLF stations and the MeteoSwiss model (~1.5 km). It can differ a lot from what a
station measures." (the model alone: "Model only (MeteoSwiss, ~1.5 km), not corrected by stations. It can differ a
lot from them.", from the grid's `stations: 0`; an older response without `stations`: "Model estimate (MeteoSwiss,
~1.5 km): it can differ a lot from the stations."), forecasts "Model forecast (MeteoSwiss, ~2 km). 1 mm of water ≈
1 cm of snow."; past layers add the spot's height ("here, ~2400 m": the mean of the z10 terrarium pixels in the grid
pixel, as the builder computed it, `map/snowmap-probe.ts`), SLF's window ("SLF, Fri 17:00 – Sat 17:00 · partly
forecast"), SLF's numbers for its region ("SLF for Davos: 56 cm at 1500 m, 78 cm at 2500 m", region from
`regions.geojson` at the pixel centre) and "Estimate from SLF's numbers for the region, spread by height."; a grey
(no-value) spot says "SLF gives no new-snow numbers here for these days." / "No model value here.". A spot whose
layer fails to load is dropped (no invisible card).
**Station row** (Depth and Last 24 h only; `snow-layer.ts nearestStation`, `snowStationMode`): under the card's lines,
after a hairline, the nearest flat-field station (not `SNOW_SLOPE`, less representative) within 25 km of the tapped
spot (`STATION_ROW_KM`) with a current measurement of the layer's figure (`stationCurrent`, no older than
`STATION_MAX_AGE_H`; on a tie the lower code): "Nearest station · 152 cm" (depth `hs`) or "Nearest station · +23 cm
in 24 h" (`stationNewSnow24`: the higher of `hs24` and the last `hn`, `hn` only while `dailySnowCurrent`), then
"Weissfluhjoch, 2540 m · 3.1 km away · 25 min ago" ("under 0.1 km away" for a tap right on it) — on Last 24 h while
SLF's daily data isn't current also " · measured change only". The station's height is shown because flat-field stations sit a median ~390 m below the
summits, so the reading is not taken for the value at the tapped spot. No row on Last 72 h and the forecasts (their
figure doesn't match a station's 24 h), while the stations load or failed, or when none is in reach. Where the
wildlife and firing areas are drawn, the card can add "Wildlife or firing area here · Rules" below it (see above). The
legend sits top left under the search bar, clear of the map buttons and above the sheet; its body scrolls when the
space is short. It folds to its title while a spot card is open and whenever a tour opens (so it doesn't cover the
framed route). The raster is never fitted to the stations beyond the depth blend below, and SLF's own snow maps have
no licence for reuse and are only linked. Attribution: "Avalanche and snow data © SLF" and "Snow model © MeteoSwiss"
(link meteoswiss.admin.ch; also in the Map sheet footer with "The snow map is an estimate and never changes a
verdict." and in the About sheet's sources).
Route lines: our own vector layer from `public/data/tour-lines.json` (`TourLinesFile`: every index tour plus every
network section as a ~10 m Douglas–Peucker, Google-encoded polyline), drawn swisstopo-blue from zoom 10 with a
finger-wide transparent hit layer. It replaces the `ch.swisstopo-karto.skitouren` raster, which could not be tapped.
A tap opens the line's route; several lines under the finger open a "Routes here" picker (tours first). The file
loads once the route layer is on and the map is zoomed in past 9.5 (or a section is opened), and goes to the map
worker in batches of 400 lines while the page is idle. Sections (`x: 1`, id `sn-…`) open and are rated from their
track like tours, but never appear in the list, clusters or `/api/ratings`; the picker and the section's sheet show its
generated line (`r`), and the sheet lists the tours it joins (`joins`, every route the line names among them), each with its own verdict. Search lists them after the tours
(`src/lib/search.ts`, data from `sections-search.json`, loaded once search is used): up to 3 groups per query, one per
summit name (`Route near X`, every query word must match X, at least 3 characters), with no verdict mark; each member
shows its distance and direction from its own nearest index tour named X within 8.5 km (an SAC route, i.e. one with
an SAC grade or time, first: the build named the section after one; else any tour of that name; else none) and the
members are sorted by it, unknown last. A group header and "Show all N" keep the focus in the search field, and the
keys (arrows, Enter, Escape) work anywhere in the panel. Places (`/api/geocode`) come last, headed "Places", except
when the query is clearly a place (`placeFirst` in `SearchPanel.tsx`: at least 2 characters, the first place's name
starts with it and no tour's name does, accents and case ignored): then that place leads and the rest follow as
"More places". Picking a place flies to zoom 11. Picking a section opens it like a
tapped line and centres the map on its top; "Show all on map" turns the route lines on and frames the group. A
section is only a piece of a route, so it is **never shown as Favourable** (`src/lib/section.ts`): only its own
terrain is rated, not the way to and from it. A green section shows "No verdict — only this section is rated";
orange and red stay (its own terrain already makes the outing at least that bad). With no verdict its route line and
profile draw no green either (`src/lib/section-track.ts`: green samples go grey, orange and red samples stay). The
sheet's line under the title drops the generated text's height span ("1470–2260 m, …"): the meta line right below
gives the span from the track itself; the weather card's point is "At the upper end of this section" (the end the
section is oriented to, which need not be its highest point).

## Your version of a tour (`src/lib/trim.ts`) and favourites (`src/lib/favorites.ts`)
A cut = where you turn around (`b`, metres along the track); your route always starts at the tour's start. There is
deliberately no "start later": the part below a later start is still travelled (on the way up, or skiing back down),
so leaving it out would rate a route green while you cross red terrain below it. `rateCut` rates the travelled part
with `rateTrack` and the same bulletin; rules that can only make it more cautious: at least 300 m, 60 m past the
turnaround included (so the turnaround weighs fully and the slope just above it counts), the turnaround's region is
the route's summit region, and any travelled point the bulletin doesn't cover means no verdict instead of
Favourable. The detail view shows your route's verdict, the full tour's verdict right below it and a note that
slopes above can still release; the list, map markers and the summit marker don't change with your turnaround.
Favourites (`skitour.favorites.v2`, `{id, b?}[]`, carried over once from the old `skitour.saved.v1` id list) keep
your turnaround; GPX exports your part, its end labelled "Turn around (… m)" with your part's ascent.
In the verdict card a full-width "Turn around before the top" button (scissors; "Edit your route" once set) opens
the editor: a slider plus a draggable handle on the profile. **Be careful up to a height** (`carefulUpTo`, pure): a Not today tour whose suggested turnaround (below) keeps at least two
thirds of the climb (`SUMMIT_ONLY_MIN_SHARE`) shows as Be careful, always with that height: "Be careful up to 2535 m" and
"From there to the top: Not today" on the tour page, "Up to 2535 m" in every row, an orange mark with a red ring there and
on the map. Not at level 4 or 5, not for sections, not with an out-of-date bulletin or for a day it doesn't cover: then the
tour stays Not today. In the data the tour stays red: `/api/ratings` sends `ratings[id] = 'red'` plus `upTo[id]`, and only
`shownVerdicts` (`src/lib/verdict.ts`) turns the pair into orange, so a reader that doesn't know `upTo`, or a route file
the server can't read, gives Not today. The AI guide also gets the full tour's Not today. The server reads the route files
from `public/data/tours` (packed with the function by `outputFileTracingIncludes`). Why this is allowed: accidents,
`docs/research/avalanche-accidents/BACKTEST.md`, section 8. **One-tap suggestion** (`suggestTurn`, pure): when the
full route rates Not today or Be careful and has red samples, the highest turnaround below the first red sample
whose own `rateCut` rating is Favourable or Be careful (never red, never no verdict), with no red sample anywhere
in its padded rated range (full route or the cut's own rating), and never at the foot of the red part: the
turnaround and its padding at least 50 m lower than the first red sample (`SUGGEST_MIN_DROP_M`), with no ground on
or within ≈75 m of the track (`sc`/`nc`) as steep as the gentlest red sample (the engine ignores ground beside the
track at level 2), and never within 100 m below a slope that is red that day (`up100`, `redAbove`; the 2− relief doesn't
count: nobody should wait there). Where part of the way has no level today, a cut that is only orange because of rule 5d
doesn't qualify: a warning can't stand in for a missing level. Search: the last sample at least 100 m before the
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

## Snow map (`/api/snowmap`, `src/lib/server/snowmap*.ts`, `depth-blend.ts`, `meteoswiss.ts`, `snowgrid.ts`, `src/lib/grib2.ts`)
**Display only.** No layer is ever an input to `rateTour` / `rateTrack`, `rateCut`, `/api/ratings`, the list, the snow
filters, the per-tour snow estimate or the guide; every view labels it as an estimate, and the disclaimer and SLF links
stay. Its one consumer outside the map is the open tour's **"Little snow at the start"** card (`src/lib/snow-start.ts`,
pure; `SnowStartCard.tsx`), display only as well. It uses the depth layer only when it is corrected by stations
(`stations` > 0; a model-only grid shows nothing) and its time is at most 12 h old (`usableDepthGrid`, judged by a
clock of its own, `useDepthClock`, that is set when a grid arrives or another tour opens and every 10 min while a
tour is open — the tick is keyed on whether a tour is open, so hopping between tours never restarts it — not by the
bulletin clock),
sampled along the open track up to its summit through `gridValueAt`. Depths are compared and shown rounded to the cm,
as the map rounds them; a point with no value is never snow. A track stored summit first (three SAC tracks) gets no
card. It appears only when the start has a value under 30 cm (`SKI_MIN_CM` = the station flags' `THIN_SNOW_CM`; "Hardly any snow" under 10 cm; sections and SAC descents — "Abfahrt …", "Descente …",
"Discesa …" (`isDescentRoute`) whose track does run up from the bottom of the run: it climbs to its top and starts
within 100 m of its lowest point (`isDescentTrack`; 384 of the 404, the others start at the top or climb a summit
first and keep "at the start") — say "at the low end"), and says where the snow starts: the first sample from which a full 300 m of the track (`SKIS_ON_WINDOW_M`,
before the summit) all have ≥ 30 cm ("Snow from about 1200 m, ≈ 1.5 km in. You may have to carry your skis until
then."; a descent: "Snow down to about 1000 m, ≈ 1.5 km from the low end. Below that you may have to carry your
skis."; on a track under 2 km the distance in metres). With 300 m or more of no value before any snow line (outside
Switzerland; on a track under 600 m to the top, half of the way up) it says "No snow data for part of the way up."
and nothing more; with snow only in the last < 300 m
before the top, "Little snow almost to the top."; else "Little snow all the way up.". After a snow line, 300 m or more
of thin snow adds "Little snow again further on." (descents: "higher up"), 300 m or more without a value "No snow data
for part of the way.". **Start higher**: up to 3 other routes to the same
summit (`sameSummitRoutes`, in its easiest-first order, never by verdict) that start at least 200 m higher **and**
whose lowest point is at least 200 m higher (`HIGHER_START_M`), aren't descents (by the text alone), don't start at a
hut (start label, or the head of the route text when the label says nothing — all of it for a descent; "Chamona"
counts), whose track begins where they start (not: the summit as the first sample; an SAC route whose stated gain is
≥ 150 m more than its track climbs to the top, `MISSING_CLIMB_M` — partial geometry, e.g. st-855 begins on the Hummel
summit; a swisstopo line without SAC grade, time or link whose start has no name), have ≥ 30 cm
at their start and less than 300 m of track below their summit with under 30 cm or no value; none for a descent; each shows its own `/api/ratings` mark (grey when missing) and opens to its own
full-track verdict ("Each route has its own verdict."), never a partial rating. There is still no "start later" on the
same route (see "Your version of a tour"). Nothing here says safer or easier: on 12 Dec the alternatives were as
often worse as better. The map tends to over-read thin sites, so the card will sometimes not appear, and will rarely
invent thin snow.
- **Response** (`SnowMapGrid`, ≈ 112–120 KB JSON): `w`×`h` bytes, base64, on the fixed grid below; byte v = v·`unitCm`
  cm (depth 2, new snow 1), values capped at 253 (≤ 506 cm depth; the card says "253 cm or more"); 255 = outside the
  mask; `noValue` 254 = inside the mask but no value (a region SLF gives no numbers for, a pixel without a height, a
  model cell missing; drawn solid grey). Responses without `noValue` (older) reserve only 255. `bbox` = the grid's
  corners (the MapLibre image coordinates); `from`/`to` (depth: the analysis time twice), `run` (model layers),
  `partForecast` (past layers, below), `source` (depth: `slf-imis+meteoswiss-kenda-ch1` = corrected by the stations,
  `meteoswiss-kenda-ch1` = the model alone), `stations` (depth: how many stations corrected it; 0 = the model alone:
  they didn't load or none has a reading within 6 h; absent from older servers), `regions` (past layers: SLF's numbers per region summed over
  the layer's days, with the region name, for the tap card), `fetchedAt`.
- **Grid** (`src/data/snowgrid/`, read once per process by `loadSnowGrid()`; format in `snowgrid.ts`): Web Mercator,
  1450 m pixels (≈ 1 km on the ground at 46.8°N), lon 5.89–10.55, lat 45.78–47.86, 358 × 234 = 83,772 pixels, of which
  42,170 have their centre in an SLF warning region (the mask; everything else is 255). Per pixel: region index
  (`region.u8`), mean terrain height (`elev.u16`, ≥ 81 terrarium z10 samples each), nearest ICON-CH1 and ICON-CH2 cell
  (`icon-ch1.u32`, `icon-ch2.u32`). `meta.json` records each model grid's `uuidOfHGrid` and cell count; a GRIB field on
  any other grid fails the layer (`GridMismatchError`) instead of drawing numbers in the wrong place. Built offline by
  `scripts/build-snow-grid.mjs` (`npm run build:snowgrid`; downloads cached in `scripts/.cache/snowgrid/`, gitignored;
  byte-identical on re-run; writes all five files or none). **Rebuild it** when `public/data/regions.geojson` changes
  or MeteoSwiss changes a model grid (the layer then fails with "rebuild src/data/snowgrid"). Nearest cell centres are
  ≤ 0.9 km (ICON-CH1) / ≤ 1.8 km (ICON-CH2) away, the triangles' circumradius. `next.config.js`
  `outputFileTracingIncludes['/api/snowmap']` bundles the files (they are read with `fs`); another route that
  imports `loadSnowGrid()` needs its own entry.
- **depth** — MeteoSwiss KENDA-CH1 hourly analysis, `H_SNOW` (m, GRIB 0/1/11), on the ICON-CH1 grid: the newest
  analysis hour (≈ 2–3 h late), else up to 2 hours before (`meteoswiss.ts buildModelDepthLayer`). The decoded field
  is kept per STAC item (75 min, one entry), so a rebuild for the same hour searches again but doesn't re-download.
  It is then corrected by SLF's IMIS **flat-field** stations (`snowmap-depth.ts`, pure maths in `depth-blend.ts`):
  `getSnowReport()` (`snow.ts`, same memo as `/api/snow`) loads in parallel with the model and is waited for at most
  25 s from the build start (`STATION_WAIT_MS`, inside the 45 s budget); only `type === 'SNOW_FLAT'` stations with
  a position, a height, 0 ≤ HS ≤ 800 cm and a reading at most 6 h old (≤ 1 h in the future) are used (≈ 126). Per
  pixel (mean height z, model value M in cm):
  - S = the stations' estimate: weighted linear regression of HS on height over the 10 nearest stations (weights
    exp(−(d/20 km)²) minus that of the 11th, so a station enters or leaves at weight 0), slope clamped to 0…0.2 cm/m
    (snow never thinner with height, at most +20 cm per 100 m), evaluated at z held to 200 m above the highest / 600 m
    below the lowest of those stations — their weighted height range, mean height + max / min of (wᵢ / max w)·(zᵢ −
    mean), so a station entering at weight 0 doesn't move it either (with the plain highest / lowest, a much higher
    station entering at weight 0 lifted the cap at once: a 20 cm step at the line where the nearest set changed; a
    transect test checks < 0.2 cm per 5 m) — plus ½ × (M − the same regression of the model's own values at those
    stations): half of the model's local detail survives; ≥ 0. No seams where the nearest stations change.
  - α = A / (A + 0.3), A = Σ over all stations exp(−(d/40 km)² − ((z_station − z)/200 m)²): the stations count near
    them in distance **and** height.
  - depth = α·S + (1 − α)·M, encoded round(cm / 2), 0–253; 254/255 and pixels without a height keep the model's byte.
  So near the stations (≈ 1250–2950 m) it follows the measurements, and it falls back to the model alone in the
  lowlands and valley floors (no IMIS station below ~1250 m; there the model is right, see Accuracy), on summits well
  above the stations, and far from any. Whole grid ≈ 0.25 s.
  **Fallbacks:** stations fail, time out or have no recent flat-field reading → the model alone, `stations: 0`,
  source `meteoswiss-kenda-ch1`; the legend says "Model only — not corrected by stations" (also true when the
  readings are just over 6 h old, which the spot card's station row still shows up to 36 h; "didn't load" would be wrong then), the
  card "Model only (MeteoSwiss, ~1.5 km), not corrected by stations. It can differ a lot from them.", the memo keeps it 2 min
  (`MODEL_ONLY_TTL_MS`) and the CDN 2 min (`SNOWMAP_CACHE_MODEL_ONLY`), and the browser's copy expires after 2 min
  (`SNOW_MAP_MODEL_ONLY_TTL_MS`; loaded again when the app comes back to the foreground or the layer is picked again,
  no timer), so the correction comes back soon. (`snow.ts` itself keeps its last good report up to 6 h, so this needs a long SLF outage or
  a cold instance.) KENDA fails → the layer fails as before (last good layer up to 6 h, then 502): a stations-only
  map would put ~50 cm of snow on the Plateau (no station there; see M1 below).
- **next24 / next48** — MeteoSwiss ICON-CH2-EPS control run: (`SNOW_GSP` + `GRAU_GSP`)(t0 + 24/48 h) − (…)(t0), both
  accumulated from the run start (kg/m² = mm of water ≈ cm of snow), from t0 = the first full hour at or after now.
  The newest run whose four files (both variables at both steps) all exist, else the run before (up to 3 runs; steps
  of a run arrive out of order). Encoded round(max(0, mm)), 0–253 cm.
- **past24 / past72** — SLF's bulletin new snow (`customData.CH.weather[].newSnow`, two heights per region and
  17:00–17:00 window), from the same fetch and memo as `/api/bulletin` (`loadNewSnowIssue`). A window counts only if
  it started before its issue was published (the 17:00 issue's third window is a pure forecast); past24 = the latest
  such window ending ≤ now + 10 h; past72 = it plus the two consecutive windows before it. `partForecast` when any of
  the layer's windows hasn't ended yet, or ends after the publication of the (oldest) issue that supplied its numbers
  (`windowsPartForecast`): the 08:00 issue's day to 17:00 is partly a forecast even after 17:00, until the 17:00 issue
  replaces it. If the current issue lacks them, the previous issue is fetched once (`?activeAt=` its publication time
  − 1 min, no-store, memo 16 h so it lasts until the next issue; when SLF answers without the previous issue,
  `PreviousIssueMissingError`, that is remembered 15 min, any other failure — timeout, network, HTTP 5xx, bad JSON —
  only 2 min, then retried) and merged by period, the newer issue winning. Per pixel and window, SLF's
  `[(z1, v1), (z2, v2)]` is spread by the pixel's height: above z2 → v2; between → linear; below z1 → v1 lowered along the same gradient to ≥ 0 if v2 > v1, else v1; one height →
  that value. past72 sums the three windows per pixel; a region missing any window is `noValue` (never a smaller
  sum), as are regions SLF doesn't rate that day (often the lowlands). Values above SLF's top height are held at its top
  value, which can understate new snow on high summits.
- **Upstream**: MeteoSwiss STAC search (POST, one search per variable and step; arrays are not accepted), then the
  item's GRIB2 asset (pre-signed URL on `*.cscs.ch`, allow-listed), `cache: 'no-store'` (KENDA fields are ≈ 2.3 MB),
  20 s timeout over the whole body, 8 MB cap; every field's uuid, point count, parameter and reference time are
  checked. `src/lib/grib2.ts` decodes one GRIB2 message (grid template 3.101, simple packing 5.0 at 0–32 bits, no
  bitmap) and throws `Grib2UnsupportedError` on any other format (`Grib2Error` on a broken download). Decoded ICON
  fields are kept 75 min, longer than a run's lifetime as the newest (next24 and next48 share t0). Systematic errors —
  another grid (`GridMismatchError`), another parameter (`FieldMismatchError`) or an unsupported format — fail the
  layer at once instead of trying older hours / runs (each would download the same kind of file and fail alike); a
  missing file, a timeout or a reference-time mismatch try the next. A build has a 45 s budget (`BUILD_BUDGET_MS`;
  route `maxDuration` 60 s, `runtime` nodejs).
- **Caching**: one `Memo` per layer (model 15 min, a model-only depth layer 2 min, past 10 min; the last good layer
  is served for up to 6 h if a rebuild fails — it carries its own from/to, so the legend labels its real time — and
  after a failed rebuild it is served at once for 5 min before the next try, `retryAfterErrorMs`, so a client doesn't
  wait out a 45 s build on every request while the upstream is down; a failure with nothing to serve is remembered 2 min, `errorTtlMs`, so
  every instance doesn't rebuild per request). Success `Cache-Control: public, s-maxage=900,
  stale-while-revalidate=3600, stale-if-error=21600` (the CDN serves its last good copy up to 6 h when the function
  fails); failure 502 `{ error }` with `public, s-maxage=60` (the CDN doesn't cache a 502, so the 2 min memo is what
  limits rebuilds; the detail is only logged); a model-only depth layer (`stations: 0`) `public, s-maxage=120,
  stale-while-revalidate=60`; a bad or missing `layer` 400 with `no-store`.
- **Accuracy of depth** (offline, three snapshots: KENDA 11 Dec 18 UTC with HS at 18:00, 12 Dec 11 and 13 UTC
  with the latest HS; 126–127 IMIS flat-field stations each; numbers are the mean over the three). Each station is
  predicted from the others at its own height — leave-one-out (LOO), and leaving out every station within 10 km
  (D10) — then MeteoSwiss' own snow stations (never inputs) check the lowlands. med|e| / RMSE in cm, r, share
  within ±20 cm; thin = sites under 30 cm (n 17–19, measured median 15 cm): median estimate (LOO); deep = sites
  ≥ 100 cm (n 36–38): median error (LOO).

  | method | LOO med/RMSE, r, ±20 | D10 med/RMSE, r, ±20 | thin | deep | lowland < 1000 m |
  |---|---|---|---|---|---|
  | M0 model alone (KENDA pixel) | 34.9 / 45.2, 0.24, 30 % | same | 89 | −24 | right (RMSE 2–7) |
  | M1 stations alone (k 8, 20 km, slope 0–0.2) | 17.5 / 32.4, 0.65, 54 % | 18.8 / 31.4, 0.67, 53 % | 32 | −26 | wrong (RMSE 55–62, ~50 cm on the Plateau) |
  | M2 model + station residuals (20 km) | 20.8 / 33.4, 0.62, 49 % | 22.2 / 34.1, 0.60, 46 % | 36 | −33 | bull's-eyes (RMSE 12) |
  | M3 M1 blended to the model by distance | 17.2 / 32.3, 0.65, 55 % | 19.3 / 31.8, 0.66, 51 % | 35 | −28 | wrong (RMSE 49–52) |
  | **H (used)** height-aware blend | **17.7 / 30.9, 0.69, 55 %** | **18.3 / 31.0, 0.68, 53 %** | 30 | −29 | right (RMSE 3.5–7.6) |

  (H re-run with the weighted height range above; before it 17.5 / 31.0, 0.68 and 18.2 / 31.1, 0.68.) H has the lowest
  RMSE and highest correlation in both CV variants, is within 0.5 cm of the best median error (M3 17.2 LOO; the best
  in D10), halves the model's error at the stations, and — unlike M1/M3 — keeps the model's (correct) near-zero
  lowlands: of 16,317 pixels below 800 m, 56 show ≥ 10 cm (model 56, M1 9,903). External, 1000–1600 m (MeteoSwiss
  SwissMetNet automatic n 20 / manual 07:00 n 43): median error 10.6 / 15.9 cm (model 16.3 / 29.0). At the stations
  themselves (in-sample: each station's own map pixel) the map is a median 12 cm from the measurement (r 0.85–0.86,
  67–71 % within ±20 cm; the model alone: 35 cm, r 0.24, 30 %), but with a tail: ~22 of 126 stations are more than
  30 cm off, 8–9 more than 40 cm and 4–5 more than 50 cm, mostly thin sites shown far too deep (SPN2 7 cm measured,
  66–70 cm on the map; GOS2 12 → 62–70; BOG2 12 → 48–50): a ~1.45 km pixel and a regression over 10 stations don't
  reproduce one site. Hence the legend's "can be well off, even next to a station". Variants tried
  and not better: other k (6–12), scales (20–40 km), β 0.25, model gradients, log-space residuals, an asymmetric
  height taper; adding MeteoSwiss' SMN stations as inputs (mixed: better 1000–1600 m RMSE, worse IMIS median and
  ±20 cm) — not used. **Limits:** tuned on one storm's data (11–12 Dec 2026); no outlier check of a faulty sensor
  beyond 0–800 cm; on summits more than ~200–400 m above every nearby station, in regions without stations (Jura,
  parts of Ticino) and on valley floors it is (close to) the model alone, which can be well off (it was ~90 cm where
  under 30 cm was measured), and next to a station it can still be well off (above). The legend says "Estimates: can
  be well off, even next to a station. Tap the map for the nearest measurement."; the card "Estimate from SLF stations
  and the MeteoSwiss model (~1.5 km). It can differ a lot from what a station measures." (model only: "Model only
  (MeteoSwiss, ~1.5 km), not corrected by stations. It can differ a lot from them."). The measurements themselves are
  one tap away: the spot card's station row and every tour's Snow section. The evaluation ran offline on downloaded
  snapshots and is not part of the repo; re-check it with new data before changing `DEPTH_BLEND`.
- **Accuracy, other layers**: the regridding is exact (map pixel = the nearest KENDA cell's value, median difference
  0.7 cm). The past layers follow SLF's numbers exactly; spread to the station heights they match the measured 24 h
  HS change within a median 2 cm.
- **Sources and credit**: MeteoSwiss open data, CC BY 4.0 ("Source: MeteoSwiss"; fair use, no excessive downloading:
  the per-layer memo, the decoded-field memos and the CDN cache keep it to a few files per model hour / run, and
  failures are remembered rather than retried per request); SLF bulletin and IMIS station data, CC BY 4.0 (credit
  SLF, link slf.ch); terrain heights: AWS Terrain Tiles (Mapzen terrarium). Not used: SLF's / White Risk's snow maps
  (snow-maps-hs.slf.ch, no licence for reuse) and Open-Meteo.

## External APIs (all keyless)
- SLF bulletin: `https://aws.slf.ch/api/bulletin/caaml/{lang}/json` (≈2.4 MB, 130+ bulletins, CAAML v6 JSON; region ids `CH-1243`).
- SLF IMIS: `https://measurement-api.slf.ch/public/api/imis/stations` (206 stations), `/imis/measurements` (last 24 h, all stations, ≈3.3 MB; fields HS, TA_30MIN_MEAN, VW_30MIN_MEAN, VW_30MIN_MAX, TSS_30MIN_MEAN …) and `/imis/daily-snow?period_in_days=7` (HS and HN_1D per station and day). The old `/station?type=snow` endpoint is gone (404). SLF data is CC BY 4.0: every place that shows it names SLF.
- Open-Meteo: `https://api.open-meteo.com/v1/forecast` (supports `elevation=` downscaling; `past_days=3`, hourly `precipitation` and `sunshine_duration` for the snow-quality estimate).
- GeoAdmin search: `https://api3.geo.admin.ch/rest/services/ech/SearchServer`.
- SLF previous bulletin issue: `https://aws.slf.ch/api/bulletin/caaml/en/json?activeAt=<ISO>` (the issue valid then).
- MeteoSwiss open data (CC BY 4.0): STAC `POST https://data.geo.admin.ch/api/stac/v1/search` with `collections`
  `ch.meteoschweiz.ogd-analysis-kenda-ch1` / `ch.meteoschweiz.ogd-forecasting-icon-ch2`, `forecast:variable`,
  `forecast:perturbed: false`, `forecast:reference_datetime`, `forecast:horizon` ("P1DT03H00M00S"); sort on
  `properties.datetime`. Each item has one GRIB2 asset (pre-signed GET URL at rgw.cscs.ch). Files are kept 24 h.
  The grid builder reads the collections' `horizontal_constants_icon-ch{1,2}-eps.grib2` (CLAT/CLON = 0/191/1, 0/191/2).
- swissALTIRegio (build time only, open data, © swisstopo): one 10 GB cloud-optimised BigTIFF, `https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif` (LV95, float32, LZW, 256 px tiles), read with range requests: about 3,300 tiles.
- AWS Terrain Tiles: `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` (3D terrain and
  hillshade; z10 for the snow grid's heights and the snow map's tap card).
Note: Next.js' fetch data cache refuses items > 2 MB → fetch big upstream payloads with `cache: 'no-store'` and cache OUR compact response at the CDN with `Cache-Control: public, s-maxage=…, stale-while-revalidate=…`.

## Garmin

**Login.** Both parts below are for the owner: the Watch button and My tours need a session that `/api/my-tours/session`
confirms (`lib/garmin-session.ts`; no answer = no access). About shows the login link once key and password are set. The Watch
button holds nothing secret (the same public route as the GPX button), so its wall is in the UI; the tours never leave the
server without a session.

**Route to the watch** (`WatchSheet.tsx`, `lib/share-file.ts`). Garmin gives its Courses API only to business partners, so
the app hands the GPX file over the way Garmin documents for everyone: share sheet → Garmin Connect → Send to Device. Safari
can share a GPX file; where the browser can't (Android Chrome, computers) the button downloads it.

**My tours** (`/my-tours`, `lib/server/garmin.ts`, `lib/server/my-tours-auth.ts`). The owner's ski tours from the Garmin
Connect Personal API (<https://developer.garmin.com/gc-developer-program/personal/personal-api/>): key → 24 h access token →
activity list, read-only.

- Garmin's terms allow the key for its owner only. So the page is off without a key and a password of ≥ 12 characters, the key
  and token never leave the server, and answers are `no-store` and hold only the fields of `MyTour`.
- Session: signed expiry time in an HttpOnly, Secure, SameSite=Strict cookie for `/api/my-tours`, 30 days. The signing key comes
  from the password (scrypt), so a new password ends every session. 5 tries per address in 15 minutes, 30 per hour in total;
  these counters are per server instance.
- Garmin documents no list of activity types. A type with "backcountry" is a ski tour; other types count from November to May if
  they fit a tour of the app, except runs, rides and lift skiing.
- "Probably <summit>": same start (800 m) and highest point (60 m), only if exactly one summit fits. With 200 m and 20 m of noise
  that names half of the tours, all of them right; someone who turned around early can still get another summit's name.
- `GARMIN_PERSONAL_API_BASE_URL` points it at a stand-in for tests.
