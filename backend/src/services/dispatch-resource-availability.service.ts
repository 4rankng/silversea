import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { localDateInBusinessZone, TripStatus } from '@tingting/shared';
import * as s from '../db/schema';
import { ApiError } from '../errors';
import { createTripPairCoreInTx, repairTripPairMemberStamps } from './trip-pairs.service';
import {
  busyDayClaimOverlaps,
  busyRigWarnMessage,
  CLASSIFICATION_MISMATCH_SHARE_BLOCK_MESSAGE,
  classificationMismatchShareBlockMessage,
  containerFootClass,
  declaredKepShareMode,
  finishedTripSlotWarnMessage,
  isDeclaredKepSharePartner,
  isKepFormingPrecursor,
  isMixedDeclarationKepCandidate,
  kepPairWeightVerdict,
  kepWeightGuardOutcome,
  KEP_CLASSIFICATION_FORTY_BLOCK_MESSAGE,
  KEP_CONTAINER_SIZE_BLOCK_MESSAGE,
  KEP_FORMING_OVERLAP_WARN_MESSAGE,
  KEP_PAIR_LINK_MISSING_CODE,
  KEP_PAIR_LINK_MISSING_MESSAGE,
  KEP_WEIGHT_WARNING_CODE,
  KEP_WEIGHT_WARNING_MESSAGE,
  kepFormingOverlapWarnMessage,
  MIXED_DECLARATION_KEP_WARN_MESSAGE,
  RIG_OVERLAP_FINISHED_TRIP_CODE,
  rigConflictRefsClause,
  sameLotRigConflictWarnMessage,
  tripConflictRefs,
  type RigHolderClaim,
} from './trip-pair-rules.service';
import { operationalName } from '../db/master-data-name';
import { findActiveKepPairLinkByTrip } from './trip-pair-rig-sync.service';
import type { Tx } from './dispatch-planning-utils.service';

/**
 * Law owner (FB-038/072, third verify-fail): the window a TRIP claims its rig
 * for, shared by every rig-overlap guard. A trip carrying a staged start owns
 * [start, end ?? start+8h); a trip WITHOUT one still claims its whole
 * departure day (Asia/Ho_Chi_Minh) — the same day the dispatcher reads in the
 * grid. Before this, every completed/active scan required `plannedStartAt`,
 * and trips created through the trip form, imports or the legacy flow carry
 * only `departureDate` (in the mirrored data ~94% of COMPLETED trips): a
 * same-day same-tractor assignment against any of them saved with no warning.
 * A day claim is weak evidence, so it can only ever WARN (never hard-block).
 *
 * Owner ruling 10/12/2026 — a COMPLETED trip's claim ends at its ACTUAL run:
 * `least(plannedEndAt, completedAt)`. Finishing EARLY releases the remainder
 * of the staged window, so the next lot may issue the moment the truck really
 * came back (prod 10/12: lot 281322488 completed 13:52 on its 13:30–15:30
 * slot yet still hard-blocked a 14:00–16:00 issue on the same tractor).
 * Finishing LATE never extends the claim past the planned end — no new
 * refusals. LEAST ignores NULLs: live trips and legacy rows keep the old
 * window law byte-for-byte.
 */
export const tripDayStartSql = sql`((${s.trips.departureDate})::timestamp at time zone 'Asia/Ho_Chi_Minh')`;
export const tripClaimStartSql = sql`coalesce(${s.trips.plannedStartAt}, ${tripDayStartSql})`;
export const tripClaimEndSql = sql`coalesce(least(${s.trips.plannedEndAt}, ${s.trips.completedAt}), ${s.trips.plannedStartAt} + interval '8 hours', ${tripDayStartSql} + interval '1 day')`;

/**
 * SIL-1351 (KB Ch.3 §3.3.4) — the holder trip's identity facts for the
 * overlap warn copy. The trip's own trailer plate wins; a trailer-less trip
 * rides the tractor's declared moóc (trucks.trailer_plate_number). The day is
 * the holder's own Vietnam business claim day (staged start, else its
 * departure day — the same law tripClaimStartSql judges by).
 */
async function loadRigHolderClaim(tx: Tx, tripId: number): Promise<RigHolderClaim | null> {
  const rows = await tx.select({
    plate: s.trucks.licensePlate,
    truckTrailerPlate: s.trucks.trailerPlateNumber,
    trailerPlate: s.trailers.licensePlate,
    driverName: s.drivers.name,
    tripCode: s.trips.tripCode,
    plannedStartAt: s.trips.plannedStartAt,
    departureDate: s.trips.departureDate,
    lotCode: s.shipments.shipmentCode,
    shipmentId: s.shipments.id,
  })
    .from(s.trips)
    .innerJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
    .leftJoin(s.trailers, eq(s.trailers.id, s.trips.trailerId))
    .leftJoin(s.drivers, eq(s.drivers.id, s.trips.driverId))
    .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
    .where(eq(s.trips.id, tripId))
    .limit(1);
  const row = rows[0];
  if (row == null) return null;
  return {
    plate: row.plate,
    trailerPlate: row.trailerPlate ?? row.truckTrailerPlate ?? null,
    driverName: row.driverName ?? null,
    tripCode: row.tripCode ?? null,
    lotCode: row.lotCode ?? null,
    shipmentId: row.shipmentId ?? null,
    day: row.plannedStartAt != null
      ? localDateInBusinessZone(row.plannedStartAt)
      : row.departureDate,
  };
}

/**
 * SIL-638 TC1 (QA 01/11) — the operational-lot statuses the plan-row READ
 * shows. Moved here from dispatch-plan-conflict-scan.service (whose header
 * documents itself as an import-cycle leaf) so the SIL-666 round-2 trip-side
 * visibility builder below can share ONE set across both modules without
 * reopening that cycle: dispatch-plan-conflict-scan already imports this
 * module's trip-claim SQL.
 */
export const OPERATIONAL_HOLDER_SHIPMENT_STATUSES = [
  'READY_FOR_DISPATCH', 'DISPATCHED', 'IN_TRANSIT', 'COMPLETED',
] as const;

/**
 * SIL-666 round-2 (QA round-3b 03/11) — the TRIP-side scans obey the same
 * visibility law the plan-row scans got in SIL-638 TC1. A trip whose
 * fulfillment is canceled, or whose lot is deleted / non-operational, is
 * invisible in the plan grid yet still claimed rigs from the shadows: the
 * 31/12 phantom 409 was exactly such a hidden KẸP trip on a deleted lot
 * answering the TC2 mismatch ("Cần cả 2 cont cùng khai báo KẸP…") and naming
 * nothing — date-dependent only because the claim fires on whichever days
 * the hidden trip overlaps. Both left joins are nullable on purpose: a
 * fulfillment-LESS task (BULK) carries no shipment row and MUST keep
 * blocking — SIL-666 round-1 pinned its named hard tier (BULK-TR-0180).
 * Spread into every trip-conflict scan that joins
 * shipment_fulfillments/shipments for identity columns.
 */
export function tripHolderVisibilitySql(): SQL[] {
  return [
    or(isNull(s.shipmentFulfillments.id), isNull(s.shipmentFulfillments.canceledAt))!,
    or(
      isNull(s.shipments.id),
      and(
        isNull(s.shipments.deletedAt),
        inArray(s.shipments.status, [...OPERATIONAL_HOLDER_SHIPMENT_STATUSES]),
      ),
    )!,
  ];
}

