// SIL-1531 (issue 2141) — Hủy phân xe AFTER Phát lệnh must return the plan
// row to 'Chưa phân nhà xe', exactly what the confirm dialog promises
// ("Chuyến xe sẽ bị hủy và lô hàng sẽ được trả về trạng thái Chưa phân nhà xe").
//
// QA 09/12 (builds 88efabfd + 259ac129, dungnv, chuyến 968/969 + 970/971):
// canceling an ISSUED row left the cell reading 'SilverSea | Chờ chọn xe' —
// the CANCELED branch of the trip status machine released the arrangement
// but stored plannedCarrierType = 'OWN', which the HOT-03/CR-011.2 read law
// surfaces as the SilverSea carrier name. Cancel-before-issue (the plan
// save's unassign) already lands NULL and renders 'Chưa phân nhà xe' — this
// suite pins the cancel-after-issue path to the SAME shape, against a real
// throwaway DB behind the real transitionTripStatus.
//
// Harness: throwaway schema-only DB + REAL service functions
// (sil1058-accept-second-trip pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import type { Sql } from 'postgres';
import { Role, TripStatus } from '@tingting/shared';
import type * as StatusMachine from '../services/trip-status-machine.service';

const TMP_DB = `sil1531_cancel_after_issue_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every dynamic import of db-touching modules: db/config reads
// this at module init (shipment-children-fk pattern).
process.env.DATABASE_URL = TMP_URL;

interface FulfillmentRow {
  planned_carrier_type: string | null;
  planned_external_carrier_id: number | null;
  planned_external_carrier_vehicle_id: number | null;
  planned_vehicle_plate_number: string | null;
  planned_external_driver_name: string | null;
  planned_external_driver_phone: string | null;
  planned_trailer_id: number | null;
  planned_carrier_cost: string | null;
  dispatch_classification: string | null;
  version: number;
}

let sql: Sql;
let machine: typeof StatusMachine;
let dispatcherId: number;
// The QA repro shape (chuyến 968): SilverSea OWN row with plate + Moóc override.
let ownTripId: number;
let ownFfId: number;
let ownFfVersion: number;
let ownLotId: number;
// The EXTERNAL shape: named carrier + plate + external driver contact.
let extTripId: number;
let extFfId: number;
let extFfVersion: number;
let extLotId: number;

async function insertIssuedLeg(args: {
  code: string;
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId?: number;
  plate: string;
  trailerId: number | null;
  externalDriverName?: string;
  externalDriverPhone?: string;
  customerId: number;
  routeId: number;
  truckId?: number;
  driverId?: number;
}): Promise<{ tripId: number; ffId: number; ffVersion: number; lotId: number }> {
  const [lot] = await sql<{ id: number }[]>`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, created_by, closing_at)
    values (${args.customerId}, 'FCL', ${'SIL1531-' + args.code}, 'DISPATCHED', ${dispatcherId}, now() + interval '2 days')
    returning id`;
  const [ff] = await sql<{ id: number; version: number }[]>`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, source_shipment_version, dispatch_classification,
      planned_carrier_type, planned_external_carrier_id, planned_vehicle_plate_number, planned_trailer_id,
      planned_external_driver_name, planned_external_driver_phone, planned_carrier_cost)
    values (${lot.id}, 'FCL_CONTAINER', 'FCL', 1, 'SINGLE',
      ${args.carrierType}, ${args.externalCarrierId ?? null}, ${args.plate}, ${args.trailerId},
      ${args.externalDriverName ?? null}, ${args.externalDriverPhone ?? null}, '1234500')
    returning id, version`;
  // Phát lệnh — the issued CREATED trip owning the plan row.
  const [trip] = await sql<{ id: number }[]>`
    insert into trips (trip_code, customer_id, route_id, departure_date, status, shipment_id, fulfillment_id, truck_id, driver_id)
    values (${'TRP-1531-' + args.code}, ${args.customerId}, ${args.routeId}, current_date, 'CREATED', ${lot.id}, ${ff.id}, ${args.truckId ?? null}, ${args.driverId ?? null})
    returning id`;
  if (args.carrierType === 'OWN') {
    await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip.id}, 'OWN')`;
  } else {
    await sql`insert into trip_carrier_info (trip_id, carrier_type, external_entity_id, external_entity_type, external_plate_number, external_driver_name, external_driver_phone)
      values (${trip.id}, 'EXTERNAL', ${args.externalCarrierId ?? null}, 'CUSTOMER', ${args.plate}, ${args.externalDriverName ?? null}, ${args.externalDriverPhone ?? null})`;
  }
  return { tripId: trip.id, ffId: ff.id, ffVersion: ff.version, lotId: lot.id };
}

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

  const [dispatcher] = await sql<{ id: number }[]>`insert into users (username, email, full_name, password_hash, role)
    values ('dv-1531', 'dv-1531@test.vn', 'Điều Vận 1531', 'x', 'DISPATCHER') returning id`;
  dispatcherId = dispatcher.id;
  const [customer] = await sql<{ id: number }[]>`insert into customers (name) values ('Khách SIL-1531') returning id`;
  const [carrier] = await sql<{ id: number }[]>`insert into customers (name, status, is_carrier) values ('Nhà thầu SIL-1531', 'ACTIVE', true) returning id`;
  const [route] = await sql<{ id: number }[]>`insert into routes (name) values ('Tuyến SIL-1531') returning id`;
  const [trailerA] = await sql<{ id: number }[]>`insert into trailers (license_plate) values ('15R-1531A') returning id`;
  const [trailerB] = await sql<{ id: number }[]>`insert into trailers (license_plate) values ('15R-1531B') returning id`;
  const [truck] = await sql<{ id: number }[]>`insert into trucks (license_plate, current_trailer_id, status) values ('29A-119.87', ${trailerA.id}, 'ACTIVE') returning id`;
  const [driver] = await sql<{ id: number }[]>`insert into drivers (name, status) values ('Lê Ngọc Long', 'ACTIVE') returning id`;

  const own = await insertIssuedLeg({
    code: 'OWN', carrierType: 'OWN', plate: '29A-119.87', trailerId: trailerA.id,
    customerId: customer.id, routeId: route.id, truckId: truck.id, driverId: driver.id,
  });
  ownTripId = own.tripId;
  ownFfId = own.ffId;
  ownFfVersion = own.ffVersion;
  ownLotId = own.lotId;
  const ext = await insertIssuedLeg({
    code: 'EXT', carrierType: 'EXTERNAL', externalCarrierId: carrier.id, plate: '58X-1531.1',
    trailerId: trailerB.id, externalDriverName: 'Lê Ngọc Ngoài', externalDriverPhone: '0901531531',
    customerId: customer.id, routeId: route.id,
  });
  extTripId = ext.tripId;
  extFfId = ext.ffId;
  extFfVersion = ext.ffVersion;
  extLotId = ext.lotId;

  // Dynamic import exception: a static import cannot work here — the service
  // transitively imports db, whose drizzle client binds DATABASE_URL at module
  // init, so a static import would bind the DEV database before this hook
  // points the env at the throwaway one above (shipment-children-fk pattern).
  machine = await import('../services/trip-status-machine.service');
});

