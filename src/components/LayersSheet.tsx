'use client';

import type { MapOverlays } from '@/lib/types';
import { SNOW_DEPTH_COLORS } from './map/colors';
import Modal from './Modal';
import { cx } from './ui';

const OVERLAYS: { id: keyof MapOverlays; label: string; hint: string; swatch: React.ReactNode }[] = [
  {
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
  {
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
  {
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
  {
    id: 'wildlife',
    label: 'Wildlife rest zones',
    hint: 'Protected areas, closed or restricted in winter',
    swatch: (
      <span
        className="block h-full w-full"
        style={{ background: 'repeating-linear-gradient(45deg, #fecaca 0 4px, #fff1f2 4px 8px)' }}
        aria-hidden
      />
    ),
  },
  {
    id: 'snow',
    label: 'Snow depth',
    hint: 'Measured at SLF stations, with new snow in 24 h',
    swatch: (
      <span className="flex h-full w-full" aria-hidden>
        {SNOW_DEPTH_COLORS.map((c) => (
          <span key={c} className="flex-1" style={{ background: c }} />
        ))}
      </span>
    ),
  },
];

export default function LayersSheet({
  open,
  onClose,
  overlays,
  onOverlays,
}: {
  open: boolean;
  onClose: () => void;
  overlays: MapOverlays;
  onOverlays: (o: MapOverlays) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Map">
      <ul className="mt-1 divide-y divide-slate-900/[0.06] overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/[0.06]">
        {OVERLAYS.map((o) => {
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
            </li>
          );
        })}
      </ul>
      <p className="mt-3 px-1 text-[12px] leading-relaxed text-slate-500">
        Maps © swisstopo. Danger levels © SLF/WSL (CC BY 4.0). Snow data © SLF (CC BY 4.0). Your choices are
        remembered on this device.
      </p>
    </Modal>
  );
}
