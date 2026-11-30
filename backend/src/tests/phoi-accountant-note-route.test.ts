// CR12-03 (SIL-1464) — the accountant's own note route:
// PUT /api/expense-accounting/phoi-phieu/:tripId/accountant-note.
// Persists through update-or-insert on trip_financial_state, stays null-safe
// for trips without a financial-state row, NEVER touches the dispatch notes
// (shipments.customer_notes / operational_notes), replays idempotently, and
// gates on PHOI_PHIEU_ROLES (ADMIN/MANAGER/ACCOUNTANT). Runs against a
// throwaway DB (schema-only dump of the dev schema) through the REAL route
// stack with a stub auth layer, mirroring
// dispatcher-operational-notes-authz.test.ts.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';
import type { AuthUser } from '../middleware/auth';

const TMP_DB = `phoi_note_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every import of db-touching modules (db/config read this at
// module init); the app modules import dynamically inside before().
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let app: express.Express;
let server: Server;
let baseUrl: string;
let accountant: number;
let driver: number;
let customerId: number;
let routeId: number;
let tripWithState: number;   // trip that already carries a financial-state row
let tripBare: number;        // trip with NO trip_financial_state row
let shipmentBare: number;
let tripGate: number;        // fresh trip for the role-gate refusal
let tripGuard: number;       // fresh trip for the 400-validation refusals
let tripRead: number;        // fresh trip for the null-safe rows read
let shipmentRead: number;
/** Role the stub auth layer hands to the stack for the next request. */
let actingRole: Role = Role.ACCOUNTANT;

function headers(idempotencyKey: string): Record<string, string> {
  return { 'content-type': 'application/json', 'Idempotency-Key': idempotencyKey };
}

async function putNote(tripId: number, body: Record<string, unknown>, key: string): Promise<Response> {
  return fetch(`${baseUrl}/api/expense-accounting/phoi-phieu/${tripId}/accountant-note`, {
    method: 'PUT', headers: headers(key), body: JSON.stringify(body),
  });
}

async function noteOf(tripId: number): Promise<string | null> {
  const [r] = await sql<Array<{ phoi_accountant_note: string | null }>>`select phoi_accountant_note from trip_financial_state where trip_id = ${tripId}`;
  return r?.phoi_accountant_note ?? null;
}

async function stateRowCount(tripId: number): Promise<number> {
  const [r] = await sql<Array<{ n: number }>>`select count(*)::int as n from trip_financial_state where trip_id = ${tripId}`;
  return r.n;
}

async function dispatchNotes(shipmentId: number): Promise<{ customerNotes: string | null; operationalNotes: string | null }> {
  const [r] = await sql<Array<{ customer_notes: string | null; operational_notes: string | null }>>`select customer_notes, operational_notes from shipments where id = ${shipmentId}`;
  return { customerNotes: r.customer_notes, operationalNotes: r.operational_notes };
}

async function seedTrip(shipmentCode: string, withFinancialState: boolean): Promise<{ tripId: number; shipmentId: number }> {
  const [shipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, created_by, customer_notes, operational_notes)
    values (${customerId}, 'FCL', ${shipmentCode}, 'PENDING_DATE', ${accountant}, 'Ghi chú CUS gốc', 'Ghi chú điều vận gốc')
    returning id`;
  const [trip] = await sql`
    insert into trips (trip_code, customer_id, route_id, departure_date, status, shipment_id, created_by)
    values (${'TRP-' + shipmentCode}, ${customerId}, ${routeId}, '2026-11-28', 'IN_TRANSIT', ${shipment.id}, ${accountant})
    returning id`;
  if (withFinancialState) {
    await sql`insert into trip_financial_state (trip_id) values (${trip.id})`;
  }
  return { tripId: trip.id, shipmentId: shipment.id };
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

  const [accountantRow] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('note-accountant', 'na@test.vn', 'Kế toán ghi chú', 'x', 'ACCOUNTANT') returning id`;
  accountant = accountantRow.id;
  const [driverRow] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('note-driver', 'nd@test.vn', 'Tài xế đọc', 'x', 'DRIVER') returning id`;
  driver = driverRow.id;
  const [customer] = await sql`insert into customers (name) values ('Khách accountant-note') returning id`;
  customerId = customer.id;
  const [route] = await sql`insert into routes (name, short_name) values ('Tuyến note', 'TN') returning id`;
  routeId = route.id;

  const seededState = await seedTrip('NOTE-ST-1', true);
  tripWithState = seededState.tripId;
  const seededBare = await seedTrip('NOTE-BR-2', false);
  tripBare = seededBare.tripId;
  shipmentBare = seededBare.shipmentId;
  tripGate = (await seedTrip('NOTE-GT-3', false)).tripId;
  tripGuard = (await seedTrip('NOTE-GD-4', false)).tripId;
  const seededRead = await seedTrip('NOTE-RD-5', false);
  tripRead = seededRead.tripId;
  shipmentRead = seededRead.shipmentId;

  const { auditLogMiddleware } = await import('../middleware/audit');
  const expenseAccountingRoutes = (await import('../routes/expense-accounting')).default;

  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const isAccountant = actingRole === Role.ACCOUNTANT;
    (req as express.Request & { user?: AuthUser }).user = {
      userId: isAccountant ? accountant : driver,
      username: isAccountant ? 'note-accountant' : 'note-driver',
      email: null,
      fullName: isAccountant ? 'Kế toán ghi chú' : 'Tài xế đọc',
      role: actingRole,
    };
    next();
  });
  app.use(auditLogMiddleware);
  app.use('/api/expense-accounting', expenseAccountingRoutes);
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

