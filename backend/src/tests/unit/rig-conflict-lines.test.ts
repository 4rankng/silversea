// DSP-03 (SS29) — "Conflict confirmation gives only an internal lot code":
// the rig busy copy listed the internal code alone ("Lô SHP-2611-01039 ×5
// lần" — one lot's five container rows repeated, no Bill/Booking, no
// customer, no window a dispatcher could decide against). One line per
// DISTINCT conflict now carries ngày-giờ + số Bill/Booking + khách, the
// internal code stays as secondary detail, identical claims collapse.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  describeRigConflicts,
  rigConflictRefLabel,
  type RigConflictRowRef,
  type RigConflictTripRef,
} from '../../services/trip-pair-rules.service';

const holder = (overrides: Partial<RigConflictRowRef> = {}): RigConflictRowRef => ({
  shipmentId: 39,
  shipmentCode: 'SHP-2611-01039',
  blNumber: 'BL-QA-BIZ29-A',
  bookingRef: null,
  slotAt: '2026-11-30 07:00',
  slotEndAt: '2026-11-30 09:00',
  customerName: 'BIZ29 Trading',
  ...overrides,
});

describe('rigConflictRefLabel — business reference first, internal code secondary', () => {
  test('Bill + internal code read as "Lô <bill> (<internal>)"', () => {
    assert.equal(rigConflictRefLabel(holder()), 'Lô BL-QA-BIZ29-A (SHP-2611-01039)');
  });
  test('a lot without a business reference falls back to the internal code', () => {
    assert.equal(rigConflictRefLabel(holder({ blNumber: null, bookingRef: null })), 'Lô SHP-2611-01039');
  });
  test('bookingRef backs the bill when no BL exists', () => {
    assert.equal(rigConflictRefLabel(holder({ blNumber: null, bookingRef: 'BK-77' })), 'Lô BK-77 (SHP-2611-01039)');
  });
});

describe('describeRigConflicts — one line per distinct conflict, duplicates collapsed', () => {
  test('five container rows of ONE lot collapse to one line carrying bill, customer and window', () => {
    const message = describeRigConflicts(
      [holder(), holder(), holder(), holder(), holder()],
      [],
    );
    assert.equal(message.split('\n').length, 1, 'gộp trùng — one line, never ×5');
    const line = message;
    assert.match(line, /Lô BL-QA-BIZ29-A \(SHP-2611-01039\)/);
    assert.match(line, /BIZ29 Trading/);
    assert.match(line, /07:00 30-11–09:00 30-11/);
  });

  test('five DISTINCT lots list five lines, each with its own Bill', () => {
    const rows = Array.from({ length: 5 }, (_, index) => holder({
      shipmentId: 100 + index,
      shipmentCode: `SHP-2611-0104${index}`,
      blNumber: `BL-QA-BIZ29-${index}`,
    }));
    const message = describeRigConflicts(rows, []);
    const lines = message.split('\n');
    assert.equal(lines.length, 5);
    for (let index = 0; index < 5; index += 1) {
      assert.match(lines[index]!, new RegExp(`BL-QA-BIZ29-${index}`));
    }
  });

  test('different windows of the same lot stay separate lines (not duplicates)', () => {
    const message = describeRigConflicts(
      [holder(), holder({ slotAt: '2026-11-30 13:00', slotEndAt: '2026-11-30 15:00' })],
      [],
    );
    assert.equal(message.split('\n').length, 2);
  });

  test('SIL-1032 kept: a trip claiming a lot the plan rows already name is dropped', () => {
    const trip: RigConflictTripRef = {
      tripId: 563,
      tripCode: 'TRP-1',
      plannedStartAt: '2026-11-30 07:00',
      plannedEndAt: '2026-11-30 09:00',
      shipmentId: 39,
      shipmentCode: 'SHP-2611-01039',
      blNumber: 'BL-QA-BIZ29-A',
      bookingRef: null,
      customerName: 'BIZ29 Trading',
    };
    const message = describeRigConflicts([holder()], [trip]);
    assert.equal(message.split('\n').length, 1);
    assert.equal(message.split('BL-QA-BIZ29-A').length - 1, 1);
  });
});
