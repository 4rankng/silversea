// SIL-1506 (EXP 08) — exported statement dates use the VIETNAM business date,
// the same law as the period filter (statementPeriodBounds resolves Vietnam
// cutoffs). QA shape: receipt P2-R101-1247 recorded 2026-11-28T18:30Z is
// business date 29/11 (portal + ledger agree) but PDF/XLSX printed 28/11 from
// a UTC slice — the receipt leaked into the 29/11-only export labeled 28/11.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { isoDateVn } from '../../lib/vn-date';

describe('isoDateVn — Vietnam business date across the UTC day boundary', () => {
  test('late-evening UTC timestamps roll to the next Vietnam day', () => {
    // The exact P2-R101-1247 repro: 2026-11-28T18:30Z = 29/11 01:30 ICT.
    assert.equal(isoDateVn('2026-11-28T18:30:00Z'), '2026-11-29');
    assert.equal(isoDateVn(new Date('2026-11-28T17:00:01Z')), '2026-11-29');
  });

  test('same-day Vietnam timestamps stay on the same day', () => {
    assert.equal(isoDateVn('2026-11-29T10:00:00+07:00'), '2026-11-29');
    // 23:59:59 ICT is still 28/11 in Vietnam (16:59:59Z).
    assert.equal(isoDateVn('2026-11-28T16:59:59Z'), '2026-11-28');
    // Midnight rollover ICT: 17:00:00Z starts the next Vietnam day.
    assert.equal(isoDateVn('2026-11-28T17:00:00Z'), '2026-11-29');
  });
});
