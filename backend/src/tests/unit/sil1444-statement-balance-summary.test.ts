// SIL-1444 (id 1917) — the customer statement PDF labels "dư nợ phải thu"
// and "tiền thu chưa phân bổ" apart and ends on the reconciliation (phép đối
// chiếu): the QA repro found "Số dư: 0 ₫" and "Số dư: -17.453 ₫" as two
// unlabelled meanings of the same word in one document. Round 3 (QA #13177):
// the reconciliation is a bridge — "Chênh lệch đối chiếu" keeps the printed
// equation true whenever the receivable snapshot and the ledger disagree.
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { customerStatementPdfHeaderLines } from '../../services/pdf-export.service';
import {
  STATEMENT_RECONCILIATION,
  STATEMENT_METRIC_DEFINITIONS,
} from '../../services/statement-export-render.service';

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
      `Chênh lệch đối chiếu: ${n(0)}`,
      `${STATEMENT_RECONCILIATION}: ${n(-17453)}`,
      STATEMENT_METRIC_DEFINITIONS,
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
      `Chênh lệch đối chiếu: ${n(0)}`,
      `${STATEMENT_RECONCILIATION}: ${n(60)}`,
      STATEMENT_METRIC_DEFINITIONS,
    ]);
  });
});
