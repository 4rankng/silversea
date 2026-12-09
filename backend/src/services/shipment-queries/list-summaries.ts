// Shipment list summaries, declarations, appointment groups, factory/route names (card 20260927_145).
// 20/40 bucketing, carrier-allocation aggregates, list summaries, and the
// shared search predicate. This module is a LEAF: it imports only db/schema
// and shared lib helpers, never shipment.service, so both the main mutation
// service and future read-side consumers can depend on it without cycles.

import { db } from '../../db';
import type { AuthUser } from '../../middleware/auth';
import { count, gte } from 'drizzle-orm';
import { canonicalShipmentStatus, LCL_REV_MERGE_TAG, Role } from '@tingting/shared';
import { loadDispatchExpenseNotes } from '../dispatch-expense-notes.service';
import type { ShipmentStatus } from '../shipment-types';
import { shipmentTransportDateCondition } from '../cus-workspace-sql.service';
import { businessZoneDayEndExclusiveInstant, businessZoneDayStartInstant } from '../container-date-filter';
import * as s from '../../db/schema';
import { CARGO_MODE } from '../../db/schema';
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { localDateInBusinessZone, TripStatus } from '@tingting/shared';

import type { DispatchSummary } from '@tingting/shared';

// Codebase convention: each query service defines its own operational-name
// expression (see driver/gps/dispatch-planning/trip-queries services).

import { AllocationStatus, INTERNAL_FLEET_CARRIER_NAME, CUSTOMER_OPERATIONAL_NAME, SITE_OPERATIONAL_NAME, ROUTE_OPERATIONAL_NAME } from './shared';
import { operationalName } from '../../db/master-data-name';
import { buildShipmentSearchPredicate, buildDispatchPortFacetPredicate, buildDispatchCarrierFacetPredicate, buildDispatchCargoScopePredicate, loadShipmentDispatchAggregates, computeDispatchSummaryForSet } from './dispatch-aggregates';
import { cusVisibilityCondition } from '../cus-visibility.service';
import type { ShipmentContainerPortGroup } from './container-aggregates';
import { loadShipmentListContainerPortGroups } from './container-aggregates';

// LCL lots carry their own two sites: `pickup_warehouse_site_id` is the "Kho
// lấy" CUS fills at intake and `operational_site_id` is the delivery point the
// dispatch master plan shows under Cảng hạ ("Điểm trả" — the same column the
// detailed-plan delivery-point facet filters on, dispatch-detail-plan-
// fulfillment-less.ts:93). The row query already joins `operationalSites` on
// operational_site_id, so the warehouse needs its own alias to be read in the
// same pass instead of a second query per page.
const pickupWarehouseSite = alias(s.operationalSites, 'shipment_list_pickup_warehouse_site');
const PICKUP_WAREHOUSE_OPERATIONAL_NAME = operationalName(
  pickupWarehouseSite.shortName,
  pickupWarehouseSite.name,
);


export type ShipmentListSummary = {
  cargoSummary: string | null;
  shippingLineSummary: string | null;
  carrierSummary: string | null;
  vehiclePlateSummary: string | null;
};

function normalizeSummaryValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function appendUniqueSummaryValue(target: string[], seen: Set<string>, value: string | null | undefined) {
  const normalized = normalizeSummaryValue(value);
  if (!normalized) return;
  if (seen.has(normalized)) return;
  seen.add(normalized);
  target.push(normalized);
}

function summarizeCargo(
  shipment: Pick<typeof s.shipments.$inferSelect, 'cargoMode' | 'packageCount' | 'packageType'>,
  containerRows: Array<{ containerNumber: string | null }>,
): string | null {
  if (shipment.cargoMode === CARGO_MODE.LCL) {
    if (shipment.packageCount != null) {
      return `${shipment.packageCount} ${normalizeSummaryValue(shipment.packageType) ?? 'kiện'}`;
    }
    return normalizeSummaryValue(shipment.packageType);
  }

  const containerCount = containerRows.length;
  if (containerCount === 0) return null;

  const numbers: string[] = [];
  const seenNumbers = new Set<string>();
  for (const row of containerRows) {
    appendUniqueSummaryValue(numbers, seenNumbers, row.containerNumber);
  }
  return numbers.length > 0
    ? `${containerCount} cont: ${numbers.join(', ')}`
    : `${containerCount} cont`;
}

function carrierNameFromPlannedAuthority(fulfillment: {
  plannedCarrierType: string | null;
  plannedExternalCarrierId: number | null;
}, carriersById: Map<number, string>): string | null {
  if (fulfillment.plannedCarrierType === 'OWN') return INTERNAL_FLEET_CARRIER_NAME;
  if (fulfillment.plannedCarrierType === 'EXTERNAL' && fulfillment.plannedExternalCarrierId != null) {
    return carriersById.get(fulfillment.plannedExternalCarrierId) ?? null;
  }
  return null;
}

function carrierNameFromTripAuthority(trip: {
  carrierType: string | null;
  externalCarrierName: string | null;
}): string | null {
  if (trip.carrierType === 'OWN') return INTERNAL_FLEET_CARRIER_NAME;
  if (trip.carrierType === 'EXTERNAL') return normalizeSummaryValue(trip.externalCarrierName);
  return null;
}

export async function loadShipmentListDeclarationNumbers(
  shipmentIds: number[],
): Promise<Map<number, string>> {
  if (shipmentIds.length === 0) return new Map();
  const rows = await db.select({
    shipmentId: s.shipmentDeclarations.shipmentId,
    declarationNumber: s.shipmentDeclarations.declarationNumber,
    id: s.shipmentDeclarations.id,
  }).from(s.shipmentDeclarations)
    .where(inArray(s.shipmentDeclarations.shipmentId, shipmentIds))
    .orderBy(asc(s.shipmentDeclarations.shipmentId), desc(s.shipmentDeclarations.id));
  const map = new Map<number, string>();
  for (const row of rows) {
    if (!row.declarationNumber) continue;
    if (!map.has(row.shipmentId)) map.set(row.shipmentId, row.declarationNumber);
  }
  return map;
}

