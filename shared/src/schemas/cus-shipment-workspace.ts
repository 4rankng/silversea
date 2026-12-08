import { z } from 'zod';
import {
  DISPATCH_CLASSIFICATIONS,
  ShipmentCusBucket,
  ShipmentDocumentCustody,
  ShipmentDocumentDebtLayer,
  ShipmentDocumentSetStatus,
  ShipmentStatus,
  TripStatus,
} from '../constants';

const moneyStringSchema = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const fieldAccessSchema = z.object({
  mode: z.enum(['DIRECT', 'REQUEST', 'READ_ONLY']),
  reason: z.string().min(1),
}).strict();
// 2026-09-09 customer report: restrict the workboard search to a 4-5 char
// suffix blocked pasting the full Bill/Book, container, or declaration
// number. Full values end with themselves, so the ILIKE suffix match already
// covers both — only the length cap needed lifting. Min 4 keeps the
// unanchored scans bounded.
// 2026-09-10 customer report: real references also carry separators (dashes,
// slashes, dots, spaces) and the alnum-only charset rejected them at
// validation. Separators are now allowed, but % and _ stay forbidden — they
// are LIKE wildcards and the reads service interpolates the raw value into
// the suffix ILIKE, so excluding them keeps wildcard injection out without
// SQL-side escaping. 64 fits the longest pasted full reference.
// 2026-10-13 (QA2-005): the record search also covers the customer name, so
// letters are Unicode (\p{L}) — Vietnamese diacritics must validate like
// ASCII. Digits (\p{N}) and the reference separators ride along; the wildcard
// and length rules are unchanged.
export const CUS_SEARCH_PATTERN = /^[\p{L}\p{N} ./-]{4,64}$/u;
const suffixSchema = z.string()
  .trim()
  .regex(CUS_SEARCH_PATTERN, 'Nhập Bill/Book, mã lô, container, tờ khai hoặc tên khách hàng (tối thiểu 4 ký tự, không dùng % hoặc _).');

// Rows-per-page the CUS workboards offer, largest first-class option last: the
// office asked to see up to 200 rows without paging (2026-09-18). Kept here so
// the URL vocabulary, the selector, and the API cap cannot drift apart.
export const SHIPMENT_CUS_PAGE_SIZES = [20, 50, 100, 200] as const;
export type ShipmentCusPageSize = typeof SHIPMENT_CUS_PAGE_SIZES[number];

// Shared filter shape for both CUS workspace GET surfaces. The overview and
// container endpoints deliberately expose distinct strict contracts: only the
// container workboard accepts the server-derived completeness filter.
const shipmentCusWorkspaceQueryShape = {
  searchSuffix: suffixSchema.optional(),
  // 20260917_12: tri-state ad-hoc list filter — 'true' returns only lệnh
  // chạy ngoài rows, 'false' only catalog-flow rows, absent = no filter.
  isAdHoc: z.enum(['true', 'false']).optional(),
  // SIL-1526: the team-visibility flag retired with the own-only list default
  // (mọi lô đều thấy trên cả 2 màn). The key stays DECLARED and drops on
  // parse: under .strict() an undeclared `team` would 400 an older client
  // (cached page, bookmark) still sending ?team=…, breaking the
  // backwards-compat this shape promises. Every OTHER unknown key still 400s
  // under .strict(); debit-merge/shipment-debit-summary carry their own
  // `team` fields under their own laws.
  team: z.unknown().optional().transform(() => undefined),
  transportDateFrom: z.string().date().optional(),
  transportDateTo: z.string().date().optional(),
  customerId: z.coerce.number().int().positive().optional(),
  direction: z.enum(['IMPORT', 'EXPORT']).optional(),
  bucket: z.nativeEnum(ShipmentCusBucket).optional(),
  page: z.coerce.number().int().min(1).default(1),
  // Cap matches SHIPMENT_CUS_PAGE_SIZES' largest option — the API accepts any
  // size in 1..200, the UI offers the presets.
  limit: z.coerce.number().int().min(1).max(200).default(20),
};

function refineTransportDateOrder(input: { transportDateFrom?: string; transportDateTo?: string }) {
  return !input.transportDateFrom
    || !input.transportDateTo
    || input.transportDateFrom <= input.transportDateTo;
}

const transportDateOrderIssue = {
  message: 'Ngày vận chuyển bắt đầu phải trước hoặc bằng ngày kết thúc.',
  path: ['transportDateTo'] as (string | number)[],
};

// Overview-workboard sort keys — one per ledger column group, named for the
// primary field the group sorts by. Distinct from the container workboard's
// key list; the two endpoints keep separate strict contracts.
export const SHIPMENT_CUS_WORKSPACE_SORT_KEYS = [
  'customerName',
  'billOrBookNumber',
  'shippingLineName',
  'cargoWeightKg',
  'transportDate',
  'customerNotes',
  'status',
] as const;
export type ShipmentCusWorkspaceSortKey = typeof SHIPMENT_CUS_WORKSPACE_SORT_KEYS[number];

export const shipmentCusWorkspaceQuerySchema = z.object({
  ...shipmentCusWorkspaceQueryShape,
  sortBy: z.enum(SHIPMENT_CUS_WORKSPACE_SORT_KEYS).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
})
  .strict()
  .refine(refineTransportDateOrder, transportDateOrderIssue);

// Container-workboard sort keys — one per ledger column group, named for the
// primary field the group sorts by. The URL-facing vocabulary for the
// workboard's sortable headers; keep the frontend header sortKeys and the
// backend orderBy whitelist in sync with this list.
export const SHIPMENT_CUS_CONTAINER_SORT_KEYS = [
  'customerName',
  'billOrBookNumber',
  'containerNumber',
  'liftSite',
  'transportDate',
  'carrierName',
  'customerNotes',
  'dispatchStatus',
] as const;
export type ShipmentCusContainerSortKey = typeof SHIPMENT_CUS_CONTAINER_SORT_KEYS[number];

// Container dispatch chip vocabulary (customer decision 2026-09-08, revised
// the same evening): five states. "Đã tạo chuyến" (CREATED) = a CREATED trip
// still missing its ngày đóng/trả; "Chờ phân xe" (AWAITING_VEHICLE) = the
// date is set (or nothing scheduled yet) but no vehicle is on the line;
// "Đã phân xe" (PLANNED) = a vehicle is allocated — the same plate the Phân xe
// column shows (trip plate, else the planned plate) — before the trip runs.
// Đang chạy / Hoàn thành follow trip status. The legacy dispatchStatus filter
// values ASSIGNED/UNASSIGNED stay accepted as carrier-presence aliases so old
// links keep filtering; PLANNED returns to the chip vocabulary it once named.
export const SHIPMENT_CUS_DISPATCH_STATUSES = [
  'AWAITING_VEHICLE',
  'PLANNED',
  'CREATED',
  'IN_TRANSIT',
  'COMPLETED',
] as const;
export type ShipmentCusDispatchStatus = typeof SHIPMENT_CUS_DISPATCH_STATUSES[number];

// Container-workspace-only query. `informationStatus=MISSING` selects the
// server-derived "Chưa cập nhật" triage queue. `dispatchStatus` accepts the
// badge vocabulary above plus legacy coarse carrier-presence aliases
// (ASSIGNED = any active carrier, UNASSIGNED = none) kept so older links
// keep filtering; the overview schema above rejects both parameters by
// design so a detail-only filter can never silently no-op on the overview
// endpoint.
export const shipmentCusContainerQuerySchema = z.object({
  ...shipmentCusWorkspaceQueryShape,
  informationStatus: z.enum(['MISSING']).optional(),
  dispatchStatus: z.enum(['ASSIGNED', 'UNASSIGNED', ...SHIPMENT_CUS_DISPATCH_STATUSES]).optional(),
  sortBy: z.enum(SHIPMENT_CUS_CONTAINER_SORT_KEYS).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
})
  .strict()
  .refine(refineTransportDateOrder, transportDateOrderIssue);

