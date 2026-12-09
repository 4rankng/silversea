// Shipment core leaf — CRUD, quick-create, and lifecycle transitions.
//
// `/api/shipments` list + create (+ `/quick` idempotent mobile create), the
// `/:id` root read/update/delete, status transitions, dispatch order issue,
// direct completion, fulfillment cancellation disposition, submit-for-dispatch,
// carrier allocations, recovery facts, and the intake support endpoints
// (operational sites, shipping lines, pricing preview).

import { Router } from 'express';
import { Role, SHIPMENT_INTAKE_MUTATION_ROLES, SHIPMENT_SITE_READ_ROLES, ShipmentStatus } from '@tingting/shared';
import { z } from 'zod';
import {
  cancelShipmentFulfillmentSchema,
  createShipmentSchema,
  CREATE_SHIPMENT_KEYS,
  QUICK_CREATE_SHIPMENT_KEYS,
  updateShipmentSchema,
  transitionShipmentStatusSchema,
  quickCreateShipmentSchema,
  submitShipmentForDispatchSchema,
  assignShipmentCarriersSchema,
  operationalSiteSchema,
  operationalSiteUpdateSchema,
  shipmentRecoveryRecordSchema,
  shipmentDebitSummaryQuerySchema,
  type BillingDocumentLine,
} from '@tingting/shared';
import type { Request, Response } from 'express';
import {
  createShipment,
  cancelShipmentFulfillment,
  completeShipmentDirect,
  createShipmentIdempotent,
  getShipment,
  getShipmentDetail,
  listShipmentsPaginated,
  ALLOCATION_STATUSES,
  type AllocationStatus,
  updateShipment,
  transitionShipmentStatus,
  softDeleteShipment,
} from '../../services/shipment.service';
import {
  listShipmentReferenceConflicts,
  normalizeDocumentReference,
} from '../../services/shipment-lifecycle-shared.service';
import { businessZoneDayEndExclusiveInstant, businessZoneDayStartInstant } from '../../services/container-date-filter';
import { assignShipmentCarriers, createOperationalSiteForIntake, createShippingLineForIntake, deleteOperationalSiteForAdmin, listOperationalSitesForAdmin, listOperationalSitesForIntake, listSharedWarehouseSitesForIntake, resolveOperationalSitesListQuery, submitShipmentForDispatch, updateOperationalSiteForAdmin } from '../../services/shipment-intake.service';
import { getShipmentDebitSummary } from '../../services/shipment-debit-summary.service';
import * as billingDocService from '../../services/billing-document.service';
import { buildLegacyXlsx, renderTemplatedXlsx } from '../../services/billing-export.service';
import { adjustShipmentCost, createConsolidatedDebitNote, createDebitNoteFromCostLock, listShipmentCostAdjustments, listShipmentCostLockHistory, lockShipmentCost, unlockShipmentCost } from '../../services/shipment-cost-lock.service';
import { buildRoundExportReconciliation } from '../../services/debit-settlement-rounds.service';
import { assertNoPendingApprovalFees } from '../../services/shipment-pending-fees.service';
import { db } from '../../db';
import { issueFulfillmentDispatchOrder } from '../../services/dispatch-planning.service';
import { resolveShipmentPricingProjection } from '../../services/pricing.service';
import { recordShipmentRecovery } from '../../services/shipment-recovery.service';
import { requireRoles } from '../../middleware/casbin';
import { getUser } from '../../middleware/auth';
import { asyncHandler } from '../../middleware/asyncHandler';
import { parsePagination } from '../utils/pagination';
import { throwValidation } from '../../lib/validation';
import { ApiError } from '../../errors';
import { IDEMPOTENCY_ENDPOINTS } from '../../services/idempotency.service';
import { getShipmentDebitDetail, saveDebitEdits } from '../../services/shipment-debit-detail.service';
import { searchBillBook } from '../../services/bill-book-search.service';
import { assertCusLotVisible } from '../../services/cus-visibility.service';
import { SHIPMENT_AUDIT_SCOPES, withShipmentAuditDiff } from '../../services/shipment-audit-diff.service';
import { getRequestIdempotencyKey } from '../utils/idempotency';
import { declareNonMaterialWrite } from '../../middleware/material-write';
import { declareMaterialWrite } from '../../middleware/material-write';
import {
  assertKnownShipmentKeys,
  parseId,
  requireShipmentIdempotencyKey,
  runShipmentWrite,
  sendShipmentWrite,
} from './shipment-shared';

const fulfillmentDispatchSchema = z.object({
  fulfillmentId: z.number().int().positive(),
  expectedVersion: z.number().int().positive(),
  plannedStartAt: z.string().trim().min(1),
  // SIL-638 (id 742) TC1 — the declared "Giờ kết thúc" is the rig-claim
  // window. Optional so a legacy payload without one can still ride the
  // route-duration autofill; when present it WINS (never overridden).
  plannedEndAt: z.string().trim().min(1).optional(),
  endTimeConfirmed: z.boolean(),
  carrierType: z.enum(['OWN', 'EXTERNAL']),
  cargoTypeId: z.number().int().positive().optional().nullable(),
  truckId: z.number().int().positive().optional().nullable(),
  driverId: z.number().int().positive().optional().nullable(),
  trailerId: z.number().int().positive().optional().nullable(),
  containerTypeId: z.number().int().positive().optional().nullable(),
  pricingRateKey: z.string().trim().max(32).optional().nullable(),
  externalCarrierId: z.number().int().positive().optional().nullable(),
  externalCarrierVehicleId: z.number().int().positive().optional().nullable(),
  externalPlateNumber: z.string().trim().max(20).optional().nullable(),
  externalDriverName: z.string().trim().max(100).optional().nullable(),
  externalDriverPhone: z.string().trim().max(20).optional().nullable(),
  // Warn-once overlap contract (card 061026172804 family) — the issue path is
  // a caller of the shared guard and must carry the confirm flag like the
  // plan-save and reassign endpoints, or its warn has no path on (review B2).
  rigOverlapCompletedConfirmed: z.boolean().optional(),
  // SIL-638 (id 742) TC6(2) — the kẹp 2×20' weight-overload gate is a soft
  // warning: the first attempt refuses with KEP_WEIGHT_WARNING (DOC verbatim
  // text) and the dispatcher's confirmed retry carries this flag to proceed.
  kepWeightWarningConfirmed: z.boolean().optional(),
  // Card B 18/10 (B.2) — the plate-less EXTERNAL issue warn-once retry: the
  // first attempt is refused with PLATE_DEFERRED_CONFIRM; the operator's
  // confirmed retry carries this flag.
  plateDeferredConfirmed: z.boolean().optional(),
});

const completeShipmentDirectSchema = z.object({
  expectedVersion: z.number().int().positive(),
  vatRate: z.union([
    z.literal(0),
    z.literal(0.05),
    z.literal(0.08),
    z.literal(0.1),
  ]),
  confirmZeroRevenue: z.boolean().optional(),
  // Allow the routine close to override the trip photo-evidence gate for trips
  // that legitimately have no CONTAINER/SEAL photo yet (mirrors the per-trip
  // `confirmNoPhoto` override in transitionTripStatus). Without this, an
  // IN_TRANSIT shipment whose trips have no photos could never be closed
  // directly, even though PRD Bước 5 only requires e-POD + POD paper +
  // expense scope + VAT.
  confirmNoPhoto: z.boolean().optional(),
  trips: z.array(z.object({
    tripId: z.number().int().positive(),
    expectedVersion: z.number().int().positive(),
  })).min(1).max(100),
});

