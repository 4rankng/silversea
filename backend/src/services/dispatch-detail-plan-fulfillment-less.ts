/**
 * Dispatch detail plan — fulfillment-less branch (BUG 5 secondary, 9e ruling
 * 2026-09-12): READY_FOR_DISPATCH containers that never decomposed into
 * shipment fulfillments (the historical becomesReady hole; the write paths
 * now decompose, but rows stuck BEFORE that fix must still surface so
 * dispatchers can allocate them).
 *
 * Shape contract: rows come back in the SAME select shape the base
 * listDispatchDetailPlanRows query produces, with the fulfillment-owned
 * fields nulled (fulfillmentId/version, planned carrier block, estimates,
 * classification falls back to 'SINGLE') so the existing row mapper renders
 * them untouched: taskStatus 'READY', carrier cell unassigned.
 *
 * Filter parity with the base query: date/hour (container appointment →
 * shipment expectedDeliveryDate fallback, identical to
 * dispatchDetailTransportDateSql), zone/port/delivery-point/direction, q
 * search (container number included), accountant customer scope. Rows are
 * inherently unassigned, so an ASSIGNED or AWAITING_PLATE assignmentStatus
 * filter excludes the branch entirely. A null transport date only appears
 * when no date filter is set (it cannot equal any specific date).
 */
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { operationalName } from '../db/master-data-name';
import type { Tx } from './dispatch-planning-utils.service';
import {
  CUSTOMER_OPERATIONAL_NAME,
  ROUTE_OPERATIONAL_NAME,
  buildPattern,
  dispatchDetailDataStatusSql,
  shipmentQSearchPredicate,
} from './dispatch-planning-utils.service';
import * as s from '../db/schema';
import { ApiError } from '../errors';
import { ensureShipmentFulfillmentsInTx } from './shipment-fulfillment.service';
import { assertActorCanAccessShipment } from './shipment-coordination.service';
import { runInTx } from '../lib/tx';

// SIL-939 — the lot's OWN vehicle class (rev side), the sourcing-gate signal
// an ungrouped LCL lot carries (same alias const as the main rows query).
const revVehicleSizeClassTable = alias(s.vehicleSizeClasses, 'rev_vehicle_size_class');

// SIL-1538 — the branch row's factory site resolves through the container's
// own operational_site_id (distinct from the shipment-level delivery-site
// join), aliased so the live catalog name never collides with the base join.
const containerFactorySite = alias(s.operationalSites, 'container_factory_site');

export interface FulfillmentLessFilters {
  q?: string;
  date?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  direction?: string | null;
  pickupIds?: number[] | null;
  dropoffIds?: number[] | null;
  deliveryPointIds?: number[] | null;
  hourFrom?: number | null;
  hourTo?: number | null;
  zone?: string | null;
  assignmentStatus?: 'UNASSIGNED' | 'AWAITING_PLATE' | 'ASSIGNED' | null;
  /** Exact-match customer scope (card 20260926_50 ribbon combobox). */
  customerId?: number | null;
  /** COMPLETE/MISSING intake-data predicate (card 20260926_50 ribbon select). */
  dataStatus?: 'COMPLETE' | 'MISSING' | null;
  /** Card 20260927_61: assignment-scoped filters — this branch is inherently
   *  unassigned, so any of them (other than the route) empties it. */
  truckPlate?: string | null;
  driverId?: number | null;
  carrierClass?: 'OWN' | 'EXTERNAL' | null;
  trailerType?: string | null;
  /** Route of the LOT — this branch DOES carry route parity. */
  routeId?: number | null;
  /** Card 171026154000: lot cargo mode. The branch is container-keyed and
   *  LCL lots own no containers (decomposition guard), so 'LCL' empties it
   *  and 'FCL' keeps it whole — both through the plain lot predicate. */
  cargoMode?: 'FCL' | 'LCL' | null;
}

const TRANSPORT_DATE_SQL = sql<string>`coalesce(
  date(${s.shipmentContainers.customerAppointmentAt} at time zone 'Asia/Ho_Chi_Minh'),
  ${s.shipments.expectedDeliveryDate}
)`;

const RUN_MINUTES_SQL = sql<number>`(extract(hour from ${s.shipmentContainers.customerAppointmentAt} at time zone 'Asia/Ho_Chi_Minh') * 60 + extract(minute from ${s.shipmentContainers.customerAppointmentAt} at time zone 'Asia/Ho_Chi_Minh'))`;

