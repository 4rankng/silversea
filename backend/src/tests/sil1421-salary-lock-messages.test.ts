// SIL-1421 — thông điệp khóa nói đúng phạm vi nó khóa.
//
// QA: sau khi confirm riêng tài xế, tổng hợp kỳ nói 'Kỳ lương chưa được chốt'
// (kỳ vẫn Mở) nhưng lịch công nói 'Kỳ lương đã xác nhận không thể chỉnh sửa
// ngày công' — hai trạng thái mâu thuẫn trên một màn hình vì cổng chặn theo
// lái xe mượn lời của khóa kỳ. Luật: confirm riêng → 'Bảng công của lái xe
// này…' (lái xe); chốt kỳ thật sự → 'Kỳ lương … đã khóa' (kỳ). Khi cả hai
// khóa cùng đứng, lời KHÓA KỲ thắng — đúng như banner của lịch công.
//
// Real dev DB, tracked cleanup (house convention of
// debit-round-payable-ledger.test.ts).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { disconnectRedis } from '../lib/redis';
import { assertWorkDaysEditable } from '../services/attendance.service';
import { ApiError } from '../errors';

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const cleanup: Array<() => Promise<unknown>> = [];

after(async () => {
  for (const run of cleanup) await run();
  await disconnectRedis();
});

async function mkDriver(): Promise<number> {
  const [driver] = await db.insert(s.drivers).values({
    name: `SIL1421 ${suffix}`,
    code: `S142-${suffix}`,
  }).returning({ id: s.drivers.id });
  cleanup.unshift(async () => {
    await db.delete(s.salaryConfirmations).where(eq(s.salaryConfirmations.driverId, driver.id));
    await db.delete(s.drivers).where(eq(s.drivers.id, driver.id));
  });
  return driver.id;
}

/** One CLOSED SALARY period lock (what a real chốt kỳ leaves behind). */
async function closePeriod(year: number, month: number): Promise<void> {
  const periodKey = `${year}-${String(month).padStart(2, '0')}`;
  await db.insert(s.periodLocks).values({
    domain: 'SALARY',
    scopeType: 'GLOBAL',
    scopeId: 0,
    cycle: 'MONTHLY',
    periodKey,
    periodStart: `${periodKey}-01`,
    periodEnd: `${periodKey}-28`,
    status: 'CLOSED',
    note: `SIL1421 ${suffix}`,
  });
  cleanup.unshift(() => db.delete(s.periodLocks).where(eq(s.periodLocks.note, `SIL1421 ${suffix}`)));
}

async function confirmDriverMonth(driverId: number, year: number, month: number): Promise<void> {
  await db.insert(s.salaryConfirmations).values({
    driverId,
    year,
    month,
    status: 'CONFIRMED',
    salarySnapshot: { netSalary: 100_000, snapshotVersion: 1 },
    confirmedBy: 1,
    confirmedAt: new Date(),
  });
}

describe('SIL-1421 — mỗi khóa nói đúng phạm vi của mình', () => {
  test('kỳ mở + chưa xác nhận: ngày công sửa được (không khóa nào)', async () => {
    const driverId = await mkDriver();
    await assertWorkDaysEditable(db, driverId, 2030, 5);
  });

  test('confirm riêng tài xế: lời KHÓA LÁI XE, không nhận vơ là khóa kỳ', async () => {
    const driverId = await mkDriver();
    await confirmDriverMonth(driverId, 2030, 7);
    const thrown = await assertWorkDaysEditable(db, driverId, 2030, 7)
      .then(() => null, (err: unknown) => err);
    assert.ok(thrown instanceof ApiError);
    assert.equal((thrown as ApiError).statusCode, 400);
    assert.equal((thrown as ApiError).message, 'Bảng công của lái xe này đã xác nhận, không thể chỉnh sửa ngày công');
  });

  test('chốt kỳ thật sự: lời KHÓA KỲ mang kỳ bị khóa', async () => {
    const driverId = await mkDriver();
    await closePeriod(2030, 6);
    const thrown = await assertWorkDaysEditable(db, driverId, 2030, 6)
      .then(() => null, (err: unknown) => err);
    assert.ok(thrown instanceof ApiError);
    assert.equal((thrown as ApiError).statusCode, 409);
    assert.match((thrown as ApiError).message, /^Kỳ lương 2030-06 đã khóa/);
  });

  test('cùng lúc cả hai khóa: lời khóa kỳ thắng (khớp banner lịch công)', async () => {
    const driverId = await mkDriver();
    await confirmDriverMonth(driverId, 2030, 8);
    await closePeriod(2030, 8);
    const thrown = await assertWorkDaysEditable(db, driverId, 2030, 8)
      .then(() => null, (err: unknown) => err);
    assert.ok(thrown instanceof ApiError);
    assert.equal((thrown as ApiError).statusCode, 409);
    assert.match((thrown as ApiError).message, /^Kỳ lương 2030-08 đã khóa/);
  });
});