// Server-derived completeness vocabulary for the /shipments-detail workboard.
// SIL-1151 (KB Ch.3 §3.4.2): the status is ONE criterion at container level —
// the row's own số tờ khai — so the wire only ever carries DECLARATION; the
// remaining codes stay as wire vocabulary for older producers.
export const SHIPMENT_CUS_MISSING_FIELD_CODES = [
  'DIRECTION', 'BILL_BOOKING', 'DECLARATION', 'ROUTE', 'SHIPPING_LINE', 'TRANSPORT_DATE',
  'CONTAINER_NUMBER', 'CONTAINER_TYPE', 'LIFT_SITE', 'DROPOFF_SITE', 'APPOINTMENT',
  'CARRIER', 'BKS',
] as const;
export type ShipmentCusMissingFieldCode = typeof SHIPMENT_CUS_MISSING_FIELD_CODES[number];

export const SHIPMENT_CUS_MISSING_FIELD_LABELS: Record<ShipmentCusMissingFieldCode, string> = {
  DIRECTION: 'Chiều hàng',
  BILL_BOOKING: 'Số Bill/Booking',
  DECLARATION: 'Số tờ khai',
  ROUTE: 'Cung đường',
  SHIPPING_LINE: 'Hãng tàu',
  TRANSPORT_DATE: 'Ngày vận chuyển',
  CONTAINER_NUMBER: 'Số container',
  CONTAINER_TYPE: 'Loại container',
  LIFT_SITE: 'Điểm nhận hàng',
  DROPOFF_SITE: 'Điểm trả hàng',
  APPOINTMENT: 'Lịch hẹn',
  CARRIER: 'Nhà xe',
  BKS: 'BKS',
};

export const shipmentCusMissingFieldSchema = z.object({
  code: z.enum(SHIPMENT_CUS_MISSING_FIELD_CODES),
  label: z.string().min(1),
}).strict();

export const shipmentCusWorkspaceFinanceSummarySchema = z.object({
  customerInvoiceTotal: moneyStringSchema.nullable(),
  customerNoInvoiceTotal: moneyStringSchema.nullable(),
  totalCost: moneyStringSchema.nullable(),
  isLoss: z.boolean().nullable(),
  hasPendingRecovery: z.boolean(),
  customerChargeTotalsAvailable: z.boolean(),
  totalCostAvailable: z.boolean(),
  customerTotalsAuthority: z.enum(['BILLING_DOCUMENT', 'UNAVAILABLE']).optional(),
}).strict();

export const shipmentCusWorkspaceOperationalSummarySchema = z.object({
  scheduleReadiness: z.enum(['WAITING_DATE', 'OVERDUE', 'SCHEDULED']),
  vehicleReadiness: z.enum(['NO_CONTAINERS', 'WAITING_CARRIER', 'WAITING_PLATE', 'READY']),
  totalContainers: z.number().int().nonnegative(),
  assignedContainers: z.number().int().nonnegative(),
  externalContainers: z.number().int().nonnegative(),
  plateAssignedContainers: z.number().int().nonnegative(),
  missingCarrierContainers: z.number().int().nonnegative(),
  missingPlateContainers: z.number().int().nonnegative(),
  // SIL-1352 (KB Ch.3 §3.7.4) — the row-label counters: BKS presence over the
  // lot's live container rows (an LCL lot folds its lot-level fulfillment in
  // as the ONE unit). The row's 3-label law ('Chưa phân xe' / 'Còn X cont
  // chưa phân xe' / 'Đã phân xe') reads ONLY these two — never trip status
  // and never the LCL≡1-mapped totalContainers.
  dispatchLabelPlatedContainers: z.number().int().nonnegative(),
  dispatchLabelContainersWithoutPlate: z.number().int().nonnegative(),
  // Live (non-canceled) trips rows — the same signal that gates the driver
  // notification, exposed so the CUS chip and the dispatch grid cannot drift.
  orderIssuedContainers: z.number().int().nonnegative(),
  transportDateEditable: z.boolean(),
  // Mirrors softDeleteShipment's live-trip guard exactly (direct trip link OR
  // via a fulfillment) so the CUS delete action never offers a request the
  // backend is guaranteed to reject.
  deletable: z.boolean(),
}).strict();

export const shipmentCusWorkspaceDocumentCustodySchema = z.object({
  status: z.nativeEnum(ShipmentDocumentCustody).nullable(),
  label: z.string().nullable(),
  available: z.boolean(),
  editable: z.boolean(),
}).strict();

/**
 * SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the lot's original-document-set state.
 * `status` is never null: a lot with no recorded fact reads as MISSING
 * ('Còn thiếu'), the KB's own default — the absence of a record IS the debt.
 * `editable` carries the server's writer gate (ADMIN/MANAGER/CUS on an
 * unlocked lot) so every surface renders the same affordance.
 */
export const shipmentDocumentSetSchema = z.object({
  status: z.nativeEnum(ShipmentDocumentSetStatus),
  label: z.string(),
  /** Names of the documents still owed (the "Nợ chứng từ" screen's substance). */
  missingDocuments: z.array(z.string()),
  receiverName: z.string().nullable(),
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  changedAt: z.iso.datetime().nullable(),
  changedByName: z.string().nullable(),
  editable: z.boolean(),
}).strict();

/**
 * The Layer-2 write. The server refuses `status: COMPLETE` unless BOTH
 * receiverName and receivedOn land (KB: chỉ chuyển "Đã đủ" khi ghi đủ
 * Người nhận + Ngày nhận thực tế) — enforced in the service with the VN
 * reason, not silently coerced.
 */
export const shipmentDocumentSetUpdateSchema = z.object({
  expectedShipmentVersion: z.coerce.number().int().positive(),
  status: z.nativeEnum(ShipmentDocumentSetStatus),
  missingDocuments: z.array(z.string().trim().min(1).max(200)).max(30).optional().nullable(),
  receiverName: z.string().trim().max(160).optional().nullable(),
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày không hợp lệ.').optional().nullable(),
}).strict();

export const shipmentCusWorkspaceAccountingConfirmationSchema = z.object({
  status: z.enum(['CONFIRMED', 'STALE', 'PENDING', 'UNAVAILABLE']),
  confirmationId: z.number().int().positive().nullable(),
  checksum: z.string().min(1).max(128).nullable(),
  billingDocumentId: z.number().int().positive().nullable(),
  confirmedAt: z.iso.datetime().nullable(),
  confirmedByName: z.string().nullable(),
}).strict();

export const shipmentCusWorkspaceActionSchema = z.object({
  kind: z.enum(['CONFIRM_FINANCE', 'LOCK', 'REQUEST_REOPEN', 'NONE']),
  label: z.string(),
  enabled: z.boolean(),
  disabledReason: z.string().nullable(),
}).strict();

export const shipmentCusWorkspaceActiveLockSchema = z.object({
  id: z.number().int().positive(),
  billingDocumentId: z.number().int().positive(),
  activatedAt: z.iso.datetime(),
  activatedByName: z.string().nullable(),
  reason: z.string(),
}).strict();

export const shipmentCusWorkspaceDebitNoteSchema = z.object({
  available: z.boolean(),
  billingDocumentId: z.number().int().positive().nullable(),
  documentNumber: z.string().nullable(),
  issuedAt: z.iso.datetime().nullable(),
  debitNoteStatus: z.string().nullable(),
  disabledReason: z.string().nullable(),
}).strict();

const shipmentCusWorkspaceShipmentFieldAccessSchema = z.object({
  customerId: fieldAccessSchema,
  factoryName: fieldAccessSchema,
  routeId: fieldAccessSchema,
  deliveryLocation: fieldAccessSchema,
  blNumber: fieldAccessSchema,
  bookingRef: fieldAccessSchema,
  declarationNumber: fieldAccessSchema,
  tradeDirection: fieldAccessSchema,
  shippingLineName: fieldAccessSchema,
  packageCount: fieldAccessSchema,
  packageType: fieldAccessSchema,
  cargoWeightKg: fieldAccessSchema,
  cargoVolumeCbm: fieldAccessSchema,
  customsCutoffAt: fieldAccessSchema,
  closingAt: fieldAccessSchema,
  plannedReturnAt: fieldAccessSchema,
  customerNotes: fieldAccessSchema,
  operationalNotes: fieldAccessSchema,
}).strict();

