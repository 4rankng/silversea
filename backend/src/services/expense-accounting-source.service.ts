import { and, eq, isNull } from 'drizzle-orm';
import { expenseVndSchema, expenseDateSchema, signedExpenseVndSchema, type ExpenseCostGroup, type ExpenseSourceKind } from '@tingting/shared';
import * as s from '../db/schema';
import { db } from '../db';
import type { Executor, Tx } from './trip-shared';
import { ApiError } from '../errors';
import { lockApplicationOwnedUniqueness } from './application-owned-uniqueness.service';
import { assertShipmentAccountingUnlocked } from './shipment-accounting-lock.service';

/**
 * Card 20260928_197 — the RECEIVABLE side of a cost line.
 *
 * The COST is signed: a negative line is a correction. The RECEIVABLE is not —
 * money owed by a customer is never negative, which the shared layer encodes as
 * the unsigned `expenseVndSchema` that guards `customerChargeAmount` below.
 *
 * The invoice-group invariant "charge = amount" therefore only holds for a
 * non-negative line. Card 20260928_181 made the amount signed without revisiting
 * that derivation, so a negative cost dragged the receivable negative and the
 * save died with `{"code":"too_small","minimum":0,"path":[]}` — a 400 naming no
 * field, because the failing value is a bare number parsed here rather than a
 * request field. The UI renders it as the generic "Giá trị không hợp lệ", which
 * is what staging showed for a card whose whole point is that a negative entry
 * must be savable.
 *
 * A negative line charges 0: it is a correction, not a debt, so it must leave
 * the customer's balance as if the row did not exist — the same rule the card
 * sets for the cost side, applied to the receivable.
 *
 * This lives beside the unsigned guard on purpose: every derivation that can
 * feed it — the Ops create, the Ops patch and both driver incidental paths —
 * routes through here, so the rule exists once.
 */
export function receivableForDerivedCharge(amount: string | number): number {
  return Math.max(0, Number(amount));
}

/** An explicitly supplied receivable. A negative one is a deliberate request
 *  for money owed in reverse, not a derived artefact, so it is refused by name
 *  instead of surfacing as the field-less "must be >= 0". */
export function assertReceivableNotNegative(value: number, field = 'Thực thu'): number {
  if (!Number.isFinite(value)) throw new ApiError(400, `${field} phải là số.`);
  if (value < 0) throw new ApiError(400, `${field} không được nhập âm.`);
  return value;
}

export type ExpenseAccountingLink = typeof s.expenseAccountingSources.$inferSelect;
export type ExpenseAccountingSource = ExpenseAccountingLink & {
  paymentHistoryUnattributed: boolean;
  shipmentContainerId: number | null; truckId: number | null; customerId: number; expenseTypeCode: string;
  costGroup: ExpenseCostGroup | null; feeName: string; amount: string; customerChargeAmount: string | null;
  expenseDate: string; invoiceNumber: string | null; invoiceDate: string | null;
  /** CR12-04 (SIL-1465) — Phiếu-thu declaration (native store columns). */
  isReceipt: boolean; receiptNumber: string | null;
  payerKind: 'USER' | 'COMPANY' | 'SUPPLIER' | null; payerUserId: number | null;
  payableEntityType: 'FORWARDER' | 'DRIVER' | 'VENDOR' | 'CARRIER' | null; payableEntityId: number | null;
  note: string | null; recoveryNote: string | null; photoStorageKeys: string[];
};

