import { db } from '../db';
import { runInTx } from '../lib/tx';
import { operationalName } from '../db/master-data-name';
import type { Executor, Tx } from '../db';
export type { Executor, Tx };
import * as s from '../db/schema';
import { eq, and, isNull, desc, notInArray, inArray, sql } from 'drizzle-orm';
import { ApiError } from '../errors';
import { acquireAdvisoryLock, acquireAdvisoryLocks, lockKeys } from './advisory-lock.service';
import {
  buildNoInvoicePolicySnapshotForExpenseInput,
  toNoInvoicePolicySnapshotValue,
} from './no-invoice-disbursement.service';
import { assertForwarderMutableTripScope } from './forwarder-trip-query.service';
import { getCashPaidTripExpenseIds } from './settlement-validation';
export {
  getForwarderTrips,
  latestTripPhotoKey,
  listTripPhotoKeys,
  getForwarderTripCounts,
  getForwarderTripDetail,
  assertForwarderTripScope,
  assertForwarderMutableTripScope,
  assertForwarderMutableShipmentScope,
} from './forwarder-trip-query.service';
export {
  derivePrimarySealNumber,
  createTripContainer,
  updateTripContainer,
  listTripContainers,
  batchUpsertContainerSeals,
  batchUpsertTripContainers,
} from './forwarder-container.service';
import { SnapshotServices } from './snapshot-services';
import { recomputeShipmentCompletion } from './shipment.service';
import { lockTripCloseAggregate } from './trip-close-readiness.service';
import { lockApplicationOwnedUniquenessSet } from './application-owned-uniqueness.service';
import { assertExpenseSourceMutable, hydrateExpenseAccountingSource } from './expense-accounting-source.service';
import { assertTripShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { assertTripShipmentCostUnlocked } from './shipment-cost-lock.service';
import { lockTripFinancialAuthority } from './trip-financial-authority-lock.service';
import {
  AUTO_OFFSET_RELEASE_REASON_DELETE,
  AUTO_OFFSET_RELEASE_REASON_UPDATE,
  releaseAutoOffsetAndFindActiveManualLink,
} from './advance-shared.service';

/**
 * Either the singleton db client or an in-flight transaction client. Both
 * expose the same query-builder surface (select/insert/update/delete), so the
 * expense helpers accept either and route through whichever the caller holds.
 */
/** Result of an authorized mutation whose business preconditions may block it. */
type GuardedResult = { ok: true } | { error: string; status: number };
type LiftPricingSnapshot = NonNullable<typeof s.tripExpenses.$inferInsert.liftPricingSnapshot>;

/** Use the same authority lock as trip posting before taking an expense lock. */
async function lockTripExpenseMutation(executor: Executor, expenseId: number): Promise<void> {
  const [reference] = await executor.select({ tripId: s.tripExpenses.tripId })
    .from(s.tripExpenses).where(eq(s.tripExpenses.id, expenseId)).limit(1);
  if (reference) await lockTripFinancialAuthority(executor, [reference.tripId]);
  await acquireAdvisoryLock(executor, lockKeys.expense(expenseId));
}

type TripExpenseRequiredFieldState = {
  expenseType: string;
  declarationNumber: string | null;
};

type SettlementOpsCompletionGroup = {
  tripContainerId: number | null;
  containerNumber: string | null;
  expenseCount: number;
  status: 'IN_PROGRESS' | 'COMPLETED';
};

type SettlementOpsCompletionTrip = {
  tripId: number;
  tripCode: string | null;
  departureDate: string | null;
  completedGroupCount: number;
  totalGroupCount: number;
  groups: SettlementOpsCompletionGroup[];
};

type SettlementOpsCompletionSummary = {
  tripCount: number;
  completedGroupCount: number;
  totalGroupCount: number;
  trips: SettlementOpsCompletionTrip[];
};

export function getTripExpenseRequiredFieldError(state: TripExpenseRequiredFieldState): string | null {
  if (state.expenseType === 'CUSTOMS' && !state.declarationNumber?.trim()) {
    return 'Số tờ khai là bắt buộc cho phí hải quan';
  }
  return null;
}

async function resetExpenseScope(
  executor: Executor,
  tripId: number,
  tripContainerId: number | null,
) {
  const scopeWhere = tripContainerId == null
    ? and(eq(s.tripExpenseCompletionScopes.tripId, tripId), isNull(s.tripExpenseCompletionScopes.tripContainerId))
    : eq(s.tripExpenseCompletionScopes.tripContainerId, tripContainerId);
  await executor.update(s.tripExpenseCompletionScopes).set({
    status: 'IN_PROGRESS',
    completedBy: null,
    completedAt: null,
    updatedAt: new Date(),
  }).where(scopeWhere);
}

export async function setTripExpenseCompletion(
  tripId: number,
  tripContainerId: number | null,
  completed: boolean,
  actorId: number,
  transaction?: Tx,
) {
  const execute = async (tx: Tx) => {
    const [trip] = await tx.select({
      status: s.trips.status,
      shipmentId: s.trips.shipmentId,
    }).from(s.trips)
      .where(eq(s.trips.id, tripId)).limit(1);
    if (!trip) throw new ApiError(404, 'Không tìm thấy chuyến đi');
    // Keep the same aggregate lock order as shipment recomputation:
    // shipment -> expense scope. This prevents a scope update racing an e-POD
    // event from deadlocking with the aggregate readiness calculation.
    await lockTripCloseAggregate(tx, tripId);
    await acquireAdvisoryLock(tx, tripContainerId != null ? lockKeys.containerScope(tripContainerId) : lockKeys.tripScope(tripId));
    if (trip.status === 'COMPLETED' || trip.status === 'CANCELED') {
      throw new ApiError(409, 'Không thể cập nhật kê khai của chuyến đã hoàn thành hoặc đã hủy');
    }
    if (tripContainerId != null) {
      const [container] = await tx.select({ tripId: s.tripContainers.tripId })
        .from(s.tripContainers).where(eq(s.tripContainers.id, tripContainerId)).limit(1);
      if (!container || container.tripId !== tripId) {
        throw new ApiError(400, 'Container không thuộc chuyến này');
      }
    }
    if (!completed) {
      const expenseScope = tripContainerId == null
        ? and(eq(s.tripExpenses.tripId, tripId), isNull(s.tripExpenses.tripContainerId))
        : eq(s.tripExpenses.tripContainerId, tripContainerId);
      const [activeSettlement] = await tx.select({ id: s.advanceSettlements.id })
        .from(s.tripExpenses)
        .innerJoin(s.settlementExpenses, eq(s.settlementExpenses.tripExpenseId, s.tripExpenses.id))
        .innerJoin(s.advanceSettlements, eq(s.advanceSettlements.id, s.settlementExpenses.settlementId))
        .where(and(
          expenseScope,
          notInArray(s.advanceSettlements.status, ['VOIDED', 'REVERSED']),
        )).limit(1);
      if (activeSettlement) {
        throw new ApiError(409, 'Chi phí đã gửi kế toán, không thể mở lại kê khai');
      }
    }

    const scopeWhere = tripContainerId == null
      ? and(eq(s.tripExpenseCompletionScopes.tripId, tripId), isNull(s.tripExpenseCompletionScopes.tripContainerId))
      : eq(s.tripExpenseCompletionScopes.tripContainerId, tripContainerId);
    const [existing] = await tx.select({ id: s.tripExpenseCompletionScopes.id })
      .from(s.tripExpenseCompletionScopes).where(scopeWhere).limit(1);
    const values = {
      status: completed ? 'COMPLETED' : 'IN_PROGRESS',
      completedBy: completed ? actorId : null,
      completedAt: completed ? new Date() : null,
      updatedAt: new Date(),
    };
    if (existing) {
      const [updated] = await tx.update(s.tripExpenseCompletionScopes)
        .set(values).where(eq(s.tripExpenseCompletionScopes.id, existing.id)).returning();
      if (trip.shipmentId != null) {
        await recomputeShipmentCompletion(trip.shipmentId, { changedBy: actorId }, tx);
      }
      return updated;
    }
    const [inserted] = await tx.insert(s.tripExpenseCompletionScopes).values({
      tripId,
      tripContainerId,
      ...values,
    }).returning();
    if (trip.shipmentId != null) {
      await recomputeShipmentCompletion(trip.shipmentId, { changedBy: actorId }, tx);
    }
    return inserted;
  };
  return runInTx(transaction, execute);
}

export async function getTripExpenseCompletionScopes(tripId: number) {
  return db.select({
    tripId: s.tripExpenseCompletionScopes.tripId,
    tripContainerId: s.tripExpenseCompletionScopes.tripContainerId,
    status: s.tripExpenseCompletionScopes.status,
    completedBy: s.tripExpenseCompletionScopes.completedBy,
    completedAt: s.tripExpenseCompletionScopes.completedAt,
    completedByName: s.users.fullName,
  }).from(s.tripExpenseCompletionScopes)
    .leftJoin(s.users, eq(s.users.id, s.tripExpenseCompletionScopes.completedBy))
    .where(eq(s.tripExpenseCompletionScopes.tripId, tripId));
}

export class NoForwarderProfileError extends Error {
  status = 404;
  constructor() {
    super('Không tìm thấy thông tin nhân viên giao nhận');
    this.name = 'NoForwarderProfileError';
  }
}

export async function getForwarderByUserId(userId: number) {
  const [user] = await db.select({
    id: s.users.id,
    username: s.users.username,
    fullName: s.users.fullName,
    role: s.users.role,
  }).from(s.users)
    .where(and(eq(s.users.id, userId), eq(s.users.role, 'OPS'), eq(s.users.status, 'ACTIVE')))
    .limit(1);
  if (!user) throw new NoForwarderProfileError();
  return user;
}

function validateNoInvoiceExpenseState(
  policy: Awaited<ReturnType<typeof buildNoInvoicePolicySnapshotForExpenseInput>>,
  state: {
    expenseDate: string | null | undefined;
    payeeName: string | null | undefined;
    note: string | null | undefined;
    evidenceTypes: string[] | null | undefined;
  },
) {
  if (!policy) return;
  if (!state.expenseDate) throw new ApiError(400, 'Ngày chi là bắt buộc khi không có hóa đơn');
  if (!state.payeeName?.trim()) throw new ApiError(400, 'Người nhận là bắt buộc khi không có hóa đơn');
  if (!state.note?.trim()) throw new ApiError(400, 'Lý do chi là bắt buộc khi không có hóa đơn');
  const evidenceTypes = Array.from(new Set(state.evidenceTypes ?? []));
  if (evidenceTypes.length === 0) {
    throw new ApiError(400, 'Cần chọn ít nhất một loại chứng cứ thay thế khi không có hóa đơn');
  }
  const allowedEvidenceTypes = new Set<string>(policy.allowedEvidenceTypes);
  if (
    allowedEvidenceTypes.size > 0
    && evidenceTypes.some((evidenceType) => !allowedEvidenceTypes.has(evidenceType))
  ) {
    throw new ApiError(400, 'Loại chứng cứ thay thế không được phép cho hạng mục chi phí này');
  }
}

type TripExpenseCreateInput = {
  tripId: number;
  forwarderId: number | null;
  createdBy?: number | null;
  expenseType: string;
  buyAmount: string;
  sellAmount?: string;
  settlementMethod?: string;
  supplierId?: number | null;
  approvalStatus?: string;
  expenseDate?: string | null;
  payeeName?: string | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  /** CR12-04 (SIL-1465) — the Phiếu-thu declaration pair (trip_expenses). */
  isReceipt?: boolean | null;
  receiptNumber?: string | null;
  declarationNumber?: string | null;
  containerNumber?: string | null;
  tripContainerId?: number | null;
  liftPricingId?: number | null;
  liftPricingSnapshot?: LiftPricingSnapshot | null;
  note: string | null;
  noInvoiceEvidenceTypes?: string[] | null;
};

async function lockTripExpenseCreateRelationships(
  executor: Executor,
  data: TripExpenseCreateInput,
) {
  const tripContainerId = data.tripContainerId ?? null;
  const supplierId = data.supplierId ?? null;
  const liftPricingId = data.liftPricingId ?? null;
  const userIds = [...new Set(
    [data.forwarderId, data.createdBy ?? null]
      .filter((id): id is number => id != null),
  )];

  await lockApplicationOwnedUniquenessSet(executor, [
    { scope: 'relationship.trip', parts: [data.tripId] },
    ...userIds.map((id) => ({ scope: 'relationship.user', parts: [id] })),
    ...(supplierId == null ? [] : [{ scope: 'relationship.supplier', parts: [supplierId] }]),
    ...(tripContainerId == null ? [] : [{ scope: 'relationship.trip-container', parts: [tripContainerId] }]),
    ...(liftPricingId == null ? [] : [{ scope: 'relationship.lift-pricing', parts: [liftPricingId] }]),
  ]);

  const [trip] = await executor.select({
    status: s.trips.status,
    deletedAt: s.trips.deletedAt,
  }).from(s.trips)
    .where(eq(s.trips.id, data.tripId))
    .limit(1)
    .for('share');
  if (!trip || trip.deletedAt != null) {
    throw new ApiError(404, 'Không tìm thấy chuyến đi');
  }

  if (userIds.length > 0) {
    const users = await executor.select({
      id: s.users.id,
      role: s.users.role,
      status: s.users.status,
      deletedAt: s.users.deletedAt,
    }).from(s.users)
      .where(inArray(s.users.id, userIds))
      .for('share');
    const usersById = new Map(users.map((user) => [user.id, user]));
    const creator = data.createdBy == null ? null : usersById.get(data.createdBy);
    if (data.createdBy != null && (!creator || creator.deletedAt != null)) {
      throw new ApiError(400, 'Người tạo chi phí không tồn tại');
    }
    const forwarder = data.forwarderId == null ? null : usersById.get(data.forwarderId);
    if (
      data.forwarderId != null
      && (!forwarder || forwarder.deletedAt != null || forwarder.status !== 'ACTIVE' || forwarder.role !== 'OPS')
    ) {
      throw new ApiError(400, 'Nhân viên giao nhận không tồn tại hoặc đã ngưng hoạt động');
    }
  }

  if (supplierId != null) {
    const [supplier] = await executor.select({
      status: s.suppliers.status,
      deletedAt: s.suppliers.deletedAt,
    }).from(s.suppliers)
      .where(eq(s.suppliers.id, supplierId))
      .limit(1)
      .for('share');
    if (!supplier || supplier.deletedAt != null || supplier.status !== 'ACTIVE') {
      throw new ApiError(400, 'Nhà cung cấp không tồn tại hoặc đã ngưng dùng');
    }
  }

  let containerLabel = data.containerNumber ?? null;
  if (tripContainerId != null) {
    const [container] = await executor.select({
      tripId: s.tripContainers.tripId,
      containerNumber: s.tripContainers.containerNumber,
    }).from(s.tripContainers)
      .where(eq(s.tripContainers.id, tripContainerId))
      .limit(1)
      .for('share');
    if (!container || container.tripId !== data.tripId) {
      throw new ApiError(400, 'Container không thuộc chuyến này');
    }
    containerLabel = container.containerNumber;
  }

  if (liftPricingId != null) {
    const [liftPricing] = await executor.select({ deletedAt: s.liftPricing.deletedAt })
      .from(s.liftPricing)
      .where(eq(s.liftPricing.id, liftPricingId))
      .limit(1)
      .for('share');
    if (!liftPricing || liftPricing.deletedAt != null) {
      throw new ApiError(400, 'Biểu phí nâng hạ không tồn tại hoặc đã ngưng dùng');
    }
  }

  return { trip, tripContainerId, containerLabel };
}

export async function createTripExpense(
  executor: Executor,
  data: TripExpenseCreateInput,
): Promise<typeof s.tripExpenses.$inferSelect> {
  if (executor === db) {
    return db.transaction((tx) => createTripExpense(tx, data));
  }
  // Guarded above: executor is not db, so it is a live transaction. TS cannot
  // narrow identity checks against the db value, hence the single cast.
  const tx = executor as Tx;
  await lockTripFinancialAuthority(executor, [data.tripId]);
  await assertTripShipmentAccountingUnlocked(executor, data.tripId);
  // Audit 2026-11-04 §2.3 (PRD §7.9): trip expenses are lot money — the cost
  // lock gates them beside the accounting lock.
  await assertTripShipmentCostUnlocked(executor, data.tripId);
  // O2C: costs stay editable after COMPLETED (no hard-freeze). CANCELED trips
  // remain immutable. A cost edit on a completed trip re-evaluates both
  // reconciliation snapshots so AR/AP queues stay honest.
  const { trip, tripContainerId, containerLabel } = await lockTripExpenseCreateRelationships(executor, data);
  if (trip.status === 'CANCELED') {
    throw new ApiError(409, 'Không thể thêm chi phí cho chuyến đã hủy');
  }

  await acquireAdvisoryLock(executor, tripContainerId != null ? lockKeys.containerScope(tripContainerId) : lockKeys.tripScope(data.tripId));

  // Null counterparties remain allowed for receivables-only fees. Approved
  // COMPANY_DIRECT rows with a supplier now also feed supplier AP at completion.

  // No approval lifecycle: validation and authorization precede a direct record.
  const approvalStatus = data.approvalStatus === 'DRAFT' || data.approvalStatus === 'PENDING' || data.approvalStatus === 'RETURN_FOR_EVIDENCE'
    ? 'DRAFT' : data.approvalStatus === 'VOIDED' || data.approvalStatus === 'REJECTED' ? 'VOIDED' : 'RECORDED';
  const noInvoicePolicySnapshot = await buildNoInvoicePolicySnapshotForExpenseInput(executor, {
    expenseType: data.expenseType,
    invoiceNumber: data.invoiceNumber ?? null,
  });
  validateNoInvoiceExpenseState(noInvoicePolicySnapshot, {
    expenseDate: data.expenseDate ?? null,
    payeeName: data.payeeName ?? null,
    note: data.note,
    evidenceTypes: data.noInvoiceEvidenceTypes ?? [],
  });

  const [inserted] = await executor.insert(s.tripExpenses).values({
    tripId: data.tripId,
    forwarderId: data.forwarderId,
    createdBy: data.createdBy ?? null,
    expenseType: data.expenseType,
    buyAmount: data.buyAmount,
    sellAmount: data.sellAmount ?? '0',
    settlementMethod: data.settlementMethod ?? 'OPS_ADVANCE',
    supplierId: data.supplierId ?? null,
    expenseDate: data.expenseDate ?? null,
    payeeName: data.payeeName?.trim() || null,
    invoiceNumber: data.invoiceNumber ?? null,
    invoiceDate: data.invoiceDate ?? null,
    // CR12-04 (SIL-1465) — the Phiếu-thu declaration pair.
    isReceipt: data.isReceipt ?? false,
    receiptNumber: data.receiptNumber?.trim() || null,
    declarationNumber: data.declarationNumber ?? null,
    containerNumber: containerLabel,
    tripContainerId,
    liftPricingId: data.liftPricingId ?? null,
    liftPricingSnapshot: data.liftPricingSnapshot ?? null,
    approvalStatus,
    note: data.note,
    noInvoiceEvidenceTypes: data.noInvoiceEvidenceTypes ?? [],
    noInvoicePolicySnapshot: toNoInvoicePolicySnapshotValue(noInvoicePolicySnapshot),
    returnForEvidenceReason: null,
    returnedForEvidenceAt: null,
    returnedForEvidenceBy: null,
  }).returning();
  if (data.forwarderId != null) {
    await resetExpenseScope(executor, data.tripId, tripContainerId);
  }
  // O2C: a cost edit on a completed trip re-evaluates both reconciliation
  // snapshots. No-op for non-completed trips.
  if (trip.status === 'COMPLETED') {
    await SnapshotServices.markBothDirty(data.tripId, executor);
  }
  if (approvalStatus === 'RECORDED') {
    const { propagateRecordedExpense } = await import('./source-change.service.js');
    await propagateRecordedExpense(tx, { expenseId: inserted.id });
  }
  return inserted;
}

async function assertCanonicalExpenseWrite(executor: Executor, expenseId: number) {
  const [link] = await executor.select().from(s.expenseAccountingSources).where(eq(s.expenseAccountingSources.linkedTripExpenseId, expenseId)).for('update');
  if (!link) return;
  if (link.sourceKind !== 'TRIP') throw new ApiError(409, 'Khoản chi có nguồn Ops/lái xe/hóa đơn. Điều chỉnh từ bảng chi phí kế toán để giữ đúng nguồn và lịch sử.');
  await assertExpenseSourceMutable(executor, await hydrateExpenseAccountingSource(executor, link));
}

export async function updateTripExpense(
  executor: Executor,
  id: number,
  patch: {
    expenseType?: string;
    buyAmount?: string;
    sellAmount?: string;
    settlementMethod?: string;
    supplierId?: number | null;
    expenseDate?: string | null;
    payeeName?: string | null;
    invoiceNumber?: string | null;
    invoiceDate?: string | null;
    /** CR12-04 (SIL-1465) — the Phiếu-thu declaration pair; the patch spread
     *  carries them into the UPDATE set as-is (undefined = untouched). */
    isReceipt?: boolean | null;
    receiptNumber?: string | null;
    declarationNumber?: string | null;
    containerNumber?: string | null;
    /** B5: authoritative container FK; validated against the expense's trip. */
    tripContainerId?: number | null;
    liftPricingId?: number | null;
    liftPricingSnapshot?: LiftPricingSnapshot | null;
    note?: string | null;
    noInvoiceEvidenceTypes?: string[] | null;
  },
  expectedTripId?: number,
): Promise<typeof s.tripExpenses.$inferSelect | null> {
  if (executor === db) {
    return db.transaction((tx) => updateTripExpense(tx, id, patch, expectedTripId));
  }
  // Guarded above: executor is not db, so it is a live transaction. TS cannot
  // narrow identity checks against the db value, hence the single cast.
  const tx = executor as Tx;
  await lockTripExpenseMutation(executor, id);
  // Preserve settlement and accounting locks while applying an authorized edit.
  const [existing] = await executor
    .select({
      forwarderId: s.tripExpenses.forwarderId,
      tripId: s.tripExpenses.tripId,
      tripContainerId: s.tripExpenses.tripContainerId,
      expenseType: s.tripExpenses.expenseType,
      expenseDate: s.tripExpenses.expenseDate,
      payeeName: s.tripExpenses.payeeName,
      invoiceNumber: s.tripExpenses.invoiceNumber,
      note: s.tripExpenses.note,
      noInvoiceEvidenceTypes: s.tripExpenses.noInvoiceEvidenceTypes,
      declarationNumber: s.tripExpenses.declarationNumber,
      approvalStatus: s.tripExpenses.approvalStatus,
      returnForEvidenceReason: s.tripExpenses.returnForEvidenceReason,
    })
    .from(s.tripExpenses)
    .where(eq(s.tripExpenses.id, id))
    .limit(1);

  if (!existing) return null;
  await assertCanonicalExpenseWrite(executor, id);
  if (expectedTripId !== undefined && existing.tripId !== expectedTripId) throw new ApiError(404, 'Không tìm thấy chi phí của chuyến xe');
  if (existing.approvalStatus === 'VOIDED' || existing.approvalStatus === 'REJECTED') throw new ApiError(409, 'Chi phí đã hủy không thể sửa.');
  await assertTripShipmentAccountingUnlocked(executor, existing.tripId);
  await assertTripShipmentCostUnlocked(executor, existing.tripId);
  if (existing.forwarderId != null) {
    // FB-033 (card 211026014819): the auto-offset settlement the CREATE hook
    // booked is released, never a lock — only a MANUAL phiếu hoàn ứng keeps
    // the immutability.
    const { manualLink } = await releaseAutoOffsetAndFindActiveManualLink(executor, id, AUTO_OFFSET_RELEASE_REASON_UPDATE);
    if (manualLink) throw new ApiError(409, 'Chi phí đã gửi kế toán, chỉ được điều chỉnh trên phiếu hoàn ứng');
  }
  const scopeKeyOf = (containerId: number | null | undefined, tripId: number) =>
    containerId != null ? lockKeys.containerScope(containerId) : lockKeys.tripScope(tripId);
  await acquireAdvisoryLocks(executor, [
    scopeKeyOf(existing.tripContainerId, existing.tripId),
    patch.tripContainerId === undefined
      ? scopeKeyOf(existing.tripContainerId, existing.tripId)
      : scopeKeyOf(patch.tripContainerId, existing.tripId),
  ]);

  // O2C: costs stay editable after COMPLETED (no hard-freeze); only CANCELED
  // trips reject edits. A cost edit on a completed trip flips ar_snapshot_dirty.
  const [trip] = await executor.select({ status: s.trips.status })
    .from(s.trips).where(eq(s.trips.id, existing.tripId)).limit(1);
  if (trip?.status === 'CANCELED') {
    throw new ApiError(409, 'Không thể sửa chi phí của chuyến đã hủy');
  }

  const requiredFieldError = getTripExpenseRequiredFieldError({
    expenseType: patch.expenseType ?? existing.expenseType,
    declarationNumber: patch.declarationNumber === undefined
      ? existing.declarationNumber
      : patch.declarationNumber,
  });
  if (requiredFieldError) throw new ApiError(400, requiredFieldError);

  const setPatch: Record<string, unknown> = { ...patch, updatedAt: new Date(), version: sql`${s.tripExpenses.version} + 1` };
  const nextExpenseType = patch.expenseType ?? existing.expenseType;
  const nextInvoiceNumber = patch.invoiceNumber === undefined
    ? existing.invoiceNumber
    : patch.invoiceNumber;
  const noInvoicePolicySnapshot = await buildNoInvoicePolicySnapshotForExpenseInput(executor, {
    expenseType: nextExpenseType,
    invoiceNumber: nextInvoiceNumber ?? null,
  });
  validateNoInvoiceExpenseState(noInvoicePolicySnapshot, {
    expenseDate: patch.expenseDate === undefined ? existing.expenseDate : patch.expenseDate,
    payeeName: patch.payeeName === undefined ? existing.payeeName : patch.payeeName,
    note: patch.note === undefined ? existing.note : patch.note,
    evidenceTypes: patch.noInvoiceEvidenceTypes === undefined
      ? existing.noInvoiceEvidenceTypes
      : patch.noInvoiceEvidenceTypes,
  });
  setPatch.noInvoicePolicySnapshot = toNoInvoicePolicySnapshotValue(noInvoicePolicySnapshot);

  setPatch.approvalStatus = 'RECORDED';
  if (patch.noInvoiceEvidenceTypes !== undefined) {
    setPatch.noInvoiceEvidenceTypes = patch.noInvoiceEvidenceTypes ?? [];
  }
  if (existing.returnForEvidenceReason != null || existing.approvalStatus === 'RETURN_FOR_EVIDENCE') {
    setPatch.returnForEvidenceReason = null;
    setPatch.returnedForEvidenceAt = null;
    setPatch.returnedForEvidenceBy = null;
  }

  // B5: resolve an authoritative container change against this trip. An
  // explicit null clears the link (and the mirrored free-text label); a number
  // is validated against the trip and its label mirrored.
  if (patch.tripContainerId !== undefined) {
    if (patch.tripContainerId == null) {
      setPatch.tripContainerId = null;
      setPatch.containerNumber = null;
    } else {
      const [container] = await executor
        .select({
          id: s.tripContainers.id,
          cTripId: s.tripContainers.tripId,
          containerNumber: s.tripContainers.containerNumber,
        })
        .from(s.tripContainers)
        .where(eq(s.tripContainers.id, patch.tripContainerId))
        .limit(1);
      if (!container || container.cTripId !== existing.tripId) {
        throw new ApiError(400, 'Container không thuộc chuyến này');
      }
      setPatch.containerNumber = container.containerNumber;
    }
  }

  const [updated] = await executor
    .update(s.tripExpenses)
    .set(setPatch)
    .where(eq(s.tripExpenses.id, id))
    .returning();
  await resetExpenseScope(executor, existing.tripId, existing.tripContainerId);
  if (patch.tripContainerId !== undefined && patch.tripContainerId !== existing.tripContainerId) {
    await resetExpenseScope(executor, existing.tripId, patch.tripContainerId);
  }
  // O2C: a cost edit on a completed trip re-evaluates both snapshots.
  if (trip?.status === 'COMPLETED') {
    await SnapshotServices.markBothDirty(existing.tripId, executor);
  }
  const { propagateRecordedExpense } = await import('./source-change.service.js');
  await propagateRecordedExpense(tx, { expenseId: id });
  return updated;
}

export async function updateForwarderTripExpense(
  expenseId: number,
  forwarderId: number,
  patch: Parameters<typeof updateTripExpense>[2],
) {
  return db.transaction(async (executor) => {
    await lockTripExpenseMutation(executor, expenseId);
    const [expense] = await executor.select({
      id: s.tripExpenses.id,
      tripId: s.tripExpenses.tripId,
      ownerId: s.tripExpenses.forwarderId,
      tripContainerId: s.tripExpenses.tripContainerId,
    }).from(s.tripExpenses).where(eq(s.tripExpenses.id, expenseId)).limit(1);
    if (!expense) throw new ApiError(404, 'Không tìm thấy chi phí');
    if (expense.ownerId !== forwarderId) throw new ApiError(403, 'Không có quyền sửa chi phí này');
    await assertForwarderMutableTripScope(expense.tripId, forwarderId, executor);
    // FB-033: release the create-hook auto offset; only a MANUAL settlement
    // keeps the lock.
    const { manualLink } = await releaseAutoOffsetAndFindActiveManualLink(executor, expenseId, AUTO_OFFSET_RELEASE_REASON_UPDATE);
    if (manualLink) throw new ApiError(409, 'Chi phí đã gửi kế toán, không thể sửa');
    return updateTripExpense(executor, expenseId, patch);
  });
}

function assertExpenseExpectedUpdatedAt(
  actual: Date,
  expectedUpdatedAt: Date,
  message: string,
) {
  if (actual.getTime() !== expectedUpdatedAt.getTime()) {
    throw new ApiError(409, message);
  }
}

export async function updateForwarderTripExpenseInTx(
  executor: Tx,
  expenseId: number,
  forwarderId: number,
  patch: Parameters<typeof updateTripExpense>[2],
  expectedUpdatedAt: Date,
) {
  await lockTripExpenseMutation(executor, expenseId);
  const [expense] = await executor.select({
    id: s.tripExpenses.id,
    tripId: s.tripExpenses.tripId,
    ownerId: s.tripExpenses.forwarderId,
    tripContainerId: s.tripExpenses.tripContainerId,
    updatedAt: s.tripExpenses.updatedAt,
  }).from(s.tripExpenses).where(eq(s.tripExpenses.id, expenseId)).limit(1);
  if (!expense) throw new ApiError(404, 'Không tìm thấy chi phí');
  if (expense.ownerId !== forwarderId) throw new ApiError(403, 'Không có quyền sửa chi phí này');
  await assertForwarderMutableTripScope(expense.tripId, forwarderId, executor);
  assertExpenseExpectedUpdatedAt(
    expense.updatedAt,
    expectedUpdatedAt,
    'Chi phí đã thay đổi. Vui lòng tải lại trước khi cập nhật.',
  );
  // FB-033: release the create-hook auto offset; only a MANUAL settlement
  // keeps the lock.
  const { manualLink } = await releaseAutoOffsetAndFindActiveManualLink(executor, expenseId, AUTO_OFFSET_RELEASE_REASON_UPDATE);
  if (manualLink) throw new ApiError(409, 'Chi phí đã gửi kế toán, không thể sửa');
  return updateTripExpense(executor, expenseId, patch);
}

export async function getTripExpenses(executor: Executor, tripId: number) {
  return executor.select({
    id: s.tripExpenses.id,
    tripId: s.tripExpenses.tripId,
    forwarderId: s.tripExpenses.forwarderId,
    expenseType: s.tripExpenses.expenseType,
    buyAmount: s.tripExpenses.buyAmount,
    sellAmount: s.tripExpenses.sellAmount,
    settlementMethod: s.tripExpenses.settlementMethod,
    supplierId: s.tripExpenses.supplierId,
    expenseDate: s.tripExpenses.expenseDate,
    payeeName: s.tripExpenses.payeeName,
    invoiceNumber: s.tripExpenses.invoiceNumber,
    invoiceDate: s.tripExpenses.invoiceDate,
    // CR12-04 (SIL-1465) — the editor prefill reads the stored declaration.
    isReceipt: s.tripExpenses.isReceipt,
    receiptNumber: s.tripExpenses.receiptNumber,
    declarationNumber: s.tripExpenses.declarationNumber,
    containerNumber: s.tripExpenses.containerNumber,
    tripContainerId: s.tripExpenses.tripContainerId,
    approvalStatus: s.tripExpenses.approvalStatus,
    note: s.tripExpenses.note,
    noInvoiceEvidenceTypes: s.tripExpenses.noInvoiceEvidenceTypes,
    noInvoicePolicySnapshot: s.tripExpenses.noInvoicePolicySnapshot,
    returnForEvidenceReason: s.tripExpenses.returnForEvidenceReason,
    returnedForEvidenceAt: s.tripExpenses.returnedForEvidenceAt,
    createdAt: s.tripExpenses.createdAt,
    updatedAt: s.tripExpenses.updatedAt,
    forwarderName: s.users.fullName,
    expenseTypeName: s.forwarderExpenseTypes.name,
    supplierName: operationalName(s.suppliers.shortName, s.suppliers.name),
  }).from(s.tripExpenses)
    .leftJoin(s.users, eq(s.tripExpenses.forwarderId, s.users.id))
    .leftJoin(s.forwarderExpenseTypes, eq(s.tripExpenses.expenseType, s.forwarderExpenseTypes.code))
    .leftJoin(s.suppliers, eq(s.tripExpenses.supplierId, s.suppliers.id))
    .where(eq(s.tripExpenses.tripId, tripId))
    .orderBy(desc(s.tripExpenses.createdAt));
}

export async function deleteTripExpenseInTx(
  executor: Tx,
  expenseId: number,
  forwarderId: number,
  expectedUpdatedAt: Date,
  reason: string,
  deletedBy: number,
) {
  // Q10 (card 20260922_78): the delete is a SOFT void — the row survives with
  // a free-text reason, actor and timestamp. No hard-delete path remains.
  if (!reason || !reason.trim()) throw new ApiError(400, 'Lý do xóa là bắt buộc.');
  await lockTripExpenseMutation(executor, expenseId);
  const [existing] = await executor.select({
    id: s.tripExpenses.id,
    tripId: s.tripExpenses.tripId,
    tripContainerId: s.tripExpenses.tripContainerId,
    forwarderId: s.tripExpenses.forwarderId,
    approvalStatus: s.tripExpenses.approvalStatus,
    updatedAt: s.tripExpenses.updatedAt,
  }).from(s.tripExpenses)
    .where(eq(s.tripExpenses.id, expenseId))
    .limit(1);
  if (!existing) return null;
  if (existing.approvalStatus === 'VOIDED' || existing.approvalStatus === 'REJECTED') throw new ApiError(409, 'Chi phí đã hủy được giữ lại để đối chiếu, không thể xóa.');
  if (existing.forwarderId == null || existing.forwarderId !== forwarderId) return 'FORBIDDEN';
  await assertTripShipmentAccountingUnlocked(executor, existing.tripId);
  await assertTripShipmentCostUnlocked(executor, existing.tripId);
  await assertForwarderMutableTripScope(existing.tripId, forwarderId, executor);
  assertExpenseExpectedUpdatedAt(
    existing.updatedAt,
    expectedUpdatedAt,
    'Chi phí đã thay đổi. Vui lòng tải lại trước khi xóa.',
  );
  await acquireAdvisoryLock(executor, existing.tripContainerId != null ? lockKeys.containerScope(existing.tripContainerId) : lockKeys.tripScope(existing.tripId));
  const [trip] = await executor.select({ status: s.trips.status }).from(s.trips)
    .where(eq(s.trips.id, existing.tripId)).limit(1);
  if (trip?.status === 'COMPLETED' || trip?.status === 'CANCELED') {
    throw new ApiError(409, 'Không thể xóa chi phí của chuyến đã chốt hoặc đã hủy');
  }
  // FB-033 (card 211026014819): the auto-offset settlement the CREATE hook
  // booked is released so the just-created expense stays deletable; only a
  // MANUAL phiếu hoàn ứng keeps the 'đã gửi kế toán' lock.
  const { manualLink } = await releaseAutoOffsetAndFindActiveManualLink(executor, expenseId, AUTO_OFFSET_RELEASE_REASON_DELETE);
  if (manualLink) throw new ApiError(409, 'Chi phí đã gửi kế toán, không thể xóa');
  await executor.update(s.tripExpenses).set({
    approvalStatus: 'VOIDED',
    deletionReason: reason.trim(),
    deletedBy,
    deletedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(s.tripExpenses.id, expenseId));
  await resetExpenseScope(executor, existing.tripId, existing.tripContainerId);
  return 'DELETED';
}

/**
 * Fetch expense audit info (type name, amounts, trip code, supplier) for logging.
 * Returns null if expense not found.
 */
export async function getTripExpenseAuditInfo(expenseId: number, executor: Executor = db) {
  const [expense] = await executor.select({
    buyAmount: s.tripExpenses.buyAmount,
    typeName: s.forwarderExpenseTypes.name,
    tripCode: s.trips.tripCode,
    supplierName: operationalName(s.suppliers.shortName, s.suppliers.name),
  }).from(s.tripExpenses)
    .leftJoin(s.forwarderExpenseTypes, eq(s.tripExpenses.expenseType, s.forwarderExpenseTypes.code))
    .leftJoin(s.trips, eq(s.tripExpenses.tripId, s.trips.id))
    .leftJoin(s.suppliers, eq(s.tripExpenses.supplierId, s.suppliers.id))
    .where(eq(s.tripExpenses.id, expenseId))
    .limit(1);
  return expense ?? null;
}

/**
 * Hard-delete a trip expense with business guards:
 * - Trip must not be COMPLETED
 * - Expense must not be linked to any settlement
 * Must be called from the trips route (not the forwarder portal).
 */
export async function deleteTripExpenseGuarded(
  tripId: number,
  expenseId: number,
  transaction?: Tx,
): Promise<GuardedResult> {
  const execute = async (executor: Tx) => {
    await lockTripExpenseMutation(executor, expenseId);
    const [expense] = await executor.select({
      tripId: s.tripExpenses.tripId,
      tripContainerId: s.tripExpenses.tripContainerId,
      approvalStatus: s.tripExpenses.approvalStatus,
    }).from(s.tripExpenses).where(eq(s.tripExpenses.id, expenseId)).limit(1);
    if (!expense || expense.tripId !== tripId) {
      return { error: 'Không tìm thấy chi phí của chuyến xe', status: 404 };
    }
    await assertCanonicalExpenseWrite(executor, expenseId);
    if (expense.approvalStatus === 'VOIDED' || expense.approvalStatus === 'REJECTED') return { error: 'Chi phí đã hủy được giữ lại để đối chiếu, không thể xóa.', status: 409 };
    await acquireAdvisoryLock(executor, expense.tripContainerId != null ? lockKeys.containerScope(expense.tripContainerId) : lockKeys.tripScope(expense.tripId));
    await assertTripShipmentAccountingUnlocked(executor, tripId);
    await assertTripShipmentCostUnlocked(executor, tripId);
    // Preserve posted trip history.
    const [trip] = await executor.select({ status: s.trips.status })
      .from(s.trips).where(eq(s.trips.id, tripId)).limit(1);
    if (!trip) return { error: 'Không tìm thấy chuyến xe', status: 404 };
    if (trip.status === 'COMPLETED') return { error: 'Không thể xóa chi phí trên chuyến đã hoàn thành', status: 400 };
    // FB-033 (card 211026014819): release the create-hook auto offset, then
    // keep the 'đã được thanh toán' refusal for a LIVE manual settlement only —
    // a REVERSED auto settlement is history, not payment.
    const { manualLink, releasedSettlementIds } = await releaseAutoOffsetAndFindActiveManualLink(executor, expenseId, AUTO_OFFSET_RELEASE_REASON_DELETE);
    if (manualLink) return { error: 'Không thể xóa chi phí đã được thanh toán', status: 400 };
    // This route HARD-deletes the expense and settlement_expenses has no FK on
    // trip_expense_id: drop the expense's own released auto-shadow links so the
    // delete leaves no dangling reference. Manual settlement history (its
    // snapshots and allocations) is never touched here.
    if (releasedSettlementIds.length) {
      await executor.delete(s.settlementExpenses).where(and(
        eq(s.settlementExpenses.tripExpenseId, expenseId),
        inArray(s.settlementExpenses.settlementId, releasedSettlementIds),
      ));
    }
    await executor.delete(s.tripExpenses).where(eq(s.tripExpenses.id, expenseId));
    await resetExpenseScope(executor, expense.tripId, expense.tripContainerId);
    return { ok: true as const };
  };
  return runInTx(transaction, execute);
}

/**
 * List trip expenses belonging to a forwarder that are NOT yet linked to a
 * non-rejected settlement. Used in the settlement form for expense selection.
 */
export async function listUnlinkedTripExpenses(forwarderId: number) {
  // Get all expense IDs already linked to non-rejected settlements
  const linked = await db.select({ tripExpenseId: s.settlementExpenses.tripExpenseId })
    .from(s.settlementExpenses)
    .innerJoin(s.advanceSettlements, eq(s.advanceSettlements.id, s.settlementExpenses.settlementId))
    .where(notInArray(s.advanceSettlements.status, ['VOIDED', 'REVERSED']));
  const linkedIds = new Set(linked.map(l => l.tripExpenseId));
  // SIL-1476 — chi phí đã thanh toán bằng tiền mặt (phiếu chi) không được
  // chọn lại để quyết toán: chặn trả 2 lần.
  for (const id of await getCashPaidTripExpenseIds(db)) linkedIds.add(id);

  const rows = await db.select({
    id: s.tripExpenses.id,
    tripId: s.tripExpenses.tripId,
    expenseType: s.tripExpenses.expenseType,
    buyAmount: s.tripExpenses.buyAmount,
    approvalStatus: s.tripExpenses.approvalStatus,
    tripContainerId: s.tripExpenses.tripContainerId,
    completionStatus: sql<string>`COALESCE((
      SELECT scope.status FROM trip_expense_completion_scopes scope
      WHERE scope.trip_id = ${s.tripExpenses.tripId}
        AND (scope.trip_container_id = ${s.tripExpenses.tripContainerId}
          OR (scope.trip_container_id IS NULL AND ${s.tripExpenses.tripContainerId} IS NULL))
      LIMIT 1
    ), 'IN_PROGRESS')`,
    note: s.tripExpenses.note,
    createdAt: s.tripExpenses.createdAt,
    tripCode: s.trips.tripCode,
    departureDate: s.trips.departureDate,
    truckPlate: s.trucks.licensePlate,
    containerNumbers: s.tripContainers.containerNumber,
  }).from(s.tripExpenses)
    .leftJoin(s.trips, eq(s.tripExpenses.tripId, s.trips.id))
    .leftJoin(s.trucks, eq(s.trips.truckId, s.trucks.id))
    .leftJoin(s.tripContainers, eq(s.tripExpenses.tripContainerId, s.tripContainers.id))
    // Intentionally scoped to forwarder-owned expenses only (forwarderId IS NOT NULL).
    // Accountant-created expenses (forwarderId = null) are excluded by design —
    // they are not eligible for forwarder advance settlement.
    .where(and(
      eq(s.tripExpenses.forwarderId, forwarderId),
      inArray(s.tripExpenses.approvalStatus, ['RECORDED', 'APPROVED']),
      sql<boolean>`EXISTS (
        SELECT 1
        FROM user_shipment_links scoped_assignment
        WHERE scoped_assignment.user_id = ${forwarderId}
          AND scoped_assignment.shipment_id = ${s.trips.shipmentId}
      )`,
    ))
    .orderBy(desc(s.tripExpenses.createdAt));

  return rows.filter(r => !linkedIds.has(r.id));
}
export async function listTripExpenses(filters?: { tripId?: number; forwarderId?: number; expenseType?: string }) {
  const conditions = [];
  if (filters?.tripId) conditions.push(eq(s.tripExpenses.tripId, filters.tripId));
  if (filters?.forwarderId) conditions.push(eq(s.tripExpenses.forwarderId, filters.forwarderId));
  if (filters?.expenseType) conditions.push(eq(s.tripExpenses.expenseType, filters.expenseType));

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  return db.select({
    id: s.tripExpenses.id,
    tripId: s.tripExpenses.tripId,
    forwarderId: s.tripExpenses.forwarderId,
    expenseType: s.tripExpenses.expenseType,
    amount: s.tripExpenses.buyAmount,
    note: s.tripExpenses.note,
    createdAt: s.tripExpenses.createdAt,
    forwarderName: s.users.fullName,
    tripCode: s.trips.tripCode,
  }).from(s.tripExpenses)
    .leftJoin(s.users, eq(s.tripExpenses.forwarderId, s.users.id))
    .leftJoin(s.trips, eq(s.tripExpenses.tripId, s.trips.id))
    .where(where)
    .orderBy(desc(s.tripExpenses.createdAt));
}

export async function listSettlementOpsCompletionSummaries(settlementIds: number[]) {
  const ids = [...new Set(
    settlementIds
      .filter((value) => Number.isInteger(value) && value > 0),
  )];
  if (ids.length === 0) return [];

  const settlements = await db
    .select({
      settlementId: s.advanceSettlements.id,
      forwarderId: s.advanceSettlements.forwarderId,
    })
    .from(s.advanceSettlements)
    .where(inArray(s.advanceSettlements.id, ids));
  if (settlements.length === 0) return [];

  const linkedTrips = await db
    .select({
      settlementId: s.settlementExpenses.settlementId,
      forwarderId: s.advanceSettlements.forwarderId,
      tripId: s.tripExpenses.tripId,
    })
    .from(s.settlementExpenses)
    .innerJoin(s.advanceSettlements, eq(s.advanceSettlements.id, s.settlementExpenses.settlementId))
    .innerJoin(s.tripExpenses, eq(s.tripExpenses.id, s.settlementExpenses.tripExpenseId))
    .where(inArray(s.settlementExpenses.settlementId, ids));

  const settlementTripKeys = new Map<number, Set<string>>();
  for (const row of linkedTrips) {
    const key = `${row.forwarderId}:${row.tripId}`;
    const current = settlementTripKeys.get(row.settlementId);
    if (current) current.add(key);
    else settlementTripKeys.set(row.settlementId, new Set([key]));
  }

  const tripIds = [...new Set(linkedTrips.map((row) => row.tripId))];
  if (tripIds.length === 0) {
    return settlements.map((settlement) => ({
      settlementId: settlement.settlementId,
      opsCompletion: {
        tripCount: 0,
        completedGroupCount: 0,
        totalGroupCount: 0,
        trips: [],
      } satisfies SettlementOpsCompletionSummary,
    }));
  }

  const [scopeRows, expenseRows, containerRows] = await Promise.all([
    db.select({
      tripId: s.tripExpenseCompletionScopes.tripId,
      tripContainerId: s.tripExpenseCompletionScopes.tripContainerId,
      status: s.tripExpenseCompletionScopes.status,
    })
      .from(s.tripExpenseCompletionScopes)
      .where(inArray(s.tripExpenseCompletionScopes.tripId, tripIds)),
    db.select({
      forwarderId: s.tripExpenses.forwarderId,
      tripId: s.tripExpenses.tripId,
      tripCode: s.trips.tripCode,
      departureDate: s.trips.departureDate,
      tripContainerId: s.tripExpenses.tripContainerId,
      containerNumber: sql<string | null>`COALESCE(${s.tripContainers.containerNumber}, ${s.tripExpenses.containerNumber})`.as('resolved_container_number'),
    })
      .from(s.tripExpenses)
      .leftJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
      .leftJoin(s.tripContainers, eq(s.tripContainers.id, s.tripExpenses.tripContainerId))
      .where(inArray(s.tripExpenses.tripId, tripIds)),
    db.select({
      tripId: s.tripContainers.tripId,
      tripContainerId: s.tripContainers.id,
      containerNumber: s.tripContainers.containerNumber,
    })
      .from(s.tripContainers)
      .where(inArray(s.tripContainers.tripId, tripIds)),
  ]);

  const relevantTripKeys = new Set<string>(linkedTrips.map((row) => `${row.forwarderId}:${row.tripId}`));
  const scopeByGroup = new Map<string, 'IN_PROGRESS' | 'COMPLETED'>(
    scopeRows.map((row) => [
      `${row.tripId}:${row.tripContainerId ?? 'general'}`,
      row.status === 'COMPLETED' ? 'COMPLETED' : 'IN_PROGRESS',
    ] as const),
  );

  const tripSummaryByKey = new Map<string, {
    tripId: number;
    tripCode: string | null;
    departureDate: string | null;
    groups: Map<string, SettlementOpsCompletionGroup>;
  }>();

  for (const expense of expenseRows) {
    if (expense.forwarderId == null) continue;
    const tripKey = `${expense.forwarderId}:${expense.tripId}`;
    if (!relevantTripKeys.has(tripKey)) continue;

    let tripSummary = tripSummaryByKey.get(tripKey);
    if (!tripSummary) {
      tripSummary = {
        tripId: expense.tripId,
        tripCode: expense.tripCode ?? null,
        departureDate: expense.departureDate ?? null,
        groups: new Map(),
      };
      tripSummaryByKey.set(tripKey, tripSummary);
    }

    const groupKey = `${expense.tripId}:${expense.tripContainerId ?? 'general'}`;
    const normalizedContainerNumber = expense.containerNumber?.trim() || null;
    const existingGroup = tripSummary.groups.get(groupKey);
    if (existingGroup) {
      existingGroup.expenseCount += 1;
      if (!existingGroup.containerNumber && normalizedContainerNumber) {
        existingGroup.containerNumber = normalizedContainerNumber;
      }
      continue;
    }

    tripSummary.groups.set(groupKey, {
      tripContainerId: expense.tripContainerId,
      containerNumber: normalizedContainerNumber,
      expenseCount: 1,
      status: scopeByGroup.get(groupKey) ?? 'IN_PROGRESS',
    });
  }

  // A zero-expense container is still a real Ops scope. Surface every
  // container plus the general scope so Accounting can see what is still being
  // entered instead of learning about a scope only after its first expense.
  for (const tripKey of relevantTripKeys) {
    const tripSummary = tripSummaryByKey.get(tripKey);
    if (!tripSummary) continue;

    for (const container of containerRows) {
      if (container.tripId !== tripSummary.tripId) continue;
      const groupKey = `${container.tripId}:${container.tripContainerId}`;
      if (tripSummary.groups.has(groupKey)) continue;
      tripSummary.groups.set(groupKey, {
        tripContainerId: container.tripContainerId,
        containerNumber: container.containerNumber?.trim() || null,
        expenseCount: 0,
        status: scopeByGroup.get(groupKey) ?? 'IN_PROGRESS',
      });
    }

    const generalKey = `${tripSummary.tripId}:general`;
    if (!tripSummary.groups.has(generalKey)) {
      tripSummary.groups.set(generalKey, {
        tripContainerId: null,
        containerNumber: null,
        expenseCount: 0,
        status: scopeByGroup.get(generalKey) ?? 'IN_PROGRESS',
      });
    }
  }

  return settlements.map((settlement) => {
    const tripKeys = [...(settlementTripKeys.get(settlement.settlementId) ?? new Set<string>())];
    const trips = tripKeys
      .map((key) => tripSummaryByKey.get(key))
      .filter((trip): trip is NonNullable<typeof trip> => Boolean(trip))
      .map((trip) => {
        const groups = [...trip.groups.values()].sort((left, right) => {
          if (left.tripContainerId == null && right.tripContainerId != null) return 1;
          if (left.tripContainerId != null && right.tripContainerId == null) return -1;
          const leftLabel = left.containerNumber ?? '';
          const rightLabel = right.containerNumber ?? '';
          return leftLabel.localeCompare(rightLabel, 'vi');
        });
        const completedGroupCount = groups.filter((group) => group.status === 'COMPLETED').length;
        return {
          tripId: trip.tripId,
          tripCode: trip.tripCode,
          departureDate: trip.departureDate,
          completedGroupCount,
          totalGroupCount: groups.length,
          groups,
        } satisfies SettlementOpsCompletionTrip;
      })
      .sort((left, right) => {
        const leftDate = left.departureDate ?? '';
        const rightDate = right.departureDate ?? '';
        if (leftDate !== rightDate) return leftDate.localeCompare(rightDate);
        return (left.tripCode ?? '').localeCompare(right.tripCode ?? '', 'vi');
      });

    const completedGroupCount = trips.reduce((sum, trip) => sum + trip.completedGroupCount, 0);
    const totalGroupCount = trips.reduce((sum, trip) => sum + trip.totalGroupCount, 0);

    return {
      settlementId: settlement.settlementId,
      opsCompletion: {
        tripCount: trips.length,
        completedGroupCount,
        totalGroupCount,
        trips,
      } satisfies SettlementOpsCompletionSummary,
    };
  });
}

// ─── Trip Expense Photos ──────────────────────────────────────────────────────

export async function addExpensePhoto(tripExpenseId: number, storageKey: string, uploadedBy: number | null) {
  const [inserted] = await db.insert(s.tripExpensePhotos).values({
    tripExpenseId,
    storageKey,
    uploadedBy,
  }).returning();
  return inserted;
}

export async function getExpensePhotos(tripExpenseId: number) {
  return db.select({
    id: s.tripExpensePhotos.id,
    storageKey: s.tripExpensePhotos.storageKey,
    uploadedAt: s.tripExpensePhotos.uploadedAt,
  }).from(s.tripExpensePhotos)
    .where(eq(s.tripExpensePhotos.tripExpenseId, tripExpenseId))
    .orderBy(desc(s.tripExpensePhotos.uploadedAt));
}

/**
 * N1 ownership precheck for the forwarder expense-photo endpoints. Returns the
 * expense id when `tripExpenses.forwarderId === forwarderId`, else null. A NULL
 * forwarderId (accountant/manager-created) never matches a forwarder. GET-list
 * and POST gate on this so an unowned expense yields 404 — not 403 — which
 * removes the photo-id existence oracle on a security-sensitive path.
 */
/** Trip link for an owned expense (scope check downstream in the route). */
export async function getExpenseTripLink(expenseId: number): Promise<number | null> {
  const [row] = await db.select({ tripId: s.tripExpenses.tripId })
    .from(s.tripExpenses)
    .where(eq(s.tripExpenses.id, expenseId))
    .limit(1);
  return row?.tripId ?? null;
}

/** Forwarder expense-type catalog rows (policy snapshot inputs). */
export async function listForwarderExpenseTypeRows() {
  return db.select({
    code: s.forwarderExpenseTypes.code,
    name: s.forwarderExpenseTypes.name,
    requiresInvoice: s.forwarderExpenseTypes.requiresInvoice,
    substituteEvidenceAllowed: s.forwarderExpenseTypes.substituteEvidenceAllowed,
    noInvoiceEvidenceTypes: s.forwarderExpenseTypes.noInvoiceEvidenceTypes,
    noInvoicePerItemLimit: s.forwarderExpenseTypes.noInvoicePerItemLimit,
    noInvoicePerDayLimit: s.forwarderExpenseTypes.noInvoicePerDayLimit,
  }).from(s.forwarderExpenseTypes)
    .orderBy(s.forwarderExpenseTypes.name);
}

export async function getForwarderOwnedExpenseId(
  expenseId: number,
  forwarderId: number,
): Promise<number | null> {
  const [row] = await db.select({ id: s.tripExpenses.id })
    .from(s.tripExpenses)
    .innerJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
    .where(and(
      eq(s.tripExpenses.id, expenseId),
      eq(s.tripExpenses.forwarderId, forwarderId),
      sql<boolean>`EXISTS (
        SELECT 1
        FROM user_shipment_links scoped_assignment
        WHERE scoped_assignment.user_id = ${forwarderId}
          AND scoped_assignment.shipment_id = ${s.trips.shipmentId}
      )`,
    ))
    .limit(1);
  return row?.id ?? null;
}

export async function deleteExpensePhoto(photoId: number, forwarderId: number) {
  return db.transaction(async (executor) => {
    // Verify ownership and current shipment scope in the same transaction as
    // deletion so an admin revocation is an effective authorization boundary.
    const [photo] = await executor.select({
      id: s.tripExpensePhotos.id,
      storageKey: s.tripExpensePhotos.storageKey,
      forwarderId: s.tripExpenses.forwarderId,
      tripId: s.tripExpenses.tripId,
    }).from(s.tripExpensePhotos)
      .innerJoin(s.tripExpenses, eq(s.tripExpensePhotos.tripExpenseId, s.tripExpenses.id))
      .where(eq(s.tripExpensePhotos.id, photoId))
      .limit(1);
    if (!photo || photo.forwarderId !== forwarderId) return null;
    await assertForwarderMutableTripScope(photo.tripId, forwarderId, executor);
    await executor.delete(s.tripExpensePhotos).where(eq(s.tripExpensePhotos.id, photoId));
    return { storageKey: photo.storageKey };
  });
}

export async function listActiveSuppliersForForwarder() {
  return db
    .select({
      id: s.suppliers.id,
      name: operationalName(s.suppliers.shortName, s.suppliers.name),
      contactPerson: s.suppliers.contactPerson,
      phone: s.suppliers.phone,
    })
    .from(s.suppliers)
    .where(and(isNull(s.suppliers.deletedAt), eq(s.suppliers.status, 'ACTIVE')));
}

/** Executor-default read for the trips route leaf (route stays db-free). */
export async function getTripExpensesForRoute(tripId: number) {
  return getTripExpenses(db, tripId);
}
