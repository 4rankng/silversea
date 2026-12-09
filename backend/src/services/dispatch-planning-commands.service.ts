/**
 * dispatch-planning commands — accept-handoff + issue/reassign dispatch order writes.
 * Extracted from dispatch-planning.service.ts (structure-only split, no behavior change).
 * Layering: utils <- queries <- detail; utils <- commands <- detail (keep acyclic).
 */
import { assertKepIssuingContainerClass, assertLclPlateNotDoubleBooked, assertResourceAvailability, ensureKepPairAtIssue } from './dispatch-resource-availability.service';
export { assertResourceAvailability } from './dispatch-resource-availability.service';
import { LiveTripRow, assertExpectedVersion } from './dispatch-planning-utils.service';
import { getTripCompositeInTx, splitTripPatch, upsertTripCarrierInfo } from './trip-composite.service';
import { DispatchActor, Tx, assertDispatchActor, authoritativeCargoWeightKg, buildNotificationPayload, dispatchAssignmentChanged, hasExplicitNotificationTarget, inferredVehicleCapacityKg, parseIsoWithZone, requiredTrailerTypeForFulfillment, toIsoOrNull, trimBounded, truckTowCapacityKg } from './dispatch-planning-utils.service';
import { issueClaimWindowEnd } from './trip-pair-rules.service';
import { db } from '../db';
import { acquireAdvisoryLocks, lockKeys } from './advisory-lock.service';
import { ApiError } from '../errors';
import { claimHandlerlessDispatchHandoffInTx, resolveHandoff } from './dispatch-handoff.service';
import { runIdempotent, IDEMPOTENCY_ENDPOINTS } from './idempotency.service';
import { getActiveAssignment, loadSameNameLinkedDriverAccounts } from './truck-driver-assignment.service';
import { persistNotificationInTx, sendNotificationPush } from './notification.service';
import { assertActorCanAccessShipment } from './shipment-coordination.service';
import { ensureShipmentFulfillmentsInTx } from './shipment-fulfillment.service';
import { transitionShipmentStatus } from './shipment.service';
import { createTrip } from './trip-mutations.service';
import { driverChangesAfterAcknowledgement, tripHasDriverAcknowledgement } from './trip-lifecycle-ops.service';
import { removeTripWorkDays, syncTripWorkDays } from './attendance.service';
import { assertShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { lockShipmentFreightRate } from './freight-rate-snapshot-lifecycle.service';
import { resolveDispatchFactorySnapshot } from './trip-factory-site.service';
import { applyLclCostGroupFreightToNewTrip } from './lcl-cost-group-freight.service';
import { driverDeliveryEligibility, normalizeDriverName, resolveDriverDeliveryLink, type DriverAccountLink, type DriverProfileLink } from './driver-delivery-eligibility';
import { completeExternalCarrierTrip } from './trip-external-close.service';
import { syncShipmentExpenseSources } from './expense-accounting-write.service';
import { canonicalLocationsFromContainerRow, containerLocationColumns } from './trip-shared';
import { propagateKepPairRigToPartner } from './trip-pair-rig-sync.service';
import { lockTripFinancialAuthority } from './trip-financial-authority-lock.service';


import { and, asc, count, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { canonicalShipmentStatus, localDateInBusinessZone, NotificationType, Role, TripStatus, type FuelMode } from '@tingting/shared';

import * as s from '../db/schema';
import { CARGO_MODE } from '../db/schema';




/** Trips-split: a composed row missing its carrier sidecar coalesces
 * carrierType to the legacy trips default so it stays assignable to
 * LiveTripRow. */
function toLiveTripRow(row: NonNullable<Awaited<ReturnType<typeof getTripCompositeInTx>>>): LiveTripRow {
  return { ...row, carrierType: row.carrierType ?? 'OWN' };
}

/**
 * QA 28/11 — WHY a driver cannot receive an issue, one message per failure
 * shape. DSP-01 (SS29): the tuple and the messages now live in ONE module
 * (driver-delivery-eligibility.ts) that the Admin panel and the dispatch plan
 * chip read too — the surfaces used to check partial tuples and disagreed
 * ("Admin shows a driver link that Dispatch rejects"). Deliberately NOT a
 * blanket pass: an unlinked driver still cannot receive inbox orders (the
 * inbox routes through users). Internal enum codes never reach the screen —
 * statuses are phrased in Vietnamese labels.
 */
export function ineligibleDriverIssueMessage(
  driver: DriverProfileLink | undefined,
  driverUser: DriverAccountLink | null | undefined,
): string {
  const verdict = driverDeliveryEligibility(driver, driverUser);
  return verdict.ok ? '' : verdict.message;
}

/** Physical moóc length rank for the issue-time trailer gate: the container's
 * requirement is a MINIMUM length, not an exact match. Two 20' boxes clamped
 * on one 40' moóc is the Kẹp rig, and a lone 20' load rides a 40' moóc
 * legally whatever its classification says — only a provably undersized moóc
 * (a 40' requirement on a 20' moóc) blocks (card 091026164500). */
const TRAILER_LENGTH_RANK: Record<'20FT' | '40FT', number> = { '20FT': 1, '40FT': 2 };

export interface AcceptDispatchHandoffInput {
  shipmentId: number;
  handoffId: number;
  expectedVersion: number;
  actor: DispatchActor;
}


export interface IssueFulfillmentDispatchOrderInput {
  shipmentId: number;
  fulfillmentId: number;
  expectedVersion: number;
  /** Required when correcting a published trip to prevent a silent overwrite. */
  expectedTripVersion?: number;
  /**
   * Reassignment-only relaxation (TODO/20260911_2 BUG1): allow correcting a
   * trip whose status already left CREATED through the ops departure write
   * while the assigned driver never acknowledged the order. Set by
   * reassignIssuedDispatchWriteCommand; the issue path leaves it unset so
   * issuance keeps blocking every non-CREATED live trip.
   */
  allowUnacknowledgedDeparture?: boolean;
  /**
   * FB-081 (card 181026003045) — reassign-only. The corrected trip's frozen
   * route snapshot: a Kẹp (DOUBLE) lot carries its tuyến only on the trip
   * (trips.route_id NOT NULL) while the mutable lot-level shipment/container
   * route_id stay NULL, so the route guard falls back to this id (still
   * re-validated against live routes) instead of false-409ing. The issue
   * path leaves it unset so first-time issuance keeps its exact contract.
   */
  routeIdFallback?: number | null;
  plannedStartAt: string;
  /**
   * SIL-638 (id 742) TC1 — the dispatcher's declared "Giờ kết thúc". When
   * present it IS the rig-claim window (never overridden by the route
   * duration); when omitted the route duration autofills, and the
   * endTimeConfirmed gate covers the no-duration shape.
   */
  plannedEndAt?: string;
  endTimeConfirmed: boolean;
  carrierType: 'OWN' | 'EXTERNAL';
  cargoTypeId?: number | null;
  truckId?: number | null;
  driverId?: number | null;
  trailerId?: number | null;
  containerTypeId?: number | null;
  pricingRateKey?: string | null;
  externalCarrierId?: number | null;
  externalCarrierVehicleId?: number | null;
  externalPlateNumber?: string | null;
  externalDriverName?: string | null;
  externalDriverPhone?: string | null;
  fuelMode?: FuelMode;
  /**
   * Card 061026172804 warn-once contract (FB-038 / ticket 101026043000): the
   * completed-trip overlap refusal was acknowledged and this is the confirmed
   * retry. Shares the name the plan-save and plate endpoints use so one flag
   * covers the family.
   */
  rigOverlapCompletedConfirmed?: boolean;
  /**
   * SIL-638 (id 742) TC6(2) — DOC logic-hang-kep-kethop: the kẹp 2×20'
   * weight-overload gate is a soft warning. The first attempt refuses with
   * 409 KEP_WEIGHT_WARNING (DOC verbatim text) and the dispatcher's
   * confirmed retry carries this flag to proceed.
   */
  kepWeightWarningConfirmed?: boolean;
  /**
   * Card B 18/10 (B.2) — warn-once plate gate for EXTERNAL issues: issuing a
   * vendor truck whose plate is not known yet is legal (card 20261004_359)
   * but must never pass silently — the first attempt is refused once with
   * PLATE_DEFERRED_CONFIRM and the operator's confirmed retry carries this
   * flag. Internal-fleet issues never see this gate (the truck IS the plate).
   */
  plateDeferredConfirmed?: boolean;
  idempotencyKey: string;
  actor: DispatchActor;
}




export interface IssueOrderMutationResult {
  fulfillment: typeof s.shipmentFulfillments.$inferSelect;
  trip: LiveTripRow;
  notificationPersisted: boolean;
  /**
   * SIL-591 (id 691) — the remaining lots of the issued lot's ghép-trả-ĐV
   * group, auto-issued on the SAME rig (same truck/driver/trailer, same
   * slot) inside this one transaction. The customer's law: phát lệnh cho
   * một lô của nhóm ghép thì các lô còn lại tự động đi lệnh gộp — no more
   * per-lot issuing that dead-ends on the sibling. Empty for an ungrouped
   * lot, a reassign, or when every sibling already ran.
   */
  autoIssuedSiblings?: Array<{
    shipmentId: number;
    fulfillmentId: number;
    tripId: number;
    billNumber: string | null;
    bookingRef: string | null;
  }>;
  /**
   * SIL-591 — siblings the cascade could NOT issue, with the guard's own
   * message (missing driver, invalid route, a real rig conflict…). The
   * primary order stands; the dispatcher sees what stayed behind and why.
   */
  failedSiblings?: Array<{ shipmentId: number; message: string }>;
  /**
   * Set when a reassignment corrected a departed-but-unacknowledged trip AND
   * the driver changed: the ops "Phát lệnh" had already stamped attendance
   * work-days for the OLD driver, so the command's caller must re-key them
   * to the new driver after commit (best-effort, never blocks the write).
   */
  attendanceResync?: {
    tripId: number;
    previousDriverId: number | null;
    driverId: number | null;
    departureDate: string | null;
  };
  /**
   * FB-081 v2 (card 181026003045): set when the reassign propagated a new
   * driver onto the partner leg of an ACTIVE Kẹp pair that had already
   * departed — same attendance contract as `attendanceResync`, for the leg
   * the operator did not directly edit.
   */
  pairAttendanceResync?: {
    tripId: number;
    previousDriverId: number | null;
    driverId: number | null;
    departureDate: string | null;
  };
}


export async function acceptDispatchHandoff(input: AcceptDispatchHandoffInput) {
  assertDispatchActor(input.actor);
  const outcome = await db.transaction(async (tx) => {
    await assertActorCanAccessShipment(tx, input.shipmentId, input.actor, { write: true });
    await assertShipmentAccountingUnlocked(tx, input.shipmentId);
    const handoff = await resolveHandoff(
      input.handoffId,
      'ACCEPTED',
      input.actor.userId,
      input.expectedVersion,
      { expectedShipmentId: input.shipmentId, transaction: tx },
    );
    const fulfillments = await ensureShipmentFulfillmentsInTx(tx, {
      shipmentId: input.shipmentId,
      actorId: input.actor.userId,
    });
    if (fulfillments.some((row) => row.cargoMode === CARGO_MODE.FCL && row.plannedCarrierType == null)) {
      throw new ApiError(409, 'CUS chưa gán đủ nhà xe cho các container.');
    }
    return { handoff, fulfillments };
  });
  return {
    handoff: outcome.handoff,
    fulfillments: outcome.fulfillments,
  };
}


export async function loadLiveTripForFulfillment(tx: Tx, fulfillmentId: number): Promise<LiveTripRow | null> {
  // Trips-split: the carrier block lives in trip_carrier_info; the row lock
  // stays on trips only (`of`), matching the pre-split lock footprint.
  const [row] = await tx.select({
    id: s.trips.id,
    version: s.trips.version,
    tripCode: s.trips.tripCode,
    status: s.trips.status,
    shipmentId: s.trips.shipmentId,
    fulfillmentId: s.trips.fulfillmentId,
    carrierType: s.tripCarrierInfo.carrierType,
    truckId: s.trips.truckId,
    driverId: s.trips.driverId,
    trailerId: s.trips.trailerId,
    departureDate: s.trips.departureDate,
    plannedStartAt: s.trips.plannedStartAt,
    plannedEndAt: s.trips.plannedEndAt,
    externalEntityId: s.tripCarrierInfo.externalEntityId,
    externalEntityType: s.tripCarrierInfo.externalEntityType,
    externalPlateNumber: s.tripCarrierInfo.externalPlateNumber,
    externalDriverName: s.tripCarrierInfo.externalDriverName,
    externalDriverPhone: s.tripCarrierInfo.externalDriverPhone,
    createdBy: s.trips.createdBy,
    createdAt: s.trips.createdAt,
    updatedAt: s.trips.updatedAt,
  }).from(s.trips)
    .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
    .where(and(
      eq(s.trips.fulfillmentId, fulfillmentId),
      ne(s.trips.status, TripStatus.CANCELED),
      isNull(s.trips.deletedAt),
    ))
    .limit(1)
    .for('update', { of: [s.trips] });
  return row ? { ...row, carrierType: row.carrierType ?? 'OWN' } : null;
}


export async function replaceTripContainersForFulfillment(
  tx: Tx,
  tripId: number,
  shipment: typeof s.shipments.$inferSelect,
  fulfillment: typeof s.shipmentFulfillments.$inferSelect,
  actorId: number,
) {
  await tx.delete(s.tripContainerSeals)
    .where(inArray(
      s.tripContainerSeals.tripContainerId,
      tx.select({ id: s.tripContainers.id }).from(s.tripContainers).where(eq(s.tripContainers.tripId, tripId)),
    ));
  await tx.delete(s.tripContainers).where(eq(s.tripContainers.tripId, tripId));

  if (fulfillment.shipmentContainerId == null) {
    await tx.insert(s.tripContainers).values({
      tripId,
      sourceShipmentId: shipment.id,
      sourceShipmentVersion: shipment.version,
      containerTypeId: null,
      containerNumber: null,
      sealNumber: null,
      cargoWeightKg: shipment.cargoWeightKg,
      notes: `__fulfillment_lcl:${fulfillment.id}`,
      createdBy: actorId,
    });
    return;
  }

  const [container] = await tx.select().from(s.shipmentContainers)
    .where(and(
      eq(s.shipmentContainers.id, fulfillment.shipmentContainerId),
      eq(s.shipmentContainers.shipmentId, shipment.id),
    ))
    .limit(1);
  if (!container) {
    throw new ApiError(409, 'Container nguồn của tác vụ không còn hợp lệ.');
  }
  await tx.insert(s.tripContainers).values({
    tripId,
    sourceShipmentId: shipment.id,
    sourceShipmentContainerId: container.id,
    sourceShipmentVersion: shipment.version,
      containerTypeId: container.containerTypeId,
      containerNumber: container.containerNumber,
      sealNumber: container.sealNumber,
      cargoWeightKg: container.cargoWeightKg,
      // No debug marker here: this note is user-visible in the forwarder UI.
      // The LCL synthetic scope uses a `__fulfillment_lcl:` prefix that is
      // functionally read by shipment completion logic; FCL containers need no
      // such linkage marker, so we leave notes empty for operator use.
      notes: null,
      createdBy: actorId,
    });
}




export async function issueOrderCreateOrUpdate(
  tx: Tx,
  input: IssueFulfillmentDispatchOrderInput,
  opts?: { cascadeSiblings?: boolean },
): Promise<IssueOrderMutationResult> {
  await assertActorCanAccessShipment(tx, input.shipmentId, input.actor, { write: true });
  await assertShipmentAccountingUnlocked(tx, input.shipmentId);
  const [shipment] = await tx.select().from(s.shipments)
    .where(and(eq(s.shipments.id, input.shipmentId), isNull(s.shipments.deletedAt)))
    .limit(1)
    .for('update');
  if (!shipment) throw new ApiError(404, 'Không tìm thấy lô hàng.');
  const shipmentStatus = canonicalShipmentStatus(shipment.status);
  // Per-container issuance: only terminal shipments block new orders. A
  // partially-completed lot (or a legacy row parked at the retired
  // PENDING_EXPENSE_APPROVAL stage) must keep its remaining planned
  // carriers issuable — otherwise the 2nd container of a 2-container lot
  // gets stranded after the 1st completes (2026-09-05 prod bug).
  if (shipmentStatus === 'COMPLETED' || shipmentStatus === 'CANCELED') {
    throw new ApiError(409, 'Lô hàng đã kết thúc, không thể phát lệnh.');
  }
  const [fulfillment] = await tx.select().from(s.shipmentFulfillments)
    .where(and(
      eq(s.shipmentFulfillments.id, input.fulfillmentId),
      eq(s.shipmentFulfillments.shipmentId, shipment.id),
    ))
    .limit(1)
    .for('update');
  if (!fulfillment) throw new ApiError(404, 'Không tìm thấy tác vụ điều xe.');
  if (fulfillment.canceledAt) throw new ApiError(409, 'Tác vụ đã bị hủy.');
  assertExpectedVersion(fulfillment, input.expectedVersion);
  const [containerRoute] = fulfillment.shipmentContainerId == null
    ? []
    : await tx.select({
      routeId: s.shipmentContainers.routeId,
      containerTypeCode: s.containerTypes.code,
      ...containerLocationColumns,
    })
      .from(s.shipmentContainers)
      .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
      .where(eq(s.shipmentContainers.id, fulfillment.shipmentContainerId))
      .limit(1);
  // Card 353: trips.canonical_origin / canonical_destination record the
  // điểm đi / điểm đến — the container's Cảng nâng / Cảng hạ at issue time
  // (catalog port operational name, raw free-text name for ad-hoc orders).
  // Without these the pairing dialog (draftFor) and POST /trips/pairs
  // (buildTripPairSnapshot → MISSING_LOCATION) hard-block every ghép.
  const canonicalLocations = containerRoute
    ? canonicalLocationsFromContainerRow(containerRoute)
    : { origin: null, destination: null };
  // SIL-638 (id 742) TC6(1) — the 40ft-Kẹp hard block on the ISSUE/REISSUE
  // path (QA 01/11: a 40ft Kẹp saved because the size law only lived in the
  // pairing core). A declared DOUBLE leg must be a 20' shell; an undeclared
  // size keeps "bổ sung sau" and skips.
  await assertKepIssuingContainerClass(tx, {
    shipmentContainerId: fulfillment.shipmentContainerId,
    classification: fulfillment.dispatchClassification,
  });
  // FCL route falls back container -> shipment (mirroring detail plan and CUS
  // workspace). FB-081 (card 181026003045): the governed reassign passes the
  // corrected trip's route snapshot as routeIdFallback — a Kẹp lot's mutable
  // lot-level route_id can be NULL while trips.route_id carries the tuyến —
  // and the lookup below re-validates the fallback against deleted_at.
  const effectiveRouteId = fulfillment.cargoMode === CARGO_MODE.FCL
    ? (containerRoute?.routeId ?? shipment.routeId ?? input.routeIdFallback ?? null)
    : (shipment.routeId ?? input.routeIdFallback ?? null);
  const [route] = effectiveRouteId == null
    ? []
    : await tx.select({ distanceKm: s.routes.distanceKm })
      .from(s.routes)
      .where(and(eq(s.routes.id, effectiveRouteId), isNull(s.routes.deletedAt)))
      .limit(1);
  if (effectiveRouteId == null || !route) {
    throw new ApiError(409, 'Container chưa có tuyến đường hợp lệ.');
  }
  // 2026-09-09 ruling "điều vận được phép đổi xe": the dispatcher may change
  // the carrier type/partner at issue and reissue (Phân xe lại) time, so the
  // issue payload — not the CUS-planned carrier — drives carrier selection.
  // The CUS plan remains the fallback for partner-less payloads.
  const plannedStartAt = parseIsoWithZone(input.plannedStartAt, 'Giờ chạy');
  // SIL-638 (id 742) TC1 (QA 01/11) — the rig-claim window is the OPERATOR'S
  // DECLARED window. The route-duration autofill used to OVERRIDE the entered
  // "Giờ kết thúc", so a ca sáng 08:00–12:00 leg stored a ~12h claim
  // (08:00 + route duration) and the availability guard then refused the
  // unrelated ca chiều 14:00–18:00 leg on the same tractor. The declared end
  // wins; the route duration only fills a payload that omits it (legacy
  // callers), and the confirm gate stays for the no-end-no-duration shape.
  const declaredEndAt = input.plannedEndAt != null && input.plannedEndAt.trim() !== ''
    ? parseIsoWithZone(input.plannedEndAt, 'Giờ kết thúc')
    : null;
  const plannedEndAt = issueClaimWindowEnd(declaredEndAt, plannedStartAt, route?.distanceKm ?? null);
  if (plannedEndAt == null) {
    if (!input.endTimeConfirmed) {
      throw new ApiError(409, 'Tuyến chưa có thời lượng chuẩn. Vui lòng xác nhận giờ kết thúc.');
    }
    throw new ApiError(400, 'Giờ kết thúc phải sau giờ chạy.');
  }
  if (plannedEndAt.getTime() <= plannedStartAt.getTime()) {
    throw new ApiError(400, 'Giờ kết thúc phải sau giờ chạy.');
  }

  const cargoTypeId = shipment.cargoTypeId ?? null;

  let truckId: number | null = null;
  let trailerId: number | null = null;
  let driverId: number | null = null;
  // SIL-1534 — the issued OWN rig's plate, hoisted so the LCL plate guard can
  // claim by plate identity (an EXTERNAL holder with the same plate is
  // invisible to the truck-id scan).
  let truckPlate: string | null = null;
  let externalCarrierId: number | null = null;
  let externalPlateNumber: string | null = null;
  let externalDriverName: string | null = null;
  let externalDriverPhone: string | null = null;
  let externalCarrierVehicleId: number | null = null;
  let containerTypeId: number | null = input.containerTypeId ?? null;
  let driverUserId: number | null = null;
  let cargoWeightKg: string | null = shipment.cargoWeightKg ?? null;
  let vehicleCapacityKg: string | null = null;

  if (input.carrierType === 'OWN') {
    if (input.truckId == null || input.driverId == null) {
      // Card 348: every path answers with the SAME actionable sentence the
      // frontend pre-check throws — a user must never see a different or
      // generic message for this validation depending on which layer caught
      // it (the flaky "Lỗi không xác định" report 04/10).
      throw new ApiError(400, 'Xe chưa gán tài xế. Vào Danh mục Xe nội bộ để gán tài xế cho xe trước khi phát lệnh.');
    }
    const [truck] = await tx.select({
      id: s.trucks.id,
      licensePlate: s.trucks.licensePlate,
      currentTrailerId: s.trucks.currentTrailerId,
      status: s.trucks.status,
      trailerType: s.trucks.trailerType,
      // SIL-674 — the spec-sheet towing rating backs the capacity resolution
      // when the mooc type is undeclared (see the fallback below).
      towCapacityTons: s.trucks.towCapacityTons,
      deletedAt: s.trucks.deletedAt,
    }).from(s.trucks).where(eq(s.trucks.id, input.truckId)).limit(1);
    if (!truck || truck.deletedAt || truck.status !== 'ACTIVE') {
      throw new ApiError(409, 'Xe đầu kéo không còn hiệu lực.');
    }
    const [driver] = await tx.select({
      id: s.drivers.id,
      userId: s.drivers.userId,
      status: s.drivers.status,
      deletedAt: s.drivers.deletedAt,
      name: s.drivers.name,
      phone: s.drivers.phone,
      code: s.drivers.code,
    }).from(s.drivers)
      .where(eq(s.drivers.id, input.driverId))
      .limit(1)
      .for('update');
    const [driverUser] = driver?.userId == null
      ? []
      : await tx.select({
        status: s.users.status,
        role: s.users.role,
        deletedAt: s.users.deletedAt,
      }).from(s.users).where(eq(s.users.id, driver.userId)).limit(1);
    // DSP-01 — the SAME determination the Admin panel and the plan chip read
    // (driver-delivery-eligibility.ts): the full tuple plus the same-name
    // linked fallback, so the account behind the PERSON receives the order
    // even when the vehicle sits on the duplicate unlinked record (SIL-1366
    // trap). The refusal names the missing setup (QA 28/11): an unlinked
    // fleet-catalog driver must point the operator at Quản trị người dùng,
    // not a generic "không còn hiệu lực".
    const sameNameLinked = await loadSameNameLinkedDriverAccounts(tx,
      driver != null && driver.userId == null ? [driver.name] : []);
    const { verdict: eligibility, resolvedUserId, resolvedDriverId } = resolveDriverDeliveryLink(
      driver,
      driverUser,
      sameNameLinked.get(normalizeDriverName(driver?.name)) ?? [],
    );
    if (!eligibility.ok) {
      throw new ApiError(409, eligibility.message);
    }
    driverUserId = resolvedUserId;
    // Telemetry only — no enforcement. Records how often the explicitly
    // issued driverId differs from the truck's active assignment, gathering
    // 1-2 weeks of staging + production data before the reject-vs-allow
    // decision (plan validation session 1, Q3).
    const activeAssignment = await getActiveAssignment(tx, input.truckId);
    if (activeAssignment != null && activeAssignment.driverId !== input.driverId) {
      console.warn('[dispatch-driver-mismatch]', JSON.stringify({
        truckId: input.truckId,
        issuedDriverId: input.driverId,
        activeAssignmentDriverId: activeAssignment.driverId,
      }));
    }
    // SIL-1241 — three-state trailer resolution: an explicit issue-time pick
    // (including null = 'Dùng moóc đang ghép') wins; an omitted trailerId
    // falls back to the staged per-trip override ('Moóc cho chuyến (ghi đè)'),
    // then the tractor's current coupling. Bulk releases send no opinion and
    // therefore ride the saved override.
    const trailerCandidateId = (input.trailerId !== undefined ? input.trailerId : fulfillment.plannedTrailerId)
      ?? truck.currentTrailerId ?? null;
    if (trailerCandidateId == null) {
      throw new ApiError(409, 'Xe đầu kéo chưa có rơ-moóc khả dụng.');
    }
    const [trailer] = await tx.select({
      id: s.trailers.id,
      type: s.trailers.type,
      status: s.trailers.status,
      deletedAt: s.trailers.deletedAt,
    }).from(s.trailers).where(eq(s.trailers.id, trailerCandidateId)).limit(1);
    if (!trailer || trailer.deletedAt || trailer.status !== 'ACTIVE') {
      throw new ApiError(409, 'Rơ-moóc không còn hiệu lực.');
    }
    const resolvedTrailerType = trailer.type ?? truck.trailerType;
    // SIL-674 — capacity for the weight gates and the trip snapshot: the
    // mooc-type bucket first; when the mooc type is undeclared (master-data
    // imports), the tractor's spec-sheet tow rating (tons → kg). Without the
    // fallback the whole imported fleet issued Kẹp pairs against a null
    // capacity — the gate went unprovable and refused EVERY second leg
    // (QA 03/11: 5t+5t on a 33t tractor 409'd, trips 222/223 snapshot null).
    vehicleCapacityKg = inferredVehicleCapacityKg(resolvedTrailerType)
      ?? truckTowCapacityKg(truck.towCapacityTons);
    if (fulfillment.shipmentContainerId != null) {
      const [container] = await tx.select({
        code: s.containerTypes.code,
        name: s.containerTypes.name,
        containerTypeId: s.shipmentContainers.containerTypeId,
        cargoWeightKg: s.shipmentContainers.cargoWeightKg,
      })
        .from(s.shipmentContainers)
        .leftJoin(s.containerTypes, eq(s.shipmentContainers.containerTypeId, s.containerTypes.id))
        .where(eq(s.shipmentContainers.id, fulfillment.shipmentContainerId))
        .limit(1);
      // Master-data imports usually leave Loại Moóc blank (see trailers.type
      // comment) — only block on a mismatch we can actually prove, not on
      // missing data. LCL_PICKUP runs on a 40' moóc whatever the lot's own
      // 20' code says (see requiredTrailerTypeForFulfillment), and the
      // comparison is a length FLOOR: a 20' load rides any moóc — 20' or the
      // 40' Kẹp rig (QA 24/11: DOUBLE 20'DC rows R3M-KQ1/R15-DRV-KEP on the
      // 20FT 15RM-107.28 must issue) — while a 40' container on a 20' moóc
      // stays blocked (TRAILER_LENGTH_RANK, card 091026164500).
      const requiredTrailerType = container?.code == null && container?.name == null
        ? null
        : requiredTrailerTypeForFulfillment(container.code, fulfillment.dispatchClassification, container.name);
      if (
        requiredTrailerType != null
        && resolvedTrailerType != null
        && TRAILER_LENGTH_RANK[resolvedTrailerType] < TRAILER_LENGTH_RANK[requiredTrailerType]
      ) {
        throw new ApiError(409, 'Rơ-moóc không phù hợp với loại container.');
      }
      containerTypeId = container?.containerTypeId ?? containerTypeId;
      cargoWeightKg = authoritativeCargoWeightKg({
        shipmentCargoWeightKg: shipment.cargoWeightKg,
        containerCargoWeightKg: container?.cargoWeightKg ?? null,
        shipmentContainerId: fulfillment.shipmentContainerId,
      });
    }
    if (
      cargoWeightKg != null
      && vehicleCapacityKg != null
      && Number(cargoWeightKg) > Number(vehicleCapacityKg)
    ) {
      throw new ApiError(409, 'Trọng lượng hàng vượt quá tải trọng xe.');
    }
    truckId = truck.id;
    truckPlate = truck.licensePlate;
    trailerId = trailer.id;
    driverId = driver.id;
    // SIL-1403 — when the DSP-01 fallback identified the person's LINKED
    // twin, bind the issued order to THAT record: createTrip, the availability
    // gate, the notification target and the /my-trips journey board all key on
    // trips.driverId, so keeping the raw unlinked record here produced an
    // order no account could see (QA 30/11: trips issued to the unlinked
    // profile, userId null, orphaned from the driver's inbox while the gate
    // reported success). Same person, one record — the one Admin shows as
    // linked. External-carrier issues never reach this branch.
    if (resolvedDriverId != null && resolvedDriverId !== input.driverId) {
      driverId = resolvedDriverId;
    }
  } else {
    // Input-first partner resolution: an explicit externalCarrierId in the
    // issue/reissue payload wins over the CUS-planned partner; the planned id
    // is the fallback so partner-less payloads keep the planned partner.
    externalCarrierId = input.externalCarrierId ?? fulfillment.plannedExternalCarrierId ?? null;
    if (externalCarrierId == null) throw new ApiError(409, 'Tác vụ chưa có nhà xe ngoài hợp lệ.');
    const [carrier] = await tx.select({
      id: s.customers.id,
      isCarrier: s.customers.isCarrier,
      status: s.customers.status,
      deletedAt: s.customers.deletedAt,
    }).from(s.customers).where(eq(s.customers.id, externalCarrierId)).limit(1);
    if (!carrier || carrier.deletedAt || carrier.status !== 'ACTIVE' || !carrier.isCarrier) {
      throw new ApiError(409, 'Nhà xe ngoài không còn hiệu lực.');
    }
    externalCarrierVehicleId = input.externalCarrierVehicleId ?? null;
    const [carrierVehicle] = externalCarrierVehicleId == null
      ? []
      : await tx.select().from(s.carrierFleetVehicles)
        .where(and(
          eq(s.carrierFleetVehicles.id, externalCarrierVehicleId),
          eq(s.carrierFleetVehicles.carrierId, externalCarrierId),
          eq(s.carrierFleetVehicles.isActive, true),
          isNull(s.carrierFleetVehicles.deletedAt),
        ))
        .limit(1)
        .for('update');
    if (externalCarrierVehicleId != null && !carrierVehicle) {
      throw new ApiError(409, 'Xe không thuộc nhà xe đã gán hoặc không còn hoạt động.');
    }
    externalPlateNumber = carrierVehicle?.licensePlate
      ?? trimBounded(input.externalPlateNumber, 'Biển số xe ngoài', 20);
    // Card 20261004_359: a plate is NO LONGER required to issue an external
    // dispatch — dispatch may issue before the plate is known ("Bổ sung sau",
    // the plan-save path already shipped this contract) and the plate rides in
    // later through the reassign flow. Completion (trip-external-close)
    // carries the new mandatory-plate gate instead.
    // Card B 18/10 (B.2) — customer re-report: the allowance must never pass
    // SILENTLY. A plate-less vendor issue warns once; the operator confirms
    // and the confirmed retry proceeds. The trip then runs with a NULL
    // external plate — recorded downstream (trips, POD print, the completion
    // gate at trip-external-close which refuses the close until the plate is
    // added via Cập nhật biển số). Internal fleet keeps the exact truck contract
    // above; this gate never sees it.
    if (externalPlateNumber == null && externalCarrierVehicleId == null && input.plateDeferredConfirmed !== true) {
      throw new ApiError(409,
        'Phát lệnh chưa có biển số xe nhà xe ngoài — chuyến sẽ ghi nhận "chưa có biển" '
        + 'cho đến khi bổ sung qua Cập nhật biển số (và không thể hoàn thành trước khi có biển). Vẫn phát lệnh?',
        undefined,
        { code: 'PLATE_DEFERRED_CONFIRM' });
    }
    externalDriverName = trimBounded(input.externalDriverName, 'Tên tài xế ngoài', 100);
    externalDriverPhone = trimBounded(input.externalDriverPhone, 'Số điện thoại tài xế ngoài', 20);
    // Driver identity is optional since 2026-09-08: external carriers don't
    // use the driver app, so the name/phone are informational only — the trip
    // is completed by dispatch/CUS on the driver's behalf (trips complete-external).
  }

  const lockIds = [truckId, trailerId, driverId].filter((id): id is number => id != null);
  await acquireAdvisoryLocks(tx, lockIds.map(lockKeys.dispatchResource));

  // SIL-638 đợt 2 (review 01/11) — deadlock-order guard, kept under SIL-668:
  // the MANUAL pairing dialog takes the trip financial-authority family
  // (6118) FIRST and the trip row locks after, so a reissue of one leg takes
  // 6118 for that trip BEFORE this transaction's row locks. One global order
  // (6118 → rows) on both writers keeps a manual pairing of the same legs
  // concurrent with a reissue serialized instead of cycling. (The automatic
  // pairing step that originally shared this ordering was removed by
  // SIL-668 — pairs form only through the manual dialog now.) A first issue
  // (no live trip yet) needs no pre-acquire — a trip id nobody can see
  // cannot be locked by another writer. Residual window (both writers
  // pairing the SAME two legs at the same instant, opposite sorted order)
  // still ends in a Postgres 40P01 abort — one clean retry, no corruption;
  // documented in the testplan.
  const [liveTripIdRow] = await tx.select({ id: s.trips.id })
    .from(s.trips)
    .where(and(
      eq(s.trips.fulfillmentId, fulfillment.id),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, TripStatus.CANCELED),
    ))
    .orderBy(asc(s.trips.id))
    .limit(1);
  if (liveTripIdRow != null) {
    await lockTripFinancialAuthority(tx, [liveTripIdRow.id]);
  }

  const liveTrip = await loadLiveTripForFulfillment(tx, fulfillment.id);
  // SIL-1414 (DRI-03) — supersession of the SIL-668 no-auto-pair ruling
  // (owner 29/11 "fix them all" + QA-R13 #1414): the issue path no longer
  // REFUSES a Kẹp (DOUBLE) leg missing its pair link — after the trip
  // finalizes below, ensureKepPairAtIssue pairs the sibling leg on the same
  // rig/day through the manual pairing core, so both members leave the gate
  // with the SAME nonempty pair id (QA acceptance: reload shows pairId on
  // both). A lone leg issues unpaired and reads 'Kẹp chờ ghép' until its
  // partner's issue completes the pair.
  if (liveTrip && liveTrip.status !== TripStatus.CREATED) {
    if (!input.allowUnacknowledgedDeparture) {
      throw new ApiError(409, 'Không thể điều chỉnh tác vụ đã xuất phát.');
    }
    // Reassignment relaxation (TODO/20260911_2 BUG1): an ops "xuất phát"
    // (POST /trips/:id/dispatch) can flip the trip to IN_TRANSIT before any
    // driver acknowledgement, so status alone must not block the correction.
    // COMPLETED stays terminal. Card 091026190520 (FB-081, option b): after
    // the driver acknowledged, a VEHICLE-ONLY correction stays allowed — the
    // same rule reassignTrip applies in trip-lifecycle-ops. The driver keeps
    // the job they accepted; a driver change (or a carrier-type switch,
    // which drops the driver) still needs the pre-acceptance window.
    if (liveTrip.status === TripStatus.COMPLETED) {
      throw new ApiError(409, 'Không thể điều chỉnh tác vụ đã hoàn thành.');
    }
    if (await tripHasDriverAcknowledgement(tx, liveTrip.id)) {
      if (driverChangesAfterAcknowledgement(liveTrip, {
        carrierType: input.carrierType,
        driverId,
        externalDriverName,
        externalDriverPhone,
      })) {
        throw new ApiError(409, 'Lái xe đã nhận việc — chỉ được đổi xe, giữ lái xe.');
      }
    }
  }
  if (liveTrip && input.expectedTripVersion !== undefined && liveTrip.version !== input.expectedTripVersion) {
    throw new ApiError(409, 'Lệnh điều xe đã thay đổi. Vui lòng tải lại.');
  }
  const previousDriverId = liveTrip?.driverId ?? null;
  const assignmentChanged = liveTrip == null
    ? true
    : dispatchAssignmentChanged(liveTrip, {
      plannedStartAt,
      plannedEndAt,
      carrierType: input.carrierType,
      truckId,
      trailerId,
      driverId,
      externalCarrierId,
      externalPlateNumber,
      externalDriverName,
      externalDriverPhone,
    });

  await assertResourceAvailability(tx, {
    tripId: liveTrip?.id ?? null,
    truckId,
    trailerId,
    driverId,
    plannedStartAt,
    plannedEndAt,
    // SIL-638 (id 742) TC6(2) — the pair weight gate reads the dispatcher's
    // ESTIMATED cargo weight: when the container row carries none, the lot
    // declaration is the fallback (QA 01/11: both legs' weights read null and
    // the soft warning never fired). Storage keeps authoritativeCargoWeightKg;
    // this feeds only the gate.
    cargoWeightKg: cargoWeightKg ?? shipment.cargoWeightKg,
    vehicleCapacityKg,
    rigOverlapCompletedConfirmed: input.rigOverlapCompletedConfirmed === true,
    kepWeightWarningConfirmed: input.kepWeightWarningConfirmed === true,
    // Both rows must be explicitly Kẹp and share one physical rig. The
    // business day is Vietnam-local, including windows crossing UTC midnight.
    kepContext: {
      issuingContainerIsTwentyFoot: (containerRoute?.containerTypeCode ?? '').startsWith('20'),
      classification: fulfillment.dispatchClassification,
      departureDate: localDateInBusinessZone(plannedStartAt),
    },
    shipmentId: shipment.id,
    // SIL-591 (id 691) — the lot's ghép-trả-ĐV group: a sibling's ACTIVE
    // trip on the same rig is the merged run itself, not a conflict to
    // refuse (see sameCostGroupSiblings in the availability gate).
    costGroupId: shipment.costGroupId,
  });

  // SIL-1534 — the plate-only residual: the gate above scans truck/trailer/
  // driver, and an EXTERNAL issue carries none of them, so a same-plate
  // second dispatch into another Hàng lẻ lot created two active LCL trips on
  // one vehicle ("trùng xe/chuyến trong lô hàng lẻ"). Guard LCL-vs-LCL only;
  // FCL/cont issues keep exactly today's behavior.
  if (fulfillment.fulfillmentType === 'LCL_SHIPMENT') {
    await assertLclPlateNotDoubleBooked(tx, {
      plate: input.carrierType === 'OWN' ? truckPlate : externalPlateNumber,
      tripId: liveTrip?.id ?? null,
      shipmentId: shipment.id,
      costGroupId: shipment.costGroupId,
      plannedStartAt,
      plannedEndAt,
      confirmed: input.rigOverlapCompletedConfirmed === true,
    });
  }

  let trip = liveTrip;
  let notificationPersisted = false;
  let pairRigSync: Awaited<ReturnType<typeof propagateKepPairRigToPartner>> = null;

  if (!trip) {
    // Ad-hoc shipments carry no catalog customer; a trip row requires one
    // until the trips schema relaxes. Fail with an explicit, actionable
    // message instead of a DB constraint 500.
    if (shipment.customerId == null) {
      throw new ApiError(
        400,
        'Lô chạy ngoài chưa có khách hàng trên danh mục — chưa thể phát lệnh chuyến.',
      );
    }
    const createdTrip = await createTrip({
      customerId: shipment.customerId,
      routeId: effectiveRouteId,
      truckId,
      driverId,
      cargoTypeId,
      // DSP-01 (SIL-1483): the trip's day is the VN business day of the run
      // hour — never the UTC date of the instant. A slot at 03:36 or 00:11 VN
      // is the SAME calendar day, not the previous one (toISOString() slices
      // UTC, which is already the day before for the 00:00–06:59 VN band).
      // localDateInBusinessZone is the shared day law (used at :770/:866).
      departureDate: localDateInBusinessZone(plannedStartAt) ?? plannedStartAt.toISOString().slice(0, 10),
      customerReference: shipment.bookingRef ?? shipment.blNumber ?? undefined,
      containerCount: 1,
      containerTypeId,
      pricingRateKey: input.pricingRateKey ?? null,
      fuelMode: input.fuelMode,
      createdBy: input.actor.userId,
      // Ticket 111026105630: this flow's plate was just checked by the
      // trip-side availability guard above (assertResourceAvailability —
      // trips + plan-window holders by truck/trailer/driver id, with the
      // confirm/retry plumbing); the plan-row guard assertPlanRowRigAvailable
      // is a PLAN-SAVE path guard and does not run here — the trip-side
      // create guard must not re-refuse the lot's own rotation or the Kẹp
      // pair's second leg.
      rigOverlapPreGuarded: true,
      carrierType: input.carrierType,
      externalCarrierId,
      externalPlateNumber,
      externalDriverName,
      externalDriverPhone,
      trailerId,
    }, tx);
    const { ops: linkedTripOps, carrier: linkedTripCarrier } = splitTripPatch({
      shipmentId: shipment.id,
      fulfillmentId: fulfillment.id,
      sourceShipmentVersion: shipment.version,
      plannedStartAt,
      plannedEndAt,
      canonicalOrigin: canonicalLocations.origin,
      canonicalDestination: canonicalLocations.destination,
      truckId,
      trailerId,
      driverId,
      carrierType: input.carrierType,
      externalEntityId: externalCarrierId,
      externalEntityType: externalCarrierId != null ? 'CUSTOMER' : null,
      externalPlateNumber,
      externalDriverName,
      externalDriverPhone,
      externalCarrierVehicleId,
      cargoWeightKg,
      vehicleCapacityKg,
      version: sql`${s.trips.version} + 1`,
      updatedAt: new Date(),
    });
    // Trips-split: guarded ops update keeps the pre-split guard + version
    // bump; carrier fields route to the sidecar upsert.
    const [linkedOpsRow] = await tx.update(s.trips)
      .set(linkedTripOps as typeof s.trips.$inferInsert)
      .where(eq(s.trips.id, createdTrip.id)).returning({ id: s.trips.id });
    if (!linkedOpsRow) throw new ApiError(409, 'Không thể liên kết chuyến với tác vụ.');
    await upsertTripCarrierInfo(tx, createdTrip.id, linkedTripCarrier);
    const linked = await getTripCompositeInTx(tx, createdTrip.id);
    trip = linked ? toLiveTripRow(linked) : null;
    if (!trip) throw new ApiError(409, 'Không thể liên kết chuyến với tác vụ.');
    await replaceTripContainersForFulfillment(tx, trip.id, shipment, fulfillment, input.actor.userId);
    await syncShipmentExpenseSources(tx, shipment.id, input.actor.userId);
    // Auto freight pricing: the dispatch order is the definitive rate lock —
    // the dispatcher's rate key (else the fulfillment container's class) at
    // the container's own appointment date, falling back to the shipment's
    // transport date and finally the planned start day. Supersedes any
    // intake-time snapshot; MANUAL fallback never blocks the order.
    await lockShipmentFreightRate(tx, {
      shipmentId: shipment.id,
      tripId: trip.id,
      shipmentContainerId: fulfillment.shipmentContainerId,
      rateKeyOverride: input.pricingRateKey ?? null,
      fallbackTransportDate: localDateInBusinessZone(plannedStartAt),
      // Card _58 ruling 4c: dispatching a weightless container lot must LOUDLY
      // block (409), never dispatch silently unpriced.
      requirePrice: true,
    });
    // F6 factory snapshot (MDN-13): freeze the operational site's display
    // fields at dispatch so later master-data edits cannot drift an
    // in-flight lot. Same doctrine as the trips.route_id route snapshot.
    const factorySnapshot = await resolveDispatchFactorySnapshot(tx, {
      shipmentId: shipment.id,
      shipmentContainerId: fulfillment.shipmentContainerId,
    });
    if (factorySnapshot) {
      await tx.update(s.trips).set({
        factorySiteName: factorySnapshot.name,
        factorySiteAddress: factorySnapshot.address,
      }).where(eq(s.trips.id, trip.id));
    }
    // Card 171026142500: an LCL lot grouped on Kế hoạch Chi tiết BEFORE this
    // issue got its cost group saved with no live trip to price — the group's
    // cước trả ĐV law (Lô 1 = bảng giá nhà xe, members = 0₫) lands HERE, on
    // the trip this order just created. Ungrouped lots no-op.
    await applyLclCostGroupFreightToNewTrip(tx, {
      shipment,
      fulfillment,
      tripId: trip.id,
      // DSP-01 (SIL-1483): the LCL fallback pricing date is the VN business
      // day of the run hour, matching the trip's departureDate above.
      departureDate: localDateInBusinessZone(plannedStartAt),
    });
    const notificationPayload = buildNotificationPayload(trip);
    if (hasExplicitNotificationTarget(notificationPayload)) {
      await persistNotificationInTx(tx, notificationPayload);
      notificationPersisted = true;
    }
  } else {
    const { ops: updatedTripOps, carrier: updatedTripCarrier } = splitTripPatch({
      plannedStartAt,
      plannedEndAt,
      canonicalOrigin: canonicalLocations.origin,
      canonicalDestination: canonicalLocations.destination,
      truckId,
      trailerId,
      driverId,
      carrierType: input.carrierType,
      externalEntityId: externalCarrierId,
      externalEntityType: externalCarrierId != null ? 'CUSTOMER' : null,
      externalPlateNumber,
      externalDriverName,
      externalDriverPhone,
      externalCarrierVehicleId,
      sourceShipmentVersion: shipment.version,
      cargoWeightKg,
      vehicleCapacityKg,
      version: sql`${s.trips.version} + 1`,
      updatedAt: new Date(),
    });
    // Trips-split: guarded ops update + sidecar upsert; the composed re-read
    // preserves the pre-split behavior where `.returning(LIVE_TRIP_RETURNING)`
    // handed the fresh carrier block to the notification builder.
    const [updatedOpsRow] = await tx.update(s.trips)
      .set(updatedTripOps as typeof s.trips.$inferInsert)
      .where(eq(s.trips.id, trip.id)).returning({ id: s.trips.id });
    if (updatedOpsRow) {
      await upsertTripCarrierInfo(tx, trip.id, updatedTripCarrier);
      const composed = await getTripCompositeInTx(tx, trip.id);
      if (composed) trip = toLiveTripRow(composed);
      // FB-081 v2 (card 181026003045, option 2-lite): a Kẹp pair moves as ONE
      // rig — apply the issuing leg's resolved truck/trailer/driver onto the
      // partner leg of the trip's ACTIVE KEP pair inside this same
      // transaction. Throws (rolling the whole reassign back) when the change
      // cannot keep the pair invariant: a switch to an external carrier, or a
      // driver change onto a partner that already acknowledged. No pair / no
      // drift → null, business as before.
      pairRigSync = await propagateKepPairRigToPartner(tx, {
        tripId: trip.id,
        carrierType: input.carrierType,
        truckId,
        trailerId,
        driverId,
        actor: {
          userId: input.actor.userId,
          role: input.actor.role,
          name: input.actor.fullName ?? input.actor.username,
        },
      });
    }
    await replaceTripContainersForFulfillment(tx, trip.id, shipment, fulfillment, input.actor.userId);
    const existingNotificationCount = await tx.select({ total: count() }).from(s.notifications).where(and(
      eq(s.notifications.type, 'TRIP_DISPATCHED'),
      or(
        and(eq(s.notifications.relatedEntityType, 'trips'), eq(s.notifications.relatedEntityId, trip.id)),
        and(eq(s.notifications.relatedEntityType, 'shipment_fulfillments'), eq(s.notifications.relatedEntityId, fulfillment.id)),
      ),
      driverUserId != null ? eq(s.notifications.userId, driverUserId) : undefined,
    ));
    if (
      assignmentChanged
      && (
        driverUserId == null
          ? Number(existingNotificationCount[0]?.total ?? 0) === 0
          : previousDriverId !== driverId && Number(existingNotificationCount[0]?.total ?? 0) === 0
      )
    ) {
      const notificationPayload = buildNotificationPayload(trip);
      if (hasExplicitNotificationTarget(notificationPayload)) {
        await persistNotificationInTx(tx, notificationPayload);
        notificationPersisted = true;
      }
    }
  }

  const [updatedFulfillment] = await tx.update(s.shipmentFulfillments).set({
    plannedCarrierType: input.carrierType,
    plannedExternalCarrierId: externalCarrierId,
    plannedExternalCarrierVehicleId: externalCarrierVehicleId,
    plannedVehiclePlateNumber: input.carrierType === 'OWN'
      ? (await tx.select({ licensePlate: s.trucks.licensePlate }).from(s.trucks).where(eq(s.trucks.id, truckId!)).limit(1))[0]?.licensePlate ?? null
      : externalPlateNumber,
    version: sql`${s.shipmentFulfillments.version} + 1`,
    updatedAt: new Date(),
  }).where(eq(s.shipmentFulfillments.id, fulfillment.id)).returning();

  // SIL-1414 — the trip is final here in BOTH branches (created or updated):
  // pair the sibling DOUBLE leg on the same rig/day now, inside the issue
  // transaction, so a bulk-released order never leaves a pairless Kẹp leg
  // behind (QA-R13 #1414: 'both members return the same nonempty pair ID
  // after reload').
  await ensureKepPairAtIssue(tx, {
    classification: fulfillment.dispatchClassification,
    tripId: trip.id,
    shipmentId: shipment.id,
    actorId: input.actor.userId,
  });

  if (canonicalShipmentStatus(shipment.status) === 'READY_FOR_DISPATCH') {
    await transitionShipmentStatus(
      shipment.id,
      'DISPATCHED',
      {
        reason: 'Phát hành lệnh điều xe.',
        changedBy: input.actor.userId,
      },
      tx,
    );
  }

  // SIL-817 AC3b (id 946, QA 14/11) — issuing the order claims the lot's
  // handler-less dispatch handoff for the issuing dispatcher. Staging repro:
  // Phát lệnh on R3M-D2-A → 201 with no handler field; the intake handoff
  // stayed UNSEEN/handlerId NULL (#668) — the strand the stuck-trips
  // watchlist kept flagging. The claim rides THIS transaction (same tx that
  // created/updated the trip) so the handoff can never strand behind an
  // issued order; sibling lots of the ghép-trả-ĐV cascade each claim their
  // own through the recursive issueOrderCreateOrUpdate call below. Owned or
  // resolved handoffs are untouched — see
  // claimHandlerlessDispatchHandoffInTx for the row law.
  await claimHandlerlessDispatchHandoffInTx(tx, shipment.id, input.actor.userId);

  const departedDriverChanged = input.allowUnacknowledgedDeparture
    && liveTrip != null
    && liveTrip.status !== TripStatus.CREATED
    && (liveTrip.driverId ?? null) !== (driverId ?? null);

  // SIL-591 (id 691) — the ghép-trả-ĐV cascade, FIRST ISSUE only (a reassign
  // corrects ONE published trip; moving a whole group onto another rig is
  // the deliberate "Đổi nhà xe nhóm" flow). The siblings ride inside this
  // same transaction — all-or-nothing with the primary order.
  const cascade = opts?.cascadeSiblings !== false && input.expectedTripVersion == null
    ? await issueLclCostGroupSiblingsInTx(tx, input, trip)
    : {};

  return {
    fulfillment: updatedFulfillment ?? fulfillment,
    trip,
    notificationPersisted,
    ...cascade,
    ...(departedDriverChanged ? {
      attendanceResync: {
        tripId: trip.id,
        previousDriverId: liveTrip?.driverId ?? null,
        driverId: driverId ?? null,
        departureDate: trip.departureDate ?? null,
      },
    } : {}),
    ...(pairRigSync?.attendanceResyncNeeded === true ? {
      pairAttendanceResync: {
        tripId: pairRigSync.partnerTripId,
        previousDriverId: pairRigSync.previous.driverId,
        driverId: driverId ?? null,
        departureDate: pairRigSync.partnerDepartureDate,
      },
    } : {}),
  };
}


/**
 * SIL-591 (id 691) — the cascade half of the ghép-trả-ĐV issue law: phát
 * lệnh cho MỘT lô trong nhóm ghép thì các lô còn lại TỰ ĐỘNG được phát lệnh
 * cho CÙNG xe (cùng đầu kéo / rơ-moóc / tài xế, cùng khung giờ — "xe đi
 * lệnh gộp"). Runs INSIDE the issuing transaction, so the group's orders
 * commit or roll back together.
 *
 * Siblings of the issued lot = same `costGroupId`, an active LCL_SHIPMENT
 * fulfillment, and a non-terminal lot. One already carrying a live trip is
 * skipped (issued earlier — never a double order). A sibling that cannot
 * ride the group's rig (chưa gán tài xế, chưa có tuyến, một xung đột thật
 * sự…) lands in `failedSiblings` with the guard's own message — the primary
 * order must never die because a sibling's data is incomplete.
 *
 * `cascadeSiblings: false` on the recursive calls — this loop already
 * covers the whole group, so a sibling must never re-cascade.
 */
async function issueLclCostGroupSiblingsInTx(
  tx: Tx,
  input: IssueFulfillmentDispatchOrderInput,
  primaryTrip: LiveTripRow,
): Promise<Pick<IssueOrderMutationResult, 'autoIssuedSiblings' | 'failedSiblings'>> {
  const autoIssuedSiblings: NonNullable<IssueOrderMutationResult['autoIssuedSiblings']> = [];
  const failedSiblings: NonNullable<IssueOrderMutationResult['failedSiblings']> = [];
  // The group identity rides the ISSUED lot — ungrouped, nothing cascades.
  const [group] = await tx.select({ costGroupId: s.shipments.costGroupId })
    .from(s.shipments)
    .where(eq(s.shipments.id, input.shipmentId))
    .limit(1);
  if (group?.costGroupId == null) return { autoIssuedSiblings, failedSiblings };

  const siblings = await tx.select({
    shipmentId: s.shipments.id,
    billNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    status: s.shipments.status,
    costGroupOrder: s.shipments.costGroupOrder,
    fulfillmentId: s.shipmentFulfillments.id,
    fulfillmentVersion: s.shipmentFulfillments.version,
  })
    .from(s.shipmentFulfillments)
    .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
    .where(and(
      eq(s.shipments.costGroupId, group.costGroupId),
      ne(s.shipments.id, input.shipmentId),
      isNull(s.shipments.deletedAt),
      isNull(s.shipmentFulfillments.canceledAt),
      eq(s.shipmentFulfillments.cargoMode, CARGO_MODE.LCL),
    ))
    .orderBy(s.shipments.costGroupOrder, s.shipments.id);

  for (const sibling of siblings) {
    const status = canonicalShipmentStatus(sibling.status);
    if (status === 'COMPLETED' || status === 'CANCELED') continue;
    // Already running its own trip — the dispatcher issued it earlier;
    // nothing to do, never an error.
    const live = await loadLiveTripForFulfillment(tx, sibling.fulfillmentId);
    if (live) continue;
    try {
      // ONE physical run: every sibling rides the rig this order resolved
      // (OWN: same truck/driver/trailer; EXTERNAL: same vendor + plate).
      // Lot-specific rate/container overrides stay the sibling's own.
      const result = await issueOrderCreateOrUpdate(tx, {
        ...input,
        shipmentId: sibling.shipmentId,
        fulfillmentId: sibling.fulfillmentId,
        expectedVersion: sibling.fulfillmentVersion,
        expectedTripVersion: undefined,
        plannedStartAt: input.plannedStartAt,
        plannedEndAt: input.plannedEndAt,
        endTimeConfirmed: true,
        carrierType: input.carrierType,
        truckId: input.carrierType === 'OWN' ? primaryTrip.truckId ?? undefined : undefined,
        driverId: input.carrierType === 'OWN' ? primaryTrip.driverId ?? undefined : undefined,
        trailerId: input.carrierType === 'OWN' ? primaryTrip.trailerId ?? undefined : undefined,
        externalCarrierId: input.carrierType === 'EXTERNAL' ? primaryTrip.externalEntityId ?? undefined : undefined,
        externalCarrierVehicleId: undefined,
        externalPlateNumber: input.carrierType === 'EXTERNAL' ? primaryTrip.externalPlateNumber ?? undefined : undefined,
        externalDriverName: input.carrierType === 'EXTERNAL' ? primaryTrip.externalDriverName ?? undefined : undefined,
        externalDriverPhone: input.carrierType === 'EXTERNAL' ? primaryTrip.externalDriverPhone ?? undefined : undefined,
        containerTypeId: undefined,
        pricingRateKey: undefined,
      }, { cascadeSiblings: false });
      autoIssuedSiblings.push({
        shipmentId: sibling.shipmentId,
        fulfillmentId: sibling.fulfillmentId,
        tripId: result.trip.id,
        billNumber: sibling.billNumber,
        bookingRef: sibling.bookingRef,
      });
    } catch (error) {
      failedSiblings.push({
        shipmentId: sibling.shipmentId,
        message: error instanceof ApiError ? error.message : 'Phát lệnh lô ghép cùng xe thất bại.',
      });
    }
  }
  return { autoIssuedSiblings, failedSiblings };
}

export async function issueFulfillmentDispatchOrder(input: IssueFulfillmentDispatchOrderInput) {
  assertDispatchActor(input.actor);
  const outcome = await runIdempotent<IssueOrderMutationResult>({
    endpoint: IDEMPOTENCY_ENDPOINTS.SHIPMENT_DISPATCH,
    idempotencyKey: input.idempotencyKey,
    payload: {
      shipmentId: input.shipmentId,
      fulfillmentId: input.fulfillmentId,
      expectedVersion: input.expectedVersion,
      expectedTripVersion: input.expectedTripVersion ?? null,
      plannedStartAt: input.plannedStartAt,
      plannedEndAt: input.plannedEndAt,
      endTimeConfirmed: input.endTimeConfirmed,
      carrierType: input.carrierType,
      cargoTypeId: input.cargoTypeId ?? null,
      truckId: input.truckId ?? null,
      driverId: input.driverId ?? null,
      trailerId: input.trailerId ?? null,
      containerTypeId: input.containerTypeId ?? null,
      pricingRateKey: input.pricingRateKey ?? null,
      externalCarrierId: input.externalCarrierId ?? null,
      externalCarrierVehicleId: input.externalCarrierVehicleId ?? null,
      externalPlateNumber: input.externalPlateNumber ?? null,
      externalDriverName: input.externalDriverName ?? null,
      externalDriverPhone: input.externalDriverPhone ?? null,
    },
    createdBy: input.actor.userId,
    entityType: 'trip',
    getEntityId: (result) => result.trip.id,
    create: (tx) => issueOrderCreateOrUpdate(tx, input),
  });

  const notificationPayload = buildNotificationPayload(outcome.result.trip);
  const hasExplicitInAppTarget = hasExplicitNotificationTarget(notificationPayload);

  // Reassignment of a departed-but-unacknowledged trip: the ops "Phát lệnh"
  // stamped the OLD driver's attendance work-days, so re-key them to the new
  // driver. Best-effort and outside the write transaction — an attendance
  // failure must never block the reassignment (same contract as
  // syncAttendanceAfterStatusChange).
  if (!outcome.replayed && outcome.result.attendanceResync) {
    const resync = outcome.result.attendanceResync;
    try {
      if (resync.previousDriverId != null) {
        await removeTripWorkDays(resync.previousDriverId, resync.tripId);
      }
      if (resync.driverId != null && resync.departureDate != null) {
        await syncTripWorkDays(resync.driverId, resync.tripId, resync.departureDate, null, input.actor.userId);
      }
    } catch (error) {
      console.warn('[attendance] reassignment resync failed for trip', resync.tripId, error);
    }
  }

  // FB-081 v2: the Kẹp partner leg the propagate step moved — same
  // best-effort attendance contract as the issuing leg above.
  if (!outcome.replayed && outcome.result.pairAttendanceResync) {
    const resync = outcome.result.pairAttendanceResync;
    try {
      if (resync.previousDriverId != null) {
        await removeTripWorkDays(resync.previousDriverId, resync.tripId);
      }
      if (resync.driverId != null && resync.departureDate != null) {
        await syncTripWorkDays(resync.driverId, resync.tripId, resync.departureDate, null, input.actor.userId);
      }
    } catch (error) {
      console.warn('[attendance] pair reassignment resync failed for trip', resync.tripId, error);
    }
  }

  if (!outcome.replayed && outcome.result.notificationPersisted && hasExplicitInAppTarget) {
    await sendNotificationPush(notificationPayload).catch((error) => {
      console.error('Dispatch push delivery failed after order commit:', error);
    });
  }

  return {
    fulfillmentId: outcome.result.fulfillment.id,
    version: outcome.result.fulfillment.version,
    trip: {
      id: outcome.result.trip.id,
      version: outcome.result.trip.version,
      tripCode: outcome.result.trip.tripCode,
      status: outcome.result.trip.status,
      plannedStartAt: toIsoOrNull(outcome.result.trip.plannedStartAt),
      plannedEndAt: toIsoOrNull(outcome.result.trip.plannedEndAt),
      carrierType: outcome.result.trip.carrierType,
      truckId: outcome.result.trip.truckId,
      trailerId: outcome.result.trip.trailerId,
      driverId: outcome.result.trip.driverId,
      externalCarrierId: outcome.result.trip.externalEntityId,
      externalPlateNumber: outcome.result.trip.externalPlateNumber,
      externalDriverName: outcome.result.trip.externalDriverName,
      externalDriverPhone: outcome.result.trip.externalDriverPhone,
    },
    notification: {
      type: NotificationType.TRIP_DISPATCHED,
      deliveredInApp: hasExplicitInAppTarget,
      pushAttempted: !outcome.replayed && outcome.result.notificationPersisted && hasExplicitInAppTarget,
    },
    // SIL-591 (id 691) — the ghép-trả-ĐV cascade's outcome rides the same
    // response so the grid can flip every issued sibling row and name what
    // (if anything) stayed behind.
    autoIssuedSiblings: outcome.result.autoIssuedSiblings ?? [],
    failedSiblings: outcome.result.failedSiblings ?? [],
    replayed: outcome.replayed,
  };
}

/**
 * Command boundary for correcting a published fulfillment before departure.
 * It deliberately reuses the issuance transaction so reassignment keeps the
 * same validation, optimistic locking, fulfillment projection, and durable
 * notification guarantees as first-time dispatch.
 */

export async function reassignIssuedDispatchWriteCommand(input: IssueFulfillmentDispatchOrderInput) {
  // FB-081 (card 181026003045): the corrected trip is the reassign's route
  // authority — a Kẹp (DOUBLE) lot keeps its tuyến ONLY on trips.route_id
  // while the mutable lot-level shipment/container route_id stay NULL. The
  // command resolves the snapshot itself so every caller gets the fallback
  // (the guard re-validates it against live routes); first-issue never goes
  // through this wrapper, so its contract is untouched.
  const [trip] = await db.select({ routeId: s.trips.routeId })
    .from(s.trips)
    .where(and(
      eq(s.trips.fulfillmentId, input.fulfillmentId),
      eq(s.trips.shipmentId, input.shipmentId),
      ne(s.trips.status, TripStatus.CANCELED),
      isNull(s.trips.deletedAt),
    ))
    .limit(1);
  return issueFulfillmentDispatchOrder({
    ...input,
    allowUnacknowledgedDeparture: true,
    routeIdFallback: trip?.routeId ?? input.routeIdFallback ?? null,
  });
}

// ─── Dispatch detail plan grid ("Kế hoạch Chi tiết Xe") ─────────────────────
// One row per active fulfillment (container or LCL shipment). Rows exist as
// soon as CUS allocates a carrier on the master-plan screen (READY_FOR_DISPATCH
// with plannedCarrierType set), before any handoff resolution or trip — so
// unlike listDispatchQueue there is NO accepted-handoff join here.


// ─── Dispatch detail plan grid ("Kế hoạch Chi tiết Xe") ─────────────────────
// One row per active fulfillment (container or LCL shipment). Rows exist as
// soon as CUS allocates a carrier on the master-plan screen (READY_FOR_DISPATCH
// with plannedCarrierType set), before any handoff resolution or trip — so
// unlike listDispatchQueue there is NO accepted-handoff join here.

export const DISPATCH_DETAIL_PLAN_CARRIER_TYPES = ['OWN', 'EXTERNAL'] as const;

export interface CompleteExternalCarrierDispatchOrderInput {
  fulfillmentId: number;
  expectedTripVersion?: number;
  actor: { userId: number; role: Role };
}

export async function completeExternalCarrierDispatchOrder(
  input: CompleteExternalCarrierDispatchOrderInput,
) {
  const [liveTrip] = await db.select({ id: s.trips.id })
    .from(s.trips)
    .where(and(
      eq(s.trips.fulfillmentId, input.fulfillmentId),
      ne(s.trips.status, TripStatus.CANCELED),
      isNull(s.trips.deletedAt),
    ))
    .limit(1);
  if (!liveTrip) {
    throw new ApiError(404, 'Không tìm thấy chuyến đi cho tác vụ này.');
  }

  const { trip, replayed } = await completeExternalCarrierTrip({
    tripId: liveTrip.id,
    actorUserId: input.actor.userId,
    actorRole: input.actor.role,
    expectedVersion: input.expectedTripVersion,
  });

  return { ok: true, tripId: trip.tripId, fulfillmentId: input.fulfillmentId, replayed };
}
