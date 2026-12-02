import { db } from '../db';
import { acquireAdvisoryLock, lockKeys } from './advisory-lock.service';
import { receiptCommandIdentity } from './cash-command-identity.service';
import { runInTx } from '../lib/tx';
import * as s from '../db/schema';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { TxnType } from '@tingting/shared';
import type { PaymentAllocationMethod, PaymentReceiptAllocation, PaymentReceiptResult } from '@tingting/shared';
import { LedgerService } from './ledger.service';
import { isServiceFeeAdjustmentRow } from './customer-receivable-authority.service';
import { ApiError } from '../errors';
import { IDEMPOTENCY_ENDPOINTS, runIdempotent, hashPayload } from './idempotency.service';
import type { Executor, Tx } from './trip-shared';
import { assertCanMakeGovernanceAction } from './governance-policy';
import {
  buildGovernanceAction,
  type GovernanceActionRow,
} from './governance-action-core.service';
import {
  insertTreasuryMovement,
  appendTreasuryReversal,
  resolveTreasuryPaymentContract,
  type ResolvedTreasuryPaymentContract,
  type TreasuryPaymentFields,
} from './treasury.service';

const MAX_PAYMENT_INSTRUCTIONS = 200;
const MAX_DEFAULT_AUTO_ALLOCATIONS = 200;
const MAX_WHOLE_VND = 999_999_999_999;

export interface PaymentInstruction {
  tripId: number;
  amount: number;
}

export interface PaymentReceiptInput extends TreasuryPaymentFields {
  customerId: number;
  receiptId: string;
  amount?: number;
  payments?: PaymentInstruction[];
  allocatedBy?: number | null;
  /** Explicit customer deposit: never apply FIFO to unrelated receivables. */
  unappliedOnly?: boolean;
}

interface NormalizedPaymentReceiptInput {
  customerId: number;
  receiptId: string;
  receivedAmount: number;
  payments: PaymentInstruction[] | null;
  allocationMethod: PaymentAllocationMethod;
  requestHash: string;
  allocatedBy: number | null;
  treasury: ResolvedTreasuryPaymentContract;
  unappliedOnly: boolean;
}

interface PersistedPaymentReceiptResult extends PaymentReceiptResult {
  created: boolean;
}

export interface PaymentReceiptMutationResult {
  result: PaymentReceiptResult;
  replayed: boolean;
}

export interface PaymentRefundRequest {
  paymentReceiptId: number;
  amount: number;
  reason: string;
  makerId: number;
  makerRole: string;
}

function toPublicPaymentReceiptResult(result: PersistedPaymentReceiptResult): PaymentReceiptResult {
  return {
    id: result.id,
    receiptId: result.receiptId,
    customerId: result.customerId,
    receivedAmount: result.receivedAmount,
    allocations: result.allocations,
    allocatedTotal: result.allocatedTotal,
    unappliedAmount: result.unappliedAmount,
    refundedAmount: result.refundedAmount,
    version: result.version,
    allocationMethod: result.allocationMethod,
    createdAt: result.createdAt,
  };
}

function buildPaymentReceiptReason(receiptId: string): string {
  return `Đề nghị ghi nhận phiếu thu ${receiptId}`;
}

function buildPaymentReceiptSubjectKey(input: NormalizedPaymentReceiptInput): string {
  return `customer:${input.customerId}:receipt:${input.receiptId}`;
}

// SIL-1445 — an identical re-submit of the same receipt is a REPLAY ("đã ghi
// nhận trước đó", pointing at the receipt already on file), never a conflict.
// Content identity is customer + requestHash (the hash covers amount,
// payments, unappliedOnly and the treasury triple). A different content under
// the same code is a conflict to reconcile (đối chiếu) first — and NO message
// may ever tell the accountant to mint a new code for the same payment (owner
// AC: "Không hướng dẫn tạo mã mới cho cùng khoản thu").
export function isIdenticalPaymentReceipt(
  existing: { customerId: number; requestHash: string },
  input: { customerId: number; requestHash: string },
): boolean {
  return existing.customerId === input.customerId && existing.requestHash === input.requestHash;
}

export function paymentReceiptConflictMessage(
  receiptId: string,
  existing: { customerId: number; receivedAmount: number | string; createdAt: Date | string },
): string {
  const when = new Date(existing.createdAt).toLocaleDateString('vi-VN');
  return `Mã biên lai ${receiptId} đã được ghi nhận trước đó với nội dung khác (khách hàng #${existing.customerId}, số tiền ${Number(existing.receivedAmount).toLocaleString('vi-VN')} ₫, ngày ${when}). Đối chiếu với phiếu cũ trước khi xử lý; cùng một khoản thu giữ nguyên mã đang có.`;
}

export function paymentReceiptLegacyMessage(
  receiptId: string,
  legacy: { entityId: number; total: number; timestamp: Date | string } | null,
): string {
  const detail = legacy
    ? ` (khách hàng #${legacy.entityId}, tổng ${legacy.total.toLocaleString('vi-VN')} ₫, ngày ${new Date(legacy.timestamp).toLocaleDateString('vi-VN')})`
    : '';
  return `Mã biên lai ${receiptId} đã có trên sổ quỹ từ dữ liệu trước${detail}. Không ghi nhận lại để tránh trùng thu — đối chiếu phiếu cũ với sao kê/sổ quỹ và giữ nguyên mã đang có.`;
}

function assertPositiveWholeAmount(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || !Number.isInteger(value) || value <= 0) {
    throw new ApiError(400, `${field} phải là số nguyên dương hợp lệ`);
  }
  if (value > MAX_WHOLE_VND) {
    throw new ApiError(400, `${field} vượt quá giới hạn số tiền cho phép`);
  }
}

function normalizePaymentInstructions(payments: PaymentInstruction[] | undefined): PaymentInstruction[] | null {
  if (!payments || payments.length === 0) return null;
  if (payments.length > MAX_PAYMENT_INSTRUCTIONS) {
    throw new ApiError(400, `payments chỉ được tối đa ${MAX_PAYMENT_INSTRUCTIONS} dòng`);
  }
  const normalized = payments.map((payment) => ({
    tripId: Number(payment.tripId),
    amount: Number(payment.amount),
  }));
  const seen = new Set<number>();
  for (const payment of normalized) {
    if (!Number.isInteger(payment.tripId) || payment.tripId <= 0) {
      throw new ApiError(400, 'tripId phải là số nguyên dương');
    }
    assertPositiveWholeAmount(payment.amount, 'amount');
    if (seen.has(payment.tripId)) {
      throw new ApiError(400, 'Mỗi chuyến chỉ được xuất hiện một lần trong payments');
    }
    seen.add(payment.tripId);
  }
  return normalized;
}

// Exported as the identity seam the SIL-1445 round-2 pins drive directly
// (pure function — same behavior as when it was file-local).
export function normalizePaymentReceiptInput(
  input: PaymentReceiptInput,
  treasury: ResolvedTreasuryPaymentContract = {
    treasuryAccountId: null,
    valueDate: null,
    physicalReference: null,
    paymentContractVersion: 1,
  },
): NormalizedPaymentReceiptInput {
  const customerId = Number(input.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new ApiError(400, 'customerId không hợp lệ');
  }

  const receiptId = input.receiptId.trim();
  if (!receiptId) {
    throw new ApiError(400, 'Thiếu mã biên lai (receiptId)');
  }

  const payments = normalizePaymentInstructions(input.payments);
  if (input.unappliedOnly && payments) throw new ApiError(400, 'Phiếu thu chưa phân bổ không được kèm chỉ dẫn chuyến.');
  const explicitTotal = payments?.reduce((sum, payment) => sum + payment.amount, 0) ?? 0;
  const receivedAmount = input.amount !== undefined ? Number(input.amount) : explicitTotal;
  assertPositiveWholeAmount(receivedAmount, 'amount');

  if (!payments && input.amount === undefined) {
    throw new ApiError(400, 'Cần cung cấp amount hoặc payments');
  }
  if (payments && input.amount !== undefined && explicitTotal > receivedAmount) {
    throw new ApiError(400, 'Tổng payments.amount không được lớn hơn amount');
  }

  const allocationMethod: PaymentAllocationMethod = payments ? 'EXPLICIT' : 'OLDEST_DUE';
  const baseRequestPayload = {
    customerId,
    receiptId,
    amount: receivedAmount,
    payments,
    ...(input.unappliedOnly ? { unappliedOnly: true } : {}),
  };
  const requestHash = hashPayload(
    treasury.treasuryAccountId == null
      ? baseRequestPayload
      : { ...baseRequestPayload, treasury },
  );

  return {
    customerId,
    receiptId,
    receivedAmount,
    payments,
    allocationMethod,
    requestHash,
    allocatedBy: input.allocatedBy ?? null,
    treasury,
    unappliedOnly: input.unappliedOnly ?? false,
  };
}

function compareDueOrder(
  a: { effectiveDueDate: string; issueTimestamp: string; tripId: number | null; ledgerId: number },
  b: { effectiveDueDate: string; issueTimestamp: string; tripId: number | null; ledgerId: number },
): number {
  if (a.effectiveDueDate !== b.effectiveDueDate) {
    return a.effectiveDueDate.localeCompare(b.effectiveDueDate);
  }
  if (a.issueTimestamp !== b.issueTimestamp) {
    return a.issueTimestamp.localeCompare(b.issueTimestamp);
  }
  if (a.ledgerId !== b.ledgerId) {
    return a.ledgerId - b.ledgerId;
  }
  return (a.tripId ?? 0) - (b.tripId ?? 0);
}

