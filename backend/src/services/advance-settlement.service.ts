/**
 * Advance settlements (phiếu hoàn ứng) — creation, listings, accounting
 * check, and approval with ledger posting. Split from advance.service.ts;
 * re-exported through the advance.service facade.
 */
import { db } from '../db';
import { acquireAdvisoryLocks, lockKeys } from './advisory-lock.service';
import { runInTx } from '../lib/tx';
import * as s from '../db/schema';
import { operationalName } from '../db/master-data-name';
import { eq, and, asc, desc, inArray, isNull, isNotNull, notInArray, ne, sql, count, sum } from 'drizzle-orm';
import { NotificationType, TxnType, round2dp, sumExcludingNegative, AdvanceSettlementStatus, OPS_EXPENSE_TYPE_DEFAULTS } from '@tingting/shared';
import { ApiError } from '../errors';
import { LedgerService } from './ledger.service';
import { pickExpenseDisplayName } from './expense-type-display';
import { groupOpsExpensesForSettlement } from './ops-expenses.service';
import { filterWholeSettlementAdvances } from './advance-consumption.service';
import { emitNotification } from './notification.service';
import {
  AdvanceError,
  assertCurrentForwarderExpenseAssignments,
  getCashPaidTripExpenseIds,
  validateSettlementInputs,
} from './settlement-validation';
import { listUnlinkedTripExpenses } from './forwarder.service';
import { opsSettlementTotalFromLinesSql, sumOpsAmounts } from './ops-settlements.service';
import { loadLotContainerIdentities, withLotIdentity } from './settlement-lot-identity.service';
import type { Tx } from './trip-shared';
import { propagateRecordedExpenses } from './source-change.service';
import {
  assertExpectedVersion,
  balanceOnlyOverspendExpenseTotal,
  clampPageLimit,
  enrichSettlementWithRequests,
  enrichWithNames,
  expenseSnapshot,
  generateSettlementCode,
  getSettlementEligibleStaffBalances,
  getSettlementOpsExpenseLinks,
  isBalanceOnlyOverspendSettlement,
  type DbLike,
  type SettlementOpsExpenseWire,
} from './advance-shared.service';
import { getExpenseCashTotalsBatch } from './expense-accounting-voucher.service';

export async function createAdvanceSettlement(
  forwarderId: number,
  data: { totalExpenseAmount?: number; refundAmount?: number; note?: string; advanceRequestIds: number[]; tripExpenseIds?: number[] },
  transaction?: Tx,
  // SIL-487 — the admin path (`POST /api/advance-settlements`) passes the
  // ACCOUNTANT here. FB-100 Option B stamps the SUBMITTER's own confirmation
  // tick into approved_by; on the forwarder route the submitter is the
  // forwarder (default below), on the admin route the submitter is the
  // accountant who ticked "Xác nhận hoàn ứng" in the dialog.
  options: { approvedBy?: number } = {},
) {
  const advanceRequestIds = data.advanceRequestIds ?? [];
  const hasBasis =
    advanceRequestIds.length > 0
    || (data.tripExpenseIds != null && data.tripExpenseIds.length > 0)
    || Number(data.refundAmount ?? 0) !== 0;
  if (!hasBasis) {
    throw new AdvanceError(400, 'Cần chọn ít nhất 1 tạm ứng, khoản chi hoặc nhập số tiền hoàn ứng khác 0.');
  }

  const execute = async (tx: Tx) => {
    // Serialize claims before validation. After a concurrent creator commits,
    // READ COMMITTED makes the subsequent validation see its new links.
    const requestedExpenseIds = [...(data.tripExpenseIds ?? [])];
    await acquireAdvisoryLocks(tx, [
      ...advanceRequestIds.map(lockKeys.advance),
      ...requestedExpenseIds.map(lockKeys.expense),
    ]);
    if (requestedExpenseIds.length > 0) {
      // Match forwarder expense mutation lock order:
      // expense resource → assignment row → completion scope.
      await assertCurrentForwarderExpenseAssignments({
        dbOrTx: tx,
        forwarderId,
        tripExpenseIds: requestedExpenseIds,
        lock: 'update',
      });
      const scopes = await tx.select({
        tripId: s.tripExpenses.tripId,
        tripContainerId: s.tripExpenses.tripContainerId,
      }).from(s.tripExpenses).where(inArray(s.tripExpenses.id, requestedExpenseIds));
      await acquireAdvisoryLocks(tx, scopes.map(scope =>
        scope.tripContainerId != null ? lockKeys.containerScope(scope.tripContainerId) : lockKeys.tripScope(scope.tripId),
      ));
    }
    // Shared validation: existence, ownership, status, and already-linked checks
    const { advanceRequests: advanceRequestRows, tripExpenses: tripExpenseRows } =
      await validateSettlementInputs({
        dbOrTx: tx,
        forwarderId,
        advanceRequestIds,
        tripExpenseIds: data.tripExpenseIds,
        checkAlreadyLinked: true,
        // The assignment was validated and locked before the completion scope
        // to avoid a lock-order inversion with forwarder expense mutations.
        requireCurrentAssignment: false,
      });

    // Auto-calculate total from selected expenses. Card 20260928_181 — a
    // negative expense row behaves as if it did not exist (single rule lives
    // in sumExcludingNegative).
    let totalExpenseAmount = data.totalExpenseAmount ?? 0;
    if (tripExpenseRows.length > 0) {
      totalExpenseAmount = sumExcludingNegative(tripExpenseRows, (exp: typeof s.tripExpenses.$inferSelect) => exp.buyAmount);
    }

    // Chặn trả 2 lần (SIL-1476): phiếu cân đối số dư không được đẩ số dư
    // "Còn phải hoàn ứng" sang phía đối diện.
    if (advanceRequestIds.length === 0 && tripExpenseRows.length === 0 && Number(data.refundAmount ?? 0) !== 0) {
      await assertRefundWithinBalance(forwarderId, Number(data.refundAmount ?? 0));
    }

    const code = await generateSettlementCode(tx);

    const [settlement] = await tx.insert(s.advanceSettlements).values({
      code,
      forwarderId,
      totalExpenseAmount: String(totalExpenseAmount),
      refundAmount: String(data.refundAmount ?? 0),
      status: 'RECORDED',
      approvedBy: options.approvedBy ?? forwarderId,
      approvedAt: new Date(),
      // FB-100 F-W1-1 ruling (Option B, card 141026230770): the phiếu applies
      // at creation and the SUBMITTER'S OWN confirmation tick is the
      // "xác nhận hoàn ứng" — stamped as approved_by/approved_at above.
      // Card 191026160000 (§3b): checked_by/checked_at now belong to the
      // ACCOUNTANT's DUYỆT PHIẾU HOÀN ỨNG act only (checkAdvanceSettlement),
      // so creation leaves them NULL instead of reusing the submitter's id.
      checkedBy: null,
      checkedAt: null,
      note: data.note ?? null,
    }).returning();

    if (advanceRequestIds.length > 0) {
      await tx.insert(s.advanceSettlementRequests).values(
        advanceRequestIds.map(advanceRequestId => ({
          settlementId: settlement.id,
          advanceRequestId,
          allocatedAmount: advanceRequestRows.find((request) => request.id === advanceRequestId)!.amount,
        })),
      );
    }

    // Link trip expenses to settlement
    if (data.tripExpenseIds && data.tripExpenseIds.length > 0) {
      await tx.insert(s.settlementExpenses).values(
        tripExpenseRows.map(expense => ({
          settlementId: settlement.id,
          tripExpenseId: expense.id,
          originalBuyAmount: expense.buyAmount,
          adjustedBuyAmount: expense.buyAmount,
          submittedSellAmount: expense.sellAmount,
          originalSnapshot: expenseSnapshot(expense),
          adjustedSnapshot: expenseSnapshot(expense),
        })),
      );
    }

    // SIL-1420 (QA F31 #12673) — a VƯỢT ỨNG phiếu cân đối số dư (no linked
    // tạm ứng, no linked trip expenses, refund < 0) IS the company paying the
    // staff's over-spend back. Freeze WHICH confirmed employee-paid expenses
    // it settles — the same population Báo cáo hoàn ứng reads as ĐNTT, minus
    // slices a live phiếu already recorded — so the phiếu tells the same
    // story as the report. Provenance only: the report/balance math keeps
    // reading the signed refundAmount, and a staff whose overspend entries
    // are not visible (edge shapes: returns, prior phiếu) still records
    // their phiếu unchanged — the slices simply render empty.
    if (advanceRequestIds.length === 0 && tripExpenseRows.length === 0 && Number(settlement.refundAmount) < 0) {
      await claimOverspendOpsExpenseLinks(tx, settlement, -Number(settlement.refundAmount));
    }

    await applyNewSettlementEffects(tx, settlement);
    return enrichSettlementWithRequests(settlement, tx);
  };

  return runInTx(transaction, execute);
}

