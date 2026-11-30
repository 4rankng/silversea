// SIL-1465 limb (b) — POST /api/ops/expenses từ chối 400 "Số hóa đơn là bắt
// buộc với phí có hóa đơn." ngay cả khi dòng đã tick '[ ] Phiếu thu'
// (isReceipt: true, invoiceNumber: null) — dialog kẹt mở (repro ×2, 30/11).
// Luật đúng: khi isReceipt=true thì Số HĐ là TÙY CHỌN (số phiếu thu thay chỗ,
// số HĐ đến sau qua [Đổi sang Hóa đơn]); isReceipt=false thì luật cũ giữ
// nguyên. V17 (409 số HĐ trùng) và các check khác không đổi.
//
// HTTP-level qua router thật (cách cr012-receipt-tracking.test.ts): temp DB
// dump schema từ dev DB, stub auth OPS, mount routes/ops, assert đúng 201/200
// và 400 như FE repro.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import type { Sql } from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `sil1465_ops_receipt_${Date.now().toString(36)}`;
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
let opsUserId = 0;
let shipmentId = 0;
let containerId = 0;
let typeCode = '';

interface WireExpense {
  id: number;
  isReceipt: boolean;
  receiptNumber: string | null;
  invoiceNumber: string | null;
  version: number;
}

async function postExpense(body: unknown, key: string): Promise<{ status: number; body: WireExpense & { error?: string } }> {
  const res = await fetch(`${baseUrl}/api/ops/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as WireExpense & { error?: string } };
}

async function patchExpense(id: number, body: unknown, key: string): Promise<{ status: number; body: WireExpense & { error?: string } }> {
  const res = await fetch(`${baseUrl}/api/ops/expenses/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as WireExpense & { error?: string } };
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

  const [opsUser] = await sql`insert into users (username, email, full_name, password_hash, role, status)
    values (${'sil1465-ops-' + suffix}, 'sil1465-ops@test.vn', 'Ops SIL1465', 'x', 'OPS', 'ACTIVE') returning id`;
  opsUserId = opsUser.id;
  const [customer] = await sql`insert into customers (name) values (${'Khách SIL1465 ' + suffix}) returning id`;
  const [route] = await sql`insert into routes (name) values (${'SIL1465 tuyến ' + suffix}) returning id`;
  const [shipment] = await sql`insert into shipments (customer_id, route_id, cargo_mode, shipment_code, status, expected_delivery_date, created_by)
    values (${customer.id}, ${route.id}, 'FCL', ${'SIL1465-LOT-' + suffix}, 'DISPATCHED', ${DAY}, ${opsUser.id}) returning id`;
  shipmentId = shipment.id;
  const [cont] = await sql`insert into shipment_containers (shipment_id, container_number)
    values (${shipmentId}, ${{ toString: () => 'SI146500001' }.toString()}) returning id`;
  containerId = cont.id;
  const [type] = await sql`insert into forwarder_expense_types (code, name, status, requires_invoice)
    values (${'SIL1465_INV_' + suffix}, 'Phí vệ sinh SIL1465', 'ACTIVE', true) returning code`;
  typeCode = type.code;

  // HTTP harness (cr012 pattern): stub auth as the declaring Ops, mount the
  // real router, map ApiError to the wire status the FE sees.
  const stubAuth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { user?: unknown }).user = {
      userId: opsUserId,
      username: 'sil1465-stub',
      email: 'sil1465-stub@test.vn',
      fullName: 'SIL1465 Stub',
      role: Role.OPS,
    };
    next();
  };
  // Dynamic import REQUIRED (shipment-children-fk pattern): the router
  // transitively imports db, whose drizzle client binds DATABASE_URL at module
  // init — a static import would bind the DEV database before the env line.
  const { default: opsRoutes } = await import('../routes/ops');
  const errorMiddleware = (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Lỗi máy chủ' });
  };
  app = express();
  app.use(express.json());
  app.use(stubAuth);
  app.use('/api/ops', opsRoutes);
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

/** Repro wire body: tab 'PHÍ CÓ HÓA ĐƠN' (hasInvoice) + tick 'Phiếu thu'. */
function receiptRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    shipmentId,
    shipmentContainerId: containerId,
    expenseTypeCode: typeCode,
    feeName: 'Phí vệ sinh',
    amount: 21111,
    hasInvoice: true,
    isReceipt: true,
    receiptNumber: null,
    invoiceNumber: null,
    invoiceDate: null,
    paidAt: DAY,
    // Các test sau tạo thêm dòng cùng loại phí trên cùng cont — cổng trùng
    // lặp của họ hàng hóa đơn cho phép xác nhận rồi lưu (giống dialog FE).
    duplicateConfirmed: true,
    ...overrides,
  };
}

describe('SIL-1465 — isReceipt=true khiến Số HĐ là tùy chọn (ops create/update)', () => {
  test('POST isReceipt=true + invoiceNumber=null → 201 lưu thành công', async () => {
    const { status, body } = await postExpense(receiptRow(), `sil1465-create-${suffix}`);
    assert.equal(status, 201, `lưu phải thành công, nhận được: ${JSON.stringify(body)}`);
    assert.equal(body.isReceipt, true);
    assert.equal(body.receiptNumber, null);
    assert.equal(body.invoiceNumber, null);
    const [native] = await sql`select is_receipt, receipt_number, invoice_number from ops_expense_entries where id = ${body.id}`;
    assert.equal(native.is_receipt, true);
    assert.equal(native.receipt_number, null);
    assert.equal(native.invoice_number, null);
  });

  test('POST isReceipt=false + thiếu Số HĐ → vẫn 400 như luật cũ', async () => {
    const { status, body } = await postExpense(receiptRow({ isReceipt: false }), `sil1465-blocked-${suffix}`);
    assert.equal(status, 400);
    assert.equal(body.error, 'Số hóa đơn là bắt buộc với phí có hóa đơn.');
  });

  test('PATCH isReceipt=true + invoiceNumber=null → 200 lưu thành công', async () => {
    const created = await postExpense(receiptRow({ receiptNumber: 'PT-1465' }), `sil1465-create2-${suffix}`);
    assert.equal(created.status, 201);
    const { status, body } = await patchExpense(created.body.id, {
      reason: 'SIL-1465 sửa phiếu thu',
      expectedVersion: created.body.version,
      isReceipt: true,
      receiptNumber: 'PT-1465-B',
      invoiceNumber: null,
    }, `sil1465-patch-${suffix}`);
    assert.equal(status, 200, `sửa phải thành công, nhận được: ${JSON.stringify(body)}`);
    assert.equal(body.isReceipt, true);
    assert.equal(body.receiptNumber, 'PT-1465-B');
  });

  test('PATCH bỏ tick Phiếu thu + thiếu Số HĐ → vẫn 400', async () => {
    const created = await postExpense(receiptRow(), `sil1465-create3-${suffix}`);
    assert.equal(created.status, 201);
    const { status, body } = await patchExpense(created.body.id, {
      reason: 'SIL-1465 bỏ phiếu thu',
      expectedVersion: created.body.version,
      isReceipt: false,
      invoiceNumber: null,
    }, `sil1465-patch-blocked-${suffix}`);
    assert.equal(status, 400);
    assert.equal(body.error, 'Số hóa đơn là bắt buộc với phí có hóa đơn.');
  });
});
