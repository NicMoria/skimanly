'use client';

import { useRef, type KeyboardEvent } from 'react';
import { SNOW_MAP_LAYERS, type SnowMapLayerId } from '@/lib/types';
import { cx } from '../ui';
import { SNOW_LAYER_TEXT } from './snowmap-text';

/** The layer an arrow / Home / End key moves to from `current` (radio group: wraps around), or null for other keys. */
export function chipKeyTarget(current: SnowMapLayerId, key: string): SnowMapLayerId | null {
  const n = SNOW_MAP_LAYERS.length;
  const i = Math.max(0, SNOW_MAP_LAYERS.indexOf(current));
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return SNOW_MAP_LAYERS[(i + 1) % n];
    case 'ArrowLeft':
    case 'ArrowUp':
      return SNOW_MAP_LAYERS[(i - 1 + n) % n];
    case 'Home':
      return SNOW_MAP_LAYERS[0];
    case 'End':
      return SNOW_MAP_LAYERS[n - 1];
    default:
      return null;
  }
}

/**
 * The snow map's layer choice: Depth · Last 24 h · Last 72 h · Next 24 h · Next 48 h. Exactly one is shown, so it is a
 * radio group (role radiogroup / radio, aria-checked; the checked chip is the one tab stop and the arrow keys move
 * the choice). Each is a 44 px tap target around a smaller pill; wraps to two rows on a phone. Used in the Map sheet
 * and in the snow legend.
 */
export default function SnowLayerChips({
  value,
  onChange,
  className,
}: {
  value: SnowMapLayerId;
  onChange: (layer: SnowMapLayerId) => void;
  className?: string;
}) {
  const refs = useRef<Partial<Record<SnowMapLayerId, HTMLButtonElement | null>>>({});
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = chipKeyTarget(value, e.key);
    if (!next) return;
    e.preventDefault();
    if (next !== value) onChange(next);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Snow map layer" onKeyDown={onKeyDown} className={cx('flex flex-wrap gap-x-1', className)}>
      {SNOW_MAP_LAYERS.map((id) => {
        const on = id === value;
        return (
          <button
            key={id}
            ref={(el) => {
              refs.current[id] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => {
              if (!on) onChange(id);
            }}
            className="group inline-flex h-11 items-center"
          >
            <span
              className={cx(
                'whitespace-nowrap rounded-full px-2.5 py-1.5 text-[13px] font-medium leading-none transition-colors duration-150',
                on
                  ? 'bg-sky-600 text-white'
                  : 'bg-slate-900/[0.06] text-slate-700 group-hover:bg-slate-900/10',
              )}
            >
              {SNOW_LAYER_TEXT[id].chip}
            </span>
          </button>
        );
      })}
    </div>
  );
}
