// SIL-1488 (FIN 09) — a trip-AR adjustment ('điều chỉnh tăng', the `(HĐ: `
// note marker) must stay collectible wherever it lands. QA shape (QA
// Silversea UI 1128, 1.231 ₫): the +1.231 ₫ adjustment was confirmed on the
// trip, Accounting read "1.231 ₫ due", and the exact payment recorded
// "phân bổ 0 đ vào 0 khoản nợ" + full unapplied cash.
//
// Laws under test:
// (1) an adjustment recorded AFTER the trip's debit note was issued folds
//     into that bill's obligation on both read surfaces (the issued bill is
//     the money home), so OLDEST_DUE allocates the exact payment against the
//     bill; (2) an adjustment whose trip is gone (only CREATED trips can be
//     deleted and the apply does not gate on status) stays allocable through
//     the same TRIP authority the receivable authority counts as due;
// (3) unallocated receipt money is labelled 'chưa phân bổ' — never
//     'Thanh toán thừa' — and unapplied cash is never FIFO-netted (SIL-1361).
// (GBN-ADJ doc adjustments keep their own fold — untouched paths.)
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { disconnectRedis } from '../lib/redis';
import { Role, TxnType } from '@tingting/shared';
import { LedgerService } from '../services/ledger.service';
import {
  getTripReceivableState,
  planOldestDueAllocations,
  recordPaymentReceipt,
} from '../services/payment-allocation.service';
import { getCustomerReceivableSnapshot } from '../services/customer-receivable-authority.service';

const here = dirname(fileURLToPath(import.meta.url));
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const DAY = '2026-12-01';
const cleanup: Array<() => Promise<unknown>> = [];
function track(run: () => Promise<unknown>) {
  cleanup.unshift(run);
}

after(async () => {
  for (const run of cleanup) await run();
  await disconnectRedis();
});

