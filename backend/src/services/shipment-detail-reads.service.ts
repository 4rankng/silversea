// Shipment detail reads — read model extracted from shipment.service.ts
// (maintainability round 3): single-row get, list, status history, carrier
// assignments, and the detail assembler that fans out to the sibling leaves.
// All user-facing messages in Vietnamese (PRD Mxx-HT-01).

import { db, type Executor } from '../db';
import * as s from '../db/schema';
import { CARGO_MODE } from '../db/schema';
import { and, asc, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { ApiError } from '../errors';
import { effectiveLotContainerCount, localDateInBusinessZone } from '@tingting/shared';
import type { DispatchClassification, DispatchSummary, ShipmentDocumentSet, ShipmentLotStatusSummary, TripPairKind } from '@tingting/shared';
import { classificationWithActivePair } from './trip-pair-rules.service';
import { billOrBookNumberFor } from './cus-workspace-mapping.service';
import { operationalName } from '../db/master-data-name';
import type { AuthUser } from '../middleware/auth';
import {
  buildShipmentSearchPredicate,
  normalizeShipmentRow,
  normalizeShipmentStatusValue,
  shipmentStatusCondition,
  type ListShipmentsOptions,
} from './shipment-queries.service';
import { resolveShipmentPricingProjection, type ShipmentPricingProjection } from './pricing.service';
import { listShipmentPodReviewItems, type ShipmentPodReviewItemView } from './trip-pod.service';
import { getShipmentAccountingLock } from './shipment-accounting-lock.service';
import { buildShipmentDocumentSetSummary, getLatestShipmentDocumentSetFact } from './shipment-document-set.service';
import { getShipmentFreightRateView, previewShipmentFreightRate, type SavedLotFreightAnswer, type ShipmentFreightRateView } from './freight-rate-snapshot-lifecycle.service';
import { getShipmentStatusSummary } from './shipment-status-summary.service';
import { listShipmentContainers } from './shipment-containers.service';
import { listShipmentDocuments, listShipmentDeclarations } from './shipment-documents.service';
import { listPendingShipmentChangeRequests } from './shipment-shared.service';
import { sql } from 'drizzle-orm';

const CUSTOMER_OPERATIONAL_NAME = operationalName(s.customers.shortName, s.customers.name);

// FB-107: the LCL "Kho lấy hàng" point names the site stored in
// `shipments.pickup_warehouse_site_id`, resolved through the same short-name
// authority every other master-data label uses (the list summaries project the
// identical expression under `pickupWarehouseSiteName`). Its own alias because
// the row already joins operational_sites for the delivery point.
const detailPickupWarehouseSite = alias(s.operationalSites, 'shipment_detail_pickup_warehouse_site');
const PICKUP_WAREHOUSE_OPERATIONAL_NAME = operationalName(
  detailPickupWarehouseSite.shortName,
  detailPickupWarehouseSite.name,
);

/** One container row as `listShipmentContainers` returns it: the stored
 *  columns plus the joined container-type labels. Named once so every helper
 *  in this assembler shares one shape instead of restating the query's type. */
type ShipmentContainerRow = typeof s.shipmentContainers.$inferSelect & {
  containerTypeName: string | null;
  containerTypeCode: string | null;
};

function normalizeShipmentStatusHistoryRow<
  T extends { fromStatus: string | null; toStatus: string },
>(row: T): T {
  const fromStatus = normalizeShipmentStatusValue(row.fromStatus);
  const toStatus = normalizeShipmentStatusValue(row.toStatus);
  return {
    ...row,
    fromStatus,
    toStatus: toStatus ?? row.toStatus,
  };
}

export type ListShipmentsPaginatedResult = {
  items: Array<ReturnType<typeof normalizeShipmentRow> & Record<string, unknown>>;
  total: number;
  page: number;
  limit: number;
  dispatchSummary?: DispatchSummary;
};

export async function getShipment(id: number, executor: Executor = db) {
  const [shipment] = await executor.select().from(s.shipments)
    .where(and(eq(s.shipments.id, id), isNull(s.shipments.deletedAt)))
    .limit(1);
  if (!shipment) throw new ApiError(404, 'Không tìm thấy lô hàng');
  return normalizeShipmentRow(shipment);
}

export async function listShipments(options: ListShipmentsOptions = {}) {
  const conditions = [isNull(s.shipments.deletedAt)];
  if (options.customerIds?.length) {
    conditions.push(inArray(s.shipments.customerId, options.customerIds));
  } else if (options.customerId != null) {
    conditions.push(eq(s.shipments.customerId, options.customerId));
  }
  if (options.status != null) {
    conditions.push(shipmentStatusCondition(options.status));
  }
  const searchPredicate = buildShipmentSearchPredicate(options.q);
  if (searchPredicate) {
    conditions.push(searchPredicate);
  }

  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
  const offset = Math.max(0, options.offset ?? 0);

  const rows = await db.select({ shipment: s.shipments }).from(s.shipments)
    .leftJoin(s.customers, eq(s.shipments.customerId, s.customers.id))
    .where(and(...conditions))
    .orderBy(desc(s.shipments.createdAt))
    .limit(limit)
    .offset(offset);
  return rows.map((row) => normalizeShipmentRow(row.shipment));
}

/**
 * SIL-1509 — map the SAVED lot's own pricing answer (the
 * `previewShipmentFreightRate` law: deriveLotPricingGrounds →
 * classifyLotPricingBasis → pricing engine — the SAME path the
 * `?shipmentId=` preview and the dispatch freeze run) onto the
 * ShipmentPricingProjection contract. A missing price is the SIL-933
 * missing-price state: freightSource 'MANUAL' + the engine's named reason
 * (e.g. 'Thiếu giá gốc cho 15T — cần nhập tay') and NO money anywhere —
 * thiếu giá is never a computed 0.
 */
export function lotFreightPricingProjection(
  answer: SavedLotFreightAnswer,
  estimationDate: string | null,
): ShipmentPricingProjection {
  if ('readiness' in answer) {
    // Grounds incomplete → the K2.24 named gap rides through untouched
    // ('loại xe tính cước', 'ngày vận chuyển', …).
    return {
      readiness: 'MISSING_INPUT',
      message: answer.message,
      missingInput: answer.missingInput,
      freightPrice: null,
      freightSource: null,
      freightFormula: null,
      expectedFuelSurcharge: null,
      expectedFuelLiters: null,
      estimationDate: null,
      breakdown: [],
    };
  }
  if (answer.source === 'MANUAL') {
    return {
      readiness: 'MISSING_AUTHORITY',
      message: 'Chưa có bảng giá — cần nhập tay',
      missingInput: 'giá gốc',
      freightPrice: null,
      freightSource: 'MANUAL',
      freightFormula: answer.formula,
      expectedFuelSurcharge: null,
      expectedFuelLiters: null,
      estimationDate: null,
      breakdown: [],
    };
  }
  const freightVnd = `${Math.round(answer.freight).toLocaleString('vi-VN')} ₫`;
  const surchargeVnd = `${Math.round(answer.surcharge).toLocaleString('vi-VN')} ₫`;
  return {
    readiness: 'READY',
    message: `Cước dự kiến ${freightVnd} và phụ phí nhiên liệu dự kiến ${surchargeVnd} được tính theo cấu hình hiện hành.`,
    missingInput: null,
    freightPrice: answer.freight,
    freightSource: 'TABLE',
    freightFormula: answer.formula,
    expectedFuelSurcharge: answer.surcharge,
    expectedFuelLiters: answer.liters,
    estimationDate,
    breakdown: [{
      label: 'Lô hàng lẻ',
      quantity: 1,
      amount: answer.freight,
      formula: answer.formula,
    }],
  };
}

async function buildShipmentPricingProjection(
  shipment: Pick<
    typeof s.shipments.$inferSelect,
    'id'
    | 'customerId'
    | 'routeId'
    | 'cargoTypeId'
    | 'cargoMode'
    | 'expectedDeliveryDate'
    | 'cargoWeightKg'
  >,
  containers: ReadonlyArray<Pick<typeof s.shipmentContainers.$inferSelect, 'containerTypeId' | 'routeId' | 'customerAppointmentAt'>>,
): Promise<ShipmentPricingProjection> {
  // SIL-1509 — a SAVED LCL lot prices on the LOT's own law (customer × tuyến
  // × loại xe tính cước × ngày vận chuyển, via `previewShipmentFreightRate`),
  // never the generic cargo×weight lookup below: that branch is the TRIP
  // family (cargoTypes × weight tiers / pricing tables) and its cargoTypeId
  // gate — a field the shipments intake form never writes ('Loại hàng' on the
  // form is the cargo MODE) and the lot's customer freight never reads (SIL-846:
  // 'Trọng tải (Loại xe tính cước)' is the bảng-giá lookup basis) — answered
  // the false 'Chọn loại hàng' gap for every reopened lot and buried the
  // missing-price message + manual-entry lead.
  if (shipment.cargoMode === CARGO_MODE.LCL) {
    return lotFreightPricingProjection(
      await previewShipmentFreightRate(shipment.id),
      (shipment.expectedDeliveryDate ?? '').trim() || null,
    );
  }
  return resolveShipmentPricingProjection({
    customerId: shipment.customerId,
    routeId: shipment.routeId,
    cargoMode: shipment.cargoMode,
    cargoTypeId: shipment.cargoTypeId,
    date: shipment.expectedDeliveryDate,
    cargoWeightKg: shipment.cargoWeightKg,
    containerCount: effectiveLotContainerCount(shipment.cargoMode, containers.length),
    containerTypeIds: containers.map((container) => container.containerTypeId),
    containerPricingLines: shipment.cargoMode === CARGO_MODE.FCL
      ? containers.map((container) => ({
          routeId: container.routeId,
          containerTypeId: container.containerTypeId,
          date: container.customerAppointmentAt
            ? localDateInBusinessZone(container.customerAppointmentAt)
            : shipment.expectedDeliveryDate,
        }))
      : undefined,
  });
}

// ─── Detail assembler (read model) ──────────────────────────────────────────
//
// `getShipment` returns the bare row; the route detail endpoint wants the full
// picture — containers, documents, declarations, status history — assembled in
// a single response. Each child query is a single indexed lookup by shipmentId,
// so there is no N+1.

/** SIL-1054 (K3.92) — the lot's active cost lock (Khóa lô trên Ghép bộ
 *  Debit): null khi lô không bị khóa. The edit workspace refuses to arm on a
 *  locked lot exactly like accountingLock — the freeze law tên là 'khóa kế
 *  toán' trên lô này. */
export interface ShipmentCostLockView {
  lockedAt: Date;
  lockNote: string | null;
}

async function getShipmentCostLock(shipmentId: number): Promise<ShipmentCostLockView | null> {
  const [lock] = await db.select({ lockedAt: s.shipmentCostLocks.lockedAt, lockNote: s.shipmentCostLocks.lockNote })
    .from(s.shipmentCostLocks)
    .where(and(eq(s.shipmentCostLocks.shipmentId, shipmentId), isNull(s.shipmentCostLocks.unlockedAt)))
    .limit(1);
  return lock ?? null;
}

export interface ShipmentDetail {
  // Raw shipment row + the joined customer name (nullable: leftJoin, so a
  // hard-deleted customer yields customerName = null).
  shipment: Awaited<ReturnType<typeof getShipment>> & {
    customerName: string | null;
    cargoTypeName: string | null;
    /** SIL-1166 — live member counts of the lot's merge groups (null when the
     *  lot is ungrouped on that dimension) — the PHÂN LOẠI "Ghép (k/N)" tag. */
    revGroupMemberCount: number | null;
    costGroupMemberCount: number | null;
    pricingProjection: ShipmentPricingProjection;
    // Factory display label resolved through the operational_sites catalog
    // when shipment.factoryName / shipment.operationalSiteId are empty.
    // Mirrors cus-workspace `effectiveFactoryNames` priority so the detail
    // header (ShipmentDetailPage) agrees with the dashboard list view.
    effectiveFactoryName: string | null;
    // FB-107: LCL lift/drop points. The "Kho lấy hàng" site CUS picked at
    // intake (short-name authority, same shape as effectiveFactoryName) plus
    // its site type, so the detail page can name both of the lot's operating
    // points instead of the dormant pickup_location/delivery_location columns.
    pickupWarehouseSiteName: string | null;
    pickupWarehouseSiteType: (typeof s.operationalSites.$inferSelect)['siteType'] | null;
    /** SIL-765 — additional "Kho lấy hàng" points (2..N) in display order;
     *  `siteName` is the catalog short name when the row picked a site. */
    additionalPickupWarehouses: Array<{
      id: number;
      siteId: number | null;
      siteName: string | null;
      name: string | null;
      position: number;
    }>;
    // Route display label with the SAME authority the overview rows show
    // (list joins coalesce(container.routeId, shipment.routeId), then the
    // ad-hoc rawRouteName) — without it a container-less LCL lot displays its
    // route on the overview and nowhere on the detail page (FB-074).
    routeName: string | null;
    /** SIL-878 — the cược tick's persisted state. The tick is not a shipment
     *  column: its source of truth is the hoàn-cược tracker row linked to the
     *  lot (recordDepositFromIntake writes it in the create tx), so the
     *  detail read derives the flag from that row and the identity form can
     *  reflect it instead of rendering a stale unchecked box. */
    hasDeposit: boolean;
    /** The linked tracker row's recorded amount (numeric → number), null when
     *  no row is linked or KT has not filled the amount yet. */
    depositAmount: number | null;
  };
  containers: Array<ShipmentContainerRow & {
    /** Plate issued onto this container's fulfillment at dispatch. */
    plannedVehiclePlate: string | null;
    /** Kind of the ACTIVE trip pair (Kẹp/Kết hợp) on this container's live trip; null when unpaired. */
    pairKind: TripPairKind | null;
    /** SIL-1020 (K3.40) — PHÂN LOẠI derived ACTIVE-pair-first: the exact law
     *  the /dispatch-detail and /shipments-detail reads run
     *  (classificationWithActivePair), falling back to the stored fulfillment
     *  stamp, then the lot chain (Lẻ / Đóng kết hợp / Đơn). */
    classification: DispatchClassification;
    /** SIL-1020 (K3.40) — "tên lô ghép cùng": the partner leg's lot display
     *  name (Bill/Booking) when this leg rides an ACTIVE trip pair; null when
     *  unpaired or the partner lot carries no Bill/Booking. */
    pairPartnerName: string | null;
    /** FB-107: Cảng nâng / Cảng hạ display names (short-name authority, the
     *  ad-hoc raw text standing in for a missing catalog row) — the detail
     *  page's Nơi nhận / Nơi giao for an FCL lot. Null when the column is
     *  empty, so the caller can fall back to the stored free text. */
    pickupPortName: string | null;
    dropoffPortName: string | null;
  }>;
  documents: Awaited<ReturnType<typeof listShipmentDocuments>>;
  declarations: Awaited<ReturnType<typeof listShipmentDeclarations>>;
  statusHistory: Awaited<ReturnType<typeof listShipmentStatusHistory>>;
  pendingChangeRequests: Awaited<ReturnType<typeof listPendingShipmentChangeRequests>>;
  podReviews: ShipmentPodReviewItemView[];
  carrierAssignments: Awaited<ReturnType<typeof listShipmentCarrierAssignments>>;
  /** SIL-688 r2: whether the lot holds a LIVE trip (deleted_at null, status
   *  != CANCELED) linked directly or through a fulfillment — the exact law
   *  softDeleteShipment enforces. Planned fulfillments (carrier allocations
   *  without a trip) and canceled legs never set it. */
  hasLiveTrips: boolean;
  accountingLock: Awaited<ReturnType<typeof getShipmentAccountingLock>>;
  /** SIL-1054 (K3.92) — active cost lock (Khóa lô): null khi mở khóa. */
  costLock: ShipmentCostLockView | null;
  /** SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the original-document-set state. */
  documentSet: ShipmentDocumentSet;
  /** SIL-1095 (KB §1.4.3, K1.13) — the five-lane lot status summary. */
  statusSummary: ShipmentLotStatusSummary;
  /** Auto freight pricing: latest frozen snapshot + formula trace + override. */
  freightRate: ShipmentFreightRateView;
}

/**
 * Attach the Cảng nâng / Cảng hạ display names for each container row
 * (FB-107). The detail page shows the lot's two operating points under
 * Nơi nhận / Nơi giao; for an FCL lot those ARE the container ports, and the
 * column only stores ids — one lookup for the whole lot (no N+1). Short-name
 * authority, exactly like the master plan's port groups; an ad-hoc lot types
 * the port instead of picking one, so the raw text stands in.
 */
async function decorateContainersWithPortNames<T extends ShipmentContainerRow>(
  containers: T[],
): Promise<Array<T & { pickupPortName: string | null; dropoffPortName: string | null }>> {
  const portIds = [...new Set(containers
    .flatMap((row) => [row.pickupPortId, row.dropoffPortId])
    .filter((id): id is number => id != null))];
  const namesById = portIds.length === 0 ? new Map<number, string>() : new Map(
    (await db.select({ id: s.ports.id, name: operationalName(s.ports.shortName, s.ports.name) })
      .from(s.ports)
      .where(inArray(s.ports.id, portIds)))
      .map((port) => [port.id, port.name]),
  );
  return containers.map((container) => ({
    ...container,
    // SIL-1114 — frozen port snapshot wins over live catalog join so renaming
    // a port never mutates locked or running lots; live join & ad-hoc raw name
    // remain fallbacks for legacy rows without a snapshot.
    pickupPortName: (container.pickupPortNameSnapshot?.trim() || null)
      ?? (container.pickupPortId != null ? namesById.get(container.pickupPortId) ?? null : null)
      ?? (container.rawPickupPortName?.trim() || null),
    dropoffPortName: (container.dropoffPortNameSnapshot?.trim() || null)
      ?? (container.dropoffPortId != null ? namesById.get(container.dropoffPortId) ?? null : null)
      ?? (container.rawDropoffPortName?.trim() || null),
  }));
}

/**
 * Attach the plate issued at dispatch onto each container row. The plate lives
 * on the fulfillment (planned_vehicle_plate_number mirrors the truck/external
 * vehicle at issuance); FCL fulfillments map 1:1 to containers via
 * shipment_container_id. Canceled fulfillments never contribute a plate.
 */
async function decorateContainersWithIssuedVehicle<T extends ShipmentContainerRow>(
  shipmentId: number,
  containers: T[],
): Promise<Array<T & { plannedVehiclePlate: string | null }>> {
  if (containers.length === 0) return [];
  const fulfillments = await db.select({
    shipmentContainerId: s.shipmentFulfillments.shipmentContainerId,
    plannedVehiclePlateNumber: s.shipmentFulfillments.plannedVehiclePlateNumber,
  }).from(s.shipmentFulfillments)
    .where(and(
      eq(s.shipmentFulfillments.shipmentId, shipmentId),
      isNull(s.shipmentFulfillments.canceledAt),
    ));
  const plateByContainerId = new Map<number, string>();
  for (const row of fulfillments) {
    if (row.shipmentContainerId == null || !row.plannedVehiclePlateNumber) continue;
    if (!plateByContainerId.has(row.shipmentContainerId)) {
      plateByContainerId.set(row.shipmentContainerId, row.plannedVehiclePlateNumber);
    }
  }
  return containers.map((container) => ({
    ...container,
    plannedVehiclePlate: plateByContainerId.get(container.id) ?? null,
  }));
}

/**
 * Attach the lot's pair facts onto each container (LoHangKepKetHop §3.2): the
 * ACTIVE pair kind (Kẹp/Kết hợp) — the [KẸP]/[KẾT HỢP] tag source next to the
 * container number on CUS surfaces — plus SIL-1020's two PHÂN LOẠI readers
 * (KB Ch.3 §3.5 K3.40): the classification derived ACTIVE-pair-first (the
 * exact law the /dispatch-detail and /shipments-detail reads run) and the
 * partner leg's lot name ("tên lô ghép cùng"). Facts derive from the pair
 * linkage, so breaking the pair removes them; canceled fulfillments and dead
 * trips never contribute (their trips leave the pair on cancel).
 */
async function decorateContainersWithPairFacts<T extends ShipmentContainerRow & { plannedVehiclePlate: string | null }>(
  shipmentId: number,
  containers: T[],
  fallbackClassification: DispatchClassification,
): Promise<Array<T & {
  pairKind: TripPairKind | null;
  classification: DispatchClassification;
  pairPartnerName: string | null;
}>> {
  if (containers.length === 0) return [];
  const rows = await db.select({
    shipmentContainerId: s.shipmentFulfillments.shipmentContainerId,
    dispatchClassification: s.shipmentFulfillments.dispatchClassification,
    tripId: s.trips.id,
    pairId: s.tripPairs.id,
    pairKind: s.tripPairs.pairKind,
  }).from(s.shipmentFulfillments)
    .leftJoin(s.trips, and(
      eq(s.trips.fulfillmentId, s.shipmentFulfillments.id),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
    ))
    // Same ACTIVE-pair join law as the dispatch-detail / cus-workspace reads
    // (SIL-1020 round 27): the pair row is the live relation authority.
    .leftJoin(s.tripPairs, and(
      eq(s.tripPairs.id, s.trips.activeTripPairId),
      eq(s.tripPairs.status, 'ACTIVE'),
    ))
    .where(and(
      eq(s.shipmentFulfillments.shipmentId, shipmentId),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .orderBy(asc(s.shipmentFulfillments.id));
  // Partner leg lot names — one lookup for every pair this lot rides. The
  // partner is the OTHER trip of the pair (first vs second).
  const pairIds = [...new Set(rows.map((row) => row.pairId).filter((id): id is number => id != null))];
  const pairLegLots = pairIds.length === 0 ? [] : await db.select({
    pairId: s.tripPairs.id,
    tripId: s.trips.id,
    tradeDirection: s.shipments.tradeDirection,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
  }).from(s.tripPairs)
    .innerJoin(s.trips, or(eq(s.trips.id, s.tripPairs.firstTripId), eq(s.trips.id, s.tripPairs.secondTripId)))
    .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .leftJoin(s.shipments, eq(s.shipments.id, sql`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`))
    .where(inArray(s.tripPairs.id, pairIds));
  const factsByContainerId = new Map<number, {
    pairKind: TripPairKind | null;
    classification: DispatchClassification;
    pairPartnerName: string | null;
  }>();
  for (const row of rows) {
    if (row.shipmentContainerId == null || factsByContainerId.has(row.shipmentContainerId)) continue;
    const pairKind = row.pairKind === 'KEP' || row.pairKind === 'KET_HOP' ? row.pairKind : null;
    const partnerLeg = pairKind != null && row.tripId != null
      ? pairLegLots.find((leg) => leg.pairId === row.pairId && leg.tripId !== row.tripId)
      : undefined;
    factsByContainerId.set(row.shipmentContainerId, {
      pairKind,
      // SIL-1020 (K3.40) — the ACTIVE pair is the live authority here too:
      // the chi tiết lô screen can never disagree with /dispatch-detail about
      // one pair's relation (LCL/LCL_PICKUP rows keep their Lẻ label).
      classification: classificationWithActivePair(row.dispatchClassification, pairKind) ?? fallbackClassification,
      pairPartnerName: partnerLeg
        ? billOrBookNumberFor(partnerLeg.tradeDirection, partnerLeg.blNumber, partnerLeg.bookingRef)
        : null,
    });
  }
  return containers.map((container) => ({
    ...container,
    ...(factsByContainerId.get(container.id) ?? {
      pairKind: null,
      classification: fallbackClassification,
      pairPartnerName: null,
    }),
  }));
}

/** SIL-688 r2: the lot's live-trip fact for the delete gate — TRUE iff a trip
 *  row is linked to the lot (directly via trips.shipment_id, or through the
 *  lot's fulfillment) while not soft-deleted and not CANCELED. Byte-for-byte
 *  the law softDeleteShipment re-checks server-side: planned fulfillments
 *  (carrier allocations with no trip yet) and canceled legs never block. */
export async function shipmentHasLiveTrips(shipmentId: number, executor: Executor = db): Promise<boolean> {
  const [liveTrip] = await executor.select({ id: s.trips.id })
    .from(s.trips)
    .leftJoin(s.shipmentFulfillments, eq(s.trips.fulfillmentId, s.shipmentFulfillments.id))
    .where(and(
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
      or(
        eq(s.trips.shipmentId, shipmentId),
        eq(s.shipmentFulfillments.shipmentId, shipmentId),
      ),
    ))
    .limit(1);
  return liveTrip != null;
}

export async function listShipmentCarrierAssignments(shipmentId: number, executor: Executor = db) {
  return executor.select({
    fulfillmentId: s.shipmentFulfillments.id,
    fulfillmentVersion: s.shipmentFulfillments.version,
    shipmentContainerId: s.shipmentFulfillments.shipmentContainerId,
    containerTypeCode: s.containerTypes.code,
    containerTypeName: s.containerTypes.name,
    carrierType: s.shipmentFulfillments.plannedCarrierType,
    externalCarrierId: s.shipmentFulfillments.plannedExternalCarrierId,
    externalCarrierName: CUSTOMER_OPERATIONAL_NAME,
    // SIL-1508 (DIS-09) — external driver contact rides the same read-through
    // law as the plate (SIL-714): the live trip's trip_carrier_info contact,
    // else the planned fulfillment fields. Without these two columns the
    // ledger's PHÂN XE row seeded empty and the "Tài xế:" readback chip could
    // never render (QA retest 02/12, fixture SHP-2612-00047).
    externalDriverName: sql<string | null>`coalesce(${s.tripCarrierInfo.externalDriverName}, ${s.shipmentFulfillments.plannedExternalDriverName})`,
    externalDriverPhone: sql<string | null>`coalesce(${s.tripCarrierInfo.externalDriverPhone}, ${s.shipmentFulfillments.plannedExternalDriverPhone})`,
    // SIL-1508 (DIS-09) — the row's stored estimates. The Sửa-lô drawer's
    // driver-contact save reuses the atomic plan endpoint (/dispatch-detail's
    // own, same ADMIN/MANAGER/DISPATCHER role law), whose strict contract
    // requires the estimates echo; the drawer sends these values back
    // unchanged so a contact-only save never rewrites the dispatcher's
    // numbers.
    plannedRevenue: s.shipmentFulfillments.plannedRevenue,
    plannedCarrierCost: s.shipmentFulfillments.plannedCarrierCost,
    // SIL-1160 (K10.16): whether the fulfillment rides a LIVE trip (not
    // soft-deleted, not CANCELED) — the same law as the lot-level
    // hasLiveTrips and the drawer's per-row Xóa guard. The Sửa lô form reads
    // it per container so a dispatched row refuses deletion with its reason
    // instead of dying silently in the save's reconcile. The trips partial
    // unique index (one non-canceled trip per fulfillment) keeps the join
    // single-row.
    hasLiveTrip: sql<boolean>`${s.trips.id} is not null`,
  })
    .from(s.shipmentFulfillments)
    .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.shipmentFulfillments.shipmentContainerId))
    .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
    .leftJoin(s.customers, eq(s.customers.id, s.shipmentFulfillments.plannedExternalCarrierId))
    .leftJoin(s.trips, and(
      eq(s.trips.fulfillmentId, s.shipmentFulfillments.id),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
    ))
    .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
    .where(and(
      eq(s.shipmentFulfillments.shipmentId, shipmentId),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .orderBy(asc(s.shipmentFulfillments.id));
}

export async function listShipmentStatusHistory(shipmentId: number, executor: Executor = db) {
  const rows = await executor.select().from(s.shipmentStatusHistory)
    .where(eq(s.shipmentStatusHistory.shipmentId, shipmentId))
    .orderBy(desc(s.shipmentStatusHistory.changedAt));
  return rows.map((row) => normalizeShipmentStatusHistoryRow(row));
}

export async function getShipmentDetail(id: number, actor?: AuthUser): Promise<ShipmentDetail> {
  // Fetch the shipment first so a missing row 404s cleanly rather than
  // returning an empty payload.
  const shipment = await getShipment(id);
  // Join the customer name so the detail page can show a readable label.
  // leftJoin keeps the row even if the
  // customer was hard-deleted (customerName = null in that case).
  const [joined] = await db.select({
    customerName: CUSTOMER_OPERATIONAL_NAME,
    cargoTypeName: s.cargoTypes.name,
    // FB-107: LCL lift/drop points — see PICKUP_WAREHOUSE_OPERATIONAL_NAME.
    pickupWarehouseSiteName: PICKUP_WAREHOUSE_OPERATIONAL_NAME,
    pickupWarehouseSiteType: detailPickupWarehouseSite.siteType,
  })
    .from(s.shipments)
    .leftJoin(s.customers, and(eq(s.customers.id, s.shipments.customerId), isNull(s.customers.deletedAt)))
    .leftJoin(s.cargoTypes, eq(s.cargoTypes.id, s.shipments.cargoTypeId))
    .leftJoin(detailPickupWarehouseSite, eq(s.shipments.pickupWarehouseSiteId, detailPickupWarehouseSite.id))
    .where(eq(s.shipments.id, id));
  const [containers, documents, declarations, statusHistory, pendingChangeRequests, podReviews, carrierAssignments, accountingLock, costLock, freightRate, hasLiveTrips, documentSetFact, additionalPickupWarehouses, depositTracker] = await Promise.all([
    listShipmentContainers(id),
    listShipmentDocuments(id),
    listShipmentDeclarations(id),
    listShipmentStatusHistory(id),
    listPendingShipmentChangeRequests(id),
    listShipmentPodReviewItems(id),
    listShipmentCarrierAssignments(id),
    getShipmentAccountingLock(id),
    // SIL-1054 (K3.92) — the edit-form freeze needs the cost lock on the wire.
    getShipmentCostLock(id),
    getShipmentFreightRateView(id),
    shipmentHasLiveTrips(id),
    // SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the lot's original-document-set state.
    getLatestShipmentDocumentSetFact(id),
    // SIL-765 — the lot's ADDITIONAL "Kho lấy hàng" points (2..N), short-name
    // authority on the site like the primary point above.
    db.select({
      id: s.shipmentPickupWarehouses.id,
      siteId: s.shipmentPickupWarehouses.siteId,
      // Same short-name authority as the primary point (operationalName
      // coalesce) — a kho with an empty short_name must not vanish from the
      // detail join.
      siteName: operationalName(s.operationalSites.shortName, s.operationalSites.name),
      name: s.shipmentPickupWarehouses.name,
      position: s.shipmentPickupWarehouses.position,
    })
      .from(s.shipmentPickupWarehouses)
      .leftJoin(s.operationalSites, eq(s.operationalSites.id, s.shipmentPickupWarehouses.siteId))
      .where(eq(s.shipmentPickupWarehouses.shipmentId, id))
      .orderBy(asc(s.shipmentPickupWarehouses.position)),
    // SIL-878 — the lot's cược tracker row (one per lot by the intake law;
    // recordDepositFromIntake is idempotent on shipmentId). One indexed
    // lookup — the amount rides along for the identity form's display.
    db.select({ depositAmount: s.depositRefundTrackers.depositAmount })
      .from(s.depositRefundTrackers)
      .where(eq(s.depositRefundTrackers.shipmentId, id))
      .limit(1),
  ]);
  const shipmentWithCustomer = {
    ...shipment,
    // Hybrid display (MasterDataNhaMay §2.1 rule 4): the raw free-text name
    // stands in whenever no catalog customer is linked (Lệnh chạy ngoài).
    // isAdHoc / rawCustomerName / rawRouteName ride the row spread above.
    customerName: joined?.customerName ?? shipment.rawCustomerName ?? null,
    cargoTypeName: joined?.cargoTypeName ?? null,
    // A lot with no warehouse site picked (ad-hoc, or an LCL lot saved before
    // the picker existed) keeps both null — the page then falls back to the
    // stored free text and finally '—'.
    pickupWarehouseSiteName: joined?.pickupWarehouseSiteName ?? null,
    pickupWarehouseSiteType: joined?.pickupWarehouseSiteType ?? null,
    // SIL-765 — kho lấy hàng bổ sung (điểm 2..N) của cùng lô; [] khi lô chỉ
    // có một điểm bốc hàng như trước.
    additionalPickupWarehouses,
    // SIL-878 — the cược tick reflects its persisted state (the linked
    // tracker row), so the identity form stops rendering a stale unchecked
    // box after the tick saved and synced.
    hasDeposit: depositTracker.length > 0,
    depositAmount: depositTracker[0]?.depositAmount != null
      ? Number(depositTracker[0].depositAmount)
      : null,
  };
  // SIL-1020 (K3.40) — the lot fallback when no fulfillment stamp exists: the
  // same chain the /shipments-detail ledger runs (hàng lẻ keeps Lẻ; Đóng kết
  // hợp reads Kết hợp; else Đơn).
  const fallbackClassification: DispatchClassification = shipment.cargoMode === CARGO_MODE.LCL
    ? 'LCL'
    : (shipment.isCombined ? 'COMBINED' : 'SINGLE');
  const decoratedContainers = await decorateContainersWithPortNames(
    await decorateContainersWithPairFacts(
      id,
      await decorateContainersWithIssuedVehicle(id, containers),
      fallbackClassification,
    ),
  );
  // SIL-1166 — the PHÂN LOẠI "Ghép (k/N)" tag's N: live member count of the
  // lot's merge groups (soft-deleted members keep the id but drop out of the
  // count). The group ids/order already ride the row spread above.
  const [revGroupMemberCount, costGroupMemberCount] = await Promise.all([
    shipment.revGroupId == null ? Promise.resolve(null) : db.select({ memberCount: sql<number>`count(*)` })
      .from(s.shipments)
      .where(and(eq(s.shipments.revGroupId, shipment.revGroupId), isNull(s.shipments.deletedAt)))
      .then((rows) => Number(rows[0]?.memberCount ?? 0)),
    shipment.costGroupId == null ? Promise.resolve(null) : db.select({ memberCount: sql<number>`count(*)` })
      .from(s.shipments)
      .where(and(eq(s.shipments.costGroupId, shipment.costGroupId), isNull(s.shipments.deletedAt)))
      .then((rows) => Number(rows[0]?.memberCount ?? 0)),
  ]);
  return {
    shipment: {
      ...shipmentWithCustomer,
      revGroupMemberCount,
      costGroupMemberCount,
      pricingProjection: await buildShipmentPricingProjection(shipment, containers),
      effectiveFactoryName: await resolveEffectiveFactoryName(shipment, decoratedContainers),
      routeName: await resolveEffectiveRouteName(shipment, decoratedContainers),
    },
    containers: decoratedContainers,
    documents,
    declarations,
    statusHistory,
    pendingChangeRequests,
    podReviews,
    carrierAssignments,
    hasLiveTrips,
    accountingLock,
    costLock,
    // SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the review page's original-document-set
    // card; `editable` carries the server's writer gate (ADMIN/MANAGER/CUS on
    // an unlocked lot), same posture as the custody summary.
    documentSet: buildShipmentDocumentSetSummary(documentSetFact, actor ?? null, accountingLock != null),
    // SIL-1095 (KB §1.4.3, K1.13) — the five-lane chi tiết lô status summary,
    // derived from existing facts only (no new DB state).
    statusSummary: await getShipmentStatusSummary({
      shipmentId: id,
      customerId: shipment.customerId,
      billingDocumentId: accountingLock?.billingDocumentId ?? null,
      documentSet: buildShipmentDocumentSetSummary(documentSetFact, actor ?? null, accountingLock != null),
      podItems: podReviews,
    }),
    // Auto freight pricing read model (docx §2-D): the latest frozen snapshot
    // + formula trace + any debit-note override. Read-only for every role —
    // overrides go through the financial endpoint (ACCOUNTANT+).
    freightRate,
  };
}

/**
 * Resolve the factory display label for the detail-page header.
 *
 * Priority (mirrors cus-workspace `effectiveFactoryNames`):
 *   1. `shipments.factoryName` legacy free-text (set directly by CUS intake).
 *   2. Every FROZEN snapshot label first — `shipments.factoryNameSnapshot`,
 *      then the first non-null `shipment_containers.factoryNameSnapshot`
 *      (SIL-1091, K3.103): a master-data rename never leaks into a running
 *      lot.
 *   3. Live catalog fallbacks for rows the backfill could not fill:
 *      `shipments.operational_site_id` → catalog short name, then first
 *      non-null `shipment_containers.operational_site_id` → catalog short
 *      name. Catches the common case where a per-container factory was
 *      assigned (e.g. ASKEY-2 on a specific container) but the shipment-level
 *      factory fields are still empty — reported 2026-09-07 by Long Minh's
 *      CUS user when the detail header showed "—" despite `XƯỞNG 2` set.
 */
async function resolveEffectiveFactoryName(
  shipment: Awaited<ReturnType<typeof getShipment>>,
  containers: ShipmentDetail['containers'],
): Promise<string | null> {
  const legacy = typeof shipment.factoryName === 'string' ? shipment.factoryName.trim() : '';
  if (legacy) return legacy;
  const shipmentSnapshot = typeof shipment.factoryNameSnapshot === 'string' ? shipment.factoryNameSnapshot.trim() : '';
  if (shipmentSnapshot) return shipmentSnapshot;
  const siteIds = new Set<number>();
  if (shipment.operationalSiteId != null) siteIds.add(shipment.operationalSiteId);
  for (const container of containers) {
    if (container.operationalSiteId != null) siteIds.add(container.operationalSiteId);
  }
  const containerSnapshot = containers
    .map((container) => (typeof container.factoryNameSnapshot === 'string' ? container.factoryNameSnapshot.trim() : ''))
    .find((label) => label !== '');
  if (containerSnapshot) return containerSnapshot;
  if (siteIds.size === 0) return null;
  const siteRows = await db.select({
    id: s.operationalSites.id,
    shortName: sql<string>`coalesce(nullif(btrim(${s.operationalSites.shortName}), ''), ${s.operationalSites.name})`,
  }).from(s.operationalSites)
    .where(inArray(s.operationalSites.id, [...siteIds]));
  const byId = new Map<number, string>();
  for (const row of siteRows) byId.set(row.id, row.shortName);
  if (shipment.operationalSiteId != null) {
    const resolved = byId.get(shipment.operationalSiteId);
    if (resolved) return resolved;
  }
  for (const container of containers) {
    if (container.operationalSiteId == null) continue;
    const resolved = byId.get(container.operationalSiteId);
    if (resolved) return resolved;
  }
  return null;
}

/**
 * Route display label for the detail-page header — the same fact the overview
 * rows show (cards 101026163040 / FB-074). Mirrors the list authority
 * `coalesce(container.routeId, shipment.routeId)` (shipment-queries
 * list-summaries) and falls back to the ad-hoc free text, so a container-less
 * LCL lot still displays the route its overview line carries.
 */
async function resolveEffectiveRouteName(
  shipment: Awaited<ReturnType<typeof getShipment>>,
  containers: ShipmentDetail['containers'],
): Promise<string | null> {
  const routeIds: number[] = [];
  // Container routes lead: the overview identity line maps the containers
  // first (`c.routeName ?? row.routeName`) and only shows the lot route when
  // the lot has no containers at all.
  for (const container of containers) {
    if (container.routeId != null && !routeIds.includes(container.routeId)) routeIds.push(container.routeId);
  }
  if (shipment.routeId != null && !routeIds.includes(shipment.routeId)) routeIds.push(shipment.routeId);
  if (routeIds.length > 0) {
    const rows = await db.select({
      id: s.routes.id,
      name: operationalName(s.routes.shortName, s.routes.name),
    }).from(s.routes)
      .where(inArray(s.routes.id, routeIds));
    const byId = new Map(rows.map((row) => [row.id, row.name]));
    for (const routeId of routeIds) {
      const label = byId.get(routeId);
      if (label) return label;
    }
  }
  const raw = typeof shipment.rawRouteName === 'string' ? shipment.rawRouteName.trim() : '';
  return raw || null;
}
