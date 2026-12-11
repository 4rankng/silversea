/**
 * dispatch-planning detail-plan ROW READS — row union, filters, facets, and the
 * display helpers every detail-plan surface renders with.
 * Structure-only split of dispatch-planning-detail-plan.service.ts (same LOC
 * budget law): READ side lives here, mutations stay in the write module. The
 * dependency is one-way (write imports loadPlannedDrivers), never cyclic.
 */
import { CUSTOMER_OPERATIONAL_NAME, PORT_OPERATIONAL_NAME, ROUTE_OPERATIONAL_NAME, SITE_OPERATIONAL_NAME, DISPATCH_BUSINESS_TIME_ZONE, INTERNAL_FLEET_CARRIER_NAME, Tx, assertDispatchReadActor, buildPattern, dispatchDetailDataStatusSql, dispatchDetailTransportDateSql, loadDeclarationNumbers, normalizeDate, normalizeLimit, redactDispatchSiteForAccountant, requireAccountantDispatchScope, toFrozenSiteSummary, shipmentQSearchPredicate } from './dispatch-planning-utils.service';
import { DISPATCH_DETAIL_PLAN_CARRIER_TYPES } from './dispatch-planning-commands.service';
import { loadDispatchExpenseNotes } from './dispatch-expense-notes.service';
import { compareDetailPlanRows, countFulfillmentLessReadyRows, listFulfillmentLessReadyRows } from './dispatch-detail-plan-fulfillment-less';
import { dispatchDetailAssignedSql, dispatchDetailAwaitingPlateSql, dispatchDetailLiveTripJoinSql, dispatchDetailUnassignedSql } from './dispatch-detail-plan-assignment-sql';
import { classificationWithActivePair } from './trip-pair-rules.service';
// SIL-645 (id 750): the legacy-lot schedule derivation is ONE shared law —
// the exact pure function the overview list renders (cus-workspace-mapping,
// no db access), imported rather than duplicated so the two surfaces can
// never drift in what time a lot's schedule carries.
import { deriveLegacyScheduleInstant } from './cus-workspace-mapping.service';
import { resolveDeclaredCargoWeightKg } from './freight-rate-snapshot-lifecycle.service';
import { positiveWeightKg } from './freight-lot-basis';
import { listDetailPlanPageKeys, pageKeyPredicate } from './dispatch-detail-plan-page';
import { requireDispatchZone } from './dispatch-detail-plan-zones.service';
import { getActiveAssignmentsByTruckIds, loadSameNameLinkedDriverAccounts } from './truck-driver-assignment.service';
import { normalizeDriverName, resolveDriverDeliveryLink } from './driver-delivery-eligibility';
import { db } from '../db';
import { ApiError } from '../errors';
import { and, asc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Role, TripStatus } from '@tingting/shared';
import * as s from '../db/schema';
import type { AuthUser } from '../middleware/auth';
// SIL-939 — the lot's OWN vehicle class (rev side, set at creation), aliased
// so the cost class and this class ride one row scan. The sourcing gate
// falls back to it when no COST group ever picked a class.
const revVehicleSizeClassTable = alias(s.vehicleSizeClasses, 'rev_vehicle_size_class');
/** Resolve planned OWN vehicle drivers in a batch; issued trips use their own
 * driver record below, never the truck's potentially newer roster. Carries
 * name + phone (FB-036, card 201026135900): the Điều phối block shows the
 * driver's SĐT beside the name for planned rows too. `driverUserId` feeds the
 * row's `driverLinked` flag (QA 28/11 F-E — the "Tài xế chưa liên kết" chip
 * reads it BEFORE a batch issue refuses the same link). */
export async function loadPlannedDrivers(tx: Tx, plates: string[]): Promise<Map<string, { driverName: string; driverPhone: string | null; driverLinked: boolean; driverLinkLabel: string | null; driverLinkMessage: string | null }>> {
  const uniquePlates = [...new Set(plates)];
  if (uniquePlates.length === 0) return new Map();
  const trucks = await tx.select({ id: s.trucks.id, plate: s.trucks.licensePlate })
    .from(s.trucks)
    .where(and(inArray(s.trucks.licensePlate, uniquePlates), isNull(s.trucks.deletedAt)));
  const assignments = await getActiveAssignmentsByTruckIds(tx, trucks.map((truck) => truck.id));
  // DSP-01 — the dupe trap: an assigned record without its own account link
  // may still be the person who receives orders through a same-name linked
  // profile. Candidates load once per call; the shared resolver decides.
  const sameNameLinked = await loadSameNameLinkedDriverAccounts(tx, [...assignments.values()]
    .filter((assignment) => assignment.driverUserId == null)
    .map((assignment) => assignment.driverName));
  return new Map(trucks.flatMap((truck) => {
    const assignment = assignments.get(truck.id);
    if (!assignment) return [];
    // DSP-01 — ONE verdict for the chip, the Admin panel and the issue guard:
    // the full tuple (profile status + account row) plus the same-name linked
    // fallback, never `userId != null` alone (the partial check that made
    // Admin and Dispatch disagree).
    const { verdict } = resolveDriverDeliveryLink(
      {
        deletedAt: null,
        status: assignment.driverProfileStatus,
        userId: assignment.driverUserId,
        name: assignment.driverName,
        phone: assignment.driverPhone,
        code: assignment.driverCode,
      },
      assignment.driverUser,
      sameNameLinked.get(normalizeDriverName(assignment.driverName)) ?? [],
    );
    return [[truck.plate, {
      driverName: assignment.driverName,
      driverPhone: assignment.driverPhone,
      driverLinked: verdict.ok,
      driverLinkLabel: verdict.ok ? null : verdict.label,
      driverLinkMessage: verdict.ok ? null : verdict.message,
    }] as const];
  }));
}

export interface ListDispatchDetailPlanRowsInput {
  actor: AuthUser;
  page?: number;
  limit?: number;
  q?: string;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  direction?: 'IMPORT' | 'EXPORT';
  assignmentStatus?: 'UNASSIGNED' | 'AWAITING_PLATE' | 'ASSIGNED';
  pickupIds?: number[];
  dropoffIds?: number[];
  deliveryPointIds?: number[];
  hourFrom?: string;
  hourTo?: string;
  /** Only rows whose container picks up or drops off at a port in this zone. */
  zone?: string;
  /** Exact-match customer scope (card 20260926_50 ribbon combobox). */
  customerId?: number;
  /** COMPLETE/MISSING intake-data predicate (card 20260926_50 ribbon select). */
  dataStatus?: 'COMPLETE' | 'MISSING';
  /** Card 20260927_61 (CHIEF rulings 27/09): assignment-scoped filters match
   *  the EFFECTIVE assignment only — the row's current planned plate; no
   *  reassignment history. */
  truckPlate?: string;
  /** Driver of the assigned OWN truck (active PRIMARY assignment). */
  driverId?: number;
  /** Đội xe: OWN = xe nhà, EXTERNAL = thầu ngoài (plannedCarrierType). */
  carrierClass?: 'OWN' | 'EXTERNAL';
  /** Assigned truck's trailer type (trucks.trailer_type). */
  trailerType?: string;
  /** Route of the LOT (FCL container→lot fallback), lot-first per ruling. */
  routeId?: number;
  /** Card 171026154000: lot cargo mode (Loại hàng). Same column both branches
   *  filter on; the displayed fulfillment cargo_mode is written 1:1 from it. */
  cargoMode?: 'FCL' | 'LCL';
}

export function normalizeIdList(raw: readonly (number | string)[] | null | undefined, label: string): number[] | null {
  if (!raw?.length) return null;
  const result: number[] = [];
  const seen = new Set<number>();
  for (const value of raw) {
    const id = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(400, `${label} không hợp lệ.`);
    }
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result.length > 0 ? result : null;
}


