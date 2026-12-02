// SIL-1488 (FIN 09) — a recorded chi-hộ fee (SERVICE_FEE row anchored on
// trip_expenses.id, note 'Điều chỉnh phí chi hộ chuyến …') is customer debt
// the debt page shows, yet the receipt engine had NO authority for it: the
// exact payment recorded "phân bổ 0 ₫ vào 0 khoản nợ" with the full amount
// left unapplied (QA Silversea UI 1128, customer id 76, 1.231 ₫,
// 'Điều chỉnh phí chi hộ chuyến QA-DEC01-ATT-SYNC2').
//
// Laws under test:
// (1) the recorded fee is a SERVICE_FEE allocation authority — the OLDEST_DUE
//     plan allocates the exact payment against it (never a new debt row);
// (2) the payment journals onto the fee id (txnId = trip_expenses.id, note
//     'Thanh toán phí chi hộ chuyến …') so the snapshot's SERVICE_FEE group
//     nets to 0 — reopening shows the debt cleared, not "1.231 ₫ due";
// (3) the fee's correction rows ('Điều chỉnh phí chi hộ …', case-insensitive)
//     merge into the same group — a corrected fee settles whole;
// (4) a fee already issued on a bill keeps the bill as its money home — the
//     fee authority never double-collects;
// (5) the treasury PASS limbs stay: fund ⇒ exactly one Sổ quỹ dòng thu;
//     statement rebuilds the customer note to Bill/Booking (SIL-1489 law).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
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
import { getStatementData } from '../services/statement-customer.service';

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

let fixtureSeq = 0;

/** QA shape: a live trip whose recorded chi-hộ fee stands as customer debt —
 *  one SERVICE_FEE ledger row anchored on the fee (trip_expenses) id. */
async function mkRecordedChiHoFee(opts: { correction?: boolean } = {}): Promise<{
  customerId: number; tripId: number; feeId: number; tripCode: string;
}> {
  fixtureSeq += 1;
  const tag = `fee-${suffix}-${fixtureSeq}`;
  const [customer] = await db.insert(s.customers).values({
    name: `S1488F ${tag}`,
  }).returning({ id: s.customers.id });
  track(() => db.delete(s.customers).where(eq(s.customers.id, customer.id)));

  const [route] = await db.insert(s.routes).values({ name: `S1488F route ${tag}` }).returning({ id: s.routes.id });
  track(() => db.delete(s.routes).where(eq(s.routes.id, route.id)));

  const blNumber = `S1488FBL${fixtureSeq}${suffix.slice(0, 4).toUpperCase()}`;
  const [shipment] = await db.insert(s.shipments).values({
    customerId: customer.id, routeId: route.id, cargoMode: 'FCL', status: 'DISPATCHED',
    expectedDeliveryDate: DAY, blNumber, tradeDirection: 'IMPORT',
  }).returning({ id: s.shipments.id });
  track(() => db.delete(s.shipments).where(eq(s.shipments.id, shipment.id)));

  const [fulfillment] = await db.insert(s.shipmentFulfillments).values({
    shipmentId: shipment.id, fulfillmentType: 'FCL_CONTAINER', cargoMode: 'FCL',
    sourceShipmentVersion: 1,
  }).returning({ id: s.shipmentFulfillments.id });
  track(() => db.delete(s.shipmentFulfillments).where(eq(s.shipmentFulfillments.id, fulfillment.id)));

  const tripCode = `TRP-S1488F-${tag}`;
  const [trip] = await db.insert(s.trips).values({
    shipmentId: shipment.id, customerId: customer.id, routeId: route.id,
    tripCode, departureDate: DAY, status: 'IN_TRANSIT',
    fulfillmentId: fulfillment.id,
  }).returning({ id: s.trips.id });
  track(async () => {
    await db.delete(s.ledger).where(eq(s.ledger.entityId, customer.id));
    await db.delete(s.paymentAllocations).where(eq(s.paymentAllocations.customerId, customer.id));
    await db.delete(s.tripExpenses).where(eq(s.tripExpenses.tripId, trip.id));
    await db.delete(s.trips).where(eq(s.trips.id, trip.id));
  });

  const [fee] = await db.insert(s.tripExpenses).values({
    tripId: trip.id, expenseType: 'TOLL', buyAmount: '0', sellAmount: '1231',
    expenseDate: DAY,
  }).returning({ id: s.tripExpenses.id });

  if (opts.correction) {
    // Shape B: the first posting is the fee itself ('Phí chi hộ chuyến …'),
    // a later save posts the delta as an ADJUSTMENT correction — lowercase
    // 'Điều chỉnh phí chi hộ chuyến …', the trip-expense-ledger-source
    // contract. Both must land in ONE SERVICE_FEE group.
    await LedgerService.postEntry(db, {
      txnType: TxnType.SERVICE_FEE, txnId: fee.id, entityType: 'CUSTOMER', entityId: customer.id,
      debit: 1000, credit: 0, note: `Phí chi hộ chuyến ${tripCode}`,
      originalDueDate: DAY,
    });
    await LedgerService.postEntry(db, {
      txnType: TxnType.ADJUSTMENT, txnId: fee.id, entityType: 'CUSTOMER', entityId: customer.id,
      debit: 231, credit: 0, note: `Điều chỉnh phí chi hộ chuyến ${tripCode}`,
      originalDueDate: DAY,
    });
  } else {
    // Shape A (the QA row): the first posting already carries the adjustment
    // note — a fee recorded through the chi-hộ accounting flow.
    await LedgerService.postEntry(db, {
      txnType: TxnType.SERVICE_FEE, txnId: fee.id, entityType: 'CUSTOMER', entityId: customer.id,
      debit: 1231, credit: 0, note: `Điều chỉnh phí chi hộ chuyến ${tripCode}`,
      originalDueDate: DAY,
    });
  }

  return { customerId: customer.id, tripId: trip.id, feeId: fee.id, tripCode };
}