function effectiveDueDate(processingDueDate: string | null, originalDueDate: string | null, issueTimestamp: string) {
  return processingDueDate ?? originalDueDate ?? issueTimestamp.slice(0, 10);
}

/** SIL-1361 (FIN-05) — one candidate the OLDEST_DUE plan may pay: a trip
 *  authority, a document-only bill authority (sourceTripId null), or a
 *  recorded chi-hộ fee authority (SIL-1488, targetId = trip_expenses.id). */
export interface ReceivableAllocationCandidate {
  sourceTripId: number | null;
  targetType: 'TRIP' | 'BILLING_DOCUMENT' | 'SERVICE_FEE';
  targetId: number;
  billingDocumentId: number | null;
  originalDueDate: string | null;
  processingDueDate: string | null;
  effectiveDueDate: string;
  issueTimestamp: string;
  ledgerId: number;
}

/**
 * Pure OLDEST_DUE allocation plan (SIL-1361 FIN-05): FIFO across the
 * receivable candidates in their due order, each capped by its target's
 * outstanding; money past every outstanding stays unallocated (the caller
 * posts it as unapplied cash). Trip-mapped and document-only authorities
 * de-duplicate by target key — the first entry wins, so callers pass
 * trip-mapped authorities first. Exported pure (no DB) so the exact-total
 * edge is unit-testable under the 2026-10-19 owner ruling.
 */
export function planOldestDueAllocations(
  candidates: ReceivableAllocationCandidate[],
  outstandingByTargetKey: ReadonlyMap<string, number>,
  receivedAmount: number,
  maxAllocations: number = MAX_DEFAULT_AUTO_ALLOCATIONS,
): Array<ReceivableAllocationCandidate & { amount: number }> {
  const seenTargetKeys = new Set<string>();
  const candidatesInDueOrder = candidates
    .filter((candidate) => {
      // First occurrence wins: callers pass trip-mapped authorities before
      // their document-only twins so the kept entry carries the trip anchor.
      const key = `${candidate.targetType}:${candidate.targetId}`;
      if (seenTargetKeys.has(key)) return false;
      seenTargetKeys.add(key);
      return true;
    })
    .filter((candidate) => (outstandingByTargetKey.get(`${candidate.targetType}:${candidate.targetId}`) ?? 0) > 0)
    .sort((left, right) => compareDueOrder(
      {
        effectiveDueDate: left.effectiveDueDate,
        issueTimestamp: left.issueTimestamp,
        tripId: left.sourceTripId,
        ledgerId: left.ledgerId,
      },
      {
        effectiveDueDate: right.effectiveDueDate,
        issueTimestamp: right.issueTimestamp,
        tripId: right.sourceTripId,
        ledgerId: right.ledgerId,
      },
    ));
  const allocations: Array<ReceivableAllocationCandidate & { amount: number }> = [];
  let remaining = receivedAmount;
  for (const candidate of candidatesInDueOrder) {
    if (remaining <= 0) break;
    if (allocations.length >= maxAllocations) {
      throw new ApiError(
        422,
        `Thanh toán tự động chỉ hỗ trợ tối đa ${maxAllocations} chuyến mỗi lần. Vui lòng chọn payments cụ thể.`,
      );
    }
    const outstanding = outstandingByTargetKey.get(`${candidate.targetType}:${candidate.targetId}`) ?? 0;
    const amount = Math.min(outstanding, remaining);
    allocations.push({
      sourceTripId: candidate.sourceTripId,
      targetType: candidate.targetType,
      targetId: candidate.targetId,
      billingDocumentId: candidate.billingDocumentId,
      amount,
      originalDueDate: candidate.originalDueDate,
      processingDueDate: candidate.processingDueDate,
      effectiveDueDate: candidate.effectiveDueDate,
      issueTimestamp: candidate.issueTimestamp,
      ledgerId: candidate.ledgerId,
    });
    remaining -= amount;
  }
  return allocations;
}

async function assertActiveCustomerTx(executor: Executor, customerId: number): Promise<void> {
  const [customer] = await executor.select({
    id: s.customers.id,
    status: s.customers.status,
    deletedAt: s.customers.deletedAt,
  }).from(s.customers)
    .where(eq(s.customers.id, customerId))
    .limit(1)
    .for('update');

  if (!customer || customer.deletedAt != null) {
    throw new ApiError(404, 'Khách hàng không tồn tại');
  }
  if (customer.status !== 'ACTIVE') {
    throw new ApiError(422, 'Khách hàng đã bị khóa và không thể ghi nhận thanh toán');
  }
}

/** Card 20260927_147 — the receivable contract is named here (the module that owns it)
 *  so batched callers read the same shape instead of re-deriving it. */
export interface TripReceivableState {
  resolvedTripIds: number[];
  tripCodeById: Map<number, string>;
  authorityByTripId: Map<number, TripAuthoritySnapshot>;
  outstandingByTargetKey: Map<string, number>;
  /** SIL-1361 (FIN-05) — issued bills whose money exists only at the document
   *  level: frozen ADHOC lines whose lot no longer resolves to live trips,
   *  EXPENSE-line bills, or notes issued before the lot-claim law. The
   *  receivable snapshot and the statement see them through billing_documents;
   *  the receipt engine must too, or a billed customer reads "0 nợ" and every
   *  receipt lands as unapplied cash. Populated by the customer-wide read
   *  (no tripIds); an explicit trip-scoped read leaves it empty. */
  documentAuthorities: DocumentReceivableAuthority[];
  /** SIL-1488 (FIN 09) — recorded chi-hộ fees (SERVICE_FEE rows anchored on
   *  trip_expenses.id, corrections included) that still stand as customer
   *  debt. Same authority law as the snapshot's SERVICE_FEE obligations; a
   *  fee already issued on a bill is excluded (the bill is its money home).
   *  Populated by the customer-wide read only. */
  serviceFeeAuthorities: ReceivableAllocationCandidate[];
  /** SIL-1488 — fee id → trip code of the chi-hộ expense's trip, for the
   *  receipt's ledger note and the allocation label. */
  tripCodeByFeeId: Map<number, string>;
}

export interface DocumentReceivableAuthority {
  /** Document-only authority: no trip anchors it, so the allocation row and
   *  the journal credit anchor on the bill itself (sourceTripId null). */
  sourceTripId: null;
  targetType: 'BILLING_DOCUMENT';
  targetId: number;
  billingDocumentId: number;
  originalDueDate: string | null;
  processingDueDate: string | null;
  effectiveDueDate: string;
  issueTimestamp: string;
  ledgerId: number;
}

type TripAuthoritySnapshot = {
  sourceTripId: number | null;
  targetType: 'TRIP' | 'BILLING_DOCUMENT';
  targetId: number;
  billingDocumentId: number | null;
  originalDueDate: string | null;
  processingDueDate: string | null;
  effectiveDueDate: string;
  issueTimestamp: string;
  ledgerId: number;
};

type BillingDocumentAuthoritySnapshot = {
  documentId: number;
  sourceTripId: number;
  originalDueDate: string | null;
  processingDueDate: string | null;
  effectiveDueDate: string;
  issueTimestamp: string;
};

/** One issued customer bill from the customer-wide seed (SIL-1361 FIN-05). */
type CustomerDocumentSeedRow = {
  documentId: number;
  originalDueDate: string | null;
  processingDueDate: string | null;
  issuedAt: Date | null;
  createdAt: Date;
};

type CustomerPaymentLedgerRowInput = {
  txnId: number;
  receiptId: string;
  credit: number;
  note: string;
};