/**
 * Full-parity conditions shared by the rows select and the count query —
 * every filter the base list applies that can target this branch's tables.
 */
export function buildFulfillmentLessConditions(filters: FulfillmentLessFilters, accountantCustomerIds: number[] | null): SQL[] {
  return [
    isNull(s.shipments.deletedAt),
    eq(s.shipments.status, 'READY_FOR_DISPATCH'),
    // Only containers with NO live fulfillment: a canceled-only history
    // counts as none (the lot resurfaces here until re-decomposed).
    sql`not exists (
      select 1 from ${s.shipmentFulfillments} f
      where f.shipment_container_id = ${s.shipmentContainers.id}
        and f.canceled_at is null
    )`,
    accountantCustomerIds ? inArray(s.shipments.customerId, accountantCustomerIds) : undefined,
    filters.direction ? eq(s.shipments.tradeDirection, filters.direction as 'IMPORT' | 'EXPORT') : undefined,
    filters.date ? sql`${TRANSPORT_DATE_SQL} = ${filters.date}` : undefined,
    filters.dateFrom ? sql`${TRANSPORT_DATE_SQL} >= ${filters.dateFrom}` : undefined,
    filters.dateTo ? sql`${TRANSPORT_DATE_SQL} <= ${filters.dateTo}` : undefined,
    filters.pickupIds ? inArray(s.shipmentContainers.pickupPortId, filters.pickupIds) : undefined,
    filters.dropoffIds ? inArray(s.shipmentContainers.dropoffPortId, filters.dropoffIds) : undefined,
    filters.deliveryPointIds ? inArray(s.shipments.operationalSiteId, filters.deliveryPointIds) : undefined,
    filters.hourFrom != null ? sql`${RUN_MINUTES_SQL} >= ${filters.hourFrom}` : undefined,
    filters.hourTo != null ? sql`${RUN_MINUTES_SQL} <= ${filters.hourTo}` : undefined,
    filters.zone ? sql`(
      exists (select 1 from ${s.ports} pz where pz.id = ${s.shipmentContainers.pickupPortId} and pz.dispatch_zone = ${filters.zone} and pz.deleted_at is null)
      or exists (select 1 from ${s.ports} pz where pz.id = ${s.shipmentContainers.dropoffPortId} and pz.dispatch_zone = ${filters.zone} and pz.deleted_at is null)
    )` : undefined,
    // Card 20260926_50 ribbon parity: exact customer scope and the shared
    // COMPLETE/MISSING intake-data predicate.
    filters.customerId ? eq(s.shipments.customerId, filters.customerId) : undefined,
    filters.dataStatus ? dispatchDetailDataStatusSql(filters.dataStatus) : undefined,
    // Card 20260927_61 route parity: the lot route (same FCL fallback as the
    // rows join below), lot-first per ruling.
    filters.routeId ? sql`exists (select 1 from ${s.routes} r where r.id = (case when ${s.shipments.cargoMode} = 'FCL'
      then coalesce(${s.shipmentContainers.routeId}, ${s.shipments.routeId})
      else ${s.shipments.routeId} end) and r.id = ${filters.routeId})` : undefined,
    // Card 171026154000: same lot column the fulfillment branch filters on —
    // the fulfillment's own cargo_mode is written 1:1 from it at decomposition.
    filters.cargoMode ? eq(s.shipments.cargoMode, filters.cargoMode) : undefined,
    shipmentQSearchPredicate(buildPattern(filters.q), { containerNumber: true }),
  ].filter((c): c is SQL => c != null);
}

/** The branch is inherently unassigned — an ASSIGNED or AWAITING_PLATE
 *  (QA 28/11 UX-05) filter, or any assignment-scoped _61 filter
 *  (plate/driver/carrier class/trailer type), empties it; the route filter
 *  keeps it (route parity is real here). */
function branchActive(filters: FulfillmentLessFilters): boolean {
  return (filters.assignmentStatus == null || filters.assignmentStatus === 'UNASSIGNED')
    && filters.truckPlate == null
    && filters.driverId == null
    && filters.carrierClass == null
    && filters.trailerType == null;
}

