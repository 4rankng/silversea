/**
 * PM 30/11 v2 Câu 4 — TÁCH 02 LUỒNG chi tiền lái xe, tách bạch trên Sổ quỹ.
 *
 * The ledger note is the Sổ quỹ face of a driver payout. Lương tháng and
 * tiền đường/chi hộ must never share a label: a money book that reads
 * "Thanh toán lương" for a road-money reimbursement merges the two streams
 * the rule separates. Pins the real note builder — salary keeps its historic
 * contract, the expense stream gets its own label.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildDriverPayoutNote } from '../../services/financial.service';

describe('buildDriverPayoutNote — hai luồng chi tiền tách bạch trên Sổ quỹ', () => {
  test('default (không khai kind) giữ hợp đồng cũ "Thanh toán lương"', () => {
    assert.equal(
      buildDriverPayoutNote({ driverId: 1, amount: 500_000, method: 'CASH', payoutDate: '2026-12-10' }),
      'Thanh toán lương (tiền mặt) — 2026-12-10',
    );
  });

  test('payoutKind SALARY tường minh cũng là luồng lương', () => {
    assert.equal(
      buildDriverPayoutNote({ driverId: 1, amount: 500_000, method: 'BANK', payoutDate: '2026-12-10', payoutKind: 'SALARY', note: 'Lương T11' }),
      'Thanh toán lương (chuyển khoản) — 2026-12-10 — Lương T11',
    );
  });

  test('payoutKind EXPENSE — tiền đường/chi hộ mang nhãn luồng riêng, không bao giờ đọc là lương', () => {
    const note = buildDriverPayoutNote({
      driverId: 1, amount: 200_000, method: 'CASH', payoutDate: '2026-12-05',
      payoutKind: 'EXPENSE', note: 'Phiếu chi tiền đường',
    });
    assert.equal(note, 'Thanh toán tiền đường/chi hộ (tiền mặt) — 2026-12-05 — Phiếu chi tiền đường');
    assert.ok(!note.includes('Thanh toán lương'), 'luồng EXPENSE không được mang nhãn lương');
  });

  test('EXPENSE không kèm ghi chú vẫn trọn vẹn nhãn luồng + ngày', () => {
    assert.equal(
      buildDriverPayoutNote({ driverId: 1, amount: 1, method: 'BANK', payoutDate: '2026-12-07', payoutKind: 'EXPENSE' }),
      'Thanh toán tiền đường/chi hộ (chuyển khoản) — 2026-12-07',
    );
  });
});
