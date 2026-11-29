import {
  type CreateTripPairInput,
  TripStatus,
  type TripPairKind,
  type TripPairRecord,
  type TripPairSummary,
} from '@tingting/shared';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { db } from '../db';
import { runInTx } from '../lib/tx';
import * as s from '../db/schema';
import { applyTripPatch } from './trip-composite.service';
import { ApiError } from '../errors';
import {
  backhaulTollDeductionForSecond,
  combinedContainerSizeBlockMessage,
  containerNumberToInherit,
  declaredCombinedPairCarve,
  kepContainerSizeBlockMessage,
  KEP_WEIGHT_WARNING_MESSAGE,
  kepPairWeightVerdict,
  pairClassificationForKind,
} from './trip-pair-rules.service';
import {
  breakTripPairOnCancellation,
  breakTripPairOnLateCompletion,
  buildTripPairSnapshot,
  canonicalizePairingLocation,
  type TripPairBreakReason,
  type TripPairSnapshot,
} from './trip-pairing.service';
import { resolveCanonicalLocationsForTrips, type Tx } from './trip-shared';
import { assertShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { getPairSalarySettingsFrom, pairSurchargeFor } from './pair-salary-settings.service';
import { lockTripFinancialAuthority, TRIP_FINANCIAL_AUTHORITY_LOCK_NAMESPACE } from './trip-financial-authority-lock.service';
import { refreshExpenseTripCosts } from './expense-trip-cost.service';

interface TripRowForPairing {
  id: number;
  tripCode: string | null;
  version: number;
  status: string | null;
  departureDate: string;
  routeId: number;
  /** SIL-1020 (K3.40) — the leg's fulfillment row; the pair stamps its
   *  dispatch_classification so every screen's PHÂN LOẠI follows the pair. */
  fulfillmentId: number | null;
  plannedStartAt: Date | null;
  plannedEndAt: Date | null;
  canonicalOrigin: string | null;
  canonicalDestination: string | null;
  cargoWeightKg: string | null;
  vehicleCapacityKg: string | null;
  activeTripPairId: number | null;
  activeTripPairOrder: number | null;
  truckId: number | null;
  driverId: number | null;
  carrierType: string;
  revenue: string | null;
  totalCost: string | null;
  grossProfit: string | null;
  driverSalary: string | null;
  tollsStations: number;
  tollPerStationApplied: string | null;
  tollDeduction: string | null;
  tollCost: string | null;
  reconciledTollCost: string | null;
  routeDistanceKm?: number | null;
}

type PairDraftInput = CreateTripPairInput['firstTrip'];

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

function toDbDate(value: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiError(400, 'Thời gian kế hoạch không hợp lệ');
  }
  return parsed;
}

function toNumber(value: string | number | null | undefined): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toText(value: string | number | null | undefined): string | null {
  if (value == null) return null;
  return String(value);
}

/**
 * SIL-638 (id 742) TC3/TC7 — the pair's VETC toll-dedup and pair-salary math
 * live as pure laws in trip-pair-rules.service (unit-pinned there); this
 * service wires them into the pairing transaction.
 */

function firstBlockingMessage(code: string): string {
  switch (code) {
    case 'SAME_TRIP':
      return 'Không thể ghép một chuyến với chính nó';
    case 'MISSING_PLANNED_WINDOW':
      return 'Cần nhập đủ giờ bắt đầu và kết thúc kế hoạch cho cả hai chuyến';
    case 'INVALID_PLANNED_WINDOW':
      return 'Giờ kết thúc phải sau giờ bắt đầu cho cả hai chuyến';
    case 'MISSING_LOCATION':
      return 'Cần nhập đủ điểm đi và điểm đến cho cả hai chuyến';
    case 'MISSING_CAPACITY':
      return 'Thiếu thông tin tải trọng xe';
    case 'MISSING_CARGO_WEIGHT':
      return 'Thiếu thông tin trọng lượng hàng';
    case 'OVERLOAD':
      return 'Trọng lượng hàng vượt quá tải trọng xe';
    case 'OVERLAP':
      return 'Hai chuyến bị chồng thời gian';
    case 'IMPOSSIBLE_REPOSITION':
      return 'Không xác định được quãng đường xe rỗng giữa hai chuyến';
    case 'INSUFFICIENT_TRAVEL_BUFFER':
      return 'Không đủ thời gian di chuyển xe rỗng giữa hai chuyến';
    default:
      return 'Không thể ghép hai chuyến này';
  }
}

function assertExpectedVersion(
  trip: TripRowForPairing,
  expectedVersion: number | undefined,
) {
  if (expectedVersion !== undefined && trip.version !== expectedVersion) {
    throw new ApiError(409, 'Dữ liệu chuyến đi đã bị thay đổi. Vui lòng tải lại trang.');
  }
}

function assertMatchingNumberField(
  tripLabel: string,
  fieldLabel: string,
  supplied: number,
  authoritative: string | number | null | undefined,
) {
  const authoritativeNumber = toNumber(authoritative);
  if (authoritativeNumber == null) return;
  if (Math.abs(supplied - authoritativeNumber) > 0.001) {
    throw new ApiError(422, `${tripLabel}: ${fieldLabel} không khớp dữ liệu chuyến hiện tại. Vui lòng tải lại trang.`);
  }
}

function assertMatchingDateField(
  tripLabel: string,
  fieldLabel: string,
  supplied: string,
  authoritative: Date | null,
) {
  if (!authoritative) return;
  const suppliedMs = toDbDate(supplied).getTime();
  if (suppliedMs !== authoritative.getTime()) {
    throw new ApiError(422, `${tripLabel}: ${fieldLabel} không khớp dữ liệu chuyến hiện tại. Vui lòng tải lại trang.`);
  }
}

function assertMatchingLocationField(
  tripLabel: string,
  fieldLabel: string,
  supplied: string,
  authoritative: string | null,
) {
  if (!authoritative) return;
  if (canonicalizePairingLocation(supplied) !== canonicalizePairingLocation(authoritative)) {
    throw new ApiError(422, `${tripLabel}: ${fieldLabel} không khớp dữ liệu chuyến hiện tại. Vui lòng tải lại trang.`);
  }
}

function assertTripDraftMatchesAuthority(
  tripLabel: string,
  supplied: PairDraftInput,
  authoritative: TripRowForPairing,
) {
  assertMatchingDateField(tripLabel, 'Giờ bắt đầu kế hoạch', supplied.plannedStartAt, authoritative.plannedStartAt);
  assertMatchingDateField(tripLabel, 'Giờ kết thúc kế hoạch', supplied.plannedEndAt, authoritative.plannedEndAt);
  assertMatchingLocationField(tripLabel, 'Điểm đi', supplied.canonicalOrigin, authoritative.canonicalOrigin);
  assertMatchingLocationField(tripLabel, 'Điểm đến', supplied.canonicalDestination, authoritative.canonicalDestination);
  assertMatchingNumberField(tripLabel, 'Trọng lượng hàng', Number(supplied.cargoWeightKg), authoritative.cargoWeightKg);
  assertMatchingNumberField(tripLabel, 'Tải trọng xe', Number(supplied.vehicleCapacityKg), authoritative.vehicleCapacityKg);
}

