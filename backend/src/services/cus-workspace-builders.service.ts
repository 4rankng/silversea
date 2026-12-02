/**
 * CUS workspace row builders — operational summary, list-item, and container
 * line/missing-field builders that turn loaded rows into workspace DTOs.
 * Moved verbatim from cus-shipment-workspace-reads.service.ts (main file
 * keeps the query readers). Type-only imports from the main file keep the
 * module graph runtime-acyclic: main → builders → {sql, mapping}.
 */
import {
  Role, ShipmentCusBucket, ShipmentStatus, canonicalShipmentStatus,
  SHIPMENT_CUS_BUCKET_LABELS, SHIPMENT_DOCUMENT_CUSTODY_LABELS,
  SHIPMENT_CUS_MISSING_FIELD_LABELS, localDateInBusinessZone,
  effectiveLotContainerCount,
  ShipmentDocumentCustody,
  TripStatus,
  type ShipmentCusWorkspaceListItem,
  type ShipmentCusWorkspaceContainerLine,
  type ShipmentCusWorkspaceFieldAccess,
  type ShipmentCusMissingField,
} from '@tingting/shared';

import { CARGO_MODE } from '../db/schema';
import {
  trimOrNull, businessDateNow, sumMoney, sumDecimal, toNumber,
  effectiveBillingLineAmount, billOrBookNumberFor,
  deriveLegacyScheduleInstant,
} from './cus-workspace-mapping.service';
import { getShipmentFinanceConfirmationSummary } from './shipment-accounting-lock.service';
import { factoryLabelFromSnapshot } from './shipment-lifecycle-shared.service';
import { buildShipmentDocumentSetSummary } from './shipment-document-set.service';
import { filterContainersByDateRange } from './container-date-filter';
import type { AuthUser } from '../middleware/auth';
import type { AssignmentRow, ContainerRow, ShipmentListRow, ShipmentRow, WorkspaceSupport } from './cus-shipment-workspace-reads.service';

/**
 * Current-assignment identity: the planned allocation (the dispatch plan's
 * own fields) is the ONLY carrier-identity source for the CUS workspace,
 * mirroring dispatch-planning-detail-plan.service. Trip resources are
 * execution records — they feed status only and never present a carrier or
 * vehicle as current — so a stale, historical, or canceled trip can no longer
 * disagree with the dispatch plan's "Chưa phân nhà xe, CUS sẽ bổ sung".
 * (Supersedes the 2026-09-08 executed-plate-wins wording decision: unifying
 * the two workspaces on one source outranks execution-first display, and the
 * badge, counter, and Phân xe column still cannot disagree — they now all
 * derive from the same planned value.)
 */
/**
 * The planned-allocation fields the carrier identity derives from. The row
 * projection passes full AssignmentRow; the status census (card 081026093520)
 * passes the same fields off trimmed fulfillment rows — both feed THIS
 * derivation, so a tab count can never disagree with the row it sizes.
 */
export type AssignmentPlannedIdentity = Pick<AssignmentRow,
  | 'plannedCarrierType'
  | 'plannedExternalCarrierId'
  | 'plannedExternalCarrierVehicleId'
  | 'plannedVehiclePlateNumber'
  | 'plannedCarrierShortName'
  | 'tripCarrierType'
  | 'tripStatus'
  | 'tripExternalPlateNumber'
  | 'plannedCarrierName'
  // SIL-1508 (DIS-09) — external driver contact joins the identity (optional:
  // the status census feeds trimmed rows that predate the fields).
> & Partial<Pick<AssignmentRow,
  | 'plannedExternalDriverName'
  | 'plannedExternalDriverPhone'
  | 'tripExternalDriverName'
  | 'tripExternalDriverPhone'
>>;

function currentAssignmentIdentity(assignment?: AssignmentPlannedIdentity | null): {
  carrierType: 'OWN' | 'EXTERNAL' | null;
  externalCarrierId: number | null;
  externalCarrierVehicleId: number | null;
  carrierName: string | null;
  plateNumber: string | null;
  /** SIL-1508 (DIS-09) — external driver contact: the live trip's contact
   *  else the planned one (the plate's read-through law), so the CUS detail
   *  surfaces show — and the vehicle editor reseeds — exactly what a save
   *  stored next to the plate. */
  externalDriverName: string | null;
  externalDriverPhone: string | null;
} {
  const carrierType = (assignment?.plannedCarrierType as 'OWN' | 'EXTERNAL' | null) ?? null;
  // SIL-714 read-through — a live EXTERNAL trip's actual plate (filled via
  // Cập nhật biển số on trip_carrier_info) outranks the plan's planned plate:
  // the plan never receives a plate write while the trip runs, so without
  // this the PHÂN XE cell would keep its "CUS sẽ bổ sung" badge after the
  // fill. The statuses mirror the staff-close live-trip law.
  const liveTripPlate = assignment?.tripCarrierType === 'EXTERNAL'
    && (assignment?.tripStatus === 'CREATED' || assignment?.tripStatus === 'IN_TRANSIT')
    ? trimOrNull(assignment?.tripExternalPlateNumber)
    : null;
  const liveExternalTrip = assignment?.tripCarrierType === 'EXTERNAL'
    && (assignment?.tripStatus === 'CREATED' || assignment?.tripStatus === 'IN_TRANSIT');
  return {
    carrierType,
    externalCarrierId: assignment?.plannedExternalCarrierId ?? null,
    externalCarrierVehicleId: assignment?.plannedExternalCarrierVehicleId ?? null,
    carrierName: carrierType == null
      ? null
      : carrierType === 'OWN'
        ? 'SilverSea'
        : (assignment?.plannedCarrierShortName?.trim() || assignment?.plannedCarrierName) ?? null,
    plateNumber: liveTripPlate ?? trimOrNull(assignment?.plannedVehiclePlateNumber),
    externalDriverName: (liveExternalTrip ? trimOrNull(assignment?.tripExternalDriverName) : null)
      ?? trimOrNull(assignment?.plannedExternalDriverName),
    externalDriverPhone: (liveExternalTrip ? trimOrNull(assignment?.tripExternalDriverPhone) : null)
      ?? trimOrNull(assignment?.plannedExternalDriverPhone),
  };
}

/** Carrier/plate facts one row contributes to the readiness derivations. */
type ReadinessIdentity = {
  carrierType: 'OWN' | 'EXTERNAL' | null;
  plateNumber: string | null;
};

/**
 * Vehicle readiness — THE rule, shared by the row projection below and the
 * status census (card 081026093520) so the "Chờ điều xe" tab count sizes
 * exactly the rows that tab's lens reveals. An LCL lot allocates at the
 * fulfillment level: transport readiness is real even with zero container
 * rows. No lot-level carrier = WAITING_CARRIER, carrier without a planned
 * plate = WAITING_PLATE, both = READY. With container rows, the lot waits on
 * its first carrierless container, else its first plateless one.
 */