/** SIL-1420 — freeze a chi-bù phiếu's constituting expenses: newest-first,
 *  each entry contributes what is LEFT of it after the slices LIVE phiếu
 *  (not VOIDED/REVERSED) already recorded — same residual law as
 *  advance_settlement_requests.allocatedAmount — until the phiếu's whole
 *  overspend (targetAmount = |refund|) is attributed. A Hoàn tác releases its
 *  slices purely through the status, so undo restores the pool exactly. Only
 *  entries the report itself counts as ĐNTT (confirmed OPS source, RECORDED,
 *  non-negative, this staff as payer) are eligible. */
async function claimOverspendOpsExpenseLinks(
  tx: Tx,
  settlement: typeof s.advanceSettlements.$inferSelect,
  targetAmount: number,
) {
  const liveSliceSum = sql<string>`coalesce((
    select sum(claimed.allocated_amount) from advance_settlement_ops_expenses claimed
    join advance_settlements live on live.id = claimed.settlement_id
    where claimed.ops_expense_entry_id = ${s.opsExpenseEntries.id}
      and live.status not in ('VOIDED', 'REVERSED')
  ), 0)`;
  const claimable = await tx.select({
    id: s.opsExpenseEntries.id,
    accountingSourceId: s.expenseAccountingSources.id,
    amount: s.opsExpenseEntries.amount,
    liveSliceSum,
    paidAt: s.opsExpenseEntries.paidAt,
    note: s.opsExpenseEntries.note,
    shipmentId: s.opsExpenseEntries.shipmentId,
    containerNumber: s.shipmentContainers.containerNumber,
    expenseTypeCode: s.opsExpenseEntries.expenseTypeCode,
    expenseTypeName: s.forwarderExpenseTypes.name,
    isReceipt: s.opsExpenseEntries.isReceipt,
    receiptNumber: s.opsExpenseEntries.receiptNumber,
    invoiceNumber: s.opsExpenseEntries.invoiceNumber,
    cargoMode: s.shipments.cargoMode,
    tradeDirection: s.shipments.tradeDirection,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    customerName: operationalName(s.customers.shortName, s.customers.name),
  }).from(s.opsExpenseEntries)
    .innerJoin(s.expenseAccountingSources, and(
      eq(s.expenseAccountingSources.sourceKind, 'OPS'),
      eq(s.expenseAccountingSources.sourceId, s.opsExpenseEntries.id),
      isNotNull(s.expenseAccountingSources.confirmedAt),
    ))
    .leftJoin(s.shipments, eq(s.shipments.id, s.opsExpenseEntries.shipmentId))
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.opsExpenseEntries.shipmentContainerId))
    .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
    .where(and(
      eq(s.opsExpenseEntries.approvalStatus, 'RECORDED'),
      eq(s.opsExpenseEntries.paidById, settlement.forwarderId),
      sql`${s.opsExpenseEntries.amount} >= 0`,
    ))
    .orderBy(desc(s.opsExpenseEntries.paidAt), desc(s.opsExpenseEntries.id));
  let remaining = targetAmount;
  const cashTotalsBySource = await getExpenseCashTotalsBatch(tx, claimable.map((entry) => entry.accountingSourceId));
  const inserts: Array<typeof s.advanceSettlementOpsExpenses.$inferInsert> = [];
  for (const entry of claimable) {
    if (remaining <= 0) break;
    // Chặn trả 2 lần (SIL-1476): phần đã trả bằng tiền mặt (phiếu chi OUT)
    // không còn là khoản phải hoàn ứng — không được claim lại.
    const cashPaid = cashTotalsBySource.get(entry.accountingSourceId)?.OUT ?? 0;
    const slice = Math.min(Number(entry.amount) - Number(entry.liveSliceSum) - cashPaid, remaining);
    if (slice <= 0) continue;
    remaining -= slice;
    inserts.push({
      settlementId: settlement.id,
      opsExpenseEntryId: entry.id,
      allocatedAmount: String(slice),
      snapshot: {
        shipmentId: entry.shipmentId,
        containerNumbers: entry.containerNumber ? [entry.containerNumber] : null,
        expenseTypeCode: entry.expenseTypeCode,
        expenseTypeName: entry.expenseTypeName ?? null,
        amount: entry.amount,
        paidAt: entry.paidAt,
        note: entry.note,
        isReceipt: entry.isReceipt,
        receiptNumber: entry.receiptNumber,
        invoiceNumber: entry.invoiceNumber,
        cargoMode: entry.cargoMode ?? null,
        tradeDirection: entry.tradeDirection ?? null,
        billRef: entry.tradeDirection === 'IMPORT' ? entry.blNumber : entry.bookingRef,
        customerName: entry.customerName ?? null,
      },
    });
  }
  if (inserts.length > 0) {
    await tx.insert(s.advanceSettlementOpsExpenses).values(inserts);
  }
}