export async function getTripReceivableState(
  executor: Executor,
  customerId: number,
  tripIds?: number[],
): Promise<TripReceivableState> {
  const tripRows = await executor.select({
    tripId: s.trips.id,
    tripCode: s.trips.tripCode,
  }).from(s.trips)
    .where(and(
      eq(s.trips.customerId, customerId),
      isNull(s.trips.deletedAt),
      tripIds && tripIds.length > 0 ? inArray(s.trips.id, tripIds) : undefined,
    ));
  const resolvedTripIds = tripRows.map((trip) => trip.tripId);
  const tripCodeById = new Map(tripRows.map((trip) => [trip.tripId, trip.tripCode || '']));
  const authorityByTripId = new Map<number, TripAuthoritySnapshot>();
  const outstandingByTargetKey = new Map<string, number>();
  const documentAuthorities: DocumentReceivableAuthority[] = [];
  // SIL-1488 — fee id → trip code of the chi-hộ expense's trip (label/note).
  const tripCodeByFeeId = new Map<number, string>();

  // SIL-1361 (FIN-05) — the customer-wide document seed (auto allocation
  // only; explicit trip instructions resolve authority through their trips).
  // A bill whose money exists only at document level — ADHOC frozen lines
  // whose lot no longer resolves to live trips, EXPENSE-line bills, notes
  // issued before the lot-claim law — is invisible to the trip-derived
  // authority paths while the receivable snapshot and the statement see it:
  // the QA repro "phân bổ 0 ₫ vào 0 nợ" with the bill standing at 180.000 ₫.
  // Same document law as the snapshot's docSeedRows.
  const tripScopedInstructions = tripIds != null && tripIds.length > 0;
  const customerDocumentRows: Array<CustomerDocumentSeedRow & { sourceTripId: null }> = tripScopedInstructions
    ? []
    : (await executor.select({
      documentId: s.billingDocuments.id,
      originalDueDate: s.billingDocuments.originalDueDate,
      processingDueDate: s.billingDocuments.processingDueDate,
      issuedAt: s.billingDocuments.issuedAt,
      createdAt: s.billingDocuments.createdAt,
    })
      .from(s.billingDocuments)
      .where(and(
        eq(s.billingDocuments.entityType, 'CUSTOMER'),
        eq(s.billingDocuments.entityId, customerId),
        eq(s.billingDocuments.type, 'DEBIT_NOTE'),
        isNull(s.billingDocuments.deletedAt),
        sql`coalesce(${s.billingDocuments.debitNoteStatus}, 'DRAFT') not in ('DRAFT', 'CANCELED')`,
      ))).map((row) => ({ ...row, sourceTripId: null }));

  // FIN 09 (SIL-1488) — every 'điều chỉnh tăng' (trip-AR adjustment: the
  // `(HĐ: ` note marker, never a GBN-ADJ document row) has exactly one money
  // home: its trip's issued bill when one anchors the trip (the fold below),
  // else the trip's own TRIP authority. The QA shape: the adjustment
  // outlives its trip — only CREATED trips can be deleted and the adjustment
  // apply does not gate on status — while the receivable authority still
  // counts the row as due. The allocator must see the same rows or the exact
  // payment records "phân bổ 0 ₫ vào 0 khoản nợ" and the debt never drops.
  const tripAdjustmentRows = await executor.select({
    tripId: s.ledger.txnId,
    delta: sql<string>`coalesce(sum(${s.ledger.debit}), 0) - coalesce(sum(${s.ledger.credit}), 0)`,
  })
    .from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'CUSTOMER'),
      eq(s.ledger.entityId, customerId),
      eq(s.ledger.txnType, TxnType.ADJUSTMENT),
      sql`${s.ledger.txnId} > 0`,
      sql`coalesce(${s.ledger.receiptId}, '') not like 'GBN-ADJ:%'`,
      sql`${s.ledger.note} like '%(HĐ: %'`,
    ))
    .groupBy(s.ledger.txnId);
  // Orphan adjustment trips (no live trip row) join the same authority law as
  // live ones on the customer-wide read; an explicit trip-scoped read stays
  // trip-scoped. An issued bill still wins as their money home.
  const resolvedTripIdSet = new Set(resolvedTripIds);
  const orphanAdjustmentTripIds = tripScopedInstructions
    ? []
    : [...new Set(tripAdjustmentRows
      .map((row) => row.tripId)
      .filter((tripId): tripId is number => tripId != null && !resolvedTripIdSet.has(tripId)))];
  const collectibleTripIds = [...resolvedTripIds, ...orphanAdjustmentTripIds];
  if (orphanAdjustmentTripIds.length > 0) {
    const orphanTripRows = await executor.select({
      tripId: s.trips.id,
      tripCode: s.trips.tripCode,
    }).from(s.trips)
      .where(inArray(s.trips.id, orphanAdjustmentTripIds));
    for (const row of orphanTripRows) tripCodeById.set(row.tripId, row.tripCode || '');
  }

  // SIL-1488 (FIN 09) — recorded chi-hộ fees are their own receivable
  // authority. SERVICE_FEE rows anchor txnId on trip_expenses.id (the fee id),
  // their 'Điều chỉnh phí chi hộ chuyến …' corrections carry the same txnId,
  // and past fee-keyed payments net inside the same group — the ONE
  // classification law the snapshot's SERVICE_FEE obligation runs. The
  // allocator must see the identical rows or the exact payment records
  // "phân bổ 0 ₫ vào 0 khoản nợ" while the fee's debt stands (QA Silversea
  // UI 1128: 1.231 ₫ due → allocations []). A fee already issued on a bill
  // is excluded — the bill's totalInclVat already carries it (the snapshot's
  // issuedExpense exclusion), so counting both would be double-collectible.
  const serviceFeeLedgerRows = tripScopedInstructions
    ? []
    : await executor.select({
      txnId: s.ledger.txnId,
      ledgerId: s.ledger.id,
      txnType: s.ledger.txnType,
      debit: s.ledger.debit,
      credit: s.ledger.credit,
      note: s.ledger.note,
      timestamp: s.ledger.timestamp,
      originalDueDate: s.ledger.originalDueDate,
      processingDueDate: s.ledger.processingDueDate,
    }).from(s.ledger)
      .where(and(
        eq(s.ledger.entityType, 'CUSTOMER'),
        eq(s.ledger.entityId, customerId),
        sql`${s.ledger.txnId} > 0`,
        or(
          eq(s.ledger.txnType, TxnType.SERVICE_FEE),
          eq(s.ledger.txnType, TxnType.ADJUSTMENT),
        )!,
      ));
  const serviceFeeKeys = new Set(
    serviceFeeLedgerRows
      .filter((row) => row.txnType === TxnType.SERVICE_FEE && row.txnId != null)
      .map((row) => row.txnId as number),
  );
  const serviceFeeGroupRows = serviceFeeLedgerRows.filter((row) => (
    row.txnId != null && (
      row.txnType === TxnType.SERVICE_FEE
      || (row.txnType === TxnType.ADJUSTMENT
        && serviceFeeKeys.has(row.txnId)
        && isServiceFeeAdjustmentRow(row.note))
    )
  ));
  const serviceFeeIds = [...new Set(serviceFeeGroupRows.map((row) => row.txnId as number))];
  // Past payments allocated to fee targets (txnId = fee id) join the group's
  // net so an already-settled fee never collects twice.
  const serviceFeePaymentRows = serviceFeeKeys.size === 0 ? [] : await executor.select({
    txnId: s.ledger.txnId,
    debit: s.ledger.debit,
    credit: s.ledger.credit,
  }).from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'CUSTOMER'),
      eq(s.ledger.entityId, customerId),
      eq(s.ledger.txnType, TxnType.PAYMENT_RECEIVED),
      inArray(s.ledger.txnId, [...serviceFeeKeys]),
    ));
  const serviceFeeNetByKey = new Map<number, {
    outstanding: number;
    ledgerId: number;
    issueTimestamp: string;
    originalDueDate: string | null;
    processingDueDate: string | null;
  }>();
  const absorbServiceFeeRow = (row: { txnId: number | null; ledgerId?: number; debit?: string | null; credit?: string | null; timestamp?: Date | null; originalDueDate?: string | null; processingDueDate?: string | null }) => {
    const feeId = row.txnId;
    if (feeId == null) return;
    const current = serviceFeeNetByKey.get(feeId) ?? {
      outstanding: 0,
      ledgerId: row.ledgerId ?? Number.MAX_SAFE_INTEGER,
      issueTimestamp: new Date(row.timestamp ?? 0).toISOString(),
      originalDueDate: row.originalDueDate ?? null,
      processingDueDate: row.processingDueDate ?? null,
    };
    current.outstanding += Number(row.debit ?? 0) - Number(row.credit ?? 0);
    if (row.ledgerId != null && row.ledgerId < current.ledgerId) current.ledgerId = row.ledgerId;
    const candidateTimestamp = new Date(row.timestamp ?? 0).toISOString();
    const candidateDue = effectiveDueDate(row.processingDueDate ?? null, row.originalDueDate ?? null, candidateTimestamp);
    const currentDue = effectiveDueDate(current.processingDueDate, current.originalDueDate, current.issueTimestamp);
    if (candidateDue.localeCompare(currentDue) < 0) {
      current.issueTimestamp = candidateTimestamp;
      current.originalDueDate = row.originalDueDate ?? null;
      current.processingDueDate = row.processingDueDate ?? null;
    }
    serviceFeeNetByKey.set(feeId, current);
  };
  for (const row of serviceFeeGroupRows) absorbServiceFeeRow(row);
  for (const row of serviceFeePaymentRows) absorbServiceFeeRow(row);
  // The issued-expense exclusion — same document law as the snapshot
  // (EXPENSE-anchored lines of issued DEBIT_NOTEs carry the fee on the bill).
  const issuedServiceFeeIds = serviceFeeIds.length === 0 ? [] : (
    await executor.select({ expenseId: s.billingDocumentLines.sourceId })
      .from(s.billingDocumentLines)
      .innerJoin(s.billingDocuments, eq(s.billingDocuments.id, s.billingDocumentLines.documentId))
      .where(and(
        eq(s.billingDocumentLines.sourceType, 'EXPENSE'),
        inArray(s.billingDocumentLines.sourceId, serviceFeeIds),
        eq(s.billingDocuments.entityType, 'CUSTOMER'),
        eq(s.billingDocuments.entityId, customerId),
        eq(s.billingDocuments.type, 'DEBIT_NOTE'),
        isNull(s.billingDocuments.deletedAt),
        sql`coalesce(${s.billingDocuments.debitNoteStatus}, 'DRAFT') not in ('DRAFT', 'CANCELED')`,
      ))
  ).map((row) => row.expenseId as number);
  // Fee → trip code for the receipt's ledger note and the dialog label.
  const collectibleServiceFeeIds = serviceFeeIds.filter((feeId) => !issuedServiceFeeIds.includes(feeId));
  const serviceFeeAuthorities: ReceivableAllocationCandidate[] = [];
  for (const [feeId, group] of serviceFeeNetByKey) {
    if (!collectibleServiceFeeIds.includes(feeId)) continue;
    const outstanding = Math.max(0, group.outstanding);
    if (outstanding <= 0) continue;
    serviceFeeAuthorities.push({
      sourceTripId: null,
      targetType: 'SERVICE_FEE',
      targetId: feeId,
      billingDocumentId: null,
      originalDueDate: group.originalDueDate,
      processingDueDate: group.processingDueDate,
      effectiveDueDate: effectiveDueDate(group.processingDueDate, group.originalDueDate, group.issueTimestamp),
      issueTimestamp: group.issueTimestamp,
      ledgerId: group.ledgerId,
    });
    outstandingByTargetKey.set(`SERVICE_FEE:${feeId}`, outstanding);
  }
  if (collectibleServiceFeeIds.length > 0) {
    const feeTripRows = await executor.select({
      expenseId: s.tripExpenses.id,
      tripCode: s.trips.tripCode,
    }).from(s.tripExpenses)
      .leftJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
      .where(inArray(s.tripExpenses.id, collectibleServiceFeeIds));
    for (const row of feeTripRows) {
      if (row.tripCode) tripCodeByFeeId.set(row.expenseId, row.tripCode);
    }
  }

  const authorityRows = collectibleTripIds.length === 0 ? [] : await executor.select({
    tripId: s.ledger.txnId,
    ledgerId: s.ledger.id,
    issueTimestamp: s.ledger.timestamp,
    originalDueDate: s.ledger.originalDueDate,
    processingDueDate: s.ledger.processingDueDate,
  }).from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'CUSTOMER'),
      eq(s.ledger.entityId, customerId),
      inArray(s.ledger.txnId, collectibleTripIds),
      sql`${s.ledger.txnType} IN ('TRIP_REVENUE', 'ADJUSTMENT')`,
    ));

  for (const row of authorityRows) {
    if (row.tripId == null) continue;
    const issueTimestamp = new Date(row.issueTimestamp).toISOString();
    const candidate: TripAuthoritySnapshot = {
      sourceTripId: row.tripId,
      targetType: 'TRIP',
      targetId: row.tripId,
      billingDocumentId: null,
      originalDueDate: row.originalDueDate,
      processingDueDate: row.processingDueDate,
      effectiveDueDate: effectiveDueDate(row.processingDueDate, row.originalDueDate, issueTimestamp),
      issueTimestamp,
      ledgerId: row.ledgerId,
    };
    const current = authorityByTripId.get(row.tripId);
    if (
      !current
      || compareDueOrder(
        {
          effectiveDueDate: candidate.effectiveDueDate,
          issueTimestamp: candidate.issueTimestamp,
          tripId: candidate.sourceTripId,
          ledgerId: candidate.ledgerId,
        },
        {
          effectiveDueDate: current.effectiveDueDate,
          issueTimestamp: current.issueTimestamp,
          tripId: current.sourceTripId,
          ledgerId: current.ledgerId,
        },
      ) < 0
    ) {
      authorityByTripId.set(row.tripId, candidate);
    }
  }

  const directOutstandingRows = collectibleTripIds.length === 0 ? [] : await executor.select({
    tripId: s.ledger.txnId,
    outstanding: sql<string>`coalesce(sum(${s.ledger.debit}), 0) - coalesce(sum(${s.ledger.credit}), 0)`,
  }).from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'CUSTOMER'),
      eq(s.ledger.entityId, customerId),
      inArray(s.ledger.txnId, collectibleTripIds),
      sql`${s.ledger.txnType} IN ('TRIP_REVENUE', 'PAYMENT_RECEIVED', 'ADJUSTMENT', 'UNLOCK_REVERSAL')`,
    ))
    .groupBy(s.ledger.txnId);

  const directOutstandingByTripId = new Map<number, number>();
  for (const row of directOutstandingRows) {
    if (row.tripId == null) continue;
    directOutstandingByTripId.set(row.tripId, Math.max(0, Number(row.outstanding ?? 0)));
  }

  const documentRows = collectibleTripIds.length === 0 ? [] : await executor.select({
    documentId: s.billingDocuments.id,
    sourceTripId: s.billingDocumentLines.sourceId,
    originalDueDate: s.billingDocuments.originalDueDate,
    processingDueDate: s.billingDocuments.processingDueDate,
    issuedAt: s.billingDocuments.issuedAt,
    createdAt: s.billingDocuments.createdAt,
  })
    .from(s.billingDocumentLines)
    .innerJoin(s.billingDocuments, eq(s.billingDocuments.id, s.billingDocumentLines.documentId))
    .where(and(
      eq(s.billingDocumentLines.sourceType, 'TRIP'),
      inArray(s.billingDocumentLines.sourceId, collectibleTripIds),
      eq(s.billingDocuments.entityType, 'CUSTOMER'),
      eq(s.billingDocuments.type, 'DEBIT_NOTE'),
      isNull(s.billingDocuments.deletedAt),
      sql`coalesce(${s.billingDocuments.debitNoteStatus}, 'DRAFT') not in ('DRAFT', 'CANCELED')`,
    ));

  // SIL-1361 (FIN-05) — a cost-lock Debit Note freezes its lines as ADHOC
  // (sourceType 'ADHOC', sourceId null) and links the lot via debit_note_lots.
  // Trip authority must resolve through that link or the receipt engine reads
  // "0 nợ" for a billed customer (the QA repro: phân bổ 0 ₫ vào 0 nợ while
  // the bill stood at 180.000 ₫). Same document filter as the line-derived
  // path — one authority law, two link shapes.
  const lotDocumentRows = resolvedTripIds.length === 0 ? [] : await executor.select({
    documentId: s.billingDocuments.id,
    sourceTripId: s.trips.id,
    originalDueDate: s.billingDocuments.originalDueDate,
    processingDueDate: s.billingDocuments.processingDueDate,
    issuedAt: s.billingDocuments.issuedAt,
    createdAt: s.billingDocuments.createdAt,
  })
    .from(s.debitNoteLots)
    .innerJoin(s.billingDocuments, and(
      eq(s.billingDocuments.id, s.debitNoteLots.documentId),
      eq(s.billingDocuments.entityType, 'CUSTOMER'),
      eq(s.billingDocuments.type, 'DEBIT_NOTE'),
      isNull(s.billingDocuments.deletedAt),
      sql`coalesce(${s.billingDocuments.debitNoteStatus}, 'DRAFT') not in ('DRAFT', 'CANCELED')`,
    ))
    .innerJoin(s.trips, and(
      eq(s.trips.shipmentId, s.debitNoteLots.shipmentId),
      isNull(s.trips.deletedAt),
    ))
    .where(inArray(s.trips.id, resolvedTripIds));
  const allDocumentRows = [...documentRows, ...lotDocumentRows, ...customerDocumentRows];
  const documentIds = [...new Set(allDocumentRows.map((row) => row.documentId))];
  // 2026-09-11 (governance_actions dropped): debit-note adjustments persist as
  // CUSTOMER ADJUSTMENT ledger rows stamped `GBN-ADJ:` by the apply adapter, so
  // document outstanding is now reconciled from the ledger itself.
  const documentAdjustmentRows = documentIds.length > 0
    ? await executor.select({
      documentId: s.ledger.txnId,
      delta: sql<string>`coalesce(sum(${s.ledger.debit}), 0) - coalesce(sum(${s.ledger.credit}), 0)`,
    })
      .from(s.ledger)
      .where(and(
        eq(s.ledger.entityType, 'CUSTOMER'),
        eq(s.ledger.entityId, customerId),
        eq(s.ledger.txnType, TxnType.ADJUSTMENT),
        inArray(s.ledger.txnId, documentIds),
        sql`${s.ledger.receiptId} like 'GBN-ADJ:%'`,
      ))
      .groupBy(s.ledger.txnId)
    : [];
  const documentPayments = documentIds.length > 0
    ? await executor.select({
      targetType: s.paymentAllocations.targetType,
      targetId: s.paymentAllocations.targetId,
      billingDocumentId: s.paymentAllocations.billingDocumentId,
      amount: s.paymentAllocations.amount,
    })
      .from(s.paymentAllocations)
      .where(and(
        eq(s.paymentAllocations.customerId, customerId),
        or(
          and(
            sql`${s.paymentAllocations.billingDocumentId} is not null`,
            inArray(s.paymentAllocations.billingDocumentId, documentIds),
          ),
          and(
            sql`${s.paymentAllocations.billingDocumentId} is null`,
            eq(s.paymentAllocations.targetType, 'BILLING_DOCUMENT'),
            inArray(s.paymentAllocations.targetId, documentIds),
          ),
        )!,
      ))
    : [];

  const documentOutstandingById = new Map<number, number>();
  for (const row of allDocumentRows) {
    if (!documentOutstandingById.has(row.documentId)) {
      documentOutstandingById.set(row.documentId, 0);
    }
  }
  const documentTotals = await executor.select({
    id: s.billingDocuments.id,
    totalInclVat: s.billingDocuments.totalInclVat,
  })
    .from(s.billingDocuments)
    .where(inArray(s.billingDocuments.id, documentIds));
  for (const document of documentTotals) {
    documentOutstandingById.set(document.id, Number(document.totalInclVat ?? 0));
  }
  for (const row of documentAdjustmentRows) {
    if (row.documentId == null) continue;
    documentOutstandingById.set(
      row.documentId,
      (documentOutstandingById.get(row.documentId) ?? 0) + Number(row.delta),
    );
  }
  // FIN 09 (SIL-1488) — post-issuance trip-AR adjustments land on their
  // issued bill. Accumulate per document first: several trips can share one
  // bill, and the candidate loop below overwrites the per-document key.
  const documentExtraDelta = new Map<number, number>();
  const documentIdByTrip = new Map<number, number>();
  for (const row of allDocumentRows) {
    if (row.sourceTripId != null) documentIdByTrip.set(row.sourceTripId, row.documentId);
  }
  for (const row of tripAdjustmentRows) {
    if (row.tripId == null) continue;
    const documentId = documentIdByTrip.get(row.tripId);
    if (documentId == null) continue;
    documentExtraDelta.set(
      documentId,
      (documentExtraDelta.get(documentId) ?? 0) + Number(row.delta ?? 0),
    );
  }
  for (const row of documentPayments) {
    const documentId = row.billingDocumentId ?? (row.targetType === 'BILLING_DOCUMENT' ? row.targetId : null);
    if (documentId == null) continue;
    documentOutstandingById.set(
      documentId,
      Math.max(0, (documentOutstandingById.get(documentId) ?? 0) - Number(row.amount ?? 0)),
    );
  }

  const documentAuthorityByTripId = new Map<number, BillingDocumentAuthoritySnapshot>();
  for (const row of allDocumentRows) {
    if (row.sourceTripId == null) continue;
    const issueTimestamp = new Date(row.issuedAt ?? row.createdAt).toISOString();
    const candidate: BillingDocumentAuthoritySnapshot = {
      documentId: row.documentId,
      sourceTripId: row.sourceTripId,
      originalDueDate: row.originalDueDate,
      processingDueDate: row.processingDueDate,
      effectiveDueDate: effectiveDueDate(row.processingDueDate, row.originalDueDate, issueTimestamp),
      issueTimestamp,
    };
    const current = documentAuthorityByTripId.get(row.sourceTripId);
    if (!current || compareDueOrder(
      {
        effectiveDueDate: candidate.effectiveDueDate,
        issueTimestamp: candidate.issueTimestamp,
        tripId: candidate.sourceTripId,
        ledgerId: candidate.documentId,
      },
      {
        effectiveDueDate: current.effectiveDueDate,
        issueTimestamp: current.issueTimestamp,
        tripId: current.sourceTripId,
        ledgerId: current.documentId,
      },
    ) < 0) {
      documentAuthorityByTripId.set(row.sourceTripId, candidate);
    }
  }

  for (const tripId of collectibleTripIds) {
    const documentAuthority = documentAuthorityByTripId.get(tripId);
    if (documentAuthority) {
      authorityByTripId.set(tripId, {
        sourceTripId: tripId,
        targetType: 'BILLING_DOCUMENT',
        targetId: documentAuthority.documentId,
        billingDocumentId: documentAuthority.documentId,
        originalDueDate: documentAuthority.originalDueDate,
        processingDueDate: documentAuthority.processingDueDate,
        effectiveDueDate: documentAuthority.effectiveDueDate,
        issueTimestamp: documentAuthority.issueTimestamp,
        ledgerId: documentAuthority.documentId,
      });
      outstandingByTargetKey.set(
        `BILLING_DOCUMENT:${documentAuthority.documentId}`,
        Math.max(
          0,
          (documentOutstandingById.get(documentAuthority.documentId) ?? 0)
            + (documentExtraDelta.get(documentAuthority.documentId) ?? 0),
        ),
      );
      continue;
    }

    const directAuthority = authorityByTripId.get(tripId);
    if (!directAuthority) continue;
    outstandingByTargetKey.set(
      `TRIP:${tripId}`,
      directOutstandingByTripId.get(tripId) ?? 0,
    );
  }

  // SIL-1361 (FIN-05) — bills no trip resolves to still owe their money at
  // document level. Each unmapped issued bill becomes its own allocation
  // authority (trip-mapped bills are already covered above and win the
  // candidate de-dup by target key). One authority law with the snapshot:
  // billing_documents is the source, not the trip link shape.
  const tripMappedDocumentIds = new Set(
    [...documentAuthorityByTripId.values()].map((authority) => authority.documentId),
  );
  for (const row of customerDocumentRows) {
    if (tripMappedDocumentIds.has(row.documentId)) continue;
    const issueTimestamp = new Date(row.issuedAt ?? row.createdAt).toISOString();
    documentAuthorities.push({
      sourceTripId: null,
      targetType: 'BILLING_DOCUMENT',
      targetId: row.documentId,
      billingDocumentId: row.documentId,
      originalDueDate: row.originalDueDate,
      processingDueDate: row.processingDueDate,
      effectiveDueDate: effectiveDueDate(row.processingDueDate, row.originalDueDate, issueTimestamp),
      issueTimestamp,
      ledgerId: row.documentId,
    });
    outstandingByTargetKey.set(
      `BILLING_DOCUMENT:${row.documentId}`,
      Math.max(0, documentOutstandingById.get(row.documentId) ?? 0),
    );
  }

  return { resolvedTripIds, tripCodeById, authorityByTripId, outstandingByTargetKey, documentAuthorities, serviceFeeAuthorities, tripCodeByFeeId };
}

