// FIN-04 (QA 29/11) — "Ghép payable mất nhà xe": a Gán-xe-nhóm LCL cost group
// persists the named carrier + rate on the dispatch-saved group ("phân bổ xe"
// fulfillment channel + shipments.cost_group_*), and the issued trips carry
// only the carrier type and the money hook's rate — so the payable close used
// to see no vendor (ô Nhà xe TRỐNG / 'Chốt đợt' disabled) and no payable
// ('Chưa xác định'). The board and createDebitSettlementRound must resolve the
// vendor and the grouped payable rate from the same saved group Dispatch
// renders; a lot that still resolves nothing is blocked BY NAME.
// Real dev DB, tracked cleanup (the house convention of
// debit-round-payable-ledger.test.ts).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { disconnectRedis } from '../lib/redis';
import { getAccountingDebitBoard } from '../services/accounting-debit-close.service';
import { getDebitMergeBoard } from '../services/debit-merge.service';
import { createDebitSettlementRound } from '../services/debit-settlement-rounds.service';

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const DAY = '2026-09-15';
const cleanup: Array<() => Promise<unknown>> = [];
function track(run: () => Promise<unknown>) {
  cleanup.unshift(run);
}

after(async () => {
  for (const run of cleanup) await run();
  await disconnectRedis();
});

let fixtureSeq = 0;
async function mkFixtures() {
  const tag = `${suffix}-${fixtureSeq++}`;
  const [customer] = await db.insert(s.customers).values({
    name: `FIN04 khach ${tag}`,
  }).returning({ id: s.customers.id });
  track(() => db.delete(s.customers).where(eq(s.customers.id, customer.id)));
  const [carrier] = await db.insert(s.customers).values({
    name: `FIN04 nha xe ${tag}`, isCarrier: true,
  }).returning({ id: s.customers.id, name: s.customers.name });
  track(() => db.delete(s.customers).where(eq(s.customers.id, carrier.id)));
  const [route] = await db.insert(s.routes).values({ name: `FIN04 route ${tag}` }).returning({ id: s.routes.id });
  track(() => db.delete(s.routes).where(eq(s.routes.id, route.id)));
  const [costClass] = await db.insert(s.vehicleSizeClasses).values({
    code: `F04${fixtureSeq}${suffix.slice(0, 3).toUpperCase()}`,
    name: 'Xe tải 9 tấn',
  }).returning({ id: s.vehicleSizeClasses.id });
  track(() => db.delete(s.vehicleSizeClasses).where(eq(s.vehicleSizeClasses.id, costClass.id)));
  return { customer, carrier, route, costClass };
}

/** One issued LCL group member: lot + active fulfillment on the saved group's
 * "phân bổ xe" channel + an issued trip whose carrier sidecar carries ONLY the
 * type (the exact FIN-04 bug shape — no entity, no money). */
async function mkGroupLot(args: {
  customerId: number; routeId: number; costClassId: number;
  carrierId: number; bl: string; groupId: string; order: number; manual: string | null;
}): Promise<{ shipmentId: number }> {
  const [shipment] = await db.insert(s.shipments).values({
    customerId: args.customerId, routeId: args.routeId, cargoMode: 'LCL', status: 'DISPATCHED',
    expectedDeliveryDate: DAY,
    blNumber: args.bl, tradeDirection: 'IMPORT',
    costVehicleClassId: args.costClassId,
    costGroupId: args.groupId, costGroupOrder: args.order,
    costGroupFreightManual: args.manual,
  }).returning({ id: s.shipments.id });
  track(() => db.delete(s.shipments).where(eq(s.shipments.id, shipment.id)));
  const [fulfillment] = await db.insert(s.shipmentFulfillments).values({
    shipmentId: shipment.id, fulfillmentType: 'LCL_SHIPMENT', cargoMode: 'LCL',
    dispatchClassification: 'LCL',
    sourceShipmentVersion: 1,
    plannedCarrierType: 'EXTERNAL', plannedExternalCarrierId: args.carrierId,
  }).returning({ id: s.shipmentFulfillments.id });
  track(() => db.delete(s.shipmentFulfillments).where(eq(s.shipmentFulfillments.id, fulfillment.id)));
  const [trip] = await db.insert(s.trips).values({
    shipmentId: shipment.id, customerId: args.customerId, routeId: args.routeId,
    tripCode: `T-${args.bl}`,
    departureDate: DAY, status: 'IN_TRANSIT',
    fulfillmentId: fulfillment.id,
  }).returning({ id: s.trips.id });
  track(() => db.delete(s.trips).where(eq(s.trips.id, trip.id)));
  await db.insert(s.tripCarrierInfo).values({ tripId: trip.id, carrierType: 'EXTERNAL' });
  track(() => db.delete(s.tripCarrierInfo).where(eq(s.tripCarrierInfo.tripId, trip.id)));
  return { shipmentId: shipment.id };
}