after(async () => {
  if (sql) await sql.end();
  // The service's drizzle pool still holds connections to the throwaway DB —
  // same dynamic-import reason as above. Close it, then FORCE-drop.
  const { client } = await import('../db');
  await client.end({ timeout: 5 });
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

async function fulfillmentRow(ffId: number): Promise<FulfillmentRow> {
  const [row] = await sql<FulfillmentRow[]>`
    select planned_carrier_type, planned_external_carrier_id, planned_external_carrier_vehicle_id,
      planned_vehicle_plate_number, planned_external_driver_name, planned_external_driver_phone,
      planned_trailer_id, planned_carrier_cost, dispatch_classification, version
    from shipment_fulfillments where id = ${ffId}`;
  return row;
}

async function tripStatus(tripId: number): Promise<string> {
  const [row] = await sql<{ status: string }[]>`select status from trips where id = ${tripId}`;
  return row.status;
}

async function lotStatus(lotId: number): Promise<string> {
  const [row] = await sql<{ status: string }[]>`select status from shipments where id = ${lotId}`;
  return row.status;
}

describe('SIL-1531 — Hủy phân xe sau Phát lệnh trả lô về Chưa phân nhà xe', () => {
  test('canceling the issued OWN (SilverSea) trip lands the plan row on the NULL unassigned carrier and keeps the trip CANCELED', async () => {
    const result = await machine.transitionTripStatus(
      ownTripId, TripStatus.CANCELED, dispatcherId, Role.DISPATCHER,
    );
    assert.equal(result.status, TripStatus.CANCELED);
    assert.equal(await tripStatus(ownTripId), 'CANCELED');

    const ff = await fulfillmentRow(ownFfId);
    assert.equal(ff.planned_carrier_type, null, 'the released row carries NO carrier type — the read law renders it Chưa phân nhà xe, never SilverSea | Chờ chọn xe');
    assert.equal(ff.planned_external_carrier_id, null);
    assert.equal(ff.planned_external_carrier_vehicle_id, null);
    assert.equal(ff.planned_vehicle_plate_number, null, 'the plate is released with the arrangement');
    assert.equal(ff.planned_external_driver_name, null);
    assert.equal(ff.planned_external_driver_phone, null);
    assert.equal(ff.planned_trailer_id, null, 'the plate-scoped Moóc override is released with the arrangement');
    assert.equal(ff.dispatch_classification, 'SINGLE', 'load dimensions other than the carrier arrangement stay stored');
    assert.equal(ff.planned_carrier_cost, '1234500', 'the stored cước stays stored');
    assert.equal(ff.version, ownFfVersion + 1, 'the release bumps the row version like every plan write');

    // The lot itself leaves DISPATCHED — no live trips remain, so the SIL-751
    // rewind returns it to the queue (the grid reads it as re-assignable).
    assert.equal(await lotStatus(ownLotId), 'READY_FOR_DISPATCH');
  });

  test('canceling the issued EXTERNAL trip releases the named carrier, its contact, and the trip stays CANCELED', async () => {
    const result = await machine.transitionTripStatus(
      extTripId, TripStatus.CANCELED, dispatcherId, Role.DISPATCHER,
    );
    assert.equal(result.status, TripStatus.CANCELED);
    assert.equal(await tripStatus(extTripId), 'CANCELED');

    const ff = await fulfillmentRow(extFfId);
    assert.equal(ff.planned_carrier_type, null, 'the named external carrier is released, not reset to OWN');
    assert.equal(ff.planned_external_carrier_id, null);
    assert.equal(ff.planned_external_carrier_vehicle_id, null);
    assert.equal(ff.planned_vehicle_plate_number, null);
    assert.equal(ff.planned_external_driver_name, null, 'the external driver contact does not survive the release');
    assert.equal(ff.planned_external_driver_phone, null);
    assert.equal(ff.planned_trailer_id, null);
    assert.equal(ff.version, extFfVersion + 1);

    assert.equal(await lotStatus(extLotId), 'READY_FOR_DISPATCH');
  });
});
