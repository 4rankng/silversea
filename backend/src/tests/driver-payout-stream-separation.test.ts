/**
 * PM 30/11 v2 Câu 4 — TÁCH 02 LUỒNG chi tiền lái xe (lương tháng vs tiền
 * đường/chi hộ) trên sổ cái/Sổ quỹ, và "tuyệt đối không gộp chung vào kỳ khóa
 * lương tháng gây chậm trả tiền đường". Pins against the real dev DB:
 *
 *   1. Ghi sổ hai luồng với nhãn khác nhau: "Thanh toán lương" vs
 *      "Thanh toán tiền đường/chi hộ" (mặc định giữ hợp đồng cũ).
 *   2. Kỳ lương đã KHÓA (period_locks CLOSED phủ ngày chi) KHÔNG chặn chi
 *      tiền đường/chi hộ — dòng tiền này thanh toán linh hoạt trong ngày /
 *      gộp 7 ngày, không chờ chốt kỳ lương tháng.
 *   3. Governance round-trip (đường đi thật của phiếu chi) giữ nguyên luồng
 *      EXPENSE qua afterSnapshot → apply.
 */
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { Role, TxnType } from '@tingting/shared';

import { db } from '../db';
import * as s from '../db/schema';
import { disconnectRedis } from '../lib/redis';
import {
  applyDriverPayoutGovernanceAction,
  recordDriverPayout,
  requestDriverPayoutGovernance,
} from '../services/financial.service';
import { LedgerService } from '../services/ledger.service';

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const cleanup: Array<() => Promise<unknown>> = [];

after(async () => {
  for (const run of cleanup) await run();
  await disconnectRedis();
});

async function mkDriver(): Promise<number> {
  const [driver] = await db.insert(s.drivers).values({
    name: `PAYOUT-STREAM ${suffix}`,
    code: `PS-${suffix}`,
    baseSalary: '0',
    salaryMode: 'PER_TRIP',
  }).returning({ id: s.drivers.id });
  cleanup.unshift(async () => {
    await db.delete(s.ledger).where(eq(s.ledger.entityId, driver.id));
    await db.delete(s.drivers).where(eq(s.drivers.id, driver.id));
  });
  // Fund the payable with a salary credit so the overpay guard admits payouts.
  await LedgerService.postEntry(db, {
    txnType: TxnType.DRIVER_SALARY,
    entityType: 'DRIVER',
    entityId: driver.id,
    debit: 0,
    credit: 100_000,
    receiptId: `SAL-TEST:${suffix}`,
    note: 'Công nợ lương mở kỳ',
  });
  return driver.id;
}

async function payoutNotes(driverId: number): Promise<string[]> {
  const rows = await db.select({ note: s.ledger.note }).from(s.ledger)
    .where(eq(s.ledger.entityId, driverId));
  return rows.map((r) => r.note ?? '');
}

describe('Sổ quỹ tách bạch luồng lương vs tiền đường/chi hộ', () => {
  test('mặc định ghi "Thanh toán lương"; payoutKind EXPENSE ghi "Thanh toán tiền đường/chi hộ"', async () => {
    const driverId = await mkDriver();

    await recordDriverPayout({ driverId, amount: 30_000, method: 'CASH', payoutDate: '2026-12-10', note: 'Lương T11' });
    await recordDriverPayout({
      driverId, amount: 20_000, method: 'CASH', payoutDate: '2026-12-05',
      note: 'Phiếu chi tiền đường', payoutKind: 'EXPENSE',
    });

    const notes = await payoutNotes(driverId);
    assert.ok(notes.includes('Thanh toán lương (tiền mặt) — 2026-12-10 — Lương T11'),
      'luồng lương giữ nguyên hợp đồng nhãn cũ');
    assert.ok(notes.includes('Thanh toán tiền đường/chi hộ (tiền mặt) — 2026-12-05 — Phiếu chi tiền đường'),
      'luồng tiền đường/chi hộ mang nhãn riêng');
    assert.ok(!notes.some((n) => n.includes('tiền đường') && n.includes('Thanh toán lương')),
      'không dòng tiền đường/chi hộ nào được ghi nhãn lương');
  });

  test('kỳ lương đã khóa không chặn chi tiền đường/chi hộ (không gộp vào kỳ khóa lương tháng)', async () => {
    const driverId = await mkDriver();

    const [lock] = await db.insert(s.periodLocks).values({
      domain: 'SALARY', scopeType: 'GLOBAL', scopeId: 0, cycle: 'MONTHLY',
      periodKey: `2026-12-${suffix}`,
      periodStart: '2026-11-25', periodEnd: '2026-12-24',
      status: 'CLOSED',
    }).returning({ id: s.periodLocks.id });
    cleanup.unshift(async () => { await db.delete(s.periodLocks).where(eq(s.periodLocks.id, lock.id)); });

    // Payout date 2026-12-12 sits inside the closed salary period above.
    await recordDriverPayout({
      driverId, amount: 15_000, method: 'CASH', payoutDate: '2026-12-12',
      note: 'Gộp 7 ngày', payoutKind: 'EXPENSE',
    });

    const notes = await payoutNotes(driverId);
    assert.ok(notes.includes('Thanh toán tiền đường/chi hộ (tiền mặt) — 2026-12-12 — Gộp 7 ngày'),
      'chi tiền đường/chi hộ thành công ngay trong kỳ lương đã khóa');
  });

  test('governance round-trip (đường đi phiếu chi) giữ nguyên luồng EXPENSE', async () => {
    const driverId = await mkDriver();

    const action = await requestDriverPayoutGovernance({
      payout: {
        driverId, amount: 10_000, method: 'BANK', payoutDate: '2026-12-07',
        note: 'Hoàn ứng chi hộ', payoutKind: 'EXPENSE',
      },
      makerId: 1,
      makerRole: Role.ADMIN,
    });

    await db.transaction(async (tx) => {
      await applyDriverPayoutGovernanceAction(tx, action);
    });

    const notes = await payoutNotes(driverId);
    assert.ok(notes.includes('Thanh toán tiền đường/chi hộ (chuyển khoản) — 2026-12-07 — Hoàn ứng chi hộ'),
      'apply đọc payoutKind từ afterSnapshot — phiếu chi không bao giờ ghi nhãn lương');
  });
});