const shipmentPricingPreviewSchema = z.object({
  customerId: z.number().int().positive(),
  routeId: z.number().int().positive().optional().nullable(),
  cargoMode: z.enum(['FCL', 'LCL']).optional().nullable(),
  cargoTypeId: z.number().int().positive().optional().nullable(),
  expectedDeliveryDate: z.string().trim().optional().nullable(),
  cargoWeightKg: z.coerce.number().positive().optional().nullable(),
  containerCount: z.number().int().positive().optional().nullable(),
  containerTypeIds: z.array(z.number().int().positive()).optional(),
});

const coreRoutes = Router()

function resolveDriverNotes(input: { driverNotes?: string | null; operationalNotes?: string | null }) {
  return input.driverNotes !== undefined ? input.driverNotes : input.operationalNotes;
}

function toShipmentRecoveryFactPayload(fact: {
  id: number;
  version: number;
  shipmentContainerId: number | null;
  kind: string;
  status: string;
  expectedAmount: string;
  recoveredAmount: string;
  outstandingAmount: string;
  sourceExpenseId: number | null;
  sourceVersion: string | null;
  waiverReason: string | null;
}) {
  return {
    id: fact.id,
    version: fact.version,
    shipmentContainerId: fact.shipmentContainerId,
    kind: fact.kind as 'DEPOSIT' | 'REPAIR' | 'OTHER',
    status: fact.status as 'OPEN' | 'PARTIAL' | 'RECOVERED' | 'WAIVED',
    expectedAmount: fact.expectedAmount,
    recoveredAmount: fact.recoveredAmount,
    outstandingAmount: fact.outstandingAmount,
    sourceExpenseId: fact.sourceExpenseId,
    sourceVersion: fact.sourceVersion,
    waiverReason: fact.waiverReason,
  };
}