export async function hydrateExpenseAccountingSource(executor: Tx | typeof db, link: ExpenseAccountingLink): Promise<ExpenseAccountingSource> {
  const [shipment] = await executor.select().from(s.shipments).where(eq(s.shipments.id, link.shipmentId));
  if (!shipment?.customerId) throw new ApiError(409, 'Nguồn chi phí không còn lô hàng/khách hàng hợp lệ.');
  const [legacyLink] = await executor.select({ id: s.auditLogs.id }).from(s.auditLogs).where(and(
    eq(s.auditLogs.entityType, 'expense_accounting_source'), eq(s.auditLogs.entityId, link.id), eq(s.auditLogs.message, 'EXPENSE_ACCOUNTING_LEGACY_LINKED'))).limit(1);
  const base = { ...link, paymentHistoryUnattributed: Boolean(legacyLink), shipmentContainerId: null, truckId: null, customerId: shipment.customerId,
    costGroup: null, invoiceNumber: null, invoiceDate: null, payerKind: null, payerUserId: null,
    isReceipt: false, receiptNumber: null,
    payableEntityType: null, payableEntityId: null, note: null, recoveryNote: null, photoStorageKeys: [] };
  if (link.sourceKind === 'OPS') {
    const [e] = await executor.select().from(s.opsExpenseEntries).where(eq(s.opsExpenseEntries.id, link.sourceId));
    if (!e) throw new ApiError(404, 'Khoản chi Ops không còn tồn tại.');
    const photos = await executor.select({ key: s.opsExpensePhotos.storageKey }).from(s.opsExpensePhotos).where(eq(s.opsExpensePhotos.opsExpenseId, e.id));
    const [trip] = link.tripId ? await executor.select().from(s.trips).where(eq(s.trips.id, link.tripId)) : [];
    return { ...base, ...e, ...link, truckId: trip?.truckId ?? null, customerId: shipment.customerId,
      photoStorageKeys: photos.map(photo => photo.key), feeName: e.feeName ?? e.expenseTypeCode, expenseDate: e.paidAt, payerKind: e.payerKind ?? 'USER', payerUserId: e.payerKind === 'COMPANY' ? null : e.paidById,
      payableEntityType: e.payerKind === 'COMPANY' ? null : 'FORWARDER', payableEntityId: e.payerKind === 'COMPANY' ? null : e.paidById };
  }
  if (link.sourceKind === 'DRIVER') {
    const [data] = await executor.select({ e: s.driverIncidentalCosts, t: s.trips, d: s.drivers }).from(s.driverIncidentalCosts)
      .innerJoin(s.trips, eq(s.trips.id, s.driverIncidentalCosts.tripId)).innerJoin(s.drivers, eq(s.drivers.id, s.driverIncidentalCosts.driverId))
      .where(eq(s.driverIncidentalCosts.id, link.sourceId));
    if (!data) throw new ApiError(404, 'Khoản chi lái xe không còn tồn tại.');
    const { e, t, d } = data;
    return { ...base, ...e, ...link, tripId: e.tripId, truckId: t.truckId, customerId: t.customerId,
      expenseTypeCode: e.costType, feeName: e.feeName ?? e.costType, expenseDate: e.occurredAt,
      // SIL-1470 — the pair reads back through the store's own declaration
      // law: the flag IS evidence_kind='RECEIPT' (SIL-769), the paper số its
      // receipt_number column (added with the accounting drawer lane).
      isReceipt: e.evidenceKind === 'RECEIPT', receiptNumber: e.receiptNumber ?? null,
      // Card 20261005 — "Người chi" đã gỡ khỏi chi phí lái xe: một khoản do lái
      // xe ghi KHÔNG có người chi cho tới khi kế toán ghi nhận qua đường bảng kế
      // toán. Không mặc định "lái xe đã chi" nữa — payer null thì mọi trường
      // payer/payable đều null để bảng kế toán hiện đúng "chưa xác định".
      payerKind: e.payerKind ?? null, payerUserId: e.payerKind && e.payerKind !== 'COMPANY' ? d.userId : null,
      payableEntityType: e.payerKind && e.payerKind !== 'COMPANY' ? 'DRIVER' : null, payableEntityId: e.payerKind && e.payerKind !== 'COMPANY' ? d.id : null,
      photoStorageKeys: e.photoStorageKeys.length ? e.photoStorageKeys : e.receiptStorageKey ? [e.receiptStorageKey] : [] };
  }
  if (link.sourceKind === 'INVOICE') {
    const [e] = await executor.select().from(s.shipmentInvoiceRecords).where(eq(s.shipmentInvoiceRecords.id, link.sourceId));
    if (!e) throw new ApiError(404, 'Hồ sơ hóa đơn không còn tồn tại.');
    return { ...base, ...link, expenseTypeCode: 'INVOICE_SERVICE', costGroup: 'INVOICE_SERVICE', feeName: 'Chi phí hóa đơn',
      amount: e.supplierFeeAmount, customerChargeAmount: '0', expenseDate: e.invoiceDate, invoiceDate: e.invoiceDate,
      invoiceNumber: e.invoiceNumber, payerKind: 'SUPPLIER', payableEntityType: 'VENDOR', payableEntityId: e.supplierId, note: e.note };
  }
  const [data] = await executor.select({ e: s.tripExpenses, t: s.trips }).from(s.tripExpenses)
    .innerJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId)).where(eq(s.tripExpenses.id, link.sourceId));
  if (!data) throw new ApiError(404, 'Chi phí chuyến không còn tồn tại.');
  const { e, t } = data;
  const photos = await executor.select({ key: s.tripExpensePhotos.storageKey }).from(s.tripExpensePhotos).where(eq(s.tripExpensePhotos.tripExpenseId, e.id));
  return { ...base, ...link, tripId: t.id, truckId: t.truckId, customerId: t.customerId,
    expenseTypeCode: e.expenseType, costGroup: e.costGroup, feeName: e.feeName ?? e.expenseType,
    amount: e.buyAmount, customerChargeAmount: e.sellAmount, expenseDate: e.expenseDate ?? t.departureDate,
    // SIL-1470 — đọc lại cờ/số phiếu thu đã ghi trên dòng native (trước đây
    // nhánh TRIP bỏ sót cặp này nên record đọc ra isReceipt:false).
    isReceipt: e.isReceipt, receiptNumber: e.receiptNumber,
    invoiceNumber: e.invoiceNumber, invoiceDate: e.invoiceDate, note: e.note, recoveryNote: e.recoveryNote,
    payerKind: e.settlementMethod === 'OPS_ADVANCE' ? 'USER' : e.supplierId ? 'SUPPLIER' : 'COMPANY',
    payerUserId: e.forwarderId, payableEntityType: e.settlementMethod === 'OPS_ADVANCE' ? 'FORWARDER' : e.supplierId ? 'VENDOR' : null,
    payableEntityId: e.settlementMethod === 'OPS_ADVANCE' ? e.forwarderId : e.supplierId, photoStorageKeys: photos.map(p => p.key) };
}
export interface ExpenseAccountingSourceInput {
  sourceKind: ExpenseSourceKind; sourceId: number; shipmentId: number; shipmentContainerId?: number | null;
  tripId?: number | null; truckId?: number | null; customerId: number; expenseTypeCode: string; costGroup: ExpenseCostGroup | null;
  feeName: string; amount: number; customerChargeAmount: number | null; expenseDate: string;
  invoiceNumber?: string | null; invoiceDate?: string | null; payerKind: 'USER' | 'COMPANY' | 'SUPPLIER' | null;
  /** CR12-04 (SIL-1465) — Phiếu-thu declaration. The mirror writes these only
   *  to ops_expense_entries / trip_expenses native rows: a driver row's
   *  declaration stays evidence_kind = 'RECEIPT' (SIL-769) and its create /
   *  update lanes map the pair themselves (evidence_kind + receipt_number —
   *  SIL-1470). Undefined = keep stored. */
  isReceipt?: boolean | null; receiptNumber?: string | null;
  payerUserId?: number | null; payableEntityType?: 'FORWARDER' | 'DRIVER' | 'VENDOR' | 'CARRIER' | null; payableEntityId?: number | null;
  recordedById: number | null; note?: string | null; recoveryNote?: string | null; linkedTripExpenseId?: number | null; photoStorageKeys?: string[];
}

