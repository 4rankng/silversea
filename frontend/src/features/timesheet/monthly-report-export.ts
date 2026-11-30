// XLSX export for "Tổng hợp xếp lệnh tháng" (/timesheet/bao-cao, FB-104).
// The workbook mirrors the on-screen table 1:1: the two fleet stat rows
// ("Tổng lệnh kẹp/ngày" + "% Tỷ lệ kẹp ghép trong ngày", SIL-781) ride above
// the driver rows, every day column carries the cell symbol (Đ/K/Q/L/N/P) and
// the 10 end-of-month summary columns reuse the SAME computed values the grid
// renders — the sheet can never disagree with the screen because both are
// built from the page's `rows`/`perDay` memo.
//
// House export pipeline: lib/csv `downloadCSV` (exceljs under the hood), the
// same mechanism as the fleet productivity / master-plan exports — no new
// dependency.

import type { TimesheetDayCell, TimesheetDriverRow, TimesheetMonth } from '../../api/timesheetClient';
import { downloadCSV } from '../../lib/csv';
import { SALARY_MODE_LABELS } from './salary-modes';

/** The 10 end-of-month summary headers, in grid order (SIL-774/775 mẫu 10 cột). */
export const MONTHLY_REPORT_SUMMARY_HEADERS = [
  'Tổng lệnh đơn',
  'Tổng lệnh kẹp',
  'Số chuyến quay đầu',
  'Tổng số chuyến',
  'Ngày công thực tế',
  'Số ngày nghỉ được hưởng lương',
  'Số ngày nghỉ phép',
  'Ngày làm CN',
  'Tổng ngày công',
  'Tỷ lệ kẹp ghép / ngày (%)',
] as const;

/** One driver row as the page's `rows` memo builds it (TimesheetMonthlyReportPage). */
export interface MonthlyReportExportRow {
  monthRow: TimesheetMonth;
  driver: TimesheetDriverRow | null;
  byDay: Map<number, TimesheetDayCell>;
  donCells: number;
  kepCells: number;
  quayDau: number;
  totalTrips: number;
  actualDays: number;
  paidLeaveDays: number;
  leaveDays: number;
  sundayDays: number;
  kepPct: number | null;
  quit: boolean;
}

export interface MonthlyReportExportInput {
  month: number;
  year: number;
  dayNumbers: number[];
  /** Per-day fleet stats — the same computation as the on-screen stat rows. */
  perDay: Array<{ dayNumber: number; kep: number; pct: number | null }>;
  rows: MonthlyReportExportRow[];
}

/** Build the workbook content: headers + the two stat rows + one row per
 *  driver. Exported for tests so the exact grid↔sheet contract stays pinned. */
export function buildMonthlyReportWorkbook(input: MonthlyReportExportInput): {
  filename: string;
  headers: string[];
  body: Array<Array<string | number>>;
} {
  const { month, year, dayNumbers, perDay, rows } = input;
  const headers = [
    'STT', 'Loại xe', 'Biển kiểm soát', 'Hình thức lương', 'Lái xe',
    ...dayNumbers.map(String),
    ...MONTHLY_REPORT_SUMMARY_HEADERS,
  ];

  // SIL-781 — the two fleet stat rows sit ABOVE the driver rows, label in the
  // first column, values under their day columns, the 10 summary columns blank.
  const statRows: Array<Array<string | number>> = [
    [
      'Tổng lệnh kẹp/ngày', '', '', '', '',
      ...dayNumbers.map(dayNumber => {
        const kep = perDay.find(day => day.dayNumber === dayNumber)?.kep ?? 0;
        return kep === 0 ? '' : kep;
      }),
      ...Array.from({ length: MONTHLY_REPORT_SUMMARY_HEADERS.length }, () => ''),
    ],
    [
      '% Tỷ lệ kẹp ghép trong ngày', '', '', '', '',
      ...dayNumbers.map(dayNumber => {
        const pct = perDay.find(day => day.dayNumber === dayNumber)?.pct ?? null;
        // Format the % the way the grid prints it — "100%", "25%".
        return pct === null ? '' : `${pct}%`;
      }),
      ...Array.from({ length: MONTHLY_REPORT_SUMMARY_HEADERS.length }, () => ''),
    ],
  ];

  const driverRows: Array<Array<string | number>> = rows.map((row, index) => [
    index + 1,
    row.driver?.vehicleClass ?? '—',
    row.driver?.plateNumber ?? '—',
    SALARY_MODE_LABELS[row.monthRow.salaryMode],
    // The quit note rides the name exactly like the on-screen <small>.
    row.quit ? `${row.monthRow.driverName} · Đã nghỉ việc` : row.monthRow.driverName,
    ...dayNumbers.map(dayNumber => row.byDay.get(dayNumber)?.symbol ?? ''),
    row.donCells,
    row.kepCells,
    row.quayDau,
    row.totalTrips,
    row.actualDays,
    row.paidLeaveDays,
    row.leaveDays,
    row.sundayDays,
    // Tổng ngày công reads the month's own salary basis, like the grid does.
    row.monthRow.salary.workdays,
    row.kepPct === null ? '—' : `${row.kepPct}%`,
  ]);

  return {
    filename: `tong-hop-xep-lenh-thang-${month}-${year}.xlsx`,
    headers,
    body: [...statRows, ...driverRows],
  };
}

/** Trigger the browser download for the currently selected month/year. */
export async function exportTimesheetMonthlyReport(input: MonthlyReportExportInput): Promise<void> {
  const { filename, headers, body } = buildMonthlyReportWorkbook(input);
  await downloadCSV(filename, headers, body, {
    title: `TỔNG HỢP XẾP LỆNH THÁNG ${String(input.month).padStart(2, '0')}/${input.year}`,
    // 5 lead text columns + day-symbol columns (text) + 9 numeric summary
    // columns + the trailing % column (holds '—'/'20%').
    columnTypes: [
      'text', 'text', 'text', 'text', 'text',
      ...input.dayNumbers.map(() => 'text' as const),
      ...Array.from({ length: MONTHLY_REPORT_SUMMARY_HEADERS.length - 1 }, () => 'number' as const),
      'text',
    ],
    hideTotals: true,
  });
}
