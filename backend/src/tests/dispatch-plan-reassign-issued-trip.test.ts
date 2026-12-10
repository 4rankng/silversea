// SIL-1236 (KB §2.3.5 Ranh giới sửa phân công) — PATCH
// /api/shipments/dispatch-detail-plan-rows/:id/plan on an ISSUED row is no
// longer a blanket 409:
//   * trip not yet accepted (no ORDER_RECEIVED) → the save passes AND the
//     live trip row syncs the new truck/driver/trailer (the phát-lệnh trip
//     reflects the plan, not just the fulfillment snapshot);
//   * trip accepted → vehicle-only: an EXTERNAL plate change passes and
//     syncs; a driver-dimension change 409s with the reason + allowed path;
//   * SIL-2142 — a COMPLETED lot/trip is no longer frozen: the row's
//     freight/transport correction saves (and syncs the identity onto the
//     completed trip); an old-client save that cannot prove the completion
//     predates the edit still hears the acceptance race (SIL-1244 round 2);
//     a CANCELED lot keeps the lot message; unassign on a live trip points
//     at Hủy phân xe.
// Harness: throwaway schema-only DB behind the REAL dispatch-planning router
// with a stub auth layer (lcl-cost-group-add-members pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `plan_reassign_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let server: Server;
let baseUrl: string;
let truckAId: number;
let truckBId: number;
let trailerAId: number;
let trailerBId: number;
let driverD1Id: number;
let driverD2Id: number;
let externalCarrierId: number;
// tractor with NO roster assignment and NO coupling — the driverless wall
let truckCDriverlessId: number;
// lot S1: issued OWN trip, CREATED, not accepted
let ff1Id: number;
let trip1Id: number;
// lot S2: issued EXTERNAL trip, IN_TRANSIT, driver accepted
let ff2Id: number;
let trip2Id: number;
// lot S3: COMPLETED lot — SIL-2142 opens the row's freight/transport correction
let ff3Id: number;
// lot S4: DISPATCHED lot whose trip is COMPLETED (no ORDER_RECEIVED) — the
// transport correction passes and syncs onto the completed trip
let ff4Id: number;
// lot S5: issued OWN trip, IN_TRANSIT, driver accepted (vehicle-only law, OWN side)
let ff5Id: number;
let trip5Id: number;
// lot S6: issued OWN trip, CREATED, not accepted — driverless-tractor wall
let ff6Id: number;
// lot S7: trip COMPLETED **with** an ORDER_RECEIVED — the round-2 repro end
// state (accepted mid-edit, then completed): the acceptance reason, never the
// generic issued-order refusal
let ff7Id: number;
// lot S8: the QA 29/11 repro end state — trip IN_TRANSIT (the driver accepted
// mid-edit) AND the accept's recomputeShipmentCompletion bumped the lot
// version, so the dialog's open-time expectedShipmentVersion is stale
let ff8Id: number;
// lot S9: non-acceptance lot-version churn (another editor's save) on an
// unaccepted row — the generic version conflict must stay
let ff9Id: number;
// lot S10: CANCELED lot — the one terminal lot status that still refuses
let ff10Id: number;

