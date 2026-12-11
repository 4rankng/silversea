// Dispatch planning leaf — `/api/shipments/dispatch-*` and `/carrier-fleet-vehicles`.
//
// Master-plan / detail-plan reads (queues, fleet, facets, zones) plus the
// single-save detail-plan editor commands (carrier / plate / estimates / plan
// PATCHes) and the external carrier-fleet vehicle catalog they select from.

import { Router } from 'express';
import { Role, partialUpdateSchema } from '@tingting/shared';
import { z } from 'zod';
import {
  atomicDispatchPlanEditSchema,
  carrierFleetVehicleSchema,
} from '@tingting/shared';
import type { Request, Response } from 'express';
import {
  assignFulfillmentCarrierWriteCommand,
  assignFulfillmentPlate,
  completeExternalCarrierDispatchOrder,
  updateFulfillmentEstimates,
  updateDispatchDetailPlan,
  listDispatchDeliveryPointFacets,
  listDispatchPortFacets,
  listZonePortFacets,
  listZoneTruckPresence,
  listDispatchDetailPlanRows,
  listDispatchFleet,
  listDispatchHandoffs,
  listDispatchQueue,
} from '../../services/dispatch-planning.service';
import { listAllExternalFleet, 
  createCarrierFleetVehicle,
  listCarrierFleetVehicles,
  resolveCarrierByPlate,
  updateCarrierFleetVehicle,
} from '../../services/carrier-fleet-vehicle.service';
import {
  createDispatchTaskTag,
  deactivateDispatchTaskTag,
  listDispatchTaskTags,
  updateDispatchTaskTag,
} from '../../services/dispatch-task-tags.service';
import { reassignTruckDriverWriteCommand } from '../../services/truck-driver-assignment.service';
import { requireRoles } from '../../middleware/casbin';
import { getUser } from '../../middleware/auth';
import { asyncHandler } from '../../middleware/asyncHandler';
import { throwValidation } from '../../lib/validation';
import { ApiError } from '../../errors';
import { IDEMPOTENCY_ENDPOINTS } from '../../services/idempotency.service';
import { cacheInvalidate } from '../../lib/redis';
import { getRequestIdempotencyKey } from '../utils/idempotency';
import { runShipmentWrite, sendShipmentWrite } from './shipment-shared';
import { assertCusTripVisible, assertCusFulfillmentVisible } from '../../services/cus-visibility.service';
import { decomposeFulfillmentLessContainer } from '../../services/dispatch-detail-plan-fulfillment-less';
import { declareNonMaterialWrite } from '../../middleware/material-write';
import { declareMaterialWrite } from '../../middleware/material-write';
import { getExternalTripPlateContext, updateExternalTripPlateInTx } from '../../services/trip-external-close.service';

const updateCarrierFleetVehicleSchema = partialUpdateSchema(
  carrierFleetVehicleSchema.pick({ licensePlate: true, isActive: true }),
)
  .refine((value) => value.licensePlate !== undefined || value.isActive !== undefined, {
    message: 'Cần có ít nhất một nội dung thay đổi.',
  });

/** SIL-862 — the dispatch BOARDS' read set: /dispatch (Kế hoạch Tổng quát) and
 *  /dispatch-detail (Kế hoạch Chi tiết) load every GET below (queue, handoffs,
 *  fleet presence, detail rows, filter facets, zone presence) with these seats.
 *  Điều vận thao tác; Kế toán và ghế Vận hành (OPS — repro hoangnh) đọc bảng
 *  (premise SIL-694: "ACCOUNTANT and OPS read the dispatch board"). Writes keep
 *  their own dispatcher/office/CUS sets — this is the READ seats only. */
export const DISPATCH_BOARD_READERS: readonly Role[] = [Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.ACCOUNTANT, Role.OPS];

const dispatchPlanningRoutes = Router()

dispatchPlanningRoutes.get(
  '/dispatch-handoffs',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string'
      ? req.query.status.split(',').map((value) => value.trim()).filter(Boolean)
      : undefined;
    const urgency = typeof req.query.urgency === 'string' ? req.query.urgency : undefined;
    res.json(await listDispatchHandoffs({
      actor: getUser(req),
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
      status: status as Array<'UNSEEN' | 'SEEN'> | undefined,
      urgency: urgency as 'NORMAL' | 'URGENT' | undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      date: typeof req.query.date === 'string' ? req.query.date : undefined,
    }));
  }),
);

