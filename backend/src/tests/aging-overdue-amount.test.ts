// SIL-1316 · SIL-1344 — the 'CÔNG NỢ QUÁ HẠN' money is CONTRACTUAL (Σ
// overdueAmount, the money twin of maxOverdueDays — card 061026221213), never
// the d30+d60+over90 recording-age band sum (owner ruling 29/10: the bands
// count from the recording date). QA 29/11: the band sum read 5.5tr against
// rows showing 86.6tr past due on the same /customers screen (KB Ch.6: the
// aggregate card shows the table's total).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { summarizeAgingTotals } from '../services/aging.service';

describe('summarizeAgingTotals — overdueAmount is the contractual money twin', () => {
  it('totals read Σ overdueAmount even when the age bands disagree', () => {
    const totals = summarizeAgingTotals([
      // QA 29/11 shape: 83.1tr contractually past due while most of the
      // balance sits in the 'current' recording-age band — the bands sum to
      // 2tr, the contractual overdue money is 83.1tr.
      { totalOutstanding: 300_400_000, maxOverdueDays: 36, overdueAmount: 83_100_000, aging: { current: 298_400_000, d30: 2_000_000, d60: 0, over90: 0 } },
      { totalOutstanding: 2_500_000, maxOverdueDays: 36, overdueAmount: 2_500_000, aging: { current: 0, d30: 2_500_000, d60: 0, over90: 0 } },
    ]);
    assert.equal(totals.overdueAmount, 85_600_000);
    assert.equal(totals.d30 + totals.d60 + totals.over90, 4_500_000);
    assert.equal(totals.overdueCount, 2);
  });

  it('a not-yet-due row contributes no overdue money', () => {
    const totals = summarizeAgingTotals([
      { totalOutstanding: 100_000_000, maxOverdueDays: 0, overdueAmount: 0, aging: { current: 100_000_000, d30: 0, d60: 0, over90: 0 } },
    ]);
    assert.equal(totals.overdueAmount, 0);
    assert.equal(totals.overdueCount, 0);
  });
});
