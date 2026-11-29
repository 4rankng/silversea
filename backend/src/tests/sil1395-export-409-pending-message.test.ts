// SIL-1395 (id 1784) DEB-01 — the stale-export 409 message law, behaviorally.
//
// QA fail #12867 (29/11 16:46, build 7f3c8512): a stale POST
// /api/shipments/debit-notes on lot QA-R12-RACE-A (OPEN + 1 fee awaiting
// Kế toán duyệt) answered the round-reconcile block ("Lô chưa khóa chi phí —
// chưa có nền số liệu khóa để đối chiếu") instead of KB Ch.6 §6.3 CR-010
// E3.2: 'Không thể xuất Debit Note: Lô <Bill> còn N khoản chi phí chưa được
// Kế toán duyệt.' — build 7f3c8512 predates the route-ordering fix 4908c9b9
// (ancestry-verified), but the previous lanes only PINNED the ordering as
// source regex; this file pins the MESSAGE LAW itself against the real
// assertNoPendingApprovalFees, the QA lot/message shape verbatim.
//
// Harness: throwaway schema-only DB (dispatch-plan-reassign-issued-trip
// pattern) behind the REAL guard.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import type { Database } from '../db';
import type { assertNoPendingApprovalFees as AssertNoPendingApprovalFeesFn } from '../services/shipment-pending-fees.service';
import type { ApiError } from '../errors';

const TMP_DB = `pending_fee_409_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let db: Database;
let guard: typeof AssertNoPendingApprovalFeesFn;
let customerId: number;
let lotSeq = 0;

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
  // Dynamic imports are REQUIRED here (module-loading boundary test): ../db
  // builds its drizzle client from process.env at module load.
  ({ db } = await import('../db'));
  ({ assertNoPendingApprovalFees: guard } = await import('../services/shipment-pending-fees.service'));

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-1395 phí chờ', 'ACTIVE') returning id`;
  customerId = customer.id;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

/** One EXPORT lot carrying its Số Bill/Booking on the booking identity
 *  (direction check: EXPORT rows hold booking_ref, not bl_number). */
async function mkLot(bill: string): Promise<number> {
  lotSeq += 1;
  const [shipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, trade_direction, booking_ref)
    values (${customerId}, 'FCL', ${`LOT-FEE-${lotSeq}`}, 'READY_FOR_DISPATCH', 'EXPORT', ${bill})
    returning id`;
  return shipment.id;
}

/** One saved Ops fee + its accounting source. Defaults = the QA repro row:
 *  RECORDED, source unconfirmed (chờ duyệt). */
async function mkFee(shipmentId: number, opts: {
  approvalStatus?: string;
  confirmed?: boolean;
} = {}): Promise<void> {
  const [entry] = await sql`
    insert into ops_expense_entries (shipment_id, expense_type_code, amount, paid_at, approval_status)
    values (${shipmentId}, 'QA-FEE', '22784', '2026-11-25', ${opts.approvalStatus ?? 'RECORDED'})
    returning id`;
  await sql`
    insert into expense_accounting_sources (source_kind, source_id, shipment_id, confirmed_at)
    values ('OPS', ${entry.id}, ${shipmentId}, ${opts.confirmed ? new Date() : null})`;
}

async function expectGuardRefusal(shipmentIds: number[]): Promise<ApiError> {
  try {
    await guard(db, shipmentIds, 'xuất Debit Note');
  } catch (error) {
    return error as ApiError;
  }
  throw new Error(`guard đã bỏ qua lô có phí chờ duyệt: ${shipmentIds.join(',')}`);
}

describe('SIL-1395 DEB-01 — assertNoPendingApprovalFees trả đúng mẫu KB Ch.6 §6.3 CR-010 E3.2', () => {
  test('repro QA (lô QA-R12-RACE-A, 1 phí chờ): 409 nêu đủ bill + số khoản, đúng nguyên văn mong đợi', async () => {
    const lotA = await mkLot('QA-R12-RACE-A');
    await mkFee(lotA);
    const error = await expectGuardRefusal([lotA]);
    assert.equal(error.statusCode, 409);
    assert.equal(
      error.message,
      'Không thể xuất Debit Note: Lô QA-R12-RACE-A còn 1 khoản chi phí chưa được Kế toán duyệt.',
      'QA #12867 mong đợi đúng câu này thay khối đối chiếu',
    );
  });

  test('chọn [A,B] mà chỉ A có phí chờ → vẫn nêu A + số khoản (không trượt sang thông điệp khác)', async () => {
    const lotA = await mkLot('QA-R12-RACE2-A');
    const lotB = await mkLot('QA-R12-RACE2-B');
    await mkFee(lotA);
    const error = await expectGuardRefusal([lotA, lotB]);
    assert.equal(error.statusCode, 409);
    assert.equal(error.message, 'Không thể xuất Debit Note: Lô QA-R12-RACE2-A còn 1 khoản chi phí chưa được Kế toán duyệt.');
  });

  test('lô sạch (QA-R12-RACE-B, 0 phí chờ) → guard thông qua', async () => {
    const lotB = await mkLot('QA-R12-RACE-B');
    await guard(db, [lotB], 'xuất Debit Note');
  });

  test('phí ĐÃ duyệt (confirmed_at set) và phí REJECTED/VOIDED không chặn', async () => {
    const lot = await mkLot('QA-R12-RACE-C');
    await mkFee(lot, { confirmed: true });
    await mkFee(lot, { approvalStatus: 'REJECTED' });
    await mkFee(lot, { approvalStatus: 'VOIDED' });
    await guard(db, [lot], 'xuất Debit Note');
  });

  test('nhiều phí chờ trên cùng lô → 409 nêu đúng tổng số khoản', async () => {
    const lot = await mkLot('QA-R12-RACE-D');
    await mkFee(lot);
    await mkFee(lot);
    const error = await expectGuardRefusal([lot]);
    assert.equal(error.message, 'Không thể xuất Debit Note: Lô QA-R12-RACE-D còn 2 khoản chi phí chưa được Kế toán duyệt.');
  });

  test('mẫu thông điệp bọc action label cho đủ 3 thao tác bị chặn', async () => {
    const lot = await mkLot('QA-R12-RACE-E');
    await mkFee(lot);
    for (const [actionLabel, expected] of [
      ['khóa lô', 'Không thể khóa lô: Lô QA-R12-RACE-E còn 1 khoản chi phí chưa được Kế toán duyệt.'],
      ['chọn Debit', 'Không thể chọn Debit: Lô QA-R12-RACE-E còn 1 khoản chi phí chưa được Kế toán duyệt.'],
    ] as const) {
      let refused: ApiError | null = null;
      try {
        await guard(db, [lot], actionLabel);
      } catch (caught) {
        refused = caught as ApiError;
      }
      assert.ok(refused, `guard phải chặn thao tác '${actionLabel}'`);
      assert.equal(refused.message, expected);
    }
  });
});
