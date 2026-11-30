/**
 * SIL-1351 — Cảnh báo trùng xe chỉ nêu biển số đầu xe, thiếu moóc/tài xế/chuyến
 * (KB Ch.3 §3.3.4).
 *
 * Root cause: both overlap warns identified the holding rig by its tractor
 * plate alone (the weak same-day tier) or by nothing at all (the
 * clamp-forming Kẹp warn on POST /api/shipments/:id/dispatch was a bare
 * constant). The dispatcher confirming a shared rig had to guess which
 * moóc/tài xế and which chuyến/lô already held the truck.
 *
 * Fix: one identity clause builder (rigHolderIdentityClause behind
 * sameDayRigOverlapWarnMessage / kepFormingOverlapWarnMessage) naming đầu xe,
 * moóc, tài xế and the chuyến + lô + ngày of every holding claim. The tiers'
 * contracts stay untouched: the weak tier keeps its '(không trùng giờ chạy)'
 * signature, the Kẹp warn keeps its explanation, both keep the family's
 * soft-warning 'Vẫn lưu?' ending and the RIG_OVERLAP_COMPLETED confirm code.
 * The identity-less KEP_FORMING_OVERLAP_WARN_MESSAGE remains only as the
 * fallback for an unreadable holder row. The nullable fields degrade
 * gracefully — an unknown part is omitted, never printed as null/empty.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  kepFormingOverlapWarnMessage,
  sameDayRigOverlapWarnMessage,
} from '../../services/trip-pair-rules.service';
import type { RigHolderClaim } from '../../services/trip-pair-rules.service';

const here = path.dirname(fileURLToPath(import.meta.url));
const availabilitySource = readFileSync(
  path.join(here, '../../services/dispatch-resource-availability.service.ts'),
  'utf8',
);
const planSource = readFileSync(
  path.join(here, '../../services/dispatch-planning-detail-plan.service.ts'),
  'utf8',
);

const fullClaim: RigHolderClaim = {
  plate: '15H-209.51',
  trailerPlate: '15RM-077.01',
  driverName: 'Phí Xuân Hoàn',
  tripCode: 'TRP-202611-0488',
  lotCode: 'P2-R9-QA',
  shipmentId: 42,
  day: '2026-11-29',
};

describe('SIL-1351 — the rig-holder identity clause names the rig + lot + ngày (PM 30/11 v2 — no internal codes)', () => {
  it('a full claim names đầu xe, moóc, tài xế and the lot + ngày', () => {
    const message = sameDayRigOverlapWarnMessage([fullClaim]);
    assert.match(message, /Đầu xe 15H-209\.51/);
    assert.match(message, /\(moóc 15RM-077\.01, tài xế Phí Xuân Hoàn\)/);
    assert.match(message, /đang chạy Lô #42 ngày 29\/11/);
    assert.ok(!/SHP-|TRP-/.test(message), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
    assert.match(message, /Vẫn lưu\?$/);
  });

  // SIL-1426 (SS29-007) business-reference law + PM 30/11 v2 Câu 5: «Lô
  // <Bill>» first, the claimed window in place of the bare day label, and
  // the internal code never — QA-R14's «Lô SHP-2611-01133» alone can never
  // return when the lot carries a Số Bill/Booking.
  it('a claim with a business reference + window renders Bill/Booking and the claimed hours', () => {
    const message = sameDayRigOverlapWarnMessage([{
      plate: '15H-061.14',
      trailerPlate: null,
      driverName: null,
      tripCode: 'TRP-202611-0900',
      lotCode: 'SHP-2611-01133',
      blNumber: 'BL-QA-BIZ29-A',
      slotStart: '2026-11-29T08:00:00+07:00',
      slotEnd: '2026-11-29T10:00:00+07:00',
      day: '2026-11-29',
    }]);
    assert.match(message, /Lô BL-QA-BIZ29-A/);
    assert.ok(!/SHP-|TRP-/.test(message), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
    assert.ok(!/ngày 29\/11/.test(message), 'the window replaces the bare day label');
    assert.ok(/08:00/.test(message) && /10:00/.test(message), 'the claimed window prints both hours');
    assert.match(message, /\(không trùng giờ chạy\)\. Vẫn lưu\?$/);
  });

  it('bookingRef backs the bill when no BL exists', () => {
    const message = sameDayRigOverlapWarnMessage([{
      plate: '15H-061.14',
      trailerPlate: null,
      driverName: null,
      tripCode: null,
      lotCode: 'SHP-2611-01133',
      blNumber: null,
      bookingRef: 'BK-77',
      day: '2026-11-29',
    }]);
    assert.match(message, /Lô BK-77/);
    assert.ok(!/SHP-|TRP-/.test(message), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
    assert.match(message, /ngày 29\/11/, 'no window → the day label still prints');
  });

  it('the weak-tier copy keeps the (không trùng giờ chạy) signature', () => {
    const message = sameDayRigOverlapWarnMessage([fullClaim]);
    assert.match(message, /\(không trùng giờ chạy\)\. Vẫn lưu\?$/);
  });

  it('the Kẹp copy keeps the shared-rig explanation on the same identity clause', () => {
    const message = kepFormingOverlapWarnMessage(fullClaim);
    assert.match(
      message,
      /^Đầu xe 15H-209\.51 \(moóc 15RM-077\.01, tài xế Phí Xuân Hoàn\) đang chạy Lô #42 ngày 29\/11 — ghép Kẹp sẽ dùng chung xe này\. Vẫn lưu\?$/,
    );
    assert.ok(!/SHP-|TRP-/.test(message), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
  });

  it('nullable identity parts are omitted, never printed as null or empty', () => {
    const message = sameDayRigOverlapWarnMessage([{
      plate: '15H-052.82',
      trailerPlate: null,
      driverName: null,
      tripCode: null,
      lotCode: null,
      day: null,
    }]);
    assert.equal(message, 'Đầu xe 15H-052.82 (không trùng giờ chạy). Vẫn lưu?');
  });

  it('a trip-code-only claim reads the rig + ngày — never the trip code (PM 30/11 v2)', () => {
    const message = sameDayRigOverlapWarnMessage([{
      plate: '15E-016.26',
      trailerPlate: null,
      driverName: null,
      tripCode: 'TRP-202611-0001',
      lotCode: null,
      day: '2026-11-28',
    }]);
    assert.match(message, /đang chạy ngày 28\/11 \(không trùng giờ chạy\)\. Vẫn lưu\?/);
    assert.ok(!/SHP-|TRP-/.test(message), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
  });

  it('a lot-code-only claim NEVER names the internal code — the lot part drops (PM 30/11 v2)', () => {
    const message = sameDayRigOverlapWarnMessage([{
      plate: '15E-016.26',
      trailerPlate: null,
      driverName: null,
      tripCode: null,
      lotCode: 'SHP-2611-00671',
      day: '2026-11-28',
    }]);
    assert.match(message, /đang chạy ngày 28\/11 \(không trùng giờ chạy\)\. Vẫn lưu\?/);
    assert.ok(!/SHP-|TRP-/.test(message), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
  });

  it('multiple same-day holders each get their clause, joined, one shared signature', () => {
    const message = sameDayRigOverlapWarnMessage([
      fullClaim,
      { plate: '15H-209.51', trailerPlate: '15RM-099.02', driverName: 'Trần Văn B', tripCode: 'TRP-202611-0500', lotCode: 'SHP-2611-00700', day: '2026-11-29' },
    ]);
    assert.match(message, /Đầu xe 15H-209\.51 \(moóc 15RM-077\.01, tài xế Phí Xuân Hoàn\).*; Đầu xe 15H-209\.51 \(moóc 15RM-099\.02, tài xế Trần Văn B\)/);
    assert.equal([...message.matchAll(/không trùng giờ chạy/g)].length, 1);
    assert.match(message, /Vẫn lưu\?$/);
  });
});

describe('SIL-1351 — the weak tier feeds the builder from the claim query', () => {
  it('the same-day claim query selects trip code, driver, moóc, lot code and the business references + window', () => {
    const tierStart = planSource.indexOf('const sameDayTripClaims = await tx.select({');
    assert.ok(tierStart > 0, 'the weak-tier claim query exists');
    const block = planSource.slice(tierStart, planSource.indexOf('if (sameDayTripClaims.length > 0)', tierStart));
    assert.match(block, /tripCode: s\.trips\.tripCode/);
    assert.match(block, /driverName: s\.drivers\.name/);
    assert.match(block, /trailerPlate: s\.trailers\.licensePlate/);
    assert.match(block, /truckTrailerPlate: s\.trucks\.truckTrailerPlate|truckTrailerPlate: s\.trucks\.trailerPlateNumber/);
    assert.match(block, /lotCode: s\.shipments\.shipmentCode/);
    assert.match(block, /blNumber: s\.shipments\.blNumber/);
    assert.match(block, /bookingRef: s\.shipments\.bookingRef/);
    assert.match(block, /shipmentId: s\.shipments\.id/);
    assert.match(block, /plannedStartAt: s\.trips\.plannedStartAt/);
    assert.match(block, /plannedEndAt: s\.trips\.plannedEndAt/);
    assert.match(block, /leftJoin\(s\.drivers, eq\(s\.drivers\.id, s\.trips\.driverId\)\)/);
    assert.match(block, /leftJoin\(s\.trailers, eq\(s\.trailers\.id, s\.trips\.trailerId\)\)/);
  });

  it('the throw rides sameDayRigOverlapWarnMessage with the moóc fallback order and the refs + window', () => {
    const throwStart = planSource.indexOf('if (sameDayTripClaims.length > 0)');
    const throwBlock = planSource.slice(throwStart, planSource.indexOf("code: 'RIG_OVERLAP_COMPLETED'", throwStart));
    assert.match(throwBlock, /sameDayRigOverlapWarnMessage\(sameDayTripClaims\.map/);
    assert.match(throwBlock, /trailerPlate: claim\.trailerPlate \?\? claim\.truckTrailerPlate \?\? null/);
    assert.match(throwBlock, /blNumber: claim\.blNumber \?\? null/);
    assert.match(throwBlock, /bookingRef: claim\.bookingRef \?\? null/);
    assert.match(throwBlock, /slotStart: claim\.plannedStartAt \?\? null/);
    assert.match(throwBlock, /slotEnd: claim\.plannedEndAt \?\? null/);
    assert.match(throwBlock, /day: localDateInBusinessZone\(windowStart\)/);
  });
});

describe('SIL-1351 — the Kẹp forming warn carries the holder identity', () => {
  it('the gate loads the holder claim and builds the message, constant as fallback', () => {
    const gateStart = availabilitySource.indexOf('if (kepFormingWarn && args.rigOverlapCompletedConfirmed !== true)');
    assert.ok(gateStart > 0, 'the kepFormingWarn gate exists');
    const gateBlock = availabilitySource.slice(gateStart, availabilitySource.indexOf('}', availabilitySource.indexOf('code: \'RIG_OVERLAP_COMPLETED\'', gateStart)));
    assert.match(gateBlock, /await loadRigHolderClaim\(tx, kepFormingHolderTripId\)/);
    assert.match(gateBlock, /kepFormingOverlapWarnMessage\(holderClaim\)/);
    assert.match(gateBlock, /KEP_FORMING_OVERLAP_WARN_MESSAGE/);
    assert.match(gateBlock, /code: 'RIG_OVERLAP_COMPLETED'/);
  });

  it('the carved holder trip id is captured before blocking is cleared', () => {
    const captureIdx = availabilitySource.indexOf('kepFormingHolderTripId = blocking[0]!.id;');
    const clearIdx = availabilitySource.indexOf('blocking = [];', captureIdx);
    assert.ok(captureIdx > 0 && clearIdx > captureIdx, 'the holder id lands before the carve clears blocking');
  });

  it('the loader prefers the trip trailer over the tractor-declared moóc', () => {
    const loaderStart = availabilitySource.indexOf('async function loadRigHolderClaim(');
    const loaderBlock = availabilitySource.slice(loaderStart, availabilitySource.indexOf('day: row.plannedStartAt != null', loaderStart));
    assert.match(loaderBlock, /trailerPlate: row\.trailerPlate \?\? row\.truckTrailerPlate \?\? null/);
    assert.match(loaderBlock, /leftJoin\(s\.trailers, eq\(s\.trailers\.id, s\.trips\.trailerId\)\)/);
    assert.match(loaderBlock, /leftJoin\(s\.drivers, eq\(s\.drivers\.id, s\.trips\.driverId\)\)/);
    assert.match(loaderBlock, /leftJoin\(s\.shipments, eq\(s\.shipments\.id, s\.shipmentFulfillments\.shipmentId\)\)/);
  });
});
