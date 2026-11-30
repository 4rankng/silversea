/**
 * Ops cash expenses (docs/prd/OpsVanHanh.docx §3.3, §5.3): context-first entry
 * per lô, receipt photos, author-scoped edits, accounting decisions, and the
 * pure grouping used by settlements + exports.
 */
import { listLegacyOpsExpenseHistory } from './ops-legacy-expense-history.service';
import { operationalName } from '../db/master-data-name';
import { db, type Executor } from '../db';
import * as s from '../db/schema';
import { aliasedTable, and, desc, eq, exists, gte, inArray, isNotNull, isNull, lte, notInArray, sql } from 'drizzle-orm';
import { ApiError } from '../errors';
import { storageService } from './storage.service';
import { opsInvoicedCostGroupOf, DRIVER_EXPENSE_TYPE_CODES, mergedContainerLabel, type ExpenseCostGroup } from '@tingting/shared';
import { upsertExpenseAccountingSource, lockExpenseSource, assertExpenseSourceMutable, receivableForDerivedCharge, assertReceivableNotNegative } from './expense-accounting-source.service';
import { assertShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { assertShipmentCostUnlocked } from './shipment-cost-lock.service';
import { effectiveOpsInvoiceNumber, normalizeOpsInvoiceNumber } from './ops-invoice-number';
import { assertInvoiceNumberAvailable } from './invoice-number-conflict.service';

// Tx / Executor come from ../db (the one Executor seam).

// SIL-895 — the two catalog factory sites of a lot (container-level first,
// shipment-level second), aliased like phoi-phieu-control's factory joins so
// the accountant tab reads the SAME catalog-first factory name Kiểm soát
// phiếu renders.
const containerFactory = aliasedTable(s.operationalSites, 'ops_exp_container_factory');
const shipmentFactory = aliasedTable(s.operationalSites, 'ops_exp_shipment_factory');

export interface CreateOpsExpenseInput {
  shipmentId: number;
  shipmentContainerId?: number | null;
  /** SIL-881 — the FULL container set of ONE declaration: K cont + tổng X =
   *  exactly ONE record with amount X carrying these ids (the old per-cont
   *  fan-out created K rows × X and inflated TỔNG TC). One id keeps the
   *  legacy single column in sync; chung lô = empty/omitted. */
  shipmentContainerIds?: number[];
  expenseTypeCode: string;
  amount: string | number;
  paidAt: string; // YYYY-MM-DD
  note?: string | null;
  photoStorageKeys?: string[];
  costGroup?: ExpenseCostGroup;
  hasInvoice?: boolean;
  feeName?: string | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  /** CR12-04 (SIL-1465) — the Phiếu-thu declaration: the cash cost is backed
   *  by a paper phiếu thu (số in receiptNumber) instead of an invoice; the
   *  invoice-number uniqueness guard keeps applying to any non-null number. */
  isReceipt?: boolean | null;
  receiptNumber?: string | null;
  recoveryNote?: string | null;
  /** Card 20260921_5 — the Thực-thu side of the no-invoice pair. Invoice
   *  rows ignore it (charge = amount invariant). */
  customerChargeAmount?: string | number | null;
  /** Card 141026230720 — the operator explicitly confirmed the duplicate
   *  warning (e.g. a legitimate split payment) and wants the save to
   *  proceed despite an existing live row of the same type + scope.
   *  Ticket 18/11 Task 4.1 — honored ONLY on the invoice family; the
   *  no-invoice family hard-409s whatever this flag says. */
  duplicateConfirmed?: boolean;
}
type OpsExpenseWriteResult = typeof s.opsExpenseEntries.$inferSelect & {
  version?: number; costGroup?: ExpenseCostGroup | null; feeName?: string | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null; customerChargeAmount?: string | null; recoveryNote?: string | null;
  isReceipt?: boolean; receiptNumber?: string | null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Card 211026213838 — the Ops wallet takes a POSITIVE integer VND amount
 *  (PRD OpsVanHanh "Số tiền": "Số nguyên dương"; số âm chỉ hợp lệ ở chiều
 *  hiển thị của báo cáo hoàn ứng, không phải ô nhập). This supersedes the
 *  card-20260928_197 signed rule for the Ops create/update endpoints — the
 *  only callers of this parser — so a negative is refused by name instead of
 *  being read as a "xóa dòng" adjustment. 0 stays rejected: 0 is an empty row,
 *  not an amount. The parse is BigInt — the value never touches a float. The
 *  ceiling mirrors the declaration form's 999.999.999.999 ₫ cap (12 digits),
 *  tighter than the shared unsigned schema whose 15-digit bound belongs to the
 *  ledger surfaces. */
export function parseOpsMoney(value: string | number, field = 'Số tiền'): bigint {
  const text = typeof value === 'string' ? value.trim() : String(value);
  const isNumericString = typeof value === 'string' && /^-?\d+$/.test(text);
  const isInt = typeof value === 'number' && Number.isInteger(value);
  if (!isNumericString && !isInt) {
    throw new ApiError(400, `${field} phải là số nguyên (VND, không phân tách thập phân).`);
  }
  // `String(value)` is only safe for the string branch: a numeric literal
  // above 1e21 stringifies as `1e+21`, which BigInt cannot read, so the number
  // branch converts the value itself.
  const amount = BigInt(typeof value === 'number' ? value : text);
  if (amount < 0n) throw new ApiError(400, `${field} không được âm.`);
  if (amount === 0n) throw new ApiError(400, `${field} không được bằng 0.`);
  // 13+ digits is a paste error, not an Ops cash amount — the old 15-digit
  // ceiling let a 1e12 ₫ declaration sail into the wallet with HTTP 201.
  if (amount > 999_999_999_999n) throw new ApiError(400, `${field} vượt mức tối đa 999.999.999.999 ₫.`);
  return amount;
}

/**
 * Card 20260928_197 — the receivable for an Ops cost line. Delegates the rule to
 * `receivableForDerivedCharge` / `assertReceivableNotNegative`, which sit
 * beside the unsigned `expenseVndSchema` guard they exist to satisfy; see the
 * reasoning there. This wrapper only decides WHICH side applies:
 *
 *  - an invoice group charges the amount (card 20260921_5's invariant), and
 *    that derived value is clamped at 0 once the amount is signed;
 *  - a no-invoice group takes the caller's override, defaulting to 0, and a
 *    negative override is refused by name.
 */
export function receivableForCost(
  amount: bigint | string | number,
  costGroup: string | null | undefined,
  override: string | number | null | undefined,
  field = 'Thực thu',
): number {
  if (typeof costGroup === 'string' && costGroup.startsWith('INVOICED_')) {
    return receivableForDerivedCharge(Number(amount));
  }
  if (override == null || override === '') return 0;
  const charge = assertReceivableNotNegative(Number(override), field);
  // Same 999.999.999.999 ₫ ceiling as the Số tiền cell: the no-invoice
  // Thực-thu override is the same kind of cash figure and must never carry a
  // 13-digit paste into the receivable.
  if (charge > 999_999_999_999) throw new ApiError(400, `${field} vượt mức tối đa 999.999.999.999 ₫.`);
  return charge;
}

export function assertValidPaidAt(value: string): void {
  if (!DATE_RE.test(value) || Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())) {
    throw new ApiError(400, 'Ngày chi không hợp lệ (YYYY-MM-DD).');
  }
}

/** The active catalog row of a fee code, with the two fields the Ops side
 *  derives from: invoice-bearing (charge = amount) and the card 20260928_161
 *  settlement `category` (the Nâng / Hạ / Phí khác group). */
async function assertActiveExpenseType(code: string): Promise<{ requiresInvoice: boolean | null; category: string | null }> {
  const [type] = await db
    .select({ requiresInvoice: s.forwarderExpenseTypes.requiresInvoice, category: s.forwarderExpenseTypes.category })
    .from(s.forwarderExpenseTypes)
    .where(and(
      eq(s.forwarderExpenseTypes.code, code),
      eq(s.forwarderExpenseTypes.status, 'ACTIVE'),
      isNull(s.forwarderExpenseTypes.deletedAt),
    ))
    .limit(1);
  if (!type) throw new ApiError(400, `Loại phí "${code}" không hợp lệ hoặc đã dừng hoạt động.`);
  return type;
}

async function assertContainerInShipment(shipmentId: number, containerId: number): Promise<void> {
  const [container] = await db
    .select({ shipmentId: s.shipmentContainers.shipmentId })
    .from(s.shipmentContainers)
    .where(eq(s.shipmentContainers.id, containerId))
    .limit(1);
  if (!container) throw new ApiError(404, 'Không tìm thấy vỏ container.');
  if (container.shipmentId !== shipmentId) {
    throw new ApiError(400, 'Vỏ container không thuộc lô hàng này.');
  }
}

/** Author-owned and still editable: not approved, not frozen in a settlement. */
async function getEditableExpense(userId: number, expenseId: number, executor: Executor = db) {
  const [entry] = await executor
    .select()
    .from(s.opsExpenseEntries)
    .where(eq(s.opsExpenseEntries.id, expenseId))
    .limit(1);
  if (!entry || entry.paidById !== userId) throw new ApiError(404, 'Không tìm thấy khoản chi.');
  if (entry.approvalStatus === 'VOIDED' || entry.approvalStatus === 'REJECTED') {
    throw new ApiError(400, 'Khoản chi đã hủy chỉ được xem trong lịch sử.');
  }
  if (entry.opsSettlementId != null) {
    // QA 2026-11-04: 409 — a frozen-in-settlement state conflict, matching
    // the sibling "vừa thay đổi trạng thái" guards below (not input validation).
    throw new ApiError(409, 'Khoản chi đã nằm trong phiếu quyết toán, không thể chỉnh sửa.');
  }
  return entry;
}

async function attachPhotoRows(
  executor: Executor,
  expenseId: number,
  uploadedById: number,
  storageKeys: string[],
): Promise<void> {
  const unique = [...new Set(storageKeys.filter((key) => key && key.trim()))];
  if (unique.length === 0) return;
  for (const key of unique) assertOwnStorageKey(uploadedById, key);
  await executor
    .insert(s.opsExpensePhotos)
    .values(unique.map((storageKey) => ({
      opsExpenseId: expenseId,
      storageKey,
      uploadedById,
    })))
    .onConflictDoNothing();
}

/** Ops receipt keys are `ops-expense-photos/<uploader-uid>/<sha256>.<ext>` —
 *  the uid segment must be the caller so the photo gate can't be satisfied
 *  with another pipeline's (or another user's) object. */
const OPS_PHOTO_KEY_RE = /^ops-expense-photos\/(\d+)\/[0-9a-f]{32}\.(jpg|png)$/;
export function assertOwnStorageKey(userId: number, key: string): void {
  const match = key.match(OPS_PHOTO_KEY_RE);
  if (!match || Number(match[1]) !== userId) {
    throw new ApiError(400, 'Ảnh biên lai không hợp lệ.');
  }
}

export async function createOpsExpense(
  userId: number,
  input: CreateOpsExpenseInput,
  executor: Executor = db,
): Promise<OpsExpenseWriteResult> {
  if (executor === db) return db.transaction(tx => createOpsExpense(userId, input, tx));
  const amount = parseOpsMoney(input.amount);
  assertValidPaidAt(input.paidAt);
  const expenseType = await assertActiveExpenseType(input.expenseTypeCode);
  // Tab/caller `hasInvoice` (or explicit costGroup) is the authoritative invoice flag.
  // No-invoice rows never require an invoice number regardless of the catalog default.
  const effectiveHasInvoice =
    input.hasInvoice !== undefined
      ? input.hasInvoice
      : input.costGroup !== undefined
        ? input.costGroup.startsWith('INVOICED_')
        : expenseType.requiresInvoice === true;
  // Digitless placeholder text ('unc') is normalized to null; no-invoice rows never carry an invoice number.
  const invoiceNumber = effectiveHasInvoice ? effectiveOpsInvoiceNumber(input.invoiceNumber) : null;
  // SIL-1465 limb (b) — a Phiếu-thu declaration (isReceipt) makes the Số HĐ
  // optional: the paper phiếu thu backs the cost and the invoice number only
  // arrives via the [Đổi sang Hóa đơn] conversion. Every non-receipt row of
  // the invoice family still requires the number (V17 duplicate law untouched).
  if (effectiveHasInvoice && !input.isReceipt && invoiceNumber == null) {
    throw new ApiError(400, 'Số hóa đơn là bắt buộc với phí có hóa đơn.');
  }
  // Receipt photos are optional for Ops (and CUS/Admin/Manager declaring on behalf)
  // across all fee types; Ops submits paper invoices directly to accounting.
  await assertShipmentAccountingUnlocked(executor, input.shipmentId);
  // Audit 2026-11-04 §2.3 (PRD §7.9): an Ops expense write is lot money — a
  // cost-locked lot refuses it beside the accounting lock, so the frozen
  // snapshot never silently diverges.
  await assertShipmentCostUnlocked(executor, input.shipmentId);

  const [shipment] = await executor
    .select({ id: s.shipments.id, customerId: s.shipments.customerId })
    .from(s.shipments)
    .where(and(eq(s.shipments.id, input.shipmentId), isNull(s.shipments.deletedAt)))
    .limit(1);
  if (!shipment) throw new ApiError(404, 'Không tìm thấy lô hàng.');
  if (!shipment.customerId) throw new ApiError(409, 'Lô hàng chưa có khách hàng.');

  // SIL-881 — the declaration scope: the explicit SET wins (K cont = ONE row
  // with amount X); the legacy single id folds into it; chung lô stays empty.
  // The set is deduped and every id must belong to the lô.
  const requestedContainerIds = input.shipmentContainerIds?.length
    ? input.shipmentContainerIds
    : input.shipmentContainerId != null ? [input.shipmentContainerId] : [];
  const containerIds = [...new Set(requestedContainerIds)];
  for (const containerId of containerIds) {
    await assertContainerInShipment(input.shipmentId, containerId);
  }
  // KB §5.4.2 (V17) — the Phí không hóa đơn group REQUIRES a selected
  // container; saving one without is refused outright (SIL-910). The FE
  // dialog blocks Lưu; a stale client or raw API call lands here — same
  // edge as the CR-010.1 invoice-number law above.
  if (!effectiveHasInvoice && containerIds.length === 0) {
    throw new ApiError(400, 'Phí không hóa đơn bắt buộc chọn số container.');
  }
  // K2.68 (SIL-1090) — phí có hóa đơn là chi phí hóa đơn riêng của lô và LUÔN
  // gắn vào công việc chịu phí khi lô có công việc: một công việc duy nhất →
  // gắn vào công việc đó (không cần hỏi); nhiều công việc → người nhập PHẢI
  // chọn công việc chịu phí — chặn 400 như phí không hóa đơn. Lô không có công
  // việc nào (container) giữ phạm vi chung lô nguyên vẹn.
  if (effectiveHasInvoice && containerIds.length === 0) {
    const jobs = await executor
      .select({ id: s.shipmentContainers.id })
      .from(s.shipmentContainers)
      .where(eq(s.shipmentContainers.shipmentId, input.shipmentId));
    if (jobs.length >= 2) {
      throw new ApiError(400, 'Phí có hóa đơn trên lô nhiều công việc bắt buộc chọn công việc chịu phí.');
    }
    if (jobs.length === 1) {
      containerIds.push(jobs[0].id);
    }
  }

  // Ticket 18/11 Task 4.1 — the invoice tab's Số hóa đơn is a HARD identity
  // key: one paper invoice may be declared only once per lô, with NO confirm
  // bypass (unlike the same-type warning below). Compare case/space-
  // insensitively — ' TD-001 ' and 'td-001' are the same document.
  if (invoiceNumber != null) {
    const invoiceHit = await findLiveDuplicateOpsInvoiceNumber(input.shipmentId, invoiceNumber, executor);
    if (invoiceHit) {
      throw new ApiError(
        409,
        duplicateOpsInvoiceMessage(invoiceNumber),
        undefined,
        { code: 'OPS_EXPENSE_INVOICE_DUPLICATE', invoiceNumber: invoiceHit.invoiceNumber },
      );
    }
    // SIL-1101 (K2.119) — the same invoice number on ANOTHER lot/trip is the
    // duplicate-payment harm: block it across the whole ledger with a 400
    // naming the conflicting lot/trip. (Same-lot re-entry is refused above.)
    await assertInvoiceNumberAvailable(executor, invoiceNumber, { excludeShipmentId: input.shipmentId });
  }

  // Card 141026230720 — duplicate-entry warning at the write itself (not
  // only the dialog's cont-level heads-up): saving the SAME cost type on the
  // SAME scope twice is usually a mistake, so the unconfirmed save bounces
  // with a 409 naming who entered what. Ticket 18/11 Task 4.1 splits the
  // families: the NO-INVOICE family is a HARD block (`duplicateConfirmed`
  // cannot override — the entry form refuses it before Lưu and a cross-user
  // race lands here), while the INVOICE family keeps the explicit-confirm
  // override (split payments, part-paid stages are legitimate there).
  // Checked inside the caller's executor so the refused save rolls back
  // atomically.
  const duplicateGate = opsExpenseDuplicateGate(effectiveHasInvoice, input.duplicateConfirmed);
  if (duplicateGate !== 'PASS') {
    // OPS-04 — the declared Số hóa đơn rides the query: "trùng = cùng cont +
    // loại + ID hóa đơn (hoặc phạm vi)" — an identified invoice only collides
    // with the SAME number (different numbers are separate charges), while a
    // numberless row keeps the scope rule.
    const duplicates = await findLiveDuplicateOpsExpenses(input.shipmentId, input.expenseTypeCode, containerIds, executor, invoiceNumber);
    if (duplicates.length > 0) {
      // SIL-881 — the refusal names the OVERLAPPING conts of the declared
      // set: every live hit's numbers already intersect the set by the gate
      // query, so they are exactly the conts to report.
      const scopeLabel = duplicateSetScopeLabel(duplicates);
      // chiphispec §2 — the warning names the previous entrant by name, or by
      // id when the account carries no full name.
      const first = duplicates[0];
      const who = first.paidByName ?? (first.paidById != null ? `OPS #${first.paidById}` : 'người khác');
      if (duplicateGate === 'HARD') {
        throw new ApiError(
          409,
          `Loại phí này đã có ${who} nhập trước trên ${scopeLabel} — phí không hóa đơn không cho phép lưu trùng trên cùng phạm vi.`,
          undefined,
          { code: 'OPS_EXPENSE_TYPE_CONFLICT', duplicates },
        );
      }
      throw new ApiError(
        409,
        `Loại phí này đã có ${who} nhập trước trên ${scopeLabel} — kiểm tra lại để tránh nhập trùng; vẫn tiếp tục lưu nếu đây là lần chi hợp lệ.`,
        undefined,
        { code: 'OPS_EXPENSE_DUPLICATE', duplicates },
      );
    }
  }

  const [entry] = await executor
    .insert(s.opsExpenseEntries)
    .values({
      shipmentId: input.shipmentId,
      // SIL-881 — one id keeps the legacy single column authoritative for
      // every existing join; K ids live only on the array. Chung lô: both NULL.
      shipmentContainerId: containerIds.length === 1 ? containerIds[0] : null,
      shipmentContainerIds: containerIds.length > 0 ? containerIds : null,
      expenseTypeCode: input.expenseTypeCode,
      amount: amount.toString(),
      paidById: userId,
      paidAt: input.paidAt,
      note: input.note?.trim() || null,
      approvalStatus: 'RECORDED' as const,
    })
    .returning();

  if (input.photoStorageKeys?.length) {
    await attachPhotoRows(executor, entry.id, userId, input.photoStorageKeys);
  }
  // Card 20260928_161 — the derived group reads the catalog row's settlement
  // `category` (LIFT → Nâng, DROP → Hạ, rest → Phí khác) through the shared
  // rule, never the code: `LIFT_EMPTY` / `LIFT_CARGO` / `YARD_STORAGE_LIFT`
  // and the DROP equivalents used to fall into the INVOICED_OTHER catch-all
  // because only the legacy `LIFTING` / `LOWERING` codes were matched, which
  // diverged from the catalog's own category (and from the report columns /
  // `expenseFeeGroupOf` the admin surface shows). The SET of groups is
  // unchanged, so EXPENSE_COST_GROUPS and the voucher fund rule stand.
  const costGroup = input.costGroup ?? (effectiveHasInvoice
    ? opsInvoicedCostGroupOf(expenseType.category)
    : 'OPS_REGULAR');
  if (!['INVOICED_LIFT', 'INVOICED_DROP', 'INVOICED_OTHER', 'OPS_REGULAR', 'OPS_INCIDENTAL'].includes(costGroup)) throw new ApiError(400, 'Nhóm chi phí Ops không hợp lệ.');
  // Card 20260921_5 — the no-invoice pair's Thực-thu side. Invoice rows keep
  // charge = amount; no-invoice rows take the caller's override (0 default).
  //
  // Card 20260928_197 — through `receivableForCost`, because "charge = amount"
  // stopped being an identity once the amount became signed: a negative line
  // charges 0 rather than a negative receivable.
  const customerCharge = receivableForCost(entry.amount, costGroup, input.customerChargeAmount);

  // Card 20260928_162's note-required gate is REMOVED (SIL-777, owner decision
  // 09/11/2026 "khách hàng bảo thế nào thì làm thế" — supersedes KB Ch.2
  // §2.4.4 V16 and the SIL-723 acceptance): Ghi chú is optional in every
  // case, including a row that does not charge the customer (Thực thu trống).
  // Required fields are exactly Loại phí + Số tiền; the client form mirrors
  // this in `draftErrors` (OpsExpenseFormModal).

  const source = await upsertExpenseAccountingSource(executor, { sourceKind: 'OPS', sourceId: entry.id,
    shipmentId: entry.shipmentId, shipmentContainerId: entry.shipmentContainerId, customerId: shipment.customerId,
    // feeName is the operator's CUSTOM name for the line. It must never fall
    // back to the machine code: the code is not a name, and every surface that
    // prefers feeName over the catalog label (wallet history "Loại phí", Sổ quỹ
    // "Diễn giải", the edit-modal prefill) then prints LIFT_EMPTY/FEE_CLEANING
    // into a Vietnamese money table. Blank stays blank → the catalog name shows.
    expenseTypeCode: entry.expenseTypeCode, costGroup, feeName: input.feeName?.trim() || '',
    amount: Number(entry.amount), customerChargeAmount: customerCharge,
    expenseDate: entry.paidAt, payerKind: 'USER', payerUserId: userId, payableEntityType: 'FORWARDER', payableEntityId: userId,
    recordedById: userId, invoiceNumber, invoiceDate: input.invoiceDate, note: entry.note,
    isReceipt: input.isReceipt ?? false, receiptNumber: input.receiptNumber?.trim() || null,
    recoveryNote: input.recoveryNote, photoStorageKeys: input.photoStorageKeys });
  return { ...entry, version: source.version, costGroup, feeName: source.feeName, invoiceNumber: source.invoiceNumber,
    invoiceDate: source.invoiceDate, customerChargeAmount: source.customerChargeAmount, recoveryNote: source.recoveryNote,
    isReceipt: source.isReceipt, receiptNumber: source.receiptNumber };
}

export async function updateOpsExpense(
  userId: number,
  expenseId: number,
  patch: Partial<Pick<CreateOpsExpenseInput,
    'amount' | 'paidAt' | 'note' | 'shipmentContainerId' | 'shipmentContainerIds' | 'expenseTypeCode' | 'costGroup' | 'hasInvoice' | 'feeName' | 'invoiceNumber' | 'invoiceDate' | 'isReceipt' | 'receiptNumber' | 'recoveryNote'>> & {
    shipmentContainerId?: number | null;
    shipmentContainerIds?: number[];
    customerChargeAmount?: string | number | null;
    expectedVersion?: number;
    reason?: string;
  },
  executor: Executor = db,
): Promise<OpsExpenseWriteResult> {
  if (executor === db) return db.transaction(tx => updateOpsExpense(userId, expenseId, patch, tx));
  const entry = await getEditableExpense(userId, expenseId, executor);
  if (!patch.reason?.trim()) throw new ApiError(400, 'Nhập lý do điều chỉnh khoản chi.');
  await assertShipmentAccountingUnlocked(executor, entry.shipmentId);
  // Audit 2026-11-04 §2.3 — same law as create (see above).
  await assertShipmentCostUnlocked(executor, entry.shipmentId);
  const source = await lockExpenseSource(executor, 'OPS', expenseId);
  if (source) {
    await assertExpenseSourceMutable(executor, source);
    if (patch.expectedVersion !== source.version) throw new ApiError(409, 'Khoản chi đã thay đổi. Tải lại trước khi sửa.');
  }
  // SIL-870 — a patch setting placeholder text stores null, and an untouched
  // legacy junk value ('unc') is cleaned the same way on the next edit.
  const invoiceNumber = patch.invoiceNumber === undefined
    ? effectiveOpsInvoiceNumber(source?.invoiceNumber)
    : effectiveOpsInvoiceNumber(patch.invoiceNumber);
  const next: Record<string, unknown> = { updatedAt: new Date(), approvalStatus: 'RECORDED' };
  // Card 211026213838 — only the INCOMING amount is validated: re-parsing the
  // stored value here would 400 every edit of a legacy negative row (card-197
  // era data) even when the patch never touches `amount`. New amounts go
  // through `parseOpsMoney` in the branch below.
  assertValidPaidAt(patch.paidAt ?? entry.paidAt);
  const effectiveType = await assertActiveExpenseType(patch.expenseTypeCode ?? entry.expenseTypeCode);
  const effectiveHasInvoice =
    patch.hasInvoice !== undefined
      ? patch.hasInvoice
      : patch.costGroup !== undefined
        ? patch.costGroup.startsWith('INVOICED_')
        : source?.costGroup != null
          ? source.costGroup.startsWith('INVOICED_')
          : effectiveType.requiresInvoice === true;
  // SIL-1465 limb (b) — the edit form's twin of the create law: a row whose
  // Phiếu-thu flag is on (stored or patched) may save with an empty Số HĐ;
  // clearing the flag on an invoice-family row brings the requirement back.
  const effectiveIsReceipt = patch.isReceipt === undefined ? (source?.isReceipt ?? false) : patch.isReceipt;
  if (
    patch.invoiceNumber !== undefined
    && effectiveHasInvoice
    && !effectiveIsReceipt
    && invoiceNumber == null
  ) {
    throw new ApiError(400, 'Số hóa đơn là bắt buộc với phí có hóa đơn.');
  }

  if (patch.amount !== undefined) {
    next.amount = parseOpsMoney(patch.amount).toString();
  }
  if (patch.paidAt !== undefined) {
    assertValidPaidAt(patch.paidAt);
    next.paidAt = patch.paidAt;
  }
  if (patch.note !== undefined) next.note = patch.note?.trim() || null;
  if (patch.expenseTypeCode !== undefined && patch.expenseTypeCode !== entry.expenseTypeCode) {
    await assertActiveExpenseType(patch.expenseTypeCode);
    next.expenseTypeCode = patch.expenseTypeCode;
  }
  if (patch.shipmentContainerId !== undefined) {
    if (patch.shipmentContainerId != null) {
      await assertContainerInShipment(entry.shipmentId, patch.shipmentContainerId);
    }
    next.shipmentContainerId = patch.shipmentContainerId;
    // SIL-881 — the edit modal moves a row between conts: single id ⇒ exactly
    // that id in BOTH columns, chung lô ⇒ both NULL. A set scope must come in
    // through shipmentContainerIds instead — the single-id patch collapses a
    // set row on purpose (the modal only edits per-cont scopes).
    next.shipmentContainerIds = patch.shipmentContainerId != null ? [patch.shipmentContainerId] : null;
  }
  if (patch.shipmentContainerIds !== undefined) {
    const ids = [...new Set(patch.shipmentContainerIds)];
    for (const id of ids) await assertContainerInShipment(entry.shipmentId, id);
    next.shipmentContainerId = ids.length === 1 ? ids[0] : null;
    next.shipmentContainerIds = ids.length > 0 ? ids : null;
  }
  // KB §5.4.2 (V17) — same hard law as create (SIL-910): a no-invoice row
  // never saves with an empty container scope. Enforced only when the patch
  // itself touches the container scope or the fee class — editing unrelated
  // fields of a legacy scopeless row is not this law's business (the
  // CR-010.1 patch-scoping reasoning applies).
  const touchesContainerScope = patch.shipmentContainerIds !== undefined || patch.shipmentContainerId !== undefined;
  const touchesFeeClass = touchesContainerScope || patch.expenseTypeCode !== undefined;
  const effectiveContainerIds = patch.shipmentContainerIds !== undefined
    ? [...new Set(patch.shipmentContainerIds)]
    : patch.shipmentContainerId !== undefined
      ? (patch.shipmentContainerId != null ? [patch.shipmentContainerId] : [])
      : opsExpenseContainerIdList(entry);
  if (touchesFeeClass) {
    if (effectiveType.requiresInvoice === false && effectiveContainerIds.length === 0) {
      throw new ApiError(400, 'Phí không hóa đơn bắt buộc chọn số container.');
    }
  }
  // K2.68 (SIL-1090) — the invoice family follows the SAME job-allocation law
  // as create: one job → attach to it; several jobs → the patch must carry the
  // chosen job scope (400 like the no-invoice gate). hasInvoice/costGroup
  // flips count as fee-class touches here — a row converted into the invoice
  // family must end up satisfying K2.68.
  const touchesInvoiceClass = touchesFeeClass || patch.hasInvoice !== undefined || patch.costGroup !== undefined;
  if (touchesInvoiceClass && effectiveHasInvoice && effectiveContainerIds.length === 0) {
    const jobs = await executor
      .select({ id: s.shipmentContainers.id })
      .from(s.shipmentContainers)
      .where(eq(s.shipmentContainers.shipmentId, entry.shipmentId));
    if (jobs.length >= 2) {
      throw new ApiError(400, 'Phí có hóa đơn trên lô nhiều công việc bắt buộc chọn công việc chịu phí.');
    }
    if (jobs.length === 1) {
      next.shipmentContainerId = jobs[0].id;
      next.shipmentContainerIds = [jobs[0].id];
    }
  }

  // Conditional write: the pre-read above produces friendly field errors, but
  // the freeze/approve race is closed here — the update only lands while the
  // entry is still unlinked and not approved.
  const [updated] = await executor
    .update(s.opsExpenseEntries)
    .set(next)
    .where(and(
      eq(s.opsExpenseEntries.id, expenseId),
      eq(s.opsExpenseEntries.paidById, userId),
      inArray(s.opsExpenseEntries.approvalStatus, ['RECORDED', 'DRAFT', 'APPROVED', 'PENDING']),
      isNull(s.opsExpenseEntries.opsSettlementId),
    ))
    .returning();
  if (!updated) {
    throw new ApiError(409, 'Khoản chi vừa thay đổi trạng thái (đã lập phiếu). Tải lại và thử lại.');
  }
  if (source) {
    // Card 20260921_5 — the patch may set the Thực-thu side on no-invoice
    // rows; invoice rows keep charge = the (updated) amount.
    //
    // Card 20260928_197 — a patched amount that turns negative re-derives the
    // same way `createOpsExpense` does: 0, not a negative receivable.
    const effectiveGroup = patch.costGroup ?? source.costGroup;
    const chargeIsInvariant = typeof effectiveGroup === 'string' && effectiveGroup.startsWith('INVOICED_');
    const nextCharge = patch.customerChargeAmount === undefined && !chargeIsInvariant
      ? source.customerChargeAmount
      : receivableForCost(updated.amount, effectiveGroup, chargeIsInvariant ? undefined : patch.customerChargeAmount);
    const after = await upsertExpenseAccountingSource(executor, { ...source, sourceKind: 'OPS', sourceId: expenseId,
      amount: Number(updated.amount), customerChargeAmount: nextCharge == null ? null : Number(nextCharge),
      expenseDate: updated.paidAt, expenseTypeCode: updated.expenseTypeCode, shipmentContainerId: updated.shipmentContainerId,
      costGroup: effectiveGroup, feeName: patch.feeName ?? source.feeName,
      invoiceNumber,
      invoiceDate: patch.invoiceDate === undefined ? source.invoiceDate : patch.invoiceDate,
      isReceipt: patch.isReceipt === undefined ? source.isReceipt : (patch.isReceipt ?? false),
      receiptNumber: patch.receiptNumber === undefined ? source.receiptNumber : (patch.receiptNumber?.trim() || null),
      recoveryNote: patch.recoveryNote === undefined ? source.recoveryNote : patch.recoveryNote, note: updated.note });
    await executor.insert(s.auditLogs).values({ userId, message: 'EXPENSE_ACCOUNTING_UPDATED', entityType: 'expense_accounting_source', entityId: source.id,
      payload: { reason: patch.reason.trim(), before: source, after } });
    return { ...updated, version: after.version, costGroup: after.costGroup, invoiceNumber: after.invoiceNumber, invoiceDate: after.invoiceDate,
      isReceipt: after.isReceipt, receiptNumber: after.receiptNumber };
  }
  return updated;
}

export async function deleteOpsExpense(
  userId: number,
  expenseId: number,
  reason: string,
  executor: Executor = db,
): Promise<void> {
  // Q10 (card 20260922_78): deletes are governed soft voids — reason is
  // mandatory and persisted on the row with the actor.
  if (!reason || !reason.trim()) throw new ApiError(400, 'Lý do xóa là bắt buộc.');
  if (executor === db) return db.transaction(tx => deleteOpsExpense(userId, expenseId, reason, tx));
  // Guard only: throws 404 if not owned/editable and 409 if already voided.
  // The return value is unused — the soft-void update below filters by id +
  // paidById itself, so there is nothing to carry forward from the row.
  await getEditableExpense(userId, expenseId, executor);
  const source = await lockExpenseSource(executor, 'OPS', expenseId);
  if (source) {
    await assertExpenseSourceMutable(executor, source);
    // SIL-679 r2 (QA comment 3834 §3 sweep) — the soft void removes the
    // row's amount from the lot's payable totals: under an ACTIVE cost lock
    // it 409s with the lock message, the same boundary the accounting-side
    // phoi-phieu void (phoi-phieu-control voidPhoiPhieuRow) now carries.
    await assertShipmentCostUnlocked(executor, source.shipmentId);
    await executor.update(s.expenseAccountingSources).set({ status: 'VOIDED', version: source.version + 1, updatedAt: new Date() }).where(eq(s.expenseAccountingSources.id, source.id));
  }
  const [voided] = await executor.update(s.opsExpenseEntries).set({
    approvalStatus: 'VOIDED',
    deletionReason: reason.trim(),
    deletedBy: userId,
    updatedAt: new Date(),
  })
    .where(and(eq(s.opsExpenseEntries.id, expenseId), eq(s.opsExpenseEntries.paidById, userId), isNull(s.opsExpenseEntries.opsSettlementId))).returning({ id: s.opsExpenseEntries.id });
  if (!voided) throw new ApiError(409, 'Khoản chi vừa thay đổi trạng thái. Tải lại và thử lại.');
}

/**
 * The same uploaded object can back photo rows on two different expenses
 * (buffer-hash storage keys dedupe). Only remove the object once no row
 * references it anymore.
 */
async function deleteStorageKeysIfUnreferenced(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const rows = await db
    .select({ storageKey: s.opsExpensePhotos.storageKey })
    .from(s.opsExpensePhotos)
    .where(inArray(s.opsExpensePhotos.storageKey, keys));
  const stillReferenced = new Set(rows.map((row) => row.storageKey));
  await Promise.allSettled(
    keys
      .filter((key) => !stillReferenced.has(key))
      .map((key) => storageService.delete(key)),
  );
}

export async function attachOpsExpensePhoto(userId: number, expenseId: number, storageKey: string) {
  return db.transaction(async tx => {
    const [entry] = await tx.select().from(s.opsExpenseEntries).where(eq(s.opsExpenseEntries.id, expenseId)).for('update');
    if (!entry || entry.paidById !== userId) throw new ApiError(404, 'Không tìm thấy khoản chi.');
    if (['VOIDED', 'REJECTED'].includes(entry.approvalStatus)) throw new ApiError(409, 'Khoản chi đã hủy; giữ nguyên chứng từ lịch sử.');
    assertOwnStorageKey(userId, storageKey);
    const [photo] = await tx.insert(s.opsExpensePhotos).values({ opsExpenseId: expenseId, storageKey, uploadedById: userId }).onConflictDoNothing().returning();
    return photo ?? null;
  });
}

export async function deleteOpsExpensePhoto(userId: number, photoId: number): Promise<void> {
  const key = await db.transaction(async tx => {
    const [photo] = await tx.select().from(s.opsExpensePhotos).where(eq(s.opsExpensePhotos.id, photoId)).for('update');
    if (!photo) throw new ApiError(404, 'Không tìm thấy ảnh.');
    const [entry] = await tx.select().from(s.opsExpenseEntries).where(eq(s.opsExpenseEntries.id, photo.opsExpenseId)).for('update');
    if (!entry || entry.paidById !== userId) throw new ApiError(404, 'Không tìm thấy ảnh.');
    const source = await lockExpenseSource(tx, 'OPS', entry.id);
    if (source?.confirmedAt || entry.opsSettlementId || ['VOIDED', 'REJECTED'].includes(entry.approvalStatus)) throw new ApiError(409, 'Giữ nguyên chứng từ đã đối chiếu; chỉ bổ sung ảnh.');
    await tx.delete(s.opsExpensePhotos).where(eq(s.opsExpensePhotos.id, photoId));
    return photo.storageKey;
  });
  await deleteStorageKeysIfUnreferenced([key]);
}

export interface OpsExpensePhotoRow {
  id: number;
  storageKey: string;
  url: string;
  uploadedAt: string;
}

/** Photo list for receipt review — the author or any approver may read it. */
export async function listOpsExpensePhotos(
  userId: number,
  canReviewFinancialEvidence: boolean,
  expenseId: number,
): Promise<OpsExpensePhotoRow[]> {
  const [entry] = await db
    .select({ id: s.opsExpenseEntries.id, paidById: s.opsExpenseEntries.paidById })
    .from(s.opsExpenseEntries)
    .where(eq(s.opsExpenseEntries.id, expenseId))
    .limit(1);
  if (!entry || (!canReviewFinancialEvidence && entry.paidById !== userId)) {
    throw new ApiError(404, 'Không tìm thấy khoản chi.');
  }
  const photos = await db
    .select({
      id: s.opsExpensePhotos.id,
      storageKey: s.opsExpensePhotos.storageKey,
      uploadedAt: s.opsExpensePhotos.uploadedAt,
    })
    .from(s.opsExpensePhotos)
    .where(eq(s.opsExpensePhotos.opsExpenseId, expenseId))
    .orderBy(s.opsExpensePhotos.id);
  return photos.map((photo) => ({
    id: photo.id,
    storageKey: photo.storageKey,
    url: `/api/photos/${encodeURIComponent(photo.storageKey)}`,
    uploadedAt: photo.uploadedAt.toISOString(),
  }));
}

/** Active expense-type catalog for the OPS declaration form (grouped by
 *  requires_invoice on the client). Scoped copy of the config catalog so OPS
 *  needs no config:read grant.
 *
 *  SIL-770 — the driver's own cost buckets (tiền dầu, sửa chữa dọc đường/vá
 *  vỏ) leave the picker: "chi phí của ai người đó tự khai" — the driver app's
 *  catalog is untouched, only this Ops/CUS declaration list filters them.
 *  Pure tail so the unit test pins the rule without a database. */
export function opsDeclarableExpenseTypes<Row extends { code: string }>(rows: ReadonlyArray<Row>): Row[] {
  return rows.filter((row) => !DRIVER_EXPENSE_TYPE_CODES[row.code]);
}

export async function listActiveOpsExpenseTypes(): Promise<Array<{
  id: number;
  code: string;
  name: string;
  requiresInvoice: boolean | null;
  category: string | null;
}>> {
  const rows = await db
    .select({
      id: s.forwarderExpenseTypes.id,
      code: s.forwarderExpenseTypes.code,
      name: s.forwarderExpenseTypes.name,
      requiresInvoice: s.forwarderExpenseTypes.requiresInvoice,
      category: s.forwarderExpenseTypes.category,
    })
    .from(s.forwarderExpenseTypes)
    .where(and(
      eq(s.forwarderExpenseTypes.status, 'ACTIVE'),
      isNull(s.forwarderExpenseTypes.deletedAt),
    ))
    .orderBy(s.forwarderExpenseTypes.name);
  return opsDeclarableExpenseTypes(rows);
}

/** SIL-813 — a new fee type's code derives from its name: Vietnamese
 *  diacritics fold to ASCII, non-alphanumerics collapse to '_', uppercase
 *  snake, capped at the column's 50 chars. Symbol-only names fall back to
 *  LOAI_PHI. Pure so the unit test pins the fold without a database. */
export function expenseTypeCodeFromName(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+/, '')
    .slice(0, 50)
    .replace(/_+$/, '');
  return base.length > 0 ? base : 'LOAI_PHI';
}