async function getLegacyReceiptConflict(executor: Executor, receiptId: string): Promise<boolean> {
  const [ledgerRow] = await executor.select({ id: s.ledger.id })
    .from(s.ledger)
    .where(eq(s.ledger.receiptId, receiptId))
    .limit(1);
  if (ledgerRow) return true;

  const [allocationRow] = await executor.select({ id: s.paymentAllocations.id })
    .from(s.paymentAllocations)
    .where(and(
      eq(s.paymentAllocations.receiptId, receiptId),
      isNull(s.paymentAllocations.paymentReceiptId),
    ))
    .limit(1);
  return Boolean(allocationRow);
}

// SIL-1445 — the old journal rows behind a legacy collision, for the conflict
// message's "chỉ rõ phiếu cũ" (customer + total + date). Best-effort:
// allocation-only legacies carry no journal rows and fall back to the
// numberless message.
async function getLegacyReceiptSummary(executor: Executor, receiptId: string): Promise<{ entityId: number; total: number; timestamp: Date } | null> {
  const rows = await executor.select({
    entityId: s.ledger.entityId,
    credit: s.ledger.credit,
    timestamp: s.ledger.timestamp,
  })
    .from(s.ledger)
    .where(eq(s.ledger.receiptId, receiptId))
    .orderBy(asc(s.ledger.id));
  if (rows.length === 0) return null;
  return {
    entityId: rows[0].entityId,
    total: rows.reduce((sum, row) => sum + Number(row.credit ?? 0), 0),
    timestamp: rows[0].timestamp,
  };
}

