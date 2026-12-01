/**
 * Driver timesheet (chấm công lái xe) — the grid symbol vocabulary and the two
 * salary modes the customer fixed. Pure, dependency-free, shared by the API,
 * the rollup and the frontend grid so no surface can invent its own counting.
 *
 * Rules (accountant doc + owner ruling 2026-10-14):
 *   K = kẹp 2 cont 20  → 1 trip,  1 attended day (TWO containers, ONE trip)
 *   Q = quay đầu       → 2 trips, 1 attended day
 *   Đ = chạy đơn        → 1 trip,  1 attended day
 *   L = lưu ca          → 0 trips, 1 attended day (on standby)
 *   N = nghỉ           → 0 trips, 0 attended days
 *   P = nghỉ phép (xe hư) → 0 trips, 1 WORKDAY (paid, vehicle off the road)
 *
 * Sundays are NOT workdays (drivers are paid for Sunday separately), but the
 * trips a driver ran on a Sunday are still recorded. So every Sunday counts
 * 0 attended days regardless of its symbol.
 *
 * Salary modes per driver (SIL-841, khách chốt 15/11/2026 — thay luật trước
 * 15/11):
 *   PER_TRIP       — "không trốn vé": lương cứng theo ngày công + 100.000đ
 *                    mỗi chuyến của tháng, cộng KPI vượt chuyến (từ chuyến 21
 *                    trở đi mỗi chuyến +100.000đ).
 *   FLAT_MONTHLY   — "trốn vé": lương cứng theo ngày công (mức tháng chia
 *                    ngày chuẩn T2–T7 × ngày công lương).
 *
 * Ngày công chỉ tính T2–T7; Chủ nhật chỉ tính CHUYẾN, không tính ngày công.
 * Miễn trừ 1 ngày phép có lương/tháng: ngày công lương = ngày chuẩn T2–T7 −
 * max(0, N − 1).
 */

/** The five grid symbols plus the single-container symbol, in display order. */
export const TIMESHEET_SYMBOLS = ['K', 'Q', 'Đ', 'L', 'N', 'P'] as const;
export type TimesheetSymbol = typeof TIMESHEET_SYMBOLS[number];

/**
 * SIL-774 (khách chốt 09/11/2026, Bảng 4 Quy ước Mã Ký Hiệu Chấm Công) —
 * N/P đổi NGHĨA so với quy ước cũ (N = nghỉ không phép, P = nghỉ có phép
 * chung):
 *   N = nghỉ tai nạn / nghỉ việc gia đình có phép (ô nền đỏ, chữ trắng);
 *   P = nghỉ sửa xe / bảo dưỡng định kỳ (nền xám nhạt, chữ đen in hoa).
 * Trọng số tiền lương KHÔNG đổi: N vẫn không phải ngày công, P vẫn tính
 * ngày công theo chế độ — chỉ nhãn + màu + cách đếm ở các cột tổng hợp.
 */
export const TIMESHEET_SYMBOL_RULES: Record<
  TimesheetSymbol,
  { label: string; trips: number; summaryTrips: number; workday: boolean; workdayNote: string | null }
> = {
  // `trips` = trọng số LƯƠNG theo chuyến (SIL-774: Q = 2 cuốc trong 1 ngày).
  // `summaryTrips` = số chuyến một ngày ký hiệu đóng góp vào CỘT TỔNG của
  // Bảng Tổng Hợp Xếp Lệnh tháng (SIL-841, khách chốt 15/11: Q = 2 chuyến ở
  // CẢ hai trọng số — thay SIL-810's mỗi ngày Q = 1; Tổng số chuyến =
  // Đ + K + 2·Q; chú thích lưới đọc "Q Quay đầu (2 chuyến)").
  // `workdayNote` = chú thích NGÀY CÔNG trên legend (SIL-841 QA fd0f7f14 —
  // vẫn thiếu trên build): L/P kể 1 ngày công dù 0 chuyến; N không ngày công
  // và trừ ngày phép từ ngày thứ 2 (miễn trừ ngày đầu — max(0, N−1)).
  K: { label: 'Kẹp 2 cont', trips: 1, summaryTrips: 1, workday: true, workdayNote: null },
  Q: { label: 'Quay đầu', trips: 2, summaryTrips: 2, workday: true, workdayNote: null },
  'Đ': { label: 'Chạy đơn', trips: 1, summaryTrips: 1, workday: true, workdayNote: null },
  L: { label: 'Lưu ca', trips: 0, summaryTrips: 0, workday: true, workdayNote: '+ngày công' },
  N: { label: 'Nghỉ tai nạn / nghỉ việc gia đình có phép', trips: 0, summaryTrips: 0, workday: false, workdayNote: '−1 ngày phép (sau ngày đầu)' },
  P: { label: 'Nghỉ sửa xe / bảo dưỡng định kỳ', trips: 0, summaryTrips: 0, workday: true, workdayNote: '+ngày công' },
};

