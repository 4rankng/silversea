// SIL-2142 (SIL-1532 owner re-test) — điều vận phải sửa được cước chuyến ĐÃ
// hoàn thành qua PUT /api/trips/:id/actuals và POST /api/trips/bulk-figures:
//   * the FE sends the DELTA (schema-required legs/fuelMode/version + the
//     changed freight key only) — an untouched cost figure never rides the
//     wire, so the dispatcher scope guard cannot trip on null↔0 echo drift;
//   * absent figure keys resolve keep-current in updateTripFigures (the
//     stored tolls/salary/fuel data survive a revenue-only correction);
//   * a dispatcher who truly changes a cost-side figure still gets the 403
//     with the correct-law message (SIL-1532 scope);
//   * the bulk quick edit answers updated:1 instead of failed:1 on the same
//     delta shape.
// Harness: throwaway schema-only DB behind the REAL trips router with a
// stub auth layer (dispatch-plan-reassign-issued-trip pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `trip_figures_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let server: Server;
let baseUrl: string;
let customerId: number;
let routeId: number;
// trip A — PUT /api/trips/:id/actuals
let tripAId: number;
// trip B — POST /api/trips/bulk-figures
let tripBId: number;

let idemSeq = 0;
function putActuals(tripId: number, body: Record<string, unknown>) {
  idemSeq += 1;
  return fetch(`${baseUrl}/api/trips/${tripId}/actuals`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': `sil2142-${idemSeq}` },
    body: JSON.stringify(body),
  });
}

function bulkFigures(updates: Array<Record<string, unknown>>) {
  idemSeq += 1;
  return fetch(`${baseUrl}/api/trips/bulk-figures`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': `sil2142-bulk-${idemSeq}` },
    body: JSON.stringify({ updates }),
  });
}

