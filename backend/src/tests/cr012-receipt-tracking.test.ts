// CR12-04 (SIL-1465) — the Phiếu-thu declaration end to end.
//
// Pins, against the REAL services + the REAL accounting router on a throwaway
// schema-only DB (the invoice-tracking-idempotency-key harness):
//   1. flag persistence on create+update for ops + trip expenses + entries;
//   2. V17: two Phiếu-thu rows with NULL invoice numbers coexist, while a
//      non-null invoice number still collides exactly as before (per-lô 409
//      and ledger-wide 400) — the guard is NEVER weakened for receipts;
//   3. GET /api/accounting/receipt-tracking aggregates all four stores
//      (incl. driver evidence_kind='RECEIPT'), derives CHO_DOI/DA_DOI,
//      projects the customer short name, and honours from/to/status/customerId/q;
//   4. PUT /receipt-tracking/convert overwrites the source row IN PLACE
//      (row count + treasury untouched), refuses duplicates with 409 + the
//      Vietnamese message, replays idempotently, and 403s non-office roles.
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import type { Sql } from 'postgres';
import { ApiError } from '../errors';
import { Role, type ExpenseAccountingCreate } from '@tingting/shared';
import type * as DriverFulfillment from '../services/driver-fulfillment.service';

const TMP_DB = `cr012_receipt_tracking_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// Must precede every dynamic import of db-touching modules: db/config reads
// this at module init, and a static import would bind drizzle to the DEV
// database before the test can point it at the throwaway one.
process.env.DATABASE_URL = TMP_URL;

const DAY = '2026-11-30';
const suffix = Date.now().toString(36);

let sql: Sql;
let accountantApp: express.Express;
let opsApp: express.Express;
let accountantServer: Server;
let opsServer: Server;
let accountantBaseUrl: string;
let opsBaseUrl: string;

// Stash the dynamically-imported services here (module scope, assigned in
// before()). The db-touching imports MUST stay dynamic: binding DATABASE_URL
// above only works if no module reads it before the env line runs.
type OpsExpenses = typeof import('../services/ops-expenses.service');
type CreateService = typeof import('../services/expense-accounting-create.service');
type Forwarder = typeof import('../services/forwarder.service');
let services: {
  createOpsExpense: OpsExpenses['createOpsExpense'];
  updateOpsExpense: OpsExpenses['updateOpsExpense'];
  createAccountingExpense: CreateService['createAccountingExpense'];
  createTripExpense: Forwarder['createTripExpense'];
  updateTripExpense: Forwarder['updateTripExpense'];
  listIncidentalCosts: typeof DriverFulfillment.listIncidentalCosts;
};
let dbHandle: import('../db').Executor;

interface Fixture {
  accountantId: number;
  opsUserId: number;
  customerId: number;
  otherCustomerId: number;
  lotA: number;
  lotB: number;
  contA: number;
  tripId: number;
  typeCodeA: string;
  typeCodeB: string;
  typeCodeC: string;
  typeCodeD: string;
  typeCodeE: string;
  typeCodeF: string;
  supplierId: number;
  categoryId: number;
  driverId: number;
}

let fx: Fixture;

interface ConvertResponse {
  status: number;
  body: {
    error?: string;
    row?: {
      sourceKind: string; sourceId: number; status: string; invoiceNumber: string | null;
      invoiceDate: string | null; receiptNumber: string | null; isReceipt?: boolean;
    };
  };
}

interface TrackingView {
  rows: Array<{
    sourceKind: string; sourceId: number; status: string; spentAt: string | null;
    customerName: string | null; customerShortName: string | null; containerNo: string | null;
    feeLabel: string; receiptNumber: string | null; payerName: string | null;
  }>;
  grand: { count: number; amount: number; choDoiCount: number; daDoiCount: number };
}

async function postConvert(body: unknown, idempotencyKey?: string, base = accountantBaseUrl): Promise<ConvertResponse> {
  const res = await fetch(`${base}/api/accounting/receipt-tracking/convert`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as ConvertResponse['body'] };
}

async function getTracking(query: string): Promise<TrackingView> {
  const res = await fetch(`${accountantBaseUrl}/api/accounting/receipt-tracking${query}`);
  assert.equal(res.status, 200);
  return await res.json() as TrackingView;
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
  // pg_dump ≥17 emits psql meta-commands (\restrict …) postgres.js cannot run.
  const dumpSql = dump.split('\n').filter((line) => !line.startsWith('\\')).join('\n');
  const restore = postgres(TMP_URL);
  await restore.unsafe(dumpSql);
  await restore.end();
  sql = postgres(TMP_URL);
  // SIL-1465 — apply the per-lot convert-index migration on top of the prod
  // schema so the cross-lot convert law (and its rescoped 23505 backstop) is
  // exercised exactly as the deploy leaves it. Idempotent SQL (DROP IF EXISTS).
  await sql.unsafe(readFileSync(
    resolve(process.cwd(), 'drizzle/20261202000000_sil1465_convert_invoice_dup_per_lot.sql'), 'utf8'));

  // ── fixture: two lots (A carries the phiếu-thu story, B the V17 rival),
  //    one trip, one container, catalogs, and the two accounts. ──
  const [accountant] = await sql`insert into users (username, email, full_name, password_hash, role, status)
    values (${'cr012-ketoan-' + suffix}, 'cr012-ketoan@test.vn', 'Kế Toán CR012', 'x', 'ACCOUNTANT', 'ACTIVE') returning id`;
  const [opsUser] = await sql`insert into users (username, email, full_name, password_hash, role, status)
    values (${'cr012-ops-' + suffix}, 'cr012-ops@test.vn', 'Ops CR012', 'x', 'OPS', 'ACTIVE') returning id`;
  const [customer] = await sql`insert into customers (name, short_name) values ('Khách CR012 Công ty TNHH Một Thành Viên', 'CR012KH') returning id`;
  const [otherCustomer] = await sql`insert into customers (name) values (${'Khách CR012 khác ' + suffix}) returning id`;
  const [route] = await sql`insert into routes (name) values (${'CR012 tuyến ' + suffix}) returning id`;
  const [supplier] = await sql`insert into suppliers (name, status) values (${'NCC CR012 ' + suffix}, 'ACTIVE') returning id`;
  const [category] = await sql`insert into expense_categories (name) values (${'CR012 nhóm chi ' + suffix}) returning id`;
  const [driver] = await sql`insert into drivers (name, status) values (${'Lái xe CR012 ' + suffix}, 'ACTIVE') returning id`;
  const [typeA] = await sql`insert into forwarder_expense_types (code, name, status) values (${'CR012A-' + suffix}, 'Phí CR012 A', 'ACTIVE') returning code`;
  const [typeB] = await sql`insert into forwarder_expense_types (code, name, status) values (${'CR012B-' + suffix}, 'Phí CR012 B', 'ACTIVE') returning code`;
  const [typeC] = await sql`insert into forwarder_expense_types (code, name, status) values (${'CR012C-' + suffix}, 'Phí CR012 C', 'ACTIVE') returning code`;
  const [typeD] = await sql`insert into forwarder_expense_types (code, name, status) values (${'CR012D-' + suffix}, 'Phí CR012 D', 'ACTIVE') returning code`;
  const [typeE] = await sql`insert into forwarder_expense_types (code, name, status) values (${'CR012E-' + suffix}, 'Phí CR012 E', 'ACTIVE') returning code`;
  const [typeF] = await sql`insert into forwarder_expense_types (code, name, status) values (${'CR012F-' + suffix}, 'Phí CR012 F', 'ACTIVE') returning code`;

  const lots: number[] = [];
  let tripId = 0;
  let contA = 0;
  for (const [index, status] of [[1, 'DISPATCHED'], [2, 'DISPATCHED']] as const) {
    const [lot] = await sql`insert into shipments (customer_id, cargo_mode, shipment_code, status, expected_delivery_date, created_by)
      values (${customer.id}, 'FCL', ${'CR012-LOT' + index + '-' + suffix}, ${status}, ${DAY}, ${accountant.id}) returning id`;
    lots.push(lot.id);
    if (index === 1) {
      const [cont] = await sql`insert into shipment_containers (shipment_id, container_number) values (${lot.id}, ${'CR012A0001'}) returning id`;
      contA = cont.id;
      const [trip] = await sql`insert into trips (trip_code, customer_id, route_id, shipment_id, driver_id, status, departure_date)
        values (${'CR012-T-' + suffix}, ${customer.id}, ${route.id}, ${lot.id}, ${driver.id}, 'CREATED', ${DAY}) returning id`;
      tripId = trip.id;
    }
  }

  fx = {
    accountantId: accountant.id,
    opsUserId: opsUser.id,
    customerId: customer.id,
    otherCustomerId: otherCustomer.id,
    lotA: lots[0],
    lotB: lots[1],
    contA,
    tripId,
    typeCodeA: typeA.code,
    typeCodeB: typeB.code,
    typeCodeC: typeC.code,
    typeCodeD: typeD.code,
    typeCodeE: typeE.code,
    typeCodeF: typeF.code,
    supplierId: supplier.id,
    categoryId: category.id,
    driverId: driver.id,
  };

  // Dynamic import is REQUIRED here (shipment-children-fk pattern): the
  // router and every service transitively import db, whose drizzle client
  // binds DATABASE_URL at module init.
  const opsExpenses = await import('../services/ops-expenses.service');
  const createService = await import('../services/expense-accounting-create.service');
  const forwarder = await import('../services/forwarder.service');
  const driverFulfillment = await import('../services/driver-fulfillment.service');
  services = {
    createOpsExpense: opsExpenses.createOpsExpense,
    updateOpsExpense: opsExpenses.updateOpsExpense,
    createAccountingExpense: createService.createAccountingExpense,
    createTripExpense: forwarder.createTripExpense,
    updateTripExpense: forwarder.updateTripExpense,
    listIncidentalCosts: driverFulfillment.listIncidentalCosts,
  };
  const dbModule = await import('../db');
  dbHandle = dbModule.db;

  const stubAuth = (user: { id: number; role: Role }) => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    const authed = req as express.Request & { user?: unknown };
    authed.user = {
      userId: user.id,
      username: 'cr012-stub',
      email: 'cr012-stub@test.vn',
      fullName: 'CR012 Stub',
      role: user.role,
    };
    next();
  };

  const { default: accountingRoutes } = await import('../routes/accounting');
  const errorMiddleware = (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Lỗi máy chủ' });
  };

  accountantApp = express();
  accountantApp.use(express.json());
  accountantApp.use(stubAuth({ id: accountant.id, role: Role.ACCOUNTANT }));
  accountantApp.use('/api/accounting', accountingRoutes);
  accountantApp.use(errorMiddleware);
  accountantServer = accountantApp.listen(0);

  opsApp = express();
  opsApp.use(express.json());
  opsApp.use(stubAuth({ id: opsUser.id, role: Role.OPS }));
  opsApp.use('/api/accounting', accountingRoutes);
  opsApp.use(errorMiddleware);
  opsServer = opsApp.listen(0);

  const { promise: listening, resolve: onListening } = Promise.withResolvers<void>();
  accountantServer.once('listening', onListening);
  await listening;
  const portOf = (server: Server): number => {
    const address = server.address();
    return address != null && typeof address === 'object' ? address.port : 0;
  };
  accountantBaseUrl = `http://127.0.0.1:${portOf(accountantServer)}`;
  opsBaseUrl = `http://127.0.0.1:${portOf(opsServer)}`;
});