export interface OpsExpenseTypeCreated {
  item: {
    id: number;
    code: string;
    name: string;
    requiresInvoice: boolean | null;
    category: string | null;
  };
  /** false = the name already existed — the live row came back, nothing new. */
  created: boolean;
}

/** SIL-813 — Ops typed a fee name the catalog lacks; saving the row persists
 *  the NEW type into the matching group's catalog (requires_invoice follows
 *  the TAB the row lives on: 'Phí có hóa đơn' → true, 'Phí không hóa đơn' →
 *  false) so the next dialog opens with it in the dropdown. A name that
 *  already exists (case- and whitespace-insensitive) returns the live row
 *  instead of duplicating it — a replay of the same POST converges. The
 *  generated code never collides with an existing code (unique column) nor
 *  with a DRIVER bucket code (those would vanish from the declarable list,
 *  opsDeclarableExpenseTypes). */
export async function createOpsExpenseType(input: { name: string; requiresInvoice: boolean }): Promise<OpsExpenseTypeCreated> {
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length === 0 || name.length > 100) {
    throw new ApiError(400, 'Tên loại phí phải từ 1 đến 100 ký tự.');
  }

  const existing = await db.select({
    id: s.forwarderExpenseTypes.id,
    code: s.forwarderExpenseTypes.code,
    name: s.forwarderExpenseTypes.name,
    requiresInvoice: s.forwarderExpenseTypes.requiresInvoice,
    category: s.forwarderExpenseTypes.category,
  }).from(s.forwarderExpenseTypes)
    .where(and(
      eq(s.forwarderExpenseTypes.status, 'ACTIVE'),
      isNull(s.forwarderExpenseTypes.deletedAt),
      sql`lower(${s.forwarderExpenseTypes.name}) = ${name.toLowerCase()}`,
    ))
    .limit(1);
  const found = opsDeclarableExpenseTypes(existing)[0];
  if (found) return { item: found, created: false };

  const taken = new Set(
    (await db.select({ code: s.forwarderExpenseTypes.code }).from(s.forwarderExpenseTypes))
      .map((row) => row.code),
  );
  const base = expenseTypeCodeFromName(name);
  let code = DRIVER_EXPENSE_TYPE_CODES[base] ? `OPS_${base}`.slice(0, 50) : base;
  let suffix = 2;
  while (taken.has(code) || DRIVER_EXPENSE_TYPE_CODES[code]) {
    code = `${base}_${suffix}`.slice(0, 50);
    suffix += 1;
    if (suffix > 100) throw new ApiError(409, 'Không sinh được mã loại phí mới — thử tên khác.');
  }

  const [row] = await db.insert(s.forwarderExpenseTypes).values({
    code,
    name,
    status: 'ACTIVE',
    requiresInvoice: input.requiresInvoice,
  }).returning({
    id: s.forwarderExpenseTypes.id,
    code: s.forwarderExpenseTypes.code,
    name: s.forwarderExpenseTypes.name,
    requiresInvoice: s.forwarderExpenseTypes.requiresInvoice,
    category: s.forwarderExpenseTypes.category,
  });
  return { item: row, created: true };
}