dispatchPlanningRoutes.get(
  '/dispatch-queue',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string'
      ? req.query.status.split(',').map((value) => value.trim()).filter(Boolean)
      : undefined;
    const urgency = typeof req.query.urgency === 'string' ? req.query.urgency : undefined;
    res.json(await listDispatchQueue({
      actor: getUser(req),
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
      status: status as Array<'READY' | 'DISPATCHED'> | undefined,
      urgency: urgency as 'NORMAL' | 'URGENT' | undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      date: typeof req.query.date === 'string' ? req.query.date : undefined,
    }));
  }),
);

dispatchPlanningRoutes.get(
  '/dispatch-fleet',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    const resource = typeof req.query.resource === 'string' ? req.query.resource.trim() : '';
    if (resource !== 'TRUCK' && resource !== 'DRIVER' && resource !== 'EXTERNAL_CARRIER' && resource !== 'EXTERNAL_VEHICLE') {
      throw new ApiError(400, 'resource không hợp lệ.');
    }
    res.json(await listDispatchFleet({
      actor: getUser(req),
      resource,
      carrierId: typeof req.query.carrierId === 'string' ? Number(req.query.carrierId) : undefined,
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      fulfillmentId: typeof req.query.fulfillmentId === 'string' && req.query.fulfillmentId.trim() !== ''
        ? Number(req.query.fulfillmentId)
        : undefined,
    }));
  }),
);

// ─── PATCH /dispatch-fleet/trucks/:truckId/assigned-driver ─────────────────
// The consolidated, shipment-independent way to pair a driver with a truck
// (validation session 1, Q4 — replaces the removed Users/Fleet driver-profile
// form field). Dispatch-owned like every other privileged fleet mutation;
// naturally idempotent (same truck + driver is a no-op in the service core).
const truckDriverAssignmentSchema = z.object({
  // Key required (null = unassign): an omitted driverId is a client bug, not
  // a request to clear the pairing — omitting must not silently unassign.
  driverId: z.number().int().positive().nullable(),
});
dispatchPlanningRoutes.patch(
  '/dispatch-fleet/trucks/:truckId/assigned-driver', declareMaterialWrite('fleet.truck-driver.reassign', { method: 'PATCH', path: '/api/shipments/dispatch-fleet/trucks/:truckId/assigned-driver' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const truckId = parseInt(req.params.truckId as string, 10);
    if (!Number.isInteger(truckId) || truckId <= 0) {
      throw new ApiError(400, 'ID xe không hợp lệ.');
    }
    const parsed = truckDriverAssignmentSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const outcome = await reassignTruckDriverWriteCommand({
      truckId,
      driverId: parsed.data.driverId ?? null,
      idempotencyKey: getRequestIdempotencyKey(req) ?? '',
      actor: getUser(req),
    });
    // Pairing is part of the catalogs bootstrap blob — drop its cache so the
    // fleet views immediately reflect the new assignment.
    await cacheInvalidate('catalogs:bootstrap');
    res.json({
      truckId: outcome.truckId,
      driverId: outcome.driverId,
      previousDriverId: outcome.previousDriverId,
      replayed: outcome.replayed,
    });
  }),
);

