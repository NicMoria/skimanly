/**
 * "Turn around before the top" in the verdict card: a clear button, and a one-tap "before the red part" suggestion
 * that is only offered next to the full tour's own verdict, never for a section, never with an out-of-date
 * bulletin, and never instead of the full tour's verdict once used.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { rateTrack } from '@/lib/risk';
import { rateCut, suggestTurn, type TurnSuggestion } from '@/lib/trim';
import type { SlopeClass, TourDetail, TourRisk } from '@/lib/types';
import { REGION, mkBulletin } from '@/lib/__tests__/helpers';
import { climbTrack } from '@/lib/__tests__/suggest-fixtures';
import {
  SUGGESTION_CAVEAT,
  VerdictCard,
  dayNoteText,
  noBulletinDayLabel,
  offeredSuggestion,
  type DetailCut,
} from '../TourDetailPanel';
import RouteEditor, { quickPick } from '../RouteEditor';

const B3 = mkBulletin({ level: 3 });
const REGIONS = [REGION];
// 35°+ N-facing above sample 60 (2700 m): red at level 3; gentle below
const detail = climbTrack({ steep: (i): SlopeClass => (i >= 60 ? 2 : 0) });
const full = rateTrack(detail, REGIONS, B3);
const suggestion = suggestTurn(detail, REGIONS, B3)!;

function card(over: Partial<Parameters<typeof VerdictCard>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(VerdictCard, {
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
      onEditing: () => {},
      onCut: () => {},
      suggestion,
      dayCovered: true,
      ...over,
    }),
  );
}

const ROW = 'before the red part';
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('verdict card: turn around before the top', () => {
  it('fixture: a Not today tour with a Favourable turnaround before the red part', () => {
    expect(full.risk.cls).toBe('red');
    expect(suggestion).not.toBeNull();
    expect(suggestion.rating.risk.cls).toBe('green');
  });

  it('shows a clear full-width button, and the suggestion with its own verdict and a Use button', () => {
    const html = card();
    const t = text(html);
    expect(t).toContain('Turn around before the top');
    expect(t).toContain(`Turn around at ${suggestion.rating.top} m, before the red part`);
    expect(t).toContain('Favourable');
    expect(html).toMatch(/<button[^>]*aria-label="Use: turn around at \d+ m"[^>]*>Use<\/button>/);
    // the headline stays the full tour's verdict
    expect(t.indexOf('Not today')).toBeGreaterThanOrEqual(0);
    expect(t.indexOf('Not today')).toBeLessThan(t.indexOf('Turn around at'));
    // 44 px tap targets: Use is h-11, the main button h-12 and full width
    expect(html).toMatch(/class="[^"]*\bh-11\b[^"]*"[^>]*>Use</);
    expect(html).toMatch(/class="[^"]*\bh-12\b[^"]*\bw-full\b[^"]*"[^>]*>.*Turn around before the top/);
  });

  it('says slopes above can still release onto you before you tap Use, not only after', () => {
    const t = text(card());
    expect(SUGGESTION_CAVEAT).toBe('Slopes above can still release onto you.');
    const row = t.slice(t.indexOf('Turn around at'), t.indexOf('Turn around before the top'));
    expect(row).toContain('Favourable');
    expect(row).toContain(SUGGESTION_CAVEAT);
    // in the row, before the Use button
    expect(row.indexOf(SUGGESTION_CAVEAT)).toBeLessThan(row.indexOf('Use'));
  });

  it('reads the row’s verdict once: its mark is decoration', () => {
    const html = card();
    // the headline mark says Not today; the row's mark sits in an aria-hidden wrapper, so only its text is read
    const marks = html.match(/(<span[^>]*>)?<span[^>]*role="img"[^>]*aria-label="Favourable"/g) ?? [];
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatch(/^<span[^>]*aria-hidden="true"/);
    expect(text(html).match(/Favourable/g)).toHaveLength(1);
  });

  it('never says safe or safer', () => {
    for (const html of [card(), card({ editing: true })]) expect(text(html)).not.toMatch(/\bsafe(r|ly|ty)?\b/i);
  });

  it('with your own turnaround: no suggestion, "Edit your route", and the full tour stays visible with the note', () => {
    const rating = rateCut(detail, { b: detail.d[suggestion.turn] }, REGIONS, B3)!;
    const cut: DetailCut = { range: rating.range, rating, pending: false };
    const t = text(card({ cut }));
    expect(t).not.toContain(ROW);
    expect(t).toContain('Edit your route');
    expect(t).not.toContain('Turn around before the top');
    expect(t).toContain('Full tour to the top: Not today');
    expect(t).toContain('Slopes above where you turn can still release onto your route');
  });

  it('nothing while your route is still being rated', () => {
    const cut: DetailCut = { range: [0, suggestion.turn], rating: null, pending: true };
    const t = text(card({ cut }));
    expect(t).toContain('Rating your route');
    expect(t).not.toContain(ROW);
  });

  it('no suggestion for a section, with an out-of-date bulletin, without a bulletin or a track', () => {
    expect(text(card({ section: true }))).not.toContain(ROW);
    expect(text(card({ bulletinStale: true }))).not.toContain(ROW);
    expect(text(card({ dayCovered: undefined }))).not.toContain(ROW);
    expect(text(card({ bulletin: null }))).not.toContain(ROW);
    const loading = text(card({ detail: null, track: null, detailLoading: true }));
    expect(loading).not.toContain(ROW);
    expect(loading).not.toContain('Turn around before the top');
    expect(text(card({ suggestion: null }))).not.toContain(ROW);
    // the button is there without a suggestion too
    expect(text(card({ suggestion: null }))).toContain('Turn around before the top');
  });

  it('none for a later day the bulletin doesn’t cover (planning tomorrow before the next one is out)', () => {
    // SkitourApp: dayNote set → dayCovered false, while bulletinStale stays false
    expect(text(card({ dayCovered: false, bulletinStale: false }))).not.toContain(ROW);
    expect(text(card({ dayCovered: false, editing: true }))).not.toContain('Before the red part');
    // the button to pick your own turnaround stays
    expect(text(card({ dayCovered: false }))).toContain('Turn around before the top');
  });

  it('only next to a full verdict of Not today or Be careful', () => {
    const as = (cls: TourRisk['cls']): TourRisk => ({ ...full.risk, cls });
    expect(text(card({ risk: as('orange') }))).toContain(ROW);
    expect(text(card({ risk: as('green') }))).not.toContain(ROW);
    expect(text(card({ risk: as('unknown') }))).not.toContain(ROW);
    expect(text(card({ risk: null }))).not.toContain(ROW);
  });

  it('while editing: the row is gone, the editor offers a "Before the red part" quick pick', () => {
    const t = text(card({ editing: true }));
    expect(t).not.toContain('Turn around at');
    expect(t).toContain('Before the red part');
    expect(t).toContain('Full tour');
    expect(t).toContain('Done');
    expect(text(card({ editing: true, section: true }))).not.toContain('Before the red part');
    expect(text(card({ editing: true, suggestion: null }))).not.toContain('Before the red part');
  });
});

describe('a day the SLF bulletin doesn’t cover yet (B3)', () => {
  it('no verdict, no turnaround: "No verdict yet" / "No SLF bulletin for Fri 18 Dec yet."', () => {
    const html = card({ noBulletinDay: 'Fri 18 Dec', dayCovered: false });
    const t = text(html);
    expect(t).toContain('No verdict yet');
    expect(t).toContain('No SLF bulletin for Fri 18 Dec yet.');
    // when it will show, here (the open tour leaves the list's day note out: said once, not twice)
    expect(t).toContain('No SLF bulletin for Fri 18 Dec yet. Verdicts show once it’s out, usually at 17:00 the day before.');
    expect(t.split('No SLF bulletin').length).toBe(2);
    expect(t).not.toContain('Turn around before the top');
    expect(t).not.toContain(ROW);
  });

  it('never carries today’s verdict over, whatever the card is given', () => {
    // a red full rating and a suggestion handed in by mistake: still grey, no level, no reasons, no colours
    const html = card({ noBulletinDay: 'tomorrow', dayCovered: true });
    const t = text(html);
    expect(t).toContain('No SLF bulletin for tomorrow yet.');
    for (const word of ['Not today', 'Be careful', 'Favourable', 'danger', ROW]) expect(t).not.toContain(word);
    expect(html).not.toContain('Considerable');
    expect(html).toContain('background:#94a3b81f');
    expect(html).not.toMatch(/#e11d48|#f59e0b|#16a34a/);
  });

  it('with your own turnaround: no rating, no editor', () => {
    const rating = rateCut(detail, { b: detail.d[suggestion.turn] }, REGIONS, B3)!;
    const cut: DetailCut = { range: rating.range, rating, pending: false };
    const t = text(card({ cut, noBulletinDay: 'Fri 18 Dec' }));
    expect(t).toContain('No verdict yet');
    expect(t).toContain('Full tour to the top: No verdict');
    expect(t).not.toContain('Edit your route');
    expect(t).not.toContain('Favourable');
    const editing = text(card({ cut, noBulletinDay: 'Fri 18 Dec', editing: true }));
    expect(editing).not.toContain('Drag the handle');
    expect(editing).not.toContain('Done');
    expect(editing).not.toContain('Before the red part');
  });

  it('a covered day is unchanged (e.g. Tomorrow after the 17:00 bulletin)', () => {
    const t = text(card({ noBulletinDay: null }));
    expect(t).toContain('Not today');
    expect(t).toContain('Turn around before the top');
    expect(t).toContain(ROW);
  });

  it('the note names the day', () => {
    const d = (offset: number, long: string) => ({ offset, long });
    expect(dayNoteText(d(0, 'Sat 12 Dec'))).toBe(
      'No SLF bulletin for today yet. Verdicts show once it’s out, usually at 17:00 the day before.',
    );
    expect(dayNoteText(d(1, 'Sun 13 Dec'))).toBe(
      'No SLF bulletin for tomorrow yet. Verdicts show once it’s out, usually at 17:00 the day before.',
    );
    expect(dayNoteText(d(6, 'Fri 18 Dec'))).toBe(
      'No SLF bulletin for Fri 18 Dec yet. Verdicts show once it’s out, usually at 17:00 the day before.',
    );
    expect(noBulletinDayLabel(d(6, 'Fri 18 Dec'))).toBe('Fri 18 Dec');
  });
});

describe('offeredSuggestion', () => {
  const base = {
    suggestion,
    detail,
    fullRisk: full.risk,
    bulletin: B3,
    bulletinStale: false,
    dayCovered: true,
    section: false,
  };

  it('passes a fitting suggestion through', () => {
    expect(offeredSuggestion(base)).toBe(suggestion);
  });

  it('never for a day the bulletin doesn’t cover, or with an out-of-date bulletin', () => {
    expect(offeredSuggestion({ ...base, dayCovered: false })).toBeNull();
    expect(offeredSuggestion({ ...base, bulletinStale: true })).toBeNull();
  });

  it('never a red or no-verdict route, and never one made for another track', () => {
    const withCls = (cls: TourRisk['cls']): TurnSuggestion => ({
      ...suggestion,
      rating: { ...suggestion.rating, risk: { ...suggestion.rating.risk, cls } },
    });
    expect(offeredSuggestion({ ...base, suggestion: withCls('red') })).toBeNull();
    expect(offeredSuggestion({ ...base, suggestion: withCls('unknown') })).toBeNull();
    expect(offeredSuggestion({ ...base, suggestion: withCls('orange') })).not.toBeNull();
    const other: TourDetail = climbTrack({ n: 40, steep: () => 0 });
    expect(offeredSuggestion({ ...base, detail: other })).toBeNull();
    expect(offeredSuggestion({ ...base, suggestion: { ...suggestion, turn: detail.d.length - 1 } })).toBeNull();
  });
});

describe('route editor quick pick', () => {
  const editor = (turn: number | null, suggested: number | null) =>
    text(renderToStaticMarkup(createElement(RouteEditor, { detail, turn, suggested, onTurn: () => {}, onDone: () => {} })));

  it('shows "Before the red part" only with a suggestion, off once you are there', () => {
    expect(editor(null, suggestion.turn)).toContain('Before the red part');
    expect(editor(null, null)).not.toContain('Before the red part');
    const html = renderToStaticMarkup(
      createElement(RouteEditor, { detail, turn: suggestion.turn, suggested: suggestion.turn, onTurn: () => {}, onDone: () => {} }),
    );
    expect(html).toMatch(/<button[^>]*aria-disabled="true"[^>]*>Before the red part<\/button>/);
  });

  it('keeps keyboard focus: the quick picks are never `disabled` (a focused disabled button drops focus to body)', () => {
    for (const [turn, suggested] of [
      [suggestion.turn, suggestion.turn],
      [null, suggestion.turn],
    ] as const) {
      const html = renderToStaticMarkup(
        createElement(RouteEditor, { detail, turn, suggested, onTurn: () => {}, onDone: () => {} }),
      );
      const buttons = html.match(/<button\b[^>]*>/g) ?? [];
      expect(buttons.length).toBe(3);
      for (const b of buttons) expect(b).not.toMatch(/\sdisabled=/);
      // "Full tour" is off at the top, "Before the red part" once you are there: both still focusable
      expect(html).toMatch(/aria-disabled="true"/);
    }
    const pick = vi.fn();
    quickPick(true, pick).onClick();
    expect(pick).not.toHaveBeenCalled();
    expect(quickPick(true, pick)['aria-disabled']).toBe(true);
    quickPick(false, pick).onClick();
    expect(pick).toHaveBeenCalledTimes(1);
    expect(quickPick(false, pick)['aria-disabled']).toBeUndefined();
  });
});
