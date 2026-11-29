// SIL-1361 (FIN-05) — the customer statement's bill-charge projection and the
// charge-row de-dup that keeps ONE authority set across the summary, the
// receipt allocation and the monthly ledger. Pure pins (no app boot, no DB —
// the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TxnType } from '@tingting/shared';
import {
  buildDebitNoteChargeRows,
  isChargeRowCoveredByBilledAuthority,
  type DebitNoteChargeSource,
} from '../../services/receivable-doc-charge-rows';

const doc = (overrides: Partial<DebitNoteChargeSource> = {}): DebitNoteChargeSource => ({
  documentId: 13,
  customerId: 7,
  totalInclVat: 180_000,
  issuedAt: new Date('2026-11-28T09:00:00.000Z'),
  originalDueDate: '2026-12-05',
  processingDueDate: null,
  billRefs: ['QA-E2E-1128-28265'],
  ...overrides,
});

describe('buildDebitNoteChargeRows — mỗi Giấy báo nợ một dòng phát sinh, giữ tham chiếu hóa đơn', () => {
  it('one issued bill → one charge row with the bill reference on the note', () => {
    const [row] = buildDebitNoteChargeRows([doc()]);
    assert.ok(row);
    assert.equal(row.txnType, TxnType.DEBIT_NOTE);
    assert.equal(row.debit, '180000');
    assert.equal(row.credit, '0');
    assert.equal(row.entityType, 'CUSTOMER');
    assert.equal(row.entityId, 7);
    assert.equal(row.txnId, 13);
    // "giữ tham chiếu hóa đơn": document id + Số Bill/Booking on the row note.
    assert.match(row.note ?? '', /Giấy báo nợ #13/);
    assert.match(row.note ?? '', /QA-E2E-1128-28265/);
    // Synthetic rows never persist: negated document id, ordered by time.
    assert.ok(row.id < 0);
  });

  it('a zero-₫ bill contributes nothing to the monthly equation (zero-entry law)', () => {
    assert.deepEqual(buildDebitNoteChargeRows([doc({ totalInclVat: 0 })]), []);
  });

  it('every bill of the customer lands as its own row (the 180k + 0 group keeps its 180k)', () => {
    const rows = buildDebitNoteChargeRows([
      doc({ documentId: 13, totalInclVat: 180_000 }),
      doc({ documentId: 14, totalInclVat: 0 }),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.debit, '180000');
  });

  it('a bill without lots keeps its document reference, never a fabricated bill code', () => {
    const [row] = buildDebitNoteChargeRows([doc({ billRefs: [] })]);
    assert.equal(row!.note, 'Giấy báo nợ #13');
  });
});

describe('isChargeRowCoveredByBilledAuthority — bill-covered charges never double beside the bill row', () => {
  const trips = new Set([101, 102]);
  const expenses = new Set([55]);

  it('trip revenue of a billed trip is covered; of an unbilled trip is not', () => {
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.TRIP_REVENUE, txnId: 101, note: null }, trips, expenses), true);
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.TRIP_REVENUE, txnId: 999, note: null }, trips, expenses), false);
  });

  it('receipt rows are NEVER covered — they are the "trừ thu" side of the equation', () => {
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.PAYMENT_RECEIVED, txnId: 101, note: 'Thanh toán chuyến' }, trips, expenses), false);
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.PAYMENT_RECEIVED, txnId: 0, note: 'Thanh toán thừa' }, trips, expenses), false);
  });

  it('unlock reversals follow the trip; service fees follow the expense', () => {
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.UNLOCK_REVERSAL, txnId: 102, note: null }, trips, expenses), true);
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.SERVICE_FEE, txnId: 55, note: null }, trips, expenses), true);
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.SERVICE_FEE, txnId: 56, note: null }, trips, expenses), false);
  });

  it('trip AR adjustments are covered only with their (HĐ: authority marker', () => {
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.ADJUSTMENT, txnId: 101, note: 'Phụ thu (HĐ: HĐ-2026-11)' }, trips, expenses), true);
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.ADJUSTMENT, txnId: 101, note: 'Điều chỉnh tự do' }, trips, expenses), false);
  });

  it('GBN-ADJ document adjustments (txnId = document id) stay their own rows', () => {
    assert.equal(isChargeRowCoveredByBilledAuthority(
      { txnType: TxnType.ADJUSTMENT, txnId: 13, note: 'GBN-ADJ điều chỉnh' }, trips, expenses), false);
  });
});
