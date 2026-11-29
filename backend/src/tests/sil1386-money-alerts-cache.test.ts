// SIL-1386 — the money-alerts ("Thông báo Quỹ") cold-cost caches. The cold
// read used to blow the 60s statement_timeout / proxy windows on the first
// overview load and latch the card's em dash. Two caches now bound it:
//   1. the shared all-customer receivable snapshot (also serving
//      getReceivablesSummary — the two computed the same ledger-wide FIFO
//      twice per cold load),
//   2. the payables due-5d VENDOR/CARRIER ledger scans.
// Laws proven here: the second read SERVES THE CACHE (no recompute) and the
// route-layer post-commit invalidateReportCaches() burst busts it, so a raw
// write becomes visible exactly when the app's write routes say it should.
// Funds and unrefunded deposits stay live by design (cheap; deposit-tracker
// writes ride no report-cache invalidation).
import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { disconnectRedis, getRedis } from '../lib/redis';
import {
  invalidateReportCaches,
  moneyAlertsPayablesDue5dKey,
  receivableSnapshotsKey,
} from '../lib/report-cache';
import {
  getAllCustomerReceivableSnapshotsCached,
} from '../services/customer-receivable-authority.service';
import { getReceivablesSummary } from '../services/aging.service';
import { getMoneyAlertsSummary } from '../services/money-alerts.service';

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
// Fixed business date so re-runs are deterministic regardless of the wall
// clock; fixture rows sit two weeks inside the as-of cutoff.
const AS_OF = '2026-12-15';
const FIXTURE_TS = new Date('2026-12-01T00:00:00Z');

const cleanup: Array<() => Promise<unknown>> = [];
function track(run: () => Promise<unknown>) {
  cleanup.unshift(run);
}

before(async () => {
  // Start cold: a previous run may have left cache entries behind.
  await invalidateReportCaches('tripWrite');
});

afterEach(async () => {
  // Never leak fixture-tainted cache entries into later tests.
  await invalidateReportCaches('tripWrite');
});

after(async () => {
  for (const run of cleanup) await run();
  await invalidateReportCaches('tripWrite');
  await disconnectRedis();
});

describe('SIL-1386 — shared all-customer receivable snapshot cache', () => {
  test('second read serves the cache; the post-commit bust recomputes', async () => {
    const [customer] = await db.insert(s.customers).values({
      name: `S1386 fund ${suffix}`,
    }).returning({ id: s.customers.id });
    track(() => db.delete(s.customers).where(eq(s.customers.id, customer.id)));
    const [route] = await db.insert(s.routes).values({ name: `S1386 route ${suffix}` }).returning({ id: s.routes.id });
    track(() => db.delete(s.routes).where(eq(s.routes.id, route.id)));
    const [trip] = await db.insert(s.trips).values({
      shipmentId: null, customerId: customer.id, routeId: route.id,
      tripCode: `TRP-S1386-${suffix}`,
      departureDate: '2026-12-01', status: 'COMPLETED',
    }).returning({ id: s.trips.id });
    track(() => db.delete(s.trips).where(eq(s.trips.id, trip.id)));

    const mkAr = async (label: string, debit: string) => {
      const [row] = await db.insert(s.ledger).values({
        txnType: 'TRIP_REVENUE', txnId: trip.id, entityType: 'CUSTOMER', entityId: customer.id,
        debit, credit: '0', balance: debit, note: `S1386 ${label} ${suffix}`,
        timestamp: FIXTURE_TS, originalDueDate: null,
      }).returning({ id: s.ledger.id });
      track(() => db.delete(s.ledger).where(eq(s.ledger.id, row.id)));
    };
    await mkAr('ar-1', '3000000');

    const first = await getAllCustomerReceivableSnapshotsCached({ asOfDate: AS_OF });
    const firstSnapshot = first.get(customer.id);
    assert.ok(firstSnapshot, 'fixture customer is in the full-population snapshot');
    assert.equal(firstSnapshot.totalOutstanding, 3_000_000);
    assert.ok(await getRedis().get(receivableSnapshotsKey(AS_OF)), 'snapshot is cached after the first compute');

    // A ledger write that has not passed through the route-layer
    // invalidation yet — the cache must NOT see it.
    await mkAr('ar-2', '6000000');

    const second = await getAllCustomerReceivableSnapshotsCached({ asOfDate: AS_OF });
    assert.deepEqual(second.get(customer.id), firstSnapshot, 'second read serves the cache — no recompute');

    // The write route's post-commit contract: one burst busts the cache.
    await invalidateReportCaches('tripWrite');
    const third = await getAllCustomerReceivableSnapshotsCached({ asOfDate: AS_OF });
    assert.equal(third.get(customer.id)?.totalOutstanding, 9_000_000, 'busted cache recomputes and picks up the new row');
    assert.equal(third.get(customer.id)?.totalOutstanding, (firstSnapshot.totalOutstanding ?? 0) + 6_000_000);
  });
});

describe('SIL-1386 — money-alerts payables due-5d scan cache', () => {
  test('second summary read serves the cached scan; the bust picks up new payables', async () => {
    const [supplier] = await db.insert(s.suppliers).values({
      name: `S1386 vendor ${suffix}`,
    }).returning({ id: s.suppliers.id });
    track(() => db.delete(s.suppliers).where(eq(s.suppliers.id, supplier.id)));

    const first = await getMoneyAlertsSummary({ asOfDate: AS_OF });
    const firstReserve = first.funds.reserve;
    assert.ok(await getRedis().get(moneyAlertsPayablesDue5dKey(AS_OF)), 'scan result is cached after the first read');

    // One more vendor obligation due inside [asOf, asOf+5], written raw (no
    // invalidation): the cached scan must not see it yet. reserve = tm +
    // company − payablesDue5d, so a new payable drains the reserve once the
    // cache busts and only then.
    await db.insert(s.ledger).values({
      txnType: 'VENDOR_EXPENSE', entityType: 'VENDOR', entityId: supplier.id,
      credit: '4000000', debit: '0', balance: '4000000',
      note: `S1386 payable ${suffix}`,
      timestamp: FIXTURE_TS, originalDueDate: '2026-12-18',
    });

    const second = await getMoneyAlertsSummary({ asOfDate: AS_OF });
    assert.equal(second.funds.reserve, firstReserve, 'second read serves the cached scan instead of rescanning the ledger');

    await invalidateReportCaches('tripWrite');
    const third = await getMoneyAlertsSummary({ asOfDate: AS_OF });
    assert.equal(third.funds.reserve, firstReserve - 4_000_000, 'the bust recomputes the scan and drains the reserve by the new payable');
  });
});

describe('SIL-1386 — money-alerts and receivables summary share one snapshot', () => {
  test('overdueDebt equals the receivables dueGroups.overdue row through the shared cache', async () => {
    const summary = await getMoneyAlertsSummary({ asOfDate: AS_OF });
    assert.ok(await getRedis().get(receivableSnapshotsKey(AS_OF)), 'the shared snapshot served the summary');
    const receivables = await getReceivablesSummary({ asOfDate: AS_OF });
    assert.equal(summary.overdueDebt.amount, receivables.dueGroups.overdue.amount, 'amounts agree by construction');
    assert.equal(summary.overdueDebt.customers, receivables.dueGroups.overdue.count, 'counts agree by construction');
  });
});