export interface OpsContainerClaimant {
  containerId: number;
  containerNumber: string | null;
  paidByName: string | null;
  /** OPS-01 (28/11 consolidated): the claiming row's fee type — the banner
   *  may only name a cont when the claim is the SAME type the draft picks
   *  (V17: same type + same scope blocks; other types on the same cont are
   *  legitimate and must stay out of the headline). */
  expenseTypeCode: string;
  expenseTypeName: string | null;
}

/** Ticket 18/11 Task 4.1 — how the write path treats a live same-type
 *  duplicate hit. The NO-INVOICE family is HARD: the same fee type on the
 *  same scope is refused outright and `duplicateConfirmed` is ignored (the
 *  entry form blocks it locally; a cross-user race lands here). The INVOICE
 *  family keeps card 141026230720's warn-then-confirm — split payments on a
 *  container are legitimate there. `requiresInvoice` null counts as
 *  no-invoice, matching the client's groupedTypes split. Pure so the unit
 *  test pins the decision. */
export type OpsExpenseDuplicateGate = 'HARD' | 'WARN' | 'PASS';

export function opsExpenseDuplicateGate(
  requiresInvoice: boolean | null | undefined,
  duplicateConfirmed?: boolean,
): OpsExpenseDuplicateGate {
  if (requiresInvoice !== true) return 'HARD';
  return duplicateConfirmed ? 'PASS' : 'WARN';
}