function deriveVehicleReadiness(input: {
  containerIdentities: readonly ReadinessIdentity[];
  lotIdentity: ReadinessIdentity;
}): 'WAITING_CARRIER' | 'WAITING_PLATE' | 'READY' {
  if (input.containerIdentities.length === 0) {
    return input.lotIdentity.carrierType == null
      ? 'WAITING_CARRIER'
      : input.lotIdentity.plateNumber == null
        ? 'WAITING_PLATE'
        : 'READY';
  }
  return input.containerIdentities.some((identity) => identity.carrierType == null)
    ? 'WAITING_CARRIER'
    : input.containerIdentities.some((identity) => identity.plateNumber == null)
      ? 'WAITING_PLATE'
      : 'READY';
}

/**
 * Schedule readiness — THE rule, shared by the row projection below and the
 * status census (card 081026093520). Customer feedback 2026-09-07 (BL
 * `JJCTCHPDY260305`): FCL delivery date lives on
 * `shipment_containers.customerAppointmentAt`, not on the shipment row's
 * `expectedDeliveryDate`. The previous rule surfaced "Chưa chốt ngày" for FCL
 * shipments whose containers already had an appointment, leaving the row
 * unable to be edited and the detail page showing a different (correct) date.
 * Treat the earliest container appointment as the effective schedule for FCL.
 * Customer feedback 2026-09-08: the earliest-appointment rule let one dated
 * cont mask its undated siblings — a 2-cont lot with a single appointment read
 * "Sẵn sàng điều xe" with no warning. FCL readiness is per-container: the lot
 * only counts as scheduled once EVERY cont has its ngày đóng/trả; any missing
 * appointment keeps WAITING_DATE ("Chưa chốt ngày"). Lots without
 * container rows keep the shipment-level expectedDeliveryDate fallback — and
 * when that is unset, the lot-level closing/planned-return timestamp, which is
 * exactly the field pair the "Chỉnh sửa Lịch trình" dialog writes (card
 * 20260914_35, lead ruling: those timestamps ARE the lot's schedule for
 * container-less lots).
 */
function deriveScheduleReadiness(input: {
  cargoMode: string | null;
  expectedDeliveryDate: string | null;
  closingAt: Date | null;
  plannedReturnAt: Date | null;
  /** Every container row of the lot — NOT the date-range lens. */
  containerAppointments: readonly (Date | null)[];
  bucket: ShipmentCusBucket;
}): 'WAITING_DATE' | 'OVERDUE' | 'SCHEDULED' {
  const fclAppointmentValues = input.cargoMode === 'FCL' && input.containerAppointments.length > 0
    ? [...input.containerAppointments]
    : null;
  const undatedFclContainers = fclAppointmentValues
    ? fclAppointmentValues.filter((value) => value == null).length
    : 0;
  const earliestFclAppointment = fclAppointmentValues
    ? fclAppointmentValues
      .filter((value): value is Date => value != null)
      .sort((left, right) => left.getTime() - right.getTime())[0]
    : null;
  const lotLevelTimestamp = input.closingAt ?? input.plannedReturnAt;
  const effectiveScheduleDate = fclAppointmentValues != null
    ? (undatedFclContainers === 0 && earliestFclAppointment != null
      ? localDateInBusinessZone(earliestFclAppointment)
      : null)
    : input.expectedDeliveryDate
      ?? (lotLevelTimestamp != null ? localDateInBusinessZone(lotLevelTimestamp) : null);
  return effectiveScheduleDate == null
    ? 'WAITING_DATE'
    : input.bucket === ShipmentCusBucket.NEW && effectiveScheduleDate < businessDateNow()
      ? 'OVERDUE'
      : 'SCHEDULED';
}

/**
 * First-row-wins indexing of fulfillment allocation rows: lot-level (LCL)
 * allocations ride fulfillments with no container row and key by shipment, the
 * rest key by container. Shared by the page's support load and the status
 * census (card 081026093520) so both resolve "the current allocation" the
 * same way.
 */
function indexAssignmentRows<T extends { shipmentContainerId: number | null; shipmentId: number | null }>(
  rows: readonly T[],
): { byContainer: Map<number, T>; byShipment: Map<number, T> } {
  const byContainer = new Map<number, T>();
  const byShipment = new Map<number, T>();
  for (const row of rows) {
    if (row.shipmentContainerId == null) {
      if (row.shipmentId == null || byShipment.has(row.shipmentId)) continue;
      byShipment.set(row.shipmentId, row);
      continue;
    }
    if (byContainer.has(row.shipmentContainerId)) continue;
    byContainer.set(row.shipmentContainerId, row);
  }
  return { byContainer, byShipment };
}

function buildOperationalSummary(
  row: ShipmentListRow,
  support: WorkspaceSupport,
  bucket: ShipmentCusBucket,
  actor: AuthUser,
): ShipmentCusWorkspaceListItem['operational'] {
  const containers = support.containersByShipment.get(row.shipment.id) ?? [];
  const containerIdentities: ReadinessIdentity[] = [];
  let assignedContainers = 0;
  let externalContainers = 0;
  let plateAssignedContainers = 0;
  let missingCarrierContainers = 0;
  let missingPlateContainers = 0;
  let orderIssuedContainers = 0;

  for (const container of containers) {
    const assignment = support.assignmentsByContainer.get(container.id) ?? null;
    const { carrierType, plateNumber } = currentAssignmentIdentity(assignment);
    containerIdentities.push({ carrierType, plateNumber });
    // "Issued" mirrors the driver-notification gate exactly: a live (not
    // canceled) trips row is the only thing the driver's task list and
    // tap-through match against — planned plates alone never count.
    if (assignment?.tripId != null && assignment.tripStatus !== 'CANCELED') {
      orderIssuedContainers += 1;
    }
    if (carrierType == null) {
      missingCarrierContainers += 1;
      continue;
    }
    const hasAssignedVehicle = carrierType === 'EXTERNAL'
      ? assignment?.plannedExternalCarrierId != null
      : plateNumber != null;
    if (hasAssignedVehicle) assignedContainers += 1;
    if (carrierType === 'EXTERNAL') {
      externalContainers += 1;
    }
    if (!plateNumber) missingPlateContainers += 1;
    else plateAssignedContainers += 1;
  }

  // SIL-601 (id 702, owner ruling 30/10/2026): one LCL lot ≡ 1-cont lot —
  // the workspace count reads 1 (never the 0 the empty shipment_containers
  // rows produce). The per-container sub-counts above stay row-based on
  // purpose: they drive readiness/issue state, not the lot's cont count.
  const totalContainers = effectiveLotContainerCount(row.shipment.cargoMode, containers.length) ?? 0;
  const lotLevelAssignment = row.shipment.cargoMode === CARGO_MODE.FCL
    ? null
    : support.assignmentsByShipment.get(row.shipment.id) ?? null;
  const lotIdentity = currentAssignmentIdentity(lotLevelAssignment);
  // SIL-1352 (KB Ch.3 §3.7.4) — the row's 3-label dispatch law counts BKS
  // presence over the lot's live container rows (canceled fulfillments never
  // read — the assignment map drops them), regardless of carrier assignment
  // state: a plate on an unassigned carrier is still a BKS on the cont. An
  // LCL lot with no container rows folds its lot-level fulfillment in as the
  // ONE unit (the same arm deriveVehicleReadiness reads).
  let dispatchLabelPlatedContainers = 0;
  let dispatchLabelContainersWithoutPlate = 0;
  for (const container of containers) {
    const { plateNumber } = currentAssignmentIdentity(support.assignmentsByContainer.get(container.id) ?? null);
    if (plateNumber == null) dispatchLabelContainersWithoutPlate += 1;
    else dispatchLabelPlatedContainers += 1;
  }
  if (containers.length === 0 && row.shipment.cargoMode !== CARGO_MODE.FCL) {
    if (lotIdentity.plateNumber == null) dispatchLabelContainersWithoutPlate = 1;
    else dispatchLabelPlatedContainers = 1;
  }
  const vehicleReadiness = deriveVehicleReadiness({ containerIdentities, lotIdentity });
  const scheduleReadiness = deriveScheduleReadiness({
    cargoMode: row.shipment.cargoMode,
    expectedDeliveryDate: row.shipment.expectedDeliveryDate,
    closingAt: row.shipment.closingAt,
    plannedReturnAt: row.shipment.plannedReturnAt,
    containerAppointments: containers.map((container) => container.customerAppointmentAt),
    bucket,
  });
  // Quick-edit of schedule + notes opens to CUS and ADMIN
  // (SIL-706: DISPATCHER loses lot metadata edit authority); an active
  // accounting lock still closes both for every role.
  const transportDateEditable = (actor.role === Role.CUS
    || actor.role === Role.ADMIN)
    && support.locksByShipment.get(row.shipment.id) == null;

  // Some trips link to a shipment directly (`trips.shipmentId`, e.g. a
  // combined/consolidated trip created outside the per-container fulfillment
  // flow) instead of through a container's fulfillment. `orderIssuedContainers`
  // above only walks fulfillment-linked trips, so it can read zero while such
  // a direct trip still exists — check both, matching softDeleteShipment's
  // live-trip guard so this flag never disagrees with what delete will do.
  const hasDirectLiveTrip = (support.tripsByShipment.get(row.shipment.id)?.length ?? 0) > 0;
  const deletable = orderIssuedContainers === 0 && !hasDirectLiveTrip;

  return {
    scheduleReadiness,
    vehicleReadiness,
    totalContainers,
    assignedContainers,
    externalContainers,
    plateAssignedContainers,
    missingCarrierContainers,
    missingPlateContainers,
    dispatchLabelPlatedContainers,
    dispatchLabelContainersWithoutPlate,
    orderIssuedContainers,
    transportDateEditable,
    deletable,
  };
}