/**
 * SIL-1534 — the LCL plate double-book guard. The issue gate above keys its
 * conflict scan on truck/trailer/driver; an EXTERNAL issue carries NONE of
 * them (its rig identity is the free-text plate on trip_carrier_info), so a
 * same-plate second issue into another Hàng lẻ lot sailed through and two
 * active LCL trips rode one vehicle at the same time — the reported
 * "trùng xe/chuyến trong lô hàng lẻ". This guard gives the PLATE the same
 * active-overlap treatment on LCL-vs-LCL only:
 *
 *  - Holders: ACTIVE trips (CREATED/IN_TRANSIT — COMPLETED/CANCELED released
 *    the vehicle, re-dispatching after a finished run stays legal) on
 *    LCL_SHIPMENT fulfillments or on fulfillments stamped 'Lấy Lẻ'
 *    (dispatchClassification 'LCL_PICKUP' — the 40'-shell FCL run closing
 *    hàng lẻ keeps its plate exactly like an LCL run; R3 C1) whose claim
 *    window overlaps the issue window (the issue gate's own law: staged end,
 *    else one 8-hour shift).
 *  - Identity: the holder's plate matches through EITHER arm — an OWN trip's
 *    trucks.license_plate (via truck_id) or an EXTERNAL trip's
 *    trip_carrier_info.external_plate_number — one physical vehicle, matched
 *    case-INSENSITIVELY (R3 C3: '51h-123.45' == '51H-123.45'; stored case is
 *    never rewritten).
 *  - Carves (the deliberate arrangements, never duplicates):
 *      · the issuing lot's own trip (reissue/reassign updates it),
 *      · the issuing lot itself (same-lot rows are the lot's own rotation),
 *      · same costGroupId holders — the SIL-591 ghép-trả-ĐV group runs ONE
 *        physical trip on one plate on purpose, and the EXTERNAL cascade
 *        issues every sibling onto the same plate in the same transaction.
 *  - Scope: the ISSUING fulfillment must be LCL_SHIPMENT. FCL/cont issues
 *    keep exactly today's behavior (the ticket is the hàng-lẻ lane).
 *
 * Runs AFTER assertResourceAvailability, so any conflict it raises was
 * provably invisible to the truck/driver scan (EXTERNAL holders) — no
 * double-refusal over one conflict with two different messages.
 */
export const LCL_PLATE_DOUBLE_BOOK_MESSAGE_PREFIX = 'Biển số';

export async function assertLclPlateNotDoubleBooked(tx: Tx, args: {
  /** The resolved claim plate: OWN → the truck's license plate, EXTERNAL →
   *  externalPlateNumber. Null/blank = no plate claimed, nothing to guard. */
  plate: string | null;
  /** The live trip being reissued (excluded from its own scan). */
  tripId: number | null;
  shipmentId: number;
  /** The issuing lot's ghép-trả-ĐV group; null = ungrouped, nothing carved. */
  costGroupId: string | null;
  plannedStartAt: Date;
  plannedEndAt: Date | null;
  /** The issue dialog's rig-overlap confirm: when true, the dispatcher has
   *  seen the colliding lô hàng lẻ named below and chose to proceed — the
   *  consolidation run is theirs to make. */
  confirmed?: boolean;
}): Promise<void> {
  const plate = args.plate?.trim() ?? '';
  if (plate === '' || args.plannedEndAt == null) return;
  const [holder] = await tx.select({
    id: s.trips.id,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    shipmentCode: s.shipments.shipmentCode,
  }).from(s.trips)
    .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
    .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
    .leftJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
    .where(and(
      // R3 (C1) — the holder set is the LCL law's own people: every
      // LCL_SHIPMENT holder, PLUS the FCL/cont holder stamped 'Lấy Lẻ'
      // (LCL_PICKUP on the fulfillment row — the plan save's per-row Phân loại
      // column). A 40' shell closed with hàng lẻ keeps the plate in
      // trip_carrier_info exactly like an LCL run, so it must warn the same
      // way; a NON-LCL_PICKUP cont holder (SINGLE/DOUBLE/COMBINED) stays out
      // — its conflicts keep the rig scans' hard tiers (r39 6B).
      or(
        eq(s.shipmentFulfillments.fulfillmentType, 'LCL_SHIPMENT'),
        eq(s.shipmentFulfillments.dispatchClassification, 'LCL_PICKUP'),
      ),
      inArray(s.trips.status, [TripStatus.CREATED, TripStatus.IN_TRANSIT]),
      isNull(s.trips.deletedAt),
      args.tripId != null ? ne(s.trips.id, args.tripId) : undefined,
      ne(s.shipments.id, args.shipmentId),
      // The group's own shared-plate run is the arrangement, not a duplicate.
      args.costGroupId != null
        ? or(isNull(s.shipments.costGroupId), ne(s.shipments.costGroupId, args.costGroupId))
        : undefined,
      // R3 (C3) — plate identity is case-INSENSITIVE: '51H-123.45' and
      // '51h-123.45' are one physical vehicle. Lower both sides at compare
      // time; stored values keep their entered case (display law).
      or(
        sql`lower(${s.trucks.licensePlate}) = lower(${plate})`,
        sql`lower(${s.tripCarrierInfo.externalPlateNumber}) = lower(${plate})`,
      ),
      // The issue gate's overlap law: staged end, else one 8-hour shift
      // (card 081026230530). plannedStartAt is not null on every issued trip.
      isNotNull(s.trips.plannedStartAt),
      lt(s.trips.plannedStartAt, args.plannedEndAt),
      sql`coalesce(${s.trips.plannedEndAt}, ${s.trips.plannedStartAt} + interval '8 hours') > ${args.plannedStartAt.toISOString()}::timestamptz`,
      ...tripHolderVisibilitySql(),
    ))
    .orderBy(asc(s.trips.plannedStartAt), asc(s.trips.id))
    .limit(1);
  if (holder == null) return;
  // Display law §8: the lot is named by its Bill, else its Booking; the
  // internal code is the last-resort fallback so the message never names
  // nothing.
  const lotRef = holder.blNumber?.trim() || holder.bookingRef?.trim() || holder.shipmentCode || 'không xác định';
  // SIL-1534 round 2 — warn-once, not a dead end (FB-038/K8.3: "không chặn
  // một xe một ngày; chỉ hiện thông báo nhắc nhẹ"): the first attempt names
  // the colliding lô hàng lẻ and asks "Vẫn lưu?"; the confirmed retry —
  // the same RIG_OVERLAP_COMPLETED contract useIssueOrder already speaks —
  // proceeds, so the 40'-shell consolidation run can actually issue.
  if (args.confirmed !== true) {
    throw new ApiError(409,
      `${LCL_PLATE_DOUBLE_BOOK_MESSAGE_PREFIX} ${plate} đã được điều vào lô hàng lẻ ${lotRef} trong khung giờ trùng lặp. Vẫn lưu?`,
      undefined,
      { code: 'RIG_OVERLAP_COMPLETED' });
  }
}

/**
 * COMPLETED trips with NO staged start whose departure day overlaps the saving
 * window, on the given rig predicates. Timestamped holders stay with each
 * guard's own (stronger-evidence) scans. Live trips are deliberately NOT swept
 * in: a live trip without a start "cannot prove overlap" at the issue/reassign
 * gate (pinned by T9 in dispatch-resource-availability-kep-kethop), and an
 * issued trip's plan row already holds the plate in the plan-row scan.
 */
export async function countDateOnlyTripClaims(tx: Tx, args: {
  predicates: SQL[];
  windowStart: Date;
  windowEnd: Date;
  excludeTripId?: number | null;
  excludeFulfillmentId?: number | null;
}): Promise<number> {
  if (args.predicates.length === 0) return 0;
  const rows = await tx.select({ id: s.trips.id }).from(s.trips).where(and(
    or(...args.predicates)!,
    isNull(s.trips.deletedAt),
    isNull(s.trips.plannedStartAt),
    eq(s.trips.status, TripStatus.COMPLETED),
    args.excludeTripId != null ? ne(s.trips.id, args.excludeTripId) : undefined,
    args.excludeFulfillmentId != null
      ? or(isNull(s.trips.fulfillmentId), ne(s.trips.fulfillmentId, args.excludeFulfillmentId))
      : undefined,
    sql`${tripClaimStartSql} < ${args.windowEnd.toISOString()}::timestamptz`,
    sql`${tripClaimEndSql} > ${args.windowStart.toISOString()}::timestamptz`,
  ));
  return rows.length;
}