/** Số hóa đơn identity for the hard invoice-number block: case- and
 *  whitespace-insensitive — ' TD-001 ' and 'td-001' are the same paper
 *  document. Pure so the unit test pins the fold; the SQL check folds the
 *  stored column the same way. */
/** SIL-1101 — the fold lives in the shared leaf (ops-invoice-number) so the
 *  cross-lot conflict lookup folds identically; re-exported for the pinned
 *  unit law and every per-lô read. */
export { normalizeOpsInvoiceNumber } from './ops-invoice-number';

/** Ticket 18/11 Task 4.1 — the 409 message names the invoice number. */
export function duplicateOpsInvoiceMessage(invoiceNumber: string): string {
  return `Số hóa đơn ${invoiceNumber} đã tồn tại trên lô này.`;
}

export interface OpsExpenseDuplicateHit {
  id: number;
  /** OPS-04 — the hit's own type + Số hóa đơn let the declaration dialog
   *  apply "trùng = cùng cont + loại + ID hóa đơn (hoặc phạm vi)": a repeat
   *  fee type under a DIFFERENT invoice number is legitimate and must not
   *  open the duplicate question. */
  expenseTypeCode: string;
  invoiceNumber: string | null;
  expenseTypeName: string | null;
  containerNumber: string | null;
  /** QA 28/11 (CR-010 1.2) — ONLY the container numbers this earlier row
   *  SHARES with the new declaration (duplicateHitSharedNumbers): an
   *  unrelated cont of the earlier row must never be named in the refusal. */
  containerNumbers: string[];
  paidById: number | null;
  paidByName: string | null;
  amount: string;
  paidAt: string;
}

