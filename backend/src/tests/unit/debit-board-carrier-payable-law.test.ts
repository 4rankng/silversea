// QA13-09 — Cước trả ĐV trên bảng Kiểm soát lô hàng (chot-debit): một lô LCL
// có cước trả ĐV THẬT mà luồng ghép LCL đã đóng dấu (vd 120.000₫) phải hiện
// trên bảng, không còn ô trống. Luật thuần (no db, no app boot — BE unit-only
// ruling 2026-10-19), MỘT derivation dùng chung board + Chọn Debit:
//   1. tiền nhà xe trên các chân live: cộng các dòng ĐÃ BIẾT (dấu 0₫ của
//      luật thành viên cũng là dấu thật; chân chưa định giá góp 0) — luật
//      cũ 'mọi chân phải có giá' vứt bỏ dấu thật khi lô có chân thứ hai chưa
//      đóng dấu (các seam tiền LCL chỉ đóng MỖI lô MỘT chân — first hit
//      wins), nên Lô 1 có 120.000₫ trên chân chạy vẫn hiện TRỐNG trong khi
//      Lớp 2 (composeLotPayableCosts, K2.74) hiện đúng tiền đó;
//   2. không chân nào biết → fallback nhóm ghép FIN-04: lô 2..N = 0₫ "nhảy
//      tiền"; Lô 1 = Cước trả ĐVVC gõ tay, else planned_carrier_cost — quét
//      TẤT CẢ fulfillment active lấy giá không-null ĐẦU TIÊN (fulfillment
//      tạo lại sau mirror bắt đầu null, không được che dấu tiền đã đóng);
//   3. không số nào biết → null (honest "Thiếu cước trả ĐV" — không bịa 0₫).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deriveDebitCarrierPayableCell, isCarrierPayableDeferred } from '../../services/debit-settlement-shared';

const trips = (...costs: Array<string | null>) => costs.map((externalFreightCost) => ({ externalFreightCost }));

describe('deriveDebitCarrierPayableCell (QA13-09)', () => {
  it('Lô 1 một chân đã đóng dấu 120.000₫ → ô đọc 120000', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: trips('120000'),
      costGroupId: 'g1', costGroupOrder: 1, costGroupFreightManual: null, plannedCosts: [],
    });
    assert.deepEqual(cell, { value: '120000', known: true });
  });

  it('QA13-09 lõi: hai chân live, chỉ chân một có dấu 120.000₫ → ô đọc 120000 (trước đây TRỐNG)', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: trips('120000', null),
      costGroupId: 'g1', costGroupOrder: 1, costGroupFreightManual: null, plannedCosts: [],
    });
    assert.deepEqual(cell, { value: '120000', known: true });
  });

  it('hai chân cùng có dấu → cộng (giữ luật tổng của bảng cũ)', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: trips('120000', '80000'),
      costGroupId: 'g1', costGroupOrder: 1, costGroupFreightManual: null, plannedCosts: [],
    });
    assert.equal(cell.value, '200000');
  });

  it('dấu 0₫ của luật thành viên là số biết — chân kia chưa giá vẫn đọc 0₫ (không rỗng)', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: trips('0', null),
      costGroupId: 'g1', costGroupOrder: 2, costGroupFreightManual: null, plannedCosts: [],
    });
    assert.deepEqual(cell, { value: '0', known: true });
  });

  it('không chân nào biết → fallback FIN-04: Lô 1 đọc manual 90.000₫, lô phụ 0₫', () => {
    const principal = deriveDebitCarrierPayableCell({
      trips: trips(null), // sidecar chỉ có type — hình FIN-04
      costGroupId: 'g1', costGroupOrder: 1, costGroupFreightManual: '90000', plannedCosts: [],
    });
    assert.deepEqual(principal, { value: '90000', known: true });
    const member = deriveDebitCarrierPayableCell({
      trips: trips(null),
      costGroupId: 'g1', costGroupOrder: 2, costGroupFreightManual: null, plannedCosts: ['0'],
    });
    assert.deepEqual(member, { value: '0', known: true });
  });

  it('Lô 1 không manual → planned cost; manual luôn thắng planned cost', () => {
    const planned = deriveDebitCarrierPayableCell({
      trips: [], costGroupId: 'g1', costGroupOrder: 1, costGroupFreightManual: null, plannedCosts: ['120000'],
    });
    assert.equal(planned.value, '120000');
    const manual = deriveDebitCarrierPayableCell({
      trips: [], costGroupId: 'g1', costGroupOrder: 1, costGroupFreightManual: '90000', plannedCosts: ['120000'],
    });
    assert.equal(manual.value, '90000');
  });

  it('quét planned cost qua nhiều fulfillment: fulfillment tạo lại (null) không che dấu 120.000₫', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: [], costGroupId: 'g1', costGroupOrder: 1, costGroupFreightManual: null,
      plannedCosts: [null, '120000'],
    });
    assert.deepEqual(cell, { value: '120000', known: true });
  });

  it('lô chưa nhóm không có fallback nhóm — chỉ đọc tiền chân', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: trips('120000', null), costGroupId: null, costGroupOrder: null,
      costGroupFreightManual: null, plannedCosts: [],
    });
    assert.equal(cell.value, '120000');
    const empty = deriveDebitCarrierPayableCell({
      trips: trips(null, null), costGroupId: null, costGroupOrder: null,
      costGroupFreightManual: null, plannedCosts: [],
    });
    assert.deepEqual(empty, { value: null, known: false });
  });

  it('honest-empty: nhóm có sẵn, Lô 1 không manual không planned, chân chưa giá → null (không bịa 0₫)', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: trips(null), costGroupId: 'g1', costGroupOrder: 1,
      costGroupFreightManual: null, plannedCosts: [null, null],
    });
    assert.deepEqual(cell, { value: null, known: false });
    const tripLess = deriveDebitCarrierPayableCell({
      trips: [], costGroupId: 'g1', costGroupOrder: 1,
      costGroupFreightManual: null, plannedCosts: [],
    });
    assert.deepEqual(tripLess, { value: null, known: false });
  });

  it('costGroupOrder null đọc như Lô 1 (không rơi vào nhánh 0₫ lô phụ)', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: [], costGroupId: 'g1', costGroupOrder: null,
      costGroupFreightManual: null, plannedCosts: ['60000'],
    });
    assert.equal(cell.value, '60000');
  });
});

