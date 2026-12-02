import { computeFifoAging, maxOverdueDaysOf, overdueAmountOf, TxnType } from '@tingting/shared';
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';

import { db } from '../db';
import * as s from '../db/schema';
import { ApiError } from '../errors';
import { cacheGet } from '../lib/redis';
import { receivableSnapshotsKey } from '../lib/report-cache';

export type ReceivableAuthorityType = 'TRIP' | 'BILLING_DOCUMENT' | 'SERVICE_FEE' | 'DEBT_OFFSET' | 'OTHER';

export interface ReceivablePaymentHistoryItem {
  id: number;
  amount: number;
  timestamp: string;
  note: string | null;
  sourceTripId: number | null;
}

export interface CustomerReceivableObligation {
  customerId: number;
  authorityType: ReceivableAuthorityType;
  authorityId: number;
  representativeTripId: number | null;
  sourceTripIds: number[];
  sourceExpenseIds: number[];
  totalDebit: number;
  totalCredit: number;
  paid: number;
  outstanding: number;
  issueTimestamp: string;
  originalDueDate: string | null;
  processingDueDate: string | null;
  label: string | null;
  paymentHistory: ReceivablePaymentHistoryItem[];
  /** SIL-1087 (K2.79) — the vehicle axis of the obligation's AR money, from
   *  `trip_carrier_info.carrier_type` (the same wire the customers-screen
   *  debt projection and Chọn Debit use; NEVER a name/plate inference).
   *  'EXTERNAL' only when every source trip is external; obligations without
   *  trips or with any own/mixed trip default to 'OWN' (Xe nhà), so "Bỏ xe
   *  công ty" can never leak company money into the external view. */
  vehicleScope: 'OWN' | 'EXTERNAL';
}

export interface CustomerReceivableSnapshot {
  customerId: number;
  obligations: CustomerReceivableObligation[];
  aging: { current: number; d30: number; d60: number; over90: number };
  totalOutstanding: number;
  /** Contractual overdue span (card 061026221213): days past the effective due
   * date of the oldest open obligation; 0 = not yet due. Never the debt age. */
  maxOverdueDays: number;
  /** Contractual overdue amount (SIL-964): open obligation money past its
   *  effective due date — the money twin of maxOverdueDays, never age bands. */
  overdueAmount: number;
  /** Ngày thanh toán gần nhất (SIL-964): Vietnam business date (YYYY-MM-DD) of
   *  the latest PAYMENT_RECEIVED ledger row inside the cutoff; null = chưa có
   *  phiếu thu. Same payment law as the DebtDetailPage last-payment cell. */
  lastPaymentDate: string | null;
  /** SIL-1361 (FIN-05) — "tiền chưa ghép": receipt money still unapplied to
   *  any obligation (PAYMENT_RECEIVED rows at txnId 0). Reported separately,
   *  never netted into totalOutstanding/aging. */
  unappliedCash: number;
  /** SIL-1087 (K2.79) — the same FIFO aging recomputed over ONLY the
   *  'EXTERNAL'-scoped obligations ("nếu chỉ tính xe ngoài thì công nợ của
   *  khách này là bao nhiêu"). Unapplied customer-level credits are excluded
   *  on purpose: they are not trip money, and folding them here would let a
   *  prepayment distort the external-only view. Own-vehicle portions stay
   *  visible through the obligations' own vehicleScope, so the tick's effect
   *  stays auditable (the customers-screen debt projection's law). */
  excludingOwnFleet: {
    aging: { current: number; d30: number; d60: number; over90: number };
    totalOutstanding: number;
    maxOverdueDays: number;
    overdueAmount: number;
  };
}

export interface VietnamAsOfCutoff {
  businessDate: string;
  endExclusive: Date;
  referenceDate: Date;
  explicit: boolean;
}

const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

function vietnamBusinessDate(value: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(value);
}

/** Resolve one Vietnam business date into an end-exclusive UTC cutoff. */
export function resolveVietnamAsOfCutoff(asOfDate?: string, now: Date = new Date()): VietnamAsOfCutoff {
  if (asOfDate == null || asOfDate.trim() === '') {
    return {
      businessDate: vietnamBusinessDate(now),
      endExclusive: new Date(now.getTime() + 1),
      referenceDate: now,
      explicit: false,
    };
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOfDate);
  if (!match) throw new ApiError(400, 'asOfDate phải có định dạng YYYY-MM-DD');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (calendarDate.getUTCFullYear() !== year
    || calendarDate.getUTCMonth() !== month - 1
    || calendarDate.getUTCDate() !== day) {
    throw new ApiError(400, 'asOfDate không phải ngày hợp lệ');
  }

  const endExclusive = new Date(Date.UTC(year, month - 1, day + 1) - VIETNAM_UTC_OFFSET_MS);
  return {
    businessDate: asOfDate,
    endExclusive,
    referenceDate: new Date(endExclusive.getTime() - 1),
    explicit: true,
  };
}