/**
 * SIL-591 (id 691) — the pure half of the ghép-trả-ĐV carve-out: which
 * blocking holders are the issuing lot's OWN cost-group siblings. Sibling
 * lots of ONE ghép group share one physical run (one BKS thực, one driver,
 * one slot) BY DESIGN — the dispatcher merged them, so their trips overlap
 * on the rig on purpose, not by accident. `ownCostGroupId == null` (an
 * ungrouped lot) carves nothing; a holder in a DIFFERENT group or with no
 * group stays blocking (never a third load on the group's rig).
 */
export function sameCostGroupSiblings<T extends { id: number; costGroupId: string | null }>(
  rows: readonly T[],
  ownCostGroupId: string | null,
): T[] {
  if (ownCostGroupId == null) return [];
  return rows.filter((row) => row.costGroupId != null && row.costGroupId === ownCostGroupId);
}

/**
 * SIL-638 (id 742) TC6(1) — the 40ft-Kẹp hard block at ASSIGN/ISSUE time.
 * The 31/10 patch only fired `kepContainerSizeBlockMessage` inside the pairing
 * core (createTripPairCoreInTx), so a DOUBLE leg whose container is a declared
 * 40ft box saved on the dispatch lane with no pair row ever created (QA
 * 01/11: lot 00048 saved). The DOC law is per-leg at assignment: a Kẹp
 * (DOUBLE) order's declared container must be a 20' shell. A container whose
 * size is not yet declared (no type link) keeps the "bổ sung sau" convention
 * and skips. Every dispatch-write path that stamps the classification/plate
 * calls this before its rig guards.
 */
export async function assertKepIssuingContainerClass(tx: Tx, args: {
  shipmentContainerId: number | null;
  classification: string | null | undefined;
}): Promise<void> {
  if (args.classification !== 'DOUBLE' || args.shipmentContainerId == null) return;
  const [container] = await tx.select({ code: s.containerTypes.code })
    .from(s.shipmentContainers)
    .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
    .where(eq(s.shipmentContainers.id, args.shipmentContainerId))
    .limit(1);
  const foot = containerFootClass(container?.code ?? null);
  if (foot != null && foot !== '20') {
    throw new ApiError(409, KEP_CONTAINER_SIZE_BLOCK_MESSAGE);
  }
}

/**
 * Rule V09/§4.3.5 — the classification-WRITE half of the same law. Stamping
 * Phân loại Kẹp (DOUBLE) on a proven 40ft box is refused at the write itself
 * (HTTP 400, message naming the container) even when the save assigns no
 * plate and no window — the assign-time guard above only runs inside the
 * plate branch, which is exactly the gap a classification-only edit slipped
 * through. Same proof law: an undeclared shell ("bổ sung sau") skips.
 */
export async function assertKepClassificationContainerClass(tx: Tx, args: {
  shipmentContainerId: number | null;
  classification: string | null | undefined;
}): Promise<void> {
  if (args.classification !== 'DOUBLE' || args.shipmentContainerId == null) return;
  const [container] = await tx.select({ code: s.containerTypes.code })
    .from(s.shipmentContainers)
    .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
    .where(eq(s.shipmentContainers.id, args.shipmentContainerId))
    .limit(1);
  const foot = containerFootClass(container?.code ?? null);
  if (foot != null && foot !== '20') {
    throw new ApiError(400, KEP_CLASSIFICATION_FORTY_BLOCK_MESSAGE);
  }
}

/**
 * SIL-1382 (DRI-03) — the pair-link gate on the ISSUE/REISSUE path. 'Bật Kẹp
 * theo từng dòng' only stamps the classification; the trip_pairs link is its
 * own act (POST /trips/pairs), and QA opened exactly the unlinked state as one
 * single-container card per leg on the driver app. A Kẹp (DOUBLE) leg reaching
 * the issue command without its ACTIVE KEP pair row is refused BEFORE the
 * order goes out, naming the missing link. Proof is the pair ROW (SIL-631),
 * never the drifting trips.active_trip_pair_id stamps.
 */
export async function assertKepPairLinkForIssue(tx: Tx, args: {
  classification: string | null | undefined;
  tripId: number | null;
}): Promise<void> {
  if (args.classification !== 'DOUBLE') return;
  const link = args.tripId == null ? null : await findActiveKepPairLinkByTrip(tx, args.tripId);
  if (link == null) {
    throw new ApiError(409, KEP_PAIR_LINK_MISSING_MESSAGE, undefined, { code: KEP_PAIR_LINK_MISSING_CODE });
  }
}

/**
 * SIL-1414 (QA-R13 006, trips 851/852) — auto-pair AT ISSUE, superseding the
 * SIL-668 no-auto-pair ruling by owner instruction (29/11, "fix them all"):
 * the driver board must show the SAME nonempty pair id on both members right
 * after a bulk issue, each with its own member position.
 *
 * Law: when a DOUBLE (Kẹp) leg finalizes its issue trip, look for its sibling
 * DOUBLE leg of the SAME shipment already live on the SAME rig (truck +
 * trailer) and the SAME departure day and not yet paired — if found, create
 * the trip_pairs KEP row through the MANUAL pairing core
 * (createTripPair → createTripPairCoreInTx), so every gate the dispatcher's
 * dialog runs still applies: same-day, DOC 2×20' hard block, salary stash,
 * attendance resync, rig-sync stamps. A lone leg (sibling not issued yet)
 * stays unpaired here and pairs when ITS issue runs; it then reads 'Kẹp chờ
 * ghép' until that moment. Pairing-law refusals (e.g. a provable non-2×20'
 * side) propagate as the dispatcher-visible 400/422 — never swallowed.
 *
 * The driver accept path stays free of any auto-pair (SIL-668's surviving
 * half), and the manual POST /trips/pairs dialog keeps its own act.
 */
export async function ensureKepPairAtIssue(tx: Tx, args: {
  classification: string | null | undefined;
  tripId: number | null;
  shipmentId: number | null;
  actorId: number | null;
}): Promise<{ paired: boolean; pairId: number | null }> {
  if (args.classification !== 'DOUBLE' || args.tripId == null || args.shipmentId == null) {
    return { paired: false, pairId: null };
  }
  const existing = await findActiveKepPairLinkByTrip(tx, args.tripId);
  if (existing != null) {
    // The pair ROW is the identity and the member stamps are pointers
    // out-of-band writes lose: re-stamp both members so both always carry a
    // nonempty pair id with their own member position.
    await repairTripPairMemberStamps(tx, existing.pairId);
    return { paired: true, pairId: existing.pairId };
  }

  const [leg] = await tx.select({
    truckId: s.trips.truckId,
    trailerId: s.trips.trailerId,
    departureDate: s.trips.departureDate,
  }).from(s.trips).where(and(
    eq(s.trips.id, args.tripId),
    isNull(s.trips.deletedAt),
  )).limit(1);
  if (leg == null || leg.truckId == null || leg.trailerId == null) {
    return { paired: false, pairId: null };
  }

  const candidates = await tx.select({ id: s.trips.id })
    .from(s.trips)
    .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .where(and(
      eq(s.trips.shipmentId, args.shipmentId),
      ne(s.trips.id, args.tripId),
      isNull(s.trips.deletedAt),
      eq(s.trips.truckId, leg.truckId),
      eq(s.trips.trailerId, leg.trailerId),
      eq(s.trips.departureDate, leg.departureDate),
      eq(s.shipmentFulfillments.dispatchClassification, 'DOUBLE'),
      // Fresh-issue partners only: the manual core's pairable law covers
      // CREATED legs; anything further along the machine is the dispatcher's
      // manual act, not an issue-time side effect.
      eq(s.trips.status, TripStatus.CREATED),
    ))
    .orderBy(asc(s.trips.id))
    .limit(4);

  for (const candidate of candidates) {
    const candidateLink = await findActiveKepPairLinkByTrip(tx, candidate.id);
    if (candidateLink != null) continue;
    const [firstTripId, secondTripId] = candidate.id < args.tripId
      ? [candidate.id, args.tripId]
      : [args.tripId, candidate.id];
    const pair = await createTripPairCoreInTx(tx, {
      firstTripId,
      secondTripId,
      kind: 'KEP',
      // Issue-time auto-pair carries no dispatcher drafts: the core no-ops
      // the version/authority draft steps for undefined drafts and runs every
      // remaining gate (same-day, DOC 2×20', salary stash, rig-sync stamps).
      actorId: args.actorId ?? 0,
    });
    return { paired: true, pairId: pair.id };
  }
  return { paired: false, pairId: null };
}

