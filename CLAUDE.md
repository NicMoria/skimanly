# Shredtopia — project notes for Claude

Phone-first Swiss ski-touring guide: ~3,200 static, pre-analysed tours + live SLF avalanche bulletin, Open-Meteo
weather and SLF snow stations → a per-tour verdict (Favourable / Be careful / Not today). Production: skimanly.com
(Vercel). Read **ARCHITECTURE.md** for the data flow, the risk rules and the external APIs before changing them.

## Stack

Next.js App Router · React · TypeScript · Tailwind · MapLibre GL 5 (swisstopo WMTS tiles) · vitest ·
`@anthropic-ai/sdk` (optional AI guide, switched off by default). Node 22.

## Commands

```bash
npm run dev         # local dev server
npm test            # vitest (all tests must pass)
npm run typecheck   # tsc --noEmit
npm run build       # next build
npm run build:tours # offline tour pipeline (scripts/build-tours.mjs) — rewrites the committed data
npm run build:steps # offline: recompute the avoidable steep steps only (`st` in the tracks, `fs` in the full index); --check writes nothing
npm run build:heights # offline: recompute heights and aspects from swissALTIRegio and all that follows from them; --check writes nothing
npm run build:above # offline: recompute the slope right above the track only (`up` / `up100` in the tracks, `fu` in the full index); --check writes nothing
npm run build:snowgrid # offline snow-map grid (scripts/build-snow-grid.mjs) → src/data/snowgrid/; rerun if regions or a MeteoSwiss grid change
```

## Layout

- `src/lib/types.ts` — the shared contract (index, track, bulletin, guide, map props). Change field names only
  together with every user, including `scripts/build-tours.mjs`.
- `src/lib/risk.ts` — the risk engine (pure, isomorphic). `rateTour` (index fingerprint) and `rateTrack` (full
  track) must always agree; `index-consistency.test.ts` proves it on the real data.
- `src/lib/server/*` — upstream fetchers with in-process memo; `src/app/api/*` — thin route handlers
  (`bulletin`, `ratings`, `weather`, `snow`, `geocode`, `guide`, `my-tours`). Route files may only export Next's allowed names
  (GET/POST, `dynamic`, `maxDuration`…); helpers live in `src/lib/server`.
- `src/components/SkitourApp.tsx` wires the app; `map/TourMap.tsx` + `map/style.ts` own the MapLibre style (built
  once; props only toggle visibility/data).
- Data: `public/data/tours-index.json` (slim, public), `src/data/tours-index.full.json` (server-only, with the
  terrain fingerprint `f` and crossed regions `rr`), `public/data/tours/<id>.json` (densified tracks).

## Rules that matter

- **Safety first.** This is a decision aid for avalanche terrain. Never make a change that can show a tour as
  safer than the data supports; when in doubt be more cautious, and keep the disclaimer + SLF links visible.
- Verdicts for the list/map come from `/api/ratings` (server rates all tours with the full index); the detail view
  re-rates the selected tour from its track. Both use the same bulletin publication. A red tour with a height in
  `upTo` (only its top is red) shows as "Be careful up to X m": never show that orange without its height.
- Upstream payloads > 2 MB (SLF bulletin, IMIS measurements) must be fetched with `cache: 'no-store'`; cache our
  compact responses at the CDN (`Cache-Control: public, s-maxage=…, stale-while-revalidate=…`).
- Live data (bulletin, weather, snow) changes; tours and terrain are static. Don't add runtime scraping.
- UI text: short, plain English, phone-first (44 px tap targets, safe areas, works at 375×812).

## Environment

The AI guide is **off** unless `GUIDE_ENABLED=1` **and** `ANTHROPIC_API_KEY` are set (both optional);
`GUIDE_DAILY_CAP` (optional). `/my-tours` and the Watch button (the owner's Garmin parts, behind one login) are **off** unless `GARMIN_PERSONAL_API_KEY` **and**
`MY_TOURS_PASSWORD` (≥ 12 characters) are set. All map/data APIs are keyless.
