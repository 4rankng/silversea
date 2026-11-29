/** Bill/Booking is the visible identity; system shipment/trip codes are never fallbacks. */
export function billBookingReference(
  bill: string | null | undefined,
  booking?: string | null,
): string {
  return bill?.trim() || booking?.trim() || 'Chưa có số Bill/Booking';
}

/** SIL-1425 — the Số phiếu display law for machine-generated treasury references
 *  (`TU-1-1792555472336`, `HU-THU-<uuid>`, `CP-…`): the column renders a short
 *  recognisable form — prefix + tail — because the full string is unreadable and
 *  uncitable at board density. The FULL value stays the audit key: it rides the
 *  tooltip and the copy affordance, and search/export keep matching it whole. */
export function shortReference(code: string): string {
  const value = code.trim();
  if (value.length <= 16) return value;
  const segments = value.split('-');
  const prefix = segments.length >= 2 ? segments.slice(0, 2).join('-') : value.slice(0, 6);
  return `${prefix}…${value.slice(-4)}`;
}
