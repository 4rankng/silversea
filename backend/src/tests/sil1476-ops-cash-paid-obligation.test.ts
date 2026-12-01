// SIL-1476 (FIN-02, QA UAT 01/12) — tiền chi bù tiền mặt cho chi phí Ops phải
// GIẢM nghĩa vụ phải hoàn ứng của đúng nhân viên và không bao giờ được quyết
// toán/hoàn ứng lần thứ hai. Repro QA: phí 29.371 ₫ (QA-CASH-DEC01-1710) đã
// trả bằng phiếu chi nhưng Báo cáo hoàn ứng vẫn −94.376 ₫ (kỳ vọng −65.005 ₫)
// và vẫn mời Lập phiếu hoàn ứng cho toàn bộ.
//
// Luật (Folio ch.6): Còn phải hoàn ứng = Tổng đã ứng − ĐNTT − Đã nộp lại −
// Đã tất toán qua phiếu + Đã chi tiền mặt; phiếu chi FORWARDER OUT đã áp vào
// chi phí làm GIẢM nghĩa vụ; phần đã trả tiền mặt không được claim lại; phiếu
// cân đối số dư không được đẩ số dư sang phía đối diện (chặn trả 2 lần).
// Fixture shape mirrors sil1098-voucher-fund-refusal.test.ts (real dev DB,
// tracked cleanup, unique suffix so no other suite can bleed in).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

import { db } from '../db';
import * as s from '../db/schema';
import { Role, type ExpenseVoucherInput } from '@tingting/shared';
import { disconnectRedis } from '../lib/redis';
import { createExpenseVoucher } from '../services/expense-accounting-voucher.service';
import { getSettlementEligibleStaffBalances } from '../services/advance-shared.service';
import {
  createAdvanceSettlement,
  getAdvanceSettlement,
} from '../services/advance-settlement.service';

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PAID_AT = '2026-11-30';
type TrackedTable = PgTable & { id: PgColumn };
const cleanup: Array<{ table: TrackedTable; id: number }> = [];
function track(table: TrackedTable, id: number) {
  cleanup.unshift({ table, id });
}

interface StaffFixture {
  staffId: number;
  shipmentId: number;
  entryIds: number[];
}

/** Confirmed employee-paid OPS entries (the report's ĐNTT population) with
 *  NO advance at all — a pure overspend, exactly the QA repro shape. */
async function mkStaffWithExpenses(amounts: number[]): Promise<StaffFixture> {
  const tag = `${suffix}-${cleanup.length}`;
  const [staff] = await db.insert(s.users).values({
    username: `s1476-ops-${tag}`, passwordHash: 't', role: Role.OPS, status: 'ACTIVE',
    fullName: `S1476 Staff ${tag}`,
  }).returning({ id: s.users.id });
  track(s.users, staff.id);
  const [customer] = await db.insert(s.customers).values({ name: `S1476 customer ${tag}` })
    .returning({ id: s.customers.id });
  track(s.customers, customer.id);
  const [route] = await db.insert(s.routes).values({ name: `S1476 route ${tag}` }).returning({ id: s.routes.id });
  track(s.routes, route.id);
  const [shipment] = await db.insert(s.shipments).values({
    customerId: customer.id, routeId: route.id, cargoMode: 'FCL', status: 'DISPATCHED', expectedDeliveryDate: PAID_AT,
  }).returning({ id: s.shipments.id });
  track(s.shipments, shipment.id);
  const entryIds: number[] = [];
  for (const amount of amounts) {
    const [entry] = await db.insert(s.opsExpenseEntries).values({
      shipmentId: shipment.id, expenseTypeCode: `S1476_PROBE_${amount}`, amount: String(amount),
      paidById: staff.id, paidAt: PAID_AT, approvalStatus: 'RECORDED',
      payerKind: 'USER', costGroup: 'OPS_INCIDENTAL', feeName: `Chi vượt ứng ${amount} ${tag}`,
    }).returning({ id: s.opsExpenseEntries.id });
    track(s.opsExpenseEntries, entry.id);
    const [link] = await db.insert(s.expenseAccountingSources).values({
      sourceKind: 'OPS', sourceId: entry.id, shipmentId: shipment.id, recordedById: staff.id,
      confirmedById: staff.id, confirmedAt: new Date(),
    }).returning({ id: s.expenseAccountingSources.id });
    track(s.expenseAccountingSources, link.id);
    entryIds.push(entry.id);
  }
  return { staffId: staff.id, shipmentId: shipment.id, entryIds };
}

