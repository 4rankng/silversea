// Adjustment results and writes share the deployed idempotency transaction;
// per-lot service locks serialize competing requests.
import { Router } from 'express';
import { Role } from '@tingting/shared';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { getUser } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { ApiError } from '../errors';
import { requireRoles } from '../middleware/casbin';
import { runIdempotent, IDEMPOTENCY_ENDPOINTS } from '../services/idempotency.service';
import { getRequestIdempotencyKey } from './utils/idempotency';
import { requireShipmentIdempotencyKey } from './shipments/shipment-shared';
import { declareMaterialWrite } from '../middleware/material-write';
import {
  getAccountingDebitBoard,
  confirmRateAdjustmentRequests,
  withdrawRateAdjustmentRequests,
  setShipmentDebitExternalCost,
  setShipmentDebitRateOverrides,
  reconcileAndHideDebitLots,
  unreconcileDebitLots,
} from '../services/accounting-debit-close.service';
import {
  createDebitSettlementRound,
  listDebitSettlementRounds,
  getDebitNoteRoundPreview,
  getDebitSettlementRoundVariance,
  reconcileDebitSettlementRound,
} from '../services/debit-settlement-rounds.service';
import { getDebitMergeBoard } from '../services/debit-merge.service';
import { debitMergeQuerySchema } from '@tingting/shared';

const accountingDebitRoutes = Router()

const OFFICE_ROLES = requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT);

const boardQuerySchema = z.object({
  dateFrom: z.string().date().optional(),
  dateTo: z.string().date().optional(),
  // SIL-773 — 'true' = hiện cả các dòng đã 'Lưu - Phê duyệt từng dòng và ẩn'
  // (lịch sử); mặc định chỉ danh sách tác nghiệp.
  includeHidden: z.enum(['true', 'false']).optional(),
});

// SIL-773 — body của nút 'Lưu - Phê duyệt từng dòng và ẩn' (theo selection
// của bảng, cùng trần 200 lô một lượt như chốt đợt/xuất Debit Note).
const reconcileHideSchema = z.object({
  shipmentIds: z.array(z.number().int().positive()).min(1, 'Vui lòng chọn ít nhất một lô.').max(200),
});

const decisionSchema = z.object({
  requestIds: z.array(z.number().int().positive()).min(1).max(200),
});

// SIL-771 — 'Chi phí ngoài' kế toán nhập trên bảng Kiểm soát lô hàng. Tiền
// VND nguyên (numeric(15,0)); null = xoá giá trị (chưa nhập).
const externalCostSchema = z.object({
  shipmentId: z.number().int().positive(),
  chiPhiNgoai: z.number().int().min(0).max(999_999_999_999_999).nullable(),
});

// SIL-805 — kế toán sửa trực tiếp ô giá/chi phí trên dòng: mỗi key trong
// `rates` là MỘT ô được lưu (number nguyên VND, null = xoá override quay về
// giá trị tự động, omitted = không đụng). Ít nhất MỘT ô mỗi lượt gọi.
// K2.23 (SIL-1084) — `reason` carries the mandatory grounds the FE dialog
// collects for a Cước-thu edit that differs from the engine/contract price;
// the service stores it verbatim in the DEBIT_RATE_OVERRIDE_SET audit.
// Exported for the SIL-1084 schema unit test.
export const rateOverrideSchema = z.object({
  shipmentId: z.number().int().positive(),
  // SIL-864 — the edit's own container row (FCL ≥2 conts); omitted = the lot
  // baseline row. The service validates the container belongs to the lot.
  containerId: z.number().int().positive().nullable().optional(),
  rates: z.object({
    cuocThu: z.number().int().min(0).max(999_999_999_999_999).nullable().optional(),
    lachHuyen: z.number().int().min(0).max(999_999_999_999_999).nullable().optional(),
    phuPs: z.number().int().min(0).max(999_999_999_999_999).nullable().optional(),
    phatSinhCus: z.number().int().min(0).max(999_999_999_999_999).nullable().optional(),
    cuocTraDv: z.number().int().min(0).max(999_999_999_999_999).nullable().optional(),
    lachHuyenDv: z.number().int().min(0).max(999_999_999_999_999).nullable().optional(),
    phatSinhDv: z.number().int().min(0).max(999_999_999_999_999).nullable().optional(),
    phiRu: z.number().int().min(0).max(999_999_999_999_999).nullable().optional(),
  }).strict().refine((rates) => Object.keys(rates).length > 0, {
    message: 'Vui lòng nhập ít nhất một ô giá/chi phí.',
  }),
  reason: z.string().trim().min(1, 'Lý do điều chỉnh là bắt buộc — ghi lý do có nội dung (K2.23).').max(500, 'Lý do tối đa 500 ký tự.').optional(),
});

