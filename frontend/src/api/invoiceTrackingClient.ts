// Invoice-tracking API client — card 20260921_18 (THEO DÕI HÓA ĐƠN KẾT HỢP).
//
// Thin helpers over the shared `api` wrapper for /accounting/invoice-tracking,
// mirroring the shipmentClient.ts idiom. Writes carry an Idempotency-Key
// header — the backend routes require it (runIdempotent, per-endpoint keys).

import { api } from '../lib/api';
import { randomId } from "../lib/random-id";
import {
  type InvoiceTrackingCreateInput,
  type InvoiceTrackingPatchInput,
  type InvoiceTrackingRow,
} from '@tingting/shared';

export interface InvoiceTrackingTotals {
  invoice: number;
  paid: number;
  difference: number;
  /** Card 2026-10-05_384 — Σ COM over the returned rows, independent of the
   *  three above. The board recomputes it client-side for the FILTERED set, so
   *  the strip agrees with what is on screen; this field is the server total. */
  com: number;
}

export interface InvoiceTrackingListResponse {
  rows: InvoiceTrackingRow[];
  totals: InvoiceTrackingTotals;
}

export async function listInvoiceTracking(from: string, to: string, opts: { includeHidden?: boolean } = {}): Promise<InvoiceTrackingListResponse> {
  // SIL-762: `includeHidden` pulls the "Không lấy hóa đơn" (Lưu và Ẩn) rows
  // back onto the board — the trace stays queryable, never lost.
  const hidden = opts.includeHidden ? '&includeHidden=1' : '';
  return api.get<InvoiceTrackingListResponse>(`/accounting/invoice-tracking?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${hidden}`);
}

export async function createInvoiceTracking(body: InvoiceTrackingCreateInput, idempotencyKey: string = randomId()): Promise<InvoiceTrackingRow> {
  return api.post<InvoiceTrackingRow>('/accounting/invoice-tracking', body, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}

export async function updateInvoiceTracking(id: number, body: InvoiceTrackingPatchInput, idempotencyKey: string = randomId()): Promise<InvoiceTrackingRow> {
  return api.patch<InvoiceTrackingRow>(`/accounting/invoice-tracking/${id}`, body, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}

export async function deleteInvoiceTracking(id: number, reason: string): Promise<void> {
  await api.delete(`/accounting/invoice-tracking/${id}`, {
    headers: { 'Idempotency-Key': randomId() },
    body: JSON.stringify({ reason }),
  });
}
