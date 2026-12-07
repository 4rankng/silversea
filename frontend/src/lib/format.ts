export function formatNumber(n: number | string | null | undefined, options?: FormatValueOptions): string {
  return formatNumberWithOptions(n, options ?? {});
}

/**
 * Card 20260930_231 — the empty-label axis. Every display formatter honors
 * one options shape: `{ empty }` overrides the house '—' rendered for
 * null/undefined/non-finite input (some surfaces legitimately use '-' or a
 * longer hint instead). Measure formatters (km, liters, percent) and the
 * month formatter below are the unit axis absorbed from the deleted
 * per-feature alias modules — rounding and empty contracts live only here.
 */
export interface FormatValueOptions {
  empty?: string;
  /**
   * Cap on fraction digits for non-money measures (percent, coefficients,
   * liters-adjacent ratios) — Intl maximumFractionDigits semantics. Money
   * always goes through formatMoney's pinned zero-digit rounding instead.
   */
  decimals?: number;
}

// Cached formatters — the locale/options pair is constant, and hot paths
// (counter animations) call these per frame; allocating Intl instances per
// call showed up as frame cost.
const VI_VN_ZERO_DIGITS = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });
const viVnDecimals = new Map<number, Intl.NumberFormat>();
function viVnWithDecimals(decimals: number): Intl.NumberFormat {
  let formatter = viVnDecimals.get(decimals);
  if (!formatter) {
    formatter = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: decimals });
    viVnDecimals.set(decimals, formatter);
  }
  return formatter;
}

function formatNumberWithOptions(n: number | string | null | undefined, options: FormatValueOptions): string {
  const empty = options.empty ?? '—';
  if (n == null) return empty;
  const num = typeof n === 'string' ? parseFloat(n) : n;
  if (isNaN(num)) return empty;
  if (options.decimals !== undefined) {
    return viVnWithDecimals(options.decimals).format(num);
  }
  return num.toLocaleString('vi-VN');
}

export function formatCompact(n: number | string | null): string {
  if (n == null) return '—';
  const num = typeof n === 'string' ? parseFloat(n) : n;
  if (isNaN(num)) return '—';
  if (num >= 1_000_000_000) return (num / 1_000_000_000).toFixed(1).replace(/\.0$/, '') + ' tỷ';
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1).replace(/\.0$/, '') + ' tr';
  if (num >= 1_000) return (num / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
  return num.toLocaleString('vi-VN');
}

export function formatCurrency(n: number | string | null | undefined, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '— ₫';
  if (n == null) return empty;
  const num = typeof n === 'string' ? parseFloat(n) : n;
  if (isNaN(num)) return empty;
  // Card 20261002_293: VND display is zero-digit always — a fractional rate
  // (unit prices arrive as numeric(8,4)) must round at the display edge, the
  // same contract formatMoney already pins, not leak decimals into money.
  return `${VI_VN_ZERO_DIGITS.format(num)} ₫`;
}

/**
 * Split a VND amount into a big numeric part and a smaller unit/suffix part,
 * so the unit ("₫", or "tr ₫" / "tỷ ₫" / "k ₫" when compact) can be rendered
 * at subtitle size next to the digits.
 *
 * - `compact: false` → full number, e.g. { num: "12.500.000", unit: "₫" }
 * - `compact: true`  → short number, e.g. { num: "12,5", unit: "tr ₫" }
 *
 * `format` is a live formatter matching the chosen scale, for counter
 * animations that write only the numeric part (unit stays static).
 */
export interface MoneyParts {
  num: string;
  unit: string;
  format: (v: number) => string;
}

export function moneyParts(amount: number, compact: boolean): MoneyParts {
  const abs = Math.abs(amount);
  if (compact && abs >= 1_000) {
    const scale = abs >= 1_000_000_000 ? 1_000_000_000 : abs >= 1_000_000 ? 1_000_000 : 1_000;
    const suffix = scale === 1_000_000_000 ? 'tỷ' : scale === 1_000_000 ? 'tr' : 'k';
    const fmt = (v: number) => (v / scale).toFixed(1).replace(/\.0$/, '');
    return { num: fmt(amount), unit: `${suffix} ₫`, format: fmt };
  }
  const fmt = (v: number) => Math.round(v).toLocaleString('vi-VN');
  return { num: fmt(amount), unit: '₫', format: fmt };
}

/** Business-name display case (SIL-169): the customer catalog stores legal
 * names in ALL CAPS; the customers screens render them title-case. Vietnamese
 * corporate acronyms and short suffixes keep their caps so "CÔNG TY TNHH ANH
 * DƯƠNG" reads "Công Ty TNHH Anh Dương", never "Công Ty Tnhh Anh Dương".
 * Diacritics are preserved (lowercase/uppercase are locale-aware per char). */
