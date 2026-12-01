// SIL-1487 (FIN-07, QA UAT 01/12) — breakdown "Tổng đã ứng (phiếu tạm ứng đã
// giải ngân)" phải hiện NGÀY GIẢI NGÂN TỪ NGUỒN cho từng dòng, khớp ngày + năm
// với Sổ quỹ và phiếu tạm ứng gốc. Repro QA: các dòng hiện 20/10/2001,
// 05/11/2001, 28/11/2001… trong khi Sổ quỹ + workbook quỹết toán ghi
// 29/11/2026; riêng dòng QA-R14-SSQA7-F lệch cả ngày (28/11 vs 29/11).
//
// Hai lớp lỗi cùng một biểu hiện:
//   1. String(Date).slice(0, 10) cho "Sat Nov 28" — frontend formatDate đọc
//      chuỗi không năm thành 28/11/2001.
//   2. timestamp() lưu wall UTC (drizzle toISOString) nhưng ngày hiển thị lấy
//      theo wall — lệch 1 ngày với các lịnh duyệt sau nửa đêm VN (ngày giao
//      nhận của Sổ quỹ = businessDateVN()).
// Luật: dòng đã giải ngân lấy value_date của dòng quỹ OUT đã POST (không tính
// đảo chiều); không có dòng quỹ / phiếu hoàn ứng (cấn trừ, không tiền mặt) lấy
// ngày lịch VN của approved_at ?? created_at, dựng NGAY ở SQL.
//
// Fixture shape mirrors sil1477-vendor-payment-fund-allocation.test.ts (real
// dev DB, tracked cleanup, unique suffix so no other suite can bleed in).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

import { db } from '../db';
import * as s from '../db/schema';
import { Role, TxnType } from '@tingting/shared';
import { disconnectRedis } from '../lib/redis';
import { getReconciliationReportDrillDown } from '../services/ops-reconciliation-report.service';

