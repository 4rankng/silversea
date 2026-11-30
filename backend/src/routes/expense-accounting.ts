import { correctAccountingExpense } from '../services/expense-accounting-correction.service';
import { listPhoiPhieuRows, listPhoiPhieuUnattachedTrips, listPhoiPhieuStk, createPhoiPhieuVoucher, getPhoiPhieuChiHo, updatePhoiPhieuMeta, updatePhoiPhieuAccountantNote, voidPhoiPhieuRow, getPhoiPhieuTienDuong, getPhoiPhieuReport, getPhoiPhieuPartyLots, setPhoiPhieuDeposit, getPhoiPhieuDeposit } from '../services/phoi-phieu-control.service';
import multer from 'multer';
import { attachAccountingExpensePhoto } from '../services/expense-accounting-photo.service';
import { ApiError } from '../errors';
import { Router } from 'express';
import { z } from 'zod';
import { expenseAccountingCreateSchema, expenseAccountingCreateBatchSchema, expenseAccountingUpdateSchema, expenseConfirmSchema, expenseDateSchema, expenseListQuerySchema, expenseSourceRefSchema, EXPENSE_SOURCE_KINDS } from '@tingting/shared';
import { asyncHandler } from '../middleware/asyncHandler';
import { getUser } from '../middleware/auth';
import { requireRoles } from '../middleware/casbin';
import { Role } from '@tingting/shared';
import { throwValidation } from '../lib/validation';
import { assignTruckAccountant, assignTruckAccountantsBatch, confirmAccountingExpenses, rejectAccountingExpense, rejectAccountingExpensesBatch, updateAccountingExpense, requireExpenseFinance } from '../services/expense-accounting-write.service';
import { createAccountingExpense } from '../services/expense-accounting-create.service';
import type { ExpenseAccountingSource } from '../services/expense-accounting-source.service';
import { getExpenseAccountingCatalog, getExpenseAccountingEntry, getExpenseAccountingReport, listExpenseAccountingEntries, listTruckAccountantAssignments } from '../services/expense-accounting-reads.service';
import { listExpenseAccountingWork } from '../services/expense-accounting-work.service';
import { listPhoiPhieuTruckAssignments } from '../services/phoi-phieu-control.service';
import { exportExpenseAccountingReport } from '../services/expense-accounting-export.service';
import { runIdempotent, IDEMPOTENCY_ENDPOINTS } from '../services/idempotency.service';
import { getRequestIdempotencyKey } from './utils/idempotency';
import { requireShipmentIdempotencyKey, runShipmentWrite, sendShipmentWrite } from './shipments/shipment-shared';

import expenseAccountingCashRoutes from './expense-accounting-cash';
import { declareNonMaterialWrite } from '../middleware/material-write';
import { declareMaterialWrite } from '../middleware/material-write';

const router = Router()

// ── Card 20260921_12: Bảng kiểm soát phơi phiếu / tiền đường ────────────────

const phoiPhieuQuerySchema = z.object({
  dateFrom: z.string().date().optional(),
  dateTo: z.string().date().optional(),
  status: z.string().max(20).optional(),
  search: z.string().trim().max(64).optional(),
  sortBy: z.enum(['grouped', 'date']).optional(),
  confirmation: z.enum(['CONFIRMED', 'UNCONFIRMED']).optional(),
});

const PHOI_PHIEU_ROLES = [Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT];

router.get('/phoi-phieu/rows', requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const query = parse(phoiPhieuQuerySchema, req.query);
  // SIL-974 (K10.54 §10.8.6) — the ngoài-chốt sidecar rides the same window:
  // read-only section under the board, hidden when the array comes back empty.
  const [items, unattachedTrips] = await Promise.all([
    listPhoiPhieuRows(query),
    listPhoiPhieuUnattachedTrips(query),
  ]);
  res.json({ items, unattachedTrips });
}));

router.get('/phoi-phieu/stk', requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (_req, res) => {
  res.json({ items: await listPhoiPhieuStk() });
}));

