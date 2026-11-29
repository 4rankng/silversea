// SIL-1443 (id 1916) — payment lines of every statement export carry the
// accountant-typed receipt code VERBATIM (leading zeros, '/'), unallocated
// and fully-allocated receipts alike (Folio SilverSea §6.2 chứng từ).
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TxnType } from '@tingting/shared';
import {
  STATEMENT_XLSX_HEADERS,
  statementNoteHtml,
  statementNoteText,
  statementReceiptCode,
} from '../../services/statement-export-render.service';
import { customerStatementPdfRowLines } from '../../services/pdf-export.service';

function paymentLine(receiptId: string | null, note: string) {
  return { txnType: TxnType.PAYMENT_RECEIVED, receiptId, note };
}

describe('SIL-1443 statement payment lines carry the receipt code', () => {
  it('unallocated receipt: code verbatim on its own note line (leading zeros, slash)', () => {
    const row = paymentLine('QA-PORTAL/000753', 'Thanh toán thừa — giữ ở trạng thái chưa phân bổ');
    assert.equal(statementReceiptCode(row), 'QA-PORTAL/000753');
    assert.equal(
      statementNoteText(row),
      'Thanh toán thừa — giữ ở trạng thái chưa phân bổ\nQA-PORTAL/000753',
    );
    const html = statementNoteHtml(row);
    assert.ok(html.includes('QA-PORTAL/000753'));
    assert.ok(html.includes('Thanh toán thừa — giữ ở trạng thái chưa phân bổ'));
  });

  it('fully-allocated receipt: the allocation line keeps the same code law', () => {
    const row = paymentLine('LM-PORTAL/000754', 'Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12');
    assert.equal(
      statementNoteText(row),
      'Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12\nLM-PORTAL/000754',
    );
    assert.ok(statementNoteHtml(row).includes('LM-PORTAL/000754'));
  });

  it('non-payment rows and code-less payment rows keep the note alone', () => {
    assert.equal(statementReceiptCode({ txnType: TxnType.ADJUSTMENT, receiptId: 'GBN-ADJ:9' }), null);
    assert.equal(
      statementNoteText({ txnType: TxnType.ADJUSTMENT, receiptId: 'GBN-ADJ:9', note: 'Điều chỉnh' }),
      'Điều chỉnh',
    );
    assert.equal(statementNoteText(paymentLine(null, 'Thanh toán')), 'Thanh toán');
    assert.equal(statementNoteHtml(paymentLine(null, 'Thanh toán')), 'Thanh toán');
  });

  it('HTML escapes the note but keeps the code glyphs intact', () => {
    const html = statementNoteHtml(paymentLine('QA-PORTAL/000753', '<b>nguy hiểm</b>'));
    assert.ok(!html.includes('<b>'));
    assert.ok(html.includes('QA-PORTAL/000753'));
  });

  it('portal PDF (pdfkit) carries the same verbatim code line on payment rows', () => {
    const base = {
      id: 2,
      timestamp: new Date('2026-11-29T09:00:00.000Z'),
      createdAt: new Date('2026-11-29T09:00:00.000Z'),
      txnType: TxnType.PAYMENT_RECEIVED,
      txnId: 0,
      entityType: 'CUSTOMER',
      entityId: 1,
      debit: '0',
      credit: '17453',
      balance: '-17453',
      originalDueDate: null,
      processingDueDate: null,
      paymentTermDaysApplied: null,
      paymentDatePolicyApplied: null,
      financialPostingId: null,
    };
    const lines = customerStatementPdfRowLines({
      ...base,
      receiptId: 'QA-PORTAL/000753',
      note: 'Thanh toán thừa — giữ ở trạng thái chưa phân bổ',
    });
    assert.equal(lines[1], 'QA-PORTAL/000753');
    assert.ok(lines[0].includes('Thanh toán thừa — giữ ở trạng thái chưa phân bổ'));
    assert.ok(lines[2].includes('Số dư: -17.453 ₫'));

    const noCode = customerStatementPdfRowLines({ ...base, receiptId: null, note: 'Thanh toán' });
    assert.equal(noCode.length, 2);
  });

  it('PDF row lines: the ALLOCATED receipt shape keeps the code between description and money', () => {
    const lines = customerStatementPdfRowLines({
      id: 3,
      timestamp: new Date('2026-11-29T10:00:00.000Z'),
      createdAt: new Date('2026-11-29T10:00:00.000Z'),
      txnType: TxnType.PAYMENT_RECEIVED,
      txnId: 88,
      entityType: 'CUSTOMER',
      entityId: 2,
      debit: '0',
      credit: '17454',
      balance: '-34907',
      receiptId: 'LM-PORTAL/000754',
      note: 'Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12',
      originalDueDate: null,
      processingDueDate: null,
      paymentTermDaysApplied: null,
      paymentDatePolicyApplied: null,
      financialPostingId: null,
    });
    assert.equal(lines.length, 3);
    assert.equal(lines[1], 'LM-PORTAL/000754');
    assert.ok(lines[0].includes('Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12'));
    assert.ok(lines[2].includes('Thanh toán:'));
  });

  it('every seam returns the code byte-for-byte — padding/concat/normalize can never land', () => {
    for (const code of ['QA-PORTAL/000753', 'LM-PORTAL/000754']) {
      const row = paymentLine(code, 'n');
      assert.equal(statementReceiptCode(row), code);
      assert.equal(statementNoteText(row), `n\n${code}`);
      assert.ok(statementNoteHtml(row).includes(`>${code}</span>`));
    }
  });

  it('owner ruling 29/11: ₫ is the only VND symbol on the export headers', () => {
    for (const header of STATEMENT_XLSX_HEADERS) {
      assert.ok(!/VND|VNĐ/.test(header), `header "${header}" must not carry VND`);
    }
    assert.ok(STATEMENT_XLSX_HEADERS.includes('Nợ (₫)'));
    assert.ok(STATEMENT_XLSX_HEADERS.includes('Có (₫)'));
    assert.ok(STATEMENT_XLSX_HEADERS.includes('Số dư (₫)'));
  });
});