/** SIL-881 — the container ids one ops expense row covers: the set column is
 *  authoritative; the legacy single column is the fallback for a row met
 *  before its backfill. Chung lô → []. */
export function opsExpenseContainerIdList(row: {
  shipmentContainerId: number | null;
  shipmentContainerIds: number[] | null;
}): number[] {
  if (row.shipmentContainerIds?.length) return row.shipmentContainerIds;
  return row.shipmentContainerId != null ? [row.shipmentContainerId] : [];
}

/** Batch container numbers for a page of ids — ONE query, not N joins. */
export async function shipmentContainerNumberMap(
  executor: Executor,
  ids: readonly number[],
): Promise<Map<number, string | null>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await executor
    .select({ id: s.shipmentContainers.id, containerNumber: s.shipmentContainers.containerNumber })
    .from(s.shipmentContainers)
    .where(inArray(s.shipmentContainers.id, unique));
  return new Map(rows.map((row) => [row.id, row.containerNumber]));
}

/** SIL-881 — the duplicate refusal's cont scope: every live hit overlaps the
 *  declared set by the gate query, so its numbers ARE the overlapping conts. */
export function duplicateSetScopeLabel(duplicates: readonly OpsExpenseDuplicateHit[]): string {
  const names = [...new Set(duplicates.flatMap((hit) => hit.containerNumbers.filter(Boolean)))];
  return names.length > 0 ? `cont ${names.join(', ')}` : 'phí chung lô';
}

