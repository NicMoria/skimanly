import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Modal portals into document.body (null on the server): render its content inline.
vi.mock('../Modal', () => ({
  default: ({ children, footer }: { children?: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));

import SnowFilterSheet, { type SnowDataStatus } from '../SnowFilterSheet';

const render = (status: SnowDataStatus, newSnowStale: boolean) =>
  renderToStaticMarkup(
    createElement(SnowFilterSheet, {
      open: true,
      onClose: () => undefined,
      value: { depth: 0, fresh: 20 },
      onChange: () => undefined,
      status,
      newSnowStale,
      onRetry: () => undefined,
    }),
  );

describe('SnowFilterSheet: why the new-snow filter is off (C15)', () => {
  it('says SLF’s new-snow data is out of date when it is, not that it didn’t load', () => {
    const html = render('noNewSnow', true);
    expect(html).toContain('SLF’s new-snow data is out of date, so the new-snow filter is off.');
    expect(html).not.toContain('didn’t load');
  });

  it('still says it didn’t load when it is missing', () => {
    const html = render('noNewSnow', false);
    expect(html).toContain('SLF’s new-snow data didn’t load, so the new-snow filter is off.');
    expect(html).not.toContain('out of date');
  });

  it('shows no new-snow note when the data is current', () => {
    const html = render('ok', false);
    expect(html).not.toContain('new-snow data');
  });
});