describe('isCarrierPayableDeferred (SIL-1512) — trạng thái defer hiển thị', () => {
  // Fixture QA-DEC01-15T-GROUP-A/B: "Gán xe nhóm" + 'Cước trả' bỏ trống +
  // nhà xe ngoài — giá tự xác định từ bảng giá nhà xe sau khi hoàn thành
  // chuyến. Câu hỏi đặt cho KÊNH CỦA CHỦ NHÓM (Lô 1): planned '0' của thành
  // viên và dấu "nhảy tiền" 0₫ trên chân thành viên là di vật của split,
  // không phải câu trả lời về giá.
  const principalUnanswered = { trips: trips(), costGroupFreightManual: null, plannedCosts: [null] };

  it('trước phát lệnh: cả nhóm deferred — giá sẽ hiện sau khi hoàn thành chuyến', () => {
    assert.equal(isCarrierPayableDeferred({ externalCarrier: true, owner: principalUnanswered }), true);
  });

  it('dấu "nhảy tiền" 0₫ / planned \'0\' của THÀNH VIÊN là di vật split — câu hỏi phải dồn về Lô 1', () => {
    // Thành viên sau phát lệnh mang dấu 0₫ + planned '0' trên kênh CỦA MÌNH:
    // hỏi thẳng thành viên thì "đã có câu trả lời" (sai — đó là di vật
    // split). Đúng luật, người gọi hỏi chủ nhóm chưa giá → deferred giữ tới
    // khi giá thật (174.263₫) đóng dấu trên chân Lô 1.
    const memberSplitArtifacts = { trips: trips('0'), costGroupFreightManual: null, plannedCosts: ['0'] };
    assert.equal(isCarrierPayableDeferred({ externalCarrier: true, owner: memberSplitArtifacts }), false);
    assert.equal(isCarrierPayableDeferred({ externalCarrier: true, owner: principalUnanswered }), true);
  });

  it('sau khi hoàn thành: giá 174.263₫ đóng dấu trên chân Lô 1 → hết deferred; split đọc như cũ', () => {
    const owner = { trips: trips('174263'), costGroupFreightManual: null, plannedCosts: [null] };
    assert.equal(isCarrierPayableDeferred({ externalCarrier: true, owner }), false);
    // tỉ lệ lead/follower quan sát được giữ nguyên (174.263₫ lead / 0₫ follower).
    assert.deepEqual(
      deriveDebitCarrierPayableCell({ trips: trips('174263'), costGroupId: 'g1', costGroupOrder: 1, costGroupFreightManual: null, plannedCosts: [null] }),
      { value: '174263', known: true },
    );
    assert.deepEqual(
      deriveDebitCarrierPayableCell({ trips: trips('0'), costGroupId: 'g1', costGroupOrder: 2, costGroupFreightManual: null, plannedCosts: ['0'] }),
      { value: '0', known: true },
    );
  });

  it('Cước trả ĐVVC gõ tay / planned đã mirror → giá đã chốt trước, không deferred', () => {
    assert.equal(isCarrierPayableDeferred({ externalCarrier: true, owner: { trips: trips(), costGroupFreightManual: '90000', plannedCosts: [null] } }), false);
    assert.equal(isCarrierPayableDeferred({ externalCarrier: true, owner: { trips: trips(), costGroupFreightManual: null, plannedCosts: ['120000'] } }), false);
  });

  it('dấu 0₫ thật trên kênh chủ nhóm là câu trả lời (money law — 0 là giá trị)', () => {
    assert.equal(isCarrierPayableDeferred({ externalCarrier: true, owner: { trips: trips('0'), costGroupFreightManual: null, plannedCosts: [] } }), false);
    assert.equal(isCarrierPayableDeferred({ externalCarrier: true, owner: { trips: trips(), costGroupFreightManual: '0', plannedCosts: [] } }), false);
  });

  it('xe nội bộ không có "bảng giá nhà xe" để tự xác định → không bao giờ deferred', () => {
    assert.equal(isCarrierPayableDeferred({ externalCarrier: false, owner: principalUnanswered }), false);
  });
});