function buildListItem(
  row: ShipmentListRow,
  support: WorkspaceSupport,
  actor: AuthUser,
  confirmation: Awaited<ReturnType<typeof getShipmentFinanceConfirmationSummary>>,
  dateRange?: { dateFrom?: string; dateTo?: string },
): ShipmentCusWorkspaceListItem {
  const allContainers = support.containersByShipment.get(row.shipment.id) ?? [];
  const containers = dateRange
    ? filterContainersByDateRange(
      allContainers,
      dateRange.dateFrom,
      dateRange.dateTo,
      // Undated containers plan by the shipment's delivery date — the same
      // fallback containerTransportDateSql() uses for the row filter, so the
      // scoped summary never zero-counts a row the filter still shows.
      () => row.shipment.expectedDeliveryDate,
    )
    : allContainers;
  const activeLock = support.locksByShipment.get(row.shipment.id) ?? null;
  const debitNote = support.debitNotesByShipment.get(row.shipment.id) ?? null;
  const custody = support.custodyByShipment.get(row.shipment.id) ?? null;
  // SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the lot's original-document-set state;
  // no fact reads 'Còn thiếu' (the KB default — an unrecorded set is debt).
  const documentSetFact = support.documentSetByShipment.get(row.shipment.id) ?? null;
  const trips = support.tripsByShipment.get(row.shipment.id) ?? [];
  const recoveryFacts = support.recoveryFactsByShipment.get(row.shipment.id) ?? [];
  const declaration = support.declarationByShipment.get(row.shipment.id) ?? null;
  // Card 20260921_3: the full id-asc declaration list rides each row.
  const declarations = support.declarationsByShipment.get(row.shipment.id) ?? [];
  const totalCost = sumMoney(trips.map((trip) => trip.totalCost));
  const bucket = deriveCusBucket(row.shipment.status, activeLock != null);
  const hasPendingRecovery = recoveryFacts.some((fact) => toNumber(fact.outstandingAmount) > 0);
  const operational = buildOperationalSummary(row, support, bucket, actor);
  const billingLines = debitNote == null
    ? []
    : (support.billingLinesByShipment.get(row.shipment.id) ?? [])
      .filter((line) => line.documentId === debitNote.billingDocumentId);
  const hasUnattributableAdhoc = billingLines.some((line) => (
    line.sourceType === 'ADHOC' && effectiveBillingLineAmount(line) !== 0
  ));
  const attributedBillingLines = billingLines.filter((line) => (
    (line.sourceType === 'TRIP' && line.sourceTripShipmentId === row.shipment.id)
    || (line.sourceType === 'EXPENSE' && line.sourceExpenseShipmentId === row.shipment.id)
  ));
  const customerTotalsAvailable = debitNote != null
    && billingLines.length > 0
    && attributedBillingLines.length > 0
    && !hasUnattributableAdhoc;
  const customerInvoiceTotal = customerTotalsAvailable
    ? sumMoney(attributedBillingLines
      .filter((line) => line.vatTreatment === 'STANDARD' || line.vatTreatment === 'ZERO_RATED')
      .map(effectiveBillingLineAmount))
    : null;
  const customerNoInvoiceTotal = customerTotalsAvailable
    ? sumMoney(attributedBillingLines
      .filter((line) => line.vatTreatment === 'EXEMPT')
      .map(effectiveBillingLineAmount))
    : null;
  const authoritativeCustomerTotal = customerTotalsAvailable
    ? toNumber(customerInvoiceTotal) + toNumber(customerNoInvoiceTotal)
    : null;
  const assignments = [
    ...containers.map((container) => support.assignmentsByContainer.get(container.id) ?? null),
    // Lot-level (LCL) allocation renders its carrier chip with no container
    // row — assigned LCL fulfillments must read the same as container rows
    // (customer requirement 2026-09-12: assigned LCL summary carrier chip).
    support.assignmentsByShipment.get(row.shipment.id) ?? null,
  ];
  const lotSnapshot = support.assignmentsByShipment.get(row.shipment.id)?.siteSnapshot ?? null;
  const liftSiteNames = uniqueNonEmpty(containers.length > 0
    ? containers.map((container) => resolveLiftSite(support, container, support.assignmentsByContainer.get(container.id) ?? null)?.name)
    : [readPortSnapshot(lotSnapshot, 'pickupWarehouse')?.name]);
  const dropoffSiteNames = uniqueNonEmpty(containers.length > 0
    ? containers.map((container) => resolveDropoffSite(support, container, support.assignmentsByContainer.get(container.id) ?? null)?.name)
    : [readPortSnapshot(lotSnapshot, 'deliverySite')?.name]);
  const customerAppointmentAts = uniqueNonEmpty(containers.map((container) => (
    container.customerAppointmentAt?.toISOString() ?? null
  )));
  const appointmentGroups = buildAppointmentGroups(
    containers,
    row.shipment,
    support.factoryNameBySiteId,
    support.assignmentsByContainer,
  );
  // Multi-factory display (SILVER L1 P3): distinct effective factory labels
  // across containers — never a false single factory. Falls back to the
  // shipment-level factory text when no container names a site.
  // SIL-1091 (K3.103): the frozen snapshot leads its live join — a
  // master-data rename never leaks into a running lot.
  const containerFactoryNames = uniqueNonEmpty(containers.map((container) => (
    trimOrNull(container.factoryNameSnapshot)
    ?? (container.operationalSiteId != null
      ? support.factoryNameBySiteId.get(container.operationalSiteId)?.shortName ?? null
      : null)
  )));
  const effectiveFactoryNames = containerFactoryNames.length > 0
    ? containerFactoryNames
    : uniqueNonEmpty([
        trimOrNull(row.shipment.factoryNameSnapshot)
        ?? (row.shipment.operationalSiteId != null
          ? support.factoryNameBySiteId.get(row.shipment.operationalSiteId)?.shortName ?? null
          : null),
        trimOrNull(row.shipment.factoryName),
      ]);
  const effectiveRouteNames = row.shipment.cargoMode === CARGO_MODE.FCL
    ? uniqueNonEmpty(containers.map((container) => container.routeName ?? row.routeName))
    : uniqueNonEmpty([row.routeName]);
  // SIL-1508 (DIS-09) — each chip item also carries the external driver
  // contact through the SAME currentAssignmentIdentity read-through law as
  // the plate (live trip contact else planned fulfillment fields). Without
  // it, a containerless LCL lot — whose detail wire has no container line —
  // loses the recorded pair entirely: the workboard cell prints it from the
  // flat-row wire, but the detail readback (CusLotView lot facts) could never
  // render what the wire never sent (staging repro lot 1995, 02/12).
  const carrierAssignments = assignments.reduce<Array<{
    carrierName: string | null;
    plateNumber: string | null;
    externalDriverName: string | null;
    externalDriverPhone: string | null;
  }>>((result, assignment) => {
    if (assignment == null) return result;
    const { carrierName, plateNumber, externalDriverName, externalDriverPhone } = currentAssignmentIdentity(assignment);
    if (carrierName == null && plateNumber == null) return result;
    if (!result.some((item) => item.carrierName === carrierName && item.plateNumber === plateNumber
      && item.externalDriverName === externalDriverName && item.externalDriverPhone === externalDriverPhone)) {
      result.push({ carrierName, plateNumber, externalDriverName, externalDriverPhone });
    }
    return result;
  }, []);

  const accountantAction = confirmation.status === 'CONFIRMED'
    ? {
        kind: 'NONE' as const,
        label: 'Đã xác nhận',
        enabled: false,
        disabledReason: null,
      }
    : {
        kind: 'CONFIRM_FINANCE' as const,
        label: 'Xác nhận tài chính',
        enabled: debitNote != null,
        disabledReason: debitNote == null ? 'Chưa có Debit Note hiện hành đủ điều kiện.' : null,
      };

  return {
    id: row.shipment.id,
    version: row.shipment.version,
    status: (row.shipment.cargoMode === 'FCL' && operational.scheduleReadiness === 'WAITING_DATE' && canonicalShipmentStatus(row.shipment.status) === ShipmentStatus.READY_FOR_DISPATCH)
      ? ShipmentStatus.PENDING_DATE
      : (canonicalShipmentStatus(row.shipment.status) ?? ShipmentStatus.PENDING_DATE),
    cargoMode: row.shipment.cargoMode,
    bucket,
    bucketLabel: SHIPMENT_CUS_BUCKET_LABELS[bucket],
    customerName: row.customerName,
    // Ticket 18/11 Task 1.2 — the lot's creator (NV phụ trách) rides the
    // summary so team mode can print the owner per row. Null when the
    // creator row is gone.
    creatorName: support.creatorByShipment.get(row.shipment.id)?.fullName ?? null,
    creatorCode: support.creatorByShipment.get(row.shipment.id)?.username ?? null,
    factoryName: trimOrNull(row.shipment.factoryName),
    effectiveFactoryNames,
    billOrBookNumber: billOrBookNumberFor(row.shipment.tradeDirection, row.shipment.blNumber, row.shipment.bookingRef),
    // Card 261013200312: per-cont numbers first, entity numbers after —
    // DISTINCT (see distinctDeclarationNumbers). `declarationNumber` stays
    // "the first number of the lot" for the subtitle/search fallbacks.
    declarationNumber: distinctDeclarationNumbers(containers, declarations)[0] ?? null,
    declarationNumbers: distinctDeclarationNumbers(containers, declarations),
    shippingLineName: trimOrNull(row.shipment.shippingLineName),
    // A lot overview may summarize multiple FCL routes, but individual
    // container rows retain the exact route that drives dispatch.
    routeName: effectiveRouteNames.join(' · ') || null,
    isCombined: row.shipment.isCombined,
    direction: row.shipment.tradeDirection ?? (row.shipment.blNumber ? 'IMPORT' : (row.shipment.bookingRef ? 'EXPORT' : null)),
    containerSummary: row.shipment.cargoMode === CARGO_MODE.LCL
      ? (row.shipment.packageCount != null ? `${row.shipment.packageCount} ${trimOrNull(row.shipment.packageType) ?? 'kiện'}` : '')
      : buildContainerSummary(containers, row.shipment.packageCount, row.shipment.packageType),
    packageCount: row.shipment.packageCount,
    packageType: trimOrNull(row.shipment.packageType),
    weightKg: sumDecimal(containers.map((container) => container.cargoWeightKg), 2)
      ?? (row.shipment.cargoWeightKg == null ? null : String(row.shipment.cargoWeightKg)),
    volumeCbm: sumDecimal(containers.map((container) => container.cargoVolumeCbm), 3)
      ?? (row.shipment.cargoVolumeCbm == null ? null : String(row.shipment.cargoVolumeCbm)),
    transportDate: row.shipment.cargoMode === CARGO_MODE.FCL
      ? (() => {
          const earliest = containers
            .map((container) => container.customerAppointmentAt)
            .filter((value): value is Date => value != null)
            .sort((left, right) => left.getTime() - right.getTime())[0];
          return earliest ? localDateInBusinessZone(earliest) : null;
        })()
      : (row.shipment.expectedDeliveryDate
          ?? (row.shipment.closingAt ? localDateInBusinessZone(row.shipment.closingAt) : null)
          ?? (row.shipment.plannedReturnAt ? localDateInBusinessZone(row.shipment.plannedReturnAt) : null)),
    customsCutoffAt: row.shipment.customsCutoffAt?.toISOString() ?? null,
    closingAt: row.shipment.closingAt?.toISOString() ?? null,
    plannedReturnAt: row.shipment.plannedReturnAt?.toISOString() ?? null,
    // SIL-610 (id 713): a legacy date-only LCL lot still owns one real time —
    // its live trip's "Giờ chạy". Surface it so the workboard renders
    // "HH:mm DD/MM/YYYY" like SIL-587 lots; a stored instant above always
    // wins and nothing here is persisted back.
    derivedScheduleAt: deriveLegacyScheduleInstant(
      row.shipment.cargoMode,
      row.shipment.expectedDeliveryDate,
      row.shipment.closingAt,
      row.shipment.plannedReturnAt,
      trips,
    ),
    deliveryLocation: trimOrNull(row.shipment.deliveryLocation),
    liftSiteNames,
    dropoffSiteNames,
    customerAppointmentAts,
    appointmentGroups,
    carrierAssignments,
    customerNotes: trimOrNull(row.shipment.customerNotes),
    operationalNotes: trimOrNull(row.shipment.operationalNotes),
    raw: {
      customerId: row.shipment.customerId,
      isAdHoc: row.shipment.isAdHoc,
      factoryName: trimOrNull(row.shipment.factoryName),
      routeId: row.shipment.routeId,
      deliveryLocation: trimOrNull(row.shipment.deliveryLocation),
      blNumber: trimOrNull(row.shipment.blNumber),
      bookingRef: trimOrNull(row.shipment.bookingRef),
      declarationNumber: declaration?.declarationNumber ?? null,
      tradeDirection: row.shipment.tradeDirection,
      shippingLineName: trimOrNull(row.shipment.shippingLineName),
      packageCount: row.shipment.packageCount,
      packageType: trimOrNull(row.shipment.packageType),
      cargoWeightKg: row.shipment.cargoWeightKg == null ? null : String(row.shipment.cargoWeightKg),
      cargoVolumeCbm: row.shipment.cargoVolumeCbm == null ? null : String(row.shipment.cargoVolumeCbm),
      customsCutoffAt: row.shipment.customsCutoffAt?.toISOString() ?? null,
      closingAt: row.shipment.closingAt?.toISOString() ?? null,
      plannedReturnAt: row.shipment.plannedReturnAt?.toISOString() ?? null,
      customerNotes: trimOrNull(row.shipment.customerNotes),
      operationalNotes: trimOrNull(row.shipment.operationalNotes),
      declarationId: declaration?.id ?? null,
      declarationIssuedAt: declaration?.issuedAt?.toISOString() ?? null,
      declarationScope: declaration?.scope ?? null,
      declarationNote: trimOrNull(declaration?.note),
      // Full id-asc list for the documents quick-edit (card 20260921_3).
      declarations: declarations.map((item) => ({
        id: item.id,
        declarationNumber: trimOrNull(item.declarationNumber),
        issuedAt: item.issuedAt?.toISOString() ?? null,
        scope: item.scope,
        note: trimOrNull(item.note),
      })),
    },
    // SIL-789 — the cost lock rides the summary so both workspace surfaces
    // can disable tờ khai with the lock reason (see shipmentFieldAccess).
    costLocked: support.costLockedByShipment.has(row.shipment.id),
    fieldAccess: shipmentFieldAccess(
      row.shipment,
      actor,
      activeLock != null,
      containers.length > 0,
      support.costLockedByShipment.has(row.shipment.id),
    ),
    operational,
    finance: {
      customerInvoiceTotal,
      customerNoInvoiceTotal,
      totalCost,
      isLoss: authoritativeCustomerTotal == null ? null : authoritativeCustomerTotal < toNumber(totalCost),
      hasPendingRecovery,
      customerChargeTotalsAvailable: customerTotalsAvailable,
      totalCostAvailable: true,
      customerTotalsAuthority: customerTotalsAvailable ? 'BILLING_DOCUMENT' : 'UNAVAILABLE',
    },
    debitNote: {
      available: debitNote != null,
      billingDocumentId: debitNote?.billingDocumentId ?? null,
      documentNumber: debitNote == null ? null : `Debit Note #${debitNote.billingDocumentId}`,
      issuedAt: debitNote?.issuedAt?.toISOString() ?? null,
      debitNoteStatus: debitNote?.debitNoteStatus ?? null,
      disabledReason: debitNote == null ? 'Chưa có Debit Note hiện hành đủ điều kiện.' : null,
    },
    documentCustody: {
      status: custody?.status == null ? null : custody.status as ShipmentDocumentCustody,
      label: custody == null
        ? null
        : SHIPMENT_DOCUMENT_CUSTODY_LABELS[custody.status as ShipmentDocumentCustody] ?? custody.status,
      available: custody != null,
      editable: activeLock == null && actor.role === Role.CUS,
    },
    documentSet: buildShipmentDocumentSetSummary(documentSetFact, actor, activeLock != null),
    accountingConfirmation: confirmation,
    activeLock: activeLock == null
      ? null
      : {
          id: activeLock.id,
          billingDocumentId: activeLock.billingDocumentId,
          activatedAt: activeLock.activatedAt.toISOString(),
          activatedByName: activeLock.activatedByName,
          reason: activeLock.reason,
        },
    action: activeLock != null
      ? {
          kind: 'REQUEST_REOPEN',
          label: 'Đề nghị điều chỉnh',
          enabled: actor.role === Role.CUS,
          disabledReason: actor.role === Role.CUS ? null : 'Chỉ CUS được gửi đề nghị điều chỉnh.',
        }
      : actor.role === Role.ACCOUNTANT
        ? accountantAction
        : {
            kind: 'LOCK',
            label: 'Khóa lô',
            enabled: actor.role === Role.CUS && confirmation.status === 'CONFIRMED',
            disabledReason: actor.role !== Role.CUS
              ? 'Chỉ CUS được khóa lô.'
              : confirmation.status === 'CONFIRMED'
                ? null
                : 'Cần Kế toán xác nhận lại số liệu trước khi khóa lô.',
          },
  };
}

