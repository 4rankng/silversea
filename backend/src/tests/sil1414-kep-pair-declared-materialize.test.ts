// Kẹp pair materialization at issue — the bulk 'phát lệnh hàng loạt' end
// state: when a DOUBLE (Kẹp) leg finalizes its issue trip and its sibling
// DOUBLE leg of the SAME shipment is live on the SAME rig/day (truck +
// trailer + departure day) and unpaired, the issue transaction materializes
// ONE ACTIVE KEP trip_pairs row through the manual pairing core — both
// members carry a non-empty pair id with their own member position (after
// reload both read the same pair id). A pair the manual dialog already
// created is re-stamped from the pair ROW — the stamps drift, the row does
// not — and is never re-paired. A lone DOUBLE leg pairs at its partner's
// issue; a partner past CREATED is the dispatcher's manual act.
// Harness: throwaway schema-only DB (dispatch-plan-reassign-issued-trip
// pattern) behind the REAL ensureKepPairAtIssue.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import type { Database } from '../db';
import type { ensureKepPairAtIssue as EnsureKepPairFn } from '../services/dispatch-resource-availability.service';

const TMP_DB = `kep_declared_pair_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let db: Database;
let ensureKepPair: typeof EnsureKepPairFn;
let customerId: number;
let routeId: number;
let truckId: number;
let trailerId: number;
let driverId: number;
let containerTypeId: number;
let actorId: number;
let lotSeq = 0;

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
  // Dynamic imports are REQUIRED here (module-loading boundary test): ../db
  // builds its drizzle client from process.env at module load, so the
  // throwaway-DB URL above must be set before these modules first evaluate.
  ({ db } = await import('../db'));
  ({ ensureKepPairAtIssue: ensureKepPair } = await import('../services/dispatch-resource-availability.service'));

  const [customer] = await sql`insert into customers (name, status) values ('Khách Kẹp khai báo', 'ACTIVE') returning id`;
  customerId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến Kẹp khai báo') returning id`;
  routeId = route.id;
  const [trailer] = await sql`insert into trailers (license_plate) values ('15R-KEP01') returning id`;
  trailerId = trailer.id;
  const [truck] = await sql`insert into trucks (license_plate, current_trailer_id, status) values ('15C-KEP01', ${trailer.id}, 'ACTIVE') returning id`;
  truckId = truck.id;
  const [driver] = await sql`insert into drivers (name, status) values ('Tài Xế Kẹp', 'ACTIVE') returning id`;
  driverId = driver.id;
  await sql`insert into truck_driver_assignments (truck_id, driver_id) values (${truckId}, ${driverId})`;
  const [containerType] = await sql`insert into container_types (code, name) values ('20DC', ${"20'DC"}) returning id`;
  containerTypeId = containerType.id;
  const [user] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('dv-kep', 'dv-kep@test.vn', 'Điều Vận Kẹp', 'x', 'DISPATCHER') returning id`;
  actorId = user.id;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

async function mkLot(classifications: string[]): Promise<{ shipmentId: number; fulfillmentIds: number[] }> {
  lotSeq += 1;
  const [shipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status)
    values (${customerId}, 'FCL', ${`LOT-KEP-${lotSeq}`}, 'READY_FOR_DISPATCH')
    returning id`;
  const fulfillmentIds: number[] = [];
  for (const classification of classifications) {
    const [ff] = await sql`
      insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version)
      values (${shipment.id}, 'FCL_CONTAINER', 'FCL', ${classification}, 1)
      returning id`;
    fulfillmentIds.push(ff.id);
  }
  return { shipmentId: shipment.id, fulfillmentIds };
}