/**
 * Resolve the lot a trip executes. Wave-model trips carry the lot link ONLY on
 * `trips.fulfillmentId` (`trips.shipmentId` stays NULL — trip-create inserts
 * the row unlinked and links via a guarded update; CUS/fulfillment trips may
 * never be updated). Reading `trips.shipmentId` alone therefore misclassifies
 * a fully-linked trip as lotless and stranded its driver costs behind
 * "Không tìm thấy chi phí thuộc lô." — the accountant could not confirm, edit
 * or add to them. Direct link wins; the fulfillment's lot is the fallback.
 */
export async function resolveTripShipmentId(executor: Executor, trip: { shipmentId: number | null; fulfillmentId: number | null }): Promise<number | null> {
  if (trip.shipmentId != null) return trip.shipmentId;
  if (trip.fulfillmentId == null) return null;
  const [fulfillment] = await executor.select({ shipmentId: s.shipmentFulfillments.shipmentId })
    .from(s.shipmentFulfillments).where(eq(s.shipmentFulfillments.id, trip.fulfillmentId)).limit(1);
  return fulfillment?.shipmentId ?? null;
}

export async function lockExpenseSource(executor: Executor, kind: ExpenseSourceKind, id: number) {
  await lockApplicationOwnedUniqueness(executor, 'expense-accounting-source', [kind, id]);
  const [row] = await executor.select().from(s.expenseAccountingSources)
    .where(and(eq(s.expenseAccountingSources.sourceKind, kind), eq(s.expenseAccountingSources.sourceId, id))).for('update');
  return row ? hydrateExpenseAccountingSource(executor, row) : undefined;
}

