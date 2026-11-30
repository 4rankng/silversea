// SIL-1403 (DSP-01, QA 30/11 bounce) — the issue gate may PASS through the
// same-name linked fallback, but the issued trip must then be BOUND to the
// linked record. Build 4b7ffa7a passed the gate and still created the trip
// with the raw unlinked driverId (userId null): the order showed "Đã phát
// lệnh", reached no inbox, produced no notification — an orphaned order,
// worse than the original loud refusal. Harness: throwaway schema-only DB
// (dispatch-plan-reassign-issued-trip pattern) behind the REAL issue endpoint
// POST /api/shipments/:id/dispatch.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `sil1403_issue_bind_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let server: Server;
let baseUrl: string;
// The QA 29/11/30 trap shape: two SAME-NAME same-CODE driver records.
let unlinkedDriverId: number;
let linkedDriverId: number;
let linkedUserId: number;
let truckId: number;
let shipmentId: number;
let fulfillmentId: number;
let fulfillmentVersion: number;
// The QA pair shape: TWO remaining rows of one lot (QATU1297227/QATU1297232)
// — the second container's fulfillment rides the batch loop's body shape.
let fulfillment2Id: number;
let firstTripId: number;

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

  const [account] = await sql`
    insert into users (username, email, full_name, password_hash, role, status)
    values ('qa.test.paydriver.1128', 'qa.paydriver.1128@test.vn', 'QA UI paydriver 1128', 'x', 'DRIVER', 'ACTIVE')
    returning id`;
  linkedUserId = account.id;

  // Profile 42 — carries the truck, no login link.
  const [unlinked] = await sql`
    insert into drivers (name, code, user_id, status)
    values ('QA UI paydriver 1128', 'QAPAY1128', null, 'ACTIVE')
    returning id`;
  unlinkedDriverId = unlinked.id;
  // Profile 43 — the /users link, no truck.
  const [linked] = await sql`
    insert into drivers (name, code, user_id, status)
    values ('QA UI paydriver 1128', 'QAPAY1128', ${linkedUserId}, 'ACTIVE')
    returning id`;
  linkedDriverId = linked.id;

  const [trailer] = await sql`insert into trailers (license_plate) values ('15RM-1403') returning id`;
  const [truck] = await sql`
    insert into trucks (license_plate, current_trailer_id, status)
    values ('15C-1403', ${trailer.id}, 'ACTIVE')
    returning id`;
  truckId = truck.id;
  // The trap: the truck sits on the UNLINKED record.
  await sql`insert into truck_driver_assignments (truck_id, driver_id) values (${truckId}, ${unlinkedDriverId})`;

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-1403', 'ACTIVE') returning id`;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1403') returning id`;
  const [containerType] = await sql`
    insert into container_types (code, name) values ('20DC', '20DC')
    returning id`;
  const [lot] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, route_id)
    values (${customer.id}, 'FCL', 'S1403-A', 'READY_FOR_DISPATCH', ${route.id})
    returning id`;
  shipmentId = lot.id;
  const [container] = await sql`
    insert into shipment_containers (shipment_id, container_type_id, container_number, route_id, cargo_weight_kg)
    values (${shipmentId}, ${containerType.id}, 'QATU1403', ${route.id}, 5000)
    returning id`;
  const [fulfillment] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version, shipment_container_id)
    values (${shipmentId}, 'FCL_CONTAINER', 'FCL', 'SINGLE', 1, ${container.id})
    returning id`;
  fulfillmentId = fulfillment.id;
  fulfillmentVersion = 1;

  // Second row of the SAME lot — the QA pair QATU1297227/QATU1297232 shape:
  // the grid's per-container fulfillments, issued back-to-back like the
  // [Phát lệnh hàng loạt] loop does.
  const [container2] = await sql`
    insert into shipment_containers (shipment_id, container_type_id, container_number, route_id, cargo_weight_kg)
    values (${shipmentId}, ${containerType.id}, 'QATU1403-B', ${route.id}, 5000)
    returning id`;
  const [fulfillment2] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version, shipment_container_id)
    values (${shipmentId}, 'FCL_CONTAINER', 'FCL', 'SINGLE', 1, ${container2.id})
    returning id`;
  fulfillment2Id = fulfillment2.id;

  // Dynamic import is REQUIRED: ../db binds DATABASE_URL at module init.
  const { coreRoutes } = await import('../routes/shipments/core.routes');

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = {
      userId: 2,
      username: 'dungnv',
      email: 'dungnv@test.vn',
      fullName: 'Điều Vận',
      role: Role.DISPATCHER,
    };
    next();
  });
  app.use('/api/shipments', coreRoutes);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Lỗi máy chủ' });
  });

  server = app.listen(0);
  const { promise: listening, resolve: onListening } = Promise.withResolvers<void>();
  server.on('listening', onListening);
  await listening;
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('test server did not listen on a TCP port');
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server?.close();
  await sql?.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('SIL-1403 — the issued order binds to the LINKED same-name record', () => {
  test('dispatching with the raw unlinked driverId issues the trip to the linked twin and notifies the account', async () => {
    const response = await fetch(`${baseUrl}/api/shipments/${shipmentId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sil1403-bind-1' },
      body: JSON.stringify({
        fulfillmentId,
        expectedVersion: fulfillmentVersion,
        plannedStartAt: '2026-12-01T08:00:00+07:00',
        plannedEndAt: '2026-12-01T12:00:00+07:00',
        endTimeConfirmed: true,
        carrierType: 'OWN',
        truckId,
        driverId: unlinkedDriverId,
      }),
    });
    const body = await response.json() as { error?: string; trip?: { id: number; driverId: number | null } };
    assert.equal(response.status, 201, `issue failed: ${body.error ?? response.status}`);
    assert.ok(body.trip, 'the issue response must carry the trip');
    assert.equal(body.trip.driverId, linkedDriverId,
      'the trip must carry the LINKED record — the raw unlinked record strands the order (QA 30/11)');

    // The inbox contract: the account's notification names the created trip.
    const tripId = body.trip.id;
    firstTripId = tripId;
    const notifications = await sql`
      select user_id, type, related_entity_id from notifications
      where user_id = ${linkedUserId} and type = 'TRIP_DISPATCHED' and related_entity_id = ${tripId}`;
    assert.equal(notifications.length, 1, 'the linked account must receive the dispatch notification');

    // /my-trips contract: the route resolves account → profile then reads the
    // journey board, so the board of the LINKED profile must list the order.
    // Dynamic import REQUIRED (same as ../routes/shipments/core.routes above):
    // these services transitively bind ../db to DATABASE_URL at module init,
    // which this file only sets at its own module top — hoisted static imports
    // would bind the wrong database before that line runs.
    const { getDriverByUserId } = await import('../services/driver.service');
    const { getDriverJourneyBoard } = await import('../services/driver-journey-board.service');
    const mailboxProfile = await getDriverByUserId(linkedUserId);
    assert.equal(mailboxProfile.id, linkedDriverId, 'the account must resolve to the linked twin profile');
    const board = await getDriverJourneyBoard(mailboxProfile.id);
    assert.ok(board.items.some((card) => card.tripId === tripId),
      'the linked account\'s journey board must contain the new order (QA 30/11: /my-trips showed only the old trip)');

    // The roster is NOT rewritten: the truck still sits on the unlinked
    // record; only the issued order moved to the person's linked profile.
    const assignment = await sql`
      select driver_id from truck_driver_assignments
      where truck_id = ${truckId} and ends_at is null and role = 'PRIMARY'`;
    assert.equal(assignment.length, 1);
    assert.equal(assignment[0].driver_id, unlinkedDriverId);
  });

  test('the batch-release body shape (Phát lệnh hàng loạt row 2) binds the linked record too', async () => {
    // Exact body field set of the FE batch runner (bulkIssueOrders.issueBodyFor):
    // ISO planned times, endTimeConfirmed, carrierType + the fleet wire's
    // truck/assignedDriverId — bulkIssueRows calls the SAME
    // POST /api/shipments/:id/dispatch per row, so this second row is the
    // QA orphan 884/885 twin proving the loop can no longer strand an order.
    const response = await fetch(`${baseUrl}/api/shipments/${shipmentId}/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sil1403-bind-2' },
      body: JSON.stringify({
        fulfillmentId: fulfillment2Id,
        expectedVersion: 1,
        plannedStartAt: new Date('2026-12-01T08:00:00+07:00').toISOString(),
        plannedEndAt: new Date('2026-12-01T12:00:00+07:00').toISOString(),
        endTimeConfirmed: true,
        carrierType: 'OWN',
        truckId,
        driverId: unlinkedDriverId,
        // Same-lot sibling containers share the rig and window (QA's two rows):
        // the warn-once same-lot overlap fires and the bulk loop's confirmed
        // retry rides this flag (RIG_OVERLAP_COMPLETED → rigOverlapCompletedConfirmed).
        rigOverlapCompletedConfirmed: true,
      }),
    });
    const body = await response.json() as { error?: string; trip?: { id: number; driverId: number | null } };
    assert.equal(response.status, 201, `batch-shape issue failed: ${body.error ?? response.status}`);
    assert.ok(body.trip);
    assert.equal(body.trip.driverId, linkedDriverId,
      'the batch loop\'s row must bind the LINKED record exactly like the single issue');
    const notifications = await sql`
      select user_id, related_entity_id from notifications
      where user_id = ${linkedUserId} and type = 'TRIP_DISPATCHED' and related_entity_id = ${body.trip.id}`;
    assert.equal(notifications.length, 1, 'row 2 must notify the linked account like row 1');

    const { getDriverJourneyBoard } = await import('../services/driver-journey-board.service');
    const board = await getDriverJourneyBoard(linkedDriverId);
    const boardTripIds = board.items.map((card) => card.tripId);
    assert.ok(boardTripIds.includes(firstTripId) && boardTripIds.includes(body.trip.id),
      'both issued rows must reach the same mailbox — the QA orphan pair 884/885 never recurs');
  });
});
