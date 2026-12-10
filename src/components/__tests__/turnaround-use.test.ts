/**
 * "Use" on the one-tap suggestion sets the cut exactly as the editor does: onCut(turn) with the suggestion's own
 * turnaround sample, nothing else. (No DOM here: the card is called as a function with stand-in hooks and its
 * element tree is searched for the handlers.)
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('react', async (importOriginal) => {
  const React = await importOriginal<typeof import('react')>();
  return {
    ...React,
    useState: <T,>(v: T | (() => T)) => [typeof v === 'function' ? (v as () => T)() : v, () => {}],
    useRef: <T,>(v: T) => ({ current: v }),
    useEffect: () => {},
  };
});

import type { ReactElement, ReactNode } from 'react';
import { rateTrack } from '@/lib/risk';
import { suggestTurn } from '@/lib/trim';
import type { SlopeClass } from '@/lib/types';
import { REGION, mkBulletin } from '@/lib/__tests__/helpers';
import { climbTrack } from '@/lib/__tests__/suggest-fixtures';
import { VerdictCard } from '../TourDetailPanel';

type El = ReactElement<{ children?: ReactNode; onUse?: () => void; onClick?: () => void }>;

function* walk(node: ReactNode): Generator<El> {
  if (Array.isArray(node)) {
    for (const c of node) yield* walk(c);
    return;
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const el = node as El;
  yield el;
  yield* walk(el.props.children);
}

const B3 = mkBulletin({ level: 3 });
const detail = climbTrack({ steep: (i): SlopeClass => (i >= 60 ? 2 : 0) });
const full = rateTrack(detail, [REGION], B3);
const suggestion = suggestTurn(detail, [REGION], B3)!;

describe('Use', () => {
  it('calls onCut with the suggested turnaround, and leaves the editor closed', () => {
    const onCut = vi.fn();
    const onEditing = vi.fn();
    const tree = VerdictCard({
      risk: full.risk,
      detail,
      track: full,
      bands: [],
      detailLoading: false,
      bulletin: B3,
      bulletinStale: false,
      cut: null,
      section: false,
      editing: false,
      onEditing,
      onCut,
      suggestion,
      dayCovered: true,
    });
    const rows = [...walk(tree)].filter((e) => typeof e.props.onUse === 'function');
    expect(rows).toHaveLength(1);
    rows[0].props.onUse!();
    expect(onCut).toHaveBeenCalledTimes(1);
    expect(onCut).toHaveBeenCalledWith(suggestion.turn);
    expect(onEditing).not.toHaveBeenCalled();
  });
});
