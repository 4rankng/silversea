// SIL-1490 UX-04 — a submitted delivery response must stay visible after
// reload: the customer queue distinguishes a disputed delivery from a
// confirmed one (never plain "Hoàn tất" for a dispute), keeps the dispute
// reason + review state, and the portal detail read returns the same view.
// Harness: throwaway schema-only DB (debit-board-pair-id pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';

const TMP_DB = `cust_inbox_resp_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every dynamic import of db-touching modules (db/config reads
// this at module init).
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let customerId: number;
let disputedShipmentId: number;
let confirmedShipmentId: number;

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

  const [customer] = await sql`insert into customers (name, status) values ('Khách phản hồi', 'ACTIVE') returning id`;
  customerId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến phản hồi') returning id`;

  // Shipment A: delivery reported, customer disputed with a reason.
  const [disputedShipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, bl_number, status)
    values (${customerId}, 'FCL', 'RESP-DISPUTED', 'RESP-BL-A', 'COMPLETED')
    returning id`;
  disputedShipmentId = disputedShipment.id;
  const [disputedTrip] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id)
    values (${customerId}, ${route.id}, '2026-11-29', ${disputedShipmentId})
    returning id`;
  const [disputedEvent] = await sql`
    insert into customer_visible_events
      (shipment_id, customer_id, event_key, content_version, event_type, classification, content_snapshot, created_by, occurred_at)
    values
      (${disputedShipmentId}, ${customerId}, 'driver-progress:501:DELIVERED', 1, 'MILESTONE', 'CUSTOMER_VISIBLE',
       '{"title":"Đã giao hàng","message":"Tài xế báo đã giao.","occurredAt":"2026-11-29T03:00:00.000Z"}'::jsonb,
       1, '2026-11-29T03:00:00.000Z')
    returning id`;
  const [disputedAttempt] = await sql`
    insert into delivery_attempts
      (shipment_id, fulfillment_id, trip_id, driver_progress_event_id, customer_visible_event_id, result, occurred_at, recorded_by)
    values (${disputedShipmentId}, 501, ${disputedTrip.id}, 501, ${disputedEvent.id}, 'DELIVERED', '2026-11-29T03:00:00.000Z', 1)
    returning id`;
  await sql`
    insert into customer_delivery_responses
      (delivery_attempt_id, customer_visible_event_id, event_version, customer_id, decision, reason, responded_by, idempotency_key)
    values (${disputedAttempt.id}, ${disputedEvent.id}, 1, ${customerId}, 'DISPUTED', 'Thiếu một kiện hàng', 1, 'resp-key-a')`;

  // Shipment B: delivery reported, customer confirmed receipt.
  const [confirmedShipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, bl_number, status)
    values (${customerId}, 'FCL', 'RESP-CONFIRMED', 'RESP-BL-B', 'COMPLETED')
    returning id`;
  confirmedShipmentId = confirmedShipment.id;
  const [confirmedTrip] = await sql`
    insert into trips (customer_id, route_id, departure_date, shipment_id)
    values (${customerId}, ${route.id}, '2026-11-30', ${confirmedShipmentId})
    returning id`;
  const [confirmedEvent] = await sql`
    insert into customer_visible_events
      (shipment_id, customer_id, event_key, content_version, event_type, classification, content_snapshot, created_by, occurred_at)
    values
      (${confirmedShipmentId}, ${customerId}, 'driver-progress:502:DELIVERED', 1, 'MILESTONE', 'CUSTOMER_VISIBLE',
       '{"title":"Đã giao hàng","message":"Tài xế báo đã giao.","occurredAt":"2026-11-30T03:00:00.000Z"}'::jsonb,
       1, '2026-11-30T03:00:00.000Z')
    returning id`;
  const [confirmedAttempt] = await sql`
    insert into delivery_attempts
      (shipment_id, fulfillment_id, trip_id, driver_progress_event_id, customer_visible_event_id, result, occurred_at, recorded_by)
    values (${confirmedShipmentId}, 502, ${confirmedTrip.id}, 502, ${confirmedEvent.id}, 'DELIVERED', '2026-11-30T03:00:00.000Z', 1)
    returning id`;
  await sql`
    insert into customer_delivery_responses
      (delivery_attempt_id, customer_visible_event_id, event_version, customer_id, decision, reason, responded_by, idempotency_key)
    values (${confirmedAttempt.id}, ${confirmedEvent.id}, 1, ${customerId}, 'CONFIRMED', NULL, 1, 'resp-key-b')`;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  // WITH (FORCE) severs the drizzle pool's lingering connections to the
  // throwaway DB — without it the drop errors and the pooled sockets keep
  // the process from exiting (debit-board-pair-id pattern).
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('customer queue keeps the delivery response visible after reload', () => {
  test('disputed delivery reads as under review — never plain Hoàn tất — with the reason kept', async () => {
    // Dynamic import REQUIRED (debit-board-pair-id pattern): db binds
    // DATABASE_URL at module init, before before() points it at the throwaway DB.
    const { customerWorkInbox } = await import('../services/work-inbox.service');
    const inbox = await customerWorkInbox(customerId, { page: 1, limit: 25 });
    const item = inbox.items.find((row) => row.entityId === disputedShipmentId);
    assert.ok(item, 'disputed shipment present in queue');
    assert.equal(item.deliveryResponse?.decision, 'DISPUTED');
    assert.equal(item.deliveryResponse?.reason, 'Thiếu một kiện hàng');
    assert.equal(item.deliveryResponse?.reviewStatus, 'PENDING_REVIEW');
    assert.notEqual(item.state, 'DONE');
    assert.equal(item.state, 'WAITING');
    assert.equal(item.subtitle, 'Đã báo sai lệch giao hàng — chờ Quản lý xem xét');
    assert.equal(item.blockers[0]?.code, 'CUSTOMER_DISPUTE');
    assert.equal(item.blockers[0]?.ownerRole, 'MANAGER');
  });

  test('confirmed delivery still completes — with its own distinct wording', async () => {
    const { customerWorkInbox } = await import('../services/work-inbox.service');
    const inbox = await customerWorkInbox(customerId, { page: 1, limit: 25 });
    const item = inbox.items.find((row) => row.entityId === confirmedShipmentId);
    assert.ok(item, 'confirmed shipment present in queue');
    assert.equal(item.deliveryResponse?.decision, 'CONFIRMED');
    assert.equal(item.deliveryResponse?.reviewStatus, 'NOT_REQUIRED');
    assert.equal(item.state, 'DONE');
    assert.equal(item.subtitle, 'Đã hoàn tất và đã xác nhận nhận hàng');
    assert.equal(item.blockers.length, 0);
  });

  test('the portal detail read returns the same reason + review state', async () => {
    const { getShipmentDeliveryResponse } = await import('../services/customer-delivery-response.service');
    const view = await getShipmentDeliveryResponse(disputedShipmentId);
    assert.equal(view?.decision, 'DISPUTED');
    assert.equal(view?.reason, 'Thiếu một kiện hàng');
    assert.equal(view?.reviewStatus, 'PENDING_REVIEW');
    const confirmedView = await getShipmentDeliveryResponse(confirmedShipmentId);
    assert.equal(confirmedView?.reviewStatus, 'NOT_REQUIRED');
  });
});
