import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { identityLabel, identityLabels, identityLabelKey, operationalLabel, type MasterDataNamed } from './master-data-label';

// SIL-1511 (LCL-03) fixture — the QA staging pair: two 'KCN Đồng Văn'
// routes, Hà Nam vs Ninh Bình. Route A's operational label is the picker
// option QA selected ('KCN ĐÔNG VĂN, HÀ NAM'); route B is the sibling the
// grid confused it with ('KCN Đồng Văn, Ninh Bình').
const ROUTE_A: MasterDataNamed = {
  id: 9, name: 'KCN Đồng Văn, Hà Nam', shortName: 'KCN ĐÔNG VĂN, HÀ NAM', code: 'KCN Đồng Văn',
};
const ROUTE_B: MasterDataNamed = {
  id: 10, name: 'KCN Đồng Văn, Ninh Bình', shortName: 'KCN ĐÔNG VĂN, NINH BÌNH', code: 'KCN Đồng Văn',
};

describe('operationalLabel — house display law (trimmed shortName, else name)', () => {
  test('shortName wins when it carries a value', () => {
    assert.equal(operationalLabel(ROUTE_A), 'KCN ĐÔNG VĂN, HÀ NAM');
    assert.equal(operationalLabel({ id: 1, name: 'NEWEB Việt Nam', shortName: '  NEWEB  ' }), 'NEWEB');
  });
  test('a blank shortName falls back to the full name (never a blank label)', () => {
    assert.equal(operationalLabel({ id: 1, name: 'KCN Quế Võ, Bắc Ninh', shortName: '   ' }), 'KCN Quế Võ, Bắc Ninh');
    assert.equal(operationalLabel({ id: 1, name: 'KCN Quế Võ, Bắc Ninh', shortName: null }), 'KCN Quế Võ, Bắc Ninh');
  });
});

describe('identityLabelKey — the identity equality law', () => {
  test('labels that normalize equal compare equal; province-carrying labels do not', () => {
    assert.equal(identityLabelKey('  KCN   ĐỒNG VĂN '), identityLabelKey('kcn đồng văn'));
    assert.notEqual(identityLabelKey(operationalLabel(ROUTE_A)), identityLabelKey(operationalLabel(ROUTE_B)));
  });
});

describe('identityLabels — one label law with explicit same-name disambiguation', () => {
  test('two-same-name routes stay distinguishable under the picker label law', () => {
    const labels = identityLabels([ROUTE_A, ROUTE_B]);
    assert.equal(labels.get(9), 'KCN ĐÔNG VĂN, HÀ NAM');
    assert.equal(labels.get(10), 'KCN ĐÔNG VĂN, NINH BÌNH');
  });

  test('labels that normalize equal disambiguate explicitly via the full name (names carry the province)', () => {
    const twinA: MasterDataNamed = { id: 21, name: 'KCN Đồng Văn, Hà Nam', shortName: 'KCN ĐỒNG VĂN', code: 'DV1' };
    const twinB: MasterDataNamed = { id: 22, name: 'KCN Đồng Văn, Ninh Bình', shortName: 'KCN ĐỒNG VĂN', code: 'DV2' };
    const labels = identityLabels([twinA, twinB, ROUTE_A]);
    assert.equal(labels.get(21), 'KCN Đồng Văn, Hà Nam');
    assert.equal(labels.get(22), 'KCN Đồng Văn, Ninh Bình');
    // A non-colliding sibling keeps its operational label.
    assert.equal(labels.get(9), 'KCN ĐÔNG VĂN, HÀ NAM');
  });

  test('equal full names escalate to name + business code, then name + id', () => {
    const sameName: MasterDataNamed = { id: 31, name: 'KCN Đồng Văn', shortName: 'KCN ĐỒNG VĂN', code: 'DV-HN' };
    const sameNameTwin: MasterDataNamed = { id: 32, name: 'KCN Đồng Văn', shortName: 'KCN ĐỒNG VĂN', code: 'DV-NB' };
    const labels = identityLabels([sameName, sameNameTwin]);
    assert.equal(labels.get(31), 'KCN Đồng Văn (DV-HN)');
    assert.equal(labels.get(32), 'KCN Đồng Văn (DV-NB)');

    const codeless: MasterDataNamed = { id: 41, name: 'KCN Đồng Văn', shortName: 'KCN ĐỒNG VĂN', code: null };
    const codelessTwin: MasterDataNamed = { id: 42, name: 'KCN Đồng Văn', shortName: 'KCN ĐỒNG VĂN', code: '' };
    const lastResort = identityLabels([codeless, codelessTwin]);
    assert.equal(lastResort.get(41), 'KCN Đồng Văn (#41)');
    assert.equal(lastResort.get(42), 'KCN Đồng Văn (#42)');
  });

  test('identityLabel resolves one row against its siblings (quote diagnostic law)', () => {
    assert.equal(identityLabel(ROUTE_A, [ROUTE_B]), 'KCN ĐÔNG VĂN, HÀ NAM');
    assert.equal(
      identityLabel({ id: 21, name: 'KCN Đồng Văn, Hà Nam', shortName: 'KCN ĐỒNG VĂN' }, [
        { id: 22, name: 'KCN Đồng Văn, Ninh Bình', shortName: 'KCN ĐỒNG VĂN' },
      ]),
      'KCN Đồng Văn, Hà Nam',
    );
  });
});