dispatchPlanningRoutes.get(
  '/dispatch-detail-plan-rows',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    const directionRaw = typeof req.query.direction === 'string' ? req.query.direction.trim().toUpperCase() : '';
    if (directionRaw && directionRaw !== 'IMPORT' && directionRaw !== 'EXPORT') {
      throw new ApiError(400, 'direction không hợp lệ.');
    }
    const assignmentStatusRaw = typeof req.query.assignmentStatus === 'string' ? req.query.assignmentStatus.trim().toUpperCase() : '';
    if (assignmentStatusRaw && assignmentStatusRaw !== 'UNASSIGNED' && assignmentStatusRaw !== 'AWAITING_PLATE' && assignmentStatusRaw !== 'ASSIGNED') {
      throw new ApiError(400, 'assignmentStatus không hợp lệ.');
    }
    const idList = (key: string) => {
      const raw = req.query[key];
      if (raw == null) return undefined;
      const values = Array.isArray(raw) ? raw : String(raw).split(',');
      const parsed = values.map((value) => Number(value));
      if (parsed.some((value) => !Number.isInteger(value) || value <= 0)) {
        throw new ApiError(400, `Tham số ${key} không hợp lệ`);
      }
      return parsed;
    };
    const time = (key: string) => {
      const raw = req.query[key];
      if (raw == null || raw === '') return undefined;
      const value = String(raw).trim();
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        throw new ApiError(400, `Giờ lọc không hợp lệ (${key})`);
      }
      return value;
    };
    const zone = (() => {
      const raw = req.query.zone;
      if (raw == null || raw === '') return undefined;
      const value = String(raw).trim();
      if (value.length > 32) throw new ApiError(400, 'Khu vực điều phối không hợp lệ.');
      return value;
    })();
    const customerId = (() => {
      const raw = req.query.customerId;
      if (raw == null || raw === '') return undefined;
      const value = Number(raw);
      if (!Number.isInteger(value) || value <= 0) throw new ApiError(400, 'customerId không hợp lệ.');
      return value;
    })();
    const dataStatus = (() => {
      const raw = req.query.dataStatus;
      if (raw == null || raw === '') return undefined;
      const value = String(raw).trim().toUpperCase();
      if (value !== 'COMPLETE' && value !== 'MISSING') throw new ApiError(400, 'dataStatus không hợp lệ.');
      return value as 'COMPLETE' | 'MISSING';
    })();
    // Card 20260927_61 advanced filters (CHIEF rulings 27/09).
    const truckPlate = (() => {
      const raw = req.query.truckPlate;
      if (raw == null || raw === '') return undefined;
      const value = String(raw).trim();
      if (value.length < 4 || value.length > 20) throw new ApiError(400, 'truckPlate không hợp lệ.');
      return value;
    })();
    const driverId = (() => {
      const raw = req.query.driverId;
      if (raw == null || raw === '') return undefined;
      const value = Number(raw);
      if (!Number.isInteger(value) || value <= 0) throw new ApiError(400, 'driverId không hợp lệ.');
      return value;
    })();
    const carrierClass = (() => {
      const raw = req.query.carrierClass;
      if (raw == null || raw === '') return undefined;
      const value = String(raw).trim().toUpperCase();
      if (value !== 'OWN' && value !== 'EXTERNAL') throw new ApiError(400, 'carrierClass không hợp lệ.');
      return value as 'OWN' | 'EXTERNAL';
    })();
    // Card 171026154000: Loại hàng — the operator's LCL/FCL scope so hàng lẻ
    // no longer hides behind FCL pagination on page 1.
    const cargoMode = (() => {
      const raw = req.query.cargoMode;
      if (raw == null || raw === '') return undefined;
      const value = String(raw).trim().toUpperCase();
      if (value !== 'FCL' && value !== 'LCL') throw new ApiError(400, 'cargoMode không hợp lệ.');
      return value as 'FCL' | 'LCL';
    })();
    const trailerType = (() => {
      const raw = req.query.trailerType;
      if (raw == null || raw === '') return undefined;
      const value = String(raw).trim().toUpperCase();
      if (value !== '20FT' && value !== '40FT') throw new ApiError(400, 'trailerType không hợp lệ.');
      return value;
    })();
    const routeId = (() => {
      const raw = req.query.routeId;
      if (raw == null || raw === '') return undefined;
      const value = Number(raw);
      if (!Number.isInteger(value) || value <= 0) throw new ApiError(400, 'routeId không hợp lệ.');
      return value;
    })();
    res.json(await listDispatchDetailPlanRows({
      actor: getUser(req),
      page: typeof req.query.page === 'string' && Number.isInteger(Number(req.query.page)) && Number(req.query.page) > 0
        ? Number(req.query.page)
        : undefined,
      limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      date: typeof req.query.date === 'string' ? req.query.date : undefined,
      dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      direction: directionRaw ? directionRaw as 'IMPORT' | 'EXPORT' : undefined,
      assignmentStatus: assignmentStatusRaw ? assignmentStatusRaw as 'UNASSIGNED' | 'AWAITING_PLATE' | 'ASSIGNED' : undefined,
      pickupIds: idList('pickupIds'),
      dropoffIds: idList('dropoffIds'),
      deliveryPointIds: idList('deliveryPointIds'),
      hourFrom: time('hourFrom'),
      hourTo: time('hourTo'),
      zone,
      customerId,
      dataStatus,
      truckPlate,
      driverId,
      carrierClass,
      trailerType,
      routeId,
      cargoMode,
    }));
  }),
);

