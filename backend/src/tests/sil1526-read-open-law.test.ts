// SIL-1526 drill-down follow-through (defect D1, owner CT0 08/12 comment
// 14628): the list law is "mọi lô đều thấy trên cả 2 màn Chứng từ", so a row
// the lists show must OPEN — READ endpoints carry no per-lot CUS scope gate.
// 2c782adf ungated the cus-workspace header + loadShipmentRow but left the
// gate on three READ paths (GET /:id, GET /:id/containers,
// GET /:id/pod-files/:fileId), so an out-of-group CUS saw the row then hit
// 404 "Không tìm thấy lô hàng" opening the drawer. This gate exercises the
// REAL route stack (stub auth → core + documents routers, throwaway
// schema-only DB, cus-team-toggle-list-expansion pattern):
//   READ out-of-group → 200; WRITE out-of-group → 404 (guard stays).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { Role } from '@tingting/shared';
import type { AuthUser } from '../middleware/auth';

const TMP_DB = `sil1526_read_open_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every import of db-touching modules (see
// cus-team-toggle-list-expansion.test.ts) — app modules import dynamically
// in before(). Even a static import of a service constant would bind that
// module's drizzle pool to the PRE-override DATABASE_URL (static imports
// evaluate before any module code runs).
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let app: express.Express;
let server: Server;
let baseUrl: string;
let cusLotNotFoundMessage: string;

let viewerId: number;
let strangerId: number;
let customerId: number;
let strangerLot: number;

/** Which seeded user the stub auth layer hands to the stack for the next request. */
let actingUser: { id: number; username: string; fullName: string };

/** Wire shapes this gate asserts on (cast at the fetch boundary only). */
interface ShipmentDetailWire {
  shipment: { id: number };
}
interface ContainersWire {
  items: unknown[];
}
interface ApiErrorWire {
  error: string;
}

async function get(path: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${baseUrl}${path}`);
  const body: unknown = await response.json();
  return { status: response.status, body };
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

  const [viewer] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('read-open-viewer', 'readopen-viewer@test.vn', 'Cus Trong Nhóm', 'x', 'CUS') returning id`;
  viewerId = viewer.id;
  const [stranger] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('read-open-stranger', 'readopen-stranger@test.vn', 'Cus Ngoai Nhom', 'x', 'CUS') returning id`;
  strangerId = stranger.id;
  const [customer] = await sql`insert into customers (name) values ('Khách read-open') returning id`;
  customerId = customer.id;
  // Viewer's ACTIVE group WITHOUT the stranger: the lot below is exactly the
  // out-of-group row that r33 saw on the lists but 404ed in the drawer.
  const [group] = await sql`insert into cus_groups (name, status) values ('sil1526-read-open', 'ACTIVE') returning id`;
  await sql`insert into cus_group_members (group_id, user_id) values (${group.id}, ${viewerId})`;

  strangerLot = Number((await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, created_by)
    values (${customerId}, 'FCL', 'READ-OPEN-1', 'PENDING_DATE', ${strangerId})
    returning id`)[0].id);

  // ── Real route stack: stub auth → shipments core + documents routers ──
  // Dynamic imports on purpose — static import cannot work here: these
  // routers open their drizzle pool at module load, so they may only load
  // AFTER DATABASE_URL points at the throwaway database above (house
  // pattern, see cus-team-toggle-list-expansion.test.ts).
  ({ CUS_LOT_NOT_FOUND_MESSAGE: cusLotNotFoundMessage } =
    await import('../services/cus-visibility.service'));
  const { coreRoutes } = await import('../routes/shipments/core.routes');
  const { documentsRoutes } = await import('../routes/shipments/documents.routes');
  const { ApiError } = await import('../errors');
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: AuthUser }).user = {
      userId: actingUser.id,
      username: actingUser.username,
      email: `${actingUser.username}@test.vn`,
      fullName: actingUser.fullName,
      role: Role.CUS,
    };
    next();
  });
  app.use('/api/shipments', coreRoutes);
  app.use('/api/shipments', documentsRoutes);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Lỗi máy chủ' });
  });

  server = app.listen(0);
  const { promise: listening, resolve: onListening } = Promise.withResolvers<void>();
  server.once('listening', onListening);
  await listening;
  const address = server.address();
  if (address == null || typeof address === 'string') throw new Error('no address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await sql?.end();
  server?.close();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  // WITH (FORCE): the imported routers' drizzle pool still holds sockets —
  // same teardown as cus-team-toggle-list-expansion.test.ts.
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

function asViewer(): void {
  actingUser = { id: viewerId, username: 'read-open-viewer', fullName: 'Cus Trong Nhóm' };
}

describe('SIL-1526 read-open law — out-of-group CUS drill-down (defect D1)', () => {
  test('GET /:id của lô ngoài nhóm → 200 (dòng đã thấy thì mở được drawer/edit)', async () => {
    asViewer();
    const { status, body } = await get(`/api/shipments/${strangerLot}`);
    assert.equal(status, 200, `drawer body GET /:id must open: ${JSON.stringify(body)}`);
    assert.equal((body as ShipmentDetailWire).shipment.id, strangerLot);
  });

  test('GET /:id/containers của lô ngoài nhóm → 200', async () => {
    asViewer();
    const { status, body } = await get(`/api/shipments/${strangerLot}/containers`);
    assert.equal(status, 200, `containers GET must open: ${JSON.stringify(body)}`);
    assert.deepEqual((body as ContainersWire).items, []);
  });

  test('WRITE ngoài nhóm vẫn 404 đúng thông điệp (luật ghi giữ nguyên)', async () => {
    asViewer();
    const response = await fetch(`${baseUrl}/api/shipments/${strangerLot}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const body = await response.json() as ApiErrorWire;
    assert.equal(response.status, 404, `write must stay 404: got ${response.status} ${JSON.stringify(body)}`);
    assert.equal(body.error, cusLotNotFoundMessage);
  });
});
