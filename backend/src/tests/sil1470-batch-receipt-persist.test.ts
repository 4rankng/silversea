// SIL-1470 — POST /api/expense-accounting/entries/batch (phoi-phieu '+ Chi
// phí' drawer, role hoapt Kế toán) gửi "isReceipt": true nhưng record đọc ra
// isReceipt:false và KHÔNG vào /accounting/receipt-tracking (repro row
// 'Phí vệ sinh' 21.111, id 449/450, 16:29 + 16:45 30/11).
//
// Nguyên nhân: nhóm tay của drawer ('Chi phí lô hàng' = DRIVER_SHIPMENT) đi
// vào nhánh chi phí lái xe của createAccountingExpense (driver_incidental
// costs) — CR12-04 cố tình không gắn cặp isReceipt/receiptNumber vào kho đó.
// Kho driver có luật khai báo riêng: cờ = evidence_kind 'RECEIPT' (SIL-769).
// Fix: dòng Kế toán tick 'Phiếu thu' ghi evidence_kind='RECEIPT' +
// receipt_number, hydrate đọc lại cặp này (kèm nhánh TRIP vốn cũng bỏ sót),
// tracking chiếu receipt_number từ cột thật. Luồng driver tự khai báo
// (evidence_kind) không đổi.
//
// Test: batch isReceipt:true → 201, đọc record isReceipt:true, GET
// receipt-tracking thấy row Chờ đổi HĐ (CHO_DOI).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import type { Sql } from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `sil1470_batch_receipt_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every dynamic import of db-touching modules (db/config binds
// DATABASE_URL at module init).
process.env.DATABASE_URL = TMP_URL;

const DAY = '2026-11-30';
const suffix = Date.now().toString(36);

let sql: Sql;
let app: express.Express;
let server: Server;
let baseUrl: string;
let tripId = 0;
let shipmentId = 0;
let typeCode = '';

interface WireEntry {
  sourceKind: string;
  sourceId: number;
  isReceipt: boolean;
  receiptNumber: string | null;
}

interface TrackingView {
  rows: Array<{
    sourceKind: string; sourceId: number; status: string;
    receiptNumber: string | null; feeLabel: string;
  }>;
  grand: { count: number; amount: number; choDoiCount: number; daDoiCount: number };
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

  const [accountant] = await sql`insert into users (username, email, full_name, password_hash, role, status)
    values (${'sil1470-ketoan-' + suffix}, 'sil1470-ketoan@test.vn', 'Kế Toán SIL1470', 'x', 'ACCOUNTANT', 'ACTIVE') returning id`;
  const [customer] = await sql`insert into customers (name, short_name) values (${'Khách SIL1470 ' + suffix}, 'S1470KH') returning id`;
  const [route] = await sql`insert into routes (name) values (${'SIL1470 tuyến ' + suffix}) returning id`;
  const [driver] = await sql`insert into drivers (name, status) values (${'Lái xe SIL1470 ' + suffix}, 'ACTIVE') returning id`;
  const [type] = await sql`insert into forwarder_expense_types (code, name, status) values (${'SIL1470_' + suffix}, 'Phí SIL1470', 'ACTIVE') returning code`;
  typeCode = type.code;
  const [shipment] = await sql`insert into shipments (customer_id, route_id, cargo_mode, shipment_code, status, expected_delivery_date, created_by)
    values (${customer.id}, ${route.id}, 'FCL', ${'SIL1470-BILL-' + suffix}, 'DISPATCHED', ${DAY}, ${accountant.id}) returning id`;
  shipmentId = shipment.id;
  const [trip] = await sql`insert into trips (trip_code, customer_id, route_id, shipment_id, driver_id, status, departure_date)
    values (${'SIL1470-T-' + suffix}, ${customer.id}, ${route.id}, ${shipmentId}, ${driver.id}, 'CREATED', ${DAY}) returning id`;
  tripId = trip.id;

