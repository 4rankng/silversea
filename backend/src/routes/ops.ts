/**
 * Ops field-operations portal (docs/prd/OpsVanHanh.docx), mounted at /api/ops
 * behind authMiddleware. Role gates per PRD §2: portal routes are OPS-only,
 * financial reconciliation is ADMIN/MANAGER/ACCOUNTANT, truck ops
 * assignment is ADMIN-only.
 */
import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { Role, createAdvanceRequestSchema } from '@tingting/shared';
import { asyncHandler } from '../middleware/asyncHandler';
import { requireRoles } from '../middleware/casbin';
import { getUser } from '../middleware/auth';
import { ApiError } from '../errors';
import { parseId as sharedParseId } from './utils/parse-id';
import { IDEMPOTENCY_ENDPOINTS, runIdempotent } from '../services/idempotency.service';
import { getRequestIdempotencyKey } from './utils/idempotency';
import { assertCusLotVisible } from '../services/cus-visibility.service';
import { sniffImageType } from '../lib/format';
import { storageService } from '../services/storage.service';
import { createAdvanceRequest, listAdvanceRequestsPaginated } from '../services/advance-request.service';
import { listOpsOrders, setShipmentPin } from '../services/ops-orders.service';
import { getOpsWalletSummary, getOpsFundBook } from '../services/ops-wallet.service';
import {
  attachOpsExpensePhoto,
  createOpsExpense,
  deleteOpsExpense,
  deleteOpsExpensePhoto,
  createOpsExpenseType,
  findLiveDuplicateOpsExpenses,
  listActiveOpsExpenseTypes,
  listOpsExpenseContainerClaimants,
  listOpsExpensePhotos,
  listOpsExpenses,
  updateOpsExpense,
} from '../services/ops-expenses.service';
import { loadOpsExpenseStatusCounts } from '../services/ops-expense-status-census.service';
import {
  createOpsSettlement,
  finalizeOpsSettlement,
  reopenOpsSettlementDraft,
  getOpsSettlementDetail,
  listOpsSettlements,
} from '../services/ops-settlements.service';
import { listCompletedPairSettlements } from '../services/trip-completion-economics.service';
import { exportOpsSettlementXlsx } from '../services/ops-settlement-export.service';
import { getOpsFleet, listActiveTruckOpsAssignments, setTruckOpsAssignment } from '../services/ops-fleet.service';
import { declareNonMaterialWrite } from '../middleware/material-write';
import { declareMaterialWrite } from '../middleware/material-write';

const OPS_ONLY = requireRoles(Role.OPS);
// SIL-748 (owner product decision 09/11): the drawer's [Khai chi phí] entry
// admits CUS as well — the create flow (type catalog, duplicate claimants,
// photo upload, create) is the same path Ops drives. Edit/delete of saved
// rows stay OPS_ONLY (they live on Ops-only surfaces).
const EXPENSE_DECLARERS = requireRoles(Role.OPS, Role.CUS);
const OPS_APPROVERS = requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT);
const ADMIN_ONLY = requireRoles(Role.ADMIN);

const router = Router()

const dateQuerySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date phải có dạng YYYY-MM-DD');
const statusFilterSchema = z.enum(['DRAFT', 'RECORDED', 'VOIDED']).optional();
// Card 20260928_168 — the sổ quỹ's period window. Reuses the same
// YYYY-MM-DD rule as every other date param in this file, so a malformed
// window is a 400 and never a silently empty book.
const fundBookPeriodSchema = z.object({ from: dateQuerySchema.optional(), to: dateQuerySchema.optional() });

function parseId(value: string | string[] | undefined, label = 'ID'): number {
  return sharedParseId(value, label);
}

function requireOpsIdempotencyKey(req: Request): string {
  const key = getRequestIdempotencyKey(req);
  if (!key) {
    throw new ApiError(400, 'Idempotency-Key là bắt buộc cho thao tác ghi này.');
  }
  return key;
}

// ── Màn hình 1: Kế hoạch làm hàng (/ops/orders) ─────────────────────────────