export async function assertExpenseSourceMutable(executor: Executor, row: ExpenseAccountingSource) {
  await assertShipmentAccountingUnlocked(executor, row.shipmentId);
  if (row.status !== 'RECORDED' || row.confirmedAt || row.reconciliationId) throw new ApiError(409, 'Khoản chi đã đối chiếu/quyết toán. Cần điều chỉnh có liên kết; không sửa đè.');
  const [allocation] = await executor.select({ id: s.expenseCashAllocations.id }).from(s.expenseCashAllocations)
    .innerJoin(s.expenseCashVouchers, eq(s.expenseCashVouchers.id, s.expenseCashAllocations.voucherId))
    .where(and(eq(s.expenseCashAllocations.expenseAccountingSourceId, row.id), eq(s.expenseCashVouchers.status, 'RECORDED'))).limit(1);
  if (allocation) throw new ApiError(409, 'Khoản chi đã thu/chi tiền; không sửa đè.');
  if (row.linkedTripExpenseId) {
    const [claim] = await executor.select({ id: s.billingDocumentRecoverableClaims.id }).from(s.billingDocumentRecoverableClaims)
      .where(and(eq(s.billingDocumentRecoverableClaims.expenseId, row.linkedTripExpenseId), isNull(s.billingDocumentRecoverableClaims.releasedAt))).limit(1);
    if (claim) throw new ApiError(409, 'Khoản chi đang thuộc chứng từ khách hàng; cần xử lý chứng từ trước khi sửa.');
  }
}

export async function upsertExpenseAccountingSource(executor: Executor, input: ExpenseAccountingSourceInput) {
  // Card 20260928_181 — the mirror carries the native expense amount, so it
  // accepts a signed amount (a negative trip expense must still be linkable to
  // a shipment invoice). Ops/driver sources cannot be negative yet because
  // their own validators stay positive-only.
  signedExpenseVndSchema.parse(input.amount);
  const charge = input.customerChargeAmount == null ? null : expenseVndSchema.parse(input.customerChargeAmount);
  expenseDateSchema.parse(input.expenseDate);
  if (input.invoiceDate) expenseDateSchema.parse(input.invoiceDate);
  const before = await lockExpenseSource(executor, input.sourceKind, input.sourceId);
  if (before) await assertExpenseSourceMutable(executor, before);
  const metadata = { payerKind: input.payerKind === 'SUPPLIER' ? null : input.payerKind, costGroup: input.costGroup, feeName: input.feeName, customerChargeAmount: charge == null ? null : String(charge),
    invoiceNumber: input.invoiceNumber?.trim() || null, invoiceDate: input.invoiceDate || null,
    recoveryNote: input.recoveryNote ?? null, photoStorageKeys: input.photoStorageKeys ?? before?.photoStorageKeys ?? [] };
  // CR12-04 (SIL-1465) — the Phiếu-thu pair lands ONLY on the ops native row:
  // driver_incidental_costs has no such columns and keeps its evidence_kind
  // law, and trip_expenses writes its own pair directly in its lane.
  if (input.sourceKind === 'OPS') {
    await executor.update(s.opsExpenseEntries).set({
      ...metadata,
      isReceipt: input.isReceipt ?? before?.isReceipt ?? false,
      receiptNumber: input.receiptNumber === undefined ? (before?.receiptNumber ?? null) : (input.receiptNumber?.trim() || null),
    }).where(eq(s.opsExpenseEntries.id, input.sourceId));
  }
  if (input.sourceKind === 'DRIVER') await executor.update(s.driverIncidentalCosts).set(metadata).where(eq(s.driverIncidentalCosts.id, input.sourceId));
  const values = { sourceKind: input.sourceKind, sourceId: input.sourceId, shipmentId: input.shipmentId,
    tripId: input.tripId ?? before?.tripId ?? null, linkedTripExpenseId: input.linkedTripExpenseId ?? before?.linkedTripExpenseId ?? null,
    recordedById: input.recordedById, updatedAt: new Date() };
  const [row] = before
    ? await executor.update(s.expenseAccountingSources).set({ ...values, version: before.version + 1 }).where(eq(s.expenseAccountingSources.id, before.id)).returning()
    : await executor.insert(s.expenseAccountingSources).values(values).returning();
  return hydrateExpenseAccountingSource(executor, row);
}

