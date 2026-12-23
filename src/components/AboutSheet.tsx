'use client';

import { ChevronRight, ExternalLink, Phone } from 'lucide-react';
import { mayUseGarmin } from '@/lib/garmin-session';
import type { MyToursStatus } from '@/lib/types';
import Modal from './Modal';
import { RiskMark } from './ui';

const GRM: { level: number; name: string; caution: string; avoid: string }[] = [
  { level: 1, name: 'Low', caution: '45° and steeper', avoid: '—' },
  { level: 2, name: 'Moderate', caution: '35–40°, or right below 35°', avoid: '40° and steeper' },
  { level: 3, name: 'Considerable', caution: '30–35°, or steep slopes close by', avoid: '35° and steeper' },
  { level: 4, name: 'High', caution: 'Below 30° near steep slopes', avoid: '30° and steeper' },
  { level: 5, name: 'Very high', caution: '—', avoid: 'All terrain' },
];

const EAWS = ['#ccff66', '#ffff00', '#ff9900', '#ff0000', '#9102ff'];

const SOURCES: { name: string; what: string; href: string; licence?: string }[] = [
  {
    name: 'swisstopo',
    what: 'National maps, slope classes (swissALTI3D), heights and aspects (swissALTIRegio), ski touring routes, lifts and huts open in winter',
    href: 'https://www.swisstopo.admin.ch',
    licence: '© swisstopo',
  },
  {
    name: 'WSL Institute for Snow and Avalanche Research SLF',
    what:
      'Avalanche bulletin; snow depth and new snow at IMIS stations (snow per tour is an estimate); new snow per region for the snow map; station depths that correct the snow map’s depth',
    href: 'https://www.slf.ch',
    licence: 'CC BY 4.0',
  },
  {
    name: 'MeteoSwiss',
    what:
      'Snow map: modelled snow depth (KENDA-CH1, corrected with SLF stations) and forecast new snow (ICON-CH2), estimates only',
    href: 'https://www.meteoswiss.admin.ch',
    licence: 'Source: MeteoSwiss, CC BY 4.0',
  },
  {
    name: 'Open-Meteo',
    what: 'Weather forecast at the summit',
    href: 'https://open-meteo.com',
    licence: 'CC BY 4.0',
  },
  {
    name: 'EAWS',
    what: 'Avalanche warning micro-regions',
    href: 'https://www.avalanches.org',
    licence: 'CC BY 4.0',
  },
  {
    name: 'FOEN and cantons via geo.admin.ch',
    what: 'Wildlife rest zones and wildlife reserves',
    href: 'https://map.geo.admin.ch',
  },
  {
    name: 'Swiss Armed Forces via geo.admin.ch',
    what: 'Military firing areas and firing notices',
    href: 'https://map.geo.admin.ch',
  },
  {
    name: 'Federal Office of Transport (FOT) via geo.admin.ch',
    what: 'Public transport stops',
    href: 'https://map.geo.admin.ch',
  },
  {
    name: 'Mapzen terrain tiles',
    what: '3D terrain (AWS Open Data)',
    href: 'https://registry.opendata.aws/terrain-tiles/',
  },
];

/** The owner's way in: a login link once a key and password are set, "My tours" when logged in. */
export function GarminEntry({ status }: { status: MyToursStatus | null }) {
  if (status?.setup !== 'ready') return null;
  const loggedIn = mayUseGarmin(status);
  return (
    <a href="/my-tours" className="flex min-h-12 items-center justify-between gap-3 rounded-2xl bg-slate-900/[0.04] px-4 py-2 text-slate-900">
      <span>
        <span className="block font-semibold">{loggedIn ? 'My tours' : 'Log in'}</span>
        <span className="block text-[13px] text-slate-500">{loggedIn ? 'From Garmin Connect' : 'My tours and Garmin watch, for the owner of this site'}</span>
      </span>
      <ChevronRight size={18} className="shrink-0 text-slate-400" aria-hidden />
    </a>
  );
}