after(async () => {
  accountantServer?.close();
  opsServer?.close();
  if (sql) await sql.end();
  // The routers' drizzle pool (backend/src/db) still holds connections to the
  // throwaway DB — same dynamic-import reason as above. Close it, then
  // FORCE-drop like the sibling harness.
  const { client } = await import('../db');
  await client.end({ timeout: 5 });
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('CR12-04 — cờ Phiếu thu lưu trên mọi luồng ghi', () => {
  test('ops create + update lưu isReceipt/receiptNumber (trim, null xoá số)', async () => {
    const created = await services.createOpsExpense(fx.opsUserId, {
      shipmentId: fx.lotA,
      shipmentContainerIds: [fx.contA],
      expenseTypeCode: fx.typeCodeA,
      amount: '500000',
      paidAt: DAY,
      hasInvoice: false,
      isReceipt: true,
      receiptNumber: '  PT-88  ',
    });
    assert.equal(created.isReceipt, true);
    assert.equal(created.receiptNumber, 'PT-88');

    const updated = await services.updateOpsExpense(fx.opsUserId, created.id, {
      reason: 'sửa số phiếu thu',
      expectedVersion: created.version,
      receiptNumber: 'PT-89',
    });
    assert.equal(updated.receiptNumber, 'PT-89');

    const cleared = await services.updateOpsExpense(fx.opsUserId, created.id, {
      reason: 'xoá số phiếu thu',
      expectedVersion: updated.version,
      receiptNumber: null,
    });
    assert.equal(cleared.receiptNumber, null);
    assert.equal(cleared.isReceipt, true);
  });

  test('entries create (lô) + luồng TRIP lưu cờ Phiếu thu', async () => {
    const opsLane = await dbHandle.transaction((tx) => services.createAccountingExpense(tx, { userId: fx.accountantId, role: Role.ACCOUNTANT }, {
      tripId: null,
      shipmentId: fx.lotA,
      expenseTypeCode: 'OTHER',
      amount: 250000,
      customerChargeAmount: 0,
      expenseDate: DAY,
      costGroup: 'OPS_INCIDENTAL',
      feeName: 'Chi phí phiếu thu lô',
      payerKind: 'USER',
      payerUserId: fx.opsUserId,
      isReceipt: true,
      receiptNumber: 'PT-ENT-1',
    } as ExpenseAccountingCreate));
    assert.equal(opsLane.isReceipt, true);
    assert.equal(opsLane.receiptNumber, 'PT-ENT-1');

    const tripLane = await dbHandle.transaction((tx) => services.createAccountingExpense(tx, { userId: fx.accountantId, role: Role.ACCOUNTANT }, {
      tripId: fx.tripId,
      shipmentId: fx.lotA,
      expenseTypeCode: fx.typeCodeB,
      amount: 300000,
      customerChargeAmount: 0,
      expenseDate: DAY,
      costGroup: 'OPS_REGULAR',
      feeName: 'Chi phí phiếu thu chuyến',
      payerKind: 'COMPANY',
      isReceipt: true,
      receiptNumber: 'PT-TRIP-1',
    } as ExpenseAccountingCreate));
    const [nativeTrip] = await sql`select is_receipt, receipt_number from trip_expenses where id = ${tripLane.sourceId}`;
    assert.equal(nativeTrip.is_receipt, true);
    assert.equal(nativeTrip.receipt_number, 'PT-TRIP-1');
  });

  test('trip expenses create + update (PUT lane) lưu cờ Phiếu thu', async () => {
    const created = await services.createTripExpense(dbHandle, {
      tripId: fx.tripId,
      forwarderId: null,
      createdBy: fx.accountantId,
      expenseType: fx.typeCodeA,
      buyAmount: '150000',
      sellAmount: '0',
      settlementMethod: 'COMPANY_DIRECT',
      expenseDate: DAY,
      payeeName: 'Người nhận CR012',
      note: 'phiếu thu chuyến',
      noInvoiceEvidenceTypes: ['RECEIPT_PHOTO'],
      isReceipt: true,
      receiptNumber: ' PT-TRIP-2 ',
    });
    assert.equal(created.isReceipt, true);
    assert.equal(created.receiptNumber, 'PT-TRIP-2');

    const updated = await services.updateTripExpense(dbHandle, created.id, {
      receiptNumber: 'PT-TRIP-2B',
    }, fx.tripId);
    assert.equal(updated?.receiptNumber, 'PT-TRIP-2B');
  });
});

describe('CR12-04 — V17: hai Phiếu thu không số HĐ cùng sống; số HĐ không phiếu thu vẫn chặn', () => {
  test('hai dòng isReceipt=true, invoice_number NULL cùng tồn tại', async () => {
    const first = await services.createOpsExpense(fx.opsUserId, {
      shipmentId: fx.lotA,
      shipmentContainerIds: [fx.contA],
      expenseTypeCode: fx.typeCodeC,
      amount: '100000',
      paidAt: DAY,
      hasInvoice: false,
      isReceipt: true,
    });
    const second = await services.createOpsExpense(fx.opsUserId, {
      shipmentId: fx.lotA,
      shipmentContainerIds: [fx.contA],
      expenseTypeCode: fx.typeCodeD,
      amount: '200000',
      paidAt: DAY,
      hasInvoice: false,
      isReceipt: true,
    });
    const rows = await sql`select id from ops_expense_entries where id in (${first.id}, ${second.id}) and invoice_number is null and is_receipt = true`;
    assert.equal(rows.length, 2, 'hai dòng phiếu thu không số HĐ phải cùng tồn tại');
  });

  test('số HĐ trùng cùng lô vẫn 409 (luật per-lô giữ nguyên)', async () => {
    await services.createOpsExpense(fx.opsUserId, {
      shipmentId: fx.lotB,
      expenseTypeCode: fx.typeCodeA,
      amount: '300000',
      paidAt: DAY,
      hasInvoice: true,
      invoiceNumber: 'HD-V17-1',
    });
    await assert.rejects(
      () => services.createOpsExpense(fx.opsUserId, {
        shipmentId: fx.lotB,
        expenseTypeCode: fx.typeCodeB,
        amount: '400000',
        paidAt: DAY,
        hasInvoice: true,
        invoiceNumber: 'hd-v17-1',
      }),
      (err: ApiError) => err.statusCode === 409
        && err.message.toLowerCase().includes('hd-v17-1')
        && (err.payload as { code?: string }).code === 'OPS_EXPENSE_INVOICE_DUPLICATE',
    );
  });

  test('số HĐ trùng khác lô vẫn 400 ledger-wide (không yếu đi vì isReceipt)', async () => {
    // A phiếu-thu declaration carrying a real invoice number collides exactly
    // like a plain invoice row: isReceipt never bypasses the guard.
    await dbHandle.transaction((tx) => services.createAccountingExpense(tx, { userId: fx.accountantId, role: Role.ACCOUNTANT }, {
      tripId: null,
      shipmentId: fx.lotA,
      expenseTypeCode: 'OTHER',
      amount: 50000,
      customerChargeAmount: 0,
      expenseDate: DAY,
      costGroup: 'OPS_INCIDENTAL',
      feeName: 'Phiếu thu kèm số HĐ',
      payerKind: 'USER',
      payerUserId: fx.opsUserId,
      isReceipt: true,
      invoiceNumber: 'HD-V17-2',
    } as ExpenseAccountingCreate));
    await assert.rejects(
      () => dbHandle.transaction((tx) => services.createAccountingExpense(tx, { userId: fx.accountantId, role: Role.ACCOUNTANT }, {
        tripId: null,
        shipmentId: fx.lotB,
        expenseTypeCode: 'OTHER',
        amount: 60000,
        customerChargeAmount: 0,
        expenseDate: DAY,
        costGroup: 'OPS_INCIDENTAL',
        feeName: 'Phiếu thu trùng số HĐ',
        payerKind: 'USER',
        payerUserId: fx.opsUserId,
        isReceipt: true,
        invoiceNumber: 'HD-V17-2',
      } as ExpenseAccountingCreate)),
      (err: ApiError) => err.statusCode === 400
        && err.message.includes('HD-V17-2')
        && (err.payload as { code?: string }).code === 'EXPENSE_INVOICE_NUMBER_CONFLICT',
    );
  });
});

describe('CR12-04 — GET /api/accounting/receipt-tracking gộp bốn kho', () => {
  let opsRowId = 0;
  let tripRowId = 0;
  let driverRowId = 0;
  let expenseRowId = 0;

  test.before(async () => {
    const ops = await services.createOpsExpense(fx.opsUserId, {
      shipmentId: fx.lotA,
      shipmentContainerIds: [fx.contA],
      expenseTypeCode: fx.typeCodeE,
      amount: '700000',
      paidAt: DAY,
      hasInvoice: false,
      isReceipt: true,
      receiptNumber: 'PT-GET-1',
    });
    opsRowId = ops.id;
    const trip = await dbHandle.transaction((tx) => services.createAccountingExpense(tx, { userId: fx.accountantId, role: Role.ACCOUNTANT }, {
      tripId: fx.tripId,
      shipmentId: fx.lotA,
      expenseTypeCode: fx.typeCodeB,
      amount: 800000,
      customerChargeAmount: 0,
      expenseDate: DAY,
      costGroup: 'OPS_REGULAR',
      feeName: 'Phiếu thu GET',
      payerKind: 'COMPANY',
      isReceipt: true,
      receiptNumber: 'PT-GET-2',
    } as ExpenseAccountingCreate));
    tripRowId = trip.sourceId;
    const [driverCost] = await sql`insert into driver_incidental_costs
      (trip_id, driver_id, cost_type, amount, occurred_at, evidence_kind, fee_name, note)
      values (${fx.tripId}, ${fx.driverId}, 'OTHER', 90000, ${DAY}, 'RECEIPT', 'Phiếu thu lái xe', 'CR012')
      returning id`;
    driverRowId = driverCost.id;
    const [companyCost] = await sql`insert into expenses
      (expense_date, supplier_id, category_id, amount, payment_status, is_receipt, receipt_number)
      values (${DAY}, ${fx.supplierId}, ${fx.categoryId}, 60000, 'PAID', true, 'PT-GET-3')
      returning id`;
    expenseRowId = companyCost.id;
  });

  test('gộp đủ bốn nguồn, status CHO_DOI, short name của khách', async () => {
    const { rows, grand } = await getTracking('');
    const byKind = (kind: string) => rows.filter((row) => row.sourceKind === kind);
    assert.ok(byKind('OPS').some((row) => row.sourceId === opsRowId), 'dòng OPS phải có trong bảng');
    assert.ok(byKind('TRIP').some((row) => row.sourceId === tripRowId), 'dòng TRIP phải có trong bảng');
    assert.ok(byKind('DRIVER').some((row) => row.sourceId === driverRowId), 'dòng DRIVER (evidence_kind RECEIPT) phải có trong bảng');
    assert.ok(byKind('EXPENSE').some((row) => row.sourceId === expenseRowId), 'dòng EXPENSE phải có trong bảng');
    const opsRow = byKind('OPS').find((row) => row.sourceId === opsRowId);
    assert.ok(opsRow, 'dòng OPS phải có trong bảng');
    assert.equal(opsRow.status, 'CHO_DOI');
    assert.equal(opsRow.receiptNumber, 'PT-GET-1');
    assert.equal(opsRow.customerShortName, 'CR012KH', 'tên ngắn khách phải qua customers.short_name');
    assert.equal(opsRow.customerName, 'Khách CR012 Công ty TNHH Một Thành Viên');
    assert.equal(opsRow.containerNo, 'CR012A0001');
    assert.equal(opsRow.payerName, 'Ops CR012');
    const companyRow = byKind('EXPENSE').find((row) => row.sourceId === expenseRowId);
    assert.ok(companyRow, 'dòng EXPENSE phải có trong bảng');
    assert.ok(companyRow.feeLabel.length > 0);
    assert.ok(grand.choDoiCount >= 4);
    // The Phiếu-thu row that already carries a real invoice number (the V17
    // fixture) derives DA_DOI — that is the contract law, not a leak.
    assert.ok(grand.daDoiCount >= 1);
    assert.equal(grand.count, grand.choDoiCount + grand.daDoiCount);
  });

  test('SIL-1465 QA 13738 — dòng lái xe mang tên người chi, không còn "—"', async () => {
    const { rows } = await getTracking('');
    const driverRow = rows.find((row) => row.sourceKind === 'DRIVER' && row.sourceId === driverRowId);
    assert.ok(driverRow, 'dòng DRIVER phải có trong bảng');
    assert.ok(driverRow.payerName && driverRow.payerName.startsWith('Lái xe CR012'),
      `dòng lái xe phải hiện tên người chi (tên lái xe), nhận: ${JSON.stringify(driverRow.payerName)}`);
  });

  test('bộ lọc status, customerId, q và from/to đúng luật', async () => {
    const choDoi = await getTracking('?status=CHO_DOI');
    assert.ok(choDoi.rows.every((row) => row.status === 'CHO_DOI'));

    const otherCustomerView = await getTracking(`?customerId=${fx.otherCustomerId}`);
    assert.equal(otherCustomerView.rows.filter((row) => row.sourceKind !== 'EXPENSE').length, 0,
      'lô của khách khác phải rơi hết khỏi view theo customerId');

    const byReceipt = await getTracking('?q=pt-get-1');
    assert.equal(byReceipt.rows.length, 1);
    assert.equal(byReceipt.rows[0].sourceKind, 'OPS');
    assert.equal(byReceipt.rows[0].sourceId, opsRowId);

    const byContainer = await getTracking('?q=CR012A0001');
    assert.ok(byContainer.rows.some((row) => row.sourceId === opsRowId));

    const window = await getTracking(`?from=${DAY}&to=${DAY}`);
    assert.ok(window.rows.length >= 4);
    const emptyWindow = await getTracking('?from=2026-01-01&to=2026-01-02');
    assert.equal(emptyWindow.rows.length, 0);
  });

  test('OPS không vào được bảng (role gate đọc)', async () => {
    const res = await fetch(`${opsBaseUrl}/api/accounting/receipt-tracking`);
    assert.equal(res.status, 403);
  });
});

describe('CR12-04 — PUT /receipt-tracking/convert', () => {
  let opsRowId = 0;
  let tripRowId = 0;
  let driverRowId = 0;
  let opsRowsBefore = 0;
  let treasuryBefore = 0;

  test.before(async () => {
    const ops = await services.createOpsExpense(fx.opsUserId, {
      shipmentId: fx.lotA,
      shipmentContainerIds: [fx.contA],
      expenseTypeCode: fx.typeCodeF,
      amount: '810000',
      paidAt: DAY,
      hasInvoice: false,
      isReceipt: true,
      receiptNumber: 'PT-CVT-1',
    });
    opsRowId = ops.id;
    const trip = await dbHandle.transaction((tx) => services.createAccountingExpense(tx, { userId: fx.accountantId, role: Role.ACCOUNTANT }, {
      tripId: fx.tripId,
      shipmentId: fx.lotA,
      expenseTypeCode: fx.typeCodeB,
      amount: 820000,
      customerChargeAmount: 0,
      expenseDate: DAY,
      costGroup: 'OPS_REGULAR',
      feeName: 'Phiếu thu CVT',
      payerKind: 'COMPANY',
      isReceipt: true,
      receiptNumber: 'PT-CVT-2',
    } as ExpenseAccountingCreate));
    tripRowId = trip.sourceId;
    const [driverCost] = await sql`insert into driver_incidental_costs
      (trip_id, driver_id, cost_type, amount, occurred_at, evidence_kind)
      values (${fx.tripId}, ${fx.driverId}, 'OTHER', 30000, ${DAY}, 'RECEIPT') returning id`;
    driverRowId = driverCost.id;
    const [count] = await sql`select count(*)::int as n from ops_expense_entries`;
    opsRowsBefore = count.n;
    const [treasury] = await sql`select count(*)::int as n from treasury_movements`;
    treasuryBefore = treasury.n;
  });

  test('đổi sang hóa đơn: ghi đè IN PLACE, row count + quỹ không đổi, DA_DOI', async () => {
    const { status, body } = await postConvert({
      sourceKind: 'OPS',
      sourceId: opsRowId,
      invoiceNumber: 'HD-DOI-1',
      invoiceDate: DAY,
      note: 'đổi phiếu thu sang hóa đơn',
    }, 'cr012-convert-1');
    assert.equal(status, 200);
    assert.ok(body.row, 'convert phải trả row');
    const converted = body.row;
    assert.equal(converted.status, 'DA_DOI');
    assert.equal(converted.invoiceNumber, 'HD-DOI-1');
    assert.equal(converted.invoiceDate, DAY);
    assert.equal(converted.receiptNumber, 'PT-CVT-1', 'số phiếu thu giữ nguyên sau khi đổi');

    const [count] = await sql`select count(*)::int as n from ops_expense_entries`;
    assert.equal(count.n, opsRowsBefore, 'không tạo dòng chi phí thứ hai');
    const [treasury] = await sql`select count(*)::int as n from treasury_movements`;
    assert.equal(treasury.n, treasuryBefore, 'quỹ không đổi');
    const [native] = await sql`select invoice_number, invoice_date, amount, is_receipt from ops_expense_entries where id = ${opsRowId}`;
    assert.equal(native.invoice_number, 'HD-DOI-1');
    // postgres.js may hand the date column back as a Date — compare the date part.
    assert.equal(native.invoice_date instanceof Date ? native.invoice_date.toISOString().slice(0, 10) : native.invoice_date, DAY);
    assert.equal(native.amount, '810000', 'số tiền không đổi');
    assert.equal(native.is_receipt, true);

    const [audit] = await sql`select payload from audit_logs where message = 'RECEIPT_TRACKING_CONVERTED' and entity_id = ${opsRowId} order by id desc limit 1`;
    assert.ok(audit, 'audit trail ghi old -> new');
    const auditPayload = audit.payload as { before?: { invoiceNumber?: string | null }; after?: { invoiceNumber?: string | null } } | null;
    assert.equal(auditPayload?.before?.invoiceNumber ?? null, null);
    assert.equal(auditPayload?.after?.invoiceNumber, 'HD-DOI-1');

    const view = await getTracking('?status=DA_DOI');
    assert.ok(view.rows.some((row) => row.sourceKind === 'OPS' && row.sourceId === opsRowId));
  });

  test('đổi trùng số HĐ đang sống → 409 kèm thông điệp tiếng Việt', async () => {
    const { status, body } = await postConvert({
      sourceKind: 'TRIP',
      sourceId: tripRowId,
      invoiceNumber: 'HD-DOI-1',
      invoiceDate: null,
      note: null,
    }, 'cr012-convert-dup');
    assert.equal(status, 409);
    assert.match(String(body.error), /HD-DOI-1/);
    const [native] = await sql`select invoice_number from trip_expenses where id = ${tripRowId}`;
    assert.equal(native.invoice_number, null, 'dòng bị chặn không được ghi số HĐ');
  });

  test('đổi số HĐ đang sống ở LÔ KHÁC → thành công (luật per-lô: một hóa đơn giấy có thể che nhiều lô)', async () => {
    // QA 13494: "Số … thuộc lô khác … cũng bị chặn, dù Folio Ch.6 quy định
    // kiểm tra trùng trên cùng lô" — the cross-lot convert is legal; HD-DOI-1
    // is live on lot A since the first test above.
    const [contB] = await sql`insert into shipment_containers (shipment_id, container_number) values (${fx.lotB}, ${'CR012B0001'}) returning id`;
    const ops = await services.createOpsExpense(fx.opsUserId, {
      shipmentId: fx.lotB,
      shipmentContainerIds: [contB.id],
      expenseTypeCode: fx.typeCodeC,
      amount: '450000',
      paidAt: DAY,
      hasInvoice: false,
      isReceipt: true,
      receiptNumber: 'PT-CVT-XLOT',
    });
    const { status, body } = await postConvert({
      sourceKind: 'OPS',
      sourceId: ops.id,
      invoiceNumber: 'HD-DOI-1',
      invoiceDate: DAY,
      note: null,
    }, 'cr012-convert-xlot');
    assert.equal(status, 200, `cross-lot convert phải thành công, nhận ${status}: ${JSON.stringify(body)}`);
    assert.ok(body.row, 'convert phải trả row');
    assert.equal(body.row.invoiceNumber, 'HD-DOI-1');
    assert.equal(body.row.status, 'DA_DOI');
    const [native] = await sql`select invoice_number from ops_expense_entries where id = ${ops.id}`;
    assert.equal(native.invoice_number, 'HD-DOI-1');
  });

  test('SIL-1465 QA 13738 — đồng bộ ngược: sau [Đổi sang Hóa đơn], dòng lái xe đọc lại từ /my-trips mang số HĐ mới', async () => {
    const [cost] = await sql`insert into driver_incidental_costs
      (trip_id, driver_id, cost_type, amount, occurred_at, evidence_kind, fee_name, note)
      values (${fx.tripId}, ${fx.driverId}, 'OTHER', 123459, ${DAY}, 'RECEIPT', 'Phí vệ sinh', 'CR012 sync-back')
      returning id`;
    const { status, body } = await postConvert({
      sourceKind: 'DRIVER',
      sourceId: cost.id,
      invoiceNumber: 'HD-QA1201-DRV-123459',
      invoiceDate: DAY,
      note: null,
    }, 'cr012-convert-syncback');
    assert.equal(status, 200);
    assert.equal(body.row?.invoiceNumber, 'HD-QA1201-DRV-123459');
    // QA 13738: "Sau tải lại /my-trips, dòng gốc vẫn hiện nhãn Phiếu thu và
    // không thấy số hóa đơn mới" — listIncidentalCosts là đường đọc lại của
    // /my-trips; sau convert nó phải mang số HĐ mới (FE hiện "HĐ <số>").
    const list = await services.listIncidentalCosts(fx.tripId, fx.driverId);
    const row = list.find((item) => item.id === cost.id);
    assert.ok(row, 'dòng chi phí phải có trong danh sách /my-trips');
    assert.equal(row.invoiceNumber, 'HD-QA1201-DRV-123459',
      'sau convert, /my-trips phải đọc lại được số HĐ mới');
  });

  test('gửi lại cùng Idempotency-Key + cùng nội dung → đúng kết quả đã ghi', async () => {
    const first = await postConvert({
      sourceKind: 'DRIVER',
      sourceId: driverRowId,
      invoiceNumber: 'HD-DOI-3',
      invoiceDate: DAY,
      note: null,
    }, 'cr012-convert-replay');
    assert.equal(first.status, 200);
    assert.equal(first.body.row?.status, 'DA_DOI');
    const replay = await postConvert({
      sourceKind: 'DRIVER',
      sourceId: driverRowId,
      invoiceNumber: 'HD-DOI-3',
      invoiceDate: DAY,
      note: null,
    }, 'cr012-convert-replay');
    assert.deepEqual(replay.body, first.body);
    const keys = await sql`select id from idempotency_keys where endpoint = 'accounting.receipt-tracking.convert' and idempotency_key = 'cr012-convert-replay'`;
    assert.equal(keys.length, 1);
  });

  test('OPS bị 403 trên PUT convert; thiếu Idempotency-Key bị từ chối', async () => {
    const forbidden = await postConvert({
      sourceKind: 'OPS',
      sourceId: opsRowId,
      invoiceNumber: 'HD-OPS-1',
      invoiceDate: null,
      note: null,
    }, 'cr012-convert-ops', opsBaseUrl);
    assert.equal(forbidden.status, 403);

    const noKey = await fetch(`${accountantBaseUrl}/api/accounting/receipt-tracking/convert`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceKind: 'OPS', sourceId: opsRowId, invoiceNumber: 'HD-X', invoiceDate: null, note: null }),
    });
    assert.ok(noKey.status === 400 || noKey.status === 428, `thiếu mã phải bị từ chối, nhận ${noKey.status}`);
  });
});