export async function loadPaymentReceiptResultTx(executor: Executor, paymentReceiptId: number): Promise<PaymentReceiptResult> {
  const [receipt] = await executor.select({
    id: s.paymentReceipts.id,
    receiptId: s.paymentReceipts.receiptId,
    customerId: s.paymentReceipts.customerId,
    receivedAmount: s.paymentReceipts.receivedAmount,
    allocatedTotal: s.paymentReceipts.allocatedTotal,
    unappliedAmount: s.paymentReceipts.unappliedAmount,
    refundedAmount: s.paymentReceipts.refundedAmount,
    version: s.paymentReceipts.version,
    allocationMethod: s.paymentReceipts.allocationMethod,
    createdAt: s.paymentReceipts.createdAt,
  })
    .from(s.paymentReceipts)
    .where(eq(s.paymentReceipts.id, paymentReceiptId))
    .limit(1);

  if (!receipt) {
    throw new ApiError(404, 'Phiếu thu không tồn tại');
  }

  const allocations = await executor.select({
    tripId: s.paymentAllocations.sourceTripId,
    targetId: s.paymentAllocations.targetId,
    targetType: s.paymentAllocations.targetType,
    amount: s.paymentAllocations.amount,
    processingDueDate: s.paymentAllocations.processingDueDateSnapshot,
    issueTimestamp: s.paymentAllocations.issueTimestampSnapshot,
  })
    .from(s.paymentAllocations)
    .where(eq(s.paymentAllocations.paymentReceiptId, paymentReceiptId))
    .orderBy(asc(s.paymentAllocations.allocationOrder), asc(s.paymentAllocations.id));

  // SIL-1488 — a fee-targeted allocation cannot resolve a trip code from
  // tripId (its anchor is trip_expenses.id): resolve the fee's trip once so
  // the dialog shows "Phí chi hộ chuyến <code>" instead of a bare id.
  const feeAllocationIds = allocations
    .filter((allocation) => allocation.targetType === 'SERVICE_FEE')
    .map((allocation) => allocation.targetId);
  const feeLabelByExpenseId = new Map<number, string>();
  if (feeAllocationIds.length > 0) {
    const feeTripRows = await executor.select({
      expenseId: s.tripExpenses.id,
      tripCode: s.trips.tripCode,
    }).from(s.tripExpenses)
      .leftJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
      .where(inArray(s.tripExpenses.id, feeAllocationIds));
    for (const row of feeTripRows) {
      feeLabelByExpenseId.set(row.expenseId, row.tripCode ? `Phí chi hộ chuyến ${row.tripCode}` : 'Phí chi hộ');
    }
  }

  return {
    id: receipt.id,
    receiptId: receipt.receiptId,
    customerId: receipt.customerId,
    receivedAmount: Number(receipt.receivedAmount),
    allocations: allocations.map((allocation) => ({
      tripId: allocation.tripId ?? allocation.targetId,
      amount: Number(allocation.amount),
      processingDueDate: allocation.processingDueDate,
      issueTimestamp: new Date(allocation.issueTimestamp ?? receipt.createdAt).toISOString(),
      targetType: allocation.targetType as PaymentReceiptAllocation['targetType'],
      ...(allocation.targetType === 'SERVICE_FEE'
        ? { label: feeLabelByExpenseId.get(allocation.targetId) ?? 'Phí chi hộ' }
        : {}),
    })),
    allocatedTotal: Number(receipt.allocatedTotal),
    unappliedAmount: Number(receipt.unappliedAmount),
    refundedAmount: Number(receipt.refundedAmount),
    version: receipt.version,
    allocationMethod: receipt.allocationMethod as PaymentAllocationMethod,
    createdAt: new Date(receipt.createdAt).toISOString(),
  };
}

async function getLatestCustomerLedgerVersionTx(executor: Executor, customerId: number): Promise<number> {
  const [row] = await executor.select({ id: s.ledger.id })
    .from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'CUSTOMER'),
      eq(s.ledger.entityId, customerId),
    ))
    .orderBy(sql`${s.ledger.id} desc`)
    .limit(1);
  return row?.id ?? 0;
}

