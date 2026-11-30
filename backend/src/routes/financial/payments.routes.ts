import { eq } from 'drizzle-orm';
import { replayCashAction } from '../../services/cash-command-replay.service';
import { getOutstandingAdvanceBalances } from '../../services/advance-shared.service';
import { receiptCommandIdentity, vendorCommandIdentity, driverCommandIdentity } from '../../services/cash-command-identity.service';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  Role,
  createPaymentSchema,
  createAdjustmentSchema,
  vendorPaymentSchema,
  commissionSchema,
  driverPayoutSchema,
  treasuryAccountSetupSchema,
  treasuryAccountFundSchema,
} from '@tingting/shared';
import type { PayablesCategory } from '@tingting/shared';
import { db } from '../../db';
import { parseId } from '../utils/parse-id';
import * as s from '../../db/schema';
import { requireRoles } from '../../middleware/casbin';
import { asyncHandler } from '../../middleware/asyncHandler';
import * as financialService from '../../services/financial.service';
import {
  getCarrierPayableStatement,
  getSupplierStatement,
  exportSupplierStatementXlsx,
  exportSupplierStatementHtml,
  attachmentDisposition,
  normalizeDateParam,
  assertValidStatementRange,
} from '../../services/statement.service';
import { formatLocalDate } from '../../lib/format';
import { invalidateReportCaches } from '../../lib/report-cache';
import { getPayablesSummary, paginatePayablesSummary, payablesSummarySortQuerySchema, filterAgingByBucket } from '../../services/aging.service';
import { parsePagination } from '../utils/pagination';
import { throwValidation } from '../../lib/validation';
import { requestCommissionGovernance } from '../../services/commission.service';
import {
  requestPaymentReceiptGovernance,
  requestPaymentRefundGovernance,
  loadPaymentReceiptResultTx,
} from '../../services/payment-allocation.service';
import {
  autoApplyGovernanceAction,
} from '../../services/adjustment-governance.service';
import {
  applyDirectMoneyGovernanceAction,
} from '../../services/governance-transition.service';
import { getUser } from '../../middleware/auth';
import { registerAuditEvent } from '../../services/audit-registry';
import { AuditEvent } from '../../services/audit-types';
import { IDEMPOTENCY_ENDPOINTS, resolveIdempotencyKey, runIdempotent } from '../../services/idempotency.service';
import { ApiError } from '../../errors';
import { declareMaterialWrite } from '../../middleware/material-write';
import {
  getTreasuryPosition,
  listTreasuryLedger,
  projectTreasurySourceBreakdown,
  requestTreasuryAccountSetup,
  updateTreasuryAccountFund,
  requestTreasuryCutover,
  requestTreasuryMovementReversal,
  sortTreasuryPositions,
  TREASURY_SORT_KEYS,
} from '../../services/treasury.service';

const PAYABLES_CATEGORIES = new Set<string>(['fuel', 'ancillary', 'commission', 'carrier']);

const treasuryPaymentFieldsSchema = z.object({
  treasuryAccountId: z.coerce.number().int().positive().optional(),
  valueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày giá trị phải có định dạng YYYY-MM-DD').optional(),
  physicalReference: z.string().trim().min(1).max(160).optional(),
});
const createPaymentWithTreasurySchema = z.intersection(createPaymentSchema, treasuryPaymentFieldsSchema.extend({ unappliedOnly: z.boolean().optional() }));
const vendorPaymentWithTreasurySchema = vendorPaymentSchema.merge(treasuryPaymentFieldsSchema);
const treasuryCutoverSchema = z.object({
  expectedVersion: z.number().int().positive(),
  cutoverAt: z.iso.datetime(),
  reason: z.string().trim().min(1).max(1000),
  cutoverEvidence: z.string().trim().min(1).max(255),
});
const treasuryReversalSchema = z.object({
  expectedVersion: z.number().int().positive(),
  reason: z.string().trim().min(1).max(1000),
  reversalEvidence: z.string().trim().min(1).max(255),
});