export const shipmentCusWorkspaceListItemSchema = z.object({
  id: z.number().int().positive(),
  version: z.number().int().positive(),
  status: z.nativeEnum(ShipmentStatus),
  cargoMode: z.enum(['FCL', 'LCL']).nullable(),
  bucket: z.nativeEnum(ShipmentCusBucket),
  bucketLabel: z.string(),
  customerName: z.string().nullable(),
  // SIL-1526 — boards show every lot, so the owner line reads WHO owns each
  // lot: the creator's display name (fullName) and account code (username).
  // Null when the lot has no creator or the creator row is gone.
  creatorName: z.string().nullable(),
  creatorCode: z.string().nullable(),
  factoryName: z.string().nullable(),
  // Effective per-container factory labels (SILVER L1): distinct resolved
  // factories across containers — a multi-factory lot shows every name,
  // never a false single factory. Single-factory lots show one entry.
  effectiveFactoryNames: z.array(z.string()),
  billOrBookNumber: z.string().nullable(),
  declarationNumber: z.string().nullable(),
  // Card 20260921_3: ALL non-empty declaration numbers (id-asc) for the
  // Chứng từ column join — mirrors the XLSX export concatenation.
  declarationNumbers: z.array(z.string()).optional(),
  shippingLineName: z.string().nullable(),
  routeName: z.string().nullable(),
  isCombined: z.boolean(),
  direction: z.enum(['IMPORT', 'EXPORT']).nullable(),
  containerSummary: z.string(),
  packageCount: z.number().int().positive().nullable(),
  packageType: z.string().nullable(),
  weightKg: z.string().nullable(),
  volumeCbm: z.string().nullable(),
  transportDate: z.string().date().nullable(),
  customsCutoffAt: z.iso.datetime().nullable(),
  closingAt: z.iso.datetime().nullable(),
  plannedReturnAt: z.iso.datetime().nullable(),
  // SIL-610 (id 713): legacy LCL lots (pre-SIL-587) hold no schedule instant —
  // only the date-level expectedDeliveryDate. The BE derives one from the
  // lot's own live trips (plannedStartAt seeded from the lot's schedule at
  // "Giờ chạy" issue time), constrained to the EDD's ICT local date.
  // Display-only derivation — never persisted back, never present when a
  // stored closingAt/plannedReturnAt exists. Optional: older wire payloads
  // fall back to the date-only day (SIL-586 law).
  derivedScheduleAt: z.iso.datetime().nullable().optional(),
  deliveryLocation: z.string().nullable(),
  liftSiteNames: z.array(z.string()),
  dropoffSiteNames: z.array(z.string()),
  customerAppointmentAts: z.array(z.iso.datetime()),
  // Per-appointment container groups for the "Lịch trình & điều xe" cell: one
  // entry per distinct (datetime, factory), with a container-type summary
  // ("2x20HC + 1x40HC") so every container close/return time remains visible
  // even when multiple containers share a factory and calendar date.
  // `factoryName` remains the short operational label for compatibility. Both
  // master-data names are also returned so legal-document preparation never
  // needs to infer a full name from the operational display value.
  appointmentGroups: z.array(z.object({
    at: z.iso.datetime(),
    localDate: z.string(),
    factoryName: z.string().nullable(),
    factoryShortName: z.string().nullable(),
    factoryFullName: z.string().nullable(),
    containerSummary: z.string(),
  }).strict()),
  carrierAssignments: z.array(z.object({
    carrierName: z.string().nullable(),
    plateNumber: z.string().nullable(),
    // SIL-1508 (DIS-09) — the lot-level readback pair rides each assignment
    // chip item with the plate's read-through law (live trip contact else
    // planned), so a containerless LCL lot — whose detail wire owns no
    // container line — still carries the recorded contact beside the plate.
    externalDriverName: z.string().nullable().optional(),
    externalDriverPhone: z.string().nullable().optional(),
  }).strict()),
  customerNotes: z.string().nullable(),
  operationalNotes: z.string().nullable(),
  raw: z.object({
    // Null for ad-hoc orders (Lệnh chạy ngoài) — the raw text rides the
    // display fields; factoryName already doubles as the raw factory name.
    customerId: z.number().int().positive().nullable(),
    isAdHoc: z.boolean(),
    factoryName: z.string().nullable(),
    routeId: z.number().int().positive().nullable(),
    deliveryLocation: z.string().nullable(),
    blNumber: z.string().nullable(),
    bookingRef: z.string().nullable(),
    declarationNumber: z.string().nullable(),
    tradeDirection: z.enum(['IMPORT', 'EXPORT']).nullable(),
    shippingLineName: z.string().nullable(),
    packageCount: z.number().int().nonnegative().nullable(),
    packageType: z.string().nullable(),
    cargoWeightKg: z.string().nullable(),
    cargoVolumeCbm: z.string().nullable(),
    customsCutoffAt: z.iso.datetime().nullable(),
    closingAt: z.iso.datetime().nullable(),
    plannedReturnAt: z.iso.datetime().nullable(),
    customerNotes: z.string().nullable(),
    operationalNotes: z.string().nullable(),
    declarationId: z.number().int().positive().nullable(),
    declarationIssuedAt: z.iso.datetime().nullable(),
    declarationScope: z.enum(['SINGLE', 'SHARED']).nullable(),
    declarationNote: z.string().nullable(),
    // Card 20260921_3: every declaration row of the lot (id-asc), so the
    // documents quick-edit can manage the full list and the row column can
    // join all numbers. Optional for raw producers that predate the field.
    declarations: z.array(z.object({
      id: z.number().int().positive(),
      declarationNumber: z.string().nullable(),
      // Whole-row PUT contract: the modal resends these verbatim so the
      // endpoint's unconditional set never wipes existing metadata.
      issuedAt: z.iso.datetime().nullable(),
      scope: z.enum(['SINGLE', 'SHARED']).nullable(),
      note: z.string().nullable(),
    }).strict()).optional(),
  }).strict(),
  fieldAccess: shipmentCusWorkspaceShipmentFieldAccessSchema,
  operational: shipmentCusWorkspaceOperationalSummarySchema,
  finance: shipmentCusWorkspaceFinanceSummarySchema,
  debitNote: shipmentCusWorkspaceDebitNoteSchema,
  documentCustody: shipmentCusWorkspaceDocumentCustodySchema,
  // SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the original-document-set state. Optional
  // on the wire while raw producers predate the field (same escape the
  // declarations block above documents); the server always sends it.
  documentSet: shipmentDocumentSetSchema.optional(),
  accountingConfirmation: shipmentCusWorkspaceAccountingConfirmationSchema,
  activeLock: shipmentCusWorkspaceActiveLockSchema.nullable(),
  // SIL-789 (KB Ch3 §3.4.3 + Ch2 §2.6.2): the Chốt-giá-bán accounting lock
  // (shipment_cost_locks, Chốt giá bán drawer's [Khóa Lô]) also freezes
  // tờ khai. Surfaced so both workspace surfaces (CUS drawer cell + dispatch
  // container-detail editor) can disable the tờ khai affordance with the
  // lock reason instead of promising an edit the command would refuse.
  costLocked: z.boolean().default(false),
  action: shipmentCusWorkspaceActionSchema,
}).strict();

export const shipmentCusWorkspacePassThroughChargeSchema = z.object({
  expenseId: z.number().int().positive(),
  label: z.string(),
  amount: moneyStringSchema,
  invoiceNumber: z.string().nullable(),
  pendingRecovery: z.boolean(),
}).strict();

export const shipmentCusWorkspaceRecoveryFactSchema = z.object({
  id: z.number().int().positive(),
  version: z.number().int().positive(),
  shipmentContainerId: z.number().int().positive().nullable(),
  kind: z.enum(['DEPOSIT', 'REPAIR', 'OTHER']),
  status: z.enum(['OPEN', 'PARTIAL', 'RECOVERED', 'WAIVED']),
  expectedAmount: moneyStringSchema,
  recoveredAmount: moneyStringSchema,
  outstandingAmount: moneyStringSchema,
  sourceExpenseId: z.number().int().positive().nullable(),
  sourceVersion: z.string().nullable(),
  waiverReason: z.string().nullable(),
}).strict();