/** SIL-841 (15/11) — "không trốn vé": mỗi chuyến của tháng trả 100.000đ
 *  (thay mốc 300.000đ/chuyến trước 15/11). */
export const PER_TRIP_RATE = 100_000;
/** KPI vượt chuyến — from the 21st trip of the month onward each trip carries this extra amount. */
export const EXTRA_TRIP_THRESHOLD = 21;
export const EXTRA_TRIP_RATE = 100_000;

export const TIMESHEET_SALARY_MODES = ['PER_TRIP', 'FLAT_MONTHLY'] as const;
export type TimesheetSalaryMode = typeof TIMESHEET_SALARY_MODES[number];

export interface TimesheetSymbolCounts {
  K: number; Q: number; 'Đ': number; L: number; N: number; P: number;
}

export interface TimesheetDayInput {
  symbol: TimesheetSymbol | null;
  /** VN calendar day as YYYY-MM-DD. */
  workDate: string;
  /** Accountant correction in TRIPS; may be negative. */
  tripAdjustment?: number;
}

export interface TimesheetSalaryInput {
  days: TimesheetDayInput[];
  mode: TimesheetSalaryMode;
  /** Daily base pay — PER_TRIP only. */
  dailyBase?: number | null;
  /** Monthly flat figure — FLAT_MONTHLY only. */
  flatAmount?: number | null;
  /** Ngày chuẩn T2–T7 của tháng. Mặc định: đếm các ngày không-Chủ nhật trong
   *  `days` — chính xác khi caller truyền đủ cả tháng (buildMonthView). The
   *  rollup passes it explicitly because its raw day rows can be sparse. */
  standardDays?: number | null;
}

export interface TimesheetSalaryResult {
  mode: TimesheetSalaryMode;
  symbolCounts: TimesheetSymbolCounts;
  /** Trip-days carrying each symbol (Q counts once — the cell, not the trips). */
  symbolDays: TimesheetSymbolCounts;
  trips: number;
  /** Attended days: L/N/P plus K/Q/Đ, Sundays excluded. */
  workdays: number;
  /** Ngày chuẩn của tháng (số ngày T2–T7). */
  standardDays: number;
  /** SIL-841 (15/11) — ngày công lương = ngày chuẩn T2–T7 − max(0, N − 1):
   *  miễn trừ 1 ngày phép có lương mỗi tháng, các ngày N sau đó trừ công. */
  paidSalaryDays: number;
  /** Trips at or above the threshold, i.e. max(0, trips − 20). */
  bonusTrips: number;
  perTripPay: number;
  extraTripBonus: number;
  dailyBasePay: number;
  salaryTotal: number;
}

/** YYYY-MM-DD is a Sunday. Parsed in UTC so no local timezone can shift a day. */
export function isSundayUtc(isoDate: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return false;
  const [, year, month, day] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay() === 0;
}

function nonNegative(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}

function emptyCounts(): TimesheetSymbolCounts {
  return { K: 0, Q: 0, 'Đ': 0, L: 0, N: 0, P: 0 };
}

/**
 * Trips one grid cell contributes. A Sunday still records the trips the driver
 * ran; the adjustment is the accountant's signed correction on top.
 */
export function countDayTrips(day: TimesheetDayInput): number {
  if (!day.symbol) return 0;
  const base = TIMESHEET_SYMBOL_RULES[day.symbol].trips;
  const adjustment = Number.isFinite(day.tripAdjustment ?? 0) ? Math.trunc(day.tripAdjustment ?? 0) : 0;
  return base + adjustment;
}

