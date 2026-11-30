// The manual 'Ghép chuyến' dialog end-to-end: drafts the FE derives from
// GET /api/trips/:id (tripClient.getTrip → draftFor) go through the same
// createTripPair core the POST /api/trips/pairs route runs. Pins the 2×20'
// modal path: the pair row materializes, both trips carry the SAME pair id
// with their own member order, both fulfillments stamp the Kẹp
// classification, and the ACTIVE-pair join every read surface uses (plan
// grid, driver board, settlement lists) resolves after reload.
// Harness: throwaway schema-only DB (sil1414 pattern) behind the REAL core.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import type { createTripPair as CreateTripPairFn } from '../services/trip-pairs.service';
import type { getTripById as GetTripByIdFn } from '../services/trip-queries.service';

const TMP_DB = `pair_modal_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let createPair: typeof CreateTripPairFn;
let getTripById: typeof GetTripByIdFn;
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
  // Dynamic imports are REQUIRED here (module-loading boundary): ../db builds
  // its drizzle client from process.env at module load, so the throwaway-DB
  // URL above must be set before these modules first evaluate.
  ({ createTripPair: createPair } = await import('../services/trip-pairs.service'));
  ({ getTripById } = await import('../services/trip-queries.service'));

  const [customer] = await sql`insert into customers (name, status) values ('Khách cặp modal', 'ACTIVE') returning id`;
  customerId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến cặp modal') returning id`;
  routeId = route.id;
  const [trailer] = await sql`insert into trailers (license_plate) values ('15R-MODAL') returning id`;
  trailerId = trailer.id;
  const [truck] = await sql`insert into trucks (license_plate, current_trailer_id, status) values ('15C-MODAL', ${trailer.id}, 'ACTIVE') returning id`;
  truckId = truck.id;
  const [driver] = await sql`insert into drivers (name, status) values ('Tài Xế Modal', 'ACTIVE') returning id`;
  driverId = driver.id;
  await sql`insert into truck_driver_assignments (truck_id, driver_id) values (${truckId}, ${driverId})`;
  const [containerType] = await sql`insert into container_types (code, name) values ('20DC', ${"20'DC"}) returning id`;
  containerTypeId = containerType.id;
  const [user] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('dv-modal', 'dv-modal@test.vn', 'Điều Vận Modal', 'x', 'DISPATCHER') returning id`;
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
    values (${customerId}, 'FCL', ${`LOT-MODAL-${lotSeq}`}, 'READY_FOR_DISPATCH')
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
      cargo_weight_kg, vehicle_capacity_kg
    ) values (
      ${opts.code}, ${customerId}, ${routeId}, '2026-12-01', ${opts.status ?? 'CREATED'},
      ${opts.shipmentId}, ${opts.fulfillmentId}, ${truckId}, ${trailerId}, ${driverId},
      '2026-12-01T08:00:00.000Z', '2026-12-01T12:00:00.000Z', 'Cảng Cát Lái', 'Kho Sóng Thần',
      '5000.00', '24000.00'
    ) returning id`;
  await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip.id}, 'OWN')`;
  await sql`insert into trip_containers (trip_id, container_type_id, container_number, cargo_weight_kg)
    values (${trip.id}, ${containerTypeId}, ${'CONT-' + opts.code}, '5000.00')`;
  return trip.id;
}

/** Minimal GET /api/trips/:id detail shape the dialog's draftFor reads. */
interface TripDetailForDraft {
  version: number;
  plannedStartAt: Date | string | null;
  plannedEndAt: Date | string | null;
  canonicalOrigin: string | null;
  canonicalDestination: string | null;
  cargoWeightKg: string | number | null;
  vehicleCapacityKg: string | number | null;
}

/** The FE dialog's draftFor: derived from the GET trip detail only. */
function draftFor(trip: TripDetailForDraft) {
  return {
    plannedStartAt: new Date(trip.plannedStartAt!).toISOString(),
    plannedEndAt: new Date(trip.plannedEndAt!).toISOString(),
    canonicalOrigin: trip.canonicalOrigin!,
    canonicalDestination: trip.canonicalDestination!,
    cargoWeightKg: Number(trip.cargoWeightKg),
    vehicleCapacityKg: trip.vehicleCapacityKg != null ? Number(trip.vehicleCapacityKg) : null,
    expectedVersion: trip.version,
  };
}

describe('Ghép chuyến modal — 2×20 Kẹp flow end to end', () => {
  test('two 20DC legs pair through the dialog drafts and both read the same pair id', async () => {
    const lot = await mkLot(['SINGLE', 'SINGLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'MODAL-A1' });
    const trip2 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'MODAL-A2' });

    // The dialog's submit path: fetch both trip details (GET /:id), derive
    // drafts, order by planned start (identical here), call the pair core.
    const baseDetail = await getTripById(trip1);
    const partnerDetail = await getTripById(trip2);
    const baseDraft = draftFor(baseDetail);
    const partnerDraft = draftFor(partnerDetail);
    const result = await createPair({
      firstTripId: trip1,
      secondTripId: trip2,
      pairKind: 'KEP',
      firstTrip: baseDraft,
      secondTrip: partnerDraft,
    }, actorId);

    assert.ok(result.id > 0);
    const rows = await sql`select id, first_trip_id, second_trip_id, status, pair_kind from trip_pairs where id = ${result.id}`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.status, 'ACTIVE');
    assert.equal(rows[0]!.pair_kind, 'KEP');

    // One shared pair id on both trips, own member position each.
    const stamps = await sql`select id, active_trip_pair_id, active_trip_pair_order from trips where id in (${trip1}, ${trip2}) order by id`;
    assert.equal(stamps.length, 2);
    assert.equal(stamps[0]!.active_trip_pair_id, result.id);
    assert.equal(stamps[0]!.active_trip_pair_order, 1);
    assert.equal(stamps[1]!.active_trip_pair_id, result.id);
    assert.equal(stamps[1]!.active_trip_pair_order, 2);

    // Both fulfillments stamp the Kẹp classification (SIL-1020 read law).
    const ffRows = await sql`select id, dispatch_classification from shipment_fulfillments where id in (${lot.fulfillmentIds[0]}, ${lot.fulfillmentIds[1]})`;
    for (const row of ffRows) assert.equal(row.dispatch_classification, 'DOUBLE');

    // Reload surface join (plan grid + driver board + settlement lists all
    // read the pair through trips.active_trip_pair_id → ACTIVE trip_pairs):
    // the join resolves with pairKind for BOTH members after reload.
    const readJoin = await sql`
      select t.id, t.active_trip_pair_id, p.status, p.pair_kind
      from trips t
      left join trip_pairs p on p.id = t.active_trip_pair_id and p.status = 'ACTIVE'
      where t.id in (${trip1}, ${trip2}) order by t.id`;
    assert.equal(readJoin.length, 2);
    for (const row of readJoin) {
      assert.equal(row.active_trip_pair_id, result.id);
      assert.equal(row.status, 'ACTIVE');
      assert.equal(row.pair_kind, 'KEP');
    }
  });
});
