/**
 * SIL-1481 (EXP-01) — file sao kê NCC phải là SAO KÊ KỲ đầy đủ: kỳ ghi rõ
 * trong file, tham chiếu thanh toán trên dòng chi, số dư đầu / phát sinh /
 * số dư cuối của kỳ. Repro QA 01/12: nút Xuất sao kê trên AP detail không ra
 * file; nội dung file sau khi tải được phải trả đúng các con số này.
 *
 * Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import ExcelJS from 'exceljs';
import { TxnType } from '@tingting/shared';
import {
  exportSupplierStatementHtml,
  exportSupplierStatementXlsx,
} from '../../services/statement-supplier.service';
import { statementReceiptCode } from '../../services/statement-export-render.service';
import type { EnrichedLedgerRow, SupplierStatementData } from '../../services/statement-shared.service';
import { db } from '../../db';

void db;

function vendorRow(overrides: Partial<EnrichedLedgerRow>): EnrichedLedgerRow {
  return {
    id: 1,
    timestamp: new Date('2026-11-03T09:00:00.000Z'),
    txnType: TxnType.VENDOR_EXPENSE,
    txnId: 0,
    receiptId: null,
    entityType: 'VENDOR',
    entityId: 5,
    credit: '48263',
    debit: '0',
    balance: '48263',
    note: 'Chi phí nhiên liệu',
    originalDueDate: null,
    processingDueDate: null,
    paymentTermDaysApplied: null,
    paymentDatePolicyApplied: null,
    financialPostingId: null,
    createdAt: new Date('2026-11-03T09:00:00.000Z'),
    ...overrides,
  };
}

function statement(): SupplierStatementData {
  return {
    supplier: { id: 5, name: 'NCC Nhiên liệu', phone: '0900000000', contactPerson: 'Anh Ba' },
    ledgerRows: [
      vendorRow({}),
      vendorRow({
        id: 2,
        timestamp: new Date('2026-11-20T09:00:00.000Z'),
        createdAt: new Date('2026-11-20T09:00:00.000Z'),
        txnType: TxnType.VENDOR_PAYMENT,
        receiptId: 'PC/000753',
        credit: '0',
        debit: '17453',
        balance: '30810',
        note: 'Thanh toán một phần',
      }),
    ],
    totalOutstanding: 30810,
    agingBuckets: [
      { range: '0-30 ngày', amount: 30810 },
      { range: '31-60 ngày', amount: 0 },
      { range: '61-90 ngày', amount: 0 },
      { range: 'Trên 90 ngày', amount: 0 },
    ],
    periodSummary: {
      openingBalance: 1_000_000,
      closingBalance: 982_547,
      periodActivity: -17_453,
      debitTotal: 17_453,
      creditTotal: 34_906,
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
    },
  };
}

describe('statementReceiptCode — tham chiếu thanh toán trên dòng chi NCC', () => {
  it('dòng VENDOR_PAYMENT có receiptId thì mang mã tham chiếu (SIL-1481)', () => {
    assert.equal(
      statementReceiptCode({ txnType: TxnType.VENDOR_PAYMENT, receiptId: 'PC/000753' }),
      'PC/000753',
    );
  });

  it('dòng không phải thanh toán vẫn không mang mã', () => {
    assert.equal(
      statementReceiptCode({ txnType: TxnType.VENDOR_EXPENSE, receiptId: null }),
      null,
    );
  });
});

describe('sao kê NCC — HTML (bản in/PDF)', () => {
  it('ghi rõ kỳ sao kê, số dư đầu / phát sinh / số dư cuối và tham chiếu thanh toán', async () => {
    const html = await exportSupplierStatementHtml(statement(), '01/12/2026');
    assert.match(html, /Kỳ sao kê: Từ 01\/11\/2026 đến 30\/11\/2026/);
    assert.match(html, /Số dư đầu kỳ: 1\.000\.000 ₫/);
    assert.match(html, /Phát sinh trong kỳ: -17\.453 ₫/);
    assert.match(html, /Số dư cuối kỳ: 982\.547 ₫/);
    assert.match(html, /PC\/000753/);
    // SIL-1481 limb (e) — a payable statement reads PHẢI TRẢ, never PHẢI THU.
    assert.match(html, /Tổng nợ \(dư nợ phải trả\)/);
    assert.doesNotMatch(html, /dư nợ phải thu/);
  });
});

describe('sao kê NCC — XLSX', () => {
  it('có các dòng SỐ DƯ ĐẦU KỲ / PHÁT SINH TRONG KỲ / SỐ DƯ CUỐI KỲ đúng số', async () => {
    const chunks: Buffer[] = [];
    const writable = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk));
        callback();
      },
    });
    const done = new Promise<Buffer>((resolve) => {
      writable.on('finish', () => resolve(Buffer.concat(chunks)));
    });
    await exportSupplierStatementXlsx(statement(), '01/12/2026', writable);
    const workbook = new ExcelJS.Workbook();
    // exceljs load() pins an older Buffer generic — same cast as
    // sil1444-two-receipts-statement.test.ts (runtime accepts the Buffer).
    await workbook.xlsx.load((await done) as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    const labels = new Map<string, unknown>();
    const strings: string[] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const label = row.getCell(1).value;
      if (typeof label === 'string') labels.set(label, row.getCell(5).value);
      row.eachCell({ includeEmpty: false }, (cell) => {
        if (typeof cell.value === 'string') strings.push(cell.value);
      });
    });
    assert.equal(labels.get('SỐ DƯ ĐẦU KỲ:'), 1_000_000);
    assert.equal(labels.get('PHÁT SINH TRONG KỲ:'), -17_453);
    assert.equal(labels.get('SỐ DƯ CUỐI KỲ:'), 982_547);
    assert.ok(strings.some((s) => s.includes('PC/000753')), 'tham chiếu thanh toán PC/000753 nằm trong file');
    // SIL-1481 limb (e) — the total row names the PAYABLE side.
    assert.equal(labels.get('TỔNG CỘNG NỢ HIỆN TẠI (DƯ NỢ PHẢI TRẢ):'), 30810);
    assert.ok(!strings.some((s) => s.includes('PHẢI THU')), 'sao kê NCC không bao giờ đọc PHẢI THU');
  });
});