// Card 20260923_12 — Chọn Debit settlement round: lần/tháng are the accountant's
// free choices (PDF); vatRate is the 0/5/8/10 set; the carrier + customer sides
// are DERIVED server-side from the selected lots' active trips.
const settlementRoundSchema = z.object({
  shipmentIds: z.array(z.number().int().positive()).min(1, 'Vui lòng chọn ít nhất một lô.').max(200),
  dateFrom: z.string().date(),
  dateTo: z.string().date(),
  roundNo: z.number().int().min(1, 'Lần phải từ 1 trở lên.').max(99),
  month: z.number().int().min(1, 'Tháng phải từ 1 đến 12.').max(12, 'Tháng phải từ 1 đến 12.'),
  year: z.number().int().min(2000).max(2100),
  direction: z.enum(['THU', 'TRA']),
  vatRate: z.union([z.literal(0), z.literal(5), z.literal(8), z.literal(10)]),
  ghiChu: z.string().trim().max(500).optional(),
});

accountingDebitRoutes.get('/debit-board', OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const parsed = boardQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  res.json(await getAccountingDebitBoard({ ...parsed.data, includeHidden: parsed.data.includeHidden === 'true' }));
}));

// SIL-773 — nút 'Lưu - Phê duyệt từng dòng và ẩn': lưu các dòng đã chọn rồi
// ẩn khỏi danh sách tác nghiệp (vẫn tra được qua includeHidden=true).
accountingDebitRoutes.post('/debit-board/reconcile-hide', declareMaterialWrite('accounting.debit-board.reconcile-hide', { method: 'POST', path: '/api/accounting/debit-board/reconcile-hide' }), OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = reconcileHideSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  res.json(await reconcileAndHideDebitLots({ shipmentIds: parsed.data.shipmentIds, userId: user.userId }));
}));

// SIL-1447 — đường hoàn tác của xác nhận đối soát: 'Hoàn tác' trên các lô đã
// ẩn (xem qua 'Hiện dòng đã ẩn') xóa dấu ẩn, đưa dòng về bảng làm việc.
accountingDebitRoutes.post('/debit-board/reconcile-undo', declareMaterialWrite('accounting.debit-board.reconcile-undo', { method: 'POST', path: '/api/accounting/debit-board/reconcile-undo' }), OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const parsed = reconcileHideSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  res.json(await unreconcileDebitLots({ shipmentIds: parsed.data.shipmentIds }));
}));

// SIL-771 — kế toán lưu 'Chi phí ngoài' của một lô (ô nhập trực tiếp trên
// bảng). Lô đã khóa chi phí / khóa sổ kế toán bị chặn ở service (409).
accountingDebitRoutes.post('/debit-board/external-cost', declareMaterialWrite('accounting.debit-board.external-cost.set', { method: 'POST', path: '/api/accounting/debit-board/external-cost' }), OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const parsed = externalCostSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  res.json(await setShipmentDebitExternalCost(parsed.data));
}));

// SIL-805 — kế toán lưu các ô giá/chi phí sửa trực tiếp trên dòng (lô chưa
// khóa chi phí / khóa sổ; service chặn 409). Mỗi key trong `rates` là một ô.
accountingDebitRoutes.post('/debit-board/rates', declareMaterialWrite('accounting.debit-board.rates.set', { method: 'POST', path: '/api/accounting/debit-board/rates' }), OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = rateOverrideSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  res.json(await setShipmentDebitRateOverrides({ ...parsed.data, userId: user.userId }));
}));