function assertPairableTrips(first: TripRowForPairing, second: TripRowForPairing, kind: TripPairKind) {
  if (first.carrierType !== 'OWN' || second.carrierType !== 'OWN') {
    // SIL-635 ruling (31/10): same-direction pairs are valid — the copy must
    // not imply an opposite-direction requirement ("ghép 2 chiều" wording).
    throw new ApiError(422, 'Chỉ có thể ghép cặp cho chuyến xe nội bộ');
  }
  if (!first.truckId || !second.truckId || first.truckId !== second.truckId) {
    throw new ApiError(422, kind === 'KEP'
      ? 'Không đủ điều kiện kẹp hàng: hai lệnh phải dùng cùng một biển số xe.'
      : 'Hai chuyến phải dùng cùng một xe để ghép cặp');
  }
  if (!first.driverId || !second.driverId || first.driverId !== second.driverId) {
    throw new ApiError(422, kind === 'KEP'
      ? 'Không đủ điều kiện kẹp hàng: hai lệnh phải dùng cùng một tài xế.'
      : 'Hai chuyến phải dùng cùng một lái xe để ghép cặp');
  }
  if (first.activeTripPairId || second.activeTripPairId) {
    throw new ApiError(409, 'Một trong hai chuyến đã nằm trong cặp điều vận khác');
  }
  if (first.status === TripStatus.CANCELED || second.status === TripStatus.CANCELED) {
    throw new ApiError(409, 'Không thể ghép chuyến đã hủy');
  }
  if (first.status === TripStatus.COMPLETED || second.status === TripStatus.COMPLETED) {
    throw new ApiError(409, 'Không thể ghép chuyến đã hoàn thành');
  }
  if (second.status === TripStatus.COMPLETED) {
    throw new ApiError(409, 'Chuyến thứ hai đã hoàn thành nên không thể ghép tiếp');
  }
}

function toPairSnapshot(row: {
  firstTripId: number;
  secondTripId: number;
  emptyDistanceKm: string | null;
  combinedEfficiencyPercent: string | null;
  actualGapMinutes: number | null;
  requiredGapMinutes: number | null;
}): TripPairSnapshot {
  return {
    firstTripId: row.firstTripId,
    secondTripId: row.secondTripId,
    emptyDistanceKm: toNumber(row.emptyDistanceKm),
    combinedEfficiencyPercent: toNumber(row.combinedEfficiencyPercent),
    actualGapMinutes: row.actualGapMinutes,
    requiredGapMinutes: row.requiredGapMinutes,
  };
}

function serializePairRecord(row: {
  id: number;
  status: string;
  pairKind: string;
  firstTripId: number;
  secondTripId: number;
  emptyDistanceKm: string | null;
  combinedEfficiencyPercent: string | null;
  requiredGapMinutes: number | null;
  actualGapMinutes: number | null;
  breakReason: string | null;
  survivingTripId: number | null;
  lateByMinutes: number | null;
  createdBy: number | null;
  brokenBy: number | null;
  brokenAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): TripPairRecord {
  return {
    id: row.id,
    status: row.status as TripPairRecord['status'],
    pairKind: row.pairKind as TripPairRecord['pairKind'],
    firstTripId: row.firstTripId,
    secondTripId: row.secondTripId,
    emptyDistanceKm: toText(row.emptyDistanceKm),
    combinedEfficiencyPercent: toText(row.combinedEfficiencyPercent),
    requiredGapMinutes: row.requiredGapMinutes,
    actualGapMinutes: row.actualGapMinutes,
    breakReason: row.breakReason as TripPairRecord['breakReason'],
    survivingTripId: row.survivingTripId,
    lateByMinutes: row.lateByMinutes,
    createdBy: row.createdBy,
    brokenBy: row.brokenBy,
    brokenAt: toIso(row.brokenAt),
    createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) ?? new Date().toISOString(),
  };
}

async function loadTripsForPairing(tx: Tx, tripIds: [number, number]) {
  // Trips-split: revenue/toll-cost block reads from the financial sidecar and
  // carrierType from the carrier sidecar; the row lock stays on trips only
  // (`of`), matching the pre-split lock footprint.
  const rows = await tx.select({
    id: s.trips.id,
    tripCode: s.trips.tripCode,
    version: s.trips.version,
    status: s.trips.status,
    departureDate: s.trips.departureDate,
    routeId: s.trips.routeId,
    fulfillmentId: s.trips.fulfillmentId,
    plannedStartAt: s.trips.plannedStartAt,
    plannedEndAt: s.trips.plannedEndAt,
    canonicalOrigin: s.trips.canonicalOrigin,
    canonicalDestination: s.trips.canonicalDestination,
    cargoWeightKg: s.trips.cargoWeightKg,
    vehicleCapacityKg: s.trips.vehicleCapacityKg,
    activeTripPairId: s.trips.activeTripPairId,
    activeTripPairOrder: s.trips.activeTripPairOrder,
    truckId: s.trips.truckId,
    driverId: s.trips.driverId,
    carrierType: s.tripCarrierInfo.carrierType,
    revenue: s.tripFinancialState.revenue,
    totalCost: s.tripFinancialState.totalCost,
    grossProfit: s.tripFinancialState.grossProfit,
    driverSalary: s.tripFinancialState.driverSalary,
    tollsStations: s.trips.tollsStations,
    tollPerStationApplied: s.tripFinancialState.tollPerStationApplied,
    tollDeduction: s.tripFinancialState.tollDeduction,
    tollCost: s.tripFinancialState.tollCost,
    reconciledTollCost: s.tripFinancialState.reconciledTollCost,
  }).from(s.trips)
    .leftJoin(s.tripFinancialState, eq(s.tripFinancialState.tripId, s.trips.id))
    .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
    .where(and(inArray(s.trips.id, tripIds), isNull(s.trips.deletedAt)))
    .orderBy(s.trips.id)
    .for('update', { of: [s.trips] });

  if (rows.length !== 2) {
    throw new ApiError(404, 'Không tìm thấy đủ hai chuyến để ghép');
  }

  const containerWeights = await tx.select({
    tripId: s.tripContainers.tripId,
    cargoWeightKg: sql<string | null>`
      case
        when count(${s.tripContainers.cargoWeightKg}) > 0
          then sum(${s.tripContainers.cargoWeightKg})::text
        else null
      end
    `,
  }).from(s.tripContainers)
    .where(inArray(s.tripContainers.tripId, tripIds))
    .groupBy(s.tripContainers.tripId);

  const containerWeightByTripId = new Map(
    containerWeights.map((row) => [row.tripId, row.cargoWeightKg]),
  );
  const byId = new Map(rows.map((row) => [row.id, {
    ...row,
    cargoWeightKg: row.cargoWeightKg ?? containerWeightByTripId.get(row.id) ?? null,
  }]));
  // Card 353: trips issued before the canonical-location write landed keep
  // NULL canonical columns (staging census trips 131-134) — coalesce from the
  // source container so the pair authority, snapshot and write-back see the
  // same locations the FE draft (getTripById) carries.
  if (tripIds.some((tripId) => {
    const row = byId.get(tripId);
    return row == null || row.canonicalOrigin == null || row.canonicalDestination == null;
  })) {
    const fallbacks = await resolveCanonicalLocationsForTrips(tx, tripIds);
    for (const tripId of tripIds) {
      const row = byId.get(tripId);
      const fallback = fallbacks.get(tripId);
      if (!row) continue;
      row.canonicalOrigin = row.canonicalOrigin ?? fallback?.origin ?? null;
      row.canonicalDestination = row.canonicalDestination ?? fallback?.destination ?? null;
    }
  }
  return {
    first: byId.get(tripIds[0]) as TripRowForPairing,
    second: byId.get(tripIds[1]) as TripRowForPairing,
  };
}

async function loadRouteDistances(
  executor: Tx | typeof db,
  routeIds: number[],
) {
  if (routeIds.length === 0) return new Map<number, number | null>();
  const rows = await executor.select({
    id: s.routes.id,
    distanceKm: s.routes.distanceKm,
  }).from(s.routes).where(inArray(s.routes.id, routeIds));
  return new Map(rows.map((row) => [row.id, row.distanceKm]));
}

interface PairingContainerInfo {
  containerNumber: string | null;
  containerTypeCode: string | null;
}

/**
 * Each pairing kind has container-level rules: KEP requires two 20' shells
 * (one mooc = 2 × 20' slots); KET_HOP requires the SAME shell across both
 * orders when both sides already carry a number — at dispatch stage a lô may
 * legitimately not have its vỏ yet (PRD: skip then, CUS bổ sung sau).
 * Resolves each trip's container from tripContainers first, then falls back
 * to the fulfillment's shipment container (fulfillment-built trips snapshot
 * into tripContainers, but the fulfillment link alone is authoritative too).
 * First row per trip wins (1 trip = 1 container; deterministic by lowest id).
 */