coreRoutes.post(
  '/:id/recovery-facts', declareMaterialWrite('shipments.recovery.record', { method: 'POST', path: '/api/shipments/:id/recovery-facts' }), 
  requireRoles(Role.OPS, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    const parsed = shipmentRecoveryRecordSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_RECOVERY_RECORD,
      { shipmentId, data: parsed.data },
      async (tx) => {
        const fact = await recordShipmentRecovery({
          ...parsed.data,
          actor: getUser(req),
          transaction: tx,
        });
        if (fact.shipmentId !== shipmentId) {
          throw new ApiError(409, 'Chi phí thu hồi không thuộc lô hàng trên đường dẫn yêu cầu.');
        }
        return {
          body: { fact: toShipmentRecoveryFactPayload(fact) },
          status: parsed.data.expectedRecoveryVersion === 0 ? 201 : 200,
          auditEntityId: shipmentId,
          auditEntityKey: `shipment-${shipmentId}`,
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

// ─── GET / — paginated list ────────────────────────────────────────────────
coreRoutes.get('/', asyncHandler(async (req: Request, res: Response) => {
  const { page, limit } = parsePagination(req);
  const customerIdVal = (req.query.customerId || req.query.customer_id) as string | undefined;
  const statusVal = req.query.status as string | undefined;
  const q = typeof req.query.q === 'string' && req.query.q.trim().length > 0
    ? req.query.q.trim()
    : undefined;
  if (q && q.length > 100) {
    throw new ApiError(400, 'Từ khóa tìm kiếm không được vượt quá 100 ký tự');
  }

  // Validate the status filter early — an invalid enum value would otherwise
  // silently return an empty list, hiding a client bug. Comma-separated sets
  // are also accepted so the dispatch master plan can fetch the full
  // operational range (READY_FOR_DISPATCH → COMPLETED) in one request.
  let status: ShipmentStatus | ShipmentStatus[] | undefined;
  if (statusVal !== undefined) {
    const requested = statusVal.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
    const invalid = requested.find((part) => !Object.values(ShipmentStatus).includes(part as ShipmentStatus));
    if (requested.length === 0 || invalid) {
      throw new ApiError(400, 'Trạng thái lô hàng không hợp lệ');
    }
    status = requested.length === 1
      ? requested[0] as ShipmentStatus
      : requested as ShipmentStatus[];
  }

  // W4 20260805_03 §"Bổ sung các trường Filter tìm kiếm": trade direction,
  // Ngày đóng/trả range, Số Bill/Book.
  const tradeDirection = req.query.tradeDirection === 'IMPORT' || req.query.tradeDirection === 'EXPORT'
    ? (req.query.tradeDirection as 'IMPORT' | 'EXPORT')
    : undefined;
  const blNumber = typeof req.query.blNumber === 'string' && req.query.blNumber.trim().length > 0
    ? req.query.blNumber.trim()
    : undefined;
  if (blNumber && blNumber.length > 50) {
    throw new ApiError(400, 'Số B/L không được vượt quá 50 ký tự');
  }
  const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom.trim().length > 0
    ? req.query.dateFrom.trim()
    : undefined;
  const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo.trim().length > 0
    ? req.query.dateTo.trim()
    : undefined;
  // Card 261022201006b: only canonical YYYY-MM-DD business days or
  // tz-qualified instants — anything else would parse in the SERVER timezone
  // and leak rows across the VN 00:00/23:59 boundary (see
  // businessZoneDayStartInstant grammar).
  if (dateFrom && businessZoneDayStartInstant(dateFrom) === null) {
    throw new ApiError(400, 'dateFrom không hợp lệ');
  }
  if (dateTo && businessZoneDayEndExclusiveInstant(dateTo) === null) {
    throw new ApiError(400, 'dateTo không hợp lệ');
  }

  // Dispatch master-plan ("Kế hoạch Tổng quát") filters: delivery-date range on
  // expectedDeliveryDate and derived carrier-allocation coverage.
  const deliveryDateFrom = typeof req.query.deliveryDateFrom === 'string' && req.query.deliveryDateFrom.trim().length > 0
    ? req.query.deliveryDateFrom.trim()
    : undefined;
  const deliveryDateTo = typeof req.query.deliveryDateTo === 'string' && req.query.deliveryDateTo.trim().length > 0
    ? req.query.deliveryDateTo.trim()
    : undefined;
  if (deliveryDateFrom && isNaN(new Date(deliveryDateFrom).getTime())) {
    throw new ApiError(400, 'deliveryDateFrom không hợp lệ');
  }
  if (deliveryDateTo && isNaN(new Date(deliveryDateTo).getTime())) {
    throw new ApiError(400, 'deliveryDateTo không hợp lệ');
  }
  const allocationStatusVal = req.query.allocationStatus as string | undefined;
  let allocationStatus: AllocationStatus | undefined;
  if (allocationStatusVal !== undefined && allocationStatusVal.trim().length > 0) {
    if (!ALLOCATION_STATUSES.includes(allocationStatusVal as AllocationStatus)) {
      throw new ApiError(400, 'Trạng thái phân bổ không hợp lệ');
    }
    allocationStatus = allocationStatusVal as AllocationStatus;
  }

  // K4.7 (SIL-952): the Biển số scope — strict values, empty means Tất cả.
  const plateStatusVal = typeof req.query.plateStatus === 'string' ? req.query.plateStatus.trim() : undefined;
  let plateStatus: 'PLATED' | 'UNPLATED' | undefined;
  if (plateStatusVal !== undefined && plateStatusVal.length > 0) {
    if (plateStatusVal !== 'PLATED' && plateStatusVal !== 'UNPLATED') {
      throw new ApiError(400, 'Trạng thái biển số lọc không hợp lệ');
    }
    plateStatus = plateStatusVal;
  }

  // Dispatch master-plan Lạch Huyện facets: repeatable `portIds` /
  // `carrierKeys` params, OR within one facet, AND across facets. Strict
  // boundary parsing with Vietnamese 400s.
  const rawPortIds = Array.isArray(req.query.portIds) ? req.query.portIds : [req.query.portIds];
  const portIds: number[] = [];
  for (const raw of rawPortIds) {
    if (raw == null || String(raw).trim() === '') continue;
    const id = Number(String(raw).trim());
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(400, 'Cảng lọc không hợp lệ');
    }
    portIds.push(id);
  }
  if (new Set(portIds).size !== portIds.length) portIds.splice(0, portIds.length, ...new Set(portIds));
  if (portIds.length > 50) {
    throw new ApiError(400, 'Chỉ được chọn tối đa 50 cảng');
  }
  const rawCarrierKeys = Array.isArray(req.query.carrierKeys) ? req.query.carrierKeys : [req.query.carrierKeys];
  const carrierKeys: string[] = [];
  for (const raw of rawCarrierKeys) {
    if (raw == null || String(raw).trim() === '') continue;
    const key = String(raw).trim();
    if (!/^(OWN|UNASSIGNED|EXTERNAL:[1-9]\d*)$/.test(key)) {
      throw new ApiError(400, 'Nhà xe lọc không hợp lệ');
    }
    carrierKeys.push(key);
  }
  const uniqueCarrierKeys = [...new Set(carrierKeys)];
  if (uniqueCarrierKeys.length > 50) {
    throw new ApiError(400, 'Chỉ được chọn tối đa 50 nhà xe');
  }

  // Card 171026154000: Loại hàng scope — strict values, empty string means
  // "Tất cả" (no scope).
  const cargoModeVal = typeof req.query.cargoMode === 'string' ? req.query.cargoMode.trim() : undefined;
  let cargoMode: 'FCL' | 'LCL' | undefined;
  if (cargoModeVal !== undefined && cargoModeVal.length > 0) {
    if (cargoModeVal !== 'FCL' && cargoModeVal !== 'LCL') {
      throw new ApiError(400, 'Loại hàng lọc không hợp lệ');
    }
    cargoMode = cargoModeVal;
  }

  const result = await listShipmentsPaginated({
    page,
    limit,
    customerId: customerIdVal ? parseInt(customerIdVal, 10) : undefined,
    status,
    q,
    tradeDirection,
    blNumber,
    dateFrom,
    dateTo,
    deliveryDateFrom,
    deliveryDateTo,
    allocationStatus,
    plateStatus,
    portIds: portIds.length > 0 ? portIds : undefined,
    carrierKeys: uniqueCarrierKeys.length > 0 ? uniqueCarrierKeys : undefined,
    cargoMode,
    includeDispatchSummary: req.query.includeDispatchSummary === 'true',
    dispatchPlanOrder: req.query.dispatchPlanOrder === 'true',
    actor: getUser(req),
  });
  res.json(result);
}));

// ─── GET /bill-book-search — ô "Cược" Bill/Book trên phơi phiếu ─────────────
//
// Kế toán gõ 1–4 chữ số; hệ thống dò trong các lô hàng còn sống (chưa xóa)
// theo bl_number/booking_ref và trả về tối đa 10 dòng gợi ý kèm Hãng tàu và
// Tên khách hàng. Chuỗi rỗng → [] không query, để ô trống không gây quét bảng.
const billBookSearchQuerySchema = z.object({
  digits: z.string().trim().max(4),
});
coreRoutes.get('/bill-book-search', requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.CUS), asyncHandler(async (req, res) => {
  const parsed = billBookSearchQuerySchema.safeParse(req.query);
  if (!parsed.success) throwValidation(parsed.error);
  if (parsed.data.digits.length > 0 && !/^[0-9]+$/.test(parsed.data.digits)) {
    throw new ApiError(400, 'Ô cược chỉ nhận ký tự số.');
  }
  res.json({ items: await searchBillBook(parsed.data.digits, getUser(req)) });
}));

// ─── GET /duplicate-check — pre-flight Bill/Booking/declaration guard ──────
//
// Customer feedback 2026-09-07: clerks used to discover a duplicate Bill
// only AFTER submitting the create form, when the system silently produced
// a second sibling shipment. This endpoint lets the create/edit form call
// in-line (debounced) to surface "Số Bill này đã được nhập bởi <user> lúc
// <HH:mm>" before the user clicks submit. Server still validates at write
// time, so this read is purely advisory.
const duplicateCheckQuerySchema = z.object({
  blNumber: z.string().trim().max(100).optional(),
  bookingRef: z.string().trim().max(100).optional(),
  declarationNumber: z.string().trim().max(50).optional(),
  excludeShipmentId: z.coerce.number().int().positive().optional(),
});

coreRoutes.get('/duplicate-check', asyncHandler(async (req: Request, res: Response) => {
  const parsed = duplicateCheckQuerySchema.safeParse(req.query);
  if (!parsed.success) throwValidation(parsed.error);
  const excludeShipmentId = parsed.data.excludeShipmentId ?? null;
  const blNumber = normalizeDocumentReference(parsed.data.blNumber);
  const bookingRef = normalizeDocumentReference(parsed.data.bookingRef);
  const declarationNumber = parsed.data.declarationNumber?.trim() || null;

  const conflicts = await listShipmentReferenceConflicts(
    { blNumber, bookingRef, declarationNumber },
    excludeShipmentId,
  );

  res.json({ conflicts });
}));
coreRoutes.post(
  '/:id/submit-for-dispatch', declareMaterialWrite('shipments.submit-for-dispatch', { method: 'POST', path: '/api/shipments/:id/submit-for-dispatch' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    // Nhóm CUS: chỉ gửi điều xe lô trong phạm vi thấy được.
    await assertCusLotVisible(shipmentId, getUser(req));
    const parsed = submitShipmentForDispatchSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const idempotencyKey = getRequestIdempotencyKey(req);
    const outcome = await submitShipmentForDispatch({
      shipmentId,
      expectedVersion: parsed.data.expectedVersion,
      idempotencyKey: idempotencyKey ?? '',
      actor: getUser(req),
      priority: parsed.data.priority,
      vehicleNeededBy: parsed.data.vehicleNeededBy ? new Date(parsed.data.vehicleNeededBy) : null,
      operationalNote: parsed.data.operationalNote,
      carrierAllocations: parsed.data.carrierAllocations,
    });
    res.json({ ...outcome.result, replayed: outcome.replayed });
  }),
);

coreRoutes.post(
  '/:id/carrier-allocations', declareMaterialWrite('shipments.carrier-allocations.assign', { method: 'POST', path: '/api/shipments/:id/carrier-allocations' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    // Nhóm CUS: chỉ phân xe lô trong phạm vi thấy được.
    await assertCusLotVisible(shipmentId, getUser(req));
    const parsed = assignShipmentCarriersSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    // Dispatch master-plan popover saves partial allocations (docx allows
    // under-allocation); the clerk submit flow keeps exact-match.
    const allowPartial = req.query.mode === 'partial';
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_CARRIER_ALLOCATIONS_ASSIGN,
      { shipmentId, data: parsed.data },
      async (tx) => {
        const assigned = await assignShipmentCarriers({
          shipmentId,
          expectedVersion: parsed.data.expectedVersion,
          carrierAllocations: parsed.data.carrierAllocations,
          actor: getUser(req),
          ...(allowPartial ? { allowPartial: true } : {}),
          transaction: tx,
        });
        return {
          body: assigned,
          status: 200,
          auditEntityId: shipmentId,
          auditEntityKey: assigned.shipment.shipmentCode ?? 'Lô hàng chưa có mã',
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

coreRoutes.get(
  '/operational-sites',
  requireRoles(...SHIPMENT_SITE_READ_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    // Card 261022093245: `?customerId=<id>` (customer-scoped, historical) or
    // `?scope=shared` (the shared Kho (CFS/Cảng) catalog across customers).
    const resolved = resolveOperationalSitesListQuery({
      customerId: req.query.customerId,
      scope: req.query.scope,
    });
    res.json({
      items: resolved.kind === 'shared-warehouses'
        ? await listSharedWarehouseSitesForIntake(getUser(req))
        : await listOperationalSitesForIntake(resolved.customerId, getUser(req)),
    });
  }),
);

// Create a customer-owned factory/warehouse from the clerk intake form so a
// user is never blocked by an empty "Nhà máy" dropdown. Matches the GET
// guard; the service additionally enforces CLERK customer-scope.
coreRoutes.post(
  '/operational-sites', declareNonMaterialWrite('Reference-data CRUD (factory/warehouse master). Upsert keyed by the (customerId, code) partial unique index — replaying the same payload updates the existing row instead of duplicating, so no durable command boundary is needed. No financial or shipment-lifecycle mutation.'),
  requireRoles(...SHIPMENT_INTAKE_MUTATION_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = operationalSiteSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const site = await createOperationalSiteForIntake(parsed.data, getUser(req));
    res.status(201).json(site);
  }),
);

// Master-data management for the ADMIN/MANAGER "Nhà máy" config surface.
// Kept on the shipment router (requireRoles guard, no Casbin policy churn)
// because the entity ships on the intake endpoints above.
coreRoutes.get(
  '/operational-sites/admin',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ items: await listOperationalSitesForAdmin(getUser(req)) });
  }),
);

coreRoutes.patch(
  '/operational-sites/:id',
  declareNonMaterialWrite('Reference-data CRUD (factory/warehouse master). Version-checked partial update — a replay hits the stale-version 409 guard instead of applying twice, and identity fields (customer, code, site type) are immutable. No financial or shipment-lifecycle mutation.'),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const siteId = Number.parseInt(req.params.id as string, 10);
    if (!Number.isInteger(siteId) || siteId < 1) {
      throw new ApiError(400, 'Mã nhà máy / kho không hợp lệ.');
    }
    const parsed = operationalSiteUpdateSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    res.json(await updateOperationalSiteForAdmin(siteId, parsed.data, getUser(req), res.locals));
  }),
);