async function markLegacyExpenseLink(executor: Executor, source: ExpenseAccountingSource, actorId: number) {
  await executor.insert(s.auditLogs).values({ userId: actorId, message: 'EXPENSE_ACCOUNTING_LEGACY_LINKED',
    entityType: 'expense_accounting_source', entityId: source.id,
    payload: { sourceKind: source.sourceKind, sourceId: source.sourceId, paymentHistoryUnattributed: true } });
  return { ...source, paymentHistoryUnattributed: true };
}

export async function ensureTripExpenseAccountingSource(executor: Executor, expenseId: number, actorId: number, options: { nativeRecordedNow?: boolean } = {}) {
  const existing = await lockExpenseSource(executor, 'TRIP', expenseId);
  if (existing) return existing;
  const [alreadyLinked] = await executor.select().from(s.expenseAccountingSources).where(eq(s.expenseAccountingSources.linkedTripExpenseId, expenseId));
  if (alreadyLinked) return hydrateExpenseAccountingSource(executor, alreadyLinked);
  const [source] = await executor.select({ expense: s.tripExpenses, trip: s.trips }).from(s.tripExpenses)
    .innerJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId)).where(eq(s.tripExpenses.id, expenseId));
  const shipmentId = source ? await resolveTripShipmentId(executor, source.trip) : null;
  if (!source || shipmentId == null) throw new ApiError(409, 'Chi phí phải liên kết lô hàng hợp lệ.');
  const e = source.expense;
  if (!['RECORDED', 'APPROVED'].includes(e.approvalStatus)) throw new ApiError(409, 'Chi phí nguồn chưa ghi nhận hoặc đã hủy.');
  const linked = await upsertExpenseAccountingSource(executor, {
    sourceKind: 'TRIP', sourceId: e.id, shipmentId, tripId: source.trip.id, truckId: source.trip.truckId,
    customerId: source.trip.customerId, expenseTypeCode: e.expenseType, costGroup: e.costGroup, feeName: e.feeName ?? e.expenseType,
    amount: Number(e.buyAmount), customerChargeAmount: Number(e.sellAmount), expenseDate: e.expenseDate ?? String(source.trip.departureDate).slice(0, 10),
    invoiceNumber: e.invoiceNumber, invoiceDate: e.invoiceDate, payerKind: e.settlementMethod === 'OPS_ADVANCE' ? 'USER' : 'SUPPLIER',
    payerUserId: e.forwarderId, payableEntityType: e.settlementMethod === 'OPS_ADVANCE' ? 'FORWARDER' : e.supplierId ? 'VENDOR' : null,
    payableEntityId: e.settlementMethod === 'OPS_ADVANCE' ? e.forwarderId : e.supplierId,
    recordedById: e.createdBy, note: e.note, linkedTripExpenseId: e.id,
  });
  return options.nativeRecordedNow ? linked : markLegacyExpenseLink(executor, linked, actorId);
}