/** QA 28/11 (CR-010 1.2) — the earlier row's conts that this declaration
 *  actually collides with: the intersection of the earlier row's set with the
 *  REQUESTED set. The set-overlap gate only proves ≥1 shared cont; printing
 *  the earlier row's whole set also names conts this save never touches
 *  (previous {…103, …119} vs a new {…119, …320} pick must name 119 alone —
 *  103 sends the operator hunting a cont nobody is re-declaring). A null
 *  requested set (chung lô probe) keeps the row's own list unchanged. */
export function duplicateHitSharedNumbers(
  rowContainerIds: readonly number[],
  requestedContainerIds: readonly number[] | null,
  numberFor: (id: number) => string | null,
): string[] {
  const requested = requestedContainerIds == null ? null : new Set(requestedContainerIds);
  return rowContainerIds
    .filter((id) => requested == null || requested.has(id))
    .map((id) => numberFor(id))
    .filter((name): name is string => Boolean(name));
}

/** Card 141026230720 — live rows that already carry this exact cost (same
 *  expense type + overlapping scope). SIL-881 SET law: the new declaration's
 *  container set must not intersect any live row's set — ONE shared cont is
 *  already a collision. A chung lô row only collides with another chung lô
 *  row (scopes stay disjoint per the 2a64156f cont-claim design). A VOIDED or
 *  REJECTED row never counts (tombstone / declined — SIL-882). The answer
 *  backs the entry form's duplicate warning and the write gate.
 *
 *  OPS-04 — "trùng = cùng cont + loại + ID hóa đơn (hoặc phạm vi)": when the
 *  declaration carries a Số hóa đơn, only a prior row with the SAME number
 *  (folded with the identity case/space-insensitive key) counts as a
 *  duplicate — a repeat fee type under a different invoice number is a
 *  legitimate separate charge. Without a number (no-invoice family) the
 *  scope rule alone applies. */
export async function findLiveDuplicateOpsExpenses(
  shipmentId: number,
  expenseTypeCode: string,
  shipmentContainerIds: readonly number[] | null,
  executor: Executor = db,
  invoiceNumber?: string | null,
): Promise<OpsExpenseDuplicateHit[]> {
  // The identity fold (normalizeOpsInvoiceNumber): strip all whitespace,
  // lowercase — same key as findLiveDuplicateOpsInvoiceNumber.
  const normalizedInvoice = invoiceNumber != null ? normalizeOpsInvoiceNumber(invoiceNumber) : '';
  const rows = await executor
    .select({
      id: s.opsExpenseEntries.id,
      expenseTypeName: s.forwarderExpenseTypes.name,
      shipmentContainerId: s.opsExpenseEntries.shipmentContainerId,
      shipmentContainerIds: s.opsExpenseEntries.shipmentContainerIds,
      paidById: s.opsExpenseEntries.paidById,
      paidByName: s.users.fullName,
      // fullName is nullable — an entrant without one is still NAMED (username
      // fallback) so the 409 payload always carries a who (chiphispec §2).
      paidByUsername: s.users.username,
      amount: s.opsExpenseEntries.amount,
      paidAt: s.opsExpenseEntries.paidAt,
      invoiceNumber: s.opsExpenseEntries.invoiceNumber,
    })
    .from(s.opsExpenseEntries)
    .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
    .leftJoin(s.users, eq(s.users.id, s.opsExpenseEntries.paidById))
    .where(and(
      eq(s.opsExpenseEntries.shipmentId, shipmentId),
      eq(s.opsExpenseEntries.expenseTypeCode, expenseTypeCode),
      shipmentContainerIds == null
        ? isNull(s.opsExpenseEntries.shipmentContainerIds)
        // SIL-881 set overlap `{a,b} && …` — the ids arrive validated as
        // positive ints (zod + assertContainerInShipment) and the array
        // literal binds as a parameter, never spliced SQL.
        : sql`${s.opsExpenseEntries.shipmentContainerIds} && ${`{${shipmentContainerIds.join(',')}}`}::int[]`,
      // OPS-04 — an identified declaration only duplicates against the SAME
      // Số hóa đơn (same identity fold on both sides) or against a legacy row
      // without a number ("hoặc phạm vi"); different numbers are separate
      // charges and must not collide.
      normalizedInvoice === ''
        ? undefined
        : sql`(regexp_replace(lower(${s.opsExpenseEntries.invoiceNumber}), '[[:space:]]+', '', 'g') = ${normalizedInvoice} OR ${s.opsExpenseEntries.invoiceNumber} IS NULL)`,
      notInArray(s.opsExpenseEntries.approvalStatus, ['VOIDED', 'REJECTED']),
    ))
    .orderBy(s.opsExpenseEntries.id);
  const numbers = await shipmentContainerNumberMap(
    executor,
    rows.flatMap((row) => opsExpenseContainerIdList(row)),
  );
  return rows.map((row) => {
    // QA 28/11 (CR-010 1.2) — the payload names only the conts the earlier
    // row SHARES with the requested set, never its untouched leftovers.
    const rowNumbers = duplicateHitSharedNumbers(
      opsExpenseContainerIdList(row),
      shipmentContainerIds ?? null,
      (id) => numbers.get(id) ?? null,
    );
    return {
      id: row.id,
      expenseTypeCode,
      invoiceNumber: row.invoiceNumber ?? null,
      expenseTypeName: row.expenseTypeName,
      containerNumber: rowNumbers[0] ?? null,
      containerNumbers: rowNumbers,
      paidById: row.paidById ?? null,
      paidByName: row.paidByName?.trim() || row.paidByUsername || null,
      amount: row.amount,
      paidAt: row.paidAt,
    };
  });
}

/** Ticket 18/11 Task 4.1 — one Số hóa đơn may exist only once per lô: the
 *  first live (non-VOIDED, and since CR-010 E2/SIL-882 non-REJECTED — a
 *  refused claim frees its paper number for the Ops re-declaration) entry
 *  that already carries it, compared case- and whitespace-insensitively
 *  through `normalizeOpsInvoiceNumber`'s fold. The caller hard-409s on a hit
 *  — there is no confirm bypass for this one. */
export async function findLiveDuplicateOpsInvoiceNumber(
  shipmentId: number,
  invoiceNumber: string,
  executor: Executor = db,
): Promise<{ id: number; invoiceNumber: string | null } | null> {
  const normalized = normalizeOpsInvoiceNumber(invoiceNumber);
  if (normalized === '') return null;
  const [row] = await executor
    .select({ id: s.opsExpenseEntries.id, invoiceNumber: s.opsExpenseEntries.invoiceNumber })
    .from(s.opsExpenseEntries)
    .where(and(
      eq(s.opsExpenseEntries.shipmentId, shipmentId),
      isNotNull(s.opsExpenseEntries.invoiceNumber),
      notInArray(s.opsExpenseEntries.approvalStatus, ['VOIDED', 'REJECTED']),
      // Same fold on the stored side: strip all whitespace, lowercase.
      sql`regexp_replace(lower(${s.opsExpenseEntries.invoiceNumber}), '[[:space:]]+', '', 'g') = ${normalized}`,
    ))
    .orderBy(s.opsExpenseEntries.id)
    .limit(1);
  return row ?? null;
}

