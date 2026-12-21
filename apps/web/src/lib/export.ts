// Client-side data export (CSV / XLSX). Both the List view and the Report
// view build a rows-of-cells grid and hand it here; this module owns the file
// formats, the download, and the PLAT-007 Access Log notification.
import { api } from './api'

export type ExportCell = string | number
export type ExportFormat = 'csv' | 'xlsx'

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function toCsv(rows: ExportCell[][]): string {
  const quote = (v: ExportCell) => {
    const s = String(v)
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return rows.map((r) => r.map(quote).join(',')).join('\n')
}

// Raw cell value for a spreadsheet: empty for null, true/false for booleans,
// JSON for objects (sub-table rows, JSON columns), the plain value otherwise.
export function exportValue(v: unknown): ExportCell {
  if (v == null) return ''
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') return v
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

export function exportFileStem(table: string, suffix?: string) {
  const stem = table.toLowerCase().replace(/\s+/g, '-')
  return suffix ? `${stem}-${suffix}` : stem
}

// Write the grid as a file and record the export in the Access Log
// (fire-and-forget — a logging failure never blocks the download).
export async function exportGrid(
  table: string,
  rows: ExportCell[][],
  format: ExportFormat,
  fileStem: string,
) {
  if (format === 'csv') {
    // BOM so Excel opens UTF-8 (₹, Tamil text) correctly.
    download(new Blob(['\uFEFF', toCsv(rows)], { type: 'text/csv;charset=utf-8' }), `${fileStem}.csv`)
  } else {
    const XLSX = await import('xlsx')
    const ws = XLSX.utils.aoa_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, table.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31) || 'Sheet1')
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
    download(
      new Blob([buf], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      `${fileStem}.xlsx`,
    )
  }
  void api.post('/api/access_log', { doctype: table, method: format }).catch(() => {})
}