/** QA shape: billed trip (bill fully allocated) + post-issuance +1.231 ₫. */
let fixtureSeq = 0;
async function mkBilledTripWithLateAdjustment(): Promise<{ customerId: number; tripId: number; documentId: number }> {
  fixtureSeq += 1;
  const tag = `${suffix}-${fixtureSeq}`;
  const [customer] = await db.insert(s.customers).values({
    name: `S1488 ${tag}`,
  }).returning({ id: s.customers.id });
  track(() => db.delete(s.customers).where(eq(s.customers.id, customer.id)));

  const [route] = await db.insert(s.routes).values({ name: `S1488 route ${tag}` }).returning({ id: s.routes.id });
  track(() => db.delete(s.routes).where(eq(s.routes.id, route.id)));

  const [shipment] = await db.insert(s.shipments).values({
    customerId: customer.id, routeId: route.id, cargoMode: 'FCL', status: 'DISPATCHED',
    expectedDeliveryDate: DAY, blNumber: `S1488BL${fixtureSeq}${suffix.slice(0, 4).toUpperCase()}`,
    tradeDirection: 'IMPORT',
  }).returning({ id: s.shipments.id });
  track(() => db.delete(s.shipments).where(eq(s.shipments.id, shipment.id)));

  const [fulfillment] = await db.insert(s.shipmentFulfillments).values({
    shipmentId: shipment.id, fulfillmentType: 'FCL_CONTAINER', cargoMode: 'FCL',
    sourceShipmentVersion: 1,
  }).returning({ id: s.shipmentFulfillments.id });
  track(() => db.delete(s.shipmentFulfillments).where(eq(s.shipmentFulfillments.id, fulfillment.id)));

  const [trip] = await db.insert(s.trips).values({
    shipmentId: shipment.id, customerId: customer.id, routeId: route.id,
    tripCode: `TRP-S1488-${tag}`, departureDate: DAY, status: 'IN_TRANSIT',
    fulfillmentId: fulfillment.id,
  }).returning({ id: s.trips.id });
  track(async () => {
    await db.delete(s.ledger).where(eq(s.ledger.entityId, customer.id));
    await db.delete(s.paymentAllocations).where(eq(s.paymentAllocations.customerId, customer.id));
    await db.delete(s.trips).where(eq(s.trips.id, trip.id));
  });

  // The bill: 100.000 ₫ issued DEBIT_NOTE anchored on the trip, fully
  // allocated by the closed December round (payment_allocations row).
  const [document] = await db.insert(s.billingDocuments).values({
    type: 'DEBIT_NOTE', entityType: 'CUSTOMER', entityId: customer.id,
    entityName: `S1488 ${tag}`, rangeFrom: DAY, rangeTo: DAY,
    totalInclVat: '100000', debitNoteStatus: 'SENT',
    issuedAt: new Date(`${DAY}T09:00:00+07:00`),
  }).returning({ id: s.billingDocuments.id });
  track(() => db.delete(s.billingDocumentLines).where(eq(s.billingDocumentLines.documentId, document.id)));
  track(() => db.delete(s.billingDocuments).where(eq(s.billingDocuments.id, document.id)));
  await db.insert(s.billingDocumentLines).values({
    documentId: document.id, sourceType: 'TRIP', sourceId: trip.id,
    lineType: 'FREIGHT', typeLabel: 'Cước vận tải', description: 'S1488 freight',
    baseAmount: '100000', netAmount: '100000', grossAmount: '100000',
  });
  await db.insert(s.paymentAllocations).values({
    receiptId: `S1488-RCPT-${tag}`, allocationOrder: 1,
    customerId: customer.id, billingDocumentId: document.id, sourceTripId: trip.id,
    targetType: 'BILLING_DOCUMENT', targetId: document.id, amount: '100000',
  });
  track(() => db.delete(s.paymentAllocations).where(eq(s.paymentAllocations.receiptId, `S1488-RCPT-${tag}`)));

  // Trip receivable + the LATE trip-AR adjustment (note marker `(HĐ: ` — the
  // TRIP_AR_ADJUSTMENT law), posted after issuance, no GBN-ADJ marker.
  await LedgerService.postEntry(db, {
    txnType: TxnType.TRIP_REVENUE, txnId: trip.id, entityType: 'CUSTOMER', entityId: customer.id,
    debit: 100000, credit: 0, note: 'Doanh thu chuyến S1488',
  });
  await LedgerService.postEntry(db, {
    txnType: TxnType.ADJUSTMENT, txnId: trip.id, entityType: 'CUSTOMER', entityId: customer.id,
    debit: 1231, credit: 0, note: 'Phí điều chỉnh QA (HĐ: 123/2026/HĐQB)',
  });

  return { customerId: customer.id, tripId: trip.id, documentId: document.id };
}

describe('SIL-1488 — post-issuance trip adjustment folds into the issued bill', () => {
  test('allocation state: exact 1.231 ₫ finds the bill candidate at 1.231 outstanding', async () => {
    const { customerId, tripId, documentId } = await mkBilledTripWithLateAdjustment();

    const state = await getTripReceivableState(db, customerId);
    const key = `BILLING_DOCUMENT:${documentId}`;
    assert.equal(state.outstandingByTargetKey.get(key), 1231, 'bill outstanding = the folded late adjustment');
    const authority = state.authorityByTripId.get(tripId);
    assert.ok(authority, 'trip resolves to a candidate');
    assert.equal(authority.targetType, 'BILLING_DOCUMENT');

    const plan = planOldestDueAllocations(
      [...state.authorityByTripId.values(), ...state.documentAuthorities],
      state.outstandingByTargetKey,
      1231,
    );
    assert.equal(plan.length, 1, 'the exact payment allocates');
    assert.equal(plan[0].targetType, 'BILLING_DOCUMENT');
    assert.equal(plan[0].targetId, documentId);
    assert.equal(plan[0].amount, 1231, 'full 1.231 ₫ allocated — not read as overpayment');
  });

  test('receivable snapshot: the obligation (and unpaid trips) see the 1.231 ₫', async () => {
    const { customerId } = await mkBilledTripWithLateAdjustment();

    const snapshot = await getCustomerReceivableSnapshot(customerId);
    const docObligation = snapshot.obligations.find((o) => o.authorityType === 'BILLING_DOCUMENT');
    assert.ok(docObligation, 'bill obligation exists');
    assert.equal(docObligation.outstanding, 1231, 'obligation outstanding carries the folded adjustment');
  });
});

