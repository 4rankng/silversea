// SIL-1477 (FIN-03, QA UAT 01/12) — trả NCC phải BẮT quỹ chi, áp thanh toán
// vào chi phí được chọn và ghi ĐÚNG một dòng Sổ quỹ. Repro QA: Ghi thanh toán
// NCC (QA-DEC01-COMPANY-PAY-38157) đóng AP về 0 ₫ nhưng chi phí vẫn "Ghi nợ"
// sau reload, Sổ quỹ/XLSX không có dòng mới, form không có ô quỹ chi/phân bổ.
//
// Luật (Folio ch.6): mỗi phiếu thu/chi gắn đúng một nguồn — thiếu quỹ/ngày/
// mã giao dịch thực tế thì không có dòng Sổ quỹ, phải bị từ chối TRƯỚC khi
// ghi; "Số đã thu và đã trả bằng tổng phân bổ"; chỉ các khoản chi được chọn
// chuyển "Đã trả", phần còn dư giữ nguyên "Ghi nợ".
// Fixture shape mirrors sil1476-ops-cash-paid-obligation.test.ts (real dev
// DB, tracked cleanup, unique suffix so no other suite can bleed in).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

import { db } from '../db';
import * as s from '../db/schema';
import { Role } from '@tingting/shared';
import { disconnectRedis } from '../lib/redis';
import {
  applyVendorPaymentGovernanceAction,
  requestVendorPaymentGovernance,
} from '../services/financial.service';
import { applyDirectMoneyGovernanceAction } from '../services/governance-transition.service';
import { autoApplyGovernanceAction } from '../services/adjustment-governance.service';

