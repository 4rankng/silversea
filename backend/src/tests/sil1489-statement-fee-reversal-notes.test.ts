// SIL-1489 QA-3 (02/12, build e53ef2f5) — limb còn lại của PORTAL-01: sau khi
// named rows đã đọc Bill/Booking, scan toàn file vẫn còn mã nội bộ TRP- trên
// đúng 2 họ dòng: '(Hoàn tác)' (reverse của phí chi hộ — ledger.service
// postTripCompletionReverse, txnId = trip_expenses.id) và companion 'Điều
// chỉnh phí chi hộ chuyến …' (source-change / advance-settlement-reversal,
// txnId cũng là fee id). getStatementData phải resolve fee → trip cho chúng và
// dựng lại mô tả bằng Bill/Booking của khách (0× TRP- trên UI/PDF/XLSX — cả ba
// bề mặt đọc cùng row.note), mà KHÔNG đổi phân loại dòng kế toán (tripId /
// routeName / serviceFeeLabel của dòng reversal/companion giữ nguyên như trước).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { disconnectRedis } from '../lib/redis';
import { TxnType } from '@tingting/shared';
import { LedgerService } from '../services/ledger.service';
import { getStatementData } from '../services/statement-customer.service';

const here = dirname(fileURLToPath(import.meta.url));
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const DAY = '2026-12-01';
const at = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+07:00`);
const cleanup: Array<() => Promise<unknown>> = [];
function track(run: () => Promise<unknown>) {
  cleanup.unshift(run);
}

after(async () => {
  for (const run of cleanup) await run();
  await disconnectRedis();
});

/** Khách EXPORT thấy Booking; mã chuyến nội bộ TRP- không được lọt ra sao kê. */
const TRIP_CODE = `TRP-S1489-${suffix}`;
const BOOKING = `R8B-S1489-B-${suffix.slice(0, 4).toUpperCase()}`;

async function seedFeeReversalFixture(): Promise<{ customerId: number; tripId: number; feeId: number }> {
  const [customer] = await db.insert(s.customers).values({ name: `S1489 ${suffix}` }).returning({ id: s.customers.id });
  track(() => db.delete(s.customers).where(eq(s.customers.id, customer.id)));

  const [route] = await db.insert(s.routes).values({ name: `S1489 route ${suffix}` }).returning({ id: s.routes.id });
  track(() => db.delete(s.routes).where(eq(s.routes.id, route.id)));

  const [shipment] = await db.insert(s.shipments).values({
    customerId: customer.id, routeId: route.id, cargoMode: 'FCL', status: 'DISPATCHED',
    expectedDeliveryDate: DAY, tradeDirection: 'EXPORT', bookingRef: BOOKING,
  }).returning({ id: s.shipments.id });
  track(() => db.delete(s.shipments).where(eq(s.shipments.id, shipment.id)));

  const [trip] = await db.insert(s.trips).values({
    shipmentId: shipment.id, customerId: customer.id, routeId: route.id,
    tripCode: TRIP_CODE, departureDate: DAY, status: 'IN_TRANSIT',
  }).returning({ id: s.trips.id });
  track(async () => {
    await db.delete(s.ledger).where(eq(s.ledger.entityId, customer.id));
    await db.delete(s.trips).where(eq(s.trips.id, trip.id));
  });

  const [expense] = await db.insert(s.tripExpenses).values({
    tripId: trip.id, expenseType: 'LIFT', feeName: 'Phí nâng',
    buyAmount: '500000', sellAmount: '51948',
  }).returning({ id: s.tripExpenses.id });
  track(() => db.delete(s.tripExpenses).where(eq(s.tripExpenses.id, expense.id)));

  // Bốn dòng CUSTOMER đúng hợp đồng writer thật:
  // (1) reverse phí chi hộ khi mở khóa chuyến — txnId = FEE id, đuôi (Hoàn tác);
  const feeReversal = await LedgerService.postEntry(db, {
    txnType: TxnType.UNLOCK_REVERSAL, txnId: expense.id, entityType: 'CUSTOMER', entityId: customer.id,
    debit: 0, credit: 51948, timestamp: at('09:00'),
    note: `Phí chi hộ chuyến ${TRIP_CODE} (Hoàn tác)`,
  });
  // (2) companion 'Điều chỉnh phí chi hộ' — source-change/advance-reversal, txnId = FEE id;
  const companion = await LedgerService.postEntry(db, {
    txnType: TxnType.ADJUSTMENT, txnId: expense.id, entityType: 'CUSTOMER', entityId: customer.id,
    debit: 1231, credit: 0, timestamp: at('09:05'),
    note: `Điều chỉnh phí chi hộ chuyến ${TRIP_CODE}`,
  });
  // (3) control — reverse doanh thu đường trực tiếp (txnId = trip id) đã fix từ PORTAL-01;
  const revenueReversal = await LedgerService.postEntry(db, {
    txnType: TxnType.UNLOCK_REVERSAL, txnId: trip.id, entityType: 'CUSTOMER', entityId: customer.id,
    debit: 0, credit: 100000, timestamp: at('08:00'),
    note: `Doanh thu chuyến ${TRIP_CODE} (Hoàn tác)`,
  });
  // (4) control — dòng phí chi hộ gốc (SERVICE_FEE) vẫn resolve qua fee map.
  const feeRow = await LedgerService.postEntry(db, {
    txnType: TxnType.SERVICE_FEE, txnId: expense.id, entityType: 'CUSTOMER', entityId: customer.id,
    debit: 51948, credit: 0, timestamp: at('07:00'),
    note: `Phí chi hộ chuyến ${TRIP_CODE}`,
  });
  track(async () => {
    await db.delete(s.ledger).where(eq(s.ledger.id, feeReversal.id));
    await db.delete(s.ledger).where(eq(s.ledger.id, companion.id));
    await db.delete(s.ledger).where(eq(s.ledger.id, revenueReversal.id));
    await db.delete(s.ledger).where(eq(s.ledger.id, feeRow.id));
  });

  return { customerId: customer.id, tripId: trip.id, feeId: expense.id };
}

describe('SIL-1489 QA-3 — reversal/companion phí chi hộ đọc Bill/Booking, không TRP-', () => {
  test('hoàn tác + điều chỉnh companion resolve fee → trip: 0× TRP-, booking thay mã chuyến', async () => {
    const { customerId, tripId, feeId } = await seedFeeReversalFixture();

    const statement = await getStatementData(customerId);
    assert.ok(statement, 'statement builds');
    const rows = statement.ledgerRows;

    // Toàn bộ sao kê: 0× mã nội bộ (UI/PDF/XLSX cùng đọc row.note).
    for (const row of rows) {
      assert.doesNotMatch(row.note ?? '', /TRP-/, `row ${row.id} (${row.txnType}) leaks TRP-: ${row.note}`);
    }

    const feeReversal = rows.find((row) => row.txnType === TxnType.UNLOCK_REVERSAL && row.txnId === feeId);
    assert.ok(feeReversal, 'fee reversal row present');
    assert.equal(feeReversal.note, `Phí chi hộ chuyến ${BOOKING} (Hoàn tác)`);
    // Không đổi phân loại dòng kế toán: reversal vẫn là dòng reversal.
    assert.equal(feeReversal.serviceFeeLabel ?? null, null);
    assert.equal(feeReversal.tripId ?? null, null);

    const companion = rows.find((row) => row.txnType === TxnType.ADJUSTMENT && row.txnId === feeId);
    assert.ok(companion, 'adjustment companion row present');
    assert.equal(companion.note, `Điều chỉnh phí chi hộ chuyến ${BOOKING}`);
    assert.equal(companion.serviceFeeLabel ?? null, null);

    // Control: đường trực tiếp (reverse doanh thu) và dòng phí gốc giữ nguyên hành vi đã fix.
    const revenueReversal = rows.find((row) => row.txnType === TxnType.UNLOCK_REVERSAL && row.txnId === tripId);
    assert.ok(revenueReversal, 'revenue reversal row present');
    assert.equal(revenueReversal.note, `Doanh thu chuyến ${BOOKING} (Hoàn tác)`);
    assert.equal(revenueReversal.tripId, tripId);

    const feeRow = rows.find((row) => row.txnType === TxnType.SERVICE_FEE && row.txnId === feeId);
    assert.ok(feeRow, 'service fee row present');
    assert.equal(feeRow.note, `Phí chi hộ chuyến ${BOOKING}`);
  });
});