export function normalizeTimeMinutes(raw: string | undefined, label: string): number | null {
  if (raw == null) return null;
  const match = /^(?:([01]\d|2[0-3])):([0-5]\d)$/.exec(raw);
  if (!match) {
    throw new ApiError(400, `${label} phải có định dạng HH:MM.`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

// Minute granularity of the run window — coalesce closingAt then plannedReturnAt,
// same precedence the dispatch-queue date filter uses. Pinned to the business
// timezone so the JS-side display hour and the SQL filters agree regardless of
// the Postgres session timezone.


export function dispatchDetailRunMinutesSql() {
  return sql<number>`(
    extract(hour from coalesce(${s.shipmentContainers.customerAppointmentAt}, ${s.shipments.closingAt}, ${s.shipments.plannedReturnAt}) at time zone ${sql.raw(`'${DISPATCH_BUSINESS_TIME_ZONE}'`)}) * 60
    + extract(minute from coalesce(${s.shipmentContainers.customerAppointmentAt}, ${s.shipments.closingAt}, ${s.shipments.plannedReturnAt}) at time zone ${sql.raw(`'${DISPATCH_BUSINESS_TIME_ZONE}'`)})
  )`;
}


// Display-side hour in the same business timezone (matches the SQL filter).
export function dispatchDetailDisplayHour(closingAt: Date | null, plannedReturnAt: Date | null): number | null {
  const value = closingAt ?? plannedReturnAt;
  if (value == null) return null;
  // 7 = Asia/Ho_Chi_Minh offset (+07, no DST).
  return new Date(value.getTime() + 7 * 60 * 60 * 1000).getUTCHours();
}

/**
 * Server-owned default priority order for the detailed-plan grid. The editor
 * may layer explicit sorting on top, but pagination always follows this
 * canonical order so page boundaries stay stable. Buckets are derived from
 * canonical container codes / fulfillment type — never translated labels.
 *
 * 1. Cargo priority: 20-foot, 40-foot, LCL, everything else.
 * 2. Direction: Import, Export, unknown.
 * 3. Transport date ascending, nulls last (same date the grid filters on).
 * 4. Fulfillment id ascending — stable tie-break.
 */

export function dispatchDetailPriorityOrderSql() {
  const cargoRank = sql<number>`case
    when ${s.shipmentFulfillments.fulfillmentType} = 'LCL_SHIPMENT' then 3
    when ${s.containerTypes.code} like '20%' then 1
    when ${s.containerTypes.code} like '40%' then 2
    else 4
  end`;
  const directionRank = sql<number>`case
    when ${s.shipments.tradeDirection} = 'IMPORT' then 1
    when ${s.shipments.tradeDirection} = 'EXPORT' then 2
    else 3
  end`;
  return [
    sql`${cargoRank} asc`,
    sql`${directionRank} asc`,
    sql`coalesce(${dispatchDetailTransportDateSql()}, '9999-12-31') asc`,
    sql`${s.shipmentFulfillments.id} asc`,
  ];
}


/* FB-014 (card 201026112500): the "đã gán xe" definition is owned by
 * `dispatch-detail-plan-assignment-sql.ts` — the trips left-join below, the
 * quick-tab predicate and both chip-count halves all consume it, so the tab,
 * its rows and its counts cannot drift. */
const DISPATCH_DETAIL_ASSIGNED_SQL = dispatchDetailAssignedSql();
const DISPATCH_DETAIL_UNASSIGNED_SQL = dispatchDetailUnassignedSql();
const DISPATCH_DETAIL_AWAITING_PLATE_SQL = dispatchDetailAwaitingPlateSql();

export async function listDispatchDetailPlanRows(input: ListDispatchDetailPlanRowsInput) {
  assertDispatchReadActor(input.actor);
  const accountantCustomerIds = requireAccountantDispatchScope(input.actor);
  const limit = normalizeLimit(input.limit, 50);
  const page = Number.isFinite(input.page) ? Math.max(1, Math.floor(input.page as number)) : 1;
  const qPattern = buildPattern(input.q);
  const date = normalizeDate(input.date);
  const dateFrom = normalizeDate(input.dateFrom);
  const dateTo = normalizeDate(input.dateTo);
  const pickupIds = normalizeIdList(input.pickupIds, 'pickupIds');
  const dropoffIds = normalizeIdList(input.dropoffIds, 'dropoffIds');
  const deliveryPointIds = normalizeIdList(input.deliveryPointIds, 'deliveryPointIds');
  const hourFrom = normalizeTimeMinutes(input.hourFrom, 'hourFrom');
  const hourTo = normalizeTimeMinutes(input.hourTo, 'hourTo');
  // Zone filter takes its code from the DB taxonomy — unknown codes are a
  // client error, not an empty result (stale client, not silent nothing).
  if (input.zone != null) await requireDispatchZone(input.zone);

  // Card 20261008_3 — 'gán xe' on the fulfillment branch = the QA 28/11
  // UX-05 three-state split (plate set / carrier set without plate / no
  // carrier), owned by dispatch-detail-plan-assignment-sql.ts. Kept OUT of
  // the shared filter below so one grouped scan can count all three chips'
  // halves of the union; pageKeys/rows still apply it through `rowFilters`.
  const assignmentPredicate = input.assignmentStatus === 'UNASSIGNED'
    ? DISPATCH_DETAIL_UNASSIGNED_SQL
    : input.assignmentStatus === 'AWAITING_PLATE'
      ? DISPATCH_DETAIL_AWAITING_PLATE_SQL
      : input.assignmentStatus === 'ASSIGNED'
        ? DISPATCH_DETAIL_ASSIGNED_SQL
        : undefined;

  return db.transaction(async (tx) => {
    // Shared filter so the rows page and the total count stay consistent
    // within one transaction. The assignment split (card 20261008_3) is NOT
    // part of it — `rowFilters` adds it for the page/rows selects while the
    // count split below reads both halves from these same conditions.
    const filters = and(
      isNull(s.shipmentFulfillments.canceledAt),
      isNull(s.shipments.deletedAt),
      inArray(s.shipments.status, ['READY_FOR_DISPATCH', 'DISPATCHED', 'IN_TRANSIT', 'COMPLETED']),
      // 2026-09-09 dispatcher report: the detail plan only showed containers
      // already carrier-allocated on the master plan. A fulfillment with no
      // carrier plan yet (plannedCarrierType NULL) is exactly the one the
      // dispatcher needs to allocate here, so NULL stays in the row set —
      // the grid's carrier cell renders it as unassigned and the editor can
      // assign OWN/EXTERNAL straight from this screen.
      or(
        inArray(s.shipmentFulfillments.plannedCarrierType, [...DISPATCH_DETAIL_PLAN_CARRIER_TYPES]),
        isNull(s.shipmentFulfillments.plannedCarrierType),
      ),
      accountantCustomerIds ? inArray(s.shipments.customerId, accountantCustomerIds) : undefined,
      input.direction ? eq(s.shipments.tradeDirection, input.direction) : undefined,
      date ? eq(dispatchDetailTransportDateSql(), date) : undefined,
      dateFrom ? sql`${dispatchDetailTransportDateSql()} >= ${dateFrom}` : undefined,
      dateTo ? sql`${dispatchDetailTransportDateSql()} <= ${dateTo}` : undefined,
      pickupIds ? inArray(s.shipmentContainers.pickupPortId, pickupIds) : undefined,
      dropoffIds ? inArray(s.shipmentContainers.dropoffPortId, dropoffIds) : undefined,
      deliveryPointIds ? inArray(s.shipments.operationalSiteId, deliveryPointIds) : undefined,
      hourFrom != null ? sql`${dispatchDetailRunMinutesSql()} >= ${hourFrom}` : undefined,
      hourTo != null ? sql`${dispatchDetailRunMinutesSql()} <= ${hourTo}` : undefined,
      // Zone is stored authority: match the row's own container ports, either
      // side, against live ports in the requested zone (facet parity with the
      // master-plan per-zone port filter, zone-wide instead of per-port).
      input.zone ? or(
        sql`exists (select 1 from ${s.ports} pz where pz.id = ${s.shipmentContainers.pickupPortId} and pz.dispatch_zone = ${input.zone} and pz.deleted_at is null)`,
        sql`exists (select 1 from ${s.ports} pz where pz.id = ${s.shipmentContainers.dropoffPortId} and pz.dispatch_zone = ${input.zone} and pz.deleted_at is null)`,
      ) : undefined,
      input.customerId ? eq(s.shipments.customerId, input.customerId) : undefined,
      input.dataStatus ? dispatchDetailDataStatusSql(input.dataStatus) : undefined,
      // Card 20260927_61 advanced filters. Plate equality is the effective
      // assignment key (the editor stores the formatted plate on the row).
      input.truckPlate ? eq(s.shipmentFulfillments.plannedVehiclePlateNumber, input.truckPlate) : undefined,
      input.driverId ? sql`${s.shipmentFulfillments.plannedVehiclePlateNumber} in (
        select t.license_plate from ${s.trucks} t
        where exists (
          select 1 from ${s.truckDriverAssignments} a
          where a.truck_id = t.id and a.driver_id = ${input.driverId}
            and a.role = 'PRIMARY' and a.ends_at is null
        )
      )` : undefined,
      input.carrierClass ? eq(s.shipmentFulfillments.plannedCarrierType, input.carrierClass) : undefined,
      input.trailerType ? sql`exists (
        select 1 from ${s.trucks} t
        where t.license_plate = ${s.shipmentFulfillments.plannedVehiclePlateNumber}
          and t.trailer_type = ${input.trailerType}
      )` : undefined,
      // Lot-first route: same FCL container→lot fallback the row's Tuyến
      // cell renders, so a filter on the displayed route never lies.
      input.routeId ? sql`(case when ${s.shipmentFulfillments.cargoMode} = 'FCL'
        then coalesce(${s.shipmentContainers.routeId}, ${s.shipments.routeId})
        else ${s.shipments.routeId} end) = ${input.routeId}` : undefined,
      // Card 171026154000: Loại hàng — the lot's own cargo mode. Riding the
      // shared builder keeps rows, pageKeys and the chip counts consistent.
      input.cargoMode ? eq(s.shipments.cargoMode, input.cargoMode) : undefined,
      shipmentQSearchPredicate(qPattern, { containerNumber: true }),
    );

    // Card 20261008_7 — the topbar period must filter the điều phối branch
    // too. dateFrom/dateTo ride the SAME normalized values the fulfillment
    // branch filters on; the branch builder applies them to its own date
    // column (identical formula: container appointment date in
    // Asia/Ho_Chi_Minh, lot expectedDeliveryDate fallback, inclusive edges).
    // One shared builder feeds pageKeys + rows + count, so rows and
    // assignmentStatusCounts stay consistent by construction.
    const unionFilters = {
      q: input.q,
      date,
      dateFrom,
      dateTo,
      direction: input.direction ?? null,
      pickupIds,
      dropoffIds,
      deliveryPointIds,
      hourFrom,
      hourTo,
      zone: input.zone ?? null,
      assignmentStatus: input.assignmentStatus ?? null,
      customerId: input.customerId ?? null,
      dataStatus: input.dataStatus ?? null,
      truckPlate: input.truckPlate ?? null,
      driverId: input.driverId ?? null,
      carrierClass: input.carrierClass ?? null,
      trailerType: input.trailerType ?? null,
      routeId: input.routeId ?? null,
      cargoMode: input.cargoMode ?? null,
    };
    const rowFilters = and(filters, assignmentPredicate);
    const pageKeys = await listDetailPlanPageKeys(tx, rowFilters, unionFilters, accountantCustomerIds, limit, (page - 1) * limit);
    const fulfillmentIds = pageKeys.flatMap((key) => key.fulfillmentId == null ? [] : [key.fulfillmentId]);
    const branchContainerIds = pageKeys.flatMap((key) => key.fulfillmentId == null && key.containerId != null ? [key.containerId] : []);

    const [rows, totals] = await Promise.all([
      tx.select({
      fulfillmentId: s.shipmentFulfillments.id,
      fulfillmentVersion: s.shipmentFulfillments.version,
      fulfillmentType: s.shipmentFulfillments.fulfillmentType,
      cargoMode: s.shipmentFulfillments.cargoMode,
      plannedCarrierType: s.shipmentFulfillments.plannedCarrierType,
      plannedExternalCarrierId: s.shipmentFulfillments.plannedExternalCarrierId,
      plannedExternalCarrierVehicleId: s.shipmentFulfillments.plannedExternalCarrierVehicleId,
      plannedVehiclePlateNumber: s.shipmentFulfillments.plannedVehiclePlateNumber,
      plannedExternalDriverName: s.shipmentFulfillments.plannedExternalDriverName,
      plannedExternalDriverPhone: s.shipmentFulfillments.plannedExternalDriverPhone,
      plannedTrailerId: s.shipmentFulfillments.plannedTrailerId,
      plannedRevenue: s.shipmentFulfillments.plannedRevenue,
      plannedCarrierCost: s.shipmentFulfillments.plannedCarrierCost,
      plannedEndAt: s.shipmentFulfillments.plannedEndAt,
      classification: s.shipmentFulfillments.dispatchClassification,
      shipmentContainerId: s.shipmentFulfillments.shipmentContainerId,
      siteSnapshot: s.shipmentFulfillments.siteSnapshot,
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
      // SIL-645 (id 750): the raw promised day + the live trip's "Giờ chạy"
      // instants feed the SIL-610 legacy-lot derivation below (the derived
      // run timestamp the overview renders). The trips join already exists
      // (live-trip definition), so these ride the same pass — no new query.
      expectedDeliveryDate: s.shipments.expectedDeliveryDate,
      tripPlannedStartAt: s.trips.plannedStartAt,
      tripPlannedEndAt: s.trips.plannedEndAt,
      transportDate: dispatchDetailTransportDateSql(),
      operationalNotes: s.shipments.operationalNotes,
      customerNotes: s.shipments.customerNotes,
      packageType: s.shipments.packageType,
      packageCount: s.shipments.packageCount,
      cargoWeightKg: s.shipments.cargoWeightKg,
      // FB-092: the LCL CONTAINER cell states the lot's own cargo (số lượng ·
      // bao bì over kg · CBM) and its group tag; volume was selected nowhere
      // before, so it rides along now.
      cargoVolumeCbm: s.shipments.cargoVolumeCbm,
      costGroupId: s.shipments.costGroupId,
      costGroupOrder: s.shipments.costGroupOrder,
      // SIL-1166 (K3.79/K4.31) — the REV merge dimension (Gộp hàng) rides the
      // plan row beside the cost group: rev-only lots surface it as their
      // lcl.group so the PHÂN LOẠI column can print the "Ghép (k/N)" tag.
      revGroupId: s.shipments.revGroupId,
      revGroupOrder: s.shipments.revGroupOrder,
      actualTruckNo: s.shipments.actualTruckNo,
      billingTruckNo: s.shipments.billingTruckNo,
      costVehicleClassId: s.shipments.costVehicleClassId,
      costVehicleClassCode: s.vehicleSizeClasses.code,
      costVehicleClassName: s.vehicleSizeClasses.name,
      // SIL-939 — the rev-side class backs the sourcing gate on ungrouped
      // LCL lots (no cost class selected yet).
      revVehicleClassCode: revVehicleSizeClassTable.code,
      revVehicleClassName: revVehicleSizeClassTable.name,
      customerId: s.customers.id,
      // SIL-796 — the pricing key's route half, the SAME effective-route
      // coalesce the routes join below uses (container → lot fallback), so
      // the dialog's signed-price lookup resolves the route whose NAME the
      // row already prints.
      routeId: sql<number | null>`case when ${s.shipments.cargoMode} = 'FCL'
        then coalesce(${s.shipmentContainers.routeId}, ${s.shipments.routeId})
        else ${s.shipments.routeId} end`,
      customerName: CUSTOMER_OPERATIONAL_NAME,
      routeName: ROUTE_OPERATIONAL_NAME,
      operationalSiteId: s.shipments.operationalSiteId,
      // FB-105 §3: the stored free-text lift/drop points back each LCL Nâng/Trả
      // side whose catalog site was never picked (no new join — the lot's own
      // columns ride the same pass).
      pickupLocation: s.shipments.pickupLocation,
      deliveryLocation: s.shipments.deliveryLocation,
      containerNumber: s.shipmentContainers.containerNumber,
      // SIL-591: the row's OWN per-container tờ khai (shipment_containers
      // attribute — the SIL-521 store). docs.declarationNumbers carries the
      // lot-level entity list only, which misses container-level values
      // written through the per-cont command.
      containerDeclarationNumber: s.shipmentContainers.declarationNumber,
      containerCargoWeightKg: s.shipmentContainers.cargoWeightKg,
      containerTypeId: s.shipmentContainers.containerTypeId,
      containerTypeName: s.containerTypes.name,
      containerTypeCode: s.containerTypes.code,
      // SIL-1538 — the container's frozen factory label rides both row
      // families; the shared mapper reads it on fulfillment-less rows only
      // (they own no siteSnapshot), decomposed rows keep the fulfillment
      // snapshot source.
      containerFactoryNameSnapshot: s.shipmentContainers.factoryNameSnapshot,
      containerFactorySiteName: sql<null>`null`,
      pickupPortId: s.shipmentContainers.pickupPortId,
      dropoffPortId: s.shipmentContainers.dropoffPortId,
      pickupPortNameSnapshot: s.shipmentContainers.pickupPortNameSnapshot,
      dropoffPortNameSnapshot: s.shipmentContainers.dropoffPortNameSnapshot,
      tripId: s.trips.id,
      tripStatus: s.trips.status,
      // Acceptance signal (ORDER_RECEIVED milestone) — lets the grid chip and
      // the reassignment dialog show the lock before the driver edits.
      driverAccepted: sql<boolean>`exists (select 1 from ${s.driverProgressEvents} dpe
        where dpe.trip_id = ${s.trips.id} and dpe.event_type = 'ORDER_RECEIVED')`,
      activeTripPairId: s.trips.activeTripPairId,
      pairKind: s.tripPairs.pairKind,
      pairStatus: s.tripPairs.status,
    }).from(s.shipmentFulfillments)
      .innerJoin(s.shipments, eq(s.shipmentFulfillments.shipmentId, s.shipments.id))
      .innerJoin(s.customers, and(eq(s.shipments.customerId, s.customers.id), isNull(s.customers.deletedAt)))
      .leftJoin(s.shipmentContainers, eq(s.shipmentFulfillments.shipmentContainerId, s.shipmentContainers.id))
      .leftJoin(s.containerTypes, eq(s.shipmentContainers.containerTypeId, s.containerTypes.id))
      .leftJoin(s.operationalSites, eq(s.shipments.operationalSiteId, s.operationalSites.id))
      // The plan's FCL route falls back container → shipment, mirroring the
      // CUS workspace's effectiveRouteNames: a container not yet routed
      // individually still shows the lot's route instead of a silent dash.
      // Local on purpose — the shared dispatchEffectiveRouteIdSql feeds the
      // master plan's INNER join, whose row-set semantics must not change.
      .leftJoin(s.routes, eq(s.routes.id, sql<number>`case when ${s.shipments.cargoMode} = 'FCL'
        then coalesce(${s.shipmentContainers.routeId}, ${s.shipments.routeId})
        else ${s.shipments.routeId} end`))
      // FB-014: the trip hydrate shares the live-trip definition — a legacy
      // 'CANCELLED' (double-L) trip must not ride the row as a phát-lệnh
      // dispatch any more than it may count as an assignment.
      .leftJoin(s.trips, and(
        eq(s.trips.fulfillmentId, s.shipmentFulfillments.id),
        dispatchDetailLiveTripJoinSql(),
        isNull(s.trips.deletedAt),
      ))
      // Ghép chuyến tag (PRD LoHangKepKetHop §3.2): the pair kind is derived
      // from the ACTIVE trip pair, never entered by hand.
      .leftJoin(s.tripPairs, and(
        eq(s.tripPairs.id, s.trips.activeTripPairId),
        eq(s.tripPairs.status, 'ACTIVE'),
      ))
      // FB-092: the cost vehicle class (loại xe tính cước trả ĐV) names the
      // LCL cell's first line ("Lẻ · Xe 5T").
      .leftJoin(s.vehicleSizeClasses, eq(s.shipments.costVehicleClassId, s.vehicleSizeClasses.id))
      // SIL-939 — rev-side class join for the sourcing gate (the half an
      // ungrouped LCL lot carries).
      .leftJoin(revVehicleSizeClassTable, eq(revVehicleSizeClassTable.id, s.shipments.revVehicleClassId))
      .where(and(rowFilters, pageKeyPredicate(s.shipmentFulfillments.id, fulfillmentIds)))
      .orderBy(...dispatchDetailPriorityOrderSql()),
      // Card 20261008_3 — chip counts, same scan as the old total: one grouped
      // aggregate splits the fulfillment branch into the three chips' halves.
      // The halves reuse the shared assigned/unassigned/awaiting fragments
      // (FB-014 + QA 28/11 UX-05), so the counts answer for exactly the rows
      // each tab lists.
      tx.select({
        unassigned: sql<number>`count(*) filter (where ${DISPATCH_DETAIL_UNASSIGNED_SQL})`,
        awaitingPlate: sql<number>`count(*) filter (where ${DISPATCH_DETAIL_AWAITING_PLATE_SQL})`,
        assigned: sql<number>`count(*) filter (where ${DISPATCH_DETAIL_ASSIGNED_SQL})`,
      })
        .from(s.shipmentFulfillments)
        .innerJoin(s.shipments, eq(s.shipmentFulfillments.shipmentId, s.shipments.id))
        .innerJoin(s.customers, and(eq(s.shipments.customerId, s.customers.id), isNull(s.customers.deletedAt)))
        .leftJoin(s.shipmentContainers, eq(s.shipmentFulfillments.shipmentContainerId, s.shipmentContainers.id))
        .where(filters),
    ]);

    // BUG 5 secondary (9e ruling 2026-09-12): historical READY_FOR_DISPATCH
    // containers that never decomposed ride the page through a second
    // branch query — same row shape, fulfillment-owned fields nulled — so
    // dispatchers can see and allocate lots stuck before the write-path
    // fix. The global identity page has already selected both sources;
    // hydrate only those rows and retain the combined total.
    // Every điều phối (fulfillment-less) row is inherently unassigned, so the
    // branch only ever contributes to the UNASSIGNED chip — counted with that
    // side of the split regardless of the request's own chip filter.
    const [unionRows, unionUnassignedCount] = await Promise.all([
      listFulfillmentLessReadyRows(tx, unionFilters, accountantCustomerIds, limit, 0, branchContainerIds),
      countFulfillmentLessReadyRows(tx, { ...unionFilters, assignmentStatus: 'UNASSIGNED' }, accountantCustomerIds),
    ]);
    // Preserve the global SQL page order from listDetailPlanPageKeys so merged
    // LCL groupmates stay adjacent across dates, directions, and page boundaries.
    const pageKeyRank = new Map(
      pageKeys.map((key, index) => [
        key.fulfillmentId != null ? `f:${key.fulfillmentId}` : `c:${key.containerId}`,
        index,
      ]),
    );
    const pageRows = [...rows, ...unionRows].sort((a, b) => {
      const rankA = pageKeyRank.get(a.fulfillmentId != null ? `f:${a.fulfillmentId}` : `c:${a.shipmentContainerId}`) ?? Number.MAX_SAFE_INTEGER;
      const rankB = pageKeyRank.get(b.fulfillmentId != null ? `f:${b.fulfillmentId}` : `c:${b.shipmentContainerId}`) ?? Number.MAX_SAFE_INTEGER;
      return rankA - rankB || compareDetailPlanRows(a, b);
    });
    const shipmentIds = pageRows.map((row) => row.shipmentId);
    // Card 20260928_162 criterion 3. Kế toán reads this board too: the route
    // admits ACCOUNTANT (dispatch-planning.routes.ts:165) and
    // assertDispatchReadActor lists it. The reason an uncharged Ops cost MUST
    // carry is exactly what they triage. Blanking the map here was an oversight
    // of the bulk patch a980c53c, not a redaction — this projection still carries
    // free text only, never an amount (file standing ruling), so opening it for
    // ACCOUNTANT does not widen what the role can see.
    const opsRecoveryNotes = await loadDispatchExpenseNotes(shipmentIds, tx);
    // FB-092: the "Lẻ · Ghép (i/N)" tag needs the group's member count — one
    // grouped count over the page's cost groups. LIVE rows only: a
    // soft-deleted member keeps its group id, so the §4 delete-promotion must
    // shrink the tag's N (card 181026145000).
    const costGroupIds = [...new Set(
      pageRows.map((row) => row.costGroupId).filter((id): id is string => id != null),
    )];
    const costGroupSizes = new Map(costGroupIds.length === 0 ? [] : await tx.select({
      costGroupId: s.shipments.costGroupId,
      memberCount: sql<number>`count(*)`,
    }).from(s.shipments)
      .where(and(inArray(s.shipments.costGroupId, costGroupIds), isNull(s.shipments.deletedAt)))
      .groupBy(s.shipments.costGroupId)
      .then((rows) => rows.map((row) => [row.costGroupId!, Number(row.memberCount)] as const)));
    // SIL-1166 — the REV twin: the "Ghép (k/N)" tag's N for Gộp-hàng groups,
    // same live-member law (soft-deleted members keep the id but drop out of
    // the count).
    const revGroupIds = [...new Set(
      pageRows.map((row) => row.revGroupId).filter((id): id is string => id != null),
    )];
    const revGroupSizes = new Map(revGroupIds.length === 0 ? [] : await tx.select({
      revGroupId: s.shipments.revGroupId,
      memberCount: sql<number>`count(*)`,
    }).from(s.shipments)
      .where(and(inArray(s.shipments.revGroupId, revGroupIds), isNull(s.shipments.deletedAt)))
      .groupBy(s.shipments.revGroupId)
      .then((rows) => rows.map((row) => [row.revGroupId!, Number(row.memberCount)] as const)));
    const carrierIds = pageRows
      .map((row) => row.plannedExternalCarrierId)
      .filter((id): id is number => id != null);
    const portIds = pageRows.flatMap((row) => [row.pickupPortId, row.dropoffPortId]).filter((id): id is number => id != null);
    const tripIds = pageRows.flatMap((row) => row.tripId == null ? [] : [row.tripId]);
    const plannedOwnPlates = pageRows.flatMap((row) => row.tripId == null
      && row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber
      ? [row.plannedVehiclePlateNumber] : []);
    const [declarations, carriers, ports, platedCounts, tripDrivers, plannedDrivers] = await Promise.all([
      loadDeclarationNumbers(tx, shipmentIds),
      carrierIds.length === 0 ? [] : tx.select({ id: s.customers.id, name: CUSTOMER_OPERATIONAL_NAME }).from(s.customers).where(inArray(s.customers.id, [...new Set(carrierIds)])),
      portIds.length === 0 ? [] : tx.select({ id: s.ports.id, name: PORT_OPERATIONAL_NAME }).from(s.ports).where(inArray(s.ports.id, [...new Set(portIds)])),
      shipmentIds.length === 0 ? [] : tx.select({
        shipmentId: s.shipmentFulfillments.shipmentId,
        total: sql<number>`count(*)`,
        plated: sql<number>`count(*) filter (where ${s.shipmentFulfillments.plannedVehiclePlateNumber} is not null and ${s.shipmentFulfillments.plannedVehiclePlateNumber} <> '')`,
      }).from(s.shipmentFulfillments)
        .where(and(
          inArray(s.shipmentFulfillments.shipmentId, [...new Set(shipmentIds)]),
          isNull(s.shipmentFulfillments.canceledAt),
        ))
        .groupBy(s.shipmentFulfillments.shipmentId),
      tripIds.length === 0 ? [] : tx.select({
        tripId: s.tripsComposite.id,
        carrierType: s.tripsComposite.carrierType,
        // K2.31 (SIL-934) — the moóc column reads the live trip's assigned
        // trailer (the issue-time auto-assign writes trips.trailer_id).
        trailerId: s.tripsComposite.trailerId,
        driverName: s.drivers.name,
        driverPhone: s.drivers.phone,
        driverCode: s.drivers.code,
        // QA 28/11 F-E — the fleet driver's account link. DSP-01 — the WHOLE
        // eligibility tuple (profile status + account row) so the trip branch
        // computes the SAME verdict the plan branch and the issue guard use.
        driverUserId: s.drivers.userId,
        driverStatus: s.drivers.status,
        accountUserId: s.users.id,
        accountDeletedAt: s.users.deletedAt,
        accountStatus: s.users.status,
        accountRole: s.users.role,
        externalDriverName: s.tripsComposite.externalDriverName,
        externalDriverPhone: s.tripsComposite.externalDriverPhone,
        externalPlateNumber: s.tripsComposite.externalPlateNumber,
      }).from(s.tripsComposite)
        .leftJoin(s.drivers, eq(s.drivers.id, s.tripsComposite.driverId))
        .leftJoin(s.users, eq(s.users.id, s.drivers.userId))
        .where(inArray(s.tripsComposite.id, tripIds)),
      loadPlannedDrivers(tx, plannedOwnPlates),
    ]);
    const tripDriverNames = new Map(tripDrivers.map((trip) => [trip.tripId,
      trip.carrierType === 'EXTERNAL' ? trip.externalDriverName : trip.driverName]));
    // QA 28/11 F-E — link flag per trip: OWN trips resolve whether their fleet
    // driver may receive orders; EXTERNAL trips own no fleet driver (null, no
    // chip). Mirrors exactly the branch the driver NAME uses above. DSP-01 —
    // the flag is the SHARED verdict (label + message ride along so the chip
    // names the failing relationship), never `userId != null` alone.
    const tripDriverLinked = new Map<number, boolean | null>();
    const tripDriverLinkLabel = new Map<number, string | null>();
    const tripDriverLinkMessage = new Map<number, string | null>();
    // DSP-01 — the same dupe fallback as the planned branch: one candidate
    // load per page for issued trips whose driver record carries no link.
    const tripSameNameLinked = await loadSameNameLinkedDriverAccounts(tx, tripDrivers
      .filter((trip) => trip.carrierType !== 'EXTERNAL' && trip.driverUserId == null)
      .map((trip) => trip.driverName));
    for (const trip of tripDrivers) {
      if (trip.carrierType === 'EXTERNAL') {
        tripDriverLinked.set(trip.tripId, null);
        continue;
      }
      const { verdict } = resolveDriverDeliveryLink(
        {
          deletedAt: null,
          status: trip.driverStatus,
          userId: trip.driverUserId,
          name: trip.driverName,
          phone: trip.driverPhone,
          code: trip.driverCode,
        },
        trip.accountUserId != null
          ? { deletedAt: trip.accountDeletedAt, status: trip.accountStatus, role: trip.accountRole ?? '' }
          : null,
        tripSameNameLinked.get(normalizeDriverName(trip.driverName)) ?? [],
      );
      tripDriverLinked.set(trip.tripId, verdict.ok);
      tripDriverLinkLabel.set(trip.tripId, verdict.ok ? null : verdict.label);
      tripDriverLinkMessage.set(trip.tripId, verdict.ok ? null : verdict.message);
    }
    // FB-036 (card 201026135900): the SĐT rides the same branch the name
    // does — the trip's own driver record once issued, the external driver
    // contact for contractor trips.
    const tripDriverPhones = new Map(tripDrivers.map((trip) => [trip.tripId,
      trip.carrierType === 'EXTERNAL' ? trip.externalDriverPhone : trip.driverPhone]));
    // SIL-714 read-through: a live EXTERNAL trip's actual plate (filled via
    // Cập nhật biển số on the carrier sidecar) outranks the planned plate on
    // the cell — the plan never gets a plate write while the trip runs, so
    // without this the cell would keep reading plateless after the fill.
    const tripExternalPlates = new Map(tripDrivers.map((trip) => [trip.tripId, trip.externalPlateNumber]));
    // K2.31 (SIL-934) — the grid's Moóc column. Two sources, one meaning
    // ("the moóc this row's run rides"): the LIVE trip's assigned trailer
    // wins; a planned OWN row (no trip yet) shows its tractor's current
    // coupling — exactly the default the issue flow rides when the
    // dispatcher does not override (card 20261005_387). External planned
    // rows own no moóc — the carrier brings its own equipment.
    const tripTrailerIds = [...new Set([
      ...tripDrivers.map((trip) => trip.trailerId).filter((id): id is number => id != null),
      // SIL-1241 — staged per-trip overrides resolve through the same trailer
      // lookup so the Moóc column and the override readback name the plate.
      ...pageRows.map((row) => row.plannedTrailerId).filter((id): id is number => id != null),
    ])];
    const plannedCouplingPlates = [...new Set(pageRows
      .filter((row) => row.tripId == null && row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber)
      .map((row) => row.plannedVehiclePlateNumber as string))];
    const [tripTrailerRows, couplingTrucks] = await Promise.all([
      tripTrailerIds.length === 0
        ? []
        : tx.select({ id: s.trailers.id, licensePlate: s.trailers.licensePlate, type: s.trailers.type })
          .from(s.trailers)
          .where(inArray(s.trailers.id, tripTrailerIds)),
      plannedCouplingPlates.length === 0
        ? []
        : tx.select({ plate: s.trucks.licensePlate, currentTrailerId: s.trucks.currentTrailerId })
          .from(s.trucks)
          .where(and(inArray(s.trucks.licensePlate, plannedCouplingPlates), isNull(s.trucks.deletedAt))),
    ]);
    const couplingTrailerIds = [...new Set(
      couplingTrucks.map((truck) => truck.currentTrailerId).filter((id): id is number => id != null),
    )];
    const couplingTrailerRows = couplingTrailerIds.length === 0
      ? []
      : await tx.select({ id: s.trailers.id, licensePlate: s.trailers.licensePlate, type: s.trailers.type })
        .from(s.trailers)
        .where(inArray(s.trailers.id, couplingTrailerIds));
    const trailersById = new Map(
      [...tripTrailerRows, ...couplingTrailerRows].map((trailer) => [trailer.id, trailer]),
    );
    const tripTrailerByTripId = new Map(
      tripDrivers
        .filter((trip) => trip.trailerId != null)
        .map((trip) => [trip.tripId, trailersById.get(trip.trailerId as number) ?? null]),
    );
    const couplingByPlate = new Map(
      couplingTrucks
        .filter((truck) => truck.currentTrailerId != null)
        .map((truck) => [truck.plate, trailersById.get(truck.currentTrailerId as number) ?? null]),
    );
    const carriersById = new Map(carriers.map((row) => [row.id, row]));
    const portsById = new Map(ports.map((row) => [row.id, row]));
    const platedByShipment = new Map(platedCounts.map((row) => [row.shipmentId, { total: Number(row.total), plated: Number(row.plated) }]));

    // SIL-898 — the row's displayed weight is the SAME declared-weight chain
    // the dispatch freeze validates (resolveDeclaredCargoWeightKg), so a lot
    // whose container line is weightless (or was zeroed) still shows the
    // weight that will price its issue: the declared lot weight, the lot's
    // own last issued trip weight, then the booking family's unanimous
    // declared weight. Runs only for rows whose two stored columns carry no
    // positive weight and whose container class is a CONT20/CONT40 key —
    // exactly the rows the freeze would chain for. Keyed by shipment +
    // anchor container, the same probe the freeze builds.
    const effectiveWeights = new Map<string, string>();
    for (const row of pageRows) {
      if (positiveWeightKg(row.containerCargoWeightKg) != null) continue;
      if (positiveWeightKg(row.cargoWeightKg) != null) continue;
      if (!/^(20|40|45)/.test(row.containerTypeCode ?? '')) continue;
      const weightKey = `${row.shipmentId}:${row.shipmentContainerId ?? 0}`;
      if (effectiveWeights.has(weightKey)) continue;
      const declaredKg = await resolveDeclaredCargoWeightKg(tx, {
        shipmentId: row.shipmentId,
        anchorContainerId: row.shipmentContainerId ?? null,
        containerWeightKg: row.containerCargoWeightKg,
        lotWeightKg: row.cargoWeightKg,
        reference: row.blNumber ?? row.bookingRef,
        customerId: row.customerId,
      });
      if (declaredKg != null) effectiveWeights.set(weightKey, String(declaredKg));
    }


    return {
      items: pageRows.map((row) => {
        const snapshot = (row.siteSnapshot ?? {}) as Record<string, unknown>;
        const deliverySite = redactDispatchSiteForAccountant(input.actor, toFrozenSiteSummary(snapshot.deliverySite));
        // FB-105 §3: the LCL "Kho (CFS/Cảng)" half of the same fulfillment
        // snapshot — read through the identical redaction so an ACCOUNTANT sees
        // the name but never the address on either side.
        const pickupWarehouseSite = redactDispatchSiteForAccountant(input.actor, toFrozenSiteSummary(snapshot.pickupWarehouse));
        const plated = platedByShipment.get(row.shipmentId);
        // SIL-645 (id 750): a legacy date-only LCL lot still owns one real
        // time — its live trip's "Giờ chạy" (SIL-610 law, the same
        // derivation the overview list renders). Stored instants always win
        // (the derive refuses when closingAt/plannedReturnAt exist) and the
        // derived instant must fall on the promised day, so the rendered
        // date never contradicts the EDD. Display-only — nothing persists.
        const storedRunAt = row.customerAppointmentAt ?? row.closingAt ?? row.plannedReturnAt;
        const derivedRunAt = storedRunAt == null && row.cargoMode === 'LCL'
          ? deriveLegacyScheduleInstant(
              row.cargoMode,
              row.expectedDeliveryDate,
              row.closingAt,
              row.plannedReturnAt,
              [{ plannedStartAt: row.tripPlannedStartAt, plannedEndAt: row.tripPlannedEndAt }],
            )
          : null;
        return {
          fulfillmentId: row.fulfillmentId,
          version: row.fulfillmentVersion,
          // Branch rows (fulfillment-less) carry no fulfillmentId — the FE's
          // decompose entrypoint targets the container, so the id must ride
          // the wire for BOTH row families.
          shipmentContainerId: row.shipmentContainerId,
          shipmentId: row.shipmentId,
          shipmentVersion: row.shipmentVersion,
          shipmentCode: row.shipmentCode,
          isCombined: row.isCombined,
          fulfillmentType: row.fulfillmentType,
          cargoMode: row.cargoMode,
          // A completed trip must stop reading as "Đã phát lệnh" — the grid's
          // status chip keys off taskStatus (trip completion regression
          // reported 2026-09-08, MNBU0000283).
          taskStatus: row.tripId
            ? (row.tripStatus === TripStatus.COMPLETED ? 'COMPLETED' : 'DISPATCHED')
            : 'READY',
          time: {
            deliveryDate: row.transportDate,
            // Full run timestamp (appointment → closing → planned return →
            // the SIL-645 legacy-lot trip derivation — same precedence as
            // the hour below) so the grid can render minutes and sort
            // chronologically. The hour-int runHour stays on the wire for
            // the issue-order dialog and older readers.
            runAt: (storedRunAt ?? (derivedRunAt ? new Date(derivedRunAt) : null))?.toISOString() ?? null,
            runHour: dispatchDetailDisplayHour(row.customerAppointmentAt, row.closingAt ?? row.plannedReturnAt),
          },
          customerRoute: {
            customerName: row.customerName,
            // SIL-1538 — a fulfillment-less row owns no siteSnapshot, so its
            // nhà máy rides the container's frozen factory label, then the
            // live site catalog name (the same snapshot→site law the CUS
            // workspace renders). Decomposed rows keep the fulfillment
            // snapshot source unchanged.
            factoryName: row.fulfillmentId == null
              ? (row.containerFactoryNameSnapshot?.trim() || null) ?? row.containerFactorySiteName
              : deliverySite.name,
            deliveryPoint: deliverySite.address,
            routeName: row.routeName,
          },
          // SIL-796 — the signed-price lookup key for this row: the editor
          // dialog seeds "Cước thu/trả dự kiến" from the pricing engine
          // (customer × effective route × container class × transport date)
          // when the stored estimate is absent/0. A signed price is USED —
          // the dialog never presents a fabricated 0 (owner law 04/11).
          pricing: {
            customerId: row.customerId,
            routeId: row.routeId,
            containerTypeCode: row.containerTypeCode,
          },
          docs: {
            billNumber: row.blNumber || row.bookingRef,
            // QA 28/11 finding 04 residual — booking-only EXPORT lots have a
            // null blNumber; the banner reference needs the raw booking to
            // avoid falling through to the internal SHP code.
            bookingRef: row.bookingRef,
            tradeDirection: row.tradeDirection,
            declarationNumbers: declarations.get(row.shipmentId) ?? [],
          },
          container: {
            containerNumber: row.containerNumber,
            containerTypeLabel: row.containerTypeName ?? row.containerTypeCode ?? null,
            // SIL-898 — display walks the SAME declared-weight chain the
            // dispatch freeze validates: the container's own column, the lot
            // column, then (for a weightless/zeroed line) the lot's own last
            // issued trip weight and the booking family's unanimous declared
            // weight. `cargoWeightKgRaw` stays the CONTAINER's own column —
            // the SIL-644 editor seeds and writes that field only, so the
            // editable box never shows an inherited weight as if it were
            // stored on this line.
            cargoWeightKg: (() => {
              const stored = row.containerCargoWeightKg ?? row.cargoWeightKg;
              if (positiveWeightKg(stored) != null) return stored;
              return effectiveWeights.get(`${row.shipmentId}:${row.shipmentContainerId ?? 0}`) ?? stored;
            })(),
            cargoWeightKgRaw: row.containerCargoWeightKg ?? null,
            // SIL-591 — this row's own per-container tờ khai (the SIL-521
            // store); null for LCL rows (no container — the lot's numbers
            // ride docs.declarationNumbers).
            declarationNumber: row.containerDeclarationNumber ?? null,
          },
          // FB-092 LCL facts — the lot's own cargo (the CONTAINER cell's 2nd/3rd
          // lines) and its cost-group tag + truck identity.
          lcl: {
            packageCount: row.packageCount,
            packageType: row.packageType,
            cargoVolumeCbm: row.cargoVolumeCbm,
            // SIL-939 — the lot's effective sourcing class: COST first, else
            // the lot's own rev class. Null when the lot carries no class on
            // either side (not judged — never guess the kind).
            sourcingVehicleClassCode: row.costVehicleClassCode ?? row.revVehicleClassCode ?? null,
            group: row.costGroupId != null ? {
              dimension: 'COST' as const,
              groupId: row.costGroupId,
              order: row.costGroupOrder ?? null,
              memberCount: costGroupSizes.get(row.costGroupId) ?? null,
              actualTruckNo: row.actualTruckNo,
              billingTruckNo: row.billingTruckNo,
              vehicleClassCode: row.costVehicleClassCode ?? null,
              vehicleClassName: row.costVehicleClassName ?? null,
            } : row.revGroupId != null ? {
              // SIL-1166 — rev-only lots surface their Gộp-hàng group in the
              // same slot (cost leads when a lot rides both dimensions — the
              // W3A precedence the master-plan chip runs). `dimension: 'REV'`
              // marks the group display-only: the board's group actions (Đổi
              // BKS nhóm / Tách nhóm / gán xe nhóm) stay cost-side.
              dimension: 'REV' as const,
              groupId: row.revGroupId,
              order: row.revGroupOrder ?? null,
              memberCount: revGroupSizes.get(row.revGroupId) ?? null,
              actualTruckNo: row.actualTruckNo,
              billingTruckNo: row.billingTruckNo,
              vehicleClassCode: row.revVehicleClassCode ?? null,
              vehicleClassName: row.revVehicleClassName ?? null,
            } : null,
          },
          // FB-105 §3 — LCL Nâng/Trả inputs. An LCL lot owns no container, so
          // its two columns come from the lot's own points (resolved by trade
          // direction on the client, liftDropPoints.ts): the frozen "Kho
          // (CFS/Cảng)" intake site — same snapshot half the CUS workspace reads
          // — plus the stored free-text lift/drop. FCL rows keep their container
          // port pair and ignore this.
          liftDrop: {
            warehouseName: pickupWarehouseSite.name,
            liftFallback: row.pickupLocation,
            dropFallback: row.deliveryLocation,
          },
          notes: {
            vehicleNote: input.actor.role === Role.ACCOUNTANT ? null : row.operationalNotes,
            customerNote: row.customerNotes,
            opsRecoveryNotes: opsRecoveryNotes.get(row.shipmentId) ?? [],
          },
          dispatch: {
            tripId: row.tripId,
            tripStatus: row.tripStatus,
            driverAccepted: row.tripId != null && row.driverAccepted === true,
            carrierType: row.plannedCarrierType,
            // HOT-03 (CR-011.2): a fulfillment allocated to OWN fleet (SilverSea)
            // on /dispatch carries plannedCarrierType = 'OWN' even before a plate
            // is picked — surface 'SilverSea' so /dispatch-detail renders
            // 'SilverSea' + 'Chờ chọn xe' instead of misreporting 'Chưa phân xe'.
            // Unassigned rows carry plannedCarrierType = null (SIL-708).
            carrierName: row.plannedCarrierType === 'OWN'
              ? INTERNAL_FLEET_CARRIER_NAME
              : row.plannedExternalCarrierId
                ? carriersById.get(row.plannedExternalCarrierId)?.name ?? null
                : null,
            externalCarrierId: row.plannedExternalCarrierId,
            externalCarrierVehicleId: row.plannedExternalCarrierVehicleId,
            // SIL-714 — the live external trip's actual plate outranks the
            // plan cell's planned plate (see tripExternalPlates above).
            assignedPlate: row.tripId != null && row.plannedCarrierType === 'EXTERNAL'
              ? tripExternalPlates.get(row.tripId) ?? row.plannedVehiclePlateNumber
              : row.plannedVehiclePlateNumber,
            assignedDriverName: row.tripId != null
              ? tripDriverNames.get(row.tripId) ?? null
              : row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber
                ? plannedDrivers.get(row.plannedVehiclePlateNumber)?.driverName ?? null
                // SIL-1138 — the external contact typed in the plan editor's
                // 'Phát lệnh cho tài xế' section now survives 'Lưu thay đổi';
                // surface it on the plan row so reopening the dialog keeps it.
                : row.plannedExternalDriverName ?? null,
            // QA 28/11 F-E — "show link status before a dispatcher selects five
            // orders": true/false only where a fleet driver stands behind the
            // row (same branch as assignedDriverName; the free-text external
            // contact owns no account), null = no signal, chip stays hidden.
            // false is exactly the setup the batch issue refuses with the
            // actionable Quản trị người dùng message.
            driverLinked: row.tripId != null
              ? tripDriverLinked.get(row.tripId) ?? null
              : row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber
                ? plannedDrivers.get(row.plannedVehiclePlateNumber)?.driverLinked ?? null
                : null,
            // DSP-01 — the failing relationship + its repair surface, the
            // same verdict the issue guard throws (one check everywhere).
            driverLinkLabel: row.tripId != null
              ? tripDriverLinkLabel.get(row.tripId) ?? null
              : row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber
                ? plannedDrivers.get(row.plannedVehiclePlateNumber)?.driverLinkLabel ?? null
                : null,
            driverLinkMessage: row.tripId != null
              ? tripDriverLinkMessage.get(row.tripId) ?? null
              : row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber
                ? plannedDrivers.get(row.plannedVehiclePlateNumber)?.driverLinkMessage ?? null
                : null,
            // FB-036: same branch as the name — the trip's driver (or external
            // contact) once issued, else the roster driver bound to the
            // planned plate, else the stored external contact (SIL-1138).
            assignedDriverPhone: row.tripId != null
              ? tripDriverPhones.get(row.tripId) ?? null
              : row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber
                ? plannedDrivers.get(row.plannedVehiclePlateNumber)?.driverPhone ?? null
                : row.plannedExternalDriverPhone ?? null,
            // K2.31 (SIL-934) — the Moóc column's facts: the live trip's
            // assigned trailer, else the staged per-trip override (SIL-1241 —
            // 'Moóc cho chuyến (ghi đè)', exactly what issuance will ride),
            // else the planned OWN tractor's current coupling. Optional for
            // older fixtures.
            assignedTrailerPlate: row.tripId != null
              ? tripTrailerByTripId.get(row.tripId)?.licensePlate ?? null
              : row.plannedCarrierType === 'OWN' && row.plannedTrailerId != null
                ? trailersById.get(row.plannedTrailerId)?.licensePlate ?? null
                : row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber
                  ? couplingByPlate.get(row.plannedVehiclePlateNumber)?.licensePlate ?? null
                  : null,
            assignedTrailerType: row.tripId != null
              ? tripTrailerByTripId.get(row.tripId)?.type ?? null
              : row.plannedCarrierType === 'OWN' && row.plannedTrailerId != null
                ? trailersById.get(row.plannedTrailerId)?.type ?? null
                : row.plannedCarrierType === 'OWN' && row.plannedVehiclePlateNumber
                  ? couplingByPlate.get(row.plannedVehiclePlateNumber)?.type ?? null
                  : null,
            // SIL-1241 — 'Moóc cho chuyến (ghi đè)' readback: reopening the
            // dialog reseeds the override select from this, and bulk releases
            // declare it as the issue body's trailerId.
            plannedTrailerId: row.plannedTrailerId ?? null,
            // SIL-1021 — the ACTIVE pair's id: the Hủy ghép verb targets the
            // pair row itself (both legs unpair from one action).
            activePairId: row.pairStatus === 'ACTIVE' && row.activeTripPairId != null
              ? row.activeTripPairId
              : null,
            pairKind: row.pairStatus === 'ACTIVE' && (row.pairKind === 'KEP' || row.pairKind === 'KET_HOP')
              ? row.pairKind
              : null,
          },
          estimates: {
            plannedRevenue: row.plannedRevenue,
            plannedCarrierCost: row.plannedCarrierCost,
          },
          plannedEndAt: row.plannedEndAt?.toISOString() ?? null,
          // SIL-1020 round 27 (K3.40) — the ACTIVE pair is the live
          // authority: a row riding one derives its PHÂN LOẠI from the pair
          // kind even when the stored fulfillment stamp lagged the pair
          // write (pre-fix pairs, deployment skew), so Điều vận can never
          // read Đơn on a KẸP/KẾT HỢP row.
          classification: classificationWithActivePair(
            row.classification,
            row.pairStatus === 'ACTIVE' ? row.pairKind : null,
          ),
          ports: {
            pickupPortId: row.pickupPortId,
            pickupPortName: (('pickupPortNameSnapshot' in row ? row.pickupPortNameSnapshot : null)?.trim() || null)
              ?? (row.pickupPortId ? portsById.get(row.pickupPortId)?.name ?? null : null),
            dropoffPortId: row.dropoffPortId,
            dropoffPortName: (('dropoffPortNameSnapshot' in row ? row.dropoffPortNameSnapshot : null)?.trim() || null)
              ?? (row.dropoffPortId ? portsById.get(row.dropoffPortId)?.name ?? null : null),
          },
          lotFullyPlated: plated != null && plated.total > 0 && plated.plated === plated.total,
        };
      }),
      limit,
      // Card 20261008_3 + QA 28/11 UX-05 — chip counts over the UNION of both
      // branches, full-set under every other active filter. The three halves
      // partition the row set (plate set; plate empty with a carrier; plate
      // empty with none), so their sum is the view's total. The điều phối
      // branch is inherently unassigned (no fulfillment row to carry a
      // carrier or plate) and counts only into UNASSIGNED.
      assignmentStatusCounts: {
        UNASSIGNED: Number(totals[0]?.unassigned ?? 0) + unionUnassignedCount,
        AWAITING_PLATE: Number(totals[0]?.awaitingPlate ?? 0),
        ASSIGNED: Number(totals[0]?.assigned ?? 0),
      },
      total: input.assignmentStatus === 'ASSIGNED'
        ? Number(totals[0]?.assigned ?? 0)
        : input.assignmentStatus === 'AWAITING_PLATE'
          ? Number(totals[0]?.awaitingPlate ?? 0)
          : input.assignmentStatus === 'UNASSIGNED'
            ? Number(totals[0]?.unassigned ?? 0) + unionUnassignedCount
            : Number(totals[0]?.unassigned ?? 0) + Number(totals[0]?.awaitingPlate ?? 0)
              + Number(totals[0]?.assigned ?? 0) + unionUnassignedCount,
      page,
      pageSize: limit,
    };
  });
}

// Distinct dropoff delivery points for the filter-bar multi-select facet.
// Scoped to the accountant's customer set like the rows endpoint.


// Distinct dropoff delivery points for the filter-bar multi-select facet.
// Scoped to the accountant's customer set like the rows endpoint.
export async function listDispatchDeliveryPointFacets(input: { actor: AuthUser; q?: string }) {
  assertDispatchReadActor(input.actor);
  const accountantCustomerIds = requireAccountantDispatchScope(input.actor);
  const qPattern = buildPattern(input.q);
  const rows = await db.selectDistinct({ id: s.operationalSites.id, name: SITE_OPERATIONAL_NAME })
    .from(s.shipments)
    .innerJoin(s.shipmentFulfillments, and(
      eq(s.shipmentFulfillments.shipmentId, s.shipments.id),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .innerJoin(s.operationalSites, eq(s.shipments.operationalSiteId, s.operationalSites.id))
    .where(and(
      isNull(s.shipments.deletedAt),
      eq(s.shipments.status, 'READY_FOR_DISPATCH'),
      accountantCustomerIds ? inArray(s.shipments.customerId, accountantCustomerIds) : undefined,
      qPattern ? or(ilike(SITE_OPERATIONAL_NAME, qPattern), ilike(s.operationalSites.name, qPattern)) : undefined,
    ))
    .orderBy(asc(SITE_OPERATIONAL_NAME))
    .limit(100);
  return { items: rows };
}

// Distinct pickup/dropoff ports for the filter-bar multi-select facets
// (spec §2 "Điểm Nâng / Hạ / Trả"). Scoped to the accountant's customer set
// like the rows endpoint.


// Distinct pickup/dropoff ports for the filter-bar multi-select facets
// (spec §2 "Điểm Nâng / Hạ / Trả"). Scoped to the accountant's customer set
// like the rows endpoint.
export async function listDispatchPortFacets(
  input: { actor: AuthUser; q?: string },
  kind: 'pickup' | 'dropoff',
) {
  assertDispatchReadActor(input.actor);
  const accountantCustomerIds = requireAccountantDispatchScope(input.actor);
  const qPattern = buildPattern(input.q);
  const portColumn = kind === 'pickup' ? s.shipmentContainers.pickupPortId : s.shipmentContainers.dropoffPortId;
  const rows = await db.selectDistinct({ id: s.ports.id, name: PORT_OPERATIONAL_NAME })
    .from(s.shipments)
    .innerJoin(s.shipmentFulfillments, and(
      eq(s.shipmentFulfillments.shipmentId, s.shipments.id),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .innerJoin(s.shipmentContainers, and(
      eq(s.shipmentContainers.shipmentId, s.shipments.id),
      isNotNull(portColumn),
    ))
    .innerJoin(s.ports, eq(s.ports.id, portColumn))
    .where(and(
      isNull(s.shipments.deletedAt),
      eq(s.shipments.status, 'READY_FOR_DISPATCH'),
      accountantCustomerIds ? inArray(s.shipments.customerId, accountantCustomerIds) : undefined,
      qPattern ? ilike(s.ports.name, qPattern) : undefined,
    ))
    .orderBy(asc(PORT_OPERATIONAL_NAME))
    .limit(100);
  return { items: rows };
}