router.get('/orders', OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  // SIL-843 (KH 15/11) — ngày không còn mặc định hôm nay: bỏ param ⇒ trả TOÀN
  // BỘ lô đang hoạt động (xuyên ngày). Có param thì vẫn validate YYYY-MM-DD.
  // Từ khóa q luôn tra cứu xuyên ngày — listOpsOrders bỏ điều kiện ngày khi
  // có q, nên ngày chỉ thu hẹp kết quả khi ô tìm kiếm đang trống.
  const rawDate = typeof req.query.date === 'string' && req.query.date !== '' ? req.query.date : undefined;
  const date = rawDate ? dateQuerySchema.parse(rawDate) : null;
  const search = typeof req.query.q === 'string' ? req.query.q : undefined;
  res.json({ date, items: await listOpsOrders(user.userId, date, search) });
}));

// Pins use PUT set-semantics (not POST-toggle) so a replayed request converges
// on the requested state instead of flipping it again.
router.put('/orders/shipment-pins/:shipmentId', declareNonMaterialWrite('Per-user bookmark upsert keyed by (user_id, shipment_id) with PUT set-semantics; a replay converges on the requested pinned state. No business entity mutation.'), OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const shipmentId = parseId(req.params.shipmentId, 'Mã lô');
  const { pinned } = z.object({ pinned: z.boolean() }).parse(req.body);
  res.json(await setShipmentPin(user.userId, shipmentId, pinned));
}));

// ── Màn hình 3: Ví (/ops/wallet) ────────────────────────────────────────────

router.get('/wallet/summary', OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  res.json(await getOpsWalletSummary(getUser(req).userId));
}));

// Card 20260923_13 — read-only Sổ quỹ scoped to the caller's own tạm ứng/
// hoàn ứng cash events (ADR 2026-09-24-ops-fund-book-scoped-read). Identity
// comes only from the session; full treasury stays ACCOUNTANT/ADMIN.
router.get('/wallet/fund-book', OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  // Card 20260928_168, PM ruling câu 2: the SAME from/to the monthly report
  // takes, so the sổ quỹ and "Còn phải hoàn ứng" can be read over ONE window
  // instead of whole-history here against this-month there.
  const { from, to } = fundBookPeriodSchema.parse(req.query);
  res.json(await getOpsFundBook(getUser(req).userId, { from, to }));
}));

router.get('/wallet/expenses', OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const status = statusFilterSchema.parse(req.query.status);
  const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? '100'), 10) || 100, 1), 200);
  const offset = Math.max(Number.parseInt(String(req.query.offset ?? '0'), 10) || 0, 0);
  // Card 20261008_2: `statusCounts` sizes every status tab over the FULL set
  // (native + legacy trip-sourced rows), never the loaded page — the envelope
  // shape follows cus-shipment-workspace's statusCounts (card 081026093520).
  const [items, statusCounts] = await Promise.all([
    listOpsExpenses({ paidById: user.userId, status, limit, offset }),
    loadOpsExpenseStatusCounts({ paidById: user.userId }),
  ]);
  res.json({ items, statusCounts });
}));

router.get('/wallet/advance-requests', OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? '50'), 10) || 50, 1), 200);
  const page = Math.max(Number.parseInt(String(req.query.page ?? '1'), 10) || 1, 1);
  res.json(await listAdvanceRequestsPaginated({ requesterId: user.userId, status, page, limit }));
}));

router.post('/wallet/advance-requests', declareMaterialWrite('ops.advance-requests.create', { method: 'POST', path: '/api/ops/wallet/advance-requests' }),  OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = createAdvanceRequestSchema.parse(req.body);
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.OPS_ADVANCE_REQUEST_CREATE,
    idempotencyKey: requireOpsIdempotencyKey(req),
    payload: { ...parsed, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 201,
    // Yêu cầu của Ops đi qua bước phê duyệt: ghi PENDING, chưa có bút toán và
    // chưa có tiền vào quỹ — kế toán phê duyệt mới ghi sổ (KP-148).
    create: (tx) => createAdvanceRequest(user.userId, parsed, tx, { pending: true }),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

// ── Khoản chi của Ops ───────────────────────────────────────────────────────

// Active expense-type catalog for the declaration form (no config:read grant
// needed for OPS/CUS — SIL-748).
router.get('/expense-types', EXPENSE_DECLARERS, asyncHandler(async (_req: Request, res: Response) => {
  res.json({ items: await listActiveOpsExpenseTypes() });
}));

const expenseTypeCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  requiresInvoice: z.boolean(),
});