accountingDebitRoutes.post('/debit-board/rate-adjustments/confirm', declareMaterialWrite('accounting.debit-board.rate-adjustment.confirm', { method: 'POST', path: '/api/accounting/debit-board/rate-adjustments/confirm' }),  OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = decisionSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.DEBIT_BOARD_RATE_ADJUSTMENT_CONFIRM,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { ...parsed.data, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 200,
    create: (tx) => confirmRateAdjustmentRequests({ requestIds: parsed.data.requestIds, userId: user.userId }, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

accountingDebitRoutes.post('/debit-board/rate-adjustments/withdraw', declareMaterialWrite('accounting.debit-board.rate-adjustment.withdraw', { method: 'POST', path: '/api/accounting/debit-board/rate-adjustments/withdraw' }),  OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = decisionSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.DEBIT_BOARD_RATE_ADJUSTMENT_WITHDRAW,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { ...parsed.data, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 200,
    create: (tx) => withdrawRateAdjustmentRequests({ requestIds: parsed.data.requestIds, userId: user.userId }, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

// Task 2.3 (18/11) — CUS runs Chọn Debit like accounting on its own
// fee-complete lots, so the settlement-round read/write rides the same
// guard set as GET /debit-merge (office trio + CUS), not OFFICE_ROLES.
const SETTLEMENT_ROUND_ROLES = requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.CUS);

accountingDebitRoutes.get('/debit-board/settlement-rounds', SETTLEMENT_ROUND_ROLES, asyncHandler(async (_req: Request, res: Response) => {
  res.json(await listDebitSettlementRounds());
}));

// Ticket 18/11 Task 2.4 (SIL-855) — bảng xem trước Xuất Debit Note của MỘT
// đợt (Lần · Tháng · Năm): các lô của đợt + 4 dòng tổng tính trên CÙNG nền
// khóa lô đông lạnh mà [Lưu] phát hành, nên số xem trước ≡ số Công nợ nhận.
// Read-only; service chặn 404/409 bằng thông điệp nghiệp vụ.
accountingDebitRoutes.get('/debit-board/settlement-rounds/:roundId/debit-note-preview', OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const parsed = z.object({ roundId: z.coerce.number().int().positive() }).safeParse(req.params);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  res.json(await getDebitNoteRoundPreview(parsed.data.roundId));
}));

// FIN-01 (QA 28/11) — the per-lot variance table behind the export dialog's
// mismatch alert: the export basis each line would print vs the money the đợt
// recorded per line at chốt time, + the round's reconciliation trail. Read
// under the SAME clearance as the preview (office trio) — it reads the same
// frozen money and never writes.
accountingDebitRoutes.get('/debit-board/settlement-rounds/:roundId/variance', OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const parsed = z.object({ roundId: z.coerce.number().int().positive() }).safeParse(req.params);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  res.json(await getDebitSettlementRoundVariance(parsed.data.roundId));
}));

// FIN-01 — controlled reconciliation of the recorded closed total to Σ the
// underlying charges: mandatory reason (the reason prompt on the export
// dialog), actor + old→new audit row (DEBIT_SETTLEMENT_ROUND_RECONCILED)
// inside the same transaction as the write, under the office trio. The
// export block is NOT lifted here — the preview's money law re-runs on the
// reconciled record and only a matching record previews/passes.
const reconcileRoundSchema = z.object({
  reason: z.string().trim().min(1, 'Vui lòng nhập lý do đối chiếu.').max(2000),
});

accountingDebitRoutes.post('/debit-board/settlement-rounds/:roundId/reconcile', declareMaterialWrite('accounting.debit-board.settlement-round.reconcile', { method: 'POST', path: '/api/accounting/debit-board/settlement-rounds/:roundId/reconcile' }), OFFICE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const id = z.object({ roundId: z.coerce.number().int().positive() }).safeParse(req.params);
  if (!id.success) throw new ApiError(400, id.error.issues.map((i) => i.message).join('; '));
  const parsed = reconcileRoundSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.DEBIT_BOARD_SETTLEMENT_ROUND_RECONCILE,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { roundId: id.data.roundId, reason: parsed.data.reason, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 200,
    create: (tx) => reconcileDebitSettlementRound({
      roundId: id.data.roundId,
      reason: parsed.data.reason,
      actor: user,
    }, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

accountingDebitRoutes.post('/debit-board/settlement-rounds', declareMaterialWrite('accounting.debit-board.settlement-round.create', { method: 'POST', path: '/api/accounting/debit-board/settlement-rounds' }),  SETTLEMENT_ROUND_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const user = getUser(req);
  const parsed = settlementRoundSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc.');
  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.DEBIT_BOARD_SETTLEMENT_ROUND_CREATE,
    idempotencyKey: getRequestIdempotencyKey(req),
    payload: { ...parsed.data, userId: user.userId },
    createdBy: user.userId,
    responseStatusCode: 201,
    create: (tx) => createDebitSettlementRound({ ...parsed.data, userId: user.userId }, tx),
  });
  res.status(outcome.statusCode).json(outcome.result);
}));

export default accountingDebitRoutes;

// Task 2.3 (18/11) — Bảng Ghép bộ Debit: ONE per-lot 6-group rollup read by
// BOTH surfaces (staff /accounting/ghep-bo-debit và CUS /shipments-debit).
// Guard = the debit-summary set (office trio + CUS): the endpoint IS the CUS
// settlement list too, and the CUS half of the scope resolves inside the
// service through cusVisibilityCondition (own-only; `team: 'true'` widens to
// the ACTIVE groups). Staff roles pass unscoped. Read-only — no
// declareMaterialWrite/idempotency needed.
const DEBIT_MERGE_ROLES = requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.CUS);

accountingDebitRoutes.get('/debit-merge', DEBIT_MERGE_ROLES, asyncHandler(async (req: Request, res: Response) => {
  const parsed = debitMergeQuerySchema.safeParse(req.query);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues.map((i) => i.message).join('; '));
  res.json(await getDebitMergeBoard({ ...parsed.data, actor: getUser(req) }));
}));
