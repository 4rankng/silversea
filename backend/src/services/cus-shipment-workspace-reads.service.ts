/**
 * CUS shipment workspace — read model.
 *
 * Formatting/compute helpers, SQL fragment builders, read-model builders, and
 * the list/detail reads for the CUS workspace. Write commands live in
 * `cus-shipment-workspace-writes.service.ts`, which imports this module —
 * the dependency direction is writes → reads only, never the reverse.
 * `cus-shipment-workspace.service.ts` remains the facade importers target.
 */
import { Role, ShipmentCusBucket, ShipmentStatus, TripStatus, localDateInBusinessZone, type DispatchClassification, type ShipmentCusContainerQuery, type ShipmentCusWorkspaceDetail, type ShipmentCusWorkspaceListResponse, type ShipmentCusWorkspaceQuery, type ShipmentCusContainerFlatResponse, type ShipmentCusContainerFlatRow } from '@tingting/shared';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { buildCusFreightGroups, loadCusFreightChannel } from './cus-container-freight-groups.service';


import { db, type Executor } from '../db';
import * as s from '../db/schema';
import { CARGO_MODE } from '../db/schema';

import { ApiError } from '../errors';
import type { AuthUser } from '../middleware/auth';
import {
  getShipmentFinanceConfirmationSummaries,
  getShipmentFinanceConfirmationSummary,
} from './shipment-accounting-lock.service';


import { CUSTOMER_DISPLAY_NAME, ROUTE_DISPLAY_NAME, CUSTOMER_OPERATIONAL_NAME, ROUTE_OPERATIONAL_NAME, SITE_OPERATIONAL_NAME, plannedCarrier, actualCarrier, billingSourceTrip, billingExpenseTrip, liftPort, containerTransportDateSql, workboardRowDaySql, containerDayTriageCondition, shipmentTransportDateCondition, undatedShipmentLaneSql, containerDispatchRankSql, CONTAINER_DISPATCH_RANKS, CONTAINER_SORT_SQL, WORKSPACE_SORT_SQL, activeCarrierTypeSql, rowDeclarationMissingSql, cargoRankSql, cusRecordSearchCondition } from './cus-workspace-sql.service';
import { billOrBookNumberFor, deriveLegacyScheduleInstant, trimOrNull } from './cus-workspace-mapping.service';
import { factoryLabelFromSnapshot } from './shipment-lifecycle-shared.service';

export * from './cus-workspace-sql.service';
export * from './cus-workspace-mapping.service';

import { buildListItem, buildContainerLine, declarationMissingFields, shipmentFieldAccess, currentAssignmentIdentity, resolveLiftSite, resolveDropoffSite, indexAssignmentRows } from './cus-workspace-builders.service';
import { classificationWithActivePair } from './trip-pair-rules.service';
import { resolveCarrierPaymentTermWarnings } from './carrier-payment-term.service';
import type { ShipmentCusWorkspaceContainerLine } from '@tingting/shared';
import { loadCusShipmentStatusCounts } from './cus-shipment-status-census.service';
import { cusVisibilityCondition } from './cus-visibility.service';
import { loadRevManualPriceByLot } from './revenue-override-read.service';

// Executor comes from ../db (the one Executor seam).
export type ShipmentRow = typeof s.shipments.$inferSelect;
export type ShipmentFulfillmentRow = typeof s.shipmentFulfillments.$inferSelect;

export type ShipmentListRow = {
  shipment: ShipmentRow;
  customerName: string | null;
  routeName: string | null;
};

export type ContainerRow = {
  id: number;
  shipmentId: number;
  containerNumber: string | null;
  declarationNumber: string | null;
  customerAppointmentAt: Date | null;
  cargoWeightKg: string | null;
  cargoVolumeCbm: string | null;
  containerTypeId: number | null;
  containerTypeCode: string | null;
  containerTypeName: string | null;
  routeId: number | null;
  routeName: string | null;
  shippingLineName: string | null;
  operationalSiteId: number | null;
  /** SIL-1091 (K3.103) — the factory label frozen when the site was set. */
  factoryNameSnapshot: string | null;
  pickupPortId: number | null;
  dropoffPortId: number | null;
  /** SIL-1114 — frozen Cảng nâng / Cảng hạ labels stamped when the ports were set. */
  pickupPortNameSnapshot: string | null;
  dropoffPortNameSnapshot: string | null;
};

export type DeclarationRow = {
  id: number;
  shipmentId: number;
  declarationNumber: string | null;
  issuedAt: Date | null;
  scope: 'SINGLE' | 'SHARED' | null;
  note: string | null;
};

export type LockRow = {
  id: number;
  shipmentId: number;
  billingDocumentId: number;
  activatedAt: Date;
  activatedByName: string | null;
  reason: string;
};

export type DebitNoteRow = {
  shipmentId: number;
  billingDocumentId: number;
  issuedAt: Date | null;
  debitNoteStatus: string | null;
};

export type CustodyRow = {
  shipmentId: number;
  status: string;
};

/** SIL-1073 — the latest original-document-set fact per lot (Lớp 2). */
export type DocumentSetRow = {
  shipmentId: number;
  status: string;
  missingDocuments: string[];
  receiverName: string | null;
  receivedOn: string | null;
  changedAt: Date;
  changedByName: string | null;
};

export type TripRow = {
  id: number;
  shipmentId: number | null;
  version: number;
  revenue: string | null;
  totalCost: string | null;
  revenueCombine: string | null;
  // SIL-610 (id 713): the issue-order "Giờ chạy" instants — the only schedule
  // time a legacy (pre-SIL-587) date-only LCL lot holds anywhere.
  plannedStartAt: Date | null;
  plannedEndAt: Date | null;
};

export type BillingLineRow = {
  shipmentId: number;
  documentId: number;
  lineId: number;
  sourceType: string;
  sourceTripShipmentId: number | null;
  sourceExpenseShipmentId: number | null;
  excluded: boolean;
  grossAmount: string | null;
  baseAmount: string;
  amountOverride: string | null;
  vatTreatment: string;
};

export type RecoveryFactRow = {
  id: number;
  shipmentId: number;
  shipmentContainerId: number | null;
  version: number;
  kind: string;
  status: string;
  expectedAmount: string;
  recoveredAmount: string;
  outstandingAmount: string;
  sourceExpenseId: number | null;
  sourceVersion: string | null;
  waiverReason: string | null;
  sourceExpenseUpdatedAt: Date | null;
  sourceExpenseApprovalStatus: string | null;
  sourceExpenseSellAmount: string | null;
};

export type AssignmentRow = {
  shipmentContainerId: number | null;
  shipmentId: number | null;
  fulfillmentId: number;
  fulfillmentVersion: number;
  dispatchClassification: DispatchClassification;
  siteSnapshot: Record<string, unknown> | null;
  plannedCarrierType: string | null;
  plannedExternalCarrierId: number | null;
  plannedExternalCarrierVehicleId: number | null;
  plannedVehiclePlateNumber: string | null;
  /** SIL-1508 (DIS-09) — planned external driver contact (the plan-save
   *  store; the live trip's contact outranks it when a trip runs). */
  plannedExternalDriverName: string | null;
  plannedExternalDriverPhone: string | null;
  plannedEndAt: Date | null;
  plannedCarrierName: string | null;
  plannedCarrierShortName: string | null;
  tripId: number | null;
  tripVersion: number | null;
  tripStatus: string | null;
  /** Planned run date (YYYY-MM-DD) of the linked trip — the staff-close gate's
   *  departure half (SIL-592 retest 30/10). */
  tripDepartureDate: string | null;
  tripCarrierType: string | null;
  tripExternalCarrierId: number | null;
  tripExternalCarrierVehicleId: number | null;
  tripExternalCarrierName: string | null;
  tripExternalCarrierShortName: string | null;
  tripExternalPlateNumber: string | null;
  /** SIL-1508 (DIS-09) — the live trip's external driver contact
   *  (trip_carrier_info). */
  tripExternalDriverName: string | null;
  tripExternalDriverPhone: string | null;
  tripTruckId: number | null;
  tripTruckPlate: string | null;
  /** SIL-1020 round 27 (K3.40) — the leg's ACTIVE pair kind/status: the
   *  PHÂN LOẠI derivation reads the pair as the live authority. */
  pairStatus: string | null;
  pairKind: string | null;
};

export type WorkspaceSupport = Awaited<ReturnType<typeof loadSupportRows>>;


export function normalizeCarrierName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function formatPlate(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, ' ');
}

export function normalizePlate(value: string): string {
  return formatPlate(value).replace(/[^A-Z0-9]/g, '');
}

/**
 * Row-visibility conditions for the CUS workspace lists.
 *
 * ADMIN/MANAGER/ACCOUNTANT/DISPATCHER are never scoped — every lot is
 * actionable for them. Vai CUS reads the team-visibility law
 * (cus-visibility.service): lô của mình + của người cùng nhóm ACTIVE +
 * fallback (created_by NULL / creator không phải CUS). The customer-link
 * fallbacks below remain for any actor whose token still carries customer
 * links (portal-compat paths only).
 */
function portalCustomerScopeConditions(actor: AuthUser): SQL[] {
  if (actor.customerIds?.length) return [inArray(s.shipments.customerId, actor.customerIds)];
  if (actor.customerId != null) return [eq(s.shipments.customerId, actor.customerId)];
  return [];
}

async function buildScopeConditions(
  actor: AuthUser,
  opts?: { includeTeam?: boolean },
  // Executor-seam convention (optional-last): tests drive the per-lot scope
  // with a fake so the drill-down law stays unit-testable without a database.
  executor: Executor = db,
): Promise<SQL[]> {
  if (
    actor.role === Role.ADMIN
    || actor.role === Role.MANAGER
    || actor.role === Role.ACCOUNTANT
    || actor.role === Role.DISPATCHER
  ) {
    return [];
  }
  if (actor.role === Role.CUS) return cusVisibilityCondition(executor, actor, opts);
  return portalCustomerScopeConditions(actor);
}


function isCurrentRecoveryFact(row: RecoveryFactRow): boolean {
  if (row.sourceExpenseId == null) return true;
  if (
    row.sourceVersion == null
    || row.sourceExpenseUpdatedAt == null
    || row.sourceExpenseApprovalStatus == null
    || row.sourceExpenseSellAmount == null
  ) return false;
  return row.sourceVersion === `expense:${row.sourceExpenseUpdatedAt.toISOString()}:${row.sourceExpenseApprovalStatus}:${Number(row.sourceExpenseSellAmount)}`;
}