export async function loadShipmentListSummaries(
  shipments: Array<typeof s.shipments.$inferSelect>,
): Promise<Map<number, ShipmentListSummary>> {
  const shipmentIds = [...new Set(shipments.map((shipment) => shipment.id))];
  if (shipmentIds.length === 0) return new Map();

  const [containerRows, fulfillmentRows, tripRows] = await Promise.all([
    db.select({
      id: s.shipmentContainers.id,
      shipmentId: s.shipmentContainers.shipmentId,
      containerNumber: s.shipmentContainers.containerNumber,
      shippingLineName: s.shipmentContainers.shippingLineName,
    }).from(s.shipmentContainers)
      .where(inArray(s.shipmentContainers.shipmentId, shipmentIds))
      .orderBy(asc(s.shipmentContainers.shipmentId), asc(s.shipmentContainers.id)),
    db.select({
      id: s.shipmentFulfillments.id,
      shipmentId: s.shipmentFulfillments.shipmentId,
      plannedCarrierType: s.shipmentFulfillments.plannedCarrierType,
      plannedExternalCarrierId: s.shipmentFulfillments.plannedExternalCarrierId,
    }).from(s.shipmentFulfillments)
      .where(and(
        inArray(s.shipmentFulfillments.shipmentId, shipmentIds),
        isNull(s.shipmentFulfillments.canceledAt),
      ))
      .orderBy(asc(s.shipmentFulfillments.shipmentId), asc(s.shipmentFulfillments.id)),
    db.select({
      id: s.tripsComposite.id,
      shipmentId: s.tripsComposite.shipmentId,
      fulfillmentId: s.tripsComposite.fulfillmentId,
      carrierType: s.tripsComposite.carrierType,
      truckPlate: s.trucks.licensePlate,
      externalCarrierName: CUSTOMER_OPERATIONAL_NAME,
      externalPlateNumber: s.tripsComposite.externalPlateNumber,
    }).from(s.tripsComposite)
      .leftJoin(s.trucks, and(
        eq(s.trucks.id, s.tripsComposite.truckId),
        isNull(s.trucks.deletedAt),
      ))
      .leftJoin(s.customers, and(
        eq(s.customers.id, s.tripsComposite.externalEntityId),
        eq(s.tripsComposite.externalEntityType, 'CUSTOMER'),
        isNull(s.customers.deletedAt),
      ))
      .where(and(
        inArray(s.tripsComposite.shipmentId, shipmentIds),
        isNull(s.tripsComposite.deletedAt),
        ne(s.tripsComposite.status, TripStatus.CANCELED),
      ))
      .orderBy(asc(s.tripsComposite.shipmentId), asc(s.tripsComposite.id)),
  ]);

  const plannedCarrierIds = [...new Set(
    fulfillmentRows
      .map((row) => row.plannedExternalCarrierId)
      .filter((value): value is number => value != null),
  )];
  const carriersById = plannedCarrierIds.length > 0
    ? new Map((await db.select({
      id: s.customers.id,
      name: CUSTOMER_OPERATIONAL_NAME,
    }).from(s.customers)
      .where(and(
        inArray(s.customers.id, plannedCarrierIds),
        isNull(s.customers.deletedAt),
      ))).map((row) => [row.id, row.name]))
    : new Map<number, string | null>();

  const containersByShipment = new Map<number, typeof containerRows>();
  for (const row of containerRows) {
    const bucket = containersByShipment.get(row.shipmentId);
    if (bucket) bucket.push(row);
    else containersByShipment.set(row.shipmentId, [row]);
  }

  const fulfillmentsByShipment = new Map<number, typeof fulfillmentRows>();
  for (const row of fulfillmentRows) {
    const bucket = fulfillmentsByShipment.get(row.shipmentId);
    if (bucket) bucket.push(row);
    else fulfillmentsByShipment.set(row.shipmentId, [row]);
  }

  const tripsByShipment = new Map<number, typeof tripRows>();
  const tripsByFulfillment = new Map<number, typeof tripRows>();
  for (const row of tripRows) {
    if (row.shipmentId == null) continue;
    const shipmentBucket = tripsByShipment.get(row.shipmentId);
    if (shipmentBucket) shipmentBucket.push(row);
    else tripsByShipment.set(row.shipmentId, [row]);

    if (row.fulfillmentId != null) {
      const fulfillmentBucket = tripsByFulfillment.get(row.fulfillmentId);
      if (fulfillmentBucket) fulfillmentBucket.push(row);
      else tripsByFulfillment.set(row.fulfillmentId, [row]);
    }
  }

  const summaries = new Map<number, ShipmentListSummary>();
  for (const shipment of shipments) {
    const shipmentContainerRows = containersByShipment.get(shipment.id) ?? [];
    const shippingLineValues: string[] = [];
    const seenShippingLines = new Set<string>();
    appendUniqueSummaryValue(shippingLineValues, seenShippingLines, shipment.shippingLineName);
    for (const row of shipmentContainerRows) {
      appendUniqueSummaryValue(shippingLineValues, seenShippingLines, row.shippingLineName);
    }

    const carrierValues: string[] = [];
    const seenCarriers = new Set<string>();
    const vehicleValues: string[] = [];
    const seenVehicles = new Set<string>();
    const consumedTripIds = new Set<number>();

    for (const fulfillment of fulfillmentsByShipment.get(shipment.id) ?? []) {
      const liveTrips = tripsByFulfillment.get(fulfillment.id) ?? [];
      if (liveTrips.length > 0) {
        for (const trip of liveTrips) {
          consumedTripIds.add(trip.id);
          appendUniqueSummaryValue(
            carrierValues,
            seenCarriers,
            carrierNameFromTripAuthority(trip),
          );
          appendUniqueSummaryValue(
            vehicleValues,
            seenVehicles,
            trip.carrierType === 'OWN' ? trip.truckPlate : trip.externalPlateNumber,
          );
        }
        continue;
      }
      appendUniqueSummaryValue(
        carrierValues,
        seenCarriers,
        carrierNameFromPlannedAuthority(fulfillment, carriersById as Map<number, string>),
      );
    }

    for (const trip of tripsByShipment.get(shipment.id) ?? []) {
      if (consumedTripIds.has(trip.id)) continue;
      // Fulfillment-linked trips are authoritative only through the active
      // fulfillment loop above. This excludes trips left live on a canceled
      // fulfillment while preserving truly unlinked legacy trips.
      if (trip.fulfillmentId != null) continue;
      appendUniqueSummaryValue(
        carrierValues,
        seenCarriers,
        carrierNameFromTripAuthority(trip),
      );
      appendUniqueSummaryValue(
        vehicleValues,
        seenVehicles,
        trip.carrierType === 'OWN' ? trip.truckPlate : trip.externalPlateNumber,
      );
    }

    summaries.set(shipment.id, {
      cargoSummary: summarizeCargo(shipment, shipmentContainerRows),
      shippingLineSummary: shippingLineValues.length > 0 ? shippingLineValues.join(', ') : null,
      carrierSummary: carrierValues.length > 0 ? carrierValues.join(', ') : null,
      vehiclePlateSummary: vehicleValues.length > 0 ? vehicleValues.join(', ') : null,
    });
  }

  return summaries;
}

// ─── Dispatch master-plan facets ──────────────────────────────────

/**
 * EXISTS-style facet predicates for the master-plan list. Matching happens on
 * active fulfillments only (canceled rows excluded) via correlated subqueries,
 * so a multi-container shipment never duplicates rows or inflates totals.
 * Semantics (plan phase-02):
 * - portIds: OR within ports — a shipment matches when ANY of its containers
 *   uses the port as pickup OR dropoff. Container-direct (not
 *   fulfillment-mediated) because the master grid lists shipments of all
 *   statuses and fulfillments only exist from READY_FOR_DISPATCH onward;
 *   ports are physical attributes of the container row.
 * - carrierKeys: OR within carriers; AND with ports/dates.
 *   OWN = at least one active fulfillment planned OWN; EXTERNAL:<id> = at
 *   least one planned to that carrier; UNASSIGNED = at least one active
 *   required fulfillment with no planned carrier (partially allocated
 *   shipments remain discoverable).
 */

/** Active (non-canceled) fulfillments only. */


export interface ShipmentAppointmentGroup {
  /** ISO 8601 timestamp of the appointment instant (per-container). */
  at: string;
  /** Local-date in the business zone (Asia/Ho_Chi_Minh) — YYYY-MM-DD. */
  localDate: string;
  /** Backward-compatible operational label: the factory short name. */
  factoryName: string | null;
  /** Effective factory short name for operational surfaces. */
  factoryShortName: string | null;
  /** Effective factory full name, retained for legal-document preparation. */
  factoryFullName: string | null;
  /** Compact per-type container summary, e.g. "1 x 40DC + 1 x 20DC". */
  containerSummary: string;
}

