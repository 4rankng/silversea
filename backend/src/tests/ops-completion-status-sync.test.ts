// SIL-1495 UX-09 — the completed status must sync TO Ops: after a flag-off
// driver close (require_epod_on_complete OFF → no trip_pod_submissions row),
// recomputeShipmentCompletion flips the shipment to COMPLETED and the Ops
// orders row (the source of the "Đã phát lệnh"/"Hoàn thành" pill) reads that
// completed status — the lot may never freeze in Đã phát lệnh.
// Harness: throwaway schema-only DB (debit-board-pair-id pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';

const TMP_DB = `ops_sync_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every dynamic import of db-touching modules (db/config reads
// this at module init).
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let shipmentId: number;

before(async () => {
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`CREATE DATABASE ${TMP_DB}`);
  await admin.end();
  const dump = execFileSync(
    'docker',
    ['exec', 'ss-prod-db', 'pg_dump', '-U', 'postgres', '-d', 'silversea', '--schema-only'],
    { encoding: 'utf8', timeout: 120000 },
  );
  const dumpSql = dump.split('\n').filter((line) => !line.startsWith('\\')).join('\n');
  const restore = postgres(TMP_URL);
  await restore.unsafe(dumpSql);
  await restore.end();
  sql = postgres(TMP_URL);

  const [customer] = await sql`insert into customers (name, status) values ('Khách UX-09', 'ACTIVE') returning id`;
  const [route] = await sql`insert into routes (name) values ('Tuyến UX-09') returning id`;
  const [driver] = await sql`insert into drivers (name) values ('Tài xế UX-09') returning id`;
  const [shipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, bl_number, status)
    values (${customer.id}, 'LCL', 'UX09-SYNC', 'UX09-BL', 'DISPATCHED')
    returning id`;
  shipmentId = shipment.id;
  const [fulfillment] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, source_shipment_version)
    values (${shipmentId}, 'SINGLE', 'LCL', 1)
    returning id`;
  // Flag-off driver close: trip COMPLETED by the internal driver, with NO
  // trip_pod_submissions row (the evidence gate was off).
  const [trip] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, driver_id, status)
    values (${customer.id}, ${route.id}, '2026-11-30', ${shipmentId}, ${fulfillment.id}, ${driver.id}, 'COMPLETED')
    returning id`;
  await sql`
    insert into trip_carrier_info (trip_id, carrier_type)
    values (${trip.id}, 'OWN')`;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  // WITH (FORCE) severs the drizzle pool's lingering connections
  // (debit-board-pair-id pattern).
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('flag-off driver close syncs completion to the Ops status', () => {
  test('recompute flips the frozen DISPATCHED lot to COMPLETED without an evidence row', async () => {
    // Dynamic import REQUIRED (debit-board-pair-id pattern): db binds
    // DATABASE_URL at module init, before before() points it at the throwaway DB.
    const { recomputeShipmentCompletion } = await import('../services/shipment-status-transitions.service');
    const [pre] = await sql`select status from shipments where id = ${shipmentId}`;
    assert.equal(pre.status, 'DISPATCHED', 'fixture starts frozen at Đã phát lệnh');
    await recomputeShipmentCompletion(shipmentId);
    const [post] = await sql`select status from shipments where id = ${shipmentId}`;
    assert.equal(post.status, 'COMPLETED', 'completion syncs to the shipment row');
  });

  test('the Ops orders row — the pill source — reads the completed status', async () => {
    const { listOpsOrders } = await import('../services/ops-orders.service');
    const rows = await listOpsOrders(1, null, 'UX09-SYNC');
    const row = rows.find((item) => item.shipmentCode === 'UX09-SYNC');
    assert.ok(row, 'lot present in Ops orders');
    assert.equal(row.status, 'COMPLETED', 'Ops row never reads Đã phát lệnh for a completed trip');
  });
});