async function loadSupportRows(shipmentIds: number[], executor: Executor = db) {
  if (shipmentIds.length === 0) {
    return {
      containersByShipment: new Map<number, ContainerRow[]>(),
      declarationByShipment: new Map<number, DeclarationRow>(),
      declarationsByShipment: new Map<number, DeclarationRow[]>(),
      locksByShipment: new Map<number, LockRow>(),
      costLockedByShipment: new Set<number>(),
      debitNotesByShipment: new Map<number, DebitNoteRow>(),
      custodyByShipment: new Map<number, CustodyRow>(),
      documentSetByShipment: new Map<number, DocumentSetRow>(),
      tripsByShipment: new Map<number, TripRow[]>(),
      billingLinesByShipment: new Map<number, BillingLineRow[]>(),
      assignmentsByContainer: new Map<number, AssignmentRow>(),
      assignmentsByShipment: new Map<number, AssignmentRow>(),
      paymentTermWarningByCarrierId: new Map<number, string | null>(),
      recoveryFactsByShipment: new Map<number, RecoveryFactRow[]>(),
      factoryNameBySiteId: new Map<number, { shortName: string; fullName: string }>(),
      portsById: new Map<number, { id: number; code: string | null; name: string }>(),
      vehicleClassCodeById: new Map<number, string>(),
      creatorByShipment: new Map<number, { fullName: string | null; username: string | null }>(),
    };
  }

  const [
    containerRows,
    shipmentSiteRows,
    declarationRows,
    lockRows,
    costLockRows,
    debitNoteRows,
    custodyRows,
    documentSetRows,
    tripRows,
    billingLineRows,
    assignmentRows,
    recoveryFactRows,
  ] = await Promise.all([
    executor.select({
      id: s.shipmentContainers.id,
      shipmentId: s.shipmentContainers.shipmentId,
      containerNumber: s.shipmentContainers.containerNumber,
      declarationNumber: s.shipmentContainers.declarationNumber,
      customerAppointmentAt: s.shipmentContainers.customerAppointmentAt,
      cargoWeightKg: s.shipmentContainers.cargoWeightKg,
      cargoVolumeCbm: s.shipmentContainers.cargoVolumeCbm,
      containerTypeId: s.shipmentContainers.containerTypeId,
      containerTypeCode: s.containerTypes.code,
      containerTypeName: s.containerTypes.name,
      routeId: s.shipmentContainers.routeId,
      routeName: sql<string | null>`coalesce(${ROUTE_OPERATIONAL_NAME}, ${s.shipmentContainers.rawRouteName})`,
      shippingLineName: s.shipmentContainers.shippingLineName,
      operationalSiteId: s.shipmentContainers.operationalSiteId,
      factoryNameSnapshot: s.shipmentContainers.factoryNameSnapshot,
      pickupPortId: s.shipmentContainers.pickupPortId,
      dropoffPortId: s.shipmentContainers.dropoffPortId,
      pickupPortNameSnapshot: s.shipmentContainers.pickupPortNameSnapshot,
      dropoffPortNameSnapshot: s.shipmentContainers.dropoffPortNameSnapshot,
    }).from(s.shipmentContainers)
      .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
      .leftJoin(s.routes, eq(s.routes.id, s.shipmentContainers.routeId))
      .where(inArray(s.shipmentContainers.shipmentId, shipmentIds))
      .orderBy(asc(s.shipmentContainers.shipmentId), asc(s.shipmentContainers.id)),
    // Card 161026232339: the two LCL billing-class links ride along so the
    // page's class codes resolve in ONE batched lookup below (never per row).
    // Card 261022093846: pickupWarehouseSiteId rides too — the LCL lot row's
    // Điểm đóng/trả resolve the kho site name from the same site map below.
    executor.select({
      // Ticket 18/11 Task 1.2: id + createdBy ride the batch so the page's
      // creator lookup (NV phụ trách) resolves from ONE extra users query.
      id: s.shipments.id,
      createdBy: s.shipments.createdBy,
      operationalSiteId: s.shipments.operationalSiteId,
      factoryNameSnapshot: s.shipments.factoryNameSnapshot,
      pickupWarehouseSiteId: s.shipments.pickupWarehouseSiteId,
      costVehicleClassId: s.shipments.costVehicleClassId,
      revVehicleClassId: s.shipments.revVehicleClassId,
    })
      .from(s.shipments)
      .where(inArray(s.shipments.id, shipmentIds)),
    executor.select({
      id: s.shipmentDeclarations.id,
      shipmentId: s.shipmentDeclarations.shipmentId,
      declarationNumber: s.shipmentDeclarations.declarationNumber,
      issuedAt: s.shipmentDeclarations.issuedAt,
      scope: s.shipmentDeclarations.scope,
      note: s.shipmentDeclarations.note,
      createdAt: s.shipmentDeclarations.createdAt,
    }).from(s.shipmentDeclarations)
      .where(inArray(s.shipmentDeclarations.shipmentId, shipmentIds))
      .orderBy(asc(s.shipmentDeclarations.shipmentId), desc(s.shipmentDeclarations.createdAt)),
    executor.select({
      id: s.shipmentAccountingLocks.id,
      shipmentId: s.shipmentAccountingLocks.shipmentId,
      billingDocumentId: s.shipmentAccountingLocks.billingDocumentId,
      activatedAt: s.shipmentAccountingLocks.activatedAt,
      activatedByName: sql<string | null>`coalesce(${s.users.fullName}, ${s.users.username})`,
      reason: s.shipmentAccountingLocks.reason,
    }).from(s.shipmentAccountingLocks)
      .leftJoin(s.users, eq(s.users.id, s.shipmentAccountingLocks.activatedBy))
      .where(and(
        inArray(s.shipmentAccountingLocks.shipmentId, shipmentIds),
        isNull(s.shipmentAccountingLocks.releasedAt),
      )),
    // SIL-789 — active Chốt-giá-bán locks for the page's lots (tờ khai freeze).
    executor.select({ shipmentId: s.shipmentCostLocks.shipmentId })
      .from(s.shipmentCostLocks)
      .where(and(
        inArray(s.shipmentCostLocks.shipmentId, shipmentIds),
        isNull(s.shipmentCostLocks.unlockedAt),
      )),
    executor.select({
      shipmentId: s.shipments.id,
      billingDocumentId: s.billingDocuments.id,
      issuedAt: s.billingDocuments.issuedAt,
      debitNoteStatus: s.billingDocuments.debitNoteStatus,
    }).from(s.shipments)
      .innerJoin(s.trips, and(
        eq(s.trips.shipmentId, s.shipments.id),
        ne(s.trips.status, 'CANCELED'),
        isNull(s.trips.deletedAt),
      ))
      .innerJoin(s.billingDocumentTripClaims, and(
        eq(s.billingDocumentTripClaims.tripId, s.trips.id),
        isNull(s.billingDocumentTripClaims.releasedAt),
      ))
      .innerJoin(s.billingDocuments, and(
        eq(s.billingDocuments.id, s.billingDocumentTripClaims.documentId),
        eq(s.billingDocuments.entityType, 'CUSTOMER'),
        eq(s.billingDocuments.entityId, s.shipments.customerId),
        eq(s.billingDocuments.type, 'DEBIT_NOTE'),
        isNull(s.billingDocuments.deletedAt),
        sql`${s.billingDocuments.issuedAt} is not null`,
        sql`coalesce(${s.billingDocuments.debitNoteStatus}, 'DRAFT') in ('SENT', 'PENDING_CONFIRM', 'CONFIRMED', 'PARTIAL_PAID', 'PAID')`,
        eq(s.billingDocuments.authorityState, 'CURRENT'),
        sql`${s.billingDocuments.authorityWarningAt} is null`,
      ))
      .where(inArray(s.shipments.id, shipmentIds))
      .orderBy(asc(s.shipments.id), desc(s.billingDocuments.issuedAt), desc(s.billingDocuments.id)),
    executor.select({
      shipmentId: s.shipmentDocumentCustodyFacts.shipmentId,
      status: s.shipmentDocumentCustodyFacts.status,
      changedAt: s.shipmentDocumentCustodyFacts.changedAt,
    }).from(s.shipmentDocumentCustodyFacts)
      .where(inArray(s.shipmentDocumentCustodyFacts.shipmentId, shipmentIds))
      .orderBy(asc(s.shipmentDocumentCustodyFacts.shipmentId), desc(s.shipmentDocumentCustodyFacts.changedAt), desc(s.shipmentDocumentCustodyFacts.id)),
    // SIL-1073 — the newest original-document-set fact per lot; the map build
    // below keeps the first row per shipment (newest-first order).
    executor.select({
      shipmentId: s.shipmentDocumentSetFacts.shipmentId,
      status: s.shipmentDocumentSetFacts.status,
      missingDocuments: s.shipmentDocumentSetFacts.missingDocuments,
      receiverName: s.shipmentDocumentSetFacts.receiverName,
      receivedOn: s.shipmentDocumentSetFacts.receivedOn,
      changedAt: s.shipmentDocumentSetFacts.changedAt,
      changedByName: sql<string | null>`coalesce(${s.users.fullName}, ${s.users.username})`,
    }).from(s.shipmentDocumentSetFacts)
      .leftJoin(s.users, eq(s.users.id, s.shipmentDocumentSetFacts.changedBy))
      .where(inArray(s.shipmentDocumentSetFacts.shipmentId, shipmentIds))
      .orderBy(asc(s.shipmentDocumentSetFacts.shipmentId), desc(s.shipmentDocumentSetFacts.changedAt), desc(s.shipmentDocumentSetFacts.id)),
    executor.select({
      id: s.tripsComposite.id,
      shipmentId: s.tripsComposite.shipmentId,
      version: s.tripsComposite.version,
      revenue: s.tripsComposite.revenue,
      totalCost: s.tripsComposite.totalCost,
      revenueCombine: s.tripsComposite.revenueCombine,
      // SIL-610 (id 713): feed the legacy-lot schedule derivation.
      plannedStartAt: s.tripsComposite.plannedStartAt,
      plannedEndAt: s.tripsComposite.plannedEndAt,
    }).from(s.tripsComposite)
      .where(and(
        inArray(s.tripsComposite.shipmentId, shipmentIds),
        isNull(s.tripsComposite.deletedAt),
        ne(s.tripsComposite.status, 'CANCELED'),
      )),
    executor.select({
      shipmentId: s.trips.shipmentId,
      documentId: s.billingDocuments.id,
      lineId: s.billingDocumentLines.id,
      sourceType: s.billingDocumentLines.sourceType,
      sourceTripShipmentId: sql<number | null>`case
        when ${s.billingDocumentLines.sourceType} = 'TRIP' then ${billingSourceTrip.shipmentId}
        else null
      end`,
      sourceExpenseShipmentId: sql<number | null>`case
        when ${s.billingDocumentLines.sourceType} = 'EXPENSE' then ${billingExpenseTrip.shipmentId}
        else null
      end`,
      excluded: s.billingDocumentLines.excluded,
      grossAmount: s.billingDocumentLines.grossAmount,
      baseAmount: s.billingDocumentLines.baseAmount,
      amountOverride: s.billingDocumentLines.amountOverride,
      vatTreatment: s.billingDocumentLines.vatTreatment,
    }).from(s.billingDocumentTripClaims)
      .innerJoin(s.trips, and(
        eq(s.trips.id, s.billingDocumentTripClaims.tripId),
        inArray(s.trips.shipmentId, shipmentIds),
        ne(s.trips.status, 'CANCELED'),
        isNull(s.trips.deletedAt),
      ))
      .innerJoin(s.billingDocuments, and(
        eq(s.billingDocuments.id, s.billingDocumentTripClaims.documentId),
        eq(s.billingDocuments.type, 'DEBIT_NOTE'),
        isNull(s.billingDocuments.deletedAt),
        sql`${s.billingDocuments.issuedAt} is not null`,
        sql`coalesce(${s.billingDocuments.debitNoteStatus}, 'DRAFT') in ('SENT', 'PENDING_CONFIRM', 'CONFIRMED', 'PARTIAL_PAID', 'PAID')`,
        eq(s.billingDocuments.authorityState, 'CURRENT'),
        sql`${s.billingDocuments.authorityWarningAt} is null`,
      ))
      .innerJoin(s.billingDocumentLines, eq(s.billingDocumentLines.documentId, s.billingDocuments.id))
      .leftJoin(billingSourceTrip, and(
        eq(s.billingDocumentLines.sourceType, 'TRIP'),
        eq(billingSourceTrip.id, s.billingDocumentLines.sourceId),
      ))
      .leftJoin(s.tripExpenses, and(
        eq(s.billingDocumentLines.sourceType, 'EXPENSE'),
        eq(s.tripExpenses.id, s.billingDocumentLines.sourceId),
      ))
      .leftJoin(billingExpenseTrip, eq(billingExpenseTrip.id, s.tripExpenses.tripId))
      .where(isNull(s.billingDocumentTripClaims.releasedAt)),
    executor.select({
      shipmentContainerId: s.shipmentFulfillments.shipmentContainerId,
      shipmentId: s.shipmentFulfillments.shipmentId,
      fulfillmentId: s.shipmentFulfillments.id,
      fulfillmentVersion: s.shipmentFulfillments.version,
      dispatchClassification: s.shipmentFulfillments.dispatchClassification,
      siteSnapshot: s.shipmentFulfillments.siteSnapshot,
      plannedCarrierType: s.shipmentFulfillments.plannedCarrierType,
      plannedExternalCarrierId: s.shipmentFulfillments.plannedExternalCarrierId,
      plannedExternalCarrierVehicleId: s.shipmentFulfillments.plannedExternalCarrierVehicleId,
      plannedVehiclePlateNumber: s.shipmentFulfillments.plannedVehiclePlateNumber,
      plannedExternalDriverName: s.shipmentFulfillments.plannedExternalDriverName,
      plannedExternalDriverPhone: s.shipmentFulfillments.plannedExternalDriverPhone,
      plannedEndAt: s.shipmentFulfillments.plannedEndAt,
      plannedCarrierName: plannedCarrier.name,
      plannedCarrierShortName: plannedCarrier.shortName,
      tripId: s.trips.id,
      tripVersion: s.trips.version,
      tripStatus: s.trips.status,
      tripDepartureDate: s.trips.departureDate,
      tripCarrierType: s.tripCarrierInfo.carrierType,
      tripExternalCarrierId: s.tripCarrierInfo.externalEntityId,
      tripExternalCarrierVehicleId: s.tripCarrierInfo.externalCarrierVehicleId,
      tripExternalCarrierName: actualCarrier.name,
      tripExternalCarrierShortName: actualCarrier.shortName,
      tripExternalPlateNumber: s.tripCarrierInfo.externalPlateNumber,
      tripExternalDriverName: s.tripCarrierInfo.externalDriverName,
      tripExternalDriverPhone: s.tripCarrierInfo.externalDriverPhone,
      tripTruckId: s.trips.truckId,
      tripTruckPlate: s.trucks.licensePlate,
      // SIL-1020 round 27 (K3.40) — the ACTIVE pair rides the assignment so
      // the ledger derives PHÂN LOẠI from the live pair, not only the stored
      // stamp.
      pairStatus: s.tripPairs.status,
      pairKind: s.tripPairs.pairKind,
    }).from(s.shipmentFulfillments)
      .leftJoin(plannedCarrier, eq(plannedCarrier.id, s.shipmentFulfillments.plannedExternalCarrierId))
      .leftJoin(s.trips, and(
        eq(s.trips.fulfillmentId, s.shipmentFulfillments.id),
        isNull(s.trips.deletedAt),
        ne(s.trips.status, 'CANCELED'),
      ))
      // Ghép chuyến tag: same ACTIVE-pair join law as the dispatch detail
      // read (trips.activeTripPairId, status ACTIVE).
      .leftJoin(s.tripPairs, and(
        eq(s.tripPairs.id, s.trips.activeTripPairId),
        eq(s.tripPairs.status, 'ACTIVE'),
      ))
      .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
      .leftJoin(actualCarrier, eq(actualCarrier.id, s.tripCarrierInfo.externalEntityId))
      .leftJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
      .where(and(
        inArray(s.shipmentFulfillments.shipmentId, shipmentIds),
        isNull(s.shipmentFulfillments.canceledAt),
      )),
    executor.select({
      id: s.shipmentRecoveryFacts.id,
      shipmentId: s.shipmentRecoveryFacts.shipmentId,
      shipmentContainerId: s.shipmentRecoveryFacts.shipmentContainerId,
      version: s.shipmentRecoveryFacts.version,
      kind: s.shipmentRecoveryFacts.kind,
      status: s.shipmentRecoveryFacts.status,
      expectedAmount: s.shipmentRecoveryFacts.expectedAmount,
      recoveredAmount: s.shipmentRecoveryFacts.recoveredAmount,
      outstandingAmount: s.shipmentRecoveryFacts.outstandingAmount,
      sourceExpenseId: s.shipmentRecoveryFacts.sourceExpenseId,
      sourceVersion: s.shipmentRecoveryFacts.sourceVersion,
      waiverReason: s.shipmentRecoveryFacts.waiverReason,
      sourceExpenseUpdatedAt: s.tripExpenses.updatedAt,
      sourceExpenseApprovalStatus: s.tripExpenses.approvalStatus,
      sourceExpenseSellAmount: s.tripExpenses.sellAmount,
    }).from(s.shipmentRecoveryFacts)
      .leftJoin(s.tripExpenses, eq(s.tripExpenses.id, s.shipmentRecoveryFacts.sourceExpenseId))
      .where(inArray(s.shipmentRecoveryFacts.shipmentId, shipmentIds)),
  ]);

  const containersByShipment = new Map<number, ContainerRow[]>();
  for (const row of containerRows) {
    const bucket = containersByShipment.get(row.shipmentId) ?? [];
    bucket.push(row);
    containersByShipment.set(row.shipmentId, bucket);
  }

  const declarationByShipment = new Map<number, DeclarationRow>();
  for (const row of declarationRows) {
    if (!declarationByShipment.has(row.shipmentId) && trimOrNull(row.declarationNumber)) {
      declarationByShipment.set(row.shipmentId, row as DeclarationRow);
    }
  }

  // Card 20260921_3: every declaration row of the lot, id-asc, so the
  // documents quick-edit and the Chứng từ column see the FULL list (the
  // primary map above keeps its newest-numbered pick for existing fields).
  const declarationsByShipment = new Map<number, DeclarationRow[]>();
  for (const row of declarationRows) {
    const bucket = declarationsByShipment.get(row.shipmentId) ?? [];
    bucket.push(row as DeclarationRow);
    declarationsByShipment.set(row.shipmentId, bucket);
  }
  for (const bucket of declarationsByShipment.values()) {
    bucket.sort((a, b) => a.id - b.id);
  }

  const locksByShipment = new Map<number, LockRow>();
  for (const row of lockRows) locksByShipment.set(row.shipmentId, row);

  // SIL-789 — which of the page's lots carry an active Chốt-giá-bán lock.
  const costLockedByShipment = new Set<number>();
  for (const row of costLockRows) costLockedByShipment.add(row.shipmentId);

  const debitNotesByShipment = new Map<number, DebitNoteRow>();
  for (const row of debitNoteRows) {
    if (!debitNotesByShipment.has(row.shipmentId)) debitNotesByShipment.set(row.shipmentId, row);
  }

  const custodyByShipment = new Map<number, CustodyRow>();
  for (const row of custodyRows) {
    if (!custodyByShipment.has(row.shipmentId)) custodyByShipment.set(row.shipmentId, row as CustodyRow);
  }

  const documentSetByShipment = new Map<number, DocumentSetRow>();
  for (const row of documentSetRows) {
    if (!documentSetByShipment.has(row.shipmentId)) {
      documentSetByShipment.set(row.shipmentId, {
        ...row,
        missingDocuments: Array.isArray(row.missingDocuments) ? row.missingDocuments : [],
      });
    }
  }

  const tripsByShipment = new Map<number, TripRow[]>();
  for (const row of tripRows) {
    if (row.shipmentId == null) continue;
    const bucket = tripsByShipment.get(row.shipmentId) ?? [];
    bucket.push(row);
    tripsByShipment.set(row.shipmentId, bucket);
  }

  const billingLinesByShipment = new Map<number, BillingLineRow[]>();
  const seenBillingLineKeys = new Set<string>();
  for (const row of billingLineRows) {
    if (row.shipmentId == null) continue;
    const key = `${row.shipmentId}:${row.lineId}`;
    if (seenBillingLineKeys.has(key)) continue;
    seenBillingLineKeys.add(key);
    const bucket = billingLinesByShipment.get(row.shipmentId) ?? [];
    bucket.push(row as BillingLineRow);
    billingLinesByShipment.set(row.shipmentId, bucket);
  }

  // Lot-level (LCL) allocations ride fulfillments with no container row —
  // keyed by shipment so lot-level readiness and carrier chips can read the
  // allocation without any container line existing. Shared first-row-wins
  // indexing with the status census (card 081026093520).
  const { byContainer: assignmentsByContainer, byShipment: assignmentsByShipment } =
    indexAssignmentRows(assignmentRows as readonly AssignmentRow[]);

  // KB spec/2 §2.2.5 (K2.45) — the carrier payment-term reason is derived at
  // READ time from the carrier↔supplier link state, so the workboard rows and
  // the trip detail always render the same server sentence. Set-based: the
  // page's distinct external carriers resolve in ONE facts pass, never per row.
  const paymentTermWarningByCarrierId = new Map<number, string | null>();
  {
    const carrierIds = new Set<number>();
    for (const row of assignmentRows as readonly AssignmentRow[]) {
      if (row.tripCarrierType === 'EXTERNAL' && row.tripExternalCarrierId != null) {
        carrierIds.add(row.tripExternalCarrierId);
      }
    }
    if (carrierIds.size > 0) {
      for (const [carrierId, warning] of await resolveCarrierPaymentTermWarnings(executor, [...carrierIds])) {
        paymentTermWarningByCarrierId.set(carrierId, warning);
      }
    }
  }

  // Effective-factory labels for per-container authority + shipment fallback:
  // short name preferred, unique by site id (one lookup for the whole page).
  // Card 261022093846: the set also collects the LCL lots' pickup-warehouse
  // site ids, so the lot row's Điểm đóng (kho CFS/cảng) resolves from the
  // same map — it is a generic operationalSites id→name lookup.
  const factoryNameBySiteId = new Map<number, { shortName: string; fullName: string }>();
  {
    const siteIds = new Set<number>();
    for (const container of containerRows) {
      if (container.operationalSiteId != null) siteIds.add(container.operationalSiteId);
    }
    for (const shipment of shipmentSiteRows) {
      if (shipment.operationalSiteId != null) siteIds.add(shipment.operationalSiteId);
      if (shipment.pickupWarehouseSiteId != null) siteIds.add(shipment.pickupWarehouseSiteId);
    }
    if (siteIds.size > 0) {
      const siteRows = await executor.select({
        id: s.operationalSites.id,
        shortName: sql<string>`coalesce(nullif(btrim(${s.operationalSites.shortName}), ''), ${s.operationalSites.name})`,
        fullName: s.operationalSites.name,
      }).from(s.operationalSites)
        .where(inArray(s.operationalSites.id, [...siteIds]));
      for (const siteRow of siteRows) {
        factoryNameBySiteId.set(siteRow.id, { shortName: siteRow.shortName, fullName: siteRow.fullName });
      }
    }
  }

  const recoveryFactsByShipment = new Map<number, RecoveryFactRow[]>();
  for (const row of recoveryFactRows) {
    if (!isCurrentRecoveryFact(row as RecoveryFactRow)) continue;
    const byShipment = recoveryFactsByShipment.get(row.shipmentId) ?? [];
    byShipment.push(row as RecoveryFactRow);
    recoveryFactsByShipment.set(row.shipmentId, byShipment);
  }

  // Port labels for per-container lift/drop display (single lookup per page).
  const portsById = new Map<number, { id: number; code: string | null; name: string }>();
  {
    const portIds = new Set<number>();
    for (const container of containerRows) {
      if (container.pickupPortId != null) portIds.add(container.pickupPortId);
      if (container.dropoffPortId != null) portIds.add(container.dropoffPortId);
    }
    if (portIds.size > 0) {
      const portRows = await executor.select({
        id: s.ports.id,
        code: s.ports.code,
        name: s.ports.name,
      }).from(s.ports)
        .where(inArray(s.ports.id, [...portIds]));
      for (const portRow of portRows) {
        portsById.set(portRow.id, portRow);
      }
    }
  }

  // Card 161026232339: vehicle_size_classes.code for every class a shipment on
  // this page bills into (Thu khách + Trả ĐV). One lookup per page — the lot
  // rows print "Thu: Xe 3.5T | Trả: Xe 10T" off this map.
  const vehicleClassCodeById = new Map<number, string>();
  {
    const classIds = new Set<number>();
    for (const shipment of shipmentSiteRows) {
      if (shipment.costVehicleClassId != null) classIds.add(shipment.costVehicleClassId);
      if (shipment.revVehicleClassId != null) classIds.add(shipment.revVehicleClassId);
    }
    if (classIds.size > 0) {
      const classRows = await executor.select({
        id: s.vehicleSizeClasses.id,
        code: s.vehicleSizeClasses.code,
      }).from(s.vehicleSizeClasses)
        .where(inArray(s.vehicleSizeClasses.id, [...classIds]));
      for (const classRow of classRows) vehicleClassCodeById.set(classRow.id, classRow.code);
    }
  }

  // Ticket 18/11 Task 1.2 — team mode shows WHO owns each lot: one users
  // lookup over the page's creators (inArray batch), keyed by shipment.
  // fullName = creatorName, username = creatorCode; a missing users row
  // (deleted account) leaves the lot's entry absent → the wire reads null.
  const creatorByShipment = new Map<number, { fullName: string | null; username: string | null }>();
  {
    const creatorIds = new Set<number>();
    for (const shipment of shipmentSiteRows) {
      if (shipment.createdBy != null) creatorIds.add(shipment.createdBy);
    }
    if (creatorIds.size > 0) {
      const creatorRows = await executor.select({
        id: s.users.id,
        fullName: s.users.fullName,
        username: s.users.username,
      }).from(s.users)
        .where(inArray(s.users.id, [...creatorIds]));
      const creatorById = new Map(creatorRows.map((row) => [row.id, row]));
      for (const shipment of shipmentSiteRows) {
        if (shipment.createdBy == null) continue;
        const creator = creatorById.get(shipment.createdBy);
        if (creator) creatorByShipment.set(shipment.id, { fullName: creator.fullName, username: creator.username });
      }
    }
  }

  return {
    containersByShipment,
    declarationByShipment,
    declarationsByShipment,
    locksByShipment,
    costLockedByShipment,
    debitNotesByShipment,
    custodyByShipment,
    documentSetByShipment,
    tripsByShipment,
    billingLinesByShipment,
    assignmentsByContainer,
    assignmentsByShipment,
    paymentTermWarningByCarrierId,
    recoveryFactsByShipment,
    factoryNameBySiteId,
    portsById,
    vehicleClassCodeById,
    creatorByShipment,
  };
}