dispatchPlanningRoutes.get(
  '/dispatch-delivery-point-facets',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await listDispatchDeliveryPointFacets({
      actor: getUser(req),
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
    }));
  }),
);

dispatchPlanningRoutes.get(
  '/dispatch-pickup-port-facets',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await listDispatchPortFacets(
      { actor: getUser(req), q: typeof req.query.q === 'string' ? req.query.q : undefined },
      'pickup',
    ));
  }),
);

dispatchPlanningRoutes.get(
  '/dispatch-dropoff-port-facets',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await listDispatchPortFacets(
      { actor: getUser(req), q: typeof req.query.q === 'string' ? req.query.q : undefined },
      'dropoff',
    ));
  }),
);

// Master-plan per-zone port facet: only ports with the persisted dispatch_zone
// matching ?zone= referenced by active dispatch-eligible work.
dispatchPlanningRoutes.get(
  '/dispatch-zone-port-facets',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    const zone = String(req.query.zone ?? '').trim();
    if (!zone) throw new ApiError(400, 'Thiếu khu vực điều phối (zone).');
    if (zone.length > 32) throw new ApiError(400, 'Khu vực điều phối không hợp lệ.');
    res.json(await listZonePortFacets({
      actor: getUser(req),
      zone,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
    }));
  }),
);

// Zone truck presence: OWN trucks with dropoff D-1 / pickup D+1 evidence in
// ?zone= around the viewing date — advisory input for pairing zone orders.
dispatchPlanningRoutes.get(
  '/dispatch-zone-truck-presence',
  requireRoles(...DISPATCH_BOARD_READERS),
  asyncHandler(async (req: Request, res: Response) => {
    const zone = String(req.query.zone ?? '').trim();
    if (!zone) throw new ApiError(400, 'Thiếu khu vực điều phối (zone).');
    if (zone.length > 32) throw new ApiError(400, 'Khu vực điều phối không hợp lệ.');
    res.json(await listZoneTruckPresence({
      actor: getUser(req),
      zone,
      date: typeof req.query.date === 'string' ? req.query.date : undefined,
    }));
  }),
);

const assignFulfillmentPlateSchema = z.object({
  expectedVersion: z.number().int().positive(),
  truckId: z.number().int().positive().nullish(),
  externalCarrierVehicleId: z.number().int().positive().nullish(),
  plateNumber: z.string().trim().min(1).max(20).nullish(),
  clear: z.boolean().optional(),
  // Card 101026043000 — the plate endpoint shares the plan-save warn-once
  // overlap contract; the confirmed retry rides this flag.
  rigOverlapCompletedConfirmed: z.boolean().optional(),
}).strict().refine(
  (value) => [value.truckId, value.externalCarrierVehicleId, value.plateNumber].filter((field) => field != null && field !== '').length <= 1,
  { message: 'Chỉ chọn một nguồn biển số.' },
);

const assignFulfillmentCarrierSchema = z.object({
  expectedVersion: z.number().int().positive(),
  carrierType: z.enum(['OWN', 'EXTERNAL']),
  externalCarrierId: z.number().int().positive().nullish(),
  // SIL-1508 (DIS-09) — post-issue driver contact for external carriers:
  // undefined = unchanged; ''/null = clear (SIL-1138 touch-gating law).
  externalDriverName: z.string().max(100).nullish(),
  externalDriverPhone: z.string().max(20).nullish(),
}).strict().superRefine((value, ctx) => {
  if (value.carrierType === 'OWN' && value.externalCarrierId != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['externalCarrierId'], message: 'Xe nội bộ không dùng mã nhà xe ngoài.' });
  }
  if (value.carrierType === 'EXTERNAL' && value.externalCarrierId == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['externalCarrierId'], message: 'Nhà xe ngoài là bắt buộc.' });
  }
});

const updateFulfillmentEstimatesSchema = z.object({
  expectedVersion: z.number().int().positive(),
  plannedRevenue: z.number().int().nonnegative().nullable(),
  plannedCarrierCost: z.number().int().nonnegative().nullable(),
}).strict();

// Single-save editor command: the schema is shared with the frontend so the
// contract cannot drift; validation lives at the API boundary.
const updateDispatchDetailPlanSchema = atomicDispatchPlanEditSchema;