/** Attended days one cell contributes. A Sunday is never an attended day. */
export function countDayWorkday(day: TimesheetDayInput): number {
  if (!day.symbol) return 0;
  if (!TIMESHEET_SYMBOL_RULES[day.symbol].workday) return 0;
  if (isSundayUtc(day.workDate)) return 0;
  return 1;
}

/** Sum the grid into per-symbol counts, trips, workdays, ngày công lương and
 *  the salary (SIL-841 law: trốn vé → lương cứng theo ngày công; không trốn
 *  vé → lương cứng + 100.000đ/chuyến + KPI vượt chuyến). */
export function computeTimesheetSalary(input: TimesheetSalaryInput): TimesheetSalaryResult {
  const symbolCounts = emptyCounts();
  const symbolDays = emptyCounts();
  let trips = 0;
  let workdays = 0;

  for (const day of input.days) {
    const tripsToday = countDayTrips(day);
    if (day.symbol) {
      symbolDays[day.symbol] += 1;
      if (tripsToday > 0) symbolCounts[day.symbol] += tripsToday;
    }
    trips += tripsToday;
    workdays += countDayWorkday(day);
  }

  const bonusTrips = Math.max(0, trips - (EXTRA_TRIP_THRESHOLD - 1));

  // SIL-841 (15/11) — ngày công lương: ngày chuẩn T2–T7 trừ các ngày nghỉ N
  // vượt phần miễn trừ (ngày N đầu tiên của tháng vẫn được trả lương).
  const standardDays = typeof input.standardDays === 'number'
    && Number.isFinite(input.standardDays) && input.standardDays > 0
    ? Math.round(input.standardDays)
    : input.days.filter(day => !isSundayUtc(day.workDate)).length;
  const paidSalaryDays = Math.max(0, standardDays - Math.max(0, symbolDays.N - 1));

  if (input.mode === 'FLAT_MONTHLY') {
    // "Trốn vé": lương cứng THEO NGÀY CÔNG — mức tháng chia đều ngày chuẩn
    // T2–T7 rồi nhân ngày công lương (trước 15/11 trả trọn flatAmount bất
    // chấp ngày công).
    const flatDaily = standardDays > 0
      ? Math.round(nonNegative(input.flatAmount) / standardDays)
      : 0;
    const hardPay = flatDaily * paidSalaryDays;
    return {
      mode: 'FLAT_MONTHLY',
      symbolCounts,
      symbolDays,
      trips,
      workdays,
      standardDays,
      paidSalaryDays,
      bonusTrips,
      perTripPay: 0,
      extraTripBonus: 0,
      dailyBasePay: hardPay,
      salaryTotal: hardPay,
    };
  }

  const perTripPay = Math.max(0, trips) * PER_TRIP_RATE;
  const extraTripBonus = bonusTrips * EXTRA_TRIP_RATE;
  // "Không trốn vé": lương cứng vẫn trả theo NGÀY CÔNG LƯƠNG (lương ngày ×
  // ngày công lương — SIL-841), cộng tiền chuyến 100.000đ/chuyến + KPI vượt
  // chuyến từ chuyến 21.
  const dailyBasePay = paidSalaryDays * nonNegative(input.dailyBase);

  return {
    mode: 'PER_TRIP',
    symbolCounts,
    symbolDays,
    trips,
    workdays,
    standardDays,
    paidSalaryDays,
    bonusTrips,
    perTripPay,
    extraTripBonus,
    dailyBasePay,
    // An accountant correction larger than the trips recorded would otherwise
    // hand the driver a negative payslip. The correction stays visible in
    // `trips`; only the money floors at zero.
    salaryTotal: Math.max(0, perTripPay + extraTripBonus + dailyBasePay),
  };
}

/** The month a YYYY-MM day belongs to, as `{ year, month }`. */
export function monthOfDay(workDate: string): { year: number; month: number } {
  const [year, month] = workDate.slice(0, 7).split('-').map(Number);
  return { year, month };
}

