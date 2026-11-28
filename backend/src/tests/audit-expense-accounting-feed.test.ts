// SIL-888 — Kế toán sửa trực tiếp Số tiền / Số HĐ trên bảng Chi phí Ops
// (/advances → tab Chi phí Ops, dòng Bill P2-R9-001, 111.000 → 222.000):
// the audit WRITE was always correct — POST /expense-accounting/entries/
// OPS/:id/update lands in updateAccountingExpense, which closes with
// auditExpenseChange (EXPENSE_ACCOUNTING_UPDATED, payload.before/after =
// the hydrated sources) — but the READ path dropped the row:
// `expense_accounting_source` (service row) and `expense-accounting` +
// `/api/expense-accounting` (the request-level middleware row) matched NO
// finance-domain arm, so hoapt (ACCOUNTANT) saw the edit succeed and the
// audit feed stay silent. The default redaction would also have stripped
// the before/after even if the row had matched.
//
// Fix under test: the expense-accounting domain joins the finance domain
// (feed + 'Tài chính' tab + search) and joins the accountant full-payload
// exception (SIL-1012's ruling shape: old→new must survive redaction).
//
// Runs against a throwaway DB (schema-only dump of the dev schema) — the
// shared staging/prod DB is never written by this file.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import { Role } from '@tingting/shared';

const TMP_DB = `audit_expense_feed_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
// HARNESS LAW (see cus-write-audit-field-diff / port-catalog-audit.test.ts):
// db/config read DATABASE_URL at module init, so every db-touching module
// MUST stay out of static imports and load only after the env line above
// runs — hence the runtime-selected dynamic imports in loadModules() below;
// a static import here would bind the pool to the shared database.
// Type-only imports are erased at compile time and carry no init order.
process.env.DATABASE_URL = TMP_URL;

import type { Database } from '../db';
import type { updateAccountingExpense } from '../services/expense-accounting-write.service';
import type { queryAuditLogs } from '../services/audit-query.service';

/** The db-backed modules the tests drive, loaded post-env-set. */
interface ExpenseAuditHarness {
  db: Database;
  updateAccountingExpense: typeof updateAccountingExpense;
  queryAuditLogs: typeof queryAuditLogs;
}

const suffix = Date.now().toString(36);

/** Loads the db-backed modules AFTER the throwaway DATABASE_URL is set. */
async function loadModules(): Promise<ExpenseAuditHarness> {
  const [{ db }, writeService, queryService] = await Promise.all([
    import('../db'),
    import('../services/expense-accounting-write.service'),
    import('../services/audit-query.service'),
  ]);
  return {
    db,
    updateAccountingExpense: writeService.updateAccountingExpense,
    queryAuditLogs: queryService.queryAuditLogs,
  };
}

let harness: ExpenseAuditHarness;

let sql: postgres.Sql;
let accountant: { id: number; fullName: string };
let opsPayerId: number;
let shipmentId: number;
let opsEntryId: number;
let sourceId: number;
const cleanup: Array<() => Promise<unknown>> = [];
function track(run: () => Promise<unknown>) {
  cleanup.unshift(run);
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

  harness = await loadModules();

  // ── Seed: the acting accountant, an Ops payer, a shipment lot, and the ──
  // repro row — ops expense 'Cân lốp' 111.000 ₫ bridged into the sources
  // registry exactly like the Ops create path leaves it.
  const [accountantRow] = await sql`
    insert into users (username, email, full_name, password_hash, role)
    values ('kt-sil888', 'kt-sil888@test.vn', 'Kế Toán Dòng Chi', 'x', 'ACCOUNTANT')
    returning id, full_name`;
  accountant = { id: accountantRow.id, fullName: accountantRow.full_name ?? '' };
  const [opsRow] = await sql`
    insert into users (username, email, full_name, password_hash, role)
    values ('ops-sil888', 'ops-sil888@test.vn', 'Ops Thực Chi', 'x', 'OPS')
    returning id`;
  opsPayerId = opsRow.id;
  const [customer] = await sql`insert into customers (name) values ('Khách sil888') returning id`;
  const [shipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, created_by)
    values (${customer.id}, 'FCL', ${'SIL888-' + suffix}, 'PENDING_DATE', ${accountant.id})
    returning id`;
  shipmentId = shipment.id;
  const [entry] = await sql`
    insert into ops_expense_entries (shipment_id, expense_type_code, fee_name, amount, paid_by_id, paid_at)
    values (${shipment.id}, 'CAN_LOP', 'Cân lốp', '111000', ${opsPayerId}, '2026-11-28')
    returning id`;
  opsEntryId = entry.id;
  const [link] = await sql`
    insert into expense_accounting_sources (source_kind, source_id, shipment_id)
    values ('OPS', ${entry.id}, ${shipment.id})
    returning id`;
  sourceId = link.id;

  track(() => sql`delete from audit_logs where entity_type in ('expense_accounting_source', 'expense-accounting')`);
  track(() => sql`delete from expense_accounting_sources where id = ${sourceId}`);
  track(() => sql`delete from ops_expense_entries where id = ${opsEntryId}`);
  track(() => sql`delete from shipments where id = ${shipmentId}`);
  track(() => sql`delete from customers where id = ${customer.id}`);
  track(() => sql`delete from users where id in (${accountant.id}, ${opsPayerId})`);
});

after(async () => {
  for (const run of cleanup) await run().catch(() => {});
  if (sql) await sql.end();
  const { disconnectRedis } = await import('../lib/redis');
  await disconnectRedis().catch(() => {});
  const drop = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await drop.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await drop.end();
});