/** customerId null = ad-hoc order (Lệnh chạy ngoài): no customer-scoped
 *  factories exist for the edit form — the other catalogs still load. */
async function loadSelectors(customerId: number | null, executor: Executor = db) {
  const [routes, containerTypes, operationalSites, externalCarriers, carrierVehicles, ports] = await Promise.all([
    executor.select({
      id: s.routes.id,
      name: ROUTE_OPERATIONAL_NAME,
    }).from(s.routes)
      .where(isNull(s.routes.deletedAt))
      .orderBy(asc(ROUTE_OPERATIONAL_NAME), asc(s.routes.id)),
    executor.select({
      id: s.containerTypes.id,
      code: s.containerTypes.code,
      name: s.containerTypes.name,
    }).from(s.containerTypes)
      .where(isNull(s.containerTypes.deletedAt))
      .orderBy(asc(s.containerTypes.name), asc(s.containerTypes.id)),
    executor.select({
      id: s.operationalSites.id,
      siteType: s.operationalSites.siteType,
      code: s.operationalSites.code,
      name: SITE_OPERATIONAL_NAME,
    }).from(s.operationalSites)
      .where(and(
        ...(customerId != null ? [eq(s.operationalSites.customerId, customerId)] : []),
        eq(s.operationalSites.siteType, 'FACTORY'),
        eq(s.operationalSites.isActive, true),
        isNull(s.operationalSites.deletedAt),
      ))
      .orderBy(asc(SITE_OPERATIONAL_NAME), asc(s.operationalSites.id)),
    executor.select({
      id: s.customers.id,
      name: s.customers.name,
      shortName: s.customers.shortName,
    }).from(s.customers)
      .where(and(
        eq(s.customers.isCarrier, true),
        eq(s.customers.status, 'ACTIVE'),
        isNull(s.customers.deletedAt),
      ))
      .orderBy(asc(CUSTOMER_OPERATIONAL_NAME), asc(s.customers.id)),
    executor.select({
      id: s.carrierFleetVehicles.id,
      carrierId: s.carrierFleetVehicles.carrierId,
      licensePlate: s.carrierFleetVehicles.licensePlate,
    }).from(s.carrierFleetVehicles)
      .where(and(
        eq(s.carrierFleetVehicles.isActive, true),
        isNull(s.carrierFleetVehicles.deletedAt),
      ))
      .orderBy(asc(s.carrierFleetVehicles.licensePlate), asc(s.carrierFleetVehicles.id)),
    // Master-data Cảng/Bãi for the lift/drop editors — the create form picks
    // these same rows for its per-container port fields.
    executor.select({
      id: s.ports.id,
      code: s.ports.code,
      name: s.ports.name,
    }).from(s.ports)
      .where(isNull(s.ports.deletedAt))
      .orderBy(asc(s.ports.name), asc(s.ports.id)),
  ]);

  return {
    routes: routes.map((row) => ({ ...row, label: row.name })),
    containerTypes: containerTypes.map((row) => ({
      ...row,
      label: `${row.code} - ${row.name}`,
    })),
    operationalSites: operationalSites.map((row) => ({
      ...row,
      siteType: row.siteType as 'FACTORY' | 'WAREHOUSE',
      label: `${row.code} - ${row.name}`,
    })),
    externalCarriers: externalCarriers.map((row) => ({
      ...row,
      label: row.shortName?.trim() || row.name,
    })),
    carrierVehicles: carrierVehicles.map((row) => ({
      ...row,
      label: row.licensePlate,
    })),
    ports: ports.map((row) => ({
      ...row,
      label: row.name,
    })),
  };
}

