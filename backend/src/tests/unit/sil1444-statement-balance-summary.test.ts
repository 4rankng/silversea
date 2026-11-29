// SIL-1444 (id 1917) — the customer statement PDF labels "dư nợ phải thu"
// and "tiền thu chưa phân bổ" apart and ends on the reconciliation (phép đối
// chiếu): the QA repro found "Số dư: 0 ₫" and "Số dư: -17.453 ₫" as two
// unlabelled meanings of the same word in one document.
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { customerStatementPdfHeaderLines } from '../../services/pdf-export.service';

const n = (value: number) => `${value.toLocaleString('vi-VN')} ₫`;
const summary = (closingBalance: number) => ({
  openingBalance: 0,
  closingBalance,
  periodActivity: closingBalance,
  debitTotal: 0,
  creditTotal: -closingBalance,
  dateFrom: null,
  dateTo: null,
});

describe('SIL-1444 statement balance metrics are labelled apart', () => {
  it('unallocated receipt (before allocation): two labelled metrics + reconciliation', () => {
    const lines = customerStatementPdfHeaderLines({
      totalOutstanding: 0,
      unappliedCash: 17453,
      periodSummary: summary(-17453),
      ledgerRows: [],
    });
    assert.deepEqual(lines, [
      `Dư nợ phải thu: ${n(0)}`,
      `Tiền thu chưa phân bổ: ${n(17453)}`,
      `Số dư cuối kỳ = Dư nợ phải thu − Tiền thu chưa phân bổ: ${n(-17453)}`,
    ]);
    // The two metrics never share an unlabelled "Số dư:" face.
    for (const line of lines) assert.ok(!line.startsWith('Số dư: '), line);
  });

  it('fully-allocated receipt (after allocation): unapplied is 0 and closing equals the debt', () => {
    const lines = customerStatementPdfHeaderLines({
      totalOutstanding: 60,
      unappliedCash: 0,
      periodSummary: summary(60),
      ledgerRows: [],
    });
    assert.deepEqual(lines, [
      `Dư nợ phải thu: ${n(60)}`,
      `Tiền thu chưa phân bổ: ${n(0)}`,
      `Số dư cuối kỳ = Dư nợ phải thu − Tiền thu chưa phân bổ: ${n(60)}`,
    ]);
  });
});
