// SIL-1420 (QA F31 #12673, re-bounce 30/11 on a795bca4) — the phiếu hoàn ứng
// VƯỢT ỨNG must tell the SAME story as Báo cáo hoàn ứng for the same person:
//
//   expense 24.329 → report 'Công ty trả thêm phần chi vượt ứng −24.329'
//   new expense 19.319 → −43.648
//   phiếu (balance-only chi-bù, refundAmount −43.648) recorded → report 0
//   Hoàn tác → balance restored to −43.648
//
// The DEFECT QA re-failed: the phiếu LIST/API read 'Hoàn lại tạm ứng' with
// 'Tổng chi phí 0 ₫' and no expense linkage. The law now:
//   • chi-bù phiếu cân đối số dư carries its constituting expenses (frozen
//     slices of the staff's confirmed employee-paid entries — the report's
//     ĐNTT population) from creation on;
//   • every read derives its expense total (|refund|) — legacy rows
//     (RECORDED and REVERSED) self-heal the total and the direction with no
//     data migration; their links were never stored and are not
//     retro-derivable, so those render the direction chip instead;
//   • the surplus limb (refund > 0, 'Hoàn lại tạm ứng') is untouched:
//     totalExpenseAmount stays 0, no links;
//   • Hoàn tác keeps restoring the balance exactly — the stored columns and
//     the ledger netting are untouched by this fix.
// Fixture shape mirrors sil1100/sil911 (real dev DB, tracked cleanup).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

import { db } from '../db';
import * as s from '../db/schema';
import { Role } from '@tingting/shared';
import { disconnectRedis } from '../lib/redis';
import {
  createAdvanceSettlement,
  getAdvanceSettlement,
  listAdvanceSettlements,
} from '../services/advance-settlement.service';
import {
  balanceOnlyOverspendExpenseTotal,
  getSettlementEligibleStaffBalances,
  isBalanceOnlyOverspendSettlement,
} from '../services/advance-shared.service';
import { requestAdvanceSettlementReversal } from '../services/advance-settlement-reversal.service';
import { autoApplyGovernanceAction } from '../services/adjustment-governance.service';

// listAdvanceSettlements enriches rows with `linkedExpenses` at runtime
// (SIL-1420 law: the LIST must carry the constituting expenses) but its
// inferred return type omits the prop — test-side widening only, no
// app-code change.
const withListLinks = <T extends { id: number }>(row: T | undefined) =>
  row as (T & { linkedExpenses?: Array<{ buyAmount: string | number }> }) | undefined;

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

/** The QA repro's expense side: confirmed employee-paid ops entries (the
 *  report's ĐNTT population) with NO advance at all — a pure overspend. */
