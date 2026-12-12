'use client';

import type { MapOverlays, SnowMapLayerId } from '@/lib/types';
import { NEW_SNOW_COLORS, SNOW_DEPTH_COLORS } from './map/colors';
import SnowLayerChips from './map/SnowLayerChips';
import Modal from './Modal';
import { cx } from './ui';

/** Credit for the snow model (MeteoSwiss open data, CC BY 4.0); the map's attribution says the same. */
export const METEOSWISS_URL = 'https://www.meteoswiss.admin.ch';

type Overlay = { id: keyof MapOverlays; label: string; hint: string; swatch: React.ReactNode };

const OVERLAYS: Record<keyof MapOverlays, Overlay> = {
  danger: {
    id: 'danger',
    label: 'Avalanche danger map',
    hint: 'Today’s SLF danger level per region',
    swatch: (
      <span className="grid h-full w-full grid-cols-2 grid-rows-2" aria-hidden>
        <span style={{ background: '#ccff66' }} />
        <span style={{ background: '#ffff00' }} />
        <span style={{ background: '#ff9900' }} />
        <span style={{ background: '#ff0000' }} />
      </span>
    ),
  },
  slope: {
    id: 'slope',
    label: 'Slopes over 30°',
    hint: 'swisstopo slope classes, the terrain avalanches start in',
    swatch: (
      <span className="flex h-full w-full" aria-hidden>
        <span className="flex-1" style={{ background: '#facc15' }} />
        <span className="flex-1" style={{ background: '#fb923c' }} />
        <span className="flex-1" style={{ background: '#ef4444' }} />
        <span className="flex-1" style={{ background: '#a855f7' }} />
      </span>
    ),
  },
  snow: {
    id: 'snow',
    label: 'Snow map',
    hint: 'Depth, new snow and forecast',
    swatch: (
      <span className="flex h-full w-full flex-col" aria-hidden>
        <span className="flex flex-1">
          {SNOW_DEPTH_COLORS.slice(1).map((c) => (
            <span key={c} className="flex-1" style={{ background: c }} />
          ))}
        </span>
        <span className="flex flex-1">
          {NEW_SNOW_COLORS.slice(1).map((c) => (
            <span key={c} className="flex-1" style={{ background: c }} />
          ))}
        </span>
      </span>
    ),
  },
  skiRoutes: {
    id: 'skiRoutes',
    label: 'Ski touring routes',
    hint: 'Every swisstopo route line — tap one to open it',
    swatch: (
      <svg viewBox="0 0 40 40" className="h-full w-full bg-slate-50" aria-hidden>
        <path d="M4 34 C 14 30, 18 18, 36 6" stroke="#ffffff" strokeWidth="5" fill="none" strokeLinecap="round" />
        <path d="M4 34 C 14 30, 18 18, 36 6" stroke="#1d4ed8" strokeWidth="2.5" fill="none" strokeLinecap="round" />
      </svg>
    ),
  },
  access: {
    id: 'access',
    label: 'Lifts, huts and stops',
    hint: 'Lifts and huts open in winter, bus and train stops — shown as you zoom in',
    swatch: (
      <svg viewBox="0 0 40 40" className="h-full w-full bg-slate-50" aria-hidden>
        <path d="M5 33 L 33 9" stroke="#e3000f" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <path d="M11 28 l 3 3 M 19 21 l 3 3 M 27 14 l 3 3" stroke="#e3000f" strokeWidth="2" strokeLinecap="round" />
        <circle cx="30" cy="30" r="4.5" stroke="#e3000f" strokeWidth="2.2" fill="#ffffff" />
      </svg>
    ),
  },
  restricted: {
    id: 'restricted',
    label: 'Wildlife and firing areas',
    hint: 'Wildlife zones and reserves, military firing — shown as you zoom in',
    swatch: (
      <span className="flex h-full w-full" aria-hidden>
        <span className="flex-1" style={{ background: '#f4978e' }} />
        <span
          className="flex-1"
          style={{ background: 'repeating-linear-gradient(45deg, #ef4444 0 1.5px, #fee2e2 1.5px 5px)' }}
        />
      </span>
    ),
  },
};

/** The sheet's two groups, so it reads at a glance: what tells you about avalanches, and what helps you get around. */
export const LAYER_GROUPS: { title: string; ids: (keyof MapOverlays)[] }[] = [
  { title: 'Avalanche', ids: ['danger', 'slope', 'snow'] },
  { title: 'Getting around', ids: ['skiRoutes', 'access', 'restricted'] },
];

export default function LayersSheet({
  open,
  onClose,
  overlays,
  onOverlays,
  snowLayer = 'depth',
  onSnowLayer,
}: {
  open: boolean;
  onClose: () => void;
  overlays: MapOverlays;
  onOverlays: (o: MapOverlays) => void;
  /** The snow map's layer: chosen under the "Snow map" switch while it is on. */
  snowLayer?: SnowMapLayerId;
  onSnowLayer?: (layer: SnowMapLayerId) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Map">
      {LAYER_GROUPS.map((g, gi) => (
        <section key={g.title} aria-labelledby={`layers-${gi}`} className={gi ? 'mt-4' : 'mt-1'}>
          <h3 id={`layers-${gi}`} className="mb-1.5 px-1 text-[13px] font-semibold text-slate-500">
            {g.title}
          </h3>
          <ul className="divide-y divide-slate-900/[0.06] overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/[0.06]">
            {g.ids.map((id) => {
              const o = OVERLAYS[id];
              const on = overlays[o.id];
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    onClick={() => onOverlays({ ...overlays, [o.id]: !on })}
                    className="flex min-h-[60px] w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-slate-50"
                  >
                    <span className="h-9 w-9 shrink-0 overflow-hidden rounded-lg ring-1 ring-slate-900/10">{o.swatch}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-medium text-slate-900">{o.label}</span>
                      <span className="block text-[13px] leading-snug text-slate-500">{o.hint}</span>
                    </span>
                    <span
                      aria-hidden
                      className={cx(
                        'relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors duration-200',
                        on ? 'bg-sky-600' : 'bg-slate-200',
                      )}
                    >
                      <span
                        className={cx(
                          'absolute top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.18)] transition-transform duration-200 ease-sheet',
                          on ? 'translate-x-[22px]' : 'translate-x-[2px]',
                        )}
                      />
                    </span>
                  </button>
                  {o.id === 'snow' && on && onSnowLayer ? (
                    <SnowLayerChips value={snowLayer} onChange={onSnowLayer} className="-mt-1.5 pb-1 pl-[62px] pr-3.5" />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className="mt-3 px-1 text-[12px] leading-relaxed text-slate-500">
        Maps, lifts and huts © swisstopo. Danger levels © SLF/WSL (CC BY 4.0). Snow data © SLF (CC BY 4.0). Snow model ©{' '}
        <a href={METEOSWISS_URL} target="_blank" rel="noopener noreferrer" className="underline">
          MeteoSwiss
        </a>{' '}
        (CC BY 4.0). Wildlife areas © cantons / FOEN, firing areas © Swiss Armed Forces, stops © FOT, via geo.admin.ch. The
        snow map is an estimate and never changes a verdict. Your choices are remembered on this device.
      </p>
    </Modal>
  );
}
