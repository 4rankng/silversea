// SIL-1517 — search parity across the board's two display orders: "Theo ngày"
// must return the same search hits as "Gom theo số xe" for an invoiced slip —
// the sort choice never narrows the row set (the service's own contract), and
// a searched invoiced row carries its Số HĐ plus its payout disposition on the
// wire so the money row can đối chiếu and the chip can name the payable rule.
//
// Real dev DB, tracked cleanup (the house convention of
// phoi-phieu-tien-duong-separation.test.ts).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { disconnectRedis } from '../lib/redis';
import { listPhoiPhieuRows } from '../services/phoi-phieu-control.service';

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
// An isolated window: no other suite writes 2026-08-27 departures.
const DAY = '2026-08-27';
const cleanup: Array<() => Promise<unknown>> = [];
function track(run: () => Promise<unknown>) {
  cleanup.unshift(run);
}

interface Fixture {
  tripId: number;
  blNumber: string;
  invoiceNumber: string;
}

async function mkInvoicedFixture(): Promise<Fixture> {
  const [customer] = await db.insert(s.customers).values({
    name: `S17 khách ${suffix}-${cleanup.length}`,
  }).returning({ id: s.customers.id });
  track(() => db.delete(s.customers).where(eq(s.customers.id, customer.id)));
  const [route] = await db.insert(s.routes).values({ name: `S17 route ${suffix}` }).returning({ id: s.routes.id });
  track(() => db.delete(s.routes).where(eq(s.routes.id, route.id)));
  const blNumber = `S17BL${cleanup.length}${suffix.slice(0, 4).toUpperCase()}`;
  const [shipment] = await db.insert(s.shipments).values({
    customerId: customer.id, routeId: route.id, cargoMode: 'FCL', status: 'DISPATCHED',
    expectedDeliveryDate: DAY, blNumber, tradeDirection: 'IMPORT',
  }).returning({ id: s.shipments.id });
  track(() => db.delete(s.shipments).where(eq(s.shipments.id, shipment.id)));
  const [trip] = await db.insert(s.trips).values({
    shipmentId: shipment.id, customerId: customer.id, routeId: route.id,
    tripCode: `TRP-S17-${cleanup.length}-${suffix}`, departureDate: DAY, status: 'IN_TRANSIT',
  }).returning({ id: s.trips.id });
  track(() => db.delete(s.trips).where(eq(s.trips.id, trip.id)));
  const invoiceNumber = `S17-HD-${cleanup.length}-${suffix.slice(0, 6)}`;
  const [expense] = await db.insert(s.tripExpenses).values({
    tripId: trip.id, expenseType: 'LIFT', feeName: 'Phí nâng',
    buyAmount: '1349000', sellAmount: '1349000', invoiceNumber,
  }).returning({ id: s.tripExpenses.id });
  track(() => db.delete(s.tripExpenses).where(eq(s.tripExpenses.id, expense.id)));
  const [source] = await db.insert(s.expenseAccountingSources).values({
    sourceKind: 'TRIP', sourceId: expense.id, shipmentId: shipment.id, tripId: trip.id,
    status: 'RECORDED', confirmedAt: null,
  }).returning({ id: s.expenseAccountingSources.id });
  track(() => db.delete(s.expenseAccountingSources).where(eq(s.expenseAccountingSources.id, source.id)));
  return { tripId: trip.id, blNumber, invoiceNumber };
}

const tripIds = (rows: Awaited<ReturnType<typeof listPhoiPhieuRows>>) =>
  rows.map((row) => row.tripId).sort((a, b) => a - b);

describe('the board search returns the same hits in both display orders', () => {
  test('Theo ngày finds an invoiced slip exactly like Gom theo số xe — by invoice AND by Bill', async () => {
    const fx = await mkInvoicedFixture();
    for (const needle of [fx.invoiceNumber, fx.blNumber]) {
      const grouped = await listPhoiPhieuRows({ search: needle, sortBy: 'grouped' });
      const dated = await listPhoiPhieuRows({ search: needle, sortBy: 'date' });
      assert.ok(grouped.some((row) => row.tripId === fx.tripId), `grouped mode must find the trip by ${needle}`);
      assert.deepEqual(tripIds(dated), tripIds(grouped),
        `the sort choice must never narrow the row set (needle ${needle})`);
    }
  });

  test('a searched invoiced row carries its Số HĐ and its payout disposition on the wire', async () => {
    const fx = await mkInvoicedFixture();
    const [row] = (await listPhoiPhieuRows({ search: fx.invoiceNumber, sortBy: 'date' }))
      .filter((candidate) => candidate.tripId === fx.tripId);
    assert.ok(row, 'the date-ordered search finds the invoiced row');
    assert.ok((row.chiHoRows ?? []).some((line) => line.invoiceNumber === fx.invoiceNumber),
      'the money row shows the invoice number for đối chiếu');
    assert.equal(row.voucherSources?.OUT.find((source) => source.invoiceNumber === fx.invoiceNumber)?.reason, 'UNCONFIRMED');
  });
});

after(async () => {
  for (const run of cleanup) {
    await run();
  }
  await disconnectRedis();
});
