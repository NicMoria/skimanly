/**
 * "Little snow at the start" under the verdict (B2): the card's copy for a tour and a section, the "Start higher"
 * rows (each with its own mark, grey when missing, in the order given, never by verdict), and the route switcher's
 * lowest point. Display only: slate, never a verdict colour of its own, never "safe" or "easier".
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HigherStart, SnowStart } from '@/lib/snow-start';
import type { RiskClass } from '@/lib/types';
import SnowStartCard, { higherAriaLabel, higherMeta, snowStartFooter } from '../SnowStartCard';
import { switcherLabel, switcherMeta } from '../TourDetailPanel';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// Bälmeten-like: 2 cm at 1077 m, snow from ~1200 m about 1 km in
const START: SnowStart = { startCm: 2, startEl: 1077, on: 40, onEl: 1210, onM: 1200, climbM: 133 };
const ALL_THIN: SnowStart = { startCm: 18, startEl: 1500, on: null, onEl: null, onM: null, climbM: null };

const HIGHER: HigherStart[] = [
  { id: 'st-11', name: 'Von der Bergstation', grade: 'ZS+', startEl: 2935, higherM: 1987 },
  { id: 'st-12', name: 'Vom Pass', grade: '', startEl: 2100, higherM: 1023 },
  { id: 'st-13', name: 'Von Alp X', grade: 'WS', startEl: 1800, higherM: 723 },
];

function card(over: Partial<Parameters<typeof SnowStartCard>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(SnowStartCard, {
      snowStart: START,
      section: false,
      higher: [],
      ratings: {},
      onSelectRoute: () => {},
      laterDay: null,
      ...over,
    }),
  );
}

describe('SnowStartCard', () => {
  it('a tour: title, lines and footer', () => {
    const t = text(card());
    expect(t).toContain('Hardly any snow at the start');
    expect(t).toContain('≈ 2 cm at 1077 m.');
    expect(t).toContain('Snow from about 1200 m, ≈ 1 km in. You may have to carry your skis until then.');
    expect(t).toContain(
      'From the snow map: SLF stations and MeteoSwiss model, ~1.5 km. The snow line can be a few hundred metres off. The verdict covers the whole route, walking part included.',
    );
    expect(t).not.toContain('Start higher');
  });

  it('a section: "at the low end", no line about the walking part', () => {
    const t = text(card({ section: true, snowStart: ALL_THIN }));
    expect(t).toContain('Little snow at the low end');
    expect(t).toContain('≈ 18 cm at 1500 m.');
    expect(t).toContain('Little snow all the way up.');
    expect(t).toContain('The snow line can be a few hundred metres off.');
    expect(t).not.toContain('walking part');
  });

  it('a descent ("Abfahrt …"): the low end, snow down to a height, carry your skis below it', () => {
    const t = text(card({ descent: true }));
    expect(t).toContain('Hardly any snow at the low end');
    expect(t).toContain('Snow down to about 1200 m, ≈ 1 km from the low end. Below that you may have to carry your skis.');
    expect(t).not.toContain('until then');
    expect(t).toContain('The verdict covers the whole route, walking part included.');
  });

  it('on a later day says it is the snow now, not a forecast', () => {
    expect(text(card({ laterDay: 'Fri 18 Dec' }))).toContain('Snow now, not a forecast for Fri 18 Dec.');
    expect(snowStartFooter(true, 'Fri 18 Dec')).toBe(
      'From the snow map: SLF stations and MeteoSwiss model, ~1.5 km. The snow line can be a few hundred metres off. Snow now, not a forecast for Fri 18 Dec.',
    );
    expect(snowStartFooter(false, null)).not.toContain('forecast');
  });

  it('Start higher: rows in the order given, each with its own mark, the caveat after them', () => {
    const ratings: Record<string, RiskClass> = { 'st-11': 'red', 'st-13': 'green' };
    const html = card({ higher: HIGHER, ratings });
    const t = text(html);
    expect(t).toContain('Start higher');
    expect(t).toContain('Each route has its own verdict. Check that lifts and roads are open.');
    // input order, never verdict order (a red row stays first and visible)
    const pos = HIGHER.map((h) => t.indexOf(h.name));
    expect(pos.every((p) => p >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    // one button per row, each a 44 px target
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(3);
    for (const b of buttons) expect(b).toMatch(/min-h-\[44px\]/);
    expect(buttons[0]).toContain('aria-label="Von der Bergstation, Not today, starts 2935 m, 1990 m higher"');
    expect(buttons[2]).toContain('aria-label="Von Alp X, Favourable, starts 1800 m, 720 m higher"');
    expect(t).toContain('ZS+ · starts 2935 m, 1990 m higher');
    expect(t).toContain('starts 2100 m, 1020 m higher');
  });

  it('a row without a rating shows the grey "unknown" mark, never green', () => {
    const html = card({ higher: [HIGHER[1]], ratings: {} });
    expect(html).toContain('role="img" aria-label="No verdict"');
    expect(html).toContain('background:#94a3b8');
    expect(html).not.toContain('Favourable');
    expect(html).toContain('aria-label="Vom Pass, No verdict, starts 2100 m, 1020 m higher"');
  });

  it('is slate only and never says safe or easier', () => {
    const html = card({ higher: HIGHER, ratings: { 'st-11': 'green', 'st-12': 'orange', 'st-13': 'red' } });
    const card0 = html.slice(0, html.indexOf('<ul'));
    expect(card0).toContain('bg-slate-900/[0.04]');
    expect(card0).not.toMatch(/sky-|green|emerald|amber|rose/);
    expect(text(html)).not.toMatch(/\b(safe|safer|safely|easier|easy)\b/i);
  });

  it('row helpers', () => {
    expect(higherMeta(HIGHER[0])).toBe('ZS+ · starts 2935 m, 1990 m higher');
    expect(higherMeta(HIGHER[1])).toBe('starts 2100 m, 1020 m higher');
    expect(higherAriaLabel(HIGHER[1], 'unknown')).toBe('Vom Pass, No verdict, starts 2100 m, 1020 m higher');
  });
});

describe('route switcher: lowest point', () => {
  const t = { n: 'Piz X', r: 'Von Y', d: 'ZS-', g: 1790, lo: 1490 };
  it('shows "lowest", not "from" or "start"', () => {
    expect(switcherMeta(t)).toBe('ZS- · 1790 m ↑ · lowest 1490 m');
    expect(switcherMeta({ ...t, d: '' })).toBe('1790 m ↑ · lowest 1490 m');
  });
  it('says the lowest point in the chip’s accessible name', () => {
    expect(switcherLabel(t, 'orange')).toBe('Von Y, Be careful, difficulty ZS-, 1790 m gain, lowest point 1490 m');
    expect(switcherLabel({ ...t, r: '', d: '' }, 'unknown')).toBe('Piz X, No verdict, 1790 m gain, lowest point 1490 m');
  });
});