const suffix = `${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
type TrackedTable = PgTable & { id: PgColumn };
const cleanup: Array<{ table: TrackedTable; id: number }> = [];
function track(table: TrackedTable, id: number) {
  cleanup.unshift({ table, id });
}

const actor = { userId: 0, role: Role.ACCOUNTANT };

describe('SIL-1487 FIN-07 — ngày dòng breakdown = ngày giải ngân từ nguồn', () => {
  after(async () => {
    for (const { table, id } of cleanup) await db.delete(table).where(eq(table.id, id));
    await disconnectRedis();
  });

  test('dòng đã giải ngân lấy value_date Sổ quỹ; fallback / phiếu hoàn ứng lấy ngày lịch VN của approved_at — không bao giờ "Sat Nov 28"/2001', async () => {
    const [admin] = await db.insert(s.users).values({
      username: `s1487-adm-${suffix}`, passwordHash: 't', role: Role.ADMIN, status: 'ACTIVE',
    }).returning({ id: s.users.id });
    track(s.users, admin.id);
    const [staff] = await db.insert(s.users).values({
      username: `s1487-nv-${suffix}`, passwordHash: 't', role: Role.OPS, status: 'ACTIVE',
    }).returning({ id: s.users.id });
    track(s.users, staff.id);
    const [fund] = await db.insert(s.treasuryAccounts).values({
      code: `S1487-Q-${suffix}`, name: `S1487 Quỹ ${suffix}`, type: 'CASH',
      fundCode: 'TM', status: 'ACTIVE', createdBy: admin.id, updatedBy: admin.id,
    }).returning({ id: s.treasuryAccounts.id });
    track(s.treasuryAccounts, fund.id);

    // ── Dòng 1: duyệt sau nửa đêm VN (wall UTC 2026-11-28 17:30 = VN
    // 29/11 00:30 — đúng hình QA-R14-SSQA7-F), CÓ dòng quỹ giải ngân
    // value_date 2026-11-29 → ngày hiển thị phải là 2026-11-29. ──
    const [funded] = await db.insert(s.advanceRequests).values({
      requesterId: staff.id, amount: '50000',
      reason: `S1487 unused-advance probe ${suffix}`, status: 'RECORDED',
      approvedBy: admin.id, approvedAt: new Date('2026-11-28T17:30:00Z'),
    }).returning({ id: s.advanceRequests.id });
    track(s.advanceRequests, funded.id);
    const [ledgerRow] = await db.insert(s.ledger).values({
      txnType: TxnType.OPS_ADVANCE, txnId: funded.id,
      entityType: 'FORWARDER', entityId: staff.id,
      credit: '0', debit: '50000', balance: '50000',
      note: `S1487 giải ngân ${suffix}`,
    }).returning({ id: s.ledger.id });
    track(s.ledger, ledgerRow.id);
    const [movement] = await db.insert(s.treasuryMovements).values({
      treasuryAccountId: fund.id, direction: 'OUT', amount: '50000',
      valueDate: '2026-11-29', status: 'POSTED', ledgerEntryId: ledgerRow.id,
      sourceVersion: 1, paymentContractVersion: 1,
      physicalReference: `S1487-TU-${suffix}`, createdBy: admin.id,
    }).returning({ id: s.treasuryMovements.id });
    track(s.treasuryMovements, movement.id);

    // ── Dòng 2: không có dòng quỹ, approved_at wall 2026-11-05 10:00 →
    // fallback ngày lịch VN 2026-11-05 (cũ: "Wed Nov 05" → 05/11/2001). ──
    const [plain] = await db.insert(s.advanceRequests).values({
      requesterId: staff.id, amount: '320000',
      reason: `S1487 tam ung thuong ${suffix}`, status: 'RECORDED',
      approvedBy: admin.id, approvedAt: new Date('2026-11-05T03:00:00Z'),
    }).returning({ id: s.advanceRequests.id });
    track(s.advanceRequests, plain.id);

    // ── Dòng 3: không dòng quỹ, approved_at wall 2026-11-28 17:30 → fallback
    // cũng phải qua ngày lịch VN 2026-11-29 (không được đứng ở 28/11). ──
    const [boundary] = await db.insert(s.advanceRequests).values({
      requesterId: staff.id, amount: '1000',
      reason: `S1487 canh bien ${suffix}`, status: 'RECORDED',
      approvedBy: admin.id, approvedAt: new Date('2026-11-28T17:30:00Z'),
    }).returning({ id: s.advanceRequests.id });
    track(s.advanceRequests, boundary.id);

    // ── Phiếu hoàn ứng (cấn trừ, không có dòng quỹ): cùng luật ngày. ──
    const [settled] = await db.insert(s.advanceSettlements).values({
      code: `PT-${suffix.slice(0, 14)}A`, forwarderId: staff.id,
      totalExpenseAmount: '0', refundAmount: '23210000', status: 'RECORDED',
      approvedBy: admin.id, approvedAt: new Date('2026-11-20T03:00:00Z'),
    }).returning({ id: s.advanceSettlements.id });
    track(s.advanceSettlements, settled.id);
    const [settledEdge] = await db.insert(s.advanceSettlements).values({
      code: `PT-${suffix.slice(0, 14)}B`, forwarderId: staff.id,
      totalExpenseAmount: '0', refundAmount: '5000', status: 'RECORDED',
      approvedBy: admin.id, approvedAt: new Date('2026-11-28T17:30:00Z'),
    }).returning({ id: s.advanceSettlements.id });
    track(s.advanceSettlements, settledEdge.id);

    // ── Nhánh scoped LOT_ALLOCATION: phân bổ dòng 1 vào một đợt → ngày dòng
    // phân bổ cũng lấy value_date giải ngân. ──
    const [lot] = await db.insert(s.expenseReconciliations).values({
      code: `DOT-S1487-${suffix}`, opsUserId: staff.id,
      from: '2026-11-01', to: '2026-11-30', amount: '50000', advanceAmount: '50000',
      createdById: admin.id,
    }).returning({ id: s.expenseReconciliations.id });
    track(s.expenseReconciliations, lot.id);
    const [allocation] = await db.insert(s.expenseReconciliationAdvances).values({
      reconciliationId: lot.id, advanceRequestId: funded.id, amount: '50000',
    }).returning({ id: s.expenseReconciliationAdvances.id });
    track(s.expenseReconciliationAdvances, allocation.id);

    const drill = await getReconciliationReportDrillDown(actor, { opsUserId: staff.id });
    const byId = new Map(drill.groups.recorded.items.map((item) => [item.id, item]));

    const fundedRow = byId.get(funded.id);
    assert.ok(fundedRow, 'dòng đã giải ngân phải có trong Tổng đã ứng');
    assert.equal(fundedRow.date, '2026-11-29',
      'ngày giải ngân từ nguồn (value_date Sổ quỹ) — khớp Treasury 29/11/2026, không phải 28/11');

    const plainRow = byId.get(plain.id);
    assert.ok(plainRow);
    assert.equal(plainRow.date, '2026-11-05', 'fallback approved_at là ngày lịch VN YYYY-MM-DD');

    const boundaryRow = byId.get(boundary.id);
    assert.ok(boundaryRow);
    assert.equal(boundaryRow.date, '2026-11-29',
      'fallback sau nửa đêm VN cũng phải qua ngày — không đứng ở 28/11');

    for (const item of drill.groups.recorded.items) {
      assert.match(item.date ?? '', /^\d{4}-\d{2}-\d{2}$/,
        `date phải là YYYY-MM-DD, không phải mảnh Date toString (${item.date})`);
    }

    const settledById = new Map(drill.groups.settled.items.map((item) => [item.id, item]));
    assert.equal(settledById.get(settled.id)?.date, '2026-11-20');
    assert.equal(settledById.get(settledEdge.id)?.date, '2026-11-29',
      'phiếu hoàn ứng cũng lấy ngày lịch VN — không 2001, không lệch ngày');

    const scoped = await getReconciliationReportDrillDown(actor, { opsUserId: staff.id, reconciliationId: lot.id });
    assert.equal(scoped.law, 'LOT_ALLOCATION');
    const allocatedRow = scoped.groups.recorded.items.find((item) => item.id === allocation.id);
    assert.ok(allocatedRow, 'dòng phân bổ đợt phải render');
    assert.equal(allocatedRow.date, '2026-11-29',
      'dòng phân bổ trong đợt lấy cùng ngày giải ngân từ nguồn');
  });
});