dispatchPlanningRoutes.patch(
  '/dispatch-detail-plan-rows/:fulfillmentId/carrier', declareMaterialWrite('shipments.fulfillments.carrier.assign', { method: 'PATCH', path: '/api/shipments/dispatch-detail-plan-rows/:fulfillmentId/carrier' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const fulfillmentId = Number(req.params.fulfillmentId);
    if (!Number.isInteger(fulfillmentId) || fulfillmentId <= 0) {
      throw new ApiError(400, 'fulfillmentId không hợp lệ.');
    }
    const parsed = assignFulfillmentCarrierSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    res.json(await assignFulfillmentCarrierWriteCommand({
      fulfillmentId,
      expectedVersion: parsed.data.expectedVersion,
      carrierType: parsed.data.carrierType,
      externalCarrierId: parsed.data.externalCarrierId ?? null,
      externalDriverName: parsed.data.externalDriverName,
      externalDriverPhone: parsed.data.externalDriverPhone,
      idempotencyKey: getRequestIdempotencyKey(req) ?? '',
      actor: user as typeof user & { role: Role.ADMIN | Role.MANAGER | Role.DISPATCHER },
    }));
  }),
);

dispatchPlanningRoutes.patch(
  '/dispatch-detail-plan-rows/:fulfillmentId/plate', declareMaterialWrite('shipments.fulfillments.plate.assign', { method: 'PATCH', path: '/api/shipments/dispatch-detail-plan-rows/:fulfillmentId/plate' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const fulfillmentId = Number(req.params.fulfillmentId);
    if (!Number.isInteger(fulfillmentId) || fulfillmentId <= 0) {
      throw new ApiError(400, 'fulfillmentId không hợp lệ.');
    }
    const parsed = assignFulfillmentPlateSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    res.json(await assignFulfillmentPlate({
      fulfillmentId,
      expectedVersion: parsed.data.expectedVersion,
      truckId: parsed.data.truckId ?? null,
      externalCarrierVehicleId: parsed.data.externalCarrierVehicleId ?? null,
      plateNumber: parsed.data.plateNumber ?? null,
      clear: parsed.data.clear === true,
      rigOverlapCompletedConfirmed: parsed.data.rigOverlapCompletedConfirmed === true,
      idempotencyKey: getRequestIdempotencyKey(req) ?? '',
      actor: user as typeof user & { role: Role.ADMIN | Role.MANAGER | Role.DISPATCHER },
    }));
  }),
);

dispatchPlanningRoutes.patch(
  '/dispatch-detail-plan-rows/:fulfillmentId/estimates', declareMaterialWrite('shipments.fulfillments.estimates.update', { method: 'PATCH', path: '/api/shipments/dispatch-detail-plan-rows/:fulfillmentId/estimates' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const fulfillmentId = Number(req.params.fulfillmentId);
    if (!Number.isInteger(fulfillmentId) || fulfillmentId <= 0) {
      throw new ApiError(400, 'fulfillmentId không hợp lệ.');
    }
    const parsed = updateFulfillmentEstimatesSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    res.json(await updateFulfillmentEstimates({
      fulfillmentId,
      expectedVersion: parsed.data.expectedVersion,
      plannedRevenue: parsed.data.plannedRevenue,
      plannedCarrierCost: parsed.data.plannedCarrierCost,
      idempotencyKey: getRequestIdempotencyKey(req) ?? '',
      actor: user as typeof user & { role: Role.ADMIN | Role.MANAGER | Role.DISPATCHER },
    }));
  }),
);