export async function loadShipmentRow(
  shipmentId: number,
  actor: AuthUser,
  executor: Executor = db,
) {
  const [row] = await executor.select({
    shipment: s.shipments,
    customerName: CUSTOMER_DISPLAY_NAME,
    routeName: ROUTE_DISPLAY_NAME,
  }).from(s.shipments)
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(s.routes, eq(s.routes.id, s.shipments.routeId))
    .where(and(
      eq(s.shipments.id, shipmentId),
      isNull(s.shipments.deletedAt),
      ne(s.shipments.status, ShipmentStatus.CANCELED),
      // SIL-851 r4: per-lot detail reads stay team-open in BOTH toggle modes
      // (drill-down law, same as assertCusLotVisible) — the workspace drawer
      // opens from a team-widened list row, so the teammate lot must resolve
      // here too; without arm 2 the row-level guard passes and this select
      // 404s 'Không tìm thấy lô hàng CUS.' Cross-team isolation is unchanged
      // (arms 1/3/4 identical). Same executor as the row select (one seam).
      ...(await buildScopeConditions(actor, { includeTeam: true }, executor)),
    ))
    .limit(1);
  if (!row) throw new ApiError(404, 'Không tìm thấy lô hàng CUS.');
  return row;
}

/**
 * SIL-644 (id 749): "đã điều xe" is TWO states, not one. A live trip still
 * in CREATED is an assignment awaiting Phát lệnh — in that window the
 * container's cargo MEASURES (trọng tải / CBM) must stay writable, because
 * the weight is exactly what the price computation at Phát lệnh needs (the
 * missing-weight 409 is the designed backstop there). Once the trip has LEFT
 * CREATED (IN_TRANSIT/COMPLETED) the order is issued and the base
 * `containerFieldAccess` READ_ONLY law stands. Both projections that feed the
 * ledger (the detail editor's container line and the flat list row) ride this
 * override so the affordance and the editor can never disagree.
 */
function withIssuanceWindowFieldAccess(
  line: ShipmentCusWorkspaceContainerLine,
  hasActiveLock: boolean,
  actor: AuthUser,
): ShipmentCusWorkspaceContainerLine {
  if (hasActiveLock || line.tripStatus !== TripStatus.CREATED) return line;
  if (actor.role !== Role.ADMIN && actor.role !== Role.MANAGER
    && actor.role !== Role.CUS && actor.role !== Role.DISPATCHER) return line;
  const reason = 'Đã điều xe nhưng chưa phát lệnh — có thể nhập trọng tải hàng; giá container sẽ được tính khi phát lệnh.';
  return {
    ...line,
    fieldAccess: {
      ...line.fieldAccess,
      cargoWeightKg: { mode: 'DIRECT', reason },
      cargoVolumeCbm: { mode: 'DIRECT', reason },
    },
  };
}