/** One issued leg (own fleet, 20DC, same rig/day/window as its sibling). */
async function mkLeg(opts: {
  shipmentId: number;
  fulfillmentId: number;
  code: string;
  status?: string;
}): Promise<number> {
  const [trip] = await sql`
    insert into trips (
      trip_code, customer_id, route_id, departure_date, status,
      shipment_id, fulfillment_id, truck_id, trailer_id, driver_id,
      planned_start_at, planned_end_at, canonical_origin, canonical_destination,
      cargo_weight_kg
    ) values (
      ${opts.code}, ${customerId}, ${routeId}, '2026-12-01', ${opts.status ?? 'CREATED'},
      ${opts.shipmentId}, ${opts.fulfillmentId}, ${truckId}, ${trailerId}, ${driverId},
      '2026-12-01T08:00:00.000Z', '2026-12-01T12:00:00.000Z', 'Cảng Cát Lái', 'Kho Sóng Thần',
      '5000.00'
    ) returning id`;
  await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip.id}, 'OWN')`;
  await sql`insert into trip_containers (trip_id, container_type_id, container_number, cargo_weight_kg)
    values (${trip.id}, ${containerTypeId}, ${'CONT-' + opts.code}, '5000.00')`;
  return trip.id;
}

function ensure(shipmentId: number, tripId: number) {
  return db.transaction((tx) => ensureKepPair(tx, {
    classification: 'DOUBLE',
    tripId,
    shipmentId,
    actorId,
  }));
}

async function pairRows(shipmentId: number): Promise<Array<{ id: number; first_trip_id: number; second_trip_id: number; status: string; pair_kind: string }>> {
  // Scoped to this lot's legs — the harness DB is shared across tests.
  return sql`
    select p.id, p.first_trip_id, p.second_trip_id, p.status, p.pair_kind
    from trip_pairs p
    where p.first_trip_id in (select id from trips where shipment_id = ${shipmentId})
       or p.second_trip_id in (select id from trips where shipment_id = ${shipmentId})
    order by p.id`;
}

async function stamps(tripId: number) {
  const [row] = await sql`select active_trip_pair_id, active_trip_pair_order from trips where id = ${tripId}`;
  return { pairId: row.active_trip_pair_id as number | null, memberPosition: row.active_trip_pair_order as number | null };
}

describe('Kẹp pair materializes at issue', () => {
  test('hai dòng Kẹp cùng lô cùng xe phát lần lượt: chờ đồng đội rồi tạo cặp khi cả hai chuyến đã có', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE']);
    // Leg 1 issues first — the partner leg has no trip yet: no pair rows.
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'KEP-A1' });
    const pending = await ensure(lot.shipmentId, trip1);
    assert.equal(pending.paired, false);
    assert.equal((await pairRows(lot.shipmentId)).length, 0, 'chân lẻ chưa phát xong không được tự ghép');

    // Leg 2 issues — both trips exist, the declared pair materializes.
    const trip2 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'KEP-A2' });
    const done = await ensure(lot.shipmentId, trip2);
    assert.equal(done.paired, true);

    const rows = await pairRows(lot.shipmentId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, 'ACTIVE');
    assert.equal(rows[0]!.pair_kind, 'KEP');
    assert.equal(rows[0]!.first_trip_id, trip1, 'thứ tự thành viên theo trip id');
    assert.equal(rows[0]!.second_trip_id, trip2);

    // Both members carry a non-empty pair id and their own member position.
    const first = await stamps(trip1);
    const second = await stamps(trip2);
    assert.equal(first.pairId, rows[0]!.id);
    assert.equal(first.memberPosition, 1);
    assert.equal(second.pairId, rows[0]!.id);
    assert.equal(second.memberPosition, 2);
  });

  test('cặp do dialog tạo sẵn nhưng mất stamp: issue tái stamp cả hai thành viên, không tạo cặp mới', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'KEP-B1' });
    const trip2 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'KEP-B2' });
    const [pair] = await sql`insert into trip_pairs (status, pair_kind, first_trip_id, second_trip_id)
      values ('ACTIVE', 'KEP', ${trip2}, ${trip1}) returning id`;
    await sql`update trips set active_trip_pair_id = null, active_trip_pair_order = null where id in (${trip1}, ${trip2})`;

    const result = await ensure(lot.shipmentId, trip1);
    assert.equal(result.paired, true);
    assert.equal(result.pairId, pair.id);

    const rows = await pairRows(lot.shipmentId);
    assert.equal(rows.length, 1, 'không tạo thêm cặp khi hàng cặp còn hiệu lực');
    assert.equal(rows[0]!.id, pair.id);
    const first = await stamps(trip2);
    const second = await stamps(trip1);
    assert.equal(first.pairId, pair.id);
    assert.equal(first.memberPosition, 1);
    assert.equal(second.pairId, pair.id);
    assert.equal(second.memberPosition, 2);
  });

  test('chân Kẹp lẻ (không có đồng đội Kẹp) → không cặp nào được tạo', async () => {
    const lot = await mkLot(['DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'KEP-C1' });
    const result = await ensure(lot.shipmentId, trip1);
    assert.equal(result.paired, false);
    assert.equal((await pairRows(lot.shipmentId)).length, 0);
  });

  test('đồng đội cùng lô không khai Kẹp → không cặp nào được tạo', async () => {
    const lot = await mkLot(['DOUBLE', 'SINGLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'KEP-D1' });
    await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'KEP-D2' });
    const result = await ensure(lot.shipmentId, trip1);
    assert.equal(result.paired, false);
    assert.equal((await pairRows(lot.shipmentId)).length, 0);
  });

  test('đồng đội đã rời CREATED → không tự ghép (fresh-issue partners only)', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'KEP-E1' });
    await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'KEP-E2', status: 'IN_TRANSIT' });
    const result = await ensure(lot.shipmentId, trip1);
    assert.equal(result.paired, false);
    assert.equal((await pairRows(lot.shipmentId)).length, 0);
  });
});