type ShipmentAppointmentGroupSource = {
  shipmentId: number;
  at: Date;
  factorySiteId: number | null;
  factoryShortName: string | null;
  factoryFullName: string | null;
  containerTypeCode: string | null;
  containerTypeName: string | null;
};

/** Groups fully-resolved appointment authority for one paginated list read. */
export function groupShipmentAppointmentGroups(
  rows: readonly ShipmentAppointmentGroupSource[],
): Map<number, ShipmentAppointmentGroup[]> {
  type Bucket = ShipmentAppointmentGroup & { typeCounts: Map<string, number> };
  const byShipment = new Map<number, Map<string, Bucket>>();

  for (const row of rows) {
    const at = row.at.toISOString();
    const factoryKey = row.factorySiteId != null
      ? `site:${row.factorySiteId}`
      : `legacy:${row.factoryFullName ?? row.factoryShortName ?? ''}`;
    const key = `${at}|${factoryKey}`;
    let buckets = byShipment.get(row.shipmentId);
    if (!buckets) {
      buckets = new Map();
      byShipment.set(row.shipmentId, buckets);
    }
    const typeLabel = row.containerTypeCode ?? row.containerTypeName ?? 'container';
    const existing = buckets.get(key);
    if (existing) {
      existing.typeCounts.set(typeLabel, (existing.typeCounts.get(typeLabel) ?? 0) + 1);
      continue;
    }
    buckets.set(key, {
      at,
      localDate: localDateInBusinessZone(row.at) ?? '0000-00-00',
      factoryName: row.factoryShortName,
      factoryShortName: row.factoryShortName,
      factoryFullName: row.factoryFullName,
      containerSummary: '',
      typeCounts: new Map([[typeLabel, 1]]),
    });
  }

  const result = new Map<number, ShipmentAppointmentGroup[]>();
  for (const [shipmentId, buckets] of byShipment) {
    result.set(shipmentId, [...buckets.values()]
      .map(({ typeCounts, ...group }) => ({
        ...group,
        containerSummary: [...typeCounts.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([code, count]) => `${count} x ${code}`)
          .join(' + ') || '—',
      }))
      .sort((a, b) => a.at.localeCompare(b.at)
        || (a.factoryName ?? '').localeCompare(b.factoryName ?? '')));
  }
  return result;
}

/**
 * Distinct effective factory labels per shipment for the master-plan
 * "Khách hàng & nhà máy" column. Unlike the appointment groups, this view is
 * NOT gated on `customerAppointmentAt`: a lot whose containers have not
 * locked a đóng/trả date still lists every factory. Precedence mirrors the
 * appointment-group resolution — container site → shipment site → legacy
 * factory text — so both views can never disagree on the label for a site.
 */
/**
 * FB-092/093 LCL grouping — each member row's group principal reference.
 *
 * Returns keys 'COST:<groupId>' / 'REV:<groupId>' → the principal lot's
 * (order 1) Số Bill / Số Booking. The lot's document reference is the display
 * key (house law); internal ids never are. Only groups that appear among the
 * page's MEMBER rows (order > 1) are resolved — a principal never cites
 * itself. LIVE rows only: a soft-deleted lot keeps its group id (the delete
 * path renumbers the survivors but never strips the leaver), so a ghost
 * principal must never be cited (card 181026145000, spec §4).
 */
export async function loadShipmentListGroupPrincipalRefs(
  shipments: Array<typeof s.shipments.$inferSelect>,
): Promise<Map<string, string>> {
  const costGroupIds = [...new Set(
    shipments.filter((sh) => sh.costGroupId != null && (sh.costGroupOrder ?? 1) > 1)
      .map((sh) => sh.costGroupId),
  )] as string[];
  const revGroupIds = [...new Set(
    shipments.filter((sh) => sh.revGroupId != null && (sh.revGroupOrder ?? 1) > 1)
      .map((sh) => sh.revGroupId),
  )] as string[];
  if (costGroupIds.length === 0 && revGroupIds.length === 0) return new Map();

  const principalConditions = [
    ...costGroupIds.length > 0
      ? [and(eq(s.shipments.costGroupOrder, 1), inArray(s.shipments.costGroupId, costGroupIds))!]
      : [],
    ...revGroupIds.length > 0
      ? [and(eq(s.shipments.revGroupOrder, 1), inArray(s.shipments.revGroupId, revGroupIds))!]
      : [],
  ];
  const principals = await db.select({
    costGroupId: s.shipments.costGroupId,
    revGroupId: s.shipments.revGroupId,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
  }).from(s.shipments)
    .where(and(isNull(s.shipments.deletedAt), or(...principalConditions)));

  const refs = new Map<string, string>();
  for (const principal of principals) {
    const ref = principal.blNumber ?? principal.bookingRef;
    if (principal.costGroupId != null && ref != null) refs.set(`COST:${principal.costGroupId}`, ref);
    if (principal.revGroupId != null && ref != null) refs.set(`REV:${principal.revGroupId}`, ref);
  }
  return refs;
}

/**
 * Card 181026145000 (spec §2.4) — the LIVE member count of every group on
 * the page, both dimensions, so the master-plan wire returns the tag's full
 * "Lẻ · Ghép (i/N)" facts: position (`costGroupOrder`/`revGroupOrder`) AND
 * size (this count). Soft-deleted members are excluded — their rows keep the
 * group id after the §4 promotion rewrote the survivors.
 */
export async function loadShipmentListGroupMemberCounts(
  shipments: Array<typeof s.shipments.$inferSelect>,
): Promise<Map<string, number>> {
  const costGroupIds = [...new Set(
    shipments.filter((sh) => sh.costGroupId != null).map((sh) => sh.costGroupId),
  )] as string[];
  const revGroupIds = [...new Set(
    shipments.filter((sh) => sh.revGroupId != null).map((sh) => sh.revGroupId),
  )] as string[];

  const counts = new Map<string, number>();
  const countDimension = async (groupIds: string[], column: AnyPgColumn, prefix: string) => {
    if (groupIds.length === 0) return;
    const rows = await db.select({ groupId: column, memberCount: sql<number>`count(*)` })
      .from(s.shipments)
      .where(and(inArray(column, groupIds), isNull(s.shipments.deletedAt)))
      .groupBy(column);
    for (const row of rows) counts.set(`${prefix}:${row.groupId}`, Number(row.memberCount));
  };
  await countDimension(costGroupIds, s.shipments.costGroupId, 'COST');
  await countDimension(revGroupIds, s.shipments.revGroupId, 'REV');
  return counts;
}

