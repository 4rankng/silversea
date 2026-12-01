// SIL-1514 (PORTAL-02, QA UAT 01/12) — sau khi khách 'Xác nhận đã nhận hàng':
// (1) lịch sử/hồ sơ phải có sự kiện xác nhận của khách (trước đây timeline
// treo mỗi notice "Đây chưa phải xác nhận chấp nhận giao hàng cuối cùng");
// (2) nguồn giao hàng của queue = XÁC NHẬN KHÁCH (trước đây kẹt ở
// PUBLISHED_DELIVERY/DRIVER_REPORTED dù đã xác nhận); (3) hàng đã hoàn thành +
// xác nhận + không blocker nằm 'Hoàn tất'. Phản hồi DISPUTED thì không có sự
// kiện xác nhận và nguồn giữ nguyên.
// Harness: throwaway schema-only DB (customer-work-inbox-delivery-response
// pattern) + đường submit thật (submitCustomerDeliveryResponse).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import { Role } from '@tingting/shared';
import type { AuthUser } from '../middleware/auth';

const TMP_DB = `s1514_confirm_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every dynamic import of db-touching modules (db/config reads
// this at module init).
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let customerId: number;
let confirmedShipmentId: number;
let confirmedEventId: number;
let disputedShipmentId: number;
let disputedEventId: number;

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

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-1514', 'ACTIVE') returning id`;
  customerId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1514') returning id`;

  const seedShipment = async (code: string, day: string) => {
    const [shipment] = await sql`
      insert into shipments (customer_id, cargo_mode, shipment_code, bl_number, status)
      values (${customerId}, 'FCL', ${code}, ${`BL-${code}`}, 'COMPLETED') returning id`;
    const [trip] = await sql`
      insert into trips (customer_id, route_id, departure_date, shipment_id)
      values (${customerId}, ${route.id}, ${day}, ${shipment.id}) returning id`;
    const [event] = await sql`
      insert into customer_visible_events
        (shipment_id, customer_id, event_key, content_version, event_type, classification, content_snapshot, created_by, occurred_at)
      values
        (${shipment.id}, ${customerId}, ${`driver-progress:${trip.id}:DELIVERED`}, 1, 'MILESTONE', 'CUSTOMER_VISIBLE',
         ${`{"title":"Đã giao hàng","message":"Tài xế báo đã giao.","occurredAt":"${day}T03:00:00.000Z"}`}::jsonb,
         1, ${`${day}T03:00:00.000Z`})
      returning id`;
    await sql`
      insert into delivery_attempts
        (shipment_id, fulfillment_id, trip_id, driver_progress_event_id, customer_visible_event_id, result, occurred_at, recorded_by)
      values (${shipment.id}, ${trip.id + 900}, ${trip.id}, ${trip.id + 900}, ${event.id}, 'DELIVERED', ${`${day}T03:00:00.000Z`}, 1)`;
    return { shipmentId: shipment.id, eventId: event.id };
  };

  ({ shipmentId: confirmedShipmentId, eventId: confirmedEventId } = await seedShipment('S1514-CONFIRM', '2026-11-30'));
  ({ shipmentId: disputedShipmentId, eventId: disputedEventId } = await seedShipment('S1514-DISPUTE', '2026-11-29'));
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('SIL-1514 — xác nhận của khách: sự kiện lịch sử + nguồn giao hàng + Hoàn tất', () => {
  test('CONFIRMED: sinh sự kiện "Khách đã xác nhận nhận hàng", queue đổi nguồn + sang Hoàn tất', async () => {
    // Dynamic import REQUIRED (debit-board-pair-id pattern): db binds
    // DATABASE_URL at module init, before before() points it at the throwaway DB.
    const { submitCustomerDeliveryResponse } = await import('../services/customer-delivery-response.service');
    const { customerWorkInbox } = await import('../services/work-inbox.service');
    // Test actor: portal customer carrying its customer link directly.
    const actor = {
      userId: 1, username: 'khach-1514', role: Role.CUSTOMER, customerIds: [customerId],
    } as AuthUser;

    await submitCustomerDeliveryResponse({
      shipmentId: confirmedShipmentId,
      eventId: confirmedEventId,
      selectedCustomerId: customerId,
      actor,
      input: { expectedVersion: 1, decision: 'CONFIRMED' },
      idempotencyKey: 's1514-confirm-key',
    });

    // (1) Lịch sử/hồ sơ: sự kiện xác nhận của khách là event mới nhất của lô.
    const events = await sql`
      select content_snapshot->>'title' as snap_title from customer_visible_events
      where shipment_id = ${confirmedShipmentId} order by id`;
    assert.ok(
      events.some((row) => row.snap_title === 'Khách đã xác nhận nhận hàng'),
      `lịch sử phải có sự kiện xác nhận của khách — got ${JSON.stringify(events.map((r) => r.snap_title))}`,
    );

    // (2) + (3) Queue: nguồn giao hàng = xác nhận khách; hàng sang Hoàn tất.
    const inbox = await customerWorkInbox(customerId, { page: 1, limit: 25 });
    const item = inbox.items.find((row) => row.entityId === confirmedShipmentId);
    assert.ok(item, 'lô đã xác nhận có trong queue');
    assert.equal(item.deliveryTruth, 'CUSTOMER_CONFIRMED', 'nguồn giao hàng = xác nhận khách');
    assert.equal(item.state, 'DONE');
    assert.equal(item.subtitle, 'Đã hoàn tất và đã xác nhận nhận hàng');
    assert.equal(item.deliveryResponse?.decision, 'CONFIRMED');
  });

  test('DISPUTED: không sinh sự kiện xác nhận, nguồn giao hàng giữ nguyên', async () => {
    // Dynamic import REQUIRED — same module-init binding as above.
    const { submitCustomerDeliveryResponse } = await import('../services/customer-delivery-response.service');
    const { customerWorkInbox } = await import('../services/work-inbox.service');
    const actor = {
      userId: 1, username: 'khach-1514', role: Role.CUSTOMER, customerIds: [customerId],
    } as AuthUser;

    await submitCustomerDeliveryResponse({
      shipmentId: disputedShipmentId,
      eventId: disputedEventId,
      selectedCustomerId: customerId,
      actor,
      input: { expectedVersion: 1, decision: 'DISPUTED', reason: 'Thiếu một kiện hàng' },
      idempotencyKey: 's1514-dispute-key',
    });

    const events = await sql`
      select content_snapshot->>'title' as snap_title from customer_visible_events
      where shipment_id = ${disputedShipmentId} order by id`;
    assert.ok(
      !events.some((row) => row.snap_title === 'Khách đã xác nhận nhận hàng'),
      'phản hồi sai lệch không được sinh sự kiện xác nhận',
    );

    const inbox = await customerWorkInbox(customerId, { page: 1, limit: 25 });
    const item = inbox.items.find((row) => row.entityId === disputedShipmentId);
    assert.ok(item);
    assert.notEqual(item.deliveryTruth, 'CUSTOMER_CONFIRMED', 'nguồn giao hàng không được đổi khi khách báo sai lệch');
    assert.equal(item.state, 'WAITING');
    assert.equal(item.deliveryResponse?.decision, 'DISPUTED');
  });
});
