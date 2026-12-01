// The Xuất Excel contract for "Tổng hợp xếp lệnh tháng" (/timesheet/bao-cao):
// the workbook must match the on-screen table EXACTLY — the two fleet stat
// rows above the driver rows, one symbol per day column, the 10 end-of-month
// summary columns with the same values the grid renders (SIL-841: Q = 2
// chuyến, Tổng số chuyến = Đ + K + 2·Q, tỷ lệ kẹp ghép = kẹp / tổng).
import { describe, expect, it } from 'vitest';
import type { TimesheetDayCell, TimesheetDriverRow, TimesheetMonth } from '../../api/timesheetClient';
import { buildMonthlyReportWorkbook, MONTHLY_REPORT_SUMMARY_HEADERS } from './monthly-report-export';

const day = (dayNumber: number, symbol: TimesheetDayCell['symbol']): TimesheetDayCell => ({
  id: dayNumber,
  workDate: `2026-09-${String(dayNumber).padStart(2, '0')}`,
  symbol,
  trips: symbol === 'Q' ? 2 : symbol ? 1 : 0,
  isSunday: false,
  tripAdjustment: 0,
  note: null, source: 'MANUAL', enteredBy: null, enteredAt: null, adjustedBy: null, adjustedAt: null,
});

const byDay = (days: Array<[number, TimesheetDayCell['symbol']]>): Map<number, TimesheetDayCell> =>
  new Map(days.map(([dayNumber, symbol]) => [dayNumber, day(dayNumber, symbol)]));

const driver = (id: number, name: string, plate: string | null, status: string): TimesheetDriverRow => ({
  id, name, status, plateNumber: plate, vehicleClass: 'Đầu kéo',
  monthId: id, salaryMode: 'PER_TRIP', monthStatus: 'OPEN', defaultSalaryMode: 'PER_TRIP',
});

const month = (id: number, name: string): TimesheetMonth => ({
  id, driverId: id, driverName: name, year: 2026, month: 9,
  salaryMode: 'PER_TRIP', dailyBase: 200000, flatAmount: null,
  status: 'OPEN', reconciledBy: null, reconciledAt: null, reconcileNote: null, warnings: [],
  days: [], salary: {
    mode: 'PER_TRIP', symbolCounts: { K: 0, Q: 0, 'Đ': 0, L: 0, N: 0, P: 0 },
    symbolDays: { K: 0, Q: 0, 'Đ': 0, L: 0, N: 0, P: 0 },
    trips: 0, workdays: 4, standardDays: 0, paidSalaryDays: 0,
    bonusTrips: 0, perTripPay: 0, extraTripBonus: 0, dailyBasePay: 0, salaryTotal: 0,
  },
});

describe('buildMonthlyReportWorkbook — the sheet mirrors the on-screen table', () => {
  const input = {
    month: 9,
    year: 2026,
    dayNumbers: [1, 2, 3, 30],
    perDay: [
      { dayNumber: 1, kep: 1, pct: 25 },
      { dayNumber: 2, kep: 0, pct: null },
      { dayNumber: 3, kep: 2, pct: 100 },
      { dayNumber: 30, kep: 0, pct: null },
    ],
    rows: [
      {
        monthRow: month(3, 'Tài xế C'),
        driver: driver(3, 'Tài xế C', '31L-11111', 'ACTIVE'),
        byDay: byDay([[1, 'Đ'], [2, 'Đ'], [3, 'K'], [30, 'Q']]),
        donCells: 2, kepCells: 1, quayDau: 2, totalTrips: 5, actualDays: 4,
        paidLeaveDays: 0, leaveDays: 0, sundayDays: 0, kepPct: 20, quit: false,
      },
      {
        monthRow: month(4, 'Tài xế D'),
        driver: driver(4, 'Tài xế D', null, 'INACTIVE'),
        byDay: byDay([[1, 'Đ']]),
        donCells: 1, kepCells: 0, quayDau: 0, totalTrips: 1, actualDays: 1,
        paidLeaveDays: 0, leaveDays: 0, sundayDays: 0, kepPct: null, quit: true,
      },
    ],
  };

  it('names the workbook after the selected month', () => {
    const { filename } = buildMonthlyReportWorkbook(input);
    expect(filename).toBe('tong-hop-xep-lenh-thang-9-2026.xlsx');
  });

  it('carries the lead columns, every day number and the 10 summary headers', () => {
    const { headers } = buildMonthlyReportWorkbook(input);
    expect(headers.slice(0, 5)).toEqual(['STT', 'Loại xe', 'Biển kiểm soát', 'Hình thức lương', 'Lái xe']);
    expect(headers.slice(5, 9)).toEqual(['1', '2', '3', '30']);
    expect(headers.slice(9)).toEqual([...MONTHLY_REPORT_SUMMARY_HEADERS]);
    expect(MONTHLY_REPORT_SUMMARY_HEADERS).toHaveLength(10);
  });

  it('puts the two fleet stat rows first with per-day values the grid prints', () => {
    const { body } = buildMonthlyReportWorkbook(input);
    const [kepRow, pctRow] = body;
    expect(kepRow[0]).toBe('Tổng lệnh kẹp/ngày');
    // day 1 → 1 kẹp; day 2 → 0 in đậm khoảng trắng như lưới; day 3 → 2.
    expect(kepRow.slice(5, 9)).toEqual([1, '', 2, '']);
    expect(pctRow[0]).toBe('% Tỷ lệ kẹp ghép trong ngày');
    // day 1 → 25%; day 3 → "100%" — full text, never clipped in the sheet.
    expect(pctRow.slice(5, 9)).toEqual(['25%', '', '100%', '']);
    expect(kepRow.slice(9)).toEqual(['', '', '', '', '', '', '', '', '', '']);
  });

  it('driver rows carry the symbol grid and the exact on-screen summary numbers', () => {
    const { body } = buildMonthlyReportWorkbook(input);
    const [, , driverC, driverD] = body;
    // SIL-841 — 2 Đ + 1 K + 1 Q → quay đầu 2, tổng 5, kẹp 1/5 = 20%.
    expect(driverC.slice(0, 6)).toEqual([1, 'Đầu kéo', '31L-11111', 'Lương theo chuyến (không trốn vé)', 'Tài xế C', 'Đ']);
    expect(driverC.slice(6, 9)).toEqual(['Đ', 'K', 'Q']);
    expect(driverC.slice(9)).toEqual([
      2, 1, 2, 5, 4, 0, 0, 0, 4, '20%',
    ]);
    // Lái xe INACTIVE — quit note rides the name like the on-screen <small>;
    // missing plate falls back to '—'; empty day cells stay blank.
    expect(driverD).toEqual([
      2, 'Đầu kéo', '—', 'Lương theo chuyến (không trốn vé)', 'Tài xế D · Đã nghỉ việc',
      'Đ', '', '', '',
      1, 0, 0, 1, 1, 0, 0, 0, 4, '—',
    ]);
  });
});

