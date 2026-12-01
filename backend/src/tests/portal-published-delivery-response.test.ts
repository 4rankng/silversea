// SIL-1491 UX-05 — a published "Đã giao hàng" event (staff/external
// completion, no driver delivery attempt) is customer-facing delivery truth:
// the queue cites it as source and the customer-confirm rule applies to it —
// the response attaches to the event alone. Non-delivery events stay
// unrespondable.
// Harness: throwaway schema-only DB (debit-board-pair-id pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import { Role } from '@tingting/shared';
import { ApiError } from '../errors';
import type { AuthUser } from '../middleware/auth';

const TMP_DB = `pub_delivery_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every dynamic import of db-touching modules (db/config reads
// this at module init).
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let customerId: number;
let deliveredShipmentId: number;
let deliveredEventId: number;
let bookingShipmentId: number;
let bookingEventId: number;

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

  const [customer] = await sql`insert into customers (name, status) values ('Khách xe ngoài', 'ACTIVE') returning id`;
  customerId = customer.id;

  // External completion: shipment COMPLETED + published 'Đã giao hàng'
  // milestone, NO delivery attempt / trip / driver report at all.
  const [delivered] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, bl_number, status)
    values (${customerId}, 'FCL', 'PUB-DELIVERED', 'PUB-BL-1', 'COMPLETED')
    returning id`;
  deliveredShipmentId = delivered.id;
  const [deliveredEvent] = await sql`
    insert into customer_visible_events
      (shipment_id, customer_id, event_key, content_version, event_type, classification, content_snapshot, created_by, occurred_at)
    values
      (${deliveredShipmentId}, ${customerId}, 'shipment:' || ${deliveredShipmentId} || ':status-history:9', 1, 'MILESTONE', 'CUSTOMER_VISIBLE',
       '{"title":"Đã giao hàng","message":"Lô hàng đã được giao.","occurredAt":"2026-12-01T10:23:30.000Z"}'::jsonb,
       1, '2026-12-01T10:23:30.000Z')
    returning id`;
  deliveredEventId = deliveredEvent.id;

  // A non-delivery published event stays unrespondable.
  const [booking] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, bl_number, status)
    values (${customerId}, 'FCL', 'PUB-BOOKING', 'PUB-BL-2', 'IN_TRANSIT')
    returning id`;
  bookingShipmentId = booking.id;
  const [bookingEvent] = await sql`
    insert into customer_visible_events
      (shipment_id, customer_id, event_key, content_version, event_type, classification, content_snapshot, created_by, occurred_at)
    values
      (${bookingShipmentId}, ${customerId}, 'shipment:' || ${bookingShipmentId} || ':booking-received', 1, 'MILESTONE', 'CUSTOMER_VISIBLE',
       '{"title":"Đã tiếp nhận booking","message":"Thông tin lô hàng đã được ghi nhận.","occurredAt":"2026-12-01T09:00:00.000Z"}'::jsonb,
       1, '2026-12-01T09:00:00.000Z')
    returning id`;
  bookingEventId = bookingEvent.id;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  // WITH (FORCE) severs the drizzle pool's lingering connections
  // (debit-board-pair-id pattern).
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

function customerActor(): AuthUser {
  return {
    userId: 99,
    username: 'qa-customer',
    email: 'qa@test.vn',
    fullName: 'QA Khách',
    role: Role.CUSTOMER,
    customerId,
    customerIds: [customerId],
  };
}

describe('published delivery events drive the queue and accept the customer response', () => {
  test('queue cites the published event as delivery truth with a pending-confirm state', async () => {
    // Dynamic import REQUIRED (debit-board-pair-id pattern): db binds
    // DATABASE_URL at module init, before before() points it at the throwaway DB.
    const { customerWorkInbox } = await import('../services/work-inbox.service');
    const inbox = await customerWorkInbox(customerId, { page: 1, limit: 25 });
    const item = inbox.items.find((row) => row.entityId === deliveredShipmentId);
    assert.ok(item, 'delivered shipment present in queue');
    assert.equal(item.deliveryTruth, 'PUBLISHED_DELIVERY');
    assert.equal(item.deliveryEventId, deliveredEventId);
    assert.equal(item.deliveryEventVersion, 1);
    assert.equal(item.deliveryResponseRequired, true);
    assert.equal(item.state, 'ACTION');
    assert.equal(item.subtitle, 'Đã giao hàng (xuất bản từ điều vận) — chờ khách hàng xác nhận nhận');
  });

  test('the customer-confirm rule accepts a dispute on the published event with no delivery attempt', async () => {
    const { submitCustomerDeliveryResponse } = await import('../services/customer-delivery-response.service');
    const outcome = await submitCustomerDeliveryResponse({
      shipmentId: deliveredShipmentId,
      eventId: deliveredEventId,
      selectedCustomerId: customerId,
      actor: customerActor(),
      input: { expectedVersion: 1, decision: 'DISPUTED', reason: 'Sai địa điểm giao' },
      idempotencyKey: 'pub-delivery-key-1',
    });
    assert.equal(outcome.response.decision, 'DISPUTED');
    assert.equal(outcome.response.deliveryAttemptId, null);

    const { customerWorkInbox } = await import('../services/work-inbox.service');
    const inbox = await customerWorkInbox(customerId, { page: 1, limit: 25 });
    const item = inbox.items.find((row) => row.entityId === deliveredShipmentId);
    assert.equal(item?.deliveryResponse?.decision, 'DISPUTED');
    assert.equal(item?.deliveryResponse?.reason, 'Sai địa điểm giao');
    assert.equal(item?.deliveryResponse?.reviewStatus, 'PENDING_REVIEW');
  });

  test('a non-delivery published event stays unrespondable', async () => {
    const { submitCustomerDeliveryResponse } = await import('../services/customer-delivery-response.service');
    await assert.rejects(
      () => submitCustomerDeliveryResponse({
        shipmentId: bookingShipmentId,
        eventId: bookingEventId,
        selectedCustomerId: customerId,
        actor: customerActor(),
        input: { expectedVersion: 1, decision: 'CONFIRMED' },
        idempotencyKey: 'pub-delivery-key-2',
      }),
      (error: unknown) => error instanceof ApiError
        && error.statusCode === 409
        && error.message === 'Sự kiện không phải báo cáo giao hàng có thể phản hồi',
    );
  });
});