async function loadPairingContainerInfo(
  tx: Tx,
  tripIds: [number, number],
): Promise<[PairingContainerInfo | null, PairingContainerInfo | null]> {
  const byTrip = new Map<number, PairingContainerInfo>();
  const tripRows = await tx.select({
    tripId: s.tripContainers.tripId,
    containerNumber: s.tripContainers.containerNumber,
    containerTypeCode: s.containerTypes.code,
  }).from(s.tripContainers)
    .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.tripContainers.containerTypeId))
    .where(inArray(s.tripContainers.tripId, tripIds))
    .orderBy(asc(s.tripContainers.id));
  for (const row of tripRows) {
    if (!byTrip.has(row.tripId)) {
      byTrip.set(row.tripId, {
        containerNumber: row.containerNumber,
        containerTypeCode: row.containerTypeCode ?? null,
      });
    }
  }

  const missing = tripIds.filter((tripId) => !byTrip.has(tripId));
  if (missing.length > 0) {
    const fulfillmentRows = await tx.select({
      tripId: s.trips.id,
      containerNumber: s.shipmentContainers.containerNumber,
      containerTypeCode: s.containerTypes.code,
    }).from(s.trips)
      .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
      .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.shipmentFulfillments.shipmentContainerId))
      .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
      .where(inArray(s.trips.id, missing))
      .orderBy(asc(s.shipmentFulfillments.id));
    for (const row of fulfillmentRows) {
      if (!byTrip.has(row.tripId)) {
        byTrip.set(row.tripId, {
          containerNumber: row.containerNumber,
          containerTypeCode: row.containerTypeCode ?? null,
        });
      }
    }
  }

  return [byTrip.get(tripIds[0]) ?? null, byTrip.get(tripIds[1]) ?? null];
}

/**
 * The lot's own container number behind a trip's fulfillment (the
 * shipment_containers row CUS maintains). TC7(2) review fix: the pairing
 * loader reads trip_containers first even when its number is blank, so a
 * number CUS filled after issue would be invisible to the inheritance
 * decision — this fallback recovers exactly that shape (null when the lot
 * row is blank or the trip has no fulfillment link).
 */
async function lotContainerNumberForTrip(tx: Tx, tripId: number): Promise<string | null> {
  const [linked] = await tx.select({ containerNumber: s.shipmentContainers.containerNumber })
    .from(s.trips)
    .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.shipmentFulfillments.shipmentContainerId))
    .where(eq(s.trips.id, tripId))
    .limit(1);
  return linked?.containerNumber ?? null;
}

/**
 * SIL-638 (id 742) TC7(2) — write Lệnh 1's inherited shell number onto
 * Lệnh 2's blank container-number surfaces: the trip's trip_containers
 * snapshot rows first, then the fulfillment's shipment container row (the
 * lot's own container, which the CUS detail view reads). Only blank values
 * are stamped — an existing number is never overwritten.
 */
async function inheritContainerNumberOnSecondTrip(tx: Tx, secondTripId: number, containerNumber: string) {
  const blankNumber = or(
    isNull(s.tripContainers.containerNumber),
    eq(s.tripContainers.containerNumber, ''),
  );
  await tx.update(s.tripContainers)
    .set({ containerNumber, updatedAt: new Date() })
    .where(and(eq(s.tripContainers.tripId, secondTripId), blankNumber));
  const [linked] = await tx.select({ shipmentContainerId: s.shipmentFulfillments.shipmentContainerId })
    .from(s.trips)
    .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .where(eq(s.trips.id, secondTripId))
    .limit(1);
  if (linked?.shipmentContainerId == null) return;
  await tx.update(s.shipmentContainers)
    .set({ containerNumber, updatedAt: new Date() })
    .where(and(
      eq(s.shipmentContainers.id, linked.shipmentContainerId),
      or(
        isNull(s.shipmentContainers.containerNumber),
        eq(s.shipmentContainers.containerNumber, ''),
      ),
    ));
}

export async function createTripPair(
  input: CreateTripPairInput,
  actorId: number,
  transaction?: Tx,
): Promise<TripPairRecord> {
  return runInTx(transaction, (tx) => createTripPairCoreInTx(tx, {
    firstTripId: input.firstTripId,
    secondTripId: input.secondTripId,
    kind: input.pairKind ?? 'KET_HOP',
    actorId,
    firstDraft: input.firstTrip,
    secondDraft: input.secondTrip,
  }));
}

/**
 * SIL-1021 (KB Ch.3 §3.5 K3.50) — Hủy ghép: a created Kẹp/Kết hợp pair must
 * be unpairable. The deliberate relation is undone, both legs survive with
 * their own schedules (no re-assignment needed), and the pair's economics
 * roll back exactly what pairing changed: the second trip's netted VETC toll
 * is restored, the stashed standard wage returns (lương), and — SIL-1020 —
 * both fulfillments' PHÂN LOẠI return to Đơn. Retry safety: an already
 * broken pair answers the deterministic 409 below, never a second break.
 */
export async function unpairTripPair(
  pairId: number,
  actorId: number,
  transaction?: Tx,
): Promise<TripPairRecord> {
  return runInTx(transaction, (tx) => unpairTripPairInTx(tx, pairId, actorId));
}