/** Snapshot date của băng tuổi nợ — MỘT chỗ chốt cho list lẫn detail (FIN-04):
 *  "tuổi nợ … đến hôm nay" (AGE_RULE_TIP) theo VN cutoff, ghim được bằng asOfDate
 *  (?asOf= của list AP — aging.service lấy đúng giá trị này qua cutoff.referenceDate).
 *  KHÔNG lấy mốc cuối kỳ lọc của statement: trước đây detail lấy dateTo (cuối
 *  tháng) làm mốc nên chi phí phát sinh 1/12 rơi băng "31-60 ngày" (nhãn
 *  "QUÁ HẠN 1–30 NGÀY") trong khi list (mốc hôm nay) nói "Chưa đến hạn" (SIL-1480). */
export function resolvePayableAgingSnapshot(asOfDate?: string, now: Date = new Date()): Date {
  return resolveVietnamAsOfCutoff(asOfDate, now).referenceDate;
}

type DocSeedRow = {
  customerId: number;
  documentId: number;
  totalInclVat: string | null;
  originalDueDate: string | null;
  processingDueDate: string | null;
  issuedAt: Date | null;
  createdAt: Date;
  sourceType: string | null;
  sourceId: number | null;
};

type DirectLedgerRow = {
  id: number;
  customerId: number;
  txnId: number | null;
  txnType: string;
  debit: string | null;
  credit: string | null;
  receiptId: string | null;
  note: string | null;
  timestamp: Date;
  originalDueDate: string | null;
  processingDueDate: string | null;
};

type DirectGroup = {
  customerId: number;
  authorityType: ReceivableAuthorityType;
  authorityId: number;
  representativeTripId: number | null;
  totalDebit: number;
  totalCredit: number;
  issueTimestamp: string | null;
  originalDueDate: string | null;
  processingDueDate: string | null;
  label: string | null;
  paymentHistory: ReceivablePaymentHistoryItem[];
};

function toIsoTimestamp(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  return new Date(0).toISOString();
}

function effectiveDueDate(
  processingDueDate: string | null,
  originalDueDate: string | null,
  issueTimestamp: string,
): string {
  return processingDueDate ?? originalDueDate ?? issueTimestamp.slice(0, 10);
}

function compareDueOrder(
  left: { effectiveDueDate: string; issueTimestamp: string; authorityId: number },
  right: { effectiveDueDate: string; issueTimestamp: string; authorityId: number },
): number {
  if (left.effectiveDueDate !== right.effectiveDueDate) {
    return left.effectiveDueDate.localeCompare(right.effectiveDueDate);
  }
  if (left.issueTimestamp !== right.issueTimestamp) {
    return left.issueTimestamp.localeCompare(right.issueTimestamp);
  }
  return left.authorityId - right.authorityId;
}

function directAuthorityTypeForTxnType(txnType: string): ReceivableAuthorityType | null {
  if (txnType === 'TRIP_REVENUE' || txnType === 'PAYMENT_RECEIVED' || txnType === 'UNLOCK_REVERSAL') {
    return 'TRIP';
  }
  if (txnType === 'SERVICE_FEE') return 'SERVICE_FEE';
  if (txnType === 'ADJUSTMENT') return null;
  if (txnType === 'MANAGEMENT_FEE' || txnType === 'PENALTY') return 'OTHER';
  return null;
}

function isDebtOffsetAdjustmentRow(note: string | null, txnId: number): boolean {
  if (!note) return false;
  const normalized = note.toLocaleLowerCase('vi');
  return normalized.includes('đối trừ công nợ')
    || normalized.includes('bù trừ')
    || normalized.includes(`offset #${txnId}`)
    || normalized.includes(`offset ${txnId}`);
}

/**
 * The recorded chi-hộ fee law (one definition shared with the receipt
 * engine's SERVICE_FEE authority, SIL-1488): a SERVICE_FEE row's corrections
 * post lowercase 'Điều chỉnh phí chi hộ chuyến …' (the
 * trip-expense-ledger-source note contract) and 'Tạm ứng/nộp hộ' variants —
 * matched case-insensitively so they land in the SAME SERVICE_FEE group as
 * the fee they correct. Exported because the receipt engine's allocator must
 * classify the identical rows or a payment never reaches the fee's debt.
 */
export function isServiceFeeAdjustmentRow(note: string | null): boolean {
  if (!note) return false;
  const normalized = note.toLocaleLowerCase('vi');
  return normalized.includes('phí chi hộ') || normalized.includes('tạm ứng/nộp hộ');
}

/**
 * Trip AR adjustments post `"<reason> (HĐ: <signed agreement ref>)"`. The
 * `(HĐ: ` suffix marker replaces the dropped governance-row link for
 * classifying these ledger rows as TRIP authority. Exported because the
 * statement's charge de-dup (receivable-doc-charge-rows) shares this marker
 * law — one definition, no second copy.
 */
