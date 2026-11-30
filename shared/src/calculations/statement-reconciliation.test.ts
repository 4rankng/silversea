import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { statementReconciliation } from './statement-reconciliation';

/**
 * SIL-1444 round 3 — the printed equation must be an ARITHMETIC IDENTITY on
 * every dataset (QA #13177: "the same reconciliation equation is
 * arithmetically false for Long Minh … off by 12.775.000 ₫").
 *
 * Law under test:
 *   totalOutstanding − unappliedCash − difference === closingBalance
 * with difference DERIVED (never refitted) and the closing always the
 * statement's own row metric.
 */
describe('statementReconciliation', () => {
  it('holds the identity on QA 1128 (clean: 0 − 17.453 = −17.453)', () => {
    const recon = statementReconciliation({
      totalOutstanding: 0,
      unappliedCash: 17453,
      closingBalance: -17453,
    });
    assert.equal(recon.difference, 0);
    assert.equal(recon.totalOutstanding - recon.unappliedCash - recon.difference, recon.closingBalance);
  });

  it('exposes the Long Minh gap (QA #13177) as its own reconciling item: 12.775.000 ₫', () => {
    // QA's API numbers: totalOutstanding 312.265.482, unappliedCash 2.673.000,
    // periodSummary closing 296.817.482 (= debitTotal 335.384.357 − creditTotal 38.566.875).
    const recon = statementReconciliation({
      totalOutstanding: 312265482,
      unappliedCash: 2673000,
      closingBalance: 296817482,
    });
    assert.equal(recon.difference, 12775000);
    // The bridge QA demanded: 312.265.482 − 2.673.000 − 12.775.000 = 296.817.482.
    assert.equal(recon.totalOutstanding - recon.unappliedCash - recon.difference, recon.closingBalance);
  });

  it('keeps snapshot drift visible as a signed item (unapplied claims more than the rows)', () => {
    const recon = statementReconciliation({
      totalOutstanding: 0,
      unappliedCash: 40000,
      ledgerRows: [{ balance: '-35316' }],
    });
    // Rows close at −35.316 while the snapshot claims 40.000 unapplied.
    assert.equal(recon.closingBalance, -35316);
    assert.equal(recon.difference, -4684);
    assert.equal(recon.totalOutstanding - recon.unappliedCash - recon.difference, recon.closingBalance);
  });

  it('falls back to the statement row metric when no period summary is present', () => {
    const recon = statementReconciliation({
      totalOutstanding: 1250000,
      unappliedCash: 0,
      closingBalance: undefined,
      ledgerRows: [{ balance: '-17453' }],
    });
    assert.equal(recon.closingBalance, -17453);
    assert.equal(recon.difference, 1250000 + 17453);
    assert.equal(recon.totalOutstanding - recon.unappliedCash - recon.difference, recon.closingBalance);
  });

  it('treats missing snapshot metrics as zero', () => {
    const recon = statementReconciliation({ closingBalance: 0 });
    assert.equal(recon.totalOutstanding, 0);
    assert.equal(recon.unappliedCash, 0);
    assert.equal(recon.difference, 0);
  });
});