async function unpairTripPairInTx(tx: Tx, pairId: number, actorId: number): Promise<TripPairRecord> {
  const [pair] = await tx.select({
    id: s.tripPairs.id,
    status: s.tripPairs.status,
    pairKind: s.tripPairs.pairKind,
    firstTripId: s.tripPairs.firstTripId,
    secondTripId: s.tripPairs.secondTripId,
    secondSalaryStash: s.tripPairs.secondSalaryStash,
    actualGapMinutes: s.tripPairs.actualGapMinutes,
  }).from(s.tripPairs).where(eq(s.tripPairs.id, pairId)).limit(1).for('update');
  if (pair == null) {
    throw new ApiError(404, 'Không tìm thấy cặp ghép');
  }
  // K3.50 "thử lại không nhân đôi": a second unpair on the same pair is a
  // deterministic refusal, not a second break (double toll/salary restore).
  if (pair.status !== 'ACTIVE') {
    throw new ApiError(409, 'Cặp ghép này đã được gỡ trước đó.');
  }
  // Deterministic finance (SIL-1021 r29): a terminal leg's figures only change
  // through governed corrections. The toll restore rewrites the survivor's
  // tollDeduction/tollCost/totalCost/grossProfit with no COMPLETED guard of
  // its own, so an unpair against a COMPLETED leg would half-revert finished
  // economics; a CANCELED leg is zeroed by its own flow. The
  // cancellation/late-completion paths break their own pair, so an ACTIVE
  // pair holding a terminal leg refuses the unpair outright — a governed
  // terminal-unpair is product scope, not this lane's.
  const legRows = await tx.select({ id: s.trips.id, status: s.trips.status })
    .from(s.trips)
    .where(inArray(s.trips.id, [pair.firstTripId, pair.secondTripId]));
  const terminalLeg = legRows.find(
    (leg) => leg.status === TripStatus.COMPLETED || leg.status === TripStatus.CANCELED,
  );
  if (terminalLeg) {
    throw new ApiError(409, terminalLeg.status === TripStatus.COMPLETED
      ? 'Không thể gỡ cặp ghép khi chuyến đã hoàn thành — dùng điều chỉnh có kiểm soát.'
      : 'Không thể gỡ cặp ghép khi chuyến đã hủy — dùng điều chỉnh có kiểm soát.');
  }
  // Same accounting-lock posture as createTripPair: the break rewrites the
  // pair's cước/lương block, so a lot locked by kế toán must refuse first.
  const tripReferences = await tx.select({ shipmentId: s.trips.shipmentId })
    .from(s.trips)
    .where(and(inArray(s.trips.id, [pair.firstTripId, pair.secondTripId]), isNull(s.trips.deletedAt)));
  const shipmentIds = [...new Set(tripReferences
    .map((trip) => trip.shipmentId)
    .filter((id): id is number => id != null))].sort((a, b) => a - b);
  for (const shipmentId of shipmentIds) {
    await assertShipmentAccountingUnlocked(tx, shipmentId);
  }
  // Both legs survive an unpair. The toll restore targets the second trip —
  // pairing netted ITS VETC toll — so it rides `survivingTripId`; the salary
  // stash restore is skipped only for a canceled second leg, which does not
  // apply here.
  await breakPersistedTripPair(tx, {
    pairId: pair.id,
    breakReason: 'UNPAIRED',
    survivingTripId: pair.secondTripId,
    lateByMinutes: null,
    actualGapMinutes: pair.actualGapMinutes ?? null,
    actorId,
    firstTripId: pair.firstTripId,
    secondTripId: pair.secondTripId,
    secondSalaryStash: pair.secondSalaryStash != null ? Number(pair.secondSalaryStash) : null,
  });
  // K3.50 lịch xe ("KHÔNG để lịch trùng"): the pair ran both legs on ONE rig
  // in the SAME window — legitimate only while the pair is one relation.
  // Once broken, two independent Đơn legs claiming the same rig at the same
  // instant is an unexplained double-booking (round 27 FAIL: trips 597+598
  // kept sharing 15C-167.31 at 08:00 after unpair). End-state law chosen per
  // KB §3.5: TRẢ XE leg 2 — the second leg releases its rig (truck +
  // trailer) and returns to chờ phân công, keeping its OWN appointment
  // times; leg 1 keeps the rig it physically runs with and its schedule
  // untouched. Shifting leg 2's time was rejected: it would fabricate a
  // window nobody scheduled and break the container appointment.
  // SIL-1163 (KB Ch.3 §3.3.5): the DRIVER releases too, and leg 2's
  // fulfillment planned-plate snapshot clears with it. The plan layer
  // (dispatch-detail-plan-rows) reads assignedDriverName from the live
  // trips.driver_id and assignedPlate from the fulfillment snapshot — the
  // vehicle-only release left both showing the returned rig (plate + its
  // driver) on a leg that must read chờ phân công, and the driver stayed
  // booked on both legs in the same window. FB-081's vehicle-only rule
  // governs reassign corrections on an INTACT pair; a Hủy ghép dissolves
  // the arrangement, so nothing of it stays assigned. Live schedules only:
  // a terminal leg (already completed/canceled) holds no rig claim to
  // release — and unpair refuses terminal legs outright.
  const released = await tx.update(s.trips).set({
    truckId: null,
    trailerId: null,
    driverId: null,
    version: sql`${s.trips.version} + 1`,
    updatedAt: new Date(),
  }).where(and(
    eq(s.trips.id, pair.secondTripId),
    inArray(s.trips.status, [TripStatus.CREATED, TripStatus.IN_TRANSIT]),
  )).returning({ fulfillmentId: s.trips.fulfillmentId });
  // SIL-1163 — the dispatch plan cell's plate is the fulfillment snapshot
  // (plannedVehiclePlateNumber), not the live trip: without this reset the
  // grid kept showing the returned plate on leg 2 after the rig release.
  const releasedFulfillmentId = released[0]?.fulfillmentId ?? null;
  if (releasedFulfillmentId != null) {
    await tx.update(s.shipmentFulfillments).set({
      plannedVehiclePlateNumber: null,
    }).where(eq(s.shipmentFulfillments.id, releasedFulfillmentId));
  }
  const [updated] = await tx.select({
    id: s.tripPairs.id,
    status: s.tripPairs.status,
    pairKind: s.tripPairs.pairKind,
    firstTripId: s.tripPairs.firstTripId,
    secondTripId: s.tripPairs.secondTripId,
    emptyDistanceKm: s.tripPairs.emptyDistanceKm,
    combinedEfficiencyPercent: s.tripPairs.combinedEfficiencyPercent,
    requiredGapMinutes: s.tripPairs.requiredGapMinutes,
    actualGapMinutes: s.tripPairs.actualGapMinutes,
    breakReason: s.tripPairs.breakReason,
    survivingTripId: s.tripPairs.survivingTripId,
    lateByMinutes: s.tripPairs.lateByMinutes,
    createdBy: s.tripPairs.createdBy,
    brokenBy: s.tripPairs.brokenBy,
    brokenAt: s.tripPairs.brokenAt,
    createdAt: s.tripPairs.createdAt,
    updatedAt: s.tripPairs.updatedAt,
  }).from(s.tripPairs).where(eq(s.tripPairs.id, pairId)).limit(1);
  return serializePairRecord(updated);
}

/** Arguments of the pairing core. `firstDraft`/`secondDraft` carry the
 *  dispatcher's dialog drafts (manual path — the only path since SIL-668
 *  removed the automatic pairing trigger). */
interface CreateTripPairCoreArgs {
  firstTripId: number;
  secondTripId: number;
  kind: TripPairKind;
  actorId: number;
  firstDraft?: PairDraftInput;
  secondDraft?: PairDraftInput;
}

/**
 * The pairing transaction behind the MANUAL pairing dialog (createTripPair —
 * điều vận CHỌN 2 lệnh cont riêng biệt và gán chung 1 xe/tài xế trong cùng 1
 * ngày, customer doc 2026.9.6 Phần 2). Pairing is a manual dispatch action
 * only: SIL-668 removed the automatic pairing trigger at the issue path —
 * creating two qualifying legs on one rig/day must NOT form a pair by
 * itself. Every gate still runs for real here: the DOC size texts (TC6(1)
 * 40' Kẹp block, TC7(1) same-size), the shell-number rule, the snapshot
 * eligibility, the VETC toll dedup, the pair salary and the TC7(2)
 * container-number inheritance.
 */