/**
 * SIL-1382 (DRI-03) — the driver-detail partner fallback. The detail's stamp
 * join resolves the partner when trips.active_trip_pair_id is intact; when it
 * is not, this read-path law answers so BOTH container cards still ride one
 * screen (AC 234 — QA repro class trips 783/784):
 *   1. the ACTIVE KEP pair ROW listing this trip (the row is the pair's
 *      identity, SIL-631 — lost stamps never unpair a real couple), else
 *   2. exactly ONE unlinked DOUBLE sibling of the SAME shipment on the SAME
 *      rig (truck + trailer) and departure day — the partner-selection law of
 *      ensureKepPairAtIssue minus the fresh-issue status filter (legacy legs
 *      are past CREATED).
 * Ambiguity (more than one candidate) or a candidate already paired elsewhere
 * answers null — a wrong partner card is worse than the awaiting single card
 * ('KẸP chờ ghép'). Read-only: never creates a pair row (auto-pair stays an
 * issue-time act, SIL-1414; the driver accept path stays free of it).
 */
export async function findKepDetailPartnerTrip(tx: Tx, args: {
  tripId: number;
  shipmentId: number;
}): Promise<number | null> {
  const link = await findActiveKepPairLinkByTrip(tx, args.tripId);
  if (link != null) return link.partnerTripId;

  const [leg] = await tx.select({
    classification: s.shipmentFulfillments.dispatchClassification,
    truckId: s.trips.truckId,
    trailerId: s.trips.trailerId,
    departureDate: s.trips.departureDate,
  }).from(s.trips)
    .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .where(and(
      eq(s.trips.id, args.tripId),
      isNull(s.trips.deletedAt),
    ))
    .limit(1);
  if (leg == null || leg.classification !== 'DOUBLE' || leg.truckId == null || leg.trailerId == null) {
    return null;
  }

  const candidates = await tx.select({ id: s.trips.id })
    .from(s.trips)
    .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .where(and(
      eq(s.shipmentFulfillments.shipmentId, args.shipmentId),
      ne(s.trips.id, args.tripId),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, TripStatus.CANCELED),
      eq(s.trips.truckId, leg.truckId),
      eq(s.trips.trailerId, leg.trailerId),
      eq(s.trips.departureDate, leg.departureDate),
      eq(s.shipmentFulfillments.dispatchClassification, 'DOUBLE'),
    ))
    .orderBy(asc(s.trips.id))
    .limit(4);

  const unlinked: number[] = [];
  for (const candidate of candidates) {
    const candidateLink = await findActiveKepPairLinkByTrip(tx, candidate.id);
    if (candidateLink == null) unlinked.push(candidate.id);
  }
  return unlinked.length === 1 ? unlinked[0]! : null;
}

