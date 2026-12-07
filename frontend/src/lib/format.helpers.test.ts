import { describe, expect, it } from 'vitest';
import { formatISODate, formatMoney, formatDateTimeShort, formatVolumeCbm, formatWeight, formatTonnage } from './format';

describe('formatMoney', () => {
  it('formats integers with vi-VN grouping and no symbol', () => {
    expect(formatMoney(12500000)).toBe('12.500.000');
  });
  it('accepts numeric strings from API payloads', () => {
    expect(formatMoney('3450000')).toBe('3.450.000');
  });
  it('renders an em dash for null/invalid', () => {
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney('not-a-number')).toBe('—');
  });
});

describe('formatISODate', () => {
  it('renders zero-padded dd/mm/yyyy from an ISO date string', () => {
    expect(formatISODate('2026-08-19')).toBe('19/08/2026');
  });
  it('ignores any time component', () => {
    expect(formatISODate('2026-08-19T14:35:00Z')).toBe('19/08/2026');
  });
  it('renders an em dash for empty input and passes through non-dates', () => {
    expect(formatISODate(null)).toBe('—');
    expect(formatISODate('')).toBe('—');
    expect(formatISODate('pending')).toBe('pending');
  });
});

describe('formatDateTimeShort', () => {
  it('renders deterministic date-first 24h short date-time (Vietnam wall-clock)', () => {
    // Explicit date-first order (SIL-613 owner 30/10) regardless of engine locale ordering —
    // Node renders vi-VN toLocaleString time-first but Chrome date-first,
    // so the implementation must not rely on locale order.
    expect(formatDateTimeShort('2026-08-19T10:30:00Z')).toBe('19/08/2026 17:30');
    // Midnight and the zero-padded hour stay on the 24h clock.
    expect(formatDateTimeShort('2026-08-19T17:00:00Z')).toBe('20/08/2026 00:00');
    expect(formatDateTimeShort('2026-08-19T10:30:00Z')).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  });
  it('renders an em dash for empty or invalid input', () => {
    expect(formatDateTimeShort(null)).toBe('—');
    expect(formatDateTimeShort('')).toBe('—');
    expect(formatDateTimeShort('garbage')).toBe('—');
  });
  it('renders naive draft values as Vietnam wall-clock, never the host zone', () => {
    // The ledger draft wire shape ("YYYY-MM-DDTHH:mm", +07:00 by convention
    // via localDateTimeToIso) must render identically to the equivalent +07
    // instant on ANY host — a GMT+8 host used to show 12:30 for a 13:30 draft.
    expect(formatDateTimeShort('2026-09-13T13:30')).toBe('13/09/2026 13:30');
    // Same wall-clock, different wire shape — the two forms must agree.
    expect(formatDateTimeShort('2026-09-13T06:30:00Z')).toBe('13/09/2026 13:30');
  });
  it('keeps naive entry on the 24h clock across the day', () => {
    expect(formatDateTimeShort('2026-08-19T00:15')).toBe('19/08/2026 00:15');
    expect(formatDateTimeShort('2026-08-19T23:45')).toBe('19/08/2026 23:45');
  });
});