export async function createTripPairCoreInTx(
  tx: Tx,
  args: CreateTripPairCoreArgs,
): Promise<TripPairRecord & { warnings?: string[] }> {
  const input = { firstTripId: args.firstTripId, secondTripId: args.secondTripId };
  const kind = args.kind;
  const execute = async () => {
    await lockTripFinancialAuthority(tx, [input.firstTripId, input.secondTripId]);
    const tripReferences = await tx.select({ shipmentId: s.trips.shipmentId })
      .from(s.trips)
      .where(and(inArray(s.trips.id, [input.firstTripId, input.secondTripId]), isNull(s.trips.deletedAt)));
    const shipmentIds = [...new Set(tripReferences
      .map((trip) => trip.shipmentId)
      .filter((id): id is number => id != null))].sort((a, b) => a - b);
    for (const shipmentId of shipmentIds) {
      await assertShipmentAccountingUnlocked(tx, shipmentId);
    }
    const locked = await loadTripsForPairing(tx, [input.firstTripId, input.secondTripId]);
    const routeDistances = await loadRouteDistances(tx, [locked.first.routeId, locked.second.routeId]);
    locked.first.routeDistanceKm = routeDistances.get(locked.first.routeId) ?? null;
    locked.second.routeDistanceKm = routeDistances.get(locked.second.routeId) ?? null;
    // Manual-dialog contract, byte-for-byte the pre-refactor sequence:
    // version 1 → version 2 → pairable → draft match 1 → draft match 2 (the
    // error precedence a caller sees must not move). Undefined drafts no-op
    // the version/draft steps.
    assertExpectedVersion(locked.first, args.firstDraft?.expectedVersion);
    assertExpectedVersion(locked.second, args.secondDraft?.expectedVersion);
    assertPairableTrips(locked.first, locked.second, kind);
    if (args.firstDraft) {
      assertTripDraftMatchesAuthority('Chuyến 1', args.firstDraft, locked.first);
    }
    if (args.secondDraft) {
      assertTripDraftMatchesAuthority('Chuyến 2', args.secondDraft, locked.second);
    }

    // Kind-specific container/day rules (LoHangKepKetHop §1, TC-GHEP-002…005;
    // SIL-638 texts come verbatim from the owner DOC logic-hang-kep-kethop).
    const [firstContainer, secondContainer] = await loadPairingContainerInfo(tx, [input.firstTripId, input.secondTripId]);
    if (kind === 'KEP') {
      if (locked.first.departureDate !== locked.second.departureDate) {
        throw new ApiError(422, 'Không đủ điều kiện kẹp hàng: hai lệnh phải khởi hành cùng một ngày.');
      }
      // SIL-638 (id 742) TC6(1): the clamp carries exactly two 20ft boxes — a
      // 40' side (or an unprovable shell) is a HARD block with the DOC text.
      // SIL-1165 (KB Ch.3 §3.3.6 K3.52 + Ch.4 K4.59): the pair-create refusal
      // is a 400 — chặn cứng, không có nhánh lưu tiếp (the issue/assign-time
      // block keeps its own 409; the 2×20' weight path stays the soft
      // warn-once KEP_WEIGHT_WARNING flow below).
      const kepSizeBlock = kepContainerSizeBlockMessage(
        firstContainer?.containerTypeCode ?? null,
        secondContainer?.containerTypeCode ?? null,
      );
      if (kepSizeBlock != null) {
        throw new ApiError(400, kepSizeBlock);
      }
    }
    if (
      kind === 'KET_HOP'
      && firstContainer?.containerNumber?.trim()
      && secondContainer?.containerNumber?.trim()
      && firstContainer.containerNumber.trim() !== secondContainer.containerNumber.trim()
    ) {
      throw new ApiError(422, 'Ghép kết hợp yêu cầu tái sử dụng đúng một vỏ container — hai lệnh đang mang số vỏ khác nhau.');
    }
    // SIL-638 (id 742) TC7(1): kết hợp reuses one shell, so the two legs must
    // be the same container size — same 20' or same 40' both pass (unlike
    // kẹp); a proven mismatch is a hard block with the DOC text. A side with
    // no known size cannot prove a mismatch and stays with the "bổ sung sau"
    // convention (same as the number rule above).
    if (kind === 'KET_HOP') {
      const combinedSizeBlock = combinedContainerSizeBlockMessage(
        firstContainer?.containerTypeCode ?? null,
        secondContainer?.containerTypeCode ?? null,
      );
      if (combinedSizeBlock != null) {
        throw new ApiError(422, combinedSizeBlock);
      }
    }

    // SIL-638 TC7 (QA 31/10) — the declared Kết hợp pair carve: both legs'
    // fulfillments DECLARE COMBINED on one rig (same truck, driver, business
    // day). The declaration is the pair arrangement, so the sequential-only
    // plumbing (OVERLAP / IMPOSSIBLE_REPOSITION / INSUFFICIENT_TRAVEL_BUFFER
    // + the first/second ordering assertion) relaxes exactly like KEP's —
    // otherwise a pair planned on the lot's shared appointment slot could
    // issue both legs but never pair them ("không tạo được pair COMBINED").
    // The same-size gate above is independent owner law and keeps blocking.
    let declaredCombinedCarve = false;
    if (kind === 'KET_HOP') {
      const fulfillmentRows = await tx.select({
        tripId: s.trips.id,
        classification: s.shipmentFulfillments.dispatchClassification,
      })
        .from(s.trips)
        .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
        .where(inArray(s.trips.id, [input.firstTripId, input.secondTripId]));
      const classificationOf = (tripId: number) =>
        fulfillmentRows.find((row) => row.tripId === tripId)?.classification ?? null;
      declaredCombinedCarve = declaredCombinedPairCarve(
        {
          classification: classificationOf(input.firstTripId),
          truckId: locked.first.truckId,
          driverId: locked.first.driverId,
          departureDate: locked.first.departureDate,
        },
        {
          classification: classificationOf(input.secondTripId),
          truckId: locked.second.truckId,
          driverId: locked.second.driverId,
          departureDate: locked.second.departureDate,
        },
      );
    }

    // Card 211026152138 — a rig with NO declared capacity (master-data imports
    // leave Loại Moóc blank, so the issue-time snapshot stays null) no longer
    // dead-ends the pair: the snapshot runs without a capacity (its overload
    // gate needs a declared value to prove anything) and the soft advisory
    // below tells the dispatcher the check was skipped. Two DECLARED but
    // differing capacities stay a data anomaly worth refusing — one mooc
    // cannot carry two different ratings.
    const firstCapacity = toNumber(locked.first.vehicleCapacityKg);
    const secondCapacity = toNumber(locked.second.vehicleCapacityKg);
    const capacityMissing = firstCapacity == null || secondCapacity == null;
    if (!capacityMissing && Math.abs(firstCapacity - secondCapacity) > 0.001) {
      throw new ApiError(422, 'Tải trọng xe phải thống nhất giữa hai chuyến ghép');
    }

    const evaluation = buildTripPairSnapshot(
      {
        tripId: locked.first.id,
        tripCode: locked.first.tripCode,
        plannedStartAt: toIso(locked.first.plannedStartAt),
        plannedEndAt: toIso(locked.first.plannedEndAt),
        canonicalOrigin: locked.first.canonicalOrigin,
        canonicalDestination: locked.first.canonicalDestination,
        cargoWeightKg: toNumber(locked.first.cargoWeightKg),
        loadedDistanceKm: locked.first.routeDistanceKm,
      },
      {
        tripId: locked.second.id,
        tripCode: locked.second.tripCode,
        plannedStartAt: toIso(locked.second.plannedStartAt),
        plannedEndAt: toIso(locked.second.plannedEndAt),
        canonicalOrigin: locked.second.canonicalOrigin,
        canonicalDestination: locked.second.canonicalDestination,
        cargoWeightKg: toNumber(locked.second.cargoWeightKg),
        loadedDistanceKm: locked.second.routeDistanceKm,
      },
      {
        vehicleCapacityKg: capacityMissing ? null : firstCapacity,
      },
      { kind, declaredCombinedCarve },
    );

    // KEP legs run simultaneously, so there is no first/second ordering to
    // enforce — keep the ordering assertion on sequential (KET_HOP) pairs
    // only. The declared Kết hợp carve joins KEP here: same-slot declarations
    // tie on their start instant (orderCandidates breaks ties by trip id), so
    // the dispatcher's Lệnh 1/Lệnh 2 choice — the order the pair row stores —
    // must not be second-guessed.
    if (
      kind !== 'KEP'
      && !declaredCombinedCarve
      && (evaluation.orderedTripIds[0] !== input.firstTripId
        || evaluation.orderedTripIds[1] !== input.secondTripId)
    ) {
      throw new ApiError(422, 'Chuyến đầu phải bắt đầu trước chuyến tiếp theo');
    }
    if (!evaluation.eligible) {
      throw new ApiError(422, firstBlockingMessage(evaluation.blockingCodes[0] ?? ''));
    }

    const [pair] = await tx.insert(s.tripPairs).values({
      status: 'ACTIVE',
      pairKind: kind,
      firstTripId: input.firstTripId,
      secondTripId: input.secondTripId,
      emptyDistanceKm: toText(evaluation.emptyDistanceKm),
      combinedEfficiencyPercent: toText(evaluation.combinedEfficiencyPercent),
      requiredGapMinutes: evaluation.requiredGapMinutes,
      actualGapMinutes: evaluation.actualGapMinutes,
      createdBy: args.actorId,
      createdAt: new Date(),
      updatedAt: new Date(),
    }).returning();

    const firstUpdate = {
      plannedStartAt: locked.first.plannedStartAt,
      plannedEndAt: locked.first.plannedEndAt,
      canonicalOrigin: locked.first.canonicalOrigin?.trim() ?? null,
      canonicalDestination: locked.first.canonicalDestination?.trim() ?? null,
      cargoWeightKg: toText(locked.first.cargoWeightKg),
      vehicleCapacityKg: toText(locked.first.vehicleCapacityKg),
      activeTripPairId: pair.id,
      activeTripPairOrder: 1,
      version: sql`${s.trips.version} + 1`,
      updatedAt: new Date(),
    } as const;
    const secondUpdate = {
      plannedStartAt: locked.second.plannedStartAt,
      plannedEndAt: locked.second.plannedEndAt,
      canonicalOrigin: locked.second.canonicalOrigin?.trim() ?? null,
      canonicalDestination: locked.second.canonicalDestination?.trim() ?? null,
      cargoWeightKg: toText(locked.second.cargoWeightKg),
      vehicleCapacityKg: toText(locked.second.vehicleCapacityKg),
      activeTripPairId: pair.id,
      activeTripPairOrder: 2,
      version: sql`${s.trips.version} + 1`,
      updatedAt: new Date(),
    } as const;

    // O2C "kẹp hàng": the second trip of a backhaul pair nets out its VETC toll
    // (paid once for the pair). Persist the dedup plus the matching derived
    // tollCost/totalCost so the row stays consistent with computeTripTotals.
    const secondToll = backhaulTollDeductionForSecond(locked.second);
    // Pair salary (TC-GHEP-007): the second trip's wage becomes the configured
    // pair surcharge (lương cặp = cuốc cơ bản trên trip 1 + phụ phí trên trip 2,
    // never the sum of two single cuốc). The pre-pair wage is stashed on the
    // pair row so a break restores the exact standard value. With no surcharge
    // configured (0) the rule stays inactive — pairing must not silently zero
    // an existing wage before kế toán has set a real phụ phí.
    const salarySettings = await getPairSalarySettingsFrom(tx);
    const secondSurcharge = pairSurchargeFor(kind, salarySettings);
    const applyPairSalary = secondSurcharge > 0;
    const previousSecondSalary = Number(locked.second.driverSalary ?? 0);
    const salaryDelta = applyPairSalary ? secondSurcharge - previousSecondSalary : 0;
    const previousSecondTotalCost = Number(locked.second.totalCost ?? 0);
    const appliedTotalCostDelta = secondToll.totalCostDelta + salaryDelta;
    const secondTotalCost = Math.max(0, previousSecondTotalCost + appliedTotalCostDelta);
    const secondGrossProfit = Number(
      locked.second.grossProfit
      ?? (Number(locked.second.revenue ?? 0) - previousSecondTotalCost),
    ) - appliedTotalCostDelta;

    await tx.update(s.trips).set(firstUpdate).where(eq(s.trips.id, input.firstTripId));
    await tx.update(s.trips).set(secondUpdate).where(eq(s.trips.id, input.secondTripId));
    // SIL-1020 (KB Ch.3 §3.5 K3.40) — the pair is ONE relation on every
    // screen. The PHÂN LOẠI column (dispatch-detail grid, CUS container
    // ledger) renders the fulfillment's stored dispatch_classification, so
    // both legs stamp the classification this pair kind means in the SAME
    // transaction — a KẸP/KẾT HỢP pair never keeps a ĐƠN label anywhere.
    // Container legs always carry a fulfillment; null ids (defensive) skip.
    const legFulfillmentIds = [locked.first.fulfillmentId, locked.second.fulfillmentId]
      .filter((id): id is number => id != null);
    if (legFulfillmentIds.length > 0) {
      await tx.update(s.shipmentFulfillments)
        .set({
          dispatchClassification: pairClassificationForKind(kind),
          version: sql`${s.shipmentFulfillments.version} + 1`,
          updatedAt: new Date(),
        })
        .where(inArray(s.shipmentFulfillments.id, legFulfillmentIds));
    }
    // Apply backhaul toll dedup (+ pair salary when configured) to the second
    // trip's financial block. Trips-split: these route to trip_financial_state.
    await applyTripPatch(tx, input.secondTripId, {
      tollDeduction: secondToll.tollDeduction,
      tollCost: secondToll.tollCost,
      ...(applyPairSalary ? { driverSalary: String(secondSurcharge) } : {}),
      totalCost: String(secondTotalCost),
      grossProfit: String(secondGrossProfit),
      updatedAt: new Date(),
    });
    if (applyPairSalary) {
      await tx.update(s.tripPairs).set({
        secondSalaryStash: String(previousSecondSalary),
        updatedAt: new Date(),
      }).where(eq(s.tripPairs.id, pair.id));
    }
    // SIL-638 (id 742) TC7(2): a COMBINED pair shares ONE physical shell, so
    // when Lệnh 2's số container is still blank at pair time the system fills
    // it from Lệnh 1 — both the trip's own snapshot rows and (when the trip
    // has none) the lot's container row stay consistent with the shell the
    // pair just committed to. Never overwrites a number someone already set.
    if (kind === 'KET_HOP') {
      // The pairing loader reads trip_containers first even when its number
      // is blank — fall back to the lot's own container row so a number CUS
      // filled after issue still seeds the inheritance (review F3).
      const firstEffectiveNumber = firstContainer?.containerNumber?.trim()
        ? firstContainer.containerNumber
        : await lotContainerNumberForTrip(tx, input.firstTripId);
      const inheritedContainerNumber = containerNumberToInherit(
        firstEffectiveNumber,
        secondContainer?.containerNumber ?? null,
      );
      if (inheritedContainerNumber != null) {
        await inheritContainerNumberOnSecondTrip(tx, input.secondTripId, inheritedContainerNumber);
      }
    }
    await refreshExpenseTripCosts(tx, input.firstTripId);

    // Non-blocking advisories. KEP on different routes is allowed by spec —
    // the warning makes the dispatcher's explicit decision visible.
    const warnings: string[] = [];
    if (kind === 'KEP' && locked.first.routeId !== locked.second.routeId) {
      warnings.push('Hai lệnh khác tuyến đường — Điều vận tự xác nhận chạy kẹp cùng lúc.');
    }
    // Card 211026152138 — the missing-capacity soft rule: the pair saves, but
    // the dispatcher must see that no weight check was possible.
    if (capacityMissing) {
      warnings.push('Xe chưa khai tải trọng trong danh mục — hệ thống không đối chiếu được tổng trọng lượng cặp. Điều vận chịu trách nhiệm kiểm tra tải trước khi chạy.');
    }
    // SIL-750 — the manual-dialog mirror of the issue-path TC6(2) soft rule: a
    // PROVEN overload (declared capacity + both legs' finite weights, sum >
    // capacity) saves with the DOC verbatim warning — the pair dialog must
    // never silently save an overweight cặp, and must never hard-block it
    // either (the 409 KEP_WEIGHT_WARNING + confirm gate stays at phát lệnh,
    // SIL-674/TC6 scope). Unprovable keeps the missing-capacity advisory
    // above; a proven pass stays silent.
    if (kepPairWeightVerdict(locked.first.cargoWeightKg, locked.second.cargoWeightKg, firstCapacity) === 'overload') {
      warnings.push(KEP_WEIGHT_WARNING_MESSAGE);
    }
    return warnings.length > 0 ? { ...serializePairRecord(pair), warnings } : serializePairRecord(pair);
  };
  return execute();
}

