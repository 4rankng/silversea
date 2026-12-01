// SIL-1419 — payable law: 'payable = tổng lương đã confirm − đã trả', sinh
// dòng Sổ quỹ khi trả. QA-R14: bảng lương 100.000đ đã xác nhận, trả 14.239đ
// bị 422 ("còn 0 ₫") vì lương confirm không thành payable trên ledger DRIVER.
//
// Pins the full law against the real dev DB (house convention of
// debit-round-payable-ledger.test.ts — tracked cleanup):
//   1. confirmSalary materializes ONE DRIVER_SALARY credit (SAL-CONF:<id>) so
//      the DRIVER ledger admits payouts; unconfirmSalary reverses it and the
//      confirm → unconfirm → confirm cycle re-posts through the SAME receiptId.
//   2. recordDriverPayout debits the payable; overpay 422s naming driver+balance.
//   3. A month confirmed BEFORE the credit existed (the pre-fix state) is
//      healed at the payout guard — 'lương đã confirm phải trả được'.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { disconnectRedis } from '../lib/redis';
import { confirmSalary, unconfirmSalary } from '../services/attendance.service';
import { recordDriverPayout } from '../services/financial.service';
import { LedgerService } from '../services/ledger.service';
import { ApiError } from '../errors';

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const YEAR = 2026;
const MONTH = 11;
const USER = 1;
const cleanup: Array<() => Promise<unknown>> = [];

after(async () => {
  for (const run of cleanup) await run();
  await disconnectRedis();
});

/**
 * PER_TRIP driver with one 'Đ' board day (chạy đơn = 1 trip × 100.000đ) and a
 * 0đ catalog base: netSalary = perTripPay = 100.000đ exactly (the QA-R14
 * '1 dòng lương chuyến 100.000' shape).
 */
async function mkDriver(): Promise<number> {
  const [driver] = await db.insert(s.drivers).values({
    name: `SIL1419 ${suffix}`,
    code: `S141-${suffix}`,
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
    monthId: board.id, driverId: driver.id, workDate: '2026-11-02', symbol: 'Đ', isSunday: false,
  });
  return driver.id;
}

describe('SIL-1419 — confirm 100.000 → trả 14.239 → còn nợ 85.761', () => {
  test('confirm posts the SAL-CONF credit; payout debits it; overpay 422s; reopen after payout 409s', async () => {
    const driverId = await mkDriver();

    // (a) confirm materializes the payable.
    await confirmSalary(driverId, YEAR, MONTH, USER);
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 100_000, 'payable after confirm = confirmed net');
    const [credit] = await db.select().from(s.ledger).where(eq(s.ledger.entityId, driverId));
    assert.equal(credit.txnType, 'DRIVER_SALARY');
    const [confirmation] = await db.select({ id: s.salaryConfirmations.id }).from(s.salaryConfirmations).where(eq(s.salaryConfirmations.driverId, driverId));
    assert.equal(credit.receiptId, `SAL-CONF:${confirmation.id}`);
    assert.equal(Number(credit.credit), 100_000);

    // (b) the QA-R14 verify: 14.239₫ succeeds and the remaining debt is 85.761₫.
    await recordDriverPayout({ driverId, amount: 14_239, method: 'CASH', payoutDate: '2026-11-29', note: 'QA-R14' });
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 85_761, 'còn nợ 85.761');

    // (c) số tiền vượt số dư còn lại đúng 1₫ bị từ chối TRƯỚC khi post
    // (hình thái 84.762 với 84.761 còn lại); số dư không đổi.
    const overByOne = await recordDriverPayout({ driverId, amount: 85_762, method: 'CASH', payoutDate: '2026-11-29' })
      .then(() => null, (err: unknown) => err);
    assert.ok(overByOne instanceof ApiError);
    assert.equal((overByOne as ApiError).statusCode, 422);
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 85_761, 'số dư không đổi sau khi bị từ chối');

    // (d) overpay guard names the driver + the remaining balance.
    const thrown = await recordDriverPayout({ driverId, amount: 85_763, method: 'CASH', payoutDate: '2026-11-29' })
      .then(() => null, (err: unknown) => err);
    assert.ok(thrown instanceof ApiError);
    assert.equal((thrown as ApiError).statusCode, 422);
    assert.match((thrown as ApiError).message, /còn 85\.761/);
    assert.ok((thrown as ApiError).message.includes(`SIL1419 ${suffix}`), 'names the driver');

    // (e) payouts consumed the payable — reopening the month must 409.
    const reopen = await unconfirmSalary(driverId, YEAR, MONTH).then(() => null, (err: unknown) => err);
    assert.ok(reopen instanceof ApiError);
    assert.equal((reopen as ApiError).statusCode, 409);
  });

  test('a month confirmed before the SAL-CONF credit existed is healed at the payout guard', async () => {
    const driverId = await mkDriver();
    await confirmSalary(driverId, YEAR, MONTH, USER);
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 100_000);

    // Simulate the pre-fix state: the month is CONFIRMED but no credit exists.
    await db.delete(s.ledger).where(eq(s.ledger.entityId, driverId));
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 0, 'pre-fix confirmed month reads a 0 payable');

    // The payout guard materializes the missing credit before it checks.
    await recordDriverPayout({ driverId, amount: 1_000, method: 'CASH', payoutDate: '2026-11-29' });
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 99_000, 'healed 100.000 credit minus the 1.000 payout');
  });
});

describe('SIL-1419 — unconfirm reverses the credit; re-confirm re-posts it', () => {
  test('confirm → unconfirm → confirm keeps the payable honest through one receiptId', async () => {
    const driverId = await mkDriver();

    await confirmSalary(driverId, YEAR, MONTH, USER);
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 100_000);

    // No payout yet — the reopen is allowed and reverses the standing credit.
    await unconfirmSalary(driverId, YEAR, MONTH);
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 0, 'reversal nets the credit back to 0');

    // Re-confirm reuses the SAME SAL-CONF receiptId — the credit must post
    // again (standing-credit check, not raw row existence).
    await confirmSalary(driverId, YEAR, MONTH, USER);
    assert.equal(await LedgerService.getBalance('DRIVER', driverId), 100_000, 're-confirm restores the payable');
  });
});