// Lift/drop authority is the per-container port columns (same columns the
// create form writes). Only a snapshot explicitly marked PORT can supply a
// legacy port fallback; a FACTORY delivery snapshot is a different place.
// The line's display names use the same authority as their selector IDs, so
// creating a delivery snapshot cannot relabel a port.
function resolveLiftSite(
  support: WorkspaceSupport,
  container: Pick<ContainerRow, 'pickupPortId' | 'pickupPortNameSnapshot'> | null,
  assignment: AssignmentRow | null,
) {
  if (container?.pickupPortId != null) {
    const live = support.portsById.get(container.pickupPortId) ?? null;
    const frozenName = container.pickupPortNameSnapshot?.trim() || null;
    if (frozenName) return live ? { ...live, name: frozenName } : { id: container.pickupPortId, code: '', name: frozenName };
    return live;
  }
  return readPortSnapshot(assignment?.siteSnapshot ?? null, 'pickupWarehouse');
}

function resolveDropoffSite(
  support: WorkspaceSupport,
  container: Pick<ContainerRow, 'dropoffPortId' | 'dropoffPortNameSnapshot'> | null,
  assignment: AssignmentRow | null,
) {
  if (container?.dropoffPortId != null) {
    const live = support.portsById.get(container.dropoffPortId) ?? null;
    const frozenName = container.dropoffPortNameSnapshot?.trim() || null;
    if (frozenName) return live ? { ...live, name: frozenName } : { id: container.dropoffPortId, code: '', name: frozenName };
    return live;
  }
  return readPortSnapshot(assignment?.siteSnapshot ?? null, 'deliverySite');
}