const deltaLegs = [{ sequence: 1, origin: 'Cảng SIL-2142', destination: 'Kho SIL-2142', km: 60, loadingType: 'HANG' }];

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

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-2142', 'ACTIVE') returning id`;
  customerId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-2142') returning id`;
  routeId = route.id;

  const trip = async (code: string, tollsDiscount: string, tollsStations: number, salary: string, revenue: string) => {
    const [lot] = await sql`
      insert into shipments (customer_id, cargo_mode, shipment_code, status)
      values (${customerId}, 'LCL', ${code}, 'COMPLETED')
      returning id`;
    const [tripRow] = await sql`
      insert into trips (customer_id, route_id, departure_date, shipment_id, status, fuel_mode, tolls_discount, tolls_stations, has_return_cargo, notes, completed_at)
      values (${customerId}, ${route.id}, '2026-12-01', ${lot.id}, 'COMPLETED', 'AUTO', ${tollsDiscount}, ${tollsStations}, false, 'ghi chú gốc', '2026-12-01T10:00:00Z')
      returning id`;
    await sql`
      insert into trip_financial_state (trip_id, driver_salary, revenue, total_cost, gross_profit)
      values (${tripRow.id}, ${salary}, ${revenue}, ${salary}, (${revenue}::numeric - ${salary}::numeric))`;
    await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${tripRow.id}, 'OWN')`;
    await sql`insert into trip_legs (trip_id, sequence, origin, destination, km, loading_type, calculated_liters)
      values (${tripRow.id}, 1, 'Cảng SIL-2142', 'Kho SIL-2142', 60, 'HANG', '0')`;
    return { lotId: lot.id, tripId: tripRow.id };
  };

  const a = await trip('S2142-A', '150000', 3, '1200000', '3000000');
  tripAId = a.tripId;
  const b = await trip('S2142-B', '80000', 2, '900000', '3800000');
  tripBId = b.tripId;
  // Auto-priced revenue: the bulk correction must carry the revenue-override
  // reason (injected from the row's governance reason at the funnel).
  await sql`update trip_financial_state set pricing_source = 'TIER' where trip_id = ${tripBId}`;

  // Dynamic import is REQUIRED here: the router transitively imports db,
  // whose drizzle client binds DATABASE_URL at module init. Only the two
  // leaves under test mount — the full index pulls services that hold
  // process handles alive past the suite.
  const [{ default: crudRoutes }, { default: figuresRoutes }] = await Promise.all([
    import('../routes/trips/crud'),
    import('../routes/trips/figures'),
  ]);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = {
      userId: 7,
      username: 'dungnv',
      email: 'dungnv@test.vn',
      fullName: 'Điều Vận Dung',
      role: Role.DISPATCHER,
    };
    next();
  });
  const tripsRouter = express.Router();
  tripsRouter.use('/', crudRoutes);
  tripsRouter.use('/', figuresRoutes);
  app.use('/api/trips', tripsRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Lỗi máy chủ' });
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
  // The mounted route leaves own their postgres pool + redis client — end
  // both so the suite exits instead of idling on their sockets.
  const { client } = await import('../db');
  const { disconnectRedis } = await import('../lib/redis');
  await client.end({ timeout: 5 });
  await disconnectRedis();
});

describe('SIL-2142 — điều vận sửa cước chuyến đã hoàn thành', () => {
  test('actuals delta (revenue only): the correction saves and every untouched cost figure keeps its stored value', async () => {
    const res = await putActuals(tripAId, {
      legs: deltaLegs,
      version: 1,
      fuelMode: 'AUTO',
      revenue: 3800000,
    });
    assert.equal(res.status, 200);
    const [ops] = await sql`select version, tolls_discount, tolls_stations, has_return_cargo, notes, fuel_liters_override, fuel_supplement_liters, tolls_addition from trips where id = ${tripAId}`;
    assert.equal(ops.version, 2);
    assert.equal(ops.tolls_discount, '150000');
    assert.equal(ops.tolls_stations, 3);
    assert.equal(ops.has_return_cargo, false);
    assert.equal(ops.notes, 'ghi chú gốc');
    assert.equal(Number(ops.fuel_liters_override), 0);
    assert.equal(Number(ops.fuel_supplement_liters), 0);
    assert.equal(Number(ops.tolls_addition), 0);
    const [fin] = await sql`select revenue, driver_salary, total_cost, gross_profit from trip_financial_state where trip_id = ${tripAId}`;
    assert.equal(fin.revenue, '3800000');
    assert.equal(fin.driver_salary, '1200000');
    // The recalc is wired: the corrected revenue lands and gross profit
    // reconciles against the recomputed cost basis (stored tolls included).
    assert.equal(Number(fin.gross_profit), 3800000 - Number(fin.total_cost));
  });

  test('actuals changing a cost-side figure: the dispatcher gets the 403 correct-law refusal and nothing is written', async () => {
    const res = await putActuals(tripAId, {
      legs: deltaLegs,
      version: 2,
      fuelMode: 'AUTO',
      revenue: 4000000,
      driverSalary: 999999,
    });
    assert.equal(res.status, 403);
    const body = await res.json() as { error: string };
    assert.match(body.error, /Điều vận chỉ được sửa cước đầu vào – đầu ra/);
    assert.match(body.error, /kế toán hoặc quản lý chỉnh/);
    const [fin] = await sql`select revenue, driver_salary, gross_profit from trip_financial_state where trip_id = ${tripAId}`;
    assert.equal(fin.revenue, '3800000', 'the refusal saves nothing');
    assert.equal(fin.driver_salary, '1200000');
    const [ops] = await sql`select version from trips where id = ${tripAId}`;
    assert.equal(ops.version, 2);
  });

  test('bulk-figures delta on a completed trip: updated:1, revenue applied, stored cost figures preserved', async () => {
    const res = await bulkFigures([{
      tripId: tripBId,
      mode: 'actuals',
      governanceReason: 'Sửa cước sau hoàn thành theo chủ hàng',
      figures: { legs: deltaLegs, version: 1, fuelMode: 'AUTO', revenue: 4500000 },
    }]);
    assert.equal(res.status, 200);
    const body = await res.json() as { updated: number; failed: number; results: Array<{ tripId: number; ok: boolean; error?: string }> };
    assert.equal(body.updated, 1);
    assert.equal(body.failed, 0);
    assert.equal(body.results[0].ok, true);
    const [ops] = await sql`select tolls_discount, tolls_stations, version from trips where id = ${tripBId}`;
    assert.equal(ops.tolls_discount, '80000');
    assert.equal(ops.tolls_stations, 2);
    const [fin] = await sql`select revenue, driver_salary, revenue_override_reason from trip_financial_state where trip_id = ${tripBId}`;
    assert.equal(fin.revenue, '4500000');
    assert.equal(fin.driver_salary, '900000');
    assert.equal(fin.revenue_override_reason, 'Sửa cước sau hoàn thành theo chủ hàng');
  });

  test('bulk-figures with a cost-side change on a completed trip: the row fails with the correct-law message', async () => {
    const [current] = await sql`select version from trips where id = ${tripBId}`;
    const res = await bulkFigures([{
      tripId: tripBId,
      mode: 'actuals',
      governanceReason: 'đổi lương',
      figures: { legs: deltaLegs, version: current.version, fuelMode: 'AUTO', driverSalary: 123456 },
    }]);
    assert.equal(res.status, 200);
    const body = await res.json() as { updated: number; failed: number; results: Array<{ tripId: number; ok: boolean; error?: string }> };
    assert.equal(body.updated, 0);
    assert.equal(body.failed, 1);
    assert.match(body.results[0].error ?? '', /Điều vận chỉ được sửa cước đầu vào – đầu ra/);
    const [fin] = await sql`select driver_salary from trip_financial_state where trip_id = ${tripBId}`;
    assert.equal(fin.driver_salary, '900000');
  });
});
