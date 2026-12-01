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

/* SIL-1499 (ATT-03) — the workbook keeps the browser report's visual cues:
 * Sunday columns pale yellow, N red with white ink, P pale gray, L dark
 * orange ink, Q blue ink, K bold — the SAME colors the grid/report CSS paints
 * (tokens: --ts-sunday-bg #FBEFC7, --danger #A0444E, --surface-2 #EDF1EE,
 * --warning-text #6F3C10, --chip-open-text #175CD3). A code's own fill wins
 * over the Sunday tint (the grid cascade places symbol rules after the
 * Sunday rule); a code WITHOUT a fill (Đ/K/Q/L) keeps the Sunday tint below
 * it, so Q×Sunday stays yellow bg + blue ink exactly like the screen
 * (SIL-802 FAIL 5078 pin) and K×Sunday keeps bold. */
const SUNDAY_BG = 'FBEFC7';
/** Nghỉ hẳn (quit) — the dark-red day chain that overrides every other cue. */
const QUIT_BG = '6B2429';
export interface MonthlyReportCellStyle {
  fill?: string;
  fontColor?: string;
  bold?: boolean;
}
const SYMBOL_STYLES: Record<string, MonthlyReportCellStyle> = {
  N: { fill: 'A0444E', fontColor: 'FFFFFF' },
  P: { fill: 'EDF1EE' },
  L: { fontColor: '6F3C10' },
  Q: { fontColor: '175CD3' },
  // K = chữ đậm trên nền trắng — bold is its ONLY cue (spec REV 2).
  K: { bold: true },
};

/** Day column index (1-based day of month) → true when that calendar day is a Sunday. */
function isSundayDayNumber(month: number, year: number, dayNumber: number): boolean {
  return new Date(Date.UTC(year, month - 1, dayNumber)).getUTCDay() === 0;
}

/** Build the workbook content: headers + the two stat rows + one row per
 *  driver. Exported for tests so the exact grid↔sheet contract stays pinned. */
export function buildMonthlyReportWorkbook(input: MonthlyReportExportInput): {
  filename: string;
  headers: string[];
  body: Array<Array<string | number>>;
  cellStyles: Array<Array<MonthlyReportCellStyle | null>>;
} {
  const { month, year, dayNumbers, perDay, rows } = input;
  const headers = [
    'STT', 'Loại xe', 'Biển kiểm soát', 'Hình thức lương', 'Lái xe',
    ...dayNumbers.map(String),
    ...MONTHLY_REPORT_SUMMARY_HEADERS,
  ];
  // Sunday columns paint pale yellow across ALL rows (stats + drivers); a
  // symbol-specific fill (N/P) overrides it on driver rows.
  const sundayColByDay = new Map(dayNumbers.map((dayNumber) => [dayNumber, isSundayDayNumber(month, year, dayNumber)]));
  const dayColOffset = 5; // STT · Loại xe · BKS · Hình thức lương · Lái xe
  const summaryCount = MONTHLY_REPORT_SUMMARY_HEADERS.length;
  const statRowStyle = (dayNumber: number) => (sundayColByDay.get(dayNumber) ? { fill: SUNDAY_BG } : null);
  const statStyles: Array<Array<{ fill?: string; fontColor?: string } | null>> = [0, 1].map(() => [
    ...Array.from({ length: dayColOffset }, () => null),
    ...dayNumbers.map(statRowStyle),
    ...Array.from({ length: summaryCount }, () => null),
  ]);
  const driverStyles = rows.map((row) => [
    ...Array.from({ length: dayColOffset }, () => null),
    ...dayNumbers.map((dayNumber): MonthlyReportCellStyle | null => {
      // Nghỉ hẳn: the dark-red chain overrides every day cell, Sunday tint
      // and leftover symbols included (screen: ts-report__cell--quit).
      if (row.quit) return { fill: QUIT_BG, fontColor: 'FFFFFF' };
      const symbol = row.byDay.get(dayNumber)?.symbol;
      const codeStyle = symbol ? SYMBOL_STYLES[symbol] : undefined;
      const sunday = sundayColByDay.get(dayNumber) === true;
      const fill = codeStyle?.fill ?? (sunday ? SUNDAY_BG : undefined);
      if (!fill && !codeStyle?.fontColor && !codeStyle?.bold) return null;
      return {
        ...(fill ? { fill } : {}),
        ...(codeStyle?.fontColor ? { fontColor: codeStyle.fontColor } : {}),
        ...(codeStyle?.bold ? { bold: true } : {}),
      };
    }),
    ...Array.from({ length: summaryCount }, () => null),
  ]);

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
    cellStyles: [...statStyles, ...driverStyles],
  };
}

/** Trigger the browser download for the currently selected month/year. */
export async function exportTimesheetMonthlyReport(input: MonthlyReportExportInput): Promise<void> {
  const { filename, headers, body, cellStyles } = buildMonthlyReportWorkbook(input);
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
    cellStyles,
    hideTotals: true,
  });
}
