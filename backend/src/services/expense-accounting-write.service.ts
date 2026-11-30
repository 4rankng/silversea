import { and, eq, isNull, inArray, notInArray, or } from 'drizzle-orm';
import { DriverIncidentalCostType, Role, TxnType, type ExpenseSourceRef, type ExpenseAccountingUpdate, type ExpenseSourceKind } from '@tingting/shared';
import * as s from '../db/schema';
import type { AuthUser } from '../middleware/auth';
import type { Executor, Tx } from './trip-shared';
import { ApiError } from '../errors';
import { assertDriverCostOnOwnCarrier } from './trip-carrier-scope';
import { assertShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { assertShipmentCostUnlocked } from './shipment-cost-lock.service';
import { assertExpenseSourceMutable, ensureLegacyExpenseSource, assertActiveExpensePayer, hydrateExpenseAccountingSource, type ExpenseAccountingSource } from './expense-accounting-source.service';
import { propagateRecordedExpense } from './source-change.service';
import { lockApplicationOwnedUniqueness } from './application-owned-uniqueness.service';
import { lockTripFinancialAuthority } from './trip-financial-authority-lock.service';
import { assertExpenseOwnerWriteScope } from './expense-owner-scope.service';
import { assertExpenseEvidenceAttachments } from './expense-accounting-evidence.service';
import { refreshExpenseTripCosts } from './expense-trip-cost.service';
import { recomputeOpsSettlementTotal } from './ops-settlements.service';
import { LedgerService } from './ledger.service';
import { linkExpenseToRealTrip } from './expense-source-trip-link.service';
import { assertActorCanAccessShipment } from './shipment-coordination.service';
import { releaseAutoOffsetAndFindActiveManualLink } from './advance-shared.service';
import { resolveExpenseCommandId } from './expense-command-id.service';
import { duplicateOpsInvoiceMessage, findLiveDuplicateOpsInvoiceNumber } from './ops-expenses.service';

export type ExpenseActor = Pick<AuthUser, 'userId' | 'role'>;
export function requireExpenseFinance(actor: ExpenseActor) {
  if (![Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT].includes(actor.role)) throw new ApiError(403, 'Chỉ kế toán hoặc quản lý được ghi nhận nghiệp vụ tài chính này.');
}
export function assertExpenseActorScope(actor: ExpenseActor, row: ExpenseAccountingSource) {
  if ([Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.CUS].includes(actor.role)) return;
  if ([Role.OPS, Role.DRIVER].includes(actor.role) && (row.payerUserId === actor.userId || row.recordedById === actor.userId)) return;
  throw new ApiError(404, 'Không tìm thấy khoản chi trong phạm vi của bạn.');
}
export async function getExpenseForCommand(executor: Executor, actor: ExpenseActor, ref: ExpenseSourceRef) {
  const [link] = await executor.select({ tripId: s.expenseAccountingSources.tripId }).from(s.expenseAccountingSources)
    .where(and(eq(s.expenseAccountingSources.sourceKind, ref.sourceKind), eq(s.expenseAccountingSources.sourceId, ref.sourceId)));
  const [native] = !link?.tripId && ref.sourceKind === 'TRIP' ? await executor.select({ tripId: s.tripExpenses.tripId }).from(s.tripExpenses).where(eq(s.tripExpenses.id, ref.sourceId))
    : !link?.tripId && ref.sourceKind === 'DRIVER' ? await executor.select({ tripId: s.driverIncidentalCosts.tripId }).from(s.driverIncidentalCosts).where(eq(s.driverIncidentalCosts.id, ref.sourceId)) : [];
  const tripId = link?.tripId ?? native?.tripId;
  if (tripId) {
    const [trip] = await executor.select({ pairId: s.trips.activeTripPairId }).from(s.trips).where(eq(s.trips.id, tripId));
    const [pair] = trip?.pairId ? await executor.select().from(s.tripPairs).where(eq(s.tripPairs.id, trip.pairId)) : [];
    await lockTripFinancialAuthority(executor, pair?.status === 'ACTIVE' ? [pair.firstTripId, pair.secondTripId] : [tripId]);
  }
  const row = await ensureLegacyExpenseSource(executor, ref.sourceKind, ref.sourceId, actor.userId);
  assertExpenseActorScope(actor, row);
  await assertExpenseOwnerWriteScope(executor, actor, row);
  if (actor.role === Role.CUS) await assertActorCanAccessShipment(executor, row.shipmentId, { ...actor, username: null, email: null, fullName: null });
  if (row.version !== ref.expectedVersion) throw new ApiError(409, `Khoản ${ref.sourceKind}-${ref.sourceId} đã thay đổi. Vui lòng tải lại.`);
  if (row.status !== 'RECORDED') throw new ApiError(409, 'Khoản chi đã hủy.');
  return row;
}

export async function auditExpenseChange(tx: Tx, actor: ExpenseActor, before: ExpenseAccountingSource, after: ExpenseAccountingSource, reason: string) {
  await tx.insert(s.auditLogs).values({ userId: actor.userId, message: 'EXPENSE_ACCOUNTING_UPDATED', entityType: 'expense_accounting_source', entityId: before.id,
    payload: { reason, before, after } });
}

export async function updateAccountingExpense(tx: Tx, actor: ExpenseActor, kind: ExpenseSourceKind, id: number, input: ExpenseAccountingUpdate) {
  // SIL-682: the tiền-đường dialog's save loop sends expense_accounting_sources.id;
  // normalize to the native id before the identity guard below compares it.
  const nativeId = await resolveExpenseCommandId(tx, kind, id);
  if (input.tripId) await lockTripFinancialAuthority(tx, [input.tripId]);
  const before = await getExpenseForCommand(tx, actor, { sourceKind: kind, sourceId: nativeId, expectedVersion: input.expectedVersion });
  if (before.sourceKind !== kind || before.sourceId !== nativeId) throw new ApiError(409, 'Điều chỉnh từ nguồn chi phí gốc; không sửa bản liên kết chuyến.');
  if (input.tripId && Object.keys(input).every(key => ['tripId', 'expectedVersion', 'reason'].includes(key))) {
    requireExpenseFinance(actor);
    await assertShipmentAccountingUnlocked(tx, before.shipmentId);
    let linked = await linkExpenseToRealTrip(tx, before, input.tripId);
    const [updated] = await tx.update(s.expenseAccountingSources).set({ version: before.version + 1 }).where(eq(s.expenseAccountingSources.id, linked.id)).returning();
    linked = await hydrateExpenseAccountingSource(tx, updated);
    if (linked.confirmedAt) linked = await syncExpenseBillingSource(tx, linked, actor.userId);
    await auditExpenseChange(tx, actor, before, linked, input.reason);
    return linked;
  }
  if (input.tripId) throw new ApiError(400, 'Liên kết chuyến là thao tác riêng để giữ nguyên lịch sử chi phí.');
  const evidenceOnly = Object.keys(input).every(key => ['expectedVersion', 'reason', 'photoStorageKeys'].includes(key));
  if (!evidenceOnly) {
    await assertExpenseSourceMutable(tx, before);
    // SIL-679 r2 (QA comment 3834 §3a) — the accounting-side money edit is a
    // lot-cost write: under an ACTIVE cost lock it 409s with the lock
    // message (the Q5 question the customer verdict answered; the audit
    // doc's ungated boundary is superseded). Evidence-only edits keep their
    // existing governance, and the trip-link branch above stays untouched.
    await assertShipmentCostUnlocked(tx, before.shipmentId);
  }
  if (input.photoStorageKeys) await assertExpenseEvidenceAttachments(tx, actor, before, input.photoStorageKeys);
  if (input.photoStorageKeys && (before.confirmedAt || before.reconciliationId)
    && before.photoStorageKeys.some(key => !input.photoStorageKeys!.includes(key))) throw new ApiError(409, 'Giữ nguyên chứng từ đã đối chiếu; chỉ bổ sung ảnh.');
  if (actor.role === Role.CUS) {
    const permitted = new Set(['expectedVersion', 'reason', 'customerChargeAmount', 'recoveryNote']);
    if (Object.keys(input).some(key => !permitted.has(key))) throw new ApiError(403, 'CUS chỉ được xác định khoản thu khách và ghi chú.');
  } else if ([Role.OPS, Role.DRIVER].includes(actor.role)) {
    if (input.customerChargeAmount !== undefined || input.payerKind !== undefined || input.payerUserId !== undefined) throw new ApiError(403, 'Không được tự thay đổi khoản thu khách hoặc người thực chi.');
    // Card 182300 — chiphispec §1: system-recorded road money ("Tiền đường"
    // ROAD_ALLOWANCE / "Phí nâng-hạ theo vùng" LIFT_DROP_ZONE) is written by
    // the system and adjusted by kế toán only. The driver UI hides "Sửa khoản
    // chi" on these rows; the API must not trust that UI — ANY non-finance
    // update (amount, name, date, note or evidence) of such a DRIVER row is
    // refused outright. The NATIVE costType is the authority (the accounting
    // source's expenseTypeCode metadata can lag for norm rows), and finance
    // keeps editing through the requireExpenseFinance branch / phơi phiếu.
    if (kind === 'DRIVER') {
      const [native] = await tx.select({ costType: s.driverIncidentalCosts.costType })
        .from(s.driverIncidentalCosts).where(eq(s.driverIncidentalCosts.id, nativeId)).limit(1);
      if (native?.costType === DriverIncidentalCostType.ROAD_ALLOWANCE || native?.costType === DriverIncidentalCostType.LIFT_DROP_ZONE) {
        throw new ApiError(403, 'Khoản này do hệ thống tự ghi nhận — kế toán điều chỉnh tại màn hình phơi phiếu.');
      }
    }
  } else requireExpenseFinance(actor);
  const payerId = input.payerUserId === undefined ? before.payerUserId : input.payerUserId;
  const payerKind = input.payerKind ?? before.payerKind;
  if (payerKind === 'USER' && !payerId) throw new ApiError(400, 'Chọn người thực chi.');
  if (payerId) await assertActiveExpensePayer(tx, payerId);
  let payableEntityType = before.payableEntityType;
  let payableEntityId = before.payableEntityId;
  if (payerKind === 'COMPANY') { payableEntityType = null; payableEntityId = null; }
  if (payerKind === 'USER' && payerId !== before.payerUserId) {
    const payer = await assertActiveExpensePayer(tx, payerId!);
    if (payer.role === Role.OPS) { payableEntityType = 'FORWARDER'; payableEntityId = payer.id; }
    else if (payer.role === Role.DRIVER) {
      const [driver] = await tx.select({ id: s.drivers.id }).from(s.drivers).where(eq(s.drivers.userId, payer.id));
      if (!driver) throw new ApiError(400, 'Tài khoản chưa liên kết lái xe.');
      payableEntityType = 'DRIVER'; payableEntityId = driver.id;
    } else throw new ApiError(400, 'Người thực chi phải là Ops hoặc lái xe.');
  }
  const { reason } = input;
  if (kind === 'INVOICE') throw new ApiError(409, 'Sửa chi phí hóa đơn từ hồ sơ hóa đơn kết hợp để giữ đồng bộ nguồn.');
  // CR-010 E2 (SIL-882) — the inline Số HĐ edit obeys the create path's
  // one-invoice-per-lot law: case/whitespace-insensitive, self-excluding so
  // re-saving the row's own paper number never 409s.
  if (kind === 'OPS' && input.invoiceNumber != null && input.invoiceNumber.trim() !== (before.invoiceNumber ?? '').trim()) {
    const invoiceHit = await findLiveDuplicateOpsInvoiceNumber(before.shipmentId, input.invoiceNumber, tx);
    if (invoiceHit && invoiceHit.id !== nativeId) throw new ApiError(409, duplicateOpsInvoiceMessage(input.invoiceNumber.trim()));
  }
  if (kind === 'OPS' && payerKind !== 'COMPANY' && (payerKind !== 'USER' || payableEntityType !== 'FORWARDER')) throw new ApiError(400, 'Khoản chi Ops phải giữ người chi Ops; thêm chi công ty từ bảng kế toán.');
  // Card 20261005 — nguồn DRIVER không còn bắt buộc có "người chi": đường sửa của
  // lái xe (DriverExpenseCorrection) không gửi trường payer, và drawer của kế
  // toán ẩn Bên thực chi với nguồn DRIVER, nên payer null (chưa quyết định) phải
  // được đi qua. Người chi đã quyết định vẫn phải đúng luật: nhân viên chi thì
  // phải là lái xe được phân công, công ty chi thì không liên kết phải trả.
  if (kind === 'DRIVER' && payerKind != null && payerKind !== 'COMPANY' && (payerKind !== 'USER' || payableEntityType !== 'DRIVER')) throw new ApiError(400, 'Khoản chi lái xe phải liên kết đúng lái xe.');
  const metadata = { payerKind: payerKind === 'SUPPLIER' ? null : payerKind, costGroup: input.costGroup ?? before.costGroup, feeName: input.feeName ?? before.feeName,
    invoiceNumber: input.invoiceNumber === undefined ? before.invoiceNumber : input.invoiceNumber,
    invoiceDate: input.invoiceDate === undefined ? before.invoiceDate : input.invoiceDate,
    recoveryNote: input.recoveryNote === undefined ? before.recoveryNote : input.recoveryNote,
    customerChargeAmount: input.customerChargeAmount === undefined ? before.customerChargeAmount : String(input.customerChargeAmount),
    photoStorageKeys: input.photoStorageKeys ?? before.photoStorageKeys };
  // CR12-04 (SIL-1465) — the Phiếu-thu declaration patch: undefined keeps the
  // stored pair. OPS/TRIP write their is_receipt/receipt_number columns
  // directly; a DRIVER row maps the pair onto its own declaration law below
  // (evidence_kind = 'RECEIPT' + receipt_number — SIL-1470).
  const receiptPatch = {
    isReceipt: input.isReceipt === undefined ? before.isReceipt : (input.isReceipt ?? false),
    receiptNumber: input.receiptNumber === undefined ? before.receiptNumber : (input.receiptNumber?.trim() || null),
  };
  const amount = input.amount === undefined ? before.amount : String(input.amount);
  if (metadata.costGroup === 'DRIVER_ROAD' && Number(metadata.customerChargeAmount ?? 0) !== 0) throw new ApiError(400, 'Tiền đường không thu khách; khoản thu phải thuộc chi phí lô hàng.');
  if (input.driverCostType && kind !== 'DRIVER') throw new ApiError(400, 'Loại phí lái xe chỉ áp dụng cho khoản chi lái xe.');
  const expenseDate = input.expenseDate ?? before.expenseDate;
  const note = input.note === undefined ? before.note : input.note;
  if (kind === 'OPS') {
    await tx.update(s.opsExpenseEntries).set({ ...metadata, ...receiptPatch, amount, paidAt: expenseDate, note,
      ...(payerId ? { paidById: payerId } : {}), updatedAt: new Date() }).where(eq(s.opsExpenseEntries.id, nativeId));
    // SIL-751 r4 — the phiếu header is the sum of its lines: an accountant
    // amount edit on a settlement-linked entry moves the stored frozen total
    // in the SAME transaction. OS-2611-0005 printed a stored 1.080.000₫ over
    // 1.070.000₫ of lines because exactly this edit path skipped the
    // recompute; readers now also derive at read time (defense in depth).
    const [linkedSettlement] = await tx
      .select({ opsSettlementId: s.opsExpenseEntries.opsSettlementId })
      .from(s.opsExpenseEntries)
      .where(eq(s.opsExpenseEntries.id, nativeId))
      .limit(1);
    if (linkedSettlement?.opsSettlementId != null) {
      await recomputeOpsSettlementTotal(tx, linkedSettlement.opsSettlementId);
    }
  }
  if (kind === 'OPS' && input.photoStorageKeys) {
    const photos = await tx.select().from(s.opsExpensePhotos).where(eq(s.opsExpensePhotos.opsExpenseId, nativeId));
    const removed = photos.filter(photo => !input.photoStorageKeys!.includes(photo.storageKey));
    if (removed.length) await tx.delete(s.opsExpensePhotos).where(inArray(s.opsExpensePhotos.id, removed.map(photo => photo.id)));
    const added = input.photoStorageKeys.filter(key => !photos.some(photo => photo.storageKey === key));
    if (added.length) await tx.insert(s.opsExpensePhotos).values(added.map(storageKey => ({ opsExpenseId: nativeId, storageKey, uploadedById: actor.userId }))).onConflictDoNothing();
    if (input.photoStorageKeys.length) await tx.delete(s.expenseAccountingEvidence).where(and(eq(s.expenseAccountingEvidence.expenseAccountingSourceId, before.id), notInArray(s.expenseAccountingEvidence.storageKey, input.photoStorageKeys)));
    else await tx.delete(s.expenseAccountingEvidence).where(eq(s.expenseAccountingEvidence.expenseAccountingSourceId, before.id));
  }
  if (kind === 'DRIVER') await tx.update(s.driverIncidentalCosts).set({ ...metadata, ...(input.driverCostType ? { costType: input.driverCostType } : {}), amount, occurredAt: expenseDate, note,
    ...(payableEntityId ? { driverId: payableEntityId } : {}), receiptStorageKey: metadata.photoStorageKeys[0] ?? null,
    // SIL-1470 — cờ Phiếu thu của dòng lái xe = evidence_kind 'RECEIPT'
    // (SIL-769), số giấy = receipt_number. Chỉ chạm cờ khi lời vá đổi trạng
    // thái khai báo: một bản vá khác không được xóa phân loại 'INVOICE' mà
    // lái xe đã ghi.
    ...(input.isReceipt === undefined ? {}
      : input.isReceipt
        ? (before.isReceipt ? {} : { evidenceKind: 'RECEIPT' as const })
        : (before.isReceipt ? { evidenceKind: null } : {})),
    receiptNumber: receiptPatch.receiptNumber }).where(eq(s.driverIncidentalCosts.id, nativeId));
  if (kind === 'TRIP') {
    await tx.update(s.tripExpenses).set({ costGroup: metadata.costGroup, feeName: metadata.feeName, recoveryNote: metadata.recoveryNote,
      buyAmount: amount, sellAmount: metadata.customerChargeAmount ?? '0', expenseDate, note,
      invoiceNumber: metadata.invoiceNumber, invoiceDate: metadata.invoiceDate,
      ...receiptPatch,
      forwarderId: payerKind === 'USER' ? payerId : null, supplierId: payerKind === 'SUPPLIER' ? payableEntityId : null,
      settlementMethod: payerKind === 'USER' ? 'OPS_ADVANCE' : 'COMPANY_DIRECT', updatedAt: new Date(),
    }).where(eq(s.tripExpenses.id, nativeId));
  }
  const [link] = await tx.update(s.expenseAccountingSources).set({ version: before.version + 1, updatedAt: new Date() })
    .where(eq(s.expenseAccountingSources.id, before.id)).returning();
  let after = await hydrateExpenseAccountingSource(tx, link);
  if (!evidenceOnly && after.linkedTripExpenseId) after = await syncExpenseBillingSource(tx, after, actor.userId);
  await auditExpenseChange(tx, actor, before, after, reason);
  return after;
}

/** Customer-billing projection keeps one source ID; no cash or vendor expense is fabricated. */
export async function syncExpenseBillingSource(tx: Tx, source: ExpenseAccountingSource, actorId: number) {
  source = await linkExpenseToRealTrip(tx, source);
  if (source.customerChargeAmount == null) throw new ApiError(409, 'Chưa xác định khoản thu khách.');
  if (!source.tripId && !source.linkedTripExpenseId) return source; // Shipment costs remain available before dispatch.
  const charge = Number(source.customerChargeAmount);
  const principal = Math.min(Number(source.amount), charge);
  const fields = { buyAmount: source.amount, sellAmount: source.customerChargeAmount,
    recoverablePrincipalAmount: String(principal), serviceFeeAmount: String(charge - principal), expenseDate: source.expenseDate,
    invoiceNumber: source.invoiceNumber, invoiceDate: source.invoiceDate, note: source.note, costGroup: source.costGroup, feeName: source.feeName,
    updatedAt: new Date() };
  let expenseId = source.linkedTripExpenseId;
  if (expenseId) {
    const [expense] = await tx.select().from(s.tripExpenses).where(eq(s.tripExpenses.id, expenseId)).for('update');
    if (!expense) throw new ApiError(409, 'Nguồn chi phí của chứng từ không còn tồn tại.');
    await tx.update(s.tripExpenses).set({ ...fields, version: expense.version + 1 }).where(eq(s.tripExpenses.id, expenseId));
  } else {
    const type = source.costGroup === 'INVOICED_LIFT' ? 'LIFTING' : source.costGroup === 'INVOICED_DROP' ? 'LOWERING' : 'OTHER';
    const [expense] = await tx.insert(s.tripExpenses).values({ ...fields, tripId: source.tripId!, createdBy: actorId,
      expenseType: type, settlementMethod: 'COMPANY_DIRECT', approvalStatus: 'RECORDED',
      noInvoiceEvidenceTypes: source.photoStorageKeys.length > 0 ? ['RECEIPT'] : [],
    }).returning();
    expenseId = expense.id;
    const [linked] = await tx.update(s.expenseAccountingSources).set({ linkedTripExpenseId: expenseId }).where(eq(s.expenseAccountingSources.id, source.id)).returning();
    source = await hydrateExpenseAccountingSource(tx, linked);
  }
  if (expenseId) await propagateRecordedExpense(tx, { expenseId });
  return source;
}

/** Dispatch invokes this after linking the real trip and its source containers. */
export async function syncShipmentExpenseSources(tx: Tx, shipmentId: number, actorId: number) {
  const links = await tx.select().from(s.expenseAccountingSources).where(and(eq(s.expenseAccountingSources.shipmentId, shipmentId),
    eq(s.expenseAccountingSources.status, 'RECORDED'), isNull(s.expenseAccountingSources.tripId)));
  for (const link of links) {
    const before = await hydrateExpenseAccountingSource(tx, link);
    let after = await linkExpenseToRealTrip(tx, before);
    if (!after.tripId) continue;
    if (after.confirmedAt || after.sourceKind === 'INVOICE') after = await syncExpenseBillingSource(tx, after, actorId);
    const [updated] = await tx.update(s.expenseAccountingSources).set({ version: after.version + 1 }).where(eq(s.expenseAccountingSources.id, after.id)).returning();
    await auditExpenseChange(tx, { userId: actorId, role: Role.ACCOUNTANT }, before, await hydrateExpenseAccountingSource(tx, updated), 'Liên kết công việc thực tế khi phát lệnh');
  }
}

/** Card 2026-10-05_373 — the CONFIRM-side twin of `assertDriverCostOnOwnCarrier`
 *  (phoi-phieu-control.service.ts, the "Từ chối" / void path).
 *
 *  Spec: đối chiếu / từ chối / sửa a driver-entered cost is an XE NHÀ action; on
 *  XE NGOÀI the driver never enters the cost, so the accountant owns the row and
 *  must record it themselves. No carrier gate existed when a driver cost was
 *  recorded (`expense-accounting-source.service.ts` never reads `carrierType`),
 *  so such a row can exist on an external-carrier trip today — this closes it.
 *
 *  It is deliberately a SEPARATE guard from the void one rather than a shared
 *  export: the two paths are owned in different files and each refusal names its
 *  own action ("đối chiếu" here, "từ chối" there), so one message cannot serve
 *  both. Carrier type lives on `tripCarrierInfo` (1:1 per trip) and a trip with
 *  no carrier row is in-house by the column default. */
export async function confirmAccountingExpenses(tx: Tx, actor: ExpenseActor, entries: ExpenseSourceRef[]) {
  requireExpenseFinance(actor);
  // SIL-682: normalize the dialog's sources-PK id space to native ids BEFORE
  // the dedupe/trip lookups, so every downstream query works in one id space.
  const normalizedEntries = await Promise.all(entries.map(async ref => ({
    ...ref, sourceId: await resolveExpenseCommandId(tx, ref.sourceKind, ref.sourceId),
  })));
  const keys = normalizedEntries.map(ref => `${ref.sourceKind}:${ref.sourceId}`);
  if (new Set(keys).size !== entries.length) throw new ApiError(400, 'Khoản chi bị chọn trùng.');
  const links = normalizedEntries.length ? await tx.select().from(s.expenseAccountingSources).where(or(...normalizedEntries.map(ref =>
    and(eq(s.expenseAccountingSources.sourceKind, ref.sourceKind), eq(s.expenseAccountingSources.sourceId, ref.sourceId))))) : [];
  const tripIds = links.map(l => l.tripId).filter((id): id is number => id != null);
  for (const [kind, table] of [['TRIP', s.tripExpenses], ['DRIVER', s.driverIncidentalCosts]] as const) {
    const ids = normalizedEntries.filter(e => e.sourceKind === kind).map(e => e.sourceId);
    if (ids.length) tripIds.push(...(await tx.select({ tripId: table.tripId }).from(table).where(inArray(table.id, ids))).map(row => row.tripId));
  }
  const trips = tripIds.length ? await tx.select().from(s.trips).where(inArray(s.trips.id, tripIds)) : [];
  const pairIds = trips.map(t => t.activeTripPairId).filter((id): id is number => id != null);
  const pairs = pairIds.length ? await tx.select().from(s.tripPairs).where(inArray(s.tripPairs.id, pairIds)) : [];
  await lockTripFinancialAuthority(tx, [...tripIds, ...pairs.flatMap(p => [p.firstTripId, p.secondTripId])]);
  const result: ExpenseAccountingSource[] = [];
  for (const ref of [...normalizedEntries].sort((a, b) => `${a.sourceKind}:${a.sourceId}`.localeCompare(`${b.sourceKind}:${b.sourceId}`))) {
    const before = await getExpenseForCommand(tx, actor, ref);
    await assertShipmentAccountingUnlocked(tx, before.shipmentId);
    if (before.paymentHistoryUnattributed) throw new ApiError(409, 'Lịch sử thu/chi chưa được phân bổ cho khoản chi cũ; không thể tạo nghĩa vụ thanh toán mới.');
    if (before.confirmedAt) throw new ApiError(409, `Khoản ${ref.sourceKind}-${ref.sourceId} đã đối chiếu.`);
    // Card 2026-10-05_373: the xe-nhà rule is scoped to DRIVER-entered costs
    // ONLY. OPS/TRIP rows are the accountant's own entries and confirm normally
    // on every carrier type — gating the whole function would block legitimate
    // work on xe ngoài trips.
    if (before.sourceKind === 'DRIVER') await assertDriverCostOnOwnCarrier(tx, before.tripId, 'đối chiếu');
    if (before.sourceKind === 'TRIP' && before.payableEntityType === 'FORWARDER') {
      // FB-033 (card 211026014819): the create-hook auto-offset settlement is
      // released here too — đối chiếu must not dead-end on a settlement the
      // Ops's own save booked milliseconds earlier. A MANUAL phiếu hoàn ứng
      // keeps the refusal.
      const { manualLink } = await releaseAutoOffsetAndFindActiveManualLink(tx, before.sourceId, 'Kế toán đối chiếu khoản chi hộ — gở bút toán tự đối trừ lập kèm lúc tạo');
      if (manualLink) throw new ApiError(409, 'Khoản chi đã ghi nhận trong phiếu hoàn ứng hiện hành; không đối chiếu lại.');
    }
    // Card 20261005 — nguồn DRIVER bỏ điều kiện "người chi": chi phí lái xe không
    // còn khái niệm Người chi (form lái xe gỡ, drawer kế toán ẩn với nguồn
    // DRIVER), nên yêu cầu payerKind ở đây sẽ làm mọi khoản chi lái xe không bao
    // giờ đối chiếu được. Nguồn OPS/TRIP giữ nguyên luật cũ.
    if (!before.costGroup || before.customerChargeAmount == null || (before.sourceKind !== 'DRIVER' && !before.payerKind)) throw new ApiError(409, 'Hoàn thiện phân loại, người chi và khoản thu khách trước khi đối chiếu.');
    // QA 28/11 finding 02 — the Nov 22 approval rule (Folio ch6: "Kế toán bấm
    // được nút duyệt ngay cả khi khoản chi chưa đính kèm đủ hình ảnh chứng
    // từ") SUPERSEDES the SIL-1097 evidence gate here: a valid no-invoice
    // expense Ops was allowed to save must be approvable as-is, individually
    // and in bulk — the row's evidence state stays VISIBLE (Chưa có ảnh / số
    // HĐ "X") but never blocks the confirm. The pending fee was stranding the
    // lot (blocked lock / Debit selection / export) with no approval path
    // that matched the allowed Ops entry.
    // CR-010 E2 (SIL-882) — the INVOICED_ "số + ngày hóa đơn" gate is gone:
    // a row carrying a Số HĐ without Ngày HĐ (and every 'unc'/no-invoice fee)
    // confirms as-is. Số tiền/Số HĐ stay fixable in place on the Chi phí Ops
    // board; the frozen phiếu surfaces read whatever the row holds.
    const [row] = await tx.update(s.expenseAccountingSources).set({ confirmedById: actor.userId, confirmedAt: new Date(),
      version: before.version + 1, updatedAt: new Date() }).where(eq(s.expenseAccountingSources.id, before.id)).returning();
    const after = await syncExpenseBillingSource(tx, await hydrateExpenseAccountingSource(tx, row), actor.userId);
    if ((after.sourceKind !== 'TRIP' || after.payableEntityType === 'FORWARDER') && after.payableEntityType && after.payableEntityId) {
      const amount = Number(after.amount);
      await LedgerService.postEntry(tx, { txnType: TxnType.VENDOR_EXPENSE, entityType: after.payableEntityType, entityId: after.payableEntityId,
        debit: after.payableEntityType === 'FORWARDER' ? amount : 0, credit: after.payableEntityType === 'FORWARDER' ? 0 : amount,
        receiptId: `EXPENSE_SOURCE:${after.id}`, txnId: after.id, note: `Chi phí ${after.feeName}` });
    }
    if (after.sourceKind === 'DRIVER' && after.tripId) await refreshExpenseTripCosts(tx, after.tripId);
    await auditExpenseChange(tx, actor, before, after, 'Đối chiếu chi phí');
    result.push(after);
  }
  return result;
}

/** SIL-779 — the REJECT-side twin of `confirmAccountingExpenses` and the
 *  lot-agnostic sibling of phoi-phieu's `voidPhoiPhieuRow`: the accountant
 *  refuses a department-entered cost claim from the centralized đối soát
 *  table. The source leaves the book (`status='VOIDED'`, history kept — the
 *  accounting rule) and the native claim is flagged REJECTED, not VOIDED:
 *  "Từ chối" is the accountant's verdict on the department's claim, distinct
 *  from the accountant removing their own row (phoi-phieu xóa khoản). The ops
 *  wallet buckets both flags into its REJECTED money math, so the balances
 *  are unaffected either way. CONFIRMED rows stay refused with a pointer to
 *  `correctAccountingExpense`, exactly like the void twin. */
export async function rejectAccountingExpense(tx: Tx, actor: ExpenseActor, kind: ExpenseSourceKind, id: number, input: { expectedVersion: number; reason: string }) {
  requireExpenseFinance(actor);
  if (kind === 'INVOICE') throw new ApiError(409, 'Hóa đơn kết hợp xử lý tại bảng theo dõi hóa đơn; từ chối chỉ áp dụng chi phí bộ phận khai báo.');
  // SIL-682 id-space law: normalize before the identity guard compares ids.
  const nativeId = await resolveExpenseCommandId(tx, kind, id);
  const before = await getExpenseForCommand(tx, actor, { sourceKind: kind, sourceId: nativeId, expectedVersion: input.expectedVersion });
  if (before.sourceKind !== kind || before.sourceId !== nativeId) throw new ApiError(409, 'Từ chối từ nguồn chi phí gốc; không xử lý bản liên kết chuyến.');
  await assertShipmentAccountingUnlocked(tx, before.shipmentId);
  // SIL-679 r2: the rejection is a lot-cost write — the row's amount leaves
  // the lot's cost totals — so an ACTIVE cost lock 409s here like everywhere.
  await assertShipmentCostUnlocked(tx, before.shipmentId);
  if (before.paymentHistoryUnattributed) throw new ApiError(409, 'Lịch sử thu/chi chưa được phân bổ cho khoản chi cũ; không thể từ chối.');
  if (before.confirmedAt) throw new ApiError(409, `Khoản ${kind}-${nativeId} đã đối chiếu — dùng điều chỉnh thay vì từ chối.`);
  if (before.reconciliationId) throw new ApiError(409, 'Khoản đã thuộc đợt hoàn ứng; mở đợt trước khi từ chối.');
  // Card 2026-10-05_373: rejecting a driver-entered cost is an xe-nhà action
  // only; on xe ngoài the driver never enters the cost.
  if (before.sourceKind === 'DRIVER') await assertDriverCostOnOwnCarrier(tx, before.tripId, 'từ chối');
  // FB-033 (card 211026014819) — a chi-hộ TRIP claim books a live advance
  // settlement shadow at create time. Confirm releases it before opposing the
  // row; reject must too, or the rejected claim keeps consuming the
  // forwarder's advance. A MANUAL phiếu hoàn ứng keeps the refusal.
  if (before.sourceKind === 'TRIP' && before.payableEntityType === 'FORWARDER') {
    const { manualLink } = await releaseAutoOffsetAndFindActiveManualLink(tx, nativeId, input.reason);
    if (manualLink) throw new ApiError(409, 'Khoản chi đã ghi nhận trong phiếu hoàn ứng hiện hành; không từ chối được.');
  }
  await tx.update(s.expenseAccountingSources).set({ status: 'VOIDED', updatedAt: new Date() })
    .where(eq(s.expenseAccountingSources.id, before.id));
  if (before.sourceKind === 'OPS') {
    // CR-010 E2 (SIL-882) — the reason rides the row so /ops/wallet can show
    // why it was refused; who/when live in the audit row below.
    await tx.update(s.opsExpenseEntries).set({ approvalStatus: 'REJECTED', rejectionReason: input.reason.trim(), updatedAt: new Date() })
      .where(eq(s.opsExpenseEntries.id, nativeId));
    // CR-010 E2 (SIL-882) — "tự động gỡ khỏi Ghép bộ / Chi phí - Quyết toán":
    // a row frozen into a DRAFT phiếu quyết toán leaves it and the phiếu's
    // frozen total recomputes; an issued phiếu refuses the reject.
    const [frozen] = await tx.select({ opsSettlementId: s.opsExpenseEntries.opsSettlementId })
      .from(s.opsExpenseEntries).where(eq(s.opsExpenseEntries.id, nativeId)).limit(1);
    if (frozen?.opsSettlementId != null) {
      const [phiếu] = await tx.select({ status: s.opsSettlements.status })
        .from(s.opsSettlements).where(eq(s.opsSettlements.id, frozen.opsSettlementId)).limit(1);
      if (!phiếu || (phiếu.status !== 'DRAFT' && phiếu.status !== 'PENDING')) {
        throw new ApiError(409, 'Khoản chi đã thuộc phiếu quyết toán đã ghi nhận; không từ chối được.');
      }
      await tx.update(s.opsExpenseEntries).set({ opsSettlementId: null, updatedAt: new Date() })
        .where(eq(s.opsExpenseEntries.id, nativeId));
      await recomputeOpsSettlementTotal(tx, frozen.opsSettlementId);
    }
  }
  if (before.sourceKind === 'TRIP') {
    await tx.update(s.tripExpenses).set({ approvalStatus: 'REJECTED', updatedAt: new Date() })
      .where(eq(s.tripExpenses.id, nativeId));
  }
  if (before.linkedTripExpenseId) {
    await tx.update(s.tripExpenses).set({ approvalStatus: 'REJECTED', updatedAt: new Date() })
      .where(eq(s.tripExpenses.id, before.linkedTripExpenseId));
    await propagateRecordedExpense(tx, { expenseId: before.linkedTripExpenseId });
  }
  if (before.sourceKind === 'TRIP') await propagateRecordedExpense(tx, { expenseId: nativeId });
  if (before.sourceKind === 'DRIVER' && before.tripId) await refreshExpenseTripCosts(tx, before.tripId);
  await tx.insert(s.auditLogs).values({
    userId: actor.userId, message: 'EXPENSE_ACCOUNTING_REJECTED', entityType: 'expense_accounting_source', entityId: before.id,
    payload: { reason: input.reason.trim(), sourceKind: kind, sourceId: nativeId, shipmentId: before.shipmentId },
  });
  return { ok: true, id: before.id };
}

/** CR-010 E2 (SIL-882) — the batch twin of `rejectAccountingExpense` for the
 *  Chi phí Ops board's [Từ chối đã chọn (N)]: ONE mandatory reason covers the
 *  selection and every rejection runs inside the caller's one transaction, so
 *  a bad row aborts the batch — the same all-or-nothing shape as the confirm
 *  twin (`confirmAccountingExpenses`). */
export async function rejectAccountingExpensesBatch(tx: Tx, actor: ExpenseActor, entries: ExpenseSourceRef[], reason: string) {
  requireExpenseFinance(actor);
  const ordered = [...entries].sort((a, b) => `${a.sourceKind}:${a.sourceId}`.localeCompare(`${b.sourceKind}:${b.sourceId}`));
  const keys = ordered.map(ref => `${ref.sourceKind}:${ref.sourceId}`);
  if (keys.some((key, index) => index > 0 && key === keys[index - 1])) throw new ApiError(400, 'Khoản chi bị chọn trùng.');
  const rejected: Array<{ ok: boolean; id: number }> = [];
  for (const ref of ordered) {
    rejected.push(await rejectAccountingExpense(tx, actor, ref.sourceKind, ref.sourceId, { expectedVersion: ref.expectedVersion, reason }));
  }
  return rejected;
}

export async function assignTruckAccountant(tx: Tx, actor: ExpenseActor, truckId: number, accountantId: number | null, expectedVersion: number) {
  requireExpenseFinance(actor);
  await lockApplicationOwnedUniqueness(tx, 'truck-accountant-assignment', [truckId]);
  const [truck] = await tx.select({ id: s.trucks.id }).from(s.trucks).where(eq(s.trucks.id, truckId));
  if (!truck) throw new ApiError(404, 'Không tìm thấy xe.');
  if (accountantId) {
    const user = await assertActiveExpensePayer(tx, accountantId);
    if (user.role !== Role.ACCOUNTANT) throw new ApiError(400, 'Chọn kế toán đang hoạt động.');
  }
  const [before] = await tx.select().from(s.truckAccountantAssignments).where(and(eq(s.truckAccountantAssignments.truckId, truckId), isNull(s.truckAccountantAssignments.endedAt))).for('update');
  if ((before?.version ?? 0) !== expectedVersion) throw new ApiError(409, 'Phân công xe vừa thay đổi.');
  if (before) await tx.update(s.truckAccountantAssignments).set({ endedAt: new Date() }).where(eq(s.truckAccountantAssignments.id, before.id));
  const [after] = await tx.insert(s.truckAccountantAssignments).values({ truckId, accountantId, version: expectedVersion + 1, assignedById: actor.userId }).returning();
  await tx.insert(s.auditLogs).values({ userId: actor.userId, message: 'TRUCK_ACCOUNTANT_ASSIGNED', entityType: 'truck_accountant_assignment', entityId: after.id, payload: { before: before ?? null, after } });
  return after;
}

/**
 * Card 20260928_166 AC1 — the split PM describes (2 accountants, 39 trucks,
 * 13/26) done in one action instead of 39 round trips.
 *
 * Each truck goes through `assignTruckAccountant`, so the single-assign rules
 * (active accountant of the ACCOUNTANT role, open-row version check, `endedAt`
 * history, audit row) are never duplicated here — this function only decides
 * WHICH trucks to touch.
 *
 * All-or-nothing: the caller runs it inside one transaction, so the first
 * failing truck aborts the batch and no truck is written. A half-applied split
 * is worse than a retry — the operator cannot tell which trucks landed, and the
 * board would hold a mixture that matches neither the old nor the new split.
 *
 * Idempotent for an already-correct pair: a truck whose open row already names
 * the requested accountant (including both being unassigned) is left untouched,
 * so re-sending the same batch after a timeout writes no history.
 */
export async function assignTruckAccountantsBatch(
  tx: Tx,
  actor: ExpenseActor,
  input: { accountantId: number | null; truckIds: number[] },
): Promise<Array<{ truckId: number; accountantId: number | null; assignmentId: number; version: number; changed: boolean }>> {
  requireExpenseFinance(actor);
  // A repeated truck id would otherwise be processed twice and burn a version.
  const truckIds = [...new Set(input.truckIds)];
  const results: Array<{ truckId: number; accountantId: number | null; assignmentId: number; version: number; changed: boolean }> = [];
  for (const truckId of truckIds) {
    const [open] = await tx.select({
      id: s.truckAccountantAssignments.id,
      accountantId: s.truckAccountantAssignments.accountantId,
      version: s.truckAccountantAssignments.version,
    }).from(s.truckAccountantAssignments)
      .where(and(eq(s.truckAccountantAssignments.truckId, truckId), isNull(s.truckAccountantAssignments.endedAt)));
    if (open && (open.accountantId ?? null) === (input.accountantId ?? null)) {
      results.push({ truckId, accountantId: input.accountantId, assignmentId: open.id, version: open.version, changed: false });
      continue;
    }
    const after = await assignTruckAccountant(tx, actor, truckId, input.accountantId, open?.version ?? 0);
    results.push({ truckId, accountantId: input.accountantId, assignmentId: after.id, version: after.version, changed: true });
  }
  return results;
}
