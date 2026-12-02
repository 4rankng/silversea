// SIL-1361 (FIN-05) wave 2 — the QA repro: one 180.000 ₫ Giấy báo nợ whose
// money exists only at document level, receipts of 61.000 ₫ + 119.000 ₫ each
// reporting "phân bổ 0 ₫ vào 0 khoản nợ" and landing whole as unapplied cash.
// The receipt engine must seed every issued bill as an allocation authority
// even when no trip resolves to it, and a doc-anchored payment must journal
// on the document itself — never on txnId 0 (the unapplied-cash marker).
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  planOldestDueAllocations,
  type ReceivableAllocationCandidate,
} from '../../services/payment-allocation.service';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(join(here, '..', '..', relative), 'utf8');

const bill180k: ReceivableAllocationCandidate = {
  sourceTripId: null,
  targetType: 'BILLING_DOCUMENT',
  targetId: 9,
  billingDocumentId: 9,
  originalDueDate: '2026-12-05',
  processingDueDate: null,
  effectiveDueDate: '2026-12-05',
  issueTimestamp: '2026-11-28T09:00:00.000Z',
  ledgerId: 9,
};

const outstandingOf = (entries: Array<[string, number]>) => new Map(entries);

describe('planOldestDueAllocations — the 61k + 119k exact-total repro', () => {
  it('receipt A (61.000 ₫) allocates whole into the only 180.000 ₫ debt', () => {
    const plan = planOldestDueAllocations(
      [bill180k],
      outstandingOf([['BILLING_DOCUMENT:9', 180_000]]),
      61_000,
    );
    assert.equal(plan.length, 1);
    assert.equal(plan[0]!.amount, 61_000);
    assert.equal(plan[0]!.targetType, 'BILLING_DOCUMENT');
    assert.equal(plan[0]!.sourceTripId, null);
    const allocatedTotal = plan.reduce((sum, allocation) => sum + allocation.amount, 0);
    assert.equal(Math.max(0, 61_000 - allocatedTotal), 0); // nothing stays unapplied
  });

  it('receipt B (119.000 ₫) settles the recomputed 119.000 ₫ remainder exactly', () => {
    // After receipt A posts, the engine recomputes the bill outstanding from
    // its allocations (totalInclVat − allocations = 119.000 ₫) — the second
    // plan must consume it whole so 61k + 119k closes the 180k debt.
    const plan = planOldestDueAllocations(
      [bill180k],
      outstandingOf([['BILLING_DOCUMENT:9', 119_000]]),
      119_000,
    );
    assert.equal(plan.length, 1);
    assert.equal(plan[0]!.amount, 119_000);
    const allocatedTotal = plan.reduce((sum, allocation) => sum + allocation.amount, 0);
    assert.equal(Math.max(0, 119_000 - allocatedTotal), 0);
    assert.equal(61_000 + allocatedTotal, 180_000);
  });

  it('money past every outstanding stays unallocated (overpayment law)', () => {
    const plan = planOldestDueAllocations(
      [bill180k],
      outstandingOf([['BILLING_DOCUMENT:9', 180_000]]),
      250_000,
    );
    const allocatedTotal = plan.reduce((sum, allocation) => sum + allocation.amount, 0);
    assert.equal(allocatedTotal, 180_000);
    assert.equal(250_000 - allocatedTotal, 70_000); // unapplied remainder
  });

  it('zero-outstanding debts never receive allocations', () => {
    const plan = planOldestDueAllocations(
      [bill180k],
      outstandingOf([['BILLING_DOCUMENT:9', 0]]),
      61_000,
    );
    assert.deepEqual(plan, []);
  });

  it('a trip-mapped bill wins the target de-dup over its document-only twin', () => {
    const tripMapped: ReceivableAllocationCandidate = {
      ...bill180k,
      sourceTripId: 42,
    };
    // Trip authority first — the mapped entry keeps the trip anchor.
    const plan = planOldestDueAllocations(
      [tripMapped, bill180k],
      outstandingOf([['BILLING_DOCUMENT:9', 180_000]]),
      61_000,
    );
    assert.equal(plan.length, 1);
    assert.equal(plan[0]!.sourceTripId, 42);
  });

  it('FIFO pays the oldest due date first across trip and bill candidates', () => {
    const olderTrip: ReceivableAllocationCandidate = {
      sourceTripId: 7,
      targetType: 'TRIP',
      targetId: 7,
      billingDocumentId: null,
      originalDueDate: '2026-11-01',
      processingDueDate: null,
      effectiveDueDate: '2026-11-01',
      issueTimestamp: '2026-11-01T00:00:00.000Z',
      ledgerId: 70,
    };
    const plan = planOldestDueAllocations(
      [bill180k, olderTrip],
      outstandingOf([['BILLING_DOCUMENT:9', 180_000], ['TRIP:7', 50_000]]),
      100_000,
    );
    assert.equal(plan.length, 2);
    assert.equal(plan[0]!.targetType, 'TRIP');
    assert.equal(plan[0]!.amount, 50_000);
    assert.equal(plan[1]!.targetType, 'BILLING_DOCUMENT');
    assert.equal(plan[1]!.amount, 50_000);
  });
});

describe('document-anchored receipt rows share one authority law across summary + statement', () => {
  it('receivable snapshot skips doc-anchored receipt rows (no phantom trip group)', () => {
    const source = read('services/customer-receivable-authority.service.ts');
    assert.match(source, /row\.txnType === 'PAYMENT_RECEIVED'\s*\n\s*&& \(issuedDocIdsByCustomer/);
  });

  it('statement does not enrich doc-anchored receipt rows as trips', () => {
    const source = read('services/statement-customer.service.ts');
    assert.match(source, /const billedDocumentIds = new Set\(docChargeSources\.map\(\(source\) => source\.documentId\)\)/);
    assert.match(source, /r\.txnType === TxnType\.PAYMENT_RECEIVED && !isFeeAnchoredCustomerLedgerRow\(r\) && !billedDocumentIds\.has\(r\.txnId\)/);
  });

  it('expense receipt attribution anchors trip-less document targets on the bill too', () => {
    const source = read('services/expense-receipt-allocation.service.ts');
    assert.match(source, /group\.target\.targetType === 'BILLING_DOCUMENT' \? group\.target\.targetId : 0/);
  });
});
