/**
 * Shared validation logic for advance settlements.
 * Used by both preview (settlement-export.service) and create (advance.service)
 * to avoid duplication and ensure consistent error messages.
 */
import { db } from '../db';
import { acquireAdvisoryLocks, lockKeys } from './advisory-lock.service';
import { getAdvanceFundedAmounts } from './advance-funding.service';
import { getAdvanceConsumedAmounts } from './advance-consumption.service';
import * as s from '../db/schema';
import { eq, and, inArray, notInArray, isNull, isNotNull, ne, sql } from 'drizzle-orm';

/** Minimal type that accepts both `db` and `tx` (transaction). */
type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** SIL-1476 — trip expense ids already settled with real cash (their
 *  expenseAccountingSources link carries FORWARDER OUT RECORDED allocations).
 *  A cash-paid expense must never be claimed again by a phiếu hoàn ứng —
 *  the settlement validator and both pickers read this one set. */
export async function getCashPaidTripExpenseIds(dbOrTx: DbOrTx): Promise<Set<number>> {
  const rows = await dbOrTx.select({ tripExpenseId: s.expenseAccountingSources.linkedTripExpenseId })
    .from(s.expenseCashAllocations)
    .innerJoin(s.expenseCashVouchers, eq(s.expenseCashVouchers.id, s.expenseCashAllocations.voucherId))
    .innerJoin(s.treasuryMovements, eq(s.treasuryMovements.id, s.expenseCashVouchers.treasuryMovementId))
    .innerJoin(s.expenseAccountingSources, eq(s.expenseAccountingSources.id, s.expenseCashAllocations.expenseAccountingSourceId))
    .where(and(
      eq(s.expenseCashVouchers.status, 'RECORDED'),
      eq(s.treasuryMovements.direction, 'OUT'),
      isNotNull(s.expenseAccountingSources.linkedTripExpenseId),
    ));
  return new Set(rows.flatMap((row) => (row.tripExpenseId != null ? [row.tripExpenseId] : [])));
}

// ─── Error class ────────────────────────────────────────────────────────────

export class AdvanceError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'AdvanceError';
  }
}

// ─── Shared validation ──────────────────────────────────────────────────────

export interface ValidatedSettlementInputs {
  advanceRequests: typeof s.advanceRequests.$inferSelect[];
  tripExpenses: typeof s.tripExpenses.$inferSelect[];
}

export async function assertCurrentForwarderExpenseAssignments(opts: {
  dbOrTx: DbOrTx;
  forwarderId: number;
  tripExpenseIds: number[];
  lock?: 'share' | 'update';
}): Promise<void> {
  const { dbOrTx, forwarderId, tripExpenseIds, lock = 'share' } = opts;
  if (tripExpenseIds.length === 0) return;
  const uniqueExpenseIds = [...new Set(tripExpenseIds)];
  const currentAssignments = await dbOrTx.select({
    tripExpenseId: s.tripExpenses.id,
  })
    .from(s.tripExpenses)
    .innerJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
    .innerJoin(s.userShipmentLinks, and(
      eq(s.userShipmentLinks.shipmentId, s.trips.shipmentId),
      eq(s.userShipmentLinks.userId, forwarderId),
    ))
    .where(inArray(s.tripExpenses.id, uniqueExpenseIds))
    .for(lock, { of: s.userShipmentLinks });
  const assignedExpenseIds = new Set(currentAssignments.map((row) => row.tripExpenseId));
  const unassignedExpenseId = uniqueExpenseIds.find((id) => !assignedExpenseIds.has(id));
  if (unassignedExpenseId !== undefined) {
    throw new AdvanceError(400, 'Chi phí đã chọn không còn thuộc lô hàng được giao');
  }
}

/**
 * Validate advance requests and trip expenses for a settlement.
 * Works with both `db` (preview) and `tx` (create inside transaction).
 *
 * When `checkAlreadyLinked` is true (create path), also verifies that
 * none of the resources are already committed to another non-rejected settlement.
 */