function readPortSnapshot(snapshot: Record<string, unknown> | null, key: 'pickupWarehouse' | 'deliverySite') {
  const legacyPort = readSiteSnapshotSite(snapshot, key);
  return legacyPort?.siteType === 'PORT' ? legacyPort : null;
}

function buildContainerLine(
  row: ShipmentListRow,
  actor: AuthUser,
  support: WorkspaceSupport,
  container: ContainerRow,
  ordinal: number,
): ShipmentCusWorkspaceContainerLine {
  const assignment = support.assignmentsByContainer.get(container.id) ?? null;
  const activeLock = support.locksByShipment.get(row.shipment.id) ?? null;
  const editableBase = activeLock == null && (
    actor.role === Role.ADMIN
    || actor.role === Role.MANAGER
    || actor.role === Role.CUS
    || actor.role === Role.DISPATCHER
  );
  const canEditOperational = editableBase && assignment?.tripId == null;
  const liftSite = resolveLiftSite(support, container, assignment);
  const dropoffSite = resolveDropoffSite(support, container, assignment);
  // The line's factory display label under the frozen snapshot-first law —
  // the exact tiers the workboard rows resolve (container snapshot → its
  // live join → shipment snapshot → shipment live join → legacy typed text).
  // A catalog rename never relabels a line: running or accounting-locked,
  // the drawer shows the factory as its row knew it.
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
  // Carrier identity follows the planned allocation only (see
  // currentAssignmentIdentity): the dispatch plan is the shared source of
  // truth, so CUS and dispatch can never disagree about the current
  // carrier/vehicle; trip resources stay status-only.
  const { carrierType, externalCarrierId, externalCarrierVehicleId, carrierName, plateNumber, externalDriverName, externalDriverPhone } = currentAssignmentIdentity(assignment);
  // CUS may plan the plate for BOTH external carriers and the internal fleet
  // (customer ask, Cap_nhat_UI_va_logic 1.3): the value is a plan; the
  // executed trip never overrides it — dispatch shows the planned value too.
  const plateEditable = canEditOperational;
  // Dispatch chip vocabulary (customer decision 2026-09-08, revised the same
  // evening): a running or finished trip outranks everything. A CREATED trip
  // reads "Đã tạo chuyến" while its ngày đóng/trả is still missing; once the
  // date is set, a line carrying a vehicle reads "Đã phân xe" (PLANNED), and
  // only a line still missing the vehicle reads "Chờ phân xe".
  const dispatchStatus = assignment?.tripStatus === 'COMPLETED'
    ? 'COMPLETED'
    : assignment?.tripStatus === 'IN_TRANSIT'
      ? 'IN_TRANSIT'
      : assignment?.tripStatus === 'CREATED' && container.customerAppointmentAt == null
        ? 'CREATED'
        : plateNumber != null
          ? 'PLANNED'
          : 'AWAITING_VEHICLE';

  return {
    id: container.id,
    ordinal,
    operationalSiteId: container.operationalSiteId ?? row.shipment.operationalSiteId ?? null,
    factoryName: containerFactoryName ?? shipmentFactoryName ?? trimOrNull(row.shipment.factoryName),
    containerNumber: container.containerNumber,
    declarationNumber: container.declarationNumber,
    containerTypeId: container.containerTypeId,
    containerTypeLabel: container.containerTypeCode ?? container.containerTypeName,
    routeId: row.shipment.cargoMode === CARGO_MODE.FCL ? (container.routeId ?? row.shipment.routeId) : row.shipment.routeId,
    routeName: row.shipment.cargoMode === CARGO_MODE.FCL ? (container.routeName ?? row.routeName) : row.routeName,
    dispatchStatus,
    tripId: assignment?.tripId ?? null,
    // Assignment rows carry the raw varchar; the contract narrows to the enum.
    tripStatus: (assignment?.tripStatus as TripStatus | null) ?? null,
    // SIL-592 retest 30/10 — the linked trip's planned departure date, the
    // gate's departure half (hide "Hoàn thành" while the run is still future).
    tripDepartureDate: assignment?.tripDepartureDate ?? null,
    // KB spec/2 §2.2.5 — the carrier payment-term reason, derived at read
    // time from the trip's carrier↔supplier link state (support map), so
    // every row surface renders the server's one sentence without a per-row
    // fetch. null = the deadline resolves (or no carrier payable).
    paymentTermWarning: assignment?.tripCarrierType === 'EXTERNAL' && assignment.tripExternalCarrierId != null
      ? support.paymentTermWarningByCarrierId.get(assignment.tripExternalCarrierId) ?? null
      : null,
    carrierType: carrierType as 'OWN' | 'EXTERNAL' | null,
    externalCarrierId,
    externalCarrierVehicleId,
    carrierName,
    plateNumber,
    // SIL-1508 (DIS-09) — the external driver contact readback (live trip
    // else planned) so the drawer shows and the editor reseeds the pair.
    externalDriverName,
    externalDriverPhone,
    liftSiteId: container.pickupPortId ?? liftSite?.id ?? null,
    liftSite: liftSite?.name ?? null,
    dropoffSiteId: container.dropoffPortId ?? dropoffSite?.id ?? null,
    dropoffSite: dropoffSite?.name ?? null,
    customerAppointmentAt: container.customerAppointmentAt?.toISOString() ?? null,
    raw: {
      containerNumber: container.containerNumber,
      containerTypeId: container.containerTypeId,
      cargoWeightKg: container.cargoWeightKg,
      cargoVolumeCbm: container.cargoVolumeCbm,
      routeId: row.shipment.cargoMode === CARGO_MODE.FCL ? (container.routeId ?? row.shipment.routeId) : row.shipment.routeId,
    },
    fieldAccess: containerFieldAccess(
      actor,
      activeLock != null,
      assignment?.tripId != null,
    ),
    permissions: {
      carrierEditable: canEditOperational,
      plateEditable,
      containerTypeEditable: canEditOperational,
      // Card 20261005_358 decision (a): ports stay editable post-dispatch
      // (pre-lock) — the writer's port carve-out is the matching authority.
      liftSiteEditable: editableBase,
      dropoffSiteEditable: editableBase,
      customerAppointmentEditable: canEditOperational,
      routeEditable: canEditOperational,
    },
    shipmentVersion: row.shipment.version,
    relatedTripVersion: assignment?.tripVersion ?? null,
  };
}