export async function loadShipmentListFactoryNames(
  shipments: Array<typeof s.shipments.$inferSelect>,
): Promise<Map<number, string[]>> {
  const ids = [...new Set(shipments.map((shipment) => shipment.id))];
  if (ids.length === 0) return new Map();

  const containerRows = await db.select({
    shipmentId: s.shipmentContainers.shipmentId,
    operationalSiteId: s.shipmentContainers.operationalSiteId,
    factoryNameSnapshot: s.shipmentContainers.factoryNameSnapshot,
  }).from(s.shipmentContainers)
    .where(inArray(s.shipmentContainers.shipmentId, ids));

  const siteIds = [...new Set([
    ...containerRows.map((row) => row.operationalSiteId),
    ...shipments.map((shipment) => shipment.operationalSiteId),
  ].filter((id): id is number => id != null))];
  const sitesById = siteIds.length === 0
    ? new Map<number, string>()
    : new Map((await db.select({
      id: s.operationalSites.id,
      shortName: SITE_OPERATIONAL_NAME,
    })
      .from(s.operationalSites)
      .where(inArray(s.operationalSites.id, siteIds)))
      .map((row) => [row.id, row.shortName]));

  const byShipment = new Map<number, Set<string>>();
  for (const shipment of shipments) {
    byShipment.set(shipment.id, new Set<string>());
  }
  for (const row of containerRows) {
    // Containers without a site fall back to the shipment site in the
    // appointment-group view; here they must not inject a duplicate label.
    // SIL-1091 (K3.103): the frozen snapshot leads its live join — a
    // master-data rename never leaks into the running lot's labels.
    const label = row.factoryNameSnapshot?.trim()
      ?? (row.operationalSiteId != null ? sitesById.get(row.operationalSiteId) : undefined);
    if (label) byShipment.get(row.shipmentId)?.add(label);
  }
  for (const shipment of shipments) {
    const labels = byShipment.get(shipment.id);
    if (!labels) continue;
    if (labels.size === 0 && shipment.operationalSiteId != null) {
      const label = shipment.factoryNameSnapshot?.trim() || sitesById.get(shipment.operationalSiteId);
      if (label) labels.add(label);
    }
    const legacy = shipment.factoryName?.trim();
    if (labels.size === 0 && legacy) labels.add(legacy);
  }
  return new Map(
    [...byShipment.entries()].map(([shipmentId, labels]) => [
      shipmentId,
      [...labels].sort((left, right) => left.localeCompare(right, 'vi')),
    ]),
  );
}

/**
 * FCL routes belong to individual containers. Shipment-list cards remain a
 * summary surface, so they display the distinct effective route labels rather
 * than pretending a single shipment-level route applies to every container.
 */
export async function loadShipmentListRouteNames(
  shipments: Array<typeof s.shipments.$inferSelect>,
): Promise<Map<number, string[]>> {
  const ids = [...new Set(shipments.map((shipment) => shipment.id))];
  if (ids.length === 0) return new Map();

  const rows = await db.select({
    shipmentId: s.shipmentContainers.shipmentId,
    routeName: ROUTE_OPERATIONAL_NAME,
  }).from(s.shipmentContainers)
    .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentContainers.shipmentId))
    .leftJoin(s.routes, eq(s.routes.id, sql<number>`coalesce(${s.shipmentContainers.routeId}, ${s.shipments.routeId})`))
    .where(inArray(s.shipmentContainers.shipmentId, ids));
  const rootRouteIds = [...new Set(shipments.map((shipment) => shipment.routeId).filter((id): id is number => id != null))];
  const rootRouteNames = rootRouteIds.length === 0
    ? new Map<number, string>()
    : new Map((await db.select({ id: s.routes.id, name: ROUTE_OPERATIONAL_NAME })
      .from(s.routes).where(inArray(s.routes.id, rootRouteIds)))
      .map((route) => [route.id, route.name]));

  const byShipment = new Map<number, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  for (const row of rows) {
    const label = row.routeName?.trim();
    if (label) byShipment.get(row.shipmentId)?.add(label);
  }
  for (const shipment of shipments) {
    const labels = byShipment.get(shipment.id);
    if (!labels || labels.size > 0) continue;
    // LCL and legacy FCL rows without containers retain their existing route.
    if (shipment.routeId == null) continue;
    const label = rootRouteNames.get(shipment.routeId);
    if (label) labels.add(label);
  }
  return new Map([...byShipment.entries()].map(([id, labels]) => [
    id,
    [...labels].sort((left, right) => left.localeCompare(right, 'vi')),
  ]));
}