const TITLE_CASE_KEEP_CAPS = new Set(['TNHH', 'MTV', 'CP', 'TV', 'LD', 'XX', 'DN']);

export function titleCaseVn(name: string | null | undefined): string {
  if (!name) return '';
  return name.split(/\s+/).map((word) => {
    if (TITLE_CASE_KEEP_CAPS.has(word.toUpperCase())) return word.toUpperCase();
    return word.charAt(0).toLocaleUpperCase('vi-VN') + word.slice(1).toLocaleLowerCase('vi-VN');
  }).join(' ');
}

/** SIL-169 chip label (visual-gate re-dispatch 24/10 ④): word-like short
 * names title-case for the chip ("LOG COM" → "Log Com", matching the
 * title-cased legal name beside it), but identifier-like ones — anything
 * carrying a digit, e.g. the "TCT-1" catalog code — render AS STORED, since
 * casing a code corrupts the value ("Tct-1"). */
export function shortNameChipLabel(name: string | null | undefined): string {
  if (!name) return '';
  return /\d/.test(name) ? name : titleCaseVn(name);
}

/** THE canonical table-cell date (card 20260921_23): "DD/MM/YYYY" padded,
 * Vietnam wall-clock. Replaces the unpadded vi-VN locale output ("20/9/2026")
 * so date-only cells match the datetime contract everywhere. */
export function formatDate(d: string | null, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (!d) return empty;
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return empty;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')}`;
}

/**
 * THE canonical table-cell datetime (card 20260921_23; SIL-613 owner 30/10):
 * "DD/MM/YYYY HH:mm" — date-first 24h, leading zeros, 4-digit year, pinned to
 * Vietnam wall-clock (Asia/Ho_Chi_Minh) on ANY host. Supersedes the old
 * time-first order: owner ruling 30/10 unifies all displays and inputs to
 * Vietnam standard DD/MM/YYYY HH:mm. Built from formatToParts so the order is
 * explicit — locale order varies by engine. Invalid input renders as "—" (the
 * raw string is never echoed back).
 */
export function formatDateTimeShort(value: string | null | undefined): string {
  if (!value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return formatISODate(value);
  }
  // Naive draft values ("YYYY-MM-DDTHH:mm" — the editor draft wire shape,
  // Vietnam wall-clock by convention: localDateTimeToIso appends +07:00 when
  // persisting) must not ride the host timezone: a GMT+8 host parses them as
  // local and shows 13:30 as 12:30. Render by string surgery, same canonical
  // shape — host-independent like the instant path below.
  if (!/[Zz]$|[+-]\d{2}:\d{2}$/.test(value)) {
    const draft = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
    if (draft) return `${draft[3]}/${draft[2]}/${draft[1]} ${draft[4]}:${draft[5]}`;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}


/**
 * Zero-padded dd/mm/yyyy. For date-only strings ("YYYY-MM-DD"), reads
 * directly — immune to timezone shifts. For full ISO instants (…Z or
 * ±hh:mm), converts to the Vietnam business timezone first so a UTC
 * midnight-adjacent instant maps to the correct local date (KP-032).
 */
export function formatISODate(iso: string | null | undefined, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (!iso) return empty;
  // Instant with timezone suffix — convert via Intl to Vietnam date.
  if (/[Zz]$|[+-]\d{2}:\d{2}$/.test(iso)) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return empty;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
    return `${get('day')}/${get('month')}/${get('year')}`;
  }
  const [year, month, day] = iso.slice(0, 10).split('-');
  return year && month && day ? `${day}/${month}/${year}` : iso;
}

/**
 * Vietnamese-formatted amount with no currency symbol and no decimals — for
 * cells that render the "₫" unit in a separate element. Companion to
 * formatCurrency which always appends " ₫". THE money rounding contract
 * (card 20260930_231): Intl half-away-from-zero at zero fraction digits —
 * superseding the per-feature Math.round and default-Intl variants.
 */
export function formatMoney(n: number | string | null | undefined, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (n == null) return empty;
  const num = typeof n === 'string' ? Number(n) : n;
  if (!Number.isFinite(num)) return empty;
  return VI_VN_ZERO_DIGITS.format(num);
}

/** Liters with one decimal and the Vietnamese decimal comma, e.g. "94,8 L". */
export function formatLiters(n: number | null | undefined, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (n == null) return empty;
  return `${n.toFixed(1).replace('.', ',')} L`;
}

/** Kilometers with locale grouping, e.g. "135 km". */
export function formatKm(n: number | null | undefined, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (n == null) return empty;
  return `${Math.round(n).toLocaleString('vi-VN')} km`;
}

/** Percentage with one decimal and the Vietnamese decimal comma, e.g. "60,9". */
export function formatPercent(n: number | null | undefined, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (n == null) return empty;
  return n.toFixed(1).replace('.', ',');
}