export function isTripArAdjustmentRow(note: string | null): boolean {
  if (!note) return false;
  return note.includes('(HĐ: ');
}

export async function getCustomerReceivableSnapshot(
  customerId: number,
  opts: { asOfDate?: string } = {},
): Promise<CustomerReceivableSnapshot> {
  const snapshots = await getCustomerReceivableSnapshots([customerId], opts);
  return snapshots.get(customerId) ?? {
    customerId,
    obligations: [],
    aging: { current: 0, d30: 0, d60: 0, over90: 0 },
    totalOutstanding: 0,
    maxOverdueDays: 0,
    overdueAmount: 0,
    lastPaymentDate: null,
    unappliedCash: 0,
    excludingOwnFleet: {
      aging: { current: 0, d30: 0, d60: 0, over90: 0 },
      totalOutstanding: 0,
      maxOverdueDays: 0,
      overdueAmount: 0,
    },
  };
}

/**
 * SIL-1087 (K2.79) — one obligation's vehicle axis. 'EXTERNAL' only when the
 * obligation carries trips AND every one of them is external on
 * `trip_carrier_info.carrier_type`; a missing sidecar row reads 'OWN' (the
 * column's own default — the debt-projection precedent
 * `carrierType ?? 'OWN'`). Mixed or unattributed money defaults to Xe nhà so
 * "Bỏ xe công ty" never overstates the external-only view.
 */
export function obligationVehicleScope(
  tripIds: number[],
  carrierTypeByTrip: ReadonlyMap<number, string | null>,
): 'OWN' | 'EXTERNAL' {
  if (tripIds.length === 0) return 'OWN';
  return tripIds.every((tripId) => carrierTypeByTrip.get(tripId) === 'EXTERNAL') ? 'EXTERNAL' : 'OWN';
}

