import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTripReferences,
  type TripNotificationReference,
} from '../services/notification.service';

// SIL-1296 (id 1596) / SIL-1331 (id 1641) — the read path's display contract:
// a notification row linked to a trip renders with the trip's identity
// references (mã lô + biển số per SIL-1331; lot Bill/Booking, then the
// trip-level reference, then biển số) even when its stored body predates the
// emit-side fixes or hit the own-trip plate gap. Stored history is never
// rewritten — only the returned `message` is composed for display.

const BILL_REF: TripNotificationReference = {
  customerReference: 'P2-R85-B',
  externalPlateNumber: null,
  truckPlate: null,
  lotBlNumber: null,
  lotBookingRef: null,
};
const OWN_PLATE_REF: TripNotificationReference = {
  customerReference: null,
  externalPlateNumber: null,
  truckPlate: '51H-123.45',
  lotBlNumber: null,
  lotBookingRef: null,
};
const LOT_REF: TripNotificationReference = {
  customerReference: null,
  externalPlateNumber: null,
  truckPlate: '51C-123.45',
  lotBlNumber: 'BL-QA-BIZ29-A',
  lotBookingRef: 'QA-BIZ29-FCL',
};

const legacyRow = {
  id: 31,
  title: 'Chuyến đã hủy',
  message: 'Chuyến TRP-202609-0001 đã bị hủy',
  relatedEntityType: 'trips' as string | null,
  relatedEntityId: 9 as number | null,
};

describe('applyTripReferences — read-time trip-reference enrichment (SIL-1296 / SIL-1331)', () => {
  it('names the trip through its Bill/Booking on a legacy code body', () => {
    const [item] = applyTripReferences([legacyRow], new Map([[9, BILL_REF]]));
    assert.equal(item?.message, 'Chuyến P2-R85-B đã bị hủy');
  });

  it('names mã lô + biển số on a legacy code body (SIL-1331 QA retest)', () => {
    const [item] = applyTripReferences([legacyRow], new Map([[9, LOT_REF]]));
    assert.equal(item?.message, 'Chuyến lô BL-QA-BIZ29-A của xe 51C-123.45 đã bị hủy');
  });

  it('names the own-fleet biển số on a bare plate-gap body', () => {
    const [item] = applyTripReferences(
      [{ ...legacyRow, message: 'Chuyến đã bị hủy' }],
      new Map([[9, OWN_PLATE_REF]]),
    );
    assert.equal(item?.message, 'Chuyến của xe 51H-123.45 đã bị hủy');
  });

  it('leaves rows untouched when the trip does not resolve or is not a trip', () => {
    const unrelated = { ...legacyRow, relatedEntityType: 'payments', relatedEntityId: 9 };
    const unresolvable = { ...legacyRow, relatedEntityId: 404 };
    const [a, b] = applyTripReferences([unrelated, unresolvable], new Map([[9, BILL_REF]]));
    assert.equal(a?.message, legacyRow.message);
    assert.equal(b?.message, legacyRow.message);
  });

  it('keeps a body that already names the trip as stored', () => {
    const named = { ...legacyRow, message: 'Chuyến P2-R85-B đã bị hủy' };
    const [item] = applyTripReferences([named], new Map([[9, BILL_REF]]));
    assert.equal(item?.message, 'Chuyến P2-R85-B đã bị hủy');
  });
});
