// SIL-1361 (FIN-05) — wiring contract: the receipt allocation, the receivable
// snapshot and the statement fold must all resolve a billed obligation
// through debit_note_lots (the cost-lock Debit Note links its lot there — its
// frozen lines are ADHOC and carry no source id). Source-scan pins only (no
// app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(join(here, '..', '..', relative), 'utf8');

describe('receipt allocation resolves billed obligations through debit_note_lots', () => {
  const source = read('services/payment-allocation.service.ts');

  it('joins debit_note_lots → trips so an ADHOC-line bill is never "0 nợ"', () => {
    assert.match(source, /\.from\(s\.debitNoteLots\)/);
    assert.match(source, /eq\(s\.trips\.shipmentId, s\.debitNoteLots\.shipmentId\)/);
    // The merged rows feed BOTH the document totals and the trip authority.
    assert.match(source, /const allDocumentRows = \[\.\.\.documentRows, \.\.\.lotDocumentRows\]/);
    assert.match(source, /for \(const row of allDocumentRows\) \{\s*\n\s*if \(row\.sourceTripId == null\) continue;/);
  });

  it('keeps the invoice reference on payments against a billed obligation', () => {
    assert.match(source, /Giấy báo nợ #\$\{allocation\.billingDocumentId\}/);
  });
});

describe('receivable snapshot shares the same billed-trip authority', () => {
  const source = read('services/customer-receivable-authority.service.ts');

  it('folds the lot trips into the document source trips (unpaid-trip list + de-dup)', () => {
    assert.match(source, /\.from\(s\.debitNoteLots\)/);
    assert.match(source, /docById\.get\(row\.documentId\)\?\.sourceTripIds\.add\(row\.tripId\)/);
  });

  it('tách riêng tiền chưa ghép — unapplied cash is its own figure, never FIFO-netted', () => {
    assert.match(source, /const unappliedCash = unappliedCreditRows/);
    assert.match(source, /unappliedCash,/);
    // The aging entries are obligations only: no synthetic credit push may
    // fold unapplied receipts back into the debt.
    const syntheticBlock = source.slice(source.indexOf('const syntheticEntries'), source.indexOf('const { aging, openInvoices }'));
    assert.doesNotMatch(syntheticBlock, /credit: Number\(row\.credit/);
  });
});

describe('customer statement folds the bill charges into the monthly rows', () => {
  const source = read('services/statement-customer.service.ts');

  it('adds one charge row per issued bill and drops the charges the bill covers', () => {
    assert.match(source, /\.\.\.buildDebitNoteChargeRows\(docChargeSources\)/);
    assert.match(source, /isChargeRowCoveredByBilledAuthority\(row, coveredTripIds, coveredExpenseIds\)/);
  });

  it('reports unapplied cash on the wire', () => {
    assert.match(source, /unappliedCash: receivableSnapshot\.unappliedCash/);
  });
});