/**
 * Cargo weight display — THE shared implementation of the CTO rule 02/12
 * (SIL-1523). Storage stays kg (numeric(10,2) column and API untouched); the
 * unit on screen follows the cargo kind, on every screen (CUS, Điều vận, Kế
 * toán, Lái xe):
 *
 * - 'FCL' (hàng cont) renders TẤN — kg ÷ 1000 with the Vietnamese decimal
 *   comma, dead zeros dropped: "24500" → "24,5 tấn", "18500" → "18,5 tấn"
 *   (CUS-08 lineage, QA round 21/10 — tickets 211026125242/…5715/…5815: the
 *   customer flagged the vi-VN kg grouping dots "5.000"/"18.500" as dead
 *   decimals after the comma). 3 fraction digits give kg-INTEGER precision —
 *   a stored sub-kg tail (0,01 kg) rounds at the 4th tấn digit, the same
 *   accepted cap as formatVolumeCbm's 3 digits.
 * - 'LCL' (hàng lẻ) keeps KG with the vi-VN thousand separator: "1922" →
 *   "1.922 kg", "18500" → "18.500 kg". 2 fraction digits match the
 *   numeric(10,2) column precision, so no stored digit is ever rounded away.
 *
 * Trailing zeros drop like every other house measure ("1922.00" → "1.922 kg",
 * "4000.00" → "4 tấn"). Accepts the string column value the grids read as
 * well as a number — the dispatch grids carry weight from the API as a
 * decimal string, while report surfaces hold a parsed number. A non-numeric
 * non-empty value is echoed back verbatim rather than becoming "NaN tấn" — a
 * bad cell should show what the record says.
 *
 * Rated CAPACITY (tải trọng — "Xe 15 tấn", container payload) is a vehicle/
 * container spec, not cargo weight: use formatTonnage.
 */
export function formatWeight(kg: string | number | null | undefined, mode: 'FCL' | 'LCL', options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (kg == null || kg === '') return empty;
  const value = Number(kg);
  if (!Number.isFinite(value)) return String(kg);
  return mode === 'LCL'
    ? `${viVnWithDecimals(2).format(value)} kg`
    : `${viVnWithDecimals(3).format(value / 1000)} tấn`;
}

/**
 * Rated capacity (tải trọng) in tấn — the vehicle/container SPEC axis
 * ("Xe 15 tấn", "Cont 40 nặng - Trọng tải >= 20 tấn"), always tấn regardless
 * of any lot's cargo mode. Cargo weight uses formatWeight instead.
 */
export function formatTonnage(kg: string | number | null | undefined, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (kg == null || kg === '') return empty;
  const value = Number(kg);
  if (!Number.isFinite(value)) return String(kg);
  return `${viVnWithDecimals(3).format(value / 1000)} tấn`;
}

/**
 * Cargo volume with locale grouping and the "CBM" unit, e.g. "4 CBM" /
 * "1,25 CBM".
 *
 * Accepts the string column value the grids read as well as a number, exactly
 * like formatWeight. The 3-decimal cap matches `cargo_volume_cbm`'s column
 * precision (numeric(12,3)), so no stored digit is ever rounded away; like
 * every other house measure the trailing zeros of "4.000" drop, matching what
 * the CUS overview already prints for the same lot. A non-numeric non-empty
 * value is echoed back verbatim rather than becoming "NaN CBM".
 */
export function formatVolumeCbm(cbm: string | number | null | undefined, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (cbm == null || cbm === '') return empty;
  const value = Number(cbm);
  if (!Number.isFinite(value)) return String(cbm);
  return `${viVnWithDecimals(3).format(value)} CBM`;
}

/** Edit-input counterpart of the display measure axis above (card
 *  20261005_360; FB-069): Postgres numeric strings carry two dead decimals
 *  ("10000.00") — edit inputs hydrate without them; a genuine decimal keeps
 *  its significant digit ("100.50" -> "100.5"). Non-numeric passthrough. */
export function stripDecimalTrailingZeros(value: string | null | undefined): string {
  if (value == null || value === '') return '';
  const amount = Number(value);
  return Number.isFinite(amount) ? String(amount) : value;
}

/** Month key ("YYYY-MM-…") rendered as "MM/YYYY", e.g. "06/2026". */
export function formatViMonth(value: string, options?: FormatValueOptions): string {
  const empty = options?.empty ?? '—';
  if (!value) return empty;
  const month = value.slice(5, 7);
  const year = value.slice(0, 4);
  return month && year ? `${month}/${year}` : empty;
}