async function mkAdminAndFund(): Promise<{ adminId: number; fundAccountId: number }> {
  const tag = `${suffix}-${cleanup.length}`;
  const [admin] = await db.insert(s.users).values({
    username: `s1476-kt-${tag}`, passwordHash: 't', role: Role.ADMIN, status: 'ACTIVE',
  }).returning({ id: s.users.id });
  track(s.users, admin.id);
  const [fundAccount] = await db.insert(s.treasuryAccounts).values({
    code: `S1476-CTY-${tag}`, name: `S1476 Quỹ công ty ${tag}`, type: 'BANK',
    fundCode: 'COMPANY', status: 'ACTIVE', createdBy: admin.id, updatedBy: admin.id,
  }).returning({ id: s.treasuryAccounts.id });
  track(s.treasuryAccounts, fundAccount.id);
  return { adminId: admin.id, fundAccountId: fundAccount.id };
}

function postVoucher(actorUserId: number, input: ExpenseVoucherInput) {
  return db.transaction((tx) => createExpenseVoucher(tx, { userId: actorUserId, role: Role.ADMIN }, input));
}

after(async () => {
  for (const { table, id } of cleanup) await db.delete(table).where(eq(table.id, id));
  await disconnectRedis();
});

describe('SIL-1476 — phiếu chi áp khoản trả vào nghĩa vụ nhân viên, chặn trả 2 lần', () => {
  test('QA story: trả bằng phiếu chi 29.371 → Còn phải hoàn ứng −94.376 → −65.005; refund −94.376 bị chặn, refund −65.005 tất toán đúng phần còn lại', async () => {
    const fx = await mkStaffWithExpenses([29_371, 65_005]);
    const { adminId, fundAccountId } = await mkAdminAndFund();

    // Trước khi trả: công ty còn nợ nhân viên đúng tổng chi phí đã duyệt.
    const before = await getSettlementEligibleStaffBalances(fx.staffId);
    const beforeRow = before.items.find((row) => row.forwarderId === fx.staffId);
    assert.equal(beforeRow?.outstanding, -94_376, 'báo cáo phải đọc vượt ứng −94.376 trước khi trả tiền mặt');
    assert.equal(beforeRow?.components.paidOut, 0);

    // Trả 29.371 bằng phiếu chi, áp đúng vào khoản chi thứ nhất.
    await postVoucher(adminId, {
      direction: 'OUT', treasuryAccountId: fundAccountId, valueDate: PAID_AT,
      physicalReference: `SIL1476-OUT-${suffix}`,
      entries: [{ sourceKind: 'OPS', sourceId: fx.entryIds[0], expectedVersion: 1, amount: 29_371 }],
    });

    // Khoản trả ÁP VÀO NGHĨA VỤ: còn phải hoàn ứng giảm đúng số đã trả.
    const afterPay = await getSettlementEligibleStaffBalances(fx.staffId);
    const afterPayRow = afterPay.items.find((row) => row.forwarderId === fx.staffId);
    assert.equal(afterPayRow?.outstanding, -65_005, 'tiền chi bù tiền mặt phải giảm nghĩa vụ: −94.376 → −65.005');
    assert.equal(afterPayRow?.components.paidOut, 29_371, 'phần trả tiền mặt phải lộ trong thành phần của dòng');

    // Chặn trả 2 lần: phiếu cho phần ĐÃ trả bằng tiền mặt bị từ chối.
    await assert.rejects(
      () => createAdvanceSettlement(fx.staffId, { advanceRequestIds: [], tripExpenseIds: [], refundAmount: -94_376 }),
      (error: Error) => {
        assert.match(error.message, /vượt quá số còn phải hoàn ứng/);
        assert.ok(error.message.includes('65.005'), `phải nêu số còn phải hoàn ứng: ${error.message}`);
        return true;
      },
    );

    // Phiếu cho đúng phần còn lại: claim BỎ phần đã trả tiền mặt.
    const settlement = await createAdvanceSettlement(fx.staffId, {
      advanceRequestIds: [], tripExpenseIds: [], refundAmount: -65_005,
    });
    assert.equal(settlement.status, 'RECORDED');
    const detail = await getAdvanceSettlement(settlement.id);
    const slices = (detail?.linkedExpenses ?? []).map((row) => Number(row.buyAmount));
    assert.equal(slices.length, 1, 'chỉ claim phần CHƯA trả bằng tiền mặt');
    assert.equal(slices[0], 65_005, 'khoản đã trả tiền mặt không được quyết toán lần hai');

    // Sau tất toán: đúng 0 — không còn số để "mồi" lập phiếu lần hai.
    const afterSettle = await getSettlementEligibleStaffBalances(fx.staffId);
    const afterRow = afterSettle.items.find((row) => row.forwarderId === fx.staffId);
    assert.equal(afterRow?.outstanding, 0);
    assert.equal(afterRow?.components.paidOut, 29_371);
    assert.equal(afterRow?.components.settled, -65_005);
  });
});
