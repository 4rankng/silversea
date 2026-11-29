// SIL-1280 (id 1576) — endpoint-level regression gate for the Ghép bộ Debit
// board's NHÀ MÁY / TUYẾN ĐƯỜNG populate. QA repro (29/11, build 7f3c8512,
// lot QA38-RACE-03): both pinned columns blank on 47/47 rows although the lot
// profile shows the factory and route — the board SQL read ONLY the shipment
// row (snapshot → site → free text; route catalog → container raw text) while
// the lot's identity lives on the CONTAINER (frozen snapshot SIL-1091, site
// id, route id). The chain now appends the container-level tiers after the
// shipment tiers, so a lot whose identity is container-scoped populates the
// wire the same way its profile does, and a lot with shipment-level identity
// keeps its own precedence (display law unchanged).
// Harness: throwaway schema-only DB behind the REAL accounting-debit router
// with a stub auth layer (debit-merge-route-regression pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `debit_merge_facroute_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every dynamic import of db-touching modules: db/config reads
// this at module init, and a static import would bind drizzle to the DEV
// database before the test can point it at the throwaway one.
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let app: express.Express;
let server: Server;
let baseUrl: string;
let lotContainerLevelCode: string;
let lotShipmentLevelCode: string;

before(async () => {
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`CREATE DATABASE ${TMP_DB}`);
  await admin.end();
  const dump = execFileSync(
    'docker',
    ['exec', 'ss-prod-db', 'pg_dump', '-U', 'postgres', '-d', 'silversea', '--schema-only'],
    { encoding: 'utf8', timeout: 120000 },
  );
  // pg_dump ≥17 emits psql meta-commands (\restrict …) postgres.js cannot run.
  const dumpSql = dump.split('\n').filter((line) => !line.startsWith('\\')).join('\n');
  const restore = postgres(TMP_URL);
  await restore.unsafe(dumpSql);
  await restore.end();
  sql = postgres(TMP_URL);

  // ── Seed the QA38-RACE-03 shape. Master data: the factory site ASKEY-XƯỞNG
  // 1 (short name = the frozen label's source) and the route KCN Quế Võ. ──
  const [customer] = await sql`insert into customers (name) values ('Khách SIL-1280') returning id`;
  const [route] = await sql`
    insert into routes (name, short_name)
    values ('KCN Quế Võ, Bắc Ninh', 'KCN Quế Võ')
    returning id`;
  const [site] = await sql`
    insert into operational_sites (customer_id, code, name, short_name, site_type, route_id, address)
    values (${customer.id}, 'ASKEY-X1', 'ASKEY Xưởng 1', 'ASKEY-XƯỞNG 1', 'FACTORY', ${route.id}, 'KCN Quế Võ, Bắc Ninh')
    returning id`;

  // Lot CONTAINER-LEVEL: every shipment-level factory/route field blank — the
  // exact shape whose cells rendered empty on the board while the profile
  // showed ASKEY-XƯỞNG 1 / KCN Quế Võ. Identity lives on the container:
  // frozen factory snapshot + site id (XOR pair per the intake convention)
  // and the FCL route id.
  const [containerLevel] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, created_by)
    values (${customer.id}, 'FCL', 'DMRT-CONTLVL-1', 'PENDING_DATE', null)
    returning id, shipment_code`;
  await sql`
    insert into shipment_containers (shipment_id, container_number, operational_site_id, factory_name_snapshot, route_id)
    values (${containerLevel.id}, 'TEST0000001', ${site.id}, 'ASKEY-XƯỞNG 1', ${route.id})`;
  lotContainerLevelCode = containerLevel.shipment_code;

  // Lot SHIPMENT-LEVEL: identity on the shipment row, and the container
  // carries DIFFERENT labels — the shipment tiers must keep winning (display
  // precedence unchanged by the container-tier append).
  const [routeLegacy] = await sql`
    insert into routes (name, short_name) values ('Tuyến gốc, Hải Phòng', 'Tuyến gốc') returning id`;
  const [shipmentLevel] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, created_by, factory_name_snapshot, route_id)
    values (${customer.id}, 'FCL', 'DMRT-SHIPLVL-2', 'PENDING_DATE', null, 'NHÀ MÁY GỐC', ${routeLegacy.id})
    returning id, shipment_code`;
  await sql`
    insert into shipment_containers (shipment_id, container_number, operational_site_id, factory_name_snapshot, route_id)
    values (${shipmentLevel.id}, 'TEST0000002', ${site.id}, 'ASKEY-XƯỞNG 1', ${route.id})`;
  lotShipmentLevelCode = shipmentLevel.shipment_code;

  // ── Real route stack: stub auth (Kế toán) → accounting-debit router ──
  // Dynamic import is REQUIRED here (shipment-children-fk pattern): the router
  // transitively imports db, whose drizzle client binds DATABASE_URL at module
  // init — a static import would bind the DEV database before before() points
  // the env at the throwaway one above.
  const { default: accountingDebitRoutes } = await import('../routes/accounting-debit');

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = {
      userId: 1,
      username: 'hoapt',
      email: 'hoapt@test.vn',
      fullName: 'Kế Toán',
      role: Role.ACCOUNTANT,
    };
    next();
  });
  app.use('/api/accounting', accountingDebitRoutes);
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
  if (sql) await sql.end();
  const cleanup = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await cleanup.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await cleanup.end();
});

interface DebitMergeNameItem {
  code: string;
  factoryName: string | null;
  routeName: string | null;
}

describe('GET /api/accounting/debit-merge — NHÀ MÁY / TUYẾN ĐƯỜNG populate (SIL-1280)', () => {
  test('REGRESSION: container-scoped identity populates the wire (QA38-RACE-03 shape)', async () => {
    const res = await fetch(baseUrl + '/api/accounting/debit-merge');
    assert.equal(res.status, 200, 'board must render the container-identity lots');
    const body = (await res.json()) as { total: number; items: DebitMergeNameItem[] };
    assert.equal(body.total, 2, 'both seeded lots must come back');

    const containerLevel = body.items.find((item) => item.code === lotContainerLevelCode);
    assert.ok(containerLevel, 'container-level lot must render');
    assert.equal(containerLevel.factoryName, 'ASKEY-XƯỞNG 1', 'NHÀ MÁY reads the container factory snapshot');
    assert.equal(containerLevel.routeName, 'KCN Quế Võ', 'TUYẾN ĐƯỜNG reads the container route catalog');
  });

  test('shipment-level identity keeps its precedence over the container tiers', async () => {
    const res = await fetch(baseUrl + '/api/accounting/debit-merge');
    assert.equal(res.status, 200);
    const body = (await res.json()) as { items: DebitMergeNameItem[] };
    const shipmentLevel = body.items.find((item) => item.code === lotShipmentLevelCode);
    assert.ok(shipmentLevel, 'shipment-level lot must render');
    assert.equal(shipmentLevel.factoryName, 'NHÀ MÁY GỐC', 'shipment snapshot tier still wins');
    assert.equal(shipmentLevel.routeName, 'Tuyến gốc', 'shipment route catalog tier still wins');
  });
});