/**
 * The operational run shapes a trip can have — the house fleet-productivity
 * vocabulary (KEP = kẹp, KET_HOP = kết hợp/quay đầu, LAY_LE = lẻ, DON = đơn).
 * The grid derives its symbol from these, so one classifier serves both the
 * productivity report and the timesheet.
 */
export type TimesheetTripRun = 'KEP' | 'KET_HOP' | 'LAY_LE' | 'DON';

/** One completed run with the containers it carried (0..2 numbers; a number
 *  may be unknown — null never pairs). */
export interface TimesheetRun {
  shape: TimesheetTripRun;
  containerNumbers?: ReadonlyArray<string | null>;
}

/** Container numbers one run carried, normalized for pairing (trimmed,
 *  upper-cased; unknown/blank dropped). */
function containerNumbersOf(run: TimesheetTripRun | TimesheetRun): string[] {
  if (typeof run === 'string') return [];
  const numbers = run.containerNumbers ?? [];
  const normalized: string[] = [];
  for (const value of numbers) {
    const key = value?.trim().toUpperCase();
    if (key) normalized.push(key);
  }
  return normalized;
}

/** SIL-884 (5.2) — the two runs of one day SHARE a container (the 1 Nhập +
 *  1 Xuất of the same cont pairing back-to-back). */
function shareContainer(first: TimesheetTripRun | TimesheetRun, second: TimesheetTripRun | TimesheetRun): boolean {
  const firstNumbers = containerNumbersOf(first);
  if (firstNumbers.length === 0) return false;
  const secondNumbers = new Set(containerNumbersOf(second));
  return firstNumbers.some((number) => secondNumbers.has(number));
}

/**
 * The symbol ONE driver-day carries, derived from the trips that completed
 * that day (SIL-737 — "hoàn thành chuyến nội bộ tự ghi ký hiệu").
 *
 * The grid holds ONE symbol per day and the symbol implies the day's trip
 * count (see `TIMESHEET_SYMBOL_RULES`), so the symbol is derived from the
 * day's trips as a whole — never from a single trip:
 *
 *   0 trip  → no cell at all (the driver ran nothing; L/N/P stay the
 *             dispatcher's to write).
 *   1 trip  → `K` when that run is a KẸP (kẹp 2 cont = TWO containers, ONE
 *             trip — the house rule), otherwise `Đ` (chạy đơn).
 *   2 trips → `K` when the two runs PAIR (SIL-884 5.2, CR-010): both runs
 *             are kẹp 2×20' back-to-back, or they carry the SAME container
 *             number (1 Nhập + 1 Xuất chung số cont 40' — quay đầu đúng
 *             nghĩa). Two runs carrying DIFFERENT containers → `Q`.
 *   3+ trips→ `Q` (closest fit; the accountant corrects on the cell).
 *
 * Deriving the day (not the trip) is what keeps the trip count honest: a
 * kết hợp pair whose two legs finish on the SAME day counts 2 trips (K or Q
 * by pairing), and a pair split over two days counts 1 trip on each day
 * (Đ, Đ) — 2 trips in total either way.
 *
 * The house grid models a day as 0..2 trips ("1 ngày = 0..2 chuyến"), so a
 * busier day (3+ trips) has no exact symbol: `Q` is the closest and the
 * remaining trips are the accountant's correction on the cell.
 */
export function timesheetSymbolForDay(runs: ReadonlyArray<TimesheetTripRun | TimesheetRun>): TimesheetSymbol | null {
  if (runs.length === 0) return null;
  // String runs (the legacy single-value form) carry their shape directly.
  const shapes = runs.slice(0, 2).map((run) => (typeof run === 'string' ? run : run.shape));
  if (runs.length === 1) return shapes[0] === 'KEP' ? 'K' : 'Đ';
  if (runs.length === 2) {
    const paired = shapes[0] === 'KEP' && shapes[1] === 'KEP';
    return paired || shareContainer(runs[0]!, runs[1]!) ? 'K' : 'Q';
  }
  return 'Q';
}

/** YYYY-MM-01 … YYYY-MM-last: every calendar day of the month, in order. */
export function daysOfMonth(year: number, month: number): string[] {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days: string[] = [];
  for (let day = 1; day <= last; day += 1) {
    days.push(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }
  return days;
}