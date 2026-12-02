// SIL-1489 (PORTAL-01, QA UAT 01/12) — sao kê công nợ KHÁCH không được lộ mã
// nội bộ: 'Thanh toán chuyển TRP-202611-0088 – Giấy báo nợ #12', 'Điều chỉnh
// phí chi hộ chuyến TRP-202612-0116', 'Phí chi hộ chuyến TRP-202611-0522' trên
// UI/PDF/XLSX phải dựng lại bằng Bill/Booking của khách; số phiếu thu khách tự
// nhập (QA-AUD/00863, LM-PORTAL/000754…) giữ nguyên (SIL-1443 — receipt code
// đi kèm ở seam, không đụng ở đây). Giá trị tài chính không đổi.
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { customerStatementNote } from '../../services/statement-customer.service';

const BILL = 'LM-BILL/001';
const TRIP = 'TRP-202611-0088';

describe('SIL-1489 — mô tả giao dịch khách chỉ dùng Bill/Booking', () => {
  it('dòng thanh toán: mã chuyến + Giấy báo nợ #N nội bộ → Bill/Booking của khách', () => {
    assert.equal(
      customerStatementNote(`Thanh toán chuyến ${TRIP} — Giấy báo nợ #12`, TRIP, BILL),
      `Thanh toán chuyến ${BILL}`,
    );
    // Dấu gạch ngang khác trong dữ liệu cũ cũng phải được lược bỏ tham chiếu #N.
    assert.equal(
      customerStatementNote(`Thanh toán chuyến ${TRIP} – Giấy báo nợ #12`, TRIP, BILL),
      `Thanh toán chuyến ${BILL}`,
    );
  });

  it('dòng doanh thu / phí chi hộ / điều chỉnh: thay mã chuyến bằng Bill/Booking', () => {
    assert.equal(customerStatementNote(`Doanh thu chuyến ${TRIP}`, TRIP, BILL), `Doanh thu chuyến ${BILL}`);
    assert.equal(customerStatementNote(`Phí chi hộ chuyến TRP-202611-0522`, 'TRP-202611-0522', BILL), `Phí chi hộ chuyến ${BILL}`);
    assert.equal(
      customerStatementNote(`Điều chỉnh phí chi hộ chuyến TRP-202612-0116`, 'TRP-202612-0116', BILL),
      `Điều chỉnh phí chi hộ chuyến ${BILL}`,
    );
    assert.equal(
      customerStatementNote(`Doanh thu và phụ phí nhiên liệu chuyến ${TRIP}`, TRIP, BILL),
      `Doanh thu và phụ phí nhiên liệu chuyến ${BILL}`,
    );
  });

  // SIL-1489 QA-3 (02/12, build e53ef2f5) — limb còn lại: row '(Hoàn tác)'
  // (reverse phí chi hộ, note thật của ledger.service) và companion 'Điều
  // chỉnh' (source-change / advance-settlement-reversal) phải đọc Bill/Booking
  // của chuyến gốc — 0× mã nội bộ TRP-.
  it('row (Hoàn tác) phí chi hộ: note giữ đuôi (Hoàn tác), mã chuyến → Bill/Booking', () => {
    const note = customerStatementNote(`Phí chi hộ chuyến TRP-202611-0104 (Hoàn tác)`, 'TRP-202611-0104', BILL);
    assert.equal(note, `Phí chi hộ chuyến ${BILL} (Hoàn tác)`);
    assert.doesNotMatch(note ?? '', /TRP-/);
  });

  it('companion Điều chỉnh phí chi hộ: mã chuyến → Bill/Booking, không còn TRP-', () => {
    const note = customerStatementNote(`Điều chỉnh phí chi hộ chuyến TRP-202611-0109`, 'TRP-202611-0109', BILL);
    assert.equal(note, `Điều chỉnh phí chi hộ chuyến ${BILL}`);
    assert.doesNotMatch(note ?? '', /TRP-/);
  });

  it('reversal/companion khi chuyến thiếu Bill/Booking: mã nội bộ vẫn bị lược, không bịa số', () => {
    assert.equal(
      customerStatementNote(`Phí chi hộ chuyến TRP-202611-0144 (Hoàn tác)`, 'TRP-202611-0144', null),
      'Phí chi hộ chuyến (Hoàn tác)',
    );
    assert.equal(
      customerStatementNote(`Điều chỉnh phí chi hộ chuyến TRP-202611-0149`, 'TRP-202611-0149', null),
      'Điều chỉnh phí chi hộ chuyến',
    );
  });

  it('dòng Giấy báo nợ: bỏ #N nội bộ, giữ khái niệm + số Bill/Booking khách', () => {
    assert.equal(
      customerStatementNote(`Giấy báo nợ #12 · ${BILL}`, null, BILL),
      `Giấy báo nợ · ${BILL}`,
    );
    assert.equal(customerStatementNote('Thanh toán Giấy báo nợ #12', null, BILL), 'Thanh toán Giấy báo nợ');
  });

  it('không có Bill/Booking: mã nội bộ vẫn bị lược — không bịa số thay thế', () => {
    assert.equal(
      customerStatementNote(`Thanh toán chuyến ${TRIP} — Giấy báo nợ #12`, TRIP, null),
      'Thanh toán chuyến',
    );
  });

  it('mô tả không dính mã nội bộ giữ nguyên từng chữ (kể cả số phiếu thu khách)', () => {
    assert.equal(customerStatementNote('Thanh toán — giữ ở trạng thái chưa phân bổ', null, BILL), 'Thanh toán — giữ ở trạng thái chưa phân bổ');
    assert.equal(customerStatementNote('Thu tiền QA-AUD/00863', null, BILL), 'Thu tiền QA-AUD/00863');
    assert.equal(customerStatementNote(null, TRIP, BILL), null);
    assert.equal(customerStatementNote('   ', TRIP, BILL), '   ');
  });
});