coreRoutes.delete(
  '/operational-sites/:id', declareNonMaterialWrite('Reference-data CRUD (factory/warehouse master). Soft-delete with a live-shipment reference guard — a replay lands on the deterministic 404 (row already gone), so no durable command boundary is needed. No financial or shipment-lifecycle mutation.'),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const siteId = Number.parseInt(req.params.id as string, 10);
    if (!Number.isInteger(siteId) || siteId < 1) {
      throw new ApiError(404, 'Không tìm thấy nhà máy / kho.');
    }
    res.json(await deleteOperationalSiteForAdmin(siteId, getUser(req)));
  }),
);

// FB-114 verify-fail (ticket 171026185348): the shipping-line dialog on the
// intake form must persist into the SHARED catalog on the server, not only
// the lot's form field. The bootstrap `shippingLines` list derives from
// DEFAULT_SHIPPING_LINES + SHIPPING_LINE suppliers (config.service.ts), so
// the create mints that supplier row and busts the bootstrap cache. The name
// still rides form.shippingLineName for the lot (unchanged free-text
// contract). Name-keyed idempotent: 201 on create, 200 when the catalog
// already holds the display name, 409 when a non-shipping-line supplier
// already holds it.
const shippingLineCreateSchema = z.object({
  name: z.string().trim().min(1, 'Vui lòng nhập tên hãng tàu.').max(255, 'Tên hãng tàu tối đa 255 ký tự.'),
});

coreRoutes.post(
  '/shipping-lines', declareNonMaterialWrite('Reference-data create (shipping-line supplier catalog entry). Name-keyed idempotent create — a replay returns the existing row instead of duplicating, so no durable command boundary is needed. No financial or shipment-lifecycle mutation.'),
  requireRoles(...SHIPMENT_INTAKE_MUTATION_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = shippingLineCreateSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const result = await createShippingLineForIntake(parsed.data, getUser(req));
    if (result.id != null) {
      // Entity-level master-data change: name the minted supplier row in the
      // audit entry (the supplier audit label resolves from entityId).
      res.locals.auditEntityId = result.id;
      res.locals.auditEntityKey = result.name;
    }
    res.status(result.created ? 201 : 200).json(result);
  }),
);

coreRoutes.post(
  '/pricing-preview', declareNonMaterialWrite('Read-only shipment pricing calculation preview.'),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = shipmentPricingPreviewSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    res.json(await resolveShipmentPricingProjection({
      customerId: parsed.data.customerId,
      routeId: parsed.data.routeId,
      cargoMode: parsed.data.cargoMode,
      cargoTypeId: parsed.data.cargoTypeId,
      date: parsed.data.expectedDeliveryDate,
      cargoWeightKg: parsed.data.cargoWeightKg,
      containerCount: parsed.data.containerCount,
      containerTypeIds: parsed.data.containerTypeIds,
    }));
  }),
);