async function createOrReplayPaymentReceiptTx(
  executor: Executor,
  input: NormalizedPaymentReceiptInput,
): Promise<PersistedPaymentReceiptResult> {
  await acquireAdvisoryLock(executor, lockKeys.paymentReceipt(input.receiptId));

  const [existing] = await executor.select({
    id: s.paymentReceipts.id,
    customerId: s.paymentReceipts.customerId,
    requestHash: s.paymentReceipts.requestHash,
    receivedAmount: s.paymentReceipts.receivedAmount,
    createdAt: s.paymentReceipts.createdAt,
  })
    .from(s.paymentReceipts)
    .where(eq(s.paymentReceipts.receiptId, input.receiptId))
    .limit(1);

  if (existing) {
    if (!isIdenticalPaymentReceipt(existing, input)) {
      throw new ApiError(
        409,
        paymentReceiptConflictMessage(input.receiptId, existing),
        `receipt_id=${input.receiptId}`,
      );
    }
    return { ...(await loadPaymentReceiptResultTx(executor, existing.id)), created: false };
  }

  if (await getLegacyReceiptConflict(executor, input.receiptId)) {
    throw new ApiError(
      409,
      paymentReceiptLegacyMessage(input.receiptId, await getLegacyReceiptSummary(executor, input.receiptId)),
      `receipt_id=${input.receiptId}`,
    );
  }

  await LedgerService.lockEntity(executor, 'CUSTOMER', input.customerId);
  await assertActiveCustomerTx(executor, input.customerId);

  const receivableState = await getTripReceivableState(
    executor,
    input.customerId,
    input.payments?.map((payment) => payment.tripId),
  );
  const { authorityByTripId, outstandingByTargetKey, tripCodeById } = receivableState;

  let allocations: Array<{
    sourceTripId: number | null;
    targetType: 'TRIP' | 'BILLING_DOCUMENT' | 'SERVICE_FEE';
    targetId: number;
    billingDocumentId: number | null;
    amount: number;
    originalDueDate: string | null;
    processingDueDate: string | null;
    issueTimestamp: string;
  }> = [];

  if (input.payments) {
    const missingTripIds = input.payments
      .map((payment) => payment.tripId)
      .filter((tripId) => !authorityByTripId.has(tripId));
    if (missingTripIds.length > 0) {
      throw new ApiError(
        422,
        'Khoản phân bổ không thuộc khách hàng hoặc chưa có công nợ phải thu.',
        `trip_ids=${missingTripIds.join(',')}`,
      );
    }

    allocations = [];
    const requestedByTarget = new Map<string, number>();
    for (const payment of input.payments) {
      const authority = authorityByTripId.get(payment.tripId);
      if (!authority) continue;
      const key = `${authority.targetType}:${authority.targetId}`;
      requestedByTarget.set(key, (requestedByTarget.get(key) ?? 0) + payment.amount);
    }
    for (const [key, amount] of requestedByTarget.entries()) {
      if ((outstandingByTargetKey.get(key) ?? 0) < amount) {
        throw new ApiError(
          422,
          'Chỉ dẫn thanh toán vượt quá số dư còn lại của khoản phải thu.',
          `target=${key}`,
        );
      }
    }
    for (const payment of input.payments) {
      const authority = authorityByTripId.get(payment.tripId);
      if (!authority) {
        throw new ApiError(422, 'Không tìm thấy mốc công nợ của chuyến được chỉ định.');
      }
      allocations.push({
        sourceTripId: payment.tripId,
        targetType: authority.targetType,
        targetId: authority.targetId,
        billingDocumentId: authority.billingDocumentId,
        amount: payment.amount,
        originalDueDate: authority.originalDueDate,
        processingDueDate: authority.processingDueDate,
        issueTimestamp: authority.issueTimestamp,
      });
    }
  } else if (!input.unappliedOnly) {
    // SIL-1361 (FIN-05) — trip authorities AND document-only authorities go
    // through the same FIFO plan; the de-dup by target key lets a trip-mapped
    // bill win over its document-only twin (the mapped entry carries the trip
    // anchor the journal row keeps).
    allocations = planOldestDueAllocations(
      [...authorityByTripId.values(), ...receivableState.documentAuthorities, ...receivableState.serviceFeeAuthorities],
      outstandingByTargetKey,
      input.receivedAmount,
    );
  }

  const allocatedTotal = allocations.reduce((sum, allocation) => sum + allocation.amount, 0);
  const unappliedAmount = Math.max(0, input.receivedAmount - allocatedTotal);

  const [receipt] = await executor.insert(s.paymentReceipts).values({
    receiptId: input.receiptId,
    customerId: input.customerId,
    receivedAmount: String(input.receivedAmount),
    allocatedTotal: String(allocatedTotal),
    unappliedAmount: String(unappliedAmount),
    allocationMethod: input.allocationMethod,
    requestHash: input.requestHash,
    treasuryAccountId: input.treasury.treasuryAccountId,
    valueDate: input.treasury.valueDate,
    physicalReference: input.treasury.physicalReference,
    paymentContractVersion: input.treasury.paymentContractVersion,
    createdBy: input.allocatedBy,
  }).returning({ id: s.paymentReceipts.id });

  const ledgerCredits: CustomerPaymentLedgerRowInput[] = [];
  if (allocations.length > 0) {
    await executor.insert(s.paymentAllocations).values(allocations.map((allocation, index) => ({
      receiptId: input.receiptId,
      paymentReceiptId: receipt.id,
      allocationOrder: index + 1,
      customerId: input.customerId,
      billingDocumentId: allocation.billingDocumentId,
      sourceTripId: allocation.sourceTripId,
      targetType: allocation.targetType,
      targetId: allocation.targetId,
      amount: String(allocation.amount),
      originalDueDateSnapshot: allocation.originalDueDate,
      processingDueDateSnapshot: allocation.processingDueDate,
      issueTimestampSnapshot: new Date(allocation.issueTimestamp),
      allocationMethod: input.allocationMethod,
      allocatedBy: input.allocatedBy,
    })));

    for (const allocation of allocations) {
      const docAnchored = allocation.sourceTripId == null && allocation.targetType === 'BILLING_DOCUMENT';
      // SIL-1488 — a fee-targeted payment anchors its journal row on the fee
      // id (the same anchor the SERVICE_FEE authority and the snapshot's
      // group net read), never txnId 0 (the unapplied-cash marker).
      const feeAnchored = allocation.sourceTripId == null && allocation.targetType === 'SERVICE_FEE';
      const feeLabel = feeAnchored ? receivableState.tripCodeByFeeId.get(allocation.targetId) || '' : '';
      const tripLabel = allocation.sourceTripId != null ? tripCodeById.get(allocation.sourceTripId) || '' : '';
      // SIL-1361 (FIN-05) — "giữ tham chiếu hóa đơn": a payment against a
      // billed obligation keeps its invoice reference on the journal row. A
      // bill with no resolvable trip anchors the row on the document itself
      // (the GBN/GBN-ADJ ledger convention, txnId = document id) — never
      // txnId 0, which the ledger law reads as unapplied cash.
      const invoiceRef = allocation.targetType === 'BILLING_DOCUMENT' && allocation.billingDocumentId != null
        ? ` — Giấy báo nợ #${allocation.billingDocumentId}`
        : '';
      ledgerCredits.push({
        txnId: feeAnchored || docAnchored ? allocation.targetId : allocation.sourceTripId ?? 0,
        receiptId: input.receiptId,
        credit: allocation.amount,
        note: docAnchored
          ? `Thanh toán Giấy báo nợ #${allocation.targetId}`
          : feeAnchored
            ? (feeLabel ? `Thanh toán phí chi hộ chuyến ${feeLabel}` : 'Thanh toán phí chi hộ')
            : `${tripLabel ? `Thanh toán chuyến ${tripLabel}` : 'Thanh toán chuyến'}${invoiceRef}`,
      });
    }
  }

  if (unappliedAmount > 0) {
    // FIN 09 (SIL-1488) — "chưa phân bổ", never "thanh toán thừa": the receipt
    // money is not an overpayment, it just has no allocation yet (the debt may
    // still stand — SIL-1361 keeps unapplied cash out of FIFO netting). This
    // note renders verbatim into the statement UI/PDF/XLSX.
    ledgerCredits.push({
      txnId: 0,
      receiptId: input.receiptId,
      credit: unappliedAmount,
      note: 'Thanh toán chưa phân bổ — chờ phân bổ vào công nợ',
    });
  }

  if (ledgerCredits.length > 0) {
    let runningBalance = await LedgerService.getBalanceTx(executor, 'CUSTOMER', input.customerId);
    await executor.insert(s.ledger).values(ledgerCredits.map((entry) => {
      runningBalance -= entry.credit;
      return {
        txnType: TxnType.PAYMENT_RECEIVED,
        txnId: entry.txnId,
        receiptId: entry.receiptId,
        entityType: 'CUSTOMER' as const,
        entityId: input.customerId,
        debit: '0',
        credit: String(entry.credit),
        balance: String(runningBalance),
        note: entry.note,
      };
    }));
  }

  return { ...(await loadPaymentReceiptResultTx(executor, receipt.id)), created: true };
}