let idemSeq = 0;
function patchPlan(fulfillmentId: number, body: Record<string, unknown>, expectedVersions: { fulfillment: number; shipment: number }) {
  idemSeq += 1;
  return fetch(`${baseUrl}/api/shipments/dispatch-detail-plan-rows/${fulfillmentId}/plan`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': `sil1236-${idemSeq}` },
    body: JSON.stringify({
      expectedFulfillmentVersion: expectedVersions.fulfillment,
      expectedShipmentVersion: expectedVersions.shipment,
      plannedRevenue: null,
      plannedCarrierCost: null,
      ...body,
    }),
  });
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

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-1236', 'ACTIVE') returning id`;
  const [carrier] = await sql`insert into customers (name, status, is_carrier) values ('Nhà thầu SIL-1236', 'ACTIVE', true) returning id`;
  externalCarrierId = carrier.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1236') returning id`;

  const [trailerA] = await sql`insert into trailers (license_plate) values ('15R-1236A') returning id`;
  trailerAId = trailerA.id;
  const [trailerB] = await sql`insert into trailers (license_plate) values ('15R-1236B') returning id`;
  trailerBId = trailerB.id;
  const [truckA] = await sql`insert into trucks (license_plate, current_trailer_id, status) values ('29A-123.01', ${trailerA.id}, 'ACTIVE') returning id`;
  truckAId = truckA.id;
  const [truckB] = await sql`insert into trucks (license_plate, current_trailer_id, status) values ('29B-456.02', ${trailerB.id}, 'ACTIVE') returning id`;
  truckBId = truckB.id;
  const [truckC] = await sql`insert into trucks (license_plate, status) values ('29C-789.03', 'ACTIVE') returning id`;
  truckCDriverlessId = truckC.id;
  const [driverD1] = await sql`insert into drivers (name, status) values ('Tài Xế Một', 'ACTIVE') returning id`;
  driverD1Id = driverD1.id;
  const [driverD2] = await sql`insert into drivers (name, status) values ('Tài Xế Hai', 'ACTIVE') returning id`;
  driverD2Id = driverD2.id;
  // 1:1 active PRIMARY pairings (the plan save resolves the driver from the
  // tractor's roster assignment, exactly like the issue flow).
  await sql`insert into truck_driver_assignments (truck_id, driver_id) values (${truckA.id}, ${driverD1.id})`;
  await sql`insert into truck_driver_assignments (truck_id, driver_id) values (${truckB.id}, ${driverD2.id})`;

  const lot = async (code: string, status: string) => {
    const [lotRow] = await sql`
      insert into shipments (customer_id, cargo_mode, shipment_code, status)
      values (${customer.id}, 'LCL', ${code}, ${status})
      returning id`;
    const [ff] = await sql`
      insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version)
      values (${lotRow.id}, 'LCL_SHIPMENT', 'LCL', 'LCL', 1)
      returning id`;
    return { lotId: lotRow.id, ffId: ff.id };
  };

  // S1 — issued OWN, CREATED, no ORDER_RECEIVED yet (the reported trip 729).
  const s1 = await lot('S1236-A', 'DISPATCHED');
  ff1Id = s1.ffId;
  await sql`update shipment_fulfillments set planned_carrier_type = 'OWN', planned_vehicle_plate_number = '29A-123.01' where id = ${ff1Id}`;
  const [trip1] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, truck_id, driver_id, trailer_id, status)
    values (${customer.id}, ${route.id}, '2026-11-28', ${s1.lotId}, ${ff1Id}, ${truckA.id}, ${driverD1Id}, ${trailerAId}, 'CREATED')
    returning id`;
  trip1Id = trip1.id;
  await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip1.id}, 'OWN')`;

  // S2 — issued EXTERNAL, IN_TRANSIT, driver accepted (the reported trip 727).
  const s2 = await lot('S1236-B', 'DISPATCHED');
  ff2Id = s2.ffId;
  await sql`update shipment_fulfillments set planned_carrier_type = 'EXTERNAL', planned_external_carrier_id = ${externalCarrierId}, planned_vehicle_plate_number = '58X-1236.1' where id = ${ff2Id}`;
  const [trip2] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, status)
    values (${customer.id}, ${route.id}, '2026-11-28', ${s2.lotId}, ${ff2Id}, 'IN_TRANSIT')
    returning id`;
  trip2Id = trip2.id;
  await sql`insert into trip_carrier_info (trip_id, carrier_type, external_entity_id, external_entity_type, external_plate_number, external_driver_name, external_driver_phone)
    values (${trip2.id}, 'EXTERNAL', ${externalCarrierId}, 'CUSTOMER', '58X-1236.1', 'Tài Xế Ngoài', '0900000001')`;
  await sql`insert into driver_progress_events (trip_id, driver_id, event_type, occurred_at) values (${trip2.id}, ${driverD1Id}, 'ORDER_RECEIVED', now())`;

  // S3 — lot COMPLETED: SIL-2142 opens the row's freight/transport surface
  // (no live trip here — the save lands on the fulfillment row alone).
  const s3 = await lot('S1236-C', 'COMPLETED');
  ff3Id = s3.ffId;

  // S4 — lot DISPATCHED but its trip COMPLETED: the transport correction
  // passes and syncs onto the completed trip (no acceptance to race about).
  const s4 = await lot('S1236-D', 'DISPATCHED');
  ff4Id = s4.ffId;
  await sql`update shipment_fulfillments set planned_carrier_type = 'OWN', planned_vehicle_plate_number = '29A-123.01' where id = ${ff4Id}`;
  await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, truck_id, driver_id, trailer_id, status)
    values (${customer.id}, ${route.id}, '2026-11-28', ${s4.lotId}, ${ff4Id}, ${truckA.id}, ${driverD1Id}, ${trailerAId}, 'COMPLETED')`;

  // S5 — issued OWN, IN_TRANSIT, driver accepted: vehicle-only law (OWN side).
  const s5 = await lot('S1236-E', 'DISPATCHED');
  ff5Id = s5.ffId;
  await sql`update shipment_fulfillments set planned_carrier_type = 'OWN', planned_vehicle_plate_number = '29A-123.01' where id = ${ff5Id}`;
  const [trip5] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, truck_id, driver_id, trailer_id, status)
    values (${customer.id}, ${route.id}, '2026-11-28', ${s5.lotId}, ${ff5Id}, ${truckA.id}, ${driverD1Id}, ${trailerAId}, 'IN_TRANSIT')
    returning id`;
  trip5Id = trip5.id;
  await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip5.id}, 'OWN')`;
  await sql`insert into driver_progress_events (trip_id, driver_id, event_type, occurred_at) values (${trip5.id}, ${driverD1Id}, 'ORDER_RECEIVED', now())`;

  // S6 — issued OWN, CREATED: a tractor with no roster assignment must not
  // null the issued trip's driver.
  const s6 = await lot('S1236-F', 'DISPATCHED');
  ff6Id = s6.ffId;
  await sql`update shipment_fulfillments set planned_carrier_type = 'OWN', planned_vehicle_plate_number = '29A-123.01' where id = ${ff6Id}`;
  await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, truck_id, driver_id, trailer_id, status)
    values (${customer.id}, ${route.id}, '2026-11-28', ${s6.lotId}, ${ff6Id}, ${truckA.id}, ${driverD1Id}, ${trailerAId}, 'CREATED')`;

  // S7 — SIL-1244 round 2 repro end state: the trip was issued, ACCEPTED
  // (ORDER_RECEIVED) and completed inside the editor's open window. Own-fleet
  // identity: roster driver 'Tài Xế Một' + tractor '29A-123.01'.
  const s7 = await lot('S1236-G', 'DISPATCHED');
  ff7Id = s7.ffId;
  await sql`update shipment_fulfillments set planned_carrier_type = 'OWN', planned_vehicle_plate_number = '29A-123.01' where id = ${ff7Id}`;
  const [trip7] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, truck_id, driver_id, trailer_id, status)
    values (${customer.id}, ${route.id}, '2026-11-28', ${s7.lotId}, ${ff7Id}, ${truckA.id}, ${driverD1Id}, ${trailerAId}, 'COMPLETED')
    returning id`;
  await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip7.id}, 'OWN')`;
  await sql`insert into driver_progress_events (trip_id, driver_id, event_type, occurred_at) values (${trip7.id}, ${driverD1Id}, 'ORDER_RECEIVED', now())`;

  // S8 — the QA 29/11 repro (build 134baa67) end state: the dialog opened on
  // the issued row BEFORE the driver accepted; the accept then flipped the
  // trip CREATED → IN_TRANSIT (ORDER_RECEIVED) and the accept's
  // recomputeShipmentCompletion transitioned the lot DISPATCHED → IN_TRANSIT,
  // bumping the lot version out from under the dialog's open-time snapshot.
  // Own-fleet identity: roster driver 'Tài Xế Một' + tractor '29A-123.01'.
  const s8 = await lot('S1236-H', 'DISPATCHED');
  ff8Id = s8.ffId;
  await sql`update shipment_fulfillments set planned_carrier_type = 'OWN', planned_vehicle_plate_number = '29A-123.01' where id = ${ff8Id}`;
  const [trip8] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, truck_id, driver_id, trailer_id, status)
    values (${customer.id}, ${route.id}, '2026-11-28', ${s8.lotId}, ${ff8Id}, ${truckA.id}, ${driverD1Id}, ${trailerAId}, 'IN_TRANSIT')
    returning id`;
  await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip8.id}, 'OWN')`;
  await sql`insert into driver_progress_events (trip_id, driver_id, event_type, occurred_at) values (${trip8.id}, ${driverD1Id}, 'ORDER_RECEIVED', now())`;
  await sql`update shipments set status = 'IN_TRANSIT', version = version + 1 where id = ${s8.lotId}`;

  // S9 — same stale-version shape WITHOUT any acceptance: the generic lot
  // version conflict must stay for ordinary mid-edit churn.
  const s9 = await lot('S1236-J', 'DISPATCHED');
  ff9Id = s9.ffId;
  await sql`update shipment_fulfillments set planned_carrier_type = 'OWN', planned_vehicle_plate_number = '29A-123.01' where id = ${ff9Id}`;
  const [trip9] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, truck_id, driver_id, trailer_id, status)
    values (${customer.id}, ${route.id}, '2026-11-28', ${s9.lotId}, ${ff9Id}, ${truckA.id}, ${driverD1Id}, ${trailerAId}, 'CREATED')
    returning id`;
  await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip9.id}, 'OWN')`;
  await sql`update shipments set version = version + 1 where id = ${s9.lotId}`;

  // S10 — a CANCELED lot: the one terminal lot status that still refuses.
  const s10 = await lot('S1236-K', 'CANCELED');
  ff10Id = s10.ffId;

  // Dynamic import is REQUIRED here: the router transitively imports db,
  // whose drizzle client binds DATABASE_URL at module init.
  const { dispatchPlanningRoutes } = await import('../routes/shipments/dispatch-planning.routes');

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = {
      userId: 2,
      username: 'dvqa',
      email: 'dvqa@test.vn',
      fullName: 'Điều Vận',
      role: Role.DISPATCHER,
    };
    next();
  });
  app.use('/api/shipments', dispatchPlanningRoutes);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    const body: Record<string, unknown> = { error: err instanceof Error ? err.message : 'Lỗi máy chủ' };
    // Mirror middleware/errorHandler.ts: a structured payload (e.g. the
    // DRIVER_ACCEPTED_RACE code) rides the body beside the message.
    if (err instanceof ApiError && err.payload) Object.assign(body, err.payload);
    res.status(statusCode).json(body);
  });

  server = app.listen(0);
  const { promise: listening, resolve: onListening } = Promise.withResolvers<void>();
  server.once('listening', onListening);
  await listening;
  const address = server.address();
  assert.ok(address && typeof address === 'object', 'server must expose a port');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server?.close();
  await sql?.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('SIL-1236 — plan save on an issued row (KB §2.3.5)', () => {
  test('issued NOT accepted: the save passes and syncs truck/driver/trailer onto the live trip', async () => {
    const res = await patchPlan(ff1Id, { carrierType: 'OWN', truckId: truckBId }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 200);
    const body = await res.json() as {
      fulfillmentVersion: number;
      dispatch: { carrierType: string; carrierName: string; assignedPlate: string | null; assignedDriverName: string | null; driverAccepted: boolean };
    };
    assert.equal(body.dispatch.driverAccepted, false);
    assert.equal(body.dispatch.assignedPlate, '29B-456.02');
    assert.equal(body.dispatch.assignedDriverName, 'Tài Xế Hai');
    assert.equal(body.fulfillmentVersion, 2);

    // The live trip reflects the new assignment — the core of the fix.
    const [trip] = await sql`select truck_id, driver_id, trailer_id, version from trips where id = ${trip1Id}`;
    assert.equal(trip.truck_id, truckBId);
    assert.equal(trip.driver_id, driverD2Id);
    assert.equal(trip.trailer_id, trailerBId);
    assert.equal(trip.version, 2);
    const [carrierInfo] = await sql`select carrier_type, external_entity_id, external_plate_number from trip_carrier_info where trip_id = ${trip1Id}`;
    assert.equal(carrierInfo.carrier_type, 'OWN');
    assert.equal(carrierInfo.external_entity_id, null);

    const [ff] = await sql`select planned_carrier_type, planned_vehicle_plate_number from shipment_fulfillments where id = ${ff1Id}`;
    assert.equal(ff.planned_carrier_type, 'OWN');
    assert.equal(ff.planned_vehicle_plate_number, '29B-456.02');
  });

  test('unassign on a live issued trip is refused toward the Hủy phân xe flow', async () => {
    const res = await patchPlan(ff1Id, { carrierType: null }, { fulfillment: 2, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string };
    assert.match(body.error, /Hủy phân xe/);
    const [trip] = await sql`select truck_id from trips where id = ${trip1Id}`;
    assert.equal(trip.truck_id, truckBId);
  });

  test('same-assignment re-save is a no-op sync — no trip version churn', async () => {
    const res = await patchPlan(ff1Id, { carrierType: 'OWN', truckId: truckBId }, { fulfillment: 2, shipment: 1 });
    assert.equal(res.status, 200);
    const [trip] = await sql`select truck_id, driver_id, trailer_id, version from trips where id = ${trip1Id}`;
    assert.equal(trip.truck_id, truckBId);
    assert.equal(trip.version, 2, 'a save that changes nothing must not bump the trip version');
  });

  test('S6 driverless tractor: issued OWN trip refuses a tractor with no active assignment', async () => {
    const res = await patchPlan(ff6Id, { carrierType: 'OWN', truckId: truckCDriverlessId }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 400);
    const body = await res.json() as { error: string };
    assert.match(body.error, /chưa gán tài xế/);
  });

  test('accepted OWN: a driver-dimension tractor swap is refused with the reason + allowed path', async () => {
    const res = await patchPlan(ff5Id, { carrierType: 'OWN', truckId: truckBId }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string };
    assert.equal(body.error, 'Lái xe đã nhận việc — chỉ được đổi xe, giữ lái xe.');
    const [trip] = await sql`select truck_id, driver_id, trailer_id, version from trips where id = ${trip5Id}`;
    assert.equal(trip.truck_id, truckAId);
    assert.equal(trip.driver_id, driverD1Id);
    assert.equal(trip.trailer_id, trailerAId);
    assert.equal(trip.version, 1);
  });

  test('accepted EXTERNAL: a plate change passes and syncs the carrier block', async () => {
    const res = await patchPlan(ff2Id, { carrierType: 'EXTERNAL', externalCarrierId, plateNumber: '58X-1236.2' }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 200);
    const body = await res.json() as { dispatch: { assignedPlate: string | null; driverAccepted: boolean } };
    assert.equal(body.dispatch.assignedPlate, '58X-1236.2');
    assert.equal(body.dispatch.driverAccepted, true);

    const [carrierInfo] = await sql`select carrier_type, external_entity_id, external_plate_number from trip_carrier_info where trip_id = ${trip2Id}`;
    assert.equal(carrierInfo.carrier_type, 'EXTERNAL');
    assert.equal(carrierInfo.external_entity_id, externalCarrierId);
    assert.equal(carrierInfo.external_plate_number, '58X-1236.2');
    const [trip] = await sql`select truck_id, driver_id, version from trips where id = ${trip2Id}`;
    assert.equal(trip.truck_id, null);
    assert.equal(trip.driver_id, null);
    assert.equal(trip.version, 2);
  });

  test('accepted EXTERNAL: changing the driver contact is refused', async () => {
    const res = await patchPlan(ff2Id, {
      carrierType: 'EXTERNAL',
      externalCarrierId,
      externalDriverName: 'Tài Xế Khác',
    }, { fulfillment: 2, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string };
    assert.equal(body.error, 'Lái xe đã nhận việc — chỉ được đổi xe, giữ lái xe.');
    const [carrierInfo] = await sql`select external_driver_name, external_plate_number from trip_carrier_info where trip_id = ${trip2Id}`;
    assert.equal(carrierInfo.external_driver_name, 'Tài Xế Ngoài');
    assert.equal(carrierInfo.external_plate_number, '58X-1236.2');
  });

  test('SIL-1244 mid-edit reception race: a snapshot from BEFORE the acceptance is refused with the "lái xe vừa nhận lệnh" reason (named driver + plate) and saves nothing', async () => {
    // The dialog loaded ff2 while the driver had NOT acknowledged
    // (expectedDriverAccepted: false) but the ORDER_RECEIVED milestone landed
    // before 'Lưu thay đổi' — KB §2.3.5: the stale edit must not save AND the
    // editor must learn the work was just received (content kept in the
    // dialog for đối chiếu), never a generic post-issuance refusal. Round 2:
    // the reason names WHO received the work — the EXTERNAL trip's driver
    // name + plate from the carrier info.
    const res = await patchPlan(ff2Id, {
      carrierType: 'EXTERNAL', externalCarrierId, plateNumber: '58X-1236.9', expectedDriverAccepted: false,
    }, { fulfillment: 2, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string };
    // Plate is '58X-1236.2' here: the vehicle-only pass test above already
    // re-plated trip2 (tests share the fixture's live state in order).
    assert.equal(body.error, 'Lái xe Tài Xế Ngoài (biển 58X-1236.2) vừa nhận lệnh công việc này trong lúc bạn đang sửa — bản sửa không được lưu. Nội dung được giữ để đối chiếu.');
    const [carrierInfo] = await sql`select external_plate_number from trip_carrier_info where trip_id = ${trip2Id}`;
    assert.equal(carrierInfo.external_plate_number, '58X-1236.2');
  });

  test('SIL-1244 round 2 — completed trip + driver accepted mid-edit: even WITHOUT the snapshot the editor hears the reception, never the generic refusal', async () => {
    // The owner repro (build 9ebba0a5, lô 1560): dialog opened on a row with
    // no live trip (chưa phát lệnh) → lệnh issued, driver accepted, trip ran
    // to COMPLETED inside the edit window → the save answered the generic
    // "sau khi đã phát hành lệnh điều xe" because the acceptance probe lived
    // only in the snapshot-armed guard. S7 is that end state: COMPLETED trip
    // WITH an ORDER_RECEIVED, save WITHOUT expectedDriverAccepted (old
    // client / disarmed snapshot) → the acceptance reason with identity.
    const res = await patchPlan(ff7Id, { carrierType: 'OWN', truckId: truckAId }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string };
    assert.equal(body.error, 'Lái xe Tài Xế Một (biển 29A-123.01) vừa nhận lệnh công việc này trong lúc bạn đang sửa — bản sửa không được lưu. Nội dung được giữ để đối chiếu.');
    const [trip] = await sql`select version from trips where fulfillment_id = ${ff7Id} and status = 'COMPLETED'`;
    assert.equal(trip.version, 1, 'the refusal saves nothing');
  });

  test('SIL-2142 — a COMPLETED lot\'s plan row saves its freight/transport correction', async () => {
    const res = await patchPlan(ff3Id, {
      carrierType: 'OWN', truckId: truckAId,
      plannedRevenue: 3800000, plannedCarrierCost: 3200000,
    }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 200);
    const [ff] = await sql`select planned_carrier_type, planned_vehicle_plate_number, planned_revenue, planned_carrier_cost, version from shipment_fulfillments where id = ${ff3Id}`;
    assert.equal(ff.planned_carrier_type, 'OWN');
    assert.equal(ff.planned_vehicle_plate_number, '29A-123.01');
    assert.equal(ff.planned_revenue, '3800000');
    assert.equal(ff.planned_carrier_cost, '3200000');
    assert.equal(ff.version, 2);
  });

  test('SIL-2142 — a COMPLETED trip\'s plan save syncs the transport correction (no acceptance to race)', async () => {
    const res = await patchPlan(ff4Id, { carrierType: 'OWN', truckId: truckBId }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 200);
    const [trip] = await sql`select truck_id, driver_id, trailer_id, version, status from trips where fulfillment_id = ${ff4Id} and status = 'COMPLETED'`;
    assert.equal(trip.status, 'COMPLETED');
    assert.equal(trip.truck_id, truckBId);
    assert.equal(trip.driver_id, driverD2Id);
    assert.equal(trip.trailer_id, trailerBId);
    assert.equal(trip.version, 2);
  });

  test('SIL-2142 — completed trip opened with the driver already acknowledged: the snapshot disarms the race and the freight correction saves', async () => {
    // The current editor declares `expectedDriverAccepted: true` when its
    // open-time snapshot saw the acceptance: on a COMPLETED row the
    // acceptance is history, not a mid-edit race, so a freight-only save
    // passes and the completed trip keeps its stored assignment untouched.
    const res = await patchPlan(ff7Id, {
      carrierType: 'OWN',
      plannedRevenue: 3800000,
      plannedCarrierCost: 3200000,
      expectedDriverAccepted: true,
    }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 200);
    const [ff] = await sql`select planned_revenue, planned_carrier_cost from shipment_fulfillments where id = ${ff7Id}`;
    assert.equal(ff.planned_revenue, '3800000');
    assert.equal(ff.planned_carrier_cost, '3200000');
    const [trip] = await sql`select version, truck_id, driver_id from trips where fulfillment_id = ${ff7Id} and status = 'COMPLETED'`;
    assert.equal(trip.truck_id, truckAId);
    assert.equal(trip.driver_id, driverD1Id);
    assert.equal(trip.version, 1, 'a freight-only save does not churn the completed trip');
  });

  test('a CANCELED lot still refuses with the lot message', async () => {
    const res = await patchPlan(ff10Id, { carrierType: 'OWN', truckId: truckAId }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string };
    assert.equal(body.error, 'Lô hàng đã kết thúc, không thể lưu kế hoạch.');
  });

  test('SIL-1244 QA repro (IN_TRANSIT acceptance mid-edit): the reception notice wins over the stale lot version the acceptance itself bumped', async () => {
    // The dialog opened BEFORE the driver accepted (expectedDriverAccepted:
    // false) at lot version 1; the accept then flipped the trip
    // CREATED → IN_TRANSIT and the accept's recomputeShipmentCompletion
    // bumped the lot version. Before this fix the generic 'Lô hàng đã thay
    // đổi. Vui lòng tải lại.' version guard answered first and the editor
    // never heard who received the work.
    const res = await patchPlan(ff8Id, {
      carrierType: 'OWN', truckId: truckAId, expectedDriverAccepted: false,
    }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string; code?: string };
    assert.equal(body.error, 'Lái xe Tài Xế Một (biển 29A-123.01) vừa nhận lệnh công việc này trong lúc bạn đang sửa — bản sửa không được lưu. Nội dung được giữ để đối chiếu.');
    assert.equal(body.code, 'DRIVER_ACCEPTED_RACE');
    assert.ok(!body.error.includes('Lô hàng đã thay đổi'), 'never collapsed into the generic version conflict');
    // the refusal saves nothing — the trip and the row keep their stored state
    const [trip] = await sql`select status, version from trips where fulfillment_id = ${ff8Id}`;
    assert.equal(trip.status, 'IN_TRANSIT');
    assert.equal(trip.version, 1);
    const [ff] = await sql`select version, planned_vehicle_plate_number from shipment_fulfillments where id = ${ff8Id}`;
    assert.equal(ff.version, 1);
    assert.equal(ff.planned_vehicle_plate_number, '29A-123.01');
  });

  test('the COMPLETED acceptance arm also wins over a stale lot version — old client, no snapshot', async () => {
    // Same preemption for the terminal-trip arm: the acceptance bumped the lot
    // version too, and a save without expectedDriverAccepted (old client) must
    // still hear the reception, not the generic version conflict.
    await sql`update shipments set version = version + 1 where id = (select shipment_id from shipment_fulfillments where id = ${ff7Id})`;
    const res = await patchPlan(ff7Id, { carrierType: 'OWN', truckId: truckAId }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string; code?: string };
    assert.equal(body.error, 'Lái xe Tài Xế Một (biển 29A-123.01) vừa nhận lệnh công việc này trong lúc bạn đang sửa — bản sửa không được lưu. Nội dung được giữ để đối chiếu.');
    assert.equal(body.code, 'DRIVER_ACCEPTED_RACE');
  });

  test('a stale lot version WITHOUT a mid-edit acceptance still answers the generic version conflict', async () => {
    // The generic path stays for non-acceptance changes: another editor's save
    // bumped the lot version under the open dialog — the reload message is the
    // right answer there, never the reception notice.
    const res = await patchPlan(ff9Id, {
      carrierType: 'OWN', truckId: truckAId, expectedDriverAccepted: false,
    }, { fulfillment: 1, shipment: 1 });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string; code?: string };
    assert.equal(body.error, 'Lô hàng đã thay đổi. Vui lòng tải lại.');
    assert.equal(body.code, undefined);
  });
});

// SIL-1397 (DSP-06) — the legacy carrier endpoint (the per-lot 'Đổi nhà
// xe/BKS' form's carrier channel) rides the SAME acceptance boundary the
// plan save above carries (KB §4.1.9 "Ranh giới sửa phân công"): an issued
// trip the driver has NOT received changes carrier freely — the old blanket
// 'Không thể đổi nhà xe sau khi đã phát hành lệnh điều xe.' refused every
// issued row (QA-R13 retest 29/11 #12662 died at CREATED + not accepted);
// after "nhận việc" only equipment moves — an OWN↔EXTERNAL switch is refused
// with reason + recovery; terminal lots keep the lot message. The change
// also lands ON the issued trip (trip_carrier_info), never only the plan row.
describe('SIL-1397 — carrier endpoint rides the acceptance boundary (DSP-06)', () => {
  let externalCarrierBId: number;

  const patchCarrier = (fulfillmentId: number, body: Record<string, unknown>) => {
    idemSeq += 1;
    return fetch(`${baseUrl}/api/shipments/dispatch-detail-plan-rows/${fulfillmentId}/carrier`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': `sil1397-${idemSeq}` },
      body: JSON.stringify(body),
    });
  };
  const ffVersion = async (fulfillmentId: number): Promise<number> => {
    const [row] = await sql`select version from shipment_fulfillments where id = ${fulfillmentId}`;
    return row.version as number;
  };

  before(async () => {
    const [carrierB] = await sql`insert into customers (name, status, is_carrier) values ('KHÁCH TỰ VC', 'ACTIVE', true) returning id`;
    externalCarrierBId = carrierB.id;
  });

  test('issued CREATED + not accepted: the carrier swap lands and the trip follows (the QA-R13 repro stage)', async () => {
    const res = await patchCarrier(ff9Id, {
      expectedVersion: await ffVersion(ff9Id),
      carrierType: 'EXTERNAL',
      externalCarrierId: externalCarrierBId,
    });
    assert.equal(res.status, 200, JSON.stringify(await res.json()));

    const [ff] = await sql`select planned_carrier_type, planned_external_carrier_id, planned_vehicle_plate_number from shipment_fulfillments where id = ${ff9Id}`;
    assert.equal(ff.planned_carrier_type, 'EXTERNAL');
    assert.equal(ff.planned_external_carrier_id, externalCarrierBId);
    assert.equal(ff.planned_vehicle_plate_number, null);

    // The issued work reflects the new carrier — OWN→EXTERNAL drops the
    // internal rig exactly as issuance does.
    const [trip] = await sql`select id, truck_id, driver_id, trailer_id from trips where fulfillment_id = ${ff9Id}`;
    const [carrierInfo] = await sql`select carrier_type, external_entity_id, external_entity_type, external_plate_number from trip_carrier_info where trip_id = ${trip.id}`;
    assert.equal(carrierInfo.carrier_type, 'EXTERNAL');
    assert.equal(carrierInfo.external_entity_id, externalCarrierBId);
    assert.equal(carrierInfo.external_entity_type, 'CUSTOMER');
    assert.equal(carrierInfo.external_plate_number, null);
    assert.equal(trip.truck_id, null);
    assert.equal(trip.driver_id, null);
    assert.equal(trip.trailer_id, null);
  });

  test('accepted EXTERNAL: a different nhà xe swaps (KB "nhà xe … với xe ngoài"), the trip follows', async () => {
    const res = await patchCarrier(ff2Id, {
      expectedVersion: await ffVersion(ff2Id),
      carrierType: 'EXTERNAL',
      externalCarrierId: externalCarrierBId,
    });
    assert.equal(res.status, 200, JSON.stringify(await res.json()));
    const [carrierInfo] = await sql`select carrier_type, external_entity_id from trip_carrier_info where trip_id = ${trip2Id}`;
    assert.equal(carrierInfo.carrier_type, 'EXTERNAL');
    assert.equal(carrierInfo.external_entity_id, externalCarrierBId);
  });

  test('accepted OWN: the OWN↔EXTERNAL switch is refused with reason + allowed path', async () => {
    const res = await patchCarrier(ff5Id, {
      expectedVersion: await ffVersion(ff5Id),
      carrierType: 'EXTERNAL',
      externalCarrierId: externalCarrierBId,
    });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string };
    assert.match(body.error, /Lái xe đã nhận việc — không thể chuyển nhà vận tải nội bộ\/ngoài; chỉ được đổi xe, giữ lái xe\./);
    const [ff] = await sql`select planned_carrier_type from shipment_fulfillments where id = ${ff5Id}`;
    assert.equal(ff.planned_carrier_type, 'OWN', 'the refusal must not land a partial write');
  });

  test('terminal lot keeps the terminal refusal', async () => {
    const res = await patchCarrier(ff3Id, {
      expectedVersion: await ffVersion(ff3Id),
      carrierType: 'EXTERNAL',
      externalCarrierId: externalCarrierBId,
    });
    assert.equal(res.status, 409);
    const body = await res.json() as { error: string };
    assert.match(body.error, /Lô hàng đã kết thúc, không thể đổi nhà xe\./);
  });
});