// SIL-1151 (KB Ch.3 §3.4.2) — the "thiếu thông tin" triage is ONE criterion at
// container level: the row's own số tờ khai (có = ĐẦY ĐỦ, không = VẪN THIẾU).
// The multi-field completeness model and the lot-scoped declaration bit are
// superseded — no other field, and no sibling or lot-level number, moves a
// container row's status. JS projection and rowDeclarationMissingSql read the
// SAME per-row number (container row: its own column; LCL lot row: the
// lot-level declaration entity), so the projected missingFields list can
// never disagree with the SQL informationStatus=MISSING queue.
function declarationMissingFields(declarationNumber: string | null | undefined): ShipmentCusMissingField[] {
  return trimOrNull(declarationNumber) == null
    ? [{ code: 'DECLARATION', label: SHIPMENT_CUS_MISSING_FIELD_LABELS.DECLARATION }]
    : [];
}


function deriveCusBucket(status: string | null, hasActiveLock: boolean): ShipmentCusBucket {
  if (hasActiveLock) return ShipmentCusBucket.LOCKED;
  const canonical = canonicalShipmentStatus(status);
  if (canonical === ShipmentStatus.DISPATCHED || canonical === ShipmentStatus.IN_TRANSIT) {
    return ShipmentCusBucket.RUNNING;
  }
  if (canonical === ShipmentStatus.COMPLETED) {
    return ShipmentCusBucket.LOCKED;
  }
  return ShipmentCusBucket.NEW;
}