// SIL-813 — the declaration form's creatable catalog: Ops/CUS may add a fee
// type the catalog lacks; requires_invoice follows the TAB the row lives on.
// Replays converge on the name dedupe inside createOpsExpenseType.
router.post('/expense-types', declareMaterialWrite('ops.expense-types.create', { method: 'POST', path: '/api/ops/expense-types' }), EXPENSE_DECLARERS, asyncHandler(async (req: Request, res: Response) => {
  const parsed = expenseTypeCreateSchema.parse(req.body);
  // Durable command boundary: the name-dedupe inside createOpsExpenseType is
  // the convergence point — a replay of the same POST returns the live row.
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.OPS_EXPENSE_TYPE_CREATE,
    idempotencyKey: requireOpsIdempotencyKey(req),
    payload: parsed,
    createdBy: getUser(req).userId,
    responseStatusCode: 201,
    create: () => createOpsExpenseType(parsed),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

const expenseCreateSchema = z.object({
  costGroup: z.enum(['INVOICED_LIFT', 'INVOICED_DROP', 'INVOICED_OTHER', 'OPS_REGULAR', 'OPS_INCIDENTAL']).optional(),
  hasInvoice: z.boolean().optional(),
  feeName: z.string().trim().min(1).max(200).optional(), invoiceNumber: z.string().trim().max(50).nullable().optional(),
  invoiceDate: z.string().nullable().optional(), recoveryNote: z.string().max(1000).nullable().optional(),
  // CR12-04 (SIL-1465) — the Phiếu-thu declaration on the declaration form.
  isReceipt: z.boolean().optional(),
  receiptNumber: z.string().trim().max(100).nullable().optional(),
  // Card 20260921_5 — the Thực-thu side of the no-invoice pair. Invoice
  // rows keep the charge=amount invariant regardless of any override.
  customerChargeAmount: z.union([z.number(), z.string()]).nullable().optional(),
  shipmentId: z.number().int().positive(),
  // Audit c12 A2: name the field — the generic "Giá trị phải lớn hơn 0"
  // misled operators when the container selection dropped to 0.
  shipmentContainerId: z.number().int().positive('Dòng cont không hợp lệ — chọn lại cont trước khi lưu.').nullable().optional(),
  // SIL-881 — the FULL set of ONE declaration (K cont + tổng X = 01 dòng).
  // The route prefers the set; the legacy single id folds into it server-side.
  shipmentContainerIds: z.array(z.number().int().positive()).max(200).optional(),
  expenseTypeCode: z.string().min(1).max(50),
  amount: z.union([z.number(), z.string()]),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().max(1000).nullable().optional(),
  photoStorageKeys: z.array(z.string().min(1).max(500)).max(20).optional(),
  // Card 141026230720 — explicit override of the duplicate warning above.
  duplicateConfirmed: z.boolean().optional(),
});

const expensePatchSchema = z.object({
  reason: z.string().trim().min(1).max(1000),
  expectedVersion: z.number().int().positive().optional(),
  costGroup: z.enum(['INVOICED_LIFT', 'INVOICED_DROP', 'INVOICED_OTHER', 'OPS_REGULAR', 'OPS_INCIDENTAL']).optional(),
  hasInvoice: z.boolean().optional(),
  feeName: z.string().trim().min(1).max(200).optional(), invoiceNumber: z.string().trim().max(50).nullable().optional(),
  invoiceDate: z.string().nullable().optional(), recoveryNote: z.string().max(1000).nullable().optional(),
  // CR12-04 (SIL-1465) — the Phiếu-thu declaration on the edit form.
  isReceipt: z.boolean().optional(),
  receiptNumber: z.string().trim().max(100).nullable().optional(),
  customerChargeAmount: z.union([z.number(), z.string()]).nullable().optional(),
  shipmentContainerId: z.number().int().positive('Dòng cont không hợp lệ — chọn lại cont trước khi lưu.').nullable().optional(),
  shipmentContainerIds: z.array(z.number().int().positive()).max(200).optional(),
  expenseTypeCode: z.string().min(1).max(50).optional(),
  amount: z.union([z.number(), z.string()]).optional(),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  note: z.string().max(1000).nullable().optional(),
});


// Duplicate-cont heads-up (every Ops may declare on any lot, so two Ops can
// legitimately land on the same cont): the dialog shows WHO already declared
// there and lets the operator continue — a warning, never a block.
router.get('/expenses/cont-claimants', EXPENSE_DECLARERS, asyncHandler(async (req: Request, res: Response) => {
  const shipmentId = parseId(typeof req.query.shipmentId === 'string' ? req.query.shipmentId : undefined, 'Lô hàng');
  // Nhóm CUS: khai chi phí/chọn cont chỉ trên lô trong phạm vi thấy được.
  if (shipmentId != null) await assertCusLotVisible(shipmentId, getUser(req));
  res.json(await listOpsExpenseContainerClaimants(shipmentId));
}));

// SIL-1059 r3 — the declaration dialog's PRE-SAVE duplicate question: it runs
// the exact same live-rows probe the write gate runs (findLiveDuplicateOpsExpenses,
// same type + same set-overlap scope), read-only, so the yellow panel opens
// while the operator fills the form instead of only after a 409. No writes
// here and no bypass flag — the POST's gate stays the sole law (the FE probe
// only asks the question earlier; a stale probe answer still meets the 409).
router.get('/expenses/duplicate-check', EXPENSE_DECLARERS, asyncHandler(async (req: Request, res: Response) => {
  const shipmentId = parseId(typeof req.query.shipmentId === 'string' ? req.query.shipmentId : undefined, 'Lô hàng');
  // Nhóm CUS: khai chi phí/chọn cont chỉ trên lô trong phạm vi thấy được.
  await assertCusLotVisible(shipmentId, getUser(req));
  const codes = typeof req.query.expenseTypeCodes === 'string'
    ? [...new Set(req.query.expenseTypeCodes.split(',').map((code) => code.trim()).filter(Boolean))].slice(0, 20)
    : [];
  if (codes.length === 0) throw new ApiError(400, 'Thiếu loại phí cần kiểm tra trùng.');
  const containerIds = typeof req.query.containerIds === 'string' && req.query.containerIds.trim() !== ''
    ? [...new Set(req.query.containerIds.split(',')
      .map((raw) => Number(raw.trim()))
      .filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  const items = [];
  for (const expenseTypeCode of codes) {
    // Mirror the write gate's scope rule exactly: a chung-lô declaration
    // probes the empty set, which overlaps nothing — exactly what the POST
    // enforces for that scope.
    items.push({ expenseTypeCode, duplicates: await findLiveDuplicateOpsExpenses(shipmentId, expenseTypeCode, containerIds) });
  }
  res.json({ items });
}));

router.post('/expenses', declareMaterialWrite('ops.expenses.create', { method: 'POST', path: '/api/ops/expenses' }),  EXPENSE_DECLARERS, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = expenseCreateSchema.parse(req.body);
  // Nhóm CUS: khai chi phí chỉ trên lô trong phạm vi thấy được.
  await assertCusLotVisible(parsed.shipmentId, user);
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.OPS_EXPENSE_CREATE,
    idempotencyKey: requireOpsIdempotencyKey(req),
    payload: { ...parsed, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 201,
    create: (tx) => createOpsExpense(user.userId, parsed, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.patch('/expenses/:id', declareMaterialWrite('ops.expenses.update', { method: 'PATCH', path: '/api/ops/expenses/:id' }),  OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const expenseId = parseId(req.params.id);
  const parsed = expensePatchSchema.parse(req.body);
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.OPS_EXPENSE_UPDATE,
    idempotencyKey: requireOpsIdempotencyKey(req),
    payload: { expenseId, patch: parsed, userId: user.userId },
    createdBy: user.userId,
    create: (tx) => updateOpsExpense(user.userId, expenseId, parsed, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.delete('/expenses/:id', declareMaterialWrite('ops.expenses.delete', { method: 'DELETE', path: '/api/ops/expenses/:id' }),  OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const expenseId = parseId(req.params.id);
  // Q10 (card 20260922_78 batch 2): the soft void now captures a mandatory
  // free-text reason with the actor.
  const reason = z.object({ reason: z.string().trim().min(1, 'Lý do xóa là bắt buộc.').max(500) })
    .parse((req.body ?? {})).reason;
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.OPS_EXPENSE_DELETE,
    idempotencyKey: requireOpsIdempotencyKey(req),
    payload: { expenseId, userId: user.userId, reason },
    createdBy: user.userId,
    create: async (tx) => {
      await deleteOpsExpense(user.userId, expenseId, reason, tx);
      return { success: true };
    },
  });
  res.status(outcome.statusCode).json(outcome.result);
}));


const expensePhotoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

/**
 * Receipt upload decoupled from the expense row (the entry may not exist yet —
 * "lưu trước, bổ sung ảnh sau"). Storage key = content hash, so a retried
 * upload of the same photo converges on one object without idempotency state.
 */
router.post('/expense-photos/upload', declareNonMaterialWrite('Content-hash storage-object upload; replaying the same photo converges on one object and creates no DB row until an explicit attach.'), EXPENSE_DECLARERS, expensePhotoUpload.single('file'), asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const file = req.file;
  if (!file) throw new ApiError(400, 'Không có file tải lên.');
  const mime = sniffImageType(file.buffer);
  if (!mime) throw new ApiError(400, 'Định dạng file không được hỗ trợ.');

  let processedBuffer: Buffer;
  let ext: string;
  try {
    if (mime === 'image/png') {
      processedBuffer = await sharp(file.buffer).rotate()
        .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      ext = '.png';
    } else {
      processedBuffer = await sharp(file.buffer).rotate()
        .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      ext = '.jpg';
    }
  } catch (err) {
    console.warn('[ops] expense-photo processing failed:', err instanceof Error ? err.message : err);
    throw new ApiError(400, 'Xử lý ảnh thất bại.');
  }

  const hash = createHash('sha256').update(processedBuffer).digest('hex').slice(0, 32);
  const storageKey = `ops-expense-photos/${user.userId}/${hash}${ext}`;
  await storageService.upload(processedBuffer, storageKey);
  res.status(201).json({ storageKey, url: `/api/photos/${encodeURIComponent(storageKey)}` });
}));

router.post('/expenses/:id/photos', declareNonMaterialWrite('Attach keyed by the unique (ops_expense_id, storage_key) pair with onConflictDoNothing — a replay converges instead of duplicating evidence.'), OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const { storageKey } = z.object({ storageKey: z.string().min(1).max(500) }).parse(req.body);
  const photo = await attachOpsExpensePhoto(user.userId, parseId(req.params.id), storageKey);
  res.status(201).json(photo);
}));

router.delete('/expense-photos/:id', declareNonMaterialWrite('Idempotent single-row photo deletion; the storage object is removed only when no other row references it.'), OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  await deleteOpsExpensePhoto(getUser(req).userId, parseId(req.params.id));
  res.json({ success: true });
}));