async function mkStaffWithExpenses(amounts: number[]): Promise<StaffFixture> {
  const tag = `${suffix}-${cleanup.length}`;
  const [staff] = await db.insert(s.users).values({
    username: `s1420-ops-${tag}`, passwordHash: 't', role: Role.OPS, status: 'ACTIVE',
    fullName: `S1420 Staff ${tag}`,
  }).returning({ id: s.users.id });
  track(s.users, staff.id);
  const [customer] = await db.insert(s.customers).values({ name: `S1420 customer ${tag}` })
    .returning({ id: s.customers.id });
  track(s.customers, customer.id);
  const [route] = await db.insert(s.routes).values({ name: `S1420 route ${tag}` }).returning({ id: s.routes.id });
  track(s.routes, route.id);
  const [shipment] = await db.insert(s.shipments).values({
    customerId: customer.id, routeId: route.id, cargoMode: 'FCL', status: 'DISPATCHED', expectedDeliveryDate: PAID_AT,
  }).returning({ id: s.shipments.id });
  track(s.shipments, shipment.id);
  const entryIds: number[] = [];
  for (const amount of amounts) {
    const [entry] = await db.insert(s.opsExpenseEntries).values({
      shipmentId: shipment.id, expenseTypeCode: `S1420_PROBE_${amount}`, amount: String(amount),
      paidById: staff.id, paidAt: PAID_AT, approvalStatus: 'RECORDED',
      payerKind: 'USER', costGroup: 'OPS_REGULAR', feeName: `Chi vượt ứng ${amount} ${tag}`,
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

function expenseSum(rows: Array<{ buyAmount: string | number }>): number {
  return rows.reduce((sum, row) => sum + Number(row.buyAmount), 0);
}

after(async () => {
  for (const { table, id } of cleanup) await db.delete(table).where(eq(table.id, id));
  await disconnectRedis();
});

describe('SIL-1420 — chi-bù phiếu hoàn ứng kể cùng chuyện với Báo cáo hoàn ứng', () => {
  test('QA chain: 24.329 + 19.319 → phiếu −43.648 mang ĐỦ 2 khoản chi, Tổng chi phí 43.648 (không còn 0₫)', async () => {
    const fx = await mkStaffWithExpenses([24_329, 19_319]);
    // Before the phiếu: the report says the company owes the staff −43.648
    // (recorded 0, ĐNTT 43.648, returned 0, settled 0).
    const before = await getSettlementEligibleStaffBalances(fx.staffId);
    const beforeRow = before.items.find(row => row.forwarderId === fx.staffId);
    assert.equal(beforeRow?.outstanding, -43_648, 'báo cáo phải đọc vượt ứng −43.648 trước khi lập phiếu');

    const settlement = await createAdvanceSettlement(fx.staffId, {
      advanceRequestIds: [],
      tripExpenseIds: [],
      refundAmount: -43_648,
    });
    assert.equal(settlement.status, 'RECORDED');
    // The law: the phiếu's own expense story is REAL — never 'Tổng chi phí 0 ₫'.
    assert.equal(Number(settlement.totalExpenseAmount), 43_648);
    assert.equal(settlement.linkedExpenses?.length, 2);
    assert.equal(expenseSum(settlement.linkedExpenses ?? []), 43_648);
    const slices = (settlement.linkedExpenses ?? []).map(row => Number(row.buyAmount)).sort((a, b) => b - a);
    assert.deepEqual(slices, [24_329, 19_319], 'mỗi khoản chi góp đúng phần của mình vào số vượt ứng');

    // Detail + LIST tell the same story (the surface QA re-failed on).
    const detail = await getAdvanceSettlement(settlement.id);
    assert.equal(Number(detail?.totalExpenseAmount), 43_648);
    assert.equal(detail?.linkedExpenses?.length, 2);
    const list = await listAdvanceSettlements({ forwarderId: fx.staffId });
    const listed = withListLinks(list.find(row => row.id === settlement.id));
    assert.ok(listed, 'phiếu phải nằm trong danh sách phiếu hoàn ứng');
    assert.equal(Number(listed?.totalExpenseAmount), 43_648);
    assert.ok((listed?.linkedExpenses?.length ?? 0) > 0, 'list phải mang linkedExpenses');

    // After the phiếu: report reads 0 — SAME person, SAME story (−43.648
    // settled by the phiếu's signed refund).
    const afterRecord = await getSettlementEligibleStaffBalances(fx.staffId);
    assert.equal(afterRecord.items.find(row => row.forwarderId === fx.staffId)?.outstanding, 0);
  });

  test('Hoàn tác khôi phục số dư đúng như trước (−43.648) và phiếu REVERSED vẫn hiện đúng hướng tiền', async () => {
    const fx = await mkStaffWithExpenses([24_329]);
    const settlement = await createAdvanceSettlement(fx.staffId, {
      advanceRequestIds: [], tripExpenseIds: [], refundAmount: -24_329,
    });
    const admin = await db.insert(s.users).values({
      username: `s1420-kt-${suffix}-${cleanup.length}`, passwordHash: 't', role: Role.ADMIN, status: 'ACTIVE',
    }).returning({ id: s.users.id });
    track(s.users, admin[0].id);

    await db.transaction(async (tx) => {
      await autoApplyGovernanceAction({
        make: (inner) => requestAdvanceSettlementReversal({
          settlementId: settlement.id,
          expectedVersion: settlement.version,
          reason: `SIL-1420 undo ${suffix}`,
          makerId: admin[0].id,
          makerRole: Role.ADMIN,
          transaction: inner,
        }),
        actorId: admin[0].id,
        actorRole: Role.ADMIN,
        transaction: tx,
      });
    });

    const [reversed] = await db.select().from(s.advanceSettlements).where(eq(s.advanceSettlements.id, settlement.id));
    assert.equal(reversed?.status, 'REVERSED');
    // Balance restored EXACTLY — the report goes back to the pre-phiếu overspend.
    const afterUndo = await getSettlementEligibleStaffBalances(fx.staffId);
    assert.equal(afterUndo.items.find(row => row.forwarderId === fx.staffId)?.outstanding, -24_329);
    // The REVERSED row still renders its own content: direction + real total
    // (never 'Hoàn lại tạm ứng −X' with 'Tổng chi phí 0 ₫').
    const list = await listAdvanceSettlements({ forwarderId: fx.staffId });
    const listed = withListLinks(list.find(row => row.id === settlement.id));
    assert.equal(Number(listed?.totalExpenseAmount), 24_329);
    assert.equal(Number(listed?.refundAmount), -24_329);
    // Slices release through the status: a fresh chi-bù phiếu re-claims them.
    const reclaimed = await createAdvanceSettlement(fx.staffId, {
      advanceRequestIds: [], tripExpenseIds: [], refundAmount: -24_329,
    });
    assert.equal(reclaimed.linkedExpenses?.length, 1);
    assert.equal(expenseSum(reclaimed.linkedExpenses ?? []), 24_329);
  });

  test('Liên kết là một lần chi: hai phiếu chi-bù liên tiếp không ghi đè phần nhau', async () => {
    const fx = await mkStaffWithExpenses([10_000]);
    const first = await createAdvanceSettlement(fx.staffId, {
      advanceRequestIds: [], tripExpenseIds: [], refundAmount: -4_000,
    });
    assert.equal(expenseSum(first.linkedExpenses ?? []), 4_000);
    const second = await createAdvanceSettlement(fx.staffId, {
      advanceRequestIds: [], tripExpenseIds: [], refundAmount: -5_000,
    });
    assert.equal(expenseSum(second.linkedExpenses ?? []), 5_000);
    const firstSlice = Number(first.linkedExpenses?.[0]?.buyAmount);
    const secondSlice = Number(second.linkedExpenses?.[0]?.buyAmount);
    assert.equal(firstSlice + secondSlice, 9_000, 'hai phiếu chia đúng 9.000 của khoản chi 10.000');
  });

  test('nhánh dư tạm ứng KHÔNG đổi: phiếu hoàn lại giữ Tổng chi phí 0₫, không có khoản chi (F31 nhánh THU)', async () => {
    const tag = `${suffix}-${cleanup.length}`;
    const [staff] = await db.insert(s.users).values({
      username: `s1420-du-${tag}`, passwordHash: 't', role: Role.OPS, status: 'ACTIVE',
      fullName: `S1420 Du ${tag}`,
    }).returning({ id: s.users.id });
    track(s.users, staff.id);
    const [request] = await db.insert(s.advanceRequests).values({
      requesterId: staff.id, amount: '100000', reason: `S1420 tạm ứng dư ${tag}`, status: 'RECORDED',
    }).returning({ id: s.advanceRequests.id });
    track(s.advanceRequests, request.id);

    const settlement = await createAdvanceSettlement(staff.id, {
      advanceRequestIds: [], tripExpenseIds: [], refundAmount: 100_000,
    });
    assert.equal(settlement.totalExpenseAmount, '0', 'phiếu hoàn lại không bị gắn Tổng chi phí)');
    assert.equal(settlement.linkedExpenses?.length ?? 0, 0);
    const list = await listAdvanceSettlements({ forwarderId: staff.id });
    const listed = withListLinks(list.find(row => row.id === settlement.id));
    assert.equal(listed?.totalExpenseAmount, '0');
    assert.equal((listed?.linkedExpenses?.length ?? 0), 0);
    // Balance reconciles: the surplus phiếu settles the staff's +100.000.
    const balances = await getSettlementEligibleStaffBalances(staff.id);
    assert.equal(balances.items.find(row => row.forwarderId === staff.id)?.outstanding, 0);
  });

  test('phiếu CŨ không có liên kết (pre-migration): tự lành Tổng chi phí theo |refund| trên list + detail, không cần migrate', async () => {
    const tag = `${suffix}-${cleanup.length}`;
    const [staff] = await db.insert(s.users).values({
      username: `s1420-legacy-${tag}`, passwordHash: 't', role: Role.OPS, status: 'ACTIVE',
    }).returning({ id: s.users.id });
    track(s.users, staff.id);
    const [legacy] = await db.insert(s.advanceSettlements).values({
      code: `PT-Z${Math.random().toString(36).slice(2, 10)}`,
      forwarderId: staff.id,
      totalExpenseAmount: '0',
      refundAmount: '-24329',
      status: 'REVERSED',
    }).returning({ id: s.advanceSettlements.id, version: s.advanceSettlements.version });
    track(s.advanceSettlements, legacy!.id);

    const list = await listAdvanceSettlements({ forwarderId: staff.id });
    const listed = withListLinks(list.find(row => row.id === legacy!.id));
    assert.equal(Number(listed?.totalExpenseAmount), 24_329, 'tổng chi phí tự lành theo |refund|');
    assert.equal(listed?.linkedExpenses?.length ?? 0, 0, 'liên kết cũ không thể dựng lại — chip hướng tiền thay thế');
    const detail = await getAdvanceSettlement(legacy!.id);
    assert.equal(Number(detail?.totalExpenseAmount), 24_329);
  });
});

describe('SIL-1420 — pure law pins (no DB)', () => {
  test('isBalanceOnlyOverspendSettlement: chỉ refund ÂM + không tạm ứng + không khoản chi', () => {
    assert.equal(isBalanceOnlyOverspendSettlement({ refundAmount: '-43648' }, [], []), true);
    assert.equal(isBalanceOnlyOverspendSettlement({ refundAmount: '-43648' }, undefined, undefined), true);
    assert.equal(isBalanceOnlyOverspendSettlement({ refundAmount: '43648' }, [], []), false, 'hoàn lại dương là nhánh THU');
    assert.equal(isBalanceOnlyOverspendSettlement({ refundAmount: '-43648' }, [{ id: 1 }], []), false);
    assert.equal(isBalanceOnlyOverspendSettlement({ refundAmount: '-43648' }, [], [{ id: 1 }]), false);
    assert.equal(isBalanceOnlyOverspendSettlement({ refundAmount: '0' }, [], []), false);
  });

  test('balanceOnlyOverspendExpenseTotal: độ lớn vượt ứng', () => {
    assert.equal(balanceOnlyOverspendExpenseTotal('-43648'), 43_648);
    assert.equal(balanceOnlyOverspendExpenseTotal(-24_329), 24_329);
  });
});