export async function buildWorkspaceDetail(
  row: ShipmentListRow,
  actor: AuthUser,
  executor: Executor = db,
): Promise<ShipmentCusWorkspaceDetail> {
  const support = await loadSupportRows([row.shipment.id], executor);
  const confirmation = await getShipmentFinanceConfirmationSummary(row.shipment.id, executor);
  const summary = buildListItem(row, support, actor, confirmation);
  const selectors = await loadSelectors(row.shipment.customerId, executor);
  const hasActiveLock = support.locksByShipment.get(row.shipment.id) != null;
  const containers = (support.containersByShipment.get(row.shipment.id) ?? [])
    .map((container, index) => withIssuanceWindowFieldAccess(
      buildContainerLine(row, actor, support, container, index + 1),
      hasActiveLock,
      actor,
    ));
  // SIL-945 (KB §3.1.7 / §10.1.4) — the three freight column groups ride the
  // drawer's container lines on the SAME channels and per-container scope the
  // workboard rows use (container rows read their own container's entries; a
  // chung-lô entry lands on the FIRST container row via buildCusFreightGroups'
  // own law). Lazy-channel: a container-less lot (the drawer renders no table)
  // pays for none of the three channel queries.
  const freightGroupsByLine = containers.length === 0
    ? null
    : await loadCusFreightChannel({
      shipmentIds: [row.shipment.id],
      tripIds: [...new Set(containers.map((line) => line.tripId).filter((value): value is number => value != null))],
    }).then((channel) => buildCusFreightGroups(
      containers.map((line) => ({
        shipmentId: row.shipment.id,
        rowId: line.id,
        tripId: line.tripId,
        containerId: line.id,
        isLotLevel: false,
        revFreightManual: null,
      })),
      channel,
    ));
  return {
    summary,
    containers: containers.map((line) => ({ ...line, freightGroups: freightGroupsByLine?.get(line.id) })),
    selectors,
    dataState: {
      hasExplicitDocumentCustody: summary.documentCustody.available,
    },
  };
}

async function buildShipmentPageConditions(
  query: ShipmentCusWorkspaceQuery | ShipmentCusContainerQuery,
  actor: AuthUser,
  searchMode: 'shipment' | 'container',
) {
  const activeLockExists = sql`exists (
    select 1
    from ${s.shipmentAccountingLocks}
    where ${s.shipmentAccountingLocks.shipmentId} = ${s.shipments.id}
      and ${s.shipmentAccountingLocks.releasedAt} is null
  )`;
  const conditions = [
    isNull(s.shipments.deletedAt),
    ne(s.shipments.status, ShipmentStatus.CANCELED),
    // Ticket 18/11 Task 1.2 — default OWN-ONLY for CUS; `team=1` (nút Hiện
    // thông tin lô hàng team) widens to the ACTIVE group. Single-lot loads
    // (loadShipmentRow) stay team-open so drill-down from a team list works.
    ...(await buildScopeConditions(actor, { includeTeam: query.team === 'true' })),
  ];
  const transportDate = searchMode === 'container'
    // SIL-434: per-row-source day — container rows filter on the appointment
    // coalesce, the container-less lot row on the SIL-645 display day its
    // LỊCH TRÌNH cell prints. See workboardRowDaySql.
    ? workboardRowDaySql()
    : s.shipments.expectedDeliveryDate;
  if (searchMode === 'container') {
    const dateArms: SQL[] = [];
    if (query.transportDateFrom) {
      dateArms.push(sql`${transportDate} >= ${query.transportDateFrom}`);
    }
    if (query.transportDateTo) {
      dateArms.push(sql`${transportDate} <= ${query.transportDateTo}`);
    }
    // Card 181026185900 (D.6), completed by cards 211026132257 (lcl-01) and
    // 211026180528 (lan 2), law card 231026000252 with its undated lane
    // SUPERSEDED by SIL-506 (owner ruling 2026-10-26): an active range
    // narrows the board to dated IN-RANGE rows — appointment/EDD day within
    // [from, to]. Undated rows (coalesce NULL — intake skeleton or
    // container-less lot without EDD) match no range and drop while the
    // range is active; clearing the range restores them (this branch is
    // skipped entirely without dateArms). See containerDayTriageCondition.
    if (dateArms.length > 0) {
      conditions.push(containerDayTriageCondition(dateArms));
    }
  } else if (query.transportDateFrom || query.transportDateTo) {
    // Shipment-level (card 261022201006b): the lot's days are the union of
    // its containers' coalesce(appointment VN date, EDD) days; the lot's own
    // expectedDeliveryDate counts only for a container-less lot. The previous
    // unconditional EDD arm surfaced reappointed lots under their OLD day and
    // contradicted the Chi tiết day triage — SIL-588 (khách 29/10) gated that
    // fallback behind "the lot owns no container".
    //
    // SIL-791 (id 917, QA 10/11, KB Ch3 §3.1.5 — supersedes SIL-588 at the
    // LOT level only): a lot with NO day evidence at all (EDD null and no
    // container appointment anywhere) must stay VISIBLE while a range is
    // held — hiding it loses intake-skeleton rows from the operator's board.
    // Dated containers keep the row law (in-range shows, out-range drops),
    // and the Chi tiết container triage (SIL-506) still drops undated
    // containers at row level. See undatedShipmentLaneSql +
    // shipmentTransportDateCondition (the latter stays single-sourced with
    // the dispatch master-plan delivery-date filter, which keeps the
    // SIL-588 law until its own ticket).
    const dateFrom = query.transportDateFrom ?? '0001-01-01';
    const dateTo = query.transportDateTo ?? '9999-12-31';
    conditions.push(or(shipmentTransportDateCondition(dateFrom, dateTo), undatedShipmentLaneSql())!);
  }
  if (query.customerId) {
    conditions.push(eq(s.shipments.customerId, query.customerId));
  }
  // 20260917_12: the ad-hoc list filter — 'true'/'false' narrows to lệnh
  // chạy ngoài / catalog-flow rows; absent means no filtering.
  if (query.isAdHoc !== undefined) {
    conditions.push(eq(s.shipments.isAdHoc, query.isAdHoc === 'true'));
  }
  if (query.direction) {
    conditions.push(eq(s.shipments.tradeDirection, query.direction));
  }
  if (query.searchSuffix) {
    // QA2-005: the record search covers Bill/Booking, mã lô, container, tờ
    // khai (entity rows AND the per-cont attribute — card 261013200312), and
    // the customer name — see cusRecordSearchCondition.
    const searchCondition = cusRecordSearchCondition(query.searchSuffix, searchMode);
    if (searchCondition) conditions.push(searchCondition);
  }
  if (query.bucket === ShipmentCusBucket.LOCKED) {
    // Mirrors deriveCusBucket: an active lock is LOCKED, and so is a
    // driver full-closed (COMPLETED) shipment no one has locked yet —
    // otherwise the badge says "Đã khóa" while only the "Chờ khóa" tab
    // can retrieve the row.
    conditions.push(or(
      activeLockExists,
      eq(s.shipments.status, ShipmentStatus.COMPLETED),
    )!);
  } else if (query.bucket === ShipmentCusBucket.RUNNING) {
    conditions.push(sql`not ${activeLockExists}`);
    conditions.push(inArray(s.shipments.status, [
      ShipmentStatus.DISPATCHED,
      ShipmentStatus.IN_TRANSIT,
    ]));
  } else if (query.bucket === ShipmentCusBucket.PENDING_LOCK) {
    // Driver full-close lands on COMPLETED (LOCKED bucket); the unlocked
    // "Chờ khóa" tab was only for the partial-close PENDING_EXPENSE_APPROVAL
    // state (retired 2026-09-05) and the disabled accountant flow's advances.
    // No live status feeds it now; the bucket stays in the vocabulary until
    // the close-readiness redesign repurposes or removes the tab.
    conditions.push(sql`not ${activeLockExists}`);
    conditions.push(sql`false`);
  } else if (query.bucket === ShipmentCusBucket.NEW) {
    conditions.push(sql`not ${activeLockExists}`);
    conditions.push(sql`${s.shipments.status} not in (${ShipmentStatus.DISPATCHED}, ${ShipmentStatus.IN_TRANSIT}, ${ShipmentStatus.COMPLETED})`);
  }
  // Detail-only completeness triage (SIL-1151, KB Ch.3 §3.4.2): one criterion
  // at container level — the row's own số tờ khai (có = ĐẦY ĐỦ, không =
  // VẪN THIẾU). Every row kind joins the queue when it lacks one; the old
  // FCL-only scoping and the multi-field bits are superseded.
  if (searchMode === 'container' && 'informationStatus' in query && query.informationStatus === 'MISSING') {
    conditions.push(rowDeclarationMissingSql());
  }
  // Detail-only dispatch triage: ASSIGNED = the container line has a planned
  // carrier (the same planned-only identity the rows display); UNASSIGNED is
  // its legacy carrier-absence complement. Both predate the four-state badge
  // vocabulary and stay in the query schema so older links keep filtering.
  // The badge values filter on the derivation itself (the same rank expression that
  // orders the Trạng thái column); AWAITING_VEHICLE is the coalesced rank-0
  // complement — no trip, or a CREATED trip whose ngày đóng/trả exists.
  if (searchMode === 'container' && 'dispatchStatus' in query) {
    // Lot-level rows (card 365) sit outside the container-line triage: their
    // dispatch state derives from the lot's own LCL_SHIPMENT allocation, and
    // the overview endpoint rejects this filter entirely — so there is no
    // cross-surface parity contract here. Any dispatchStatus filter narrows
    // back to real container lines.
    if (query.dispatchStatus) conditions.push(isNotNull(s.shipmentContainers.id));
    if (query.dispatchStatus === 'ASSIGNED') conditions.push(sql`${activeCarrierTypeSql()} is not null`);
    else if (query.dispatchStatus === 'UNASSIGNED') conditions.push(sql`${activeCarrierTypeSql()} is null`);
    else if (query.dispatchStatus === 'AWAITING_VEHICLE') conditions.push(sql`coalesce(${containerDispatchRankSql()}, 0) = 0`);
    else if (query.dispatchStatus) {
      conditions.push(sql`${containerDispatchRankSql()} = ${CONTAINER_DISPATCH_RANKS[query.dispatchStatus]}`);
    }
  }

  return conditions;
}