/**
 * Re-stamp both members of an ACTIVE pair from the pair ROW (pair id + own
 * member position). The row is the pair's identity; the
 * trips.active_trip_pair_id stamps are pointers out-of-band writes lose — so
 * a drifted member is repaired in place, and a healthy pair is a read-only
 * no-op.
 */
export async function repairTripPairMemberStamps(tx: Tx, pairId: number): Promise<void> {
  const [pair] = await tx.select({
    id: s.tripPairs.id,
    firstTripId: s.tripPairs.firstTripId,
    secondTripId: s.tripPairs.secondTripId,
  }).from(s.tripPairs)
    .where(and(eq(s.tripPairs.id, pairId), eq(s.tripPairs.status, 'ACTIVE')))
    .limit(1);
  if (!pair) return;
  for (const [tripId, memberPosition] of [[pair.firstTripId, 1], [pair.secondTripId, 2]] as const) {
    const [trip] = await tx.select({
      activeTripPairId: s.trips.activeTripPairId,
      activeTripPairOrder: s.trips.activeTripPairOrder,
    }).from(s.trips).where(eq(s.trips.id, tripId)).limit(1);
    if (!trip) continue;
    if (trip.activeTripPairId === pair.id && trip.activeTripPairOrder === memberPosition) continue;
    await tx.update(s.trips).set({
      activeTripPairId: pair.id,
      activeTripPairOrder: memberPosition,
      version: sql`${s.trips.version} + 1`,
      updatedAt: new Date(),
    }).where(eq(s.trips.id, tripId));
  }
}

