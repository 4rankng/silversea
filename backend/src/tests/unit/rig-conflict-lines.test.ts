// DSP-03 (SS29) — "Conflict confirmation gives only an internal lot code":
// the rig busy copy listed the internal code alone ("Lô SHP-2611-01039 ×5
// lần" — one lot's five container rows repeated, no Bill/Booking, no
// customer, no window a dispatcher could decide against). One line per
// DISTINCT conflict now carries ngày-giờ + số Bill/Booking + khách,
// identical claims collapse. PM 30/11 v2 Câu 5 SUPERSEDES DSP-03's
// «Lô <Bill> (<mã nội bộ>)» face: cảnh báo trùng lịch KHÔNG bao giờ mang
// mã nội bộ (TRP-*, SHP-*) — định danh = Số Bill/Booking + khung giờ.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  busyRigWarnMessage,
  describeRigConflicts,
  rigConflictBusyMessage,
  rigConflictRefLabel,
  rigConflictRefsClause,
  rigConflictSlotDate,
  sameLotRigConflictWarnMessage,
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

/** The QA 30/11 busy-holder shape: one container trip of lot QA-R29-NEXT5
 *  (SHP-2611-01039), claimed window 17:27–19:27 on 30-11. Three of these
 *  (distinct tripIds, one lot, one window) must read ONE line. */
const holderTrip = (overrides: Partial<RigConflictTripRef> & { tripId: number }): RigConflictTripRef => ({
  tripCode: `TRP-${overrides.tripId}`,
  plannedStartAt: '2026-11-30 17:27',
  plannedEndAt: '2026-11-30 19:27',
  shipmentId: 39,
  shipmentCode: 'SHP-2611-01039',
  blNumber: 'QA-R29-NEXT5',
  bookingRef: null,
  customerName: 'Long Minh',
  ...overrides,
});

