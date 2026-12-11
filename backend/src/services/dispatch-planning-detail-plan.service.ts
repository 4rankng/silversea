/**
 * dispatch-planning detail — detail-plan grid, facets, plate/carrier/estimate mutations, zone panels.
 * Extracted from dispatch-planning.service.ts (structure-only split, no behavior change).
 * Layering: utils <- queries <- detail; utils <- commands <- detail (keep acyclic).
 */
import { CUSTOMER_OPERATIONAL_NAME, DispatchActor, INTERNAL_FLEET_CARRIER_NAME, Tx, assertDispatchActor, assertExpectedVersion, assertUpdatedRow, parseIsoWithZone, toIsoOrNull, trimBounded } from './dispatch-planning-utils.service';
import {
  describeRigHolders,
  resolvePlanRowWindow,
  scanLclPlanRowHolders,
  scanPlanRowHolders,
  shipmentCostGroupId,
  type PlanRowWindow,
  type RigHolderFacts,
} from './dispatch-plan-conflict-scan.service';
import { loadLiveTripForFulfillment } from './dispatch-planning-commands.service';
// SIL-1236 — the acceptance probe + the after-acknowledgement vehicle-only
// law (the trip-side owners, reused verbatim so one law cannot drift).
// SIL-1244 round 2 — the fulfillment-wide acceptance probe + the race
// message the editor's conflict path names.
import { driverChangesAfterAcknowledgement, tripHasDriverAcknowledgement, loadFulfillmentAcceptance, driverAcceptedRaceMessage, DRIVER_ACCEPTED_RACE_CODE } from './trip-lifecycle-ops.service';
import { upsertTripCarrierInfo } from './trip-composite.service';
// SIL-666 round-2 — the trip-conflict scan obeys the trip-visibility law
// owned beside the trip-claim SQL (dispatch-resource-availability.service).
import { tripHolderVisibilitySql } from './dispatch-resource-availability.service';
import { ApiError } from '../errors';

import { runIdempotent, IDEMPOTENCY_ENDPOINTS } from './idempotency.service';
import { getActiveAssignment } from './truck-driver-assignment.service';
import { assertActorCanAccessShipment } from './shipment-coordination.service';



import { assertShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { and, eq, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { canonicalShipmentStatus, localDateInBusinessZone, TripStatus, type DispatchClassification } from '@tingting/shared';
import { lclTruckInternalFleetRefusal } from './dispatch-lcl-sourcing';
import * as s from '../db/schema';
import { loadPlannedDrivers } from './dispatch-planning-detail-plan-read.service';
import { assertKepClassificationContainerClass, assertKepIssuingContainerClass, countDateOnlyTripClaims } from './dispatch-resource-availability.service';
import { busyDayClaimOverlaps, busyRigWarnMessage, CLASSIFICATION_MISMATCH_SHARE_BLOCK_MESSAGE, classificationMismatchShareBlockMessage, finishedTripSlotWarnMessage, KEP_PAIR_SPLIT_WARNING_CODE, KEP_PAIR_SPLIT_WARNING_MESSAGE, MIXED_DECLARATION_KEP_WARN_MESSAGE, RIG_OVERLAP_FINISHED_TRIP_CODE, rigConflictBusyMessage, rigConflictRefsClause, sameDayRigOverlapWarnMessage, sameLotRigConflictWarnMessage, tripConflictRefs } from './trip-pair-rules.service';
import { findActiveKepPairPartnerByFulfillment, propagateKepPairRigToPartner } from './trip-pair-rig-sync.service';
import { isStorablePlanClassification, LCL_ROW_CLASSIFICATION_REFUSAL_MESSAGE } from './dispatch-plan-classification';
export {
  normalizeIdList, normalizeTimeMinutes, dispatchDetailRunMinutesSql, dispatchDetailDisplayHour,
  dispatchDetailPriorityOrderSql, listDispatchDetailPlanRows, listDispatchDeliveryPointFacets, listDispatchPortFacets,
} from './dispatch-planning-detail-plan-read.service';
export type { ListDispatchDetailPlanRowsInput } from './dispatch-planning-detail-plan-read.service';
/**
 * One atomic editor save: carrier + vehicle + estimates + classification in a
 * single fulfillment-plus-shipment transaction. The editor always sends every
 * plan field and both row versions, so a partially-stale tab cannot silently
 * erase concurrent work. The lot-level `isCombined` flag is CUS-owned and
 * omitted by the editor; it stays writable here only for existing callers.
 */

export interface UpdateDispatchDetailPlanInput {
  fulfillmentId: number;
  expectedFulfillmentVersion: number;
  expectedShipmentVersion: number;
  /** SIL-1244 (KB §2.3.5) — the editor's driverAccepted snapshot at dialog
   *  open; `false` arms the mid-edit reception race check. */
  expectedDriverAccepted?: boolean;
  carrierType: 'OWN' | 'EXTERNAL' | null;
  externalCarrierId?: number | null;
  truckId?: number | null;
  externalCarrierVehicleId?: number | null;
  plateNumber?: string | null;
  clearVehicle?: boolean;
  plannedRevenue: number | null;
  plannedCarrierCost: number | null;
  /** SIL-1138 — 'Tên/SĐT tài xế (nhà xe ngoài)' of the editor's 'Phát lệnh
   *  cho tài xế' section. Undefined = unchanged; null/'' = clear. */
  externalDriverName?: string | null;
  externalDriverPhone?: string | null;
  /** SIL-1241 — 'Moóc cho chuyến (ghi đè)': per-trip trailer override staged
   *  pre-issuance (same law as Giờ trả hàng). Undefined = unchanged;
   *  null = clear (back to the tractor's coupling). */
  plannedTrailerId?: number | null;
  /** Per-row Phân loại (Đơn/Kẹp/Kết hợp/Lẻ). The dispatcher's call for cont
   *  rows (Đơn/Kẹp/Kết hợp) since 2026-09-08; CUS sets it at intake and LCL
   *  rows keep Lẻ. Undefined = unchanged. */
  classification?: DispatchClassification;
  /** Lot-level `shipments.is_combined` — CUS owns it (create + quick edit).
   *  Undefined = untouched by this save, which is what the dispatch editor
   *  now always sends: a per-container dispatcher must not rewrite a flag
   *  that spans every container in the lot. */
  isCombined?: boolean;
  /** Card 061026172804 (FB-038 / REQ-04), generalized by card 101026043000:
   *  the dispatcher confirmed the overlap warning — the 409
   *  RIG_OVERLAP_COMPLETED warn-once refusal was acknowledged in the dialog
   *  before this retry. Covers both warn tiers (a COMPLETED trip's window and
   *  a display-slot overlap) and lets the confirmed save proceed. */
  rigOverlapCompletedConfirmed?: boolean;
  /** SIL-718 — the dispatcher confirmed saving a Kẹp pair leg on a plate different from partner leg. */
  kepPairSplitConfirmed?: boolean;
  /** Driver-facing note (shipments.operational_notes). Undefined = note
   *  untouched by this save. '' clears; null ≡ '' for change detection. */
  operationalNotes?: string | null;
  /** Giờ trả hàng staged on the row (shipment_fulfillments.planned_end_at).
   *  Undefined = untouched by this save; null/'' clears it. Zone-qualified
   *  instant only — parseIsoWithZone 400s on a naive local string. The FE
   *  owns the 'Giờ trả hàng phải sau giờ chạy' cross-field rule. */
  plannedEndAt?: string | null;
  /** SIL-1539 — 'Giờ điều vận' as edited in the plan dialog (the container's
   *  customer appointment). The rig-overlap gates consume the declared hour
   *  for the save's claimed window BEFORE the sequenced cus-workspace line
   *  write persists it: the appointment write runs after the plan save on
   *  the returned shipmentVersion, so the old gate judged the DB's stale
   *  hour and a corrected hour still answered 409. Undefined = untouched
   *  (the stored appointment stays the claim); null/'' = the dialog cleared
   *  the field. Zone-qualified instant only — parseIsoWithZone 400s on a
   *  naive local string. Persistence and its own guards (issued trip,
   *  terminal lot, accounting lock) stay with the line write. */
  customerAppointmentAt?: string | null;
  idempotencyKey: string;
  actor: DispatchActor;
}


export interface DispatchDetailPlanMutationResult {
  fulfillmentId: number;
  fulfillmentVersion: number;
  shipmentId: number;
  shipmentVersion: number;
  classification: DispatchClassification;
  isCombined: boolean;
  /** Stored Giờ trả hàng after the save (ISO instant; null when unstaged). */
  plannedEndAt: string | null;
  /** Stored driver-facing note after the save (accountants never reach this
   *  path — the route gate excludes them, matching the read-side mask). */
  operationalNotes: string | null;
  dispatch: {
    carrierType: 'OWN' | 'EXTERNAL' | null;
    carrierName: string | null;
    externalCarrierId: number | null;
    externalCarrierVehicleId: number | null;
    assignedPlate: string | null;
    assignedDriverName: string | null;
    /** FB-036 (card 201026135900): the driver's SĐT rides the same block so
     *  the grid cell keeps rendering it after an atomic save. */
    assignedDriverPhone: string | null;
    /** True once the trip's driver acknowledged (ORDER_RECEIVED) — locks
     *  reassignment; always false for fulfillment-less rows. */
    driverAccepted: boolean;
    /** SIL-1241 — 'Moóc cho chuyến (ghi đè)' stored-value echo; the grid
     *  merges it over the row so the dialog reseeds without a refetch. */
    plannedTrailerId: number | null;
  };
  estimates: {
    plannedRevenue: string | null;
    plannedCarrierCost: string | null;
  };
  lotFullyPlated: boolean;
  driverNotified: boolean;
  driverHint: string | null;
}


export interface AssignFulfillmentPlateInput {
  fulfillmentId: number;
  expectedVersion: number;
  truckId?: number | null;
  externalCarrierVehicleId?: number | null;
  plateNumber?: string | null;
  clear?: boolean;
  /** Card 101026043000 — sibling sweep: the same warn-once overlap contract
   *  as the atomic plan save (RIG_OVERLAP_COMPLETED confirm). */
  rigOverlapCompletedConfirmed?: boolean;
  idempotencyKey: string;
  actor: DispatchActor;
}


export interface AssignFulfillmentCarrierInput {
  fulfillmentId: number;
  expectedVersion: number;
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId: number | null;
  /** SIL-1508 (DIS-09) — post-issue driver contact; undefined = unchanged,
   *  null/'' = clear (SIL-1138 touch-gating). */
  externalDriverName?: string | null;
  externalDriverPhone?: string | null;
  idempotencyKey: string;
  actor: DispatchActor;
}

/** Operational revenue/cost estimates; never a ledger or accounting entry. */

export interface UpdateFulfillmentEstimatesInput {
  fulfillmentId: number;
  expectedVersion: number;
  plannedRevenue: number | null;
  plannedCarrierCost: number | null;
  idempotencyKey: string;
  actor: DispatchActor;
}


export interface PlateMutationResult {
  fulfillmentId: number;
  version: number;
  lotFullyPlated: boolean;
  driverNotified: boolean;
  assignedPlate: string | null;
  assignedDriverId: number | null;
  assignedDriverName: string | null;
  /** FB-036 (card 201026135900): rides with the name on the dispatch block. */
  assignedDriverPhone: string | null;
  driverHint: string | null;
}


export interface CarrierMutationResult {
  fulfillmentId: number;
  version: number;
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId: number | null;
  carrierName: string;
  externalCarrierVehicleId: null;
  assignedPlate: null;
  lotFullyPlated: boolean;
}

// Same display normalization the carrier vehicle catalog uses
// (carrier-fleet-vehicle.service.ts formatPlate): trim, uppercase, collapse
// internal whitespace.


// Same display normalization the carrier vehicle catalog uses
// (carrier-fleet-vehicle.service.ts formatPlate): trim, uppercase, collapse
// internal whitespace.
export function normalizeFreeTextPlate(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, ' ');
}

/**
 * Reassign exactly one ready fulfillment from the detailed vehicle workspace.
 * The master-plan allocation remains the aggregate planning surface; this
 * command only changes the selected operational task and atomically removes
 * its now-incompatible vehicle/plate assignment.
 */

/**
 * SIL-939 (KB §9.2 K9.9, FB-090 sourcing law) — transactional half of the
 * LCL truck sourcing gate: resolve the lot's class (COST first, else the
 * lot's own rev class — the only signal an ungrouped LCL lot like staging
 * R4B-A14-EMPTY2 carries), then refuse the internal fleet on truck classes.
 * Runs before any write in every dispatch plan mutation (atomic plan save,
 * legacy carrier endpoint, legacy plate endpoint) so the refusal stays
 * all-or-nothing and no API shape bypasses the law.
 */
async function assertLclTruckExternalOnly(
  tx: Tx,
  shipment: { cargoMode: string | null; costVehicleClassId: number | null; revVehicleClassId: number | null },
  carrierType: 'OWN' | 'EXTERNAL',
): Promise<void> {
  if (carrierType !== 'OWN' || shipment.cargoMode !== 'LCL') return;
  const classId = shipment.costVehicleClassId ?? shipment.revVehicleClassId;
  if (classId == null) return;
  const [vehicleClass] = await tx.select({ isContainer: s.vehicleSizeClasses.isContainer, code: s.vehicleSizeClasses.code })
    .from(s.vehicleSizeClasses)
    .where(eq(s.vehicleSizeClasses.id, classId))
    .limit(1);
  const refusal = lclTruckInternalFleetRefusal(carrierType, shipment, vehicleClass ?? null);
  if (refusal != null) throw new ApiError(400, refusal);
}

export async function assignFulfillmentCarrierWriteCommand(input: AssignFulfillmentCarrierInput): Promise<CarrierMutationResult & { replayed: boolean }> {
  assertDispatchActor(input.actor);
  const outcome = await runIdempotent<CarrierMutationResult>({
    endpoint: IDEMPOTENCY_ENDPOINTS.SHIPMENT_FULFILLMENT_CARRIER_ASSIGN,
    idempotencyKey: input.idempotencyKey,
    payload: {
      fulfillmentId: input.fulfillmentId,
      expectedVersion: input.expectedVersion,
      carrierType: input.carrierType,
      externalCarrierId: input.externalCarrierId,
      externalDriverName: input.externalDriverName ?? undefined,
      externalDriverPhone: input.externalDriverPhone ?? undefined,
    },
    createdBy: input.actor.userId,
    entityType: 'shipment_fulfillments',
    getEntityId: (result) => result.fulfillmentId,
    create: (tx) => assignFulfillmentCarrierInTx(tx, input),
  });
  return { ...outcome.result, replayed: outcome.replayed };
}


export async function assignFulfillmentCarrierInTx(tx: Tx, input: AssignFulfillmentCarrierInput): Promise<CarrierMutationResult> {
  // Read the parent id first, then use the same shipment → fulfillment lock
  // order as dispatch issuance so this mutation cannot deadlock with it.
  const [candidate] = await tx.select({ shipmentId: s.shipmentFulfillments.shipmentId })
    .from(s.shipmentFulfillments)
    .where(and(eq(s.shipmentFulfillments.id, input.fulfillmentId), isNull(s.shipmentFulfillments.canceledAt)))
    .limit(1);
  if (!candidate) throw new ApiError(404, 'Không tìm thấy tác vụ điều xe.');

  const [shipment] = await tx.select().from(s.shipments)
    .where(and(eq(s.shipments.id, candidate.shipmentId), isNull(s.shipments.deletedAt)))
    .for('update')
    .limit(1);
  if (!shipment) throw new ApiError(404, 'Không tìm thấy lô hàng.');
  await assertActorCanAccessShipment(tx, shipment.id, input.actor, { write: true });
  await assertShipmentAccountingUnlocked(tx, shipment.id);
  // Per-container reassignment: only terminal lot statuses block carrier
  // changes. A partially-dispatched lot keeps its remaining READY rows
  // re-assignable — same stranding risk as the plan-save guard below (the lot
  // flips DISPATCHED when the first container's order is issued), mirroring
  // the 2026-09-05 issuance-side fix in dispatch-planning-commands.service.ts.
  const carrierAssignStatus = canonicalShipmentStatus(shipment.status);
  if (carrierAssignStatus === 'COMPLETED' || carrierAssignStatus === 'CANCELED') {
    throw new ApiError(409, 'Lô hàng đã kết thúc, không thể đổi nhà xe.');
  }
  // SIL-939 — same refusal as the atomic plan save: the legacy carrier
  // endpoint must not become the API bypass around the LCL sourcing law.
  if (input.carrierType != null) {
    await assertLclTruckExternalOnly(tx, shipment, input.carrierType);
  }

  const [fulfillment] = await tx.select().from(s.shipmentFulfillments)
    .where(and(eq(s.shipmentFulfillments.id, input.fulfillmentId), isNull(s.shipmentFulfillments.canceledAt)))
    .for('update')
    .limit(1);
  if (!fulfillment) throw new ApiError(404, 'Không tìm thấy tác vụ điều xe.');
  assertExpectedVersion(fulfillment, input.expectedVersion);
  // SIL-1397 (DSP-06, KB §4.1.9 "Ranh giới sửa phân công") — the acceptance
  // law, the same boundary the editor's trip-sync (SIL-1236) enforces: an
  // issued trip whose driver has NOT received the work ("đã phát, lái xe
  // chưa nhận") changes carrier freely — "đổi được nhà vận tải/xe/tài
  // xế/moóc", and the KB forbids locking "chỉ vì nhãn 'đang vận chuyển'";
  // after the driver's "nhận việc" milestone only equipment moves — an
  // OWN↔EXTERNAL switch is refused with reason + recovery. The old blanket
  // block refused EVERY issued row ("Không thể đổi nhà xe sau khi đã phát
  // hành lệnh điều xe.") — QA-R13 retest 29/11 (#12662) died on it at
  // CREATED + driverAccepted=false, the exact stage the KB leaves editable.
  const liveTrip = await loadLiveTripForFulfillment(tx, fulfillment.id);
  if (liveTrip != null) {
    const driverAccepted = await tripHasDriverAcknowledgement(tx, liveTrip.id);
    if (driverAccepted && (liveTrip.carrierType ?? 'OWN') !== input.carrierType) {
      throw new ApiError(409, 'Lái xe đã nhận việc — không thể chuyển nhà vận tải nội bộ/ngoài; chỉ được đổi xe, giữ lái xe.');
    }
  }

  let carrierName = INTERNAL_FLEET_CARRIER_NAME;
  if (input.carrierType === 'OWN') {
    if (input.externalCarrierId != null) throw new ApiError(400, 'Xe nội bộ không dùng mã nhà xe ngoài.');
  } else {
    if (input.externalCarrierId == null) throw new ApiError(400, 'Nhà xe ngoài là bắt buộc.');
    const [carrier] = await tx.select({ id: s.customers.id, name: CUSTOMER_OPERATIONAL_NAME })
      .from(s.customers)
      .where(and(
        eq(s.customers.id, input.externalCarrierId),
        eq(s.customers.isCarrier, true),
        eq(s.customers.status, 'ACTIVE'),
        isNull(s.customers.deletedAt),
      ))
      .limit(1);
    if (!carrier) throw new ApiError(409, 'Nhà xe không còn hiệu lực.');
    carrierName = carrier.name;
  }

  const [updated] = await tx.update(s.shipmentFulfillments).set({
    plannedCarrierType: input.carrierType,
    plannedExternalCarrierId: input.carrierType === 'EXTERNAL' ? input.externalCarrierId : null,
    plannedExternalCarrierVehicleId: null,
    plannedVehiclePlateNumber: null,
    version: fulfillment.version + 1,
    updatedAt: new Date(),
  }).where(and(
    eq(s.shipmentFulfillments.id, fulfillment.id),
    eq(s.shipmentFulfillments.version, fulfillment.version),
  )).returning();
  assertUpdatedRow(updated);
  // SIL-494 — a carrier change nulls the row's plate (re-plated only when a
  // new vehicle is picked): drop the lot's stale COST-group identity too.
  await clearStaleLotActualTruck(tx, shipment.id);

  // KB §4.1.9 — "đổi được nhà vận tải" must APPLY to the issued work, not
  // only the plan row: the same trip-side sync the editor's trip-sync carries
  // (SIL-1236). A Kẹp leg hits its pair law first (a Kẹp pair is own-fleet
  // only — the helper refuses an EXTERNAL switch with "Hãy tách cặp trước").
  if (liveTrip != null) {
    await propagateKepPairRigToPartner(tx, {
      tripId: liveTrip.id,
      carrierType: input.carrierType,
      truckId: input.carrierType === 'EXTERNAL' ? null : liveTrip.truckId,
      trailerId: input.carrierType === 'EXTERNAL' ? null : liveTrip.trailerId,
      driverId: input.carrierType === 'EXTERNAL' ? null : liveTrip.driverId,
      actor: {
        userId: input.actor.userId,
        role: input.actor.role,
        name: input.actor.fullName ?? input.actor.username,
      },
    });
    if (input.carrierType === 'EXTERNAL' && (liveTrip.carrierType ?? 'OWN') === 'OWN') {
      // EXTERNAL drops the internal rig exactly as issuance does.
      const [syncedOpsRow] = await tx.update(s.trips)
        .set({ truckId: null, driverId: null, trailerId: null, version: sql`${s.trips.version} + 1`, updatedAt: new Date() })
        .where(eq(s.trips.id, liveTrip.id)).returning({ id: s.trips.id });
      if (!syncedOpsRow) throw new ApiError(409, 'Không thể đồng bộ phân công lên chuyến đã phát lệnh.');
    }
    await upsertTripCarrierInfo(tx, liveTrip.id, {
      carrierType: input.carrierType,
      externalEntityId: input.carrierType === 'EXTERNAL' ? input.externalCarrierId ?? null : null,
      externalEntityType: input.carrierType === 'EXTERNAL' && input.externalCarrierId != null ? 'CUSTOMER' : null,
      // The carrier-only write nulls the row's plate above — mirror the
      // cleared plate onto the trip so the two never drift (re-plated by the
      // form's BKS write).
      externalPlateNumber: null,
      externalCarrierVehicleId: null,
      // SIL-1508 (DIS-09) — the post-issue form records the external driver
      // contact here: SIL-1138 touch-gating (undefined = unchanged,
      // ''/null = clear), same law as the full-plan editor sync.
      ...(input.externalDriverName !== undefined
        ? { externalDriverName: trimBounded(input.externalDriverName, 'Tên tài xế ngoài', 100) }
        : {}),
      ...(input.externalDriverPhone !== undefined
        ? { externalDriverPhone: trimBounded(input.externalDriverPhone, 'SĐT tài xế ngoài', 20) }
        : {}),
    });
  }

  return {
    fulfillmentId: updated.id,
    version: updated.version,
    carrierType: input.carrierType,
    externalCarrierId: input.carrierType === 'EXTERNAL' ? input.externalCarrierId : null,
    carrierName,
    externalCarrierVehicleId: null,
    assignedPlate: null,
    lotFullyPlated: await recomputeLotFullyPlated(tx, shipment.id),
  };
}


export async function assignFulfillmentPlate(input: AssignFulfillmentPlateInput): Promise<PlateMutationResult & { replayed: boolean }> {
  assertDispatchActor(input.actor);
  const outcome = await runIdempotent<PlateMutationResult>({
    endpoint: IDEMPOTENCY_ENDPOINTS.SHIPMENT_FULFILLMENT_PLATE_ASSIGN,
    idempotencyKey: input.idempotencyKey,
    payload: {
      fulfillmentId: input.fulfillmentId,
      expectedVersion: input.expectedVersion,
      truckId: input.truckId ?? null,
      externalCarrierVehicleId: input.externalCarrierVehicleId ?? null,
      plateNumber: input.plateNumber ?? null,
      clear: input.clear === true,
      rigOverlapCompletedConfirmed: input.rigOverlapCompletedConfirmed === true,
    },
    createdBy: input.actor.userId,
    entityType: 'shipment_fulfillments',
    getEntityId: (result) => result.fulfillmentId,
    create: (tx) => assignFulfillmentPlateInTx(tx, input),
  });

  return { ...outcome.result, replayed: outcome.replayed };
}


export interface DispatchVehicleResolution {
  plannedVehiclePlateNumber: string | null;
  plannedExternalCarrierVehicleId: number | null;
  assignedTruckId: number | null;
  assignedDriverId: number | null;
  assignedDriverName: string | null;
  /** FB-036 (card 201026135900): the roster driver's SĐT, resolved with the
   *  name so the dispatch block can render both. */
  assignedDriverPhone: string | null;
  driverHint: string | null;
}

/**
 * Resolve the editor's vehicle selection into fulfillment columns. Shared by
 * the legacy plate endpoint and the atomic plan save. Vehicle ownership is
 * validated against the passed carrier — for the atomic save that is the
 * incoming carrier, so carrier and vehicle can switch together without
 * stranding a stale carrier-vehicle link.
 */

export async function resolveDispatchVehicleAssignment(tx: Tx, args: {
  carrierType: 'OWN' | 'EXTERNAL';
  plannedExternalCarrierId: number | null;
  truckId: number | null;
  externalCarrierVehicleId: number | null;
  plateNumber: string | null;
  clear: boolean;
}): Promise<DispatchVehicleResolution> {
  let plannedVehiclePlateNumber: string | null = null;
  let plannedExternalCarrierVehicleId: number | null = null;
  let assignedTruckId: number | null = null;
  let assignedDriverId: number | null = null;
  let assignedDriverName: string | null = null;
  let assignedDriverPhone: string | null = null;
  let driverHint: string | null = null;

  if (args.clear) {
    // Clear path: both carrier types allowed; un-assign everything.
  } else if (args.carrierType === 'OWN') {
    if (args.truckId == null) {
      throw new ApiError(400, 'Xe nội bộ phải chọn biển số từ đội xe công ty.');
    }
    if (args.plateNumber != null || args.externalCarrierVehicleId != null) {
      throw new ApiError(400, 'Nhà xe nội bộ không dùng biển số tự do hoặc xe nhà thầu.');
    }
    const [truck] = await tx.select({
      id: s.trucks.id,
      licensePlate: s.trucks.licensePlate,
      status: s.trucks.status,
      deletedAt: s.trucks.deletedAt,
    }).from(s.trucks).where(eq(s.trucks.id, args.truckId)).limit(1);
    if (!truck || truck.deletedAt || truck.status !== 'ACTIVE') {
      throw new ApiError(409, 'Xe đầu kéo không còn hiệu lực.');
    }
    const assignment = await getActiveAssignment(tx, truck.id);
    plannedVehiclePlateNumber = truck.licensePlate;
    assignedTruckId = truck.id;
    if (assignment) {
      assignedDriverId = assignment.driverId;
      assignedDriverName = assignment.driverName;
      assignedDriverPhone = assignment.driverPhone;
      if (assignment.driverUserId == null) driverHint = 'Lái xe chưa có tài khoản đăng nhập.';
    } else {
      driverHint = 'Chưa có lái xe gắn với xe.';
    }
  } else {
    // EXTERNAL: catalog pick, free text, or empty (CUS fills later).
    if (args.externalCarrierVehicleId != null) {
      if (args.plateNumber != null) {
        throw new ApiError(400, 'Chỉ chọn một nguồn biển số: xe nhà thầu hoặc nhập tay.');
      }
      const [vehicle] = await tx.select({
        id: s.carrierFleetVehicles.id,
        carrierId: s.carrierFleetVehicles.carrierId,
        licensePlate: s.carrierFleetVehicles.licensePlate,
        isActive: s.carrierFleetVehicles.isActive,
        deletedAt: s.carrierFleetVehicles.deletedAt,
      }).from(s.carrierFleetVehicles)
        .where(eq(s.carrierFleetVehicles.id, args.externalCarrierVehicleId))
        .limit(1);
      if (!vehicle || vehicle.deletedAt || !vehicle.isActive) {
        throw new ApiError(409, 'Xe nhà thầu không còn hiệu lực.');
      }
      if (args.plannedExternalCarrierId != null && vehicle.carrierId !== args.plannedExternalCarrierId) {
        throw new ApiError(409, 'Xe không thuộc nhà xe được phân công.');
      }
      plannedVehiclePlateNumber = vehicle.licensePlate;
      plannedExternalCarrierVehicleId = vehicle.id;
    } else if (args.plateNumber != null) {
      const normalized = normalizeFreeTextPlate(args.plateNumber);
      const trimmed = args.plateNumber.trim();
      if (trimmed.length < 4 || trimmed.length > 20) {
        throw new ApiError(400, 'Biển số xe không hợp lệ.');
      }
      plannedVehiclePlateNumber = normalized;
      // Registry A (trucks) is the source of truth for external plates: a
      // typed plate links to (or auto-registers into) the carrier's catalog —
      // the list dispatchers manage on /suppliers — so attribution
      // (resolve-carrier) self-heals instead of decaying. Tombstoned plates
      // stay reserved; the plate's UNIQUE column blocks a duplicate insert.
      if (args.plannedExternalCarrierId != null) {
        const plateKey = normalized.replace(/[^A-Z0-9]/g, '');
        const [truckMatch] = await tx.select({ id: s.trucks.id }).from(s.trucks)
          .where(and(
            eq(s.trucks.carrierId, args.plannedExternalCarrierId),
            sql`regexp_replace(upper(${s.trucks.licensePlate}), '[^A-Z0-9]', '', 'g') = ${plateKey}`,
            isNull(s.trucks.deletedAt),
          ))
          .limit(1);
        if (!truckMatch) {
          const [plateOwner] = await tx.select({ id: s.trucks.id }).from(s.trucks)
            .where(sql`regexp_replace(upper(${s.trucks.licensePlate}), '[^A-Z0-9]', '', 'g') = ${plateKey}`)
            .limit(1);
          if (!plateOwner) {
            await tx.insert(s.trucks).values({
              licensePlate: normalized,
              carrierId: args.plannedExternalCarrierId,
              status: 'ACTIVE',
            }).onConflictDoNothing();
          }
        }
        // Legacy B match retained so pre-unification assignments keep
        // resolving their vehicle link.
        const [match] = await tx.select({
          id: s.carrierFleetVehicles.id,
        }).from(s.carrierFleetVehicles)
          .where(and(
            eq(s.carrierFleetVehicles.carrierId, args.plannedExternalCarrierId),
            eq(s.carrierFleetVehicles.normalizedPlate, plateKey),
            isNull(s.carrierFleetVehicles.deletedAt),
          ))
          .limit(1);
        plannedExternalCarrierVehicleId = match?.id ?? null;
      }
    }
    // else: empty assignment (bypass) — plate stays null, allowed for EXTERNAL.
  }

  return {
    plannedVehiclePlateNumber,
    plannedExternalCarrierVehicleId,
    assignedTruckId,
    assignedDriverId,
    assignedDriverName,
    assignedDriverPhone,
    driverHint,
  };
}

/**
 * SIL-494 (QA note 4, 26/10) — khi một dòng kế hoạch vừa RỚT biển (defer
 * "Bổ sung sau", "Bỏ gán biển số", đổi nhà xe chưa gán xe mới), lô không còn
 * xe chạy — nhưng cột `shipments.actualTruckNo` (bản sắc nhóm COST kế thừa
 * trên survivor sau tách nhóm, FB-095) vẫn giữ BKS cũ và Debit Note tiếp tục
 * in nó qua fallback `effectiveBillingPlate` (SIL-1093 — mọi cargoMode). Xóa cột đó cho lô ĐỨNG
 * NGOÀI nhóm COST — đúng luật FB-094 "cleared plate ⇒ blank/fallback". Nhóm
 * còn ghép giữ nguyên bản sắc chung: defer ở tầng fulfillment không bao giờ
 * chạm BKS nhóm (editor chặn sẵn, đây là lớp bảo vệ BE). Best-effort theo
 * optimistic version — 0 dòng (lô vừa bị ghi bởi tiến trình khác) là bỏ qua,
 * lần lưu kế hoạch kế tiếp dọn tiếp.
 */
export async function clearStaleLotActualTruck(tx: Tx, shipmentId: number): Promise<void> {
  const [lot] = await tx.select({
    id: s.shipments.id,
    version: s.shipments.version,
    costGroupId: s.shipments.costGroupId,
    actualTruckNo: s.shipments.actualTruckNo,
  }).from(s.shipments).where(eq(s.shipments.id, shipmentId)).limit(1);
  if (!lot || lot.costGroupId != null || lot.actualTruckNo == null) return;
  await tx.update(s.shipments).set({
    actualTruckNo: null,
    version: lot.version + 1,
    updatedAt: new Date(),
  }).where(and(eq(s.shipments.id, lot.id), eq(s.shipments.version, lot.version)));
}

export async function assignFulfillmentPlateInTx(tx: Tx, input: AssignFulfillmentPlateInput): Promise<PlateMutationResult> {
  const [fulfillment] = await tx.select().from(s.shipmentFulfillments)
    .where(and(
      eq(s.shipmentFulfillments.id, input.fulfillmentId),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .limit(1)
    .for('update');
  if (!fulfillment) throw new ApiError(404, 'Không tìm thấy tác vụ điều xe.');
  assertExpectedVersion(fulfillment, input.expectedVersion);
  const carrierType = fulfillment.plannedCarrierType;
  if (carrierType !== 'OWN' && carrierType !== 'EXTERNAL') {
    throw new ApiError(409, 'CUS chưa gán nhà xe cho tác vụ này.');
  }

  // Terminal lot statuses block plate writes on this single-field endpoint
  // too — the atomic plan save and the carrier change already reject with
  // 409 "Lô hàng đã kết thúc", and this legacy path accepting the same write
  // on a COMPLETED lot was a guard inconsistency. Deliberately a plain read
  // (no FOR UPDATE): the fulfillment row lock above already serializes this
  // endpoint, and locking the shipment here would invert the carrier path's
  // lock order (shipment → fulfillment) and deadlock the two endpoints.
  const [plateLot] = await tx.select({
    status: s.shipments.status,
    cargoMode: s.shipments.cargoMode,
    costVehicleClassId: s.shipments.costVehicleClassId,
    revVehicleClassId: s.shipments.revVehicleClassId,
  })
    .from(s.shipments)
    .where(and(eq(s.shipments.id, fulfillment.shipmentId), isNull(s.shipments.deletedAt)))
    .limit(1);
  if (!plateLot) throw new ApiError(404, 'Không tìm thấy lô hàng.');
  if (canonicalShipmentStatus(plateLot.status) === 'COMPLETED' || canonicalShipmentStatus(plateLot.status) === 'CANCELED') {
    throw new ApiError(409, 'Lô hàng đã kết thúc, không thể gán biển số.');
  }
  // SIL-939 — an actual plate/truck pick must not attach the internal fleet
  // to an LCL truck lot either. A `clear` write is exempt: it only resets the
  // row to the plate-less "chưa phân xe" shape (SIL-753) and must stay
  // reachable for legacy OWN rows to unwind through.
  if (input.clear !== true) {
    await assertLclTruckExternalOnly(tx, plateLot, carrierType);
  }

  await assertShipmentAccountingUnlocked(tx, fulfillment.shipmentId);

  const vehicle = await resolveDispatchVehicleAssignment(tx, {
    carrierType,
    plannedExternalCarrierId: fulfillment.plannedExternalCarrierId,
    truckId: input.truckId ?? null,
    externalCarrierVehicleId: input.externalCarrierVehicleId ?? null,
    plateNumber: input.plateNumber ?? null,
    clear: input.clear === true,
  });

  // Card 101026043000 — sibling sweep: this legacy endpoint assigns a truck
  // to the row's slot too and had NO overlap detection at all (the atomic
  // plan save's guard is the shared owner). Same warn-once contract.
  if (vehicle.plannedVehiclePlateNumber != null && vehicle.plannedVehiclePlateNumber.trim() !== '') {
    const window = await resolvePlanRowWindow(tx, fulfillment);
    if (window != null) {
      // SIL-638 (id 742) TC6(1) — the 40ft-Kẹp hard block at assign time.
      await assertKepIssuingContainerClass(tx, {
        shipmentContainerId: fulfillment.shipmentContainerId,
        classification: fulfillment.dispatchClassification,
      });
      await assertPlanRowRigAvailable(tx, {
        fulfillmentId: input.fulfillmentId,
        shipmentId: fulfillment.shipmentId,
        plate: vehicle.plannedVehiclePlateNumber,
        window,
        windowEnd: null,
        confirmOverlap: input.rigOverlapCompletedConfirmed === true,
        classification: fulfillment.dispatchClassification,
      });
    }
  }

  const [updated] = await tx.update(s.shipmentFulfillments).set({
    plannedVehiclePlateNumber: vehicle.plannedVehiclePlateNumber,
    plannedExternalCarrierVehicleId: vehicle.plannedExternalCarrierVehicleId,
    version: fulfillment.version + 1,
    updatedAt: new Date(),
  }).where(and(
    eq(s.shipmentFulfillments.id, fulfillment.id),
    eq(s.shipmentFulfillments.version, fulfillment.version),
  )).returning();
  assertUpdatedRow(updated);
  // SIL-494 — the row lost its plate: drop the lot's stale COST-group
  // identity right here (see clearStaleLotActualTruck).
  if (vehicle.plannedVehiclePlateNumber == null || vehicle.plannedVehiclePlateNumber.trim() === '') {
    await clearStaleLotActualTruck(tx, fulfillment.shipmentId);
  }

  const lotFullyPlated = await recomputeLotFullyPlated(tx, fulfillment.shipmentId);

  // Plate assignment never notifies the driver — dispatch-order issuance
  // (issueOrderCreateOrUpdate) owns the driver notification, so the driver
  // never sees or taps into a job that has no trips row yet.
  return {
    fulfillmentId: fulfillment.id,
    version: updated.version,
    lotFullyPlated,
    driverNotified: false,
    assignedPlate: vehicle.plannedVehiclePlateNumber,
    assignedDriverId: vehicle.assignedDriverId,
    assignedDriverName: vehicle.assignedDriverName,
    assignedDriverPhone: vehicle.assignedDriverPhone,
    driverHint: vehicle.driverHint,
  };
}


export interface FulfillmentEstimatesMutationResult {
  fulfillmentId: number;
  version: number;
  plannedRevenue: string | null;
  plannedCarrierCost: string | null;
}

/**
 * Saves an operational estimate only.  Financial postings stay exclusively in
 * the accounting workflow, and the accounting lock also protects this plan.
 */

export async function updateFulfillmentEstimates(
  input: UpdateFulfillmentEstimatesInput,
): Promise<FulfillmentEstimatesMutationResult & { replayed: boolean }> {
  assertDispatchActor(input.actor);
  const outcome = await runIdempotent<FulfillmentEstimatesMutationResult>({
    endpoint: IDEMPOTENCY_ENDPOINTS.SHIPMENT_FULFILLMENT_ESTIMATES_UPDATE,
    idempotencyKey: input.idempotencyKey,
    payload: {
      fulfillmentId: input.fulfillmentId,
      expectedVersion: input.expectedVersion,
      plannedRevenue: input.plannedRevenue,
      plannedCarrierCost: input.plannedCarrierCost,
    },
    createdBy: input.actor.userId,
    entityType: 'shipment_fulfillments',
    getEntityId: (result) => result.fulfillmentId,
    create: async (tx) => {
      const [fulfillment] = await tx.select().from(s.shipmentFulfillments)
        .where(and(
          eq(s.shipmentFulfillments.id, input.fulfillmentId),
          isNull(s.shipmentFulfillments.canceledAt),
        ))
        .limit(1)
        .for('update');
      if (!fulfillment) throw new ApiError(404, 'Không tìm thấy tác vụ điều xe.');
      assertExpectedVersion(fulfillment, input.expectedVersion);

      await assertShipmentAccountingUnlocked(tx, fulfillment.shipmentId);
      const [updated] = await tx.update(s.shipmentFulfillments).set({
        plannedRevenue: input.plannedRevenue == null ? null : String(input.plannedRevenue),
        plannedCarrierCost: input.plannedCarrierCost == null ? null : String(input.plannedCarrierCost),
        version: fulfillment.version + 1,
        updatedAt: new Date(),
      }).where(and(
        eq(s.shipmentFulfillments.id, fulfillment.id),
        eq(s.shipmentFulfillments.version, fulfillment.version),
      )).returning();
      assertUpdatedRow(updated);
      return {
        fulfillmentId: updated.id,
        version: updated.version,
        plannedRevenue: updated.plannedRevenue,
        plannedCarrierCost: updated.plannedCarrierCost,
      };
    },
  });
  return { ...outcome.result, replayed: outcome.replayed };
}

/**
 * Atomic editor save for one detailed-plan row. Locks shipment then
 * fulfillment (the same order as dispatch issuance, so this cannot deadlock
 * with it), applies the union of the strongest legacy guards, updates both
 * versioned rows in one transaction, and returns the complete row state.
 * Planning saves never notify the driver — dispatch-order issuance
 * (issueOrderCreateOrUpdate) owns the driver notification.
 */


async function assertPlanRowRigAvailable(
  tx: Tx,
  args: {
    fulfillmentId: number;
    /** The saving row's lot. Same-lot plan rows are the lot's own deliberate
     *  rotation (one tractor lifting every container — the lotFullyPlated
     *  flow), never the cross-lot claim the guard's copy names: they warn
     *  once and the confirmed save proceeds. Only a cross-lot claim can pin
     *  the hard tier (generalizes the Kẹp carve-out, card 081026091100). */
    shipmentId: number;
    plate: string;
    window: PlanRowWindow;
    windowEnd: Date | null;
    /** Card 061026172804 (FB-038 / REQ-04) + 101026043000: the dispatcher
     *  confirmed the overlap warning — the confirmed retry may ride a
     *  COMPLETED trip's window or a display-slot (weak-evidence) overlap. */
    confirmOverlap?: boolean;
    /** Card 081026091100: the row's Phân loại. "Kẹp" is 'DOUBLE'
     *  (DISPATCH_CLASSIFICATION_LABELS) — two 20' containers ride ONE mooc, so
     *  the pair's two planned windows on that tractor overlap by construction.
     *  trip-pairing.service.ts already documents that the sequential rules do
     *  not apply to KEP; this guard had no way to know. */
    classification?: DispatchClassification | null;
  },
): Promise<void> {
  const plate = args.plate.trim();
  if (!plate) return;
  // The row's own window: start = its slot; end = the saved Giờ trả hàng,
  // defaulting to an 8-hour shift when unsaved. Card 101026043000: a staged
  // end at/before the start is not a SHORTER occupation — it is an unprovable
  // one, so the card-363 8-hour law covers it. The old `windowEnd ?? +8h`
  // let a zero window silently disprove every scan below.
  const windowStart = args.window.start;
  const degenerateEnd = args.windowEnd != null && args.windowEnd.getTime() <= windowStart.getTime();
  const windowEnd = args.windowEnd != null && !degenerateEnd
    ? args.windowEnd
    // Card 363's 8-hour shift for a timestamped slot, the whole displayed day
    // for a date-only "Ngày giao" slot (case 2026-10-11-R14-04) — the window
    // object owns the row's default span.
    : args.window.end;
// Rig-slot law (QA 26/11): a COMPLETED trip still occupies its staged rig
// slot, and stacking another row onto that slot is a real double-booking —
// the first save into it refuses with the RIG_OVERLAP_FINISHED_TRIP warn.
// SIL-1539 (KB Ch.4 §4.1.6, owner 11/12/2026): the tier rejoined the
// family's warn-once contract — the copy explains the collision and ends in
// 'Vẫn lưu?', and the confirmed retry (the same rigOverlapCompletedConfirmed
// flag every other tier speaks) proceeds. The old hard block answered the
// owner's own repro (TRP-202612-0266 finished 14:00–16:00 vs a second lot on
// 15H-119.87) with a dead end and an unactionable advice; the confirmed save
// now lands and survives reload. DSP-03 retest 29/11 — the scan still runs
// BEFORE every 'Vẫn lưu?' invite below: in a mixed conflict set (a
// warn-tier holder AND a staged finished trip on the same window) this
// tier's invite answers first, and the confirmed retry passes it AND the
// other confirmable gates (one flag owns the family) and lands. Same
// overlap rule and 8-hour default as the active-trip scan below. Card
// 171026121100's date-only completed trip (departure day displayed on the
// rig, no staged start) stays weak evidence: it claims its displayed day
// and keeps the confirmable warn-once contract below. The warn names its
// blockers through the family's line law (DSP-03 — no record-less copy).
const holderDaySql = sql`((${s.trips.departureDate})::timestamp at time zone 'Asia/Ho_Chi_Minh')`;
const holderStartSql = sql`coalesce(${s.trips.plannedStartAt}, ${holderDaySql})`;
// Owner ruling 10/12/2026 — actual-run cap (least(plannedEnd, completedAt)):
// early completion frees the remainder of the staged window; late completion
// never extends the claim. Live/legacy holders (completedAt NULL) unchanged.
const holderEndSql = sql`coalesce(least(${s.trips.plannedEndAt}, ${s.trips.completedAt}), ${s.trips.plannedStartAt} + interval '8 hours', ${holderDaySql} + interval '1 day')`;
const completedTripConflicts = await tx.select({
  id: s.trips.id,
  code: s.trips.tripCode,
  plannedStartAt: s.trips.plannedStartAt,
  plannedEndAt: s.trips.plannedEndAt,
  shipmentId: s.shipmentFulfillments.shipmentId,
  shipmentCode: s.shipments.shipmentCode,
  blNumber: s.shipments.blNumber,
  bookingRef: s.shipments.bookingRef,
  customerName: CUSTOMER_OPERATIONAL_NAME,
})
  .from(s.trips)
  .innerJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
  .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
  .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
  .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
  .where(and(
    eq(s.trucks.licensePlate, plate),
    eq(s.trips.status, TripStatus.COMPLETED),
    isNull(s.trips.deletedAt),
    sql`${holderStartSql} is not null`,
    sql`${holderStartSql} < ${windowEnd.toISOString()}::timestamptz`,
    sql`${holderEndSql} > ${windowStart.toISOString()}::timestamptz`,
  ));
const stagedFinishedConflicts = completedTripConflicts.filter((row) => row.plannedStartAt != null);
if (stagedFinishedConflicts.length > 0 && !args.confirmOverlap) {
  throw new ApiError(409,
    finishedTripSlotWarnMessage(
      stagedFinishedConflicts.length,
      plate,
      tripConflictRefs(stagedFinishedConflicts)),
    undefined,
    { code: RIG_OVERLAP_FINISHED_TRIP_CODE });
}
  // Card 081026091100: a Kẹp row shares the rig with its partner leg ON
  // PURPOSE, so the two pre-dispatch plan rows overlapping on that plate is the
  // arrangement the dispatcher asked for, not a conflict. Only the plan-row
  // scans are skipped — the dispatched-trip scan below still runs, so a Kẹp row
  // is still refused when an unrelated LIVE trip holds that tractor (that is
  // not the pair's own overlap).
  // SIL-638 TC7 (QA 31/10): a Kết hợp row is the same declared arrangement —
  // its own partner leg is planned onto the same plate by the dispatcher (the
  // shell-reuse run), so the declared-pair carve widens to both declared
  // kinds: DOUBLE (Kẹp) and COMBINED (Kết hợp). A plain ĐƠN/LCL row keeps
  // every scan.
  const declaredPairClassification = args.classification === 'DOUBLE' || args.classification === 'COMBINED'
    ? args.classification
    : null;
  const isDeclaredPairRow = declaredPairClassification != null;
  // Pre-dispatch plan rows planned onto the same rig with an overlapping
  // window (law + slot coalesce live in scanPlanRowHolders — shared with the
  // trip-side guard, ticket 111026105630).
  // SIL-638 TC2 round 3 (QA 03/11): a declared-pair row still SCANS the
  // plan-row holders. The mismatch half answers the classification refusal in
  // BOTH directions (a KẸP/Kết hợp row used to save SILENTLY over a sitting
  // ĐƠN because the pair carve skipped every plan-row scan); the same-kind
  // half stays the carved pair arrangement (planConflicts=[] below), so the
  // Kẹp/Kết hợp pair overlap and TC3/TC7 keep today's behavior untouched.
  const rawPlanConflicts = await scanPlanRowHolders(tx, plate, windowStart, windowEnd, args.fulfillmentId);
  // Card 061026174603: LCL holders ride the lot window (law + slot coalesce
  // live in scanLclPlanRowHolders — shared with the trip-side guard).
  const rawLclPlanConflicts = await scanLclPlanRowHolders(tx, plate, windowStart, windowEnd, args.fulfillmentId);
  const pairMismatchPlanHolders = isDeclaredPairRow
    ? [...rawPlanConflicts, ...rawLclPlanConflicts].filter((holder) =>
      classificationMismatchShareBlockMessage(args.classification ?? null, holder.classification) != null)
    : [];
  if (pairMismatchPlanHolders.length > 0) {
    // Strong-evidence holder (trip- or appointment-backed slot) → the hard
    // TC2 refusal, same message both directions. Only-weak (day-claim)
    // holders keep the family's warn-once contract — never a silent save
    // (FB-038: the confirmable tier is never bypassed by a newer hard block).
    const strongMismatch = pairMismatchPlanHolders.some((holder) => holder.fallbackSlot !== true);
    if (strongMismatch) {
      throw new ApiError(409, CLASSIFICATION_MISMATCH_SHARE_BLOCK_MESSAGE);
    }
    if (!args.confirmOverlap) {
      throw new ApiError(409, MIXED_DECLARATION_KEP_WARN_MESSAGE, undefined, { code: 'RIG_OVERLAP_COMPLETED' });
    }
  }
  const planConflicts = isDeclaredPairRow ? [] : rawPlanConflicts;
  const lclPlanConflicts = isDeclaredPairRow ? [] : rawLclPlanConflicts;
  // SIL-638 TC2 round 3 (review follow-up) — the strong-holder mismatch
  // hard-refusal must not depend on the `planRowBlocked` gate below: a
  // same-lot KẸP plan holder vs a ĐƠN saving row never reaches that branch
  // (same-lot holders feed the lot-rotation warn tier, not crossLotConflicts),
  // and confirming a rotation cannot fix a classification incompatibility.
  // Strong evidence only (holder trip-/appointment-backed slot) — a weak
  // (day-claim) holder keeps the family's warn-once tiers below (FB-038).
  if (!isDeclaredPairRow) {
    const strongMismatchHolder = [...planConflicts, ...lclPlanConflicts].find((conflict) =>
      conflict.fallbackSlot !== true
      && classificationMismatchShareBlockMessage(args.classification ?? null, conflict.classification) != null);
    if (strongMismatchHolder) {
      throw new ApiError(409, CLASSIFICATION_MISMATCH_SHARE_BLOCK_MESSAGE);
    }
  }
  // Dispatched trips riding the same rig: the plate is the pre-dispatch key,
  // the truck's license plate is the dispatched key — one physical tractor.
  // Card 363: only ACTIVE trips occupy the rig (a COMPLETED trip released it —
  // back-to-back 'chạy gối đầu' assignments were false-blocked), and an
  // open-ended trip is bounded by one 8-hour shift from its start.
  // dis-03 (card 211026131857): the row also carries each trip's fulfillment
  // classification — the unpaired-kẹp candidate carve below needs it.
  // SIL-666: each trip also carries its identity (code + origin lot's
  // references) — the refusal must NAME the conflicting trip/lot, not render
  // an empty reference after the colon.
  const tripConflictsRaw = await tx.select({
    id: s.trips.id,
    code: s.trips.tripCode,
    plannedStartAt: s.trips.plannedStartAt,
    plannedEndAt: s.trips.plannedEndAt,
    partnerClassification: s.shipmentFulfillments.dispatchClassification,
    shipmentId: s.shipmentFulfillments.shipmentId,
    shipmentCode: s.shipments.shipmentCode,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    customerName: CUSTOMER_OPERATIONAL_NAME,
  })
    .from(s.trips)
    .innerJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
    .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .where(and(
      eq(s.trucks.licensePlate, plate),
      notInArray(s.trips.status, [TripStatus.CANCELED, TripStatus.COMPLETED]),
      isNull(s.trips.deletedAt),
      // SIL-666 round-2 — the trip scan obeys the SAME visibility law as the
      // holder scans (SIL-638 TC1): a trip whose fulfillment is canceled or
      // whose lot is deleted/non-operational is invisible in the plan grid
      // and must never block new assignments from the shadows. The QA
      // round-3b 31/12 phantom 409 was exactly such a hidden KẸP trip
      // answering the TC2 mismatch and naming nothing. Fulfillment-LESS
      // tasks (BULK) keep blocking — round-1 pinned their named hard tier.
      ...tripHolderVisibilitySql(),
      isNotNull(s.trips.plannedStartAt),
      lt(s.trips.plannedStartAt, windowEnd),
      sql`coalesce(${s.trips.plannedEndAt}, ${s.trips.plannedStartAt} + interval '8 hours') > ${windowStart.toISOString()}::timestamptz`,
    ));
  // FB-081 v2 (card 181026003045): with both Kẹp legs dispatched, editing one
  // leg's plan row hit the partner's dispatched trip in the scan above and
  // 409'd — the partner's overlap is the pair's arrangement, not a claim on
  // the rig from another job. Carve out exactly the row's own ACTIVE KEP pair
  // partner (same business day; KET_HOP resolves null per owner ruling Q4).
  // An unrelated LIVE trip stays a conflict — that case keeps its pinned test.
  const kepPartner = await findActiveKepPairPartnerByFulfillment(tx, args.fulfillmentId);
  let tripConflicts = kepPartner != null
    && kepPartner.partnerClaimDay === localDateInBusinessZone(windowStart)
    ? tripConflictsRaw.filter((conflict) => conflict.id !== kepPartner.partnerTripId)
    : tripConflictsRaw;
  // dis-03 (card 211026131857) — the UNPAIRED kẹp candidate. Trip pairs are
  // created only after BOTH legs exist, so the second leg's plan save always
  // meets the first leg's ACTIVE trip before any pair row links them; the
  // paired carve above cannot fire and the save died on the hard tier with
  // no confirm path ("kẹp 2 cont 20' báo trùng đầu kéo"). A same-plate
  // overlapping ACTIVE trip whose own fulfillment is also declared Kẹp
  // (DOUBLE) on the same business day IS the pair's arrangement, just not
  // linked yet — carve it exactly like the paired partner. A single
  // overlapping trip that is NOT declared Kẹp downgrades to the family's
  // warn-once contract (the dispatcher confirms the deliberate share and
  // can reclassify/pair afterwards); a third load (2+ remaining conflicts)
  // keeps the hard tier — a Kẹp release may overlap one partner, never two.
  let kepCandidateWarn = false;
  if (isDeclaredPairRow && tripConflicts.length > 0) {
    const savingDay = localDateInBusinessZone(windowStart);
    // The declared partner: the holder trip declares the SAME kind on the
    // same business day — DOUBLE↔DOUBLE (kẹp), COMBINED↔COMBINED (kết hợp).
    const candidates = tripConflicts.filter((conflict) => conflict.partnerClassification === declaredPairClassification
      && conflict.plannedStartAt != null
      && localDateInBusinessZone(conflict.plannedStartAt) === savingDay);
    if (candidates.length > 0) {
      tripConflicts = tripConflicts.filter((conflict) => !candidates.includes(conflict));
    }
    if (tripConflicts.length === 1 && candidates.length === 0) {
      kepCandidateWarn = true;
      tripConflicts = [];
    }
  }
  // Card 081026091100: for a declared pair row (Kẹp / Kết hợp) only the
  // dispatched-trip scan counts — the two plan-row scans describe the pair's
  // own deliberate overlap. Every other classification keeps all three.
  // Same-lot plan rows are the Kẹp carve-out's other half: one tractor lifting
  // every container of ITS OWN lot is the standard lotFullyPlated rotation,
  // not the cross-lot claim the guard's copy names — those rows warn once
  // (confirm proceeds) and can never pin the hard tier. Found as a trunk-red
  // on the dispatch-detail-plan suite after card 101026043000 landed: the OWN
  // happy path (same truck on all three containers) went 409 with no path on.
  // Card B 18/10 (B.4) + card 191026100010 (B.4), merge union: a Ghép-trả-ĐV
  // cost group's siblings are the SAME deliberate arrangement — different
  // lots, one shared truck in one shared window BY DESIGN (the group
  // assignment wrote it). They must never count as cross-lot claims; they
  // ride the warn tier with the lot's-own-rotation case, with a message
  // naming the group. Both carve routes are kept: the lot's own cost group
  // (ownCostGroupId) and the cross-lot holder's group (savingCostGroupId,
  // resolved only when a holder carries a group — the common save pays no
  // extra lookup).
  const ownCostGroupId = await shipmentCostGroupId(tx, args.shipmentId);
  const isSameGroup = (conflict: RigHolderFacts): boolean =>
    ownCostGroupId != null && conflict.costGroupId != null && conflict.costGroupId === ownCostGroupId;
  const groupSiblings = [...planConflicts, ...lclPlanConflicts]
    .filter((conflict) => conflict.shipmentId !== args.shipmentId && isSameGroup(conflict));
  const crossLotHolders = [...planConflicts, ...lclPlanConflicts]
    .filter((conflict) => conflict.shipmentId !== args.shipmentId);
  const savingCostGroupId = crossLotHolders.some((conflict) => conflict.costGroupId != null)
    ? (await tx.select({ costGroupId: s.shipments.costGroupId })
        .from(s.shipments)
        .where(eq(s.shipments.id, args.shipmentId))
        .limit(1))[0]?.costGroupId ?? null
    : null;
  const isCostGroupSibling = (conflict: { shipmentId: number; costGroupId: string | null }) =>
    conflict.shipmentId !== args.shipmentId
    && savingCostGroupId != null
    && conflict.costGroupId != null
    && conflict.costGroupId === savingCostGroupId;
  const costGroupSiblingClaim = planConflicts.some(isCostGroupSibling)
    || lclPlanConflicts.some(isCostGroupSibling);
  // DSP-03 — the sibling rows the warn copy lists (Bill/khách/ngày-giờ per
  // line, gộp trùng) when the group-aware copy below is not the emitter.
  const costGroupSiblings = [...planConflicts, ...lclPlanConflicts]
    .filter(isCostGroupSibling);
  const sameLotHolders = [...planConflicts, ...lclPlanConflicts]
    .filter((conflict) => conflict.shipmentId === args.shipmentId);
  const crossLotConflicts = planConflicts.filter((conflict) =>
    conflict.shipmentId !== args.shipmentId && !isSameGroup(conflict) && !isCostGroupSibling(conflict));
  const crossLotLclConflicts = lclPlanConflicts.filter((conflict) =>
    conflict.shipmentId !== args.shipmentId && !isSameGroup(conflict) && !isCostGroupSibling(conflict));
  const sameLotPlanClaim = planConflicts.length > 0 || lclPlanConflicts.length > 0;
const planRowBlocked = isDeclaredPairRow ? false : (crossLotConflicts.length > 0 || crossLotLclConflicts.length > 0);
// Evidence strength (card 101026043000, FB-038 ruling "WARNING, not a hard
// block"): a PROVABLE overlap keeps its pinned tier — an active trip or plan
// claim refuses outright. An overlap the guard can only see through the
// DISPLAYED slot (either side's window rode the lot fallback) or around a
// degenerate staged end must WARN once and let the confirmed save proceed —
// never a silent save, never a guessed hard block (card 363's own "cannot
// prove overlap" law). The warn rides the family's warn-once contract
// (RIG_OVERLAP_COMPLETED + rigOverlapCompletedConfirmed) verbatim. Group
// siblings are carved out above, so their evidence never degrades a true
// cross-lot tier either.
const weakEvidence = !args.window.strong
  || degenerateEnd
  || crossLotConflicts.some((conflict) => conflict.fallbackSlot)
  // B1 (review 2026-10-11): the LCL branch's date-only holders are display
  // evidence exactly like the FCL fallbacks — the warn tier must see both,
  // or the same row is weak when saving and hard when holding.
  || crossLotLclConflicts.some((conflict) => conflict.fallbackSlot);
if (planRowBlocked || tripConflicts.length > 0) {
    if (!weakEvidence) {
      // SIL-638 (id 742) TC2 đợt 2 (QA 01/11) — the classification-mismatch
      // refusal answers BEFORE the generic "trùng lịch" copy: the issued
      // holder on this tractor is a DECLARED pair leg (Kẹp/Kết hợp) while
      // the row being assigned is a plain ĐƠN ("Cần cả 2 cont cùng khai báo
      // KẸP mới cho đi chung xe"). Strong evidence only — a weak-evidence
      // overlap keeps the family's warn-once contract below (FB-038: the
      // confirmable tier is never bypassed by a newer hard block).
      const mismatchConflict = tripConflicts.find((conflict) =>
        classificationMismatchShareBlockMessage(args.classification ?? null, conflict.partnerClassification) != null)
        // SIL-638 TC2 (QA 01/11) — the Kẹp/Kết hợp holder is ALSO a plan-row
        // holder until its trip completes (the scan keeps issued rows), so the
        // mismatch must answer from the plan-row holder's Phân loại too; before
        // this the ĐƠN assignment got only the generic overlap toast.
        // SIL-638 TC2 round 3 (QA 03/11): the search covers SAME-LOT plan
        // holders as well — Cont A KẸP + Cont B ĐƠN của CÙNG lô trên cùng xe
        // is TC2's own repro shape, and the classification refusal outranks
        // the lot's rotation warn (confirming a rotation cannot fix a
        // classification incompatibility).
        ?? [...planConflicts, ...lclPlanConflicts].find((conflict) =>
          classificationMismatchShareBlockMessage(args.classification ?? null, conflict.classification) != null);
      if (mismatchConflict) {
        throw new ApiError(409, CLASSIFICATION_MISMATCH_SHARE_BLOCK_MESSAGE);
      }
      // SIL-1048 (KB §8.1.2 K8.3) — a plain (Đơn) row's PROVEN cross-lot
      // overlap is a light reminder, never a dead-end block. QA 25/11: the
      // W4C-40FT-02 save onto plate 15E-016.26 (already running SHP-2611-00671
      // in the same 08:00 window) died here with NO path forward — the
      // network saw the 409 but the dialog offered neither a confirm nor a
      // way through, three times on three lots. K8.3: "Chạy đơn theo ca và
      // khung giờ, không chặn một xe một ngày; … chỉ hiện thông báo nhắc
      // nhẹ". The proven overlap now falls through to the family's warn-once
      // 409 below: the editor's existing 'Vẫn lưu?' confirm asks exactly
      // once and the confirmed retry proceeds (the same contract the
      // same-lot rotation and the weak-evidence tiers already ride).
      // Declared pair rows keep this pinned hard tier — a Kẹp/Kết hợp
      // release may overlap its ONE carved partner, never two foreign
      // claims — and the classification-mismatch refusal above stays hard
      // for every row: an incompatibility is not a schedule question.
      if (isDeclaredPairRow) {
        // Card B 18/10 (B.4): name the conflicting lot(s) + window, so the
        // refusal answers the customer's "what is this?" on sight.
        // SIL-666: dispatched-trip conflicts ride the same reference list —
        // never an empty string after the colon.
        throw new ApiError(409, rigConflictBusyMessage(plate,
          [...crossLotConflicts, ...crossLotLclConflicts],
          tripConflictRefs(tripConflicts)));
      }
    }
    if (!args.confirmOverlap) {
      throw new ApiError(409, rigConflictBusyMessage(plate,
        [...crossLotConflicts, ...crossLotLclConflicts],
        tripConflictRefs(tripConflicts),
        '. Vẫn lưu?'),
      undefined,
      { code: 'RIG_OVERLAP_COMPLETED' });
    }
  } else if (!isDeclaredPairRow && costGroupSiblingClaim && !args.confirmOverlap) {
    // Card 191026100010 (B.4) — the deliberate group arrangement: one
    // "Gán xe nhóm" group = one truck, so the sibling LOT holding this plate
    // is the dispatcher's own plan — exactly FB-012's (181026145600) class of
    // claim: warn once with the cross-lot copy + the confirm invitation and
    // proceed on the confirmed retry. Gated like the same-lot branch below so
    // the Kẹp carve-out stays bit-for-bit (a Kẹp row never carries a cost
    // group — grouping is LCL-only — but the gate documents the law anyway).
    // Merge union: the copy must NAME the group when the siblings are the
    // lot's own Ghép-trả-ĐV group (card B 18/10) — same predicate, so the
    // group-aware copy is the one this branch ever emits. DSP-03: the
    // fallback still lists its holder lines (Bill/khách/ngày-giờ, gộp trùng).
    throw new ApiError(409,
      groupSiblings.length > 0
        ? `Đầu xe ${plate} đang chạy cùng nhóm ghép trả ĐV với `
          + describeRigHolders(groupSiblings) + ' trong khung giờ trùng lặp. Vẫn lưu?'
        : rigConflictBusyMessage(plate, costGroupSiblings, [], '. Vẫn lưu?'),
      undefined,
      { code: 'RIG_OVERLAP_COMPLETED' });
  } else if (!isDeclaredPairRow && sameLotPlanClaim && !args.confirmOverlap) {
    // The lot's own rotation: warn once, never silently, never a hard block.
    // A Ghép-trả-ĐV group's siblings share the truck by design — the message
    // says so instead of reading as a foreign claim (card B 18/10, B.4).
    // DSP-03: the same-lot variant names each conflicting line (Bill/khách/
    // ngày-giờ, gộp trùng) — the record-less "container khác" toast is gone.
    throw new ApiError(409,
      groupSiblings.length > 0
        ? `Đầu xe ${plate} đang chạy cùng nhóm ghép trả ĐV với `
          + describeRigHolders(groupSiblings) + ' trong khung giờ trùng lặp. Vẫn lưu?'
        : sameLotRigConflictWarnMessage(`Đầu xe ${plate}`, sameLotHolders),
      undefined,
      { code: 'RIG_OVERLAP_COMPLETED' });
  } else if (kepCandidateWarn && !args.confirmOverlap) {
    // dis-03 (card 211026131857): the saving row is declared Kẹp and exactly
    // one same-plate ACTIVE trip overlaps, but that trip's own fulfillment is
    // not declared Kẹp. The share is the dispatcher's deliberate call, so it
    // rides the family's warn-once contract instead of the dead-end hard
    // tier — confirm proceeds, and the legs can be reclassified/paired after.
    // SIL-638 TC2: the copy carries the DOC's wording, not the generic toast.
    throw new ApiError(409,
      MIXED_DECLARATION_KEP_WARN_MESSAGE,
      undefined,
      { code: 'RIG_OVERLAP_COMPLETED' });
  }
  if (!args.confirmOverlap) {
    if (completedTripConflicts.length > 0) {
      // Date-only finished trips only — the staged slot holders above threw.
      // DSP-03: the warn names them through the line law too (no record-less
      // copy: a date-only holder renders its Bill/khách, its window is the
      // displayed day the copy already states).
      const dateOnlyFinished = completedTripConflicts.filter((row) => row.plannedStartAt == null);
      throw new ApiError(409,
        `Đầu xe ${plate} có ${completedTripConflicts.length} chuyến đã hoàn thành trùng khung giờ phân công này${rigConflictRefsClause([], tripConflictRefs(dateOnlyFinished))}. Vẫn lưu?`,
        undefined,
        { code: 'RIG_OVERLAP_COMPLETED' });
    }
    // Third verify-fail (FB-038/072): both trip scans above need a staged start
    // on the holder; a same-day COMPLETED trip carrying only its departure day
    // (most COMPLETED trips) was invisible. It claims its whole departure day — weak
    // evidence, so the family's warn-once tier (never a hard block).
    const dayClaims = await countDateOnlyTripClaims(tx, {
      predicates: [inArray(
        s.trips.truckId,
        tx.select({ id: s.trucks.id }).from(s.trucks).where(eq(s.trucks.licensePlate, plate)),
      )],
      windowStart,
      windowEnd,
      excludeFulfillmentId: args.fulfillmentId,
    });
    if (dayClaims > 0) {
      throw new ApiError(409,
        `Đầu xe ${plate} đã có ${dayClaims} chuyến khác (chưa có giờ cụ thể) trong ngày phân công này. Vẫn lưu?`,
        undefined,
        { code: 'RIG_OVERLAP_COMPLETED' });
    }
    // SIL-638 TC1 (QA 02/11, build ed0056e1) — the "xe đang bận thực hiện
    // lệnh chưa hoàn tất" tier. The window scans above compare [start, end)
    // claims, so a same-day window that merely edges past an IN_TRANSIT
    // holder's planned end (QA's ca-tối 18:00 vs a 14:00–18:00 leg still
    // running) saved with NO signal at all while the rig is literally out
    // working. An IN_TRANSIT trip holds its rig for its whole Vietnam
    // business day — only the COMPLETED transition releases it — so any
    // same-day save on that plate warns once with the DOC's message and the
    // family's confirmable contract. Rotation stays possible (the confirmed
    // retry proceeds — never 1 xe = 1 lệnh/ngày again), never silent while
    // the truck is running. The claim law is unit-pinned as
    // busyDayClaimOverlaps (trip-pair-rules.service).
    const busyTrips = await tx.select({
      id: s.trips.id,
      code: s.trips.tripCode,
      plannedStartAt: s.trips.plannedStartAt,
      plannedEndAt: s.trips.plannedEndAt,
      departureDate: s.trips.departureDate,
      shipmentId: s.shipmentFulfillments.shipmentId,
      shipmentCode: s.shipments.shipmentCode,
      blNumber: s.shipments.blNumber,
      bookingRef: s.shipments.bookingRef,
      customerName: CUSTOMER_OPERATIONAL_NAME,
    })
      .from(s.trips)
      .innerJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
      .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
      .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
      .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
      .where(and(
        eq(s.trucks.licensePlate, plate),
        eq(s.trips.status, TripStatus.IN_TRANSIT),
        isNull(s.trips.deletedAt),
        or(
          sql`((${s.trips.plannedStartAt} at time zone 'UTC' at time zone 'Asia/Ho_Chi_Minh')::date) between ((${windowStart.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date) and ((${windowEnd.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date)`,
          sql`((${s.trips.departureDate})::date) between ((${windowStart.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date) and ((${windowEnd.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date)`,
        )!,
      ));
    // DSP-03 retest 29/11 #12668 (repro 3): the busy warn was the family's
    // LAST record-less copy ("…đang bận thực hiện lệnh chưa hoàn tất. Vẫn
    // lưu?" with nothing to decide against). It now lists the holding trips
    // through the same line law (Bill/Booking · khách · ngày-giờ, gộp trùng).
    const overlappingBusyTrips = busyTrips.filter((trip) => {
      const holderStart = trip.plannedStartAt
        ?? (trip.departureDate ? new Date(`${trip.departureDate}T00:00:00+07:00`) : null);
      return holderStart != null && busyDayClaimOverlaps(holderStart, windowStart, windowEnd);
    });
    if (overlappingBusyTrips.length > 0) {
      throw new ApiError(409,
        busyRigWarnMessage(plate, [], tripConflictRefs(overlappingBusyTrips)),
        undefined,
        { code: 'RIG_OVERLAP_COMPLETED' });
    }
    // SIL-1032 (KB §4.1.6 K4.27) — Trùng YẾU tier: same business day, hours
    // NOT overlapping. Every scan above judges a WINDOW overlap, so an 11:00
    // assignment against same-day 08:00–10:00 / 14:00–16:00 holders saved
    // with NO signal at all (QA 25/11: xe 15H-104.03, lot TCLU9000144 — the
    // write landed silently). K4.27: warn once — 'Vẫn lưu?' before the save,
    // never a hard block, never silent. Carves: the lot's own rotation (one
    // rig lifting ITS OWN lot's containers across the day) and a Ghép-trả-ĐV
    // cost group's siblings are deliberate arrangements; a declared pair row
    // shares its rig by definition, so this tier never fires for one.
    // planned_start_at is a NAIVE column storing UTC — the trip side must
    // convert UTC→VN (the repo's double `at time zone` pattern, the SQL twin
    // of localDateInBusinessZone) before ::date, or morning trips (VN
    // 07:00–13:59) date to yesterday and the whole morning miss is silent.
    if (!isDeclaredPairRow) {
      // SIL-1351 (KB Ch.3 §3.3.4) — the weak tier names WHICH rig holds the
      // day: each claim contributes its trip code, driver, moóc (the trip's
      // assigned trailer, else the tractor's declared one) and lot code, so
      // the dispatcher confirms a same-day share knowing exactly what runs.
      const sameDayTripClaims = await tx.select({
        id: s.trips.id,
        tripCode: s.trips.tripCode,
        driverName: s.drivers.name,
        trailerPlate: s.trailers.licensePlate,
        truckTrailerPlate: s.trucks.trailerPlateNumber,
        lotCode: s.shipments.shipmentCode,
        // SIL-1426 (SS29-007) — the business references + the claimed window:
        // the warn line renders Bill/Booking first and the holder's hours, so
        // the dispatcher confirms a share knowing WHICH lot and WHICH window.
        blNumber: s.shipments.blNumber,
        bookingRef: s.shipments.bookingRef,
        shipmentId: s.shipments.id,
        plannedStartAt: s.trips.plannedStartAt,
        plannedEndAt: s.trips.plannedEndAt,
      })
        .from(s.trips)
        .innerJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
        .leftJoin(s.drivers, eq(s.drivers.id, s.trips.driverId))
        .leftJoin(s.trailers, eq(s.trailers.id, s.trips.trailerId))
        .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
        .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
        .where(and(
          eq(s.trucks.licensePlate, plate),
          notInArray(s.trips.status, [TripStatus.CANCELED, TripStatus.COMPLETED]),
          isNull(s.trips.deletedAt),
          ...tripHolderVisibilitySql(),
          isNotNull(s.trips.plannedStartAt),
          // Same Vietnam business day as the saving window…
          sql`((${s.trips.plannedStartAt} at time zone 'UTC' at time zone 'Asia/Ho_Chi_Minh')::date)
            = ((${windowStart.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date)`,
          // …and NOT the window overlap the scans above already judge — this
          // tier is strictly the weak half of K4.27.
          sql`not (${s.trips.plannedStartAt} < ${windowEnd.toISOString()}::timestamptz
            and coalesce(${s.trips.plannedEndAt}, ${s.trips.plannedStartAt} + interval '8 hours') > ${windowStart.toISOString()}::timestamptz)`,
          // Never the saving row's own issued leg; never the lot's own
          // rotation (same-shipment holders); never a cost-group sibling's
          // deliberate shared truck.
          or(isNull(s.trips.fulfillmentId), ne(s.trips.fulfillmentId, args.fulfillmentId)),
          or(isNull(s.shipments.id), ne(s.shipments.id, args.shipmentId)),
          ...(ownCostGroupId != null
            ? [or(isNull(s.shipments.costGroupId), ne(s.shipments.costGroupId, ownCostGroupId))]
            : []),
        ));
      if (sameDayTripClaims.length > 0) {
        throw new ApiError(409,
          sameDayRigOverlapWarnMessage(sameDayTripClaims.map((claim) => ({
            plate,
            trailerPlate: claim.trailerPlate ?? claim.truckTrailerPlate ?? null,
            driverName: claim.driverName ?? null,
            tripCode: claim.tripCode ?? null,
            lotCode: claim.lotCode ?? null,
            blNumber: claim.blNumber ?? null,
            bookingRef: claim.bookingRef ?? null,
            shipmentId: claim.shipmentId ?? null,
            slotStart: claim.plannedStartAt ?? null,
            slotEnd: claim.plannedEndAt ?? null,
            // The tier's WHERE pins every claim to the window's Vietnam
            // business day — one label serves all clauses.
            day: localDateInBusinessZone(windowStart),
          }))),
          undefined,
          { code: 'RIG_OVERLAP_COMPLETED' });
      }
    }
  }
}

export async function updateDispatchDetailPlan(input: UpdateDispatchDetailPlanInput): Promise<DispatchDetailPlanMutationResult & { replayed: boolean }> {
  assertDispatchActor(input.actor);
  const outcome = await runIdempotent<DispatchDetailPlanMutationResult>({
    endpoint: IDEMPOTENCY_ENDPOINTS.SHIPMENT_FULFILLMENT_PLAN_UPDATE,
    idempotencyKey: input.idempotencyKey,
    payload: {
      fulfillmentId: input.fulfillmentId,
      expectedFulfillmentVersion: input.expectedFulfillmentVersion,
      expectedShipmentVersion: input.expectedShipmentVersion,
      carrierType: input.carrierType,
      externalCarrierId: input.externalCarrierId ?? null,
      truckId: input.truckId ?? null,
      externalCarrierVehicleId: input.externalCarrierVehicleId ?? null,
      plateNumber: input.plateNumber ?? null,
      clearVehicle: input.clearVehicle === true,
      plannedRevenue: input.plannedRevenue,
      plannedCarrierCost: input.plannedCarrierCost,
      classification: input.classification ?? null as unknown as DispatchClassification,
      isCombined: input.isCombined,
      // Note, Giờ trả hàng and Giờ điều vận are part of the dedup payload:
      // two saves differing only in these must not collide as the same
      // idempotent request.
      operationalNotes: input.operationalNotes ?? null,
      plannedEndAt: input.plannedEndAt ?? null,
      customerAppointmentAt: input.customerAppointmentAt ?? null,
    },
    createdBy: input.actor.userId,
    entityType: 'shipment_fulfillments',
    getEntityId: (result) => result.fulfillmentId,
    create: (tx) => updateDispatchDetailPlanInTx(tx, input),
  });

  return { ...outcome.result, replayed: outcome.replayed };
}


export async function updateDispatchDetailPlanInTx(tx: Tx, input: UpdateDispatchDetailPlanInput): Promise<DispatchDetailPlanMutationResult> {
  // Lock shipment first, then fulfillment — the dispatch-issuance lock order.
  const [candidate] = await tx.select({ shipmentId: s.shipmentFulfillments.shipmentId })
    .from(s.shipmentFulfillments)
    .where(and(eq(s.shipmentFulfillments.id, input.fulfillmentId), isNull(s.shipmentFulfillments.canceledAt)))
    .limit(1);
  if (!candidate) throw new ApiError(404, 'Không tìm thấy tác vụ điều xe.');

  const [shipment] = await tx.select().from(s.shipments)
    .where(and(eq(s.shipments.id, candidate.shipmentId), isNull(s.shipments.deletedAt)))
    .for('update')
    .limit(1);
  if (!shipment) throw new ApiError(404, 'Không tìm thấy lô hàng.');

  // Union of the strongest guards from every legacy single-field endpoint.
  await assertActorCanAccessShipment(tx, shipment.id, input.actor, { write: true });
  await assertShipmentAccountingUnlocked(tx, shipment.id);
  // Per-container planning: only a CANCELED lot blocks plan saves now
  // (SIL-2142 — a COMPLETED lot's plan row is the dispatcher's lawful edit
  // surface for cước đầu vào–đầu ra + vận chuyển: the same freight/transport
  // scope the trip-figure guard grants on completed trips; the trip-side
  // acceptance and driver laws below still bound what a save may touch, and
  // accounting-locked lots refuse above). A partially-dispatched lot keeps
  // its remaining READY rows editable — the lot status flips to DISPATCHED
  // as soon as the first container's order is issued, and the old
  // READY_FOR_DISPATCH-only guard stranded the 2nd container's planning
  // entirely (2026-09-09 bug: the dispatcher could not save the driver-note
  // tags on the remaining container, and the UI mapped the 409 to a
  // misleading "reload" banner). Mirrors the 2026-09-05 issuance-side fix in
  // dispatch-planning-commands.service.ts; the per-row live-trip guard below
  // is what keeps issued rows un-editable.
  const planSaveStatus = canonicalShipmentStatus(shipment.status);
  if (planSaveStatus === 'CANCELED') {
    throw new ApiError(409, 'Lô hàng đã kết thúc, không thể lưu kế hoạch.');
  }
  // SIL-1244 (KB §2.3.5) — mid-edit reception race: the editor's snapshot
  // says the driver had NOT acknowledged the order, yet the live trip now
  // carries the ORDER_RECEIVED milestone — "lái xe nhận lệnh trong lúc
  // Điều vận đang sửa". The stale edit must not save AND the editor must
  // learn the work was just received (the dialog keeps the typed content
  // for đối chiếu) — never a generic conflict. The probe runs BEFORE the
  // generic version guards on purpose (QA 29/11, build 134baa67): the
  // acceptance itself bumps the lot version (the accept's
  // recomputeShipmentCompletion transitions the lot DISPATCHED → IN_TRANSIT),
  // so the probe that sat behind the version check never fired for the
  // CREATED → IN_TRANSIT repro and the editor heard the generic 'Lô hàng đã
  // thay đổi' instead. The reason lives on the trip-side acceptance-law owner
  // and names the driver/plate; a save without the snapshot (old client) still
  // answers the acceptance once the trip reached its terminal state.
  const liveTrip = await loadLiveTripForFulfillment(tx, input.fulfillmentId);
  // SIL-1244 round 3 (SIL-2142) — completed-trip rows are no longer frozen:
  // the editor may save freight/transport corrections on them. The probe's
  // blanket completed-trip arm had to narrow accordingly. Three-state
  // contract: `false` = the editor's open-time snapshot saw the driver
  // unacknowledged (any mid-edit reception refuses); `true` = the snapshot
  // saw the driver already acknowledged (a completed row opened by the
  // current client — its acceptance is history, not a race, so the save
  // proceeds under the acceptance laws below); `undefined` = old client
  // with no snapshot — on a COMPLETED trip the save cannot prove the
  // completion predates the edit, so the probe still arms (the SIL-1244
  // round-2 law: the editor hears the reception, never the generic
  // refusal). Live trips keep the snapshot arm unchanged.
  const raceProbeArmed = input.expectedDriverAccepted === false
    || (liveTrip?.status === TripStatus.COMPLETED && input.expectedDriverAccepted === undefined);
  if (raceProbeArmed) {
    const acceptance = await loadFulfillmentAcceptance(tx, input.fulfillmentId);
    if (acceptance != null) {
      throw new ApiError(409, driverAcceptedRaceMessage(acceptance), undefined, { code: DRIVER_ACCEPTED_RACE_CODE });
    }
  }
  if (shipment.version !== input.expectedShipmentVersion) {
    throw new ApiError(409, 'Lô hàng đã thay đổi. Vui lòng tải lại.');
  }

  // SIL-939 (KB §9.2 K9.9, FB-090 sourcing law — same refusal the LCL cost
  // group assignment already carries in lcl-grouping.service.ts): an LCL lot
  // whose sourcing class is a TRUCK tonnage is 100% xe ngoài — the plan
  // editor can never assign the internal fleet to it. Container classes keep
  // both sources. The class resolves COST-first, else the lot's own rev
  // class (QA staging R4B-A14-EMPTY2: ungrouped, rev-only — the round-1/2
  // guard missed it); a lot with no class on either side is not judged
  // (never guess the kind). Runs before any write so the refusal stays
  // all-or-nothing.
  if (input.carrierType != null) {
    await assertLclTruckExternalOnly(tx, shipment, input.carrierType);
  }

  const [fulfillment] = await tx.select().from(s.shipmentFulfillments)
    .where(and(
      eq(s.shipmentFulfillments.id, input.fulfillmentId),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .limit(1)
    .for('update');
  if (!fulfillment) throw new ApiError(404, 'Không tìm thấy tác vụ điều xe.');
  assertExpectedVersion(fulfillment, input.expectedFulfillmentVersion);
  // SIL-1236 (KB §2.3.5 Ranh giới sửa phân công) — the live trip no longer
  // freezes the plan wholesale. A trip whose driver has NOT yet acknowledged
  // (no ORDER_RECEIVED driver_progress_event) stays fully reassignable here:
  // the save also SYNCs the changed assignment onto the live trip (the
  // "sync the saved assignment onto the LIVE trip" write below), so the
  // phát-lệnh trip reflects the plan the dispatcher just saved. Only the
  // terminal states keep the old refusal: a COMPLETED trip is frozen history,
  // and clearing the assignment on an issued row is the governed Hủy phân xe
  // flow's job (SIL-708), never a plan save. Acceptance-scoped limits
  // (vehicle-only after ORDER_RECEIVED) are enforced further down, once the
  // incoming vehicle block is resolved. The mid-edit reception race (SIL-1244)
  // already answered above — ahead of the generic version guards, so an
  // acceptance that landed inside the edit window always names the driver.
  if (liveTrip != null) {
    // SIL-2142 — the COMPLETED-trip blanket refusal is gone: a completed
    // row's save flows through the same acceptance-scoped laws below (driver
    // protected after ORDER_RECEIVED, vehicle-only moves, driver kept), the
    // trip-sync writes the corrected identity onto the completed trip the
    // same way the trip-figure surface allows dispatcher corrections on
    // completed trips, and the race probe above refuses the unproven
    // old-client save.
    if (input.carrierType == null) {
      throw new ApiError(409, 'Chuyến đã phát lệnh — bỏ gán nhà xe phải qua Hủy phân xe.');
    }
  }

  // Giờ trả hàng staging: undefined = untouched; null/'' = clear; otherwise a
  // zone-qualified instant — validated before any write so an invalid value
  // changes nothing (all-or-nothing like carrier resolution). The FE owns the
  // after-start cross-field rule (card _15, 2026-09-26).
  const plannedEndAtProvided = input.plannedEndAt !== undefined;
  const nextPlannedEndAt = plannedEndAtProvided
    ? (input.plannedEndAt == null || input.plannedEndAt === '' ? null : parseIsoWithZone(input.plannedEndAt, 'Giờ trả hàng'))
    : null;

  // SIL-1539 — Giờ điều vận staging: undefined = untouched (the stored
  // appointment stays the rig-claim hour); null/'' = the dialog cleared the
  // field (the appointment leaves the window coalesce); otherwise a
  // zone-qualified instant — validated before any write, all-or-nothing like
  // the carrier resolution. The value feeds the rig-overlap gates only: the
  // sequenced cus-workspace line write persists it with its own guards.
  const appointmentOverride: Date | null | undefined = input.customerAppointmentAt === undefined
    ? undefined
    : input.customerAppointmentAt == null || input.customerAppointmentAt === ''
      ? null
      : parseIsoWithZone(input.customerAppointmentAt, 'Giờ điều vận');

  // Carrier resolution — validated before any write, so an invalid carrier
  // changes nothing (all-or-nothing). carrierType: null explicitly unassigns
  // the planned carrier and clears its vehicle/plate (SIL-708).
  let carrierName: string | null = INTERNAL_FLEET_CARRIER_NAME;
  let plannedExternalCarrierId: number | null = null;
  if (input.carrierType === null) {
    carrierName = null;
    plannedExternalCarrierId = null;
  } else if (input.carrierType === 'OWN') {
    if (input.externalCarrierId != null) throw new ApiError(400, 'Xe nội bộ không dùng mã nhà xe ngoài.');
  } else {
    if (input.externalCarrierId == null) throw new ApiError(400, 'Nhà xe ngoài là bắt buộc.');
    const [carrier] = await tx.select({ id: s.customers.id, name: CUSTOMER_OPERATIONAL_NAME })
      .from(s.customers)
      .where(and(
        eq(s.customers.id, input.externalCarrierId),
        eq(s.customers.isCarrier, true),
        eq(s.customers.status, 'ACTIVE'),
        isNull(s.customers.deletedAt),
      ))
      .limit(1);
    if (!carrier) throw new ApiError(409, 'Nhà xe không còn hiệu lực.');
    carrierName = carrier.name;
    plannedExternalCarrierId = carrier.id;
  }

  // Vehicle resolution validates ownership against the incoming carrier. In
  // the atomic save the vehicle block is optional for both carrier types: an
  // editor save that changes only estimates/classification sends no vehicle
  // fields and leaves the plate untouched (null → keep stored columns) —
  // EXCEPT on a carrier switch or unassign (carrierType === null), where the
  // previous carrier's vehicle/plate columns are cleared.
  const carrierSwitched = fulfillment.plannedCarrierType !== input.carrierType;
  const vehicleSelected = input.carrierType === null
    || input.truckId != null
    || input.externalCarrierVehicleId != null
    || input.plateNumber != null
    || input.clearVehicle === true
    || carrierSwitched;
  let vehicle: DispatchVehicleResolution | null = null;
  if (input.carrierType === null) {
    vehicle = {
      assignedTruckId: null,
      plannedExternalCarrierVehicleId: null,
      plannedVehiclePlateNumber: null,
      assignedDriverId: null,
      assignedDriverName: null,
      assignedDriverPhone: null,
      driverHint: null,
    };
  } else if (vehicleSelected) {
    vehicle = await resolveDispatchVehicleAssignment(tx, {
      carrierType: input.carrierType,
      plannedExternalCarrierId,
      truckId: input.truckId ?? null,
      externalCarrierVehicleId: input.externalCarrierVehicleId ?? null,
      plateNumber: input.plateNumber ?? null,
      clear: input.clearVehicle === true || (carrierSwitched && input.truckId == null && input.externalCarrierVehicleId == null && input.plateNumber == null),
    });
  }

  // SIL-1236 — the live trip's acceptance law (KB §2.3.5). ORDER_RECEIVED is
  // the driver's "nhận việc" milestone: before it every assignment field the
  // editor owns may change (the trip-sync write below carries the save onto
  // the trip); after it only the VEHICLE dimension may move (OWN: tractor/
  // moóc — EXTERNAL: nhà xe/biển số) and the driver who accepted keeps the
  // job. Mirrors the trip-side law driverChangesAfterAcknowledgement already
  // enforces on Phát lại lệnh / reassignTrip.
  let tripDriverAccepted = false;
  if (liveTrip != null) {
    const driverAccepted = await tripHasDriverAcknowledgement(tx, liveTrip.id);
    tripDriverAccepted = driverAccepted;
    if (driverAccepted) {
      if ((liveTrip.carrierType ?? 'OWN') !== input.carrierType) {
        throw new ApiError(409, 'Lái xe đã nhận việc — không thể chuyển nhà vận tải nội bộ/ngoài; chỉ được đổi xe, giữ lái xe.');
      }
      if (driverChangesAfterAcknowledgement(liveTrip, {
        carrierType: input.carrierType,
        driverId: input.carrierType === 'OWN' && vehicle != null ? vehicle.assignedDriverId : undefined,
        externalDriverName: input.externalDriverName,
        externalDriverPhone: input.externalDriverPhone,
      })) {
        throw new ApiError(409, 'Lái xe đã nhận việc — chỉ được đổi xe, giữ lái xe.');
      }
    }
    // An issued OWN trip must keep a driver: a tractor with no active roster
    // assignment would null the trip's driver — the same wall the issue flow
    // itself raises (card 348). Pre-issue saves keep today's behavior (the
    // driverHint surfaces it instead). After the acceptance refusals so an
    // accepted row answers the ACCEPTANCE reason first.
    if (input.carrierType === 'OWN' && vehicleSelected && vehicle?.assignedDriverId == null) {
      throw new ApiError(400, 'Xe chưa gán tài xế. Vào Danh mục Xe nội bộ để gán tài xế cho xe trước khi phát lệnh.');
    }
  }

  // Fulfillment row: assignment snapshot + estimates + classification.
  // Without a vehicle block the stored vehicle columns keep their values.
  if (vehicleSelected && vehicle?.plannedVehiclePlateNumber != null && vehicle.plannedVehiclePlateNumber.trim() !== '') {
    // Card 20261003_317: the plan-row edit assigns rigs BEFORE dispatch — the
    // same physical tractor must not be planned onto two fulfillments whose
    // windows overlap. The plate is the pre-dispatch rig identity (no planned
    // truck id is persisted); dispatched trips join by license plate.
    //
    // Card 061026174603: the window is resolved PER CARGO MODE. An FCL row's
    // window is its container's closing appointment; an LCL lot has no
    // container BY DESIGN — it decomposes into one LCL_SHIPMENT fulfillment —
    // so its window is the lot-level closing/return date, the same coalesce the
    // dispatch list itself reads. Resolving the window per mode is what lets
    // the Hàng lẻ dispatch flow run at all; a row whose window cannot be
    // resolved is skipped (the existing "cannot prove overlap" law), never
    // refused with a container error.
    // SIL-1539 — the rig gates judge the hour the payload declares: an edited
    // Giờ điều vận replaces the stored appointment in the window coalesce
    // (the sequenced line write that persists it runs after this save, so the
    // DB hour the old gate read was always stale within the dialog save).
    const window = await resolvePlanRowWindow(tx, fulfillment, { appointmentOverride });
    if (window != null) {
      // SIL-638 (id 742) TC6(1) — the 40ft-Kẹp hard block at assign time
      // (the row's effective classification, matching the rig guard below).
      await assertKepIssuingContainerClass(tx, {
        shipmentContainerId: fulfillment.shipmentContainerId,
        classification: input.classification ?? fulfillment.dispatchClassification,
      });
      await assertPlanRowRigAvailable(tx, {
        fulfillmentId: input.fulfillmentId,
        shipmentId: fulfillment.shipmentId,
        plate: vehicle.plannedVehiclePlateNumber,
        window,
        windowEnd: nextPlannedEndAt,
        confirmOverlap: input.rigOverlapCompletedConfirmed === true,
        // The row's EFFECTIVE classification: an explicit save choice wins;
        // a save that does not manage the field still guards by the stored
        // declaration (a Kẹp/Kết hợp row keeps its pair carve and its TC2
        // mismatch law no matter which fields this save carries).
        classification: input.classification ?? fulfillment.dispatchClassification,
      });
    }
  }
  // SIL-702 (id 822): an LCL lot is ONE whole-lot LCL_SHIPMENT fulfillment, so
  // its classification is the cargo-mode-bound PAIR Lẻ / Lấy Lẻ — the cont
  // models (Đơn/Kẹp/Kết hợp) are the only illegal values. The DB check
  // shipment_fulfillments_lcl_dispatch_classification_check pinned the row to
  // 'LCL' alone (added 2026-08-20, before the 'Lấy Lẻ' classification
  // existed), so saving 'Lấy Lẻ' hit it and answered the dispatcher with a raw
  // PostgresError 23514 surfaced as HTTP 500 'Lỗi máy chủ'; the check now
  // admits the pair (migration 20261107094500). Refuse a cont model as the
  // business error it is, before the write.
  if (input.classification && fulfillment.fulfillmentType === 'LCL_SHIPMENT'
    && !isStorablePlanClassification(fulfillment.fulfillmentType, input.classification)) {
    throw new ApiError(409, LCL_ROW_CLASSIFICATION_REFUSAL_MESSAGE);
  }

  // The 40ft law is the classification's own gate, not the rig's: a save that
  // stamps DOUBLE on a declared 40ft box must refuse even when the same
  // payload assigns no plate — the assign-time guard only ran inside the
  // plate branch, so a classification-only edit answered 200 and left an
  // illegal Kẹp row. Explicit DOUBLE only: a payload that does not manage the
  // field keeps editing the row it saved before. The refusal is the
  // classification-write tier (400, message naming the container) — the
  // pairing core keeps its TC6(1) 400 and the plate/issue paths their 409.
  if (input.classification === 'DOUBLE') {
    await assertKepClassificationContainerClass(tx, {
      shipmentContainerId: fulfillment.shipmentContainerId,
      classification: 'DOUBLE',
    });
  }

  // SIL-718: When assigning or changing vehicle / classification on a Kẹp (DOUBLE) pair leg,
  // both legs must share the same rig. Editing one leg to a different plate without confirming
  // emits KEP_PAIR_SPLIT_WARNING ("2 chân Kẹp phải cùng xe — hủy ghép trước nếu muốn tách").
  const effectiveClassification = input.classification ?? fulfillment.dispatchClassification;
  if (effectiveClassification === 'DOUBLE') {
    const rawPlateCandidate = vehicleSelected
      ? vehicle?.plannedVehiclePlateNumber
      : fulfillment.plannedVehiclePlateNumber;
    if (rawPlateCandidate != null && rawPlateCandidate.trim() !== '') {
      const incomingPlate = normalizeFreeTextPlate(rawPlateCandidate);
      // 1. Check intra-lot sibling fulfillment(s) declared as DOUBLE
      const siblingFulfillments = await tx.select({
        id: s.shipmentFulfillments.id,
        plannedVehiclePlateNumber: s.shipmentFulfillments.plannedVehiclePlateNumber,
      })
        .from(s.shipmentFulfillments)
        .where(and(
          eq(s.shipmentFulfillments.shipmentId, shipment.id),
          ne(s.shipmentFulfillments.id, fulfillment.id),
          isNull(s.shipmentFulfillments.canceledAt),
          eq(s.shipmentFulfillments.dispatchClassification, 'DOUBLE'),
        ));
      for (const sib of siblingFulfillments) {
        if (sib.plannedVehiclePlateNumber != null && sib.plannedVehiclePlateNumber.trim() !== '') {
          const sibPlate = normalizeFreeTextPlate(sib.plannedVehiclePlateNumber);
          if (sibPlate !== '' && sibPlate !== incomingPlate && !input.kepPairSplitConfirmed) {
            throw new ApiError(409, KEP_PAIR_SPLIT_WARNING_MESSAGE, undefined, { code: KEP_PAIR_SPLIT_WARNING_CODE });
          }
        }
      }
      // 2. Check cross-lot active KEP pair partner
      const activeKepPartner = await findActiveKepPairPartnerByFulfillment(tx, fulfillment.id);
      if (activeKepPartner != null) {
        const [partnerTrip] = await tx.select({
          fulfillmentId: s.trips.fulfillmentId,
        })
          .from(s.trips)
          .where(and(eq(s.trips.id, activeKepPartner.partnerTripId), isNull(s.trips.deletedAt)))
          .limit(1);
        if (partnerTrip?.fulfillmentId != null) {
          const [partnerFulfillment] = await tx.select({
            plannedVehiclePlateNumber: s.shipmentFulfillments.plannedVehiclePlateNumber,
          })
            .from(s.shipmentFulfillments)
            .where(eq(s.shipmentFulfillments.id, partnerTrip.fulfillmentId))
            .limit(1);
          if (partnerFulfillment?.plannedVehiclePlateNumber != null && partnerFulfillment.plannedVehiclePlateNumber.trim() !== '') {
            const partnerPlate = normalizeFreeTextPlate(partnerFulfillment.plannedVehiclePlateNumber);
            if (partnerPlate !== '' && partnerPlate !== incomingPlate && !input.kepPairSplitConfirmed) {
              throw new ApiError(409, KEP_PAIR_SPLIT_WARNING_MESSAGE, undefined, { code: KEP_PAIR_SPLIT_WARNING_CODE });
            }
          }
        }
      }
    }
  }
  // SIL-1236 — sync the saved assignment onto the LIVE trip. Issuance owns
  // these columns when it writes the order (splitTripPatch in
  // dispatch-planning-commands); a plan save on an issued row is a
  // re-assignment of that same order, so the trip must reflect it too — the
  // fulfillment snapshot alone would leave the phát-lệnh trip (and its
  // driver app view) on the old vehicle/driver. Fields the save never
  // touches keep the trip's values; a save that changes nothing writes
  // nothing (no version churn on estimates-only edits).
  if (liveTrip != null && input.carrierType != null) {
    const opsPatch: Partial<typeof s.trips.$inferInsert> = {};
    const carrierPatch: Record<string, unknown> = { carrierType: input.carrierType };
    if (input.carrierType === 'OWN') {
      if (vehicle != null) {
        // Issuance's trailer rule: the tractor's current coupling; a tractor
        // change without a usable moóc is refused, never silently uncoupled.
        let trailerId = liveTrip.trailerId;
        if (vehicle.assignedTruckId !== liveTrip.truckId) {
          const [nextTruck] = await tx.select({ currentTrailerId: s.trucks.currentTrailerId })
            .from(s.trucks)
            .where(eq(s.trucks.id, vehicle.assignedTruckId ?? -1))
            .limit(1);
          if (nextTruck?.currentTrailerId == null) {
            throw new ApiError(409, 'Xe đầu kéo chưa có rơ-moóc khả dụng.');
          }
          trailerId = nextTruck.currentTrailerId;
        }
        opsPatch.truckId = vehicle.assignedTruckId;
        opsPatch.driverId = vehicle.assignedDriverId;
        opsPatch.trailerId = trailerId;
        Object.assign(carrierPatch, {
          externalEntityId: null,
          externalEntityType: null,
          externalPlateNumber: null,
          externalDriverName: null,
          externalDriverPhone: null,
        });
      }
    } else {
      // EXTERNAL drops the internal rig exactly as issuance does.
      opsPatch.truckId = null;
      opsPatch.driverId = null;
      opsPatch.trailerId = null;
      if (vehicle != null) {
        Object.assign(carrierPatch, {
          externalEntityId: plannedExternalCarrierId,
          externalEntityType: plannedExternalCarrierId != null ? 'CUSTOMER' : null,
          externalPlateNumber: vehicle.plannedVehiclePlateNumber,
          externalCarrierVehicleId: vehicle.plannedExternalCarrierVehicleId,
        });
      }
      // SIL-1138 touch-gating rides the same sync: an omitted contact keeps
      // the trip's stored one, ''/null clears it.
      if (input.externalDriverName !== undefined) carrierPatch.externalDriverName = input.externalDriverName === '' ? null : input.externalDriverName;
      if (input.externalDriverPhone !== undefined) carrierPatch.externalDriverPhone = input.externalDriverPhone === '' ? null : input.externalDriverPhone;
    }
    const opsChanged = (opsPatch.truckId !== undefined && opsPatch.truckId !== liveTrip.truckId)
      || (opsPatch.driverId !== undefined && opsPatch.driverId !== liveTrip.driverId)
      || (opsPatch.trailerId !== undefined && opsPatch.trailerId !== liveTrip.trailerId);
    const carrierDiff = (['externalEntityId', 'externalEntityType', 'externalPlateNumber', 'externalDriverName', 'externalDriverPhone'] as const)
      .some((key) => key in carrierPatch && carrierPatch[key] !== liveTrip[key]);
    const carrierChanged = liveTrip.carrierType !== input.carrierType || carrierDiff;
    if (opsChanged || carrierChanged) {
      const [syncedOpsRow] = await tx.update(s.trips)
        .set({ ...opsPatch, version: sql`${s.trips.version} + 1`, updatedAt: new Date() })
        .where(eq(s.trips.id, liveTrip.id)).returning({ id: s.trips.id });
      if (!syncedOpsRow) throw new ApiError(409, 'Không thể đồng bộ phân công lên chuyến đã phát lệnh.');
      await upsertTripCarrierInfo(tx, liveTrip.id, carrierPatch);
      // FB-081 v2 — a Kẹp pair moves as ONE rig: mirror the resolved rig onto
      // the partner leg inside this transaction (a refusal rolls the whole
      // save back), the same propagation the reissue path runs.
      await propagateKepPairRigToPartner(tx, {
        tripId: liveTrip.id,
        carrierType: input.carrierType,
        truckId: (opsPatch.truckId as number | null | undefined) ?? liveTrip.truckId,
        trailerId: (opsPatch.trailerId as number | null | undefined) ?? liveTrip.trailerId,
        driverId: (opsPatch.driverId as number | null | undefined) ?? liveTrip.driverId,
        actor: {
          userId: input.actor.userId,
          role: input.actor.role,
          name: input.actor.fullName ?? input.actor.username,
        },
      });
    }
  }

  const [updatedFulfillment] = await tx.update(s.shipmentFulfillments).set({
    plannedCarrierType: input.carrierType,
    plannedExternalCarrierId,
    ...(vehicle != null ? {
      plannedExternalCarrierVehicleId: vehicle.plannedExternalCarrierVehicleId,
      plannedVehiclePlateNumber: vehicle.plannedVehiclePlateNumber,
    } : {}),
    // Plate-less reset (the Hủy phân xe family): a save that leaves the row
    // WITHOUT a plate drops the plate-scoped trailer override — SIL-1241's
    // 'Moóc cho chuyến' binds to a tractor, and with no tractor it is
    // meaningless (defer / carrier switch / full unassign all qualify). A
    // save that releases the whole CARRIER assignment (carrierType null, the
    // unassignPlannedRow body) or switches carriers without carrying a fresh
    // contact also drops the external driver contact: the read falls back to
    // the stored contact on a plate-less row, so a stale name reopened
    // 'Chỉnh sửa điều phối' with the released assignment's old tài xế. An
    // explicit override/contact in the same payload still wins (the
    // touch-gated spreads below run after this block).
    ...(vehicle != null && (vehicle.plannedVehiclePlateNumber == null || vehicle.plannedVehiclePlateNumber.trim() === '')
      ? { plannedTrailerId: null }
      : {}),
    ...((input.carrierType === null
      || (carrierSwitched && input.externalDriverName === undefined && input.externalDriverPhone === undefined)
      // Audit 09/12: carrierSwitched keys on plannedCarrierType, so swapping
      // between two EXTERNAL carriers (A → B, type unchanged) kept carrier A's
      // driver contact under carrier B — the same stale reopen the arms above
      // fix. The contact is carrier-scoped: a changed external carrier id
      // without a fresh contact drops it.
      || (input.carrierType === 'EXTERNAL'
        && input.externalCarrierId != null
        && input.externalCarrierId !== fulfillment.plannedExternalCarrierId
        && input.externalDriverName === undefined && input.externalDriverPhone === undefined))
      ? { plannedExternalDriverName: null, plannedExternalDriverPhone: null }
      : {}),
    plannedRevenue: input.plannedRevenue == null ? null : String(input.plannedRevenue),
    plannedCarrierCost: input.plannedCarrierCost == null ? null : String(input.plannedCarrierCost),
    // Giờ trả hàng: a save that omits the field leaves the stored value untouched.
    ...(plannedEndAtProvided ? { plannedEndAt: nextPlannedEndAt } : {}),
    // SIL-1138 — 'Tên/SĐT tài xế (nhà xe ngoài)': a save that carries them
    // rewrites the stored contact, an omitted field stays untouched, ''/null
    // clears it (same touch-gating law as Giờ trả hàng above).
    ...(input.externalDriverName !== undefined
      ? { plannedExternalDriverName: input.externalDriverName === '' ? null : input.externalDriverName }
      : {}),
    ...(input.externalDriverPhone !== undefined
      ? { plannedExternalDriverPhone: input.externalDriverPhone === '' ? null : input.externalDriverPhone }
      : {}),
    // SIL-1241 — 'Moóc cho chuyến (ghi đè)': same touch-gating law — an
    // omitted override stays untouched, null clears it back to the coupling.
    ...(input.plannedTrailerId !== undefined ? { plannedTrailerId: input.plannedTrailerId } : {}),
    // Phân loại per-row is the dispatcher's call (2026-09-08): a save that
    // carries it rewrites the stored value; omitted = untouched.
    ...(input.classification ? { dispatchClassification: input.classification } : {}),
    version: fulfillment.version + 1,
    updatedAt: new Date(),
  }).where(and(
    eq(s.shipmentFulfillments.id, fulfillment.id),
    eq(s.shipmentFulfillments.version, fulfillment.version),
  )).returning();
  assertUpdatedRow(updatedFulfillment);

  // Shipment row: isCombined is lot-level and independent of classification;
  // the driver-facing note (operationalNotes) rides the same shipment write.
  // Version bumps only when one of the two actually changes — a save that
  // keeps both at their stored values must not invalidate other tabs.
  // Undefined isCombined = "not part of this save" (the dispatch editor's
  // normal case now that the lot flag is CUS-owned); it must not be read as
  // a request to write `false` over a stored `true`.
  let shipmentVersion = shipment.version;
  // Accountant masking happens at the route gate (requireRoles excludes
  // ACCOUNTANT — same rule as the grid read at :386), so the type system
  // narrows actor to admin/manager/dispatcher here. Undefined note = "not
  // part of this save".
  const noteProvided = input.operationalNotes !== undefined;
  const nextNote = noteProvided ? (input.operationalNotes ?? '') : null;
  const notesChanged = noteProvided && nextNote !== (shipment.operationalNotes ?? '');
  const isCombinedChanged = input.isCombined !== undefined && shipment.isCombined !== input.isCombined;
  // SIL-494 (QA note 4) — a save that leaves the row PLATE-LESS (defer
  // "Bổ sung sau", Bỏ gán biển số, carrier switch without a new vehicle)
  // also drops the lot's stale COST-group identity. Composed into THIS
  // shipment write on purpose: a separate guarded write would bump version
  // out from under the notes/isCombined update and 409 the save.
  const rowPlateless = vehicle != null
    && (vehicle.plannedVehiclePlateNumber == null || vehicle.plannedVehiclePlateNumber.trim() === '');
  const lotIdentityReset = rowPlateless
    && shipment.costGroupId == null
    && shipment.actualTruckNo != null;
  let storedNote = shipment.operationalNotes;
  let storedIsCombined = shipment.isCombined;
  if (isCombinedChanged || notesChanged || lotIdentityReset) {
    const [updatedShipment] = await tx.update(s.shipments).set({
      ...(isCombinedChanged ? { isCombined: input.isCombined } : {}),
      ...(notesChanged ? { operationalNotes: nextNote } : {}),
      ...(lotIdentityReset ? { actualTruckNo: null } : {}),
      version: shipment.version + 1,
      updatedAt: new Date(),
    }).where(and(
      eq(s.shipments.id, shipment.id),
      eq(s.shipments.version, shipment.version),
    )).returning();
    if (!updatedShipment) throw new ApiError(409, 'Lô hàng đã thay đổi. Vui lòng tải lại.');
    shipmentVersion = updatedShipment.version;
    storedNote = updatedShipment.operationalNotes;
    storedIsCombined = updatedShipment.isCombined;
  }
  // The driver board's GHI CHÚ is per card (QA-R13): the note written on this
  // row's dialog belongs to THIS row's container and lands on its
  // shipment_containers.notes — while the lot note keeps the latest write for
  // the lot-level screens (phơi phiếu, Debit) unchanged.
  if (notesChanged && fulfillment.shipmentContainerId != null) {
    await tx.update(s.shipmentContainers).set({
      notes: nextNote === '' ? null : nextNote,
      updatedAt: new Date(),
    }).where(eq(s.shipmentContainers.id, fulfillment.shipmentContainerId));
  }

  const lotFullyPlated = await recomputeLotFullyPlated(tx, shipment.id);

  // FB-036 (card 201026135900): the phone rides the same resolution as the
  // name so the grid cell keeps rendering SĐT after an atomic plan save.
  const plannedDriver = vehicle == null
    && input.carrierType === 'OWN'
    && updatedFulfillment.plannedVehiclePlateNumber
    ? (await loadPlannedDrivers(tx, [updatedFulfillment.plannedVehiclePlateNumber]))
      .get(updatedFulfillment.plannedVehiclePlateNumber) ?? null
    : null;
  const assignedDriverName = vehicle != null
    ? vehicle.assignedDriverName
    : plannedDriver?.driverName ?? updatedFulfillment.plannedExternalDriverName ?? null;
  const assignedDriverPhone = vehicle != null
    ? vehicle.assignedDriverPhone
    : plannedDriver?.driverPhone ?? updatedFulfillment.plannedExternalDriverPhone ?? null;

  // Planning saves never notify the driver — dispatch-order issuance
  // (issueOrderCreateOrUpdate) owns the driver notification, so the driver
  // never sees or taps into a job that has no trips row yet.
  return {
    fulfillmentId: updatedFulfillment.id,
    fulfillmentVersion: updatedFulfillment.version,
    shipmentId: shipment.id,
    shipmentVersion,
    classification: updatedFulfillment.dispatchClassification,
    // Stored value, not the input: an omitted isCombined must echo back what
    // the lot actually holds so the grid keeps rendering its "Kết hợp" note.
    isCombined: storedIsCombined,
    // The route gate excludes ACCOUNTANT, so this is always the real note —
    // mirroring the grid read's non-accountant shape.
    operationalNotes: storedNote ?? null,
    dispatch: {
      carrierType: input.carrierType,
      // HOT-03 (27/11) + SIL-708: unassign sets carrierType = null. When
      // carrierType is explicitly 'OWN' (e.g. SilverSea fleet allocated on
      // /dispatch before choosing a plate), return INTERNAL_FLEET_CARRIER_NAME
      // so the grid renders 'SilverSea' + 'Chờ chọn xe' immediately on save.
      carrierName: input.carrierType === 'OWN'
        ? INTERNAL_FLEET_CARRIER_NAME
        : carrierName,
      externalCarrierId: plannedExternalCarrierId,
      externalCarrierVehicleId: vehicle?.plannedExternalCarrierVehicleId ?? updatedFulfillment.plannedExternalCarrierVehicleId,
      assignedPlate: updatedFulfillment.plannedVehiclePlateNumber,
      assignedDriverName,
      assignedDriverPhone,
      // SIL-1236: plan saves now also reach rows WITH a live trip, so the
      // acceptance flag is the trip's real ORDER_RECEIVED state — the value
      // the grid chip and the next editor open must read.
      driverAccepted: tripDriverAccepted,
      // SIL-1241 — 'Moóc cho chuyến (ghi đè)' stored-value echo: the grid
      // merges this dispatch object over the row, so the dialog reseeds the
      // override select without waiting for the refetch.
      plannedTrailerId: updatedFulfillment.plannedTrailerId ?? null,
    },
    estimates: {
      plannedRevenue: updatedFulfillment.plannedRevenue,
      plannedCarrierCost: updatedFulfillment.plannedCarrierCost,
    },
    // Stored value, not the input: an omitted save echoes what the row holds.
    plannedEndAt: toIsoOrNull(updatedFulfillment.plannedEndAt),
    lotFullyPlated,
    driverNotified: false,
    driverHint: vehicle?.driverHint ?? null,
  };
}


export async function recomputeLotFullyPlated(tx: Tx, shipmentId: number): Promise<boolean> {
  const [counts] = await tx.select({
    total: sql<number>`count(*)`,
    plated: sql<number>`count(*) filter (where ${s.shipmentFulfillments.plannedVehiclePlateNumber} is not null and ${s.shipmentFulfillments.plannedVehiclePlateNumber} <> '')`,
  }).from(s.shipmentFulfillments)
    .where(and(
      eq(s.shipmentFulfillments.shipmentId, shipmentId),
      isNull(s.shipmentFulfillments.canceledAt),
    ));
  const total = Number(counts?.total ?? 0);
  const plated = Number(counts?.plated ?? 0);
  return total > 0 && plated === total;
}