/** Who already declared a cost against each container of a lot — the data
 *  behind the "Cont … đã có … nhập trước" heads-up on the declaration form.
 *  WARNING-only: the dialog shows it and lets the operator continue, so this
 *  lists live rows (non-voided, non-rejected — the accountant's refusal frees
 *  the cont, SIL-882) per container and never blocks anything.
 *  One row per container (first claim wins in UI terms); a lot-wide row
 *  (no container) is not a container claim and stays out. SIL-881: a set row
 *  claims EVERY cont in its set. */
export async function listOpsExpenseContainerClaimants(shipmentId: number): Promise<OpsContainerClaimant[]> {
  const rows = await db
    .select({
      shipmentContainerId: s.opsExpenseEntries.shipmentContainerId,
      shipmentContainerIds: s.opsExpenseEntries.shipmentContainerIds,
      paidByName: s.users.fullName,
      expenseTypeCode: s.opsExpenseEntries.expenseTypeCode,
      expenseTypeName: s.forwarderExpenseTypes.name,
    })
    .from(s.opsExpenseEntries)
    .leftJoin(s.users, eq(s.users.id, s.opsExpenseEntries.paidById))
    .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
    .where(and(
      eq(s.opsExpenseEntries.shipmentId, shipmentId),
      notInArray(s.opsExpenseEntries.approvalStatus, ['VOIDED', 'REJECTED']),
    ))
    .orderBy(s.opsExpenseEntries.id);
  const numbers = await shipmentContainerNumberMap(db, rows.flatMap(opsExpenseContainerIdList));
  // Dedupe by (container, type): OPS-01 — a cont claimed under a DIFFERENT
  // type must still warn once that type's claim exists (the FE banner only
  // surfaces same-type claims), so first-claim-wins is per pair now.
  const byContainer = new Map<string, OpsContainerClaimant>();
  for (const row of rows) {
    for (const containerId of opsExpenseContainerIdList(row)) {
      const key = `${containerId}:${row.expenseTypeCode}`;
      if (byContainer.has(key)) continue;
      byContainer.set(key, {
        containerId,
        containerNumber: numbers.get(containerId) ?? null,
        paidByName: row.paidByName,
        expenseTypeCode: row.expenseTypeCode,
        expenseTypeName: row.expenseTypeName,
      });
    }
  }
  return [...byContainer.values()];
}

export interface OpsExpenseListRow {
  sourceKind?: 'OPS' | 'TRIP';
  sourceId?: number;
  /** Trip id of a legacy (TRIP-sourced) row — the wallet's Sửa/Xóa route into
   *  the chi-hô entry APIs (card 071026141580). */
  tripId?: number | null;
  version: number;
  confirmedAt: string | null;
  costGroup: ExpenseCostGroup | null;
  feeName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  /** CR12-04 (SIL-1465) — the Phiếu-thu declaration riding the wallet rows. */
  isReceipt: boolean;
  receiptNumber: string | null;
  customerChargeAmount: string | null;
  recoveryNote: string | null;
  id: number;
  shipmentId: number;
  shipmentCode: string | null;
  billRef: string | null;
  /** SIL-858 — accountant tab's Khách hàng / Nhà máy column. */
  customerName: string | null;
  /** SIL-895 — catalog-first factory name (Kiểm soát phiếu's law): the
   *  container's catalog site operational name, then the shipment's, and the
   *  shipment's raw free-text factory stands in LAST. The raw text alone let
   *  a legal-form company name ("CÔNG TY TNHH MTV …") print whole under the
   *  KH/Nhà máy column and squeeze the Bill/Cont columns off the board. */
  factoryName: string | null;
  /** SIL-858 — the row's own container tờ khai (null on lot-wide rows). */
  declarationNumber: string | null;
  /** SIL-858 — the settlement voucher code when the row is already settled. */
  opsSettlementCode: string | null;
  containerNumber: string | null;
  /** SIL-881 — ALL cont numbers the row covers, id order (single-cont rows
   *  carry exactly one; chung lô rows none). */
  containerNumbers: string[];
  expenseTypeCode: string;
  expenseTypeName: string | null;
  requiresInvoice: boolean | null;
  amount: string;
  paidAt: string;
  note: string | null;
  approvalStatus: 'DRAFT' | 'RECORDED' | 'VOIDED' | 'PENDING' | 'APPROVED' | 'REJECTED';
  rejectionReason: string | null;
  opsSettlementId: number | null;
  hasPhoto: boolean;
  // Nullable since card 20261005: a shipment-level accountant expense has no
  // individual payer (company paid it directly), so `paid_by_id` is NULL there.
  paidById: number | null;
  paidByName: string | null;
  createdAt: string;
}

export async function listOpsExpenses(filters: {
  paidById?: number;
  status?: 'DRAFT' | 'RECORDED' | 'VOIDED' | 'PENDING' | 'APPROVED' | 'REJECTED';
  settlementId?: number;
  /** SIL-858 — Kỳ chi (paid_at) range on the accountant tab; inclusive both ends. */
  paidFrom?: string;
  paidTo?: string;
  limit?: number;
  offset?: number;
}): Promise<OpsExpenseListRow[]> {
  const conditions = [];
  if (filters.paidById != null) {
    conditions.push(eq(s.opsExpenseEntries.paidById, filters.paidById));
  }
  if (filters.status) conditions.push(eq(s.opsExpenseEntries.approvalStatus, filters.status));
  if (filters.settlementId != null) {
    conditions.push(eq(s.opsExpenseEntries.opsSettlementId, filters.settlementId));
  }
  if (filters.paidFrom) conditions.push(gte(s.opsExpenseEntries.paidAt, filters.paidFrom));
  if (filters.paidTo) conditions.push(lte(s.opsExpenseEntries.paidAt, filters.paidTo));

  const rows = await db
    .select({
      id: s.opsExpenseEntries.id,
      version: s.expenseAccountingSources.version,
      confirmedAt: s.expenseAccountingSources.confirmedAt,
      costGroup: s.opsExpenseEntries.costGroup,
      feeName: s.opsExpenseEntries.feeName,
      invoiceNumber: s.opsExpenseEntries.invoiceNumber,
      invoiceDate: s.opsExpenseEntries.invoiceDate,
      isReceipt: s.opsExpenseEntries.isReceipt,
      receiptNumber: s.opsExpenseEntries.receiptNumber,
      customerChargeAmount: s.opsExpenseEntries.customerChargeAmount,
      recoveryNote: s.opsExpenseEntries.recoveryNote,
      shipmentId: s.opsExpenseEntries.shipmentId,
      shipmentCode: s.shipments.shipmentCode,
      blNumber: s.shipments.blNumber,
      bookingRef: s.shipments.bookingRef,
      tradeDirection: s.shipments.tradeDirection,
      // SIL-858 — the accountant tab's 3 new columns: customer/factory of the
      // lot, the row's own container tờ khai, the settlement voucher code.
      // SIL-884 (6.1) — the KH name reads the operational short name (same
      // coalesce law every other grid uses) so a legal-form company name no
      // longer squeezes the Bill/Cont columns off the board.
      customerName: operationalName(s.customers.shortName, s.customers.name),
      // SIL-895 — Kiểm soát phiếu's factory law: catalog site operational
      // name first (container's site, then the shipment's), the shipment's
      // raw free-text factory LAST. Raw-only let a legal-form company name
      // print whole under KH/Nhà máy and squeeze Bill/Cont off the board.
      // SIL-1091 (K3.103): each level's frozen snapshot leads its live join.
      factoryName: sql<string | null>`coalesce(
        nullif(btrim(${s.shipmentContainers.factoryNameSnapshot}), ''),
        ${operationalName(containerFactory.shortName, containerFactory.name)},
        nullif(btrim(${s.shipments.factoryNameSnapshot}), ''),
        ${operationalName(shipmentFactory.shortName, shipmentFactory.name)},
        nullif(btrim(${s.shipments.factoryName}), '')
      )`,
      declarationNumber: s.shipmentContainers.declarationNumber,
      opsSettlementCode: s.opsSettlements.code,
      containerNumber: s.shipmentContainers.containerNumber,
      // SIL-881 — the row's FULL container set (multi-cont declaration).
      shipmentContainerId: s.opsExpenseEntries.shipmentContainerId,
      shipmentContainerIds: s.opsExpenseEntries.shipmentContainerIds,
      expenseTypeCode: s.opsExpenseEntries.expenseTypeCode,
      expenseTypeName: s.forwarderExpenseTypes.name,
      requiresInvoice: s.forwarderExpenseTypes.requiresInvoice,
      amount: s.opsExpenseEntries.amount,
      paidAt: s.opsExpenseEntries.paidAt,
      note: s.opsExpenseEntries.note,
      approvalStatus: s.opsExpenseEntries.approvalStatus,
      rejectionReason: s.opsExpenseEntries.rejectionReason,
      opsSettlementId: s.opsExpenseEntries.opsSettlementId,
      paidById: s.opsExpenseEntries.paidById,
      paidByName: s.users.fullName,
      createdAt: s.opsExpenseEntries.createdAt,
      hasPhoto: exists(
        db.select({ one: sql`1` }).from(s.opsExpensePhotos)
          .where(eq(s.opsExpensePhotos.opsExpenseId, s.opsExpenseEntries.id)),
      ),
    })
    .from(s.opsExpenseEntries)
    .leftJoin(s.expenseAccountingSources, and(eq(s.expenseAccountingSources.sourceKind, 'OPS'), eq(s.expenseAccountingSources.sourceId, s.opsExpenseEntries.id)))
    .leftJoin(s.shipments, eq(s.shipments.id, s.opsExpenseEntries.shipmentId))
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(s.shipmentContainers,
      eq(s.shipmentContainers.id, s.opsExpenseEntries.shipmentContainerId),
    )
    // SIL-895 — the lot's catalog factory sites (container's first, then the
    // shipment's) feeding the catalog-first factoryName above.
    .leftJoin(containerFactory, eq(containerFactory.id, s.shipmentContainers.operationalSiteId))
    .leftJoin(shipmentFactory, eq(shipmentFactory.id, s.shipments.operationalSiteId))
    .leftJoin(
      s.forwarderExpenseTypes,
      eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode),
    )
    .leftJoin(s.users, eq(s.users.id, s.opsExpenseEntries.paidById))
    .leftJoin(s.opsSettlements, eq(s.opsSettlements.id, s.opsExpenseEntries.opsSettlementId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(s.opsExpenseEntries.paidAt), desc(s.opsExpenseEntries.id))
    .limit((filters.limit ?? 100) + (filters.offset ?? 0));

  const numbers = await shipmentContainerNumberMap(db, rows.flatMap(opsExpenseContainerIdList));
  const nativeRows = rows.map((row) => {
    const { blNumber, bookingRef, tradeDirection, ...expense } = row;
    return {
      ...expense,
      billRef: (tradeDirection === 'IMPORT' ? blNumber : bookingRef)?.trim() || null,
      // SIL-881 — every cont the row covers, id order: the accountant tab and
      // the wallet history print the MERGED list on multi-cont rows and the
      // bare number on single-cont rows, never "Không rõ container".
      containerNumbers: opsExpenseContainerIdList(row)
        .map((id) => numbers.get(id) ?? null)
        .filter((name): name is string => Boolean(name)),
      // SIL-870 — legacy rows carry digitless placeholder text ('unc') typed
      // into the optional Số hóa đơn field; classifying at read renders the
      // 'X' law for every fee without an invoice without rewriting the row.
      invoiceNumber: effectiveOpsInvoiceNumber(row.invoiceNumber),
      // Rows written before the write-path fix carry the catalog CODE in
      // fee_name. A code is not a custom name, so it is dropped here and the
      // consumer falls back to expenseTypeName (the Vietnamese catalog label).
      feeName: row.feeName && row.feeName !== row.expenseTypeCode ? row.feeName : null,
      version: row.version ?? 1,
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      hasPhoto: Boolean(row.hasPhoto),
    };
  });
  const legacy = filters.paidById != null && filters.settlementId == null
    ? await listLegacyOpsExpenseHistory(filters.paidById, filters.status) : [];
  return [...nativeRows, ...legacy].sort((a, b) => b.paidAt.localeCompare(a.paidAt) || b.id - a.id)
    .slice(filters.offset ?? 0, (filters.offset ?? 0) + (filters.limit ?? 100));
}

