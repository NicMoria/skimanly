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
  /api/snow     (SLF IMIS stations → SnowReport; also drives the snow-depth filter)
  /api/weather  (Open-Meteo at summit → WeatherForecast; only for tour summits from the index and the tops of
                 network sections (src/data/section-summits.json), ~4,400 upstream keys, plus a per-IP limit on
                 upstream calls)
  /api/guide    (Claude briefing; OFF unless GUIDE_ENABLED=1 and ANTHROPIC_API_KEY are set)
```
The browser only gets the slim index (`public/data/tours-index.json`, no terrain fingerprint `f`, no crossed
regions `rr`); the full index stays on the server. While `/api/ratings` and `/api/bulletin` disagree on the
publication time, list and map verdicts show as unknown ("Updating…"), never as a stale green.

## Build pipeline and data contract (`scripts/build-tours.mjs`)
Run `npm run build:tours` from the project root (cached under `scripts/.cache`, resumable with `--max-minutes=N`: exit code 75 = time budget used up, run it again). Writes `public/data/tours-index.json` (public, slim), `src/data/tours-index.full.json` (server only), `public/data/tours/{id}.json` (tours `st-<fid>` and network sections `sn-<fid>`), `public/data/tour-lines.json`, `src/data/section-summits.json` (server only), `public/data/regions.geojson`, all from one build. `npm run build:lines` only re-simplifies `tour-lines.json` (and rewrites `section-summits.json` from its sections) from the committed detail files.
- **Region indexes never move** (`regionOrder`): every `ri`, fingerprint and `rr` regionIdx in every file indexes the one `regions` list, and a phone keeps the index it loaded for the whole session while it fetches detail files of a newer deploy. So the build reads the `regions` list of the `tours-index.json` it replaces (before writing anything; a dev run into a fresh `--out` reads `public/data`'s) and keeps it exactly as it is (also regions nothing uses any more), then appends region ids new to this build, sorted among themselves. A previous index that does not parse stops the build. `regionNames` covers every listed region (a region without a current name keeps the previous build's). `validate()` accepts unused regions and checks names, unique ids, and that the previous list stays in place.
- **Network sections** (`sn-<smallest fid>`): the swisstopo lines without route info (no `target_name`) that are not listed as unnamed tours — connectors and side variants. Their ends are snapped within 25 m (single linkage) and lines are chained only through nodes where exactly two ends meet, so a section runs between junctions / free ends (or round a loop) and no gap wider than 25 m is bridged; lines shorter than 25 m are left out. A chain is kept when it is ≥ 150 m long, inside the SLF regions (≥ half of its samples and its top, as for unnamed tours) and not already shown by an index tour (< 80 % of its samples within 60 m of any tour's track). Sections go through the same terrain steps as tours (DEM, orientation low end → high end / inner top, regions, slope classes, aspect, wildlife zones, stations; no summit spur); one that fails a step, including the wildlife lookup, is dropped. Name without lookups: `Route near <nearest SAC target name within 8 km of the top>`, else `Ski route section`; no route text, grade, time or SAC link (an empty grade means no grade cap in the risk engine). Sections are **not tours**: they are never in `tours-index.json`, the full index or `/api/ratings`; their entries (public entry fields + `x: 1`, no `f` / `rr`) live in `tour-lines.json`, and the detail view rates them from the track like a tour. The shared `regions` list includes the regions sections cross (appended, see above), so every `ri` / regionIdx in every file indexes the same list. Their tops (`[lat, lon, el]` of every section entry, same rounding, same order) go to `src/data/section-summits.json` (`{ v: 1, generatedAt, points }`, written atomically with the same `generatedAt` as `tour-lines.json`): `/api/weather` serves those points next to the tour summits, still only known points. The swisstopo fids of each section (in track direction) are a build record in `scripts/.cache/sections-fids.json`, which `--validate-only` never touches (it also keeps the last build's stats in `build-report.json`). The steep-aspect counts of sections are reported apart from the tours'. `--no-sections` skips them (then `tour-lines.json` holds the tours only).
- **Map lines** (`tour-lines.json`, contract `TourLinesFile`): `{ v: 1, generatedAt, lines: [id, encoded polyline][], sections }` — every tour, then every section, simplified (Douglas–Peucker ~10 m, Google polyline 1e-5°, `scripts/lines.mjs`). `validate()` checks one line per tour and section (≥ 2 points, between the track's ends), section ids `sn-` and not in the index, every section detail file with the same checks as a tour's, and that `section-summits.json` matches the sections.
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
Route lines: our own vector layer from `public/data/tour-lines.json` (`TourLinesFile`: every index tour plus every
network section as a ~10 m Douglas–Peucker, Google-encoded polyline), drawn swisstopo-blue from zoom 10 with a
finger-wide transparent hit layer. It replaces the `ch.swisstopo-karto.skitouren` raster, which could not be tapped.
A tap opens the line's route; several lines under the finger open a "Routes here" picker (tours first). The file
loads once the route layer is on and the map is zoomed in past 9.5 (or a section is opened), and goes to the map
worker in batches of 400 lines while the page is idle. Sections (`x: 1`, id `sn-…`) open and are rated from their
track like tours, but never appear in the list, search, clusters or `/api/ratings`. A section is only a piece of a
route, so it is **never shown as Favourable** (`src/lib/section.ts`): only its own terrain is rated, not the way to
and from it. A green section shows "No verdict — only this section is rated"; orange and red stay (its own terrain
already makes the outing at least that bad).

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
Tile URL: `https://wmts.geo.admin.ch/1.0.0/{layer}/default/current/3857/{z}/{x}/{y}.{fmt}` (CORS ok, no key, attribution "© swisstopo").
3D terrain: raster-dem `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, encoding `terrarium`, maxzoom 15 (attribution "Terrain: Mapzen / AWS Open Data").

## External APIs (all keyless)
- SLF bulletin: `https://aws.slf.ch/api/bulletin/caaml/{lang}/json` (≈2.4 MB, 130+ bulletins, CAAML v6 JSON; region ids `CH-1243`).
- SLF IMIS: `https://measurement-api.slf.ch/public/api/imis/stations` (206 stations) and `/imis/measurements` (last 24 h, all stations, ≈3.3 MB; fields HS, TA_30MIN_MEAN, VW_30MIN_MEAN, VW_30MIN_MAX …). The old `/station?type=snow` endpoint is gone (404).
- Open-Meteo: `https://api.open-meteo.com/v1/forecast` (supports `elevation=` downscaling).
- GeoAdmin search: `https://api3.geo.admin.ch/rest/services/ech/SearchServer`.
Note: Next.js' fetch data cache refuses items > 2 MB → fetch big upstream payloads with `cache: 'no-store'` and cache OUR compact response at the CDN with `Cache-Control: public, s-maxage=…, stale-while-revalidate=…`.
