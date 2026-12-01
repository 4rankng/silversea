// SIL-1492 UX-06 — "Xác nhận đã nhận thông tin" must persist: after the
// acknowledge POST succeeds, a fresh events list (the reload) has to report
// the event as acknowledged, and the ack row must exist exactly once.
// Harness: throwaway schema-only DB behind the REAL portal router
// (debit-board-pair-id pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `portal_ack_rt_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let server: Server;
let baseUrl: string;
let customerId: number;
let shipmentId: number;
let eventId: number;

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

  const [customer] = await sql`insert into customers (name, status) values ('Khách ack', 'ACTIVE') returning id`;
  customerId = customer.id;
  const [shipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, bl_number, status)
    values (${customerId}, 'FCL', 'ACK-RT-1', 'ACK-RT-BL', 'COMPLETED')
    returning id`;
  shipmentId = shipment.id;
  const [event] = await sql`
    insert into customer_visible_events
      (shipment_id, customer_id, event_key, content_version, event_type, classification, content_snapshot, created_by, occurred_at)
    values
      (${shipmentId}, ${customerId}, 'shipment:' || ${shipmentId} || ':status-history:1', 1, 'MILESTONE', 'CUSTOMER_VISIBLE',
       '{"title":"Đã giao hàng","message":"Lô hàng đã được giao.","occurredAt":"2026-12-01T10:00:00.000Z"}'::jsonb,
       1, '2026-12-01T10:00:00.000Z')
    returning id`;
  eventId = event.id;

  // Dynamic import is REQUIRED here (debit-board-pair-id pattern): the router
  // transitively imports db, whose drizzle client binds DATABASE_URL at module
  // init — a static import would bind the DEV database before before() points
  // the env at the throwaway one above.
  const { default: portalRoutes } = await import('../routes/portal');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = {
      userId: 77,
      username: 'qa-customer',
      email: 'qa@test.vn',
      fullName: 'QA Khách',
      role: Role.CUSTOMER,
      customerId,
      customerIds: [customerId],
    };
    next();
  });
  app.use('/api/portal', portalRoutes);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    const message = err instanceof ApiError ? err.message : 'Lỗi không xác định';
    res.status(statusCode).json({ error: message });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const address = server.address();
  if (address == null || typeof address === 'string') throw new Error('no address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  // Not awaited: keep-alive fetch sockets would stall a graceful close
  // forever (debit-board-pair-id pattern).
  server?.close();
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('portal customer-event acknowledgement round-trip', () => {
  test('acknowledge POST persists and the next events list reports acknowledged', async () => {
    const ackRes = await fetch(`${baseUrl}/api/portal/shipments/${shipmentId}/customer-events/${eventId}/acknowledge?customerId=${customerId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': '11111111-1111-4111-8111-111111111111' },
      body: JSON.stringify({ expectedVersion: 1, kind: 'ACKNOWLEDGED' }),
    });
    assert.equal(ackRes.status, 201, `ack failed: ${await ackRes.text()}`);

    const rows = await sql`select id, event_id, event_version, kind from customer_event_acknowledgements where event_id = ${eventId}`;
    assert.equal(rows.length, 1, 'exactly one ack row persisted');

    const listRes = await fetch(`${baseUrl}/api/portal/shipments/${shipmentId}/customer-events?customerId=${customerId}`);
    assert.equal(listRes.status, 200);
    const body = await listRes.json() as { items: Array<{ id: number; acknowledged: boolean; version: number }> };
    const listed = body.items.find((item) => item.id === eventId);
    assert.ok(listed, 'acked event still listed');
    assert.equal(listed.acknowledged, true, 'reload must report the event as acknowledged');
  });
});