// Atomic single-save editor command — replaces the editor's old sequence of
// carrier → plate → estimates PATCHes with one fulfillment+shipment
// transaction. Legacy endpoints remain for existing callers.
dispatchPlanningRoutes.patch(
  '/dispatch-detail-plan-rows/:fulfillmentId/plan', declareMaterialWrite('shipments.fulfillments.plan.update', { method: 'PATCH', path: '/api/shipments/dispatch-detail-plan-rows/:fulfillmentId/plan' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const fulfillmentId = Number(req.params.fulfillmentId);
    if (!Number.isInteger(fulfillmentId) || fulfillmentId <= 0) {
      throw new ApiError(400, 'fulfillmentId không hợp lệ.');
    }
    const parsed = updateDispatchDetailPlanSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    // The lot-level "Đóng kết hợp" flag (shipments.is_combined) stays
    // CUS-owned: one container's dispatcher must not rewrite a flag that
    // spans every container in the lot, so it is stripped here even when a
    // caller sends it explicitly. Per-row Phân loại (Đơn/Kẹp/Kết hợp) IS the
    // dispatcher's call — it flows through untouched (2026-09-08 decision).
    delete (parsed.data as { isCombined?: unknown }).isCombined;
    res.json(await updateDispatchDetailPlan({
      fulfillmentId,
      expectedFulfillmentVersion: parsed.data.expectedFulfillmentVersion,
      expectedShipmentVersion: parsed.data.expectedShipmentVersion,
      expectedDriverAccepted: parsed.data.expectedDriverAccepted,
      carrierType: parsed.data.carrierType,
      externalCarrierId: parsed.data.externalCarrierId ?? null,
      truckId: parsed.data.truckId ?? null,
      externalCarrierVehicleId: parsed.data.externalCarrierVehicleId ?? null,
      plateNumber: parsed.data.plateNumber ?? null,
      clearVehicle: parsed.data.clearVehicle === true,
      plannedRevenue: parsed.data.plannedRevenue,
      plannedCarrierCost: parsed.data.plannedCarrierCost,
      externalDriverName: parsed.data.externalDriverName,
      externalDriverPhone: parsed.data.externalDriverPhone,
      plannedTrailerId: parsed.data.plannedTrailerId,
      plannedEndAt: parsed.data.plannedEndAt,
      customerAppointmentAt: parsed.data.customerAppointmentAt,
      classification: parsed.data.classification,
      isCombined: parsed.data.isCombined,
      rigOverlapCompletedConfirmed: parsed.data.rigOverlapCompletedConfirmed === true,
      kepPairSplitConfirmed: parsed.data.kepPairSplitConfirmed === true,
      operationalNotes: parsed.data.operationalNotes,
      idempotencyKey: getRequestIdempotencyKey(req) ?? '',
      actor: user as typeof user & { role: Role.ADMIN | Role.MANAGER | Role.DISPATCHER },
    }));
  }),
);

dispatchPlanningRoutes.post(
  '/dispatch-detail-plan-rows/:fulfillmentId/complete-external', declareMaterialWrite('dispatch.external-fulfillment.complete', { method: 'POST', path: '/api/shipments/dispatch-detail-plan-rows/:fulfillmentId/complete-external' }),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const fulfillmentId = Number(req.params.fulfillmentId);
    if (!Number.isInteger(fulfillmentId) || fulfillmentId <= 0) {
      throw new ApiError(400, 'fulfillmentId không hợp lệ.');
    }
    const user = getUser(req);
    // Nhóm CUS: phát lệnh ngoài chỉ trên lô trong phạm vi thấy được.
    await assertCusFulfillmentVisible(fulfillmentId, user);
    const expectedTripVersion = req.body?.expectedTripVersion !== undefined
      ? Number(req.body.expectedTripVersion)
      : undefined;
    const result = await completeExternalCarrierDispatchOrder({
      fulfillmentId,
      expectedTripVersion,
      actor: user as { userId: number; role: Role },
    });
    res.json(result);
  }),
);

/* ── SIL-714 (Spec I.4e) — external plate update while the trip awaits its
   biển số. The trips mount casbin-gates CUS out of every /api/trips write,
   so this trip-scoped pair rides the shipments mount where CUS already holds
   write — the same CUS-admitting shape as complete-external above. */
const externalTripPlateSchema = z.object({
  externalPlateNumber: z.string().trim().min(1, 'Biển số xe là bắt buộc').max(20, 'Biển số xe tối đa 20 ký tự')
    .transform((value) => value.toUpperCase()),
  expectedVersion: z.number().int().positive('Phiên bản chuyến đi không hợp lệ'),
  // R3 (C2) — the plate law's warn-once retry: the first attempt into a
  // same-plate overlap refuses with RIG_OVERLAP_COMPLETED ('Vẫn lưu?') and
  // the confirmed retry carries this flag to proceed.
  rigOverlapCompletedConfirmed: z.boolean().optional(),
});

