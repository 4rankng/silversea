import { driverFinanceClient } from './driverFinanceClient';
import { api } from '../lib/api';
import { toQuery } from '../lib/http/query';
import { DRIVER } from '@tingting/shared';
import {
  DriverProgressEventType,
  TripPodFileType,
  TripPodStatus,
  type OperationalSiteContact, type DriverIncidentalCostType,
  type TripStatus,
  type ShipmentAccountingLockSummary,
  type VehicleAlert,
} from '@tingting/shared';
import { fileCommandFingerprint } from '../lib/api';
import type { FuelEvidenceReviewRecord } from './fuelEvidenceClient';
import type { DriverJourneyCard } from './driverJourneyBoard';
type DriverMilestoneEventType = DriverProgressEventType;

interface DriverTaskTripSummary {
  id: number;
  fulfillmentId: number | null;
  tripCode: string | null;
  departureDate: string;
  status: string;
  routeName: string | null;
  truckPlate: string | null;
  customerName: string | null;
  containerNumbers: string[];
}

export interface DriverTaskPairedOrdersView {
  date: string;
  active: DriverTaskTripSummary | null;
  next: DriverTaskTripSummary | null;
  firstOrderLate: boolean;
  allToday: DriverTaskTripSummary[];
  pair: {
    pairId: number;
    status: string;
    breakReason: string | null;
    emptyDistanceKm: string | null;
    combinedEfficiencyPercent: string | null;
    requiredGapMinutes: number | null;
    actualGapMinutes: number | null;
    lateByMinutes: number | null;
    first: DriverTaskTripSummary | null;
    second: DriverTaskTripSummary | null;
  } | null;
}

const DRIVER_TASK = {
  DETAIL: (fulfillmentId: number) => `/driver/me/fulfillments/${fulfillmentId}`,
  PROGRESS: (fulfillmentId: number) => `/driver/me/fulfillments/${fulfillmentId}/progress`,
  FUEL_EVIDENCE: (tripId: number) => `/driver/me/trips/${tripId}/fuel-evidence`,
  EVIDENCE: (fulfillmentId: number) => `/driver/me/fulfillments/${fulfillmentId}/evidence-status`,
  PODS: (fulfillmentId: number) => `/driver/me/fulfillments/${fulfillmentId}/pod`,
  POD_FILES: (fulfillmentId: number, submissionId: number) => `/driver/me/fulfillments/${fulfillmentId}/pod/${submissionId}/files`,
  POD_FILE: (fulfillmentId: number, submissionId: number, fileId: number) => `/driver/me/fulfillments/${fulfillmentId}/pod/${submissionId}/files/${fileId}`,
  /** SIL-1086 — replace a SAVED (submitted/accepted) e-POD file, history kept. */
  POD_FILE_REPLACE: (fulfillmentId: number, submissionId: number, fileId: number) => `/driver/me/fulfillments/${fulfillmentId}/pod/${submissionId}/files/${fileId}/replace`,
  POD_SUBMIT: (fulfillmentId: number, submissionId: number) => `/driver/me/fulfillments/${fulfillmentId}/pod/${submissionId}/submit`,
  COMPLETE: (fulfillmentId: number) => `/driver/me/fulfillments/${fulfillmentId}/complete`,
  INCIDENTAL_COSTS: (tripId: number) => `/driver/me/trips/${tripId}/incidental-costs`,
  // SIL-1132 — the saved row's document-kind declaration (Hóa đơn / Phiếu thu).
  INCIDENTAL_COST_EVIDENCE_KIND: (costId: number) => `/driver/me/incidental-costs/${costId}/evidence-kind`,
  COST_SUBMISSION_NOTE: (tripId: number) => `/driver/me/trips/${tripId}/cost-submission-note`,
  JOURNEY_BOARD: '/driver/me/journey-board',
  VEHICLE: '/driver/me/vehicle',
} as const;

// Journey-board wire types moved to ./driverJourneyBoard (structure-guard
// split — this file was at its frozen LOC ceiling).
export type { DriverJourneyBucket, DriverJourneyClassification, DriverJourneyCard } from './driverJourneyBoard';

/** The driver's current vehicle (topbar identity chip). */
export interface DriverVehicle {
  truckPlate: string | null;
}

export interface DriverTaskLeg {
  id: number;
  sequence: number;
  origin: string;
  destination: string;
  km: number;
  loadingType: string;
}