const shipmentCusWorkspaceFieldPermissionsSchema = z.object({
  carrierEditable: z.boolean(),
  plateEditable: z.boolean(),
  containerTypeEditable: z.boolean(),
  liftSiteEditable: z.boolean(),
  dropoffSiteEditable: z.boolean(),
  routeEditable: z.boolean(),
  customerAppointmentEditable: z.boolean(),
}).strict();

// KB Ch.3 §3.1.7 / Ch.10 §10.1.4 — one freight cell: the component amount
// (money string, null = chưa xác định — never a fabricated 0) plus the invoice
// numbers of the entries behind it. Rendered as ONE cell, two lines: amount on
// top, invoice number(s) below. Declared BEFORE the container-line schema so
// both the workboard's flat row and the lot drawer's container line ride it.
const shipmentCusFreightCellSchema = z.object({
  amount: z.string().nullable(),
  invoiceNumbers: z.array(z.string()).optional(),
}).strict();
const shipmentCusFreightSideSchema = z.object({
  transport: shipmentCusFreightCellSchema,
  handling: shipmentCusFreightCellSchema,
  incidental: shipmentCusFreightCellSchema,
  total: z.string().nullable(),
}).strict();
const shipmentCusFreightGroupsSchema = z.object({
  outbound: shipmentCusFreightSideSchema,
  inbound: shipmentCusFreightSideSchema,
  chiHo: z.object({
    csht: shipmentCusFreightCellSchema,
    lift: shipmentCusFreightCellSchema,
    drop: shipmentCusFreightCellSchema,
    other: shipmentCusFreightCellSchema,
  }).strict(),
}).strict();

export const shipmentCusWorkspaceContainerLineSchema = z.object({
  id: z.number().int().positive(),
  ordinal: z.number().int().positive(),
  operationalSiteId: z.number().int().positive().nullable(),
  /** The line's factory display label, resolved server-side with the frozen
   *  snapshot-first law (container snapshot → live join → shipment tiers →
   *  legacy typed text): a catalog rename never relabels a line — running or
   *  accounting-locked. Null = the line names no factory at all.
   *  Optional for producers predating the field. */
  factoryName: z.string().nullable().optional(),
  containerNumber: z.string().nullable(),
  // Card 261013200312: the container's own tờ khai number (per-cont entry).
  // Same value as the flat row's declarationNumber — one storage, two reads.
  declarationNumber: z.string().nullable(),
  containerTypeId: z.number().int().positive().nullable(),
  containerTypeLabel: z.string().nullable(),
  routeId: z.number().int().positive().nullable(),
  routeName: z.string().nullable(),
  dispatchStatus: z.enum(SHIPMENT_CUS_DISPATCH_STATUSES),
  /** Live dispatch trip linkage — null while the line only carries a vehicle
   *  plan (order not issued yet). Together with tripStatus it gates the CUS
   *  staff close ("Hoàn thành") for external-carrier lines. */
  tripId: z.number().int().positive().nullable(),
  tripStatus: z.nativeEnum(TripStatus).nullable(),
  // SIL-592 retest 30/10 — the trip's planned departure date (YYYY-MM-DD, as
  // stored) rides the line so the staff-close gate can hide "Hoàn thành" while
  // the run is still scheduled in the future: the close would always 400 on
  // the departure law (trip-status-machine assertCompletionNotBeforeDeparture),
  // a dead button. Null (legacy) leaves the gate to the server alone.
  tripDepartureDate: z.string().nullable(),
  // KB spec/2 §2.2.5 (K2.45) — the reason the external carrier's payment
  // deadline cannot be determined (linked supplier gone or absent), derived
  // at READ time so every surface renders the server's one sentence. null =
  // the deadline resolves (or the carrier owes no term of its own choice).
  // Optional for producers predating the field.
  paymentTermWarning: z.string().nullable().optional(),
  carrierType: z.enum(['OWN', 'EXTERNAL']).nullable(),
  externalCarrierId: z.number().int().positive().nullable(),
  externalCarrierVehicleId: z.number().int().positive().nullable(),
  carrierName: z.string().nullable(),
  plateNumber: z.string().nullable(),
  // SIL-1508 (DIS-09) — external driver contact readback: the live trip's
  // contact else the planned one (the dispatch read law), so the CUS detail
  // surfaces can show and reseed the pair saved through the vehicle editor.
  // Optional while wire producers predate the field (same escape hatch as
  // paymentTermWarning above).
  externalDriverName: z.string().nullable().optional(),
  externalDriverPhone: z.string().nullable().optional(),
  liftSiteId: z.number().int().positive().nullable(),
  liftSite: z.string().nullable(),
  dropoffSiteId: z.number().int().positive().nullable(),
  dropoffSite: z.string().nullable(),
  customerAppointmentAt: z.iso.datetime().nullable(),
  raw: z.object({
    containerNumber: z.string().nullable(),
    containerTypeId: z.number().int().positive().nullable(),
    cargoWeightKg: z.string().nullable(),
    cargoVolumeCbm: z.string().nullable(),
    routeId: z.number().int().positive().nullable(),
  }).strict(),
  fieldAccess: z.object({
    operationalSiteId: fieldAccessSchema,
    containerNumber: fieldAccessSchema,
    containerTypeId: fieldAccessSchema,
    cargoWeightKg: fieldAccessSchema,
    cargoVolumeCbm: fieldAccessSchema,
    routeId: fieldAccessSchema,
    carrierType: fieldAccessSchema,
    externalCarrierId: fieldAccessSchema,
    externalCarrierVehicleId: fieldAccessSchema,
    plateNumber: fieldAccessSchema,
    liftSiteId: fieldAccessSchema,
    dropoffSiteId: fieldAccessSchema,
    customerAppointmentAt: fieldAccessSchema,
  }).strict(),
  permissions: shipmentCusWorkspaceFieldPermissionsSchema,
  shipmentVersion: z.number().int().positive(),
  relatedTripVersion: z.number().int().positive().nullable(),
  // SIL-945 (KB §3.1.7 / §10.1.4) — the three freight column groups ride the
  // drawer's container lines too (same channels, same per-container scope as
  // the workboard rows). Optional so producers that predate the field keep
  // parsing; the drawer renders '—' for a missing group instead of zeros.
  freightGroups: shipmentCusFreightGroupsSchema.optional(),
}).strict();

const shipmentCusWorkspaceContainerTypeOptionSchema = z.object({
  id: z.number().int().positive(),
  code: z.string(),
  name: z.string(),
  label: z.string(),
}).strict();

const shipmentCusWorkspaceOperationalSiteOptionSchema = z.object({
  id: z.number().int().positive(),
  siteType: z.enum(['FACTORY', 'WAREHOUSE']),
  code: z.string(),
  name: z.string(),
  label: z.string(),
}).strict();

const shipmentCusWorkspaceExternalCarrierOptionSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  shortName: z.string().nullable(),
  label: z.string(),
}).strict();

const shipmentCusWorkspaceCarrierVehicleOptionSchema = z.object({
  id: z.number().int().positive(),
  carrierId: z.number().int().positive(),
  licensePlate: z.string(),
  label: z.string(),
}).strict();

const shipmentCusWorkspaceRouteOptionSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  label: z.string(),
}).strict();

/** Master-data Cảng/Bãi option for the lift/drop port editors. */
const shipmentCusWorkspacePortOptionSchema = z.object({
  id: z.number().int().positive(),
  code: z.string().nullable(),
  name: z.string(),
  label: z.string(),
}).strict();

const shipmentCusWorkspaceSelectorsSchema = z.object({
  routes: z.array(shipmentCusWorkspaceRouteOptionSchema),
  containerTypes: z.array(shipmentCusWorkspaceContainerTypeOptionSchema),
  operationalSites: z.array(shipmentCusWorkspaceOperationalSiteOptionSchema),
  externalCarriers: z.array(shipmentCusWorkspaceExternalCarrierOptionSchema),
  carrierVehicles: z.array(shipmentCusWorkspaceCarrierVehicleOptionSchema),
  ports: z.array(shipmentCusWorkspacePortOptionSchema),
}).strict();

export const shipmentCusWorkspaceDetailSchema = z.object({
  summary: shipmentCusWorkspaceListItemSchema,
  containers: z.array(shipmentCusWorkspaceContainerLineSchema),
  selectors: shipmentCusWorkspaceSelectorsSchema,
  dataState: z.object({
    hasExplicitDocumentCustody: z.boolean(),
  }).strict(),
}).strict();

