// SIL-1485 (FIN 05) — unconfirmed zero-payroll payout must be rejected before
// anything posts. QA shape: December payroll Chưa xác nhận, 0 ₫ available,
// payout 1 ₫ — must 422 at the guard, leave the DRIVER payable at 0, and post
// no DRIVER_PAYOUT / treasury movement. The payable law itself is pinned by
// sil1419-driver-payable-law.test.ts; this file pins the zero-payable edge.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { Role, TxnType } from '@tingting/shared';
import { disconnectRedis } from '../lib/redis';
import { recordDriverPayout, requestDriverPayoutGovernance } from '../services/financial.service';
import { applyDirectMoneyGovernanceAction } from '../services/governance-transition.service';
import { autoApplyGovernanceAction } from '../services/adjustment-governance.service';
import { LedgerService } from '../services/ledger.service';
import { ApiError } from '../errors';

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const YEAR = 2026;
const MONTH = 12;
const cleanup: Array<() => Promise<unknown>> = [];

after(async () => {
  for (const run of cleanup) await run();
  await disconnectRedis();
});

/** Driver with a December board that was never confirmed — payable 0. */
async function mkDriver(): Promise<number> {
  const [driver] = await db.insert(s.drivers).values({
    name: `SIL1485 ${suffix}`,
    code: `S1485-${suffix}`,
    baseSalary: '0',
    salaryMode: 'PER_TRIP',
  }).returning({ id: s.drivers.id });
  cleanup.unshift(async () => {
    await db.delete(s.ledger).where(eq(s.ledger.entityId, driver.id));
    await db.delete(s.salaryConfirmations).where(eq(s.salaryConfirmations.driverId, driver.id));
    await db.delete(s.driverTimesheetDays).where(eq(s.driverTimesheetDays.driverId, driver.id));
    await db.delete(s.driverTimesheetMonths).where(eq(s.driverTimesheetMonths.driverId, driver.id));
    await db.delete(s.drivers).where(eq(s.drivers.id, driver.id));
  });
  const [board] = await db.insert(s.driverTimesheetMonths).values({
    driverId: driver.id, year: YEAR, month: MONTH, salaryMode: 'PER_TRIP',
  }).returning({ id: s.driverTimesheetMonths.id });
  await db.insert(s.driverTimesheetDays).values({
    monthId: board.id, driverId: driver.id, workDate: '2026-12-01', symbol: 'L', isSunday: false,
  });
  return driver.id;
}

describe('SIL-1485 — payout against an unconfirmed zero-payable month', () => {
  test('1 ₫ payout 422s before posting; no DRIVER_PAYOUT entry appears', async () => {
    const driverId = await mkDriver();

    // December never confirmed → the ledger carries no SAL-CONF credit.
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 0, 'payable must read 0 for an unconfirmed month');

    const thrown = await recordDriverPayout({ driverId, amount: 1, method: 'CASH', payoutDate: '2026-12-01' })
      .then(() => null, (err: unknown) => err);
    assert.ok(thrown instanceof ApiError, 'payout must be rejected');
    assert.equal((thrown as ApiError).statusCode, 422);
    assert.match((thrown as ApiError).message, /còn 0 ₫/);

    // Nothing materialized: no payout debit, no healed salary credit. Treasury
    // movements hang off ledger entries / payment receipts (ledgerEntryId,
    // paymentReceiptId) — with zero ledger rows no payout movement can exist.
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 0, 'payable unchanged after rejection');
    const entries = await db.select().from(s.ledger).where(eq(s.ledger.entityId, driverId));
    assert.equal(entries.length, 0, `no ledger rows for the driver — got ${JSON.stringify(entries.map((r) => ({ txnType: r.txnType, credit: r.credit, debit: r.debit, note: r.note, receiptId: r.receiptId })))}`);
  });

  // SIL-1485 (FIN-05) — đường form: POST /api/drivers/:id/payouts đi qua
  // requestDriverPayoutGovernance (cửa pre-post) rồi autoApply. Cửa pre-post
  // từng nới +1 nên mức 1 ₫ trên số dư 0 ₫ lọt qua nó — chặn phải xảy ra
  // TRƯỚC khi post, không phụ thuộc lớp apply phía sau.
  test('pre-post gate: requestDriverPayoutGovernance từ chối mức = số dư + 1 (không nới +1)', async () => {
    const driverId = await mkDriver();
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 0);

    const thrown = await requestDriverPayoutGovernance({
      payout: { driverId, amount: 1, method: 'CASH', payoutDate: '2026-12-01' },
      makerId: 1,
      makerRole: Role.ADMIN,
    }).then(() => null, (err: unknown) => err);
    assert.ok(thrown instanceof ApiError, 'mức 1 ₫ trên số dư 0 ₫ phải bị từ chối ở pre-post gate');
    assert.equal((thrown as ApiError).statusCode, 422);
    assert.match((thrown as ApiError).message, /còn 0 ₫/);

    // Cạnh "+1" với số dư dương: 101 trên 100 cũng phải 422 (cũ: 101 > 100 + 1
    // = false nên lọt).
    await db.transaction((tx) => LedgerService.postEntry(tx, {
      txnType: TxnType.DRIVER_SALARY,
      entityType: 'DRIVER',
      entityId: driverId,
      credit: 100,
      debit: 0,
      note: 'SIL-1485 số dư dò',
    }));
    const overByOne = await requestDriverPayoutGovernance({
      payout: { driverId, amount: 101, method: 'CASH', payoutDate: '2026-12-01' },
      makerId: 1,
      makerRole: Role.ADMIN,
    }).then(() => null, (err: unknown) => err);
    assert.ok(overByOne instanceof ApiError, 'mức = số dư + 1 phải bị từ chối');
    assert.equal((overByOne as ApiError).statusCode, 422);

    // Hợp lệ thì đi tiếp: đúng số dư còn lại được nhận (không khóa nhầm).
    const exact = await requestDriverPayoutGovernance({
      payout: { driverId, amount: 100, method: 'CASH', payoutDate: '2026-12-01' },
      makerId: 1,
      makerRole: Role.ADMIN,
    });
    assert.ok(exact, 'mức = số dư còn lại phải được nhận ở pre-post gate');
  });

  test('đường form (autoApply): 1 ₫ trên số dư 0 ₫ không để lại bút toán nào', async () => {
    const driverId = await mkDriver();

    const thrown = await autoApplyGovernanceAction({
      make: (tx) => requestDriverPayoutGovernance({
        payout: { driverId, amount: 1, method: 'CASH', payoutDate: '2026-12-01' },
        makerId: 1,
        makerRole: Role.ADMIN,
        transaction: tx,
      }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: 1,
      actorRole: Role.ADMIN,
    }).then(() => null, (err: unknown) => err);
    assert.ok(thrown instanceof ApiError, 'QA-shape: 1 ₫ trên kỳ lương 0 ₫ khả dụng phải bị chặn');
    assert.equal((thrown as ApiError).statusCode, 422);

    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 0, 'payable giữ 0');
    const entries = await db.select().from(s.ledger).where(eq(s.ledger.entityId, driverId));
    assert.equal(entries.length, 0, 'không DRIVER_PAYOUT — Treasury/Excel không có dòng để lệch với lương');
  });
});