export async function listFulfillmentLessReadyRows(
  tx: Tx,
  filters: FulfillmentLessFilters,
  accountantCustomerIds: number[] | null,
  limit: number,
  offset: number,
  containerIds?: number[],
) {
  if (!branchActive(filters) || containerIds?.length === 0) return [];
  return tx
    .select({
      // Fulfillment-owned fields are structurally absent on this branch.
      fulfillmentId: sql<null>`null`,
      fulfillmentVersion: sql<null>`null`,
      fulfillmentType: sql<string>`'FCL_CONTAINER'`,
      cargoMode: sql<string>`'FCL'`,
      plannedCarrierType: sql<null>`null`,
      plannedExternalCarrierId: sql<null>`null`,
      plannedExternalCarrierVehicleId: sql<null>`null`,
      plannedVehiclePlateNumber: sql<null>`null`,
      // SIL-1138 — same shape as the fulfillment branch (union member parity).
      plannedExternalDriverName: sql<null>`null`,
      plannedExternalDriverPhone: sql<null>`null`,
      // SIL-1241 — parity: fulfillment-less rows carry no staged override.
      plannedTrailerId: sql<null>`null`,
      plannedRevenue: sql<null>`null`,
      plannedCarrierCost: sql<null>`null`,
      plannedEndAt: sql<null>`null`,
      classification: sql<string>`'SINGLE'`,
      shipmentContainerId: s.shipmentContainers.id,
      siteSnapshot: sql<null>`null`,
      // SIL-1538 — the branch's nhà máy: the container's frozen factory
      // label, then the live site catalog name when the snapshot is missing
      // (the mapper reads them only on branch rows — fulfillment-owned rows
      // keep the fulfillment snapshot source).
      containerFactoryNameSnapshot: s.shipmentContainers.factoryNameSnapshot,
      containerFactorySiteName: operationalName(containerFactorySite.shortName, containerFactorySite.name),
      shipmentId: s.shipments.id,
      shipmentVersion: s.shipments.version,
      shipmentCode: s.shipments.shipmentCode,
      isCombined: s.shipments.isCombined,
      bookingRef: s.shipments.bookingRef,
      blNumber: s.shipments.blNumber,
      tradeDirection: s.shipments.tradeDirection,
      customerAppointmentAt: s.shipmentContainers.customerAppointmentAt,
      closingAt: s.shipments.closingAt,
      plannedReturnAt: s.shipments.plannedReturnAt,
      // SIL-645 (id 750): structurally null here — this branch is FCL-container
      // scoped ('FCL' below), so the legacy LCL derivation can never fire and
      // there is no fulfillment for a trip to join. The columns exist only to
      // keep the union shape identical to the fulfillment branch.
      expectedDeliveryDate: s.shipments.expectedDeliveryDate,
      tripPlannedStartAt: sql<null>`null`,
      tripPlannedEndAt: sql<null>`null`,
      transportDate: TRANSPORT_DATE_SQL,
      operationalNotes: s.shipments.operationalNotes,
      customerNotes: s.shipments.customerNotes,
      packageType: s.shipments.packageType,
      packageCount: s.shipments.packageCount,
      cargoWeightKg: s.shipments.cargoWeightKg,
      // FB-092 LCL fields — shipment-level, so both row families read the
      // same group facts (branch rows are pre-fulfillment, where grouping
      // actually begins).
      cargoVolumeCbm: s.shipments.cargoVolumeCbm,
      costGroupId: s.shipments.costGroupId,
      costGroupOrder: s.shipments.costGroupOrder,
      // SIL-1166 — rev-group facts on the branch too: the shared row mapper
      // prints the PHÂN LOẠI "Ghép (k/N)" tag from either dimension, and the
      // union must keep one row shape.
      revGroupId: s.shipments.revGroupId,
      revGroupOrder: s.shipments.revGroupOrder,
      actualTruckNo: s.shipments.actualTruckNo,
      billingTruckNo: s.shipments.billingTruckNo,
      costVehicleClassId: s.shipments.costVehicleClassId,
      // No fulfillment ⇒ no vehicle-class join in this branch; the code path
      // can still resolve the class through costVehicleClassId when needed.
      costVehicleClassCode: sql<null>`null`,
      costVehicleClassName: sql<null>`null`,
      // SIL-939 — the lot's own rev-side class resolves for real here too:
      // pre-grouping LCL branch rows gate the sourcing law exactly like
      // their post-decompose siblings.
      revVehicleClassCode: revVehicleSizeClassTable.code,
      revVehicleClassName: revVehicleSizeClassTable.name,
      customerId: s.customers.id,
      customerName: CUSTOMER_OPERATIONAL_NAME,
      routeName: ROUTE_OPERATIONAL_NAME,
      // SIL-796 — the pricing key's route half, the SAME effective-route
      // coalesce the routes join below uses, so a pre-decompose branch row
      // prices against the route its "Tuyến" column names.
      routeId: sql<number | null>`case when ${s.shipments.cargoMode} = 'FCL'
        then coalesce(${s.shipmentContainers.routeId}, ${s.shipments.routeId})
        else ${s.shipments.routeId} end`,
      operationalSiteId: s.shipments.operationalSiteId,
      // FB-105 §3 — the LCL Nâng/Trả free-text fallback must exist on BOTH row
      // families (this branch has no fulfillment snapshot), or the shared row
      // type union and the LCL Nâng/Trả mapping stop typechecking.
      pickupLocation: s.shipments.pickupLocation,
      deliveryLocation: s.shipments.deliveryLocation,
      containerNumber: s.shipmentContainers.containerNumber,
      // SIL-591 — same per-container tờ khai field as the fulfillment-owned
      // branch: one row shape, one mapping.
      containerDeclarationNumber: s.shipmentContainers.declarationNumber,
      containerCargoWeightKg: s.shipmentContainers.cargoWeightKg,
      containerTypeId: s.shipmentContainers.containerTypeId,
      containerTypeName: s.containerTypes.name,
      containerTypeCode: s.containerTypes.code,
      pickupPortId: s.shipmentContainers.pickupPortId,
      dropoffPortId: s.shipmentContainers.dropoffPortId,
      tripId: sql<null>`null`,
      tripStatus: sql<null>`null`,
      // No fulfillment ⇒ no trip ⇒ no active pair; keep the row shape aligned
      // with the fulfillment-owned branch so the shared dispatch mapping
      // (pairStatus/pairKind reads) typechecks and yields null.
      activeTripPairId: sql<null>`null`,
      pairKind: sql<null>`null`,
      pairStatus: sql<null>`null`,
    })
    .from(s.shipments)
    .innerJoin(s.shipmentContainers, eq(s.shipmentContainers.shipmentId, s.shipments.id))
    .innerJoin(s.customers, eq(s.shipments.customerId, s.customers.id))
    .leftJoin(s.containerTypes, eq(s.shipmentContainers.containerTypeId, s.containerTypes.id))
    .leftJoin(s.operationalSites, eq(s.shipments.operationalSiteId, s.operationalSites.id))
    // SIL-1538 — the container's OWN factory site: the join above is the
    // shipment's delivery site (a different site), so the live-name fallback
    // resolves through this one.
    .leftJoin(containerFactorySite, eq(containerFactorySite.id, s.shipmentContainers.operationalSiteId))
    // Same container → shipment FCL fallback as the fulfillment-owned rows
    // query (QA-045): a route-less container on a routed lot shows the lot's
    // route here too. Local — the shared util feeds the master plan's INNER
    // join, whose row-set semantics must not change.
    .leftJoin(s.routes, eq(s.routes.id, sql<number>`case when ${s.shipments.cargoMode} = 'FCL'
      then coalesce(${s.shipmentContainers.routeId}, ${s.shipments.routeId})
      else ${s.shipments.routeId} end`))
    // SIL-939 — rev-side class join backing the sourcing gate.
    .leftJoin(revVehicleSizeClassTable, eq(revVehicleSizeClassTable.id, s.shipments.revVehicleClassId))
    .where(and(...buildFulfillmentLessConditions(filters, accountantCustomerIds),
      containerIds ? inArray(s.shipmentContainers.id, containerIds) : undefined))
    .orderBy(sql`coalesce(${TRANSPORT_DATE_SQL}, '9999-12-31') asc`, s.shipmentContainers.id)
    .limit(limit)
    .offset(offset);
}