export const shipmentCusFinanceConfirmationCreateSchema = z.object({
  expectedVersion: z.coerce.number().int().positive(),
  billingDocumentId: z.coerce.number().int().positive('Debit Note là bắt buộc'),
  reason: z.string().trim().min(1, 'Lý do xác nhận là bắt buộc').max(2_000),
}).strict();

export const shipmentCusDocumentCustodyUpdateSchema = z.object({
  expectedShipmentVersion: z.coerce.number().int().positive(),
  status: z.nativeEnum(ShipmentDocumentCustody),
  note: z.string().trim().max(500).optional().nullable(),
}).strict();

export const shipmentCusLockSchema = z.object({
  expectedVersion: z.coerce.number().int().positive(),
  confirmationId: z.coerce.number().int().positive('Mã xác nhận kế toán là bắt buộc'),
  confirmationChecksum: z.string().trim().min(1, 'Mã kiểm tra xác nhận là bắt buộc').max(128),
  reason: z.string().trim().min(1, 'Lý do khóa lô là bắt buộc').max(2_000),
  acknowledged: z.literal(true, {
    error: 'Bạn phải xác nhận trước khi khóa lô.',
  }),
}).strict();

export const shipmentCusReopenRequestSchema = z.object({
  expectedShipmentVersion: z.coerce.number().int().positive(),
  activeLockId: z.coerce.number().int().positive('Mã khóa lô hiện hành là bắt buộc'),
  reason: z.string().trim().min(1, 'Lý do đề nghị điều chỉnh là bắt buộc').max(2_000),
}).strict();

export const shipmentCusContainerLineUpdateSchema = z.object({
  expectedShipmentVersion: z.coerce.number().int().positive(),
  operationalSiteId: z.coerce.number().int().positive().nullable().optional(),
  containerNumber: z.string().trim().max(50, 'Số container không được quá 50 ký tự').nullable().optional(),
  // Card 261013200312: per-container tờ khai number. Empty string clears
  // (null on the wire is the API's "not provided" — same convention as the
  // other nullable fields of this command).
  declarationNumber: z.string().trim().max(50, 'Số tờ khai không được quá 50 ký tự').nullable().optional(),
  cargoWeightKg: z.union([z.number().finite(), z.string()]).transform((value, ctx) => {
    const raw = String(value).trim();
    if (!/^(0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(raw)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Trọng lượng phải là số không âm, tối đa 8 chữ số nguyên và 2 chữ số thập phân.' });
      return z.NEVER;
    }
    return `${raw.includes('.') ? raw : `${raw}.00`}`.replace(/\.(\d)$/, '.$10');
  }).nullable().optional(),
  cargoVolumeCbm: z.union([z.number().finite(), z.string()]).transform((value, ctx) => {
    const raw = String(value).trim();
    if (!/^(0|[1-9]\d*)(?:\.\d{1,3})?$/.test(raw) || raw.split('.')[0]!.length > 9) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Thể tích phải là số không âm, tối đa 9 chữ số nguyên và 3 chữ số thập phân.' });
      return z.NEVER;
    }
    const [integer, fraction = ''] = raw.split('.');
    return `${integer}.${fraction.padEnd(3, '0')}`;
  }).nullable().optional(),
  carrierType: z.enum(['OWN', 'EXTERNAL']).optional(),
  externalCarrierId: z.coerce.number().int().positive().nullable().optional(),
  externalCarrierVehicleId: z.coerce.number().int().positive().nullable().optional(),
  plateNumber: z.string().trim().max(20).nullable().optional(),
  // Empty-string plates are ambiguous on EXTERNAL rows (the service falls
  // back to the carrier vehicle's stored plate), so an explicit flag is the
  // only clear channel. Mutually exclusive with picking a vehicle or an
  // inline new carrier — those are assignments, not removals.
  clearVehicle: z.boolean().optional(),
  newExternalCarrier: z.object({
    name: z.string().trim().min(1, 'Tên nhà xe là bắt buộc').max(255),
    plateNumber: z.string().trim().min(1, 'Biển số xe là bắt buộc').max(20),
  }).strict().optional(),
  // SIL-1508 (DIS-09) — 'Tên/SĐT tài xế (nhà xe ngoài)': same touch-gating
  // law and the same two stores as the dispatch plan PATCH's contact fields
  // (SIL-1138) — omit = unchanged, ''/null = clear. Bounds mirror the plan
  // schema (shared/src/schemas/index.ts).
  externalDriverName: z.string().trim().max(100, 'Tên tài xế không được quá 100 ký tự').nullish(),
  externalDriverPhone: z.string().trim().max(20, 'SĐT tài xế không được quá 20 ký tự').nullish(),
  containerTypeId: z.coerce.number().int().positive().nullable().optional(),
  routeId: z.coerce.number().int().positive().nullable().optional(),
  liftSiteId: z.coerce.number().int().positive().nullable().optional(),
  dropoffSiteId: z.coerce.number().int().positive().nullable().optional(),
  // Offset-bearing ISO is the wire format the ledger editor sends
  // (localDateTimeToIso → `…+07:00`), matching shipmentTimestamp on the
  // other write path. Bare `.datetime()` rejects offsets and surfaced a raw
  // "Invalid datetime (customerAppointmentAt)" in the customer-facing dialog.
  customerAppointmentAt: z.iso.datetime({ offset: true, error: 'Ngày giờ đóng/trả hàng không hợp lệ.' })
    .nullable()
    .optional(),
}).strict().superRefine((input, ctx) => {
  if (input.newExternalCarrier && input.carrierType !== 'EXTERNAL') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['carrierType'],
      message: 'Nhà xe mới chỉ dùng khi loại nhà xe là EXTERNAL.',
    });
  }
  if (input.newExternalCarrier && input.externalCarrierId != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['newExternalCarrier'],
      message: 'Không được gửi đồng thời nhà xe hiện có và nhà xe mới.',
    });
  }
  if (input.newExternalCarrier && input.externalCarrierVehicleId != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['externalCarrierVehicleId'],
      message: 'Nhà xe mới không được đi kèm xe nhà xe đã tồn tại.',
    });
  }
  if (input.newExternalCarrier && input.plateNumber != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['plateNumber'],
      message: 'Biển số của nhà xe mới phải nằm trong newExternalCarrier.',
    });
  }
  if (input.carrierType === 'OWN' && input.externalCarrierId != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['externalCarrierId'],
      message: 'Xe nội bộ không được đi kèm nhà xe ngoài.',
    });
  }
  if (input.clearVehicle === true && (input.externalCarrierVehicleId != null || input.newExternalCarrier != null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['clearVehicle'],
      message: 'Không vừa xóa xe vừa chọn xe mới.',
    });
  }
  if (input.carrierType === 'OWN' && input.externalCarrierVehicleId != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['externalCarrierVehicleId'],
      message: 'Xe nội bộ không được đi kèm xe nhà xe ngoài.',
    });
  }
});

export const shipmentCusContainerLineUpdateResultSchema = z.object({
  line: shipmentCusWorkspaceContainerLineSchema,
  // Card 171026122100 (FB-109, narrowing 171026180010): present only when
  // this save carried a non-empty tờ khai update and at least one OTHER
  // still-empty container of the lot received the number in the same
  // transaction (the save's auto-copy — a filled sibling is never
  // overwritten). The ids are real sibling container ids — never the edited
  // row, never a duplicate.
  declarationSync: z.object({
    updatedContainerIds: z.array(z.number().int().positive()),
  }).optional(),
}).strict();

