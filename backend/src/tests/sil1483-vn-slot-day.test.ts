// DSP-01 (SIL-1483) — "Lịch điều xe gắn giờ sớm vào ngày trước": a dispatch
// slot created after VN midnight must belong to the CORRECT VN business day,
// never the previous one. The trip's `departure_date` is the day key every
// schedule surface buckets by, and it used to be stamped
// `plannedStartAt.toISOString().slice(0, 10)` — the UTC date of the instant,
// which is already the day before for the 00:00–06:59 VN band:
//   slot 1/12  03:36 VN  = 2026-11-30T20:36Z → '2026-11-30' (rendered 30/11)
//   slot 25/12 00:11 VN  = 2026-12-24T17:11Z → '2026-12-24' (rendered 24/12)
// The fix stamps the VN business day via localDateInBusinessZone, so both
// sides of midnight land on their own calendar date.
// Harness: throwaway schema-only DB behind the REAL issue endpoint
// POST /api/shipments/:id/dispatch (sil1403-issue-binds-linked-profile pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `sil1483_vn_day_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let server: Server;
let baseUrl: string;
let truckId: number;
let driverId: number;
let shipmentId: number;
// one fulfillment per midnight-side slot, issued back-to-back like the batch
let afterMidnightEarlyFf: number; // 1/12 03:36
let afterMidnightLateFf: number;  // 25/12 00:11
let beforeMidnightFf: number;     // 30/11 23:59 control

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

  // The driver's LINKED login account must carry the DRIVER role (the issue
  // gate resolves driver → linked account and refuses a non-driver login).
  const [account] = await sql`
    insert into users (username, email, full_name, password_hash, role, status)
    values ('qa.test.vnday', 'qa.vnday@test.vn', 'QA VN day', 'x', 'DRIVER', 'ACTIVE')
    returning id`;
  const [driver] = await sql`
    insert into drivers (name, code, user_id, status)
    values ('QA VN day', 'QAVNDAY', ${account.id}, 'ACTIVE')
    returning id`;
  driverId = driver.id;

  const [trailer] = await sql`insert into trailers (license_plate) values ('15RM-1483') returning id`;
  const [truck] = await sql`
    insert into trucks (license_plate, current_trailer_id, status)
    values ('15C-1483', ${trailer.id}, 'ACTIVE')
    returning id`;
  truckId = truck.id;
  await sql`insert into truck_driver_assignments (truck_id, driver_id) values (${truckId}, ${driverId})`;

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-1483', 'ACTIVE') returning id`;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1483') returning id`;
  const [containerType] = await sql`insert into container_types (code, name) values ('20DC', '20DC') returning id`;
  const [lot] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, route_id)
    values (${customer.id}, 'FCL', 'S1483-A', 'READY_FOR_DISPATCH', ${route.id})
    returning id`;
  shipmentId = lot.id;

  // three per-container fulfillments — one slot per midnight side
  const slots: Array<[string, 'afterMidnightEarly' | 'afterMidnightLate' | 'beforeMidnight']> = [
    ['QATU1483-1', 'afterMidnightEarly'],
    ['QATU1483-2', 'afterMidnightLate'],
    ['QATU1483-3', 'beforeMidnight'],
  ];
  for (const [number, slot] of slots) {
    const [container] = await sql`
      insert into shipment_containers (shipment_id, container_type_id, container_number, route_id, cargo_weight_kg)
      values (${shipmentId}, ${containerType.id}, ${number}, ${route.id}, 5000)
      returning id`;
    const [ff] = await sql`
      insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version, shipment_container_id)
      values (${shipmentId}, 'FCL_CONTAINER', 'FCL', 'SINGLE', 1, ${container.id})
      returning id`;
    if (slot === 'afterMidnightEarly') afterMidnightEarlyFf = ff.id;
    else if (slot === 'afterMidnightLate') afterMidnightLateFf = ff.id;
    else beforeMidnightFf = ff.id;
  }

  // Dynamic import is REQUIRED (not a violation of ts-no-dynamic-import):
  // ../db binds DATABASE_URL at module init, and this file only sets it at its
  // own module top — a hoisted static import would bind the wrong database
  // before that line runs (the sil1403 harness uses the same load boundary).
  const { coreRoutes } = await import('../routes/shipments/core.routes');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = {
      // acting dispatcher (stub) — the driver's linked login above is separate
      userId: 2,
      username: 'qa.dispatcher.vnday',
      email: 'qa.dispatcher.vnday@test.vn',
      fullName: 'QA VN day dispatcher',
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

/** Issue one dispatch order and return the created trip's departure_date. */
async function issueAndReadDay(
  fulfillmentId: number,
  idempotencyKey: string,
  plannedStartAt: string,
  plannedEndAt: string,
  extra: Record<string, unknown> = {},
): Promise<{ day: string | null; error?: string }> {
  const response = await fetch(`${baseUrl}/api/shipments/${shipmentId}/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({
      fulfillmentId,
      expectedVersion: 1,
      plannedStartAt,
      plannedEndAt,
      endTimeConfirmed: true,
      carrierType: 'OWN',
      truckId,
      driverId,
      ...extra,
    }),
  });
  const body = await response.json() as { error?: string; trip?: { id: number } };
  if (response.status !== 201 || !body.trip) {
    return { day: null, error: body.error ?? String(response.status) };
  }
  const [trip] = await sql`select departure_date from trips where id = ${body.trip.id}`;
  const raw = trip?.departure_date as Date | string | null | undefined;
  const day = raw == null ? null
    : raw instanceof Date ? raw.toISOString().slice(0, 10)
      : String(raw).slice(0, 10);
  return { day };
}

describe('DSP-01 — a slot after VN midnight belongs to its own VN day', () => {
  test('slot 1/12 03:36 VN stamps departure_date 2026-12-01 (not 2026-11-30)', async () => {
    const { day, error } = await issueAndReadDay(
      afterMidnightEarlyFf,
      'sil1483-early',
      '2026-12-01T03:36:00+07:00',
      '2026-12-01T07:36:00+07:00',
    );
    assert.equal(error, undefined, `issue failed: ${error}`);
    assert.equal(day, '2026-12-01',
      `an early-morning VN slot must stay on its own calendar day (got ${day}); the UTC slice would render it 30/11`);
  });

  test('slot 25/12 00:11 VN stamps departure_date 2026-12-25 (not 2026-12-24)', async () => {
    const { day, error } = await issueAndReadDay(
      afterMidnightLateFf,
      'sil1483-late',
      '2026-12-25T00:11:00+07:00',
      '2026-12-25T04:11:00+07:00',
    );
    assert.equal(error, undefined, `issue failed: ${error}`);
    assert.equal(day, '2026-12-25',
      `a just-past-midnight VN slot must stay on its own calendar day (got ${day}); the UTC slice would render it 24/12`);
  });

  test('control: slot 30/11 23:59 VN stamps departure_date 2026-11-30', async () => {
    const { day, error } = await issueAndReadDay(
      beforeMidnightFf,
      'sil1483-control',
      '2026-11-30T23:59:00+07:00',
      '2026-12-01T03:00:00+07:00',
      // same-lot sibling on one rig: the warn-once overlap fires when a window
      // touches another container's, so confirm it like the batch loop does.
      { rigOverlapCompletedConfirmed: true },
    );
    assert.equal(error, undefined, `issue failed: ${error}`);
    assert.equal(day, '2026-11-30',
      `the before-midnight side of the same boundary keeps its own day (got ${day})`);
  });
});

describe('SIL-1483 — đọc báo cáo & backfill: chuyến cũ tự về đúng ngày nghiệp vụ VN', () => {
  // QA 13730/13736: trips stamped BEFORE the write-side fix carry the UTC date
  // of planned_start_at (lot QA-DEC-LCL-FLEET-DELTA: slot 1/12 03:36 VN sat
  // under 30/11 in /fleet, và ở lại đó vì departure_date đã lưu sai). Law:
  // ngày của hoạt động = ngày NGHIỆP VỤ VN của run hour (KB Ch.4 §4.1.2) —
  // báo cáo tự tính lại khi đọc, và migration backfill sửa ngày đã lưu cho
  // mọi surface dùng departure_date (lịch điều xe cũ).
  let staleTripId = 0;
  const token = `QA-STALE-1483-${Date.now().toString(36)}`;

  before(async () => {
    const [cust] = await sql`insert into customers (name, status) values (${'Khách ' + token}, 'ACTIVE') returning id`;
    const [rt] = await sql`insert into routes (name) values (${'Tuyến ' + token}) returning id`;
    const [trip] = await sql`
      insert into trips (trip_code, customer_id, route_id, shipment_id, driver_id, truck_id, status, departure_date, planned_start_at, customer_reference)
      values (${'TRP-' + token}, ${cust.id}, ${rt.id}, ${shipmentId}, ${driverId}, ${truckId}, 'CREATED', '2026-11-30', '2026-11-30 20:36:00', ${token})
      returning id`;
    staleTripId = trip.id;
  });

  test('báo cáo ngày 01/12 chứa chuyến cũ 03:36 VN; bảng 30/11 thì không', async () => {
    // Dynamic because the module binds DATABASE_URL at module init — the
    // throwaway TMP_URL above must win, so the service may only load after it.
    const { getDailyFleetProductivity } = await import('../services/internal-fleet-productivity.service');
    const vnDay = await getDailyFleetProductivity('2026-12-01');
    const utcDay = await getDailyFleetProductivity('2026-11-30');
    assert.ok(JSON.stringify(vnDay).includes(token),
      'slot 03:36 VN ngày 01/12 phải vào bảng 01/12');
    assert.ok(!JSON.stringify(utcDay).includes(token),
      'slot 03:36 VN ngày 01/12 KHÔNG được vào bảng 30/11 (mẫu stamp UTC cũ)');
  });

  test('backfill migration dán lại ngày VN cho dòng cũ, chạy lại là no-op', async () => {
    const migration = readFileSync(resolve(process.cwd(), 'drizzle/20261202010000_sil1483_backfill_vn_slot_day.sql'), 'utf8');
    await sql.unsafe(migration);
    const [row] = await sql`select departure_date::text as day from trips where id = ${staleTripId}`;
    assert.equal(row.day, '2026-12-01', 'departure_date phải là ngày VN của run hour');
    await sql.unsafe(migration);
    const [again] = await sql`select departure_date::text as day from trips where id = ${staleTripId}`;
    assert.equal(again.day, '2026-12-01', 'chạy lại migration không đổi gì (idempotent)');
  });
});