// ─── POST / — create draft shipment ────────────────────────────────────────
coreRoutes.post(
  '/', declareMaterialWrite('shipments.create', { method: 'POST', path: '/api/shipments/' }), 
  requireRoles(...SHIPMENT_INTAKE_MUTATION_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    // `containers` is not part of the create schema and zod strips unknown
    // keys, so a silently-dropped array means the caller believes containers
    // landed while the lot has none (and cannot derive a freight-rate key).
    // The guard rejects every unknown key — `containers` keeps its own message
    // pointing at the reconcile endpoint, which fires the FCL intake lock.
    // Empty arrays carry no data and stay accepted.
    assertKnownShipmentKeys(req.body, CREATE_SHIPMENT_KEYS, 'tạo lô hàng');
    const parsed = createShipmentSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { driverNotes, operationalNotes, ...shipmentInput } = parsed.data;
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_CREATE,
      { data: parsed.data },
      async (tx) => {
        const shipment = await createShipment({
          ...shipmentInput,
          operationalNotes: driverNotes !== undefined ? driverNotes : operationalNotes,
          cargoTypeId: shipmentInput.cargoTypeId,
          createdBy: user.userId,
        }, user, tx);
        return {
          body: shipment,
          status: 201,
          auditEntityId: shipment.id,
          auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

// ─── POST /quick — M10.1 clerk mobile quick-create ──────────────────────────
//
// Same minimum data set as `POST /` (customerId required; all other fields
// optional), wrapped with server-side idempotency so a flaky-network
// resubmit returns the original shipment instead of creating a duplicate
// (PRD M10-01-03, Q23 proposal). The dedupe token is the `Idempotency-Key`
// header when present, otherwise the body `_requestId` (the offline-queue
// client lib prefers the body channel). A replay with a differing payload
// is rejected 409 — never silently overwritten.
//
// RBAC: same mount-level `casbinAuthz('shipments')` applies. The explicit
// `requireRoles` keeps quick-create aligned with the canonical intake roles,
// while ACCOUNTANT remains limited to its separate review/close commands.
// CUSTOMER/DRIVER/OPS remain denied at the mount.
coreRoutes.post(
  '/quick', declareMaterialWrite('shipments.quick-create', { method: 'POST', path: '/api/shipments/quick' }), 
  requireRoles(...SHIPMENT_INTAKE_MUTATION_ROLES),
  asyncHandler(async (req: Request, res: Response) => {
    // `containers` IS part of the quick contract now (create-workspace
    // combined save): root + containers land in one transaction, so a
    // containers failure rolls the root back — no 0-cont orphan lots. The
    // schema validates each row with the same contract the reconcile
    // endpoint enforces.
    assertKnownShipmentKeys(req.body, QUICK_CREATE_SHIPMENT_KEYS, 'tạo lệnh giao nhận nhanh');
    const parsed = quickCreateShipmentSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    // Header wins; fall back to body channel for the offline-queue lib.
    const idempotencyKey =
      (req.header('Idempotency-Key') as string | undefined) ?? parsed.data._requestId;
    if (!idempotencyKey) {
      throw new ApiError(400, 'Idempotency-Key là bắt buộc khi tạo lệnh giao nhận nhanh.');
    }
    const { shipment, replayed } = await createShipmentIdempotent(
      {
        customerId: parsed.data.customerId,
        // Lệnh chạy ngoài (hybrid intake): free text rides alongside a null id.
        isAdHoc: parsed.data.isAdHoc,
        rawCustomerName: parsed.data.rawCustomerName,
        rawRouteName: parsed.data.rawRouteName,
        routeId: parsed.data.routeId,
        cargoTypeId: parsed.data.cargoTypeId,
        responsibleUnitId: parsed.data.responsibleUnitId,
        bookingRef: parsed.data.bookingRef,
        blNumber: parsed.data.blNumber,
        tradeDirection: parsed.data.tradeDirection,
        cargoMode: parsed.data.cargoMode,
        operationalSiteId: parsed.data.operationalSiteId,
        pickupWarehouseSiteId: parsed.data.pickupWarehouseSiteId,
        // SIL-765 — additional "Kho lấy hàng" points of the same LCL lot.
        additionalPickupWarehouses: parsed.data.additionalPickupWarehouses,
        factoryName: parsed.data.factoryName,
        isCombined: parsed.data.isCombined,
        shippingLineName: parsed.data.shippingLineName,
        expectedDeliveryDate: parsed.data.expectedDeliveryDate,
        customsCutoffAt: parsed.data.customsCutoffAt,
        closingAt: parsed.data.closingAt,
        plannedReturnAt: parsed.data.plannedReturnAt,
        cargoWeightKg: parsed.data.cargoWeightKg,
        cargoVolumeCbm: parsed.data.cargoVolumeCbm,
        packageCount: parsed.data.packageCount,
        packageType: parsed.data.packageType,
        // SIL-1133 — "Mô tả hàng hóa" (hàng lẻ, optional).
        cargoDescription: parsed.data.cargoDescription,
        // SIL-846 — trọng tải tính cước rides the quick create too (the
        // create-workspace save posts /quick): without this forward the
        // schema parses the field and the route silently drops it — the
        // QA 'display-only' defect.
        revVehicleClassId: parsed.data.revVehicleClassId,
        operationalNotes: resolveDriverNotes(parsed.data),
        customerNotes: parsed.data.customerNotes,
        pickupLocation: parsed.data.pickupLocation,
        deliveryLocation: parsed.data.deliveryLocation,
        contactName: parsed.data.contactName,
        contactPhone: parsed.data.contactPhone,
        // Card 20260922_6 — cược-container intake tick must survive the
        // quick-create field mapping or the tracker row never fires.
        hasDeposit: parsed.data.hasDeposit,
        depositAmount: parsed.data.depositAmount,
        createdBy: getUser(req).userId,
        containers: parsed.data.containers,
      },
      idempotencyKey,
      getUser(req),
    );
    const pricingProjection = await resolveShipmentPricingProjection({
      customerId: shipment.customerId,
      routeId: shipment.routeId,
      cargoMode: shipment.cargoMode,
      cargoTypeId: shipment.cargoTypeId,
      date: shipment.expectedDeliveryDate,
      cargoWeightKg: shipment.cargoWeightKg,
      containerCount: 0,
      containerTypeIds: [],
    });
    res.locals.auditEntityId = shipment.id;
    res.locals.auditEntityKey = shipment.shipmentCode ?? "Lô hàng chưa có mã";
    res.status(replayed ? 200 : 201).json({
      ...shipment,
      pricingProjection,
    });
  }),
);

// ─── GET /:id — detail (shipment + containers + documents + declarations + history)
// ─── POST /shipments/debit-notes — GỘP THEO KỲ consolidated export ─────────
coreRoutes.post(
  '/debit-notes', declareMaterialWrite('shipments.debit-note-consolidated', { method: 'POST', path: '/api/shipments/debit-notes' }), 
  requireRoles(Role.CUS, Role.ACCOUNTANT, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = z.object({
      shipmentIds: z.array(z.number().int().positive()).min(1, 'Vui lòng chọn ít nhất một lô đã khóa.').max(200),
      // Ticket 18/11 Task 2.4 (SIL-855) — the đợt chốt (Lần · Tháng · Năm)
      // the preview's [Lưu] attaches; validated against the selection's
      // customer + THU direction inside the service.
      settlementRoundId: z.number().int().positive().nullish(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) throwValidation(parsed.error);
    // Nhóm CUS: từng lô trong đợt xuất gộp phải nằm trong phạm vi thấy được.
    for (const shipmentId of parsed.data.shipmentIds) {
      await assertCusLotVisible(shipmentId, getUser(req));
    }
    // V22's pending-rate-adjustment 409 retired 24/11 (mục 12): historical
    // PENDING rows no longer block Xuất Debit. V33 (pending Ops fees) is the
    // only hard block, enforced inside the service.
    // SIL-1395 (DEB-01) — V33 FIRST, before the round-reconcile block below
    // (KB Ch.6 §6.3 CR-010 E3.2): a lot awaiting Kế toán duyệt 409s naming
    // its Số Bill/Booking + the exact pending count; the reconcile basis
    // message must never answer in its place (SSQA6-D measured the basis
    // message naming the bill but no pending count).
    await assertNoPendingApprovalFees(db, parsed.data.shipmentIds, 'xuất Debit Note');
    // SIL-1363 (FIN-01) — "đối chiếu đủ mọi phát sinh trong đợt chốt (kể cả
    // bill trước) vào Debit Note": the note carries the đợt's bridge lines
    // and totals the chốt exactly; an unbridgeable gap refuses HERE with its
    // dòng thiếu named ("nếu chặn thì nêu rõ dòng thiếu").
    let reconciliationLines: BillingDocumentLine[] | undefined;
    if (parsed.data.settlementRoundId != null) {
      const reconciliation = await buildRoundExportReconciliation(parsed.data.settlementRoundId);
      if (reconciliation.plan.block) throw new ApiError(409, reconciliation.plan.block.message);
      reconciliationLines = reconciliation.billLines;
    }
    const doc = await createConsolidatedDebitNote({
      shipmentIds: parsed.data.shipmentIds,
      actor: getUser(req),
      settlementRoundId: parsed.data.settlementRoundId ?? null,
      reconciliationLines,
    });
    res.status(201).json(doc);
  }),
);

// ─── GET /debit-summary — Chi phí - Quyết toán L1 per-lot rollup ───────────
coreRoutes.get(
  '/debit-summary',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = shipmentDebitSummaryQuerySchema.safeParse(req.query);
    if (!parsed.success) throwValidation(parsed.error);
    // SIL-776 REV2 — the CUS wire carries no giá vốn (cost fields stripped).
    // Nhóm CUS: actor feeds the team-visibility scope (một luật ở
    // cus-visibility.service) — staff roles pass through unscoped.
    res.json(await getShipmentDebitSummary({ ...parsed.data, viewerRole: getUser(req).role, actor: getUser(req) }));
  }),
);

// SIL-1526 drill-down (owner CT0 08/12): READ has no lot-scope gate — a row
// visible on either chứng-từ list always opens (drawer body + /edit). Write
// handlers below keep their assertCusLotVisible scope guard.
coreRoutes.get('/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = parseId(req, res);
  if (id === null) return;
  res.json(await getShipmentDetail(id, getUser(req)));
}));

// CR-011 Task 4.1: Dedicated route for updating operational/dispatch notes.
// Grants DISPATCHER write access to operationalNotes alongside ADMIN, MANAGER, CUS
// while keeping full shipment metadata PUT /:id restricted to ADMIN, MANAGER, CUS.
const operationalNotesSchema = z.object({
  expectedVersion: z.coerce.number().int().positive(),
  operationalNotes: z.string().max(2000).nullable().optional(),
});

coreRoutes.patch(
  '/:id/operational-notes',
  declareMaterialWrite('shipments.operational-notes.update', { method: 'PATCH', path: '/api/shipments/:id/operational-notes' }),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseId(req, res);
    if (id === null) return;
    await assertCusLotVisible(id, getUser(req));
    const parsed = operationalNotesSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_UPDATE,
      { shipmentId: id, operationalNotes: parsed.data.operationalNotes ?? null, expectedVersion: parsed.data.expectedVersion },
      async (tx) => withShipmentAuditDiff(
        res.locals,
        { executor: tx, shipmentId: id, scope: SHIPMENT_AUDIT_SCOPES.shipmentFields },
        async () => {
          const shipment = await updateShipment(id, {
            expectedVersion: parsed.data.expectedVersion,
            operationalNotes: parsed.data.operationalNotes ?? null,
            updatedBy: user.userId,
          }, user, tx);
          return {
            body: shipment,
            status: 200,
            auditEntityId: shipment.id,
            auditEntityKey: shipment.shipmentCode ?? 'Lô hàng chưa có mã',
          };
        },
      ),
    );
    sendShipmentWrite(res, result);
  }),
);

