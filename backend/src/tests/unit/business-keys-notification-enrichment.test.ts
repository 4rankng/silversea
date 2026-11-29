import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  enrichTripNotificationMessage,
  tripNotificationPlate,
  tripReferencePhrase,
} from '../../lib/business-keys';

// SIL-1296 (id 1596) / SIL-1331 (id 1641) — the two reference gaps in
// trip-notification bodies: (1) rows stored before the emit-side fixes carry
// bodies around the internal TRP-* code ("Chuyến TRP-202609-0001 đã bị hủy")
// that render context-free once the display layer strips the code; (2) the
// body never named BOTH identity keys QA retests by — "mỗi dòng có mã lô +
// biển số". On read, the trip's current lot + vehicle references take the
// code token's place — phrased exactly like the composer's forms
// ('Chuyến lô <bill/booking> của xe <biển số> <verb>' and its shorter arms)
// so display law §8 (frontend stripInternalCodes) never has an internal code
// left to strip.

describe('tripNotificationPlate — emit-side own-trip plate chain (SIL-1296)', () => {
  it('prefers the external-carrier plate snapshot when the trip carries one', () => {
    assert.equal(
      tripNotificationPlate({ externalPlateNumber: '29H-456.78', truckPlate: '51H-123.45' }),
      '29H-456.78',
    );
  });

  it('falls back to the own-fleet truck plate for an own trip', () => {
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

describe('tripReferencePhrase — composer vocabulary (SIL-1331)', () => {
  it('joins the lot ("mã lô") and the vehicle ("biển số") when both exist', () => {
    assert.equal(
      tripReferencePhrase({ lotBlNumber: 'BL-QA-BIZ29-A', truckPlate: '51H-123.45' }),
      'lô BL-QA-BIZ29-A của xe 51H-123.45',
    );
    assert.equal(
      tripReferencePhrase({ lotBookingRef: 'QA-BIZ29-FCL' }),
      'lô QA-BIZ29-FCL',
    );
    assert.equal(tripReferencePhrase({ truckPlate: '51H-123.45' }), 'của xe 51H-123.45');
  });

  it('uses the trip customer reference for a lot-less trip and the lot first otherwise', () => {
    assert.equal(tripReferencePhrase({ customerReference: 'P2-R85-B', truckPlate: '51H-123.45' }), 'P2-R85-B của xe 51H-123.45');
    assert.equal(tripReferencePhrase({ customerReference: 'P2-R85-B' }), 'P2-R85-B');
    assert.equal(
      tripReferencePhrase({ lotBlNumber: 'BL-QA-BIZ29-A', customerReference: 'PO-77' }),
      'lô BL-QA-BIZ29-A',
    );
    assert.equal(tripReferencePhrase({ lotBlNumber: '   ', customerReference: '  ' }), null);
  });
});

describe('enrichTripNotificationMessage — read-time reference (SIL-1296 / SIL-1331)', () => {
  it('takes the internal trip code out of legacy bodies in favor of mã lô + biển số', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202611-0408 đã bị hủy', {
        lotBlNumber: 'BL-QA-BIZ29-A', truckPlate: '51C-123.45',
      }),
      'Chuyến lô BL-QA-BIZ29-A của xe 51C-123.45 đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202606-0042 đã được điều xe', { lotBookingRef: 'QA-BIZ29-FCL' }),
      'Chuyến lô QA-BIZ29-FCL đã được điều xe',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202609-0001 đã bị hủy', { customerReference: 'P2-R85-B' }),
      'Chuyến P2-R85-B đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202609-0001 đã bị hủy', { truckPlate: '51H-123.45' }),
      'Chuyến của xe 51H-123.45 đã bị hủy',
    );
  });

  it('slots the full identity into the bare builder form', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến đã bị hủy', {
        lotBlNumber: 'BL-QA-BIZ29-A', customerReference: 'PO-77', truckPlate: '51H-123.45',
      }),
      'Chuyến lô BL-QA-BIZ29-A của xe 51H-123.45 đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến đã được điều phối', { truckPlate: '29H-456.78' }),
      'Chuyến của xe 29H-456.78 đã được điều phối',
    );
  });

  it('leaves bodies that already name the trip as stored', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến lô BL-QA-BIZ29-A của xe 51C-123.45 đã bị hủy', {
        lotBlNumber: 'BL-QA-BIZ29-A', truckPlate: '51C-123.45',
      }),
      'Chuyến lô BL-QA-BIZ29-A của xe 51C-123.45 đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến P2-R85-B đã bị hủy', { customerReference: 'P2-R85-B' }),
      'Chuyến P2-R85-B đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến của xe 51H-123.45 đã bị hủy', { truckPlate: '51H-123.45' }),
      'Chuyến của xe 51H-123.45 đã bị hủy',
    );
    // A "của xe" / "lô" body names its references even when the catalog has
    // since changed — the stored history is display truth, never rewritten.
    assert.equal(
      enrichTripNotificationMessage('Chuyến của xe 29H-456.78 đã bị hủy', {
        lotBlNumber: 'BL-QA-BIZ29-A', truckPlate: '51H-123.45',
      }),
      'Chuyến của xe 29H-456.78 đã bị hủy',
    );
    assert.equal(
      enrichTripNotificationMessage('Chuyến lô OLD-BILL đã bị hủy', {
        lotBlNumber: 'BL-QA-BIZ29-A', truckPlate: '51C-123.45',
      }),
      'Chuyến lô OLD-BILL đã bị hủy',
    );
  });

  it('keeps a body untouched when the trip carries no reference', () => {
    assert.equal(
      enrichTripNotificationMessage('Chuyến TRP-202609-0001 đã bị hủy', {}),
      'Chuyến TRP-202609-0001 đã bị hủy',
    );
    assert.equal(enrichTripNotificationMessage('Chuyến đã bị hủy', {}), 'Chuyến đã bị hủy');
  });
});
