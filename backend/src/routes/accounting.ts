// Accounting routes — card 20260921_18 invoice tracking.
//
// Mutations are office-staff only (requireRoles); reads are additionally
// bridged for CUS by the route-scoped casbin allowance (read-only, enforced
// server-side per card AC1).

import { Router } from 'express';
import { z } from 'zod';
import { Role } from '@tingting/shared';
import type { Request, Response } from 'express';
import {
  invoiceTrackingCreateSchema,
  invoiceTrackingPatchSchema,
} from '@tingting/shared';
import { getUser } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { ApiError } from '../errors';
import { IDEMPOTENCY_ENDPOINTS } from '../services/idempotency.service';
import {
  createInvoiceTracking,
  deleteInvoiceTracking,
  listInvoiceTracking,
  updateInvoiceTracking,
} from '../services/invoice-tracking.service';
import {
  convertReceiptTrackingRow,
  listReceiptTracking,
} from '../services/receipt-tracking.service';
import { requireRoles } from '../middleware/casbin';
import { runIdempotent } from '../services/idempotency.service';
import { declareMaterialWrite } from '../middleware/material-write';
import { parseRangeDate } from '../lib/range-date';

function parseId(value: string | string[] | undefined, label = 'ID'): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, label + ' không hợp lệ');
  return id;
}

function requireIdempotencyKey(req: Request): string {
  const key = req.header('Idempotency-Key');
  if (!key) throw new ApiError(400, 'Thiếu Idempotency-Key');
  return key;
}

const accountingRoutes = Router()

const OFFICE_ROLES = requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT);

accountingRoutes.get('/invoice-tracking', asyncHandler(async (req: Request, res: Response) => {
  const from = parseRangeDate(req.query.from, businessDate());
  const to = parseRangeDate(req.query.to, businessDate());
  // SIL-762: `includeHidden=1` (Lưu và Ẩn trace) adds back the rows hidden
  // behind "Không lấy hóa đơn". Office-staff only — the CUS read bridge must
  // not surface the internal hide workflow, so non-office callers silently
  // get the working list (never a 403 on a read path).
  const requestedHidden = req.query.includeHidden === '1' || req.query.includeHidden === 'true';
  const office = [Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT].includes(getUser(req).role as Role);
  const includeHidden = requestedHidden && office;
  const { rows, totals } = await listInvoiceTracking(from, to, { includeHidden });
  res.json({ rows, totals });
}));

function businessDate(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}


accountingRoutes.post('/invoice-tracking', declareMaterialWrite('accounting.invoice-tracking.create', { method: 'POST', path: '/api/accounting/invoice-tracking' }),  OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = invoiceTrackingCreateSchema.parse(req.body);
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.INVOICE_TRACKING_CREATE,
    idempotencyKey: requireIdempotencyKey(req),
    payload: { ...parsed, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 201,
    create: (tx) => createInvoiceTracking(user.userId, parsed, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

accountingRoutes.patch('/invoice-tracking/:id', declareMaterialWrite('accounting.invoice-tracking.update', { method: 'PATCH', path: '/api/accounting/invoice-tracking/:id' }),  OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const id = parseId(req.params.id);
  const parsed = invoiceTrackingPatchSchema.parse(req.body);
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.INVOICE_TRACKING_UPDATE,
    idempotencyKey: requireIdempotencyKey(req),
    payload: { id, patch: parsed, userId: user.userId },
    createdBy: user.userId,
    create: (tx) => updateInvoiceTracking(user.userId, id, parsed, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

accountingRoutes.delete('/invoice-tracking/:id', declareMaterialWrite('accounting.invoice-tracking.delete', { method: 'DELETE', path: '/api/accounting/invoice-tracking/:id' }),  OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const id = parseId(req.params.id);
  // Q10 (card 20260922_78): mandatory free-text reason; soft-voids the
  // tracker row and its mirrored fee row with actor + timestamp.
  const reason = z.object({ reason: z.string().trim().min(1, 'Lý do xóa là bắt buộc.').max(500) })
    .parse((req.body ?? {})).reason;
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.INVOICE_TRACKING_DELETE,
    idempotencyKey: requireIdempotencyKey(req),
    payload: { id, userId: user.userId, reason },
    createdBy: user.userId,
    create: async (tx) => {
      await deleteInvoiceTracking(user.userId, id, reason, tx);
      return { success: true };
    },
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

// ── CR12-04 (SIL-1465) — Theo dõi Phiếu thu ─────────────────────────────────
// Read: every is_receipt=true cost row across the four stores (+ driver rows
// whose evidence_kind='RECEIPT' IS the declaration). Write: the [Đổi sang
// Hóa đơn] conversion — one in-place invoice overwrite behind the V17 guard.

const receiptTrackingConvertSchema = z.object({
  sourceKind: z.enum(['OPS', 'TRIP', 'EXPENSE', 'DRIVER']),
  sourceId: z.number().int().positive(),
  invoiceNumber: z.string().trim().min(1).max(100),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  note: z.string().max(500).nullable(),
}).strict();

accountingRoutes.get('/receipt-tracking', OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' && req.query.status !== ''
    ? z.enum(['CHO_DOI', 'DA_DOI']).parse(req.query.status)
    : undefined;
  const result = await listReceiptTracking({
    from: typeof req.query.from === 'string' && req.query.from !== '' ? req.query.from : undefined,
    to: typeof req.query.to === 'string' && req.query.to !== '' ? req.query.to : undefined,
    status,
    customerId: req.query.customerId != null && req.query.customerId !== ''
      ? parseId(String(req.query.customerId), 'Khách hàng')
      : undefined,
    q: typeof req.query.q === 'string' && req.query.q.trim() !== '' ? req.query.q : undefined,
  });
  res.json(result);
}));

accountingRoutes.put('/receipt-tracking/convert', declareMaterialWrite('accounting.receipt-tracking.convert', { method: 'PUT', path: '/api/accounting/receipt-tracking/convert' }),  OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = receiptTrackingConvertSchema.parse(req.body);
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.RECEIPT_TRACKING_CONVERT,
    idempotencyKey: requireIdempotencyKey(req),
    payload: { ...parsed, userId: user.userId },
    createdBy: user.userId,
    create: (tx) => convertReceiptTrackingRow(tx, user.userId, parsed),
  });
  res.status(outcome.statusCode).json({ row: outcome.result });
}));

export default accountingRoutes;
