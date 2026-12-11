// Lô CHƯA phân xe (không có fulfillment) trên Kế hoạch Chi tiết Xe phải vẫn
// hiện NHÀ MÁY: customerRoute.factoryName trước đây đọc đúng một nguồn là
// fulfillment siteSnapshot.deliverySite — nhánh fulfillment-less chọn
// siteSnapshot = null nên dòng chưa decompose luôn render '—' dù container
// đã có factoryNameSnapshot / operationalSiteId (phản ánh QLVT 11/12, lô
// HANGN2383400/339IVN0159426/HANGN1104800 trên staging build f5471ac6).
//   * chưa có fulfillment + container có factoryNameSnapshot → trả snapshot;
//   * chưa có fulfillment + snapshot thiếu → tên nhà máy live theo
//     operationalSiteId (short name ưu tiên, cùng luật operationalName);
//   * ĐÃ có fulfillment → giữ nguyên nguồn snapshot của fulfillment (không
//     đọc nhãn của container).
// Harness: throwaway schema-only DB behind the REAL dispatch-planning router
// with a stub auth layer (dispatch-plan-reassign-issued-trip pattern).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `plan_factory_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let server: Server;
let baseUrl: string;

interface PlanRowItem {
  fulfillmentId: number | null;
  shipmentContainerId: number | null;
  docs: { billNumber: string | null };
  container: { containerNumber: string | null };
  customerRoute: { customerName: string; factoryName: string | null };
}

function findRow(items: PlanRowItem[], containerNumber: string): PlanRowItem {
  const row = items.find((item) => item.container.containerNumber === containerNumber);
  assert.ok(row, `row for container ${containerNumber} must exist`);
  return row;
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

  const [customer] = await sql`insert into customers (name, status) values ('Khách nhà máy 1538', 'ACTIVE') returning id`;
  const [siteSnapshot] = await sql`
    insert into operational_sites (customer_id, code, name, short_name, site_type, address)
    values (${customer.id}, 'NM1538A', 'Nhà Máy Snapshot Tên Dài', 'NM1538-K1', 'FACTORY', 'Địa chỉ nhà máy snapshot')
    returning id`;
  const [siteLive] = await sql`
    insert into operational_sites (customer_id, code, name, short_name, site_type, address)
    values (${customer.id}, 'NM1538B', 'Nhà Máy Live Lookup Tên Dài', 'NM1538-K2', 'FACTORY', 'Địa chỉ nhà máy live')
    returning id`;

  const fclLot = async (code: string, status: string, blNumber: string) => {
    const [lot] = await sql`
      insert into shipments (customer_id, cargo_mode, shipment_code, status, bl_number, trade_direction)
      values (${customer.id}, 'FCL', ${code}, ${status}, ${blNumber}, 'IMPORT')
      returning id`;
    return lot.id;
  };

  // Lô A — chưa phân xe, container CÓ factoryNameSnapshot (snapshot thắng).
  const lotA = await fclLot('S1538-A', 'READY_FOR_DISPATCH', 'HANGN1538001');
  const [contA] = await sql`
    insert into shipment_containers (shipment_id, container_number, operational_site_id, factory_name_snapshot)
    values (${lotA}, 'CONT1538-A1', ${siteSnapshot.id}, 'NM1538-K1')
    returning id`;

  // Lô B — chưa phân xe, snapshot THIẾU: tên nhà máy live theo
  // operationalSiteId (short name ưu tiên).
  const lotB = await fclLot('S1538-B', 'READY_FOR_DISPATCH', 'HANGN1538002');
  const [contB] = await sql`
    insert into shipment_containers (shipment_id, container_number, operational_site_id, factory_name_snapshot)
    values (${lotB}, 'CONT1538-B1', ${siteLive.id}, null)
    returning id`;

  // Lô C — ĐÃ có fulfillment (FCL_CONTAINER): nguồn nhà máy là
  // siteSnapshot.deliverySite của fulfillment, KHÔNG phải nhãn container.
  const lotC = await fclLot('S1538-C', 'DISPATCHED', 'HANGN1538003');
  const [contC] = await sql`
    insert into shipment_containers (shipment_id, container_number, operational_site_id, factory_name_snapshot)
    values (${lotC}, 'CONT1538-C1', ${siteSnapshot.id}, 'NM1538-C-CONT')
    returning id`;
  await sql`
    insert into shipment_fulfillments
      (shipment_id, fulfillment_type, cargo_mode, shipment_container_id, dispatch_classification, source_shipment_version, site_snapshot)
    values
      (${lotC}, 'FCL_CONTAINER', 'FCL', ${contC.id}, 'SINGLE', 1,
       ${sql.json({ deliverySite: { shortName: 'FUL-SNAP-1538', name: 'Nhà máy fulfillment', address: 'Địa chỉ fulfillment' } })})`;

  // Dynamic import is REQUIRED here: the router transitively imports db,
  // whose drizzle client binds DATABASE_URL at module init.
  const { dispatchPlanningRoutes } = await import('../routes/shipments/dispatch-planning.routes');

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
  app.use('/api/shipments', dispatchPlanningRoutes);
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

describe('dòng chưa phân xe trên plan-rows vẫn hiện nhà máy', () => {
  test('chưa có fulfillment + container có factoryNameSnapshot → factoryName trả snapshot', async () => {
    const res = await fetch(`${baseUrl}/api/shipments/dispatch-detail-plan-rows`);
    assert.equal(res.status, 200);
    const body = await res.json() as { items: PlanRowItem[] };
    const row = findRow(body.items, 'CONT1538-A1');
    assert.equal(row.fulfillmentId, null, 'the row must come from the fulfillment-less branch');
    assert.equal(row.docs.billNumber, 'HANGN1538001');
    assert.equal(row.customerRoute.factoryName, 'NM1538-K1');
  });

  test('chưa có fulfillment + snapshot thiếu → factoryName live theo operationalSiteId', async () => {
    const res = await fetch(`${baseUrl}/api/shipments/dispatch-detail-plan-rows`);
    assert.equal(res.status, 200);
    const body = await res.json() as { items: PlanRowItem[] };
    const row = findRow(body.items, 'CONT1538-B1');
    assert.equal(row.fulfillmentId, null);
    assert.equal(row.customerRoute.factoryName, 'NM1538-K2');
  });

  test('đã có fulfillment → giữ nguồn siteSnapshot của fulfillment, không đọc container', async () => {
    const res = await fetch(`${baseUrl}/api/shipments/dispatch-detail-plan-rows`);
    assert.equal(res.status, 200);
    const body = await res.json() as { items: PlanRowItem[] };
    const row = findRow(body.items, 'CONT1538-C1');
    assert.notEqual(row.fulfillmentId, null);
    assert.equal(row.customerRoute.factoryName, 'FUL-SNAP-1538');
  });
});