/** Card 261013200312: the Chứng từ cell's joined numbers — the per-container
 * attribute values (the operational truth) first, then any lot-level entity
 * numbers, case-insensitively DISTINCT in first-seen order. The copy
 * affordance repeats one number across a lot's containers and the join must
 * not print it N times; a number that only exists on the declaration entity
 * (documents flow / intake) still surfaces so the screens never disagree. */
function distinctDeclarationNumbers(containers: ContainerRow[], declarations: Array<{ declarationNumber: string | null }>): string[] {
  const seen = new Set<string>();
  const numbers: string[] = [];
  const add = (value: string | null) => {
    const trimmed = trimOrNull(value);
    if (trimmed == null) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    numbers.push(trimmed);
  };
  for (const container of containers) add(container.declarationNumber);
  for (const declaration of declarations) add(declaration.declarationNumber);
  return numbers;
}

function countContainerTypes(rows: ContainerRow[]): string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const label = row.containerTypeCode ?? row.containerTypeName ?? 'Cont';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([label, qty]) => `${qty}x${label}`).join(' + ');
}

export {
  buildOperationalSummary, deriveCusBucket, buildListItem, resolveLiftSite,
  resolveDropoffSite, buildContainerLine, declarationMissingFields,
  shipmentFieldAccess, countContainerTypes, currentAssignmentIdentity,
  deriveScheduleReadiness, deriveVehicleReadiness, indexAssignmentRows,
};

const allShipmentFieldKeys = [
  'customerId', 'factoryName', 'routeId', 'deliveryLocation', 'blNumber', 'bookingRef',
  'declarationNumber', 'tradeDirection', 'shippingLineName', 'packageCount', 'packageType',
  'cargoWeightKg', 'cargoVolumeCbm', 'customsCutoffAt', 'closingAt', 'plannedReturnAt',
  'customerNotes', 'operationalNotes',
] as const satisfies ReadonlyArray<keyof ShipmentCusWorkspaceListItem['fieldAccess']>;

function readOnly(reason: string): ShipmentCusWorkspaceFieldAccess {
  return { mode: 'READ_ONLY', reason };
}

function shipmentFieldAccess(
  shipment: ShipmentRow,
  actor: AuthUser,
  hasActiveLock: boolean,
  hasContainers: boolean,
  // SIL-789 — the Chốt-giá-bán accounting lock freezes tờ khai alongside the
  // finance-confirmation lock; every other field keeps its own law.
  costLocked = false,
): ShipmentCusWorkspaceListItem['fieldAccess'] {
  const access = {} as ShipmentCusWorkspaceListItem['fieldAccess'];
  const canWriteShipment = actor.role === Role.CUS || actor.role === Role.ADMIN || actor.role === Role.MANAGER;
  for (const field of allShipmentFieldKeys) {
    if (field === 'declarationNumber') {
      access[field] = !canWriteShipment
        ? readOnly('Chỉ CUS, Quản trị hoặc Quản lý được cập nhật tờ khai.')
        : hasActiveLock || costLocked
          ? readOnly('Lô hàng đã khóa kế toán; không thể sửa tờ khai.')
          : { mode: 'DIRECT', reason: 'Cập nhật tờ khai trực tiếp theo lô hàng.' };
      continue;
    }
    // Product ruling 2026-09-20 ("both notes can be edit"): the two note
    // fields decouple from the accounting lock for the quick-edit
    // roles (CUS/ADMIN; SIL-706 removes DISPATCHER). The lock clause and
    // every other field stay closed exactly as before — MANAGER keeps its
    // existing notes authority (direct unlocked, read-only under lock).
    if (field === 'customerNotes' || field === 'operationalNotes') {
      const notesWriter = actor.role === Role.CUS || actor.role === Role.ADMIN;
      access[field] = notesWriter
        ? { mode: 'DIRECT', reason: 'Ghi chú có thể cập nhật kể cả khi lô hàng đã khóa kế toán.' }
        : !canWriteShipment
          ? readOnly('Vai trò hiện tại chỉ được xem trường này.')
          : hasActiveLock
            ? readOnly('Lô hàng đã khóa kế toán; không thể thay đổi dữ liệu vận hành.')
            : { mode: 'DIRECT', reason: 'Bạn có thể cập nhật trực tiếp trường này.' };
      continue;
    }
    if (hasActiveLock) {
      access[field] = readOnly('Lô hàng đã khóa kế toán; không thể thay đổi dữ liệu vận hành.');
    } else if (!canWriteShipment) {
      access[field] = readOnly('Vai trò hiện tại chỉ được xem trường này.');
    } else if (hasContainers && (field === 'cargoWeightKg' || field === 'cargoVolumeCbm')) {
      access[field] = readOnly('Số liệu hiển thị là tổng theo container; hãy cập nhật từng container.');
    } else {
      access[field] = { mode: 'DIRECT', reason: 'Bạn có thể cập nhật trực tiếp trường này.' };
    }
  }
  return access;
}