// Receipt review: the author or financial staff (ADMIN/MANAGER/ACCOUNTANT) may
// list an expense's photos — accounting must see the evidence before deciding.
router.get('/expenses/:id/photos', asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const canReviewFinancialEvidence = [Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT].includes(user.role as Role);
  if (!canReviewFinancialEvidence && user.role !== Role.OPS) throw new ApiError(403, 'Không có quyền truy cập.');
  res.json({ items: await listOpsExpensePhotos(user.userId, canReviewFinancialEvidence, parseId(req.params.id)) });
}));

// ── Đề nghị thanh toán ──────────────────────────────────────────────────────

async function listOpsSettlementsHandler(req: Request, res: Response) {
  const user = getUser(req);
  const status = z.enum(['DRAFT', 'RECORDED', 'VOIDED']).optional().parse(req.query.status);
  res.json({ items: await listOpsSettlements({ opsUserId: user.userId, status }) });
}

router.get('/settlements', OPS_ONLY, asyncHandler(listOpsSettlementsHandler));

// SIL-676 round 2: GET /api/settlements unions the two settlements read
// policies that already exist — OPS gets the self-scoped list (the exact
// /api/ops/settlements policy), ADMIN gets the office full list (the exact
// /api/ops/admin/settlements policy: admin already holds that unscoped read
// there). Every other role keeps the OPS-only 403 of /api/ops/settlements —
// the QA round-3c verdict rejected the round-1 alias whose OPS_ONLY gate
// 403'd even admin. No new permission is invented: each allowed role reads
// through a policy it already holds on a named endpoint.
//
// Wave 7 (SIL-676 economics / SIL-638 TC3-T3): the office-wide ADMIN read
// also carries one derived economics record per trip pair whose BOTH legs
// are COMPLETED (source: 'TRIP_PAIR', code OS-PAIR-<pairId>) — VETC once +
// base wage + phụ phí. Derived at read from stored trip economics; the
// ops_settlements manual-batch table and its semantics stay untouched.
export const settlementsListAliasRoutes = Router();
settlementsListAliasRoutes.get('/', requireRoles(Role.OPS, Role.ADMIN), asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const status = z.enum(['DRAFT', 'RECORDED', 'VOIDED']).optional().parse(req.query.status);
  if (user.role === Role.ADMIN) {
    const batches = await listOpsSettlements({ status });
    const includePairRecords = status == null || status === 'RECORDED';
    const pairRecords = includePairRecords ? await listCompletedPairSettlements() : [];
    res.json({ items: [...batches.map((batch) => ({ ...batch, source: 'OPS_BATCH' as const })), ...pairRecords] });
    return;
  }
  const items = await listOpsSettlements({ opsUserId: user.userId, status });
  res.json({ items: items.map((batch) => ({ ...batch, source: 'OPS_BATCH' as const })) });
}));

