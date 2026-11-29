// FIN-04 (QA 29/11) — the payable-close carrier law: a grouped lot's vendor is
// the dispatch-saved group identity ("phân bổ xe" fulfillment channel, the
// same saved group Dispatch renders); other lots derive from their trips, with
// the saved plan only filling a lot whose trips yield nothing. Pins the ONE
// derivation both the chốt-debit board and the Chọn Debit settlement guard
// share.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  lotCarrierKeys,
  plannedCarrierKey,
  type CarrierDerivationEntry,
} from '../../services/debit-settlement-shared';

const tripEntry = (entry: Partial<CarrierDerivationEntry>): CarrierDerivationEntry => ({
  plate: null, carrierId: null, externalId: null, externalPlate: null, ...entry,
});

describe('plannedCarrierKey — the saved group identity', () => {
  test('EXTERNAL with a carrier customer → CUST key', () => {
    assert.equal(plannedCarrierKey({ carrierType: 'EXTERNAL', externalCarrierId: 555 }), 'CUST:555');
  });
  test('EXTERNAL without an identity → null, never fabricated', () => {
    assert.equal(plannedCarrierKey({ carrierType: 'EXTERNAL', externalCarrierId: null }), null);
  });
  test('OWN → the internal-fleet key', () => {
    assert.equal(plannedCarrierKey({ carrierType: 'OWN', externalCarrierId: null }), 'OWN');
  });
  test('absent / unknown shape → null', () => {
    assert.equal(plannedCarrierKey(null), null);
    assert.equal(plannedCarrierKey(undefined), null);
    assert.equal(plannedCarrierKey({ carrierType: null, externalCarrierId: 555 }), null);
  });
});

describe('lotCarrierKeys — grouped lots keep the dispatch carrier', () => {
  test('grouped + saved EXTERNAL identity wins even when trips are identity-less', () => {
    const keys = lotCarrierKeys(
      [tripEntry({}), tripEntry({ plate: '51C-1.23' })],
      { carrierType: 'EXTERNAL', externalCarrierId: 555 },
      true,
    );
    assert.deepEqual(keys, ['CUST:555']);
  });
  test('grouped + saved OWN identity → OWN', () => {
    assert.deepEqual(lotCarrierKeys([], { carrierType: 'OWN', externalCarrierId: null }, true), ['OWN']);
  });
  test('grouped without a saved identity still derives from trips', () => {
    assert.deepEqual(lotCarrierKeys([tripEntry({ externalId: 7 })], null, true), ['CUST:7']);
  });
  test('grouped with nothing resolvable → empty (the guard names the lot)', () => {
    assert.deepEqual(lotCarrierKeys([tripEntry({})], null, true), []);
  });
  test('ungrouped lots keep the trip-first law unchanged', () => {
    assert.deepEqual(lotCarrierKeys([tripEntry({ plate: '29H-1.11' })], { carrierType: 'EXTERNAL', externalCarrierId: 555 }, false), ['OWN']);
  });
  test('ungrouped + identity-less trips fall back to the saved plan', () => {
    assert.deepEqual(lotCarrierKeys([], { carrierType: 'EXTERNAL', externalCarrierId: 555 }, false), ['CUST:555']);
  });
  test('ungrouped with nothing → empty', () => {
    assert.deepEqual(lotCarrierKeys([tripEntry({})], null, false), []);
  });
});
