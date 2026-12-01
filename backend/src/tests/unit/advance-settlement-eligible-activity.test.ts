// SIL-1396 (FIN-06) — 'Nhân viên được quyết toán' must equal the Báo cáo hoàn
// ứng roster: a 0-balance staff WITH activity keeps their seat (phiếu PT-2611-0027
// settled Trần Thiên Dương + QA Ui qaops 1128 exactly to 0 — 5 report rows vs
// 3 selectable, and the KPI count riding the same wire read 3). Pure pins only
// (BE unit-only law, no db — 2026-10-19 owner ruling).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  canonicalSignedBalance,
  isSettlementEligibleRow,
  type CanonicalSignedComponents,
} from '../../services/advance-shared.service';

const rowOf = (components: CanonicalSignedComponents) => ({
  outstanding: canonicalSignedBalance(components),
  components,
});

test('a 0-balance staff WITH activity stays eligible — 5 report = 5 selection', () => {
  // PT-2611-0027: ứng 1.000.000, ĐNTT + nộp lại + tất toán = đúng 1.000.000.
  const settledExactly = rowOf({ recorded: 1_000_000, dntt: 600_000, returned: 200_000, settled: 200_000, paidOut: 0 });
  assert.equal(settledExactly.outstanding, 0);
  assert.equal(isSettlementEligibleRow(settledExactly), true);

  // A single side of activity is a seat even when the balance nets to zero.
  const zeroedPair = rowOf({ recorded: 500_000, dntt: 500_000, returned: 0, settled: 0, paidOut: 0 });
  assert.equal(zeroedPair.outstanding, 0);
  assert.equal(isSettlementEligibleRow(zeroedPair), true);
});

test('a non-zero signed balance keeps its seat in both directions', () => {
  assert.equal(isSettlementEligibleRow(rowOf({ recorded: 500_000, dntt: 0, returned: 0, settled: 0, paidOut: 0 })), true);
  // Deficit (chi vượt ứng): ĐNTT alone signs negative — still a roster row.
  assert.equal(isSettlementEligibleRow(rowOf({ recorded: 0, dntt: 70_000, returned: 0, settled: 0, paidOut: 0 })), true);
});

test('only a phantom all-zero row drops', () => {
  assert.equal(isSettlementEligibleRow(rowOf({ recorded: 0, dntt: 0, returned: 0, settled: 0, paidOut: 0 })), false);
});

test('the settlement roster filter routes through the eligibility law (source pin)', () => {
  const source = readFileSync(path.resolve(process.cwd(), 'src/services/advance-shared.service.ts'), 'utf8');
  assert.match(source, /const items = staffIdList[\s\S]*?\.filter\(isSettlementEligibleRow\)/,
    'getSettlementEligibleStaffBalances keeps seats via the eligibility law');
  const rosterTail = source.slice(source.indexOf('const items = staffIdList'));
  // Line-anchored: a real chained `.filter((row) => row.outstanding !== 0)` call
  // starts the line — the comment that documents the retirement quotes it
  // mid-sentence and is not a call site.
  assert.doesNotMatch(rosterTail, /\n\s*\.filter\(\(row\) => row\.outstanding !== 0\)/,
    'the balance-only drop that excluded 0-balance-with-activity staff is gone');
});