router.post('/settlements', declareMaterialWrite('ops.settlements.create', { method: 'POST', path: '/api/ops/settlements' }),  OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const { note } = z.object({ note: z.string().max(500).optional() }).parse(req.body ?? {});
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.OPS_SETTLEMENT_CREATE,
    idempotencyKey: requireOpsIdempotencyKey(req),
    payload: { note: note ?? null, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 201,
    create: (tx) => createOpsSettlement(user.userId, note, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.post('/settlements/:id/finalize', declareMaterialWrite('ops.settlements.finalize', { method: 'POST', path: '/api/ops/settlements/:id/finalize' }),  OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const id = parseId(req.params.id);
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.OPS_SETTLEMENT_FINALIZE,
    idempotencyKey: requireOpsIdempotencyKey(req), payload: { id, userId: user.userId },
    createdBy: user.userId, responseStatusCode: 200,
    create: (tx) => finalizeOpsSettlement(user.userId, id, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.post('/settlements/:id/reopen-draft', declareMaterialWrite('ops.settlements.reopen-draft', { method: 'POST', path: '/api/ops/settlements/:id/reopen-draft' }),  OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const id = parseId(req.params.id);
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.OPS_SETTLEMENT_REOPEN_DRAFT,
    idempotencyKey: requireOpsIdempotencyKey(req), payload: { id, userId: user.userId },
    createdBy: user.userId, responseStatusCode: 200,
    create: (tx) => reopenOpsSettlementDraft(user.userId, id, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

router.get('/settlements/:id', OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const detail = await getOpsSettlementDetail(parseId(req.params.id));
  if (detail.settlement.opsUserId !== user.userId) {
    throw new ApiError(404, 'Không tìm thấy đề nghị thanh toán.');
  }
  res.json(detail);
}));

/**
 * Export contract (OpsVanHanh §5.4 + PRD L129): Excel only — the A4 print
 * path is the frontend's In view. An explicit unsupported format must 400
 * instead of silently receiving the spreadsheet.
 */
function parseExportFormat(value: unknown): 'xlsx' | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'string' && (value === 'xlsx' || value === 'xls')) return 'xlsx';
  throw new ApiError(400, `Định dạng xuất không hỗ trợ: ${typeof value === 'string' ? `"${value}"` : 'tham số lặp'}. Chỉ hỗ trợ Excel (xlsx).`);
}

async function sendOpsSettlementXlsx(
  res: Response,
  settlementId: number,
  preloaded?: Awaited<ReturnType<typeof getOpsSettlementDetail>>,
) {
  const { buffer, filename } = await exportOpsSettlementXlsx(settlementId, preloaded);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
  res.send(buffer);
}

router.get('/settlements/:id/export', OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  parseExportFormat(req.query.format);
  const detail = await getOpsSettlementDetail(parseId(req.params.id));
  if (detail.settlement.opsUserId !== user.userId) {
    throw new ApiError(404, 'Không tìm thấy đề nghị thanh toán.');
  }
  await sendOpsSettlementXlsx(res, detail.settlement.id, detail);
}));

router.get('/admin/settlements/:id/export', OPS_APPROVERS, asyncHandler(async (req: Request, res: Response) => {
  parseExportFormat(req.query.format);
  await sendOpsSettlementXlsx(res, parseId(req.params.id));
}));

// ── Màn hình 2: Theo dõi phương tiện (/ops/fleet-tracking) ──────────────────

// SIL-1088 (K2.85) — scope selects the truck list: omit (or 'all') = the whole
// fleet board — a bare GET must answer đủ các mức including mức 0 (xe chưa có
// việc) and mức 3 (việc đã xong vẫn tra cứu được); 'assigned' narrows to the
// Ops's own assignments (PRD §4). month/year scope the mức-3 completed lookup
// to one VN month. All ride the query so the screen's bộ chọn tháng and the
// truck-scope filter can never be silently ignored. The default lives in
// getOpsFleet (one law) — pinned by ops-fleet-levels.test.ts.
const fleetQuerySchema = z.object({
  scope: z.enum(['assigned', 'all']).optional(),
  month: z.coerce.number().int().min(1, 'Tháng phải từ 1 đến 12.').max(12, 'Tháng phải từ 1 đến 12.').optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});

router.get('/fleet', OPS_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const { scope, month, year } = fleetQuerySchema.parse(req.query);
  res.json({ items: await getOpsFleet(getUser(req).userId, scope, month, year) });
}));

