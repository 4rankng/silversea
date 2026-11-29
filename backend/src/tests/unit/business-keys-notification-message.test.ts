import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tripEventNotificationMessage } from '../../lib/business-keys';

// SIL-1331 (id 1641) — a trip-lifecycle notification must identify the work
// it talks about: the lot ("mã lô") AND the vehicle ("biển số") ride the body
// whenever the trip carries them (QA 29/11: "mỗi dòng có mã lô + biển số" —
// the pair is what separates three identical 'Chuyến đã hủy' rows). Names are
// business keys only per display law §8: số Bill/Booking + biển số, never the
// internal SHP-*/TRP-* codes.

describe('tripEventNotificationMessage — mã lô + biển số (SIL-1331)', () => {
  it('names the lot by số Bill and the vehicle when both exist', () => {
    assert.equal(
      tripEventNotificationMessage('đã bị hủy', { lotBlNumber: 'BL-QA-BIZ29-A', truckPlate: '51H-123.45' }),
      'Chuyến lô BL-QA-BIZ29-A của xe 51H-123.45 đã bị hủy',
    );
  });

  it('falls back to số Booking for the lot reference', () => {
    assert.equal(
      tripEventNotificationMessage('đã được tạo', { lotBookingRef: 'QA-BIZ29-FCL', externalPlateNumber: '29H-456.78' }),
      'Chuyến lô QA-BIZ29-FCL của xe 29H-456.78 đã được tạo',
    );
  });

  it('renders every reference the trip carries and drops the rest', () => {
    assert.equal(
      tripEventNotificationMessage('đã bị hủy', { lotBlNumber: ' BL-QA-BIZ29-A ' }),
      'Chuyến lô BL-QA-BIZ29-A đã bị hủy',
    );
    assert.equal(
      tripEventNotificationMessage('đã hoàn thành', { customerReference: 'QA-BOOK-1', truckPlate: '51H-123.45' }),
      'Chuyến QA-BOOK-1 của xe 51H-123.45 đã hoàn thành',
    );
    assert.equal(
      tripEventNotificationMessage('đã bị hủy', { customerReference: 'P2-R85-B' }),
      'Chuyến P2-R85-B đã bị hủy',
    );
    assert.equal(
      tripEventNotificationMessage('đã được điều phối', { truckPlate: '29H-456.78' }),
      'Chuyến của xe 29H-456.78 đã được điều phối',
    );
  });

  it('names the lot over the trip-level customer reference', () => {
    assert.equal(
      tripEventNotificationMessage('đã bị hủy', {
        lotBlNumber: 'BL-QA-BIZ29-A', customerReference: 'PO-77', truckPlate: '51H-123.45',
      }),
      'Chuyến lô BL-QA-BIZ29-A của xe 51H-123.45 đã bị hủy',
    );
  });

  it('keeps the bare sentence when the trip carries no reference', () => {
    assert.equal(tripEventNotificationMessage('đã bị hủy', {}), 'Chuyến đã bị hủy');
    assert.equal(
      tripEventNotificationMessage('đã bị hủy', {
        lotBlNumber: '   ', lotBookingRef: null, customerReference: '  ', externalPlateNumber: ' ', truckPlate: null,
      }),
      'Chuyến đã bị hủy',
    );
  });
});
