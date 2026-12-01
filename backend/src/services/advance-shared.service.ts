import { getAdvanceFundedAmounts } from './advance-funding.service';
import { getAdvanceConsumedAmounts } from './advance-consumption.service';
import { loadLotContainerIdentities, withLotIdentity } from './settlement-lot-identity.service';
/**
 * Advance domain shared helpers — version guard, expense snapshots, name
 * enrichment, and the O2C auto-offset. Used by BOTH the request and settlement
 * leaves; a leaf so siblings can import these without cycling through the
 * advance.service facade that re-exports them.
 */
import { db } from '../db';
import { acquireAdvisoryLock, acquireAdvisoryLocks, lockKeys } from './advisory-lock.service';
import * as s from '../db/schema';
import { operationalName } from '../db/master-data-name';
import { eq, and, desc, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import { TxnType, round2dp, OPS_EXPENSE_TYPE_DEFAULTS } from '@tingting/shared';
import { LedgerService } from './ledger.service';
import { pickExpenseDisplayName } from './expense-type-display';
import { AdvanceError } from './settlement-validation';
import type { Tx } from './trip-shared';

export type DbLike = typeof db | Tx;

export function assertExpectedVersion(actual: number, expected: number, label: string): void {
  if (actual !== expected) {
    throw new AdvanceError(
      409,
      `${label} đã thay đổi (phiên bản hiện tại ${actual}); vui lòng tải lại trước khi tiếp tục`,
    );
  }
}

export type ExpenseSnapshotSource = Pick<typeof s.tripExpenses.$inferSelect,
  'expenseType' | 'buyAmount' | 'sellAmount' | 'containerNumber' |
  'invoiceNumber' | 'invoiceDate' | 'declarationNumber' | 'note'>;

// ─── SIL-1420 (QA F31 #12673) — the chi-bù phiếu's expense story ────────────
//
// A VƯỢT ỨNG phiếu hoàn ứng (balance-only: no linked tạm ứng, no linked trip
// expenses, refundAmount < 0) settles the staff's over-spend — the company
// pays the employee back. The report ('Báo cáo hoàn ứng') reads that same
// overspend from the staff's confirmed employee-paid ops expense entries, so
// the phiếu must tell the SAME story: it carries those entries as frozen
// provenance links (advance_settlement_ops_expenses) and its 'Tổng chi phí'
// is the overspend it settles — |refundAmount| — never 0₫.
//
// Two layers, one law:
//   • WRITE (new phiếu): createAdvanceSettlement freezes the constituting
//     entries + their allocated slices at creation.
//   • READ (every phiếu, old and new): the projections below derive the total
//     and project the links, so EXISTING rows (RECORDED and REVERSED) render
//     the right direction and total with no data migration. The stored
//     totalExpenseAmount column and the ledger stay untouched — the reversal
//     netting (creation credit |refund| ↔ Hoàn tác counter-entry) QA verified
//     keeps restoring the balance exactly as before.

/** Pure law pin: this phiếu is a balance-only VƯỢT ỨNG settlement. */
export function isBalanceOnlyOverspendSettlement(
  row: { refundAmount: string | number },
  linkedRequests: ReadonlyArray<unknown> | undefined,
  linkedExpenses: ReadonlyArray<unknown> | undefined,
): boolean {
  return Number(row.refundAmount) < 0
    && (linkedRequests?.length ?? 0) === 0
    && (linkedExpenses?.length ?? 0) === 0;
}

/** The expense sum that shape of phiếu records: the overspend it settles. */
export function balanceOnlyOverspendExpenseTotal(refundAmount: string | number): number {
  return round2dp(Math.abs(Number(refundAmount)));
}

/** The `linkedExpenses` wire row projected from a frozen ops-expense link.
 *  Same structural shape the ops-settlement rows already ride into the
 *  unified list (SIL-811 projection) so list grouping, slip and print render
 *  them unchanged; `buyAmount` is the phiếu's allocated SLICE of the entry,
 *  so the rows sum exactly to the derived expense total and the phiếu
 *  balances to 0. */
export interface SettlementOpsExpenseWire {
  id: number;
  tripId: number;
  shipmentId: number;
  expenseType: string;
  expenseTypeName: string | null;
  buyAmount: string;
  sellAmount: string;
  containerNumber: string | null;
  customerName: string | null;
  billRef: string | null;
  tradeDirection: string | null;
  tripCode: string | null;
  departureDate: string | null;
  createdAt: string;
  updatedAt: string;
  invoiceNumber: string | null;
  note: string | null;
  settlementMethod: string;
  approvalStatus: string;
  declarationNumber: string | null;
  lotContainerNumbers: string[];
  lotDeclarationNumbers: string[];
  cargoMode: 'FCL' | 'LCL' | null;
  routeName: string | null;
  tripContainerCount: number | null;
  /** The slice of the entry THIS phiếu records (provenance, FE chips). */
  allocatedAmount: string;
  isReceipt: boolean;
}

/** Frozen ops-expense links of the given settlements, projected to the wire.
 *  Pure read from the link snapshot — corrected/voided entries later cannot
 *  rewrite what a recorded phiếu settled. */
export async function getSettlementOpsExpenseLinks(
  settlementIds: number[],
  executor: DbLike = db,
): Promise<Map<number, SettlementOpsExpenseWire[]>> {
  const ids = [...new Set(settlementIds)];
  const map = new Map<number, SettlementOpsExpenseWire[]>();
  if (ids.length === 0) return map;
  const rows = await executor.select()
    .from(s.advanceSettlementOpsExpenses)
    .where(inArray(s.advanceSettlementOpsExpenses.settlementId, ids))
    .orderBy(s.advanceSettlementOpsExpenses.id);
  for (const row of rows) {
    const snap = (row.snapshot ?? {}) as Record<string, unknown>;
    const shipmentId = Number(snap.shipmentId ?? 0) || 0;
    const paidAt = typeof snap.paidAt === 'string' ? snap.paidAt : row.createdAt.toISOString();
    const containers = Array.isArray(snap.containerNumbers)
      ? (snap.containerNumbers as unknown[]).filter((n): n is string => typeof n === 'string' && n.trim() !== '')
      : [];
    const wire: SettlementOpsExpenseWire = {
      id: row.opsExpenseEntryId,
      tripId: shipmentId,
      shipmentId,
      expenseType: typeof snap.expenseTypeCode === 'string' ? snap.expenseTypeCode : '',
      expenseTypeName: typeof snap.expenseTypeName === 'string' ? snap.expenseTypeName : null,
      buyAmount: String(row.allocatedAmount),
      sellAmount: '0',
      containerNumber: containers[0] ?? null,
      customerName: typeof snap.customerName === 'string' ? snap.customerName : null,
      billRef: typeof snap.billRef === 'string' ? snap.billRef : null,
      tradeDirection: typeof snap.tradeDirection === 'string' ? snap.tradeDirection : null,
      tripCode: typeof snap.billRef === 'string' ? snap.billRef : null,
      departureDate: paidAt.slice(0, 10),
      createdAt: paidAt,
      updatedAt: paidAt,
      invoiceNumber: typeof snap.invoiceNumber === 'string' ? snap.invoiceNumber : null,
      note: typeof snap.note === 'string' ? snap.note : null,
      settlementMethod: 'DIRECT',
      approvalStatus: 'RECORDED',
      declarationNumber: null,
      lotContainerNumbers: containers,
      lotDeclarationNumbers: [],
      cargoMode: snap.cargoMode === 'LCL' ? 'LCL' : snap.cargoMode === 'FCL' ? 'FCL' : null,
      routeName: null,
      tripContainerCount: null,
      allocatedAmount: String(row.allocatedAmount),
      isReceipt: snap.isReceipt === true,
    };
    const arr = map.get(row.settlementId);
    if (arr) arr.push(wire);
    else map.set(row.settlementId, [wire]);
  }
  return map;
}

export function expenseSnapshot(expense: ExpenseSnapshotSource): Record<string, unknown> {
  return {
    expenseType: expense.expenseType,
    buyAmount: expense.buyAmount,
    sellAmount: expense.sellAmount,
    containerNumber: expense.containerNumber,
    invoiceNumber: expense.invoiceNumber,
    invoiceDate: expense.invoiceDate,
    declarationNumber: expense.declarationNumber,
    note: expense.note,
  };
}

export async function generateSettlementCode(tx: Tx, now: Date = new Date()): Promise<string> {
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const prefix = `PT-${yy}${mm}`;

  await acquireAdvisoryLock(tx, lockKeys.advanceSettlementCodePrefix(prefix));

  const [row] = await tx.select({ maxCode: sql<string | null>`max(${s.advanceSettlements.code})` })
    .from(s.advanceSettlements)
    .where(sql`${s.advanceSettlements.code} like ${prefix + '%'}`);

  let seq = 1;
  if (row?.maxCode) {
    const lastSeq = parseInt(row.maxCode.split('-').pop() || '0', 10);
    seq = lastSeq + 1;
  }

  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

// Re-export AdvanceError for backward compatibility with route imports
export { AdvanceError } from './settlement-validation';

export type EnrichableRow = {
  requesterId?: number | null;
  approvedBy?: number | null;
  forwarderId?: number | null;
  checkedBy?: number | null;
  /** Durable name captured at creation; used when the live user row is gone. */
  requesterNameSnapshot?: string | null;
};

export type EnrichedWithNames<T> = T & {
  requesterName: string | null;
  approverName: string | null;
  forwarderName: string | null;
  checkerName: string | null;
};

export async function enrichWithNames<T extends EnrichableRow>(
  rows: T[],
  executor: DbLike = db,
): Promise<EnrichedWithNames<T>[]> {
  if (rows.length === 0) return rows as EnrichedWithNames<T>[];
  const userIds = new Set<number>();
  rows.forEach(r => {
    if (r.requesterId) userIds.add(r.requesterId);
    if (r.approvedBy) userIds.add(r.approvedBy);
    if (r.forwarderId) userIds.add(r.forwarderId);
    if (r.checkedBy) userIds.add(r.checkedBy);
  });
  if (userIds.size === 0) return rows as EnrichedWithNames<T>[];
  const users = await executor.select({ id: s.users.id, fullName: s.users.fullName })
    .from(s.users).where(inArray(s.users.id, [...userIds]));
  const nameMap = new Map<number | null | undefined, string | null>(users.map(u => [u.id, u.fullName]));
  return rows.map(r => ({
    ...r,
    // Live name wins while the account exists (renames stay visible); the
    // creation-time snapshot keeps completed approvals legible after removal.
    requesterName: nameMap.get(r.requesterId) ?? r.requesterNameSnapshot ?? null,
    approverName: nameMap.get(r.approvedBy) ?? null,
    forwarderName: nameMap.get(r.forwarderId) ?? null,
    checkerName: nameMap.get(r.checkedBy) ?? null,
  }));
}

export async function enrichSettlementWithRequests<T extends typeof s.advanceSettlements.$inferSelect & Record<string, unknown>>(
  settlement: T,
  executor: DbLike = db,
) {
  const links = await executor.select()
    .from(s.advanceSettlementRequests)
    .where(eq(s.advanceSettlementRequests.settlementId, settlement.id));
  const requestIds = links.map(l => l.advanceRequestId);
  let linkedRequests: Array<typeof s.advanceRequests.$inferSelect & { allocatedAmount: string }> = [];
  if (requestIds.length > 0) {
    const requests = await executor.select()
      .from(s.advanceRequests)
      .where(inArray(s.advanceRequests.id, requestIds));
    const linkByRequest = new Map(links.map(link => [link.advanceRequestId, link]));
    linkedRequests = requests.map(request => ({
      ...request,
      allocatedAmount: linkByRequest.get(request.id)?.allocatedAmount ?? request.amount,
    }));
  }

  // Also fetch linked trip expenses with breakdown by type + print form fields
  const expenseLinks = await executor.select()
    .from(s.settlementExpenses)
    .where(eq(s.settlementExpenses.settlementId, settlement.id));
  const expenseIds = expenseLinks.map(l => l.tripExpenseId);
  let linkedExpenses: {
    id: number;
    tripId: number;
    expenseType: string;
    /** SIL-1484 — tên phí Ops tự đặt khi nhập (không bao giờ là mã máy). */
    feeName?: string | null;
    /** SIL-1484 — nhãn phí đã localize (feeName → catalog) cho cột "Nội dung". */
    expenseTypeName?: string | null;
    buyAmount: string;
    sellAmount: string;
    containerNumber: string | null;
    invoiceNumber: string | null;
    note: string | null;
    createdAt: Date;
    tripCode: string | null;
    departureDate: string | null;
    customerName: string | null;
    /** SIL-811 — lot identity behind the slip's group titles. */
    billRef: string | null;
    tradeDirection: string | null;
    declarationNumber: string | null;
    lotContainerNumbers: string[];
    lotDeclarationNumbers: string[];
  }[] = [];
  if (expenseIds.length > 0) {
    const rows = await executor.select({
      id: s.tripExpenses.id,
      tripId: s.tripExpenses.tripId,
      expenseType: s.tripExpenses.expenseType,
      feeName: s.tripExpenses.feeName,
      buyAmount: s.tripExpenses.buyAmount,
      sellAmount: s.tripExpenses.sellAmount,
      containerNumber: sql<string | null>`COALESCE(${s.tripContainers.containerNumber}, ${s.tripExpenses.containerNumber})`.as('resolved_container_number'),
      invoiceNumber: s.tripExpenses.invoiceNumber,
      note: s.tripExpenses.note,
      createdAt: s.tripExpenses.createdAt,
      tripCode: s.trips.tripCode,
      departureDate: s.trips.departureDate,
      customerName: operationalName(s.customers.shortName, s.customers.name),
      shipmentId: s.trips.shipmentId,
      billRef: sql<string | null>`case when ${s.shipments.tradeDirection} = 'IMPORT'
        then ${s.shipments.blNumber} else ${s.shipments.bookingRef} end`,
      tradeDirection: s.shipments.tradeDirection,
    }).from(s.tripExpenses)
      .leftJoin(s.trips, eq(s.tripExpenses.tripId, s.trips.id))
      .leftJoin(s.customers, eq(s.trips.customerId, s.customers.id))
      .leftJoin(s.tripContainers, eq(s.tripExpenses.tripContainerId, s.tripContainers.id))
      .leftJoin(s.shipments, eq(s.shipments.id, s.trips.shipmentId))
      .where(inArray(s.tripExpenses.id, expenseIds));
    const linkByExpense = new Map(expenseLinks.map(link => [link.tripExpenseId, link]));
    // SIL-811 — lot identity (roll-call + per-cont tờ khai) attached AFTER the
    // settlement snapshot so the display matches the snapshot's container scope.
    const identities = await loadLotContainerIdentities(executor, rows.map(row => row.shipmentId));
    linkedExpenses = rows.map((row) => {
      const link = linkByExpense.get(row.id);
      const snapshot = (link?.adjustedSnapshot ?? {}) as Record<string, unknown>;
      // SIL-1484 — snapshot có thể đè expenseType/feeName; tính nhãn trên giá
      // trị cuối cùng sẽ hiển thị.
      const expenseType = typeof snapshot.expenseType === 'string' && snapshot.expenseType ? snapshot.expenseType : row.expenseType;
      const feeName = typeof snapshot.feeName === 'string' ? snapshot.feeName : (row.feeName ?? null);
      return withLotIdentity(Object.assign({}, row, snapshot, {
        buyAmount: String(snapshot.buyAmount ?? link?.adjustedBuyAmount ?? row.buyAmount),
        sellAmount: String(snapshot.sellAmount ?? row.sellAmount),
        feeName,
        // SIL-1484 — nhãn phí đã localize cho cột "Nội dung" (detail + in +
        // Excel): ưu tiên feeName Ops tự đặt → nhãn catalog; mã chỉ là phương
        // án cuối và không bao giờ lọt ra khi catalog có tên.
        expenseTypeName: pickExpenseDisplayName(feeName, expenseType, OPS_EXPENSE_TYPE_DEFAULTS[expenseType]?.name),
        submittedBuyAmount: link?.originalBuyAmount ?? null,
        submittedSellAmount: link?.submittedSellAmount ?? null,
        adjustmentReason: link?.adjustmentReason ?? null,
        adjustedAt: link?.adjustedAt ?? null,
      }), row.shipmentId == null ? undefined : identities.get(row.shipmentId));
    });
  }

  return finalizeSettlementEnrichment(settlement, linkedRequests, linkedExpenses, executor);
}

/** SIL-1420 — the LAST step of every settlement read that renders linked
 *  content: a chi-bù phiếu cân đối số dư (no tạm ứng, no trip expenses,
 *  refund < 0) swaps in its frozen ops-expense links and derives its expense
 *  total (|refund|), so the phiếu and Báo cáo hoàn ứng tell one story. Rows
 *  created before the link table keep the derived total and the direction
 *  pill; their links were never stored and are not retro-derivable, so those
 *  render the direction chip instead of expense chips. */
async function finalizeSettlementEnrichment<T extends typeof s.advanceSettlements.$inferSelect & Record<string, unknown>, L extends Record<string, unknown>>(
  settlement: T,
  linkedRequests: Array<typeof s.advanceRequests.$inferSelect & { allocatedAmount: string }>,
  linkedExpenses: L[],
  executor: DbLike,
): Promise<T & { linkedRequests: Array<typeof s.advanceRequests.$inferSelect & { allocatedAmount: string }>; linkedExpenses: L[] }> {
  if (isBalanceOnlyOverspendSettlement(settlement, linkedRequests, linkedExpenses)) {
    const opsLinks = await getSettlementOpsExpenseLinks([settlement.id], executor);
    // One boundary cast, named: the ops wire row is a structural SUPERSET
    // built for the same linkedExpenses slot the trip-projection rows ride
    // (list grouping / slip / export read the shared fields), so the caller's
    // element type survives unchanged.
    const wireRows = opsLinks.get(settlement.id) ?? [];
    const projected = wireRows as unknown as L[];
    settlement = { ...settlement, totalExpenseAmount: String(balanceOnlyOverspendExpenseTotal(settlement.refundAmount)) };
    return { ...settlement, linkedRequests, linkedExpenses: projected };
  }
  return { ...settlement, linkedRequests, linkedExpenses };
}

/** Clamp shared by both advance list paginators. */
export function clampPageLimit(page: number | undefined, limit: number | undefined, defaultLimit: number): { page: number; limit: number } {
  return {
    page: Math.max(1, Math.floor(page || 1)),
    limit: Math.min(500, Math.max(1, Math.floor(limit || defaultLimit))),
  };
}

// ─── FB-033 (card 211026014819): an auto-offset settlement never locks its own expense ───
//
// `autoOffsetRecordedExpense` fires INSIDE the forwarder's own create/edit
// transaction (`createTripExpense`/`updateTripExpense` →
// propagateRecordedExpense), so an Ops with a funded tạm ứng gets a live
// `advance_settlements` row in the same breath that records the expense. Every
// active-link guard then read that row as "Chi phí đã gửi kế toán" and the
// just-created expense was locked from edit/delete seconds after saving — the
// reported defect. The auto settlement is a bookkeeping shadow of the expense
// (the schema marks it `auto_offset_expense_id`; manual phiếu hoàn ứng leave it
// NULL), so the author's own mutations release it instead of being refused.
// Manual settlements keep the existing immutability untouched.

export interface AutoOffsetSettlementRow {
  status: string;
  totalExpenseAmount: string;
  refundAmount: string;
  autoOffsetExpenseId: number | null;
}

/** Pure eligibility: only the creation-hook settlement (autoOffsetExpenseId
 *  set) while it is still live. Manual settlements are never releasable here. */
export function isReleasableAutoOffsetSettlement(row: AutoOffsetSettlementRow): boolean {
  return row.autoOffsetExpenseId != null && row.status === 'RECORDED';
}

/** Same total the governed reversal (applyApprovedSettlementReversal) credits
 *  back: totalExpenseAmount + refundAmount, so the FORWARDER balance converges
 *  identically whichever path releases the settlement. */
export function autoOffsetReversalAmount(row: Pick<AutoOffsetSettlementRow, 'totalExpenseAmount' | 'refundAmount'>): number {
  return round2dp(Number(row.totalExpenseAmount) + Number(row.refundAmount));
}

/**
 * Release every live auto-offset settlement of one trip expense: reverse the
 * OPS_SETTLEMENT debit with the same ADJUSTMENT shape the governed reversal
 * posts, then flip the settlement to REVERSED — which drops it out of advance
 * consumption (getAdvanceConsumedAmounts), every active-link guard and the
 * FE's activeSettlementId gate, while keeping the history rows. The caller's
 * mutation then re-runs propagateRecordedExpense, which re-offsets against the
 * residual with the new amount (or leaves it for explicit reconciliation when
 * the residual cannot cover it — never overdraws). Returns the released
 * settlement ids so hard-delete paths can clean the shadow link rows.
 */
export async function releaseAutoOffsetSettlements(tx: DbLike, expenseId: number, reason: string): Promise<number[]> {
  const trimmed = reason.trim();
  if (!trimmed) throw new AdvanceError(400, 'Lý do gở bút toán tự đối trừ là bắt buộc.');
  const settlements = await tx.select({
    id: s.advanceSettlements.id,
    code: s.advanceSettlements.code,
    forwarderId: s.advanceSettlements.forwarderId,
    status: s.advanceSettlements.status,
    totalExpenseAmount: s.advanceSettlements.totalExpenseAmount,
    refundAmount: s.advanceSettlements.refundAmount,
    autoOffsetExpenseId: s.advanceSettlements.autoOffsetExpenseId,
  })
    .from(s.advanceSettlements)
    .where(and(eq(s.advanceSettlements.autoOffsetExpenseId, expenseId), eq(s.advanceSettlements.status, 'RECORDED')))
    .for('update');
  const releasable = settlements.filter(isReleasableAutoOffsetSettlement);
  for (const settlement of releasable) {
    await LedgerService.postEntry(tx, {
      txnType: TxnType.ADJUSTMENT,
      txnId: settlement.id,
      entityType: 'FORWARDER',
      entityId: settlement.forwarderId,
      debit: 0,
      credit: autoOffsetReversalAmount(settlement),
      note: `Gở tự đối trừ tạm ứng ${settlement.code}: ${trimmed}`,
    });
    await tx.update(s.advanceSettlements).set({
      status: 'REVERSED' as const,
      // The auto_offset_expense_id marker doubles as the partial UNIQUE index
      // slot for the live settlement — a released (REVERSED) row must free it,
      // or the mutation's re-offset insert dies on
      // 'auto_offset_expense_id đã tồn tại'. The reversed row keeps its code,
      // amounts and ledger history; only the live-slot marker clears.
      autoOffsetExpenseId: null,
      updatedAt: new Date(),
      version: sql`${s.advanceSettlements.version} + 1`,
    }).where(and(eq(s.advanceSettlements.id, settlement.id), eq(s.advanceSettlements.status, 'RECORDED')));
  }
  return releasable.map((settlement) => settlement.id);
}

/**
 * Guard helper for the author mutation paths: release the expense's own
 * auto-offset settlements, then report whether a MANUAL (governed) settlement
 * still actively links the expense — only that one keeps the
 * 'Chi phí đã gửi kế toán' immutability.
 */
export async function releaseAutoOffsetAndFindActiveManualLink(
  tx: DbLike,
  expenseId: number,
  reason: string,
): Promise<{ manualLink: { settlementId: number } | null; releasedSettlementIds: number[] }> {
  const releasedSettlementIds = await releaseAutoOffsetSettlements(tx, expenseId, reason);
  const [link] = await tx.select({ settlementId: s.settlementExpenses.settlementId })
    .from(s.settlementExpenses)
    .innerJoin(s.advanceSettlements, eq(s.advanceSettlements.id, s.settlementExpenses.settlementId))
    .where(and(
      eq(s.settlementExpenses.tripExpenseId, expenseId),
      notInArray(s.advanceSettlements.status, ['VOIDED', 'REVERSED']),
    ))
    .limit(1);
  return { manualLink: link ?? null, releasedSettlementIds };
}

/** The fixed audit reason for author-side releases — the ledger note must say
 *  WHY the auto offset went away without a governed reversal behind it. */
export const AUTO_OFFSET_RELEASE_REASON_UPDATE = 'Tác giả sửa khoản chi hộ — gở bút toán tự đối trừ lập kèm lúc tạo';
export const AUTO_OFFSET_RELEASE_REASON_DELETE = 'Tác giả xóa khoản chi hộ — gở bút toán tự đối trừ lập kèm lúc tạo';


/**
 * Compatibility for recorded trip expenses explicitly paid from OPS_ADVANCE.
 * Reconcile only funded, unconsumed advances against the existing expense;
 * this offset does not create a cash movement. Accounting-source expenses use
 * the explicit reconciliation command instead and are excluded here.
 *
 * Guarded so it never double-posts:
 *  - skips when the expense is already linked to a non-dead settlement (the
 *    manual batch flow records expenses via the same hook);
 *  - skips unless settlementMethod = OPS_ADVANCE with a forwarderId
 *    (COMPANY_DIRECT expenses were never fronted by Ops; drivers have no
 *    advances today — PRD's "Lái xe" is forwarder-scoped here);
 *  - skips when the forwarder has no outstanding advance (nothing to offset).
 *
 * Idempotent: re-running on an already-offset expense finds the existing link
 * and returns early.
 */
export async function autoOffsetRecordedExpense(tx: Tx, expenseId: number): Promise<void> {
  const [initialExpense] = await tx.select()
    .from(s.tripExpenses).where(eq(s.tripExpenses.id, expenseId)).limit(1);

  if (!initialExpense) return;
  if (!['RECORDED', 'APPROVED'].includes(initialExpense.approvalStatus)) return;
  if (initialExpense.settlementMethod !== 'OPS_ADVANCE') return;
  const initialForwarderId = initialExpense.forwarderId ?? initialExpense.createdBy;
  if (!initialForwarderId) return;

  // Different expenses for the same Ops balance must allocate serially so they
  // cannot both consume the same residual advance snapshot.
  await acquireAdvisoryLock(tx, lockKeys.forwarderAccount(initialForwarderId));

  // Share the established manual-settlement lock order: advance requests first,
  // then expense. This closes races between automatic and governed settlement
  // creation without introducing a request/expense lock inversion.
  const candidateRequestIds = await tx.select({ id: s.advanceRequests.id })
    .from(s.advanceRequests)
    .where(and(
      eq(s.advanceRequests.requesterId, initialForwarderId),
      eq(s.advanceRequests.status, 'RECORDED'),
    ));
  await acquireAdvisoryLocks(tx, [
    ...candidateRequestIds.map((row) => lockKeys.advance(row.id)),
    lockKeys.expense(expenseId),
  ]);

  // Re-read every eligibility field and link only after all shared locks are
  // held. A stale pre-lock snapshot must never authorize a financial posting.
  const [expense] = await tx.select()
    .from(s.tripExpenses).where(eq(s.tripExpenses.id, expenseId)).limit(1);
  if (!expense) return;
  if (!['RECORDED', 'APPROVED'].includes(expense.approvalStatus)) return;
  if (expense.settlementMethod !== 'OPS_ADVANCE') return;
  const forwarderId = expense.forwarderId ?? expense.createdBy;
  if (!forwarderId || forwarderId !== initialForwarderId) return;
  const amount = round2dp(Number(expense.buyAmount));
  if (amount <= 0) return;

  // Double-post guard: skip if this expense is already linked to a non-dead
  // settlement (covers both the manual batch flow and a prior auto-offset run).
  const [existingLink] = await tx.select({ id: s.settlementExpenses.id })
    .from(s.settlementExpenses)
    .innerJoin(s.advanceSettlements, eq(s.advanceSettlements.id, s.settlementExpenses.settlementId))
    .where(and(
      eq(s.settlementExpenses.tripExpenseId, expenseId),
      notInArray(s.advanceSettlements.status, ['VOIDED', 'REVERSED']),
    ))
    .limit(1);
  if (existingLink) return;
  // Sources managed by expense accounting allocate advances explicitly in the
  // reconciliation command. Confirmation alone must never consume the balance.
  const [accountingSource] = await tx.select({ id: s.expenseAccountingSources.id })
    .from(s.expenseAccountingSources).where(eq(s.expenseAccountingSources.linkedTripExpenseId, expenseId)).limit(1);
  if (accountingSource) return;

  // Lock recorded requests before calculating their cash-backed residuals.
  const candidates = await tx.select({
    id: s.advanceRequests.id,
    amount: s.advanceRequests.amount,
    approvedAt: s.advanceRequests.approvedAt,
  }).from(s.advanceRequests)
    .where(and(
      eq(s.advanceRequests.requesterId, forwarderId),
      eq(s.advanceRequests.status, 'RECORDED'),
    ))
    .orderBy(desc(s.advanceRequests.approvedAt), s.advanceRequests.id)
    .for('update');

  const allocatedByRequest = await getAdvanceConsumedAmounts(tx, candidates.map(candidate => candidate.id));
  const fundedByRequest = await getAdvanceFundedAmounts(tx, candidates.map(candidate => candidate.id));

  // approvedAt is the retained legacy timestamp for direct recording.
  // Consume the oldest funded requests first.
  const available = candidates
    .map((candidate) => ({
      ...candidate,
      remainingAmount: round2dp(
        Math.min(Number(candidate.amount), fundedByRequest.get(candidate.id) ?? 0) - (allocatedByRequest.get(candidate.id) ?? 0),
      ),
    }))
    .filter((candidate) => candidate.remainingAmount > 0)
    .sort((a, b) => {
      const ta = a.approvedAt ? new Date(a.approvedAt).getTime() : 0;
      const tb = b.approvedAt ? new Date(b.approvedAt).getTime() : 0;
      return ta - tb;
    });

  if (available.length === 0) return; // nothing to offset against — no-op

  const allocations: Array<{ advanceRequestId: number; allocatedAmount: number }> = [];
  let remainingExpenseAmount = amount;
  for (const req of available) {
    if (remainingExpenseAmount <= 0) break;
    const allocatedAmount = Math.min(req.remainingAmount, remainingExpenseAmount);
    allocations.push({ advanceRequestId: req.id, allocatedAmount });
    remainingExpenseAmount = round2dp(remainingExpenseAmount - allocatedAmount);
  }

  // If funded advances cannot cover the expense, leave it for explicit
  // reconciliation instead of overdrawing the available principal.
  if (remainingExpenseAmount > 0) return;

  // Record the allocation with its expense link and ledger effect atomically.
  const code = await generateSettlementCode(tx);
  const [trip] = await tx.select({ tripCode: s.trips.tripCode })
    .from(s.trips).where(eq(s.trips.id, expense.tripId)).limit(1);
  const [settlement] = await tx.insert(s.advanceSettlements).values({
    code,
    forwarderId,
    totalExpenseAmount: String(amount),
    refundAmount: '0',
    status: 'RECORDED',
    autoOffsetExpenseId: expense.id,
    note: `Tự đối trừ tạm ứng chi hộ chuyến ${trip?.tripCode ?? expense.tripId} (O2C Bước 4)`,
    approvedAt: new Date(),
    updatedAt: new Date(),
  }).returning();

  await tx.insert(s.advanceSettlementRequests).values(
    allocations.map((allocation) => ({
      settlementId: settlement.id,
      advanceRequestId: allocation.advanceRequestId,
      allocatedAmount: String(allocation.allocatedAmount),
    })),
  );

  // Reuse the canonical expense snapshot for the link row.
  await tx.insert(s.settlementExpenses).values({
    settlementId: settlement.id,
    tripExpenseId: expense.id,
    originalBuyAmount: expense.buyAmount,
    adjustedBuyAmount: expense.buyAmount,
    submittedSellAmount: expense.sellAmount,
    originalSnapshot: expenseSnapshot(expense),
    adjustedSnapshot: expenseSnapshot(expense),
  });

  // Post the offset ledger entry — mirrors the manual settlement posting shape
  // (advance.service.ts:1166-1174) so the forwarder balance behaves identically.
  await LedgerService.postEntry(tx, {
    txnType: TxnType.OPS_SETTLEMENT,
    txnId: settlement.id,
    entityType: 'FORWARDER',
    entityId: forwarderId,
    debit: amount,
    credit: 0,
    note: `Đối trừ tạm ứng khi ghi nhận chi hộ chuyến ${trip?.tripCode ?? expense.tripId}`,
  });
}

// ─── The ONE source of truth for "tồn tạm ứng Ops" (SIL-911, audit 24/11 §1.6) ───
//
// `getOutstandingAdvanceBalances` is the DISPLAYED held money everywhere:
// /advance-balances (Tồn tạm ứng), Sổ quỹ / treasury (Tạm ứng OPS còn tồn),
// báo cáo hoàn ứng `remaining`, and the OPS wallet. Its law is the KB closing
// formula (§2.4.6/§5.4.5/§6.4 — audit 24/11 §2.3 MATCH), per staff:
//
//   held = ĐÃ ỨNG (RECORDED advance phiếu) − ĐNTT (chi đã xác nhận)
//          − tiền ĐÃ NỘP LẠI (phiếu THU hoàn ứng — card 20260928_168)
//          − ĐÃ TẤT TOÁN QUA PHIẾU (RECORDED advanceSettlements.refundAmount,
//          đúng dấu — phiếu hoàn lại dương trừ, phiếu chi bù âm cộng lại),
//
// floored at 0 per staff (a deficit is not held money; the signed bookkeeping
// authority below reports it). All sums are SQL integer aggregates — VN money
// never leaves ℤ. The old min(funded) − allocations netting could report 0₫
// while a staff demonstrably held +23.800.000₫ (audit 24/11 §1.6): đợt /
// phiếu allocations are bookkeeping moves, not confirmed spending, so they
// must not zero out the money the staff physically holds — but a RECORDED
// settlement phiếu IS the settlement itself, not a bookkeeping move, so the
// money it settled is no longer held (SIL-1056 QA bounce 26/11: VĐ Cường
// settled 23.210.000₫ still read held 23.210.000₫ on /advance-balances and
// Ví Ops while the Báo cáo hoàn ứng read 0₫ — one number, one law, floored
// to the same settlement authority {@link getSettlementEligibleStaffBalances}
// uses).
export interface OutstandingAdvanceBalances {
  totalOutstanding: number;
  items: Array<{ forwarderId: number; name: string | null; outstanding: number }>;
}

/** The whole-book sums one staff's signed settlement balance is built from
 *  (SIL-1146): Tổng đã ứng (RECORDED phiếu) − Tổng ĐNTT (confirmed OPS ≥ 0)
 *  − Đã nộp lại (phiếu thu hoàn ứng IN) − Đã tất toán qua phiếu (RECORDED
 *  advanceSettlements.refundAmount, đúng dấu) + Đã chi tiền mặt (phiếu chi
 *  FORWARDER OUT đã áp vào chi phí — khoản trả bằng tiền mặt làm GIẢM nghĩa
 *  vụ phải hoàn ứng của đúng nhân viên, không để nhân viên bị tính nợ 2 lần). */
export interface CanonicalSignedComponents {
  recorded: number;
  dntt: number;
  returned: number;
  settled: number;
  paidOut: number;
}

/** The pure identity behind 'Còn phải hoàn ứng' — one formula, unit-pinned,
 *  so the row's own visible math can always be recomputed from the numbers
 *  the report carries. */
export function canonicalSignedBalance(components: CanonicalSignedComponents): number {
  return round2dp(components.recorded - components.dntt - components.returned - components.settled + components.paidOut);
}

/** SIL-1396 (FIN-06) — the roster law of 'Nhân viên được quyết toán': a staff
 *  keeps their seat on (a) a RECORDED advance, (b) confirmed OPS ĐNTT /
 *  returns / settlement activity, OR (c) a non-zero signed balance — a
 *  0-balance staff WITH activity (PT-2611-0027 settled Trần Thiên Dương and
 *  QA Ui qaops 1128 exactly to 0) must stay selectable so the selection
 *  equals the Báo cáo hoàn ứng roster (5 = 5). Only a phantom all-zero row
 *  (no activity at all) drops. */
export function isSettlementEligibleRow(
  row: Pick<SettlementEligibleStaffBalanceItem, 'outstanding' | 'components'>,
): boolean {
  return row.outstanding !== 0
    || row.components.recorded !== 0
    || row.components.dntt !== 0
    || row.components.returned !== 0
    || row.components.settled !== 0
    || row.components.paidOut !== 0;
}

/** One staff's signed settlement balance WITH the whole-book components it
 *  computes from (SIL-1146): the Báo cáo hoàn ứng row carries them so the
 *  displayed inputs sum to the displayed total on every surface. */
export interface SettlementEligibleStaffBalanceItem {
  forwarderId: number;
  name: string | null;
  outstanding: number;
  components: CanonicalSignedComponents;
}

export interface SettlementEligibleStaffBalances {
  totalOutstanding: number;
  items: SettlementEligibleStaffBalanceItem[];
}

/** SIL-1476 — "Đã chi tiền mặt" per staff: Σ expenseCashAllocations of
 *  FORWARDER OUT RECORDED vouchers (phiếu chi đã áp vào chi phí). The one
 *  owner of the sum — the canonical balance, the held-money law and the
 *  settlement-eligible roster all read it, so a cash payment can never move
 *  one surface without the others. REVERSED vouchers drop out via status. */
export async function getCashPaidExpenseTotalsByStaff(executor: DbLike = db, forwarderUserId?: number): Promise<Map<number, number>> {
  const rows = await executor.select({
    staffId: s.expenseCashVouchers.counterpartyId,
    paidOut: sql<number>`coalesce(sum(${s.expenseCashAllocations.amount}), 0)::int`,
  }).from(s.expenseCashAllocations)
    .innerJoin(s.expenseCashVouchers, eq(s.expenseCashVouchers.id, s.expenseCashAllocations.voucherId))
    .innerJoin(s.treasuryMovements, eq(s.treasuryMovements.id, s.expenseCashVouchers.treasuryMovementId))
    .where(and(
      eq(s.expenseCashVouchers.counterpartyType, 'FORWARDER'),
      eq(s.expenseCashVouchers.status, 'RECORDED'),
      eq(s.treasuryMovements.direction, 'OUT'),
      forwarderUserId ? eq(s.expenseCashVouchers.counterpartyId, forwarderUserId) : undefined,
    ))
    .groupBy(s.expenseCashVouchers.counterpartyId);
  const totals = new Map<number, number>();
  for (const row of rows) if (row.staffId != null) totals.set(row.staffId, Number(row.paidOut));
  return totals;
}

/** The SIGNED per-staff advance balance: per request
 *  min(granted, funded) − consumed, per staff minus returned — negative kept
 *  (a staff who spent/returned more than was granted IS in deficit; the
 *  hoàn ứng report must say so, card 141026230770). This is the BOOKKEEPING
 *  authority — deficit recovery and voucher writes read it inside their
 *  transactions. The displayed held money is the KB-law
 *  {@link getOutstandingAdvanceBalances}; the two answers differ by design
 *  (bookkeeping allocations vs confirmed spending). */
export async function getSignedOutstandingAdvanceBalances(forwarderUserId?: number, executor: DbLike = db): Promise<OutstandingAdvanceBalances> {
  // SIL-728: the executor param lets the recovery flow re-read the SAME
  // authority INSIDE its own transaction (under the per-staff lock), so the
  // deficit it collects against is the deficit that exists at write time —
  // never a stale committed snapshot racing a concurrent đợt refund.
  const rows = await executor.select({ request: s.advanceRequests, name: s.users.fullName }).from(s.advanceRequests)
    .innerJoin(s.users, eq(s.users.id, s.advanceRequests.requesterId))
    .where(and(eq(s.advanceRequests.status, 'RECORDED'), forwarderUserId ? eq(s.advanceRequests.requesterId, forwarderUserId) : undefined));
  const ids = rows.map(row => row.request.id);
  const [funded, consumed, returned] = await Promise.all([
    getAdvanceFundedAmounts(executor, ids),
    getAdvanceConsumedAmounts(executor, ids),
    executor.select({ staffId: s.expenseCashVouchers.counterpartyId, amount: s.treasuryMovements.amount })
      .from(s.expenseCashVouchers)
      .innerJoin(s.treasuryMovements, eq(s.treasuryMovements.id, s.expenseCashVouchers.treasuryMovementId))
      .where(and(
        eq(s.expenseCashVouchers.counterpartyType, 'FORWARDER'),
        forwarderUserId ? eq(s.expenseCashVouchers.counterpartyId, forwarderUserId) : undefined,
        eq(s.treasuryMovements.direction, 'IN'),
        eq(s.expenseCashVouchers.status, 'RECORDED'),
      )),
  ]);
  const returnedByStaff = new Map<number, number>();
  for (const row of returned) returnedByStaff.set(row.staffId, (returnedByStaff.get(row.staffId) ?? 0) + Number(row.amount));
  const grouped = new Map<number, { forwarderId: number; name: string | null; outstanding: number }>();
  for (const { request, name } of rows) {
    const amount = Math.min(Number(request.amount), funded.get(request.id) ?? 0) - (consumed.get(request.id) ?? 0);
    if (!amount) continue;
    const row = grouped.get(request.requesterId) ?? { forwarderId: request.requesterId, name, outstanding: 0 };
    row.outstanding = round2dp(row.outstanding + amount); grouped.set(request.requesterId, row);
  }
  const items = [...grouped.values()]
    .map(row => ({ ...row, outstanding: round2dp(row.outstanding - (returnedByStaff.get(row.forwarderId) ?? 0)) }))
    .filter(row => row.outstanding !== 0);
  return { items, totalOutstanding: round2dp(items.reduce((total, row) => total + row.outstanding, 0)) };
}

export async function getOutstandingAdvanceBalances(forwarderUserId?: number): Promise<OutstandingAdvanceBalances> {
  const [recordedRows, costRows, returnedRows, settledRows] = await Promise.all([
    db.select({
      staffId: s.advanceRequests.requesterId,
      name: s.users.fullName,
      recorded: sql<number>`coalesce(sum(${s.advanceRequests.amount}), 0)::int`,
    }).from(s.advanceRequests)
      .innerJoin(s.users, eq(s.users.id, s.advanceRequests.requesterId))
      .where(and(
        eq(s.advanceRequests.status, 'RECORDED'),
        forwarderUserId ? eq(s.advanceRequests.requesterId, forwarderUserId) : undefined,
      ))
      .groupBy(s.advanceRequests.requesterId, s.users.fullName),
    db.select({
      staffId: s.opsExpenseEntries.paidById,
      dntt: sql<number>`coalesce(sum(${s.opsExpenseEntries.amount}) filter (where ${s.opsExpenseEntries.amount} >= 0), 0)::int`,
    }).from(s.opsExpenseEntries)
      .innerJoin(s.expenseAccountingSources, and(
        eq(s.expenseAccountingSources.sourceKind, 'OPS'),
        eq(s.expenseAccountingSources.sourceId, s.opsExpenseEntries.id),
        isNotNull(s.expenseAccountingSources.confirmedAt),
      ))
      .where(and(
        eq(s.opsExpenseEntries.approvalStatus, 'RECORDED'),
        isNotNull(s.opsExpenseEntries.paidById),
        forwarderUserId ? eq(s.opsExpenseEntries.paidById, forwarderUserId) : undefined,
      ))
      .groupBy(s.opsExpenseEntries.paidById),
    db.select({
      staffId: s.expenseCashVouchers.counterpartyId,
      returned: sql<number>`coalesce(sum(${s.treasuryMovements.amount}), 0)::int`,
    }).from(s.expenseCashVouchers)
      .innerJoin(s.treasuryMovements, eq(s.treasuryMovements.id, s.expenseCashVouchers.treasuryMovementId))
      .where(and(
        eq(s.expenseCashVouchers.counterpartyType, 'FORWARDER'),
        eq(s.expenseCashVouchers.status, 'RECORDED'),
        eq(s.treasuryMovements.direction, 'IN'),
        forwarderUserId ? eq(s.expenseCashVouchers.counterpartyId, forwarderUserId) : undefined,
      ))
      .groupBy(s.expenseCashVouchers.counterpartyId),
    // SIL-1056 — the same settled-through-voucher sum the settlement authority
    // nets: signed refundAmount (đúng dấu — chi bù âm cộng lại tiền công ty
    // đã trả), RECORDED only (void/reversed phiếu never settled anything).
    db.select({
      staffId: s.advanceSettlements.forwarderId,
      settled: sql<number>`coalesce(sum(${s.advanceSettlements.refundAmount}), 0)::int`,
    }).from(s.advanceSettlements)
      .where(and(
        eq(s.advanceSettlements.status, 'RECORDED'),
        forwarderUserId ? eq(s.advanceSettlements.forwarderId, forwarderUserId) : undefined,
      ))
      .groupBy(s.advanceSettlements.forwarderId),
  ]);
  const paidOutByStaff = await getCashPaidExpenseTotalsByStaff(db, forwarderUserId);
  const costsByStaff: Record<number, number> = {};
  for (const row of costRows) if (row.staffId != null) costsByStaff[row.staffId] = Number(row.dntt);
  const returnedByStaff: Record<number, number> = {};
  for (const row of returnedRows) if (row.staffId != null) returnedByStaff[row.staffId] = Number(row.returned);
  const settledByStaff: Record<number, number> = {};
  for (const row of settledRows) if (row.staffId != null) settledByStaff[row.staffId] = Number(row.settled);
  const items = recordedRows
    .map((row) => ({
      forwarderId: row.staffId,
      name: row.name,
      outstanding: Math.max(0, Number(row.recorded) - (costsByStaff[row.staffId] ?? 0)
        - (returnedByStaff[row.staffId] ?? 0) - (settledByStaff[row.staffId] ?? 0)
        + (paidOutByStaff.get(row.staffId) ?? 0)),
    }))
    .filter((row) => row.outstanding > 0);
  return { items, totalOutstanding: items.reduce((total, row) => total + row.outstanding, 0) };
}
export async function getOutstandingAdvanceBalance(forwarderUserId?: number): Promise<number> {
  return (await getOutstandingAdvanceBalances(forwarderUserId)).totalOutstanding;
}

/**
 * Canonical signed per-staff balance for "Báo cáo hoàn ứng" and "Lập phiếu hoàn ứng":
 *   signedBalance = Tổng đã ứng (RECORDED) − Tổng ĐNTT (confirmed OPS >= 0) − Tổng đã nộp lại (IN vouchers) − Tổng đã tất toán qua phiếu (RECORDED settlement refunds, đúng dấu).
 * Population law (SIL-1396 — Folio §6.4 eligibility applied to ALL THREE
 * surfaces): EVERY staff with advance ACTIVITY stays listed even when the
 * four sums net to 0 — (a) a RECORDED advance request, (b) a confirmed OPS
 * expense, (c) a returned phiếu thu, or (d) a settlement phiếu. The chooser
 * ('Nhân viên được quyết toán') and both 'Tồn tạm ứng' KPIs read this list
 * while Báo cáo hoàn ứng unions the same footprints, so the three populations
 * cannot fork (5 == 5) and a freshly-settled staff keeps their row — the
 * chooser explains the empty eligibility instead of the staff vanishing
 * mid-session. Zero rows add zero, so `totalOutstanding` stays the signed
 * total the KPI reconciles on after posting.
 */
export async function getSettlementEligibleStaffBalances(forwarderUserId?: number): Promise<SettlementEligibleStaffBalances> {
  const [recordedRows, costRows, returnedRows, settledRefundRows] = await Promise.all([
    db.select({
      staffId: s.advanceRequests.requesterId,
      recorded: sql<number>`coalesce(sum(${s.advanceRequests.amount}), 0)::int`,
    }).from(s.advanceRequests)
      .where(and(
        eq(s.advanceRequests.status, 'RECORDED'),
        forwarderUserId ? eq(s.advanceRequests.requesterId, forwarderUserId) : undefined,
      ))
      .groupBy(s.advanceRequests.requesterId),
    db.select({
      staffId: s.opsExpenseEntries.paidById,
      dntt: sql<number>`coalesce(sum(${s.opsExpenseEntries.amount}) filter (where ${s.opsExpenseEntries.amount} >= 0), 0)::int`,
    }).from(s.opsExpenseEntries)
      .innerJoin(s.expenseAccountingSources, and(
        eq(s.expenseAccountingSources.sourceKind, 'OPS'),
        eq(s.expenseAccountingSources.sourceId, s.opsExpenseEntries.id),
        isNotNull(s.expenseAccountingSources.confirmedAt),
      ))
      .where(and(
        eq(s.opsExpenseEntries.approvalStatus, 'RECORDED'),
        isNotNull(s.opsExpenseEntries.paidById),
        forwarderUserId ? eq(s.opsExpenseEntries.paidById, forwarderUserId) : undefined,
      ))
      .groupBy(s.opsExpenseEntries.paidById),
    db.select({
      staffId: s.expenseCashVouchers.counterpartyId,
      returned: sql<number>`coalesce(sum(${s.treasuryMovements.amount}), 0)::int`,
    }).from(s.expenseCashVouchers)
      .innerJoin(s.treasuryMovements, eq(s.treasuryMovements.id, s.expenseCashVouchers.treasuryMovementId))
      .where(and(
        eq(s.expenseCashVouchers.counterpartyType, 'FORWARDER'),
        eq(s.expenseCashVouchers.status, 'RECORDED'),
        eq(s.treasuryMovements.direction, 'IN'),
        forwarderUserId ? eq(s.expenseCashVouchers.counterpartyId, forwarderUserId) : undefined,
      ))
      .groupBy(s.expenseCashVouchers.counterpartyId),
    db.select({
      staffId: s.advanceSettlements.forwarderId,
      settled: sql<number>`coalesce(sum(${s.advanceSettlements.refundAmount}), 0)::int`,
    }).from(s.advanceSettlements)
      .where(and(
        eq(s.advanceSettlements.status, 'RECORDED'),
        forwarderUserId ? eq(s.advanceSettlements.forwarderId, forwarderUserId) : undefined,
      ))
      .groupBy(s.advanceSettlements.forwarderId),
  ]);
  const paidOutByStaff = await getCashPaidExpenseTotalsByStaff(db, forwarderUserId);

  const recordedByStaff = new Map<number, number>();
  for (const row of recordedRows) recordedByStaff.set(row.staffId, Number(row.recorded));
  const costsByStaff = new Map<number, number>();
  for (const row of costRows) if (row.staffId != null) costsByStaff.set(row.staffId, Number(row.dntt));
  const returnedByStaff = new Map<number, number>();
  for (const row of returnedRows) if (row.staffId != null) returnedByStaff.set(row.staffId, Number(row.returned));
  const settledByStaff = new Map<number, number>();
  for (const row of settledRefundRows) settledByStaff.set(row.staffId, Number(row.settled));

  const staffIds = new Set<number>([
    ...recordedByStaff.keys(),
    ...costsByStaff.keys(),
    ...returnedByStaff.keys(),
    ...settledByStaff.keys(),
    ...paidOutByStaff.keys(),
  ]);
  const staffIdList = [...staffIds].filter((id) => Number.isInteger(id) && id > 0);
  const userRows = staffIdList.length
    ? await db.select({ id: s.users.id, fullName: s.users.fullName, username: s.users.username })
        .from(s.users).where(inArray(s.users.id, staffIdList))
    : [];
  const nameById = new Map(userRows.map((u) => [u.id, u.fullName || u.username] as const));

  const items = staffIdList
    .map((staffId) => {
      const recorded = recordedByStaff.get(staffId) ?? 0;
      const dntt = costsByStaff.get(staffId) ?? 0;
      const returned = returnedByStaff.get(staffId) ?? 0;
      const settled = settledByStaff.get(staffId) ?? 0;
      const paidOut = paidOutByStaff.get(staffId) ?? 0;
      const components = { recorded, dntt, returned, settled, paidOut };
      return {
        forwarderId: staffId,
        name: nameById.get(staffId) ?? `NV #${staffId}`,
        outstanding: canonicalSignedBalance(components),
        components,
      };
    })
    // SIL-1396 (FIN-06) — was `.filter((row) => row.outstanding !== 0)`, which
    // dropped 0-balance staff WITH activity and broke the 5-report = 5-selection
    // parity (and the KPI count riding this wire). The eligibility law is
    // {@link isSettlementEligibleRow}.
    .filter(isSettlementEligibleRow)
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'vi'));

  return {
    items,
    totalOutstanding: round2dp(items.reduce((total, row) => total + row.outstanding, 0)),
  };
}