export interface DriverTaskContainer {
  id: number;
  /** Row optimistic-lock token (sent back as If-Unmodified-Since on PATCH). */
  updatedAt: string;
  containerNumber: string;
  sealNumber: string | null;
  containerTypeId: number | null;
  containerTypeName: string | null;
  containerTypeCode: string | null;
  cargoWeightKg: string | null;
}

export interface DriverTaskPodFile {
  id: number;
  fileType: TripPodFileType;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  downloadUrl?: string | null;
}

/** SIL-1086 (K2.57) — one replaced-out version of a saved e-POD file. */
export interface DriverTaskPodFileRevision {
  id: number;
  fileId: number;
  fileType: TripPodFileType;
  label: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  revision: number;
  uploadedAt: string;
  uploadedByName: string | null;
  replacedAt: string;
  replacedByName: string | null;
}

export interface DriverTaskPodSubmission {
  id: number;
  tripId: number;
  fulfillmentId: number | null;
  submissionVersion: number;
  status: TripPodStatus;
  sourceTripVersion: number;
  version: number;
  createdAt: string;
  updatedAt?: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  acceptedAt: string | null;
  supersedesSubmissionId: number | null;
  files: DriverTaskPodFile[];
  /** SIL-1086 — replaced-out versions of this submission's files, newest first. */
  fileRevisions?: DriverTaskPodFileRevision[];
  /** The API's own completeness verdict (trip-pod.service builds it with the
   *  shared mode-aware required set): the mode's required evidence types the
   *  submission does NOT carry. The driver screens derive their readiness
   *  claims from THIS verdict — the UI never claims a complete evidence set
   *  while the API still reports one missing. */
  missingRequiredFileTypes?: TripPodFileType[];
  /** API review readiness: submitted AND nothing missing. Informational — a
   *  DRAFT is never review-ready even when its evidence set is complete. */
  isReadyForReview?: boolean;
}

export interface DriverTaskMilestoneEvent {
  id: number;
  tripId: number;
  driverId: number;
  eventType: DriverProgressEventType;
  occurredAt: string;
  note: string | null;
  recordedBy: number | null;
  createdAt: string;
}

export interface DriverTaskEvidenceStatus {
  ready: boolean;
  currentTripVersion?: number;
  missingItems: Array<{
    code: string;
    label: string;
    reason?: string | null;
  }>;
  hasDeliveredMilestone?: boolean;
  hasSubmittedPod?: boolean;
}

/** Wave 7 (SIL-676/SIL-638 TC3-T3) — the backend-composed per-leg cost
 *  breakdown. Every number is present: tolls 0 / surcharge 0 are honest
 *  computed values, never gaps. Integer VND.
 *  r4: `tollZeroReason` names why the VETC net is 0 (`route_chua_cau_hinh_
 *  tram` = the route has no toll stations configured) — the same marker the
 *  settlements record carries; the twin of the backend law constant. */
export const VETC_ROUTE_UNCONFIGURED_WARNING =
  'Route chưa cấu hình trạm thu VETC — cần nhập để tính';

export interface DriverTripCostBreakdown {
  freight: number;
  tolls: number;
  tollZeroReason?: 'route_chua_cau_hinh_tram' | null;
  salary: number;
  surcharge: number;
  fuel: number;
  allowance: number;
  totalCost: number;
}

/** Wire row of a saved driver incidental cost — create result and list item
 *  share one shape. */
export interface DriverIncidentalCostView {
  id: number;
  tripId: number;
  driverId: number;
  costType: DriverIncidentalCostType;
  amount: string;
  occurredAt: string;
  note: string | null;
  receiptStorageKey: string | null;
  createdAt: string;
  costGroup?: string | null;
  feeName?: string | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  /** Step 2 evidence classification (Hóa đơn / Phiếu thu). Legacy rows stay
   *  null — never backfilled; only a re-open writes a value. */
  evidenceKind?: 'INVOICE' | 'RECEIPT' | null;
}

/** One driver cost row on the write path (single create body and `…/batch`
 *  items). */
export interface DriverIncidentalCostItem {
  feeNormCode?: string; expenseTypeCode?: string;
  costType: DriverIncidentalCostType; amount: number; occurredAt: string; note?: string; receiptStorageKey?: string;
  costGroup?: 'DRIVER_SHIPMENT' | 'DRIVER_ROAD'; feeName?: string;
  /** Lot costs only (the evidence selector is scoped to `DRIVER_SHIPMENT`).
   *  `RECEIPT` without a photo is refused server-side. */
  evidenceKind?: 'INVOICE' | 'RECEIPT';
  /** SIL-1465 — the Phiếu-thu paper số ("Số phiếu thu (tùy chọn)"), RECEIPT
   *  lane only. */
  receiptNumber?: string;
  invoiceNumber?: string; invoiceDate?: string;
}

