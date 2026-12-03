import type { ContainerClassification, DispatchClassification, OperationalSiteContact } from '@tingting/shared';
// Shipment API client — frontend transport layer for `/api/shipments/*`.
//
// Mirrors the `tripClient.ts` / `configClient.ts` pattern: thin helpers over
// the shared `api` fetch wrapper, with response shapes typed for the
// consuming hooks/pages. Today this covers the M10.1 clerk quick-create
// surface; later clerk/shipment operations (M10.2 doc entry, M10.3 handoff)
// grow this file.

import {
  SHIPMENTS,
  ShipmentStatus,
  TripPodFileType,
  TripPodStatus,
  type ShipmentCusWorkspaceDetail,
  type ShipmentLotStatusSummary,
  type ShipmentCusWorkspaceListResponse,
  type ShipmentCusContainerFlatResponse,
  type ShipmentCusFinanceConfirmationCreateInput,
  type ShipmentCusDocumentCustodyUpdateInput,
  type ShipmentDocumentDebtItem,
  type ShipmentDocumentSet,
  type ShipmentDocumentSetUpdateInput,
  type ShipmentCusLockInput,
  type ShipmentCusReopenRequestInput,
  type ShipmentCusContainerLineUpdateInput,
  type ShipmentCusContainerLineUpdateResult,
  type ShipmentCusContainerAddInput,
  type ShipmentCusContainerAddResult,
  type ShipmentCusContainerRemoveInput,
  type ShipmentCusContainerRemoveResult,
  type ShipmentCusContainerAppointmentCopyInput,
  type ShipmentCusContainerAppointmentCopyResult,
  type ShipmentCusContainerDeclarationCopyInput,
  type ShipmentCusContainerDeclarationCopyResult,
  type ShipmentCusContainerSortKey,
  type ShipmentCusWorkspaceSortKey,
  type ShipmentAccountingLockSummary,
} from '@tingting/shared';
import { api } from '../lib/api';

export interface ShipmentPricingBreakdownLine {
  label: string;
  quantity: number;
  amount: number;
  formula: string;
}

export interface ShipmentPricingProjection {
  readiness: 'READY' | 'MISSING_INPUT' | 'MISSING_AUTHORITY';
  message: string;
  /** SIL-1089 (K2.24) — the missing part the message names, as data
   *  ('loại hàng', 'tuyến đường', 'giá gốc', …); the cước block renders
   *  "Chưa xác định" + `Thiếu ${missingInput}`. Optional so a rolling deploy
   *  can lag the wire without breaking the block (absent → message only). */
  missingInput?: string | null;
  freightPrice: number | null;
  freightSource: 'TIER' | 'TABLE' | 'MANUAL' | null;
  freightFormula: string | null;
  expectedFuelSurcharge: number | null;
  expectedFuelLiters: number | null;
  estimationDate: string | null;
  breakdown: ShipmentPricingBreakdownLine[];
}

export interface ShipmentCarrierAllocationGroup {
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId: number | null;
  carrierName?: string | null;
  count20: number;
  count40: number;
  appointmentDate?: string | null;
}

export type ShipmentAccountingLock = ShipmentAccountingLockSummary;

/** Row shape returned by `/api/shipments/quick` and `/api/shipments/:id`. */
export interface Shipment {
  id: number;
  shipmentCode: string | null;
  version: number;
  customerId: number;
  /** Ad-hoc lot (Lệnh chạy ngoài, MDN §4.4) — customerId is null and the
   *  free-text raw fields carry the identity. Present on list/detail rows. */
  isAdHoc?: boolean;
  routeId?: number | null;
  responsibleUnitId: number | null;
  status: ShipmentStatus;
  bookingRef: string | null;
  blNumber: string | null;
  expectedDeliveryDate: string | null;
  pickupLocation: string | null;
  deliveryLocation: string | null;
  contactName: string | null;
  contactPhone: string | null;
  tradeDirection?: 'IMPORT' | 'EXPORT' | null;
  cargoMode?: 'FCL' | 'LCL' | null;
  operationalSiteId?: number | null;
  pickupWarehouseSiteId?: number | null;
  factoryName?: string | null;
  shippingLineName?: string | null;
  customsCutoffAt?: string | null;
  closingAt?: string | null;
  plannedReturnAt?: string | null;
  cargoWeightKg?: string | null;
  cargoVolumeCbm?: string | null;
  packageCount?: number | null;
  packageType?: string | null;
  /** SIL-1133 — "Mô tả hàng hóa" (hàng lẻ, optional). */
  cargoDescription?: string | null;
  operationalNotes?: string | null;
  createdBy: number | null;
  updatedBy: number | null;
  createdAt: string;
  updatedAt: string;
  pricingProjection?: ShipmentPricingProjection | null;
  carrierAllocationSummary?: ShipmentCarrierAllocationGroup[] | null;
  accountingLock?: ShipmentAccountingLock | null;
}

export interface ShipmentDispatchHandoff {
  id: number;
  shipmentId: number;
  status: 'UNSEEN' | 'SEEN' | 'ACCEPTED' | 'REJECTED';
}

/** Body for `POST /api/shipments/quick` — matches `quickCreateShipmentSchema`. */
export interface QuickCreateShipmentRequest {
  /** Null for ad-hoc orders (Lệnh chạy ngoài) — rawCustomerName carries the text. */
  customerId?: number | null;
  isAdHoc?: boolean;
  /** Combined save: containers ride the create transaction. */
  containers?: Array<ShipmentContainerBatch['containers'][number]>;
  rawCustomerName?: string | null;
  rawRouteName?: string | null;
  routeId?: number | null;
  cargoTypeId?: number | null;
  responsibleUnitId?: number | null;
  bookingRef?: string | null;
  blNumber?: string | null;
  // SIL-521: no lot-level declarationNumber on the create wire — per-cont only.
  expectedDeliveryDate?: string | null;
  pickupLocation?: string | null;
  deliveryLocation?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  tradeDirection?: 'IMPORT' | 'EXPORT' | null;
  cargoMode?: 'FCL' | 'LCL' | null;
  operationalSiteId?: number | null;
  pickupWarehouseSiteId?: number | null;
  /** SIL-765 — additional "Kho lấy hàng" points (2..N) of the same LCL lot. */
  additionalPickupWarehouses?: Array<{ siteId?: number | null; name?: string | null }>;
  factoryName?: string | null;
  shippingLineName?: string | null;
  customsCutoffAt?: string | null;
  closingAt?: string | null;
  plannedReturnAt?: string | null;
  cargoWeightKg?: string | number | null;
  cargoVolumeCbm?: string | number | null;
  packageCount?: number | null;
  packageType?: string | null;
  /** SIL-1133 — "Mô tả hàng hóa" (hàng lẻ, optional). */
  cargoDescription?: string | null;
  driverNotes?: string | null;
  /** @deprecated Use driverNotes for shipment write requests. */
  operationalNotes?: string | null;
  customerNotes?: string | null;
  /** Card 20260922_6 — cược-container intake tick + expected amount. */
  hasDeposit?: boolean;
  depositAmount?: number | null;
}

export interface ShipmentPricingPreviewRequest {
  customerId: number;
  routeId?: number | null;
  cargoMode?: 'FCL' | 'LCL' | null;
  cargoTypeId?: number | null;
  expectedDeliveryDate?: string | null;
  cargoWeightKg?: string | number | null;
  containerCount?: number | null;
  containerTypeIds?: number[];
}

