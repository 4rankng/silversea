/**
 * Rig-slot law (QA 26/11): a COMPLETED trip still occupies its staged rig
 * slot — a second lot assigned onto that slot is a real double-booking. The
 * refusal is the HARD RIG_OVERLAP_FINISHED_TRIP tier: the copy explains the
 * collision and never ends in 'Vẫn lưu?', and no rig gate honors the confirm
 * flag for it (the old warn-once invitation was answered by the same 409 on
 * every confirm — the slot could never be written). The date-only day claims
 * and driver-only finished overlaps keep the family's confirmable contract
 * (RIG_OVERLAP_COMPLETED + '. Vẫn lưu?'), which the soft overlap suites
 * (SIL-1032 / SIL-1048) already pin.
 *
 * Owner ruling 10/12/2026 caps the finished slot at the holder's ACTUAL run —
 * `least(planned_end_at, completed_at)`: finishing early releases the
 * remainder of the staged window (the next lot may start the moment the truck
 * really came back), finishing late never extends the claim. Pinned here by
 * source-scan (same idiom as sil1032-same-day-soft-overlap) plus the shared
 * message helper directly — the gate bodies run on the integration path.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  finishedTripSlotBlockedMessage,
  RIG_OVERLAP_FINISHED_TRIP_CODE,
} from '../../services/trip-pair-rules.service';

const here = path.dirname(fileURLToPath(import.meta.url));
const serviceSource = (name: string) =>
  readFileSync(path.join(here, '../../services', name), 'utf8');

describe('Rig-slot law — a finished trip staged slot is a hard, non-overridable refusal', () => {
  it('the code stays outside the FE soft-confirm family', () => {
    assert.equal(RIG_OVERLAP_FINISHED_TRIP_CODE, 'RIG_OVERLAP_FINISHED_TRIP');
  });

  it('the hard copy explains the real double-booking and never invites a confirm', () => {
    const withPlate = finishedTripSlotBlockedMessage(2, '15H-052.82');
    assert.match(withPlate, /Đầu xe 15H-052\.82 có 2 chuyến đã hoàn thành trùng khung giờ phân công này/);
    assert.match(withPlate, /không thể ghi đè/);
    assert.match(withPlate, /Vui lòng chọn khung giờ phân công khác\.$/);
    assert.ok(!withPlate.includes('Vẫn lưu'), 'a hard refusal never offers the confirm');
    assert.match(finishedTripSlotBlockedMessage(1, null), /^Có 1 chuyến đã hoàn thành trùng khung giờ phân công này/);
  });

  it('the hard copy names its blockers through the line law (DSP-03 — no record-less refusal)', () => {
    const msg = finishedTripSlotBlockedMessage(1, '15H-052.82', [{
      tripId: 767,
      tripCode: 'TRP-202611-0041',
      plannedStartAt: new Date('2026-11-30T00:00:00Z'),
      plannedEndAt: new Date('2026-11-30T02:00:00Z'),
      shipmentId: 39,
      shipmentCode: 'SHP-2611-01039',
      blNumber: 'QA-R29-FIVE',
      bookingRef: null,
      customerName: 'Long Minh',
    }]);
    assert.match(msg, /phân công này: Lô QA-R29-FIVE · Long Minh · 07:00 30-11–09:00 30-11 — trùng lịch thực/);
    assert.ok(!/SHP-|TRP-/.test(msg), 'PM 30/11 v2 — không mã nội bộ trong câu cảnh báo');
  });

  it('every rig gate (availability, plan-row guard, trip guard) throws the hard slot tier', () => {
    for (const name of [
      'dispatch-resource-availability.service.ts',
      'dispatch-planning-detail-plan.service.ts',
      'dispatch-plan-conflict-scan.service.ts',
    ]) {
      const source = serviceSource(name);
      assert.ok(source.includes('RIG_OVERLAP_FINISHED_TRIP_CODE'), `${name} must throw the hard slot tier`);
      assert.ok(source.includes('finishedTripSlotBlockedMessage'), `${name} must use the shared hard copy`);
    }
    // The availability gate keys the hard tier on the truck/trailer identity
    // inline; the plate-scoped guards partition the finished holders on their
    // staged start before the confirm guard.
    assert.ok(
      serviceSource('dispatch-resource-availability.service.ts').includes('const rigSlotRows'),
      'the availability gate must split the finished overlap on the rig identity',
    );
    for (const name of [
      'dispatch-planning-detail-plan.service.ts',
      'dispatch-plan-conflict-scan.service.ts',
    ]) {
      assert.ok(
        serviceSource(name).includes('stagedFinishedConflicts'),
        `${name} must split the finished holders on their staged start`,
      );
    }
  });

  it('the date-only and driver-only finished overlaps keep the confirmable warn-once copy', () => {
    for (const name of [
      'dispatch-resource-availability.service.ts',
      'dispatch-planning-detail-plan.service.ts',
      'dispatch-plan-conflict-scan.service.ts',
    ]) {
      const source = serviceSource(name);
      assert.ok(
        source.includes('chuyến đã hoàn thành trùng khung giờ phân công này'),
        `${name} must keep the weak finished-claim tier's verbatim head`,
      );
      assert.ok(
        source.includes('. Vẫn lưu?'),
        `${name} must keep the confirmable tier for the weak finished claims`,
      );
      assert.ok(
        source.includes('rigConflictRefsClause'),
        `${name} must name the weak finished claims through the line law`,
      );
    }
    const availability = serviceSource('dispatch-resource-availability.service.ts');
    assert.match(
      availability,
      /const rigSlotRows = completedConflicts\.filter\(\(row\) =>\s*\n\s*\(args\.truckId != null && row\.truckId === args\.truckId\)/,
      'the hard tier keys on the truck/trailer identity, never on a driver-only match',
    );
  });

  it('every finished-slot scan caps the holder claim at its actual run (owner ruling 10/12/2026)', () => {
    // least(planned_end_at, completed_at): an early-completed holder stops
    // blocking at completedAt — the remainder of its staged window is
    // issuable again; a late completion never widens the claim; live/legacy
    // holders (completed_at NULL) keep the old window law (LEAST ignores
    // NULLs).
    const cap = 'least(${s.trips.plannedEndAt}, ${s.trips.completedAt})';
    const availability = serviceSource('dispatch-resource-availability.service.ts');
    // The shared claim export AND the gate's own inline completed scan.
    assert.ok(availability.split(cap).length - 1 >= 2,
      'availability must cap both the shared tripClaimEndSql and its inline completed scan');
    assert.match(availability,
      /tripClaimEndSql = sql`coalesce\(least\(/,
      'the shared claim export carries the actual-run cap');
    assert.match(serviceSource('dispatch-planning-detail-plan.service.ts'),
      new RegExp(`holderEndSql = sql\`coalesce\\(${cap.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      'the plan-row guard caps its completed holder end');
    const conflictScan = serviceSource('dispatch-plan-conflict-scan.service.ts');
    assert.ok(conflictScan.includes('tripClaimEndSql'),
      'the plate guard rides the shared capped tripClaimEndSql for its completed scan');
  });

  it('the hard slot tier answers BEFORE any RIG_OVERLAP_COMPLETED invite (DSP-03 — no override that dead-ends)', () => {
    // The mixed conflict set (a warn-tier holder AND a staged finished trip)
    // used to answer with a «Vẫn lưu?» invite first; the confirmed retry then
    // died on the hard tier — the dispatcher confirmed an override that never
    // landed and reload showed nothing kept ("giữ override sau reload"). The
    // law "không mời «Vẫn lưu?» bao giờ" holds only when the hard tier
    // precedes EVERY confirmable rig invite in each guard.
    for (const name of [
      'dispatch-resource-availability.service.ts',
      'dispatch-planning-detail-plan.service.ts',
      'dispatch-plan-conflict-scan.service.ts',
    ]) {
      const source = serviceSource(name);
      const scopeStart = name === 'dispatch-resource-availability.service.ts'
        ? source.indexOf('export async function assertResourceAvailability')
        : 0;
      const gateBody = source.slice(scopeStart);
      const hardAt = gateBody.indexOf('code: RIG_OVERLAP_FINISHED_TRIP_CODE');
      assert.ok(hardAt > -1, `${name} must throw the hard slot tier`);
      // SIL-1534 round 2 — the availability file now also hosts the plate
      // residual (assertLclPlateNotDoubleBooked), a SEPARATE function defined
      // EARLIER in the file whose confirmable invite runs only after this
      // gate returned clean (call order pinned in
      // sil1534-lcl-consolidation-carve.test.ts; for EXTERNAL issues the gate
      // returns before any rig scan). Scope BOTH searches to the gate's own
      // body so the offsets keep meaning "the hard tier answers before this
      // gate invites".
      const inviteAt = gateBody.indexOf("code: 'RIG_OVERLAP_COMPLETED'");
      assert.ok(inviteAt > -1, `${name} must keep its confirmable rig tiers`);
      assert.ok(hardAt < inviteAt,
        `${name}: the hard tier (offset ${hardAt}) must precede the first confirmable rig invite (offset ${inviteAt})`);
    }
  });
});