  // HTTP harness (cr012 pattern): stub auth as the Kế toán of the repro,
  // mount the real routers. Dynamic import REQUIRED (shipment-children-fk
  // pattern): the routers transitively import db, whose drizzle client binds
  // DATABASE_URL at module init — a static import would bind the DEV database
  // before the env line.
  const stubAuth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { user?: unknown }).user = {
      userId: accountant.id,
      username: 'sil1470-stub',
      email: 'sil1470-stub@test.vn',
      fullName: 'SIL1470 Stub',
      role: Role.ACCOUNTANT,
    };
    next();
  };
  const { default: expenseAccountingRoutes } = await import('../routes/expense-accounting');
  const { default: accountingRoutes } = await import('../routes/accounting');
  const errorMiddleware = (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Lỗi máy chủ' });
  };
  app = express();
  app.use(express.json());
  app.use(stubAuth);
  app.use('/api/expense-accounting', expenseAccountingRoutes);
  app.use('/api/accounting', accountingRoutes);
  app.use(errorMiddleware);
  server = app.listen(0);
  const { promise: listening, resolve: onListening } = Promise.withResolvers<void>();
  server.once('listening', onListening);
  await listening;
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address != null && typeof address === 'object' ? address.port : 0}`;
});

after(async () => {
  server?.close();
  if (sql) await sql.end();
  // Dynamic import REQUIRED: same DATABASE_URL-at-module-init reason as above —
  // the pool must close after the harness ran, never bind at file load.
  const { client } = await import('../db');
  await client.end({ timeout: 5 });
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('SIL-1470 — batch entries của Kế toán giữ cờ Phiếu thu', () => {
  let driverRowId = 0;
  let tripRowId = 0;

  test('POST /entries/batch isReceipt=true → 201, record đọc isReceipt:true (DRIVER + TRIP)', async () => {
    const res = await fetch(`${baseUrl}/api/expense-accounting/entries/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `sil1470-batch-${suffix}` },
      body: JSON.stringify({
        items: [
          {
            // Repro wire của drawer '+ Chi phí' (nhóm 'Chi phí lô hàng' →
            // nhánh chi phí lái xe): Phí vệ sinh 21.111, tick 'Phiếu thu'.
            tripId,
            shipmentId,
            expenseTypeCode: 'CONTAINER_WASH',
            driverCostType: 'CONTAINER_WASH',
            costGroup: 'DRIVER_SHIPMENT',
            feeName: 'Phí vệ sinh',
            amount: 21111,
            customerChargeAmount: 21111,
            expenseDate: DAY,
            payerKind: 'COMPANY',
            isReceipt: true,
            receiptNumber: 'PT-1470-A',
          },
          {
            // Nhánh TRIP thường — pin bộ đọc trả về cặp phiếu thu (hydrate
            // TRIP trước đây bỏ sót nên record vẫn đọc ra false).
            tripId,
            shipmentId,
            expenseTypeCode: typeCode,
            costGroup: 'OPS_REGULAR',
            feeName: 'Phí kiểm hóa',
            amount: 30000,
            customerChargeAmount: 30000,
            expenseDate: DAY,
            payerKind: 'COMPANY',
            isReceipt: true,
            receiptNumber: 'PT-1470-B',
          },
        ],
      }),
    });
    const body = await res.json() as { items: WireEntry[]; error?: string };
    assert.equal(res.status, 201, `batch phải lưu thành công: ${JSON.stringify(body)}`);
    assert.equal(body.items.length, 2);

    const [driverRow, tripRow] = body.items;
    assert.equal(driverRow.sourceKind, 'DRIVER');
    assert.equal(driverRow.isReceipt, true, 'đọc record DRIVER phải ra isReceipt:true');
    assert.equal(driverRow.receiptNumber, 'PT-1470-A');
    assert.equal(tripRow.sourceKind, 'TRIP');
    assert.equal(tripRow.isReceipt, true, 'đọc record TRIP phải ra isReceipt:true');
    assert.equal(tripRow.receiptNumber, 'PT-1470-B');
    driverRowId = driverRow.sourceId;
    tripRowId = tripRow.sourceId;

    // Native rows giữ khai báo: driver đi theo luật evidence_kind (SIL-769),
    // trip đi theo cột is_receipt của CR12-04.
    const [nativeDriver] = await sql`select evidence_kind, receipt_number, invoice_number from driver_incidental_costs where id = ${driverRowId}`;
    assert.equal(nativeDriver.evidence_kind, 'RECEIPT');
    assert.equal(nativeDriver.receipt_number, 'PT-1470-A');
    assert.equal(nativeDriver.invoice_number, null);
    const [nativeTrip] = await sql`select is_receipt, receipt_number from trip_expenses where id = ${tripRowId}`;
    assert.equal(nativeTrip.is_receipt, true);
    assert.equal(nativeTrip.receipt_number, 'PT-1470-B');
  });

  test('GET /api/expense-accounting/entries/:kind/:id đọc record isReceipt:true', async () => {
    const res = await fetch(`${baseUrl}/api/expense-accounting/entries/DRIVER/${driverRowId}`);
    assert.equal(res.status, 200);
    const entry = await res.json() as WireEntry;
    assert.equal(entry.isReceipt, true);
    assert.equal(entry.receiptNumber, 'PT-1470-A');
  });

  test('GET /api/accounting/receipt-tracking thấy row Chờ đổi HĐ (CHO_DOI)', async () => {
    const res = await fetch(`${baseUrl}/api/accounting/receipt-tracking`);
    assert.equal(res.status, 200);
    const view = await res.json() as TrackingView;
    const driver = view.rows.find((row) => row.sourceKind === 'DRIVER' && row.sourceId === driverRowId);
    assert.ok(driver, `thiếu row DRIVER trong tracking: ${JSON.stringify(view.rows)}`);
    assert.equal(driver.status, 'CHO_DOI');
    assert.equal(driver.receiptNumber, 'PT-1470-A');
    const trip = view.rows.find((row) => row.sourceKind === 'TRIP' && row.sourceId === tripRowId);
    assert.ok(trip, `thiếu row TRIP trong tracking: ${JSON.stringify(view.rows)}`);
    assert.equal(trip.status, 'CHO_DOI');
    assert.equal(trip.receiptNumber, 'PT-1470-B');
  });
});
