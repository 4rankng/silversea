// SIL-1474 — the heavy band label now reads ">= 20 tấn" (Folio 9.2/9.3: "từ
// 20 tấn trở lên"). The label → code parser must round-trip BOTH the canonical
// export labels (quotation-export classLabel) and the old customer-sheet
// spellings; a narrow `> 20` pattern silently dropped CONT20.HEAVY on the new
// label because ">= 20" is not "> 20" (the '=' interrupts the match) and that
// label carries no "nặng" fallback word.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { CONTAINER_PRICE_CLASS_LABELS } from '@tingting/shared';

import { classCodeFromLabel } from '../../services/quotation-import.service';

describe('quotation xlsx label → class code (round-trip law, SIL-1474 spelling)', () => {
  test('canonical export labels parse back to their own code', () => {
    for (const [code, label] of Object.entries(CONTAINER_PRICE_CLASS_LABELS)) {
      assert.equal(classCodeFromLabel(label), code, `${label} → ${code}`);
    }
  });

  test('old customer-sheet spellings still parse (pre-SIL-1474 files)', () => {
    assert.equal(classCodeFromLabel('Cont 20 > 20T'), 'CONT20.HEAVY');
    assert.equal(classCodeFromLabel('Cont 20 < 20T'), 'CONT20.LIGHT');
    assert.equal(classCodeFromLabel('Cont 20 >=20t'), 'CONT20.HEAVY');
    assert.equal(classCodeFromLabel('Container 40 nặng'), 'CONT40.HEAVY');
    assert.equal(classCodeFromLabel('Cont 40 nhẹ - Trọng tải < 20 tấn'), 'CONT40.LIGHT');
    assert.equal(classCodeFromLabel('Cont 20'), 'CONT20');
    assert.equal(classCodeFromLabel('Cont 40'), 'CONT40');
  });

  test('heavy and light never cross: "< 20" labels never read heavy, ">= 20" never read light', () => {
    for (const label of ['Cont 20 - Trọng tải < 20 tấn', 'Cont 40 nhẹ - Trọng tải < 20 tấn']) {
      assert.notEqual(classCodeFromLabel(label)?.endsWith('.HEAVY'), true, label);
    }
    for (const label of ['Cont 20 - Trọng tải >= 20 tấn', 'Cont 40 nặng - Trọng tải >= 20 tấn']) {
      assert.notEqual(classCodeFromLabel(label)?.endsWith('.LIGHT'), true, label);
    }
  });
});
