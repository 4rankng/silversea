// Receipt-tracking API client — SIL-1465 (CR-012 CR12-04, THEO DÕI PHIẾU THU).
//
// Thin helpers over the shared `api` wrapper for /accounting/receipt-tracking,
// mirroring the invoiceTrackingClient.ts idiom. The convert write carries an
// Idempotency-Key header like every other accounting write (runIdempotent).

import { api } from '../lib/api';

import { randomId } from "../lib/random-id";
/** Which write lane a tracked row came from — mirrors the entries sourceKind. */
export type ReceiptTrackingSourceKind = 'OPS' | 'TRIP' | 'EXPENSE' | 'DRIVER';

export interface ReceiptTrackingRow {
  sourceKind: ReceiptTrackingSourceKind;
  sourceId: number;
  /** The lane's expense day (ISO), null when the lane records none. */
  spentAt: string | null;
  customerName: string | null;
  customerShortName: string | null;
  billBooking: string | null;
  containerNo: string | null;
  feeLabel: string;
  amount: number;
  /** The typed phiếu-thu number; empty (null) rows sit in "Chờ đổi HĐ". */
  receiptNumber: string | null;
  payerName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  /** CHO_DOI = chờ đổi hóa đơn, DA_DOI = đã đổi hóa đơn (V17 duplicate law
   *  guards the convert server-side). */
  status: 'CHO_DOI' | 'DA_DOI';
  updatedAt: string;
}

export interface ReceiptTrackingGrand {
  count: number;
  amount: number;
  choDoiCount: number;
  daDoiCount: number;
}

export interface ReceiptTrackingListResponse {
  rows: ReceiptTrackingRow[];
  grand: ReceiptTrackingGrand;
}

export interface ReceiptTrackingFilters {
  from: string;
  to: string;
  /** 'CHO_DOI' | 'DA_DOI' | '' (= tất cả). */
  status?: string;
  customerId?: string;
  /** Free text over Bill / Cont / Số phiếu thu. */
  q?: string;
}

export async function listReceiptTracking(filters: ReceiptTrackingFilters): Promise<ReceiptTrackingListResponse> {
  const query = new URLSearchParams({ from: filters.from, to: filters.to });
  if (filters.status) query.set('status', filters.status);
  if (filters.customerId) query.set('customerId', filters.customerId);
  if (filters.q) query.set('q', filters.q);
  return api.get<ReceiptTrackingListResponse>(`/accounting/receipt-tracking?${query.toString()}`);
}

export interface ReceiptTrackingConvertInput {
  sourceKind: ReceiptTrackingSourceKind;
  sourceId: number;
  /** Số hóa đơn chính thức — required on the wire (V17: duplicate per invoice
   *  refuses with 409 + Vietnamese message, surfaced inline by the dialog). */
  invoiceNumber: string;
  invoiceDate: string | null;
  note: string | null;
}

export async function convertReceiptTracking(body: ReceiptTrackingConvertInput, idempotencyKey: string = randomId()): Promise<ReceiptTrackingRow> {
  return api.put<ReceiptTrackingRow>('/accounting/receipt-tracking/convert', body, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}