dispatchPlanningRoutes.get(
  '/trips/:tripId/external-plate',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const tripId = Number(req.params.tripId);
    if (!Number.isInteger(tripId) || tripId <= 0) throw new ApiError(400, 'tripId không hợp lệ.');
    // Nhóm CUS: biển số ngoài chỉ trên lô trong phạm vi thấy được.
    await assertCusTripVisible(tripId, getUser(req));
    res.json(await getExternalTripPlateContext(tripId));
  }),
);

dispatchPlanningRoutes.patch(
  '/trips/:tripId/external-plate', declareMaterialWrite(IDEMPOTENCY_ENDPOINTS.TRIP_EXTERNAL_PLATE_UPDATE, { method: 'PATCH', path: '/api/shipments/trips/:tripId/external-plate' }),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const tripId = Number(req.params.tripId);
    if (!Number.isInteger(tripId) || tripId <= 0) throw new ApiError(400, 'tripId không hợp lệ.');
    // Nhóm CUS: biển số ngoài chỉ trên lô trong phạm vi thấy được.
    await assertCusTripVisible(tripId, getUser(req));
    const parsed = externalTripPlateSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.TRIP_EXTERNAL_PLATE_UPDATE,
      {
        tripId,
        externalPlateNumber: parsed.data.externalPlateNumber,
        expectedVersion: parsed.data.expectedVersion,
        rigOverlapCompletedConfirmed: parsed.data.rigOverlapCompletedConfirmed === true,
      },
      async (tx) => ({
        body: await updateExternalTripPlateInTx(tx, {
          tripId,
          externalPlateNumber: parsed.data.externalPlateNumber,
          expectedVersion: parsed.data.expectedVersion,
          rigOverlapCompletedConfirmed: parsed.data.rigOverlapCompletedConfirmed === true,
        }),
        status: 200 as const,
        auditEntityId: tripId,
      }),
    );
    sendShipmentWrite(res, result);
  }),
);

dispatchPlanningRoutes.get(
  '/carrier-fleet-vehicles/all',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await listAllExternalFleet());
  }),
);

dispatchPlanningRoutes.get(
  '/carrier-fleet-vehicles',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const carrierId = Number(req.query.carrierId);
    if (!Number.isInteger(carrierId) || carrierId <= 0) throw new ApiError(400, 'carrierId không hợp lệ.');
    res.json({ items: await listCarrierFleetVehicles(carrierId) });
  }),
);

