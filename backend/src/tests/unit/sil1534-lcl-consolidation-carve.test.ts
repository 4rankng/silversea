/**
 * SIL-1534 round 2 (card FB Trung Kiên 09/12) — the LCL consolidation carve
 * + the plate residual's warn-once contract.
 *
 * clarified report: "điều xe đóng trả nhiều lô hàng lẻ bằng cont 40' — khi
 * phát lệnh lô hàng lẻ thứ 2 cho xe thì báo lỗi xe bị trùng kế hoạch". One
 * tractor + one 40' shell + several Hàng lẻ legs is a DESIGNED arrangement,
 * so:
 *  - assertResourceAvailability must carve an all-LCL overlap (issuing leg
 *    and every holder LCL/Lấy Lẻ classified) BEFORE the hard
 *    "Xe đầu kéo đã bị trùng lịch kế hoạch." tier — any NON-LCL holder keeps
 *    the hard tier (never a third load);
 *  - assertLclPlateNotDoubleBooked must WARN ONCE (RIG_OVERLAP_COMPLETED +
 *    'Vẫn lưu?') instead of dead-ending, and proceed on the confirmed retry.
 *
 * BE unit-only ruling: the DB-bound gate bodies run on the integration path
 * (sil1534-lcl-plate-double-book.test.ts); this file pins the law by
 * source-scan (sil1079 idiom).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const availabilitySource = readFileSync(
  path.join(here, '../../services/dispatch-resource-availability.service.ts'),
  'utf8',
);

describe('SIL-1534 round 2 — LCL consolidation is the arrangement, not a duplicate', () => {
  it('carves the all-LCL overlap before the hard "trùng lịch kế hoạch" tier', () => {
    const carveAt = availabilitySource.indexOf(
      "kep?.classification === 'LCL' || kep?.classification === 'LCL_PICKUP'",
    );
    assert.notEqual(carveAt, -1, 'the LCL consolidation carve is missing');
    const hardTierAt = availabilitySource.indexOf("throw new ApiError(409, 'Xe đầu kéo đã bị trùng lịch kế hoạch.')");
    assert.notEqual(hardTierAt, -1);
    assert.ok(carveAt < hardTierAt, 'the carve must answer before the hard tractor tier');
    // Both sides must be LCL-classified: the issuing leg (kepContext) and
    // EVERY holder row.
    assert.ok(
      availabilitySource.includes("blocking.every((row) => row.classification === 'LCL' || row.classification === 'LCL_PICKUP')"),
      'the carve must require every holder to be LCL-classified',
    );
  });

  it('warns once on the plate residual and keeps the family confirm contract', () => {
    const residualAt = availabilitySource.indexOf('assertLclPlateNotDoubleBooked');
    assert.notEqual(residualAt, -1);
    const warnAt = availabilitySource.indexOf('trong khung giờ trùng lặp. Vẫn lưu?', residualAt);
    assert.notEqual(warnAt, -1, 'the residual must invite the confirm ("Vẫn lưu?")');
    const codeAt = availabilitySource.indexOf("{ code: 'RIG_OVERLAP_COMPLETED' }", warnAt);
    assert.notEqual(codeAt, -1, 'the warn must carry RIG_OVERLAP_COMPLETED');
    // Confirmed retry proceeds: the only gate on the residual throw.
    assert.ok(
      availabilitySource.includes('args.confirmed !== true'),
      'the residual throw must be gated on the confirm flag',
    );
  });

  it('keeps the dead-end copy out of the residual', () => {
    assert.ok(
      !availabilitySource.includes('không thể điều trùng'),
      'the hard "không thể điều trùng" refusal is retired for the consolidation flow',
    );
  });

  it('runs the availability gate BEFORE the plate residual (DSP-03 runtime ordering)', () => {
    // The hard finished-slot tier lives in the gate; the residual's confirmable
    // invite may only fire once the gate returned clean — the mixed set (warn
    // holder + staged finished trip) must answer hard first, never invite an
    // override that dead-ends.
    const commandsSource = readFileSync(
      path.join(here, '../../services/dispatch-planning-commands.service.ts'),
      'utf8',
    );
    const gateAt = commandsSource.indexOf('await assertResourceAvailability');
    const residualAt = commandsSource.indexOf('await assertLclPlateNotDoubleBooked');
    assert.ok(gateAt > -1 && residualAt > -1, 'both gates must be called from the issue path');
    assert.ok(gateAt < residualAt, 'the availability gate must precede the plate residual');
  });
});
