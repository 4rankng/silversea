// SIL-1361 (FIN-05) — the customer statement's charge-side projection of
// issued Giấy báo nợ documents. A bill closed from the cost lock posts its
// debt ONLY as a billing document (ADHOC frozen lines + debit_note_lots), so
// the monthly ledger used to show "zero charges" while the receipts drove it
// negative. This module materializes each issued bill as ONE statement row
// (txnType DEBIT_NOTE — a read-time projection, never a persisted posting)
// and names the charge rows a bill replaces, so the customer summary, the
// receipt allocation and the monthly statement read ONE authority set —
// "đồng bộ theo cùng bút toán".
import { TxnType } from '@tingting/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db';
import * as s from '../db/schema';
import { billOrBookNumberFor } from './cus-workspace-mapping.service';
import { isTripArAdjustmentRow } from './customer-receivable-authority.service';
import type { EnrichedLedgerRow } from './statement-shared.service';

export interface DebitNoteChargeSource {
  documentId: number;
  customerId: number;
  /** The bill's frozen charge (bill total incl. VAT). Its GBN-ADJ adjustment
   *  rows stay real ledger rows — folding only the base keeps the journal
   *  sum equal to the obligation's totalDebit without double counting. */
  totalInclVat: number;
  issuedAt: Date;
  originalDueDate: string | null;
  processingDueDate: string | null;
  /** Số Bill/Booking of the document's lots — "giữ tham chiếu hóa đơn". */
  billRefs: string[];
}

/**
 * One statement row per issued bill. A zero-₫ bill contributes nothing to
 * the monthly equation and is skipped (the ledger's own zero-entry law).
 * The row's `id` is the negated document id — synthetic rows never persist;
 * the running-balance projection orders rows by (timestamp, id).
 */
export function buildDebitNoteChargeRows(docs: DebitNoteChargeSource[]): EnrichedLedgerRow[] {
  const rows: EnrichedLedgerRow[] = [];
  for (const doc of docs) {
    if (doc.totalInclVat === 0) continue;
    rows.push({
      id: -doc.documentId,
      timestamp: doc.issuedAt,
      createdAt: doc.issuedAt,
      txnType: TxnType.DEBIT_NOTE,
      txnId: doc.documentId,
      receiptId: null,
      entityType: 'CUSTOMER',
      entityId: doc.customerId,
      debit: String(doc.totalInclVat),
      credit: '0',
      balance: '0',
      note: `Giấy báo nợ #${doc.documentId}${doc.billRefs.length > 0 ? ` · ${doc.billRefs.join(', ')}` : ''}`,
      originalDueDate: doc.originalDueDate,
      processingDueDate: doc.processingDueDate,
      paymentTermDaysApplied: null,
      paymentDatePolicyApplied: null,
      financialPostingId: null,
    });
  }
  return rows;
}

/**
 * The charge rows a bill replaces: a trip (or fee) already billed by an
 * issued Giấy báo nợ must not appear beside the bill's own charge row — the
 * same single-authority de-dup the receivable snapshot applies to its direct
 * groups. Receipt rows are NEVER covered: they are the "trừ thu" side of the
 * monthly equation regardless of which obligation they settle.
 */
export function isChargeRowCoveredByBilledAuthority(
  row: { txnType: string; txnId: number | null; note?: string | null },
  coveredTripIds: ReadonlySet<number>,
  coveredExpenseIds: ReadonlySet<number>,
): boolean {
  if (row.txnId == null) return false;
  if (row.txnType === TxnType.SERVICE_FEE) return coveredExpenseIds.has(row.txnId);
  if (row.txnType === TxnType.TRIP_REVENUE || row.txnType === TxnType.UNLOCK_REVERSAL) {
    return coveredTripIds.has(row.txnId);
  }
  if (row.txnType === TxnType.ADJUSTMENT) {
    return coveredTripIds.has(row.txnId) && isTripArAdjustmentRow(row.note ?? null);
  }
  return false;
}

/** Issued bills of one customer with their lots' Số Bill/Booking. */
export async function loadDebitNoteChargeSources(customerId: number): Promise<DebitNoteChargeSource[]> {
  const rows = await db.select({
    documentId: s.billingDocuments.id,
    customerId: s.billingDocuments.entityId,
    totalInclVat: s.billingDocuments.totalInclVat,
    issuedAt: s.billingDocuments.issuedAt,
    createdAt: s.billingDocuments.createdAt,
    originalDueDate: s.billingDocuments.originalDueDate,
    processingDueDate: s.billingDocuments.processingDueDate,
    tradeDirection: s.shipments.tradeDirection,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
  })
    .from(s.billingDocuments)
    .leftJoin(s.debitNoteLots, eq(s.debitNoteLots.documentId, s.billingDocuments.id))
    .leftJoin(s.shipments, eq(s.shipments.id, s.debitNoteLots.shipmentId))
    .where(and(
      eq(s.billingDocuments.entityType, 'CUSTOMER'),
      eq(s.billingDocuments.entityId, customerId),
      eq(s.billingDocuments.type, 'DEBIT_NOTE'),
      isNull(s.billingDocuments.deletedAt),
      sql`coalesce(${s.billingDocuments.debitNoteStatus}, 'DRAFT') not in ('DRAFT', 'CANCELED')`,
    ));
  const byDoc = new Map<number, DebitNoteChargeSource>();
  for (const row of rows) {
    const current = byDoc.get(row.documentId) ?? {
      documentId: row.documentId,
      customerId: row.customerId,
      totalInclVat: Number(row.totalInclVat ?? 0),
      issuedAt: row.issuedAt ?? row.createdAt,
      originalDueDate: row.originalDueDate,
      processingDueDate: row.processingDueDate,
      billRefs: [],
    };
    const billRef = row.tradeDirection != null
      ? billOrBookNumberFor(row.tradeDirection, row.blNumber, row.bookingRef)
      : null;
    if (billRef && !current.billRefs.includes(billRef)) current.billRefs.push(billRef);
    byDoc.set(row.documentId, current);
  }
  return [...byDoc.values()];
}