// ─── PUT /:id — update with optimistic-lock version ────────────────────────
// SIL-706 (owner confirm 07/11): DISPATCHER loses lot metadata edit authority.
// Only ADMIN, MANAGER, CUS can update shipment metadata.
coreRoutes.put(
  '/:id', declareMaterialWrite('shipments.update', { method: 'PUT', path: '/api/shipments/:id' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseId(req, res);
    if (id === null) return;
    // Nhóm CUS: hết sửa được lô ngoài nhóm/phạm vi (404 trước khi vào tx).
    await assertCusLotVisible(id, getUser(req));
    const parsed = updateShipmentSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_UPDATE,
      { shipmentId: id, data: parsed.data },
      async (tx) => withShipmentAuditDiff(
        res.locals,
        { executor: tx, shipmentId: id, scope: SHIPMENT_AUDIT_SCOPES.shipmentFields },
        async () => {
          const shipment = await updateShipment(id, {
            expectedVersion: parsed.data.expectedVersion,
            customerId: parsed.data.customerId,
            routeId: parsed.data.routeId,
            cargoTypeId: parsed.data.cargoTypeId,
            responsibleUnitId: parsed.data.responsibleUnitId,
            bookingRef: parsed.data.bookingRef,
            blNumber: parsed.data.blNumber,
            tradeDirection: parsed.data.tradeDirection,
            cargoMode: parsed.data.cargoMode,
            operationalSiteId: parsed.data.operationalSiteId,
            pickupWarehouseSiteId: parsed.data.pickupWarehouseSiteId,
            // SIL-765 — additional "Kho lấy hàng" points (undefined = unchanged).
            additionalPickupWarehouses: parsed.data.additionalPickupWarehouses,
            factoryName: parsed.data.factoryName,
            shippingLineName: parsed.data.shippingLineName,
            expectedDeliveryDate: parsed.data.expectedDeliveryDate,
            customsCutoffAt: parsed.data.customsCutoffAt,
            closingAt: parsed.data.closingAt,
            plannedReturnAt: parsed.data.plannedReturnAt,
            cargoWeightKg: parsed.data.cargoWeightKg,
            cargoVolumeCbm: parsed.data.cargoVolumeCbm,
            packageCount: parsed.data.packageCount,
            packageType: parsed.data.packageType,
            // SIL-1133 — "Mô tả hàng hóa" (hàng lẻ, optional).
            cargoDescription: parsed.data.cargoDescription,
            // SIL-846 — forward the LCL trọng tải class on edit; omitted from
            // this whitelist once and the PUT silently dropped the field
            // (version bumped, value unchanged — the QA repro).
            revVehicleClassId: parsed.data.revVehicleClassId,
            // SIL-171 (FB-147): the edit form resubmits the flag band; the
            // schema and updateShipment service already carry isCombined (it
            // also reclassifies live fulfillments) — the route forwarding was
            // the only missing link, making the checkbox a silent no-op.
            isCombined: parsed.data.isCombined,
            operationalNotes: resolveDriverNotes(parsed.data),
            customerNotes: parsed.data.customerNotes,
            pickupLocation: parsed.data.pickupLocation,
            deliveryLocation: parsed.data.deliveryLocation,
            contactName: parsed.data.contactName,
            contactPhone: parsed.data.contactPhone,
            updatedBy: user.userId,
          }, user, tx);
          return {
            body: shipment,
            status: 200,
            auditEntityId: shipment.id,
            auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
          };
        },
      ),
    );
    sendShipmentWrite(res, result);
  }),
);

