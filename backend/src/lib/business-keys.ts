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
 * The facts a trip-lifecycle notification body may name (SIL-1331): the
 * lot's business reference (mã lô) and the vehicle's biển số. Structural —
 * the emit sites pass their composed trip row, the read-time enrichment its
 * resolved reference row.
 */
export interface TripNotificationIdentity {
  /** The lot's số Bill — the first display-law §8 business key of the lô. */
  lotBlNumber?: string | null;
  /** The lot's số Booking — the same lô's second business key. */
  lotBookingRef?: string | null;
  /** The trip's own Bill/Booking — the reference of a lot-less (ad-hoc) trip. */
  customerReference?: string | null;
  externalPlateNumber?: string | null;
  truckPlate?: string | null;
}

/**
 * The lot reference ("mã lô") a notification body shows: số Bill → số
 * Booking (the lotReference law the app names lots by). The internal lot
 * code (SHP-*) is deliberately NOT part of this chain — display law §8
 * (QuyTrinhO2C "Khóa hiển thị trên mọi màn hình") classifies mã lô dạng
 * SHP-* as a technical key, and PRD ManHinhLaiXe §3.1 keeps raw internal
 * codes off driver-facing text — and trip-lifecycle bodies reach drivers
 * over push.
 */
export function lotNotificationReference(lot: {
  lotBlNumber?: string | null;
  lotBookingRef?: string | null;
}): string | null {
  return lot.lotBlNumber?.trim() || lot.lotBookingRef?.trim() || null;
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
 * The display reference phrase for a trip: the lot ("mã lô") AND the vehicle
 * ("biển số") when the trip carries both — the pair identifies the work
 * (SIL-1331: "thêm mã lô + biển số vào thông báo (để nhận diện)"). The lot
 * is named by its business reference and labelled "lô"; a lot-less trip
 * falls back to its own customer reference. Each part renders when it
 * exists and no placeholder is ever fabricated: a trip carrying neither
 * reference says less instead of printing one (display law §8 allows
 * Bill/Booking and biển số, never internal codes).
 */
export function tripReferencePhrase(identity: TripNotificationIdentity): string | null {
  const lot = lotNotificationReference(identity);
  const reference = identity.customerReference?.trim() || null;
  const vehicle = tripNotificationPlate(identity);
  const lotPhrase = lot ? `lô ${lot}` : reference;
  const vehiclePhrase = vehicle ? `của xe ${vehicle}` : null;
  if (lotPhrase && vehiclePhrase) return `${lotPhrase} ${vehiclePhrase}`;
  return lotPhrase ?? vehiclePhrase;
}

/**
 * A trip-lifecycle notification body: the "Chuyến <mã lô + biển số> <verb>"
 * form — "Chuyến lô BL-QA-BIZ29-A của xe 51C-123.45 đã bị hủy". The
 * internal trip code (TRP-*) never rides the body — the display layer
 * (frontend stripInternalCodes) removes system codes, so a body built around
 * the code rendered context-free ("Chuyến đã bị hủy") and the reader lost
 * the references that name the work.
 */
export function tripEventNotificationMessage(
  verb: string,
  identity: TripNotificationIdentity,
): string {
  const phrase = tripReferencePhrase(identity);
  return phrase ? `Chuyến ${phrase} ${verb}` : `Chuyến ${verb}`;
}

// A body composed around an id-shaped token right after "Chuyến" — the legacy
// TRP-* trip code (pre-emit-fix rows, the dispatch-order body) or a stale
// reference. The token holds a digit or a dash; a Vietnamese verb never does.
const TRIP_BODY_ID_TOKEN = /^Chuyến\s+\S*[-\d]\S*\s+/;
// The bare builder form "Chuyến <verb>" — except the "Chuyến của xe …" form
// (which already names a vehicle even when that plate is not the current
// one) and the "Chuyến lô …" form (which already names the lot): both are
// composed references, never reference-less heads to slot a phrase into.
const TRIP_BODY_BARE = /^Chuyến\s+(?!của\s+xe\s|lô\s)/;

/**
 * SIL-1296 (id 1596) / SIL-1331 (id 1641) — read-time trip-reference
 * enrichment. Notification rows written before the emit-side fixes carry
 * bodies around the internal TRP-* code ("Chuyến TRP-202609-0001 đã bị
 * hủy"), which the display layer strips to a bare sentence; own-trip rows
 * written with the plate gap are bare already. The stored history is never
 * rewritten — on read, the trip's current lot + vehicle references take the
 * code token's place (or slot in after "Chuyến" in the bare form), producing
 * exactly the composer's forms. A body that already names the trip — by the
 * current lot/reference or biển số, or through a "của xe" / "lô" vehicle or
 * lot phrase — is left alone, and a trip carrying neither reference stays as
 * stored: internal ids are never fabricated into user-visible strings.
 */
export function enrichTripNotificationMessage(
  message: string,
  identity: TripNotificationIdentity,
): string {
  const phrase = tripReferencePhrase(identity);
  if (!phrase) return message;
  const named = lotNotificationReference(identity) ?? identity.customerReference?.trim() ?? null;
  const vehicle = tripNotificationPlate(identity);
  if ((named && message.includes(named)) || (vehicle && message.includes(vehicle))) {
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