export interface DriverTaskDetail {
  id: number;
  version: number;
  tripCode: string | null;
  status: TripStatus;
  departureDate: string;
  plannedStartAt?: string | null;
  routeName: string | null;
  truckPlate: string | null;
  trailerPlate: string | null;
  trailerType: string | null;
  customerName: string | null;
  cargoTypeName: string | null;
  tradeDirection?: string | null;
  fuelLiters: string | null;
  fuelMode: string | null;
  fuelSupplierName: string | null;
  totalRoadAllowance: string | null;
  driverSalary: string | null;
  /** Wave 7 (SIL-638 TC3-T3) — the explicit per-leg cost breakdown the
   *  Chi phí chuyến section reads; present once the backend composes it. */
  costBreakdown?: DriverTripCostBreakdown | null;
  hasReturnCargo: boolean | null;
  notes: string | null;
  /** 27.8 cost-section Ghi chú — driver-written note for accounting re-check
   *  of auto-recorded costs (Tiền đường / Phí Lạch Huyện). */
  costSubmissionNote: string | null;
  customerReference: string | null;
  paperOrderCollectedAt?: string | null;
  paperOrderCollectedBy?: number | null;
  paperOrderCollectedByName?: string | null;
  accountingLock: ShipmentAccountingLockSummary | null;
  instructions?: {
    contactName: string | null;
    contactPhone: string | null;
    notes: string | null;
  } | null;
  fuelEvidenceReviews?: FuelEvidenceReviewRecord[];
  containers: DriverTaskContainer[];
  /** SIL-1382 (DRI-03) — the ACTIVE Kẹp/Kết-hợp partner leg's own container
   *  cards + fulfillment id (its edits authorize against its own trip; the
   *  partner belongs to the same driver). Null when unpaired/broken. */
  partner?: {
    tripId: number;
    fulfillmentId: number;
    containers: DriverTaskContainer[];
  } | null;
  legs: DriverTaskLeg[];
  fulfillment?: {
    id: number;
    code: string | null;
    taskCode: string | null;
    /** Driver-facing business document number (Số Bill on IMPORT, Số Booking
     *  on EXPORT) — the header title. `code` is the internal SHP- key and is
     *  never shown as the driver's title. */
    documentNumber: string | null;
    type: string | null;
    modeLabel?: string | null;
    factoryName: string | null;
    factoryShortName: string | null;
    /** Canonical full site name — the full-name row renders this. */
    factoryFullName?: string | null;
    /** Factory site street address (own "Địa chỉ nhà máy" row in the grid). */
    factoryAddress: string | null;
    /** SIL-1516 (DRI-01) — the drop point's own full address (snapshot
     *  deliverySite, live-master fallback): completes the portless-IMPORT
     *  fallback rows' 'name, address' composite when the factory has none. */
    deliverySiteAddress?: string | null;
    /** Kho site phone — the warehouse-phone row always renders, tel link or "—". */
    khoPhone: string | null;
    factoryContacts?: OperationalSiteContact[];
    pickupPortName: string | null;
    dropPortName: string | null;
    /** Stage-2 empty-container return depot — rendered in its own row only
     *  when it names a different place than the delivery point. */
    returnDepotName?: string | null;
    pickupWarehouseName: string | null;
    dropWarehouseName: string | null;
    lclWarehouseName: string | null;
    plannedAt: string | null;
    contactName: string | null;
    contactPhone: string | null;
    driverNotes: string | null;
    routeSummary: string | null;
    siteRules: string[];
    invoiceInfo: DriverFulfillmentInvoiceInfo | null;
    containerSealPhotos: DriverContainerSealPhoto[];
  } | null;
  currentPod?: DriverTaskPodSubmission | null;
  podHistory?: DriverTaskPodSubmission[];
  /** TC-DA-001: canonical tag pool (board embed contract, 320aad6b); FE resolves chips via @tingting/shared parseDriverTaskNote. */
  knownTagLabels?: string[];
  /** SIL-636 — ACTIVE ghép-chuyến pair driving the driver-app [KẸP]/[KẾT HỢP]
   *  tag (same resolution as the journey board: stamp + ACTIVE). Null when
   *  unpaired or broken. Display-only; TC8/TC9 gating is another ticket. */
  pairKind: 'KEP' | 'KET_HOP' | null;
  /** Other leg's trip id — internal key, never rendered (internal-ids law). */
  partnerTripId: number | null;
  /** TC-DA-005: customer master-data invoice block — hidden when null. */
  invoiceMaster?: DriverInvoiceMaster | null;
  /** Factory's own invoice identity — explicit party attribution; null when
   *  the factory site has no invoice configuration. */
  invoiceFactory?: DriverInvoiceFactory | null;
}