async function clearActivePairOnTrips(tx: Tx, tripIds: number[]) {
  if (tripIds.length === 0) return;
  // Only clears pair-linkage fields. Toll restore for the surviving trip is
  // handled by the caller (breakPersistedTripPair); the canceled/non-surviving
  // trip is zeroed by the cancellation flow elsewhere. The version bump rides
  // EVERY break path: a leg whose pair link was just cleared must not keep a
  // stale optimistic-lock version (SIL-1020 r29 live-proven: the surviving leg
  // held v3→v3 through an unpair, so a concurrent editor's conflict check
  // never fired).
  await tx.update(s.trips).set({
    activeTripPairId: null,
    activeTripPairOrder: null,
    version: sql`${s.trips.version} + 1`,
    updatedAt: new Date(),
  }).where(inArray(s.trips.id, tripIds));
}

/** The one governed break every path rides — dispatcher unpair (UNPAIRED),
 *  cancellation, late completion, and (SIL-1020 r29) trip deletion
 *  (TRIP_DELETED). Marks the pair BROKEN, clears both legs' pair linkage,
 *  reverts both fulfillments to Đơn, and rolls back the pair economics
 *  (survivor toll, second-leg salary stash) with the retry-safety 409.
 *  Caller owns the rig release and the pair read/lock. */
export async function breakPersistedTripPair(tx: Tx, args: {
  pairId: number;
  breakReason: TripPairBreakReason;
  survivingTripId: number | null;
  lateByMinutes: number | null;
  actualGapMinutes?: number | null;
  actorId: number;
  firstTripId: number;
  secondTripId: number;
  secondSalaryStash: number | null;
}) {
  // The status transition already holds trip rows. Never wait for a financial
  // authority held by a command waiting on those rows; report a retryable
  // conflict and roll back the transition instead of creating a deadlock.
  for (const tripId of [args.firstTripId, args.secondTripId].sort((a, b) => a - b)) {
    const [lock] = await tx.execute<{ acquired: boolean }>(sql`SELECT pg_try_advisory_xact_lock(${TRIP_FINANCIAL_AUTHORITY_LOCK_NAMESPACE}, ${tripId}) AS acquired`);
    if (!lock.acquired) throw new ApiError(409, 'Chi phí chuyến đang thay đổi. Vui lòng tải lại và thử lại thao tác tách cặp.');
  }
  // SIL-1021 r29 TOCTOU guard: the break matches an ACTIVE row only. A
  // concurrent break that won the row first (idempotency keys differ, so the
  // envelope cannot dedupe it) leaves this update matching 0 rows — never a
  // second brokenAt/brokenBy overwrite, a second fulfillment version bump, or
  // a rig clear landing after the leg re-paired. 0 rows is the deterministic
  // already-broken 409.
  const brokenRows = await tx.update(s.tripPairs).set({
    status: 'BROKEN',
    breakReason: args.breakReason,
    survivingTripId: args.survivingTripId,
    lateByMinutes: args.lateByMinutes,
    actualGapMinutes: args.actualGapMinutes ?? null,
    brokenBy: args.actorId,
    brokenAt: new Date(),
    updatedAt: new Date(),
  }).where(and(
    eq(s.tripPairs.id, args.pairId),
    eq(s.tripPairs.status, 'ACTIVE'),
  )).returning({ id: s.tripPairs.id });
  if (brokenRows.length === 0) {
    throw new ApiError(409, 'Cặp ghép này đã được gỡ trước đó.');
  }

  await clearActivePairOnTrips(tx, [args.firstTripId, args.secondTripId]);

  // SIL-1020 (KB Ch.3 §3.5 K3.40) — the pair relation is gone, so both legs'
  // fulfillments return to ĐƠN: the PHÂN LOẠI column must stop reading the
  // pair's Kẹp/Kết hợp stamp on a broken pair (unpair, leg cancellation,
  // late completion — every break path). Canceled legs' plan rows disappear
  // but their fulfillment rows stay, and they re-read as Đơn too.
  const legRows = await tx.select({ fulfillmentId: s.trips.fulfillmentId })
    .from(s.trips)
    .where(inArray(s.trips.id, [args.firstTripId, args.secondTripId]));
  const legFulfillmentIds = legRows
    .map((row) => row.fulfillmentId)
    .filter((id): id is number => id != null);
  if (legFulfillmentIds.length > 0) {
    await tx.update(s.shipmentFulfillments)
      .set({
        dispatchClassification: 'SINGLE',
        version: sql`${s.shipmentFulfillments.version} + 1`,
        updatedAt: new Date(),
      })
      .where(inArray(s.shipmentFulfillments.id, legFulfillmentIds));
  }

  // O2C "kẹp hàng": the second trip's VETC toll was netted out while paired.
  // When the pair breaks, restore the survivor's full toll so the pair does not
  // silently lose a toll. (The canceled/non-surviving trip is zeroed elsewhere.)
  if (args.survivingTripId != null) {
    // Trips-split: composed read — the toll/cost restore math consumes the
    // financial block.
    const [survivor] = await tx.select({
      tollsStations: s.tripsComposite.tollsStations,
      tollPerStationApplied: s.tripsComposite.tollPerStationApplied,
      tollDeduction: s.tripsComposite.tollDeduction,
      tollCost: s.tripsComposite.tollCost,
      reconciledTollCost: s.tripsComposite.reconciledTollCost,
      totalCost: s.tripsComposite.totalCost,
      revenue: s.tripsComposite.revenue,
      grossProfit: s.tripsComposite.grossProfit,
    }).from(s.tripsComposite).where(eq(s.tripsComposite.id, args.survivingTripId)).limit(1);
    if (survivor && Number(survivor.tollDeduction ?? 0) > 0) {
      const grossToll = survivor.reconciledTollCost == null ? (survivor.tollsStations ?? 0) * Number(survivor.tollPerStationApplied ?? 0) : Number(survivor.reconciledTollCost);
      const previousNetToll = Number(survivor.tollCost ?? 0);
      const restoredCostDelta = grossToll - previousNetToll;
      const restoredTotalCost = Math.max(0, Number(survivor.totalCost ?? 0) + restoredCostDelta);
      const restoredGrossProfit = Number(
        survivor.grossProfit
        ?? (Number(survivor.revenue ?? 0) - Number(survivor.totalCost ?? 0)),
      ) - restoredCostDelta;
      // Trips-split: restored toll/cost block routes to trip_financial_state.
      await applyTripPatch(tx, args.survivingTripId, {
        tollDeduction: '0',
        tollCost: String(grossToll),
        totalCost: String(restoredTotalCost),
        grossProfit: String(restoredGrossProfit),
        updatedAt: new Date(),
      });
    }
  }

  // Pair salary restore (TC-GHEP-008): the second trip carried the pair
  // surcharge while paired; breaking the pair returns its standard cuốc from
  // the stash. Skipped when the second trip itself was canceled (the
  // cancellation flow zeroes it) or has already completed with its wage
  // posted — a completed trip's figures only change through governed
  // corrections.
  if (args.breakReason !== 'SECOND_TRIP_CANCELED' && args.secondSalaryStash != null) {
    const [second] = await tx.select({
      status: s.trips.status,
      driverSalary: s.tripFinancialState.driverSalary,
      totalCost: s.tripFinancialState.totalCost,
      grossProfit: s.tripFinancialState.grossProfit,
    }).from(s.trips)
      .leftJoin(s.tripFinancialState, eq(s.tripFinancialState.tripId, s.trips.id))
      .where(eq(s.trips.id, args.secondTripId))
      .limit(1);
    const currentSalary = Number(second?.driverSalary ?? 0);
    if (
      second
      && second.status !== TripStatus.COMPLETED
      && second.status !== TripStatus.CANCELED
      && currentSalary !== args.secondSalaryStash
    ) {
      const salaryDelta = args.secondSalaryStash - currentSalary;
      const restoredTotalCost = Math.max(0, Number(second.totalCost ?? 0) + salaryDelta);
      const restoredGrossProfit = Number(second.grossProfit ?? 0) - salaryDelta;
      await applyTripPatch(tx, args.secondTripId, {
        driverSalary: String(args.secondSalaryStash),
        totalCost: String(restoredTotalCost),
        grossProfit: String(restoredGrossProfit),
        updatedAt: new Date(),
      });
    }
  }
  // The receipt stays owned by its original native claim; only the derived
  // distribution changes when work ceases to share a trip pair.
  for (const tripId of [args.firstTripId, args.secondTripId].sort((a, b) => a - b)) await refreshExpenseTripCosts(tx, tripId);
}