dispatchPlanningRoutes.post(
  '/carrier-fleet-vehicles', declareMaterialWrite('shipments.carrier-fleet-vehicles.create', { method: 'POST', path: '/api/shipments/carrier-fleet-vehicles' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = carrierFleetVehicleSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.CARRIER_FLEET_VEHICLE_CREATE,
      { data: parsed.data },
      async (tx) => {
        const vehicle = await createCarrierFleetVehicle({ ...parsed.data, actorUserId: user.userId }, tx);
        return {
          body: vehicle,
          status: 201,
          auditEntityId: vehicle.id,
          auditEntityKey: vehicle.licensePlate,
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

dispatchPlanningRoutes.patch(
  '/carrier-fleet-vehicles/:vehicleId', declareMaterialWrite('shipments.carrier-fleet-vehicles.update', { method: 'PATCH', path: '/api/shipments/carrier-fleet-vehicles/:vehicleId' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const vehicleId = Number(req.params.vehicleId);
    if (!Number.isInteger(vehicleId) || vehicleId <= 0) throw new ApiError(400, 'vehicleId không hợp lệ.');
    const parsed = updateCarrierFleetVehicleSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.CARRIER_FLEET_VEHICLE_UPDATE,
      { vehicleId, data: parsed.data },
      async (tx) => {
        const vehicle = await updateCarrierFleetVehicle(
          vehicleId,
          { ...parsed.data, actorUserId: user.userId },
          tx,
        );
        return {
          body: vehicle,
          status: 200,
          auditEntityId: vehicle.id,
          auditEntityKey: vehicle.licensePlate,
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

// ─── Dispatch task tags (note-composer quick-select pool) ────────────────────
// Global catalog: the modal's chip row renders this list; dispatchers add
// labels inline. Casbin gates the router; these roles mirror /dispatch-detail
// access (accountants are excluded, matching the note's read mask).

const createDispatchTaskTagSchema = z.object({
  label: z.string().trim().min(1).max(80)
    // ';' is the composer's note separator — reject it in labels.
    .refine((value) => !value.includes(';'), 'Tên tag không được chứa dấu ;'),
}).strict();

// `Number` over the file's usual parseInt: parseInt silently accepts
// "1.5"→1 / "12abc"→12, but a tag id must be a whole positive integer.
function parseDispatchTaskTagId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, 'id không hợp lệ.');
  return id;
}

// Read-only reference list: DRIVER is included so the driver portal can
// resolve operationalNotes task tags into chips (drivers must never write
// the pool — POST/PATCH/DELETE below stay dispatcher-and-above).
dispatchPlanningRoutes.get(
  '/dispatch-task-tags',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.DRIVER),
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(await listDispatchTaskTags());
  }),
);

dispatchPlanningRoutes.post(
  '/dispatch-task-tags', declareNonMaterialWrite('Reference-data CRUD (dispatch note-composer tag pool). Replay-safe by the normalized_label unique constraint — a duplicate POST returns 409 instead of duplicating; no financial or shipment-lifecycle mutation.'),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = createDispatchTaskTagSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const created = await createDispatchTaskTag({ label: parsed.data.label, actor: user });
    res.status(201).json(created);
  }),
);

dispatchPlanningRoutes.patch(
  '/dispatch-task-tags/:id',
  declareNonMaterialWrite('Reference-data CRUD (dispatch note-composer tag pool). Full-overwrite rename — replaying the same payload rewrites the identical label; a rename onto a key another row holds 409s through the normalized_label uniqueness check, so no durable command boundary is needed.'),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const tagId = parseDispatchTaskTagId(req.params.id as string);
    const parsed = createDispatchTaskTagSchema.safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    // The tag pool has a single editable field (label); the full-body schema
    // is shared with POST deliberately.
    res.json(await updateDispatchTaskTag({ id: tagId, label: parsed.data.label, actor: user }));
  }),
);

dispatchPlanningRoutes.delete(
  '/dispatch-task-tags/:id',
  declareNonMaterialWrite('Reference-data CRUD (dispatch note-composer tag pool). Soft-delete (isActive=false) keeping the unique normalized_label key — idempotent on replay (deactivating an inactive row still reports success); no financial or shipment-lifecycle mutation.'),
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const tagId = parseDispatchTaskTagId(req.params.id as string);
    await deactivateDispatchTaskTag({ id: tagId });
    res.json({ ok: true });
  }),
);


// Decompose entrypoint for fulfillment-less branch rows (BUG 5 secondary,
// 9e ruling): the grid surfaces READY_FOR_DISPATCH containers that never
// decomposed; the editor cannot target them (no fulfillmentId), so this
// governed write decomposes the lot and hands back the fresh fulfillment.
dispatchPlanningRoutes.post(
  '/dispatch-detail-plan-rows/decompose', declareMaterialWrite('shipments.fulfillments.decompose', { method: 'POST', path: '/api/shipments/dispatch-detail-plan-rows/decompose' }), 
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER),
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = z.object({
      shipmentId: z.number().int().positive(),
      containerId: z.number().int().positive(),
      expectedShipmentVersion: z.number().int().positive(),
    }).safeParse(req.body);
    if (!parsed.success) throwValidation(parsed.error);
    const user = getUser(req);
    const { result } = await runShipmentWrite(
      req,
      IDEMPOTENCY_ENDPOINTS.SHIPMENT_FULFILLMENTS_DECOMPOSE,
      parsed.data,
      async (tx) => {
        const outcome = await decomposeFulfillmentLessContainer({
          ...parsed.data,
          actorId: user.userId,
          actor: user,
        });
        void tx;
        return {
          status: 201,
          body: outcome,
          auditEntityId: outcome.shipmentId,
        };
      },
    );
    sendShipmentWrite(res, result);
  }),
);

// Reverse lookup: plate → carrier. When a dispatcher types or selects a plate,
// the frontend calls this to auto-fill the carrier dropdown.
dispatchPlanningRoutes.get(
  '/carrier-fleet-vehicles/resolve-carrier',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER, Role.CUS),
  asyncHandler(async (req: Request, res: Response) => {
    const plate = typeof req.query.plate === 'string' ? req.query.plate.trim() : '';
    if (!plate) throw new ApiError(400, 'plate là bắt buộc.');
    res.json(await resolveCarrierByPlate(plate));
  }),
);

export { dispatchPlanningRoutes };