// ─── POST /:id/transition — status transition ──────────────────────────────
coreRoutes.post(
  '/:id/transition', declareMaterialWrite('shipments.transition', { method: 'POST', path: '/api/shipments/:id/transition' }), 
  requireRoles(Role.ADMIN, Role.MANAGER),
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseId(req, res);
    if (id === null) return;
    const parsed = transitionShipmentStatusSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_TRANSITION,
      { shipmentId: id, data: parsed.data },
      async (tx) => {
        const shipment = await transitionShipmentStatus(id, parsed.data.status, {
          reason: parsed.data.reason ?? null,
          changedBy: user.userId,
        }, tx);
        return {
          body: shipment,
          status: 200,
          auditEntityId: shipment.id,
          auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

// ─── POST /:id/dispatch — fulfillment → linked trip ────────────────────────
coreRoutes.post(
  '/:id/dispatch', declareMaterialWrite('shipments.dispatch', { method: 'POST', path: '/api/shipments/:id/dispatch' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseId(req, res);
    if (id === null) return;
    const parsed = fulfillmentDispatchSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const shipment = await getShipment(id);
    const outcome = await issueFulfillmentDispatchOrder({
      shipmentId: id,
      fulfillmentId: parsed.data.fulfillmentId,
      expectedVersion: parsed.data.expectedVersion,
      plannedStartAt: parsed.data.plannedStartAt,
      plannedEndAt: parsed.data.plannedEndAt,
      endTimeConfirmed: parsed.data.endTimeConfirmed,
      carrierType: parsed.data.carrierType,
      cargoTypeId: parsed.data.cargoTypeId ?? null,
      truckId: parsed.data.truckId ?? null,
      driverId: parsed.data.driverId ?? null,
      trailerId: parsed.data.trailerId ?? null,
      containerTypeId: parsed.data.containerTypeId ?? null,
      pricingRateKey: parsed.data.pricingRateKey ?? null,
      externalCarrierId: parsed.data.externalCarrierId ?? null,
      externalCarrierVehicleId: parsed.data.externalCarrierVehicleId ?? null,
      externalPlateNumber: parsed.data.externalPlateNumber ?? null,
      externalDriverName: parsed.data.externalDriverName ?? null,
      externalDriverPhone: parsed.data.externalDriverPhone ?? null,
      rigOverlapCompletedConfirmed: parsed.data.rigOverlapCompletedConfirmed === true,
      kepWeightWarningConfirmed: parsed.data.kepWeightWarningConfirmed === true,
      plateDeferredConfirmed: parsed.data.plateDeferredConfirmed === true,
      idempotencyKey: getRequestIdempotencyKey(req) ?? '',
      actor: user as typeof user & { role: Role.ADMIN | Role.MANAGER | Role.DISPATCHER },
    });
    res.locals.auditEntityId = id;
    res.locals.auditEntityKey = shipment.shipmentCode ?? "Lô hàng chưa có mã";
    res.status(outcome.replayed ? 200 : 201).json(outcome);
  }),
);

coreRoutes.post(
  '/:id/complete', declareMaterialWrite('shipments.complete', { method: 'POST', path: '/api/shipments/:id/complete' }), 
  requireRoles(Role.ACCOUNTANT),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    const parsed = completeShipmentDirectSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const actor = getUser(req);
    const idempotencyKey = requireShipmentIdempotencyKey(
      req,
      'Idempotency-Key là bắt buộc khi chốt trực tiếp lô hàng.',
    );
    const completed = await completeShipmentDirect({
      shipmentId,
      expectedVersion: parsed.data.expectedVersion,
      vatRate: parsed.data.vatRate,
      trips: parsed.data.trips,
      confirmZeroRevenue: parsed.data.confirmZeroRevenue === true,
      confirmNoPhoto: parsed.data.confirmNoPhoto === true,
      idempotencyKey,
      actor,
    });
    res.locals.auditEntityId = completed.shipment.id;
    res.locals.auditEntityKey = completed.shipment.shipmentCode ?? 'Lô hàng chưa có mã';
    res.json(completed);
  }),
);

coreRoutes.post(
  '/:id/fulfillments/:fulfillmentId/cancellation-disposition', declareMaterialWrite('shipments.fulfillments.cancel', { method: 'POST', path: '/api/shipments/:id/fulfillments/:fulfillmentId/cancellation-disposition' }), 
  requireRoles(Role.ADMIN, Role.MANAGER),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    const fulfillmentId = parseInt(req.params.fulfillmentId as string, 10);
    if (!Number.isInteger(fulfillmentId) || fulfillmentId <= 0) {
      throw new ApiError(400, 'ID tác vụ không hợp lệ');
    }
    const parsed = cancelShipmentFulfillmentSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const actor = getUser(req);
    const idempotencyKey = requireShipmentIdempotencyKey(
      req,
      'Idempotency-Key là bắt buộc khi xử lý tác vụ đã hủy.',
    );
    const updated = await cancelShipmentFulfillment({
      shipmentId,
      fulfillmentId,
      expectedVersion: parsed.data.expectedVersion,
      disposition: parsed.data.disposition,
      reason: parsed.data.reason,
      actor,
      idempotencyKey,
    });
    res.locals.auditEntityId = updated.shipment.id;
    res.locals.auditEntityKey = updated.shipment.shipmentCode ?? "Lô hàng chưa có mã";
    res.json(updated);
  }),
);

