// The Kiểm soát lô hàng board's Cước trả ĐV cell — ONE payable law shared
// with the Chọn Debit settlement facts (deriveDebitCarrierPayableCell):
//   1. known trip vendor-money rows sum (a stamped 0₫ counts; empty/unpriced
//      rows contribute nothing);
//   2. no known trip row → the cost-group fallback: members 2..N read 0₫
//      ("nhảy tiền"), the principal reads the group's manual Cước trả ĐVVC
//      (the dispatcher's entry — it beats the mirrored plan cost), else the
//      first non-null plan cost;
//   3. nothing known anywhere → unknown (null) — "Thiếu cước trả ĐV", never
//      a fabricated 0₫.
// Pins the 120.000₫-entry repro: the manual entry must survive reload on the
// principal and never leak onto a member.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveDebitCarrierPayableCell } from '../../services/debit-settlement-shared';

describe('deriveDebitCarrierPayableCell — the Cước trả ĐV cell law', () => {
  test('a known trip stamp wins and survives any group facts', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: [{ externalFreightCost: '120000' }],
      costGroupId: 'g-1', costGroupOrder: 1,
      costGroupFreightManual: '999', plannedCosts: ['111'],
    });
    assert.deepEqual(cell, { value: '120000', known: true });
  });

  test('known trip rows sum; unpriced rows contribute nothing', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: [{ externalFreightCost: '120000' }, { externalFreightCost: null }, { externalFreightCost: '' }],
      costGroupId: null, costGroupOrder: null, costGroupFreightManual: null, plannedCosts: [],
    });
    assert.deepEqual(cell, { value: '120000', known: true });
  });

  test('a stamped 0₫ trip row is KNOWN — the member-zero law renders 0₫, not empty', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: [{ externalFreightCost: '0' }],
      costGroupId: null, costGroupOrder: null, costGroupFreightManual: null, plannedCosts: [],
    });
    assert.deepEqual(cell, { value: '0', known: true });
  });

  test('the group principal reads the manual entry first, plan cost second', () => {
    const manual = deriveDebitCarrierPayableCell({
      trips: [],
      costGroupId: 'g-1', costGroupOrder: 1,
      costGroupFreightManual: '120000', plannedCosts: ['777'],
    });
    assert.deepEqual(manual, { value: '120000', known: true });
    const mirrored = deriveDebitCarrierPayableCell({
      trips: [],
      costGroupId: 'g-1', costGroupOrder: 1,
      costGroupFreightManual: null, plannedCosts: [null, '777', '888'],
    });
    assert.deepEqual(mirrored, { value: '777', known: true }, 'first non-null plan cost across the fulfillments');
  });

  test('a member lot (order > 1) reads 0₫ even with stale stored money', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: [],
      costGroupId: 'g-1', costGroupOrder: 2,
      costGroupFreightManual: '120000', plannedCosts: ['555'],
    });
    assert.deepEqual(cell, { value: '0', known: true });
  });

  test('nothing known anywhere stays unknown — an absent price is never a 0₫', () => {
    const cell = deriveDebitCarrierPayableCell({
      trips: [{ externalFreightCost: null }],
      costGroupId: null, costGroupOrder: null, costGroupFreightManual: null, plannedCosts: [null],
    });
    assert.deepEqual(cell, { value: null, known: false });
    const ungroupedNoPlan = deriveDebitCarrierPayableCell({
      trips: [],
      costGroupId: null, costGroupOrder: null, costGroupFreightManual: null, plannedCosts: [],
    });
    assert.deepEqual(ungroupedNoPlan, { value: null, known: false });
  });
});