// Card 20260921_2 — CUS adds a container row after intake: the same fields
// the row editor shows, plus the row appointment (schedule follows the
// container — a new row is a new row awaiting its appointment, no
// re-confirmation step). Strict like its sibling; expectedShipmentVersion
// keeps the optimistic-version contract the line editor already uses.
export const shipmentCusContainerAddSchema = z.object({
  expectedShipmentVersion: z.coerce.number().int().positive(),
  containerNumber: z.string().trim()
    .min(1, 'Số container là bắt buộc')
    .max(50, 'Số container không được quá 50 ký tự'),
  containerTypeId: z.coerce.number().int().positive().nullable().optional(),
  cargoWeightKg: z.union([z.number().finite(), z.string()]).transform((value, ctx) => {
    const raw = String(value).trim();
    if (!/^(0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(raw)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Trọng lượng phải là số không âm, tối đa 9 chữ số nguyên và 2 chữ số thập phân.' });
      return z.NEVER;
    }
    return `${raw.includes('.') ? raw : `${raw}.00`}`.replace(/\.(\d)$/, '.$10');
  }).nullable().optional(),
  cargoVolumeCbm: z.union([z.number().finite(), z.string()]).transform((value, ctx) => {
    const raw = String(value).trim();
    if (!/^(0|[1-9]\d*)(?:\.\d{1,3})?$/.test(raw) || raw.split('.')[0]!.length > 9) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Thể tích phải là số không âm, tối đa 9 chữ số nguyên và 3 chữ số thập phân.' });
      return z.NEVER;
    }
    const [integer, fraction = ''] = raw.split('.');
    return `${integer}.${fraction.padEnd(3, '0')}`;
  }).nullable().optional(),
  routeId: z.coerce.number().int().positive().nullable().optional(),
  operationalSiteId: z.coerce.number().int().positive().nullable().optional(),
  liftSiteId: z.coerce.number().int().positive().nullable().optional(),
  dropoffSiteId: z.coerce.number().int().positive().nullable().optional(),
  // Card 201026124500 (181026185900 A.1): Nhà xe copies with the rest of the
  // lot's row — the carrier plan rides the add wire under the same contract
  // as the columns above (UNDEFINED = the lot's default from the sibling rows
  // rides; EXPLICIT NULL = a deliberate carrier-less row). Biển số/xe KHÔNG
  // copy (ngoài danh sách A.1): the planned plate/vehicle stay entry fields.
  carrierType: z.enum(['OWN', 'EXTERNAL']).nullable().optional(),
  externalCarrierId: z.coerce.number().int().positive().nullable().optional(),
  customerAppointmentAt: z.iso.datetime({ offset: true, error: 'Ngày giờ đóng/trả hàng không hợp lệ.' })
    .nullable()
    .optional(),
}).strict().superRefine((input, ctx) => {
  if (input.carrierType === 'EXTERNAL' && input.externalCarrierId == null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['externalCarrierId'],
      message: 'Nhà xe ngoài cần mã nhà xe.',
    });
  }
  if (input.carrierType !== 'EXTERNAL' && input.externalCarrierId != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['externalCarrierId'],
      message: 'Mã nhà xe ngoài chỉ dùng khi loại nhà xe là EXTERNAL.',
    });
  }
});

export const shipmentCusContainerAddResultSchema = z.object({
  line: shipmentCusWorkspaceContainerLineSchema,
  // SIL-173 (CUS-05 theo SIL-166 da2eb512): present when the lot carries a
  // lot-level tờ khai and this add's fan-out wrote it onto still-empty
  // container rows — the new row and/or older still-empty siblings — in the
  // same transaction. Same shape as the line-update result's declarationSync;
  // ids are real container ids of rows the lot-level number reached.
  declarationSync: z.object({
    updatedContainerIds: z.array(z.number().int().positive()),
  }).optional(),
}).strict();

export const shipmentCusContainerRemoveSchema = z.object({
  expectedShipmentVersion: z.coerce.number().int().positive(),
}).strict();

export const shipmentCusContainerRemoveResultSchema = z.object({
  removedId: z.number().int().positive(),
  shipmentVersion: z.number().int().positive(),
}).strict();

/** Bulk appointment copy. Writes the source line's customerAppointmentAt
 *  onto every container line of the lot still without one, in ONE call — a
 *  set-level write, so the lot version moves once and a half-copied lot
 *  cannot exist. A line that already carries an appointment is never
 *  touched (the CUS ledger's "never overwriting a set one" contract). */
export const shipmentCusContainerAppointmentCopySchema = z.object({
  expectedShipmentVersion: z.number().int().positive(),
}).strict();

export const shipmentCusContainerAppointmentCopyResultSchema = z.object({
  /** Exactly the lines the call wrote — never the source line, never a line
   *  that already had an appointment. */
  updatedContainerIds: z.array(z.number().int().positive()),
  shipmentVersion: z.number().int().positive(),
}).strict();

/** Card 261013200312 — copy one container's tờ khai number onto every
 *  still-empty sibling container of the lot (explicit affordance, dev-lead
 *  ruling's "(hoặc nút copy)" option; mirrors the appointment copy contract).
 *  Never overwrites a container that already carries a number — divergence
 *  stays possible after the copy. */
export const shipmentCusContainerDeclarationCopySchema = z.object({
  expectedShipmentVersion: z.coerce.number().int().positive(),
}).strict();

export const shipmentCusContainerDeclarationCopyResultSchema = z.object({
  /** Exactly the lines the call wrote — never the source container, never a
   *  container that already had its own number. */
  updatedContainerIds: z.array(z.number().int().positive()),
  shipmentVersion: z.number().int().positive(),
}).strict();

const nonNegativeMoneyStringSchema = z.string().regex(/^(0|[1-9]\d*)$/);

export const shipmentRecoveryRecordSchema = z.object({
  expenseId: z.coerce.number().int().positive(),
  expectedExpenseVersion: z.coerce.number().int().positive(),
  expectedSourceVersion: z.string().trim().min(1).max(120),
  expectedRecoveryVersion: z.coerce.number().int().nonnegative(),
  kind: z.enum(['DEPOSIT', 'REPAIR', 'OTHER']),
  recoveredAmount: nonNegativeMoneyStringSchema,
  status: z.enum(['OPEN', 'PARTIAL', 'RECOVERED', 'WAIVED']),
  waiverReason: z.string().trim().max(500).nullable().optional(),
}).strict();

export const shipmentRecoveryRecordResultSchema = z.object({
  fact: shipmentCusWorkspaceRecoveryFactSchema,
}).strict();