function containerFieldAccess(
  actor: AuthUser,
  hasActiveLock: boolean,
  hasTrip: boolean,
): ShipmentCusWorkspaceContainerLine['fieldAccess'] {
  const editable = !hasActiveLock && !hasTrip && (
    actor.role === Role.ADMIN
    || actor.role === Role.MANAGER
    || actor.role === Role.CUS
    || actor.role === Role.DISPATCHER
  );
  const reason = hasActiveLock
    ? 'Lô hàng đã khóa kế toán; không thể thay đổi container.'
    : hasTrip
      ? 'Container đã có chuyến thực tế; hãy dùng luồng điều chỉnh điều vận.'
      : (actor.role !== Role.ADMIN && actor.role !== Role.MANAGER && actor.role !== Role.CUS && actor.role !== Role.DISPATCHER)
        ? 'Vai trò hiện tại chỉ được xem dữ liệu container.'
        : 'Bạn có thể cập nhật trực tiếp trước khi điều xe.';
  const mode = editable ? 'DIRECT' as const : 'READ_ONLY' as const;
  const access = (key: keyof ShipmentCusWorkspaceContainerLine['fieldAccess']): ShipmentCusWorkspaceFieldAccess => {
    // plateNumber intentionally has no OWN special case: since the internal
    // fleet became plan-able (Cap_nhat_UI_va_logic 1.3) the field follows the
    // generic editable/READ_ONLY mode, mirroring permissions.plateEditable —
    // the plate is a plan; the official dispatch trip confirms it.
    // Container number is identity, not an operational parameter — the write
    // path has allowed number edits on tripped containers since the
    // value-aware guard landed, and dispatch routinely fills numbers left
    // blank at intake once the lot is already assigned. CUS and DISPATCHER
    // keep that identity correction pre-lock, trip or not. Route/ports use
    // the operational gate above because their writer rejects linked-trip
    // changes. Removing approval flows does not bypass that trip restriction.
    if (key === 'containerNumber' && (actor.role === Role.CUS || actor.role === Role.DISPATCHER) && !hasActiveLock) {
      return { mode: 'DIRECT', reason: 'Bạn có thể cập nhật trực tiếp.' };
    }
    // Card 20261005_358 decision (a): the lift/dropoff PORTS backfill after
    // dispatch (the Kẹp pair validation needs them); the writer's carve-out
    // for these two fields is what makes this access real. The gate is the
    // role+lock base WITHOUT the trip condition. routeId keeps the generic
    // trip split — trip legs/pricing derive from it.
    if (key === 'liftSiteId' || key === 'dropoffSiteId') {
      const portBackfillAllowed = !hasActiveLock && (
        actor.role === Role.ADMIN
        || actor.role === Role.MANAGER
        || actor.role === Role.CUS
        || actor.role === Role.DISPATCHER
      );
      return portBackfillAllowed
        ? { mode: 'DIRECT', reason: 'Bạn có thể bổ sung cảng nâng/hạ sau khi điều xe.' }
        : readOnly(hasActiveLock
          ? 'Lô hàng đã khóa kế toán; không thể thay đổi container.'
          : 'Vai trò hiện tại chỉ được xem dữ liệu container.');
    }
    return { mode, reason };
  };
  return {
    operationalSiteId: access('operationalSiteId'),
    containerNumber: access('containerNumber'), containerTypeId: access('containerTypeId'),
    cargoWeightKg: access('cargoWeightKg'), cargoVolumeCbm: access('cargoVolumeCbm'),
    routeId: access('routeId'),
    carrierType: access('carrierType'), externalCarrierId: access('externalCarrierId'),
    externalCarrierVehicleId: access('externalCarrierVehicleId'), plateNumber: access('plateNumber'),
    liftSiteId: access('liftSiteId'), dropoffSiteId: access('dropoffSiteId'),
    customerAppointmentAt: access('customerAppointmentAt'),
  };
}

function uniqueNonEmpty(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.map(trimOrNull).filter((value): value is string => value != null))];
}


function buildContainerSummary(rows: ContainerRow[], packageCount: number | null, packageType: string | null): string {
  if (rows.length === 0) {
    if (packageCount == null) return '';
    return `${packageCount} ${trimOrNull(packageType) ?? 'kiện'}`;
  }
  return countContainerTypes(rows);
}

/**
 * Group a lot's containers by (appointment instant, effective factory) so the
 * "Lịch trình & điều xe" cell can show every close/return time on its own
 * line ("09:00 25/08/2026 · Sunrise · 1x40HC"). Factory resolves through the
 * SILVER L1 precedence chain (container site → shipment site → shipment
 * factory text). Containers without an appointment are skipped; groups are
 * ordered earliest-first, then factory name. Legacy noon-UTC date-only
 * encodings retain their stored calendar date.
 */
function buildAppointmentGroups(
  containers: ContainerRow[],
  shipment: ShipmentRow,
  factoryNameBySiteId: Map<number, { shortName: string; fullName: string }>,
  assignmentsByContainer?: Map<number, AssignmentRow>,
): Array<{ at: string; localDate: string; factoryName: string | null; factoryShortName: string | null; factoryFullName: string | null; containerSummary: string }> {
  const byKey = new Map<string, { at: string; localDate: string; factoryName: string | null; factoryShortName: string | null; factoryFullName: string | null; group: ContainerRow[] }>();
  for (const container of containers) {
    const assignment = assignmentsByContainer?.get(container.id);
    // SIL-746 — the trip's estimated plannedEndAt is not an appointment
    // instant: the schedule follows the stored dispatch override then the
    // container appointment, exactly like /dispatch-detail.
    const effectiveAt = assignment?.plannedEndAt ?? container.customerAppointmentAt;
    if (effectiveAt == null) continue;
    const localDate = localDateInBusinessZone(effectiveAt) ?? '0000-00-00';
    const factorySiteId = container.operationalSiteId ?? shipment.operationalSiteId ?? null;
    const factorySite = factorySiteId != null
      ? factoryNameBySiteId.get(factorySiteId)
      : null;
    // SIL-1091 (K3.103): the frozen snapshot leads its live join WITHIN its
    // own tier, then the tiers stack (container tier → shipment tier → typed
    // text). A container inheriting the lot factory must show the LOT's
    // frozen label, never the renamed master name.
    const containerSnapshot = trimOrNull(container.factoryNameSnapshot);
    const containerLive = container.operationalSiteId != null
      ? factoryNameBySiteId.get(container.operationalSiteId)?.shortName ?? null
      : null;
    const shipmentSnapshot = trimOrNull(shipment.factoryNameSnapshot);
    const shipmentLive = shipment.operationalSiteId != null
      ? factoryNameBySiteId.get(shipment.operationalSiteId)?.shortName ?? null
      : null;
    const legacyFactoryName = trimOrNull(shipment.factoryName);
    const containerLabel = containerSnapshot ?? containerLive;
    const shipmentLabel = shipmentSnapshot ?? shipmentLive;
    const factoryShortName = containerLabel ?? shipmentLabel ?? factorySite?.shortName ?? legacyFactoryName ?? null;
    const factoryFullName = containerLabel ?? shipmentLabel ?? factorySite?.fullName ?? legacyFactoryName ?? null;
    const factoryName = factoryShortName;
    const factoryKey = factorySite != null && factorySiteId != null
      ? `site:${factorySiteId}`
      : `legacy:${factoryFullName ?? ''}`;
    const at = effectiveAt.toISOString();
    const key = `${at}|${factoryKey}`;
    const entry = byKey.get(key);
    if (entry) {
      entry.group.push(container);
    } else {
      byKey.set(key, { at, localDate, factoryName, factoryShortName, factoryFullName, group: [container] });
    }
  }
  return Array.from(byKey.values())
    .sort((a, b) => a.at.localeCompare(b.at)
      || (a.factoryName ?? '').localeCompare(b.factoryName ?? ''))
    .map(({ at, localDate, factoryName, factoryShortName, factoryFullName, group }) => ({
      at,
      localDate,
      factoryName,
      factoryShortName,
      factoryFullName,
      containerSummary: countContainerTypes(group),
    }));
}


function readSiteSnapshotSite(
  snapshot: Record<string, unknown> | null,
  key: 'pickupWarehouse' | 'deliverySite',
) {
  const value = snapshot?.[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const site = value as Record<string, unknown>;
  return {
    id: typeof site.id === 'number' ? site.id : null,
    code: typeof site.code === 'string' ? site.code : null,
    name: typeof site.shortName === 'string'
      ? site.shortName
      : typeof site.name === 'string' ? site.name : null,
    siteType: typeof site.siteType === 'string' ? site.siteType : null,
  };
}
