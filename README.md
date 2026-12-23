# Shredtopia — Swiss ski tours with today's avalanche picture

A phone-first map of ~3,200 Swiss ski tours. Every tour is checked against **today's SLF avalanche bulletin**,
the terrain it crosses, the weather and the snow, and gets a plain verdict:

| | Verdict | Meaning |
|---|---|---|
| 🟢 | **Favourable** | The route stays within today's limits (short bits under ~30 m are listed). |
| 🟠 | **Be careful** | Some sections need a careful choice of line, or the danger is high. |
| 🔴 | **Not today** | The route crosses terrain that is too steep for today's danger. |

The tours and their terrain are static (pre-analysed at build time); the bulletin, weather and snow are live.

> **A decision aid, never a guarantee.** Always read the official [SLF bulletin](https://www.slf.ch) / White Risk,
> judge each slope on site, and turn back when in doubt. Emergency: REGA **1414**, Europe **112**.

## Features

- **Map** — swisstopo winter map, slopes > 30°, official ski-touring routes, wildlife rest zones, danger levels per
  SLF region, SLF snow stations, 3D terrain.
- **Verdict per tour** — SLF Graphical Reduction Method style rules on every ~30 m of track (elevation, aspect, slope
  class, core zone of today's avalanche problems), with short, concrete reasons.
- **Route picker** — other routes to the same summit are drawn on the map; tap one (or a pill in the sheet) to switch,
  with the animated draw-in.
- **Filters** — favourable only, saved, SAC grade, elevation gain, and **snow depth** (30/60/100+ cm, from the nearest
  SLF IMIS stations).
- **Tour sheet** — elevation profile coloured by risk, aspect rose, today's bulletin for the region, 7-day weather at
  the summit, snow stations nearby, GPX export.
- **AI guide (switched off for now)** — a Claude briefing on the tour with today's data. Hidden unless both
  `GUIDE_ENABLED=1` and `ANTHROPIC_API_KEY` are set.

## Getting started

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # vitest
npm run typecheck
```

Requires Node 22. No API keys are needed for the map, tours, bulletin, weather or snow.

### Environment variables (all optional)

| Variable | Purpose |
|---|---|
| `GUIDE_ENABLED` | Set to `1` to switch the AI guide on. Off by default: the button is hidden and `/api/guide` refuses requests. |
| `ANTHROPIC_API_KEY` | Needed with `GUIDE_ENABLED=1`. Set a monthly spend limit on the Anthropic workspace first. |
| `GUIDE_DAILY_CAP` | Max AI-guide requests per server instance per day (default 300). |
| `GARMIN_PERSONAL_API_KEY` | For My tours and the Watch button (both behind the login at `/my-tours`): the owner's own Garmin key, from <https://connect.garmin.com/app/settings/personalApiToken> (expires after at most a year). |
| `MY_TOURS_PASSWORD` | Needed with the Garmin key: password for `/my-tours`, at least 12 characters. Not the Garmin password. Changing it signs every device out. |

## Rebuilding the tour data

The tour index and tracks are generated offline and committed:

```bash
npm run build:tours            # full rebuild → public/data/*, src/data/tours-index.full.json
```

Downloads (swisstopo routes, terrain and slope tiles, SLF regions, wildlife zones) are cached in `scripts/.cache/`.
See [ARCHITECTURE.md](ARCHITECTURE.md) for the pipeline, the data contract and the risk rules.

## Deploy

Deployed on Vercel from this repository (framework preset: Next.js, no build settings needed). Production domain:
**skimanly.com**.

## Data and licences

swisstopo (maps, ski routes, slope classes, heights — © swisstopo), WSL Institute for Snow and Avalanche Research SLF
(bulletin and IMIS stations), Open-Meteo (CC BY 4.0), EAWS micro-regions (CC BY 4.0), FOEN wildlife rest zones via
geo.admin.ch, Mapzen terrain tiles (AWS Open Data).