// ─── Settlement grouping (pure, shared with export) ──────────────────────────

export interface SettlementExpenseInput {
  shipmentId: number;
  shipmentCode: string | null;
  customerName: string | null;
  billRef: string | null;
  /** SIL-811 — EXPORT lots read 'Booking:', everything else 'Bill:'. */
  tradeDirection?: string | null;
  containerNumber: string | null;
  /** SIL-811 — tờ khai of THIS row's container (null on lot-wide rows). */
  declarationNumber?: string | null;
  /** SIL-881 — the row's OWN cont list on a multi-cont declaration (id-asc). */
  containerNumbers?: readonly string[] | null;
  /** SIL-811 — every named container of the lot (id-asc). */
  lotContainerNumbers?: readonly string[] | null;
  /** SIL-811 — every non-empty tờ khai of the lot's containers (id-asc). */
  lotDeclarationNumbers?: readonly string[] | null;
  expenseTypeName: string | null;
  requiresInvoice: boolean | null;
  amount: string;
  approvalStatus: string;
}

/** A grouped line as the slip prints it — the input plus its container cell. */
export interface SettlementGroupItem extends SettlementExpenseInput {
  /** SIL-811 — assigned cont, else the lot's merged roll-call ('2 cont: …'),
   *  else the honest lot-wide scope label. Never 'Không rõ container'. */
  containerLabel: string;
}

export interface SettlementGroup {
  shipmentId: number;
  shipmentCode: string | null;
  customerName: string | null;
  billRef: string | null;
  tradeDirection: string | null;
  withInvoice: { items: SettlementGroupItem[]; total: string };
  withoutInvoice: { items: SettlementGroupItem[]; total: string };
  total: string;
}

export interface SettlementGrouping {
  groups: SettlementGroup[];
  totals: {
    withInvoice: string;
    withoutInvoice: string;
    grand: string;
    /** SIL-751 — sum of every displayed row INCLUDING the negative ones, so
     *  a reviewer who adds the printed lines can reconcile: grand =
     *  rawGrand − excludedNegative. */
    rawGrand: string;
    /** SIL-751 — signed sum of the strictly negative rows the card
     *  20260928_197 rule keeps out of `grand` (≤ '0'; '0' when the phiếu has
     *  no negative row and no clarification line is needed). */
    excludedNegative: string;
  };
}

/** BigInt money sum carrying the `sumExcludingNegative` rule (card
 *  20260928_197): a strictly negative amount is dropped, never netted against
 *  the positive ones. Written in BigInt because these totals are integer VND —
 *  routing them through the number-returning helper would put the money on a
 *  float. Same predicate, integer-only arithmetic. */
function sumBig(values: string[]): bigint {
  return values.reduce((acc, value) => {
    const amount = BigInt(value || '0');
    return amount < 0n ? acc : acc + amount;
  }, 0n);
}

/**
 * Group settlement entries by lô and split each lô into the two invoice
 * baskets (Có hóa đơn / Không hóa đơn) per `requires_invoice` of the expense
 * type — PRD §5.4's "Phân loại Cột tự động". Pure so the export and the
 * preview share one tested implementation.
 */
export function groupOpsExpensesForSettlement(
  entries: readonly SettlementExpenseInput[],
): SettlementGrouping {
  const byShipment = new Map<number, SettlementGroup>();
  for (const entry of entries) {
    let group = byShipment.get(entry.shipmentId);
    if (!group) {
      group = {
        shipmentId: entry.shipmentId,
        shipmentCode: entry.shipmentCode,
        customerName: entry.customerName,
        billRef: entry.billRef,
        tradeDirection: entry.tradeDirection ?? null,
        withInvoice: { items: [], total: '0' },
        withoutInvoice: { items: [], total: '0' },
        total: '0',
      };
      byShipment.set(entry.shipmentId, group);
    }
    const basket = entry.requiresInvoice ? group.withInvoice : group.withoutInvoice;
    basket.items.push({
      ...entry,
      // SIL-881 — a multi-cont declaration prints its OWN cont list ('5 cont:
      // A, B, …'), ahead of the lot-wide merged roll-call.
      containerLabel: entry.containerNumber?.trim()
        || mergedContainerLabel(entry.containerNumbers ?? [])
        || mergedContainerLabel(entry.lotContainerNumbers ?? [])
        || 'Phí chung lô',
    });
    // Card 20260928_197 — a negative entry stays in `items` (the row is real
    // and the reviewer must see it) but never reaches a total: the basket and
    // the group add only the same ">= 0" money `sumExcludingNegative` keeps.
    const entryAmount = BigInt(entry.amount || '0');
    if (entryAmount >= 0n) {
      basket.total = (BigInt(basket.total) + entryAmount).toString();
      group.total = (BigInt(group.total) + entryAmount).toString();
    }
  }

  // SIL-845 — the phiếu prints ONE flat 6-column bảng (no per-lot frames), so
  // the per-lot identity title is gone; each row now carries its own
  // customer/bill/tờ khai/cont cells (settlementRowDeclarationCell).

  const groups = [...byShipment.values()].sort((a, b) =>
    (a.shipmentCode ?? '').localeCompare(b.shipmentCode ?? ''));
  const withInvoice = sumBig(groups.map((group) => group.withInvoice.total));
  const withoutInvoice = sumBig(groups.map((group) => group.withoutInvoice.total));
  // SIL-751 — the sheet showed rows the totals quietly dropped: a reviewer
  // adding the printed lines (negatives included) got a different number than
  // TỔNG CỘNG (OS-2611-0005: 1.070.000 vs 1.080.000; OS-2610-0001: 270.000 vs
  // 320.000). The card rule itself is untouched — these two expose what it
  // excludes so the sheet and the export can say so.
  const rawGrand = entries.reduce((acc, entry) => acc + BigInt(entry.amount || '0'), 0n);
  const excludedNegative = entries.reduce((acc, entry) => {
    const amount = BigInt(entry.amount || '0');
    return amount < 0n ? acc + amount : acc;
  }, 0n);
  return {
    groups,
    totals: {
      withInvoice: withInvoice.toString(),
      withoutInvoice: withoutInvoice.toString(),
      grand: (withInvoice + withoutInvoice).toString(),
      rawGrand: rawGrand.toString(),
      excludedNegative: excludedNegative.toString(),
    },
  };
}