describe('SIL-1499 (ATT-03) — cellStyles keep the UI color cues in the workbook', () => {
  // 6/9/2026 is a Saturday? No — 1/9/2026 is a Tuesday, so 6/9 is Sunday.
  const input = {
    month: 9,
    year: 2026,
    dayNumbers: [6, 7, 8, 9],
    perDay: [
      { dayNumber: 6, kep: 0, pct: null },
      { dayNumber: 7, kep: 0, pct: null },
      { dayNumber: 8, kep: 0, pct: null },
      { dayNumber: 9, kep: 0, pct: null },
    ],
    rows: [
      {
        monthRow: month(9, 'Tài xế P'),
        driver: driver(9, 'Tài xế P', '31L-22222', 'ACTIVE'),
        byDay: byDay([[6, 'Đ'], [7, 'N'], [8, 'P'], [9, 'L']]),
        donCells: 1, kepCells: 0, quayDau: 0, totalTrips: 1, actualDays: 1,
        paidLeaveDays: 0, leaveDays: 0, sundayDays: 1, kepPct: null, quit: false,
      },
    ],
  };
  const col = (dayNumber: number) => 5 + input.dayNumbers.indexOf(dayNumber);

  it('Sunday columns paint pale yellow on stat and driver rows', () => {
    const { cellStyles } = buildMonthlyReportWorkbook(input);
    expect(cellStyles[0][col(6)]).toEqual({ fill: 'FBEFC7' });
    const driverStyle = cellStyles[2]; // two stat rows, then the driver
    expect(driverStyle[col(6)], 'Đ on Sunday keeps the column fill').toEqual({ fill: 'FBEFC7' });
  });

  it('symbol cells carry the same colors the grid paints: N red/white, P gray, L orange', () => {
    const { cellStyles } = buildMonthlyReportWorkbook(input);
    const driverStyle = cellStyles[2];
    expect(driverStyle[col(7)]).toEqual({ fill: 'A0444E', fontColor: 'FFFFFF' });
    expect(driverStyle[col(8)]).toEqual({ fill: 'EDF1EE' });
    expect(driverStyle[col(9)]).toEqual({ fontColor: '6F3C10' });
    // The style matrix always mirrors the body shape; non-day columns stay null.
    const { body } = buildMonthlyReportWorkbook(input);
    expect(cellStyles.length).toBe(body.length);
    expect(driverStyle.length).toBe(body[2].length);
    expect(driverStyle[0]).toBeNull();
  });

  it('K keeps bold as its cue and Q keeps the Sunday fill under its blue ink', () => {
    const kepAndQuay: typeof input = {
      ...input,
      rows: [{
        ...input.rows[0],
        byDay: byDay([[6, 'Q'], [7, 'K']]),
      }],
    };
    const { cellStyles } = buildMonthlyReportWorkbook(kepAndQuay);
    const driverStyle = cellStyles[2];
    // Q × Sunday — both cues survive: yellow column fill + blue ink (screen
    // pin SIL-802 FAIL 5078 keeps exactly this combination).
    expect(driverStyle[col(6)], 'Q on Sunday keeps yellow fill AND blue ink').toEqual({ fill: 'FBEFC7', fontColor: '175CD3' });
    // K bold is its only cue (spec REV 2: K = chữ đậm trên nền trắng).
    expect(driverStyle[col(7)], 'K on a weekday carries bold').toEqual({ bold: true });
  });

  it('a quit driver paints the whole day chain dark red, overriding symbols and Sunday', () => {
    const quitInput: typeof input = {
      ...input,
      rows: [{
        ...input.rows[0],
        quit: true,
        byDay: byDay([[6, 'N'], [7, 'P']]),
      }],
    };
    const { cellStyles } = buildMonthlyReportWorkbook(quitInput);
    const driverStyle = cellStyles[2];
    // Screen law (ts-report__cell--quit): the dark-red chain overrides even
    // the Sunday tint and leftover symbols on the row.
    expect(driverStyle[col(6)], 'quit chain overrides the Sunday tint').toEqual({ fill: '6B2429', fontColor: 'FFFFFF' });
    expect(driverStyle[col(7)], 'quit chain overrides symbol fills').toEqual({ fill: '6B2429', fontColor: 'FFFFFF' });
  });
});