export default function AboutSheet({ open, onClose, garmin = null }: { open: boolean; onClose: () => void; garmin?: MyToursStatus | null }) {
  return (
    <Modal open={open} onClose={onClose} title="About Shredtopia" wide>
      <div className="space-y-6 text-[15px] leading-relaxed text-slate-700">
        <p>
          Every tour is checked against today’s SLF avalanche bulletin and the terrain it crosses. The
          tours and their terrain stay the same; the bulletin, weather and snow are live.
        </p>

        <div className="space-y-2.5">
          <div className="flex items-center gap-3">
            <RiskMark cls="green" size={24} />
            <span>
              <strong className="font-semibold text-slate-900">Favourable</strong> — the route stays within
              today’s limits, apart from short bits listed in the details.
            </span>
          </div>
          <div className="flex items-center gap-3">
            <RiskMark cls="orange" size={24} />
            <span>
              <strong className="font-semibold text-slate-900">Be careful</strong> — some sections need a
              careful choice of line, or the danger is high.
            </span>
          </div>
          <div className="flex items-center gap-3">
            <RiskMark cls="orange" size={24} upTo={0} title="Be careful up to a height" />
            <span>
              <strong className="font-semibold text-slate-900">Be careful up to a height</strong> (red ring) — only
              the top is <em>Not today</em>. Turn around at the height shown.
            </span>
          </div>
          <div className="flex items-center gap-3">
            <RiskMark cls="red" size={24} />
            <span>
              <strong className="font-semibold text-slate-900">Not today</strong> — the route crosses
              terrain that is too steep for today’s danger.
            </span>
          </div>
        </div>

        <div>
          <h3 className="mb-2 text-[17px] font-semibold text-slate-900">How the verdict is made</h3>
          <p>
            Each ~30 m of the route has a known elevation, aspect and slope class. For that spot we take the
            bulletin’s danger level for its region and elevation. If the spot is outside the bulletin’s core
            zone (the aspects and elevations SLF gives for that level), the level counts one lower. A problem
            that SLF rates lower, say gliding snow at 2 on a level 3 day, doesn’t make its slopes level 3.
            Slope limits then follow the SLF Graphical Reduction Method:
          </p>
          <div className="mt-3 overflow-hidden rounded-2xl ring-1 ring-slate-900/[0.08]">
            <table className="w-full text-left text-[14px]">
              <thead className="bg-slate-50 text-[13px] text-slate-500">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Level
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Be careful from
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Not today from
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/[0.06] bg-white">
                {GRM.map((r) => (
                  <tr key={r.level}>
                    <td className="px-3 py-2.5">
                      <span className="flex items-center gap-2">
                        <span
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[13px] font-bold ring-1 ring-inset ring-black/10"
                          style={{ background: EAWS[r.level - 1], color: r.level >= 4 ? '#fff' : '#0f172a' }}
                        >
                          {r.level}
                        </span>
                        <span className="text-slate-900">{r.name}</span>
                      </span>
                    </td>
                    <td className="px-3 py-2.5">{r.caution}</td>
                    <td className="px-3 py-2.5">{r.avoid}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3">
            A “+” level (e.g. 3+) lowers the caution limit by one class. A 2− raises the <em>Not today</em> limit by
            one class, but never makes a tour <em>Favourable</em>. A 3− counts like any other 3.
          </p>
          <p className="mt-3">
            A tour is <em>Not today</em> when about 45 m or more of it falls in the right-hand column, or at
            level 5. It is <em>Be careful</em> when any of it does, when about 30 m or more falls in the middle
            column, or at level 4.
          </p>
          <p className="mt-3">
            One short steep step is not the same as one steep slope after another. At level 1 and 2, a tour whose
            only <em>Not today</em> parts are one or two short steps (up to ~65 m each) that the map shows a way
            around is <em>Be careful</em>: take that way, or turn back. From level 3 this doesn’t count, because
            avalanches can start far away from you.
          </p>
          <p className="mt-3">
            The slope right above you is the one that can bury you, even when your track is gentle. So the app looks
            up to 50 m up the hill: where the level counts as 2 or more, 100 m or more of route right below slopes of
            35° and steeper makes a tour <em>Be careful</em>. What counts is the way that slope faces, not your track.
            A shorter stretch gives a warning in the details.
          </p>
          <p className="mt-3">
            If only the top of a <em>Not today</em> tour is red and you can climb at least two thirds of the way
            before it, the tour is <em>Be careful up to</em> the height where you should turn around. That height is
            at least 100 m of route and 50 m of climb before the red part, and never right below a slope that is too steep
            for the day. At level 4 the tour stays{' '}
            <em>Not today</em>.
          </p>
          <p className="mt-3">
            The 2− and short-step rules don’t count where old snow, wet snow or gliding snow is the problem.
          </p>
          <p className="mt-3">
            The mapped route lines are accurate to about 10–20 m. So the route’s SAC grade sets how steep the
            route itself gets (L up to ~35°, WS ~40°, ZS ~45°, S ~50°). Where the line touches steeper ground —
            a cliff band, a gorge side — the track passes beside it: up to level 3 that is <em>Be careful</em>{' '}
            (stay on the gentle line and away from it). Where the level counts as 1, up to ~100 m of it leaves a
            tour <em>Favourable</em>, with the warning in the details, unless old, wet or gliding snow is the
            problem there. From level 4 it counts in full, because large avalanches from those slopes reach the
            route.
          </p>
        </div>

        <div>
          <h3 className="mb-2 text-[17px] font-semibold text-slate-900">Data</h3>
          <ul className="space-y-2.5">
            {SOURCES.map((s) => (
              <li key={s.name}>
                <a
                  href={s.href}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline"
                >
                  {s.name}
                  <ExternalLink size={13} aria-hidden />
                </a>
                <span className="block text-[14px] text-slate-500">
                  {s.what}
                  {s.licence ? `, ${s.licence}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <GarminEntry status={garmin} />

        <div className="rounded-2xl bg-slate-900/[0.04] p-4">
          <h3 className="mb-2 text-[15px] font-semibold text-slate-900">Emergency</h3>
          <div className="flex flex-wrap gap-2">
            <a
              href="tel:1414"
              className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-4 font-semibold text-slate-900 ring-1 ring-slate-900/10"
            >
              <Phone size={16} aria-hidden /> REGA 1414
            </a>
            <a
              href="tel:112"
              className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-4 font-semibold text-slate-900 ring-1 ring-slate-900/10"
            >
              <Phone size={16} aria-hidden /> Europe 112
            </a>
          </div>
        </div>

        <p className="text-[13px] text-slate-500">
          Decision aid based on the SLF bulletin and terrain data — not a guarantee. Always check the
          official bulletin and judge conditions on site.
        </p>
      </div>
    </Modal>
  );
}