describe('CR12-03 — accountant-note route (update-or-insert, dispatch notes read-only)', () => {
  test('ACCOUNTANT saves a note on a trip WITHOUT a financial-state row (insert path)', async () => {
    const res = await putNote(tripBare, { note: 'Chờ bổ sung hóa đơn nâng hạ' }, 'cr012-note-insert-1');
    assert.equal(res.status, 200);
    const result = await res.json() as { tripId: number; accountantNote: string | null; updatedAt: string };
    assert.equal(result.tripId, tripBare);
    assert.equal(result.accountantNote, 'Chờ bổ sung hóa đơn nâng hạ');
    assert.ok(result.updatedAt, 'the response carries updatedAt');
    assert.equal(await noteOf(tripBare), 'Chờ bổ sung hóa đơn nâng hạ');
    assert.equal(await stateRowCount(tripBare), 1);
  });

  test('the same trip updates in place — never a second financial-state row', async () => {
    const res = await putNote(tripBare, { note: 'Đã đối chiếu nâng hạ' }, 'cr012-note-update-2');
    assert.equal(res.status, 200);
    const result = await res.json() as { accountantNote: string | null };
    assert.equal(result.accountantNote, 'Đã đối chiếu nâng hạ');
    assert.equal(await noteOf(tripBare), 'Đã đối chiếu nâng hạ');
    assert.equal(await stateRowCount(tripBare), 1);
  });

  test('a trip that already has a financial-state row keeps the rest of its state row', async () => {
    const res = await putNote(tripWithState, { note: 'Ghi chú kế toán riêng' }, 'cr012-note-existing-3');
    assert.equal(res.status, 200);
    assert.equal(await noteOf(tripWithState), 'Ghi chú kế toán riêng');
    // The insert path never ran: still exactly one row, untouched columns.
    const [row] = await sql<Array<{ phoi_take_status: string | null }>>`select phoi_take_status from trip_financial_state where trip_id = ${tripWithState}`;
    assert.equal(row.phoi_take_status, null);
    assert.equal(await stateRowCount(tripWithState), 1);
  });

  test('null clears the note (and stays null-safe on a bare trip)', async () => {
    const res = await putNote(tripBare, { note: null }, 'cr012-note-clear-4');
    assert.equal(res.status, 200);
    const result = await res.json() as { accountantNote: string | null };
    assert.equal(result.accountantNote, null);
    assert.equal(await noteOf(tripBare), null);
  });

  test('the dispatch notes (CUS + điều vận) are NEVER touched by a note save', async () => {
    const beforeNotes = await dispatchNotes(shipmentBare);
    assert.equal(beforeNotes.customerNotes, 'Ghi chú CUS gốc');
    assert.equal(beforeNotes.operationalNotes, 'Ghi chú điều vận gốc');
    const res = await putNote(tripBare, { note: 'Ghi chú kế toán không đụng điều vận' }, 'cr012-note-ro-5');
    assert.equal(res.status, 200);
    const afterNotes = await dispatchNotes(shipmentBare);
    assert.deepEqual(afterNotes, beforeNotes);
  });

  test('idempotent replay: the same key + payload returns the stored result without re-executing', async () => {
    const first = await putNote(tripWithState, { note: 'Bản lưu đầu' }, 'cr012-note-replay-6');
    assert.equal(first.status, 200);
    const firstBody = await first.json() as { accountantNote: string | null };
    assert.equal(firstBody.accountantNote, 'Bản lưu đầu');
    // Same key + SAME payload: the stored result replays, no second write.
    const replay = await putNote(tripWithState, { note: 'Bản lưu đầu' }, 'cr012-note-replay-6');
    assert.equal(replay.status, 200);
    const replayBody = await replay.json() as { accountantNote: string | null };
    assert.deepEqual(replayBody, firstBody);
    assert.equal(await noteOf(tripWithState), 'Bản lưu đầu');
    // Same key + a DIFFERENT payload: refused — a replayed key may never
    // smuggle new content past the ledger.
    const conflict = await putNote(tripWithState, { note: 'Bản khác phải bị bỏ qua' }, 'cr012-note-replay-6');
    assert.equal(conflict.status, 409);
    assert.equal(await noteOf(tripWithState), 'Bản lưu đầu');
  });

  test('role gate: DRIVER is refused, the note is not written', async () => {
    actingRole = Role.DRIVER;
    try {
      const res = await putNote(tripGate, { note: 'Tài xế không được ghi' }, 'cr012-note-driver-7');
      assert.equal(res.status, 403);
      assert.equal(await noteOf(tripGate), null);
      assert.equal(await stateRowCount(tripGate), 0);
    } finally {
      actingRole = Role.ACCOUNTANT;
    }
  });

  test('a note over 500 characters and unknown body fields are refused (400)', async () => {
    const tooLong = await putNote(tripGuard, { note: 'x'.repeat(501) }, 'cr012-note-long-8');
    assert.equal(tooLong.status, 400);
    const unknown = await putNote(tripGuard, { note: 'ok', operationalNotes: 'hack attempt' }, 'cr012-note-strict-9');
    assert.equal(unknown.status, 400);
    const afterBoth = await noteOf(tripGuard);
    assert.equal(afterBoth, null);
  });

  test('a missing Idempotency-Key is refused', async () => {
    const res = await fetch(`${baseUrl}/api/expense-accounting/phoi-phieu/${tripGuard}/accountant-note`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ note: 'không chìa khóa' }),
    });
    assert.equal(res.status, 400);
  });

  test('the rows read is null-safe: no financial-state row reads accountantNote null', async () => {
    const res = await fetch(`${baseUrl}/api/expense-accounting/phoi-phieu/rows`, { headers: headers('cr012-rows-read-10') });
    assert.equal(res.status, 200);
    const payload = await res.json() as { items: Array<{ tripId: number; accountantNote: string | null; cusDispatchNotes: string[] }> };
    const bare = payload.items.find((item) => item.tripId === tripRead);
    assert.ok(bare, 'the bare trip is on the board');
    assert.equal(bare.accountantNote, null);
    // The composed/dispatch notes the accountant column must never share
    // data with still arrive on the same row.
    assert.deepEqual(bare.cusDispatchNotes, ['Ghi chú CUS gốc', 'Ghi chú điều vận gốc']);
    assert.equal(payload.items.find((item) => item.tripId === tripWithState)?.accountantNote, 'Bản lưu đầu');
  });
});