export async function validateSettlementInputs(opts: {
  dbOrTx: DbOrTx;
  forwarderId: number;
  advanceRequestIds: number[];
  tripExpenseIds?: number[];
  checkAlreadyLinked?: boolean;
  excludeSettlementId?: number;
  requireCurrentAssignment?: boolean;
}): Promise<{ advanceRequests: typeof s.advanceRequests.$inferSelect[]; tripExpenses: typeof s.tripExpenses.$inferSelect[] }> {
  const {
    dbOrTx,
    forwarderId,
    advanceRequestIds,
    tripExpenseIds,
    checkAlreadyLinked,
    excludeSettlementId,
    requireCurrentAssignment = false,
  } = opts;

  // Serialize eligibility checks for the same business resources. Active-link
  // uniqueness spans a link table and settlement status, so PostgreSQL cannot
  // express it as a simple partial unique index.
  if (checkAlreadyLinked) {
    await acquireAdvisoryLocks(dbOrTx, [
      ...[...new Set(advanceRequestIds)].map(lockKeys.advance),
      ...[...new Set(tripExpenseIds ?? [])].map(lockKeys.expense),
    ]);
  }

  // 1. Validate advance requests exist (when provided)
  let requests: typeof s.advanceRequests.$inferSelect[] = [];
  if (advanceRequestIds.length > 0) {
    requests = await dbOrTx.select()
      .from(s.advanceRequests)
      .where(inArray(s.advanceRequests.id, advanceRequestIds));

    if (requests.length !== advanceRequestIds.length) {
      throw new AdvanceError(400, 'Một hoặc nhiều yêu cầu tạm ứng không tồn tại');
    }

    for (const req of requests) {
      if (req.requesterId !== forwarderId) {
        throw new AdvanceError(400, 'Yêu cầu tạm ứng đã chọn không thuộc về bạn');
      }
      if (req.status !== 'RECORDED') {
        throw new AdvanceError(400, 'Tạm ứng đã chọn chưa được ghi nhận');
      }
    }

    // 2. Check already-linked advance requests (create only)
    if (checkAlreadyLinked) {
      const consumed = await getAdvanceConsumedAmounts(dbOrTx, advanceRequestIds, excludeSettlementId);
      const used = advanceRequestIds.filter(id => (consumed.get(id) ?? 0) > 0);
      if (used.length) throw new AdvanceError(409, `Yêu cầu tạm ứng đã được phân bổ cho đợt khác: ${used.join(', ')}`);
    }

    const funded = await getAdvanceFundedAmounts(dbOrTx, advanceRequestIds);
    if (requests.some(request => (funded.get(request.id) ?? 0) < Number(request.amount))) {
      throw new AdvanceError(409, 'Tạm ứng chưa có đủ giao dịch quỹ xác nhận tiền thực giao.');
    }
  }

  // 3. Validate trip expenses (if provided)
  let expenseRows: typeof s.tripExpenses.$inferSelect[] = [];
  if (tripExpenseIds && tripExpenseIds.length > 0) {
    expenseRows = await dbOrTx.select()
      .from(s.tripExpenses)
      .where(inArray(s.tripExpenses.id, tripExpenseIds));

    if (expenseRows.length !== tripExpenseIds.length) {
      throw new AdvanceError(400, 'Một hoặc nhiều chi phí không tồn tại');
    }

    if (requireCurrentAssignment) {
      await assertCurrentForwarderExpenseAssignments({
        dbOrTx,
        forwarderId,
        tripExpenseIds,
        lock: checkAlreadyLinked ? 'update' : 'share',
      });
    }

    for (const exp of expenseRows) {
      if (exp.forwarderId !== forwarderId) {
        throw new AdvanceError(400, 'Chi phí đã chọn không thuộc về bạn');
      }
      if (!['RECORDED', 'APPROVED'].includes(exp.approvalStatus)) {
        throw new AdvanceError(400, 'Chi phí đã chọn chưa được ghi nhận đầy đủ hoặc đã hủy');
      }
      const scopeWhere = exp.tripContainerId == null
        ? and(eq(s.tripExpenseCompletionScopes.tripId, exp.tripId), isNull(s.tripExpenseCompletionScopes.tripContainerId))
        : eq(s.tripExpenseCompletionScopes.tripContainerId, exp.tripContainerId);
      const [scope] = await dbOrTx.select({ status: s.tripExpenseCompletionScopes.status })
        .from(s.tripExpenseCompletionScopes).where(scopeWhere).limit(1);
      if (scope?.status !== 'COMPLETED') {
        throw new AdvanceError(400, 'Chi phí đã chọn chưa được điều hành xác nhận kê xong');
      }
    }

    // 4. Check already-linked trip expenses (create only)
    if (checkAlreadyLinked) {
      const [currentClaim] = await dbOrTx.select({ id: s.expenseAccountingSources.id }).from(s.expenseAccountingSources)
        .where(and(inArray(s.expenseAccountingSources.linkedTripExpenseId, tripExpenseIds),
          sql`${s.expenseAccountingSources.reconciliationId} is not null`)).limit(1);
      if (currentClaim) throw new AdvanceError(409, 'Chi phí đã được đối chiếu hoàn ứng trên bảng chi phí.');
      // SIL-1476 — chi phí đã thanh toán bằng tiền mặt (phiếu chi OUT) không
      // được quyết toán lại qua phiếu hoàn ứng: chặn trả 2 lần.
      const cashPaidTripExpenses = await getCashPaidTripExpenseIds(dbOrTx);
      const paidAlready = tripExpenseIds.filter((id) => cashPaidTripExpenses.has(id));
      if (paidAlready.length) {
        throw new AdvanceError(409, `Chi phí đã được thanh toán bằng tiền mặt, không thể quyết toán lại: ${paidAlready.join(', ')}`);
      }
      const activeExpenseConditions = [
        inArray(s.settlementExpenses.tripExpenseId, tripExpenseIds),
        notInArray(s.advanceSettlements.status, ['VOIDED', 'REVERSED']),
      ];
      if (excludeSettlementId !== undefined) activeExpenseConditions.push(ne(s.advanceSettlements.id, excludeSettlementId));
      const alreadyLinked = await dbOrTx.select({ tripExpenseId: s.settlementExpenses.tripExpenseId })
        .from(s.settlementExpenses)
        .innerJoin(s.advanceSettlements, eq(s.advanceSettlements.id, s.settlementExpenses.settlementId))
        .where(and(...activeExpenseConditions));
      if (alreadyLinked.length > 0) {
        const dupIds = alreadyLinked.map(l => l.tripExpenseId).join(', ');
        throw new AdvanceError(400, `Chi phí đã được liên kết với phiếu thanh toán khác: ${dupIds}`);
      }
    }
  }

  return { advanceRequests: requests, tripExpenses: expenseRows };
}