async function loadShipmentPage(query: ShipmentCusWorkspaceQuery, conditions: SQL[], executor: Executor = db) {
  const offset = (query.page - 1) * query.limit;
  // Explicit `nulls last` keeps empty cells at the bottom in both directions.
  // Cargo rank stays as a secondary key so sorting never scrambles the
  // operational priority queue it shares a page with.
  const sortOrder = query.sortBy
    ? [
        sql`${WORKSPACE_SORT_SQL[query.sortBy]} ${query.sortDir === 'desc' ? sql`desc` : sql`asc`} nulls last`,
        sql`${cargoRankSql()} asc`,
        sql`${s.shipments.id} desc`,
      ]
    : [
        // Operational priority queue before pagination: unscheduled first, then
        // queue-date descending (intake date for unscheduled, expected delivery
        // date otherwise), then cargo rank (Cont 20 → Cont 40 → other Cont →
        // Lẻ → unknown), with createdAt/id as stable final tie-breakers.
        sql`case when ${s.shipments.expectedDeliveryDate} is null then 0 else 1 end`,
        sql`coalesce(${s.shipments.expectedDeliveryDate}, ${s.shipments.createdAt}) desc`,
        cargoRankSql(),
        desc(s.shipments.createdAt),
        desc(s.shipments.id),
      ];
  const [items, totalRows] = await Promise.all([
    executor.select({
      shipment: s.shipments,
      customerName: CUSTOMER_OPERATIONAL_NAME,
      routeName: ROUTE_OPERATIONAL_NAME,
    }).from(s.shipments)
      .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
      .leftJoin(s.routes, eq(s.routes.id, s.shipments.routeId))
      .where(and(...conditions))
      .orderBy(...sortOrder)
      .limit(query.limit)
      .offset(offset),
    executor.select({ value: count() }).from(s.shipments)
      .where(and(...conditions)),
  ]);

  return {
    items,
    total: Number(totalRows[0]?.value ?? 0),
  };
}

async function loadActorScopedCustomerOptions(actor: AuthUser, executor: Executor = db) {
  // GIỮ NGUYÊN hành vi CUS (mọi khách có lô) — picker này nuôi Tạo lô /
  // bộ lọc bảng container; scoping theo nhóm chỉ áp cho DỮ LIỆU lô, không
  // áp cho danh mục khách (cùng tinh thần /config/customers đã đủ khách).
  // Portal actors giữ customer-link scope qua helper riêng.
  const conditions = [
    isNull(s.shipments.deletedAt),
    ne(s.shipments.status, ShipmentStatus.CANCELED),
    isNull(s.customers.deletedAt),
    ...portalCustomerScopeConditions(actor),
  ];
  return executor.selectDistinct({
    id: s.customers.id,
    name: CUSTOMER_OPERATIONAL_NAME,
  }).from(s.shipments)
    .innerJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .where(and(...conditions))
    .orderBy(asc(CUSTOMER_OPERATIONAL_NAME), asc(s.customers.id));
}