export async function requestPaymentReceiptGovernance(input: {
  payment: PaymentReceiptInput;
  makerId: number;
  makerRole: string;
  transaction?: Tx;
}): Promise<GovernanceActionRow> {
  assertCanMakeGovernanceAction('PAYMENT_RECEIPT', input.makerRole);
  const execute = async (tx: Tx) => {
    const requestedAt = new Date();
    const treasury = await resolveTreasuryPaymentContract(tx, input.payment, requestedAt);
    const normalized = normalizePaymentReceiptInput({
      ...input.payment,
      allocatedBy: input.makerId,
    }, treasury);
    await acquireAdvisoryLock(tx, lockKeys.paymentReceipt(normalized.receiptId));
    const [existingReceipt] = await tx.select({
      id: s.paymentReceipts.id,
      customerId: s.paymentReceipts.customerId,
      requestHash: s.paymentReceipts.requestHash,
      receivedAmount: s.paymentReceipts.receivedAmount,
      createdAt: s.paymentReceipts.createdAt,
    })
      .from(s.paymentReceipts)
      .where(eq(s.paymentReceipts.receiptId, normalized.receiptId))
      .limit(1);
    if (existingReceipt) {
      // SIL-1445 — an identical re-submit is a REPLAY, not a conflict: fall
      // through so the apply step replays it idempotently (created:false) and
      // the response "trả kết quả đã ghi nhận và chỉ rõ phiếu cũ". A different
      // content under the same code must be reconciled (đối chiếu) first.
      if (!isIdenticalPaymentReceipt(existingReceipt, normalized)) {
        throw new ApiError(
          409,
          paymentReceiptConflictMessage(normalized.receiptId, existingReceipt),
          `receipt_id=${normalized.receiptId}`,
        );
      }
    } else if (await getLegacyReceiptConflict(tx, normalized.receiptId)) {
      throw new ApiError(
        409,
        paymentReceiptLegacyMessage(normalized.receiptId, await getLegacyReceiptSummary(tx, normalized.receiptId)),
        `receipt_id=${normalized.receiptId}`,
      );
    }

    await LedgerService.lockEntity(tx, 'CUSTOMER', normalized.customerId);
    await assertActiveCustomerTx(tx, normalized.customerId);
    const currentBalance = await LedgerService.getBalanceTx(tx, 'CUSTOMER', normalized.customerId);
    const currentVersion = await getLatestCustomerLedgerVersionTx(tx, normalized.customerId);

    return buildGovernanceAction({
      subjectType: 'PAYMENT_RECEIPT',
      subjectId: null,
      subjectKey: buildPaymentReceiptSubjectKey(normalized),
      actionKind: 'PAYMENT_RECEIPT',
      reason: buildPaymentReceiptReason(normalized.receiptId),
      originalVersion: currentVersion,
      beforeSnapshot: {
        customerId: normalized.customerId,
        currentBalance,
        currentVersion,
      },
      afterSnapshot: {
        customerId: normalized.customerId,
        receiptId: normalized.receiptId,
        amount: normalized.receivedAmount,
        payments: normalized.payments,
        allocationMethod: normalized.allocationMethod,
        unappliedOnly: normalized.unappliedOnly,
        allocatedBy: normalized.allocatedBy,
        requestHash: normalized.requestHash,
        treasuryAccountId: treasury.treasuryAccountId,
        valueDate: treasury.valueDate,
        physicalReference: treasury.physicalReference,
        paymentContractVersion: treasury.paymentContractVersion,
      },
      deltaSnapshot: {
        customerBalanceDelta: -normalized.receivedAmount,
      },
      makerId: input.makerId,
      makerRole: input.makerRole,
      createdAt: requestedAt,
      updatedAt: requestedAt,
    });
  };

  return runInTx(input.transaction, execute);
}

export async function applyPaymentReceiptGovernanceAction(
  tx: Tx,
  action: GovernanceActionRow,
) {
  if (action.actionKind !== 'PAYMENT_RECEIPT' || action.subjectType !== 'PAYMENT_RECEIPT') {
    throw new ApiError(409, 'Loại yêu cầu không thuộc ghi nhận phiếu thu');
  }

  const afterSnapshot = action.afterSnapshot as Record<string, unknown> | null;
  const customerId = Number(afterSnapshot?.customerId);
  const receiptId = typeof afterSnapshot?.receiptId === 'string' ? afterSnapshot.receiptId : '';
  const amount = Number(afterSnapshot?.amount);
  const payments = Array.isArray(afterSnapshot?.payments)
    ? afterSnapshot.payments.map((payment) => ({
      tripId: Number((payment as Record<string, unknown>).tripId),
      amount: Number((payment as Record<string, unknown>).amount),
    }))
    : undefined;
  const allocatedBy = afterSnapshot?.allocatedBy == null ? null : Number(afterSnapshot.allocatedBy);

  if (!Number.isInteger(customerId) || customerId <= 0 || !receiptId || !Number.isFinite(amount)) {
    throw new ApiError(409, 'Yêu cầu phiếu thu không có dữ liệu áp dụng hợp lệ');
  }

  await LedgerService.lockEntity(tx, 'CUSTOMER', customerId);
  const currentVersion = await getLatestCustomerLedgerVersionTx(tx, customerId);
  if (currentVersion !== action.originalVersion) {
    throw new ApiError(409, 'Công nợ khách hàng đã thay đổi; yêu cầu này không thể áp dụng');
  }

  const treasury = await resolveTreasuryPaymentContract(tx, {
    treasuryAccountId: afterSnapshot?.treasuryAccountId == null
      ? null
      : Number(afterSnapshot.treasuryAccountId),
    valueDate: typeof afterSnapshot?.valueDate === 'string' ? afterSnapshot.valueDate : null,
    physicalReference: typeof afterSnapshot?.physicalReference === 'string'
      ? afterSnapshot.physicalReference
      : null,
  }, action.createdAt);
  const snapshottedContractVersion = Number(afterSnapshot?.paymentContractVersion ?? 1);
  if (snapshottedContractVersion !== treasury.paymentContractVersion) {
    throw new ApiError(409, 'Phiên bản hợp đồng thanh toán không còn phù hợp với thời điểm chuyển đổi kho quỹ');
  }

  const persisted = await createOrReplayPaymentReceiptTx(tx, normalizePaymentReceiptInput({
    customerId,
    receiptId,
    amount,
    payments,
    allocatedBy,
    unappliedOnly: afterSnapshot?.unappliedOnly === true,
  }, treasury));

  let treasuryMovementId: number | null = null;
  if (
    persisted.created
    && treasury.paymentContractVersion >= 2
    && treasury.treasuryAccountId
    && treasury.valueDate
    && treasury.physicalReference
  ) {
    const movement = await insertTreasuryMovement(tx, {
      treasuryAccountId: treasury.treasuryAccountId,
      direction: 'IN',
      amount,
      valueDate: treasury.valueDate,
      physicalReference: treasury.physicalReference,
      paymentContractVersion: treasury.paymentContractVersion,
      paymentReceiptId: persisted.id,
      sourceVersion: persisted.version,
      externalReference: receiptId,
      createdBy: action.makerId,
    });
    treasuryMovementId = movement.id;
  }

  const [firstLedgerRow] = await tx.select({ id: s.ledger.id })
    .from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'CUSTOMER'),
      eq(s.ledger.entityId, customerId),
      eq(s.ledger.txnType, TxnType.PAYMENT_RECEIVED),
      eq(s.ledger.receiptId, receiptId),
    ))
    .orderBy(asc(s.ledger.id))
    .limit(1);

  return {
    ledgerEntryId: firstLedgerRow?.id ?? null,
    applicationResult: {
      paymentReceiptId: persisted.id,
      receiptId: persisted.receiptId,
      customerId: persisted.customerId,
      allocatedTotal: persisted.allocatedTotal,
      unappliedAmount: persisted.unappliedAmount,
      treasuryMovementId,
      paymentContractVersion: treasury.paymentContractVersion,
      created: persisted.created,
    },
  };
}

