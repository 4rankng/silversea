/**
 * One display decision for business-key text (cards _38/_39/_44): the
 * business key when it exists, a dash when it does not — internal ids are
 * never fabricated into user-visible strings. Titles, notification bodies
 * and export descriptions all route through here.
 */
export function businessTitleOrDash(code: string | null | undefined): string {
  return code != null && code.trim() !== '' ? code : '—';
}

/** Bill/Booking is the transport display key; never substitute a database code. */
export function billBookingTitle(bill: string | null | undefined, booking?: string | null): string {
  return bill?.trim() || booking?.trim() || 'Chưa có số Bill/Booking';
}

/**
 * The display reference phrase for a trip: the Bill/Booking when it carries
 * one, the "của xe <biển số>" form next (SIL-1296 — display law §8 allows
 * bill/booking and biển số, never the internal TRP-* code), null when the trip
 * carries neither. Shared by the emit-side composer and the read-time
 * enrichment so both always phrase the reference the same way.
 */
export function tripReferencePhrase(
  customerReference: string | null | undefined,
  plate?: string | null,
): string | null {
  const reference = customerReference?.trim();
  if (reference) return reference;
  const vehicle = plate?.trim();
  return vehicle ? `của xe ${vehicle}` : null;
}

/**
 * The plate a trip-notification body may show: the external-carrier snapshot
 * first (it is what the dispatcher actually issued), the trip's own-fleet
 * xe nhà biển số second (SIL-1296 — the emit-side own-trip plate gap: every
 * trip-lifecycle emitter only carried `externalPlateNumber`, so an OWN trip's
 * body fell back to the bare sentence although its plate lives on
 * trucks.license_plate via trips.truck_id).
 */
export function tripNotificationPlate(trip: {
  externalPlateNumber?: string | null;
  truckPlate?: string | null;
}): string | null {
  return trip.externalPlateNumber?.trim() || trip.truckPlate?.trim() || null;
}

/**
 * A trip-lifecycle notification body: the Bill/Booking reference the trip
 * carries when it has one, the vehicle's biển số next (SIL-1296 — the second
 * business reference; display law §8 allows bill/booking and biển số, never
 * the internal TRP-* code), the bare sentence otherwise. The internal code
 * never rides the body — the display layer (frontend stripInternalCodes)
 * removes system codes, so a body built around the code rendered
 * context-free ("Chuyến đã bị hủy") and the reader lost the one reference
 * that names the work. A trip with neither reference says less instead of
 * printing a placeholder: internal ids are never fabricated into
 * user-visible strings.
 */
export function tripEventNotificationMessage(
  verb: string,
  customerReference: string | null | undefined,
  plate?: string | null,
): string {
  const phrase = tripReferencePhrase(customerReference, plate);
  return phrase ? `Chuyến ${phrase} ${verb}` : `Chuyến ${verb}`;
}

// A body composed around an id-shaped token right after "Chuyến" — the legacy
// TRP-* trip code (pre-emit-fix rows, the dispatch-order body) or a stale
// reference. The token holds a digit or a dash; a Vietnamese verb never does.
const TRIP_BODY_ID_TOKEN = /^Chuyến\s+\S*[-\d]\S*\s+/;
// The bare builder form "Chuyến <verb>" — except the "Chuyến của xe …" form,
// which already names a vehicle even when that plate is not the current one.
const TRIP_BODY_BARE = /^Chuyến\s+(?!của\s+xe\s)/;

/**
 * SIL-1296 (id 1596) — read-time trip-reference enrichment. Notification
 * rows written before the emit-side fix carry bodies around the internal
 * TRP-* code ("Chuyến TRP-202609-0001 đã bị hủy"), which the display layer
 * strips to a bare sentence; own-trip rows written with the plate gap are
 * bare already. The stored history is never rewritten — on read, the trip's
 * current business reference takes the code token's place (or slots in after
 * "Chuyến" in the bare form), producing exactly the composer's three forms.
 * A body that already names the trip — by current Bill/Booking or biển số, or
 * through a "của xe" vehicle phrase — is left alone, and a trip carrying
 * neither reference stays as stored: internal ids are never fabricated into
 * user-visible strings.
 */
export function enrichTripNotificationMessage(
  message: string,
  customerReference: string | null | undefined,
  plate?: string | null,
): string {
  const phrase = tripReferencePhrase(customerReference, plate);
  if (!phrase) return message;
  const reference = customerReference?.trim();
  const vehicle = plate?.trim();
  if ((reference && message.includes(reference)) || (vehicle && message.includes(vehicle))) {
    return message;
  }
  if (TRIP_BODY_ID_TOKEN.test(message)) {
    return message.replace(TRIP_BODY_ID_TOKEN, `Chuyến ${phrase} `);
  }
  if (TRIP_BODY_BARE.test(message)) {
    return message.replace(/^Chuyến\s+/, `Chuyến ${phrase} `);
  }
  return message;
}
