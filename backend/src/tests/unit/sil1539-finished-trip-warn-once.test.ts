/**
 * SIL-1539 (KB Ch.4 §4.1.6, owner 11/12/2026) — a COMPLETED trip's staged rig
 * slot overlap (lịch thực) is a warn-once refusal again: the copy explains the
 * collision and ends in 'Vẫn lưu?', the confirmed retry (the family's
 * `rigOverlapCompletedConfirmed` / `confirmOverlap` flag, whichever arm the
 * surface speaks) proceeds, and the save lands. The code stays DISTINCT
 * (RIG_OVERLAP_FINISHED_TRIP) so QA/logs can tell an actual-history overlap
 * from a planned-window one (FB-154's RIG_OVERLAP_COMPLETED family, untouched).
 *
 * Second leg — the slot check must judge the hour the payload declares: the
 * plan save consumes the dialog's edited Giờ điều vận (`customerAppointmentAt`
 * on the atomic plan schema) as the window's appointment override, because the
 * appointment's own write is sequenced AFTER the plan save and the old gate
 * judged the DB's stale hour (owner proof: 17:00 in the dialog still answered
 * 409 with the 09:00 window).
 *
 * Untouched pins kept from the hard-block era: the actual-run cap
 * (owner ruling 10/12/2026, least(plannedEnd, completedAt)), the date-only and
 * driver-only finished overlaps' confirmable copy (RIG_OVERLAP_COMPLETED), and
 * DSP-03's scan-before-invite ordering — the finished tier still answers
 * FIRST, so a mixed conflict set's single invite is this one and the confirmed
 * retry passes every confirmable gate (one flag owns the family).
 *
 * Pinned by source-scan (same idiom as sil1032-same-day-soft-overlap / the
 * old rig-finished-slot-hard-block suite) plus the shared message helper and
 * the real atomic schema directly — the gate bodies run on the integration
 * path (BE unit-only ruling).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { atomicDispatchPlanEditSchema } from '@tingting/shared';

import {
  finishedTripSlotWarnMessage,
  RIG_OVERLAP_FINISHED_TRIP_CODE,
} from '../../services/trip-pair-rules.service';

const here = path.dirname(fileURLToPath(import.meta.url));
const serviceSource = (name: string) =>
  readFileSync(path.join(here, '../../services', name), 'utf8');
const frontendSource = (relative: string) =>
  readFileSync(path.join(here, '../../../../frontend', relative), 'utf8');

describe('SIL-1539 — a finished trip staged slot warns once and the confirmed save proceeds', () => {
  it('the code keeps its distinct name inside the FE soft-confirm family', () => {
    assert.equal(RIG_OVERLAP_FINISHED_TRIP_CODE, 'RIG_OVERLAP_FINISHED_TRIP');
    // The FE save detector maps the distinct code onto the family's flag.
    const softConfirm = frontendSource('src/features/dispatch/detailed-plan/dispatchSoftConfirm.ts');
    assert.match(softConfirm, /'RIG_OVERLAP_FINISHED_TRIP'/, 'the FE soft-confirm family must know the code');
    const bulk = frontendSource('src/features/dispatch/detailed-plan/bulkIssueOrders.ts');
    assert.match(bulk, /RIG_OVERLAP_FINISHED_TRIP: 'rigOverlapCompletedConfirmed'/,
      'the bulk-issue confirm map must ride the same flag');
    const tripForm = frontendSource('src/hooks/use-trip-form-submit.ts');
    assert.match(tripForm, /code === 'RIG_OVERLAP_FINISHED_TRIP'/,
      'the trip form must treat the finished warn as the confirmable overlap');
  });

  it('the warn copy explains the real double-booking and invites the confirm exactly once', () => {
    const withPlate = finishedTripSlotWarnMessage(2, '15H-052.82');
    assert.match(withPlate, /Đầu xe 15H-052\.82 có 2 chuyến đã hoàn thành trùng khung giờ phân công này/);
    assert.match(withPlate, /trùng lịch thực với khung giờ chuyến đã hoàn thành\. Vẫn lưu\?$/);
    assert.ok(!withPlate.includes('không thể ghi đè'), 'the collision is overridable now');
    assert.ok(!withPlate.includes('Vui lòng chọn khung giờ phân công khác'),
      'the unactionable advice the owner reported never returns');
    assert.match(finishedTripSlotWarnMessage(1, null), /^Có 1 chuyến đã hoàn thành trùng khung giờ phân công này/);
  });

  it('the warn names its blockers through the line law (DSP-03 — no record-less refusal)', () => {
    const msg = finishedTripSlotWarnMessage(1, '15H-052.82', [{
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

  it('every rig gate (availability, plan-row guard, trip guard) gates the slot warn on the confirm flag', () => {
    // Plate-scoped guards: the staged-start split sits inside the confirm guard.
    for (const name of [
      'dispatch-planning-detail-plan.service.ts',
      'dispatch-plan-conflict-scan.service.ts',
    ]) {
      const source = serviceSource(name);
      assert.ok(source.includes('finishedTripSlotWarnMessage'), `${name} must use the shared warn copy`);
      assert.match(
        source,
        /stagedFinishedConflicts\.length > 0 && !args\.confirmOverlap\)/,
        `${name} must honor the confirm flag for the finished slot tier`,
      );
    }
    // The availability gate keys the tier on the truck/trailer identity inline
    // and speaks the family's rigOverlapCompletedConfirmed arm.
    const availability = serviceSource('dispatch-resource-availability.service.ts');
    assert.match(
      availability,
      /rigSlotRows\.length > 0 && args\.rigOverlapCompletedConfirmed !== true\)/,
      'the availability gate must honor the confirm flag for the finished slot tier',
    );
    assert.match(
      availability,
      /const rigSlotRows = completedConflicts\.filter\(\(row\) =>\s*\n\s*\(args\.truckId != null && row\.truckId === args\.truckId\)/,
      'the tier keys on the truck/trailer identity, never on a driver-only match',
    );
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

  it('the finished slot tier still answers BEFORE any RIG_OVERLAP_COMPLETED invite (DSP-03 — one invite, then it lands)', () => {
    // The strongest evidence answers first: a mixed conflict set (a warn-tier
    // holder AND a staged finished trip) gets ONE invite — the finished warn —
    // and the confirmed retry passes it AND every other confirmable gate (one
    // flag owns the family), so the confirmed override always lands.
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
      const finishedAt = gateBody.indexOf('code: RIG_OVERLAP_FINISHED_TRIP_CODE');
      assert.ok(finishedAt > -1, `${name} must throw the finished slot tier`);
      // SIL-1534 round 2 — the availability file also hosts the plate residual
      // (assertLclPlateNotDoubleBooked), a SEPARATE function defined EARLIER in
      // the file; scope BOTH searches to the gate's own body so the offsets
      // keep meaning "the finished tier answers before this gate invites".
      const inviteAt = gateBody.indexOf("code: 'RIG_OVERLAP_COMPLETED'");
      assert.ok(inviteAt > -1, `${name} must keep its confirmable rig tiers`);
      assert.ok(finishedAt < inviteAt,
        `${name}: the finished tier (offset ${finishedAt}) must precede the first family invite (offset ${inviteAt})`);
    }
  });
});

describe('SIL-1539 — the plan save judges the Giờ điều vận hour the payload declares', () => {
  const BASE_PLAN = {
    expectedFulfillmentVersion: 1,
    expectedShipmentVersion: 1,
    carrierType: 'OWN' as const,
    truckId: 3,
    plannedRevenue: null,
    plannedCarrierCost: null,
    classification: 'SINGLE' as const,
    operationalNotes: null,
  };

  it('the atomic plan schema accepts the edited appointment (omit = unchanged, null = clear)', () => {
    const withEdit = atomicDispatchPlanEditSchema.safeParse({
      ...BASE_PLAN,
      customerAppointmentAt: '2026-12-11T10:00:00.000Z',
    });
    assert.equal(withEdit.success, true, 'a zone-aware ISO appointment must parse');
    const omitted = atomicDispatchPlanEditSchema.parse(BASE_PLAN);
    assert.equal('customerAppointmentAt' in omitted, false, 'omit = unchanged');
    const cleared = atomicDispatchPlanEditSchema.parse({ ...BASE_PLAN, customerAppointmentAt: null });
    assert.equal(cleared.customerAppointmentAt, null, 'null = the dialog cleared the field');
  });

  it('the service parses the declared hour and feeds it to the window resolution', () => {
    const plan = serviceSource('dispatch-planning-detail-plan.service.ts');
    assert.match(plan,
      /parseIsoWithZone\(input\.customerAppointmentAt, 'Giờ điều vận'\)/,
      'the declared hour is a zone-qualified instant or a 400');
    assert.match(plan,
      /resolvePlanRowWindow\(tx, fulfillment, \{ appointmentOverride \}\)/,
      'the plan-save gate must resolve its window from the declared hour');
  });

  it('the window resolution honors the override (explicit wins, clear falls back, LCL ignores)', () => {
    const scan = serviceSource('dispatch-plan-conflict-scan.service.ts');
    assert.match(scan,
      /options: \{ appointmentOverride\?: Date \| null \} = \{\}/,
      'resolvePlanRowWindow takes the dialog override');
    assert.match(scan, /const override = options\.appointmentOverride;/);
    // An explicit instant is appointment-grade evidence; a clear drops the
    // appointment out of the coalesce; undefined keeps the stored law.
    assert.match(scan, /override instanceof Date\n\s+\? override/);
    assert.match(scan, /override === null\n\s+\? \(row\?\.closingAt \?\? row\?\.plannedReturnAt \?\? null\)/);
  });

  it('the dedup payload carries the appointment (two saves differing only in it never collide)', () => {
    const plan = serviceSource('dispatch-planning-detail-plan.service.ts');
    assert.match(plan,
      /customerAppointmentAt: input\.customerAppointmentAt \?\? null/,
      'the idempotency payload must distinguish appointment edits');
  });

  it('the FE hook rides the declared hour on the plan PATCH and keeps the line write as persistence', () => {
    const hook = frontendSource('src/features/dispatch/detailed-plan/useDispatchDetailPlan.ts');
    assert.match(hook,
      /\.\.\.planBody,\n\s+customerAppointmentAt,/,
      'savePlan must send the declared hour to the plan save');
    assert.match(hook,
      /updateCusShipmentContainerLine/,
      'the sequenced line write stays the persistence authority');
    const client = frontendSource('src/api/dispatchPlanningClient.ts');
    assert.match(client, /customerAppointmentAt\?: string \| null;/,
      'the plan client type accepts the declared hour');
  });
});