/** QA shape 2 — the adjustment outlives its trip: trip soft-deleted after the
 *  confirm (only CREATED trips can be deleted; the apply does not gate on
 *  status), no bill anywhere. The receivable authority counts the row as due;
 *  the allocator must expose the same TRIP authority. */
async function mkOrphanLateAdjustment(): Promise<{ customerId: number; tripId: number }> {
  fixtureSeq += 1;
  const tag = `orph-${suffix}-${fixtureSeq}`;
  const [customer] = await db.insert(s.customers).values({
    name: `S1488 ${tag}`,
  }).returning({ id: s.customers.id });
  track(() => db.delete(s.customers).where(eq(s.customers.id, customer.id)));

  const [route] = await db.insert(s.routes).values({ name: `S1488 route ${tag}` }).returning({ id: s.routes.id });
  track(() => db.delete(s.routes).where(eq(s.routes.id, route.id)));

  const [shipment] = await db.insert(s.shipments).values({
    customerId: customer.id, routeId: route.id, cargoMode: 'FCL', status: 'DISPATCHED',
    expectedDeliveryDate: DAY, blNumber: `S1488ORPH${fixtureSeq}${suffix.slice(0, 4).toUpperCase()}`,
    tradeDirection: 'IMPORT',
  }).returning({ id: s.shipments.id });
  track(() => db.delete(s.shipments).where(eq(s.shipments.id, shipment.id)));

  const [fulfillment] = await db.insert(s.shipmentFulfillments).values({
    shipmentId: shipment.id, fulfillmentType: 'FCL_CONTAINER', cargoMode: 'FCL',
    sourceShipmentVersion: 1,
  }).returning({ id: s.shipmentFulfillments.id });
  track(() => db.delete(s.shipmentFulfillments).where(eq(s.shipmentFulfillments.id, fulfillment.id)));

  const [trip] = await db.insert(s.trips).values({
    shipmentId: shipment.id, customerId: customer.id, routeId: route.id,
    tripCode: `TRP-S1488-${tag}`, departureDate: DAY, status: 'CREATED',
    fulfillmentId: fulfillment.id,
  }).returning({ id: s.trips.id });
  track(async () => {
    await db.delete(s.ledger).where(eq(s.ledger.entityId, customer.id));
    await db.delete(s.paymentAllocations).where(eq(s.paymentAllocations.customerId, customer.id));
    await db.delete(s.trips).where(eq(s.trips.id, trip.id));
  });

  // The LATE trip-AR adjustment (note marker `(HĐ: ` — the TRIP_AR_ADJUSTMENT
  // law), then the trip goes away and the row becomes an orphan.
  await LedgerService.postEntry(db, {
    txnType: TxnType.ADJUSTMENT, txnId: trip.id, entityType: 'CUSTOMER', entityId: customer.id,
    debit: 1231, credit: 0, note: 'Phí điều chỉnh QA (HĐ: 123/2026/HĐQB)',
    originalDueDate: DAY,
  });
  await db.update(s.trips).set({ deletedAt: new Date() }).where(eq(s.trips.id, trip.id));

  return { customerId: customer.id, tripId: trip.id };
}

/** Receipt-engine actor + fund (SIL-1477 fixture shape): the user row the
 *  receipt's createdBy FK points at, and a treasury account whose cutoverAt
 *  is null so the v1/v2 contract choice is deterministic in every env. */
