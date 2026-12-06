import { ApiService, ApiError, UPLOAD_TIMEOUT_MS, getTzOffset, saveBlob } from './base';

const RANGE_LABELS = { '7d': '7-days', '30d': '30-days', '90d': '90-days', all: 'all-time' };

const today = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const toCsv = (rows) => {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  const headers = [];
  rows.forEach((row) => Object.keys(row || {}).forEach((k) => { if (!headers.includes(k)) headers.push(k); }));
  const lines = rows.map((row) => headers.map((h) => csvCell(row?.[h])).join(','));
  // BOM so Excel opens UTF-8 (emoji, Hindi) correctly
  return `﻿${headers.join(',')}\n${lines.join('\n')}`;
};

const REPORTS = {
  personal: { path: '/dashboard/reports/personal', name: 'Personal_Report' },
  clinical: { path: '/dashboard/reports/clinical', name: 'Clinical_Summary' },
  charts: { path: '/dashboard/reports/charts', name: 'Data_Charts' },
};

export class DashboardService extends ApiService {
  async getDashboardStats(timeRange = '30d') {
    return this.get('/dashboard/stats', { time_range: timeRange, tz_offset: getTzOffset() });
  }

  async getMoodTrends(timeRange = '30d') {
    return this.get('/dashboard/mood-trends', { time_range: timeRange, tz_offset: getTzOffset() });
  }

  async getSuggestions() {
    return this.request('/dashboard/suggestions');
  }

  async exportData(timeRange = '30d', format = 'json') {
    return this.get('/dashboard/export', { time_range: timeRange, format }, { timeout: UPLOAD_TIMEOUT_MS });
  }

  /** Export analysis data and save it as a .json or .csv file. */
  async downloadExport(timeRange = '30d', format = 'json') {
    const data = await this.exportData(timeRange, format);
    const rows = format === 'csv' ? data?.data : data?.analyses;
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new ApiError('There is no analysis data in this time period to export.');
    }

    const filename = `health-peek-export-${RANGE_LABELS[timeRange] || timeRange}-${today()}.${format}`;
    const blob = format === 'csv'
      ? new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' })
      : new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    saveBlob(blob, filename);
    return { success: true, filename, count: rows.length };
  }

  /** Download one of the PDF reports: 'personal' | 'clinical' | 'charts'. */
  async downloadReport(type, timeRange = '30d') {
    const report = REPORTS[type];
    if (!report) throw new ApiError('Unknown report type.');
    // tz_offset lets the server group days by the user's local calendar (same as /stats)
    const params = new URLSearchParams({ time_range: timeRange, tz_offset: String(getTzOffset()) });
    const fallback = `Health_Peek_${report.name}_${RANGE_LABELS[timeRange] || timeRange}_${today()}.pdf`;
    return this.download(`${report.path}?${params}`, fallback, { timeout: UPLOAD_TIMEOUT_MS });
  }

  // Kept for callers that use the old names
  async downloadPersonalReport(timeRange = '30d') {
    return this.downloadReport('personal', timeRange);
  }

  async downloadClinicalSummary(timeRange = '30d') {
    return this.downloadReport('clinical', timeRange);
  }

  async downloadDataCharts(timeRange = '30d') {
    return this.downloadReport('charts', timeRange);
  }
}

export const dashboardService = new DashboardService();