function buildAdvanceSettlementConditions(filters?: { forwarderId?: number; status?: string }) {
  const conditions = [];
  if (filters?.forwarderId) conditions.push(eq(s.advanceSettlements.forwarderId, filters.forwarderId));
  if (filters?.status) {
    // Comma-separated operational state filters
    // select a composite tab in one query. Vocabulary derives from the schema
    // enum so a new status only changes the enum, never these call sites.
    type SettlementStatus = typeof s.advanceSettlementStatusEnum.enumValues[number];
    const statuses = filters.status.split(',').map((v) => v.trim()).filter(Boolean);
    // Unknown labels would reach Postgres as an invalid enum literal (22P02)
    // and 500 the list endpoint; validate against the same enum vocabulary.
    const valid = new Set<string>(s.advanceSettlementStatusEnum.enumValues);
    const unknown = statuses.filter((v) => !valid.has(v));
    if (unknown.length > 0) {
      throw new ApiError(400, `Trạng thái tất toán không hợp lệ: ${unknown.join(', ')}`);
    }
    const typed = statuses as SettlementStatus[];
    conditions.push(typed.length === 1
      ? eq(s.advanceSettlements.status, typed[0])
      : inArray(s.advanceSettlements.status, typed));
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listAdvanceSettlements(filters?: { forwarderId?: number; status?: string; page?: number; limit?: number }) {
  const where = buildAdvanceSettlementConditions(filters);

  const base = db.select()
    .from(s.advanceSettlements)
    .where(where)
    .orderBy(desc(s.advanceSettlements.createdAt));
  // Pagination is applied in SQL (never a client-side slice of the full set);
  // callers that omit page/limit keep the full-array behavior.
  const rows = filters?.limit != null
    ? await base.limit(filters.limit).offset((Math.max(1, filters.page ?? 1) - 1) * filters.limit)
    : await base;

  const enriched = await enrichWithNames(rows);

  if (enriched.length > 0) {
    const settlementIds = enriched.map(s => s.id);

    const links = await db.select()
      .from(s.advanceSettlementRequests)
      .where(inArray(s.advanceSettlementRequests.settlementId, settlementIds));

    if (links.length > 0) {
      const requestIds = [...new Set(links.map(l => l.advanceRequestId))];
      const requests = await db.select()
        .from(s.advanceRequests)
        .where(inArray(s.advanceRequests.id, requestIds));

      const requestMap = new Map(requests.map(r => [r.id, r]));
      const linksBySettlement = new Map<number, typeof links>();

      for (const link of links) {
        if (!linksBySettlement.has(link.settlementId)) {
          linksBySettlement.set(link.settlementId, []);
        }
        linksBySettlement.get(link.settlementId)!.push(link);
      }

      for (const settlement of enriched) {
        const settlementLinks = linksBySettlement.get(settlement.id) || [];
        (settlement as typeof s.advanceSettlements.$inferSelect & {
          linkedRequests?: Array<typeof s.advanceRequests.$inferSelect & { allocatedAmount: string }>;
        }).linkedRequests = settlementLinks
          .flatMap(link => {
            const request = requestMap.get(link.advanceRequestId);
            return request ? [{ ...request, allocatedAmount: link.allocatedAmount ?? request.amount }] : [];
          });
      }
    }

    // Attach recorded expense snapshots and transport context to the settlement
    // list. Batched across all settlements.
    const expenseLinks = await db.select()
      .from(s.settlementExpenses)
      .where(inArray(s.settlementExpenses.settlementId, settlementIds));
    if (expenseLinks.length > 0) {
      const expenseIds = [...new Set(expenseLinks.map(l => l.tripExpenseId))];
      const expenses = await db.select({
        id: s.tripExpenses.id,
        tripId: s.tripExpenses.tripId,
        expenseType: s.tripExpenses.expenseType,
        buyAmount: s.tripExpenses.buyAmount,
        containerNumber: sql<string | null>`COALESCE(${s.tripContainers.containerNumber}, ${s.tripExpenses.containerNumber})`.as('resolved_container_number'),
        note: s.tripExpenses.note,
        createdAt: s.tripExpenses.createdAt,
        tripCode: s.trips.tripCode,
        departureDate: s.trips.departureDate,
        customerName: operationalName(s.customers.shortName, s.customers.name),
        routeName: s.routes.name,
        tripContainerCount: s.trips.containerCount,
        shipmentId: s.trips.shipmentId,
        cargoMode: s.shipments.cargoMode,
        // SIL-811 — the lot identity behind the slip's group titles.
        billRef: sql<string | null>`case when ${s.shipments.tradeDirection} = 'IMPORT'
          then ${s.shipments.blNumber} else ${s.shipments.bookingRef} end`,
        tradeDirection: s.shipments.tradeDirection,
        expenseTypeName: s.forwarderExpenseTypes.name,
        truckPlate: s.trucks.licensePlate,
      }).from(s.tripExpenses)
        .leftJoin(s.trips, eq(s.tripExpenses.tripId, s.trips.id))
        .leftJoin(s.customers, eq(s.trips.customerId, s.customers.id))
        .leftJoin(s.routes, eq(s.trips.routeId, s.routes.id))
        .leftJoin(s.trucks, eq(s.trips.truckId, s.trucks.id))
        // SIL-601 (id 702): the lot's mode lets the FE count an LCL lot as 1
        // cont instead of the 0 its empty container numbers produce.
        .leftJoin(s.shipments, eq(s.trips.shipmentId, s.shipments.id))
        .leftJoin(s.tripContainers, eq(s.tripExpenses.tripContainerId, s.tripContainers.id))
        .leftJoin(s.forwarderExpenseTypes, eq(s.tripExpenses.expenseType, s.forwarderExpenseTypes.code))
        .where(inArray(s.tripExpenses.id, expenseIds));
      const expenseById = new Map(expenses.map(e => [e.id, e]));
      // SIL-811 — lot identity (roll-call + per-cont tờ khai) for the slip
      // titles, attached AFTER the settlement snapshot so the display matches
      // the snapshot's container scope.
      const identities = await loadLotContainerIdentities(db, expenses.map(e => e.shipmentId));
      const bySettlement = new Map<number, typeof expenses>();
      for (const l of expenseLinks) {
        const rawExpense = expenseById.get(l.tripExpenseId);
        if (!rawExpense) continue;
        const snapshot = (l.adjustedSnapshot ?? {}) as Record<string, unknown>;
        const exp = withLotIdentity(Object.assign({}, rawExpense, snapshot, {
          buyAmount: String(snapshot.buyAmount ?? l.adjustedBuyAmount ?? rawExpense.buyAmount),
        }), rawExpense.shipmentId == null ? undefined : identities.get(rawExpense.shipmentId));
        const arr = bySettlement.get(l.settlementId);
        if (arr) arr.push(exp); else bySettlement.set(l.settlementId, [exp]);
      }
      for (const settlement of enriched) {
        (settlement as typeof s.advanceSettlements.$inferSelect & {
          linkedExpenses?: typeof expenses;
        }).linkedExpenses = bySettlement.get(settlement.id) ?? [];
      }
    }

    // SIL-1420 — chi-bù phiếu cân đối số dư render their expense story on the
    // list too: frozen ops-expense links where they exist (phiếu created with
    // the link table), and the derived expense total (the overspend the phiếu
    // settles = |refund|) for EVERY such row — legacy rows included, both
    // RECORDED and REVERSED, without a data migration. The stored column and
    // ledger keep their raw values; this is the read/derive law only.
    // (Named row shape: the enrichment blocks above attach these fields.)
    type EnrichedSettlementRow = typeof s.advanceSettlements.$inferSelect & {
      linkedRequests?: Array<typeof s.advanceRequests.$inferSelect & { allocatedAmount: string }>;
      linkedExpenses?: Array<Record<string, unknown> | SettlementOpsExpenseWire>;
    };
    const enrichedRows: EnrichedSettlementRow[] = enriched;
    const overspendIds = enrichedRows
      .filter(st => isBalanceOnlyOverspendSettlement(st, st.linkedRequests, st.linkedExpenses))
      .map(st => st.id);
    if (overspendIds.length > 0) {
      const opsLinks = await getSettlementOpsExpenseLinks(overspendIds);
      for (const row of enrichedRows) {
        if (!overspendIds.includes(row.id)) continue;
        row.linkedExpenses = opsLinks.get(row.id) ?? [];
        row.totalExpenseAmount = String(balanceOnlyOverspendExpenseTotal(row.refundAmount));
      }
    }
  }

  return enriched;
}

export type AdvanceSettlementRow = Awaited<ReturnType<typeof listAdvanceSettlements>>[number];

export interface PaginatedAdvanceSettlements {
  items: AdvanceSettlementRow[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  /** Full-set status counts for the page's filter pills. */
  statusCounts: Record<string, number>;
  /** Full-set totalExpenseAmount per status for the page's KPI strip. */
  statusAmounts: Record<string, number>;
  /** Full-set totals for the page's KPI strip. */
  totals: { totalExpenseAmount: number; pendingCount?: number };
}

/**
 * The ops-settlement paths' `linkedExpenses` wire rows (SIL-811): an ops
 * expense entry has no trip row, so the wire carries this projection — customer
 * shorthand, Bill/Booking + tờ khai, and the lot container roll-call behind the
 * slip's identity titles — never the full TripExpense DB shape.
 */
interface OpsLinkedExpenseWire {
  id: number;
  tripId: number;
  shipmentId: number;
  forwarderId: number;
  expenseType: string;
  expenseTypeName: string | null;
  /** SIL-1484 — tên phí Ops tự đặt (OPS rows không mang; giữ optional cho union). */
  feeName?: string | null;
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
}

/** Offset added to ops_settlements IDs when presented on the unified advance-settlement surface */
export const OPS_SETTLEMENT_ID_OFFSET = 1_000_000;

export function mapOpsStatusToSettlementStatus(status: string): AdvanceSettlementStatus {
  switch (status) {
    case 'APPROVED':
    case 'RECORDED':
      return AdvanceSettlementStatus.RECORDED;
    case 'VOIDED':
    case 'REJECTED':
      return AdvanceSettlementStatus.VOIDED;
    case 'DRAFT':
    case 'PENDING':
    default:
      return AdvanceSettlementStatus.DRAFT;
  }
}

async function listOpsSettlementsForForwarderPaginated(filters: {
  forwarderId: number;
  status?: string;
  page: number;
  limit: number;
}): Promise<PaginatedAdvanceSettlements> {
  const { forwarderId, status, page, limit } = filters;

  const allOpsRows = await db
    .select({
      id: s.opsSettlements.id,
      code: s.opsSettlements.code,
      status: s.opsSettlements.status,
      // SIL-751 r4 — header derived from the phiếu's lines (card-197 law,
      // opsSettlementTotalFromLinesSql), never the stale stored column.
      totalAmount: opsSettlementTotalFromLinesSql(),
      note: s.opsSettlements.note,
      createdAt: s.opsSettlements.createdAt,
      approvedAt: s.opsSettlements.approvedAt,
      opsUserId: s.opsSettlements.opsUserId,
      opsUserName: s.users.fullName,
    })
    .from(s.opsSettlements)
    .leftJoin(s.users, eq(s.users.id, s.opsSettlements.opsUserId))
    .where(eq(s.opsSettlements.opsUserId, forwarderId))
    .orderBy(desc(s.opsSettlements.id));

  const statusCounts: Record<string, number> = {};
  const statusAmounts: Record<string, number> = {};
  let totalExpenseAmount = 0;
  let pendingCount = 0;

  for (const row of allOpsRows) {
    const mapped = mapOpsStatusToSettlementStatus(row.status);
    const amt = Number(row.totalAmount ?? 0);
    statusCounts[mapped] = (statusCounts[mapped] ?? 0) + 1;
    statusAmounts[mapped] = (statusAmounts[mapped] ?? 0) + amt;
    totalExpenseAmount += amt;
    if (mapped === AdvanceSettlementStatus.DRAFT) {
      pendingCount++;
    }
  }

  let filteredOpsRows = allOpsRows;
  if (status) {
    filteredOpsRows = allOpsRows.filter((row) => mapOpsStatusToSettlementStatus(row.status) === status);
  }

  const filteredTotal = filteredOpsRows.length;
  const offset = (page - 1) * limit;
  const pageRows = filteredOpsRows.slice(offset, offset + limit);
  const pageSettlementIds = pageRows.map((r) => r.id);

  const entries = pageSettlementIds.length > 0 ? await db
    .select({
      id: s.opsExpenseEntries.id,
      opsSettlementId: s.opsExpenseEntries.opsSettlementId,
      shipmentId: s.opsExpenseEntries.shipmentId,
      customerName: operationalName(s.customers.shortName, s.customers.name),
      billRef: sql<string | null>`case when ${s.shipments.tradeDirection} = 'IMPORT'
        then ${s.shipments.blNumber} else ${s.shipments.bookingRef} end`,
      containerNumber: s.shipmentContainers.containerNumber,
      tradeDirection: s.shipments.tradeDirection,
      expenseTypeCode: s.opsExpenseEntries.expenseTypeCode,
      expenseTypeName: s.forwarderExpenseTypes.name,
      amount: s.opsExpenseEntries.amount,
      createdAt: s.opsExpenseEntries.createdAt,
      approvalStatus: s.opsExpenseEntries.approvalStatus,
    })
    .from(s.opsExpenseEntries)
    .leftJoin(s.shipments, eq(s.shipments.id, s.opsExpenseEntries.shipmentId))
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(
      s.shipmentContainers,
      eq(s.shipmentContainers.id, s.opsExpenseEntries.shipmentContainerId),
    )
    .leftJoin(
      s.forwarderExpenseTypes,
      eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode),
    )
    .where(inArray(s.opsExpenseEntries.opsSettlementId, pageSettlementIds))
    .orderBy(s.opsExpenseEntries.id) : [];

  const entriesBySettlementId = new Map<number, OpsLinkedExpenseWire[]>();
  // SIL-811 — lot identity (roll-call + per-cont tờ khai) for the slip titles.
  const identities = await loadLotContainerIdentities(db, entries.map((entry) => entry.shipmentId));
  for (const entry of entries) {
    if (entry.opsSettlementId == null) continue;
    const arr = entriesBySettlementId.get(entry.opsSettlementId) ?? [];
    arr.push(withLotIdentity({
      id: entry.id,
      tripId: entry.shipmentId ?? 0,
      shipmentId: entry.shipmentId ?? 0,
      forwarderId,
      expenseType: entry.expenseTypeCode,
      expenseTypeName: pickExpenseDisplayName(null, entry.expenseTypeCode, entry.expenseTypeName || OPS_EXPENSE_TYPE_DEFAULTS[entry.expenseTypeCode]?.name),
      buyAmount: String(entry.amount),
      sellAmount: '0',
      containerNumber: entry.containerNumber ?? null,
      customerName: entry.customerName ?? null,
      billRef: entry.billRef ?? null,
      tradeDirection: entry.tradeDirection ?? null,
      tripCode: entry.billRef ?? null,
      departureDate: entry.createdAt ? entry.createdAt.toISOString().slice(0, 10) : null,
      createdAt: entry.createdAt ? entry.createdAt.toISOString() : new Date().toISOString(),
      updatedAt: entry.createdAt ? entry.createdAt.toISOString() : new Date().toISOString(),
      invoiceNumber: null,
      note: null,
      settlementMethod: 'DIRECT',
      approvalStatus: entry.approvalStatus ?? 'RECORDED',
    }, identities.get(entry.shipmentId)));
    entriesBySettlementId.set(entry.opsSettlementId, arr);
  }

  const items = pageRows.map((row) => ({
    id: OPS_SETTLEMENT_ID_OFFSET + row.id,
    version: 1,
    code: row.code,
    forwarderId: row.opsUserId,
    forwarderName: row.opsUserName,
    totalExpenseAmount: String(row.totalAmount),
    refundAmount: '0',
    status: mapOpsStatusToSettlementStatus(row.status),
    checkedBy: null,
    checkedAt: null,
    approvedBy: row.opsUserId,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    linkedExpenses: entriesBySettlementId.get(row.id) ?? [],
    linkedRequests: [],
  }));

  return {
    items: items as unknown as AdvanceSettlementRow[],
    page,
    limit,
    total: filteredTotal,
    totalPages: Math.max(1, Math.ceil(filteredTotal / limit)),
    statusCounts,
    statusAmounts,
    totals: {
      totalExpenseAmount,
      pendingCount,
    },
  };
}

async function getAdvanceSettlementFromOps(
  opsSettlementId: number,
  displayId: number,
) {
  const [row] = await db
    .select({
    id: s.opsSettlements.id,
    code: s.opsSettlements.code,
    status: s.opsSettlements.status,
    note: s.opsSettlements.note,
    createdAt: s.opsSettlements.createdAt,
    approvedAt: s.opsSettlements.approvedAt,
    opsUserId: s.opsSettlements.opsUserId,
    opsUserName: s.users.fullName,
  })
    .from(s.opsSettlements)
    .leftJoin(s.users, eq(s.users.id, s.opsSettlements.opsUserId))
    .where(eq(s.opsSettlements.id, opsSettlementId))
    .limit(1);

  if (!row) return null;

  const entries = await db
    .select({
      id: s.opsExpenseEntries.id,
      shipmentId: s.opsExpenseEntries.shipmentId,
      shipmentCode: s.shipments.shipmentCode,
      customerName: operationalName(s.customers.shortName, s.customers.name),
      billRef: sql<string | null>`case when ${s.shipments.tradeDirection} = 'IMPORT'
        then ${s.shipments.blNumber} else ${s.shipments.bookingRef} end`,
      containerNumber: s.shipmentContainers.containerNumber,
      tradeDirection: s.shipments.tradeDirection,
      expenseTypeCode: s.opsExpenseEntries.expenseTypeCode,
      expenseTypeName: s.forwarderExpenseTypes.name,
      requiresInvoice: s.forwarderExpenseTypes.requiresInvoice,
      amount: s.opsExpenseEntries.amount,
      createdAt: s.opsExpenseEntries.createdAt,
      approvalStatus: s.opsExpenseEntries.approvalStatus,
    })
    .from(s.opsExpenseEntries)
    .leftJoin(s.shipments, eq(s.shipments.id, s.opsExpenseEntries.shipmentId))
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(
      s.shipmentContainers,
      eq(s.shipmentContainers.id, s.opsExpenseEntries.shipmentContainerId),
    )
    .leftJoin(
      s.forwarderExpenseTypes,
      eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode),
    )
    .where(eq(s.opsExpenseEntries.opsSettlementId, opsSettlementId))
    .orderBy(s.opsExpenseEntries.id);

  // SIL-811 — lot identity (roll-call + per-cont tờ khai) for the slip titles.
  const identities = await loadLotContainerIdentities(db, entries.map((entry) => entry.shipmentId));
  const linkedExpenses: OpsLinkedExpenseWire[] = entries.map((entry) => withLotIdentity({
    id: entry.id,
    tripId: entry.shipmentId ?? 0,
    shipmentId: entry.shipmentId ?? 0,
    forwarderId: row.opsUserId,
    expenseType: entry.expenseTypeCode,
    expenseTypeName: pickExpenseDisplayName(null, entry.expenseTypeCode, entry.expenseTypeName || OPS_EXPENSE_TYPE_DEFAULTS[entry.expenseTypeCode]?.name),
    buyAmount: String(entry.amount),
    sellAmount: '0',
    containerNumber: entry.containerNumber ?? null,
    customerName: entry.customerName ?? null,
    billRef: entry.billRef ?? null,
    tradeDirection: entry.tradeDirection ?? null,
    tripCode: entry.billRef ?? null,
    departureDate: entry.createdAt ? entry.createdAt.toISOString().slice(0, 10) : null,
    createdAt: entry.createdAt ? entry.createdAt.toISOString() : new Date().toISOString(),
    updatedAt: entry.createdAt ? entry.createdAt.toISOString() : new Date().toISOString(),
    invoiceNumber: null,
    note: null,
    settlementMethod: 'DIRECT',
    approvalStatus: entry.approvalStatus ?? 'RECORDED',
  }, identities.get(entry.shipmentId)));

  // SIL-845 — the /my-settlements page renders the SAME flat 6-column phiếu
  // the /ops/wallet dialog prints: the grouping rides the proxy response so
  // both surfaces read one builder (groupOpsExpensesForSettlement).
  const grouping = groupOpsExpensesForSettlement(
    entries.map((entry) => withLotIdentity({
      shipmentId: entry.shipmentId ?? 0,
      shipmentCode: entry.shipmentCode ?? null,
      customerName: entry.customerName ?? null,
      billRef: entry.billRef ?? null,
      tradeDirection: entry.tradeDirection ?? null,
      containerNumber: entry.containerNumber ?? null,
      expenseTypeName: pickExpenseDisplayName(null, entry.expenseTypeCode, entry.expenseTypeName || OPS_EXPENSE_TYPE_DEFAULTS[entry.expenseTypeCode]?.name),
      requiresInvoice: entry.requiresInvoice,
      amount: String(entry.amount),
      approvalStatus: entry.approvalStatus ?? 'RECORDED',
    }, identities.get(entry.shipmentId))),
  );

  return {
    id: displayId,
    version: 1,
    code: row.code,
    forwarderId: row.opsUserId,
    forwarderName: row.opsUserName,
    // SIL-751 r4 — header = the sum of THIS detail's own lines (card-197
    // law, same helper the ops-settlement detail reader uses); the stored
    // column can be stale under accountant edits (OS-2611-0005).
    totalExpenseAmount: sumOpsAmounts(entries).toString(),
    refundAmount: '0',
    status: mapOpsStatusToSettlementStatus(row.status),
    checkedBy: null,
    checkedAt: null,
    approvedBy: row.opsUserId,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    linkedExpenses,
    grouping,
    linkedRequests: [],
    eligibleAdvanceRequests: [],
    eligibleExpenses: [],
  };
}

/**
 * SQL-paginated + summarized listing for the HTTP list routes. Page rows come
 * from a LIMIT/OFFSET query (never an in-memory slice of the full set).
 * statusCounts/totals are FULL-set aggregates (status filter excluded) so
 * KPIs/filter pills stay stable across tabs; total/totalPages describe the
 * filtered set for the pager. Callers that need the full array (admin ops)
 * keep calling listAdvanceSettlements directly.
 */
export async function listAdvanceSettlementsPaginated(filters: {
  forwarderId?: number;
  status?: string;
  page?: number;
  limit?: number;
}): Promise<PaginatedAdvanceSettlements> {
  const { page, limit } = clampPageLimit(filters.page, filters.limit, 50);

  // SIL-730 (id 850): If forwarder has ops_settlements, sync data source with /ops/wallet
  if (filters.forwarderId != null) {
    const [opsCountRow] = await db
      .select({ total: count() })
      .from(s.opsSettlements)
      .where(eq(s.opsSettlements.opsUserId, filters.forwarderId));
    if (Number(opsCountRow?.total ?? 0) > 0) {
      return listOpsSettlementsForForwarderPaginated({
        forwarderId: filters.forwarderId,
        status: filters.status,
        page,
        limit,
      });
    }
  }

  const where = buildAdvanceSettlementConditions(filters);
  const whereAll = buildAdvanceSettlementConditions({ forwarderId: filters.forwarderId });

  const [enriched, aggRows, statusRows, filteredCountRows, overspendRows] = await Promise.all([
    listAdvanceSettlements({ ...filters, page, limit }),
    db.select({
      total: count(),
      totalExpenseAmount: sum(s.advanceSettlements.totalExpenseAmount),
    }).from(s.advanceSettlements).where(whereAll),
    db.select({
      status: s.advanceSettlements.status,
      count: count(),
      totalExpenseAmount: sum(s.advanceSettlements.totalExpenseAmount),
    }).from(s.advanceSettlements).where(whereAll).groupBy(s.advanceSettlements.status),
    db.select({ total: count() }).from(s.advanceSettlements).where(where),
    // SIL-1420 — the chi-bù phiếu cân đối số dư rows project a derived
    // 'Tổng chi phí' (|refund|) per row; the KPI aggregates read the same law
    // so the strip and the rows can never disagree: their stored total is 0
    // but their real expense content is the overspend magnitude.
    db.select({
      status: s.advanceSettlements.status,
      overspend: sql<string>`coalesce(sum(-${s.advanceSettlements.refundAmount}), 0)`,
    }).from(s.advanceSettlements)
      .where(and(
        sql`${s.advanceSettlements.refundAmount} < 0`,
        sql`not exists (select 1 from advance_settlement_requests r where r.settlement_id = ${s.advanceSettlements.id})`,
        sql`not exists (select 1 from settlement_expenses e where e.settlement_id = ${s.advanceSettlements.id})`,
        filters.forwarderId != null ? eq(s.advanceSettlements.forwarderId, filters.forwarderId) : undefined,
      ))
      .groupBy(s.advanceSettlements.status),
  ]);

  const statusCounts: Record<string, number> = {};
  const statusAmounts: Record<string, number> = {};
  for (const row of statusRows) {
    statusCounts[row.status] = row.count;
    statusAmounts[row.status] = Number(row.totalExpenseAmount ?? 0);
  }
  const derivedByStatus = new Map<string, number>();
  let derivedTotal = 0;
  for (const row of overspendRows) {
    const overspend = Number(row.overspend ?? 0);
    derivedByStatus.set(row.status, overspend);
    derivedTotal += overspend;
  }
  for (const [status, overspend] of derivedByStatus) {
    statusAmounts[status] = round2dp((statusAmounts[status] ?? 0) + overspend);
  }
  const filteredTotal = Number(filteredCountRows[0]?.total ?? 0);
  return {
    items: enriched,
    page,
    limit,
    total: filteredTotal,
    totalPages: Math.max(1, Math.ceil(filteredTotal / limit)),
    statusCounts,
    statusAmounts,
    totals: {
      totalExpenseAmount: round2dp(Number(aggRows[0]?.totalExpenseAmount ?? 0) + derivedTotal),
    },
  };
}

/** Pure mapping of raw trace rows into the wire shape. One settlement's own
 *  FORWARDER-ledger postings are exactly: the single OPS_SETTLEMENT row
 *  (unique-index anchored) plus ADJUSTMENT counter rows the reversal / auto-
 *  offset release post against the same txnId. */
export function buildSettlementTrace(
  ledgerRows: Array<{
    id: number;
    txnType: string;
    debit: string | null;
    credit: string | null;
    note: string | null;
    timestamp: Date;
  }>,
  auditRows: Array<{
    id: number;
    userId: number | null;
    actorName: string | null;
    payload: Record<string, unknown> | null;
    timestamp: Date;
  }>,
) {
  const events = auditRows
    .filter((row) => {
      const kind = row.payload?.actionKind;
      return typeof kind === 'string' && kind.startsWith('ADVANCE_SETTLEMENT');
    })
    .map((row) => {
      const payload = row.payload ?? {};
      const delta = (payload.deltaSnapshot ?? {}) as Record<string, unknown>;
      return {
        actionKind: String(payload.actionKind),
        actorName: row.actorName,
        actorId: row.userId,
        reason: typeof payload.reason === 'string' ? payload.reason : null,
        at: typeof payload.appliedAt === 'string' ? payload.appliedAt : row.timestamp.toISOString(),
        ledgerEntryId: typeof payload.ledgerEntryId === 'number' ? payload.ledgerEntryId : null,
        reversalAmount: typeof delta.reversalAmount === 'string' ? delta.reversalAmount : null,
      };
    });
  return {
    events,
    ledgerEntries: ledgerRows.map((row) => ({
      id: row.id,
      txnType: row.txnType,
      debit: row.debit,
      credit: row.credit,
      note: row.note,
      timestamp: row.timestamp.toISOString(),
    })),
  };
}

/** Ledger + governed-action history of one settlement (§6.2 dấu vết). */
export async function getAdvanceSettlementTrace(
  settlementId: number,
  forwarderId: number,
  executor: DbLike = db,
) {
  const [ledgerRows, auditRows] = await Promise.all([
    executor.select({
      id: s.ledger.id,
      txnType: s.ledger.txnType,
      debit: s.ledger.debit,
      credit: s.ledger.credit,
      note: s.ledger.note,
      timestamp: s.ledger.timestamp,
    }).from(s.ledger)
      .where(and(
        inArray(s.ledger.txnType, ['OPS_SETTLEMENT', 'ADJUSTMENT']),
        eq(s.ledger.txnId, settlementId),
        eq(s.ledger.entityType, 'FORWARDER'),
        eq(s.ledger.entityId, forwarderId),
      ))
      .orderBy(asc(s.ledger.id)),
    executor.select({
      id: s.auditLogs.id,
      userId: s.auditLogs.userId,
      actorName: s.auditLogs.actorName,
      payload: s.auditLogs.payload,
      timestamp: s.auditLogs.timestamp,
    }).from(s.auditLogs)
      .where(and(
        eq(s.auditLogs.entityType, 'financial-action'),
        eq(s.auditLogs.entityId, settlementId),
      ))
      .orderBy(asc(s.auditLogs.id)),
  ]);
  return buildSettlementTrace(ledgerRows, auditRows);
}

export async function getAdvanceSettlement(id: number, executor: DbLike = db) {
  if (id >= OPS_SETTLEMENT_ID_OFFSET) {
    const opsSettlementId = id - OPS_SETTLEMENT_ID_OFFSET;
    return getAdvanceSettlementFromOps(opsSettlementId, id);
  }

  const [row] = await executor.select()
    .from(s.advanceSettlements)
    .where(eq(s.advanceSettlements.id, id));
  if (!row) {
    const opsFallback = await getAdvanceSettlementFromOps(id, id);
    if (opsFallback) return opsFallback;
    return null;
  }
  const [enriched] = await enrichWithNames([row], executor);
  const detail = await enrichSettlementWithRequests(enriched, executor);
  const [blockedExpenses, requestCandidates, expenseCandidates] = await Promise.all([
    executor.select({ id: s.settlementExpenses.tripExpenseId })
      .from(s.settlementExpenses)
      .innerJoin(s.advanceSettlements, eq(s.advanceSettlements.id, s.settlementExpenses.settlementId))
      .where(and(ne(s.advanceSettlements.id, id), notInArray(s.advanceSettlements.status, ['VOIDED', 'REVERSED']))),
    executor.select().from(s.advanceRequests).where(and(
      eq(s.advanceRequests.requesterId, row.forwarderId),
      eq(s.advanceRequests.status, 'RECORDED'),
    )).orderBy(desc(s.advanceRequests.createdAt)),
    executor.select({
      id: s.tripExpenses.id,
      tripId: s.tripExpenses.tripId,
      forwarderId: s.tripExpenses.forwarderId,
      expenseType: s.tripExpenses.expenseType,
      buyAmount: s.tripExpenses.buyAmount,
      sellAmount: s.tripExpenses.sellAmount,
      settlementMethod: s.tripExpenses.settlementMethod,
      supplierId: s.tripExpenses.supplierId,
      invoiceNumber: s.tripExpenses.invoiceNumber,
      invoiceDate: s.tripExpenses.invoiceDate,
      declarationNumber: s.tripExpenses.declarationNumber,
      containerNumber: s.tripExpenses.containerNumber,
      tripContainerId: s.tripExpenses.tripContainerId,
      approvalStatus: s.tripExpenses.approvalStatus,
      note: s.tripExpenses.note,
      createdAt: s.tripExpenses.createdAt,
      updatedAt: s.tripExpenses.updatedAt,
      tripCode: s.trips.tripCode,
      departureDate: s.trips.departureDate,
      completionStatus: sql<string>`COALESCE((
        SELECT scope.status FROM trip_expense_completion_scopes scope
        WHERE scope.trip_id = ${s.tripExpenses.tripId}
          AND (scope.trip_container_id = ${s.tripExpenses.tripContainerId}
            OR (scope.trip_container_id IS NULL AND ${s.tripExpenses.tripContainerId} IS NULL))
        LIMIT 1
      ), 'IN_PROGRESS')`,
    }).from(s.tripExpenses)
      .leftJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
      .innerJoin(s.userShipmentLinks, and(
        eq(s.userShipmentLinks.shipmentId, s.trips.shipmentId),
        eq(s.userShipmentLinks.userId, row.forwarderId),
      ))
      .where(and(
        eq(s.tripExpenses.forwarderId, row.forwarderId),
        inArray(s.tripExpenses.approvalStatus, ['RECORDED', 'APPROVED']),
      )).orderBy(desc(s.tripExpenses.createdAt)),
  ]);
  const eligibleAdvanceRequests = await filterWholeSettlementAdvances(executor, requestCandidates, id);
  const cashPaidExpenseIds = await getCashPaidTripExpenseIds(executor);
  const blockedExpenseIds = new Set(blockedExpenses.map(item => item.id));
  for (const id of cashPaidExpenseIds) blockedExpenseIds.add(id);
  const trace = await getAdvanceSettlementTrace(id, row.forwarderId, executor);
  return {
    ...detail,
    trace,
    eligibleAdvanceRequests,
    eligibleExpenses: expenseCandidates.filter(item =>
      !blockedExpenseIds.has(item.id) && item.completionStatus === 'COMPLETED',
    ),
  };
}

function assertSettlementBalanced(input: {
  advanceRequests: Array<{ amount: string }>;
  tripExpenses: Array<{ buyAmount: string }>;
  refundAmount: number;
}) {
  const advanceTotal = round2dp(input.advanceRequests.reduce((sum, item) => sum + Number(item.amount), 0));
  // Card 20260928_181 — negative expense rows behave as if absent.
  const expenseTotal = sumExcludingNegative(input.tripExpenses, (item) => item.buyAmount);
  // Direct balance settlement (no specific advance requests or trip expenses linked) is
  // balanced by the non-zero refund/reimbursement amount itself.
  if (input.advanceRequests.length === 0 && input.tripExpenses.length === 0) {
    if (input.refundAmount === 0) {
      throw new AdvanceError(400, 'Cần nhập số tiền hoàn ứng khác 0 khi không gắn tạm ứng hoặc khoản chi.');
    }
    return { advanceTotal, expenseTotal };
  }
  const difference = round2dp(advanceTotal - expenseTotal - input.refundAmount);
  if (Math.abs(difference) > 1) {
    throw new AdvanceError(400, `Phiếu chưa cân đối: tạm ứng ${advanceTotal}, chi phí ${expenseTotal}, hoàn lại ${input.refundAmount}`);
  }
  return { advanceTotal, expenseTotal };
}

/** SIL-1476 — chặn trả 2 lần: phiếu cân đối số dư (không gắn tạm ứng/khoản
 *  chi) chỉ được ghi trong phạm vi số "Còn phải hoàn ứng" của nhân viên —
 *  số tiền không được đẩ số dư sang phía đối diện (quá đà = trả/đòi lại lần
 *  thứ hai cho phần đã tất toán bằng tiền mặt hoặc phiếu khác). */
async function assertRefundWithinBalance(forwarderId: number, refundAmount: number) {
  const { items } = await getSettlementEligibleStaffBalances(forwarderId);
  const balance = items.find((row) => row.forwarderId === forwarderId)?.outstanding ?? 0;
  const projected = round2dp(balance - refundAmount);
  if (balance * projected < 0) {
    throw new AdvanceError(400,
      `Số tiền hoàn ứng vượt quá số còn phải hoàn ứng của nhân viên (còn ${balance.toLocaleString('vi-VN')} ₫, nhập ${refundAmount.toLocaleString('vi-VN')} ₫)`);
  }
}

export async function updateAdvanceSettlement(
  settlementId: number,
  data: { expectedVersion?: number; advanceRequestIds: number[]; tripExpenseIds: number[]; refundAmount: number; note?: string | null },
  // FB-100 — checkedBy: kế toán tick "Xác nhận hoàn ứng" khi ghi nhận phiếu;
  // lưu người xác nhận + thời điểm (checked_by/checked_at).
  options: { transaction?: Tx; emitNotification?: boolean; checkedBy?: number } = {},
) {
  const execute = async (tx: Tx) => {
    const [settlement] = await tx.select().from(s.advanceSettlements)
      .where(eq(s.advanceSettlements.id, settlementId)).for('update');
    if (!settlement) throw new AdvanceError(404, 'Không tìm thấy phiếu hoàn ứng');
    const version = data.expectedVersion ?? settlement.version;
    assertExpectedVersion(settlement.version, version, 'Phiếu hoàn ứng');
    if (settlement.status !== 'DRAFT') {
      throw new AdvanceError(409, 'Phiếu đã ghi nhận không thể sửa danh sách trực tiếp; dùng điều chỉnh khoản chi hoặc hoàn tác.');
    }
    const expenseIds = [...data.tripExpenseIds];
    await acquireAdvisoryLocks(tx, [
      ...data.advanceRequestIds.map(lockKeys.advance),
      ...expenseIds.map(lockKeys.expense),
    ]);
    if (expenseIds.length > 0) {
      const scopes = await tx.select({ tripId: s.tripExpenses.tripId, tripContainerId: s.tripExpenses.tripContainerId })
        .from(s.tripExpenses).where(inArray(s.tripExpenses.id, expenseIds));
      await acquireAdvisoryLocks(tx, scopes.map(scope =>
        scope.tripContainerId != null ? lockKeys.containerScope(scope.tripContainerId) : lockKeys.tripScope(scope.tripId),
      ));
    }
    const validated = await validateSettlementInputs({
      dbOrTx: tx,
      forwarderId: settlement.forwarderId,
      advanceRequestIds: data.advanceRequestIds,
      tripExpenseIds: data.tripExpenseIds,
      checkAlreadyLinked: true,
      excludeSettlementId: settlementId,
    });
    const existingExpenseLinks = await tx.select().from(s.settlementExpenses)
      .where(eq(s.settlementExpenses.settlementId, settlementId));
    const existingByExpense = new Map(existingExpenseLinks.map(link => [link.tripExpenseId, link]));
    const effectiveTripExpenses = validated.tripExpenses.map(expense => {
      const existing = existingByExpense.get(expense.id);
      return existing
        ? { ...expense, buyAmount: existing.adjustedBuyAmount }
        : expense;
    });
    // Chặn trả 2 lần (SIL-1476) — cùng luật với lúc tạo phiếu.
    if (validated.advanceRequests.length === 0 && effectiveTripExpenses.length === 0 && data.refundAmount !== 0) {
      await assertRefundWithinBalance(settlement.forwarderId, data.refundAmount);
    }
    const { expenseTotal } = assertSettlementBalanced({
      advanceRequests: validated.advanceRequests,
      tripExpenses: effectiveTripExpenses,
      refundAmount: data.refundAmount,
    });

    const retainedExpenseIds = new Set(validated.tripExpenses.map(expense => expense.id));
    const removedLinks = existingExpenseLinks.filter(
      link => !retainedExpenseIds.has(link.tripExpenseId),
    );
    if (removedLinks.length > 0) {
      const [correctedRemoval] = await tx.select({ id: s.settlementExpenseAdjustments.id })
        .from(s.settlementExpenseAdjustments)
        .where(inArray(
          s.settlementExpenseAdjustments.settlementExpenseId,
          removedLinks.map(link => link.id),
        ))
        .limit(1);
      if (correctedRemoval) {
        throw new AdvanceError(
          409,
          'Không thể gỡ khoản chi đã có lịch sử điều chỉnh; hãy hoàn tác phiếu và lập phiếu mới',
        );
      }
    }
    await tx.delete(s.advanceSettlementRequests).where(eq(s.advanceSettlementRequests.settlementId, settlementId));
    await tx.insert(s.advanceSettlementRequests).values(data.advanceRequestIds.map(advanceRequestId => ({
      settlementId,
      advanceRequestId,
      allocatedAmount: validated.advanceRequests.find((request) => request.id === advanceRequestId)!.amount,
    })));
    if (removedLinks.length > 0) {
      await tx.delete(s.settlementExpenses)
        .where(inArray(s.settlementExpenses.id, removedLinks.map(link => link.id)));
    }
    const addedExpenses = validated.tripExpenses.filter(
      expense => !existingByExpense.has(expense.id),
    );
    if (addedExpenses.length > 0) {
      await tx.insert(s.settlementExpenses).values(addedExpenses.map(expense => ({
          settlementId,
          tripExpenseId: expense.id,
          originalBuyAmount: expense.buyAmount,
          adjustedBuyAmount: expense.buyAmount,
          submittedSellAmount: expense.sellAmount,
          originalSnapshot: expenseSnapshot(expense),
          adjustedSnapshot: expenseSnapshot(expense),
      })));
    }
    await tx.update(s.advanceSettlements).set({
      totalExpenseAmount: String(expenseTotal),
      refundAmount: String(data.refundAmount),
      note: data.note ?? null,
      status: 'RECORDED',
      ...(options.checkedBy != null ? { checkedBy: options.checkedBy, checkedAt: new Date() } : {}),
      updatedAt: new Date(),
      version: sql`${s.advanceSettlements.version} + 1`,
    }).where(and(
      eq(s.advanceSettlements.id, settlementId),
      eq(s.advanceSettlements.version, version),
    ));
    const [recorded] = await tx.select().from(s.advanceSettlements).where(eq(s.advanceSettlements.id, settlementId));
    await applyNewSettlementEffects(tx, recorded);
  };

  if (options.transaction) {
    await execute(options.transaction);
  } else {
    await db.transaction(execute);
  }
  const detail = await getAdvanceSettlement(settlementId, options.transaction);
  if (!detail) throw new AdvanceError(404, 'Không tìm thấy phiếu hoàn ứng sau khi cập nhật');
  if (options.emitNotification !== false) {
    emitNotification({
      type: NotificationType.SYSTEM_ANNOUNCEMENT,
      title: 'Kế toán đã cập nhật phiếu hoàn ứng',
      message: `Phiếu ${detail.code} đã được cập nhật danh sách tạm ứng, chi phí hoặc số tiền hoàn lại.`,
      relatedEntityType: 'advance_settlements',
      relatedEntityId: settlementId,
      targetUserId: detail.forwarderId,
      targetRoles: [],
    });
  }
  return detail;
}

/**
 * Card 191026160000 (§3b) — DUYỆT PHIẾU HOÀN ỨNG: kế toán's explicit check on
 * a recorded phiếu. This is the click the chiphispec round-2 asks for ("không
 * có mục click -> tích chọn hoàn ứng"): the phiếu still applies at creation
 * (TC-CHUNK4-009, unchanged), and this act stamps the ACCOUNTANT's
 * verification — checked_by/checked_at — beside the submitter's own
 * approved_by/approved_at. Legacy rows where FB-100 Option B stamped the
 * SUBMITTER into checked_by are re-duyệt-able (that stamp named no accountant);
 * a real accountant check is terminal until reversal.
 */
export async function checkAdvanceSettlement(
  settlementId: number,
  input: { expectedVersion?: number; actorId: number },
  transaction?: Tx,
) {
  const execute = async (tx: Tx) => {
    const [settlement] = await tx.select().from(s.advanceSettlements)
      .where(eq(s.advanceSettlements.id, settlementId)).for('update');
    if (!settlement) throw new AdvanceError(404, 'Không tìm thấy phiếu hoàn ứng');
    const version = input.expectedVersion ?? settlement.version;
    assertExpectedVersion(settlement.version, version, 'Phiếu hoàn ứng');
    if (settlement.status === 'DRAFT') {
      throw new AdvanceError(409, 'Phiếu chưa hoàn tất — không duyệt được.');
    }
    if (settlement.status !== 'RECORDED') {
      throw new AdvanceError(409, 'Phiếu đã hủy/hoàn tác — không duyệt được.');
    }
    // Terminal states (review F3): a REAL accountant check (checked_by names
    // anyone but the submitter) never re-opens; and the same actor re-clicking
    // their own duyệt is a double-submit, not a new act. The only re-openable
    // state is the legacy Option-B stamp (checked_by = the submitter's own
    // id, which named no accountant) — and even that only once per actor, so
    // a duyệt by an accountant who IS the phiếu's forwarder cannot loop
    // version bumps + notifications forever.
    if (settlement.checkedBy != null && settlement.checkedBy !== settlement.forwarderId) {
      throw new AdvanceError(409, 'Phiếu đã được kế toán duyệt.');
    }
    if (settlement.checkedBy === input.actorId && settlement.checkedAt != null) {
      throw new AdvanceError(409, 'Bạn đã duyệt phiếu này rồi.');
    }
    await tx.update(s.advanceSettlements).set({
      checkedBy: input.actorId,
      checkedAt: new Date(),
      updatedAt: new Date(),
      version: sql`${s.advanceSettlements.version} + 1`,
    }).where(and(
      eq(s.advanceSettlements.id, settlementId),
      eq(s.advanceSettlements.version, version),
    ));
  };
  if (transaction) await execute(transaction);
  else await db.transaction(execute);
  const detail = await getAdvanceSettlement(settlementId, transaction);
  if (!detail) throw new AdvanceError(404, 'Không tìm thấy phiếu hoàn ứng sau khi duyệt');
  emitNotification({
    type: NotificationType.SYSTEM_ANNOUNCEMENT,
    title: 'Kế toán đã duyệt phiếu hoàn ứng',
    message: `Phiếu ${detail.code} đã được kế toán duyệt.`,
    relatedEntityType: 'advance_settlements',
    relatedEntityId: settlementId,
    targetUserId: detail.forwarderId,
    targetRoles: [],
  });
  return detail;
}

/** Internal: ledger and reconciliation effects for a just-created settlement
 *  (direct-effect save — the creation transaction applies everything). */
async function applyNewSettlementEffects(
  tx: Tx,
  settlement: typeof s.advanceSettlements.$inferSelect,
) {
  const id = settlement.id;
    const requestLinks = await tx.select({ id: s.advanceSettlementRequests.advanceRequestId })
      .from(s.advanceSettlementRequests)
      .where(eq(s.advanceSettlementRequests.settlementId, id));
    const expenseLinkIds = await tx.select({ id: s.settlementExpenses.tripExpenseId })
      .from(s.settlementExpenses)
      .where(eq(s.settlementExpenses.settlementId, id));
    const linkedExpenseIds = expenseLinkIds.map(link => link.id);
    // Keep the exact completion scopes stable from eligibility validation until
    // approval commits. This uses the same lock namespace/order as Ops updates.
    await acquireAdvisoryLocks(tx, [...new Set(linkedExpenseIds)].map(lockKeys.expense));
    const approvalScopes = linkedExpenseIds.length === 0
      ? []
      : await tx.select({
        tripId: s.tripExpenses.tripId,
        tripContainerId: s.tripExpenses.tripContainerId,
      }).from(s.tripExpenses).where(inArray(s.tripExpenses.id, linkedExpenseIds));
    await acquireAdvisoryLocks(tx, approvalScopes.map(expense =>
      expense.tripContainerId != null ? lockKeys.containerScope(expense.tripContainerId) : lockKeys.tripScope(expense.tripId),
    ));
    const validated = await validateSettlementInputs({
      dbOrTx: tx,
      forwarderId: settlement.forwarderId,
      advanceRequestIds: requestLinks.map(link => link.id),
      tripExpenseIds: linkedExpenseIds,
      checkAlreadyLinked: true,
      excludeSettlementId: id,
    });
    const effectiveExpenseAmounts = linkedExpenseIds.length === 0
      ? []
      : await tx.select({ buyAmount: s.settlementExpenses.adjustedBuyAmount })
        .from(s.settlementExpenses)
        .where(eq(s.settlementExpenses.settlementId, id));
    assertSettlementBalanced({
      advanceRequests: validated.advanceRequests,
      tripExpenses: effectiveExpenseAmounts,
      refundAmount: Number(settlement.refundAmount),
    });

    const links = await tx.select({
      expenseId: s.tripExpenses.id,
      buyAmount: s.settlementExpenses.adjustedBuyAmount,
      sellAmount: s.tripExpenses.sellAmount,
      adjustedSnapshot: s.settlementExpenses.adjustedSnapshot,
      approvalStatus: s.tripExpenses.approvalStatus,
      createdBy: s.tripExpenses.createdBy,
      tripStatus: s.trips.status,
      customerId: s.trips.customerId,
      tripCode: s.trips.tripCode,
      departureDate: s.trips.departureDate,
      adjustmentReason: s.settlementExpenses.adjustmentReason,
    }).from(s.settlementExpenses)
      .innerJoin(s.tripExpenses, eq(s.tripExpenses.id, s.settlementExpenses.tripExpenseId))
      .innerJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
      .where(eq(s.settlementExpenses.settlementId, id));

    const unknownMaker = links.find(link => link.createdBy == null);
    if (unknownMaker) {
      throw new AdvanceError(
        409,
        'Không xác định được người tạo chi phí; cần đối soát thủ công trước khi ghi nhận phiếu hoàn ứng',
      );
    }
    // 2026-09-10 (phê duyệt removed): the expense-maker self-approval guard is
    // gone — the settlement applies at creation with the forwarder (whose own
    // expenses are in it) as the approver.

    // Card 20260928_181 — negative expense rows behave as if absent.
    const totalExpenseAmount = sumExcludingNegative(links, (link) => link.buyAmount);
    const [updated] = await tx.update(s.advanceSettlements)
      .set({
        totalExpenseAmount: String(totalExpenseAmount),
        updatedAt: new Date(),
      })
      .where(eq(s.advanceSettlements.id, id))
      .returning();
    if (!updated) throw new AdvanceError(404, 'Không tìm thấy phiếu hoàn ứng');

    await tx.update(s.settlementExpenseAdjustments).set({
      approvedBy: settlement.approvedBy,
      approvedAt: new Date(),
    }).where(and(
      eq(s.settlementExpenseAdjustments.settlementId, id),
      isNull(s.settlementExpenseAdjustments.approvedAt),
    ));

    // Expense readiness was validated above; settlement never promotes an incomplete cost.

    // The shared source hook posts only any remaining fee delta.
    await propagateRecordedExpenses(tx, linkedExpenseIds);

    const totalAmount = totalExpenseAmount + Number(settlement.refundAmount);
    await LedgerService.postEntry(tx, {
      txnType: TxnType.OPS_SETTLEMENT,
      txnId: settlement.id,
      entityType: 'FORWARDER',
      entityId: settlement.forwarderId,
      debit: totalAmount >= 0 ? totalAmount : 0,
      credit: totalAmount < 0 ? Math.abs(totalAmount) : 0,
      note: 'Thanh toán và quyết toán tạm ứng',
    });

    return {
      updated,
      adjustmentCount: links.filter(link => Boolean(link.adjustmentReason)).length,
    };
  }

/**
 * SIL-487 — the accountant-side "Lập phiếu hoàn ứng" form data: the advance
 * requests of ONE forwarder that can be settled (same eligibility law the Ops
 * flow consumes — RECORDED, fully funded, not yet consumed — via
 * filterWholeSettlementAdvances) plus their unlinked trip expenses (the
 * forwarder-owned list from listUnlinkedTripExpenses, which already excludes
 * rows linked to a live phiếu and accountant-created expenses).
 */
export async function listAdvanceSettlementEligibility(forwarderId: number) {
  const candidates = await db.select({
    id: s.advanceRequests.id,
    amount: s.advanceRequests.amount,
    status: s.advanceRequests.status,
    reason: s.advanceRequests.reason,
    createdAt: s.advanceRequests.createdAt,
    requesterId: s.advanceRequests.requesterId,
  }).from(s.advanceRequests).where(and(
    eq(s.advanceRequests.requesterId, forwarderId),
    eq(s.advanceRequests.status, 'RECORDED'),
  )).orderBy(desc(s.advanceRequests.createdAt));

  const [eligibleAdvances, expenses] = await Promise.all([
    filterWholeSettlementAdvances(db, candidates),
    listUnlinkedTripExpenses(forwarderId),
  ]);

  return { advances: eligibleAdvances, expenses };
}
