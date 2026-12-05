import { toCsv } from '../dashboardService';

describe('toCsv', () => {
  it('adds a BOM, a header row and escapes commas, quotes and new lines', () => {
    const csv = toCsv([
      { message: 'hello, world', sentiment: 'positive' },
      { message: 'she said "hi"\nthen left', sentiment: 'neutral', compound: 0.1 },
    ]);
    const [header, ...rows] = csv.replace(/^﻿/, '').split('\n');
    expect(csv.startsWith('﻿')).toBe(true);
    expect(header).toBe('message,sentiment,compound');
    expect(rows[0]).toBe('"hello, world",positive,');
    expect(csv).toContain('"she said ""hi""\nthen left",neutral,0.1');
  });

  it('returns an empty string for no rows', () => {
    expect(toCsv([])).toBe('');
  });
});