export async function countFulfillmentLessReadyRows(
  tx: Tx,
  filters: FulfillmentLessFilters,
  accountantCustomerIds: number[] | null,
): Promise<number> {
  if (!branchActive(filters)) return 0;
  const rows = await tx
    .select({ total: sql<number>`count(*)` })
    .from(s.shipments)
    .innerJoin(s.shipmentContainers, eq(s.shipmentContainers.shipmentId, s.shipments.id))
    .innerJoin(s.customers, eq(s.shipments.customerId, s.customers.id))
    .where(and(...buildFulfillmentLessConditions(filters, accountantCustomerIds)));
  return Number(rows[0]?.total ?? 0);
}

/** Sort keys the merge shares with the base query's priority order. */
export interface DetailPlanSortRow {
  fulfillmentType: string;
  containerTypeCode: string | null;
  tradeDirection: string | null;
  transportDate: string | null;
  fulfillmentId: number | null;
  shipmentContainerId: number | null;
}

/**
 * Merge comparator mirroring dispatchDetailPriorityOrderSql: cargo rank,
 * direction rank, transport date (nulls last), then source and stable id.
 * Keep the source rank explicit so large fulfillment ids cannot collide
 * with the independent container-id space.
 */
export function compareDetailPlanRows(a: DetailPlanSortRow, b: DetailPlanSortRow): number {
  const cargoRank = (row: DetailPlanSortRow) => (row.fulfillmentType === 'LCL_SHIPMENT' ? 3
    : row.containerTypeCode?.startsWith('20') ? 1
    : row.containerTypeCode?.startsWith('40') ? 2
    : 4);
  const directionRank = (row: DetailPlanSortRow) => (row.tradeDirection === 'IMPORT' ? 1
    : row.tradeDirection === 'EXPORT' ? 2
    : 3);
  const dateKey = (row: DetailPlanSortRow) => row.transportDate ?? '9999-12-31';
  const sourceRank = (row: DetailPlanSortRow) => row.fulfillmentId == null ? 1 : 0;
  const idKey = (row: DetailPlanSortRow) => row.fulfillmentId ?? row.shipmentContainerId ?? 0;
  return cargoRank(a) - cargoRank(b)
    || directionRank(a) - directionRank(b)
    || dateKey(a).localeCompare(dateKey(b))
    || sourceRank(a) - sourceRank(b)
    || idKey(a) - idKey(b);
}

