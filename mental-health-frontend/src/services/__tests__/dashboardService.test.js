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

describe('downloadReport', () => {
  it('sends the local timezone offset with the report request', async () => {
    const { dashboardService } = require('../dashboardService');
    const spy = jest.spyOn(dashboardService, 'download').mockResolvedValue({ success: true, filename: 'r.pdf' });
    await dashboardService.downloadReport('clinical', '7d');
    const [url, fallback] = spy.mock.calls[0];
    expect(url).toBe(`/dashboard/reports/clinical?time_range=7d&tz_offset=${new Date().getTimezoneOffset()}`);
    expect(fallback).toMatch(/^Health_Peek_Clinical_Summary_7-days_\d{4}-\d{2}-\d{2}\.pdf$/);
    spy.mockRestore();
  });
});
