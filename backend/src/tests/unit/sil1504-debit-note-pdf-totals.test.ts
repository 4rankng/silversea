// SIL-1504 (EXP-06) — PDF Giấy báo nợ cộng 2 dòng charge (4.160.000 + 550.000
// = 4.710.000) nhưng "Tổng cộng: 5.086.800" không có dòng thuế hay giải
// thích. Fix: khối tổng in Tạm tính trước VAT + VAT (kèm % từ dữ liệu, không
// hardcode 8%) + Tổng thanh toán — 2 format khớp phục không cần suy diễn.
// Optional doc totals (totalNet/totalTax/totalGross) thiếu → fallback tổng
// dòng + totalInclVat, KHÔNG bịa 0. Pure seam, backend unit không import db.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveDebitNotePdfTotals,
  customerDebitNotePdfTotalLines,
} from '../../services/pdf-export.service';
import type { BillingDocument, BillingDocumentLine } from '@tingting/shared';

function chargeLine(overrides: Partial<BillingDocumentLine> = {}): BillingDocumentLine {
  return {
    sourceType: 'ADHOC', sourceId: null, lineType: 'FREIGHT',
    typeLabel: 'Cước vận tải (auto)', unit: 'lần', description: 'd',
    baseAmount: 1000, sortOrder: 0,
    ...overrides,
  } as BillingDocumentLine;
}

// ─── Repro QA: 4.160.000 + 550.000 net, VAT 376.800 (8%), gross 5.086.800 ──

const QA_DOC = {
  lines: [
    chargeLine({ baseAmount: 4_160_000, netAmount: 4_160_000, taxAmount: 332_800, grossAmount: 4_492_800, vatRate: 0.08 }),
    chargeLine({ baseAmount: 550_000, netAmount: 550_000, taxAmount: 44_000, grossAmount: 594_000, vatRate: 0.08 }),
  ],
  totalNet: 4_710_000,
  totalTax: 376_800,
  totalGross: 5_086_800,
  totalInclVat: 5_086_800,
} as Pick<BillingDocument, 'lines' | 'totalNet' | 'totalTax' | 'totalGross' | 'totalInclVat'>;

test('khối tổng khớp phục: tạm tính + VAT = tổng — hết lỗ hổng 4.710.000 vs 5.086.800', () => {
  const totals = resolveDebitNotePdfTotals(QA_DOC);
  assert.equal(totals.net, 4_710_000);
  assert.equal(totals.tax, 376_800);
  assert.equal(totals.gross, 5_086_800);
  assert.equal(totals.net + totals.tax, totals.gross, 'net + VAT = gross, không cần suy diễn');
});

test('nhãn VAT mang % từ dữ liệu dòng (0.08 → "VAT (8%)"), không hardcode', () => {
  const lines = customerDebitNotePdfTotalLines(resolveDebitNotePdfTotals(QA_DOC), 'SENT');
  assert.equal(lines[0], 'Tạm tính trước VAT: 4.710.000 ₫');
  assert.equal(lines[1], 'VAT (8%): 376.800 ₫');
  assert.equal(lines[2], 'Tổng thanh toán (bao gồm VAT): 5.086.800 ₫');
});

test('tỷ lệ hỗn hợp / thiếu vatRate → nhãn "VAT" trơn, không bịa %', () => {
  const mixed = {
    ...QA_DOC,
    lines: [
      chargeLine({ baseAmount: 100, taxAmount: 8, vatRate: 0.08 }),
      chargeLine({ baseAmount: 100, taxAmount: 10, vatRate: 0.10 }),
    ],
    totalTax: 18,
  };
  assert.equal(customerDebitNotePdfTotalLines(resolveDebitNotePdfTotals(mixed), 'SENT')[1], 'VAT: 18 ₫');
  const noRate = {
    ...QA_DOC,
    lines: [chargeLine({ baseAmount: 100, taxAmount: 8 })],
    totalTax: 8,
  };
  assert.equal(customerDebitNotePdfTotalLines(resolveDebitNotePdfTotals(noRate), 'SENT')[1], 'VAT: 8 ₫');
});

test('dòng miễn thuế (tax = 0) → không bịa % cho dòng VAT 0', () => {
  const exempt = {
    ...QA_DOC,
    lines: [chargeLine({ baseAmount: 500, taxAmount: 0, vatRate: 0 })],
    totalNet: 500, totalTax: 0, totalGross: 500,
  };
  const totals = resolveDebitNotePdfTotals(exempt);
  assert.equal(totals.vatRatePercent, null);
  assert.equal(totals.tax, 0);
});

// ─── Legacy rows: doc totals unstamped → fallback, never fabricated 0 ──────

test('totalNet/totalTax/totalGross thiếu → fallback tổng dòng + totalInclVat, không in "0 ₫" bịa', () => {
  const legacy = {
    lines: [
      chargeLine({ baseAmount: 4_160_000, amountOverride: 4_000_000, taxAmount: 320_000 }),
      chargeLine({ baseAmount: 550_000, taxAmount: 44_000 }),
    ],
    totalInclVat: 4_594_000,
  } as Pick<BillingDocument, 'lines' | 'totalNet' | 'totalTax' | 'totalGross' | 'totalInclVat'>;
  const totals = resolveDebitNotePdfTotals(legacy);
  assert.equal(totals.net, 4_550_000, 'amountOverride thắng baseAmount như luật effective');
  assert.equal(totals.tax, 364_000, 'tổng taxAmount dòng');
  assert.equal(totals.gross, 4_594_000, 'totalInclVat làm gross fallback');
});

test('dòng excluded bị loại khỏi tổng fallback', () => {
  const withExcluded = {
    lines: [
      chargeLine({ baseAmount: 100, taxAmount: 0 }),
      chargeLine({ baseAmount: 999_999, taxAmount: 0, excluded: true }),
    ],
    totalInclVat: 100,
  } as Pick<BillingDocument, 'lines' | 'totalNet' | 'totalTax' | 'totalGross' | 'totalInclVat'>;
  assert.equal(resolveDebitNotePdfTotals(withExcluded).net, 100);
});