export interface DriverInvoiceMaster {
  taxCode: string | null;
  companyName: string | null;
  address: string | null;
}

/** Factory's own invoice identity (site fee-invoice profile; null when the
 *  site has no invoice configuration — the section shows an honest empty
 *  state, never the customer's data). */
export interface DriverInvoiceFactory {
  name: string | null;
  address: string | null;
  taxCode: string | null;
}

export interface DriverContainerSealPhoto {
  id: number;
  type: 'CONTAINER' | 'SEAL' | 'DELIVERY_NOTE';
  storageKey: string;
  uploadedAt: string;
}

export interface DriverFulfillmentInvoiceInfo {
  liftFeeInvoiceName: string | null;
  liftFeeInvoiceAddress: string | null;
  liftFeeTaxCode: string | null;
  dropFeeInvoiceName: string | null;
  dropFeeInvoiceAddress: string | null;
  dropFeeTaxCode: string | null;
  cleaningInvoiceName: string | null;
  cleaningInvoiceAddress: string | null;
  cleaningTaxCode: string | null;
}

interface DriverFulfillmentDetailResponse {
  fulfillmentId: number;
  shipmentId: number;
  shipmentCode: string | null;
  bookingRef: string | null;
  blNumber: string | null;
  cargoMode: 'FCL' | 'LCL' | null;
  tradeDirection?: string | null;
  fulfillmentType: string;
  tripId: number;
  tripVersion: number;
  factoryName: string | null;
  factoryShortName: string | null;
  factoryFullName: string | null;
  factoryAddress: string | null;
  deliverySiteAddress?: string | null;
  khoPhone: string | null;
  factoryContacts?: OperationalSiteContact[];
  invoiceMaster: DriverInvoiceMaster | null;
  invoiceFactory: DriverInvoiceFactory | null;
  knownTagLabels: string[];
  pickupLocation: string | null;
  deliveryLocation: string | null;
  returnDepotName: string | null;
  contactName: string | null;
  contactPhone: string | null;
  driverNotes: string | null;
  siteSnapshot: Record<string, unknown>;
  invoiceInfo: DriverFulfillmentInvoiceInfo | null;
  containerSealPhotos: DriverContainerSealPhoto[];
  /** SIL-636 — ACTIVE pair for the [KẸP]/[KẾT HỢP] tag (top level, like
   *  tradeDirection: spreading wire.trip alone would drop it). */
  pairKind?: 'KEP' | 'KET_HOP' | null;
  partnerTripId?: number | null;
  /** SIL-1382 (DRI-03) — the partner leg's own container cards (number/
   *  seal/type/weight) + its fulfillment id, so 'Số cont & seal' renders
   *  both cards of a Kẹp pair side by side. */
  partner?: {
    tripId: number;
    fulfillmentId: number;
    containers: DriverTaskContainer[];
  } | null;
  evidenceStatus: {
    ready: boolean;
    missing: string[];
    hasDeliveredMilestone: boolean;
    hasSubmittedPod: boolean;
  };
  podSubmissions: Array<Omit<DriverTaskPodSubmission,
    'tripId' | 'fulfillmentId' | 'createdAt' | 'rejectedAt' | 'acceptedAt'>>;
  trip: DriverTaskDetail;
}

function mapPodSubmission(
  submission: DriverFulfillmentDetailResponse['podSubmissions'][number],
  wire: Pick<DriverFulfillmentDetailResponse, 'tripId' | 'fulfillmentId'>,
): DriverTaskPodSubmission {
  return {
    ...submission,
    tripId: wire.tripId,
    fulfillmentId: wire.fulfillmentId,
    createdAt: submission.submittedAt ?? submission.reviewedAt ?? '',
    rejectedAt: submission.status === TripPodStatus.REJECTED ? submission.reviewedAt : null,
    acceptedAt: submission.status === TripPodStatus.ACCEPTED ? submission.reviewedAt : null,
  };
}