router.get('/phoi-phieu/report', requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const user = getUser(req);
  const query = parse(z.object({
    kind: z.enum(['THU', 'TRA']),
    dateFrom: z.string().date().optional(),
    dateTo: z.string().date().optional(),
    // Card 20260921_8 — scope defaults to the logged-in accountant's own
    // vehicles; ADMIN/MANAGER default ALL; explicit override wins.
    scope: z.enum(['SELF', 'ALL', 'UNASSIGNED']).optional(),
  }).strict(), req.query);
  const scope = query.scope ?? (user.role === Role.ACCOUNTANT ? 'SELF' : 'ALL');
  res.json(await getPhoiPhieuReport({
    kind: query.kind,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    ...(scope === 'SELF' ? { accountantId: user.userId }
      : scope === 'UNASSIGNED' ? { accountantId: null } : {}),
  }));
}));

// Card 191026160000 — drill-down of ONE summary row: the party's not-yet-paid
// lots in the same window, with the per-fee breakdown the batch phiếu issues
// against. Registered ahead of the `:tripId` routes — `report` is a literal.
router.get('/phoi-phieu/report/party-lots', requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const user = getUser(req);
  const query = parse(z.object({
    kind: z.enum(['THU', 'TRA']),
    // SIL-916 — party-less = the BATCH drill-down ("Lập phiếu thu" /
    // "Lập phiếu chi" over every party in the window); party = the per-party
    // drill-down the report's party row opens.
    party: z.string().trim().min(1).max(160).optional(),
    dateFrom: z.string().date().optional(),
    dateTo: z.string().date().optional(),
    scope: z.enum(['SELF', 'ALL', 'UNASSIGNED']).optional(),
  }).strict(), req.query);
  const scope = query.scope ?? (user.role === Role.ACCOUNTANT ? 'SELF' : 'ALL');
  res.json(await getPhoiPhieuPartyLots({
    kind: query.kind,
    party: query.party,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    ...(scope === 'SELF' ? { accountantId: user.userId }
      : scope === 'UNASSIGNED' ? { accountantId: null } : {}),
  }));
}));

// Card 20260921_8 — the assignment board data + the reassignment write.
router.get('/phoi-phieu/truck-assignments', requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (_req, res) => {
  res.json(await listPhoiPhieuTruckAssignments());
}));

router.put('/phoi-phieu/trucks/:truckId/accountant', declareMaterialWrite('expense-accounting.phoi-phieu.truck-assign', { method: 'PUT', path: '/api/expense-accounting/phoi-phieu/trucks/:truckId/accountant' }),  requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const user = getUser(req);
  const truckId = parse(idSchema, req.params.truckId);
  const input = parse(z.object({
    accountantId: z.number().int().positive().nullable(),
    expectedVersion: z.number().int().min(0),
  }).strict(), req.body);
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PHOI_PHIEU_TRUCK_ASSIGN,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { truckId, ...input, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 200,
    create: (tx) => assignTruckAccountant(
      tx, { userId: user.userId, role: user.role }, truckId, input.accountantId, input.expectedVersion,
    ),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.get('/phoi-phieu/:tripId/chi-ho', requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const tripId = parse(idSchema, req.params.tripId);
  const query = parse(z.object({ confirmation: z.enum(['CONFIRMED', 'UNCONFIRMED']).optional() }), req.query);
  res.json(await getPhoiPhieuChiHo(tripId, query.confirmation));
}));

router.get('/phoi-phieu/:tripId/tien-duong', requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const tripId = parse(idSchema, req.params.tripId);
  res.json(await getPhoiPhieuTienDuong(tripId));
}));