// ── Admin: gán Ops phụ trách xe ────────────────────────────────────────────

router.get('/trucks/ops-assignments', ADMIN_ONLY, asyncHandler(async (_req: Request, res: Response) => {
  res.json({ items: await listActiveTruckOpsAssignments() });
}));

router.put('/trucks/:truckId/ops-assignment', declareNonMaterialWrite('Replaceable ops-oversight config: deactivate-then-insert converges to one active row per truck; a replay lands the same end state.'), ADMIN_ONLY, asyncHandler(async (req: Request, res: Response) => {
  const truckId = parseId(req.params.truckId, 'Mã xe');
  const { opsUserId } = z.object({ opsUserId: z.number().int().positive().nullable() })
    .parse(req.body);
  res.json(await setTruckOpsAssignment(truckId, opsUserId));
}));

// ── Kế toán / quản lý: duyệt khoản chi + phiếu thanh toán ───────────────────

router.get('/admin/expenses', OPS_APPROVERS, asyncHandler(async (req: Request, res: Response) => {
  const status = statusFilterSchema.parse(req.query.status);
  const opsUserId = req.query.opsUserId != null && req.query.opsUserId !== ''
    ? parseId(String(req.query.opsUserId), 'Mã Ops')
    : undefined;
  // SIL-858 — accountant tab's Kỳ chi filters (paid_at range), same shape the
  // Báo cáo hoàn ứng tab uses.
  const paidRange = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }).parse(req.query);
  const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit ?? '100'), 10) || 100, 1), 200);
  const items = await listOpsExpenses({ status, paidById: opsUserId, paidFrom: paidRange.from, paidTo: paidRange.to, limit });
  // Micro-ledger view (PRD §5.3): same-lot expenses cluster under ONE mã lô on
  // the accountant screen regardless of who paid — never split by payer. Lots
  // keep their first-appearance (newest) rank; within a lot the recent-first
  // order from the query survives the stable sort. Code-less rows act as
  // singleton clusters in the same first-appearance order.
  const lotRank = new Map<string, number>();
  for (const item of items) {
    const key = item.shipmentCode ?? `~row-${item.id}`;
    if (!lotRank.has(key)) lotRank.set(key, lotRank.size);
  }
  items.sort((a, b) =>
    (lotRank.get(a.shipmentCode ?? `~row-${a.id}`) ?? 0)
    - (lotRank.get(b.shipmentCode ?? `~row-${b.id}`) ?? 0));
  res.json({ items });
}));

// KP-149: approve/reject endpoints removed — OPS expenses and settlements
// are saved directly as APPROVED at creation time.

router.get('/admin/settlements', OPS_APPROVERS, asyncHandler(async (req: Request, res: Response) => {
  const status = z.enum(['DRAFT', 'RECORDED', 'VOIDED']).optional().parse(req.query.status);
  res.json({ items: await listOpsSettlements({ status }) });
}));

router.get('/admin/settlements/:id', OPS_APPROVERS, asyncHandler(async (req: Request, res: Response) => {
  res.json(await getOpsSettlementDetail(parseId(req.params.id)));
}));

export default router;