export async function getCustomerReceivableSnapshots(
  customerIds: number[],
  opts: { asOfDate?: string } = {},
): Promise<Map<number, CustomerReceivableSnapshot>> {
  const dedupedCustomerIds = [...new Set(customerIds.filter((id) => Number.isInteger(id) && id > 0))];
  const snapshots = new Map<number, CustomerReceivableSnapshot>();
  if (dedupedCustomerIds.length === 0) return snapshots;
  const cutoff = resolveVietnamAsOfCutoff(opts.asOfDate);

  const docSeedRows: DocSeedRow[] = await db.select({
    customerId: s.billingDocuments.entityId,
    documentId: s.billingDocuments.id,
    totalInclVat: s.billingDocuments.totalInclVat,
    originalDueDate: s.billingDocuments.originalDueDate,
    processingDueDate: s.billingDocuments.processingDueDate,
    issuedAt: s.billingDocuments.issuedAt,
    createdAt: s.billingDocuments.createdAt,
    sourceType: s.billingDocumentLines.sourceType,
    sourceId: s.billingDocumentLines.sourceId,
  })
    .from(s.billingDocuments)
    .leftJoin(s.billingDocumentLines, eq(s.billingDocumentLines.documentId, s.billingDocuments.id))
    .where(and(
      eq(s.billingDocuments.entityType, 'CUSTOMER'),
      eq(s.billingDocuments.type, 'DEBIT_NOTE'),
      isNull(s.billingDocuments.deletedAt),
      inArray(s.billingDocuments.entityId, dedupedCustomerIds),
      sql`coalesce(${s.billingDocuments.debitNoteStatus}, 'DRAFT') not in ('DRAFT', 'CANCELED')`,
      sql`coalesce(${s.billingDocuments.issuedAt}, ${s.billingDocuments.createdAt}) < ${cutoff.endExclusive.toISOString()}::timestamptz`,
    ));

  const docIds = [...new Set(docSeedRows.map((row) => row.documentId))];
  // 2026-09-11 (maker-checker removal): debit-note adjustments live only in
  // the customer ledger — the adjustment apply posts ADJUSTMENT rows with the
  // `GBN-ADJ:` receipt marker, debit/credit carrying the signed delta that
  // used to be re-read from the governance row's deltaSnapshot.
  const docAdjustmentRows = docIds.length > 0
    ? await db.select({
      documentId: s.ledger.txnId,
      debit: s.ledger.debit,
      credit: s.ledger.credit,
    })
      .from(s.ledger)
      .where(and(
        eq(s.ledger.entityType, 'CUSTOMER'),
        eq(s.ledger.txnType, 'ADJUSTMENT'),
        inArray(s.ledger.txnId, docIds),
        sql`${s.ledger.receiptId} like ${'GBN-ADJ:%'}`,
        lt(s.ledger.timestamp, cutoff.endExclusive),
      ))
    : [];
  const docAllocationRows = docIds.length > 0
    ? await db.select({
      id: s.paymentAllocations.id,
      customerId: s.paymentAllocations.customerId,
      documentId: sql<number>`coalesce(${s.paymentAllocations.billingDocumentId}, ${s.paymentAllocations.targetId})`,
      amount: s.paymentAllocations.amount,
      createdAt: s.paymentAllocations.createdAt,
      receiptId: s.paymentAllocations.receiptId,
      sourceTripId: s.paymentAllocations.sourceTripId,
    })
      .from(s.paymentAllocations)
      .where(and(
        inArray(s.paymentAllocations.customerId, dedupedCustomerIds),
        or(
          and(
            sql`${s.paymentAllocations.billingDocumentId} is not null`,
            inArray(s.paymentAllocations.billingDocumentId, docIds),
          ),
          and(
            eq(s.paymentAllocations.targetType, 'BILLING_DOCUMENT'),
            inArray(s.paymentAllocations.targetId, docIds),
          ),
        )!,
        lt(s.paymentAllocations.createdAt, cutoff.endExclusive),
      ))
    : [];

  const docById = new Map<number, {
    customerId: number;
    totalInclVat: number;
    originalDueDate: string | null;
    processingDueDate: string | null;
    issueTimestamp: string;
    sourceTripIds: Set<number>;
    sourceExpenseIds: Set<number>;
    adjustmentDelta: number;
    allocations: ReceivablePaymentHistoryItem[];
  }>();

  for (const row of docSeedRows) {
    const current = docById.get(row.documentId) ?? {
      customerId: row.customerId,
      totalInclVat: Number(row.totalInclVat ?? 0),
      originalDueDate: row.originalDueDate,
      processingDueDate: row.processingDueDate,
      issueTimestamp: toIsoTimestamp(row.issuedAt ?? row.createdAt),
      sourceTripIds: new Set<number>(),
      sourceExpenseIds: new Set<number>(),
      adjustmentDelta: 0,
      allocations: [],
    };
    if (row.sourceType === 'TRIP' && row.sourceId != null) {
      current.sourceTripIds.add(row.sourceId);
    }
    if (row.sourceType === 'EXPENSE' && row.sourceId != null) {
      current.sourceExpenseIds.add(row.sourceId);
    }
    docById.set(row.documentId, current);
  }

  for (const row of docAdjustmentRows) {
    if (row.documentId == null) continue;
    const doc = docById.get(row.documentId);
    if (!doc) continue;
    doc.adjustmentDelta += Number(row.debit ?? 0) - Number(row.credit ?? 0);
  }

  // SIL-1361 (FIN-05) — cost-lock Debit Notes freeze their lines as ADHOC
  // (no sourceId) and link the lot via debit_note_lots. Fold the lot's live
  // trips into the document's source trips — the SAME coverage link the
  // receipt allocation resolves through — so the obligation names its trips
  // (unpaid-trip list, vehicle scope) and the direct-group de-dup below
  // reads the document as the trip's single authority, never a second copy.
  const lotTripRows = docIds.length > 0
    ? await db.select({
      documentId: s.debitNoteLots.documentId,
      tripId: s.trips.id,
    })
      .from(s.debitNoteLots)
      .innerJoin(s.trips, and(eq(s.trips.shipmentId, s.debitNoteLots.shipmentId), isNull(s.trips.deletedAt)))
      .where(inArray(s.debitNoteLots.documentId, docIds))
    : [];
  for (const row of lotTripRows) {
    docById.get(row.documentId)?.sourceTripIds.add(row.tripId);
  }

  for (const row of docAllocationRows) {
    const doc = docById.get(row.documentId);
    if (!doc) continue;
    doc.allocations.push({
      id: row.id,
      amount: Number(row.amount ?? 0),
      timestamp: toIsoTimestamp(row.createdAt),
      note: row.receiptId ? `Phiếu thu ${row.receiptId}` : null,
      sourceTripId: row.sourceTripId ?? null,
    });
  }

  const issuedTripIdsByCustomer = new Map<number, Set<number>>();
  const issuedExpenseIdsByCustomer = new Map<number, Set<number>>();
  const issuedDocIdsByCustomer = new Map<number, Set<number>>();
  // FIN 09 (SIL-1488) — trip → issued bill lookup so a trip-AR adjustment
  // recorded after issuance folds into that bill's obligation (same money
  // home the GBN-ADJ rows use).
  const issuedDocIdByCustomerTrip = new Map<string, number>();
  for (const [documentId, doc] of docById.entries()) {
    if (!issuedTripIdsByCustomer.has(doc.customerId)) {
      issuedTripIdsByCustomer.set(doc.customerId, new Set<number>());
    }
    if (!issuedExpenseIdsByCustomer.has(doc.customerId)) {
      issuedExpenseIdsByCustomer.set(doc.customerId, new Set<number>());
    }
    if (!issuedDocIdsByCustomer.has(doc.customerId)) {
      issuedDocIdsByCustomer.set(doc.customerId, new Set<number>());
    }
    issuedDocIdsByCustomer.get(doc.customerId)!.add(documentId);
    for (const tripId of doc.sourceTripIds) {
      issuedTripIdsByCustomer.get(doc.customerId)!.add(tripId);
      issuedDocIdByCustomerTrip.set(`${doc.customerId}:${tripId}`, documentId);
    }
    for (const expenseId of doc.sourceExpenseIds) {
      issuedExpenseIdsByCustomer.get(doc.customerId)!.add(expenseId);
    }
  }

  const ledgerRows: DirectLedgerRow[] = await db.select({
    id: s.ledger.id,
    customerId: s.ledger.entityId,
    txnId: s.ledger.txnId,
    txnType: s.ledger.txnType,
    debit: s.ledger.debit,
    credit: s.ledger.credit,
    receiptId: s.ledger.receiptId,
    note: s.ledger.note,
    timestamp: s.ledger.timestamp,
    originalDueDate: s.ledger.originalDueDate,
    processingDueDate: s.ledger.processingDueDate,
  })
    .from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'CUSTOMER'),
      inArray(s.ledger.entityId, dedupedCustomerIds),
      sql`${s.ledger.txnId} is not null`,
      lt(s.ledger.timestamp, cutoff.endExclusive),
    ))
    .orderBy(s.ledger.id);

  const unappliedCreditRows = ledgerRows.filter((row) =>
    row.txnType === 'PAYMENT_RECEIVED' && row.txnId === 0 && Number(row.credit ?? 0) > 0,
  );
  const ledgerRowsWithTxnId = ledgerRows.filter((row): row is DirectLedgerRow & { txnId: number } =>
    row.txnId != null,
  );

  // SIL-1488 — a fee-targeted payment's txnId is trip_expenses.id, never a
  // trip id: it must not seed tripKeys (it would reclassify the fee's
  // ADJUSTMENT corrections into a phantom TRIP group before the fee law
  // applies). serviceFeeKeys below is built from SERVICE_FEE rows.
  const serviceFeeKeySeed = new Set(
    ledgerRowsWithTxnId
      .filter((row) => row.txnId > 0 && row.txnType === 'SERVICE_FEE')
      .map((row) => `${row.customerId}:${row.txnId}`),
  );
  const tripKeys = new Set(
    ledgerRowsWithTxnId
      .filter((row) => row.txnId > 0 && (
        row.txnType === 'TRIP_REVENUE'
        || (row.txnType === 'PAYMENT_RECEIVED' && !serviceFeeKeySeed.has(`${row.customerId}:${row.txnId}`))
        || row.txnType === 'UNLOCK_REVERSAL'
      ))
      .map((row) => `${row.customerId}:${row.txnId}`),
  );
  const serviceFeeKeys = new Set(
    ledgerRowsWithTxnId
      .filter((row) => row.txnId > 0 && row.txnType === 'SERVICE_FEE')
      .map((row) => `${row.customerId}:${row.txnId}`),
  );
  const debtOffsetIds = [...new Set(ledgerRowsWithTxnId.filter((row) => row.txnId > 0).map((row) => row.txnId))];
  const debtOffsetRows = debtOffsetIds.length > 0
    ? await db.select({
      customerId: s.debtOffsets.customerId,
      offsetId: s.debtOffsets.id,
    })
      .from(s.debtOffsets)
      .where(and(
        inArray(s.debtOffsets.customerId, dedupedCustomerIds),
        inArray(s.debtOffsets.id, debtOffsetIds),
      ))
    : [];
  const debtOffsetKeys = new Set(debtOffsetRows.map((row) => `${row.customerId}:${row.offsetId}`));

  const directGroups = new Map<string, DirectGroup>();
  for (const row of ledgerRowsWithTxnId) {
    if (row.txnId <= 0) continue;

    let authorityType = directAuthorityTypeForTxnType(row.txnType);
    if (row.txnType === 'ADJUSTMENT') {
      const relationKey = `${row.customerId}:${row.txnId}`;
      // Trip AR adjustments keep the first claim: their note marker wins even
      // when a rejected debit note collides on the same numeric id (the old
      // governance-row lookup also ran before the document check).
      if (isTripArAdjustmentRow(row.note)) {
        authorityType = 'TRIP';
      } else if (
        row.receiptId === `GBN:${row.txnId}`
        || row.receiptId?.startsWith('GBN-ADJ:')
        || (issuedDocIdsByCustomer.get(row.customerId)?.has(row.txnId) ?? false)
      ) {
        authorityType = 'BILLING_DOCUMENT';
      } else if (isServiceFeeAdjustmentRow(row.note) && serviceFeeKeys.has(relationKey)) {
        // SIL-1488 — the fee's own group is the tighter claim and must win
        // before the tripKeys fallback: a fee-targeted payment row shares the
        // fee's txnId and would otherwise reclassify the correction as TRIP.
        authorityType = 'SERVICE_FEE';
      } else if (tripKeys.has(relationKey)) {
        authorityType = 'TRIP';
      } else if (isDebtOffsetAdjustmentRow(row.note, row.txnId) && debtOffsetKeys.has(relationKey)) {
        authorityType = 'DEBT_OFFSET';
      } else {
        authorityType = 'OTHER';
      }
    }
    // SIL-1488 (FIN 09) — a payment allocated to a recorded chi-hộ fee (the
    // receipt engine posts txnId = trip_expenses.id, targetType SERVICE_FEE)
    // nets INSIDE that fee's SERVICE_FEE group the way trip payments net
    // inside their TRIP group; without this branch the debt page keeps
    // showing the fee after the money arrived. Doc-anchored txnIds keep
    // their SIL-1361 classification in the branch below.
    if (row.txnType === 'PAYMENT_RECEIVED'
      && serviceFeeKeys.has(`${row.customerId}:${row.txnId}`)) {
      authorityType = 'SERVICE_FEE';
    }
    if (row.txnType === 'PAYMENT_RECEIVED'
      && (issuedDocIdsByCustomer.get(row.customerId)?.has(row.txnId) ?? false)) {
      // SIL-1361 (FIN-05) — a receipt row anchored on the document itself
      // (a bill no trip resolves to, txnId = document id) is already counted
      // through payment_allocations in the bill obligation; classifying it as
      // a TRIP group would forge a phantom obligation keyed by the bill id.
      authorityType = 'BILLING_DOCUMENT';
    }
    if (!authorityType) continue;
    if (authorityType === 'BILLING_DOCUMENT') continue;
    if (authorityType === 'TRIP' && (issuedTripIdsByCustomer.get(row.customerId)?.has(row.txnId) ?? false)) {
      // FIN 09 (SIL-1488) — a trip-AR adjustment recorded AFTER the trip's
      // debit note was issued must not vanish: its money home is the issued
      // bill, so fold the signed delta into that bill's obligation the same
      // way GBN-ADJ rows fold. Otherwise the customer balance counts it while
      // obligations, unpaidTrips and OLDEST_DUE allocation all read 0
      // (QA: "1.231 ₫ due, zero unpaid trips, payment recorded unallocated").
      // Same marker law as the receipt engine's fold: ADJUSTMENT rows carrying
      // the `(HĐ: ` note marker, never the GBN-ADJ document rows (their fold
      // is docAdjustmentRows above) and never payment/revenue rows.
      if (
        row.txnType === 'ADJUSTMENT'
        && !(row.receiptId ?? '').startsWith('GBN-ADJ:')
        && isTripArAdjustmentRow(row.note)
      ) {
        const issuedDocumentId = issuedDocIdByCustomerTrip.get(`${row.customerId}:${row.txnId}`);
        const issuedDoc = issuedDocumentId != null ? docById.get(issuedDocumentId) : undefined;
        if (issuedDoc) {
          issuedDoc.adjustmentDelta += Number(row.debit ?? 0) - Number(row.credit ?? 0);
        }
      }
      continue;
    }
    if (authorityType === 'SERVICE_FEE' && (issuedExpenseIdsByCustomer.get(row.customerId)?.has(row.txnId) ?? false)) {
      continue;
    }

    const groupKey = `${row.customerId}:${authorityType}:${row.txnId}`;
    const current: DirectGroup = directGroups.get(groupKey) ?? {
      customerId: row.customerId,
      authorityType,
      authorityId: row.txnId,
      representativeTripId: authorityType === 'TRIP' ? row.txnId : null,
      totalDebit: 0,
      totalCredit: 0,
      issueTimestamp: null,
      originalDueDate: null,
      processingDueDate: null,
      label: row.note,
      paymentHistory: [],
    };

    current.totalDebit += Number(row.debit ?? 0);
    current.totalCredit += Number(row.credit ?? 0);

    const candidateTimestamp = toIsoTimestamp(row.timestamp);
    const currentTimestamp = current.issueTimestamp ?? candidateTimestamp;
    const candidateSort = {
      effectiveDueDate: effectiveDueDate(row.processingDueDate, row.originalDueDate, candidateTimestamp),
      issueTimestamp: candidateTimestamp,
      authorityId: row.txnId,
    };
    const currentSort = {
      effectiveDueDate: effectiveDueDate(current.processingDueDate, current.originalDueDate, currentTimestamp),
      issueTimestamp: currentTimestamp,
      authorityId: row.txnId,
    };
    if (current.issueTimestamp == null || compareDueOrder(candidateSort, currentSort) < 0) {
      current.issueTimestamp = candidateTimestamp;
      current.originalDueDate = row.originalDueDate;
      current.processingDueDate = row.processingDueDate;
      if (row.note) current.label = row.note;
    }

    if (row.txnType === 'PAYMENT_RECEIVED' && Number(row.credit ?? 0) > 0) {
      current.paymentHistory.push({
        id: row.id,
        amount: Number(row.credit ?? 0),
        timestamp: candidateTimestamp,
        note: row.note,
        sourceTripId: authorityType === 'TRIP' ? row.txnId : null,
      });
    }

    directGroups.set(groupKey, current);
  }

  // SIL-1087 (K2.79) — one batched read of the vehicle axis for EVERY trip any
  // obligation references (debit-note lines + TRIP-authority ledger groups).
  // `trip_carrier_info.carrier_type` is the same wire the customers-screen
  // debt projection ('Bỏ xe công ty', card 20260928_177) and Chọn Debit use.
  const scopeTripIds = new Set<number>();
  for (const doc of docById.values()) for (const tripId of doc.sourceTripIds) scopeTripIds.add(tripId);
  for (const group of directGroups.values()) {
    if (group.representativeTripId != null) scopeTripIds.add(group.representativeTripId);
  }
  const carrierTypeByTrip = new Map<number, string>();
  if (scopeTripIds.size > 0) {
    const scopeRows = await db.select({
      tripId: s.tripCarrierInfo.tripId,
      carrierType: s.tripCarrierInfo.carrierType,
    }).from(s.tripCarrierInfo)
      .where(inArray(s.tripCarrierInfo.tripId, [...scopeTripIds]));
    for (const row of scopeRows) carrierTypeByTrip.set(row.tripId, row.carrierType);
  }

  // SIL-964: "ngày thanh toán gần nhất" — Vietnam business date of the latest
  // PAYMENT_RECEIVED ledger row inside the cutoff. Same payment law as the
  // DebtDetailPage last-payment cell (latest PAYMENT_RECEIVED row), resolved
  // once per batch instead of per obligation group.
  const lastPaymentRows = await db.select({
    customerId: s.ledger.entityId,
    timestamp: s.ledger.timestamp,
  })
    .from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'CUSTOMER'),
      inArray(s.ledger.entityId, dedupedCustomerIds),
      eq(s.ledger.txnType, TxnType.PAYMENT_RECEIVED),
      lt(s.ledger.timestamp, cutoff.endExclusive),
    ))
    .orderBy(desc(s.ledger.timestamp));
  const lastPaymentByCustomer = new Map<number, string>();
  for (const row of lastPaymentRows) {
    if (row.timestamp && !lastPaymentByCustomer.has(row.customerId)) {
      lastPaymentByCustomer.set(row.customerId, vietnamBusinessDate(row.timestamp));
    }
  }

  for (const customerId of dedupedCustomerIds) {
    const obligations: CustomerReceivableObligation[] = [];

    for (const [documentId, doc] of docById.entries()) {
      if (doc.customerId !== customerId) continue;
      const totalDebit = Math.max(0, doc.totalInclVat + doc.adjustmentDelta);
      const totalCredit = doc.allocations.reduce((sum, item) => sum + item.amount, 0);
      const outstanding = Math.max(0, totalDebit - totalCredit);
      obligations.push({
        customerId,
        authorityType: 'BILLING_DOCUMENT',
        authorityId: documentId,
        representativeTripId: [...doc.sourceTripIds][0] ?? null,
        sourceTripIds: [...doc.sourceTripIds],
        sourceExpenseIds: [...doc.sourceExpenseIds],
        totalDebit,
        totalCredit,
        paid: totalCredit,
        outstanding,
        issueTimestamp: doc.issueTimestamp,
        originalDueDate: doc.originalDueDate,
        processingDueDate: doc.processingDueDate,
        label: 'Giấy báo nợ',
        paymentHistory: [...doc.allocations].sort((left, right) => left.timestamp.localeCompare(right.timestamp) || left.id - right.id),
        vehicleScope: obligationVehicleScope([...doc.sourceTripIds], carrierTypeByTrip),
      });
    }

    for (const group of directGroups.values()) {
      if (group.customerId !== customerId) continue;
      const issueTimestamp = group.issueTimestamp ?? new Date(0).toISOString();
      const groupTripIds = group.representativeTripId != null ? [group.representativeTripId] : [];
      obligations.push({
        customerId,
        authorityType: group.authorityType,
        authorityId: group.authorityId,
        representativeTripId: group.representativeTripId,
        sourceTripIds: groupTripIds,
        sourceExpenseIds: group.authorityType === 'SERVICE_FEE' ? [group.authorityId] : [],
        totalDebit: group.totalDebit,
        totalCredit: group.totalCredit,
        paid: group.paymentHistory.reduce((sum, item) => sum + item.amount, 0),
        outstanding: Math.max(0, group.totalDebit - group.totalCredit),
        issueTimestamp,
        originalDueDate: group.originalDueDate,
        processingDueDate: group.processingDueDate,
        label: group.label,
        paymentHistory: [...group.paymentHistory].sort((left, right) => left.timestamp.localeCompare(right.timestamp) || left.id - right.id),
        vehicleScope: obligationVehicleScope(groupTripIds, carrierTypeByTrip),
      });
    }

    obligations.sort((left, right) => compareDueOrder(
      {
        effectiveDueDate: effectiveDueDate(left.processingDueDate, left.originalDueDate, left.issueTimestamp),
        issueTimestamp: left.issueTimestamp,
        authorityId: left.authorityId,
      },
      {
        effectiveDueDate: effectiveDueDate(right.processingDueDate, right.originalDueDate, right.issueTimestamp),
        issueTimestamp: right.issueTimestamp,
        authorityId: right.authorityId,
      },
    ));

    const syntheticEntries = obligations
      .filter((obligation) => obligation.outstanding > 0)
      .map((obligation) => ({
        timestamp: obligation.issueTimestamp,
        debit: obligation.outstanding,
        credit: 0,
        // Effective due date = processingDueDate ?? originalDueDate; rows that
        // froze neither fall back to their issue date inside computeFifoAging.
        dueDate: obligation.processingDueDate ?? obligation.originalDueDate,
      }));
    // SIL-1361 (FIN-05) — "tách riêng tiền chưa ghép": unapplied receipt money
    // is NOT FIFO-netted against unrelated receivables (the same law the
    // `unappliedOnly` deposit input declares: "never apply FIFO to unrelated
    // receivables"). It is reported as its own figure so the headline can
    // never read "Đã tất toán" while an obligation — and its chuyến — stands
    // unpaid. An already-allocated receipt reaches the obligations through
    // payment_allocations, which is the settlement path.
    const unappliedCash = unappliedCreditRows
      .filter((item) => item.customerId === customerId)
      .reduce((sum, row) => sum + Number(row.credit ?? 0), 0);

    const { aging, openInvoices } = computeFifoAging(syntheticEntries, cutoff.referenceDate);

    // SIL-1087 (K2.79) — the same FIFO ladder over ONLY the external-scoped
    // obligations. Unapplied credits stay out (customer-level prepayments are
    // not trip money); the full-scope figures above remain the authority.
    const externalEntries = obligations
      .filter((obligation) => obligation.vehicleScope === 'EXTERNAL' && obligation.outstanding > 0)
      .map((obligation) => ({
        timestamp: obligation.issueTimestamp,
        debit: obligation.outstanding,
        credit: 0,
        dueDate: obligation.processingDueDate ?? obligation.originalDueDate,
      }));
    const externalFifo = computeFifoAging(externalEntries, cutoff.referenceDate);
    const excludingOwnFleet = {
      aging: externalFifo.aging,
      totalOutstanding: externalFifo.aging.current + externalFifo.aging.d30 + externalFifo.aging.d60 + externalFifo.aging.over90,
      maxOverdueDays: maxOverdueDaysOf(externalFifo.openInvoices),
      overdueAmount: overdueAmountOf(externalFifo.openInvoices),
    };

    snapshots.set(customerId, {
      customerId,
      obligations,
      aging,
      totalOutstanding: aging.current + aging.d30 + aging.d60 + aging.over90,
      maxOverdueDays: maxOverdueDaysOf(openInvoices),
      overdueAmount: overdueAmountOf(openInvoices),
      lastPaymentDate: lastPaymentByCustomer.get(customerId) ?? null,
      unappliedCash,
      excludingOwnFleet,
    });
  }

  return snapshots;
}