describe('formatVolumeCbm (FB-091)', () => {
  it('groups like every house measure and drops the stored trailing zeros', () => {
    expect(formatVolumeCbm('4.000')).toBe('4 CBM');
    expect(formatVolumeCbm(4)).toBe('4 CBM');
    expect(formatVolumeCbm('52.5')).toBe('52,5 CBM');
    expect(formatVolumeCbm('1250.75')).toBe('1.250,75 CBM');
  });
  it('keeps the column\'s third fraction digit and rounds nothing away', () => {
    // cargo_volume_cbm is numeric(12,3): a stored 4.125 must survive, and a
    // 4th digit is the one thing the 3-digit cap is allowed to drop.
    expect(formatVolumeCbm('4.125')).toBe('4,125 CBM');
    expect(formatVolumeCbm('4.1254')).toBe('4,125 CBM');
  });
  it('renders an em dash for null/empty and echoes a bad column value verbatim', () => {
    expect(formatVolumeCbm(null)).toBe('—');
    expect(formatVolumeCbm(undefined)).toBe('—');
    expect(formatVolumeCbm('')).toBe('—');
    // A bad column value is echoed exactly as the record states it, with no unit
    // appended — the same contract formatWeight keeps ("NaN tấn" is never shown).
    expect(formatVolumeCbm('n/a')).toBe('n/a');
    // Whitespace is not "empty": Number('   ') is 0, exactly as formatWeight
    // treats it ("0 tấn"). Pinned so the two house measures cannot drift apart.
    expect(formatVolumeCbm('   ')).toBe(formatWeight('   ', 'FCL').replace('tấn', 'CBM'));
  });
});

describe('formatWeight (CTO 02/12, SIL-1523 — FCL reads tấn, LCL reads kg)', () => {
  // Storage is kg (numeric(10,2) — "21000.00") and never changes; the unit on
  // screen follows the cargo kind. FCL (hàng cont) converts kg → tấn with the
  // vi-VN decimal comma and no dead zeros ("24500" → "24,5 tấn" — CUS-08, QA
  // 21/10 tickets 211026125242/211026125715/211026125815). LCL (hàng lẻ)
  // keeps kg with the vi-VN thousand separator ("1922" → "1.922 kg").
  it('converts stored kg to tấn for FCL and strips the dead decimals', () => {
    expect(formatWeight('24500', 'FCL')).toBe('24,5 tấn');
    expect(formatWeight('5000', 'FCL')).toBe('5 tấn');
    expect(formatWeight('18500', 'FCL')).toBe('18,5 tấn');
    expect(formatWeight('4000.00', 'FCL')).toBe('4 tấn');
    expect(formatWeight('21000.00', 'FCL')).toBe('21 tấn');
    expect(formatWeight(17500, 'FCL')).toBe('17,5 tấn');
    expect(formatWeight('1922', 'FCL')).toBe('1,922 tấn');
    expect(formatWeight('500', 'FCL')).toBe('0,5 tấn');
    expect(formatWeight('0', 'FCL')).toBe('0 tấn');
  });
  it('keeps kg with the thousand separator for LCL', () => {
    expect(formatWeight('1922', 'LCL')).toBe('1.922 kg');
    expect(formatWeight('1922.00', 'LCL')).toBe('1.922 kg');
    expect(formatWeight('18500', 'LCL')).toBe('18.500 kg');
    expect(formatWeight(5000, 'LCL')).toBe('5.000 kg');
    expect(formatWeight('1922.5', 'LCL')).toBe('1.922,5 kg');
    expect(formatWeight('500', 'LCL')).toBe('500 kg');
    expect(formatWeight('0', 'LCL')).toBe('0 kg');
  });
  it('keeps the empty and verbatim-echo contract of the other house measures', () => {
    expect(formatWeight(null, 'FCL')).toBe('—');
    expect(formatWeight(undefined, 'LCL')).toBe('—');
    expect(formatWeight('', 'FCL')).toBe('—');
    expect(formatWeight('n/a', 'FCL')).toBe('n/a');
    expect(formatWeight('n/a', 'LCL')).toBe('n/a');
  });
});

describe('formatTonnage (rated tải trọng — always tấn)', () => {
  // The vehicle/container CAPACITY axis ("Xe 15 tấn", container payload):
  // always tấn, whatever a lot's cargo kind is.
  it('renders the rating in tấn regardless of cargo kind', () => {
    expect(formatTonnage('26500')).toBe('26,5 tấn');
    expect(formatTonnage('15000')).toBe('15 tấn');
    expect(formatTonnage('15000.00')).toBe('15 tấn');
    expect(formatTonnage(null)).toBe('—');
    expect(formatTonnage('n/a')).toBe('n/a');
  });
});