export async function ensureLegacyExpenseSource(executor: Executor, kind: ExpenseSourceKind, id: number, actorId: number) {
  const existing = await lockExpenseSource(executor, kind, id);
  if (existing) return existing;
  if (kind === 'TRIP') return ensureTripExpenseAccountingSource(executor, id, actorId);
  if (kind === 'OPS') {
    const [data] = await executor.select({ expense: s.opsExpenseEntries, shipment: s.shipments }).from(s.opsExpenseEntries)
      .innerJoin(s.shipments, eq(s.shipments.id, s.opsExpenseEntries.shipmentId)).where(eq(s.opsExpenseEntries.id, id));
    if (!data || !['RECORDED', 'APPROVED'].includes(data.expense.approvalStatus)) throw new ApiError(404, 'Không tìm thấy khoản chi đang ghi nhận.');
    const e = data.expense;
    if (!data.shipment.customerId) throw new ApiError(409, 'Lô hàng chưa có khách hàng.');
    if (e.opsSettlementId) throw new ApiError(409, 'Chi phí cũ đã quyết toán, chỉ được xem lịch sử.');
    const linked = await upsertExpenseAccountingSource(executor, { sourceKind: kind, sourceId: id, shipmentId: e.shipmentId,
      shipmentContainerId: e.shipmentContainerId, customerId: data.shipment.customerId, expenseTypeCode: e.expenseTypeCode,
      costGroup: null, feeName: e.expenseTypeCode, amount: Number(e.amount), customerChargeAmount: null, expenseDate: e.paidAt,
      payerKind: 'USER', payerUserId: e.paidById, payableEntityType: 'FORWARDER', payableEntityId: e.paidById,
      recordedById: null, note: e.note });
    return markLegacyExpenseLink(executor, linked, actorId);
  }
  if (kind === 'DRIVER') {
    const [data] = await executor.select({ expense: s.driverIncidentalCosts, trip: s.trips }).from(s.driverIncidentalCosts)
      .innerJoin(s.trips, eq(s.trips.id, s.driverIncidentalCosts.tripId)).where(eq(s.driverIncidentalCosts.id, id));
    const shipmentId = data ? await resolveTripShipmentId(executor, data.trip) : null;
    // NULL after both lookups is a genuinely lotless trip: no direct link and
    // no fulfillment — lot accounting has nothing to attach to.
    if (!data || shipmentId == null) throw new ApiError(404, 'Không tìm thấy chi phí thuộc lô.');
    const [driver] = await executor.select({ userId: s.drivers.userId }).from(s.drivers).where(eq(s.drivers.id, data.expense.driverId));
    const e = data.expense;
    const linked = await upsertExpenseAccountingSource(executor, { sourceKind: kind, sourceId: id, shipmentId,
      tripId: e.tripId, truckId: data.trip.truckId, customerId: data.trip.customerId, expenseTypeCode: e.costType,
      costGroup: e.costGroup, feeName: e.feeName ?? e.costType, amount: Number(e.amount),
      customerChargeAmount: e.customerChargeAmount == null ? null : Number(e.customerChargeAmount), expenseDate: e.occurredAt,
      invoiceNumber: e.invoiceNumber, invoiceDate: e.invoiceDate, recoveryNote: e.recoveryNote,
      // Card 20261005 — không còn mặc định "người chi = lái xe" (xem nhánh
      // DRIVER của hydrateExpenseAccountingSource): payer null thì payer/payable
      // đều null, kế toán ghi nhận bên thực chi sau.
      payerKind: e.payerKind ?? null, payerUserId: e.payerKind && e.payerKind !== 'COMPANY' ? driver?.userId ?? null : null,
      payableEntityType: e.payerKind && e.payerKind !== 'COMPANY' ? 'DRIVER' : null, payableEntityId: e.payerKind && e.payerKind !== 'COMPANY' ? e.driverId : null,
      recordedById: e.recordedBy, note: e.note,
      photoStorageKeys: e.photoStorageKeys.length ? e.photoStorageKeys : e.receiptStorageKey ? [e.receiptStorageKey] : [] });
    const [nativeRecord] = await executor.select({ id: s.auditLogs.id }).from(s.auditLogs).where(and(
      eq(s.auditLogs.entityType, 'driver_incidental_cost'), eq(s.auditLogs.entityId, e.id),
      eq(s.auditLogs.message, 'DRIVER_INCIDENTAL_COST_RECORDED'))).limit(1);
    return nativeRecord ? linked : markLegacyExpenseLink(executor, linked, actorId);
  }
  throw new ApiError(404, 'Không tìm thấy nguồn chi phí.');
}

export async function assertActiveExpensePayer(executor: Executor, userId: number) {
  const [user] = await executor.select().from(s.users).where(and(eq(s.users.id, userId), eq(s.users.status, 'ACTIVE'))).limit(1);
  if (!user) throw new ApiError(400, 'Người thực chi không hoạt động.');
  return user;
}