// KB Ch.3 §3.1.7 / Ch.10 §10.1.4 — the freight cell/side/groups schemas are
// declared above, before shipmentCusWorkspaceContainerLineSchema, which now
// also carries freightGroups on the drawer's container lines.
export const shipmentCusContainerFlatRowSchema = z.object({
  // Row identity for the workboard's edit sessions and React keys. Positive =
  // the real shipment_containers id. Negative = a lot-level row for a
  // container-less LCL lot (card 365), carrying `-shipmentId` so it can never
  // collide with a container id on the same page; container-scoped writes
  // always miss it (the writer matches id + shipmentId of a real container).
  id: z.number().int().refine((value) => value !== 0, { message: 'Row id is a container id or -shipmentId' }),
  // True for those lot-level rows (absent/false = real container row). LCL
  // lots are forbidden from owning containers, so the Chi Tiết workboard
  // surfaces the LOT itself as one read-only row.
  isLotLevel: z.boolean().optional(),
  shipmentId: z.number().int().positive(),
  shipmentVersion: z.number().int().positive(),
  ordinal: z.number().int().positive(),
  // Null for ad-hoc orders (Lệnh chạy ngoài) — customerName carries the raw text.
  customerId: z.number().int().positive().nullable(),
  isAdHoc: z.boolean(),
  customerName: z.string().nullable(),
  // SIL-1526 — the lot's creator rides the flat row so the owner line prints
  // on every ledger row (twin of the overview item).
  creatorName: z.string().nullable(),
  creatorCode: z.string().nullable(),
  factoryName: z.string().nullable(),
  routeName: z.string().nullable(),
  billOrBookNumber: z.string().nullable(),
  declarationNumber: z.string().nullable(),
  shippingLineName: z.string().nullable(),
  isCombined: z.boolean(),
  classification: z.enum(DISPATCH_CLASSIFICATIONS),
  direction: z.enum(['IMPORT', 'EXPORT']).nullable(),
  containerNumber: z.string().nullable(),
  containerTypeLabel: z.string().nullable(),
  dispatchStatus: z.enum(SHIPMENT_CUS_DISPATCH_STATUSES),
  carrierName: z.string().nullable(),
  // The #359 deferred-plate semantics ride the row: "external carrier,
  // plate arrives later" (CUS sẽ bổ sung) must be distinguishable from a
  // genuinely unassigned vehicle (Chưa gán biển số).
  carrierType: z.enum(['OWN', 'EXTERNAL']).nullable(),
  // SIL-592 (id 692) — live dispatch trip linkage, the flat-row twin of the
  // container line's gating fields: together with carrierType it gates the CUS
  // staff close ("Hoàn thành") for external-carrier rows, so the workboard can
  // render the action from the list wire without a per-row fetch. Required
  // nullable like the line's twin (both flat-row producers emit them).
  tripId: z.number().int().positive().nullable(),
  tripStatus: z.nativeEnum(TripStatus).nullable(),
  // SIL-592 retest 30/10 — flat-row twin of the line's tripDepartureDate: the
  // departure-date half of the staff-close gate (hide "Hoàn thành" while the
  // external run is still in the future — the server close would always
  // refuse, a dead button). Required nullable like the twin fields.
  tripDepartureDate: z.string().nullable(),
  // KB spec/2 §2.2.5 (K2.45) — flat-row twin of the line's paymentTermWarning:
  // the carrier payment-term reason rides the workboard row so the status cell
  // can explain an undetermined hạn thanh toán without a per-row fetch.
  // Optional for producers predating the field.
  paymentTermWarning: z.string().nullable().optional(),
  plateNumber: z.string().nullable(),
  // SIL-1508 (DIS-09) — flat-row twin of the container line's driver-contact
  // readback (live trip contact else planned): the workboard PHÂN XE cell
  // prints the pair and the vehicle editor reseeds from it without a
  // per-row fetch. Optional like paymentTermWarning for older producers.
  externalDriverName: z.string().nullable().optional(),
  externalDriverPhone: z.string().nullable().optional(),
  // Card 161026232339 (DEV SPEC Hàng lẻ §II.3.1) — the FB-092/093 group truck
  // and the two BILLING classes ride the row, so the Chi Tiết workboard can
  // print "Lô hàng lẻ | Thu: Xe 3.5T | Trả: Xe 10T" and the two-line phân xe
  // cell (BKS thực / BKS báo khách) without a per-row fetch.
  //   actualTruckNo  = BKS thực (what runs the lane)
  //   billingTruckNo = BKS báo khách ("xe ảo", what the customer is told)
  //   *VehicleClassCode = vehicle_size_classes.code of the cước thu khách
  //     (rev) / cước trả ĐV (cost) class.
  // All four are null on FCL container rows — the grouping fields never carry
  // a container line — and blank renders as `—`, never `undefined`.
  actualTruckNo: z.string().nullable(),
  billingTruckNo: z.string().nullable(),
  // SIL-547 (spec 23/10 §2) — the lot's CUS rev group id (shipments.rev_group_id):
  // null/absent = ungrouped (a [Gộp hàng] pick), set = already merged. Optional
  // for producers that predate the field, like isLotLevel above; container
  // rows always read null (a container line never joins a rev group).
  revGroupId: z.string().nullable().optional(),
  // SIL-1166 — the PHÂN LOẠI "Ghép (k/N)" tag's group position + live member
  // count. Optional like revGroupId for producers that predate the fields;
  // container rows always read null.
  revGroupOrder: z.number().int().nullable().optional(),
  revGroupMemberCount: z.number().int().nullable().optional(),
  // SIL-548 (id 615, QA fail round 3) — the OTHER merge dimension rides the
  // row: a «Ghép (2/2)» lot whose group is the ĐV COST group
  // (shipments.cost_group_id) must still open the per-lot cước thu editor
  // LOCKED (owner law "lô đã ghép phải KHÓA editor + hướng dẫn tách nhóm
  // trước"). Before this field the Chi tiết wire could not express a cost
  // group at all, so such a lot read as ungrouped and the editor opened fully
  // editable. Null = no cost group; container rows always read null.
  costGroupId: z.string().nullable().optional(),
  // SIL-1166 — cost-side twin of the rev tag facts (cost leads when a lot
  // rides both dimensions). Container rows always read null.
  costGroupOrder: z.number().int().nullable().optional(),
  costGroupMemberCount: z.number().int().nullable().optional(),
  revVehicleClassCode: z.string().nullable(),
  costVehicleClassCode: z.string().nullable(),
  // SIL-548 (id 615, QA fail round 3) — the SAVED manual "Giá cước thu
  // khách" (spec §4.1 field 2, "nhập tay = giá thỏa thuận"): the negotiated
  // override CUS typed, read back from the SAME money channel the settlement
  // boards print (override/snapshot note vocabulary classifies it). null =
  // the lot's price is auto-traced or unset — exactly the editor's blank
  // "Bỏ trống = tự tra" state. The reopen-prefill law reads this, so the
  // editor seeds from what was SAVED, never a stale cache. Optional like
  // revGroupId for producers that predate the field; container rows null.
  revFreightManual: z.number().nullable().optional(),
  liftSite: z.string().nullable(),
  dropoffSite: z.string().nullable(),
  transportDate: z.string().date().nullable(),
  closingAt: z.iso.datetime().nullable(),
  plannedReturnAt: z.iso.datetime().nullable(),
  // SIL-645 (id 750): the legacy (pre-SIL-587) date-only LCL lot's one real
  // time — the lot's live trip "Giờ chạy" instant derived by the same
  // SIL-610 law the overview list renders (deriveLegacyScheduleInstant:
  // stored closingAt/plannedReturnAt win, the instant must fall on the EDD's
  // ICT day, display-only). Optional: older wire payloads keep rendering the
  // bare EDD day (SIL-586 law — never fabricate a 00:00). Container rows
  // always read null.
  derivedScheduleAt: z.iso.datetime().nullable().optional(),
  customerAppointmentAt: z.iso.datetime().nullable(),
  customerNotes: z.string().nullable(),
  operationalNotes: z.string().nullable(),
  raw: z.object({
    containerNumber: z.string().nullable(),
    containerTypeId: z.number().int().positive().nullable(),
    cargoWeightKg: z.string().nullable(),
    cargoVolumeCbm: z.string().nullable(),
  }).strict(),
  fieldAccess: z.object({
    operationalSiteId: fieldAccessSchema,
    containerNumber: fieldAccessSchema,
    containerTypeId: fieldAccessSchema,
    cargoWeightKg: fieldAccessSchema,
    cargoVolumeCbm: fieldAccessSchema,
    routeId: fieldAccessSchema,
    liftSiteId: fieldAccessSchema,
    dropoffSiteId: fieldAccessSchema,
  }).strict(),
  shipmentFieldAccess: shipmentCusWorkspaceShipmentFieldAccessSchema,
  // Server-derived triage state for this real FCL container row. COMPLETE
  // means every applicable field has a value; the ordered missingFields list
  // names exactly what is absent and applies only when the row is incomplete.
  informationStatus: z.enum(['COMPLETE', 'MISSING']),
  missingFields: z.array(shipmentCusMissingFieldSchema),
  shipmentScheduleEditable: z.boolean(),
  shipmentNotesEditable: z.boolean(),
  carrierEditable: z.boolean(),
  plateEditable: z.boolean(),
  liftSiteEditable: z.boolean(),
  dropoffSiteEditable: z.boolean(),
  routeEditable: z.boolean(),
  customerAppointmentEditable: z.boolean(),
  scheduleEditable: z.boolean(),
  // SIL-945 (KB §3.1.7 / §10.1.4) — the three freight column groups
  // (Cước đầu ra · Cước đầu vào · Phí chi hộ) with the 2-line amount+invoice
  // cells. Optional so producers that predate the field keep parsing; the
  // board renders '—' for a missing group instead of inventing zeros.
  freightGroups: shipmentCusFreightGroupsSchema.optional(),
}).strict();

export const shipmentCusContainerFlatResponseSchema = z.object({
  page: z.number().int().positive(),
  limit: z.number().int().min(1).max(100),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  filterOptions: z.object({
    customers: z.array(z.object({
      id: z.number().int().positive(),
      name: z.string(),
    }).strict()),
  }).strict(),
  items: z.array(shipmentCusContainerFlatRowSchema),
}).strict();

