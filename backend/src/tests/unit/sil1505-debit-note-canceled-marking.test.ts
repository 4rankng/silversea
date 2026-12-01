// SIL-1505 (EXP-07) — Giấy báo nợ ĐÃ HUY: Excel vẫn có "Tổng thanh toán
// 3.780.000" bình thường, không đánh dấu hủy → file forward có thể bị hiểu là
// còn phải trả. Fix: 'Đã hủy' nổi bật ở CẢ 2 export + số tiền ghi rõ là lịch
// sử, không còn phải trả. (Folio chưa định nghĩa cách nhận note hủy trong file
// → cần confirm với owner; đánh dấu hiện tại là banner + nhãn tổng.)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  debitNotePdfCancellationBanner,
  customerDebitNotePdfTotalLines,
} from '../../services/pdf-export.service';

const here = dirname(fileURLToPath(import.meta.url));
const xlsxSource = readFileSync(
  join(here, '../../services/billing-export-debit-note-xlsx.service.ts'), 'utf8');
const pdfSource = readFileSync(
  join(here, '../../services/pdf-export.service.ts'), 'utf8');

// ─── PDF: banner nổi bật + tổng ghi rõ lịch sử ──────────────────────────────

test('PDF note ĐÃ HỦY: banner "GIẤY BÁO NỢ ĐÃ HỦY" + số tiền là lịch sử, không còn phải trả', () => {
  const banner = debitNotePdfCancellationBanner('CANCELED');
  assert.ok(banner?.includes('GIẤY BÁO NỢ ĐÃ HỦY'));
  assert.ok(banner?.includes('không còn phải trả'));
});

test('note sống: không có banner (chỉ note hủy bị đánh dấu)', () => {
  assert.equal(debitNotePdfCancellationBanner('SENT'), null);
  assert.equal(debitNotePdfCancellationBanner('PAID'), null);
  assert.equal(debitNotePdfCancellationBanner(undefined), null);
});

test('dòng tổng PDF note hủy: "Tổng thanh toán (chứng từ ĐÃ HỦY — không phải trả)"', () => {
  const lines = customerDebitNotePdfTotalLines(
    { net: 3_780_000, tax: 0, gross: 3_780_000, vatRatePercent: null },
    'CANCELED',
  );
  assert.equal(lines[2], 'Tổng thanh toán (chứng từ ĐÃ HỦY — không phải trả): 3.780.000 ₫');
});

test('note sống: dòng tổng giữ "Tổng thanh toán (bao gồm VAT)"', () => {
  const lines = customerDebitNotePdfTotalLines(
    { net: 3_780_000, tax: 0, gross: 3_780_000, vatRatePercent: null },
    'SENT',
  );
  assert.equal(lines[2], 'Tổng thanh toán (bao gồm VAT): 3.780.000 ₫');
});

test('renderer PDF thật sự in banner (wiring)', () => {
  assert.ok(pdfSource.includes('debitNotePdfCancellationBanner(docData.debitNoteStatus)'));
});

// ─── Excel: banner + nhãn tổng ở CẢ 2 renderer ─────────────────────────────

test('LongMinh sheet: banner đỏ "CHỨNG TỪ ĐÃ HỦY" dưới tiêu đề', () => {
  assert.ok(xlsxSource.includes('CHỨNG TỪ ĐÃ HỦY — số tiền trong bảng kê này KHÔNG còn phải thanh toán'));
});

test('LongMinh summary: "Tổng thanh toán (chứng từ ĐÃ HỦY — không phải trả)" khi hủy', () => {
  assert.ok(xlsxSource.includes("'Tổng thanh toán (chứng từ ĐÃ HỦY — không phải trả)'"));
});

test('templated sheet: "Tổng cộng (ĐÃ HỦY — không phải trả)" khi hủy', () => {
  assert.ok(xlsxSource.includes("'Tổng cộng (ĐÃ HỦY — không phải trả)'"));
});

test('cả 2 nhánh Excel đều guard theo đúng CANCELED — không đánh dấu nhầm note sống', () => {
  const guards = xlsxSource.split("=== 'CANCELED'").length - 1;
  assert.ok(guards >= 3, `3 điểm đánh dấu đều guard CANCELED (thấy ${guards})`);
});