function mapFulfillmentDetail(wire: DriverFulfillmentDetailResponse): DriverTaskDetail {
  const podHistory = wire.podSubmissions.map((submission) => mapPodSubmission(submission, wire));
  const deliverySite = wire.siteSnapshot.deliverySite as Record<string, unknown> | null | undefined;
  const currentPod = podHistory[0] ?? null;
  return {
    ...wire.trip,
    containers: wire.trip.containers ?? [],
    legs: wire.trip.legs ?? [],
    version: wire.tripVersion,
    // Spec A6 cross-check: tradeDirection lives at the wire top level (next to
    // cargoMode/driverNotes), not inside wire.trip — spreading wire.trip alone
    // dropped it, leaving DriverContainerCard's IMPORT advisory permanently off.
    tradeDirection: wire.tradeDirection ?? null,
    // SIL-636: same top-level pattern — the pair tag fields ride the detail
    // wire next to tradeDirection and must be mapped explicitly.
    pairKind: wire.pairKind ?? null,
    partnerTripId: wire.partnerTripId ?? null,
    // SIL-1382 (DRI-03): the partner leg's own container cards.
    partner: wire.partner ?? null,
    fulfillment: {
      id: wire.fulfillmentId,
      code: wire.shipmentCode,
      taskCode: wire.shipmentCode,
      // Business document number for the driver-facing title: Số Bill (IMPORT)
      // or Số Booking (EXPORT), resolved direction-first. The internal
      // shipmentCode above stays the ops/system key and never titles the screen.
      documentNumber: wire.tradeDirection === 'IMPORT'
        ? (wire.blNumber ?? wire.bookingRef ?? null)
        : wire.tradeDirection === 'EXPORT'
          ? (wire.bookingRef ?? wire.blNumber ?? null)
          : (wire.blNumber ?? wire.bookingRef ?? null),
      type: wire.fulfillmentType,
      modeLabel: wire.cargoMode,
      factoryName: wire.factoryName,
      factoryShortName: wire.factoryShortName,
      factoryFullName: wire.factoryFullName ?? null,
      factoryAddress: wire.factoryAddress,
      deliverySiteAddress: wire.deliverySiteAddress ?? null,
      khoPhone: wire.khoPhone,
      factoryContacts: wire.factoryContacts ?? [],
      pickupPortName: wire.pickupLocation,
      dropPortName: wire.deliveryLocation,
      returnDepotName: wire.returnDepotName ?? null,
      pickupWarehouseName: wire.pickupLocation,
      dropWarehouseName: wire.deliveryLocation,
      lclWarehouseName: wire.cargoMode === 'LCL' ? wire.pickupLocation : null,
      plannedAt: wire.trip.plannedStartAt ?? null,
      contactName: wire.contactName,
      contactPhone: wire.contactPhone,
      driverNotes: wire.driverNotes ?? null,
      routeSummary: wire.trip.routeName,
      siteRules: typeof deliverySite?.strictRules === 'string' && deliverySite.strictRules.trim()
        ? [deliverySite.strictRules.trim()]
        : [],
      invoiceInfo: wire.invoiceInfo,
      containerSealPhotos: wire.containerSealPhotos,
    },
    currentPod,
    podHistory,
    // TC-DA-001/005: tag pool + customer master invoice block ride the detail
    // wire; chips resolve FE-side via @tingting/shared parseDriverTaskNote.
    knownTagLabels: wire.knownTagLabels ?? [],
    invoiceMaster: wire.invoiceMaster ?? null,
    invoiceFactory: wire.invoiceFactory ?? null,
  };
}

export interface DriverTripBasic {
  id: number;
  shipmentId: number | null;
  fulfillmentId: number | null;
  tripCode: string | null;
  departureDate: string | null;
  plannedStartAt: string | null;
  status: string;
  routeName: string | null;
  truckPlate: string | null;
  customerName: string | null;
  notes: string | null;
}