const router = Router()

registerAuditEvent('POST', '/api/commissions', AuditEvent.ENTITY_CREATED);
registerAuditEvent('POST', '/api/drivers/', '/payouts', AuditEvent.DRIVER_SALARY_RECORDED);

function getRequestIdempotencyKey(req: Request): string | undefined {
  const requestBody = req.body as Record<string, unknown> | undefined;
  return resolveIdempotencyKey({
    headerValue: req.header('Idempotency-Key'),
    requestId: requestBody?._requestId,
  });
}

// ─── Record payment ──────────────────────────────────────────────────────────

router.post('/payments/receive', declareMaterialWrite('payments.receive', { method: 'POST', path: '/api/payments/receive' }),  asyncHandler(async (req: Request, res: Response) => {
  const actor = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const data = createPaymentWithTreasurySchema.parse(req.body);
  const { result, replayed: idempotentReplay } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PAYMENTS_RECEIVE,
    idempotencyKey,
    payload: receiptCommandIdentity(data),
    createdBy: actor.userId,
    entityType: 'governance_action',
    replayResult: (snapshot, tx) => replayCashAction(tx, snapshot, actor, 'PAYMENT_RECEIPT'),
    create: (tx) => autoApplyGovernanceAction({
      make: (tx) => requestPaymentReceiptGovernance({
      payment: {
        customerId: data.customerId,
        unappliedOnly: data.unappliedOnly,
        receiptId: data.receiptId,
        amount: data.amount,
        payments: data.payments?.map((payment) => ({
          tripId: payment.tripId,
          amount: payment.amount,
        })),
        treasuryAccountId: data.treasuryAccountId,
        valueDate: data.valueDate,
        physicalReference: data.physicalReference,
      },
      makerId: actor.userId,
      makerRole: actor.role,
      transaction: tx,
    }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
  });
  // Money now applies at request time (phê duyệt removed 2026-09-10) — refresh
  // report caches the way the old approve step did.
  res.locals.auditEntityId = result.id;
  res.locals.auditEntityKey = result.subjectKey ?? data.receiptId;
  // SIL-1247 — the wire contract is PaymentReceiptResponse: the dialog's
  // allocation table ("tiền vào khoản nào, còn lại bao nhiêu chưa phân bổ")
  // reads result.allocations. The governance run only carries the apply
  // applicationResult (no allocation rows — it crashed the dialog with
  // 'n.allocations is undefined'), so the response is rebuilt from the
  // receipt the applicationResult names. Audit identity stays the action's.
  const actionPayload: unknown = result;
  const applied: unknown = (actionPayload !== null && typeof actionPayload === 'object' && 'applicationResult' in actionPayload)
    ? actionPayload.applicationResult
    : null;
  const paymentReceiptId = (applied !== null && typeof applied === 'object' && 'paymentReceiptId' in applied && typeof applied.paymentReceiptId === 'number')
    ? applied.paymentReceiptId
    : null;
  // SIL-1445 — an identical re-submit replays at apply level (created:false)
  // even under a fresh idempotency key: serve it as a replay (200) whose
  // result points at the receipt already on file ("trả kết quả đã ghi nhận và
  // chỉ rõ phiếu cũ") instead of pretending a new one was recorded.
  const applyReplayed = applied !== null && typeof applied === 'object' && 'created' in applied && applied.created === false;
  const replayed = idempotentReplay || applyReplayed;
  if (!replayed) await invalidateReportCaches();
  const wireResult = paymentReceiptId != null
    ? await loadPaymentReceiptResultTx(db, paymentReceiptId)
    : result;
  res.status(replayed ? 200 : 201).json({ result: wireResult, replayed });
}));

const paymentRefundRequestSchema = z.object({
  amount: z.coerce.number().int().positive(),
  reason: z.string().trim().min(1, 'Lý do hoàn tiền là bắt buộc').max(1000),
});

router.post(
  '/payments/receipts/:id/refunds', declareMaterialWrite('payment-refunds.create', { method: 'POST', path: '/api/payments/receipts/:id/refunds' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT),
  asyncHandler(async (req: Request, res: Response) => {
    const paymentReceiptId = Number(req.params.id);
    if (!Number.isInteger(paymentReceiptId) || paymentReceiptId < 1) {
      throw new ApiError(400, 'paymentReceiptId không hợp lệ');
    }
    const data = paymentRefundRequestSchema.parse(req.body);
    const actor = getUser(req);
    const idempotencyKey = getRequestIdempotencyKey(req);
    const { result, replayed } = await runIdempotent({
      endpoint: IDEMPOTENCY_ENDPOINTS.PAYMENT_REFUNDS_CREATE,
      idempotencyKey,
      payload: {
        paymentReceiptId,
        amount: data.amount,
        reason: data.reason,
        makerId: actor.userId,
        makerRole: actor.role,
      },
      createdBy: actor.userId,
      entityType: 'governance_action',
      create: (tx) => autoApplyGovernanceAction({
      make: (tx) => requestPaymentRefundGovernance({
        paymentReceiptId,
        amount: data.amount,
        reason: data.reason,
        makerId: actor.userId,
        makerRole: actor.role,
        transaction: tx,
      }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
    });
    res.locals.auditEntityId = result.id;
    res.status(replayed ? 200 : 201).json(idempotencyKey ? { ...result, replayed } : result);
  }),
);

// ─── Adjustment ──────────────────────────────────────────────────────────────

router.post('/adjustments', declareMaterialWrite('financial-adjustments.create', { method: 'POST', path: '/api/adjustments' }),  asyncHandler(async (req: Request, res: Response) => {
  const data = createAdjustmentSchema.parse(req.body);
  const actor = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const { result, replayed, statusCode } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.FINANCIAL_ADJUSTMENT_CREATE,
    idempotencyKey,
    payload: {
      actorId: actor.userId,
      actorRole: actor.role,
      ...data,
    },
    createdBy: actor.userId,
    entityType: 'governance_action',
    responseStatusCode: 201,
    // 2026-09-11 maker-checker removal: apply directly in-request.
    // createAdjustment already calls autoApplyGovernanceAction internally —
    // wrapping again causes double-apply (version 7→8 then 8→9 mismatch).
    create: (tx) => financialService.createAdjustment({
      tripId: data.tripId,
      amount: data.amount,
      note: data.note,
      signedAgreementRef: data.signedAgreementRef,
      makerId: actor.userId,
      makerRole: actor.role,
      expectedTripVersion: data.expectedVersion,
      transaction: tx,
    }),
    getEntityId: (action) => action.id,
  });
  res.locals.auditEntityId = result.id;
  res.locals.auditEntityKey = result.subjectKey;
  res.status(statusCode).json(idempotencyKey ? { ...result, replayed } : result);
}));

router.post('/payments/vendor', declareMaterialWrite('payments.vendor', { method: 'POST', path: '/api/payments/vendor' }),  asyncHandler(async (req: Request, res: Response) => {
  const actor = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const data = vendorPaymentWithTreasurySchema.parse(req.body);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PAYMENTS_VENDOR,
    idempotencyKey,
    payload: vendorCommandIdentity({ ...data, amount: String(data.amount) }),
    createdBy: actor.userId,
    entityType: 'governance_action',
    replayResult: (snapshot, tx) => replayCashAction(tx, snapshot, actor, 'VENDOR_PAYMENT'),
    create: (tx) => autoApplyGovernanceAction({
      make: (tx) => financialService.requestVendorPaymentGovernance({
      payment: { ...data, amount: String(data.amount) },
      makerId: actor.userId,
      makerRole: actor.role,
      transaction: tx,
    }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
  });
  // Money now applies at request time (phê duyệt removed 2026-09-10) — refresh
  // report caches the way the old approve step did.
  if (!replayed) await invalidateReportCaches();
  res.locals.auditEntityId = result.id;
  res.locals.auditEntityKey = result.subjectKey ?? data.receiptId;
  const statusCode = replayed ? 200 : (idempotencyKey ? 201 : 200);
  res.status(statusCode).json(idempotencyKey ? { ...result, replayed } : result);
}));

router.post('/payments/carrier', declareMaterialWrite('payments.carrier', { method: 'POST', path: '/api/payments/carrier' }),  asyncHandler(async (req: Request, res: Response) => {
  const actor = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const data = vendorPaymentWithTreasurySchema.parse(req.body);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.PAYMENTS_CARRIER,
    idempotencyKey,
    payload: vendorCommandIdentity({ ...data, amount: String(data.amount) }),
    createdBy: actor.userId,
    entityType: 'governance_action',
    replayResult: (snapshot, tx) => replayCashAction(tx, snapshot, actor, 'CARRIER_PAYMENT'),
    create: (tx) => autoApplyGovernanceAction({
      make: (tx) => financialService.requestCarrierPaymentGovernance({
      payment: { ...data, amount: String(data.amount) },
      makerId: actor.userId,
      makerRole: actor.role,
      transaction: tx,
    }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
  });
  // Money now applies at request time (phê duyệt removed 2026-09-10) — refresh
  // report caches the way the old approve step did.
  if (!replayed) await invalidateReportCaches();
  res.locals.auditEntityId = result.id;
  res.locals.auditEntityKey = result.subjectKey ?? data.receiptId;
  const statusCode = replayed ? 200 : (idempotencyKey ? 201 : 200);
  res.status(statusCode).json(idempotencyKey ? { ...result, replayed } : result);
}));

router.get('/ledger/suppliers/:id/statement', asyncHandler(async (req: Request, res: Response) => {
  const supplierId = parseId(req.params.id, 'ID nhà cung cấp');
  const dateFrom = normalizeDateParam((req.query.dateFrom || req.query.date_from) as string | undefined);
  const dateTo = normalizeDateParam((req.query.dateTo || req.query.date_to) as string | undefined);
  res.json(await getSupplierStatement(supplierId, dateFrom, dateTo));
}));

router.get('/ledger/carriers/:id/statement', asyncHandler(async (req: Request, res: Response) => {
  const carrierId = parseId(req.params.id, 'ID nhà vận tải');
  const dateFrom = normalizeDateParam((req.query.dateFrom || req.query.date_from) as string | undefined);
  const dateTo = normalizeDateParam((req.query.dateTo || req.query.date_to) as string | undefined);
  res.json(await getCarrierPayableStatement(carrierId, dateFrom, dateTo));
}));

router.get('/ledger/suppliers/:id/statement/export', requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT), asyncHandler(async (req: Request, res: Response) => {
  const supplierId = parseId(req.params.id, 'ID nhà cung cấp');
  const dateFrom = normalizeDateParam((req.query.dateFrom || req.query.date_from) as string | undefined);
  const dateTo = normalizeDateParam((req.query.dateTo || req.query.date_to) as string | undefined);
  // SIL-1446 — same export contract as the customer statement: an inverted
  // range is a business 400, never a file of the applied period.
  assertValidStatementRange(dateFrom, dateTo);
  const format = (req.query.format as string) || 'xlsx';
  const data = await getSupplierStatement(supplierId, dateFrom, dateTo);

  const dateStr = formatLocalDate();

  if (format === 'pdf') {
    const html = await exportSupplierStatementHtml(data, dateStr);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
    return;
  }

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', attachmentDisposition(`sao-ke-ncc-${data.supplier.name}-${dateStr}.xlsx`));
  await exportSupplierStatementXlsx(data, dateStr, res);
}));

router.get('/reports/payables-summary', asyncHandler(async (req: Request, res: Response) => {
  const asOfDate = typeof req.query.asOfDate === 'string' ? req.query.asOfDate : undefined;
  const rawCategory = typeof req.query.category === 'string' ? req.query.category : undefined;
  const category: PayablesCategory | undefined =
    rawCategory && PAYABLES_CATEGORIES.has(rawCategory) ? (rawCategory as PayablesCategory) : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const rawBucket = typeof req.query.bucket === 'string' ? req.query.bucket : undefined;
  const bucket = rawBucket && ['current', 'd30', 'd60', 'over90', 'overdue'].includes(rawBucket)
    ? (rawBucket as 'current' | 'd30' | 'd60' | 'over90' | 'overdue')
    : 'all';
  const { page, limit } = parsePagination(req, { limit: 500, maxLimit: 500 });
  // Sort params are whitelist-validated separately so the rest of this route's
  // hand-parsed query surface (asOfDate/category/search/bucket) stays untouched.
  const sort = payablesSummarySortQuerySchema.safeParse(req.query);
  if (!sort.success) throwValidation(sort.error);
  const summary = await getPayablesSummary({ asOfDate, category });
  // /payables bucket pills narrow the item list BEFORE search/pagination, so
  // `totals` scopes to the filtered+searched set; headline and due-group
  // numbers stay full-set (KPI strip invariant) via the pass-through envelope.
  const items = filterAgingByBucket(summary.items, bucket);
  res.json(paginatePayablesSummary({ ...summary, items }, { search, page, limit, ...sort.data }));
}));

// ─── Commission (manual posting) ────────────────────────────────────────────
// Records a commission payable owed to a supplier (VENDOR ledger, COMMISSION
// txnType). ADMIN/MANAGER/ACCOUNTANT only.

router.post('/commissions', declareMaterialWrite('commissions.create', { method: 'POST', path: '/api/commissions' }),  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT), asyncHandler(async (req: Request, res: Response) => {
  const actor = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const data = commissionSchema.parse(req.body);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.COMMISSIONS_CREATE,
    idempotencyKey,
    payload: {
      supplierId: data.supplierId,
      amount: Number(data.amount),
      tripId: data.tripId ?? null,
      note: data.note?.trim() || '',
      makerId: actor.userId,
      makerRole: actor.role,
    },
    createdBy: actor.userId,
    entityType: 'governance_action',
    create: (tx) => autoApplyGovernanceAction({
      make: (tx) => requestCommissionGovernance({
      commission: data,
      makerId: actor.userId,
      makerRole: actor.role,
      transaction: tx,
    }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
  });
  // Money now applies at request time (phê duyệt removed 2026-09-10) — refresh
  // report caches the way the old approve step did.
  if (!replayed) await invalidateReportCaches();
  res.locals.auditEntityId = result.id;
  res.locals.auditEntityKey = result.subjectKey ?? "Quyết định chưa có tên";
  res.status(replayed ? 200 : 201).json(idempotencyKey ? { ...result, replayed } : result);
}));

// ─── Driver payout (B1 — feedback202606 GAP 4) ──────────────────────────────
// Records a driver salary/cash payout. Posts a DRIVER_PAYOUT debit on the
// DRIVER ledger. MANAGER/ACCOUNTANT only — drivers may not record their own
// payouts (DRIVER/FORWARDER denied by requireRoles).

router.post('/drivers/:driverId/payouts', declareMaterialWrite('drivers.payout', { method: 'POST', path: '/api/drivers/:driverId/payouts' }),  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT), asyncHandler(async (req: Request, res: Response) => {
  const driverId = parseInt(req.params.driverId as string, 10);
  if (!Number.isFinite(driverId) || driverId <= 0) {
    throw new ApiError(400, 'driverId không hợp lệ');
  }
  const actor = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const data = driverPayoutSchema.merge(treasuryPaymentFieldsSchema).parse(req.body);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.DRIVER_PAYOUT,
    idempotencyKey,
    payload: driverCommandIdentity({ ...data, driverId }),
    createdBy: actor.userId,
    entityType: 'governance_action',
    replayResult: (snapshot, tx) => replayCashAction(tx, snapshot, actor, 'DRIVER_PAYOUT'),
    create: (tx) => autoApplyGovernanceAction({
      make: (tx) => financialService.requestDriverPayoutGovernance({
      payout: {
        driverId,
        treasuryAccountId: data.treasuryAccountId,
        valueDate: data.valueDate,
        physicalReference: data.physicalReference,
        amount: data.amount,
        method: data.method,
        payoutDate: data.payoutDate,
        note: data.note,
        receiptId: data.receiptId,
      },
      makerId: actor.userId,
      makerRole: actor.role,
      transaction: tx,
    }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
  });
  // Money now applies at request time (phê duyệt removed 2026-09-10) — refresh
  // report caches the way the old approve step did.
  if (!replayed) await invalidateReportCaches();
  res.locals.auditEntityId = result.id;
  res.locals.auditEntityKey = result.subjectKey ?? "Quyết định chưa có tên";
  res.status(replayed ? 200 : 201).json(idempotencyKey ? { ...result, replayed } : result);
}));

// Sort params for the treasury position table — optional; absent params keep
// the account-query order. Keys mirror TREASURY_SORT_KEYS in the service.
const treasuryPositionSortQuerySchema = z.object({
  sortBy: z.enum(TREASURY_SORT_KEYS).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
});

router.get('/finance/treasury/position', requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT), asyncHandler(async (req: Request, res: Response) => {
  const parsedSort = treasuryPositionSortQuerySchema.safeParse({
    sortBy: req.query.sortBy,
    sortDir: req.query.sortDir,
  });
  if (!parsedSort.success) {
    throw new ApiError(400, 'Tham số sắp xếp không hợp lệ');
  }
  const positions = await db.transaction(async (tx) => {
    const accounts = await tx.select({ id: s.treasuryAccounts.id })
      .from(s.treasuryAccounts).where(eq(s.treasuryAccounts.status, 'ACTIVE'));
    return Promise.all(accounts.map(account => getTreasuryPosition(account.id, tx)));
  });
  // Card 20261002_291: the summary bar's fifth figure — the same canonical
  // outstanding the OPS fund book shows (min(đã ứng, đã cấp) − đã tiêu).
  const { totalOutstanding } = await getOutstandingAdvanceBalances();
  res.json({
    asOf: new Date().toISOString(),
    currency: 'VND',
    coverage: positions.length === 0
      ? 'UNAVAILABLE'
      : positions.some(position => position.completeness === 'PARTIAL') ? 'PARTIAL' : 'COMPLETE',
    accounts: sortTreasuryPositions(positions, parsedSort.data.sortBy, parsedSort.data.sortDir),
    // Sổ quỹ đối soát (ticket 18/11 Task 3.5a): the per-fund read projection —
    // sums are order-independent, so it projects the positions before sorting.
    // K6.17: bốn nguồn tiền (tiền mặt · quỹ công ty · ACB hoàn cược · tạm ứng
    // của giao nhận); K6.51: bảng sổ quỹ (Số phiếu / đối tượng / mô tả …).
    fundBreakdown: projectTreasurySourceBreakdown(positions, totalOutstanding),
    ledger: await listTreasuryLedger(db),
    opsAdvance: { totalOutstanding },
  });
}));

router.post('/finance/treasury/accounts/setup', declareMaterialWrite('treasury.accounts.setup.request', { method: 'POST', path: '/api/finance/treasury/accounts/setup' }),  requireRoles(Role.ADMIN, Role.MANAGER), asyncHandler(async (req: Request, res: Response) => {
  const actor = getUser(req);
  const body = treasuryAccountSetupSchema.parse(req.body);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TREASURY_ACCOUNT_SETUP,
    idempotencyKey: resolveIdempotencyKey({ headerValue: req.header('Idempotency-Key') }),
    payload: body,
    createdBy: actor.userId,
    entityType: 'governance_action',
    responseStatusCode: 202,
    create: (tx) => autoApplyGovernanceAction({
      make: (tx) => requestTreasuryAccountSetup({
        account: body,
        reason: body.reason,
        openingBalanceEvidence: body.openingBalanceEvidence,
        makerId: actor.userId,
        makerRole: actor.role,
        transaction: tx,
      }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
  });
  // Money now applies at request time (phê duyệt removed 2026-09-10) — refresh
  // report caches the way the old approve step did.
  if (!replayed) await invalidateReportCaches();
  res.locals.auditEntityId = result.id;
  res.status(replayed ? 200 : 202).json({ ...result, replayed });
}));

router.patch('/finance/treasury/accounts/:id/fund', declareMaterialWrite('treasury.accounts.fund.update', { method: 'PATCH', path: '/api/finance/treasury/accounts/:id/fund' }),  requireRoles(Role.ADMIN, Role.MANAGER), asyncHandler(async (req: Request, res: Response) => {
  const actor = getUser(req);
  const accountId = parseId(req.params.id);
  const body = treasuryAccountFundSchema.parse(req.body);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TREASURY_ACCOUNT_FUND,
    idempotencyKey: resolveIdempotencyKey({ headerValue: req.header('Idempotency-Key') }),
    payload: { accountId, ...body }, createdBy: actor.userId, entityType: 'treasury_account',
    create: tx => updateTreasuryAccountFund(tx, accountId, body, actor),
  });
  res.locals.auditEntityId = accountId;
  res.json({ ...result, replayed });
}));

router.post('/finance/treasury/accounts/:id/cutover', declareMaterialWrite('treasury.accounts.cutover.request', { method: 'POST', path: '/api/finance/treasury/accounts/:id/cutover' }),  requireRoles(Role.ADMIN, Role.MANAGER), asyncHandler(async (req: Request, res: Response) => {
  const actor = getUser(req);
  const accountId = z.coerce.number().int().positive().parse(req.params.id);
  const body = treasuryCutoverSchema.parse(req.body);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TREASURY_ACCOUNT_CUTOVER,
    idempotencyKey: resolveIdempotencyKey({ headerValue: req.header('Idempotency-Key') }),
    payload: { accountId, ...body },
    createdBy: actor.userId,
    entityType: 'governance_action',
    responseStatusCode: 202,
    create: (tx) => autoApplyGovernanceAction({
      make: (tx) => requestTreasuryCutover({
        accountId,
        ...body,
        makerId: actor.userId,
        makerRole: actor.role,
        transaction: tx,
      }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
  });
  // Money now applies at request time (phê duyệt removed 2026-09-10) — refresh
  // report caches the way the old approve step did.
  if (!replayed) await invalidateReportCaches();
  res.locals.auditEntityId = result.id;
  res.status(replayed ? 200 : 202).json({ ...result, replayed });
}));

router.post('/finance/treasury/movements/:id/reversal', declareMaterialWrite('treasury.movements.reversal.request', { method: 'POST', path: '/api/finance/treasury/movements/:id/reversal' }),  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT), asyncHandler(async (req: Request, res: Response) => {
  const actor = getUser(req);
  const movementId = z.coerce.number().int().positive().parse(req.params.id);
  const body = treasuryReversalSchema.parse(req.body);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TREASURY_MOVEMENT_REVERSAL,
    idempotencyKey: resolveIdempotencyKey({ headerValue: req.header('Idempotency-Key') }),
    payload: { movementId, ...body },
    createdBy: actor.userId,
    entityType: 'governance_action',
    responseStatusCode: 202,
    create: (tx) => autoApplyGovernanceAction({
      make: (tx) => requestTreasuryMovementReversal({
        movementId,
        ...body,
        makerId: actor.userId,
        makerRole: actor.role,
        transaction: tx,
      }),
      apply: applyDirectMoneyGovernanceAction,
      actorId: actor.userId,
      actorRole: actor.role,
      transaction: tx,
    }),
  });
  // Money now applies at request time (phê duyệt removed 2026-09-10) — refresh
  // report caches the way the old approve step did.
  if (!replayed) await invalidateReportCaches();
  res.locals.auditEntityId = result.id;
  res.status(replayed ? 200 : 202).json({ ...result, replayed });
}));

export default router;
