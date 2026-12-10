// SIL-1533 regression — the dispatch master plan's default display order
// ("Kế hoạch Tổng quát"): hàng lẻ (an active LCL_SHIPMENT fulfillment) ranks
// last, a lot involving a 40' ranks middle, pure cont-20 first; within a rank
// by expected delivery date ascending (nulls last), newest-created as the
// final tie-break. The flag is OPT-IN: without it the shared list endpoint
// keeps createdAt desc so no other screen's order moves. This gate exercises
// the REAL service + schema (list-summaries' DISPATCH_PLAN_RANK_SQL + pageOrder)
// against a restored schema-only temp DB, the suite's only integration pattern.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import { Role, ShipmentStatus } from '@tingting/shared';
// Type-only: erased at runtime, so it cannot touch db before DATABASE_URL
// points at the temp DB (suite harness law).
import type * as listSummaries from '../services/shipment-queries/list-summaries';
import type { AuthUser } from '../middleware/auth';

const TMP_DB = `dispatch_plan_order_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every import of db-touching modules (see
// cus-write-audit-field-diff.test.ts) — app modules import dynamically in before().
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let listShipmentsPaginated: typeof listSummaries['listShipmentsPaginated'];

let opsId: number;
let customerId: number;
let id20Early: number;
let id20Late: number;
let id20Null: number;
let id40: number;
let idLcl: number;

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

  const [ops] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('ops-order', 'ops-order@test.vn', 'Ops Thứ Tự', 'x', 'OPS') returning id`;
  opsId = ops.id;
  const [customer] = await sql`insert into customers (name) values ('Khách thứ tự kế hoạch') returning id`;
  customerId = customer.id;
  const [ct20] = await sql`insert into container_types (code, name) values ('20DC', '20''DC') returning id`;
  const [ct40] = await sql`insert into container_types (code, name) values ('40HC', '40''HC') returning id`;

  // created_at is set explicitly so the default (no-flag) createdAt-desc
  // contract below is fully determined by the seed, not by insert timing.
  const insertLot = (code: string, edd: string | null, createdAt: string, cargoMode: string) => sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, expected_delivery_date, created_at, created_by)
    values (${customerId}, ${cargoMode}, ${code}, 'READY_FOR_DISPATCH', ${edd}, ${createdAt}, ${opsId})
    returning id`;
  id20Early = Number((await insertLot('ORDER-20-EARLY', '2026-12-10', '2026-12-01 09:00:00', 'FCL'))[0].id);
  id20Late = Number((await insertLot('ORDER-20-LATE', '2026-12-12', '2026-12-02 09:00:00', 'FCL'))[0].id);
  id20Null = Number((await insertLot('ORDER-20-NULL', null, '2026-12-03 09:00:00', 'FCL'))[0].id);
  id40 = Number((await insertLot('ORDER-40', '2026-12-05', '2026-12-04 09:00:00', 'FCL'))[0].id);
  idLcl = Number((await insertLot('ORDER-LCL', '2026-12-01', '2026-12-05 09:00:00', 'LCL'))[0].id);

  for (const lot of [id20Early, id20Late, id20Null, id40]) {
    await sql`insert into shipment_containers (shipment_id, container_type_id, container_number)
      values (${lot}, ${lot === id40 ? ct40.id : ct20.id}, 'TEST0000001')`;
  }
  // The active LCL_SHIPMENT fulfillment is what ranks ORDER-LCL last — the
  // same predicate hasActiveLclShipment projects. dispatch_classification
  // must be LCL/LCL_PICKUP for an LCL_SHIPMENT row (lcl check constraint);
  // the column default SINGLE would violate it.
  await sql`insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, source_shipment_version, dispatch_classification)
    values (${idLcl}, 'LCL_SHIPMENT', 'LCL', 1, 'LCL')`;

  // Dynamic on purpose (rule exception): a static import would load the db
  // module before DATABASE_URL points at the temp DB — the suite's harness law
  // (cus-team-toggle-list-expansion.test.ts imports its router the same way).
  const { listShipmentsPaginated: fn } = await import('../services/shipment-queries/list-summaries');
  listShipmentsPaginated = fn;
});

after(async () => {
  await sql?.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  // WITH (FORCE): same teardown as cus-team-toggle-list-expansion.test.ts.
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

/** Stub AuthUser (5 fields like the route stub); role ≠ CUS → no narrowing. */
function opsActor(): AuthUser {
  return {
    userId: opsId,
    username: 'ops-order',
    email: 'ops-order@test.vn',
    fullName: 'Ops Thứ Tự',
    role: Role.OPS,
  };
}

/** The master plan's operational status range (mirrors masterPlanListParams). */
const operationalStatus = [
  ShipmentStatus.READY_FOR_DISPATCH,
  ShipmentStatus.DISPATCHED,
  ShipmentStatus.IN_TRANSIT,
  ShipmentStatus.COMPLETED,
];

describe('dispatch plan default order — cont 20 → cont 40 → hàng lẻ, then by day (SIL-1533)', () => {
  test('dispatchPlanOrder: true orders by rank, delivery date asc (nulls last), newest-created tie-break', async () => {
    const page = await listShipmentsPaginated({
      dispatchPlanOrder: true,
      status: operationalStatus,
      page: 1,
      limit: 50,
      actor: opsActor(),
    });
    assert.equal(page.total, 5, `all seeded lots list: ${JSON.stringify(page.total)}`);
    // Rank 0 (cont-20) by day asc with the null-day lot last; ORDER-40 ranks
    // AFTER every cont-20 lot even though its delivery date is the earliest;
    // ORDER-LCL's active LCL_SHIPMENT fulfillment ranks it last.
    assert.deepEqual(
      page.items.map((item) => item.id),
      [id20Early, id20Late, id20Null, id40, idLcl],
    );
  });

  test('without the flag the endpoint keeps createdAt desc — opt-in contract', async () => {
    const page = await listShipmentsPaginated({
      status: operationalStatus,
      page: 1,
      limit: 50,
      actor: opsActor(),
    });
    assert.equal(page.total, 5);
    // Newest-created first: LCL (12-05) → 40' (12-04) → 20' null (12-03)
    // → 20' late (12-02) → 20' early (12-01). Other screens' order must not move.
    assert.deepEqual(
      page.items.map((item) => item.id),
      [idLcl, id40, id20Null, id20Late, id20Early],
    );
  });
});