async function editExpense(input: { expectedVersion: number; amount?: number; invoiceNumber?: string; reason: string }): Promise<void> {
  await harness.db.transaction(async (tx) => {
    await harness.updateAccountingExpense(tx, { userId: accountant.id, role: Role.ACCOUNTANT }, 'OPS', opsEntryId, input);
  });
}

/** The service stores the hydrated before/after sources as plain objects
 *  inside the audit payload — pull one back out by its top-level key. */
function payloadObject(payload: Record<string, unknown> | null, key: string): Record<string, unknown> | undefined {
  const value = payload?.[key];
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

describe('SIL-888 — the inline Số tiền / Số HĐ edit reaches the audit feed with actor + old→new', () => {
  const viewer = () => ({ userId: accountant.id, role: Role.ACCOUNTANT as const });

  test('the Số tiền edit lands in the ACCOUNTANT feed with before/after intact', async () => {
    await editExpense({ expectedVersion: 1, amount: 222000, reason: 'Kế toán sửa trực tiếp trên bảng Chi phí Ops' });

    const feed = await harness.queryAuditLogs({ page: 1, limit: 100, viewer: viewer() });
    const entry = feed.items.find((item) => item.message === 'EXPENSE_ACCOUNTING_UPDATED');
    assert.ok(entry, 'the amount edit must appear in the accountant feed — QA saw silence here');
    assert.equal(entry.userName, accountant.fullName, 'actor resolves at read');
    assert.equal(entry.category, 'finance', 'the row must group under the finance tab');
    assert.equal(payloadObject(entry.payload, 'before')?.['amount'], '111000', 'the OLD amount must survive redaction');
    assert.equal(payloadObject(entry.payload, 'after')?.['amount'], '222000', 'the NEW amount must survive redaction');
    assert.ok('reason' in (entry.payload ?? {}), 'the full payload survives — not the redacted envelope');
    assert.equal(payloadObject(entry.payload, 'before')?.['feeName'], 'Cân lốp', 'the row names WHICH fee was edited');
  });

  test('the Số HĐ edit rides the same audit path with before/after invoice numbers', async () => {
    await editExpense({ expectedVersion: 2, invoiceNumber: 'TD-1134', reason: 'Bổ sung số hóa đơn' });

    const feed = await harness.queryAuditLogs({ page: 1, limit: 100, viewer: viewer() });
    const invoiceEdit = feed.items.find((item) => payloadObject(item.payload, 'after')?.['invoiceNumber'] === 'TD-1134');
    assert.ok(invoiceEdit, 'the invoice-number edit must be in the feed');
    assert.equal(invoiceEdit.message, 'EXPENSE_ACCOUNTING_UPDATED');
    assert.equal(payloadObject(invoiceEdit.payload, 'before')?.['invoiceNumber'] ?? null, null, 'the row shows the invoice was EMPTY before');
    assert.equal(payloadObject(invoiceEdit.payload, 'after')?.['amount'], '222000', 'the amount stays untouched by the invoice edit');
  });

  test('the finance tab keeps both edits and the message search finds them', async () => {
    for (const query of [{ category: 'finance' as const }, { search: 'EXPENSE_ACCOUNTING_UPDATED' }]) {
      const feed = await harness.queryAuditLogs({ page: 1, limit: 100, viewer: viewer(), ...query });
      assert.ok(feed.items.some((item) => item.message === 'EXPENSE_ACCOUNTING_UPDATED'),
        `query ${JSON.stringify(query)} must list the edits`);
    }
  });

  test('the request-level middleware row rides the finance domain with its body intact', async () => {
    // The shape auditLogMiddleware writes for POST /api/expense-accounting/
    // entries/OPS/:id/update: entity = first path segment, path in payload.
    const [requestRow] = await sql`
      insert into audit_logs (user_id, actor_name, message, entity_type, entity_id, payload)
      values (${accountant.id}, ${accountant.fullName}, 'Kế toán sửa dòng chi phí OPS', 'expense-accounting', ${sourceId},
        ${sql.json({ path: `/api/expense-accounting/entries/OPS/${opsEntryId}/update`, method: 'POST', statusCode: 200, body: { expectedVersion: 2, amount: 222000, reason: 'Kế toán sửa trực tiếp trên bảng Chi phí Ops' } })})
      returning id`;
    track(() => sql`delete from audit_logs where id = ${requestRow.id}`);

    const feed = await harness.queryAuditLogs({ page: 1, limit: 100, viewer: viewer() });
    const row = feed.items.find((item) => item.id === requestRow.id);
    assert.ok(row, 'the request-level row must be in the accountant feed');
    assert.equal(row.category, 'finance');
    assert.equal(row.path, `/api/expense-accounting/entries/OPS/${opsEntryId}/update`, 'the full payload keeps the request path');
    assert.equal(row.payload?.['body'] && typeof row.payload['body'] === 'object'
      ? (row.payload['body'] as Record<string, unknown>)['amount']
      : undefined, 222000, 'the request body survives redaction');
  });

  test('the customer-assignment law survives: an unbound payments row stays hidden', async () => {
    const [customer] = await sql`insert into customers (name) values ('Khách không gán sil888') returning id`;
    track(() => sql`delete from customers where id = ${customer.id}`);
    const [bound] = await sql`
      insert into audit_logs (user_id, message, entity_type, entity_id, payload)
      values (${accountant.id}, 'PAYMENT_RECEIVED', 'payments', 1,
        ${sql.json({ event: 'PAYMENT_RECEIVED', body: { customerId: customer.id } })})
      returning id`;
    track(() => sql`delete from audit_logs where id = ${bound.id}`);

    const feed = await harness.queryAuditLogs({ page: 1, limit: 100, viewer: viewer() });
    assert.equal(feed.items.some((item) => item.id === bound.id), false,
      'finance rows bound to an unassigned customer keep their scoping');
  });
});