export const shipmentCusWorkspaceListResponseSchema = z.object({
  page: z.number().int().positive(),
  limit: z.number().int().min(1).max(100),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  // Card 081026093520: the status-tab counts. FULL-set figures over the same
  // filtered set `total` counts (status-tab lens excluded), so every tab's
  // numeral sizes exactly the rows that tab's lens reveals — never the loaded
  // page. Replaces the page-scoped `pageSummary` that fed the retired summary
  // rail (a page's 20/20/20 beside a whole-set total never read as one scale).
  statusCounts: z.object({
    needsSchedule: z.number().int().nonnegative(),
    needsVehicle: z.number().int().nonnegative(),
    waitingAccounting: z.number().int().nonnegative(),
  }).strict(),
  items: z.array(shipmentCusWorkspaceListItemSchema),
}).strict();

export type ShipmentCusWorkspaceQuery = z.infer<typeof shipmentCusWorkspaceQuerySchema>;
export type ShipmentCusContainerQuery = z.infer<typeof shipmentCusContainerQuerySchema>;
export type ShipmentCusMissingField = z.infer<typeof shipmentCusMissingFieldSchema>;
export type ShipmentCusWorkspaceFinanceSummary = z.infer<typeof shipmentCusWorkspaceFinanceSummarySchema>;
export type ShipmentCusWorkspaceOperationalSummary = z.infer<typeof shipmentCusWorkspaceOperationalSummarySchema>;
export type ShipmentCusWorkspaceDocumentCustody = z.infer<typeof shipmentCusWorkspaceDocumentCustodySchema>;
export type ShipmentDocumentSet = z.infer<typeof shipmentDocumentSetSchema>;
export type ShipmentDocumentSetUpdateInput = z.infer<typeof shipmentDocumentSetUpdateSchema>;

/**
 * SIL-1107 (KB §3.5.4) — ONE of the three independent document-status
 * layers of a lot, with its own state and the NAMES of the documents it
 * still owes. The layers never infer each other, so each answers for
 * itself: e-POD (Lớp 1) · bộ hồ sơ chứng từ gốc (Lớp 2) · nhận phơi
 * (Lớp 3). The "Nợ chứng từ" screen renders all three side by side.
 */
export const shipmentDocumentDebtLayerSchema = z.object({
  layer: z.nativeEnum(ShipmentDocumentDebtLayer),
  label: z.string(),
  /** The layer's own state label (never borrowed from another layer). */
  status: z.string(),
  /** The layer owes nothing — every document it requires is present. */
  ok: z.boolean(),
  /** The layer applies to this lot at all (a lot with no trip owes no phơi). */
  applicable: z.boolean(),
  /** The NAMES of the documents this layer still owes (KB: nêu tên). */
  missingDocuments: z.array(z.string()),
  /** A short count of what the layer still owes (null when it owes nothing). */
  detail: z.string().nullable(),
}).strict();

export type ShipmentDocumentDebtLayerItem = z.infer<typeof shipmentDocumentDebtLayerSchema>;

/**
 * SIL-1073 — one row of the "Nợ chứng từ" screen: a lot whose latest
 * original-document-set fact is not 'Đã đủ' (no fact at all = MISSING).
 * Names the missing documents so kế toán/chứng từ see exactly what is owed
 * (KB §3.5.4: nêu tên tài liệu thiếu, không đồng nhất hóa đơn/biên lai/thuế).
 *
 * SIL-1107 — `layers` adds the KB's THREE independent layers, each with its
 * own missing-document names, so one screen answers "còn thiếu tài liệu gì?"
 * across e-POD · bộ hồ sơ gốc · nhận phơi.
 */
export const shipmentDocumentDebtItemSchema = z.object({
  shipmentId: z.number().int().positive(),
  shipmentCode: z.string().nullable(),
  billOrBookNumber: z.string().nullable(),
  customerName: z.string().nullable(),
  status: z.nativeEnum(ShipmentDocumentSetStatus),
  label: z.string(),
  missingDocuments: z.array(z.string()),
  receiverName: z.string().nullable(),
  receivedOn: z.string().nullable(),
  changedAt: z.iso.datetime().nullable(),
  changedByName: z.string().nullable(),
  /**
   * SIL-1107 — the three layers. Optional so a ROLLING deployment can lag the
   * wire: a backend that predates the layers sends no breakdown, and the
   * screen then renders each layer as '—' instead of failing (the same law
   * the lot-status block keeps for its status summary).
   */
  layers: z.array(shipmentDocumentDebtLayerSchema).optional(),
}).strict();

export type ShipmentDocumentDebtItem = z.infer<typeof shipmentDocumentDebtItemSchema>;
export type ShipmentCusWorkspaceAccountingConfirmation = z.infer<typeof shipmentCusWorkspaceAccountingConfirmationSchema>;
export type ShipmentCusWorkspaceAction = z.infer<typeof shipmentCusWorkspaceActionSchema>;
export type ShipmentCusWorkspaceFieldAccess = z.infer<typeof fieldAccessSchema>;
export type ShipmentCusWorkspaceActiveLock = z.infer<typeof shipmentCusWorkspaceActiveLockSchema>;
export type ShipmentCusWorkspaceListItem = z.infer<typeof shipmentCusWorkspaceListItemSchema>;
export type ShipmentCusWorkspacePassThroughCharge = z.infer<typeof shipmentCusWorkspacePassThroughChargeSchema>;
export type ShipmentCusWorkspaceRecoveryFact = z.infer<typeof shipmentCusWorkspaceRecoveryFactSchema>;
export type ShipmentCusWorkspaceContainerLine = z.infer<typeof shipmentCusWorkspaceContainerLineSchema>;
export type ShipmentCusContainerFlatRow = z.infer<typeof shipmentCusContainerFlatRowSchema>;
export type ShipmentCusFreightGroups = z.infer<typeof shipmentCusFreightGroupsSchema>;
export type ShipmentCusFreightCell = z.infer<typeof shipmentCusFreightCellSchema>;
export type ShipmentCusContainerFlatResponse = z.infer<typeof shipmentCusContainerFlatResponseSchema>;
export type ShipmentCusWorkspaceDetail = z.infer<typeof shipmentCusWorkspaceDetailSchema>;
export type ShipmentCusWorkspaceListResponse = z.infer<typeof shipmentCusWorkspaceListResponseSchema>;
export type ShipmentCusFinanceConfirmationCreateInput = z.infer<typeof shipmentCusFinanceConfirmationCreateSchema>;
export type ShipmentCusDocumentCustodyUpdateInput = z.infer<typeof shipmentCusDocumentCustodyUpdateSchema>;
export type ShipmentCusLockInput = z.infer<typeof shipmentCusLockSchema>;
export type ShipmentCusReopenRequestInput = z.infer<typeof shipmentCusReopenRequestSchema>;
export type ShipmentCusContainerLineUpdateInput = z.infer<typeof shipmentCusContainerLineUpdateSchema>;
export type ShipmentCusContainerAddInput = z.infer<typeof shipmentCusContainerAddSchema>;
export type ShipmentCusContainerAddResult = z.infer<typeof shipmentCusContainerAddResultSchema>;
export type ShipmentCusContainerRemoveInput = z.infer<typeof shipmentCusContainerRemoveSchema>;
export type ShipmentCusContainerRemoveResult = z.infer<typeof shipmentCusContainerRemoveResultSchema>;
export type ShipmentCusContainerLineUpdateResult = z.infer<typeof shipmentCusContainerLineUpdateResultSchema>;
export type ShipmentCusContainerAppointmentCopyInput = z.infer<typeof shipmentCusContainerAppointmentCopySchema>;
export type ShipmentCusContainerAppointmentCopyResult = z.infer<typeof shipmentCusContainerAppointmentCopyResultSchema>;
export type ShipmentCusContainerDeclarationCopyInput = z.infer<typeof shipmentCusContainerDeclarationCopySchema>;
export type ShipmentCusContainerDeclarationCopyResult = z.infer<typeof shipmentCusContainerDeclarationCopyResultSchema>;
export type ShipmentRecoveryRecordInput = z.infer<typeof shipmentRecoveryRecordSchema>;
export type ShipmentRecoveryRecordResult = z.infer<typeof shipmentRecoveryRecordResultSchema>;