/** A Kẹp release may overlap its one compatible partner, never a third load. */
export async function assertResourceAvailability(tx: Tx, args: {
  tripId: number | null;
  truckId: number | null;
  trailerId: number | null;
  driverId: number | null;
  plannedStartAt: Date;
  plannedEndAt: Date;
  cargoWeightKg: string | null;
  vehicleCapacityKg: string | null;
  /**
   * Card 061026172804 warn-once contract: the completed-trip overlap refusal
   * was acknowledged in the dialog and this is the confirmed retry. Shares the
   * name the plan-save and plate endpoints already use so one flag covers the
   * family.
   */
  rigOverlapCompletedConfirmed?: boolean;
  /**
   * SIL-638 (id 742) TC6(2) — DOC logic-hang-kep-kethop: the kẹp 2×20'
   * weight-overload gate is a SOFT warning. The first attempt refuses with
   * 409 KEP_WEIGHT_WARNING (DOC verbatim text) and the dispatcher's
   * confirmed retry carries this flag to proceed — retiring the old hard
   * "Tổng trọng lượng hai container kẹp vượt quá tải trọng xe." 409 at all
   * three carve sites below.
   */
  kepWeightWarningConfirmed?: boolean;
  /**
   * SIL-591 (id 691) — the issuing lot's ghép-trả-ĐV group id. Sibling lots
   * of ONE cost group share ONE physical run on purpose (one BKS thực, one
   * driver, one slot) — a sibling's ACTIVE trip is the arrangement itself,
   * never a foreign claim, so it must not hard-block the group's second
   * issue with "Xe đầu kéo đã bị trùng lịch kế hoạch". The plan-row guard
   * already treats same-group as non-conflict (isSameGroup); this gate now
   * agrees. Null = ungrouped lot, nothing is carved out.
   */
  costGroupId?: string | null;
  kepContext?: {
    issuingContainerIsTwentyFoot: boolean;
    classification: string;
    departureDate: string | null;
  } | null;
  /**
   * SPEC 18/10/2026 / card 181026145600 — the lot being issued. The plan-row
   * guard has always warned (confirmable) when the only overlapping holder is
   * another container of the SAME lot; this trip-side gate then hard-blocked
   * the confirmed retry with "trùng lịch kế hoạch". Carrying the shipment id
   * lets the same warning law apply here without weakening cross-lot blocks.
   */
  shipmentId?: number | null;
}) {
  const predicates = [];
  if (args.truckId != null) predicates.push(eq(s.trips.truckId, args.truckId));
  if (args.trailerId != null) predicates.push(eq(s.trips.trailerId, args.trailerId));
  if (args.driverId != null) predicates.push(eq(s.trips.driverId, args.driverId));
  if (predicates.length === 0) return;

  // Card 081026230530 (FB-038 round 8): an ACTIVE trip issued without an end
  // time is a real rig occupant — the hard isNotNull(plannedEndAt) made it
  // invisible here, so a governed reassign saved a same-rig double-booking
  // silently. Follow the plan-row guard's law (card 061026172804): an
  // open-ended window occupies the rig for one 8-hour shift from its start;
  // a trip without a start still cannot prove overlap and stays skipped.
  const conflicts = await tx.select({
    id: s.trips.id,
    truckId: s.trips.truckId,
    trailerId: s.trips.trailerId,
    driverId: s.trips.driverId,
    plannedStartAt: s.trips.plannedStartAt,
    // DSP-03 — the same-lot warn line the dispatcher reads: số Bill/Booking,
    // khách and the claimed window, same law as the plan guards' busy copy.
    plannedEndAt: s.trips.plannedEndAt,
    shipmentCode: s.shipments.shipmentCode,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    customerName: operationalName(s.customers.shortName, s.customers.name),
    shipmentId: s.shipmentFulfillments.shipmentId,
    costGroupId: s.shipments.costGroupId,
    classification: s.shipmentFulfillments.dispatchClassification,
    // TC6(2) — the partner's lot-level weight estimate: the trip-container
    // weight is copied from shipmentContainers at issue, so when the
    // container row carries none the lot declaration is the fallback.
    partnerShipmentWeight: s.shipments.cargoWeightKg,
    activePairId: s.trips.activeTripPairId,
    pairStatus: s.tripPairs.status,
    pairKind: s.tripPairs.pairKind,
    pairFirstTripId: s.tripPairs.firstTripId,
    pairSecondTripId: s.tripPairs.secondTripId,
  }).from(s.trips)
    .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(s.tripPairs, eq(s.tripPairs.id, s.trips.activeTripPairId))
    .where(and(
      or(...predicates)!,
      isNull(s.trips.deletedAt),
      inArray(s.trips.status, [TripStatus.CREATED, TripStatus.IN_TRANSIT]),
      // SIL-666 round-2 — the issue gate obeys the trip-visibility law too:
      // a hidden lot's trip (canceled fulfillment / deleted or
      // non-operational lot) must not hard-block a new dispatch order with
      // "trùng lịch kế hoạch" (same defect class as the 31/12 plan-assign
      // phantom; the plan-row holders were purged by SIL-638 TC1 already).
      ...tripHolderVisibilitySql(),
      args.tripId != null ? ne(s.trips.id, args.tripId) : undefined,
      isNotNull(s.trips.plannedStartAt),
      lt(s.trips.plannedStartAt, args.plannedEndAt),
      sql`coalesce(${s.trips.plannedEndAt}, ${s.trips.plannedStartAt} + interval '8 hours') > ${args.plannedStartAt.toISOString()}::timestamptz`,
    ));

  let blocking = conflicts;
  // TC6(2) — whether a proven 20' co-rider already ran the weight guard (the
  // overlap carves below). When none did and the windows simply don't overlap,
  // the co-rider gate further down still runs: the clamp carries both boxes
  // simultaneously, so the capacity law follows the declared same-rig pair,
  // not the window overlap.
  let kepWeightGateRan = false;
  const partner = conflicts.length === 1 ? conflicts[0] : undefined;
  // dis-03 (card 211026131857): set by the mixed-declaration candidate block
  // below — the confirmable warn tier for a deliberate kẹp share.
  let kepCandidateWarn = false;
  // A declared clamp (Kẹp: two 20' boxes sharing one mooc simultaneously)
  // or declared sequence (Kết hợp: the rig runs its two orders back-to-back
  // inside one business day) may share its OWN rig — never a third load.
  // Both sides must carry the matching declaration: an unrelated single
  // overlap on the rig stays a conflict, and a partner already paired to a
  // third load stays a conflict. Pairs are created after both trips exist,
  // so an unpaired partner passes the linkage conjunct.
  const kep = args.kepContext;
  const declaredMode = declaredKepShareMode(kep);
  const shareRequest = {
    tripId: args.tripId,
    truckId: args.truckId,
    trailerId: args.trailerId,
    driverId: args.driverId,
    kep,
  };
  if (partner && isDeclaredKepSharePartner(shareRequest, partner, declaredMode)) {
    if (declaredMode === 'KEP') {
      const containers = await tx.select({ code: s.containerTypes.code, weight: s.tripContainers.cargoWeightKg })
        .from(s.tripContainers)
        .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.tripContainers.containerTypeId))
        .where(eq(s.tripContainers.tripId, partner.id));
      if (containers.length === 1 && containers[0].code?.startsWith('20')) {
        // SIL-638 (id 742) TC6(2): DOC soft warning — refuse once with the
        // DOC verbatim text; the dispatcher's confirmed retry
        // (kepWeightWarningConfirmed) proceeds to save. The partner's weight
        // falls back to its lot declaration when the trip container row
        // carries none (QA 01/11: both legs read null and the gate went
        // silently unprovable).
        if (kepWeightGuardOutcome(
          kepPairWeightVerdict(
            args.cargoWeightKg,
            containers[0].weight ?? partner.partnerShipmentWeight,
            args.vehicleCapacityKg,
          ),
          args.kepWeightWarningConfirmed === true,
        ) === 'refuse') {
          throw new ApiError(409, KEP_WEIGHT_WARNING_MESSAGE, undefined, { code: KEP_WEIGHT_WARNING_CODE });
        }
        kepWeightGateRan = true;
        blocking = [];
      }
    } else {
      // Kết hợp: sequential reuse — the two loads never sit on the mooc at
      // the same instant, so neither the 20' probe nor the weight sum applies.
      blocking = [];
    }
  }
  // dis-03 (card 211026131857) — the mixed-declaration kẹp candidate: the
  // issuing leg is declared Kẹp (20', one same-rig partner, same truck +
  // trailer + driver + day) but the partner's own leg was issued without the
  // Kẹp declaration. The share is the dispatcher's deliberate arrangement,
  // not a foreign claim — it rides the FB-012 warn-once contract (confirmable)
  // instead of dead-ending on the hard "trùng lịch kế hoạch" tier. The weight
  // gate still applies: an overweight pair never rides, confirmed or not.
  if (partner && isMixedDeclarationKepCandidate(shareRequest, partner)) {
    const containers = await tx.select({ code: s.containerTypes.code, weight: s.tripContainers.cargoWeightKg })
      .from(s.tripContainers)
      .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.tripContainers.containerTypeId))
      .where(eq(s.tripContainers.tripId, partner.id));
    if (containers.length === 1 && containers[0].code?.startsWith('20')) {
      if (kepWeightGuardOutcome(
        kepPairWeightVerdict(
          args.cargoWeightKg,
          containers[0].weight ?? partner.partnerShipmentWeight,
          args.vehicleCapacityKg,
        ),
        args.kepWeightWarningConfirmed === true,
      ) === 'refuse') {
        throw new ApiError(409, KEP_WEIGHT_WARNING_MESSAGE, undefined, { code: KEP_WEIGHT_WARNING_CODE });
      }
      kepWeightGateRan = true;
      blocking = [];
      kepCandidateWarn = true;
    }
  }
  // FB-081 v2 (card 181026003045, owner option 2-lite): the remaining leg of
  // the reassigning trip's OWN ACTIVE Kẹp pair overlaps BY CONSTRUCTION — the
  // pairing gate itself forces both legs onto one truck + one driver. The
  // declared carve-out above only admitted the frozen state (absolute 3-way
  // match, exactly one conflict), so every real transition — driver first,
  // truck first, a mooc resolving differently — fell out of it and 409'd
  // hard with no confirm code: a Kẹp pair could never move. The reassign
  // write commands now apply the new rig to BOTH legs in one transaction
  // (propagateKepPairRigToPartner), so the partner's overlap is the
  // arrangement itself. Carve out exactly that one linked row; any OTHER
  // overlapping load still blocks (never a third load), KET_HOP pairs get no
  // carve-out (owner ruling Q4 — sequential windows), and the 2×20' weight
  // gate still applies to the pair's combined load on the incoming rig.
  if (args.tripId != null && blocking.length > 0) {
    const incomingDay = localDateInBusinessZone(args.plannedStartAt);
    const isOwnKepPartner = (row: typeof conflicts[number]) => row.activePairId != null
      && row.pairStatus === 'ACTIVE'
      && row.pairKind === 'KEP'
      && (row.pairFirstTripId === args.tripId || row.pairSecondTripId === args.tripId)
      && row.plannedStartAt != null
      && localDateInBusinessZone(row.plannedStartAt) === incomingDay;
    const partnerRows = blocking.filter(isOwnKepPartner);
    if (partnerRows.length > 0) {
      const carvedPartnerIds = new Set<number>();
      for (const partner of partnerRows) {
        // Same physical probe as the declared clamp above: a partner that no
        // longer reads as one 20' shell is a data anomaly, not the pair's
        // deliberate overlap — it stays a conflict rather than being trusted.
        const containers = await tx.select({ code: s.containerTypes.code, weight: s.tripContainers.cargoWeightKg })
          .from(s.tripContainers)
          .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.tripContainers.containerTypeId))
          .where(eq(s.tripContainers.tripId, partner.id));
        if (!(containers.length === 1 && containers[0].code?.startsWith('20'))) continue;
        if (kepWeightGuardOutcome(
          kepPairWeightVerdict(
            args.cargoWeightKg,
            containers[0].weight ?? partner.partnerShipmentWeight,
            args.vehicleCapacityKg,
          ),
          args.kepWeightWarningConfirmed === true,
        ) === 'refuse') {
          throw new ApiError(409, KEP_WEIGHT_WARNING_MESSAGE, undefined, { code: KEP_WEIGHT_WARNING_CODE });
        }
        kepWeightGateRan = true;
        carvedPartnerIds.add(partner.id);
      }
      if (carvedPartnerIds.size > 0) {
        blocking = blocking.filter((row) => !carvedPartnerIds.has(row.id));
      }
    }
  }
  // Card 181026145600 (FB-012 regression) — the sibling-container case. The
  // plan-row guard warns "đã được gán cho container khác của lô này … Vẫn
  // lưu?" and accepts the confirmed retry; this gate then hard-blocked that
  // retry. Split same-lot holders out: cross-lot holders keep the hard block,
  // a same-lot holder warns once (RIG_OVERLAP_COMPLETED) and the confirmed
  // retry proceeds. Without a shipment context nothing is carved out.
  const sameLotBlocking = args.shipmentId == null
    ? []
    : blocking.filter((row) => row.shipmentId === args.shipmentId);
  if (sameLotBlocking.length > 0) {
    blocking = blocking.filter((row) => row.shipmentId !== args.shipmentId);
  }
  // SIL-591 (id 691) — the ghép-trả-ĐV sibling carve-out. The issuing lot's
  // cost-group siblings run the SAME physical trip on purpose: when their
  // ACTIVE trips already hold the truck/trailer/driver, that overlap is the
  // group's arrangement, not a foreign claim — issuing lot 2 of a merged
  // group must never 409 with "đã bị trùng lịch kế hoạch" again. Silent,
  // exactly like the plan-row guard's isSameGroup treatment; a group-external
  // overlap still blocks (never a third load).
  const groupSiblingRows = sameCostGroupSiblings(blocking, args.costGroupId ?? null);
  if (groupSiblingRows.length > 0) {
    const groupSiblingIds = new Set(groupSiblingRows.map((row) => row.id));
    blocking = blocking.filter((row) => !groupSiblingIds.has(row.id));
  }
  // SIL-1079 (KB Ch.4 §4.1.6 K4.27) — the clamp-forming precursor. The ONE
  // remaining holder being an un-paired plain 20' box on the same
  // truck+driver+business day IS the clamp being assembled: both legs are
  // plain ĐƠN because the PAIR creates the Kẹp declaration (SIL-1020 stamps
  // it), so no declared carve can admit this shape and the old bare 409
  // meant the second Phát lệnh always died — POST /trips/pairs never got its
  // two trips and the pair dialog's 'Lệnh ghép cùng' had nothing to list.
  // Carve it and let the warn tier below run the family's confirm contract;
  // the weight gate still applies exactly like the declared carves (an
  // overweight clamp never rides, confirmed or not). A second holder, a
  // holder riding an ACTIVE pair, a 40' box or a different day never lands
  // here — those keep the hard tier.
  let kepFormingWarn = false;
  // SIL-1351 — the carved holder's trip id; the warn copy reads the holder's
  // rig identity (moóc/tài xế/chuyến/lô) through it when the 409 fires.
  let kepFormingHolderTripId: number | null = null;
  if (blocking.length === 1 && isKepFormingPrecursor(
    {
      truckId: args.truckId,
      trailerId: args.trailerId,
      driverId: args.driverId,
      issuingContainerIsTwentyFoot: args.kepContext?.issuingContainerIsTwentyFoot === true,
      departureDate: localDateInBusinessZone(args.plannedStartAt),
    },
    blocking[0]!,
  )) {
    const holderContainers = await tx.select({ code: s.containerTypes.code, weight: s.tripContainers.cargoWeightKg })
      .from(s.tripContainers)
      .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.tripContainers.containerTypeId))
      .where(eq(s.tripContainers.tripId, blocking[0]!.id));
    if (holderContainers.length === 1 && holderContainers[0].code?.startsWith('20')) {
      if (kepWeightGuardOutcome(
        kepPairWeightVerdict(
          args.cargoWeightKg,
          holderContainers[0].weight ?? blocking[0]!.partnerShipmentWeight,
          args.vehicleCapacityKg,
        ),
        args.kepWeightWarningConfirmed === true,
      ) === 'refuse') {
        throw new ApiError(409, KEP_WEIGHT_WARNING_MESSAGE, undefined, { code: KEP_WEIGHT_WARNING_CODE });
      }
      kepWeightGateRan = true;
      kepFormingHolderTripId = blocking[0]!.id;
      blocking = [];
      kepFormingWarn = true;
    }
  }
  // SIL-638 (id 742) TC6(2) — the co-rider weight gate without window overlap.
  // The overlap carves above run the weight guard only when the two legs'
  // windows conflict, so QA's 28/12 pair (2×20' at 60,000 kg) saved with the
  // gate never evaluating. A declared clamp pair on ONE rig carries both boxes
  // simultaneously, so the capacity law follows the same-rig same-day declared
  // pair — the same law the MANUAL pairing gate pairs by (SIL-668: pairing is
  // a manual dispatch action, there is no automatic pairing scan) — not the
  // window overlap.
  // Runs only when the overlap scans found no blocking row (an overlapping
  // partner already ran the guard in the carves; a foreign overlap answers the
  // "trùng lịch" tier below). Confirmed retry (kepWeightWarningConfirmed)
  // proceeds; a third load or an already-paired partner stays outside.
  if (declaredMode === 'KEP' && !kepWeightGateRan && blocking.length === 0 && args.truckId != null) {
    const incomingDay = localDateInBusinessZone(args.plannedStartAt);
    const coRiderRows = await tx.select({
      id: s.trips.id,
      classification: s.shipmentFulfillments.dispatchClassification,
      truckId: s.trips.truckId,
      trailerId: s.trips.trailerId,
      driverId: s.trips.driverId,
      plannedStartAt: s.trips.plannedStartAt,
      shipmentId: s.shipmentFulfillments.shipmentId,
      partnerShipmentWeight: s.shipments.cargoWeightKg,
      activePairId: s.trips.activeTripPairId,
      pairFirstTripId: s.tripPairs.firstTripId,
      pairSecondTripId: s.tripPairs.secondTripId,
    }).from(s.trips)
      .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
      .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
      .leftJoin(s.tripPairs, eq(s.tripPairs.id, s.trips.activeTripPairId))
      .where(and(
        eq(s.trips.truckId, args.truckId),
        isNull(s.trips.deletedAt),
        inArray(s.trips.status, [TripStatus.CREATED, TripStatus.IN_TRANSIT]),
        args.tripId != null ? ne(s.trips.id, args.tripId) : undefined,
        isNotNull(s.trips.plannedStartAt),
      ));
    const coRiders = coRiderRows
      .filter((row) => row.plannedStartAt != null
        && localDateInBusinessZone(row.plannedStartAt) === incomingDay)
      .filter((row) => isDeclaredKepSharePartner(shareRequest, row, 'KEP')
        || isMixedDeclarationKepCandidate(shareRequest, row))
      .sort((a, b) => a.id - b.id);
    for (const coRider of coRiders) {
      const containers = await tx.select({ code: s.containerTypes.code, weight: s.tripContainers.cargoWeightKg })
        .from(s.tripContainers)
        .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.tripContainers.containerTypeId))
        .where(eq(s.tripContainers.tripId, coRider.id));
      if (!(containers.length === 1 && containers[0].code?.startsWith('20'))) continue;
      if (kepWeightGuardOutcome(
        kepPairWeightVerdict(
          args.cargoWeightKg,
          containers[0].weight ?? coRider.partnerShipmentWeight,
          args.vehicleCapacityKg,
        ),
        args.kepWeightWarningConfirmed === true,
      ) === 'refuse') {
        throw new ApiError(409, KEP_WEIGHT_WARNING_MESSAGE, undefined, { code: KEP_WEIGHT_WARNING_CODE });
      }
      break;
    }
  }
  // SIL-1534 round 2 (card FB Trung Kiên 09/12) — the LCL consolidation
  // carve. "Điều xe đóng trả nhiều lô hàng lẻ bằng cont 40'" is a DESIGNED
  // arrangement: one tractor, one 40' shell, several Hàng lẻ legs in one
  // day. When the issuing leg is LCL-classified (Lẻ / Lấy Lẻ) and every
  // blocking holder is also an LCL-classified leg, the overlap is that
  // arrangement — never a foreign claim — so the hard "trùng lịch kế hoạch"
  // tiers must not fire. Ungrouped legs ride too (the lots need not share
  // khách/tuyến to consolidate one shell). The single warning stays with the
  // plate-only residual below (assertLclPlateNotDoubleBooked), which names
  // the colliding lô hàng lẻ and rides the family's warn-once contract; a
  // NON-LCL holder in the mix keeps every hard tier (never a third load).
  if (blocking.length > 0
    && (kep?.classification === 'LCL' || kep?.classification === 'LCL_PICKUP')
    && blocking.every((row) => row.classification === 'LCL' || row.classification === 'LCL_PICKUP')) {
    blocking = [];
  }
  if (blocking.some((row) => args.truckId != null && row.truckId === args.truckId)) {
    // SIL-638 (id 742) TC2 đợt 2 (QA 01/11) — the classification-mismatch
    // refusal answers BEFORE the generic "trùng lịch" copy: the holder on
    // this tractor is a DECLARED pair leg (Kẹp/Kết hợp) while the leg being
    // issued is a plain ĐƠN. The DOC's fix is the declaration, not the
    // schedule — the message names it ("Cần cả 2 cont cùng khai báo KẸP mới
    // cho đi chung xe"). Fires only on the TRUCK conflict (the "chung xe"
    // shape); trailer/driver-only conflicts keep the generic copy.
    const mismatchRow = blocking.find((row) =>
      args.truckId != null
      && row.truckId === args.truckId
      && classificationMismatchShareBlockMessage(kep?.classification ?? null, row.classification) != null);
    if (mismatchRow) {
      throw new ApiError(409, CLASSIFICATION_MISMATCH_SHARE_BLOCK_MESSAGE);
    }
    throw new ApiError(409, 'Xe đầu kéo đã bị trùng lịch kế hoạch.');
  }
  if (blocking.some((row) => args.trailerId != null && row.trailerId === args.trailerId)) {
    throw new ApiError(409, 'Rơ-moóc đã bị trùng lịch kế hoạch.');
  }
  if (blocking.some((row) => args.driverId != null && row.driverId === args.driverId)) {
    throw new ApiError(409, 'Tài xế đã bị trùng lịch kế hoạch.');
  }
  // Rig-slot law (QA 26/11): a COMPLETED trip still occupies its staged rig
  // slot, and assigning another lot onto that slot is a real double-booking —
  // the first attempt refuses with the RIG_OVERLAP_FINISHED_TRIP warn.
  // Owner ruling 10/12/2026 caps that slot at the holder's ACTUAL run
  // (least(plannedEnd, completedAt)): early completion frees the remainder of
  // the staged window; late completion never widens it. SIL-1539 (KB Ch.4
  // §4.1.6, owner 11/12/2026): the refusal rides the family's warn-once
  // contract again — the copy explains the collision and ends in 'Vẫn lưu?',
  // and the confirmed retry (rigOverlapCompletedConfirmed, the arm every
  // caller of this gate already speaks) proceeds. The historical note: the
  // first warn-once cut of this tier dead-ended because the gate ignored the
  // confirm flag on the retry, so it was hardened into a block; SIL-1539
  // rules the block wrong (the dispatcher must be able to override an
  // ESTIMATE-derived collision) and the flag is honored now. DSP-03 retest
  // 29/11 — the scan still runs BEFORE every 'Vẫn lưu?' invite below (a
  // mixed warn-tier holder AND a staged finished trip answers with this
  // tier's single invite first; the confirmed retry passes it AND the other
  // confirmable gates and lands). The warn names its blockers through the
  // family's line law (DSP-03 — no record-less copy). A finished overlap
  // that matches by DRIVER only (different truck, same driver, provable
  // window) keeps the confirmable warn-once contract — the rig-slot law owns
  // the truck/trailer identity, not the driver's multi-trip day.
  {
    const completedConflicts = await tx.select({
      id: s.trips.id,
      code: s.trips.tripCode,
      truckId: s.trips.truckId,
      trailerId: s.trips.trailerId,
      plannedStartAt: s.trips.plannedStartAt,
      plannedEndAt: s.trips.plannedEndAt,
      shipmentId: s.shipmentFulfillments.shipmentId,
      shipmentCode: s.shipments.shipmentCode,
      blNumber: s.shipments.blNumber,
      bookingRef: s.shipments.bookingRef,
      customerName: operationalName(s.customers.shortName, s.customers.name),
    })
      .from(s.trips)
      .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
      .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
      .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
      .where(and(
        or(...predicates)!,
        isNull(s.trips.deletedAt),
        eq(s.trips.status, TripStatus.COMPLETED),
        isNotNull(s.trips.plannedStartAt),
        lt(s.trips.plannedStartAt, args.plannedEndAt),
        // Owner ruling 10/12/2026 — same actual-run cap as tripClaimEndSql:
        // an early-completed holder stops blocking at completedAt, so the
        // remainder of its staged window is issuable again.
        sql`coalesce(least(${s.trips.plannedEndAt}, ${s.trips.completedAt}), ${s.trips.plannedStartAt} + interval '8 hours') > ${args.plannedStartAt.toISOString()}::timestamptz`,
      ));
    const rigSlotRows = completedConflicts.filter((row) =>
      (args.truckId != null && row.truckId === args.truckId)
      || (args.trailerId != null && row.trailerId === args.trailerId));
    if (rigSlotRows.length > 0 && args.rigOverlapCompletedConfirmed !== true) {
      throw new ApiError(409,
        finishedTripSlotWarnMessage(rigSlotRows.length, null, tripConflictRefs(rigSlotRows)),
        undefined,
        { code: RIG_OVERLAP_FINISHED_TRIP_CODE });
    }
    const driverOnlyFinished = completedConflicts.filter((row) => !rigSlotRows.includes(row));
    if (driverOnlyFinished.length > 0 && args.rigOverlapCompletedConfirmed !== true) {
      throw new ApiError(409,
        `Có ${driverOnlyFinished.length} chuyến đã hoàn thành trùng khung giờ phân công này${rigConflictRefsClause([], tripConflictRefs(driverOnlyFinished))}. Vẫn lưu?`,
        undefined,
        { code: 'RIG_OVERLAP_COMPLETED' });
    }
  }
  if (sameLotBlocking.length > 0 && args.rigOverlapCompletedConfirmed !== true) {
    // DSP-03 — the same-lot warn names each conflicting line (Bill/khách/
    // ngày-giờ, gộp trùng) under the verbatim opener, never the record-less toast.
    const sameLotRows = sameLotBlocking.flatMap((row) => (row.shipmentId == null ? [] : [{
      shipmentId: row.shipmentId,
      shipmentCode: row.shipmentCode,
      blNumber: row.blNumber,
      bookingRef: row.bookingRef,
      slotAt: row.plannedStartAt,
      slotEndAt: row.plannedEndAt,
      customerName: row.customerName,
    }]));
    throw new ApiError(
      409,
      sameLotRigConflictWarnMessage('Xe đầu kéo', sameLotRows),
      undefined,
      { code: 'RIG_OVERLAP_COMPLETED' },
    );
  }
  // dis-03 (card 211026131857): the mixed-declaration kẹp candidate carved
  // above — warn once with the family's confirm contract; the confirmed retry
  // proceeds and the dispatcher can pair/reclassify the legs afterwards.
  if (kepCandidateWarn && args.rigOverlapCompletedConfirmed !== true) {
    // SIL-638 TC2 — the reverse direction keeps its confirmable tier but
    // carries the DOC's wording (MIXED_DECLARATION_KEP_WARN_MESSAGE), not the
    // generic "đã được gán cho lô/tác vụ khác" copy.
    throw new ApiError(
      409,
      MIXED_DECLARATION_KEP_WARN_MESSAGE,
      undefined,
      { code: 'RIG_OVERLAP_COMPLETED' },
    );
  }
  // SIL-1079 — the clamp-forming precursor carved above warns once with the
  // same contract; the dispatcher's 'Vẫn lưu?' answer rides the retry
  // (rigOverlapCompletedConfirmed, the arm useIssueOrder already speaks) and
  // the second leg issues, so POST /trips/pairs finally has both trips.
  if (kepFormingWarn && args.rigOverlapCompletedConfirmed !== true) {
    // SIL-1351 (KB Ch.3 §3.3.4) — the warn names the holder rig's identity:
    // đầu xe, moóc, tài xế and the chuyến + lô already running it. The
    // identity-less constant stays the fallback for an unreadable holder row.
    const holderClaim = kepFormingHolderTripId != null
      ? await loadRigHolderClaim(tx, kepFormingHolderTripId)
      : null;
    throw new ApiError(
      409,
      holderClaim != null
        ? kepFormingOverlapWarnMessage(holderClaim)
        : KEP_FORMING_OVERLAP_WARN_MESSAGE,
      undefined,
      { code: 'RIG_OVERLAP_COMPLETED' },
    );
  }

  if (args.rigOverlapCompletedConfirmed !== true) {
    // Third verify-fail (FB-038/072): every scan above needs a staged start on
    // the holder, so a same-day COMPLETED trip carrying only its departure day
    // (the shape of most COMPLETED trips) stayed invisible and the reassign saved with no
    // warning. Such a holder claims its whole departure day — weak evidence, so
    // it warns once and the confirmed retry proceeds (rig identity only: the
    // driver's multi-trip day is deliberately not nagged here).
    const dayClaims = await countDateOnlyTripClaims(tx, {
      predicates: [
        ...(args.truckId != null ? [eq(s.trips.truckId, args.truckId)] : []),
        ...(args.trailerId != null ? [eq(s.trips.trailerId, args.trailerId)] : []),
      ],
      windowStart: args.plannedStartAt,
      windowEnd: args.plannedEndAt,
      excludeTripId: args.tripId,
    });
    if (dayClaims > 0) {
      throw new ApiError(409,
        `Xe đã có ${dayClaims} chuyến khác (chưa có giờ cụ thể) trong ngày phân công này. Vẫn lưu?`,
        undefined,
        { code: 'RIG_OVERLAP_COMPLETED' });
    }
    // SIL-638 TC1 round 3 (QA 03/11 — "gate dropout persists"): the ISSUE path
    // had no busy-rig tier at all. The plan save warns on an IN_TRANSIT holder
    // (busyDayClaimOverlaps law, 02/11) but the Phát lệnh dialog issued
    // straight onto a rig that is literally out working — QA's 18:00 order
    // left the lot with a 201 while the ca-sáng leg ran IN_TRANSIT. Same DOC
    // message + confirmable contract, same whole-business-day claim. Carved
    // like the arrangements above: the issuing trip's own ACTIVE Kẹp pair
    // partner and its Ghép-trả-ĐV cost-group siblings are the deliberate
    // overlap, never a foreign busy claim (a same-lot leg stays in scope —
    // TC1's own repro is Cont A running while Cont C of the same lot tries to
    // claim the tractor).
    if (args.truckId != null) {
      const busyTrips = await tx.select({
        id: s.trips.id,
        code: s.trips.tripCode,
        plannedStartAt: s.trips.plannedStartAt,
        plannedEndAt: s.trips.plannedEndAt,
        departureDate: s.trips.departureDate,
        plate: s.trucks.licensePlate,
        pairStatus: s.tripPairs.status,
        pairKind: s.tripPairs.pairKind,
        pairFirstTripId: s.tripPairs.firstTripId,
        pairSecondTripId: s.tripPairs.secondTripId,
        holderCostGroupId: s.shipments.costGroupId,
        shipmentId: s.shipmentFulfillments.shipmentId,
        shipmentCode: s.shipments.shipmentCode,
        blNumber: s.shipments.blNumber,
        bookingRef: s.shipments.bookingRef,
        customerName: operationalName(s.customers.shortName, s.customers.name),
      }).from(s.trips)
        .innerJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
        .leftJoin(s.tripPairs, eq(s.tripPairs.id, s.trips.activeTripPairId))
        .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
        .leftJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
        .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
        .where(and(
          eq(s.trips.truckId, args.truckId),
          eq(s.trips.status, TripStatus.IN_TRANSIT),
          isNull(s.trips.deletedAt),
          args.tripId != null ? ne(s.trips.id, args.tripId) : undefined,
          or(
            sql`((${s.trips.plannedStartAt} at time zone 'UTC' at time zone 'Asia/Ho_Chi_Minh')::date) between ((${args.plannedStartAt.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date) and ((${args.plannedEndAt.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date)`,
            sql`((${s.trips.departureDate})::date) between ((${args.plannedStartAt.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date) and ((${args.plannedEndAt.toISOString()}::timestamptz at time zone 'Asia/Ho_Chi_Minh')::date)`,
          )!,
        ));
      const isOwnPairPartner = (trip: typeof busyTrips[number]) =>
        trip.pairStatus === 'ACTIVE' && trip.pairKind === 'KEP'
        && args.tripId != null
        && (trip.pairFirstTripId === args.tripId || trip.pairSecondTripId === args.tripId);
      const isCostGroupSibling = (trip: typeof busyTrips[number]) =>
        args.costGroupId != null && trip.holderCostGroupId != null
        && trip.holderCostGroupId === args.costGroupId;
      const foreignBusy = busyTrips.filter((trip) => !isOwnPairPartner(trip) && !isCostGroupSibling(trip));
      // DSP-03 retest 29/11 — the issue-path busy warn lists the holding
      // trips through the same line law (Bill/Booking · khách · ngày-giờ).
      const overlappingBusy = foreignBusy.filter((trip) => {
        const holderStart = trip.plannedStartAt
          ?? (trip.departureDate ? new Date(`${trip.departureDate}T00:00:00+07:00`) : null);
        return holderStart != null && busyDayClaimOverlaps(holderStart, args.plannedStartAt, args.plannedEndAt);
      });
      if (overlappingBusy.length > 0) {
        throw new ApiError(409,
          busyRigWarnMessage(foreignBusy[0]?.plate ?? '', [], tripConflictRefs(overlappingBusy)),
          undefined,
          { code: 'RIG_OVERLAP_COMPLETED' });
      }
    }
  }
}