export async function loadShipmentListAppointmentGroups(
  shipments: Array<typeof s.shipments.$inferSelect>,
): Promise<Map<number, ShipmentAppointmentGroup[]>> {
  const ids = [...new Set(shipments.map((shipment) => shipment.id))];
  if (ids.length === 0) return new Map();

  // Pull every container for the page with its appointment instant,
  // factory-site link, and resolved type code+name for the per-group summary.
  // shipment_containers has no deletedAt column (deletion is hard-delete at
  // the service layer, see reconcileShipmentContainersInTx) so no soft-delete
  // filter is needed here.
  // Precedence mirrors the /dispatch-detail schedule cell law (SIL-746):
  // 1. Stored fulfillment plannedEndAt (explicit dispatch override)
  // 2. Container customerAppointmentAt
  // The live trip's plannedEndAt is an ESTIMATED trip completion instant the
  // issue command synthesizes (+2h from the start) — nobody enters it as a
  // giờ hẹn — so it must never surface as the schedule instant (SIL-746: the
  // column printed 16:30 trip end after Phát lệnh while /dispatch-detail and
  // the drawer kept the saved 14:30).
  const containerRows = await db.select({
    shipmentId: s.shipmentContainers.shipmentId,
    customerAppointmentAt: s.shipmentContainers.customerAppointmentAt,
    operationalSiteId: s.shipmentContainers.operationalSiteId,
    factoryNameSnapshot: s.shipmentContainers.factoryNameSnapshot,
    containerTypeCode: s.containerTypes.code,
    containerTypeName: s.containerTypes.name,
    fulfillmentPlannedEndAt: s.shipmentFulfillments.plannedEndAt,
  }).from(s.shipmentContainers)
    .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
    .leftJoin(s.shipmentFulfillments, and(
      eq(s.shipmentFulfillments.shipmentContainerId, s.shipmentContainers.id),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .where(inArray(s.shipmentContainers.shipmentId, ids))
    .orderBy(asc(s.shipmentContainers.shipmentId), asc(s.shipmentContainers.id));

  // Resolve every distinct site referenced at either authority level in one
  // query. The effective factory is container site → shipment site → factory
  // text, so shipment-level site ids must be available before grouping.
  const siteIds = [...new Set([
    ...containerRows.map((row) => row.operationalSiteId),
    ...shipments.map((shipment) => shipment.operationalSiteId),
  ].filter((id): id is number => id != null))];
  const sitesById = siteIds.length === 0
    ? new Map<number, { shortName: string; fullName: string }>()
    : new Map((await db.select({
      id: s.operationalSites.id,
      shortName: SITE_OPERATIONAL_NAME,
      fullName: s.operationalSites.name,
    })
      .from(s.operationalSites)
      .where(inArray(s.operationalSites.id, siteIds)))
      .map((row) => [row.id, { shortName: row.shortName, fullName: row.fullName }]));

  const shipmentsById = new Map(shipments.map((shipment) => [shipment.id, shipment]));

  // Resolve the full precedence chain before making the grouping key. Grouping
  // first and filling shipment-level fallbacks later splits containers which
  // share one effective factory into duplicate display lines.
  return groupShipmentAppointmentGroups(containerRows.flatMap((row) => {
    const effectiveAt = row.fulfillmentPlannedEndAt ?? row.customerAppointmentAt;
    if (effectiveAt == null) return [];
    const shipment = shipmentsById.get(row.shipmentId);
    const factorySiteId = row.operationalSiteId ?? shipment?.operationalSiteId ?? null;
    const factorySite = factorySiteId != null ? sitesById.get(factorySiteId) : null;
    // SIL-1091 (K3.103): the frozen snapshot leads its live join WITHIN its
    // own tier, then the tiers stack (container tier → shipment tier → typed
    // text). A container inheriting the lot factory must show the LOT's
    // frozen label, never the renamed master name.
    const rowSnapshot = row.factoryNameSnapshot?.trim() || null;
    const rowLive = row.operationalSiteId != null ? sitesById.get(row.operationalSiteId) ?? null : null;
    const shipmentSnapshot = shipment?.factoryNameSnapshot?.trim() || null;
    const shipmentLive = shipment?.operationalSiteId != null ? sitesById.get(shipment.operationalSiteId) ?? null : null;
    const legacyFactoryName = shipment?.factoryName?.trim() ?? null;
    const containerLabelShort = rowSnapshot ?? rowLive?.shortName ?? null;
    const containerLabelFull = rowSnapshot ?? rowLive?.fullName ?? null;
    const shipmentLabelShort = shipmentSnapshot ?? shipmentLive?.shortName ?? null;
    const shipmentLabelFull = shipmentSnapshot ?? shipmentLive?.fullName ?? null;
    return [{
      shipmentId: row.shipmentId,
      at: effectiveAt,
      factorySiteId,
      factoryShortName: containerLabelShort ?? shipmentLabelShort ?? legacyFactoryName,
      factoryFullName: containerLabelFull ?? shipmentLabelFull ?? factorySite?.fullName ?? legacyFactoryName,
      containerTypeCode: row.containerTypeCode,
      containerTypeName: row.containerTypeName,
    }];
  }));
}

export interface ListShipmentsOptions {
  customerId?: number;
  customerIds?: number[];
  /** Single status (legacy NEW/PENDING_DATE expansions apply) or an explicit
   *  status set — the dispatch master plan passes the full operational set so
   *  a lot stays visible after it dispatches or completes. */
  status?: ShipmentStatus | ShipmentStatus[];
  q?: string;
  /** W4 20260805_03 filter: limit to one trade direction. */
  tradeDirection?: 'IMPORT' | 'EXPORT';
  /** W4 20260805_03 filter: lower bound on customsCutoffAt (Ngày đóng/trả). */
  dateFrom?: string;
  /** W4 20240805_03 filter: upper bound on customsCutoffAt. */
  dateTo?: string;
  /** W4 20260805_03 filter: exact-ish match on blNumber. */
  blNumber?: string;
  /** Dispatch master-plan filter: lower bound on expectedDeliveryDate (Ngày giao hàng). */
  deliveryDateFrom?: string;
  /** Dispatch master-plan filter: upper bound on expectedDeliveryDate. */
  deliveryDateTo?: string;
  /** Dispatch master-plan filter: derived carrier-allocation coverage. */
  /** Card 20260925_5 + KB K4.7 (SIL-952, QA 24/11): five mutually exclusive
   * buckets — NOT_ALLOCATED = "Chờ phân xe" (zero carriers, no locked date);
   * PARTIALLY_ALLOCATED = "Đang phân xe" (some carriers, not all — K4.7
   * un-folds it from the old merged bucket); PENDING_CARRIER = date locked
   * (expectedDeliveryDate set) but zero carriers; FULLY_ALLOCATED unchanged.
   * The derived ROW status wire contract is unchanged. */
  allocationStatus?: AllocationStatus | 'PENDING_CARRIER';
  /** K4.7 (SIL-952): Biển số scope over active fulfillments' planned plates —
   * PLATED = 'Đã gán biển' (≥1 plate), UNPLATED = 'Chưa gán biển' (none). */
  plateStatus?: 'PLATED' | 'UNPLATED';
  /** Dispatch master-plan filter: OR-within pickup/dropoff port ids
   *  matched against active fulfillments' containers. */
  portIds?: number[];
  /** Dispatch master-plan filter: OR-within carrier keys (OWN / EXTERNAL:<id> /
   *  UNASSIGNED), AND-ed with portIds and dates. */
  carrierKeys?: string[];
  /** Dispatch master-plan Loại hàng scope (card 171026154000): filters on the
   *  active-LCL-fulfillment predicate (see buildDispatchCargoScopePredicate),
   *  the same fact the dispatch summary counts and the row projection
   *  `hasActiveLclShipment` carries. */
  cargoMode?: 'FCL' | 'LCL';
  /** SIL-1533 — the dispatch master plan's default display order: cont-20
   *  lots first, then lots involving a 40', hàng lẻ last; within a rank by
   *  expected delivery date ascending (nulls last — PG ASC default), then
   *  newest-created. Opt-in so the shared list endpoint's default
   *  (createdAt desc) never moves for the other screens. */
  dispatchPlanOrder?: boolean;
  /** When true, also return dispatchSummary computed over the complete filtered
   *  set in the same snapshot as rows+count. */
  includeDispatchSummary?: boolean;
  limit?: number;
  offset?: number;
  actor?: AuthUser;
  /** Ticket 18/11 Task 1.2 — CUS team toggle: 'true' widens the CUS scope
   *  to the ACTIVE nhóm's lots (nút Hiện thông tin lô hàng team). */
  includeTeam?: boolean;
}

/**
 * WHERE condition for the list status filter. A single status keeps the legacy
 * NEW/PENDING_DATE bucket expansions; an explicit status set (dispatch master
 * plan's operational range) is matched verbatim with no expansions.
 */
export function shipmentStatusCondition(status: ShipmentStatus | ShipmentStatus[]): SQL {
  if (Array.isArray(status)) {
    return inArray(s.shipments.status, status);
  }
  return status === 'PENDING_DATE'
    ? inArray(s.shipments.status, ['NEW', 'PENDING_DATE'])
    : status === 'NEW'
      ? inArray(s.shipments.status, ['NEW', 'PENDING_DATE', 'READY_FOR_DISPATCH'])
      : eq(s.shipments.status, status);
}

/** listShipmentsPaginated result extended with the full-filtered-set summary. */

/** SIL-1533 — the master plan's rank: hàng lẻ (an active LCL_SHIPMENT
 *  fulfillment — the same predicate hasActiveLclShipment projects) ranks
 *  last, a lot involving a 40' ranks middle, pure cont-20 (or container-less)
 *  first. Correlated EXISTS so no join fan-out can disturb page rows/count. */
const DISPATCH_PLAN_RANK_SQL = sql`case
  when exists (select 1 from ${s.shipmentFulfillments} sf
    where sf.shipment_id = ${s.shipments.id} and sf.canceled_at is null and sf.fulfillment_type = 'LCL_SHIPMENT') then 2
  when exists (select 1 from ${s.shipmentContainers} sc
    join ${s.containerTypes} ct on ct.id = sc.container_type_id
    where sc.shipment_id = ${s.shipments.id} and ct.code like '40%') then 1
  else 0 end`;

export async function listShipmentsPaginated(options: ListShipmentsOptions & { page?: number }) {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
  const page = Math.max(1, options.page ?? 1);
  const offset = (page - 1) * limit;

  const conditions = [isNull(s.shipments.deletedAt)];
  // SIL-1533 — cont 20 → cont 40 → hàng lẻ, then delivery date ascending
  // (nulls last), newest-created as the final tie-break; the endpoint's
  // callers without the opt-in keep createdAt desc.
  const pageOrder = options.dispatchPlanOrder
    ? sql`${DISPATCH_PLAN_RANK_SQL} asc, ${s.shipments.expectedDeliveryDate} asc, ${s.shipments.createdAt} desc`
    : desc(s.shipments.createdAt);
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
  if (options.tradeDirection) {
    conditions.push(eq(s.shipments.tradeDirection, options.tradeDirection));
  }
  if (options.blNumber) {
    // Exact match on trimmed value; empty strings are ignored by the route layer.
    conditions.push(eq(s.shipments.blNumber, options.blNumber.trim()));
  }
  if (options.dateFrom) {
    // Card 261022201006b: ngày đóng/trả is a timestamptz — a date-only bound
    // must open at VN midnight (Asia/Ho_Chi_Minh), not at UTC midnight like
    // `new Date('YYYY-MM-DD')` produced. The UTC window dropped each day's
    // 00:00–06:59 VN rows and leaked the NEXT day's 00:00–06:59 VN rows into
    // the filter ("lọc ngày A vẫn trả lô ngày khác"). Invalid shapes are
    // rejected at the route (400) — never a server-timezone parse here.
    const from = businessZoneDayStartInstant(options.dateFrom);
    if (from) {
      conditions.push(gte(s.shipments.customsCutoffAt, from));
    }
  }
  if (options.dateTo) {
    const toExclusive = businessZoneDayEndExclusiveInstant(options.dateTo);
    if (toExclusive) {
      // End-exclusive VN day: `lt` over the next VN midnight covers the whole
      // day 00:00–23:59:59.999… without an inclusive-last-ms gap.
      conditions.push(lt(s.shipments.customsCutoffAt, toExclusive));
    }
  }
  // Dispatch master-plan: delivery-date range rides the single-source lot-day
  // law (shipmentTransportDateCondition): the per-container
  // coalesce(appointment VN date, EDD) day — so a shipment whose CUS-set
  // container appointment differs from the shipment's EDD still shows up
  // under the user's chosen day (the field-reported drop this EXISTS arm
  // covers: the Kế hoạch tổng quát view would show "Không có lô hàng nào cần
  // phân xe" for a day that did have plated, ready-to-dispatch lots) — and the
  // lot-level EDD counts only for container-less lots. The old unconditional
  // EDD arm re-surfaced reappointed lots under their OLD day (card
  // 261022201006b "lọc ngày A vẫn trả lô ngày khác").
  if (options.deliveryDateFrom || options.deliveryDateTo) {
    const from = options.deliveryDateFrom ?? '0001-01-01';
    const to = options.deliveryDateTo ?? '9999-12-31';
    conditions.push(shipmentTransportDateCondition(from, to));
  }
  // Dispatch master-plan facets: OR within each dimension, AND
  // across dimensions. Correlated EXISTS keeps multi-container shipments to one
  // row and totals exact.
  const portFacet = buildDispatchPortFacetPredicate(options.portIds ?? []);
  if (portFacet) conditions.push(portFacet);
  const carrierFacet = buildDispatchCarrierFacetPredicate(options.carrierKeys ?? []);
  if (carrierFacet) conditions.push(carrierFacet);
  const cargoScope = buildDispatchCargoScopePredicate(options.cargoMode);
  if (cargoScope) conditions.push(cargoScope);

  // Nhóm CUS (team-based visibility, 18/11): vai CUS chỉ thấy lô của mình,
  // của người cùng nhóm ACTIVE, và fallback vận hành (created_by NULL hoặc
  // do vai không phải CUS tạo). Staff roles (ADMIN/MANAGER/ACCOUNTANT/
  // DISPATCHER) không bao giờ bị scope. Cùng mảng `conditions` nuôi page
  // rows + total + dispatch summary nên count không bao giờ lệch bảng.
  if (options.actor?.role === Role.CUS) {
    conditions.push(...await cusVisibilityCondition(db, options.actor, { includeTeam: options.includeTeam === true }));
  }

  // allocationStatus / plateStatus are derived from container/fulfillment
  // aggregates and cannot live in the WHERE clause. When either filter is on,
  // resolve the full matching id set first, filter by the derived status, and
  // paginate that id list — keeps `total` exact and the page consistent. The
  // id list is already paginated, so the main query below must not apply
  // offset/limit again.
  let derivedTotal: number | null = null;
  let paginatedByIds = false;
  if (options.allocationStatus || options.plateStatus) {
    const idRows = await db.select({ id: s.shipments.id, expectedDeliveryDate: s.shipments.expectedDeliveryDate })
      .from(s.shipments)
      .leftJoin(s.customers, and(eq(s.shipments.customerId, s.customers.id), isNull(s.customers.deletedAt)))
      .where(and(...conditions))
      .orderBy(pageOrder);
    const aggregatesById = await loadShipmentDispatchAggregates(idRows.map((row) => row.id));
    const matching = idRows.filter((row) => {
      const aggregates = aggregatesById.get(row.id);
      const status = aggregates?.allocationStatus ?? 'NOT_ALLOCATED';
      // SIL-1154 (Q2 rule 2, KB Ch.4 27/11) — the lot-level states are the
      // three mức and nothing else: 'Chưa phân xe' (no container plated) is
      // ONE bucket — a date-locked zero-carrier lot stays there ('Chờ phân
      // nhà xe' is banned as a lot-level state; gán nhà xe chỉ là bước trung
      // gian), partial is 'Còn cont chưa phân xe', full is 'Đã phân xe'
      // (supersedes K4.7's five buckets; plateStatus still combines as a
      // second gate on the same id set). PENDING_CARRIER keeps its old
      // meaning for older clients.
      const allocationMatches = (() => {
        switch (options.allocationStatus) {
          case 'PENDING_CARRIER':
            return status === 'NOT_ALLOCATED' && row.expectedDeliveryDate != null;
          case 'FULLY_ALLOCATED':
            return status === 'FULLY_ALLOCATED';
          case 'PARTIALLY_ALLOCATED':
            return status === 'PARTIALLY_ALLOCATED';
          case 'NOT_ALLOCATED':
            return status === 'NOT_ALLOCATED';
          case undefined:
            return true;
          default:
            return false;
        }
      })();
      if (!allocationMatches) return false;
      if (options.plateStatus === 'PLATED') return (aggregates?.platedCount ?? 0) > 0;
      if (options.plateStatus === 'UNPLATED') return (aggregates?.platedCount ?? 0) === 0;
      return true;
    });
    derivedTotal = matching.length;
    const pageIds = matching.slice(offset, offset + limit).map((row) => row.id);
    conditions.push(inArray(s.shipments.id, pageIds.length > 0 ? pageIds : [-1]));
    paginatedByIds = true;
  }

  // Join customers so the list can show a human-readable customer name
  // instead of a bare `customerId` ("KH #2698" is meaningless to users).
  // leftJoin (not innerJoin): a shipment whose customer was hard-deleted
  // must still appear, with customerName = null.
  const rowsQuery = db.select({
    shipment: s.shipments,
    customerName: CUSTOMER_OPERATIONAL_NAME,
    // Operational site preferred via short-name authority; stored shipment
    // factoryName remains the fallback when no site is linked.
    // SIL-1091 (K3.103): the frozen snapshot leads the live join — a
    // master-data rename never leaks into the running lot's list column.
    operationalSiteName: sql<string | null>`coalesce(nullif(btrim(${s.shipments.factoryNameSnapshot}), ''), ${SITE_OPERATIONAL_NAME})`,
    routeName: ROUTE_OPERATIONAL_NAME,
    // "Ghi chú nhà máy": the factory's operating notes (strict rules).
    factoryNotes: s.operationalSites.strictRules,
    // LCL "Kho lấy" — the pickup warehouse CUS fills at intake, read through
    // its own alias (see PICKUP_WAREHOUSE_OPERATIONAL_NAME).
    pickupWarehouseSiteName: PICKUP_WAREHOUSE_OPERATIONAL_NAME,
  }).from(s.shipments)
    .leftJoin(s.customers, and(eq(s.shipments.customerId, s.customers.id), isNull(s.customers.deletedAt)))
    .leftJoin(s.operationalSites, eq(s.shipments.operationalSiteId, s.operationalSites.id))
    .leftJoin(pickupWarehouseSite, eq(s.shipments.pickupWarehouseSiteId, pickupWarehouseSite.id))
    .leftJoin(s.routes, eq(s.shipments.routeId, s.routes.id))
    .where(and(...conditions))
    .orderBy(pageOrder);

  // When the caller wants the filtered-set summary, run rows+count+summary in
  // one read-only REPEATABLE READ transaction so all three see the same
  // snapshot — header totals can never drift from the list mid-request.
  let dispatchSummary: DispatchSummary | undefined;
  let items: Array<{
    shipment: typeof s.shipments.$inferSelect;
    customerName: string | null;
    operationalSiteName: string | null;
    pickupWarehouseSiteName: string | null;
    routeName: string | null;
    factoryNotes: string | null;
  }> = [];
  let total = 0;
  let containerPortGroupsByShipmentId = new Map<number, ShipmentContainerPortGroup[]>();
  if (options.includeDispatchSummary) {
    await db.transaction(async (tx) => {
      // All three reads share this transaction's snapshot: page rows, total
      // count, and the filtered-set ids feeding the cargo summary.
      const pageQuery = tx.select({
        shipment: s.shipments,
        customerName: CUSTOMER_OPERATIONAL_NAME,
        operationalSiteName: SITE_OPERATIONAL_NAME,
        pickupWarehouseSiteName: PICKUP_WAREHOUSE_OPERATIONAL_NAME,
        routeName: ROUTE_OPERATIONAL_NAME,
        factoryNotes: s.operationalSites.strictRules,
      }).from(s.shipments)
        .leftJoin(s.customers, and(eq(s.shipments.customerId, s.customers.id), isNull(s.customers.deletedAt)))
        .leftJoin(s.operationalSites, eq(s.shipments.operationalSiteId, s.operationalSites.id))
        .leftJoin(pickupWarehouseSite, eq(s.shipments.pickupWarehouseSiteId, pickupWarehouseSite.id))
        .leftJoin(s.routes, eq(s.shipments.routeId, s.routes.id))
        .where(and(...conditions))
        .orderBy(pageOrder);
      const [pageRows, totalRows, filteredIdRows] = await Promise.all([
        paginatedByIds ? pageQuery : pageQuery.limit(limit).offset(offset),
        tx.select({ value: count() }).from(s.shipments)
          .leftJoin(s.customers, and(eq(s.shipments.customerId, s.customers.id), isNull(s.customers.deletedAt)))
          .where(and(...conditions)),
        tx.select({ id: s.shipments.id }).from(s.shipments)
          .leftJoin(s.customers, and(eq(s.shipments.customerId, s.customers.id), isNull(s.customers.deletedAt)))
          .where(and(...conditions)),
      ]);
      items = pageRows;
      total = Number(totalRows[0]?.value ?? 0);
      containerPortGroupsByShipmentId = await loadShipmentListContainerPortGroups(
        items.map((row) => row.shipment),
        tx as unknown as Pick<typeof db, 'select'>,
      );
      dispatchSummary = await computeDispatchSummaryForSet(
        filteredIdRows.map((row) => row.id),
        tx as unknown as Pick<typeof db, 'select'>,
        (options.deliveryDateFrom || options.deliveryDateTo)
          ? { dateFrom: options.deliveryDateFrom, dateTo: options.deliveryDateTo }
          : undefined,
      );
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  } else {
    const [pageRows, totalRows] = await Promise.all([
      paginatedByIds ? rowsQuery : rowsQuery.limit(limit).offset(offset),
      db.select({ value: count() }).from(s.shipments)
        .leftJoin(s.customers, and(eq(s.shipments.customerId, s.customers.id), isNull(s.customers.deletedAt)))
        .where(and(...conditions)),
    ]);
    items = pageRows;
    total = Number(totalRows[0]?.value ?? 0);
  }
  const summariesByShipmentId = await loadShipmentListSummaries(items.map((row) => row.shipment));
  // W4 20260805_03: also fetch the first declaration number per shipment so
  // the CUS grid can show "Số tờ khai" without a second roundtrip.
  const declarationByShipmentId = await loadShipmentListDeclarationNumbers(
    items.map((row) => row.shipment.id),
  );
  // Flatten `shipment` + `customerName` into a single object so the route
  // layer returns `{ ...shipmentColumns, customerName }` directly.
  const dispatchAggregatesByShipmentId = await loadShipmentDispatchAggregates(
    items.map((row) => row.shipment.id),
  );
  // Per-instant container appointment groups so the dispatch master-plan
  // "Giờ:" line can render N rows (one per distinct appointment time) —
  // mirrors the CUS workspace contract from cus-shipment-workspace.service.
  const appointmentGroupsByShipmentId = await loadShipmentListAppointmentGroups(
    items.map((row) => row.shipment),
  );
  // Distinct effective factory labels per shipment: appointment groups already
  // resolve container-site → shipment-site → legacy-text precedence, so their
  // factory labels are the authoritative multi-factory view. Shipments whose
  // containers carry no appointment fall back to their single projected label.
  // (Task 2.1: the label set must come from ALL containers, not only those
  // with a locked đóng/trả appointment — delegated to the query service.)
  const factoryNamesByShipmentId = await loadShipmentListFactoryNames(
    items.map((row) => row.shipment),
  );
  const routeNamesByShipmentId = await loadShipmentListRouteNames(
    items.map((row) => row.shipment),
  );
  if (!options.includeDispatchSummary) {
    containerPortGroupsByShipmentId = await loadShipmentListContainerPortGroups(
      items.map((row) => row.shipment),
    );
  }
  // FB-092 LCL grouping display: resolve the cost vehicle class (loại xe tính
  // cước trả ĐV) for every grouped row in one batch, plus each row's group
  // principal reference ("Ghép (i/N)" tags read the PRINCIPAL's Số Bill/
  // Số Booking — internal ids are never display keys).
  const vehicleClassIds = [...new Set(
    items.map((row) => row.shipment.costVehicleClassId).filter((id): id is number => id != null),
  )];
  const vehicleClassesById = new Map(
    vehicleClassIds.length > 0
      ? await db.select({
        id: s.vehicleSizeClasses.id,
        code: s.vehicleSizeClasses.code,
        name: s.vehicleSizeClasses.name,
        isContainer: s.vehicleSizeClasses.isContainer,
      }).from(s.vehicleSizeClasses)
        .where(inArray(s.vehicleSizeClasses.id, vehicleClassIds))
        .then((rows) => rows.map((row) => [row.id, row] as const))
      : [],
  );
  const groupPrincipalRefs = await loadShipmentListGroupPrincipalRefs(items.map((row) => row.shipment));
  // Card 181026145000 (spec §2.4): the tag's N — LIVE members per group, both
  // dimensions, same keying as the principal refs above.
  const groupMemberCounts = await loadShipmentListGroupMemberCounts(items.map((row) => row.shipment));
  // Card 20260928_162 criterion 3. This projection was written for
  // "cus/accounting" (dispatch-expense-notes.service.ts header, card
  // 20260921_5), yet the gate handed the map to ADMIN/DISPATCHER only — so both
  // roles the card names received an empty array on the board it names, and the
  // reason an uncharged Ops cost is REQUIRED to carry reached nobody.
  const opsRecoveryNotes = options.actor
    && [Role.ADMIN, Role.DISPATCHER, Role.ACCOUNTANT, Role.CUS].includes(options.actor.role)
    ? await loadDispatchExpenseNotes(items.map(row => row.shipment.id)) : new Map<number, string[]>();
  const enrichRow = (row: (typeof items)[number]) => ({
    ...normalizeShipmentRow(row.shipment),
    customerName: row.customerName,
    // Operational-site short-name authority with stored factory text fallback
    // (master-plan "Xưởng/Điểm" projection, plan phase-02).
    factoryName: row.operationalSiteName ?? row.shipment.factoryName,
    // LCL lots own two sites and no containers, so the dispatch master plan
    // reads them instead of a container port pair: "Kho lấy" on the Cảng nâng
    // side, the delivery point ("Điểm trả", projected above as `factoryName`
    // from the same operational_site_id the detailed-plan delivery-point facet
    // filters on) on the Cảng hạ side. Null for a lot that has not chosen yet.
    pickupWarehouseSiteName: row.pickupWarehouseSiteName,
    // FB-092 LCL grouping wire facts (flat, one shape for every surface).
    costGroupId: row.shipment.costGroupId,
    costGroupOrder: row.shipment.costGroupOrder,
    revGroupId: row.shipment.revGroupId,
    revGroupOrder: row.shipment.revGroupOrder,
    actualTruckNo: row.shipment.actualTruckNo,
    billingTruckNo: row.shipment.billingTruckNo,
    costVehicleClassId: row.shipment.costVehicleClassId,
    costVehicleClassCode: row.shipment.costVehicleClassId != null
      ? vehicleClassesById.get(row.shipment.costVehicleClassId)?.code ?? null
      : null,
    costVehicleClassName: row.shipment.costVehicleClassId != null
      ? vehicleClassesById.get(row.shipment.costVehicleClassId)?.name ?? null
      : null,
    costVehicleClassIsContainer: row.shipment.costVehicleClassId != null
      ? vehicleClassesById.get(row.shipment.costVehicleClassId)?.isContainer ?? null
      : null,
    // "Ghép cước cùng Bill X" — the PRINCIPAL lot's Số Bill/Số Booking of the
    // row's group (null when ungrouped or when the row IS the principal).
    costGroupPrincipalRef: groupPrincipalRefs.get(`COST:${row.shipment.costGroupId}`) ?? null,
    revGroupPrincipalRef: groupPrincipalRefs.get(`REV:${row.shipment.revGroupId}`) ?? null,
    // Card 181026145000 (spec §2.4): the "Lẻ · Ghép (i/N)" tag's N, both
    // dimensions — LIVE members only (a soft-deleted member keeps its group
    // id but must not count, spec §4).
    costGroupMemberCount: row.shipment.costGroupId != null
      ? groupMemberCounts.get(`COST:${row.shipment.costGroupId}`) ?? null
      : null,
    revGroupMemberCount: row.shipment.revGroupId != null
      ? groupMemberCounts.get(`REV:${row.shipment.revGroupId}`) ?? null
      : null,
    // Spec 23/10 — the "Ghép thu cước cùng Lô 1" tag of a REV-group member
    // (Lô 2..N: cước thu 0₫ vì nằm cùng Lô 1); null on Lô 1 and ungrouped.
    revMergeTag: row.shipment.revGroupId != null && (row.shipment.revGroupOrder ?? 1) > 1
      ? LCL_REV_MERGE_TAG
      : null,
    // Factory operating notes for the master-plan notes column.
    factoryNotes: row.factoryNotes,
    opsRecoveryNotes: opsRecoveryNotes.get(row.shipment.id) ?? [],
    // Partial-missing-date warning (docx T2.2): how many containers of the
    // lot still lack a đóng/trả appointment. Zero when all are scheduled.
    containersMissingAppointment: dispatchAggregatesByShipmentId.get(row.shipment.id)?.containersMissingAppointment ?? 0,
    containerTotal: dispatchAggregatesByShipmentId.get(row.shipment.id)?.containerTotal ?? 0,
    // Row-level face of the Sản lượng "Lẻ: N lô" count (same active-LCL-
    // fulfillment predicate as computeDispatchSummaryForSet): the master-plan
    // checkbox and the client-side Loại hàng filter read this so the row gate
    // and the header count can never disagree on real payloads.
    hasActiveLclShipment: dispatchAggregatesByShipmentId.get(row.shipment.id)?.hasActiveLclShipment ?? false,
    // All effective factories of the lot (container-site authority first,
    // shipment-site fallback) so the master plan lists every factory instead
    // of one label. Derived from the appointment-group factory resolution,
    // plus the shipment-level factory for lots without appointments.
    factoryNames: factoryNamesByShipmentId.get(row.shipment.id) ?? [],
    // FCL is summarized here only; its individual container route remains
    // authoritative in detail/dispatch rows.
    routeName: routeNamesByShipmentId.get(row.shipment.id)?.join(' · ') || row.routeName,
    cargoSummary: summariesByShipmentId.get(row.shipment.id)?.cargoSummary ?? null,
    shippingLineSummary: summariesByShipmentId.get(row.shipment.id)?.shippingLineSummary ?? null,
    carrierSummary: summariesByShipmentId.get(row.shipment.id)?.carrierSummary ?? null,
    vehiclePlateSummary: summariesByShipmentId.get(row.shipment.id)?.vehiclePlateSummary ?? null,
    declarationNumber: declarationByShipmentId.get(row.shipment.id) ?? null,
    containerCount20: dispatchAggregatesByShipmentId.get(row.shipment.id)?.containerCount20 ?? 0,
    containerCount40: dispatchAggregatesByShipmentId.get(row.shipment.id)?.containerCount40 ?? 0,
    containerTypeSummary: dispatchAggregatesByShipmentId.get(row.shipment.id)?.containerTypeSummary ?? null,
    totalCargoWeightKg: dispatchAggregatesByShipmentId.get(row.shipment.id)?.totalCargoWeightKg ?? null,
    allocationStatus: dispatchAggregatesByShipmentId.get(row.shipment.id)?.allocationStatus ?? 'NOT_ALLOCATED',
    carrierAllocationSummary: dispatchAggregatesByShipmentId.get(row.shipment.id)?.carrierAllocationSummary ?? [],
    // Per-container appointment groups (P9 2.4 mapping). Empty array when
    // the lot has no per-container appointment set — callers can fall back
    // to shipment-level closingAt/plannedReturnAt in that case.
    appointmentGroups: appointmentGroupsByShipmentId.get(row.shipment.id) ?? [],
    // One row may include containers with different lift/drop ports. Do not
    // project the shipment's legacy pickupLocation/deliveryLocation as if
    // they applied to every container.
    containerPortGroups: containerPortGroupsByShipmentId.get(row.shipment.id) ?? [],
  });
  const flatItems = items.map(enrichRow);
  return dispatchSummary !== undefined
    ? { items: flatItems, total: derivedTotal ?? total, page, limit, dispatchSummary }
    : { items: flatItems, total: derivedTotal ?? total, page, limit };
}

// ─── Update (optimistic-lock) ───────────────────────────────────────────────

/**
 * Shipment-level factory validation (SILVER L1 P2): the site must exist,
 * belong to the given customer, be active, not soft-deleted, and be a
 * FACTORY. Shared by create, update, and change-request apply so no write
 * path can land cross-customer or wrong-type site authority.
 */

export function normalizeShipmentStatusValue(status: string | null | undefined): ShipmentStatus | null {
  return canonicalShipmentStatus(status);
}

export function normalizeShipmentRow<T extends { status: string | null }>(shipment: T): T {
  const normalizedStatus = normalizeShipmentStatusValue(shipment.status);
  return normalizedStatus == null
    ? shipment
    : { ...shipment, status: normalizedStatus } as T;
}