export async function applyTripPairLifecycleEffects(
  tx: Tx,
  args: {
    tripId: number;
    activeTripPairId: number | null;
    activeTripPairOrder: number | null;
    targetStatus: TripStatus;
    actorId: number;
    completedAt?: Date | null;
  },
) {
  if (!args.activeTripPairId) return;

  const [pair] = await tx.select({
    id: s.tripPairs.id,
    status: s.tripPairs.status,
    firstTripId: s.tripPairs.firstTripId,
    secondTripId: s.tripPairs.secondTripId,
    secondSalaryStash: s.tripPairs.secondSalaryStash,
    emptyDistanceKm: s.tripPairs.emptyDistanceKm,
    combinedEfficiencyPercent: s.tripPairs.combinedEfficiencyPercent,
    requiredGapMinutes: s.tripPairs.requiredGapMinutes,
    actualGapMinutes: s.tripPairs.actualGapMinutes,
  }).from(s.tripPairs)
    .where(eq(s.tripPairs.id, args.activeTripPairId))
    .limit(1)
    .for('update');

  if (!pair || pair.status !== 'ACTIVE') return;

  if (args.targetStatus === TripStatus.CANCELED) {
    const nextState = breakTripPairOnCancellation(
      toPairSnapshot(pair),
      args.tripId,
    );
    if (nextState.status === 'BROKEN' && nextState.breakReason) {
      await breakPersistedTripPair(tx, {
        pairId: pair.id,
        breakReason: nextState.breakReason,
        survivingTripId: nextState.survivingTripId,
        lateByMinutes: nextState.lateByMinutes,
        actorId: args.actorId,
        firstTripId: pair.firstTripId,
        secondTripId: pair.secondTripId,
        secondSalaryStash: toNumber(pair.secondSalaryStash),
      });
    }
    return;
  }

  if (args.targetStatus !== TripStatus.COMPLETED || pair.firstTripId !== args.tripId) {
    return;
  }

  const [secondTrip] = await tx.select({
    plannedStartAt: s.trips.plannedStartAt,
  }).from(s.trips)
    .where(eq(s.trips.id, pair.secondTripId))
    .limit(1);

  const actualGapMinutes = args.completedAt && secondTrip?.plannedStartAt
    ? Math.floor((secondTrip.plannedStartAt.getTime() - args.completedAt.getTime()) / 60000)
    : null;
  const nextState = breakTripPairOnLateCompletion(
    toPairSnapshot(pair),
    toIso(args.completedAt),
    toIso(secondTrip?.plannedStartAt ?? null),
  );
  if (nextState.status === 'BROKEN' && nextState.breakReason) {
    await breakPersistedTripPair(tx, {
      pairId: pair.id,
      breakReason: nextState.breakReason,
      survivingTripId: nextState.survivingTripId,
      lateByMinutes: nextState.lateByMinutes,
      actualGapMinutes,
      actorId: args.actorId,
      firstTripId: pair.firstTripId,
      secondTripId: pair.secondTripId,
      secondSalaryStash: toNumber(pair.secondSalaryStash),
    });
  }
}

export async function loadTripPairingSummaries(
  tripRows: Array<{
    id: number;
    activeTripPairId: number | null;
    activeTripPairOrder: number | null;
  }>,
): Promise<Map<number, TripPairSummary>> {
  const rows = tripRows.filter(
    (row): row is { id: number; activeTripPairId: number; activeTripPairOrder: number } =>
      row.activeTripPairId != null && row.activeTripPairOrder != null,
  );
  if (rows.length === 0) return new Map();

  const pairIds = [...new Set(rows.map((row) => row.activeTripPairId))];
  const pairRows = await db.select({
    id: s.tripPairs.id,
    status: s.tripPairs.status,
    pairKind: s.tripPairs.pairKind,
    firstTripId: s.tripPairs.firstTripId,
    secondTripId: s.tripPairs.secondTripId,
    emptyDistanceKm: s.tripPairs.emptyDistanceKm,
    combinedEfficiencyPercent: s.tripPairs.combinedEfficiencyPercent,
    requiredGapMinutes: s.tripPairs.requiredGapMinutes,
    actualGapMinutes: s.tripPairs.actualGapMinutes,
    breakReason: s.tripPairs.breakReason,
    survivingTripId: s.tripPairs.survivingTripId,
    lateByMinutes: s.tripPairs.lateByMinutes,
  }).from(s.tripPairs).where(inArray(s.tripPairs.id, pairIds));

  const pairById = new Map(pairRows.map((row) => [row.id, row]));
  const partnerIds = rows.flatMap((row) => {
    const pair = pairById.get(row.activeTripPairId);
    if (!pair) return [];
    return [row.activeTripPairOrder === 1 ? pair.secondTripId : pair.firstTripId];
  });
  const uniquePartnerIds = [...new Set(partnerIds)];
  const partnerRows = uniquePartnerIds.length === 0 ? [] : await db.select({
    id: s.trips.id,
    tripCode: s.trips.tripCode,
    status: s.trips.status,
    departureDate: s.trips.departureDate,
    routeName: s.routes.name,
  }).from(s.trips)
    .leftJoin(s.routes, eq(s.trips.routeId, s.routes.id))
    .where(and(inArray(s.trips.id, uniquePartnerIds), isNull(s.trips.deletedAt)));
  const partnerById = new Map(partnerRows.map((row) => [row.id, row]));

  return new Map(rows.flatMap((row) => {
    const pair = pairById.get(row.activeTripPairId);
    if (!pair) return [];
    const partnerId = row.activeTripPairOrder === 1 ? pair.secondTripId : pair.firstTripId;
    const partner = partnerById.get(partnerId);
    if (!partner) return [];
    return [[row.id, {
      pairId: pair.id,
      order: row.activeTripPairOrder as 1 | 2,
      pairKind: pair.pairKind as TripPairSummary['pairKind'],
      status: pair.status as TripPairSummary['status'],
      partnerTripId: partner.id,
      partnerTripCode: partner.tripCode,
      partnerStatus: (partner.status ?? TripStatus.CREATED) as TripStatus,
      partnerDepartureDate: partner.departureDate,
      partnerRouteName: partner.routeName,
      emptyDistanceKm: toText(pair.emptyDistanceKm),
      combinedEfficiencyPercent: toText(pair.combinedEfficiencyPercent),
      requiredGapMinutes: pair.requiredGapMinutes,
      actualGapMinutes: pair.actualGapMinutes,
      breakReason: pair.breakReason as TripPairSummary['breakReason'],
      survivingTripId: pair.survivingTripId,
      lateByMinutes: pair.lateByMinutes,
    } satisfies TripPairSummary]];
  }));
}
