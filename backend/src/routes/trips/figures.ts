/**
 * Trips figure updates: pre-departure plan and post-trip actuals. Handler
 * bodies moved verbatim from routes/trips.ts.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { TripStatus, updateTripFiguresSchema } from '@tingting/shared';
import { AuditEvent } from '../../services/audit-types';

import { autoApplyGovernanceAction, requestTripFinancialChange } from '../../services/adjustment-governance.service';
import { loadTripStatusVersion } from '../../services/trip-queries.service';
import { getTripCompositeInTx } from '../../services/trip-composite.service';
import { asyncHandler } from '../../middleware/asyncHandler';

import { getUser } from '../../middleware/auth';
import * as tripService from '../../services/trip.service';
import { IDEMPOTENCY_ENDPOINTS, runIdempotent } from '../../services/idempotency.service';
import { getRequestIdempotencyKey } from '../utils/idempotency';

import { invalidateReportCaches } from '../../lib/report-cache';
import { declareMaterialWrite } from '../../middleware/material-write';

const router = Router()

router.put('/:id/pre-departure', declareMaterialWrite('trips.pre-departure', { method: 'PUT', path: '/api/trips/:id/pre-departure' }),  asyncHandler(async (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string);
  const data = updateTripFiguresSchema.parse(req.body);
  const user = getUser(req);
  // Optional since 07/10 (card 393): a completed-trip correction needs no
  // typed reason. A supplied one is still audited; absent travels as null.
  const governanceReason = typeof req.body?.governanceReason === 'string'
    ? (req.body.governanceReason.trim() || null)
    : null;
  const idempotencyKey = getRequestIdempotencyKey(req);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_PRE_DEPARTURE,
    idempotencyKey,
    payload: { actorId: user.userId, actorRole: user.role, tripId: id, data, governanceReason },
    createdBy: user.userId,
    entityType: 'trip_or_governance_action',
    create: async (tx) => {
      const current = await loadTripStatusVersion(tx, id);
      if (current?.status === TripStatus.COMPLETED) {
        // 2026-09-11 maker-checker removal: completed-trip figure changes
        // apply directly in-request.
        await autoApplyGovernanceAction({
          make: (inner) => requestTripFinancialChange({
            tripId: id,
            reason: governanceReason,
            figures: {
              ...data,
              expectedVersion: data.version,
              userId: user.userId,
              userRole: user.role,
              // M2.1: a typed correction reason doubles as the revenue-override
              // reason when this save moves an auto-priced revenue.
              revenueOverrideReason: governanceReason ?? data.revenueOverrideReason,
            },
            makerId: user.userId,
            makerRole: user.role,
            expectedTripVersion: data.version!,
            transaction: inner,
          }),
          actorId: user.userId,
          actorRole: user.role,
          transaction: tx,
        });
        // Governance action applied the figure changes in-request.
        // Reload and return the updated trip (not the governance action).
        const updatedTrip = await getTripCompositeInTx(tx, id);
        if (!updatedTrip) throw new Error(`trip ${id} missing after governance apply`);
        return updatedTrip;
      }
      return tripService.updateTripFigures(id, {
        ...data,
        expectedVersion: data.version,
        userId: user.userId,
        userRole: user.role,
      }, tx);
    },
    getEntityId: (value) => value.id,
  });
  if (result.status === TripStatus.COMPLETED) {
    res.locals.auditEvent = AuditEvent.TRIP_UPDATED_ACTUALS;
    res.locals.auditEntityId = id;
    res.locals.auditEntityKey = result.tripCode;
  }
  if (!replayed) await invalidateReportCaches();
  res.status(200)
    .json(idempotencyKey ? { ...result, replayed } : result);
}));

// Update actuals
router.put('/:id/actuals', declareMaterialWrite('trips.actuals', { method: 'PUT', path: '/api/trips/:id/actuals' }),  asyncHandler(async (req: Request, res: Response) => {
  const id = parseInt(req.params.id as string);
  const data = updateTripFiguresSchema.parse(req.body);
  const user = getUser(req);
  // Optional since 07/10 (card 393): a completed-trip correction needs no
  // typed reason. A supplied one is still audited; absent travels as null.
  const governanceReason = typeof req.body?.governanceReason === 'string'
    ? (req.body.governanceReason.trim() || null)
    : null;
  const idempotencyKey = getRequestIdempotencyKey(req);
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_ACTUALS,
    idempotencyKey,
    payload: { actorId: user.userId, actorRole: user.role, tripId: id, data, governanceReason },
    createdBy: user.userId,
    entityType: 'trip_or_governance_action',
    create: async (tx) => {
      const current = await loadTripStatusVersion(tx, id);
      if (current?.status === TripStatus.COMPLETED) {
        // 2026-09-11 maker-checker removal: completed-trip figure changes
        // apply directly in-request.
        await autoApplyGovernanceAction({
          make: (inner) => requestTripFinancialChange({
            tripId: id,
            reason: governanceReason,
            figures: {
              ...data,
              expectedVersion: data.version,
              userId: user.userId,
              userRole: user.role,
              // M2.1: a typed correction reason doubles as the revenue-override
              // reason when this save moves an auto-priced revenue.
              revenueOverrideReason: governanceReason ?? data.revenueOverrideReason,
            },
            makerId: user.userId,
            makerRole: user.role,
            expectedTripVersion: data.version!,
            transaction: inner,
          }),
          actorId: user.userId,
          actorRole: user.role,
          transaction: tx,
        });
        // Governance action applied the figure changes in-request.
        // Reload and return the updated trip (not the governance action).
        const updatedTrip = await getTripCompositeInTx(tx, id);
        if (!updatedTrip) throw new Error(`trip ${id} missing after governance apply`);
        return updatedTrip;
      }
      return tripService.updateTripFigures(id, {
        ...data,
        expectedVersion: data.version,
        userId: user.userId,
        userRole: user.role,
      }, tx);
    },
    getEntityId: (value) => value.id,
  });
  if (result.status === TripStatus.COMPLETED) {
    res.locals.auditEvent = AuditEvent.TRIP_UPDATED_ACTUALS;
    res.locals.auditEntityId = id;
    res.locals.auditEntityKey = result.tripCode;
  }
  if (!replayed) await invalidateReportCaches();
  res.status(200)
    .json(idempotencyKey ? { ...result, replayed } : result);
}));



export default router;