async function mkEngineActor(): Promise<{ adminId: number; fundAccountId: number }> {
  fixtureSeq += 1;
  const tag = `act-${suffix}-${fixtureSeq}`;
  const [admin] = await db.insert(s.users).values({
    username: `s1488-kt-${tag}`, passwordHash: 't', role: Role.ADMIN, status: 'ACTIVE',
  }).returning({ id: s.users.id });
  track(() => db.delete(s.users).where(eq(s.users.id, admin.id)));
  const [fundAccount] = await db.insert(s.treasuryAccounts).values({
    code: `S1488-CTY-${tag}`, name: `S1488 Quỹ thu ${tag}`, type: 'CASH',
    fundCode: 'COMPANY', status: 'ACTIVE', createdBy: admin.id, updatedBy: admin.id,
  }).returning({ id: s.treasuryAccounts.id });
  track(() => db.delete(s.treasuryAccounts).where(eq(s.treasuryAccounts.id, fundAccount.id)));
  return { adminId: admin.id, fundAccountId: fundAccount.id };
}

function trackReceiptRows(receiptId: string, physicalReference?: string) {
  track(async () => {
    await db.delete(s.paymentAllocations).where(eq(s.paymentAllocations.receiptId, receiptId));
    if (physicalReference) {
      await db.delete(s.treasuryMovements).where(eq(s.treasuryMovements.physicalReference, physicalReference));
    }
    await db.delete(s.paymentReceipts).where(eq(s.paymentReceipts.receiptId, receiptId));
  });
}

describe('SIL-1488 — a trip-AR adjustment whose trip is gone stays allocable', () => {
  test('the exact 1.231 ₫ finds the orphan TRIP authority at 1.231 outstanding', async () => {
    const { customerId, tripId } = await mkOrphanLateAdjustment();

    const state = await getTripReceivableState(db, customerId);
    assert.equal(state.outstandingByTargetKey.get(`TRIP:${tripId}`), 1231, 'orphan trip carries the adjustment');
    const authority = state.authorityByTripId.get(tripId);
    assert.ok(authority, 'orphan trip resolves to a candidate');
    assert.equal(authority.targetType, 'TRIP');

    const plan = planOldestDueAllocations(
      [...state.authorityByTripId.values(), ...state.documentAuthorities],
      state.outstandingByTargetKey,
      1231,
    );
    assert.equal(plan.length, 1, 'the exact payment allocates');
    assert.equal(plan[0].amount, 1231, 'full 1.231 ₫ allocated — not read as overpayment');

    // Both read surfaces agree on the due amount that must drop.
    const snapshot = await getCustomerReceivableSnapshot(customerId);
    assert.equal(snapshot.totalOutstanding, 1231, 'authority counts the same 1.231 ₫');
  });
});