/**
 * Display guard for DB-derived reference strings (design law §8, 2026-09-19;
 * cards 20260919_38/39): internal ids and machine-generated codes never render
 * as visible text — the cell shows the house empty value instead.
 *
 * Card 20260922_52: a q10 integration-fixture row reached the combined-invoice
 * board and the page echoed its placeholders verbatim — the operator's 23/09
 * screenshot shows "Số hóa đơn: INV-EMPTY-1790038443239-q10-q63uv3" repeated
 * down the column, next to the fixture lot code
 * "Q10-<epoch>-q10-<random>-<n>". The fixture signature is machine-generated
 * by construction (13-digit epoch + the `-q10-` marker), so a value an
 * operator could type can never match it.
 *
 * The source of the leak is fixed too (backend/src/tests/q10-soft-delete.test.ts
 * cleaned up nothing — see that file's after() hook); this guard is the
 * display-layer half of the contract, so no future fixture can reach the UI.
 */
export function formatBusinessRef(value: string | null | undefined): string {
  const text = value?.trim() ?? '';
  if (text === '') return '—';
  if (/INV-EMPTY/i.test(text)) return '—';
  if (/\b\d{13}-q10-[a-z0-9]{6}\b/i.test(text)) return '—';
  return text;
}

/** Calendar date in the platform's Vietnam business timezone for date inputs. */
export function businessDateISO(value: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Calendar-day arithmetic anchored to Vietnam, independent of device timezone/DST. */
export function businessDateOffsetISO(offsetDays: number, value: Date = new Date()): string {
  const day = new Date(`${businessDateISO(value)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offsetDays);
  return day.toISOString().slice(0, 10);
}

/**
 * Format a timestamp as Vietnam wall-clock (Asia/Ho_Chi_Minh) on ANY host.
 * The locale argument alone ('vi-VN') only shapes numbers/dates — it does NOT
 * set the timezone, so toLocaleString would otherwise render in the runtime's
 * local zone (e.g. a GMT+8 machine shows device time +8h). GPS "last seen" and
 * other device timestamps must always read as Vietnam time, so set timeZone
 * explicitly here. Accepts ISO string | epoch | Date | null/empty.
 */
export function formatDateTimeVN(
  value: string | number | Date | null | undefined,
): string {
  if (value == null || value === '') return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
}

export function removeDiacritics(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Combined date + time display contract (SIL-613 owner 30/10 hard requirement):
 * whenever a date and a time show together, the date comes FIRST and the
 * clock is 24-hour — `DD/MM/YYYY HH:mm` (e.g. "20/08/2026 14:30"). Native
 * datetime-local inputs render per browser locale (12h AM/PM on en-US) and
 * cannot be forced, so inputs and cells both format through these helpers.
 * See frontend/docs/design-system.md.
 */

/** Placeholder for every 24h datetime text input. */
export const DATE_TIME_24_PLACEHOLDER = 'DD/MM/YYYY HH:mm';

/**
 * Formats a local datetime value ('YYYY-MM-DDTHH:mm', seconds tolerated) as
 * the canonical date-first 24h text. Returns '' for empty or malformed input.
 */
export function formatDateTime24(value: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value ?? '');
  if (!match) return '';
  const [, year, month, day, hour, minute] = match;
  return `${day}/${month}/${year} ${hour}:${minute}`;
}

/**
 * Parses a `DD/MM/YYYY HH:mm` entry (24h, date first; single-digit
 * hour/day/month tolerated, legacy `HH:mm DD/MM/YYYY` tolerated as fallback)
 * into a 'YYYY-MM-DDTHH:mm' local datetime string.
 * Returns null for anything incomplete, out of range (month 1-12, hour 0-23,
 * minute 0-59) or not a real calendar day.
 */
export function parseDateTime24(text: string): string | null {
  const trimmed = text.trim();
  const dateFirst = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})$/.exec(trimmed);
  const timeFirst = !dateFirst ? /^(\d{1,2}):(\d{2})\s+(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed) : null;
  const match = dateFirst ?? timeFirst;
  if (!match) return null;
  const rawDay = dateFirst ? match[1] : match[3];
  const rawMonth = dateFirst ? match[2] : match[4];
  const year = dateFirst ? match[3] : match[5];
  const rawHour = dateFirst ? match[4] : match[1];
  const rawMinute = dateFirst ? match[5] : match[2];
  const day = Number(rawDay);
  const month = Number(rawMonth);
  const hour = Number(rawHour);
  const minute = Number(rawMinute);
  if (month < 1 || month > 12 || hour > 23 || minute > 59) return null;
  // Reject rollover dates ("31/02/2026 10:00") by round-tripping through UTC.
  const probe = new Date(Date.UTC(Number(year), month - 1, day));
  if (probe.getUTCFullYear() !== Number(year) || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return `${year}-${rawMonth.padStart(2, '0')}-${rawDay.padStart(2, '0')}T${rawHour.padStart(2, '0')}:${rawMinute}`;
}