/**
 * SIL-1386 — the FULL-population receivable snapshot as of a business date,
 * shared by `getReceivablesSummary` (aging) and the money-alerts snapshot.
 * The overview page fires both on one cold load; without this cache the same
 * ledger-wide FIFO ran twice concurrently and the money-alerts copy regularly
 * blew the 60s statement_timeout / proxy window (latched em-dash card).
 *
 * Cached 300s on `reports:receivable-snapshots:<businessDate>` — the TTL is
 * only a safety net; every ledger write busts it via `invalidateReportCaches()`
 * (tripWrite group, route-layer post-commit), the same freshness contract as
 * aging's `reports:entity-results` cache. Date-only keying is exact within a
 * day because every obligation/aging bucket is day-granular. `cacheGet`
 * single-flights concurrent misses, so the two cold reads compute once.
 * Sub-scope callers (single customer, search subsets) stay on
 * `getCustomerReceivableSnapshots` — live, uncached.
 */
export async function getAllCustomerReceivableSnapshotsCached(
  opts: { asOfDate?: string } = {},
): Promise<Map<number, CustomerReceivableSnapshot>> {
  const cutoff = resolveVietnamAsOfCutoff(opts.asOfDate);
  // Map → entries array for the JSON round-trip (CustomerReceivableSnapshot
  // carries no Date objects — timestamps are ISO strings).
  const entries = await cacheGet<[number, CustomerReceivableSnapshot][]>(
    receivableSnapshotsKey(cutoff.businessDate),
    300,
    async () => {
      const customerRows = await db.select({ id: s.customers.id })
        .from(s.customers)
        .where(isNull(s.customers.deletedAt));
      const snapshots = await getCustomerReceivableSnapshots(
        customerRows.map((row) => row.id),
        { asOfDate: opts.asOfDate },
      );
      return [...snapshots.entries()];
    },
  );
  return new Map(entries);
}