/**
 * Decompose entrypoint for the fulfillment-less branch (9e ruling, point d):
 * the editor cannot target a branch row (no fulfillmentId), so this governed
 * write decomposes the lot and returns the fresh fulfillment for that
 * container. Idempotent via the durable command registry — a replay returns
 * the SAME fulfillment, never a second row.
 */
export async function decomposeFulfillmentLessContainer(input: {
  shipmentId: number;
  containerId: number;
  expectedShipmentVersion: number;
  actorId: number;
  actor: { userId: number; role: string };
}): Promise<{ fulfillmentId: number; fulfillmentVersion: number; shipmentId: number; shipmentVersion: number }> {
  return runInTx(undefined, async (tx) => {
    await assertActorCanAccessShipment(tx, input.shipmentId, input.actor as never, { write: true });
    const [shipment] = await tx.select({ id: s.shipments.id, version: s.shipments.version })
      .from(s.shipments)
      .where(and(eq(s.shipments.id, input.shipmentId), isNull(s.shipments.deletedAt)))
      .for('update')
      .limit(1);
    if (!shipment) throw new ApiError(404, 'Không tìm thấy lô hàng.');
    if (shipment.version !== input.expectedShipmentVersion) {
      throw new ApiError(409, 'Lô hàng đã thay đổi. Vui lòng tải lại.');
    }
    const [container] = await tx.select({ id: s.shipmentContainers.id })
      .from(s.shipmentContainers)
      .where(and(eq(s.shipmentContainers.id, input.containerId), eq(s.shipmentContainers.shipmentId, input.shipmentId)))
      .limit(1);
    if (!container) throw new ApiError(404, 'Không tìm thấy container của lô hàng.');
    const rows = await ensureShipmentFulfillmentsInTx(tx, {
      shipmentId: input.shipmentId,
      actorId: input.actorId,
      allowClerkIntake: true,
    });
    const fresh = rows.find((row) => row.shipmentContainerId === input.containerId)
      ?? rows[0];
    if (!fresh) throw new ApiError(409, 'Lô hàng không thể phân tách tác vụ.');
    const [after] = await tx.select({ version: s.shipments.version })
      .from(s.shipments).where(eq(s.shipments.id, input.shipmentId)).limit(1);
    return {
      fulfillmentId: fresh.id,
      fulfillmentVersion: fresh.version,
      shipmentId: shipment.id,
      shipmentVersion: after?.version ?? input.expectedShipmentVersion,
    };
  });
}