/**
 * Quick-create a shipment (M10.1). The `idempotencyKey` is sent in the
 * `Idempotency-Key` header so a flaky-network resubmit returns the original
 * shipment instead of creating a duplicate (PRD M10-01-03, Q23 proposal).
 *
 * Caller is responsible for generating a fresh UUID v4 per form submission
 * attempt and reusing the SAME key for any retry of that attempt (e.g. when
 * the offline-queue lib lands and replays a queued request). The server
 * returns 201 on first create and 200 on an idempotent replay — both are
 * success states for the UI.
 */
export async function quickCreateShipment(
  body: QuickCreateShipmentRequest,
  idempotencyKey: string,
  // SIL-521: the create response no longer carries initialDeclarationId —
  // tờ khai is per-cont, entered after the lot exists.
): Promise<Shipment> {
  return api.post<Shipment>('/shipments/quick', body, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}

export async function getShipmentPricingPreview(
  body: ShipmentPricingPreviewRequest,
): Promise<ShipmentPricingProjection> {
  return api.post<ShipmentPricingProjection>('/shipments/pricing-preview', body);
}

// ─── M10.2 slice 3 — clerk doc-entry surface ────────────────────────────────
//
// The doc-entry page edits an existing DRAFT shipment's BL number + container
// set and (for MANAGER/ADMIN) dispatches it. Container numbers are validated
// server-side via ISO 6346 + duplicate-within-shipment checks (slice 1); the
// dispatch response carries `preDispatchWarnings` (slice 2) shown in a confirm
// dialog before the operator commits.

/** Container row on a shipment detail payload. */
export interface ShipmentContainer {
  id: number;
  shipmentId: number;
  containerTypeId: number | null;
  containerTypeCode?: string | null;
  containerTypeName?: string | null;
  containerNumber: string | null;
  sealNumber: string | null;
  cargoWeightKg: string | null;
  cargoVolumeCbm?: string | null;
  shippingLineName?: string | null;
  customerAppointmentAt?: string | null;
  pickupPortId?: number | null;
  dropoffPortId?: number | null;
  /** FB-107: Cảng nâng / Cảng hạ display names resolved server-side for the
   *  detail payload (short-name authority; the ad-hoc typed name stands in
   *  when no catalog port is picked). Absent on other endpoints' rows. */
  pickupPortName?: string | null;
  dropoffPortName?: string | null;
  /** Số tờ khai của riêng container này (card 261013200312, per-cont entry
   *  per the dev-lead ruling — CUS operational truth, distinct from the
   *  shipment_declarations entity). Present on GET /shipments/:id rows
   *  (listShipmentContainers selects the full table); the detail header
   *  falls back to it when the lot carries no lot-level declaration
   *  (CUS-11 / card 211026125915). */
  declarationNumber?: string | null;
  plannedCarrierType?: 'OWN' | 'EXTERNAL' | null;
  plannedExternalCarrierId?: number | null;
  plannedCarrierName?: string | null;
  plannedVehiclePlate?: string | null;
  /** Kind of the ACTIVE trip pair (Kẹp/Kết hợp) on this container's live trip — tag source. */
  pairKind?: 'KEP' | 'KET_HOP' | null;
  /** SIL-1020 (K3.40) — PHÂN LOẠI derived ACTIVE-pair-first on the server
   *  (the exact law /dispatch-detail renders), so every screen keeps one pair
   *  relation. Optional so a rolling deployment can lag the wire. */
  classification?: DispatchClassification;
  /** SIL-1020 (K3.40) — "tên lô ghép cùng": the partner leg's lot display
   *  name (Bill/Booking) while this leg rides an ACTIVE pair. */
  pairPartnerName?: string | null;
  notes: string | null;
}

export interface OperationalSite {
  id: number;
  customerId: number;
  code: string;
  name: string;
  shortName?: string;
  siteType: 'FACTORY' | 'WAREHOUSE';
  routeId: number | null;
  address: string;
  googleMapsUrl: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contacts?: OperationalSiteContact[];
  warehouseContactInfo: string | null;
  liftInfo: string | null;
  dropInfo: string | null;
  cleaningInfo: string | null;
  liftFeeInvoiceName: string | null;
  liftFeeInvoiceAddress: string | null;
  liftFeeTaxCode: string | null;
  /** SIL-941 (CUS-07) — thông tin xuất hóa đơn cấp nhà máy (MST, tên, địa chỉ). */
  invoiceName: string | null;
  invoiceAddress: string | null;
  invoiceTaxCode: string | null;
  strictRules: string | null;
  version: number;
}

/** Full detail payload returned by `GET /api/shipments/:id`. */
export interface ShipmentDetail {
  shipment: Shipment & {
    customerName: string | null;
    /** Factory display label resolved through `operational_sites` catalog
     *  when `factoryName` / shipment-level `operationalSiteId` are empty.
     *  Falls back to per-container `operationalSiteId` lookup. Mirrors the
     *  cus-workspace `effectiveFactoryNames` priority so the detail header
     *  agrees with the dashboard list (regression bug 2026-09-07). */
    effectiveFactoryName: string | null;
    /** FB-107: LCL "Kho lấy hàng" site display name + its site type, resolved
     *  from `shipments.pickup_warehouse_site_id` (short-name authority). Null
     *  when the lot never picked one. */
    pickupWarehouseSiteName: string | null;
    pickupWarehouseSiteType: 'FACTORY' | 'WAREHOUSE' | null;
    /** SIL-765 — additional "Kho lấy hàng" points (2..N) in display order;
     *  `siteName` is the catalog short name when the row picked a site. */
    additionalPickupWarehouses: Array<{
      id: number;
      siteId: number | null;
      siteName: string | null;
      name: string | null;
      position: number;
    }>;
    /** Route display label with the overview's authority (container route →
     *  lot route → ad-hoc rawRouteName) so both views name the same route
     *  (card 101026163040 / FB-074). */
    routeName: string | null;
  };
  containers: ShipmentContainer[];
  documents: ShipmentDocument[];
  declarations: ShipmentDeclaration[];
  statusHistory: ShipmentStatusHistoryEntry[];
  pendingChangeRequests: ShipmentChangeRequest[];
  podReviews: ShipmentPodReviewItem[];
  carrierAssignments: Array<{
    fulfillmentId: number;
    fulfillmentVersion: number;
    shipmentContainerId: number | null;
    containerTypeCode: string | null;
    containerTypeName: string | null;
    carrierType: 'OWN' | 'EXTERNAL' | null;
    externalCarrierId: number | null;
    externalCarrierName: string | null;
    // SIL-1508 (DIS-09) — external driver contact, live trip read-through
    // else planned fulfillment fields; seeds the PHÂN XE inputs and the
    // "Tài xế:" readback chip.
    externalDriverName?: string | null;
    externalDriverPhone?: string | null;
    /** SIL-1508 (DIS-09) — the row's stored dispatch estimates ('1500000' |
     *  null). The Sửa-lô drawer's contact save rides the atomic dispatch plan
     *  endpoint (/dispatch-detail's own), whose strict contract re-asserts
     *  these; the drawer echoes the stored values so a contact-only save can
     *  never erase the dispatcher's numbers. Optional wire fields: a stale
     *  fixture without them renders the row read-only. */
    plannedRevenue?: string | null;
    plannedCarrierCost?: string | null;
    /** SIL-1160 (K10.16) — the assignment rides a LIVE trip (not soft-deleted,
     *  not CANCELED): the edit form's per-container Xóa gate. Optional so a
     *  rolling deployment can lag the wire; absent → no trip fact (the gate
     *  falls back to the tờ khai reason only). */
    hasLiveTrip?: boolean;
  }>;
  /** SIL-688 r2: the lot holds a LIVE trip (not soft-deleted, not CANCELED)
   *  linked directly or through a fulfillment — the BE delete law. A planned
   *  carrier assignment (fulfillment without trip) is NOT a dispatch. */
  hasLiveTrips: boolean;
  accountingLock: ShipmentAccountingLock | null;
  /** SIL-1054 (K3.92) — active cost lock (Khóa lô trên Ghép bộ Debit):
   *  null khi mở khóa. The edit workspace refuses to arm on a locked lot,
   *  same law as accountingLock. */
  costLock?: {
    lockedAt: string;
    lockNote: string | null;
  } | null;
  /** SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the lot's original-document-set state
   *  (Còn thiếu · Đang bổ sung · Đã đủ + Người nhận/Ngày nhận thực tế). */
  documentSet: ShipmentDocumentSet;
  /** SIL-1095 (KB §1.4.3, K1.13) — the five-lane chi tiết lô status summary.
   *  Optional so a rolling deployment can lag the wire: absent → the block
   *  renders every lane with '—' (the status region never vanishes). */
  statusSummary?: ShipmentLotStatusSummary;
  /** Auto freight pricing (T1 engine): latest frozen snapshot — null when the
   *  engine never locked a price for this lot (ad-hoc / no dispatch yet). */
  freightRate?: {
    latest: ShipmentFreightRateLatestView | null;
    snapshotCount: number;
  } | null;
}

/** Latest frozen snapshot of GET /api/shipments/:id's `freightRate.latest`
 *  (toSnapshotView in freight-rate-snapshot-lifecycle.service.ts). The frozen
 *  system total is read-only; the debit-note override rides `override`. */
export interface ShipmentFreightRateLatestView {
  id: number;
  shipmentId: number;
  tripId: number | null;
  source: 'AUTO' | 'MANUAL';
  freightAmount: number;
  surchargeAmount: number;
  totalAmount: number;
  billedKm: number;
  liters: number;
  fuelDelta: number;
  sharePct: number;
  formula: string;
  computedAt: string;
  rateTermsId: number;
  pricingTableId: number;
  fuelNormId: number;
  fuelPricePeriodId: number;
  override: {
    id: number;
    systemCalculatedFreight: number;
    finalDebitFreight: number | null;
    overrideReason: string | null;
    overrideBy: number | null;
    overrideAt: string | null;
  } | null;
}

export interface ShipmentPodReviewFile {
  id: number;
  fileType: TripPodFileType;
  label: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  downloadUrl: string;
}

export interface ShipmentPodSubmission {
  id: number;
  tripId: number;
  fulfillmentId: number;
  submissionVersion: number;
  status: TripPodStatus;
  version: number;
  createdAt: string;
  submittedAt: string | null;
  submittedBy: number | null;
  reviewedAt: string | null;
  reviewedBy: number | null;
  rejectionReason: string | null;
  supersedesSubmissionId: number | null;
  sourceTripVersion: number;
  missingRequiredFileTypes: TripPodFileType[];
  isReadyForReview: boolean;
  files: ShipmentPodReviewFile[];
}

export interface ShipmentPodReviewItem {
  fulfillmentId: number;
  fulfillmentVersion: number;
  shipmentId: number;
  fulfillmentType: 'FCL_CONTAINER' | 'LCL_SHIPMENT';
  cargoMode: 'FCL' | 'LCL';
  shipmentContainerId: number | null;
  containerNumber: string | null;
  canceledAt: string | null;
  cancellationDisposition: 'REPLACED' | 'NOT_REQUIRED' | null;
  replacementFulfillmentId: number | null;
  notRequiredReason: string | null;
  required: boolean;
  tripId: number | null;
  tripCode: string | null;
  tripStatus: ShipmentStatus | 'CREATED' | 'IN_TRANSIT' | 'COMPLETED' | 'CANCELED' | null;
  tripVersion: number | null;
  driverName: string | null;
  currentSubmission: ShipmentPodSubmission | null;
  history: ShipmentPodSubmission[];
}

/** Body for `PUT /api/shipments/:id` — version is required (optimistic lock). */
export interface UpdateShipmentRequest {
  expectedVersion: number;
  customerId?: number | null;
  isAdHoc?: boolean;
  rawCustomerName?: string | null;
  rawRouteName?: string | null;
  routeId?: number | null;
  responsibleUnitId?: number | null;
  blNumber?: string | null;
  bookingRef?: string | null;
  expectedDeliveryDate?: string | null;
  pickupLocation?: string | null;
  deliveryLocation?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  tradeDirection?: 'IMPORT' | 'EXPORT' | null;
  cargoMode?: 'FCL' | 'LCL' | null;
  operationalSiteId?: number | null;
  pickupWarehouseSiteId?: number | null;
  factoryName?: string | null;
  shippingLineName?: string | null;
  customsCutoffAt?: string | null;
  closingAt?: string | null;
  plannedReturnAt?: string | null;
  cargoWeightKg?: string | number | null;
  cargoVolumeCbm?: string | number | null;
  packageCount?: number | null;
  packageType?: string | null;
  /** SIL-1133 — "Mô tả hàng hóa" (hàng lẻ, optional). */
  cargoDescription?: string | null;
  driverNotes?: string | null;
  /** @deprecated Use driverNotes for shipment write requests. */
  operationalNotes?: string | null;
  customerNotes?: string | null;
}

/** Body for `PUT /api/shipments/:id/containers` (full reconcile). */
export interface ShipmentContainerBatch {
  expectedVersion: number;
  carrierAllocations?: ShipmentCarrierAllocationGroup[];
  containers: Array<{
    id?: number;
    containerTypeId?: number | null;
    containerNumber?: string | null;
    sealNumber?: string | null;
    cargoWeightKg?: string | number | null;
    cargoVolumeCbm?: string | number | null;
    shippingLineName?: string | null;
    /** FCL route authority. Omitted updates preserve a pre-existing value. */
    routeId?: number | null;
    customerAppointmentAt?: string | null;
    pickupPortId?: number | null;
    dropoffPortId?: number | null;
    /** Per-container factory authority (SILVER L1). Omitted (never nulled)
     *  by surfaces that don't manage it, so the reconcile preserves it. */
    operationalSiteId?: number | null;
    /** SIL-701: số tờ khai per-cont. Same omission-preserves contract as
     *  routeId/operationalSiteId — an explicit null (or '') clears the stored
     *  number, an absent key keeps it. Same-lot repeats are legal. */
    declarationNumber?: string | null;
    /** SIL-638 TC5: CUS per-container intake classification. Omitted = SINGLE
     *  (the wire default), so a reconcile that carries no choice never
     *  restates a stored dispatch classification. Persistence stamp is the
     *  brief-sil-638-be contract. */
    classification?: ContainerClassification;
    notes?: string | null;
  }>;
}

/** Response shape from `PUT /api/shipments/:id/containers`. */
export interface ShipmentContainerBatchResponse {
  items: ShipmentContainer[];
  upsertedIds: number[];
  shipmentVersion: number;
  changeMode: 'DIRECT' | 'REQUESTED' | 'NOOP';
  changeRequestId: number | null;
  message?: string;
  notificationDelivered?: boolean;
}

export interface ShipmentCarrierAllocationAssignment {
  fulfillmentId: number;
  shipmentContainerId: number | null;
  plannedCarrierType: 'OWN' | 'EXTERNAL' | null;
  plannedExternalCarrierId: number | null;
  version: number;
}

export interface ShipmentCarrierAllocationResponse {
  shipment: Shipment;
  assignments: ShipmentCarrierAllocationAssignment[];
}

export interface ShipmentUpdateResponse extends Shipment {
  changeMode: 'DIRECT' | 'REQUESTED' | 'NOOP';
  changeRequestId: number | null;
  message?: string;
  notificationDelivered?: boolean;
}

export interface ShipmentDocument {
  id: number;
  shipmentId: number;
  type: 'BOOKING' | 'BL' | 'DO' | 'DECLARATION' | 'OTHER' | null;
  storageKey: string;
  uploadedBy: number | null;
  expiresAt: string | null;
  replacedBy: number | null;
  createdAt: string;
}

export interface ShipmentDeclaration {
  id: number;
  shipmentId: number;
  declarationNumber: string | null;
  issuedAt: string | null;
  scope: 'SINGLE' | 'SHARED' | null;
  note: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShipmentStatusHistoryEntry {
  id: number;
  shipmentId: number;
  fromStatus: ShipmentStatus | null;
  toStatus: ShipmentStatus;
  reason: string | null;
  changedBy: number | null;
  changedAt: string;
}

export interface ShipmentChangeRequest {
  id: number;
  shipmentId: number;
  sourceVersion: number;
  requestKind: 'PLAN_UPDATE' | 'CONTAINER_RECONCILE';
  requestedBy: number;
  beforeSnapshot: unknown;
  afterSnapshot: unknown;
  createdAt: string;
  requester: {
    id: number;
    fullName: string | null;
    username: string | null;
  } | null;
}

export interface ShipmentDeclarationRequest {
  declarationNumber?: string | null;
  issuedAt?: string | null;
  scope?: 'SINGLE' | 'SHARED';
  note?: string | null;
}

export interface ShipmentDocumentRequest {
  type: 'BOOKING' | 'BL' | 'DO' | 'DECLARATION' | 'OTHER';
  storageKey: string;
}

export interface ShipmentDocumentReplacementRequest {
  expectedVersion: number;
  storageKey: string;
  expiresAt?: string | null;
}

export interface ShipmentDocumentReplacementResponse extends ShipmentDocument {
  shipmentVersion: number;
}

export interface CompleteShipmentRequest {
  expectedVersion: number;
  vatRate: 0 | 0.05 | 0.08 | 0.1;
  confirmZeroRevenue: boolean;
  trips: Array<{
    tripId: number;
    expectedVersion: number;
  }>;
}

export interface CompleteShipmentResponse {
  shipment: Pick<Shipment, 'id' | 'shipmentCode' | 'status' | 'version'>;
  completedTripIds: number[];
  vatRate: CompleteShipmentRequest['vatRate'];
  replayed: boolean;
}

export interface CancelShipmentFulfillmentRequest {
  expectedVersion: number;
  disposition: 'REPLACED' | 'NOT_REQUIRED';
  reason: string;
}

export interface CancelShipmentFulfillmentResponse {
  shipment: Shipment;
  fulfillmentId: number;
  replacementFulfillmentId: number | null;
  shipmentVersion: number;
  replayed: boolean;
}

/** Dispatch master-plan: how much of the container demand has a planned carrier. */
export type ShipmentAllocationStatus = 'NOT_ALLOCATED' | 'PARTIALLY_ALLOCATED' | 'FULLY_ALLOCATED';

/** Dispatch master-plan FILTER contract. SIL-1154 (Q2 rule 2, KB Ch.4
 *  27/11): the bar offers the Q2 3 mức — NOT_ALLOCATED ('Chưa phân xe',
 *  absorbing the old date-locked 'Chờ phân nhà xe' split), PARTIALLY_ALLOCATED
 *  ('Còn cont chưa phân xe'), FULLY_ALLOCATED ('Đã phân xe'). PENDING_CARRIER
 *  (supersedes the 20260925_5/K4.7 five-bucket bar) stays on the wire for
 *  older clients only; the bar no longer sends it. The ROW payload keeps the
 *  derived ShipmentAllocationStatus wire enum — this type is the filter
 *  contract only. */
export type ShipmentAllocationFilter = 'NOT_ALLOCATED' | 'PARTIALLY_ALLOCATED' | 'FULLY_ALLOCATED' | 'PENDING_CARRIER';

/** K4.7 (SIL-952) — the Biển số scope: has any active fulfillment planned a
 *  plate ('Đã gán biển') or none has ('Chưa gán biển'). */
export type ShipmentPlateStatusFilter = 'PLATED' | 'UNPLATED';

/** Per-carrier 20'/40' planned allocation counts (dispatch master-plan chips). */
export interface ShipmentCarrierAllocationSummaryEntry {
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId: number | null;
  carrierLabel: string;
  count20: number;
  count40: number;
}

export interface ShipmentListItem extends Shipment {
  customerName: string | null;
  /** LCL "Kho lấy" — operational name (short-name authority) of the lot's
   *  `pickupWarehouseSiteId`, or null when the lot has not chosen one. The
   *  dispatch master plan's Cảng nâng column shows it for LCL rows, which own
   *  no container and therefore no container port pair. */
  pickupWarehouseSiteName?: string | null;
  /** Route operational name (short-name authority) for the master-plan
   *  primary line; null when the shipment has no route. */
  routeName?: string | null;
  /** All effective factory labels of the lot (container-site authority first,
   *  shipment-site fallback) — master plan lists every factory. */
  factoryNames?: string[];
  /** Factory operating notes ("Ghi chú nhà máy") for the notes column. */
  factoryNotes?: string | null;
  opsRecoveryNotes?: string[];
  /** Containers without a đóng/trả appointment; badge shows "Còn X/Y cont chưa chốt ngày đóng trả" when X > 0. */
  containersMissingAppointment?: number;
  containerTotal?: number;
  containerCount20: number;
  containerCount40: number;
  /** e.g. "2 x 40HC + 1 x 20DC" */
  containerTypeSummary: string | null;
  totalCargoWeightKg: number | null;
  allocationStatus: ShipmentAllocationStatus;
  carrierAllocationSummary: ShipmentCarrierAllocationSummaryEntry[];
  /** Per-instant container appointment groups (EPIC 2.4 mapping). One entry
   *  per distinct (appointment instant, effective factory) so the dispatch
   *  master-plan "Giờ:" cell can render N rows for multi-container lots
   *  whose containers have different close/return times. Mirrors the
   *  `appointmentGroups` shape from the CUS workspace list response. */
  appointmentGroups: ShipmentAppointmentGroup[];
  /** Per-container lift/drop pairs for the dispatch master-plan. Optional so
   *  a frontend can tolerate an older API during a rolling deployment. */
  containerPortGroups?: ShipmentContainerPortGroup[];
  /** FB-092 LCL grouping wire facts (flat, one shape for every surface). The
   *  list-summaries projection emits these; optional for older payloads. */
  costGroupId?: string | null;
  costGroupOrder?: number | null;
  actualTruckNo?: string | null;
  billingTruckNo?: string | null;
  costVehicleClassCode?: string | null;
  costVehicleClassName?: string | null;
  /** Active LCL_SHIPMENT fulfillment — the row-level face of the Sản lượng
   *  "Lẻ: N lô" count. The master-plan checkbox and Loại hàng filter read
   *  this (falling back to `cargoMode`) so their predicate matches the
   *  header count on real payloads. */
  hasActiveLclShipment?: boolean;
  /** K10.38 (SIL-972) — the rest of the FB-092 wire (list-summaries emits
   *  them; optional for older payloads). Group POSITION + LIVE SIZE feed the
   *  "Lẻ · Ghép (k/N)" label; the principal refs + orders feed the row's
   *  0₫/100% money reason. */
  revGroupId?: string | null;
  revGroupOrder?: number | null;
  costGroupMemberCount?: number | null;
  revGroupMemberCount?: number | null;
  /** The PRINCIPAL lot's Số Bill/Booking of the row's group (null when
   *  ungrouped or when the row IS the principal). */
  costGroupPrincipalRef?: string | null;
  revGroupPrincipalRef?: string | null;
}

export interface ShipmentContainerPortGroup {
  pickupPortName: string | null;
  dropoffPortName: string | null;
  /**
   * Business-zone local date for the cont appointment that produced this
   * port pair. Customer feedback L2 (24/08/2026) — the dispatch master-plan
   * grid uses this to recompute the Cảng nâng / Cảng hạ cells when the
   * user filters by a single day. `null` when the cont has no
   * customerAppointmentAt yet.
   */
  localDate?: string | null;
  containerSummary: string;
}

export interface ShipmentAppointmentGroup {
  /** ISO 8601 timestamp of the appointment instant (per-container). */
  at: string;
  /** Local-date in the business zone (Asia/Ho_Chi_Minh) — YYYY-MM-DD. */
  localDate: string;
  /** Backward-compatible operational label: the factory short name. */
  factoryName: string | null;
  /** Effective factory short name for operational surfaces. */
  factoryShortName: string | null;
  /** Effective factory full name for legal-document preparation. */
  factoryFullName: string | null;
  /** Compact per-type container summary, e.g. "1 x 40DC + 1 x 20DC". */
  containerSummary: string;
}

export interface ShipmentListResponse {
  items: ShipmentListItem[];
  total: number;
  page: number;
  limit: number;
  /** Present when includeDispatchSummary=true: cargo totals over the complete
   *  filtered set (never the loaded page). */
  dispatchSummary?: {
    totalFclContainers: number;
    size20ft: number;
    size40ft: number;
    sizeOther: number;
    lclFulfillments: number;
  };
}

/** Port option for a master-plan zone facet. */
export interface DispatchPortFacetItem {
  id: number;
  name: string;
  code: string | null;
}

export async function listZonePortFacets(zone: string, q?: string): Promise<{ items: DispatchPortFacetItem[] }> {
  const params = new URLSearchParams({ zone });
  if (q) params.set('q', q);
  return api.get<{ items: DispatchPortFacetItem[] }>(`/shipments/dispatch-zone-port-facets?${params.toString()}`);
}

/** Body for `POST /api/shipments/:id/dispatch` — "phát lệnh" for a fulfillment
 *  that already has a carrier/vehicle planned ("điều xe"). Mirrors the backend
 *  `fulfillmentDispatchSchema` (backend/src/routes/shipments/core.routes.ts). */
export interface DispatchShipmentRequest {
  fulfillmentId: number;
  expectedVersion: number;
  plannedStartAt: string;
  plannedEndAt: string;
  endTimeConfirmed: boolean;
  carrierType: 'OWN' | 'EXTERNAL';
  cargoTypeId?: number | null;
  truckId?: number | null;
  driverId?: number | null;
  trailerId?: number | null;
  containerTypeId?: number | null;
  pricingRateKey?: string | null;
  externalCarrierId?: number | null;
  externalCarrierVehicleId?: number | null;
  externalPlateNumber?: string | null;
  externalDriverName?: string | null;
  externalDriverPhone?: string | null;
  /** Warn-once overlap contract (card 061026172804 family): the dispatcher
   *  confirmed the completed-trip overlap warning and this is the retry. */
  rigOverlapCompletedConfirmed?: boolean;
  /** Card B 18/10 (B.2) — the plate-less EXTERNAL issue warn-once retry: the
   *  first attempt is refused with PLATE_DEFERRED_CONFIRM; the operator's
   *  confirmed retry carries this flag. */
  plateDeferredConfirmed?: boolean;
  /** SIL-638 TC6(2) — the Kẹp weight soft warn-once retry: the first attempt
   *  is refused with KEP_WEIGHT_WARNING; the confirmed retry carries this
   *  flag (parsed by fulfillmentDispatchSchema, routes/shipments/core). */
  kepWeightWarningConfirmed?: boolean;
}

/** Response from `POST /api/shipments/:id/dispatch` — the trip it created (or
 *  reused, on idempotency replay) plus the fulfillment's fresh version. */
export interface DispatchShipmentResponse {
  fulfillmentId: number;
  version: number;
  trip: {
    id: number;
    version: number;
    tripCode: string | null;
    status: string;
    plannedStartAt: string | null;
    plannedEndAt: string | null;
    carrierType: 'OWN' | 'EXTERNAL';
    truckId: number | null;
    trailerId: number | null;
    driverId: number | null;
    externalCarrierId: number | null;
    externalPlateNumber: string | null;
    externalDriverName: string | null;
    externalDriverPhone: string | null;
  };
  notification: { type: string; deliveredInApp: boolean; pushAttempted: boolean };
  /** SIL-591 (id 691) — the issued lot's ghép-trả-ĐV siblings the backend
   *  auto-issued on the SAME rig in the same transaction. The grid flips
   *  these rows to "Đã phát lệnh" together with the primary. */
  autoIssuedSiblings?: Array<{
    shipmentId: number;
    fulfillmentId: number;
    tripId: number;
    billNumber: string | null;
    bookingRef: string | null;
  }>;
  /** SIL-591 — siblings the cascade could not issue, each with the guard's
   *  own message (chưa gán tài xế, chưa có tuyến, xung đột thật sự…). */
  failedSiblings?: Array<{ shipmentId: number; message: string }>;
  replayed: boolean;
}

/** Fetch the full detail (shipment + containers + documents + …). */
export async function getShipmentDetail(id: number): Promise<ShipmentDetail> {
  return api.get<ShipmentDetail>(`/shipments/${id}`);
}

/** Update BL number (and optionally other fields) — version-gated (409 on stale). */
export async function updateShipmentOperationalNotes(
  id: number,
  data: { expectedVersion: number; operationalNotes: string | null },
  idempotencyKey?: string,
): Promise<ShipmentDetail & { version: number }> {
  return api.patch<ShipmentDetail & { version: number }>(`/shipments/${id}/operational-notes`, data, {
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });
}

export async function updateShipment(
  id: number,
  body: UpdateShipmentRequest,
): Promise<ShipmentUpdateResponse> {
  return api.put<ShipmentUpdateResponse>(`/shipments/${id}`, body);
}

/** Full-reconcile the shipment's container set (slice-1 validation applies). */
export async function saveShipmentContainers(
  id: number,
  body: ShipmentContainerBatch,
): Promise<ShipmentContainerBatchResponse> {
  return api.put<ShipmentContainerBatchResponse>(`/shipments/${id}/containers`, body);
}

export async function saveShipmentCarrierAllocations(
  id: number,
  body: { expectedVersion: number; carrierAllocations: ShipmentCarrierAllocationGroup[] },
  idempotencyKey?: string,
  /** `partial` allows under-allocation (dispatch master-plan). Default: exact. */
  mode?: 'partial',
): Promise<ShipmentCarrierAllocationResponse> {
  const suffix = mode === 'partial' ? '?mode=partial' : '';
  return api.post<ShipmentCarrierAllocationResponse>(`/shipments/${id}/carrier-allocations${suffix}`, body, {
    headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() },
  });
}

export async function listOperationalSites(customerId: number): Promise<OperationalSite[]> {
  const response = await api.get<{ items: OperationalSite[] }>(
    `/shipments/operational-sites?customerId=${encodeURIComponent(customerId)}`,
  );
  return response.items;
}

/**
 * Card 261022093245 (Zalo 22/10): the SHARED Kho (CFS/Cảng) catalog — every
 * active warehouse across ALL customers. A CFS/depot is shared infrastructure,
 * not a per-customer assignment, so the LCL "Kho lấy hàng (CFS/Cảng)" picker
 * reads this list; the customer's own warehouses are simply part of it.
 */
export async function listSharedWarehouseSites(): Promise<OperationalSite[]> {
  const response = await api.get<{ items: OperationalSite[] }>(
    '/shipments/operational-sites?scope=shared',
  );
  return response.items;
}

// Settlement contracts live in ./shipmentDebit — re-exported so the
// historical import path keeps working (guard-debt extraction).
export * from './shipmentDebit';


/** Body for `POST /api/shipments/operational-sites`. Optional fields may be null. */
export interface CreateOperationalSiteBody {
  customerId: number;
  code: string;
  name: string;
  shortName: string;
  siteType: 'FACTORY' | 'WAREHOUSE';
  routeId?: number | null;
  address: string;
  googleMapsUrl?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contacts?: OperationalSiteContact[];
  liftFeeInvoiceName?: string | null;
  liftFeeInvoiceAddress?: string | null;
  liftFeeTaxCode?: string | null;
  invoiceName?: string | null;
  invoiceAddress?: string | null;
  invoiceTaxCode?: string | null;
  strictRules?: string | null;
}

/**
 * Create a customer-owned factory/warehouse from the intake form so a user is
 * never blocked by an empty dropdown. Mirrors the operational-site schema on
 * the backend; the service reconciles by `(customerId, code)` so re-submitting
 * the same code updates the live master row.
 */
export async function createOperationalSite(body: CreateOperationalSiteBody): Promise<OperationalSite> {
  return api.post<OperationalSite>('/shipments/operational-sites', body);
}

/** Result of `POST /api/shipments/shipping-lines` (FB-114, ticket 171026185348). */
export interface ShippingLineCreateResult {
  /** Supplier row id; null when the name is one of the built-in defaults. */
  id: number | null;
  /** Catalog display name (canonical casing) to merge into the dropdown. */
  name: string;
  created: boolean;
}

/**
 * Persist a new shipping line into the SHARED catalog (supplier typed
 * SHIPPING_LINE — the source the bootstrap `shippingLines` list derives
 * from). Idempotent on the display name: `created: false` means the catalog
 * already listed it; a name held by a non-shipping-line supplier is a 409.
 */
export async function createShippingLine(name: string): Promise<ShippingLineCreateResult> {
  return api.post<ShippingLineCreateResult>('/shipments/shipping-lines', { name });
}

/** Master-data row for the ADMIN/MANAGER "Nhà máy" config surface. */
export interface AdminOperationalSite extends OperationalSite {
  customerName: string;
  routeName: string | null;
  isActive: boolean;
}

/** Body for `PATCH /api/shipments/operational-sites/:id` — partial, version-checked. */
export interface UpdateOperationalSiteBody {
  expectedVersion: number;
  name?: string;
  shortName?: string;
  routeId?: number | null;
  address?: string;
  googleMapsUrl?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contacts?: OperationalSiteContact[];
  warehouseContactInfo?: string | null;
  liftInfo?: string | null;
  dropInfo?: string | null;
  cleaningInfo?: string | null;
  liftFeeInvoiceName?: string | null;
  liftFeeInvoiceAddress?: string | null;
  liftFeeTaxCode?: string | null;
  invoiceName?: string | null;
  invoiceAddress?: string | null;
  invoiceTaxCode?: string | null;
  strictRules?: string | null;
  isActive?: boolean;
}

/** Every live customer-owned site across all customers (includes deactivated). */
export async function listAdminOperationalSites(): Promise<AdminOperationalSite[]> {
  const response = await api.get<{ items: AdminOperationalSite[] }>('/shipments/operational-sites/admin');
  return response.items;
}

/** Version-checked partial update from the admin config surface (409 on stale). */
export async function updateAdminOperationalSite(
  siteId: number,
  body: UpdateOperationalSiteBody,
): Promise<OperationalSite> {
  return api.patch<OperationalSite>(`/shipments/operational-sites/${siteId}`, body);
}

/**
 * Soft-delete from the admin config surface (card 20261002_263, R29). The
 * backend 409s with a Vietnamese business message while any live shipment
 * still points at the site, and 404s an unknown or already-deleted id —
 * surfaces belong to the caller.
 */
export async function deleteAdminOperationalSite(siteId: number): Promise<{ ok: true }> {
  return api.delete<{ ok: true }>(`/shipments/operational-sites/${siteId}`);
}

export async function submitShipmentForDispatch(
  id: number,
  body: {
    expectedVersion: number;
    priority?: 'NORMAL' | 'URGENT';
    operationalNote?: string | null;
    carrierAllocations?: ShipmentCarrierAllocationGroup[];
  },
  idempotencyKey: string,
) {
  return api.post<{ shipment: Shipment; handoff: ShipmentDispatchHandoff; replayed: boolean }>(
    `/shipments/${id}/submit-for-dispatch`,
    body,
    { headers: { 'Idempotency-Key': idempotencyKey } },
  );
}

export async function getShipmentDispatchHandoff(id: number): Promise<ShipmentDispatchHandoff | null> {
  return api.get<ShipmentDispatchHandoff | null>(`/shipments/${id}/dispatch-handoff`);
}

export async function addShipmentDocument(
  id: number,
  body: ShipmentDocumentRequest,
): Promise<ShipmentDocument> {
  return api.post<ShipmentDocument>(`/shipments/${id}/documents`, body);
}

export async function replaceShipmentDocument(
  shipmentId: number,
  documentId: number,
  body: ShipmentDocumentReplacementRequest,
): Promise<ShipmentDocumentReplacementResponse> {
  return api.post<ShipmentDocumentReplacementResponse>(`/shipments/${shipmentId}/documents/${documentId}/replace`, body);
}

export async function createShipmentDeclaration(
  shipmentId: number,
  body: ShipmentDeclarationRequest,
): Promise<ShipmentDeclaration> {
  return api.post<ShipmentDeclaration>(`/shipments/${shipmentId}/declarations`, body);
}

export async function updateShipmentDeclaration(
  shipmentId: number,
  declarationId: number,
  body: ShipmentDeclarationRequest,
): Promise<ShipmentDeclaration> {
  return api.put<ShipmentDeclaration>(`/shipments/${shipmentId}/declarations/${declarationId}`, body);
}

export async function deleteCusShipment(
  shipmentId: number,
  version: number,
  reason: string,
  idempotencyKey?: string,
): Promise<void> {
  await api.delete(
    `/shipments/cus-workspace/${shipmentId}`,
    {
      body: JSON.stringify({ version, reason }),
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    },
  );
}

export async function completeShipment(
  shipmentId: number,
  body: CompleteShipmentRequest,
  idempotencyKey: string,
): Promise<CompleteShipmentResponse> {
  return api.post<CompleteShipmentResponse>(
    `/shipments/${shipmentId}/complete`,
    body,
    { headers: { 'Idempotency-Key': idempotencyKey } },
  );
}

export async function cancelShipmentFulfillment(
  shipmentId: number,
  fulfillmentId: number,
  body: CancelShipmentFulfillmentRequest,
  idempotencyKey: string,
): Promise<CancelShipmentFulfillmentResponse> {
  return api.post<CancelShipmentFulfillmentResponse>(
    `/shipments/${shipmentId}/fulfillments/${fulfillmentId}/cancellation-disposition`,
    body,
    { headers: { 'Idempotency-Key': idempotencyKey } },
  );
}

export async function downloadShipmentPodFile(
  shipmentId: number,
  fileId: number,
): Promise<Blob> {
  return api.getBlob(`/shipments/${shipmentId}/pod-files/${fileId}`);
}

export async function listShipments(params?: {
  page?: number;
  limit?: number;
  customerId?: number;
  /** Single status or a comma-serialized status set (dispatch master plan). */
  status?: ShipmentStatus | ShipmentStatus[];
  q?: string;
  tradeDirection?: 'IMPORT' | 'EXPORT';
  blNumber?: string;
  /** Filters on customsCutoffAt. */
  dateFrom?: string;
  dateTo?: string;
  /** Dispatch master-plan: filters on expectedDeliveryDate. */
  deliveryDateFrom?: string;
  deliveryDateTo?: string;
  allocationStatus?: ShipmentAllocationFilter;
  /** K4.7 (SIL-952): Biển số scope over active fulfillments' planned plates. */
  plateStatus?: ShipmentPlateStatusFilter;
  /** Dispatch master-plan Lạch Huyện: OR within ports, AND with other facets. */
  portIds?: number[];
  /** Dispatch master-plan: OWN / EXTERNAL:<id> / UNASSIGNED keys. */
  carrierKeys?: string[];
  /** Dispatch master-plan Loại hàng scope (card 171026154000): server-side
   *  active-LCL-fulfillment scope so the Hàng lẻ pick reaches across every
   *  page — the same predicate the row `hasActiveLclShipment` projects. */
  cargoMode?: 'FCL' | 'LCL';
  /** Include the full-filtered-set cargo summary in the response. */
  includeDispatchSummary?: boolean;
}): Promise<ShipmentListResponse> {
  const query = new URLSearchParams();
  if (params?.page != null) query.set('page', String(params.page));
  if (params?.limit != null) query.set('limit', String(params.limit));
  if (params?.customerId != null) query.set('customerId', String(params.customerId));
  if (params?.status != null) {
    query.set('status', Array.isArray(params.status) ? params.status.join(',') : params.status);
  }
  if (params?.q) query.set('q', params.q);
  if (params?.tradeDirection) query.set('tradeDirection', params.tradeDirection);
  if (params?.blNumber) query.set('blNumber', params.blNumber);
  if (params?.dateFrom) query.set('dateFrom', params.dateFrom);
  if (params?.dateTo) query.set('dateTo', params.dateTo);
  if (params?.deliveryDateFrom) query.set('deliveryDateFrom', params.deliveryDateFrom);
  if (params?.deliveryDateTo) query.set('deliveryDateTo', params.deliveryDateTo);
  if (params?.allocationStatus) query.set('allocationStatus', params.allocationStatus);
  if (params?.plateStatus) query.set('plateStatus', params.plateStatus);
  params?.portIds?.forEach((id) => query.append('portIds', String(id)));
  params?.carrierKeys?.forEach((key) => query.append('carrierKeys', key));
  if (params?.cargoMode) query.set('cargoMode', params.cargoMode);
  if (params?.includeDispatchSummary) query.set('includeDispatchSummary', 'true');
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return api.get<ShipmentListResponse>(`/shipments${suffix}`);
}

export interface ShipmentCusWorkspaceFilters {
  page?: number;
  limit?: number;
  searchSuffix?: string;
  transportDateFrom?: string;
  transportDateTo?: string;
  customerId?: number;
  direction?: 'IMPORT' | 'EXPORT';
  bucket?: 'NEW' | 'RUNNING' | 'PENDING_LOCK' | 'LOCKED';
  /** 20260917_12 tri-state: true = chỉ lệnh chạy ngoài, false = chỉ luồng danh mục. */
  isAdHoc?: boolean;
  /**
   * Ticket 18/11 Task 1.2 — nhóm CUS team visibility. Absent/undefined =
   * mặc định chỉ lô của chính tài khoản CUS; 'true' mở rộng theo nhóm
   * ACTIVE (backend schema z.enum(['true','false'])). Non-CUS roles ignore it.
   */
  team?: 'true' | 'false';
  sortBy?: ShipmentCusWorkspaceSortKey;
  sortDir?: 'asc' | 'desc';
}

// Container-workboard-only filters. Both are detail-only parameters the
// overview endpoint rejects; never add them to overview calls. The sort keys
// are this workboard's own enum, so they replace (not extend) the overview's.
export interface ShipmentCusContainerFilters extends Omit<ShipmentCusWorkspaceFilters, 'sortBy' | 'sortDir'> {
  informationStatus?: 'MISSING';
  dispatchStatus?: 'ASSIGNED' | 'UNASSIGNED' | 'AWAITING_VEHICLE' | 'PLANNED' | 'CREATED' | 'IN_TRANSIT' | 'COMPLETED';
  sortBy?: ShipmentCusContainerSortKey;
  sortDir?: 'asc' | 'desc';
}

export async function listCusShipmentWorkspace(
  filters: ShipmentCusWorkspaceFilters = {},
): Promise<ShipmentCusWorkspaceListResponse> {
  const query = new URLSearchParams();
  if (filters.page != null) query.set('page', String(filters.page));
  if (filters.limit != null) query.set('limit', String(filters.limit));
  if (filters.searchSuffix) query.set('searchSuffix', filters.searchSuffix);
  if (filters.transportDateFrom) query.set('transportDateFrom', filters.transportDateFrom);
  if (filters.transportDateTo) query.set('transportDateTo', filters.transportDateTo);
  if (filters.customerId != null) query.set('customerId', String(filters.customerId));
  if (filters.direction) query.set('direction', filters.direction);
  if (filters.bucket) query.set('bucket', filters.bucket);
  // 20260917_12 tri-state: 'true' = chỉ lệnh chạy ngoài, 'false' = chỉ luồng
  // danh mục, absent = không lọc.
  if (filters.isAdHoc !== undefined) query.set('isAdHoc', String(filters.isAdHoc));
  if (filters.team) query.set('team', filters.team);
  if (filters.sortBy) query.set('sortBy', filters.sortBy);
  if (filters.sortDir) query.set('sortDir', filters.sortDir);
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return api.get<ShipmentCusWorkspaceListResponse>(`${SHIPMENTS.CUS_WORKSPACE_LIST}${suffix}`);
}

export async function listCusShipmentContainers(
  filters: ShipmentCusContainerFilters = {},
): Promise<ShipmentCusContainerFlatResponse> {
  const query = new URLSearchParams();
  if (filters.page != null) query.set('page', String(filters.page));
  if (filters.limit != null) query.set('limit', String(filters.limit));
  if (filters.searchSuffix) query.set('searchSuffix', filters.searchSuffix);
  if (filters.transportDateFrom) query.set('transportDateFrom', filters.transportDateFrom);
  if (filters.transportDateTo) query.set('transportDateTo', filters.transportDateTo);
  if (filters.customerId != null) query.set('customerId', String(filters.customerId));
  if (filters.direction) query.set('direction', filters.direction);
  if (filters.bucket) query.set('bucket', filters.bucket);
  if (filters.informationStatus) query.set('informationStatus', filters.informationStatus);
  if (filters.dispatchStatus) query.set('dispatchStatus', filters.dispatchStatus);
  if (filters.team) query.set('team', filters.team);
  if (filters.sortBy) query.set('sortBy', filters.sortBy);
  if (filters.sortDir) query.set('sortDir', filters.sortDir);
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return api.get<ShipmentCusContainerFlatResponse>(`${SHIPMENTS.CUS_WORKSPACE_CONTAINERS}${suffix}`);
}

export async function getCusShipmentWorkspaceDetail(
  shipmentId: number,
): Promise<ShipmentCusWorkspaceDetail> {
  return api.get<ShipmentCusWorkspaceDetail>(SHIPMENTS.CUS_WORKSPACE_DETAIL(shipmentId));
}

/* ── SIL-714 (Spec I.4e) — external plate update (Cập nhật biển số xe ngoài).
   Both Điều vận and Chứng từ fill/correct the actual plate of a live external
   trip through this trip-scoped pair on the /api/shipments mount. */
export interface ExternalTripPlateContext {
  tripId: number;
  tripCode: string | null;
  status: string | null;
  carrierType: 'OWN' | 'EXTERNAL';
  version: number;
  externalPlateNumber: string | null;
}

export async function getExternalTripPlateContext(tripId: number): Promise<ExternalTripPlateContext> {
  return api.get<ExternalTripPlateContext>(SHIPMENTS.TRIP_EXTERNAL_PLATE(tripId));
}

export async function updateExternalTripPlate(
  tripId: number,
  body: { externalPlateNumber: string; expectedVersion: number },
): Promise<ExternalTripPlateContext> {
  // One key per attempt: an in-flight retry replays safely, a corrected
  // resubmit is a new logical submission (house law — see the adjustment
  // publish flow).
  return api.patch<ExternalTripPlateContext>(SHIPMENTS.TRIP_EXTERNAL_PLATE(tripId), body,
    { headers: { 'Idempotency-Key': crypto.randomUUID() } });
}

export async function updateCusShipmentDocumentCustody(
  shipmentId: number,
  body: ShipmentCusDocumentCustodyUpdateInput,
  idempotencyKey?: string,
) {
  return api.post<{ version: number }>(
    SHIPMENTS.CUS_WORKSPACE_DOCUMENT_CUSTODY(shipmentId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

// SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the original-document-set write + the
// "Nợ chứng từ" list. One key per attempt (house idempotency law).
export async function updateShipmentDocumentSet(
  shipmentId: number,
  body: ShipmentDocumentSetUpdateInput,
  idempotencyKey?: string,
): Promise<{ shipmentVersion: number }> {
  return api.post<{ shipmentVersion: number }>(
    SHIPMENTS.CUS_WORKSPACE_DOCUMENT_SET(shipmentId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

export async function getShipmentDocumentDebt(): Promise<ShipmentDocumentDebtItem[]> {
  return api.get<ShipmentDocumentDebtItem[]>(SHIPMENTS.CUS_WORKSPACE_DOCUMENT_DEBT);
}

export async function updateCusShipmentContainerLine(
  shipmentId: number,
  containerId: number,
  body: ShipmentCusContainerLineUpdateInput,
  idempotencyKey?: string,
): Promise<ShipmentCusContainerLineUpdateResult> {
  return api.post<ShipmentCusContainerLineUpdateResult>(
    SHIPMENTS.CUS_WORKSPACE_CONTAINER_LINE(shipmentId, containerId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

// Card 20260921_2 — add/remove a container row after intake (per-row trip
// guard lives server-side; the row-level 409 message surfaces as-is).
export async function addCusShipmentContainerRow(
  shipmentId: number,
  body: ShipmentCusContainerAddInput,
  idempotencyKey?: string,
): Promise<ShipmentCusContainerAddResult> {
  return api.post<ShipmentCusContainerAddResult>(
    SHIPMENTS.CUS_WORKSPACE_CONTAINER_ADD(shipmentId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

export async function removeCusShipmentContainerRow(
  shipmentId: number,
  containerId: number,
  body: ShipmentCusContainerRemoveInput,
  idempotencyKey?: string,
): Promise<ShipmentCusContainerRemoveResult> {
  return api.post<ShipmentCusContainerRemoveResult>(
    SHIPMENTS.CUS_WORKSPACE_CONTAINER_REMOVE(shipmentId, containerId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

/** Copy this line's appointment onto every container line of the lot still
 *  without one — ONE call for the whole lot (never a per-row write loop), so
 *  a failed copy leaves the lot exactly as it was. */
export async function copyCusShipmentContainerAppointment(
  shipmentId: number,
  containerId: number,
  body: ShipmentCusContainerAppointmentCopyInput,
  idempotencyKey?: string,
): Promise<ShipmentCusContainerAppointmentCopyResult> {
  return api.post<ShipmentCusContainerAppointmentCopyResult>(
    SHIPMENTS.CUS_WORKSPACE_CONTAINER_APPOINTMENT_COPY(shipmentId, containerId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

/** Card 261013200312: copy one container's tờ khai number onto every
 *  still-empty sibling container of the lot — ONE call for the whole lot
 *  (never overwrites a container that already carries its own number). */
export async function copyCusShipmentContainerDeclaration(
  shipmentId: number,
  containerId: number,
  body: ShipmentCusContainerDeclarationCopyInput,
  idempotencyKey?: string,
): Promise<ShipmentCusContainerDeclarationCopyResult> {
  return api.post<ShipmentCusContainerDeclarationCopyResult>(
    SHIPMENTS.CUS_WORKSPACE_CONTAINER_DECLARATION_COPY(shipmentId, containerId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

export async function confirmCusShipmentFinance(
  shipmentId: number,
  body: ShipmentCusFinanceConfirmationCreateInput,
  idempotencyKey?: string,
) {
  return api.post<{ confirmationId: number; checksum: string; replayed: boolean }>(
    SHIPMENTS.CUS_WORKSPACE_FINANCE_CONFIRM(shipmentId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

export async function lockCusShipment(
  shipmentId: number,
  body: ShipmentCusLockInput,
  idempotencyKey?: string,
) {
  return api.post<{ replayed: boolean }>(
    SHIPMENTS.CUS_WORKSPACE_LOCK(shipmentId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

export async function requestCusShipmentReopen(
  shipmentId: number,
  body: ShipmentCusReopenRequestInput,
  idempotencyKey?: string,
) {
  return api.post<{ replayed: boolean }>(
    SHIPMENTS.CUS_WORKSPACE_REOPEN_REQUEST(shipmentId),
    body,
    { headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() } },
  );
}

/** Issue the dispatch order ("phát lệnh") for a planned fulfillment — creates
 *  the live trip and notifies the driver. Idempotent per request key. */
export async function dispatchShipment(
  id: number,
  body: DispatchShipmentRequest,
): Promise<DispatchShipmentResponse> {
  return api.post<DispatchShipmentResponse>(`/shipments/${id}/dispatch`, body, {
    headers: { 'Idempotency-Key': crypto.randomUUID() },
  });
}