export async function listCusShipmentWorkspace(
  query: ShipmentCusWorkspaceQuery,
  actor: AuthUser,
): Promise<ShipmentCusWorkspaceListResponse> {
  const conditions = await buildShipmentPageConditions(query, actor, 'shipment');
  // Card 081026093520: the page, its `total`, and the status-tab counts read
  // one REPEATABLE READ snapshot (the container list's precedent), so the tab
  // numerals can never disagree with the list behind them. The counts are
  // FULL-set over these conditions (the client-side status lens excluded,
  // exactly like `total`), replacing the page-scoped `pageSummary` whose
  // per-page figures could never read as one scale beside that total.
  const [{ items, total }, statusCounts] = await db.transaction((tx) => Promise.all([
    loadShipmentPage(query, conditions, tx),
    loadCusShipmentStatusCounts(conditions, tx),
  ]), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  const support = await loadSupportRows(items.map((row) => row.shipment.id));
  const confirmations = await getShipmentFinanceConfirmationSummaries(
    items.map((row) => row.shipment.id),
  );
  const dateRange = (query.transportDateFrom || query.transportDateTo)
    ? { dateFrom: query.transportDateFrom, dateTo: query.transportDateTo }
    : undefined;
  const projectedItems = items.map((row) => buildListItem(
    row,
    support,
    actor,
    confirmations.get(row.shipment.id)!,
    dateRange,
  ));

  return {
    page: query.page,
    limit: query.limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    statusCounts,
    items: projectedItems,
  };
}

export async function getCusShipmentWorkspaceDetail(
  shipmentId: number,
  actor: AuthUser,
): Promise<ShipmentCusWorkspaceDetail> {
  const row = await loadShipmentRow(shipmentId, actor);
  return buildWorkspaceDetail(row, actor);
}

/**
 * Lot-level flat row (card 365): the ONE row a container-less LCL lot gets on
 * the container workboard, so the Chi Tiết list agrees with the Tổng quan
 * list. LCL lots are forbidden from owning containers, so there is no
 * container line to project — container-scoped cells are read-only and the
 * lot's own data (identity, docs, schedule, lot-level allocation) carries the
 * row. Identity is `-shipmentId` (see shipmentCusContainerFlatRowSchema).
 */
/**
 * Card 261022093846 (Zalo khách 22/10): a containerless LCL lot has NO
 * nâng/hạ concept — its two real operating points are Điểm đóng hàng and
 * Điểm trả hàng, resolved from the LOT's own intake data. Same direction
 * rule as the one frontend display rule (`resolveLiftDropPoints`, user
 * directive 2026-10-17): IMPORT đóng tại kho (CFS/cảng), trả tại nhà máy;
 * EXPORT reverses. The stored free-text pair (`pickup_location` /
 * `delivery_location`) backs up a half whose catalog site was never picked.
 * Pure so the workboard's lot rows and the unit test share ONE rule.
 */
export function lotLiftDropPoints(input: {
  tradeDirection: 'IMPORT' | 'EXPORT' | null;
  warehouseSiteName: string | null;
  factoryName: string | null;
  pickupLocation: string | null;
  deliveryLocation: string | null;
}): { lift: string | null; drop: string | null } {
  const exportLot = input.tradeDirection === 'EXPORT';
  return {
    lift: (exportLot ? input.factoryName : input.warehouseSiteName) ?? input.pickupLocation,
    drop: (exportLot ? input.warehouseSiteName : input.factoryName) ?? input.deliveryLocation,
  };
}

function buildLotFlatRow(
  row: ShipmentListRow,
  actor: AuthUser,
  support: WorkspaceSupport,
  /** SIL-548 (id 615) — the lot's SAVED manual rev price (§4.1 field 2),
   *  loaded per page by the caller over the settlement money channel. */
  revFreightManual: number | null,
  /** SIL-1166 — live member counts of the page's merge groups (soft-deleted
   *  members excluded), loaded once per page by the caller. */
  groupSizes: { cost: ReadonlyMap<string, number>; rev: ReadonlyMap<string, number> },
): ShipmentCusContainerFlatRow {
  const activeLock = support.locksByShipment.get(row.shipment.id) ?? null;
  const shipmentEditable = actor.role === Role.CUS && activeLock == null;
  // The lot's own allocation (LCL_SHIPMENT fulfillment, no container) — the
  // same planned-only identity the overview's carrier chips read.
  const lotAssignment = support.assignmentsByShipment.get(row.shipment.id) ?? null;
  const identity = currentAssignmentIdentity(lotAssignment);
  const dispatchStatus: ShipmentCusContainerFlatRow['dispatchStatus'] = lotAssignment?.tripStatus === 'COMPLETED'
    ? 'COMPLETED'
    : lotAssignment?.tripStatus === 'IN_TRANSIT'
      ? 'IN_TRANSIT'
      : lotAssignment?.tripStatus === 'CREATED'
        ? 'CREATED'
        : identity.plateNumber != null
          ? 'PLANNED'
          : 'AWAITING_VEHICLE';
  const shipmentFactoryName = factoryLabelFromSnapshot(
    row.shipment.factoryNameSnapshot,
    row.shipment.operationalSiteId,
    row.shipment.operationalSiteId != null
      ? support.factoryNameBySiteId.get(row.shipment.operationalSiteId)?.shortName
      : null,
  );
  // Card 261022093846: the lot's two operating points come from the LOT's own
  // intake data (kho CFS site + nhà máy, direction-swapped), never from the
  // per-container port pair an LCL lot cannot own. The legacy PORT-typed
  // assignment snapshot stays the last-resort display for a pre-catalog lot
  // whose intake fields never filled — readPortSnapshot only ever answers a
  // PORT site, so a CFS warehouse snapshot cannot masquerade as one here.
  const lotPoints = lotLiftDropPoints({
    tradeDirection: row.shipment.tradeDirection ?? null,
    warehouseSiteName: row.shipment.pickupWarehouseSiteId != null
      ? support.factoryNameBySiteId.get(row.shipment.pickupWarehouseSiteId)?.shortName ?? null
      : null,
    factoryName: shipmentFactoryName ?? trimOrNull(row.shipment.factoryName),
    pickupLocation: trimOrNull(row.shipment.pickupLocation),
    deliveryLocation: trimOrNull(row.shipment.deliveryLocation),
  });
  const legacyLiftSite = resolveLiftSite(support, null, lotAssignment);
  const legacyDropoffSite = resolveDropoffSite(support, null, lotAssignment);
  const readOnly = { mode: 'READ_ONLY' as const, reason: 'Lô hàng lẻ không có dòng container; hãy thao tác trên Tổng quan lô hàng.' };
  // SIL-1151 (KB Ch.3 §3.4.2) — the lot row's own số tờ khai is the lot-level
  // declaration entity number, the same value the wire's declarationNumber
  // field prints.
  const lotDeclarationNumber = support.declarationByShipment.get(row.shipment.id)?.declarationNumber ?? null;
  const missingFields = declarationMissingFields(lotDeclarationNumber);
  return {
    id: -row.shipment.id,
    isLotLevel: true,
    shipmentId: row.shipment.id,
    shipmentVersion: row.shipment.version,
    ordinal: 1,
    customerId: row.shipment.customerId,
    isAdHoc: row.shipment.isAdHoc,
    customerName: row.customerName,
    // Ticket 18/11 Task 1.2 — the lot's creator rides the flat row like the
    // overview summary (team mode prints the owner per lot row).
    creatorName: support.creatorByShipment.get(row.shipment.id)?.fullName ?? null,
    creatorCode: support.creatorByShipment.get(row.shipment.id)?.username ?? null,
    factoryName: shipmentFactoryName ?? trimOrNull(row.shipment.factoryName),
    routeName: row.routeName,
    billOrBookNumber: billOrBookNumberFor(row.shipment.tradeDirection, row.shipment.blNumber, row.shipment.bookingRef),
    declarationNumber: lotDeclarationNumber,
    shippingLineName: trimOrNull(row.shipment.shippingLineName),
    isCombined: row.shipment.isCombined,
    classification: lotAssignment?.dispatchClassification ?? 'LCL',
    direction: (row.shipment.tradeDirection ?? (row.shipment.blNumber ? 'IMPORT' : (row.shipment.bookingRef ? 'EXPORT' : null))) as 'IMPORT' | 'EXPORT' | null,
    containerNumber: null,
    containerTypeLabel: null,
    dispatchStatus,
    carrierName: identity.carrierName,
    carrierType: identity.carrierType,
    // SIL-592 (id 692) — the staff-close gating triple rides the flat row so
    // the CUS workboard can render "Hoàn thành" for live external trips from
    // the list wire (container rows carry the twin fields from the line).
    tripId: lotAssignment?.tripId ?? null,
    tripStatus: (lotAssignment?.tripStatus as TripStatus | null) ?? null,
    tripDepartureDate: lotAssignment?.tripDepartureDate ?? null,
    // KB spec/2 §2.2.5 — the lot row carries the carrier payment-term reason
    // (read-time support map) so its status cell can explain an undetermined
    // hạn thanh toán like a container row does.
    paymentTermWarning: lotAssignment?.tripCarrierType === 'EXTERNAL' && lotAssignment.tripExternalCarrierId != null
      ? support.paymentTermWarningByCarrierId.get(lotAssignment.tripExternalCarrierId) ?? null
      : null,
    plateNumber: identity.plateNumber,
    // SIL-1508 (DIS-09) — flat-row driver-contact readback (live trip else
    // planned): the PHÂN XE cell prints the pair beside carrier + plate.
    externalDriverName: identity.externalDriverName,
    externalDriverPhone: identity.externalDriverPhone,
    // Card 161026232339 — the FB-092/093 group truck + the two billing classes
    // the settlement strip already prints. The Điều vận assignment's planned
    // plate stays `plateNumber`; these two are the LOT's own billing identity.
    actualTruckNo: trimOrNull(row.shipment.actualTruckNo),
    billingTruckNo: trimOrNull(row.shipment.billingTruckNo),
    // SIL-547 (spec 23/10 §2/§4.2) — the lot's CUS rev group rides the row so
    // Chi tiết lô hàng runs the same [Gộp hàng] flow as Chi phí - Quyết toán:
    // ungrouped lots (null) are the mergeable picks; grouped lots render their
    // tags and are refused by the merge.
    revGroupId: row.shipment.revGroupId ?? null,
    // SIL-1166 — the PHÂN LOẠI "Ghép (k/N)" tag's group position + live
    // member count; both dimensions ride the row (cost leads, rev when
    // rev-only — the W3A precedence the master-plan chip runs).
    revGroupOrder: row.shipment.revGroupOrder ?? null,
    revGroupMemberCount: row.shipment.revGroupId != null ? groupSizes.rev.get(row.shipment.revGroupId) ?? null : null,
    // SIL-548 (id 615, QA fail round 3) — the ĐV COST group rides the row
    // too: «lô đã ghép» (bất kỳ chiều nào) must open the per-lot cước thu
    // editor LOCKED (owner law, spec §4.1 point 3).
    costGroupId: row.shipment.costGroupId ?? null,
    costGroupOrder: row.shipment.costGroupOrder ?? null,
    costGroupMemberCount: row.shipment.costGroupId != null ? groupSizes.cost.get(row.shipment.costGroupId) ?? null : null,
    revVehicleClassCode: row.shipment.revVehicleClassId != null
      ? support.vehicleClassCodeById.get(row.shipment.revVehicleClassId) ?? null
      : null,
    costVehicleClassCode: row.shipment.costVehicleClassId != null
      ? support.vehicleClassCodeById.get(row.shipment.costVehicleClassId) ?? null
      : null,
    // The editor's reopen-prefill law: the price field seeds from what CUS
    // SAVED (null = auto-trace → the blank "Bỏ trống = tự tra" state).
    revFreightManual,
    liftSite: lotPoints.lift ?? legacyLiftSite?.name ?? null,
    dropoffSite: lotPoints.drop ?? legacyDropoffSite?.name ?? null,
    // Mirrors the container rows' LCL branch: the lot's schedule IS its
    // expectedDeliveryDate (the overview reads the same date).
    transportDate: row.shipment.expectedDeliveryDate,
    closingAt: row.shipment.closingAt?.toISOString() ?? null,
    plannedReturnAt: row.shipment.plannedReturnAt?.toISOString() ?? null,
    // SIL-645 (id 750): the ledger lot cell used to print only the date-only
    // EDD and dropped the lot's real giờ. Surface the same derived instant
    // the overview list renders (SIL-610 law — the lot's live trip "Giờ
    // chạy", constrained to the EDD's ICT day; stored instants above always
    // win, nothing is persisted). The support map is already loaded for this
    // read — no new query.
    derivedScheduleAt: deriveLegacyScheduleInstant(
      row.shipment.cargoMode,
      row.shipment.expectedDeliveryDate,
      row.shipment.closingAt,
      row.shipment.plannedReturnAt,
      support.tripsByShipment.get(row.shipment.id) ?? [],
    ),
    customerAppointmentAt: null,
    customerNotes: row.shipment.customerNotes,
    operationalNotes: row.shipment.operationalNotes,
    // SIL-547 — the LOT's own cargo measures feed the selection bar's
    // «Tổng X tấn | Y CBM» clause exactly like the debit wire's cargo fields;
    // the container rows' raw stays per-container.
    raw: {
      containerNumber: null,
      containerTypeId: null,
      cargoWeightKg: row.shipment.cargoWeightKg ?? null,
      cargoVolumeCbm: row.shipment.cargoVolumeCbm ?? null,
    },
    fieldAccess: {
      operationalSiteId: readOnly,
      containerNumber: readOnly,
      containerTypeId: readOnly,
      cargoWeightKg: readOnly,
      cargoVolumeCbm: readOnly,
      routeId: readOnly,
      liftSiteId: readOnly,
      dropoffSiteId: readOnly,
    },
    shipmentFieldAccess: shipmentFieldAccess(row.shipment, actor, activeLock != null, false, support.costLockedByShipment.has(row.shipment.id)),
    // SIL-1151 (KB Ch.3 §3.4.2) — the same per-row law as the container rows:
    // the lot row's own số tờ khai (the lot-level declaration entity) decides
    // the status (có = ĐẦY ĐỦ, không = VẪN THIẾU); nothing else does.
    informationStatus: missingFields.length > 0 ? 'MISSING' : 'COMPLETE',
    missingFields,
    shipmentScheduleEditable: shipmentEditable,
    shipmentNotesEditable: shipmentEditable,
    carrierEditable: false,
    plateEditable: false,
    liftSiteEditable: false,
    dropoffSiteEditable: false,
    routeEditable: false,
    customerAppointmentEditable: false,
    scheduleEditable: false,
  };
}

/**
 * Container-flat projection across all in-scope shipments: one row per
 * container, carrying shipment context (customer, factory, bill/booking)
 * plus the per-container operational fields, plus ONE lot-level row per
 * container-less LCL lot (card 365) so this list agrees with the Tổng quan
 * list. Pagination counts rows via loadShipmentPage's filters, then flattens
 * each shipment's containers. The projection carries only the scheduling
 * permission needed to decide whether to offer inline editing; current
 * selectors and versions stay authoritative in the lazily-loaded workspace
 * detail.
 */
export async function listCusShipmentContainers(
  query: ShipmentCusContainerQuery,
  actor: AuthUser,
): Promise<ShipmentCusContainerFlatResponse> {
  const conditions = await buildShipmentPageConditions(query, actor, 'container');
  const offset = (query.page - 1) * query.limit;
  // Explicit `nulls last` keeps empty cells at the bottom in both directions
  // (Postgres would otherwise float NULLs first on desc). Cargo rank + id stay
  // as secondary keys so one shipment's containers still cluster in place.
  const sortOrder = query.sortBy
    ? [
        sql`${CONTAINER_SORT_SQL[query.sortBy]} ${query.sortDir === 'desc' ? sql`desc` : sql`asc`} nulls last`,
        sql`${cargoRankSql()} asc`,
        sql`${s.shipmentContainers.id} asc`,
      ]
    : [
        asc(sql`case when ${containerTransportDateSql()} is null then 0 else 1 end`),
        sql`coalesce(${containerTransportDateSql()}, ${s.shipments.createdAt}) desc`,
        cargoRankSql(),
        desc(s.shipments.createdAt),
        asc(s.shipmentContainers.id),
      ];
  // Page rows, total count, and customer options run in one read-only
  // REPEATABLE READ transaction so all three see the same snapshot — a
  // container deleted between the page query and the support load can no
  // longer produce a silently dropped row (`if (!container) continue`).
  //
  // Row source (card 365): shipments LEFT JOIN containers, keeping every real
  // container row AND one lot-level row per container-less LCL lot. The old
  // FROM shipment_containers INNER JOIN shipments dropped every LCL lot —
  // LCL is forbidden from owning containers, so the overview showed the lot
  // while this board could never render it. FCL (and legacy null cargoMode)
  // lots without containers stay excluded, exactly as before.
  const rowSource = or(isNotNull(s.shipmentContainers.id), eq(s.shipments.cargoMode, CARGO_MODE.LCL))!;
  const [selectedContainers, totalRows, customerOptions] = await db.transaction(async (tx) => {
    const [containers, totals, options] = await Promise.all([
      tx.select({
        shipment: s.shipments,
        customerName: CUSTOMER_DISPLAY_NAME,
        routeName: ROUTE_DISPLAY_NAME,
        containerId: sql<number | null>`${s.shipmentContainers.id}`,
      }).from(s.shipments)
        .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.shipmentId, s.shipments.id))
        .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
        .leftJoin(s.routes, eq(s.routes.id, sql<number>`coalesce(${s.shipmentContainers.routeId}, ${s.shipments.routeId})`))
        .leftJoin(liftPort, eq(liftPort.id, s.shipmentContainers.pickupPortId))
        .where(and(...conditions, rowSource))
        .orderBy(...sortOrder)
        .limit(query.limit)
        .offset(offset),
      tx.select({ value: count() }).from(s.shipments)
        .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.shipmentId, s.shipments.id))
        .where(and(...conditions, rowSource)),
      loadActorScopedCustomerOptions(actor, tx),
    ]);
    return [containers, totals, options] as const;
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  const total = Number(totalRows[0]?.value ?? 0);
  const shipmentIds = [...new Set(selectedContainers.map((row) => row.shipment.id))];
  const support = await loadSupportRows(shipmentIds);
  // SIL-548 (id 615) — the lot rows' SAVED manual rev price over the SAME
  // money channel the settlement boards print (the editor's reopen-prefill
  // law). Loaded here, NOT in loadSupportRows: the overview board never
  // renders the per-lot editor and must not pay for the channel queries.
  const revManualByShipment = await loadRevManualPriceByLot(
    db,
    selectedContainers
      .filter((selected) => selected.containerId == null)
      .map((selected) => ({
        id: selected.shipment.id,
        revGroupId: selected.shipment.revGroupId ?? null,
        revGroupOrder: selected.shipment.revGroupOrder ?? null,
        cargoMode: selected.shipment.cargoMode ?? null,
      })),
  );
  // SIL-1166 — the PHÂN LOẠI "Ghép (k/N)" tag's N: one grouped live-member
  // count per merge dimension over the page's group ids (soft-deleted
  // members keep the id but drop out of the count — same law the plan rows
  // read).
  const costGroupIds = [...new Set(
    selectedContainers.map((selected) => selected.shipment.costGroupId).filter((id): id is string => id != null),
  )];
  const revGroupIds = [...new Set(
    selectedContainers.map((selected) => selected.shipment.revGroupId).filter((id): id is string => id != null),
  )];
  const costGroupSizes = new Map(costGroupIds.length === 0 ? [] : await db.select({
    groupId: s.shipments.costGroupId,
    memberCount: sql<number>`count(*)`,
  }).from(s.shipments)
    .where(and(inArray(s.shipments.costGroupId, costGroupIds), isNull(s.shipments.deletedAt)))
    .groupBy(s.shipments.costGroupId)
    .then((rows) => rows.map((row) => [row.groupId!, Number(row.memberCount)] as const)));
  const revGroupSizes = new Map(revGroupIds.length === 0 ? [] : await db.select({
    groupId: s.shipments.revGroupId,
    memberCount: sql<number>`count(*)`,
  }).from(s.shipments)
    .where(and(inArray(s.shipments.revGroupId, revGroupIds), isNull(s.shipments.deletedAt)))
    .groupBy(s.shipments.revGroupId)
    .then((rows) => rows.map((row) => [row.groupId!, Number(row.memberCount)] as const)));
  const groupSizes = { cost: costGroupSizes, rev: revGroupSizes };
  const flatRows: ShipmentCusContainerFlatRow[] = [];
  for (const selected of selectedContainers) {
    const row: ShipmentListRow = selected;
    if (selected.containerId == null) {
      // Lot-level row: the LCL lot itself (never has container rows).
      flatRows.push(buildLotFlatRow(row, actor, support, revManualByShipment.get(row.shipment.id) ?? null, groupSizes));
      continue;
    }
    const containers = support.containersByShipment.get(row.shipment.id) ?? [];
    const containerIndex = containers.findIndex((container) => container.id === selected.containerId);
    const container = containers[containerIndex];
    if (!container) continue;
    const line = withIssuanceWindowFieldAccess(
      buildContainerLine(row, actor, support, container, containerIndex + 1),
      support.locksByShipment.get(row.shipment.id) != null,
      actor,
    );
    const shipmentEditable = actor.role === Role.CUS
      && support.locksByShipment.get(row.shipment.id) == null;
    // SIL-1151 (KB Ch.3 §3.4.2): the row's own số tờ khai is the status's one
    // criterion (sibling and lot-level numbers never move it).
    const missingFields = declarationMissingFields(container.declarationNumber);
    // Container-level factory takes precedence over shipment-level (SILVER L1).
    // Resolved as locals — the same shape cus-workspace-builders uses — because
    // nesting both lookups inline made the compiler read the whole chain as
    // always nullish. SIL-1091 (K3.103): the frozen snapshot leads its live
    // join — a master-data rename never leaks into a running ledger row.
    const containerFactoryName = factoryLabelFromSnapshot(
      container.factoryNameSnapshot,
      container.operationalSiteId,
      container.operationalSiteId != null
        ? support.factoryNameBySiteId.get(container.operationalSiteId)?.shortName
        : null,
    );
    const shipmentFactoryName = factoryLabelFromSnapshot(
      row.shipment.factoryNameSnapshot,
      row.shipment.operationalSiteId,
      row.shipment.operationalSiteId != null
        ? support.factoryNameBySiteId.get(row.shipment.operationalSiteId)?.shortName
        : null,
    );
    const containerAssignment = support.assignmentsByContainer.get(container.id) ?? null;
    flatRows.push({
      id: line.id,
      shipmentId: row.shipment.id,
      shipmentVersion: row.shipment.version,
      ordinal: line.ordinal,
      customerId: row.shipment.customerId,
      isAdHoc: row.shipment.isAdHoc,
      customerName: row.customerName,
      // Ticket 18/11 Task 1.2 — the lot's creator rides container rows too,
      // so team mode prints the owner on every ledger row.
      creatorName: support.creatorByShipment.get(row.shipment.id)?.fullName ?? null,
      creatorCode: support.creatorByShipment.get(row.shipment.id)?.username ?? null,
      factoryName: containerFactoryName ?? shipmentFactoryName ?? trimOrNull(row.shipment.factoryName),
      routeName: line.routeName,
      billOrBookNumber: billOrBookNumberFor(row.shipment.tradeDirection, row.shipment.blNumber, row.shipment.bookingRef),
      // Card 261013200312: the container's OWN tờ khai number (per-cont entry;
      // copy repeats it across the lot's containers). The lot-level entity
      // number stays on the LCL lot row below — LCL never owns containers.
      declarationNumber: line.declarationNumber,
      shippingLineName: trimOrNull(row.shipment.shippingLineName) ?? trimOrNull(container.shippingLineName),
      isCombined: row.shipment.isCombined,
      // SIL-1020 round 27 (K3.40) — the ACTIVE pair is the live authority
      // here too: the container spec cell derives Kẹp/Kết hợp from the pair
      // kind whenever one rides the leg, even when the stored fulfillment
      // stamp lagged the pair write (pre-fix pairs, deployment skew). Lẻ
      // rows (LCL/LCL_PICKUP) never inherit the clamp law.
      classification: classificationWithActivePair(
        containerAssignment?.dispatchClassification,
        containerAssignment?.pairStatus === 'ACTIVE' ? containerAssignment?.pairKind : null,
      )
        ?? (row.shipment.cargoMode === CARGO_MODE.LCL ? 'LCL' : (row.shipment.isCombined ? 'COMBINED' : 'SINGLE')),
      direction: (row.shipment.tradeDirection ?? (row.shipment.blNumber ? 'IMPORT' : (row.shipment.bookingRef ? 'EXPORT' : null))) as 'IMPORT' | 'EXPORT' | null,
      containerNumber: line.containerNumber,
      containerTypeLabel: line.containerTypeLabel,
      dispatchStatus: line.dispatchStatus,
      carrierName: line.carrierName,
      carrierType: line.carrierType,
      // SIL-592 (id 692) — staff-close gating triple, same law as the lot rows.
      tripId: line.tripId,
      tripStatus: line.tripStatus,
      tripDepartureDate: line.tripDepartureDate,
      // KB spec/2 §2.2.5 — the line's carrier payment-term reason rides the
      // flat row so the status cell explains an undetermined hạn thanh toán.
      paymentTermWarning: line.paymentTermWarning,
      plateNumber: line.plateNumber,
      // SIL-1508 (DIS-09) — same driver-contact readback the lot rows carry,
      // so the flat schema stays one shape.
      externalDriverName: line.externalDriverName,
      externalDriverPhone: line.externalDriverPhone,
      // Card 161026232339: same fields the lot rows carry, so the flat
      // schema stays one shape. FCL containers never bill into an LCL group —
      // these read null and the ledger keeps rendering FCL rows unchanged.
      actualTruckNo: trimOrNull(row.shipment.actualTruckNo),
      billingTruckNo: trimOrNull(row.shipment.billingTruckNo),
      // SIL-547: a container line never belongs to a CUS rev group — null keeps
      // the shape uniform while the lot-level rows carry the real id.
      revGroupId: null,
      // SIL-1166: same uniform-shape law for the group position/count —
      // a container line never joins a merge group.
      revGroupOrder: null,
      revGroupMemberCount: null,
      // SIL-548 (id 615): same uniform-shape law for the ĐV cost group and
      // the saved manual rev price — a container line owns neither.
      costGroupId: null,
      costGroupOrder: null,
      costGroupMemberCount: null,
      revVehicleClassCode: row.shipment.revVehicleClassId != null
        ? support.vehicleClassCodeById.get(row.shipment.revVehicleClassId) ?? null
        : null,
      costVehicleClassCode: row.shipment.costVehicleClassId != null
        ? support.vehicleClassCodeById.get(row.shipment.costVehicleClassId) ?? null
        : null,
      revFreightManual: null,
      liftSite: line.liftSite,
      dropoffSite: line.dropoffSite,
      transportDate: row.shipment.cargoMode === CARGO_MODE.FCL
        ? (container.customerAppointmentAt ? localDateInBusinessZone(container.customerAppointmentAt) : null)
        : row.shipment.expectedDeliveryDate,
      closingAt: row.shipment.closingAt?.toISOString() ?? null,
      plannedReturnAt: row.shipment.plannedReturnAt?.toISOString() ?? null,
      customerAppointmentAt: line.customerAppointmentAt,
      customerNotes: trimOrNull(row.shipment.customerNotes),
      operationalNotes: trimOrNull(row.shipment.operationalNotes),
      raw: line.raw,
      fieldAccess: {
        operationalSiteId: line.fieldAccess.operationalSiteId,
        containerNumber: line.fieldAccess.containerNumber,
        containerTypeId: line.fieldAccess.containerTypeId,
        cargoWeightKg: line.fieldAccess.cargoWeightKg,
        cargoVolumeCbm: line.fieldAccess.cargoVolumeCbm,
        routeId: line.fieldAccess.routeId,
        liftSiteId: line.fieldAccess.liftSiteId,
        dropoffSiteId: line.fieldAccess.dropoffSiteId,
      },
      shipmentFieldAccess: shipmentFieldAccess(
        row.shipment,
        actor,
        support.locksByShipment.get(row.shipment.id) != null,
        containers.length > 0,
        support.costLockedByShipment.has(row.shipment.id),
      ),
      informationStatus: missingFields.length > 0 ? 'MISSING' : 'COMPLETE',
      missingFields,
      shipmentScheduleEditable: shipmentEditable,
      shipmentNotesEditable: shipmentEditable,
      carrierEditable: line.permissions.carrierEditable,
      plateEditable: line.permissions.plateEditable,
      liftSiteEditable: line.permissions.liftSiteEditable,
      dropoffSiteEditable: line.permissions.dropoffSiteEditable,
      routeEditable: line.permissions.routeEditable,
      customerAppointmentEditable: line.permissions.customerAppointmentEditable,
      scheduleEditable: line.permissions.liftSiteEditable
        || line.permissions.dropoffSiteEditable
        || line.permissions.customerAppointmentEditable,
    });
  }
  // SIL-945 (KB §3.1.7 / §10.1.4) — the three freight column groups ride the
  // page wire. Loaded AFTER the rows so a page with no money never pays for
  // the three channel queries (same lazy-channel law as the rev manual read).
  const freightTripIds = [...new Set(flatRows.map((row) => row.tripId).filter((value): value is number => value != null))];
  const freightChannel = await loadCusFreightChannel({ shipmentIds, tripIds: freightTripIds });
  const freightGroupsByRow = buildCusFreightGroups(
    flatRows.map((row) => ({
      shipmentId: row.shipmentId,
      rowId: row.id,
      tripId: row.tripId,
      containerId: row.isLotLevel === true ? null : row.id,
      isLotLevel: row.isLotLevel === true,
      revFreightManual: row.revFreightManual ?? null,
    })),
    freightChannel,
  );
  for (const row of flatRows) {
    row.freightGroups = freightGroupsByRow.get(row.id);
  }
  return {
    page: query.page,
    limit: query.limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    filterOptions: { customers: customerOptions },
    items: flatRows,
  };
}
