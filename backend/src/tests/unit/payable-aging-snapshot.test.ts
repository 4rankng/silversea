/**
 * FIN-04 (SIL-1480) — tuổi nợ NCC lệch giữa list và detail.
 *
 * Repro QA 01/12: NCC mới + chi phí 48.263 phát sinh 1/12 — list AP nói "Chưa
 * đến hạn / 0₫ quá hạn" (mốc hôm nay) trong khi detail nói "QUÁ HẠN 1–30 NGÀY"
 * (mốc tuổi nợ lấy CUỐI KỲ LỌC dateTo = 31/12 → 30.x ngày tuổi → rơi băng
 * "31-60 ngày" gắn nhãn "QUÁ HẠN 1–30"). Luật chốt (AGE_RULE_TIP + list AP):
 * một due date (processingDueDate ?? originalDueDate), một time zone (VN
 * cutoff), một snapshot date (resolvePayableAgingSnapshot = "đến hôm nay") cho
 * cả hai màn. Kỳ lọc chỉ khoanh dòng ledger, không làm mốc tuổi nợ.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePayableAgingSnapshot } from '../../services/customer-receivable-authority.service';
import { computePayableStatementAging } from '../../services/statement-supplier.service';

const NOW = new Date('2026-12-01T12:00:00+07:00');

describe('resolvePayableAgingSnapshot — một snapshot rule cho list lẫn detail', () => {
  test('mặc định là hiện tại — cùng giá trị list AP lấy từ cutoff.referenceDate', () => {
    assert.equal(resolvePayableAgingSnapshot(undefined, NOW).getTime(), NOW.getTime());
  });

  test('asOfDate ghim snapshot về cuối ngày VN đó', () => {
    assert.equal(resolvePayableAgingSnapshot('2026-11-30').toISOString(), '2026-11-30T16:59:59.999Z');
  });
});

describe('computePayableStatementAging — băng tuổi statement dùng chung snapshot', () => {
  const todayExpense = {
    timestamp: new Date('2026-12-01T10:00:00+07:00'),
    credit: '48263',
    debit: '0',
    processingDueDate: null,
    originalDueDate: null,
  };

  test('chi phí phát sinh HÔM NAY nằm "0-30 ngày" — kỳ lọc tới cuối tháng không được làm mốc tuổi (repro FIN-04)', () => {
    const { agingBuckets, totalOutstanding } = computePayableStatementAging([todayExpense], undefined, NOW);
    assert.equal(totalOutstanding, 48263);
    assert.deepEqual(agingBuckets, [
      { range: '0-30 ngày', amount: 48263 },
      { range: '31-60 ngày', amount: 0 },
      { range: '61-90 ngày', amount: 0 },
      { range: 'Trên 90 ngày', amount: 0 },
    ]);
  });

  test('chi phí 40 ngày tuổi rơi đúng một băng ở hai màn (cùng snapshot thì cùng băng)', () => {
    const old = {
      timestamp: new Date('2026-10-22T10:00:00Z'),
      credit: '7000',
      debit: '0',
      processingDueDate: null,
      originalDueDate: null,
    };
    const { agingBuckets } = computePayableStatementAging([old], undefined, NOW);
    assert.deepEqual(agingBuckets.map((b) => b.amount), [0, 7000, 0, 0]);
  });

  test('due date dùng chung với list: processingDueDate ?? originalDueDate; không có hạn thì đến hạn tại ngày ghi nhận', () => {
    const { openInvoices } = computePayableStatementAging([
      { timestamp: new Date('2026-11-01T10:00:00Z'), credit: '1000', debit: '0', processingDueDate: '2026-11-25', originalDueDate: '2026-11-10' },
      { timestamp: new Date('2026-11-01T10:00:00Z'), credit: '500', debit: '0', processingDueDate: null, originalDueDate: null },
    ], undefined, NOW);
    // processingDueDate thắng originalDueDate: 01/12 − 25/11 = 6 ngày.
    assert.equal(openInvoices[0].overdueDays, 6);
    // Không có hạn → đến hạn tại ngày ghi nhận: 01/12 − 01/11 = 30 ngày.
    assert.equal(openInvoices[1].overdueDays, 30);
  });
});