describe('FIN-04 — grouped payable keeps the dispatch carrier and rate', () => {
  test('board + Chọn Debit resolve the saved group; close settles 90,000 ₫ / 0 ₫', async () => {
    const { customer, carrier, route, costClass } = await mkFixtures();
    const groupId = `fin04-${suffix}`;
    const lotA = await mkGroupLot({
      customerId: customer.id, routeId: route.id, costClassId: costClass.id, carrierId: carrier.id,
      bl: `F04A${suffix}`, groupId, order: 1, manual: '90000',
    });
    const lotB = await mkGroupLot({
      customerId: customer.id, routeId: route.id, costClassId: costClass.id, carrierId: carrier.id,
      bl: `F04B${suffix}`, groupId, order: 2, manual: null,
    });

    const board = await getAccountingDebitBoard({ dateFrom: DAY, dateTo: DAY });
    const rowA = board.items.find((row) => row.shipmentId === lotA.shipmentId);
    const rowB = board.items.find((row) => row.shipmentId === lotB.shipmentId);
    assert.ok(rowA && rowB, 'both group rows on the board');
    // Ô Nhà xe điền sẵn từ nhóm điều phối — không còn dấu "—".
    for (const row of [rowA, rowB]) {
      assert.ok(row.phanXe.includes(carrier.name), `phanXe names the dispatch carrier, got ${JSON.stringify(row.phanXe)}`);
      assert.deepEqual(row.carrierKeys, [`CUST:${carrier.id}`]);
    }
    // Nhóm rate từ nhóm đã lưu: Lô 1 = 90,000 (Cước trả ĐVVC gõ tay), Lô 2 = 0₫.
    assert.equal(rowA.tra.tong1, '90000');
    assert.equal(rowB.tra.tong1, '0');

    // The QA screen's OWN payload (GET /api/accounting/debit-merge — Ghép bộ
    // Debit): the Chọn Debit dialog reads THIS row contract, so the wire must
    // carry the same carrier identity + payable fallback (QA measured "0 lần
    // xuất hiện 'carrier' trong payload" when it did not).
    const merge = await getDebitMergeBoard({ shipmentIds: [lotA.shipmentId, lotB.shipmentId] });
    const mergeA = merge.items.find((row) => row.shipmentId === lotA.shipmentId);
    const mergeB = merge.items.find((row) => row.shipmentId === lotB.shipmentId);
    assert.ok(mergeA && mergeB, 'both group rows on the merge board');
    for (const row of [mergeA, mergeB]) {
      assert.deepEqual(row.carrierKeys, [`CUST:${carrier.id}`]);
      assert.ok(row.phanXe?.includes(carrier.name), `merge phanXe names the dispatch carrier, got ${JSON.stringify(row.phanXe)}`);
    }
    assert.equal(mergeA.carrierPayable, '90000');
    assert.equal(mergeB.carrierPayable, '0');

    const created = await createDebitSettlementRound({
      shipmentIds: [lotA.shipmentId, lotB.shipmentId],
      dateFrom: DAY, dateTo: DAY,
      roundNo: 1, month: 9, year: 2026,
      direction: 'TRA', vatRate: 0, userId: 1,
    });
    track(() => db.delete(s.debitSettlementRoundLots).where(eq(s.debitSettlementRoundLots.roundId, created.id)));
    track(() => db.delete(s.debitSettlementRounds).where(eq(s.debitSettlementRounds.id, created.id)));
    assert.equal(created.carrierKey, `CUST:${carrier.id}`);
    assert.equal(Number(created.amount), 90000);
    const lotRows = await db.select().from(s.debitSettlementRoundLots)
      .where(eq(s.debitSettlementRoundLots.roundId, created.id));
    const byLot = new Map(lotRows.map((row) => [row.shipmentId, Number(row.amount)]));
    assert.equal(byLot.get(lotA.shipmentId), 90000);
    assert.equal(byLot.get(lotB.shipmentId), 0);
  });

  test('a lot that still resolves no nhà xe is blocked by name', async () => {
    const { customer, carrier, route, costClass } = await mkFixtures();
    const groupId = `fin04-neg-${suffix}`;
    const lotA = await mkGroupLot({
      customerId: customer.id, routeId: route.id, costClassId: costClass.id, carrierId: carrier.id,
      bl: `F04C${suffix}`, groupId, order: 1, manual: '90000',
    });
    // Ungrouped, identity-less, no saved plan — the unresolvable lot.
    const [orphan] = await db.insert(s.shipments).values({
      customerId: customer.id, routeId: route.id, cargoMode: 'LCL', status: 'DISPATCHED',
      expectedDeliveryDate: DAY, blNumber: `F04X${suffix}`, tradeDirection: 'IMPORT',
      costVehicleClassId: costClass.id,
    }).returning({ id: s.shipments.id });
    track(() => db.delete(s.shipments).where(eq(s.shipments.id, orphan.id)));
    const [orphanFulfillment] = await db.insert(s.shipmentFulfillments).values({
      shipmentId: orphan.id, fulfillmentType: 'LCL_SHIPMENT', cargoMode: 'LCL',
      dispatchClassification: 'LCL',
      sourceShipmentVersion: 1,
    }).returning({ id: s.shipmentFulfillments.id });
    track(() => db.delete(s.shipmentFulfillments).where(eq(s.shipmentFulfillments.id, orphanFulfillment.id)));
    const [trip] = await db.insert(s.trips).values({
      shipmentId: orphan.id, customerId: customer.id, routeId: route.id,
      tripCode: `T-F04X${suffix}`,
      departureDate: DAY, status: 'IN_TRANSIT',
      fulfillmentId: orphanFulfillment.id,
    }).returning({ id: s.trips.id });
    track(() => db.delete(s.trips).where(eq(s.trips.id, trip.id)));
    await db.insert(s.tripCarrierInfo).values({ tripId: trip.id, carrierType: 'EXTERNAL' });
    track(() => db.delete(s.tripCarrierInfo).where(eq(s.tripCarrierInfo.tripId, trip.id)));

    await assert.rejects(
      createDebitSettlementRound({
        shipmentIds: [lotA.shipmentId, orphan.id],
        dateFrom: DAY, dateTo: DAY,
        roundNo: 2, month: 9, year: 2026,
        direction: 'TRA', vatRate: 0, userId: 1,
      }),
      (error: Error) => {
        assert.match(error.message, /chưa có phân xe/);
        assert.ok(error.message.includes(`F04X${suffix}`), `names the missing lot, got ${error.message}`);
        return true;
      },
    );
  });
});