// ─── DELETE /:id — soft-delete (DRAFT/CANCELED only, version-gated) ─────────
coreRoutes.delete(
  '/:id', declareMaterialWrite('shipments.delete', { method: 'DELETE', path: '/api/shipments/:id' }), 
  requireRoles(Role.ADMIN, Role.MANAGER),
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseId(req, res);
    if (id === null) return;
    // version is required for the optimistic-lock check; accept it from either
    // the body (JSON DELETE) or the query string for clients that can't send
    // a DELETE body.
    const versionRaw = (req.body?.version ?? req.query.version) as unknown;
    const version = Number(versionRaw);
    if (!Number.isInteger(version) || version < 0) {
      throw new ApiError(400, 'version là bắt buộc để xóa lô hàng');
    }
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_DELETE,
      { shipmentId: id, version },
      async (tx) => {
        const shipment = await softDeleteShipment(id, {
          version,
          deletedBy: user.userId,
          actor: { userId: user.userId, role: user.role, actorName: user.fullName ?? user.username ?? undefined },
        }, tx);
        return {
          body: { ok: true },
          status: 200,
          auditEntityId: shipment.id,
          auditEntityKey: shipment.shipmentCode ?? "Lô hàng chưa có mã",
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

export { coreRoutes };

// ─── POST /:id/lock — Khóa lô (lot cost lock, card 20260918_19) ────────────
coreRoutes.post(
  '/:id/lock', declareMaterialWrite('shipments.cost-lock', { method: 'POST', path: '/api/shipments/:id/lock' }), 
  requireRoles(Role.CUS, Role.ACCOUNTANT, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    // Nhóm CUS: chỉ khóa lô trong phạm vi thấy được.
    await assertCusLotVisible(shipmentId, getUser(req));
    const idempotencyKey = requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc khi khóa lô.');
    const parsed = z.object({
      expectedShipmentVersion: z.number().int().positive().optional(),
      lockNote: z.string().trim().max(2000).optional().nullable(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) throwValidation(parsed.error);
    const lock = await lockShipmentCost({
      shipmentId,
      expectedShipmentVersion: parsed.data.expectedShipmentVersion ?? null,
      lockNote: parsed.data.lockNote ?? null,
      actor: getUser(req),
      idempotencyKey,
      // Ticket 18/11 AC: the lock-on-behalf audit row carries the old→new diff.
      auditStash: res.locals,
    });
    // Audit 2026-11-04 r2 (QA comment 3834): audit fields ride the response.
    res.status(201).json(lock);
  }),
);

// ─── POST /:id/unlock — Mở khóa lô (audit 2026-11-04 §2.1; SIL-721 07/11) ───
// Owner 07/11 ("giám đốc, kế toán, quản trị đều mở được"): Quản trị (ADMIN) ·
// Giám đốc (MANAGER — the role 'Giám đốc' accounts hold per seed-prod
// ROLE_BY_GROUP) · Kế toán (ACCOUNTANT). Mandatory reason + audit unchanged.
// A replay converges: no active lock left ⇒ 409, so no idempotency envelope
// is needed. (Supersedes SIL-679's admin-only clearance for these roles.)
coreRoutes.post(
  '/:id/unlock', declareMaterialWrite('shipments.cost-unlock', { method: 'POST', path: '/api/shipments/:id/unlock' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    const parsed = z.object({
      reason: z.string().trim().min(1, 'Vui lòng nhập lý do mở khóa.').max(2000),
      expectedShipmentVersion: z.number().int().positive().optional(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) throwValidation(parsed.error);
    const lock = await unlockShipmentCost({
      shipmentId,
      reason: parsed.data.reason,
      expectedShipmentVersion: parsed.data.expectedShipmentVersion ?? null,
      actor: getUser(req),
    });
    // Audit 2026-11-04 r2 (QA comment 3834): audit fields ride the response.
    res.status(200).json(lock);
  }),
);

// ─── GET /:id/cost-lock-history — lịch sử khóa/mở khóa (audit r2 §1) ────────
// Same clearance as the unlock channel (SIL-721, owner 07/11): Quản trị ·
// Giám đốc (MANAGER) · Kế toán — the unlock trail reads under the clearance
// of the people allowed to unlock. Each event carries action/actor/reason/
// time and the lot's unreleased Debit Note claim when present.
coreRoutes.get(
  '/:id/cost-lock-history',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    res.status(200).json(await listShipmentCostLockHistory(shipmentId));
  }),
);

// ─── POST/GET /:id/cost-adjustments — điều chỉnh sau khóa (card _19) ────────
coreRoutes.post(
  '/:id/cost-adjustments', declareMaterialWrite('shipments.cost-adjust', { method: 'POST', path: '/api/shipments/:id/cost-adjustments' }), 
  requireRoles(Role.ACCOUNTANT, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    const idempotencyKey = requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc khi điều chỉnh chi phí.');
    const parsed = z.object({
      reason: z.string().trim().min(1, 'Vui lòng nhập lý do điều chỉnh.').max(2000),
      changes: z.record(z.string(), z.unknown()).optional().nullable(),
    }).safeParse(req.body ?? {});
    if (!parsed.success) throwValidation(parsed.error);
    const adjustment = await adjustShipmentCost({
      shipmentId,
      reason: parsed.data.reason,
      changes: parsed.data.changes ?? null,
      actor: getUser(req),
      idempotencyKey,
    });
    res.status(201).json({ id: adjustment.id });
  }),
);

coreRoutes.get(
  '/:id/cost-adjustments',
  requireRoles(Role.ACCOUNTANT, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    res.json(await listShipmentCostAdjustments(shipmentId));
  }),
);

// ─── Debit wave detail endpoints (BE1 lane, FE _18 contract) ───────────────
// GET /:id/debit-detail — the Lớp-2 drill-down: freight snapshots, per-trip
// chi-hộ bundles (otherFees bucket + O2C evidence status), payables and the
// customer-receivable total. Money nullable — null = "chưa xác định".
coreRoutes.get(
  '/:id/debit-detail',
  requireRoles(Role.CUS, Role.ACCOUNTANT, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    await assertCusLotVisible(shipmentId, getUser(req));
    res.json(await getShipmentDebitDetail(shipmentId));
  }),
);

// PUT /:id/debit-edits — the ONLY editable debit cells (PS thực tế, thu khách,
// note on chi-hộ rows; Phí khác add/remove). Strict payload guard keeps every
// other cell read-only; the debit lock rejects edits while active.
coreRoutes.put(
  '/:id/debit-edits', declareMaterialWrite('shipments.debit-edits', { method: 'PUT', path: '/api/shipments/:id/debit-edits' }), 
  requireRoles(Role.CUS, Role.ACCOUNTANT, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    await assertCusLotVisible(shipmentId, getUser(req));
    const idempotencyKey = getRequestIdempotencyKey(req);
    if (!idempotencyKey) throw new ApiError(400, 'Idempotency-Key là bắt buộc cho thao tác ghi dữ liệu này.');
    const result = await saveDebitEdits({
      shipmentId,
      actorId: getUser(req).userId,
      idempotencyKey,
      payload: req.body ?? {},
    });
    res.status(200).json(result);
  }),
);

// ─── POST /:id/debit-note — Xuất Debit Note từ snapshot khóa lô ─────────────
// GET /:id/debit-note/export — the issuing CUS downloads the issued file
// (shipments mount: CUS has access here; the financial router's casbin
// mount blocks CUS regardless of requireRoles).
coreRoutes.get(
  '/:id/debit-note/export',
  requireRoles(Role.CUS, Role.ACCOUNTANT, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    await assertCusLotVisible(shipmentId, getUser(req));
    const documentId = Number(req.query.documentId);
    if (!Number.isInteger(documentId) || documentId < 1) {
      throw new ApiError(400, 'documentId là bắt buộc để tải Debit Note.');
    }
    const doc = await billingDocService.getDocument(documentId);
    if (doc.type !== 'DEBIT_NOTE') throw new ApiError(404, 'Không tìm thấy Debit Note.');
    const snap = await billingDocService.resolveDebitNoteTemplateForDoc(doc, {});
    const buffer = snap
      ? await renderTemplatedXlsx(doc, snap)
      : await buildLegacyXlsx(doc);
    const name = doc.entityName ?? String(doc.entityId);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="giay-bao-no-${name}.xlsx"`);
    res.send(buffer);
  }),
);

coreRoutes.post(
  '/:id/debit-note', declareMaterialWrite('shipments.debit-note-from-lock', { method: 'POST', path: '/api/shipments/:id/debit-note' }), 
  requireRoles(Role.CUS, Role.ACCOUNTANT, Role.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const shipmentId = parseId(req, res);
    if (shipmentId === null) return;
    await assertCusLotVisible(shipmentId, getUser(req));
    const idempotencyKey = requireShipmentIdempotencyKey(req, 'Idempotency-Key là bắt buộc khi xuất Debit Note.');
    // V22's pending-rate-adjustment 409 retired 24/11 (mục 12); V33 (pending
    // Ops fees) is the only hard block, enforced inside the service.
    const doc = await createDebitNoteFromCostLock({ shipmentId, actor: getUser(req), idempotencyKey });
    res.status(201).json({ id: doc.id });
  }),
);