export const driverClient = {
  getTrips: async () => {
    return api.get<{
      items: Array<{
        id: number;
        fulfillmentId: number | null;
        departureDate: string;
        status: string;
        driverSalary: string | null;
        routeName: string | null;
        truckPlate: string | null;
      }>;
    }>(DRIVER.TRIPS);
  },

  getPenalties: async (params?: { dateFrom: string; dateTo: string }) => {
    return api.get<
      | Array<{
          id: number;
          driverId: number;
          tripId: number | null;
          tripCode?: string | null;
          reasonId: number | null;
          customReason: string | null;
          amount: string;
          date: string;
          reasonText?: string;
        }>
      | {
          items: Array<{
            id: number;
            driverId: number;
            tripId: number | null;
            tripCode?: string | null;
            reasonId: number | null;
            customReason: string | null;
            amount: string;
            date: string;
            reasonText?: string;
          }>;
        }
    >(`${DRIVER.PENALTIES}${toQuery(params)}`);
  },

  /** N5 / B4 — overdue/due reminders for the driver's truck. */
  getVehicleAlerts: async () => {
    return api.get<{ items: VehicleAlert[] }>(DRIVER.VEHICLE_ALERTS);
  },

  /** M8.3 — paired-orders-per-day view (active + next of ONE day,
   *  firstOrderLate). `date` (YYYY-MM-DD) selects the day (SIL-664); omitted
   *  → the backend defaults to today. */
  getPairedOrders: async (date?: string) => {
    return api.get<DriverTaskPairedOrdersView>(`${DRIVER.TWO_ORDERS}${toQuery({ date })}`);
  },

  /** M8.4 — list a trip's progress events (timeline, oldest-first). */
  listProgress: async (tripId: number) => {
    return api.get<{ items: DriverTaskMilestoneEvent[] }>(DRIVER_TASK.PROGRESS(tripId));
  },

  /**
   * M8.4 — record a progress event. The `idempotencyKey` is sent in the
   * `Idempotency-Key` header so an explicit retry returns the original
   * event instead of duplicating (PRD M08-04-03, Q23). Returns the event +
   * a flag the caller can ignore (the HTTP status 201/200 distinction is
   * handled by the api wrapper resolving either as success).
   */
  recordProgress: async (
    tripId: number,
    body: {
      eventType: DriverMilestoneEventType;
      occurredAt: string;
      note?: string;
      expectedVersion?: number;
      fulfillmentId?: number;
    },
    idempotencyKey: string,
  ) => {
    return api.post<DriverTaskMilestoneEvent>(DRIVER_TASK.PROGRESS(tripId), body, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  // SIL-1346: month/year ride the query so the Tháng chip scopes the board
  // in SQL (out-of-month trips never load); absent params keep the old
  // unscooped read.
  getJourneyBoard: async (month?: number, year?: number) => {
    const query = month != null && year != null ? toQuery({ month, year }) : '';
    const wire = await api.get<{ items: DriverJourneyCard[]; knownTagLabels?: string[] }>(`${DRIVER_TASK.JOURNEY_BOARD}${query}`);
    return { items: wire.items, knownTagLabels: wire.knownTagLabels ?? [] };
  },

  /** Topbar identity chip — the driver's current vehicle plate. */
  getVehicle: async () => {
    return api.get<DriverVehicle>(DRIVER_TASK.VEHICLE);
  },

  /** Card 20260915_1: ownership-enforced trip detail by TRIP id — the page
   *  resolves fulfillmentId from this payload before fulfillment-scoped calls
   *  (ad-hoc trips carry fulfillmentId null and never hit them). */
  getDriverTrip: async (tripId: number) => {
    return api.get<DriverTripBasic>(`/driver/me/trips/${tripId}`);
  },

  getTaskDetail: async (fulfillmentId: number) => {
    const wire = await api.get<DriverFulfillmentDetailResponse>(DRIVER_TASK.DETAIL(fulfillmentId));
    return mapFulfillmentDetail(wire);
  },

  getEvidenceStatus: async (fulfillmentId: number) => {
    const wire = await api.get<DriverFulfillmentDetailResponse['evidenceStatus']>(DRIVER_TASK.EVIDENCE(fulfillmentId));
    return {
      ready: wire.ready,
      missingItems: wire.missing.map((label) => ({ code: label, label })),
      hasDeliveredMilestone: wire.hasDeliveredMilestone,
      hasSubmittedPod: wire.hasSubmittedPod,
    };
  },

  uploadFuelEvidence: async (args: {
    tripId: number;
    file: File;
    location?: {
      lat: number;
      lng: number;
      accuracy?: number;
      altitude?: number;
      timestamp?: number;
      source?: string;
      sampleCount?: number;
      bestAccuracy?: number;
      elapsedMs?: number;
    } | null;
  }) => {
    const formData = new FormData();
    formData.append('file', args.file);
    if (args.location) {
      formData.append('lat', String(args.location.lat));
      formData.append('lng', String(args.location.lng));
      if (args.location.accuracy != null) formData.append('accuracy', String(args.location.accuracy));
      if (args.location.altitude != null) formData.append('altitude', String(args.location.altitude));
      if (args.location.timestamp != null) formData.append('gpsAt', String(args.location.timestamp));
      if (args.location.source) formData.append('source', args.location.source);
      if (args.location.sampleCount != null) formData.append('sampleCount', String(args.location.sampleCount));
      if (args.location.bestAccuracy != null) formData.append('bestAccuracy', String(args.location.bestAccuracy));
      if (args.location.elapsedMs != null) formData.append('elapsedMs', String(args.location.elapsedMs));
    }
    const retryFingerprint = [
      'driver-fuel-evidence',
      fileCommandFingerprint(args.file),
      args.tripId,
    ].join(':');
    return api.upload(DRIVER_TASK.FUEL_EVIDENCE(args.tripId), formData, {
      retryFingerprint,
    }) as Promise<FuelEvidenceReviewRecord>;
  },

  createPodSubmission: async (
    tripId: number,
    body: { expectedVersion: number },
    idempotencyKey: string,
  ) => {
    return api.post<DriverTaskPodSubmission>(DRIVER_TASK.PODS(tripId), body, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  attachPodFile: async (args: {
    tripId: number;
    submissionId: number;
    fileType: TripPodFileType;
    expectedVersion: number;
    file: File;
  }) => {
    const formData = new FormData();
    formData.append('file', args.file);
    formData.append('fileType', args.fileType);
    formData.append('expectedVersion', String(args.expectedVersion));
    const fingerprint = [
      'driver-pod-file',
      fileCommandFingerprint(args.file),
      args.tripId,
      args.submissionId,
      args.fileType,
      args.expectedVersion,
    ].join(':');
    return api.upload(DRIVER_TASK.POD_FILES(args.tripId, args.submissionId), formData, {
      retryFingerprint: fingerprint,
    }) as Promise<DriverTaskPodSubmission>;
  },

  /** e-POD file blob — authenticated fetch for thumbnails + fullscreen viewer. */
  downloadPodFile: async (fulfillmentId: number, fileId: number): Promise<Blob> => {
    return api.getBlob(`/driver/me/fulfillments/${fulfillmentId}/pod-files/${fileId}`);
  },

  /** SIL-1086 — replaced-out version blob, for the history viewer/download. */
  downloadPodRevision: async (fulfillmentId: number, revisionId: number): Promise<Blob> => {
    return api.getBlob(`/driver/me/fulfillments/${fulfillmentId}/pod-file-revisions/${revisionId}`);
  },

  /**
   * SIL-1086 (K2.57) — replace a file in a SAVED (submitted/accepted)
   * e-POD submission. The server keeps the old version as a history
   * revision, so the driver can correct an already-handed-in file without
   * losing the previous one.
   */
  replacePodFile: async (args: {
    fulfillmentId: number;
    submissionId: number;
    fileId: number;
    expectedVersion: number;
    file: File;
  }) => {
    const formData = new FormData();
    formData.append('file', args.file);
    formData.append('expectedVersion', String(args.expectedVersion));
    const fingerprint = [
      'driver-pod-file-replace',
      fileCommandFingerprint(args.file),
      args.fulfillmentId,
      args.submissionId,
      args.fileId,
      args.expectedVersion,
    ].join(':');
    return api.upload(DRIVER_TASK.POD_FILE_REPLACE(args.fulfillmentId, args.submissionId, args.fileId), formData, {
      retryFingerprint: fingerprint,
    }) as Promise<DriverTaskPodSubmission>;
  },

  /**
   * Card 071026212500 — take back a photo from the driver's own DRAFT
   * submission. The server refuses this once the submission is submitted, so
   * the button is a draft-only affordance and the 409 is not a surprise here.
   */
  removePodFile: async (args: {
    fulfillmentId: number;
    submissionId: number;
    fileId: number;
    expectedVersion: number;
    idempotencyKey: string;
  }) => {
    const fingerprint = [
      'driver-pod-file-remove',
      args.fulfillmentId,
      args.submissionId,
      args.fileId,
      args.expectedVersion,
    ].join(':');
    return api.delete<DriverTaskPodSubmission>(
      DRIVER_TASK.POD_FILE(args.fulfillmentId, args.submissionId, args.fileId),
      {
        body: JSON.stringify({ expectedVersion: args.expectedVersion }),
        headers: { 'Idempotency-Key': args.idempotencyKey },
        retryFingerprint: fingerprint,
      },
    );
  },

  createIncidentalCost: async (
    tripId: number,
    body: { feeNormCode?: string; expenseTypeCode?: string; costType: DriverIncidentalCostType; amount: number; occurredAt: string; note?: string; receiptStorageKey?: string; costGroup?: 'DRIVER_SHIPMENT' | 'DRIVER_ROAD'; feeName?: string; invoiceNumber?: string; invoiceDate?: string },
    idempotencyKey: string,
  ) => {
    return api.post<DriverIncidentalCostView>(DRIVER_TASK.INCIDENTAL_COSTS(tripId), body, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  /** Step 3 — all-or-nothing batch save: ONE Idempotency-Key covers the whole
   *  batch; a single invalid row rolls every row back, and the error message
   *  names the offending 1-based row. */
  createIncidentalCosts: async (
    tripId: number,
    items: DriverIncidentalCostItem[],
    idempotencyKey: string,
  ) => {
    return api.post<{ items: DriverIncidentalCostView[] }>(`${DRIVER_TASK.INCIDENTAL_COSTS(tripId)}/batch`, { items }, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  listIncidentalCosts: async (tripId: number) => {
    const wire = await api.get<{ items: DriverIncidentalCostView[] }>(DRIVER_TASK.INCIDENTAL_COSTS(tripId));
    return wire.items;
  },

  /** SIL-1132 — declare the document kind (Hóa đơn / Phiếu thu) on a SAVED
   *  cost row from the "Xem / bổ sung chứng từ" panel. Convergent field write:
   *  the row's `evidenceKind` becomes the chosen kind; replay-safe. */
  declareIncidentalCostEvidenceKind: async (args: { costId: number; evidenceKind: NonNullable<DriverIncidentalCostItem['evidenceKind']> }) => {
    return api.post<DriverIncidentalCostView>(DRIVER_TASK.INCIDENTAL_COST_EVIDENCE_KIND(args.costId), {
      evidenceKind: args.evidenceKind,
    });
  },

  /** 27.8 cost-section Ghi chú — driver-written note for accounting re-check. */
  updateCostSubmissionNote: async (tripId: number, note: string | null) => {
    const trimmed = note?.trim() ? note.trim() : null;
    return api.put<{ tripId: number; costSubmissionNote: string | null }>(
      DRIVER_TASK.COST_SUBMISSION_NOTE(tripId),
      { note: trimmed },
    );
  },

  uploadReceiptPhoto: async (args: { tripId: number; file: File }) => {
    const formData = new FormData();
    formData.append('file', args.file);
    formData.append('trip_id', String(args.tripId));
    formData.append('type', 'OTHER');
    const retryFingerprint = [
      'driver-incidental-cost-receipt',
      fileCommandFingerprint(args.file),
      args.tripId,
    ].join(':');
    return api.upload('/upload', formData, { retryFingerprint }) as Promise<{ storageKey: string; url: string }>;
  },

  uploadContainerOrSealPhoto: async (args: { tripId: number; type: 'CONTAINER' | 'SEAL'; file: File }) => {
    const formData = new FormData();
    formData.append('file', args.file);
    formData.append('trip_id', String(args.tripId));
    formData.append('type', args.type);
    const retryFingerprint = [
      'driver-container-seal-photo',
      fileCommandFingerprint(args.file),
      args.tripId,
      args.type,
    ].join(':');
    return api.upload('/upload', formData, { retryFingerprint }) as Promise<{ storageKey: string; url: string }>;
  },

  submitPod: async (
    tripId: number,
    submissionId: number,
    body: { expectedVersion: number },
    idempotencyKey: string,
  ) => {
    return api.post<DriverTaskPodSubmission>(DRIVER_TASK.POD_SUBMIT(tripId, submissionId), body, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  completeTrip: async (
    tripId: number,
    body: { expectedVersion: number },
    idempotencyKey: string,
  ) => {
    return api.post<DriverTaskDetail>(DRIVER_TASK.COMPLETE(tripId), body, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  // CR12-05 (SIL-1466) — runtime e-POD completion switch. Absent row or
  // false → photos optional at completion (UAT default); true → the
  // two-group e-POD set gates submit + complete (Go-live law).
  getEpodConfig: async () =>
    api.get<{ requireEpodOnComplete: boolean; updatedAt: string | null }>('/driver/me/epod-config'),

  ...driverFinanceClient,

};