/** Receipt-engine actor + fund (the sil1488 harness shape). */
async function mkEngineActor(): Promise<{ adminId: number; fundAccountId: number }> {
  fixtureSeq += 1;
  const tag = `fact-${suffix}-${fixtureSeq}`;
  const [admin] = await db.insert(s.users).values({
    username: `s1488f-kt-${tag}`, passwordHash: 't', role: Role.ADMIN, status: 'ACTIVE',
  }).returning({ id: s.users.id });
  track(() => db.delete(s.users).where(eq(s.users.id, admin.id)));
  const [fundAccount] = await db.insert(s.treasuryAccounts).values({
    code: `S1488F-CTY-${tag}`, name: `S1488F Quỹ thu ${tag}`, type: 'CASH',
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

describe('SIL-1488 — a recorded chi-hộ fee is an allocation authority', () => {
  test('the exact 1.231 ₫ finds the SERVICE_FEE authority at 1.231 outstanding', async () => {
    const { customerId, feeId } = await mkRecordedChiHoFee();

    const state = await getTripReceivableState(db, customerId);
    const key = `SERVICE_FEE:${feeId}`;
    assert.equal(state.outstandingByTargetKey.get(key), 1231, 'the fee carries its debt');
    assert.equal(state.serviceFeeAuthorities.length, 1, 'one fee authority');
    assert.equal(state.serviceFeeAuthorities[0].targetType, 'SERVICE_FEE');
    assert.equal(state.serviceFeeAuthorities[0].targetId, feeId);

    const plan = planOldestDueAllocations(
      [...state.authorityByTripId.values(), ...state.documentAuthorities, ...state.serviceFeeAuthorities],
      state.outstandingByTargetKey,
      1231,
    );
    assert.equal(plan.length, 1, 'the exact payment allocates — never "0 ₫ vào 0 khoản nợ"');
    assert.equal(plan[0].targetType, 'SERVICE_FEE');
    assert.equal(plan[0].targetId, feeId);
    assert.equal(plan[0].amount, 1231);

    // Both read surfaces agree on the due amount that must drop.
    const snapshot = await getCustomerReceivableSnapshot(customerId);
    assert.equal(snapshot.totalOutstanding, 1231);
    const feeObligation = snapshot.obligations.find((o) => o.authorityType === 'SERVICE_FEE');
    assert.ok(feeObligation, 'the fee obligation exists');
    assert.equal(feeObligation.outstanding, 1231);
  });

  test('QA repro: the exact payment allocates whole, journals onto the fee id, and reopening reads 0 ₫', async () => {
    const { customerId, feeId, tripCode } = await mkRecordedChiHoFee();
    const { adminId, fundAccountId } = await mkEngineActor();
    const receiptId = `S1488F-EXACT-${suffix}`;
    const physicalReference = `S1488F-IN-${suffix}`.toUpperCase();
    trackReceiptRows(receiptId, physicalReference);

    const result = await recordPaymentReceipt({
      customerId,
      receiptId,
      amount: 1231,
      allocatedBy: adminId,
      treasuryAccountId: fundAccountId,
      valueDate: DAY,
      physicalReference,
    });

    assert.equal(result.allocatedTotal, 1231, 'full 1.231 ₫ allocated');
    assert.equal(result.unappliedAmount, 0, '0 ₫ unallocated');
    assert.equal(result.allocations.length, 1);
    assert.equal(result.allocations[0].targetType, 'SERVICE_FEE');
    assert.equal(result.allocations[0].tripId, feeId, 'the anchor is the fee id — no new debt row');
    assert.equal(result.allocations[0].label, `Phí chi hộ chuyến ${tripCode}`);

    // The journal row lands on the fee id (the snapshot's group anchor), so
    // the debt page nets it — never txnId 0 (unapplied cash).
    const [journal] = await db.select({ txnId: s.ledger.txnId, note: s.ledger.note })
      .from(s.ledger)
      .where(eq(s.ledger.receiptId, receiptId));
    assert.equal(journal.txnId, feeId);
    assert.equal(journal.note, `Thanh toán phí chi hộ chuyến ${tripCode}`);

    const [allocationRow] = await db.select({ targetType: s.paymentAllocations.targetType, targetId: s.paymentAllocations.targetId })
      .from(s.paymentAllocations)
      .where(eq(s.paymentAllocations.paymentReceiptId, result.id));
    assert.equal(allocationRow.targetType, 'SERVICE_FEE');
    assert.equal(allocationRow.targetId, feeId);

    // Reopening: the fee's group nets to 0 — both surfaces agree.
    const after = await getCustomerReceivableSnapshot(customerId);
    assert.equal(after.totalOutstanding, 0, 'reopening shows the cleared debt');
    assert.equal(after.unappliedCash, 0);
    const stateAfter = await getTripReceivableState(db, customerId);
    assert.equal(stateAfter.serviceFeeAuthorities.length, 0, 'a settled fee never re-collects');

    // PASS limb kept: a fund ⇒ exactly one Sổ quỹ dòng thu.
    const movements = await db.select({ id: s.treasuryMovements.id, direction: s.treasuryMovements.direction })
      .from(s.treasuryMovements)
      .where(eq(s.treasuryMovements.physicalReference, physicalReference));
    assert.equal(movements.length, 1, 'đúng một dòng Sổ quỹ cho phiếu thu');
    assert.equal(movements[0].direction, 'IN');

    // SIL-1489 law kept: the customer statement rebuilds the payment note to
    // Bill/Booking — the internal trip code never leaks.
    const statement = await getStatementData(customerId);
    assert.ok(statement, 'the statement builds for the fixture customer');
    const paymentRow = statement.ledgerRows.find((row) => row.receiptId === receiptId);
    assert.ok(paymentRow, 'the payment row renders on the statement');
    assert.ok(!paymentRow.note!.includes(tripCode), 'no internal trip code on the customer statement');
    assert.ok(paymentRow.note!.startsWith('Thanh toán phí chi hộ chuyến'), 'the fee payment stays named');
  });

  test('a corrected fee (fee + lowercase ADJUSTMENT delta) settles whole — the groups merge, no OTHER residue', async () => {
    const { customerId, feeId } = await mkRecordedChiHoFee({ correction: true });
    const { adminId, fundAccountId } = await mkEngineActor();
    const receiptId = `S1488F-CORR-${suffix}`;
    trackReceiptRows(receiptId);

    const before = await getCustomerReceivableSnapshot(customerId);
    const feeObligation = before.obligations.find((o) => o.authorityType === 'SERVICE_FEE');
    assert.ok(feeObligation, 'fee + correction merge into ONE SERVICE_FEE obligation');
    assert.equal(feeObligation.outstanding, 1231, '1000 fee + 231 correction read as one debt');
    assert.ok(!before.obligations.some((o) => o.authorityType === 'OTHER' && o.outstanding > 0),
      'the correction never splits into an OTHER residue');

    const result = await recordPaymentReceipt({
      customerId,
      receiptId,
      amount: 1231,
      allocatedBy: adminId,
      treasuryAccountId: fundAccountId,
    });
    assert.equal(result.allocatedTotal, 1231);
    assert.equal(result.unappliedAmount, 0);
    assert.equal(result.allocations[0].tripId, feeId);

    const after = await getCustomerReceivableSnapshot(customerId);
    assert.equal(after.totalOutstanding, 0, 'the merged debt clears whole');
  });

  test('a fee issued on a bill keeps the bill as its money home — no fee authority, no double-collect', async () => {
    const { customerId, feeId } = await mkRecordedChiHoFee();
    // Issue a bill carrying the fee as an EXPENSE line (the snapshot's
    // issuedExpense law: the bill's totalInclVat already includes the fee).
    const [document] = await db.insert(s.billingDocuments).values({
      type: 'DEBIT_NOTE', entityType: 'CUSTOMER', entityId: customerId,
      entityName: `S1488F billed ${suffix}`, rangeFrom: DAY, rangeTo: DAY,
      totalInclVat: '1231', debitNoteStatus: 'SENT',
      issuedAt: new Date(`${DAY}T09:00:00+07:00`),
    }).returning({ id: s.billingDocuments.id });
    track(() => db.delete(s.billingDocumentLines).where(eq(s.billingDocumentLines.documentId, document.id)));
    track(() => db.delete(s.billingDocuments).where(eq(s.billingDocuments.id, document.id)));
    await db.insert(s.billingDocumentLines).values({
      documentId: document.id, sourceType: 'EXPENSE', sourceId: feeId,
      lineType: 'SERVICE_FEE', typeLabel: 'Phí chi hộ', description: 'S1488F fee',
      baseAmount: '1231', netAmount: '1231', grossAmount: '1231',
    });

    const state = await getTripReceivableState(db, customerId);
    assert.equal(state.serviceFeeAuthorities.length, 0, 'an issued fee is not a fee authority');
    assert.equal(state.outstandingByTargetKey.get(`SERVICE_FEE:${feeId}`), undefined);
    assert.equal(state.outstandingByTargetKey.get(`BILLING_DOCUMENT:${document.id}`), 1231,
      'the bill carries the fee exactly once');

    const snapshot = await getCustomerReceivableSnapshot(customerId);
    assert.equal(snapshot.totalOutstanding, 1231);
    assert.ok(!snapshot.obligations.some((o) => o.authorityType === 'SERVICE_FEE'),
      'no fee obligation next to the bill');
  });
});
