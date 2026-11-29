// SIL-1244 (KB §2.3.5) — "lái xe nhận lệnh trong lúc Điều vận đang sửa": bản
// sửa cũ không được lưu VÀ người sửa phải được báo là công việc vừa được nhận,
// nội dung giữ để đối chiếu. The race signal is the dialog-load acceptance
// snapshot (expectedDriverAccepted) — the route-guard wiring has no db-free
// runtime seam (owner ruling 2026-10-19, source-scan pattern), so the guard is
// pinned here while the schema contract and the FE snapshot ride behavior
// tests of their own.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { atomicDispatchPlanEditSchema } from '@tingting/shared';

const here = dirname(fileURLToPath(import.meta.url));
const serviceSource = readFileSync(join(here, '..', '..', 'services', 'dispatch-planning-detail-plan.service.ts'), 'utf8');
// SIL-1244 round 2 — the probe + reason live on the trip-side acceptance-law
// owner (trip-lifecycle-ops) so the fulfillment-wide signal and the message
// cannot drift from Phát lại lệnh / reassignTrip.
const acceptanceLawSource = readFileSync(join(here, '..', '..', 'services', 'trip-lifecycle-ops.service.ts'), 'utf8');

const BASE_PLAN = {
  expectedFulfillmentVersion: 1,
  expectedShipmentVersion: 1,
  carrierType: 'OWN',
  plannedRevenue: null,
  plannedCarrierCost: null,
};

describe('SIL-1244 — mid-edit reception race', () => {
  test('the wire contract carries the optional acceptance snapshot (old callers omit it)', () => {
    assert.equal(atomicDispatchPlanEditSchema.parse({ ...BASE_PLAN, expectedDriverAccepted: false }).expectedDriverAccepted, false);
    assert.equal(atomicDispatchPlanEditSchema.parse({ ...BASE_PLAN, expectedDriverAccepted: true }).expectedDriverAccepted, true);
    assert.equal('expectedDriverAccepted' in atomicDispatchPlanEditSchema.parse(BASE_PLAN), false);
  });

  test('the plan-save guard arms on the unaccepted snapshot OR a terminal trip and names the reception', () => {
    assert.ok(serviceSource.includes('input.expectedDriverAccepted === false'),
      'the race check must key on the editor\'s unaccepted snapshot');
    assert.ok(serviceSource.includes('loadFulfillmentAcceptance(tx, input.fulfillmentId)'),
      'the probe must scope the acceptance to the fulfillment, not one trip row');
    assert.ok(acceptanceLawSource.includes('vừa nhận lệnh công việc này trong lúc bạn đang sửa'),
      'the refusal must tell the editor the work was just received');
    assert.ok(acceptanceLawSource.includes('driverAcceptedRaceMessage'),
      'the acceptance law file owns the conflict reason builder');
    assert.ok(serviceSource.includes('driverAcceptedRaceMessage(acceptance)'),
      'the plan save must speak the shared acceptance reason');
    assert.ok(acceptanceLawSource.includes('driverName') && acceptanceLawSource.includes('plateNumber'),
      'the reason names the driver/plate identity when known (SIL-1244 round 2)');
    assert.ok(serviceSource.includes('DRIVER_ACCEPTED_RACE_CODE'),
      'the race refusal carries a distinct error code, never prose alone');
    // The race refusal must sit in front of the terminal-state refusals so the
    // editor never reads a generic post-issuance message for a mid-edit race.
    const raceGate = serviceSource.indexOf('input.expectedDriverAccepted === false');
    const terminalGate = serviceSource.indexOf("throw new ApiError(409, 'Không thể sửa kế hoạch sau khi đã phát hành lệnh điều xe.')");
    assert.ok(raceGate > -1 && terminalGate > raceGate, 'the reception race must refuse before the generic issued-order message');
    // AND ahead of the generic lot-version guard: the acceptance itself bumps
    // the lot version (the accept's recomputeShipmentCompletion transitions
    // the lot DISPATCHED → IN_TRANSIT), so a probe behind the version check
    // never fired for the CREATED → IN_TRANSIT repro (QA 29/11) and the editor
    // heard 'Lô hàng đã thay đổi' instead of who received the work.
    const versionGate = serviceSource.indexOf("throw new ApiError(409, 'Lô hàng đã thay đổi. Vui lòng tải lại.')");
    assert.ok(versionGate > raceGate, 'the reception race must refuse before the generic lot-version message');
  });
});