export async function requestPaymentRefundGovernance(
  input: PaymentRefundRequest & { transaction?: Tx },
): Promise<GovernanceActionRow> {
  assertCanMakeGovernanceAction('PAYMENT_REFUND', input.makerRole);
  const paymentReceiptId = Number(input.paymentReceiptId);
  const amount = Number(input.amount);
  const reason = input.reason.trim();
  if (!Number.isInteger(paymentReceiptId) || paymentReceiptId < 1) {
    throw new ApiError(400, 'paymentReceiptId không hợp lệ');
  }
  assertPositiveWholeAmount(amount, 'amount');
  if (!reason) {
    throw new ApiError(400, 'Lý do hoàn tiền là bắt buộc');
  }

  const execute = async (tx: Tx) => {
    // 2026-09-11 (governance_actions dropped): the parked-request unique index
    // is gone, so refund flows serialize on a per-receipt advisory lock — a
    // concurrent refund re-reads fresh unappliedAmount/version instead of
    // passing on a stale snapshot. Double-refund protection itself is the
    // apply-time receipt version CAS in applyPaymentRefundGovernanceAction.
    await acquireAdvisoryLock(tx, lockKeys.paymentRefund(paymentReceiptId));

    const [receipt] = await tx.select().from(s.paymentReceipts)
      .where(eq(s.paymentReceipts.id, paymentReceiptId))
      .limit(1)
      .for('update');
    if (!receipt) throw new ApiError(404, 'Phiếu thu không tồn tại');
    const [expenseVoucher] = await tx.select({ id: s.expenseCashVouchers.id }).from(s.expenseCashVouchers)
      .where(and(eq(s.expenseCashVouchers.paymentReceiptId, receipt.id), eq(s.expenseCashVouchers.status, 'RECORDED'))).limit(1);
    if (expenseVoucher) throw new ApiError(409, 'Phiếu thu có phân bổ chi phí; dùng Hoàn tác tại lịch sử phiếu chi phí để cập nhật đúng từng khoản.');
    if (amount > Number(receipt.unappliedAmount)) {
      throw new ApiError(409, 'Số tiền hoàn vượt quá khoản chưa phân bổ của phiếu thu');
    }

    const [treasuryMovement] = await tx.select().from(s.treasuryMovements)
      .where(and(
        eq(s.treasuryMovements.paymentReceiptId, receipt.id),
        eq(s.treasuryMovements.direction, 'IN'),
        eq(s.treasuryMovements.status, 'POSTED'),
        isNull(s.treasuryMovements.reversalOfId),
      ))
      .limit(1)
      .for('update');
    if (receipt.paymentContractVersion >= 2 && !treasuryMovement) {
      throw new ApiError(409, 'Phiếu thu chưa có giao dịch kho quỹ gốc để hoàn tiền');
    }

    return buildGovernanceAction({
      subjectType: 'PAYMENT_REFUND',
      subjectId: receipt.id,
      subjectKey: `payment-receipt:${receipt.id}:refund:v${receipt.version}`,
      actionKind: 'PAYMENT_REFUND',
      status: 'READY',
      reason,
      originalVersion: receipt.version,
      beforeSnapshot: {
        paymentReceiptId: receipt.id,
        receiptId: receipt.receiptId,
        customerId: receipt.customerId,
        receivedAmount: Number(receipt.receivedAmount),
        allocatedTotal: Number(receipt.allocatedTotal),
        unappliedAmount: Number(receipt.unappliedAmount),
        refundedAmount: Number(receipt.refundedAmount),
        version: receipt.version,
        treasuryMovementId: treasuryMovement?.id ?? null,
        treasuryMovementSourceVersion: treasuryMovement?.sourceVersion ?? null,
      },
      afterSnapshot: {
        paymentReceiptId: receipt.id,
        receiptId: receipt.receiptId,
        customerId: receipt.customerId,
        amount,
        reason,
        treasuryMovementId: treasuryMovement?.id ?? null,
      },
      deltaSnapshot: {
        unappliedAmountDelta: -amount,
        refundedAmountDelta: amount,
        customerBalanceDelta: amount,
      },
      makerId: input.makerId,
      makerRole: input.makerRole,
    });
  };

  return runInTx(input.transaction, execute);
}

export async function applyPaymentRefundGovernanceAction(
  tx: Tx,
  action: GovernanceActionRow,
) {
  if (action.actionKind !== 'PAYMENT_REFUND' || action.subjectType !== 'PAYMENT_REFUND') {
    throw new ApiError(409, 'Loại yêu cầu không thuộc hoàn tiền phiếu thu');
  }
  const afterSnapshot = action.afterSnapshot as Record<string, unknown> | null;
  const paymentReceiptId = Number(afterSnapshot?.paymentReceiptId);
  const amount = Number(afterSnapshot?.amount);
  const reason = typeof afterSnapshot?.reason === 'string' ? afterSnapshot.reason.trim() : '';
  const treasuryMovementId = afterSnapshot?.treasuryMovementId == null
    ? null
    : Number(afterSnapshot.treasuryMovementId);
  if (!Number.isInteger(paymentReceiptId) || paymentReceiptId < 1 || !reason) {
    throw new ApiError(409, 'Yêu cầu hoàn tiền không có dữ liệu áp dụng hợp lệ');
  }
  assertPositiveWholeAmount(amount, 'amount');
  if (action.approverId == null) {
    throw new ApiError(409, 'Lệnh hoàn tiền chưa xác định được người thực hiện');
  }

  const [receipt] = await tx.select().from(s.paymentReceipts)
    .where(eq(s.paymentReceipts.id, paymentReceiptId))
    .limit(1)
    .for('update');
  if (!receipt) throw new ApiError(404, 'Phiếu thu không tồn tại');
  if (receipt.version !== action.originalVersion) {
    throw new ApiError(409, 'Phiếu thu đã thay đổi; yêu cầu hoàn tiền không thể áp dụng');
  }
  if (amount > Number(receipt.unappliedAmount)) {
    throw new ApiError(409, 'Số tiền hoàn vượt quá khoản chưa phân bổ hiện tại');
  }

  const ledgerEntry = await LedgerService.postEntry(tx, {
    txnType: TxnType.ADJUSTMENT,
    txnId: receipt.id,
    receiptId: `REFUND-${receipt.receiptId}-${action.id}`.slice(0, 100),
    entityType: 'CUSTOMER',
    entityId: receipt.customerId,
    debit: amount,
    credit: 0,
    note: `Hoàn tiền chưa phân bổ phiếu thu ${receipt.receiptId}: ${reason}`,
  });

  const [refund] = await tx.insert(s.paymentRefunds).values({
    paymentReceiptId: receipt.id,
    amount: String(amount),
    reason,
    createdBy: action.makerId,
    approvedBy: action.approverId,
    ledgerEntryId: ledgerEntry.id,
  }).returning();

  const [updatedReceipt] = await tx.update(s.paymentReceipts).set({
    unappliedAmount: sql`${s.paymentReceipts.unappliedAmount} - ${amount}`,
    refundedAmount: sql`${s.paymentReceipts.refundedAmount} + ${amount}`,
    version: sql`${s.paymentReceipts.version} + 1`,
  }).where(and(
    eq(s.paymentReceipts.id, receipt.id),
    eq(s.paymentReceipts.version, action.originalVersion),
  )).returning();
  if (!updatedReceipt) {
    throw new ApiError(409, 'Phiếu thu đã thay đổi; yêu cầu hoàn tiền không thể áp dụng');
  }

  let refundTreasuryMovementId: number | null = null;
  if (receipt.paymentContractVersion >= 2) {
    if (!Number.isInteger(treasuryMovementId) || treasuryMovementId! < 1) {
      throw new ApiError(409, 'Yêu cầu hoàn tiền thiếu liên kết giao dịch kho quỹ gốc');
    }
    const movement = await appendTreasuryReversal(tx, {
      originalMovementId: treasuryMovementId!,
      amount,
      valueDate: new Date().toISOString().slice(0, 10),
      sourceVersion: updatedReceipt.version,
      physicalReference: `REFUND:${receipt.id}:V${updatedReceipt.version}`,
      createdBy: action.makerId,
      ledgerEntryId: ledgerEntry.id,
    });
    refundTreasuryMovementId = movement.id;
  }

  return {
    ledgerEntryId: ledgerEntry.id,
    applicationResult: {
      paymentRefundId: refund.id,
      paymentReceiptId: receipt.id,
      receiptId: receipt.receiptId,
      customerId: receipt.customerId,
      amount,
      unappliedAmount: Number(updatedReceipt.unappliedAmount),
      refundedAmount: Number(updatedReceipt.refundedAmount),
      version: updatedReceipt.version,
      treasuryMovementId: refundTreasuryMovementId,
    },
  };
}

/** Shared receipt authority for direct UI and transaction-composed expense commands. */
export async function recordPaymentReceiptTx(executor: Executor, input: PaymentReceiptInput): Promise<PersistedPaymentReceiptResult> {
  const treasury = await resolveTreasuryPaymentContract(executor, input, new Date());
  const result = await createOrReplayPaymentReceiptTx(executor, normalizePaymentReceiptInput(input, treasury));
  // SIL-1445 — a replayed receipt keeps its single treasury movement: only a
  // freshly created receipt posts one.
  if (result.created && treasury.treasuryAccountId && treasury.valueDate && treasury.physicalReference) {
    if (!input.allocatedBy) throw new ApiError(400, 'Thiếu người ghi nhận phiếu thu.');
    await insertTreasuryMovement(executor, { treasuryAccountId: treasury.treasuryAccountId, direction: 'IN',
      amount: result.receivedAmount, valueDate: treasury.valueDate, physicalReference: treasury.physicalReference,
      paymentContractVersion: treasury.paymentContractVersion, paymentReceiptId: result.id, sourceVersion: result.version,
      externalReference: result.receiptId, createdBy: input.allocatedBy });
  }
  return result;
}

export async function recordPaymentReceipt(
  input: PaymentReceiptInput,
): Promise<PersistedPaymentReceiptResult> {
  return db.transaction((tx) => recordPaymentReceiptTx(tx, input));
}

export async function recordPaymentReceiptIdempotent(args: {
  input: PaymentReceiptInput;
  idempotencyKey: string | undefined;
  createdBy?: number | null;
}): Promise<PaymentReceiptMutationResult> {
  const { result, replayed } = await runIdempotent<PersistedPaymentReceiptResult>({
    endpoint: IDEMPOTENCY_ENDPOINTS.PAYMENTS_RECEIVE,
    idempotencyKey: args.idempotencyKey,
    payload: receiptCommandIdentity(args.input),
    createdBy: args.createdBy ?? null,
    entityType: 'payment_receipt',
    replayResult: async (snapshot, tx) => {
      const saved = snapshot as { id: number; applicationResult?: { paymentReceiptId?: number } };
      return { ...(await loadPaymentReceiptResultTx(tx, saved.applicationResult?.paymentReceiptId ?? saved.id)), created: false };
    },
    create: async (tx) => recordPaymentReceiptTx(tx, { ...args.input, allocatedBy: args.createdBy ?? args.input.allocatedBy }),
    load: async (entityId, tx) => ({
      ...(await loadPaymentReceiptResultTx(tx, entityId)),
      created: false,
    }),
  });

  return {
    result: toPublicPaymentReceiptResult(result),
    replayed: replayed || !result.created,
  };
}

export async function listAllocationsForReceipt(receiptId: string) {
  return db.select().from(s.paymentAllocations)
    .where(eq(s.paymentAllocations.receiptId, receiptId))
    .orderBy(asc(s.paymentAllocations.allocationOrder), asc(s.paymentAllocations.id));
}
