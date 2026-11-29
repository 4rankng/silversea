import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  enrichTripNotificationMessage,
  tripNotificationPlate,
  tripReferencePhrase,
} from '../../lib/business-keys';

// SIL-1296 (id 1596) — the two remaining reference gaps in trip-notification
// bodies, pinned as one display law:
//   1. emit-side own-trip plate gap: every lifecycle emitter carried only
//      externalPlateNumber, so an OWN trip's body fell to the bare sentence
//      although its biển số lives on trucks.license_plate;
//   2. read-time enrichment: rows stored before the emit fix (or under the
//      plate gap) must name the trip at display time without rewriting
//      history. The enriched output must be phrased exactly like the
//      composer's three forms — 'Chuyến <bill> <verb>', 'Chuyến của xe
//      <biển số> <verb>', bare — so display law §8 (frontend
//      stripInternalCodes) never has an internal code left to strip.

describe('tripNotificationPlate — emit-side own-trip plate chain (SIL-1296)', () => {
  it('prefers the external-carrier plate snapshot when the trip carries one', () => {
    assert.equal(
      tripNotificationPlate({ externalPlateNumber: '29H-456.78', truckPlate: '51H-123.45' }),
      '29H-456.78',
    );
  });

  it('falls back to the own-fleet biển số behind truckId', () => {
    assert.equal(
      tripNotificationPlate({ externalPlateNumber: null, truckPlate: '51H-123.45' }),
      '51H-123.45',
    );
    assert.equal(tripNotificationPlate({ truckPlate: '51H-123.45' }), '51H-123.45');
  });

  it('ignores blank snapshots and answers null when the trip names no vehicle', () => {
    assert.equal(
      tripNotificationPlate({ externalPlateNumber: '   ', truckPlate: ' 51H-123.45 ' }),
      '51H-123.45',
    );
    assert.equal(tripNotificationPlate({ externalPlateNumber: '  ', truckPlate: null }), null);
    assert.equal(tripNotificationPlate({}), null);
  });
});

describe('tripReferencePhrase — composer vocabulary (SIL-1296)', () => {
  it('uses the Bill/Booking first and the "của xe" form for a plate', () => {
    assert.equal(tripReferencePhrase('P2-R85-B', '51H-123.45'), 'P2-R85-B');
    assert.equal(tripReferencePhrase(null, '51H-123.45'), 'của xe 51H-123.45');
    assert.equal(tripReferencePhrase('   ', null), null);
  });
});

describe('enrichTripNotificationMessage — read-time reference (SIL-1296)', () => {
  it('takes the internal trip code out of legacy bodies in favor of the Bill/Booking', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202609-0001 đã bị hủy', 'P2-R85-B', null),
      'Chuyến P2-R85-B đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202606-0042 đã được điều xe', 'BL-26-01', null),
      'Chuyến BL-26-01 đã được điều xe',
    );
  });

  it('names the biển số when the trip carries no Bill/Booking', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202609-0001 đã bị hủy', null, '51H-123.45'),
      'Chuyến của xe 51H-123.45 đã bị hủy',
    );
  });

  it('slots the reference into the bare plate-gap sentences', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến đã bị hủy', 'P2-R85-B', '51H-123.45'),
      'Chuyến P2-R85-B đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến đã được điều phối', null, '29H-456.78'),
      'Chuyến của xe 29H-456.78 đã được điều phối',
    );
  });

  it('leaves a body that already names the trip untouched', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến P2-R85-B đã bị hủy', 'P2-R85-B', null),
      'Chuyến P2-R85-B đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến của xe 51H-123.45 đã bị hủy', null, '51H-123.45'),
      'Chuyến của xe 51H-123.45 đã bị hủy',
    );
    // A "của xe" body names a vehicle even when the catalog plate has since
    // changed — the stored history is display truth, never rewritten.
    assert.equal(
      enrichTripNotificationMessage('Chuyến của xe 29H-456.78 đã bị hủy', null, '51H-123.45'),
      'Chuyến của xe 29H-456.78 đã bị hủy',
    );
  });

  it('never fabricates a reference the trip does not carry', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202609-0001 đã bị hủy', null, null),
      'Chuyến TRP-202609-0001 đã bị hủy',
    );
    assert.equal(enrichTripNotificationMessage('Chuyến đã bị hủy', '   ', '  '), 'Chuyến đã bị hủy');
  });

  it('leaves non-"Chuyến" bodies alone', () => {
    assert.equal(
      enrichTripNotificationMessage('Bạn có lệnh điều xe mới', 'P2-R85-B', null),
      'Bạn có lệnh điều xe mới',
    );
  });

  it('is idempotent — a second read pass changes nothing', () => {
    for (const [body, bill, plate] of [
      ['Chuyến TRP-202609-0001 đã bị hủy', 'P2-R85-B', null],
      ['Chuyến TRP-202609-0001 đã bị hủy', null, '51H-123.45'],
      ['Chuyến đã được điều phối', 'BL-26-01', '29H-456.78'],
    ] as const) {
      const once = enrichTripNotificationMessage(body, bill, plate);
      assert.equal(enrichTripNotificationMessage(once, bill, plate), once);
    }
  });
});
