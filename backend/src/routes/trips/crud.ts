/**
 * Trips CRUD + list/summary/stats reads and create/copy/pairs/bulk-figures
 * writes. Handler bodies moved verbatim from routes/trips.ts.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import {
  Role, TripStatus, createTripSchema, createTripPairSchema, updateTripFiguresSchema, bulkUpdateTripFiguresSchema,
} from '@tingting/shared';
import { ApiError } from '../../errors';
import { copyTripWriteCommand, createTripWriteCommand } from '../../services/trip-command.service';
import { autoApplyGovernanceAction, requestTripFinancialChange } from '../../services/adjustment-governance.service';
import { loadTripStatusVersion, listStuckRunningTrips, getTripActiveHandoff } from '../../services/trip-queries.service';
import { asyncHandler } from '../../middleware/asyncHandler';
import { requireRoles } from '../../middleware/casbin';
import { getUser } from '../../middleware/auth';
import { config } from '../../config';
import * as tripService from '../../services/trip.service';
import { getTripFactorySiteView } from '../../services/trip-factory-site.service';
import { resolveTripCarrierPaymentTermWarning } from '../../services/carrier-payment-term.service';
import { db } from '../../db';
import { buildTripBreakdown } from '../../services/trip-completion-economics.service';
import { createTripPair, unpairTripPair } from '../../services/trip-pairs.service';
import { IDEMPOTENCY_ENDPOINTS, runIdempotent } from '../../services/idempotency.service';
import { getRequestIdempotencyKey } from '../utils/idempotency';
import { parsePagination } from '../utils/pagination';
import { tripListSortQuerySchema } from './trips-shared';
import { invalidateReportCaches } from '../../lib/report-cache';
import { declareMaterialWrite } from '../../middleware/material-write';

const router = Router()

// List trips with filters
router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const truckIdVal = (req.query.truckId || req.query.truck_id) as string;
  const driverIdVal = (req.query.driverId || req.query.driver_id) as string;
  const customerIdVal = (req.query.customerId || req.query.customer_id) as string;
  const dateFromVal = (req.query.dateFrom || req.query.date_from) as string;
  const dateToVal = (req.query.dateTo || req.query.date_to) as string;
  const searchVal = (req.query.search || req.query.q) as string;

  const parsedSort = tripListSortQuerySchema.safeParse({
    sortBy: req.query.sortBy,
    sortDir: req.query.sortDir,
  });
  if (!parsedSort.success) {
    throw new ApiError(400, 'Tham số sắp xếp không hợp lệ');
  }

  const { page, limit } = parsePagination(req);
  res.json(await tripService.getTrips({
    page,
    limit,
    status: req.query.status as string,
    truckId: truckIdVal ? parseInt(truckIdVal, 10) : undefined,
    driverId: driverIdVal ? parseInt(driverIdVal, 10) : undefined,
    customerId: customerIdVal ? parseInt(customerIdVal, 10) : undefined,
    dateFrom: dateFromVal,
    dateTo: dateToVal,
    search: searchVal || undefined,
    sortBy: parsedSort.data.sortBy,
    sortDir: parsedSort.data.sortDir,
  }));
}));

// Create trip — only ADMIN/MANAGER can create (accountant still has trips:write for figure updates)
router.post('/', declareMaterialWrite('trips.create', { method: 'POST', path: '/api/trips/' }),  requireRoles(Role.ADMIN, Role.MANAGER), asyncHandler(async (req: Request, res: Response) => {
  const data = createTripSchema.parse(req.body);
  // Wave 0: SHIPMENT_FIRST_CREATE flag — when ON, shipmentId is mandatory on
  // every trip-create. When OFF (default), it stays optional. The schema
  // itself cannot encode this because it is shared with the frontend, which
  // does not see the server-side flag.
  if (config.shipmentFirstCreate && data.shipmentId == null) {
    throw new ApiError(400, 'shipmentId là bắt buộc khi SHIPMENT_FIRST_CREATE đang bật');
  }
  const idempotencyKey = getRequestIdempotencyKey(req);
  const outcome = await createTripWriteCommand(data, getUser(req), idempotencyKey);
  res.locals.auditEntityId = outcome.trip.id;
  res.status(201).json(idempotencyKey
    ? { ...outcome.trip, replayed: outcome.replayed }
    : outcome.trip);
}));

// Copy every editable planning/financial field atomically. Execution evidence,
// expenses, lifecycle state, and container/seal identifiers start clean.
router.post('/:id/copy', declareMaterialWrite('trips.copy', { method: 'POST', path: '/api/trips/:id/copy' }),  requireRoles(Role.ADMIN, Role.MANAGER), asyncHandler(async (req: Request, res: Response) => {
  const tripId = Number(req.params.id);
  if (!Number.isInteger(tripId) || tripId <= 0) {
    throw new ApiError(400, 'ID chuyến đi không hợp lệ');
  }
  const idempotencyKey = getRequestIdempotencyKey(req);
  const outcome = await copyTripWriteCommand(tripId, getUser(req), idempotencyKey);
  res.locals.auditEntityId = outcome.trip.id;
  res.status(201).json(idempotencyKey
    ? { ...outcome.trip, replayed: outcome.replayed }
    : outcome.trip);
}));

// Trip summary (status counts + aggregate metrics for a date range)
router.get('/summary', asyncHandler(async (req: Request, res: Response) => {
  const dateFrom = (req.query.dateFrom || req.query.date_from) as string | undefined;
  const dateTo = (req.query.dateTo || req.query.date_to) as string | undefined;
  res.json(await tripService.getTripsSummary(dateFrom, dateTo));
}));


router.post('/pairs', declareMaterialWrite('trips.pairs.create', { method: 'POST', path: '/api/trips/pairs' }),  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER), asyncHandler(async (req: Request, res: Response) => {
  const payload = createTripPairSchema.parse(req.body);
  const user = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const { result: pair, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_PAIR_CREATE,
    idempotencyKey,
    payload: { actorId: user.userId, payload },
    createdBy: user.userId,
    entityType: 'trip_pair',
    create: (tx) => createTripPair(payload, user.userId, tx),
    getEntityId: (result) => result.id,
  });
  if (!replayed) await invalidateReportCaches();
  res.status(201).json(idempotencyKey ? { ...pair, replayed } : pair);
}));

// SIL-1021 (KB Ch.3 §3.5 K3.50) — Hủy ghép: unpair a created Kẹp/Kết hợp
// pair. Both legs survive with their own schedules; the pair's cước/lương
// roll back (toll restore + wage stash) and the PHÂN LOẠI stamp returns to
// Đơn (SIL-1020). Declared BEFORE /:id so 'pairs' is never parsed as an id.
router.post('/pairs/:id/unpair', declareMaterialWrite('trips.pairs.unpair', { method: 'POST', path: '/api/trips/pairs/:id/unpair' }),  requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER), asyncHandler(async (req: Request, res: Response) => {
  const pairId = Number(req.params.id);
  if (!Number.isInteger(pairId) || pairId <= 0) {
    throw new ApiError(400, 'ID cặp ghép không hợp lệ');
  }
  const user = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const { result: pair, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_PAIR_UNPAIR,
    idempotencyKey,
    payload: { actorId: user.userId, pairId },
    createdBy: user.userId,
    entityType: 'trip_pair',
    create: (tx) => unpairTripPair(pairId, user.userId, tx),
    getEntityId: (result) => result.id,
  });
  if (!replayed) await invalidateReportCaches();
  res.locals.auditEntityId = pair.id;
  res.json(idempotencyKey ? { ...pair, replayed } : pair);
}));

// Get trip detail with legs
// Trip KPI/stats summary — must be declared BEFORE /:id so 'stats' is not parsed as id
router.get('/stats', asyncHandler(async (req: Request, res: Response) => {
  const dateFrom = (req.query.dateFrom || req.query.date_from) as string | undefined;
  const dateTo = (req.query.dateTo || req.query.date_to) as string | undefined;
  const summary = await tripService.getTripsSummary(dateFrom, dateTo);
  res.json({
    totalTrips: summary.statusCounts.all,
    created: summary.statusCounts[TripStatus.CREATED],
    inTransit: summary.statusCounts[TripStatus.IN_TRANSIT],
    completed: summary.statusCounts[TripStatus.COMPLETED],
    canceled: summary.statusCounts[TripStatus.CANCELED],
    totalRevenue: summary.totalRevenue,
    totalKm: summary.totalKm,
    totalFuel: summary.totalFuel,
    avgPer100: summary.avgPer100,
    missingFuel: summary.missingFuel,
  });
}));

// SIL-817 (id 946) — stuck running trips (>N days IN_TRANSIT) with the active
// dispatch handoff inline. Điều vận's strand watchlist: trip 13 TRP-202609-0011
// sat IN_TRANSIT 21/09→13/11 behind a handler-less UNSEEN handoff with nobody
// looking. Must be declared BEFORE /:id so 'stuck' is not parsed as an id.
router.get('/stuck', requireRoles(Role.ADMIN, Role.MANAGER, Role.DISPATCHER), asyncHandler(async (req: Request, res: Response) => {
  const rawDays = typeof req.query.days === 'string' ? Number(req.query.days) : NaN;
  const days = Number.isInteger(rawDays) && rawDays >= 1 && rawDays <= 365 ? rawDays : 7;
  res.json({ days, items: await listStuckRunningTrips(days) });
}));

router.post('/bulk-figures', declareMaterialWrite('trips.bulk-figures', { method: 'POST', path: '/api/trips/bulk-figures' }),  asyncHandler(async (req: Request, res: Response) => {
  const payload = bulkUpdateTripFiguresSchema.parse(req.body);
  const user = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_BULK_FIGURES,
    idempotencyKey,
    payload: { actorId: user.userId, actorRole: user.role, payload },
    createdBy: user.userId,
    entityType: 'trip_bulk_figures',
    create: async (tx) => {
      const results = [];
      for (const update of payload.updates) {
        const parsedFigures = updateTripFiguresSchema.safeParse(update.figures);
        if (!parsedFigures.success) {
          results.push({
            tripId: update.tripId,
            ok: false,
            error: parsedFigures.error.issues[0]?.message ?? 'Dữ liệu dòng không hợp lệ',
          });
          continue;
        }

        try {
          const current = await loadTripStatusVersion(tx, update.tripId);
          if (!current) throw new ApiError(404, 'Không tìm thấy chuyến đi');
          if (current.status === TripStatus.COMPLETED) {
            // Owner ruling 07/10 (card 393): a completed-trip correction is
            // no longer gated on a typed reason. A reason the caller does
            // supply is still recorded on the financial action for audit; an
            // absent one is stored as null (shipment_finance_actions.reason
            // is nullable). Previously this rejected every correction with
            // "Lý do đề nghị thay đổi chuyến đã hoàn thành là bắt buộc".
            const governanceReason = update.governanceReason?.trim() || null;
            // 2026-09-11 maker-checker removal: completed-trip bulk edits
            // apply directly in-request.
            const action = await autoApplyGovernanceAction({
              make: (inner) => requestTripFinancialChange({
                tripId: update.tripId,
                reason: governanceReason,
                figures: {
                  ...parsedFigures.data,
                  expectedVersion: parsedFigures.data.version,
                  userId: user.userId,
                  userRole: user.role,
                  // M2.1: the row's correction reason doubles as the
                  // revenue-override reason when the quick edit moves an
                  // auto-priced revenue.
                  revenueOverrideReason: governanceReason ?? parsedFigures.data.revenueOverrideReason,
                },
                makerId: user.userId,
                makerRole: user.role,
                expectedTripVersion: parsedFigures.data.version!,
                transaction: inner,
              }),
              actorId: user.userId,
              actorRole: user.role,
              transaction: tx,
            });
            results.push({
              tripId: update.tripId,
              ok: true,
              governanceAction: action,
            });
            continue;
          }
          const trip = await tripService.updateTripFigures(update.tripId, {
            ...parsedFigures.data,
            expectedVersion: parsedFigures.data.version,
            userId: user.userId,
            userRole: user.role,
          }, tx);
          results.push({ tripId: update.tripId, ok: true, trip });
        } catch (err) {
          results.push({
            tripId: update.tripId,
            ok: false,
            error: err instanceof Error ? err.message : 'Không thể cập nhật chuyến',
          });
        }
      }
      const updated = results.filter((row) => row.ok).length;
      // 2026-09-11 maker-checker removal: completed-trip edits apply in the
      // same request — nothing lands in a pending stage anymore.
      return { results, updated, pending: 0, failed: results.length - updated };
    },
  });
  if (!replayed) await invalidateReportCaches();
  res.json(idempotencyKey ? { ...result, replayed } : result);
}));

router.get('/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string);
  if (isNaN(id)) throw new ApiError(400, 'ID chuyến đi không hợp lệ');
  // F6: attach the factory-site view (snapshot preferred, live join for
  // legacy rows) alongside the composite detail.
  const [trip, factorySite] = await Promise.all([
    tripService.getTripById(id),
    getTripFactorySiteView(id),
  ]);
  // Wave 7 (SIL-676 / SIL-638 TC3-T3): the explicit per-leg cost breakdown —
  // freight / tolls / salary / phụ phí / fuel / allowance / totalCost — so a
  // completed leg answers "chi phí nào" without re-deriving the laws. 0 is an
  // honest computed value (no toll stations, unconfigured phụ phí), never a gap.
  const { breakdown } = await buildTripBreakdown(trip);
  // SIL-817 AC3b — the lot's active lệnh phát ({id, status, handlerId} | null,
  // same lookup law listStuckRunningTrips exposes) so the app/QA can see WHO
  // the lệnh phát belongs to without the 1-day stuck delay.
  const activeHandoff = await getTripActiveHandoff(trip.shipmentId);
  // KB spec/2 §2.2.5 — the detail read derives the carrier payment-term
  // reason live from the carrier↔supplier link state, so the trip page shows
  // a persistent warning while the condition holds and every read path
  // renders the same server sentence.
  const paymentTermWarning = await resolveTripCarrierPaymentTermWarning(db, id);
  res.json({ ...trip, factorySite, costBreakdown: breakdown, activeHandoff, paymentTermWarning });
}));

// Soft-delete trip — only ADMIN/MANAGER, only CREATED status (flow 01 §2.6)
router.delete('/:id', declareMaterialWrite('trips.delete', { method: 'DELETE', path: '/api/trips/:id' }),  requireRoles(Role.ADMIN, Role.MANAGER), asyncHandler(async (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string);
  if (isNaN(id)) throw new ApiError(400, 'ID chuyến đi không hợp lệ');
  const rawExpectedVersion = req.query.expectedVersion
    ?? (req.body as Record<string, unknown> | undefined)?.expectedVersion;
  const expectedVersion = rawExpectedVersion === undefined
    ? undefined
    : Number(rawExpectedVersion);
  if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion <= 0)) {
    throw new ApiError(400, 'Phiên bản chuyến đi không hợp lệ');
  }
  const user = getUser(req);
  const idempotencyKey = getRequestIdempotencyKey(req);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_DELETE,
    idempotencyKey,
    payload: { actorId: user.userId, tripId: id, expectedVersion },
    createdBy: user.userId,
    entityType: 'trip',
    create: async (tx) => {
      // SIL-1020 r29: the actor rides into the pair break (brokenBy) when the
      // deleted leg anchors an ACTIVE pair.
      await tripService.deleteTrip(id, expectedVersion, tx, user.userId);
      return { ok: true };
    },
    getEntityId: () => id,
  });
  if (!replayed) await invalidateReportCaches();
  res.json(idempotencyKey ? { ...result, replayed } : result);
}));

// Update pre-departure figures

export default router;