describe('rigConflictRefLabel — PM 30/11 v2: Số Bill/Booking only, never an internal code', () => {
  test('Bill renders as "Lô <bill>" — no code parens', () => {
    assert.equal(rigConflictRefLabel(holder()), 'Lô BL-QA-BIZ29-A');
    assert.ok(!/SHP-|TRP-/.test(rigConflictRefLabel(holder())));
  });
  test('a lot without a business reference falls back to the numeric id, never the internal code', () => {
    assert.equal(rigConflictRefLabel(holder({ blNumber: null, bookingRef: null })), 'Lô #39');
  });
  test('bookingRef backs the bill when no BL exists', () => {
    assert.equal(rigConflictRefLabel(holder({ blNumber: null, bookingRef: 'BK-77' })), 'Lô BK-77');
  });
  test('no bill and no id renders the last-resort face, still no code', () => {
    assert.equal(rigConflictRefLabel(holder({ blNumber: null, bookingRef: null, shipmentId: undefined })), 'Lô #?');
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
    assert.match(line, /Lô BL-QA-BIZ29-A/);
    assert.ok(!/SHP-|TRP-/.test(line), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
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

describe('rigConflictRefsClause — the ": <lines>" clause under any variant prefix', () => {
  test('renders ": <line>" when a conflict names itself, and "" never a dangling colon', () => {
    assert.equal(rigConflictRefsClause([holder()]), `: ${describeRigConflicts([holder()], [])}`);
    assert.equal(rigConflictRefsClause([]), '');
    assert.equal(rigConflictRefsClause([], []), '');
    assert.ok(!rigConflictBusyMessage('15H-061.14', [], []).includes(':'), 'empty conflict set keeps the colon out of the busy copy too');
  });
});

describe('sameLotRigConflictWarnMessage — the "container khác của lô này" variant carries the lines', () => {
  test('five container rows of one lot: one line with Bill, customer and window, never ×5', () => {
    const message = sameLotRigConflictWarnMessage('Đầu xe 15H-061.14', [holder(), holder(), holder(), holder(), holder()]);
    assert.ok(message.startsWith('Đầu xe 15H-061.14 đã được gán cho container khác của lô này trong khung giờ trùng lặp: '));
    assert.ok(message.endsWith('. Vẫn lưu?'));
    assert.equal(message.split('\n').length, 1, 'gộp trùng — one line, never ×5');
    assert.match(message, /Lô BL-QA-BIZ29-A/);
    assert.ok(!/SHP-|TRP-/.test(message), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
    assert.match(message, /BIZ29 Trading/);
    assert.match(message, /07:00 30-11–09:00 30-11/);
  });

  test('the availability-gate opener ("Xe đầu kéo") rides the same line law', () => {
    const rows = [holder(), holder({ shipmentId: 40, shipmentCode: 'SHP-2611-01040', blNumber: 'BL-QA-BIZ29-B' })];
    const message = sameLotRigConflictWarnMessage('Xe đầu kéo', rows);
    assert.ok(message.startsWith('Xe đầu kéo đã được gán cho container khác của lô này trong khung giờ trùng lặp: '));
    const lines = message.split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0]!, /BL-QA-BIZ29-A/);
    assert.match(lines[1]!, /BL-QA-BIZ29-B/);
    assert.ok(message.endsWith('. Vẫn lưu?'));
  });

  test('an unreadable holder set drops the colon but keeps the verbatim warn tail', () => {
    assert.equal(
      sameLotRigConflictWarnMessage('Đầu xe 15H-061.14', []),
      'Đầu xe 15H-061.14 đã được gán cho container khác của lô này trong khung giờ trùng lặp. Vẫn lưu?',
    );
  });
});

describe('DSP-03 retest 29/11 — segment law and the driver offset strings', () => {
  test('one line reads «Lô <Bill> · <khách> · <ngày-giờ>» segments in order (PM 30/11 v2 — no code segment)', () => {
    assert.equal(
      describeRigConflicts([holder()], []),
      'Lô BL-QA-BIZ29-A · BIZ29 Trading · 07:00 30-11–09:00 30-11',
    );
  });

  test('postgres-js timestamptz strings ("… 00:00:00+00") parse — the missing-ngày-giờ hole of #12668', () => {
    // The driver spells timestamptz with a 2-digit offset; `new Date`
    // rejects "+00" outright, so every scanned holder silently lost its
    // window ("Lô … · Khách" with no ngày-giờ) and same-lot rows with
    // DIFFERENT windows collapsed into one line (empty parse = empty key).
    assert.equal(
      rigConflictSlotDate('2026-11-30 00:00:00+00')?.toISOString(),
      '2026-11-30T00:00:00.000Z',
    );
    const line = describeRigConflicts(
      [holder({ slotAt: '2026-11-30 00:00:00+00', slotEndAt: '2026-11-30 02:00:00+00' })],
      [],
    );
    assert.equal(line, 'Lô BL-QA-BIZ29-A · BIZ29 Trading · 07:00 30-11–09:00 30-11');
    const split = describeRigConflicts(
      [
        holder({ slotAt: '2026-11-30 00:00:00+00', slotEndAt: '2026-11-30 02:00:00+00' }),
        holder({ slotAt: '2026-11-30 07:00:00+00', slotEndAt: '2026-11-30 09:00:00+00' }),
      ],
      [],
    );
    assert.equal(split.split('\n').length, 2, 'different windows never collapse into one line');
  });

  test('the "+HHMM"/"Z"/naive shapes keep their anchors', () => {
    assert.equal(rigConflictSlotDate('2026-11-30 00:00:00+0000')?.toISOString(), '2026-11-30T00:00:00.000Z');
    assert.equal(rigConflictSlotDate('2026-11-30T07:00:00Z')?.toISOString(), '2026-11-30T07:00:00.000Z');
    assert.equal(rigConflictSlotDate('2026-11-30T07:00:00+07:00')?.toISOString(), '2026-11-30T00:00:00.000Z');
    // Naive wall time is already Asia/Ho_Chi_Minh — anchored there.
    assert.equal(rigConflictSlotDate('2026-11-30 07:00')?.toISOString(), '2026-11-30T00:00:00.000Z');
    assert.equal(rigConflictSlotDate('garbage'), null);
    assert.equal(rigConflictSlotDate('2026-13-99 25:99'), null);
  });
});

describe('busyRigWarnMessage — the "đang bận" variant carries the lines too', () => {
  test('the holding trip renders under the busy reason; empty refs keep the bare sentence', () => {
    const msg = busyRigWarnMessage('15H-061.14', [holder()], []);
    assert.ok(msg.startsWith('Đầu xe 15H-061.14 đang bận thực hiện lệnh chưa hoàn tất: '));
    assert.ok(msg.endsWith('. Vẫn lưu?'));
    assert.match(msg, /BL-QA-BIZ29-A/);
    assert.match(msg, /BIZ29 Trading/);
    assert.match(msg, /07:00 30-11–09:00 30-11/);
    assert.equal(
      busyRigWarnMessage('15H-061.14'),
      'Đầu xe 15H-061.14 đang bận thực hiện lệnh chưa hoàn tất. Vẫn lưu?',
    );
  });

  test('three plan-row holders of ONE lot and window collapse to one line — never ×3', () => {
    const claim = holder({
      blNumber: 'QA-R29-NEXT5',
      customerName: 'Long Minh',
      slotAt: '2026-11-30 17:27',
      slotEndAt: '2026-11-30 19:27',
    });
    const msg = busyRigWarnMessage('15H-061.14', [claim, claim, claim], []);
    assert.equal(msg.split('\n').length, 1, 'gộp trùng — one line, never ×3');
    assert.equal(
      msg,
      'Đầu xe 15H-061.14 đang bận thực hiện lệnh chưa hoàn tất: Lô QA-R29-NEXT5 · Long Minh · 17:27 30-11–19:27 30-11. Vẫn lưu?',
    );
  });

  test('three container TRIPS of ONE lot and window collapse to one line — the QA busy shape, never ×3', () => {
    const needle = 'Lô QA-R29-NEXT5 · Long Minh · 17:27 30-11–19:27 30-11';
    const msg = busyRigWarnMessage('15H-061.14', [], [
      holderTrip({ tripId: 3 }),
      holderTrip({ tripId: 4 }),
      holderTrip({ tripId: 6 }),
    ]);
    assert.equal(
      msg,
      `Đầu xe 15H-061.14 đang bận thực hiện lệnh chưa hoàn tất: ${needle}. Vẫn lưu?`,
    );
    assert.equal(msg.split(needle).length - 1, 1, 'the lot line appears exactly once');
    assert.equal(msg.split('\n').length, 1);
  });

  test('the QA six-claim list (four distinct lots, one lot ×3 interleaved) reads four lines', () => {
    const msg = busyRigWarnMessage('15H-061.14', [], [
      holderTrip({ tripId: 1, blNumber: 'QA-R29-ALPHA', shipmentCode: 'SHP-2611-01036', shipmentId: 36 }),
      holderTrip({ tripId: 2, blNumber: 'QA-R29-BETA', shipmentCode: 'SHP-2611-01037', shipmentId: 37 }),
      holderTrip({ tripId: 3 }),
      holderTrip({ tripId: 4 }),
      holderTrip({ tripId: 5, blNumber: 'QA-R29-GAMMA', shipmentCode: 'SHP-2611-01040', shipmentId: 40 }),
      holderTrip({ tripId: 6 }),
    ]);
    const lines = msg.split('\n');
    assert.equal(lines.length, 4, '6 claims / 4 distinct lots → 4 lines, first-occurrence order kept');
    assert.match(lines[0]!, /QA-R29-ALPHA/);
    assert.match(lines[1]!, /QA-R29-BETA/);
    assert.match(lines[2]!, /QA-R29-NEXT5/);
    assert.match(lines[3]!, /QA-R29-GAMMA/);
    assert.equal(msg.split('QA-R29-NEXT5').length - 1, 1, 'the repeated lot reads exactly once');
  });

  test('different windows of the same lot still read separate lines in the busy variant', () => {
    const msg = busyRigWarnMessage('15H-061.14', [], [
      holderTrip({ tripId: 3 }),
      holderTrip({ tripId: 4, plannedStartAt: '2026-11-30 13:00', plannedEndAt: '2026-11-30 15:00' }),
    ]);
    assert.equal(msg.split('\n').length, 2, 'window riêng vẫn tách dòng');
    assert.match(msg, /17:27 30-11–19:27 30-11/);
    assert.match(msg, /13:00 30-11–15:00 30-11/);
  });
});