router.put('/phoi-phieu/:tripId/phoi-meta', declareMaterialWrite('expense-accounting.phoi-phieu.phoi-meta', { method: 'PUT', path: '/api/expense-accounting/phoi-phieu/:tripId/phoi-meta' }),  requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const tripId = parse(idSchema, req.params.tripId);
  const input = parse(z.object({
    ngayLayPhoi: z.string().date().nullable().optional(),
    trangThaiLay: z.string().trim().max(30).nullable().optional(),
  }).strict(), req.body);
  const user = getUser(req);
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PHOI_PHIEU_PHOI_META,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { tripId, ...input, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 200,
    create: (tx) => updatePhoiPhieuMeta(tripId, input, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

// CR12-03 (SIL-1464) — the accountant's own note on a board trip. Same gate
// and idempotency shape as phoi-meta; the body carries ONLY the accountant
// note — there is no field here that could touch the dispatch notes
// (shipments.customer_notes / operational_notes stay read-only on this
// surface). Null clears the note.
router.put('/phoi-phieu/:tripId/accountant-note', declareMaterialWrite('expense-accounting.phoi-phieu.accountant-note', { method: 'PUT', path: '/api/expense-accounting/phoi-phieu/:tripId/accountant-note' }),  requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const tripId = parse(idSchema, req.params.tripId);
  const input = parse(z.object({ note: z.string().trim().max(500).nullable() }).strict(), req.body);
  const user = getUser(req);
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PHOI_PHIEU_ACCOUNTANT_NOTE,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { tripId, note: input.note, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 200,
    create: (tx) => updatePhoiPhieuAccountantNote(tripId, input.note, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.get('/phoi-phieu/:tripId/deposit', requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const tripId = parse(idSchema, req.params.tripId);
  res.json(await getPhoiPhieuDeposit(tripId));
}));

router.put('/phoi-phieu/:tripId/deposit', declareMaterialWrite('expense-accounting.phoi-phieu.deposit', { method: 'PUT', path: '/api/expense-accounting/phoi-phieu/:tripId/deposit' }), requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const tripId = parse(idSchema, req.params.tripId);
  requireExpenseFinance(getUser(req));
  const input = parse(z.object({
    depositShipmentId: z.number().int().positive().nullable(),
    depositBillNumber: z.string().trim().max(100).nullable(),
    expectedVersion: z.number().int().positive(),
  }).strict(), req.body);
  const user = getUser(req);
  res.json(await setPhoiPhieuDeposit(tripId, input, user.userId));
}));

router.delete('/phoi-phieu/:tripId/rows/:sourceId', declareMaterialWrite('expense-accounting.phoi-phieu.row-void', { method: 'DELETE', path: '/api/expense-accounting/phoi-phieu/:tripId/rows/:sourceId' }),  requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const tripId = parse(idSchema, req.params.tripId);
  const sourceId = parse(idSchema, req.params.sourceId);
  // Card 2026-10-05_373: a rejection without a reason is refused as a 400, and
  // the message is Vietnamese because it surfaces in the confirm dialog verbatim
  // (zod's default "String must contain at least 1 character(s)" must not).
  const reason = parse(z.object({
    reason: z.string({ error: 'Lý do từ chối là bắt buộc.' })
      .trim().min(1, 'Lý do từ chối không được để trống.').max(500, 'Lý do từ chối không được vượt quá 500 ký tự.'),
  }).strict(), req.body ?? {}).reason;
  const user = getUser(req);
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PHOI_PHIEU_ROW_VOID,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { tripId, sourceId, reason, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 200,
    create: (tx) => voidPhoiPhieuRow(tripId, sourceId, user, reason, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.post('/phoi-phieu/vouchers', declareMaterialWrite('expense-accounting.phoi-phieu.voucher', { method: 'POST', path: '/api/expense-accounting/phoi-phieu/vouchers' }),  requireRoles(...PHOI_PHIEU_ROLES), asyncHandler(async (req, res) => {
  const user = getUser(req);
  const input = parse(z.object({
    tripIds: z.array(z.number().int().positive()).default([]),
    // SIL-1030 (K6.13) — the drawer's shared lot (no single live trip) books
    // through its shipment id; both lists empty is rejected in the service.
    shipmentIds: z.array(z.number().int().positive()).default([]),
    direction: z.enum(['IN', 'OUT']),
    treasuryAccountId: z.number().int().positive(),
    // SIL-1030 (K6.13) — "ngày chi" of the phiếu form; omitted = today.
    valueDate: z.string().date().optional(),
    physicalReference: z.string().trim().max(120).optional(),
    // SIL-1099 (K2.113 §2.2.8.4) — per-source Số tiền typed in the drawer (partial
    // collection); keyed by the OPS source id. Omitted keys book full remaining.
    amountBySourceId: z.record(z.string(), z.coerce.number().int().positive()).optional(),
    // SIL-1099 (K2.113 §2.2.8.4) — thu một phần, giữ phần còn lại: the bare
    // split — `amount` collected now, `part` kept open — is the single-khoản
    // shorthand (the card's own API probe keys; both are recognized so the
    // probe never dies on 'Unrecognized key'). A multi-khoản selection keys
    // its per-line amounts by source (`amountBySourceId`) instead.
    amount: z.coerce.number().int().positive().optional(),
    part: z.coerce.number().int().nonnegative().optional(),
  }).strict(), req.body);
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PHOI_PHIEU_VOUCHER,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { ...input, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 201,
    create: (tx) => createPhoiPhieuVoucher({ ...input, actor: user }, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.use(expenseAccountingCashRoutes);
function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throwValidation(result.error);
  return result.data;
}
const sourceSchema = z.enum(EXPENSE_SOURCE_KINDS);
const idSchema = z.coerce.number().int().positive();
const reportSchema = expenseListQuerySchema.extend({ direction: z.enum(['IN', 'OUT']), asOfDate: expenseDateSchema.optional() });
router.post('/entries/:kind/:id/photos/upload', declareNonMaterialWrite('Content-hash evidence upload with unique storage-key attachment; replay converges on the same evidence without changing expense amounts, cash or reconciliation.'), multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } }).single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, 'Chọn ảnh chứng từ.');
  res.status(201).json(await attachAccountingExpensePhoto(getUser(req), parse(sourceSchema, req.params.kind), parse(idSchema, req.params.id), req.file));
}));
router.get('/entries', asyncHandler(async (req, res) => res.json(await listExpenseAccountingEntries(getUser(req), parse(expenseListQuerySchema, req.query)))));
router.get('/work', asyncHandler(async (req, res) => res.json(await listExpenseAccountingWork(getUser(req), parse(expenseListQuerySchema, req.query)))));
router.get('/catalog', asyncHandler(async (req, res) => res.json(await getExpenseAccountingCatalog(getUser(req)))));
router.get('/entries/:kind/:id', asyncHandler(async (req, res) => res.json(await getExpenseAccountingEntry(getUser(req), parse(sourceSchema, req.params.kind), parse(idSchema, req.params.id)))));
router.post('/entries', declareMaterialWrite('expense-accounting.create', { method: 'POST', path: '/api/expense-accounting/entries' }),  asyncHandler(async (req, res) => {
  const input = parse(expenseAccountingCreateSchema, req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để tránh ghi trùng khoản chi.');
  const result = await runShipmentWrite(req, 'expense-accounting.create', input, async tx => {
    const row = await createAccountingExpense(tx, getUser(req), input);
    return { body: await getExpenseAccountingEntry(getUser(req), row.sourceKind, row.sourceId, tx), status: 201, auditEntityId: row.id };
  });
  sendShipmentWrite(res, result.result);
}));
// Card 20261005 — nhập nhiều khoản chi liên tục, lưu một lần. All-or-nothing:
// every item runs inside this one transaction through the same
// `createAccountingExpense` a single save uses, so a bad row aborts the whole
// batch (nothing written) and the error names the 1-based row it failed on.
router.post('/entries/batch', declareMaterialWrite(IDEMPOTENCY_ENDPOINTS.EXPENSE_ACCOUNTING_ENTRY_BATCH, { method: 'POST', path: '/api/expense-accounting/entries/batch' }),  asyncHandler(async (req, res) => {
  const input = parse(expenseAccountingCreateBatchSchema, req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để tránh ghi trùng khoản chi.');
  const result = await runShipmentWrite(req, IDEMPOTENCY_ENDPOINTS.EXPENSE_ACCOUNTING_ENTRY_BATCH, input, async tx => {
    const rows: ExpenseAccountingSource[] = [];
    for (const [index, item] of input.items.entries()) {
      try { rows.push(await createAccountingExpense(tx, getUser(req), item)); }
      catch (error) {
        if (error instanceof ApiError) throw new ApiError(error.statusCode, `Dòng ${index + 1}: ${error.message}`, error.details);
        throw error;
      }
    }
    return { body: { items: await Promise.all(rows.map(row => getExpenseAccountingEntry(getUser(req), row.sourceKind, row.sourceId, tx))) }, status: 201, auditEntityId: rows[0].id };
  });
  sendShipmentWrite(res, result.result);
}));
router.post('/entries/:kind/:id/update', declareMaterialWrite('expense-accounting.update', { method: 'POST', path: '/api/expense-accounting/entries/:kind/:id/update' }),  asyncHandler(async (req, res) => {
  const kind = parse(sourceSchema, req.params.kind); const id = parse(idSchema, req.params.id);
  const input = parse(expenseAccountingUpdateSchema, req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để thử lại an toàn.');
  const result = await runShipmentWrite(req, 'expense-accounting.update', { kind, id, ...input }, async tx => {
    const row = await updateAccountingExpense(tx, getUser(req), kind, id, input);
    return { body: await getExpenseAccountingEntry(getUser(req), row.sourceKind, row.sourceId, tx), status: 200, auditEntityId: row.id };
  });
  sendShipmentWrite(res, result.result);
}));
router.post('/entries/:kind/:id/correct', declareMaterialWrite('expense-accounting.correct', { method: 'POST', path: '/api/expense-accounting/entries/:kind/:id/correct' }),  asyncHandler(async (req, res) => {
  const kind = parse(sourceSchema, req.params.kind); const id = parse(idSchema, req.params.id);
  const input = parse(expenseAccountingUpdateSchema, req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để không điều chỉnh trùng.');
  const result = await runShipmentWrite(req, 'expense-accounting.correct', { kind, id, ...input }, async tx => {
    const row = await correctAccountingExpense(tx, getUser(req), kind, id, input);
    return { body: await getExpenseAccountingEntry(getUser(req), row.sourceKind, row.sourceId, tx), status: 200, auditEntityId: row.id };
  });
  sendShipmentWrite(res, result.result);
}));
router.post('/confirm', declareMaterialWrite('expense-accounting.confirm', { method: 'POST', path: '/api/expense-accounting/confirm' }),  asyncHandler(async (req, res) => {
  const input = parse(expenseConfirmSchema, req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để đối chiếu không bị trùng.');
  const result = await runShipmentWrite(req, 'expense-accounting.confirm', input, async tx => {
    const rows = await confirmAccountingExpenses(tx, getUser(req), input.entries);
    return { body: { items: await Promise.all(rows.map(row => getExpenseAccountingEntry(getUser(req), row.sourceKind, row.sourceId, tx))) }, status: 200, auditEntityId: rows[0].id };
  });
  sendShipmentWrite(res, result.result);
}));
// CR-010 E2 (SIL-882) — [Từ chối đã chọn (N)] on the Chi phí Ops board: ONE
// mandatory reason covers the selection; every rejection runs inside one
// transaction, so a bad row aborts the batch — the all-or-nothing twin of
// POST /confirm. Confirmed/issued-phiếu rows refuse exactly like the single
// reject does.
router.post('/entries/reject-batch', declareMaterialWrite('expense-accounting.entries.reject-batch', { method: 'POST', path: '/api/expense-accounting/entries/reject-batch' }), asyncHandler(async (req, res) => {
  const input = parse(z.object({
    entries: z.array(expenseSourceRefSchema).min(1).max(200),
    reason: z.string({ error: 'Lý do từ chối là bắt buộc.' })
      .trim().min(1, 'Lý do từ chối không được để trống.').max(500, 'Lý do từ chối không được vượt quá 500 ký tự.'),
  }).strict(), req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để từ chối không bị trùng.');
  const result = await runShipmentWrite(req, 'expense-accounting.entries.reject-batch', input, async tx => {
    const items = await rejectAccountingExpensesBatch(tx, getUser(req), input.entries, input.reason);
    return { body: { items }, status: 200, auditEntityId: items[0]?.id ?? null };
  });
  sendShipmentWrite(res, result.result);
}));

// SIL-779 — [Từ chối] on the centralized cost reconciliation table: refuse a
// department-entered cost claim with a mandatory reason. History kept (source
// VOIDED, native claim REJECTED); confirmed rows are refused — the sanctioned
// fix path for an already-đối-chiếu amount is the correction flow.
router.post('/entries/:kind/:id/reject', declareMaterialWrite('expense-accounting.entries.reject', { method: 'POST', path: '/api/expense-accounting/entries/:kind/:id/reject' }),  asyncHandler(async (req, res) => {
  const kind = parse(sourceSchema, req.params.kind);
  const id = parse(idSchema, req.params.id);
  // Card 2026-10-05_373 precedent: a rejection without a reason is refused as
  // a 400, and the message is Vietnamese because it surfaces in the confirm
  // dialog verbatim.
  const input = parse(z.object({
    expectedVersion: z.number().int().positive(),
    reason: z.string({ error: 'Lý do từ chối là bắt buộc.' })
      .trim().min(1, 'Lý do từ chối không được để trống.').max(500, 'Lý do từ chối không được vượt quá 500 ký tự.'),
  }).strict(), req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để từ chối không bị trùng.');
  const result = await runShipmentWrite(req, IDEMPOTENCY_ENDPOINTS.EXPENSE_ACCOUNTING_ENTRY_REJECT, { kind, id, ...input }, async tx => {
    const outcome = await rejectAccountingExpense(tx, getUser(req), kind, id, input);
    return { body: outcome, status: 200, auditEntityId: outcome.id };
  });
  sendShipmentWrite(res, result.result);
}));
router.get('/assignments', asyncHandler(async (req, res) => res.json({ items: await listTruckAccountantAssignments(getUser(req)) })));
router.post('/assignments', declareMaterialWrite('expense-accounting.assign', { method: 'POST', path: '/api/expense-accounting/assignments' }),  asyncHandler(async (req, res) => {
  const input = parse(z.object({ truckId: idSchema, accountantId: idSchema.nullable(), expectedVersion: z.number().int().nonnegative() }).strict(), req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để cập nhật phân công.');
  const result = await runShipmentWrite(req, 'expense-accounting.assign', input, async tx => ({ body: await assignTruckAccountant(tx, getUser(req), input.truckId, input.accountantId, input.expectedVersion), status: 200, auditEntityId: input.truckId }));
  sendShipmentWrite(res, result.result);
}));
// Card 20260928_166 AC1 — the 39-truck split in one request. All-or-nothing:
// `assignTruckAccountantsBatch` runs inside this one transaction, so a bad truck
// aborts every assignment in the batch rather than leaving a half-applied split.
router.post('/assignments/batch', declareMaterialWrite('expense-accounting.assign-batch', { method: 'POST', path: '/api/expense-accounting/assignments/batch' }),  asyncHandler(async (req, res) => {
  const input = parse(z.object({
    accountantId: idSchema.nullable(),
    truckIds: z.array(idSchema).min(1).max(200),
  }).strict(), req.body);
  requireShipmentIdempotencyKey(req, 'Cần mã thao tác để cập nhật phân công.');
  const result = await runShipmentWrite(req, 'expense-accounting.assign-batch', input, async tx => ({
    body: { items: await assignTruckAccountantsBatch(tx, getUser(req), input) }, status: 200, auditEntityId: input.truckIds[0],
  }));
  sendShipmentWrite(res, result.result);
}));
router.get('/reports', asyncHandler(async (req, res) => res.json(await getExpenseAccountingReport(getUser(req), parse(reportSchema, req.query)))));
router.get('/reports/export', asyncHandler(async (req, res) => {
  const buffer = await exportExpenseAccountingReport(getUser(req), parse(reportSchema, req.query));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="chi-phi.xlsx"'); res.send(buffer);
}));
export default router;