const suffix = `${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
const PAY_DATE = '2026-12-01';
type TrackedTable = PgTable & { id: PgColumn };
const cleanup: Array<{ table: TrackedTable; id: number }> = [];
function track(table: TrackedTable, id: number) {
  cleanup.unshift({ table, id });
}

interface VendorFixture {
  adminId: number;
  supplierId: number;
  fundAccountId: number;
  expenseIds: number[];
}

async function mkVendorWithExpenses(amounts: number[]): Promise<VendorFixture> {
  const tag = `${suffix}-${cleanup.length}`;
  const [admin] = await db.insert(s.users).values({
    username: `s1477-kt-${tag}`, passwordHash: 't', role: Role.ADMIN, status: 'ACTIVE',
  }).returning({ id: s.users.id });
  track(s.users, admin.id);
  const [supplier] = await db.insert(s.suppliers).values({ name: `S1477 Supplier ${tag}` })
    .returning({ id: s.suppliers.id });
  track(s.suppliers, supplier.id);
  const [category] = await db.insert(s.expenseCategories).values({ name: `S1477 Sửa chữa ${tag}` })
    .returning({ id: s.expenseCategories.id });
  track(s.expenseCategories, category.id);
  const [fundAccount] = await db.insert(s.treasuryAccounts).values({
    code: `S1477-CTY-${tag}`, name: `S1477 Quỹ công ty ${tag}`, type: 'BANK',
    fundCode: 'COMPANY', status: 'ACTIVE', createdBy: admin.id, updatedBy: admin.id,
  }).returning({ id: s.treasuryAccounts.id });
  track(s.treasuryAccounts, fundAccount.id);
  const expenseIds: number[] = [];
  for (const amount of amounts) {
    const [expense] = await db.insert(s.expenses).values({
      expenseDate: PAY_DATE, supplierId: supplier.id, categoryId: category.id,
      amount: String(amount), paymentStatus: 'UNPAID', approvalStatus: 'RECORDED',
      note: `S1477 chi phí ${amount} ${tag}`,
    }).returning({ id: s.expenses.id });
    track(s.expenses, expense.id);
    expenseIds.push(expense.id);
  }
  return { adminId: admin.id, supplierId: supplier.id, fundAccountId: fundAccount.id, expenseIds };
}

async function pay(fx: VendorFixture, payment: {
  amount: number;
  receiptId: string;
  physicalReference: string;
  allocations?: Array<{ expenseId: number; amount: number }>;
  treasuryAccountId?: number;
}) {
  return db.transaction((tx) => autoApplyGovernanceAction({
    make: (inner) => requestVendorPaymentGovernance({
      payment: {
        supplierId: fx.supplierId,
        receiptId: payment.receiptId,
        amount: String(payment.amount),
        date: PAY_DATE,
        confirmOverpay: true,
        treasuryAccountId: payment.treasuryAccountId,
        valueDate: payment.treasuryAccountId ? PAY_DATE : undefined,
        physicalReference: payment.physicalReference,
        allocations: payment.allocations,
      },
      makerId: fx.adminId,
      makerRole: Role.ADMIN,
      transaction: inner,
    }),
    apply: applyDirectMoneyGovernanceAction,
    actorId: fx.adminId,
    actorRole: Role.ADMIN,
    transaction: tx,
  }));
}

after(async () => {
  for (const { table, id } of cleanup) await db.delete(table).where(eq(table.id, id));
  await disconnectRedis();
});

describe('SIL-1477 — trả NCC: bắt quỹ chi, phân bổ vào chi phí, đúng 1 dòng Sổ quỹ', () => {
  test('QA story: thiếu quỹ bị từ chối; có quỹ + phân bổ → 1 dòng Sổ quỹ, chi phí chọn chuyển Đã trả, phần dư giữ Ghi nợ', async () => {
    const fx = await mkVendorWithExpenses([38_157, 20_000]);

    // Thiếu nguồn quỹ: không có dòng Sổ quỹ nào được ghi — từ chối trước.
    await assert.rejects(
      () => pay(fx, { amount: 38_157, receiptId: `QA-DEC01-COMPANY-PAY-${suffix}`, physicalReference: `S1477-NOFUND-${suffix}` }),
      (error: Error) => {
        assert.match(error.message, /Chọn quỹ, ngày và mã giao dịch thực tế/);
        return true;
      },
    );

    // Đủ quỹ + phân bổ đúng khoản chi thứ nhất.
    await pay(fx, {
      amount: 38_157,
      receiptId: `QA-DEC01-COMPANY-PAY-${suffix}`,
      physicalReference: `S1477-OUT-${suffix}`,
      treasuryAccountId: fx.fundAccountId,
      allocations: [{ expenseId: fx.expenseIds[0], amount: 38_157 }],
    });

    // ĐÚNG một dòng Sổ quỹ cho khoản chi.
    const movements = await db.select({ id: s.treasuryMovements.id })
      .from(s.treasuryMovements)
      .where(eq(s.treasuryMovements.physicalReference, `S1477-OUT-${suffix}`));
    assert.equal(movements.length, 1, 'khoản chi phải ghi đúng một dòng Sổ quỹ');

    // Khoản chi được chọn chuyển "Đã trả"; khoản chưa chọn giữ "Ghi nợ".
    const [paidExpense] = await db.select().from(s.expenses).where(eq(s.expenses.id, fx.expenseIds[0]));
    assert.equal(paidExpense.paymentStatus, 'PAID', 'khoản chi được chọn phải chuyển Đã trả');
    assert.ok(paidExpense.settledByPaymentId != null, 'đã trả phải gắn mã thanh toán');
    const [openExpense] = await db.select().from(s.expenses).where(eq(s.expenses.id, fx.expenseIds[1]));
    assert.equal(openExpense.paymentStatus, 'UNPAID', 'khoản chưa chọn giữ Ghi nợ');

    // Thanh toán MỘT PHẦN cho khoản thứ hai: phân bổ 10.000/20.000 → chưa đủ
    // để chuyển Đã trả — phần còn dư giữ nguyên Ghi nợ.
    await pay(fx, {
      amount: 10_000,
      receiptId: `QA-DEC01-PARTIAL-${suffix}`,
      physicalReference: `S1477-OUT2-${suffix}`,
      treasuryAccountId: fx.fundAccountId,
      allocations: [{ expenseId: fx.expenseIds[1], amount: 10_000 }],
    });
    const [partialExpense] = await db.select().from(s.expenses).where(eq(s.expenses.id, fx.expenseIds[1]));
    assert.equal(partialExpense.paymentStatus, 'UNPAID', 'thanh toán một phần: phần còn dư giữ nguyên Ghi nợ');
    const partialMovements = await db.select({ id: s.treasuryMovements.id })
      .from(s.treasuryMovements)
      .where(eq(s.treasuryMovements.physicalReference, `S1477-OUT2-${suffix}`));
    assert.equal(partialMovements.length, 1, 'khoản thanh toán một phần cũng đúng một dòng Sổ quỹ');
  });
});