describe('CR12-04 SIL-1465 — chống trùng Số HĐ TRÊN CÙNG LÔ qua mọi kho (convert)', () => {
  // QA 1939 (SIL-1465 FAIL limb, repro C1/C2 trên trip 308/lô 800): hai dòng
  // phiếu thu lái xe CÙNG lô đổi cùng một số HĐ — dòng sau phải 409 đúng
  // thông điệp ("kể cả qua dòng khác của lô"); đổi CHÉO LÔ vẫn thành công
  // (CR-011 §5.1.6 — một hóa đơn giấy có thể che hai lô); số HĐ mới hoàn toàn
  // vẫn đổi được. Trước bản sửa, kho driver miễn mọi cuộc quét conflict nên
  // same-lot lọt lưới.
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let cB = 0;

  test.before(async () => {
    const [row1] = await sql`insert into driver_incidental_costs
      (trip_id, driver_id, cost_type, amount, occurred_at, evidence_kind, fee_name, note)
      values (${fx.tripId}, ${fx.driverId}, 'OTHER', 12346, ${DAY}, 'RECEIPT', 'Phí vệ sinh', 'SIL-1465 C1') returning id`;
    c1 = row1.id;
    const [row2] = await sql`insert into driver_incidental_costs
      (trip_id, driver_id, cost_type, amount, occurred_at, evidence_kind, fee_name, note)
      values (${fx.tripId}, ${fx.driverId}, 'OTHER', 12346, ${DAY}, 'RECEIPT', 'Phí vệ sinh', 'SIL-1465 C2') returning id`;
    c2 = row2.id;
    const [row3] = await sql`insert into driver_incidental_costs
      (trip_id, driver_id, cost_type, amount, occurred_at, evidence_kind, fee_name, note)
      values (${fx.tripId}, ${fx.driverId}, 'OTHER', 12346, ${DAY}, 'RECEIPT', 'Phí vệ sinh', 'SIL-1465 C3') returning id`;
    c3 = row3.id;
    const [routeB] = await sql`insert into routes (name) values (${'CR012 tuyến B ' + suffix}) returning id`;
    const [tripB] = await sql`insert into trips (trip_code, customer_id, route_id, shipment_id, driver_id, status, departure_date)
      values (${'CR012-T-B-' + suffix}, ${fx.customerId}, ${routeB.id}, ${fx.lotB}, ${fx.driverId}, 'CREATED', ${DAY}) returning id`;
    const [rowB] = await sql`insert into driver_incidental_costs
      (trip_id, driver_id, cost_type, amount, occurred_at, evidence_kind, fee_name, note)
      values (${tripB.id}, ${fx.driverId}, 'OTHER', 12346, ${DAY}, 'RECEIPT', 'Phí vệ sinh', 'SIL-1465 CB') returning id`;
    cB = rowB.id;
  });

  test('trùng số HĐ ĐÃ ĐỔI trên CÙNG lô (dòng khác của lô) → 409 đúng thông điệp, dòng sau không bị ghi', async () => {
    const first = await postConvert({
      sourceKind: 'DRIVER', sourceId: c1,
      invoiceNumber: 'HD-SL1465-A', invoiceDate: DAY, note: null,
    }, 'sl1465-holder');
    assert.equal(first.status, 200, `dòng giữ số phải đổi được, nhận ${first.status}: ${JSON.stringify(first.body)}`);

    const clash = await postConvert({
      sourceKind: 'DRIVER', sourceId: c2,
      invoiceNumber: 'HD-SL1465-A', invoiceDate: DAY, note: null,
    }, 'sl1465-same-lot');
    assert.equal(clash.status, 409, `trùng cùng lô phải 409, nhận ${clash.status}: ${JSON.stringify(clash.body)}`);
    assert.equal(String(clash.body.error), 'Số hóa đơn HD-SL1465-A đã tồn tại trên lô này.');
    const [native] = await sql`select invoice_number from driver_incidental_costs where id = ${c2}`;
    assert.equal(native.invoice_number, null, 'dòng bị chặn không được ghi số HĐ');
  });

  test('trùng số HĐ đang sống ở LÔ KHÁC → đổi thành công (một hóa đơn giấy che nhiều lô)', async () => {
    const { status, body } = await postConvert({
      sourceKind: 'DRIVER', sourceId: cB,
      invoiceNumber: 'HD-SL1465-A', invoiceDate: DAY, note: null,
    }, 'sl1465-cross-lot');
    assert.equal(status, 200, `cross-lot convert phải thành công, nhận ${status}: ${JSON.stringify(body)}`);
    assert.equal(body.row?.invoiceNumber, 'HD-SL1465-A');
    assert.equal(body.row?.status, 'DA_DOI');
  });

  test('số HĐ mới hoàn toàn → đổi thành công', async () => {
    const { status, body } = await postConvert({
      sourceKind: 'DRIVER', sourceId: c3,
      invoiceNumber: 'HD-SL1465-NEW', invoiceDate: DAY, note: null,
    }, 'sl1465-fresh');
    assert.equal(status, 200, `số mới phải đổi được, nhận ${status}: ${JSON.stringify(body)}`);
    assert.equal(body.row?.invoiceNumber, 'HD-SL1465-NEW');
    assert.equal(body.row?.status, 'DA_DOI');
  });
});
