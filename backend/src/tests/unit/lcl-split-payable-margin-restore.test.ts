// SIL-1513 — "Tách nhóm" (whole-group COST split) làm mất payable + margin:
// cả ô Cước trả ĐV lẫn ô Lợi nhuận về dash trên bảng Kiểm soát lô hàng (fixture
// QA-DEC-LCL-GRP-A/B). Root cause: luật đọc (deriveDebitCarrierPayableCell)
// chỉ mở kênh tiền đã lưu (costGroupFreightManual ?? planned_carrier_cost) khi
// lô CÒN costGroupId — còn split thì khôi phục đúng tiền per-lot vào kênh đó
// (SIL-493 giữ 100% cước trả trên Lô 1: manual sống qua dissolve +
// planned_carrier_cost mirror; thành viên giữ dấu 0₫ SIL-492) rồi MỚI xóa
// costGroupId. Read-path only: dữ liệu lưu sau split đã money-neutral.
//
// Fixture (đúng hình QA): 2 lô cước thu 1.734.000₫ + phụ phí dầu 270.000₫
// (Tổng thu 2.004.000₫/lô) + 1 payable xe 120.000₫ trên lô chủ (B). Trước
// split: A trả 0 ₫ / lợi nhuận 2.004.000₫, B trả 120.000₫ / lợi nhuận
// 1.884.000₫ (aggregate 3.888.000₫). Sau split phải hiển thị GIỐNG HỆT.
// Luật unit-only (no db, 2026-10-19 owner ruling) — pure seams:
// deriveDebitCarrierPayableCell + applyDebitRateOverridesToCells +
// computeDebitBoardProfit.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveDebitCarrierPayableCell } from '../../services/debit-settlement-shared';
import {
  applyDebitRateOverridesToCells,
  computeDebitBoardProfit,
  type DebitBoardDerivedCells,
} from '../../services/accounting-debit-close.service';

// Fixture QA-DEC-LCL-GRP-A/B — "Gán xe nhóm" (SIL-492) lưu tiền nhóm per-lot:
// Lô 1 (B) manual '120000' + planned '120000', thành viên (A) planned '0'.
// Whole-group "Tách nhóm" (unmergeLclGroup COST arm) khôi phục đúng các kênh
// đó (B: manual sống qua dissolveGroupMembershipPatch + planned mirror kept;
// A: planned '0' giữ nguyên) và chỉ xóa costGroupId/costGroupOrder.
const GROUP = 'cost-qa-dec-lcl-grp';
type PayableFacts = Parameters<typeof deriveDebitCarrierPayableCell>[0];

const preSplit: Record<'A' | 'B', PayableFacts> = {
  A: { trips: [], costGroupId: GROUP, costGroupOrder: 2, costGroupFreightManual: null, plannedCosts: ['0'] },
  B: { trips: [], costGroupId: GROUP, costGroupOrder: 1, costGroupFreightManual: '120000', plannedCosts: ['120000'] },
};
const postSplit: Record<'A' | 'B', PayableFacts> = {
  A: { trips: [], costGroupId: null, costGroupOrder: null, costGroupFreightManual: null, plannedCosts: ['0'] },
  B: { trips: [], costGroupId: null, costGroupOrder: null, costGroupFreightManual: '120000', plannedCosts: ['120000'] },
};

// Cột THU của fixture: Cước thu 1.734.000₫ + Phụ PS 270.000₫ = Tổng thu
// 2.004.000₫/lô (Lạch Huyện / Phát sinh CUS chưa có — ô chưa xác định).
const thuChannels = {
  cuocThu: '1734000', cuocThuKnown: true,
  lachHuyen: null, lachHuyenKnown: false,
  phuPs: '270000', phuPsKnown: true,
  phatSinhCus: null, phatSinhCusKnown: false,
};

function projectRow(facts: PayableFacts) {
  const payable = deriveDebitCarrierPayableCell(facts);
  const derived: DebitBoardDerivedCells = {
    ...thuChannels,
    cuocTraDv: payable.value, cuocTraDvKnown: payable.known,
    lachHuyenDv: null, lachHuyenDvKnown: false,
    phatSinhDv: null, phatSinhDvKnown: false,
    phiRu: null,
  };
  const cells = applyDebitRateOverridesToCells(derived, undefined);
  return {
    payable,
    tongThu: cells.thu.tongThu,
    tongTra: cells.tra.tong1,
    loiNhuan: computeDebitBoardProfit(cells.thu.tongThu, cells.tra.tong1, null),
  };
}

describe('SIL-1513 — Tách nhóm giữ payable + margin (QA-DEC-LCL-GRP-A/B)', () => {
  test('lô chủ giữ payable 120.000₫ sau split — ô đọc tiền, không dash', () => {
    const row = projectRow(postSplit.B);
    assert.deepEqual(row.payable, { value: '120000', known: true });
    assert.equal(row.tongTra, '120000', 'Tổng trả tính lại');
    assert.equal(row.loiNhuan, '1884000', 'Lợi nhuận 2.004.000 − 120.000');
  });

  test('lô thành viên đọc dấu 0₫ đã lưu — Tổng trả + Lợi nhuận tính lại', () => {
    const row = projectRow(postSplit.A);
    assert.deepEqual(row.payable, { value: '0', known: true }, '0₫ thành viên là số biết — không bao giờ dash');
    assert.equal(row.tongTra, '0');
    assert.equal(row.loiNhuan, '2004000');
  });

  test('money-neutral: hiển thị sau split GIỐNG trước split — aggregate margin 3.888.000₫ giữ nguyên', () => {
    for (const lot of ['A', 'B'] as const) {
      assert.deepEqual(projectRow(postSplit[lot]), projectRow(preSplit[lot]),
        `ô tiền lô ${lot} sau split phải khôi phục đúng trạng thái trước split`);
    }
    const aggregate = Number(projectRow(postSplit.A).loiNhuan) + Number(projectRow(postSplit.B).loiNhuan);
    assert.equal(aggregate, 3_888_000, '2.004.000 + 1.884.000 — margin tổng không đổi qua tách nhóm');
  });

  test('giá trị thật sự chưa xác định vẫn là named gap — không bịa 0₫, không dash che tiền biết', () => {
    // Lô tách ra nhưng KHÔNG có tiền lưu ở kênh nào (không manual, không
    // planned, không chân) → ô stays unknown ("Thiếu cước trả ĐV"), Tổng trả
    // + Lợi nhuận chưa tính được — đúng luật honest-null, khác hẳn lỗi cũ
    // (dash CHE tiền đã biết của lô chủ).
    const empty = projectRow({
      trips: [], costGroupId: null, costGroupOrder: null,
      costGroupFreightManual: null, plannedCosts: [null, null],
    });
    assert.deepEqual(empty.payable, { value: null, known: false });
    assert.equal(empty.tongTra, null);
    assert.equal(empty.loiNhuan, null);
    // Tiền dấu trên chân chuyến vẫn thắng kênh lưu (thứ tự đọc không đổi).
    const stamped = deriveDebitCarrierPayableCell({
      trips: [{ externalFreightCost: '120000' }],
      costGroupId: null, costGroupOrder: null,
      costGroupFreightManual: '1', plannedCosts: ['2'],
    });
    assert.deepEqual(stamped, { value: '120000', known: true });
  });
});