describe('SIL-1488 — the receipt engine: exact payment drops the balance, excess reads "chưa phân bổ"', () => {
  test('QA repro: 1.231 ₫ receipt allocates whole to the orphan adjustment; reopening shows 0 ₫', async () => {
    const { customerId, tripId } = await mkOrphanLateAdjustment();
    const { adminId, fundAccountId } = await mkEngineActor();
    const receiptId = `S1488-EXACT-${suffix}`;
    // normalizeTreasuryPhysicalReference uppercases the stored reference —
    // query the normalized form.
    const physicalReference = `S1488-IN-${suffix}`.toUpperCase();
    trackReceiptRows(receiptId, physicalReference);

    const before = await getCustomerReceivableSnapshot(customerId);
    assert.equal(before.totalOutstanding, 1231, 'due before the payment');

    const result = await recordPaymentReceipt({
      customerId,
      receiptId,
      amount: 1231,
      allocatedBy: adminId,
      treasuryAccountId: fundAccountId,
      valueDate: DAY,
      physicalReference,
    });

    assert.equal(result.allocatedTotal, 1231, 'the exact payment allocates — never "0 đ vào 0 khoản nợ"');
    assert.equal(result.unappliedAmount, 0);
    assert.equal(result.allocations.length, 1);
    assert.equal(result.allocations[0].tripId, tripId);
    assert.equal(result.allocations[0].amount, 1231);

    const after = await getCustomerReceivableSnapshot(customerId);
    assert.equal(after.totalOutstanding, 0, 'reopening shows the reduced balance');

    // The treasury triple ⇒ exactly one Sổ quỹ dòng thu (FIN 09 (c)).
    const movements = await db.select({ id: s.treasuryMovements.id, direction: s.treasuryMovements.direction })
      .from(s.treasuryMovements)
      .where(eq(s.treasuryMovements.physicalReference, physicalReference));
    assert.equal(movements.length, 1, 'đúng một dòng Sổ quỹ cho phiếu thu');
    assert.equal(movements[0].direction, 'IN');
  });

  test('excess over the due amount stays "chưa phân bổ" — never "Thanh toán thừa", never FIFO-netted', async () => {
    const { customerId } = await mkBilledTripWithLateAdjustment();
    const { adminId, fundAccountId } = await mkEngineActor();
    const receiptId = `S1488-EXCESS-${suffix}`;
    trackReceiptRows(receiptId);

    // v1 contract (fund chosen, no value date/reference): no Sổ quỹ movement,
    // the receipt is legally recorded — and its unapplied leg must read
    // 'chưa phân bổ' on every surface (the statement renders this note).
    const result = await recordPaymentReceipt({
      customerId,
      receiptId,
      amount: 5000,
      allocatedBy: adminId,
      treasuryAccountId: fundAccountId,
    });

    assert.equal(result.allocatedTotal, 1231, 'the folded bill takes exactly its due');
    assert.equal(result.unappliedAmount, 3769);
    assert.equal(result.allocations.length, 1);
    assert.equal(result.allocations[0].amount, 1231);

    const noteRows = await db.select({ txnId: s.ledger.txnId, note: s.ledger.note })
      .from(s.ledger)
      .where(eq(s.ledger.receiptId, receiptId));
    const unappliedRow = noteRows.find((row) => row.txnId === 0);
    assert.ok(unappliedRow, 'the unapplied leg exists as its own journal row');
    assert.equal(unappliedRow.note, 'Thanh toán chưa phân bổ — chờ phân bổ vào công nợ');
    assert.ok(!unappliedRow.note!.includes('Thanh toán thừa'), 'statement note never reads "Thanh toán thừa"');

    // Reopening: the debt is settled and the excess is its own figure —
    // unapplied cash is never FIFO-netted into unrelated receivables.
    const after = await getCustomerReceivableSnapshot(customerId);
    assert.equal(after.totalOutstanding, 0, 'reopening shows the bill settled');
    assert.equal(after.unappliedCash, 3769, 'the excess stays "chưa phân bổ"');
  });
});

describe('SIL-1488 — no production surface keeps the "Thanh toán thừa" label', () => {
  test('no user-facing string literal in BE/FE/shared says "Thanh toán thừa"', () => {
    // The statement UI/PDF/XLSX render the unapplied note verbatim, so the
    // only production source of the label is a string literal. Test fixtures
    // may still carry the historical wording.
    const repoRoot = join(here, '..', '..', '..');
    const stringLiterals = (source: string): string[] => {
      const withoutComments = source
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/.*$/gm, ' ');
      return [...withoutComments.matchAll(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g)].map((m) => m[0]);
    };
    const collectSources = (dir: string, into: string[]): string[] => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          if (entry === 'node_modules' || entry === 'dist') continue;
          collectSources(full, into);
        } else if (['.ts', '.tsx'].includes(extname(entry)) && !entry.includes('.test.')) {
          into.push(full);
        }
      }
      return into;
    };
    const allSources = [
      ...collectSources(join(repoRoot, 'backend', 'src'), []),
      ...collectSources(join(repoRoot, 'frontend', 'src'), []),
      ...collectSources(join(repoRoot, 'shared', 'src'), []),
    ];
    for (const file of allSources) {
      for (const literal of stringLiterals(readFileSync(file, 'utf8'))) {
        assert.ok(!literal.includes('Thanh toán thừa'),
          `"Thanh toán thừa" reintroduced in ${file}: ${literal}`);
      }
    }
  });
});
