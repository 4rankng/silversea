export enum TripStatus {
  CREATED = 'CREATED',
  IN_TRANSIT = 'IN_TRANSIT',
  COMPLETED = 'COMPLETED',
  CANCELED = 'CANCELED',
}

/** Trip statuses whose revenue/AP has posted to the ledger → billable on debt notices
 *  (giấy báo nợ) and carrier payment statements.
 *
 *  `COMPLETED` is the single terminal / posting state (O2C reconciliation, 01/08/2026 —
 *  `docs/prd/QuyTrinhO2C.docx`). Revenue/AP posts via `postTripCompletion` on the
 *  `IN_TRANSIT → COMPLETED` transition, carrying the migrated photo / zero-revenue /
 *  e-POD gates. The former `LOCKED` milestone has been dropped: costs stay editable
 *  after completion (no hard-freeze); an AR snapshot + dirty-flag on `trips` surfaces
 *  post-completion edits to the accountant reconciliation view instead.
 *
 *  CREATED / IN_TRANSIT / CANCELED have no posted AR and are excluded. */
export const BILLABLE_TRIP_STATUSES = [TripStatus.COMPLETED] as const;

/**
 * Shipment (lô hàng) lifecycle. Mirrors `shipment_status` in
 * `backend/src/db/schema.ts` and the legal edges in
 * `shipment.service.ts`'s `LEGAL_TRANSITIONS`:
 *
 *   PENDING_DATE ──► READY_FOR_DISPATCH ──► DISPATCHED ──► IN_TRANSIT
 *                                                       ──► COMPLETED
 *
 * The PRD requires one canonical shipment status field with five operational
 * stages plus cancellation. Accounting lock is an orthogonal aggregate and
 * never becomes a seventh shipment status.
 */
export enum ShipmentStatus {
  /** Temporary read compatibility for rows created before the 2026 workflow. */
  NEW = 'NEW',
  PENDING_DATE = 'PENDING_DATE',
  READY_FOR_DISPATCH = 'READY_FOR_DISPATCH',
  DISPATCHED = 'DISPATCHED',
  IN_TRANSIT = 'IN_TRANSIT',
  COMPLETED = 'COMPLETED',
  CANCELED = 'CANCELED',
}

export enum ShipmentCusBucket {
  NEW = 'NEW',
  RUNNING = 'RUNNING',
  PENDING_LOCK = 'PENDING_LOCK',
  LOCKED = 'LOCKED',
}

export enum ShipmentDocumentCustody {
  OPS_HOLDING = 'OPS_HOLDING',
  SUBMITTED_TO_ACCOUNTING = 'SUBMITTED_TO_ACCOUNTING',
  SENT_TO_CUSTOMER = 'SENT_TO_CUSTOMER',
}

/**
 * SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the completeness state of the lot's
 * ORIGINAL DOCUMENT SET (bộ hồ sơ chứng từ gốc, the bảng kê condition of
 * Chứng từ/Kế toán). Independent of ShipmentDocumentCustody (who physically
 * holds the set) and of the e-POD upload state — the KB's three layers never
 * infer each other. 'Đã đủ' is reachable ONLY with Người nhận + Ngày nhận
 * thực tế recorded (the server refuses the transition without both).
 */
export enum ShipmentDocumentSetStatus {
  /** Còn thiếu — the lot owes original documents (the default: no facts yet). */
  MISSING = 'MISSING',
  /** Đang bổ sung — the set is being collected/supplemented. */
  SUPPLEMENTING = 'SUPPLEMENTING',
  /** Đã đủ — the set is complete, receiver + actual received date recorded. */
  COMPLETE = 'COMPLETE',
}

export const SHIPMENT_DOCUMENT_SET_STATUS_LABELS: Record<ShipmentDocumentSetStatus, string> = {
  [ShipmentDocumentSetStatus.MISSING]: 'Còn thiếu',
  [ShipmentDocumentSetStatus.SUPPLEMENTING]: 'Đang bổ sung',
  [ShipmentDocumentSetStatus.COMPLETE]: 'Đã đủ',
};

/** SIL-1503 (EXP-05) — trạng thái Giấy báo nợ hiển thị cho KHÁCH: portal card
 *  và PDF export dùng chung một nguồn nhãn (trước đây PDF in raw enum
 *  'SENT'). Keys = BillingDocument['debitNoteStatus'] (types/index.ts) — test
 *  pin parity. */
export const DEBIT_NOTE_STATUS_LABELS: Record<
  'DRAFT' | 'SENT' | 'PENDING_CONFIRM' | 'CONFIRMED' | 'PARTIAL_PAID' | 'PAID' | 'REJECTED' | 'CANCELED',
  string
> = {
  DRAFT: 'Bản nháp',
  SENT: 'Đã gửi',
  PENDING_CONFIRM: 'Chờ xác nhận',
  CONFIRMED: 'Đã xác nhận',
  PARTIAL_PAID: 'Thanh toán một phần',
  PAID: 'Đã thanh toán',
  REJECTED: 'Đang tranh chấp',
  CANCELED: 'Đã hủy',
};

/**
 * SIL-1095 (KB §1.4.3, K1.13) — the five SEPARATE lot statuses shown on the
 * chi tiết lô status block. Five lanes, never merged into one summary state:
 * each lane derives its own value from existing data (cost grid, document
 * layers, trips, receivables, period locks). The label wording is the KB's.
 */
export enum ShipmentLotStatus {
  GHI_NHAN_CHI_PHI = 'GHI_NHAN_CHI_PHI',
  THIEU_CHUNG_TU = 'THIEU_CHUNG_TU',
  HOAN_THANH_VAN_CHUYEN = 'HOAN_THANH_VAN_CHUYEN',
  DA_THANH_TOAN = 'DA_THANH_TOAN',
  DA_KHOA_KY = 'DA_KHOA_KY',
}

export const SHIPMENT_LOT_STATUS_LABELS: Record<ShipmentLotStatus, string> = {
  [ShipmentLotStatus.GHI_NHAN_CHI_PHI]: 'Ghi nhận chi phí',
  [ShipmentLotStatus.THIEU_CHUNG_TU]: 'Thiếu chứng từ',
  [ShipmentLotStatus.HOAN_THANH_VAN_CHUYEN]: 'Hoàn thành vận chuyển',
  [ShipmentLotStatus.DA_THANH_TOAN]: 'Đã thanh toán',
  [ShipmentLotStatus.DA_KHOA_KY]: 'Đã khóa kỳ',
};

/**
 * SIL-1096 (KB §3.1.3, K3.5; trùng K2.69) — the four lập-bảng-ke readiness
 * conditions the chot-debit popover answers "còn thiếu gì" with: hàng hóa ·
 * giá · chứng từ · điều kiện kỳ. Each missing condition names its reason +
 * cách bổ sung; a met condition ticks, never stays silent.
 */
export enum DebitCloseCondition {
  HANG_HOA = 'HANG_HOA',
  GIA = 'GIA',
  CHUNG_TU = 'CHUNG_TU',
  DIEU_KIEN_KY = 'DIEU_KIEN_KY',
}

export const DEBIT_CLOSE_CONDITION_LABELS: Record<DebitCloseCondition, string> = {
  [DebitCloseCondition.HANG_HOA]: 'Hàng hóa',
  [DebitCloseCondition.GIA]: 'Giá',
  [DebitCloseCondition.CHUNG_TU]: 'Chứng từ',
  [DebitCloseCondition.DIEU_KIEN_KY]: 'Điều kiện kỳ',
};

/** The fixed phân-xe label an OWN-fleet trip/truck renders on the debit board
 *  (SIL-838 điểm 2: the cell names the fleet; the plate rides the "Thực:" line
 *  instead). Shared so the FE "Bỏ xe công ty" filter (SIL-1123) matches the
 *  exact string the backend emits instead of a drift-prone literal. */
export const OWN_FLEET_CARRIER_LABEL = 'Đội xe nội bộ SilverSea';

/** Shipment document types — mirrors `shipment_document_type` PG enum. */
export enum ShipmentDocumentType {
  BOOKING = 'BOOKING',
  BL = 'BL',
  DO = 'DO',
  DECLARATION = 'DECLARATION',
  OTHER = 'OTHER',
}

export enum OperationalSiteType {
  FACTORY = 'FACTORY',
  WAREHOUSE = 'WAREHOUSE',
}

export enum MasterImportStatus {
  ANALYZED = 'ANALYZED',
  APPLIED = 'APPLIED',
  REJECTED = 'REJECTED',
}

export enum MasterImportRowClassification {
  ACCEPTED = 'ACCEPTED',
  BLOCKED = 'BLOCKED',
  TEMPLATE = 'TEMPLATE',
  EXAMPLE = 'EXAMPLE',
}

export enum ShipmentFulfillmentType {
  FCL_CONTAINER = 'FCL_CONTAINER',
  LCL_SHIPMENT = 'LCL_SHIPMENT',
}

export enum FulfillmentCancellationDisposition {
  REPLACED = 'REPLACED',
  NOT_REQUIRED = 'NOT_REQUIRED',
}

export enum TripPodStatus {
  DRAFT = 'DRAFT',
  SUBMITTED = 'SUBMITTED',
  ACCEPTED = 'ACCEPTED',
  REJECTED = 'REJECTED',
}

/**
 * Vietnamese labels for e-POD states. The internal approval lifecycle is
 * removed: SUBMITTED evidence is already usable, and ACCEPTED/REJECTED are
 * purely the external customer's acknowledgement outcome.
 */
export const TRIP_POD_STATUS_LABELS: Record<TripPodStatus, string> = {
  [TripPodStatus.DRAFT]: 'Đang chuẩn bị',
  [TripPodStatus.SUBMITTED]: 'Chờ khách xác nhận',
  [TripPodStatus.ACCEPTED]: 'Khách đã xác nhận',
  [TripPodStatus.REJECTED]: 'Khách từ chối',
};

export enum TripPodFileType {
  YARD_OR_DROP_RECEIPT = 'YARD_OR_DROP_RECEIPT',
  SIGNED_DELIVERY_NOTE = 'SIGNED_DELIVERY_NOTE',
  TOLL_TICKET = 'TOLL_TICKET',
}

/**
 * SIL-1107 (KB §3.5.4) — the e-POD document NAMES. The KB's Lớp 1 lists the
 * documents a lot still owes BY NAME, so the name lives ONCE here: the debt
 * screen (BE), the driver submission (FE) and the accountant surfaces all
 * read this map instead of keeping their own copy.
 */
export const TRIP_POD_FILE_LABELS: Record<TripPodFileType, string> = {
  [TripPodFileType.YARD_OR_DROP_RECEIPT]: 'Phiếu bãi / phiếu hạ',
  [TripPodFileType.SIGNED_DELIVERY_NOTE]: 'Biên bản giao nhận có ký nhận',
  [TripPodFileType.TOLL_TICKET]: 'Vé cầu đường',
};

/**
 * SIL-918 (KB §3.5.2/§3.6.1): the required e-POD set is MODE-AWARE — hàng lẻ
 * has no container, so the FCL "Phiếu bãi / phiếu hạ" (phiếu hạ container)
 * slot does not apply; the LCL evidence set is the biên bản giao nhận alone
 * ("dùng bộ chứng từ riêng thay cho phiếu hạ container"). The law lives in
 * the shared package so the driver's screen and the "Nợ chứng từ" screen
 * cannot disagree about what a lot owes.
 */
export function requiredPodFileTypes(cargoMode?: string | null): TripPodFileType[] {
  return cargoMode === 'LCL'
    ? TRIP_POD_REQUIRED_FILE_TYPES.filter((type) => type !== TripPodFileType.YARD_OR_DROP_RECEIPT)
    : [...TRIP_POD_REQUIRED_FILE_TYPES];
}

/** The required e-POD types this trip's mode must carry but does NOT have. */
export function missingPodFileTypes(
  presentFileTypes: readonly string[],
  cargoMode?: string | null,
): TripPodFileType[] {
  const present = new Set(presentFileTypes);
  return requiredPodFileTypes(cargoMode).filter((type) => !present.has(type));
}

/**
 * SIL-1107 (KB §3.5.4) — the three INDEPENDENT document-status layers of one
 * lot. The layers never infer each other: each carries its own state and its
 * own list of missing-document NAMES, and the "Nợ chứng từ" screen shows all
 * three side by side so an accountant can see WHICH layer still owes what.
 */
export enum ShipmentDocumentDebtLayer {
  /** Lớp 1 — e-POD (Chưa có / Đã lưu / Chưa đọc được). */
  EPOD = 'EPOD',
  /** Lớp 2 — bộ hồ sơ chứng từ gốc (Còn thiếu / Đang bổ sung / Đã đủ). */
  DOCUMENT_SET = 'DOCUMENT_SET',
  /** Lớp 3 — nhận phơi (Chưa nhận phơi / Đã nhận phơi). */
  PHOI = 'PHOI',
}

export const SHIPMENT_DOCUMENT_DEBT_LAYER_LABELS: Record<ShipmentDocumentDebtLayer, string> = {
  [ShipmentDocumentDebtLayer.EPOD]: 'e-POD',
  [ShipmentDocumentDebtLayer.DOCUMENT_SET]: 'Bộ hồ sơ chứng từ gốc',
  [ShipmentDocumentDebtLayer.PHOI]: 'Phiếu phơi',
};

/** M8.4 — driver-reported progress event types (append-only log). */
export enum DriverProgressEventType {
  ORDER_RECEIVED = 'ORDER_RECEIVED',
  DEPARTED = 'DEPARTED',
  ARRIVED = 'ARRIVED',
  FUELED = 'FUELED',
  INCIDENT = 'INCIDENT',
  NOTE = 'NOTE',
  PICKED_UP = 'PICKED_UP',
  LOADING_OR_RETURNING = 'LOADING_OR_RETURNING',
  DELIVERED = 'DELIVERED',
}

/** Vietnamese labels for driver progress events (PRD Mxx-HT-01). */
export const DRIVER_PROGRESS_EVENT_LABELS: Record<DriverProgressEventType, string> = {
  [DriverProgressEventType.ORDER_RECEIVED]: 'Đã nhận lệnh gốc',
  [DriverProgressEventType.DEPARTED]: 'Xuất phát',
  [DriverProgressEventType.ARRIVED]: 'Đến nơi',
  [DriverProgressEventType.FUELED]: 'Đổ dầu',
  [DriverProgressEventType.INCIDENT]: 'Sự cố',
  [DriverProgressEventType.NOTE]: 'Ghi chú',
  [DriverProgressEventType.PICKED_UP]: 'Đã lấy vỏ / Lấy hàng',
  [DriverProgressEventType.LOADING_OR_RETURNING]: 'Đang đóng / Trả hàng',
  [DriverProgressEventType.DELIVERED]: 'Đã hạ bãi / Giao hàng xong',
} as const;

export const DRIVER_FULFILLMENT_PROGRESS_SEQUENCE = [
  DriverProgressEventType.ORDER_RECEIVED,
  DriverProgressEventType.PICKED_UP,
  DriverProgressEventType.LOADING_OR_RETURNING,
  DriverProgressEventType.DELIVERED,
] as const;

export const TRIP_POD_REQUIRED_FILE_TYPES = [
  TripPodFileType.YARD_OR_DROP_RECEIPT,
  TripPodFileType.SIGNED_DELIVERY_NOTE,
] as const;

/** M8.4 — driver incidental cost types (out-of-pocket expenses).
 *  27.8 spec additions: WAREHOUSE_FEE (Phí chi kho), LIFT_DROP_ZONE
 *  (read-only 50.000đ default for Lạch Huyện), ROAD_ALLOWANCE (auto from
 *  `trips.totalRoadAllowance`, read-only), and the "Chi phí khác" sub-options
 *  CONTAINER_WASH (Rửa cont) / CONTAINER_WELD (Hàn cont) / TIRE_WEIGH (Cân lốp).
 *  The three LIFT_DROP_ZONE / ROAD_ALLOWANCE / TIRE_WEIGH rows are
 *  read-only on the driver form — they're seeded server-side (Lạch Huyện
 *  default + DB-driven Tiền đường) and only a backend re-compute can change
 *  them. The spec calls for "hệ thống tự động ghi nhận" / "không được điền
 *  tay", so the form just displays them with a note explaining the source. */
export enum DriverIncidentalCostType {
  PER_DIEM = 'PER_DIEM',
  LIFT_FEE = 'LIFT_FEE',
  DROP_FEE = 'DROP_FEE',
  /** Phí chi kho — warehouse / storage fee (27.8). */
  WAREHOUSE_FEE = 'WAREHOUSE_FEE',
  /** Phí nâng/hạ Lạch Huyện — read-only 50.000đ default when route touches
   *  Lạch Huyện (27.8). Seeded server-side, not editable by the driver. */
  LIFT_DROP_ZONE = 'LIFT_DROP_ZONE',
  /** Tiền đường — auto from `trips.totalRoadAllowance` (27.8). Read-only. */
  ROAD_ALLOWANCE = 'ROAD_ALLOWANCE',
  PARKING = 'PARKING',
  TOLL = 'TOLL',
  FUEL = 'FUEL',
  /** Sub-options for "Chi phí khác" (27.8). */
  CONTAINER_WASH = 'CONTAINER_WASH',
  CONTAINER_WELD = 'CONTAINER_WELD',
  TIRE_WEIGH = 'TIRE_WEIGH',
  OTHER = 'OTHER',
}

/** Vietnamese labels for driver incidental cost types (PRD Mxx-HT-01 + 27.8). */
export const DRIVER_INCIDENTAL_COST_LABELS: Record<DriverIncidentalCostType, string> = {
  [DriverIncidentalCostType.PER_DIEM]: 'Phụ cấp ngày',
  [DriverIncidentalCostType.LIFT_FEE]: 'Phí nâng',
  [DriverIncidentalCostType.DROP_FEE]: 'Phí hạ',
  [DriverIncidentalCostType.WAREHOUSE_FEE]: 'Phí chi kho',
  [DriverIncidentalCostType.LIFT_DROP_ZONE]: 'Phí nâng/hạ theo vùng',
  [DriverIncidentalCostType.ROAD_ALLOWANCE]: 'Tiền đường',
  [DriverIncidentalCostType.PARKING]: 'Phí đậu xe',
  [DriverIncidentalCostType.TOLL]: 'Phí cầu đường',
  [DriverIncidentalCostType.FUEL]: 'Tiền dầu',
  [DriverIncidentalCostType.CONTAINER_WASH]: 'Rửa cont',
  [DriverIncidentalCostType.CONTAINER_WELD]: 'Hàn cont',
  [DriverIncidentalCostType.TIRE_WEIGH]: 'Cân lốp',
  [DriverIncidentalCostType.OTHER]: 'Khác',
} as const;

/** Cost types the driver can pick from the form. Read-only auto rows
 *  (LIFT_DROP_ZONE, ROAD_ALLOWANCE) are seeded server-side and only
 *  shown in the read-only banner; they never appear in this picker. FUEL is
 *  excluded because it has its own FuelRefillReportForm. */
export const DRIVER_EDITABLE_COST_TYPES: readonly DriverIncidentalCostType[] = [
  DriverIncidentalCostType.LIFT_FEE,
  DriverIncidentalCostType.DROP_FEE,
  DriverIncidentalCostType.WAREHOUSE_FEE,
  DriverIncidentalCostType.PARKING,
  DriverIncidentalCostType.TOLL,
  DriverIncidentalCostType.CONTAINER_WASH,
  DriverIncidentalCostType.CONTAINER_WELD,
  DriverIncidentalCostType.TIRE_WEIGH,
  DriverIncidentalCostType.OTHER,
] as const;

/** Sub-options for the spec's "Chi phí khác" picker (Rửa cont / Hàn cont
 *  / Cân lốp / Khác). The driver picks one and we store the right enum
 *  value. */
export const CHI_PHI_KHAC_SUBOPTIONS: Array<{
  value: DriverIncidentalCostType;
  label: string;
}> = [
  { value: DriverIncidentalCostType.CONTAINER_WASH, label: 'Rửa cont' },
  { value: DriverIncidentalCostType.CONTAINER_WELD, label: 'Hàn cont' },
  { value: DriverIncidentalCostType.TIRE_WEIGH, label: 'Cân lốp' },
  { value: DriverIncidentalCostType.OTHER, label: 'Khác' },
] as const;

/** Card 20260928_163 — the driver lot-cost family's CATALOG refs. Classification
 *  is the catalog's (`forwarder_expense_types.requires_invoice`), never "did the
 *  driver type an invoice number": the driver form sends `expenseTypeCode` and the
 *  server reads the row. `invoiced` mirrors `requires_invoice`, and the form shows
 *  (and requires) Số hóa đơn only for an invoiced row — so a no-invoice item can
 *  never be pushed into phải thu khách hàng (card 20260928_164 AC2).
 *
 *  The invoiced refs are the canonical ops/chi-hộ codes — FEE_CLEANING 'Phí vệ
 *  sinh', YARD_STORAGE 'Phí lưu bãi', FEE_WAREHOUSE 'Phí lưu kho' — plus the
 *  container pair LIFTING/LOWERING. The card-6 twins SANITATION/STORAGE_FEE were
 *  duplicate display names of the first two (two identical dropdown labels, case
 *  QA-2026-09-25-01) and are retired by migration 20260928_duplicate_fee_codes.
 *
 *  backend/src/tests/card6-driver-lot-cost-classification.test.ts pins this table
 *  against the live catalog rows, so a drift goes red instead of shipping.
 */
export const DRIVER_LOT_COST_EXPENSE_TYPES: ReadonlyArray<{ code: string; invoiced: boolean }> = [
  { code: 'LIFTING', invoiced: true },
  { code: 'LOWERING', invoiced: true },
  { code: 'FEE_CLEANING', invoiced: false },
  { code: 'YARD_STORAGE', invoiced: true },
  { code: 'FEE_WAREHOUSE', invoiced: true },
  { code: 'WAREHOUSE_LABOR', invoiced: false },
  { code: 'CONTAINER_WELD', invoiced: false },
  { code: 'TIRE_WEIGH', invoiced: false },
  { code: 'CONTAINER_SWAP', invoiced: false },
  { code: 'TWO_POINT_DROP', invoiced: false },
  { code: 'CARGO_RESTACK', invoiced: false },
  { code: 'FORKLIFT_DANGKHOA', invoiced: false },
  // Card 20260928_165 — the road-repair fee ("phí sửa chữa dọc đường") is a
  // no-invoice fee: its support is a hand-written receipt, never a VAT invoice.
  { code: 'ROAD_REPAIR', invoiced: false },
  // QA 28/11 finding 08 — the driver picker gains the HÃNG TÀU demurrage row
  // (CR-011.2 Q4's own two-code law: "Lưu cont" = CONTAINER_DEMURRAGE, a
  // distinct catalog fee beside YARD_STORAGE). Invoiced chi-hộ class (Folio
  // ch6: demurrage bills from the shipping line's invoice) and receipt-
  // mandatory per finding 08's expected behavior.
  { code: 'CONTAINER_DEMURRAGE', invoiced: true },
];

/** True when the catalog class of `code` carries an invoice. An unknown or absent
 *  code is NOT invoiced: an entry without a catalog ref keeps the legacy
 *  heuristic and offers no invoice field. */
export function driverLotCostIsInvoiced(code: string | null | undefined): boolean {
  return DRIVER_LOT_COST_EXPENSE_TYPES.some((type) => type.code === code && type.invoiced);
}

/** SIL-769 (09/11, customer CR-006 2B; REV2 /tmp/ticket-v2.txt Task 2B; Frank:
 *  "khách hàng bảo thế nào thì làm thế") — the biên lai photo is MANDATORY for
 *  exactly these driver lot fees: Phí Nâng (LIFTING), Phí Hạ (LOWERING),
 *  Lưu bãi (YARD_STORAGE — the picker's "Phí lưu bãi" row, the cảng/bãi
 *  yard-storage fee, the YARD_STORAGE_LIFT + YARD_STORAGE pair) and — since
 *  the 28/11 QA finding 08 — Phí lưu cont (CONTAINER_DEMURRAGE, the HÃNG
 *  TÀU DEM/DET fee; CR-011.2 Q4's earlier "photo-optional" note for it is
 *  superseded by the report's acceptance: demurrage needs the driver's
 *  receipt exactly like nâng/hạ). Every OTHER
 *  lot row — vệ
 *  sinh, lưu kho, công nhân, hàn cont, đảo vỏ, phí lô hàng khác… — saves
 *  WITHOUT a photo. Supersedes the CP700-03 group law ("MỌI dòng nhóm
 *  DRIVER_SHIPMENT phải có ảnh biên lai — FE chặn + BE từ chối"). Both gates
 *  (the driver form's submit block and `insertDriverIncidentalCostTx`) read
 *  this one shared set so the two can never disagree; the BE names the fee in
 *  its refusal message. A lot row with NO catalog ref (the free
 *  "Chi phí lô hàng khác") is optional. */
export const DRIVER_RECEIPT_REQUIRED_EXPENSE_TYPE_CODES: readonly string[] = [
  'LIFTING',
  'LOWERING',
  'YARD_STORAGE',
  'CONTAINER_DEMURRAGE',
];

/** True when `code` is one of SIL-769's photo-mandatory lot fees. */
export function driverLotCostRequiresReceipt(code: string | null | undefined): boolean {
  return code != null && DRIVER_RECEIPT_REQUIRED_EXPENSE_TYPE_CODES.includes(code);
}

/** Card 20260919_3 — explicit settlement-screen categories on the expense
 *  type catalog (forwarder_expense_types.category). Buckets for the per-lot
 *  payables split (Bảng 2.1 HQGS, Bảng 2.2/2.3 fee columns). Values are
 *  STRUCTURAL slugs only — no place names may ever enter this enum (port/
 *  place identity lives in data rows, labels render from config). Rows whose
 *  type carries no category (null) fall into the on-screen 'Chưa phân loại'
 *  bucket so no money can silently leave the totals. */
export enum ExpenseTypeCategory {
  HQGS = 'HQGS',
  PHAT_SINH = 'PHAT_SINH',
  KHAC = 'KHAC',
  LIFT = 'LIFT',
  DROP = 'DROP',
  CSHT = 'CSHT',
  CARRIER_DETENTION = 'CARRIER_DETENTION',
  REPAIR_ADVANCE = 'REPAIR_ADVANCE',
  CARRIER_FREIGHT = 'CARRIER_FREIGHT',
  ZONE_SURCHARGE = 'ZONE_SURCHARGE',
}

/** Vietnamese labels for shipment statuses (PRD Mxx-HT-01). */
export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  [ShipmentStatus.NEW]: 'Chờ bổ sung ngày',
  [ShipmentStatus.PENDING_DATE]: 'Chờ chốt lịch',
  [ShipmentStatus.READY_FOR_DISPATCH]: 'Sẵn sàng điều xe',
  [ShipmentStatus.DISPATCHED]: 'Đã phân xe',
  [ShipmentStatus.IN_TRANSIT]: 'Đang chạy',
  [ShipmentStatus.COMPLETED]: 'Hoàn thành',
  [ShipmentStatus.CANCELED]: 'Đã hủy',
};

export const SHIPMENT_CUS_BUCKET_LABELS: Record<ShipmentCusBucket, string> = {
  [ShipmentCusBucket.NEW]: 'Mới tạo',
  [ShipmentCusBucket.RUNNING]: 'Đang chạy',
  [ShipmentCusBucket.PENDING_LOCK]: 'Chờ khóa',
  [ShipmentCusBucket.LOCKED]: 'Đã khóa',
};

export const SHIPMENT_DOCUMENT_CUSTODY_LABELS: Record<ShipmentDocumentCustody, string> = {
  [ShipmentDocumentCustody.OPS_HOLDING]: 'Ops đang giữ',
  [ShipmentDocumentCustody.SUBMITTED_TO_ACCOUNTING]: 'Đã nộp Kế toán',
  [ShipmentDocumentCustody.SENT_TO_CUSTOMER]: 'Đã gửi Khách',
};

export function canonicalShipmentStatus(status: ShipmentStatus | string | null | undefined): ShipmentStatus | null {
  switch (status) {
    case ShipmentStatus.NEW:
    case 'DRAFT':
      return ShipmentStatus.PENDING_DATE;
    case ShipmentStatus.PENDING_DATE:
      return ShipmentStatus.PENDING_DATE;
    case ShipmentStatus.READY_FOR_DISPATCH:
      return ShipmentStatus.READY_FOR_DISPATCH;
    case ShipmentStatus.DISPATCHED:
    case 'IN_PROGRESS':
      return ShipmentStatus.DISPATCHED;
    case ShipmentStatus.IN_TRANSIT:
    // Legacy pre-2026 rows carry 'DELIVERED'; no live rows exist (verified
    // 2026-09-06) — read them as still-in-transit.
    case 'DELIVERED':
      return ShipmentStatus.IN_TRANSIT;
    case ShipmentStatus.COMPLETED:
    case 'CLOSED':
      return ShipmentStatus.COMPLETED;
    case ShipmentStatus.CANCELED:
      return ShipmentStatus.CANCELED;
    default:
      return null;
  }
}

export const SHIPMENT_DOCUMENT_TYPE_LABELS: Record<ShipmentDocumentType, string> = {
  [ShipmentDocumentType.BOOKING]: 'Xác nhận đặt chỗ',
  [ShipmentDocumentType.BL]: 'Vận đơn (B/L)',
  [ShipmentDocumentType.DO]: 'Lệnh giao hàng (D/O)',
  [ShipmentDocumentType.DECLARATION]: 'Tờ khai hải quan',
  [ShipmentDocumentType.OTHER]: 'Khác',
};

export enum FuelMode {
  AUTO = 'AUTO',
  FLAT_RATE = 'FLAT_RATE',
}

export enum LoadingType {
  HANG = 'HANG',
  VO = 'VO',
}

export enum Role {
  ADMIN = 'ADMIN',
  MANAGER = 'MANAGER',
  ACCOUNTANT = 'ACCOUNTANT',
  DRIVER = 'DRIVER',
  OPS = 'OPS', // formerly FORWARDER — renamed 2024-08 for role migration
  // Wave 0: customer-portal user (M3 customer portal, ships Wave 2). Row-scoped
  // to their own shipments via scopedByCustomer. Today has no UI; the role +
  // `p, CUSTOMER, customer_portal, read` policy row are the forward-looking gate.
  CUSTOMER = 'CUSTOMER',
  // Wave 0: nhân viên CSKH (M10 customer service). Creates/edits shipments
  // and their docs/declarations; cannot dispatch or post to ledger. Gets
  // `shipments read|write` + `customer_portal read` per phase-01 architecture.
  // Formerly CLERK — renamed 2024-08 for role migration.
  CUS = 'CUS',
  DISPATCHER = 'DISPATCHER',
}

/** Roles that can record financial operations and access financial reports. */
export const FINANCIAL_ROLES: readonly Role[] = [Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT] as const;

/**
 * Roles that may mutate the `/shipments/new` intake surface (durable
 * quick-create → root update → declarations → containers) and its master-data
 * helpers (operational sites, shipping lines). `/shipments/new` is shared by
 * CUS and Điều vận — one authority list for route guards AND service checks
 * so the two cannot drift apart again.
 */
export const SHIPMENT_INTAKE_MUTATION_ROLES: readonly Role[] = [Role.ADMIN, Role.MANAGER, Role.CUS, Role.DISPATCHER] as const;

/**
 * Roles that may READ the intake operational-site dropdowns
 * (GET /api/shipments/operational-sites — the lot customer's factories plus
 * the shared warehouse catalog). Read-only authority: every write on the
 * surface stays on SHIPMENT_INTAKE_MUTATION_ROLES. The lot review workspace
 * (/shipments/:id) and the intake form fetch this list regardless of role, so
 * an internal seat holding `shipments read` (OPS) must read it too — a 403
 * here blanks the NHÀ MÁY column behind a red fetch banner.
 */
export const SHIPMENT_SITE_READ_ROLES: readonly Role[] = [Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.CUS, Role.DISPATCHER, Role.OPS] as const;

/** Check whether a role belongs to the financial operations group. */
export function isFinancialRole(role: Role | string | undefined): boolean {
  return !!role && (FINANCIAL_ROLES as readonly string[]).includes(role);
}

export enum TxnType {
  TRIP_REVENUE = 'TRIP_REVENUE',
  PAYMENT_RECEIVED = 'PAYMENT_RECEIVED',
  PENALTY = 'PENALTY',
  MANAGEMENT_FEE = 'MANAGEMENT_FEE',
  ADJUSTMENT = 'ADJUSTMENT',
  DRIVER_SALARY = 'DRIVER_SALARY',
  VENDOR_EXPENSE = 'VENDOR_EXPENSE',
  VENDOR_PAYMENT = 'VENDOR_PAYMENT',
  OPS_ADVANCE = 'OPS_ADVANCE',
  OPS_SETTLEMENT = 'OPS_SETTLEMENT',
  EXTERNAL_CARRIER_COST = 'EXTERNAL_CARRIER_COST',
  FUEL_EXPENSE = 'FUEL_EXPENSE',
  UNLOCK_REVERSAL = 'UNLOCK_REVERSAL',
  COMMISSION = 'COMMISSION',
  DRIVER_PAYOUT = 'DRIVER_PAYOUT',
  SERVICE_FEE = 'SERVICE_FEE',
  /** SIL-1361 (FIN-05) — charge side of an issued Giấy báo nợ on the customer
   *  statement (read-time projection of the bill, never a persisted posting,
   *  never a payment). */
  DEBIT_NOTE = 'DEBIT_NOTE',
}

export enum CarrierType {
  OWN = 'OWN',
  EXTERNAL = 'EXTERNAL',
}

export enum SettlementMethod {
  COMPANY_DIRECT = 'COMPANY_DIRECT',
  OPS_ADVANCE = 'OPS_ADVANCE',
}

export enum DebitNoteMode {
  MONTHLY = 'MONTHLY',
  WEEKLY = 'WEEKLY',
  PER_BATCH = 'PER_BATCH',
}

/**
 * B2 (feedback202606 GAP 7) — Role of a `truck_cap_table` partner.
 * INVESTOR (default): a capital partner sharing the truck's profit by %.
 * DRIVER: a driver-contributor modeled as a per-truck profit participant by %.
 * A row with role=DRIVER means that named partner is entitled to that % of
 * the truck's profit (manual fraction per row — no contract table). The
 * distribution math is owner-agnostic; `role` only labels the partner for UI.
 */
export enum TruckCapRole {
  INVESTOR = 'INVESTOR',
  DRIVER = 'DRIVER',
}

export enum TrailerType {
  FT20 = '20FT',
  FT40 = '40FT',
}

export enum TruckStatus {
  ACTIVE = 'ACTIVE',
  MAINTENANCE = 'MAINTENANCE',
  INACTIVE = 'INACTIVE',
}

export enum TrailerStatus {
  ACTIVE = 'ACTIVE',
  MAINTENANCE = 'MAINTENANCE',
  INACTIVE = 'INACTIVE',
}

export enum DriverStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
}


export enum CustomerStatus {
  ACTIVE = 'ACTIVE',
  LOCKED = 'LOCKED',
}

export const TRIP_STATUS_LABELS: Record<TripStatus, string> = {
  [TripStatus.CREATED]: 'Mới tạo',
  [TripStatus.IN_TRANSIT]: 'Đang chạy',
  [TripStatus.COMPLETED]: 'Hoàn thành',
  [TripStatus.CANCELED]: 'Đã hủy',
};

/** Canonical status colors — single source of truth for all trip status rendering. */
export const TRIP_STATUS_COLORS: Record<TripStatus, string> = {
  [TripStatus.CREATED]: '#69736F',     // graphite — mới tạo
  [TripStatus.IN_TRANSIT]: '#176E45',  // forest — đang chạy
  [TripStatus.COMPLETED]: '#177448',   // emerald — hoàn thành
  [TripStatus.CANCELED]: '#A0444E',    // oxblood — đã hủy
};

/** Data-completeness strip colors. */
export const DATA_COMPLETENESS_COLORS = {
  complete: '#177448',   // emerald — đầy đủ số liệu
  incomplete: '#A45D1C', // bronze — thiếu số liệu
  na: 'transparent',     // CREATED / CANCELED — not applicable
} as const;

export const ROLE_LABELS: Record<Role, string> = {
  [Role.ADMIN]: 'Quản trị viên',
  [Role.MANAGER]: 'Quản lý',
  [Role.ACCOUNTANT]: 'Kế toán',
  [Role.DRIVER]: 'Lái xe',
  [Role.OPS]: 'Vận hành', // formerly 'Giao nhận'
  [Role.CUSTOMER]: 'Khách hàng',
  [Role.DISPATCHER]: 'Điều vận',
  // Card 20260921_25: business label, never the internal role code — the
  // nav calls this role "Nghiệp vụ Chứng từ" and the users permission badges
  // already said "Chứng từ" while this map still leaked the code.
  [Role.CUS]: 'Chứng từ',
};

export const FUEL_MODE_LABELS: Record<FuelMode, string> = {
  [FuelMode.AUTO]: 'Tự động',
  [FuelMode.FLAT_RATE]: 'Khoán',
};

export const LOADING_TYPE_LABELS: Record<LoadingType, string> = {
  [LoadingType.HANG]: 'Hàng',
  [LoadingType.VO]: 'Vỏ',
};

export enum PenaltyStatus {
  ACTIVE = 'ACTIVE',
  CANCELED = 'CANCELED',
}

export const PENALTY_STATUS_LABELS: Record<PenaltyStatus, string> = {
  [PenaltyStatus.ACTIVE]: 'Hiệu lực',
  [PenaltyStatus.CANCELED]: 'Đã hủy',
};

/** Debit-note lifecycle status labels live in DEBIT_NOTE_STATUS_LABELS above
 *  (SIL-1503 merge: one source; the old second copy stood here).
 *  DebitNoteStatus keeps its exported name for `shared/src/index.ts`. */
export type DebitNoteStatus = 'DRAFT' | 'SENT' | 'PENDING_CONFIRM' | 'CONFIRMED' | 'PARTIAL_PAID' | 'PAID' | 'REJECTED' | 'CANCELED';

/** Default seeds for forwarder_expense_types config table. `category` carries
 *  the card 20260919_3 settlement category (null = chưa phân loại — WEIGHING
 *  stays uncategorized per ruling; the admin surface reclassifies, no
 *  migration). */
export const OPS_EXPENSE_TYPE_DEFAULTS: Record<string, { name: string; defaultMarkup: boolean; billingLabel: string; category?: ExpenseTypeCategory | null }> = {
  LIFTING:        { name: 'Phí nâng container',        defaultMarkup: false, billingLabel: 'Phí nâng container', category: ExpenseTypeCategory.LIFT },
  LOWERING:       { name: 'Phí hạ container',           defaultMarkup: false, billingLabel: 'Phí hạ container', category: ExpenseTypeCategory.DROP },
  WEIGHING:       { name: 'Phí cân hàng',               defaultMarkup: false, billingLabel: 'Phí cân hàng', category: ExpenseTypeCategory.PHAT_SINH },
  CUSTOMS:        { name: 'Phí làm tờ khai hải quan',   defaultMarkup: true,  billingLabel: 'Phí hải quan', category: ExpenseTypeCategory.HQGS },
  INFRASTRUCTURE: { name: 'Phí kết cấu hạ tầng',        defaultMarkup: false, billingLabel: 'Phí hạ tầng', category: ExpenseTypeCategory.CSHT },
  INSPECTION:     { name: 'Phí kiểm hóa tại cảng',      defaultMarkup: false, billingLabel: 'Phí kiểm hóa', category: ExpenseTypeCategory.HQGS },
  INSPECTION_SVC: { name: 'Phí phục vụ kiểm hóa',       defaultMarkup: true,  billingLabel: 'Phí phục vụ kiểm hóa', category: ExpenseTypeCategory.HQGS },
  OTHER:          { name: 'Phí chi hộ khác',             defaultMarkup: false, billingLabel: 'Chi phí khác', category: ExpenseTypeCategory.KHAC },
  // Card 20260921_4 — the customer's chi-hộ fee list ("các chi phí.pdf" §1),
  // seeded as DATA (fee names live in the catalog, never in code). All are
  // invoice-bearing chi-hộ fees (seed policy pins requiresInvoice), and
  // invoice-bearing types default the customer charge to the amount.
  LIFT_EMPTY:     { name: 'Phí nâng vỏ',                 defaultMarkup: false, billingLabel: 'Phí nâng vỏ', category: ExpenseTypeCategory.LIFT },
  LIFT_CARGO:     { name: 'Phí nâng hàng',               defaultMarkup: false, billingLabel: 'Phí nâng hàng', category: ExpenseTypeCategory.LIFT },
  YARD_STORAGE_LIFT: { name: 'Phí lưu bãi',              defaultMarkup: false, billingLabel: 'Phí lưu bãi', category: ExpenseTypeCategory.LIFT },
  LOWER_EMPTY:    { name: 'Phí hạ vỏ',                   defaultMarkup: false, billingLabel: 'Phí hạ vỏ', category: ExpenseTypeCategory.DROP },
  LOWER_CARGO:    { name: 'Phí hạ hàng',                 defaultMarkup: false, billingLabel: 'Phí hạ hàng', category: ExpenseTypeCategory.DROP },
  YARD_STORAGE:   { name: 'Phí lưu bãi',                 defaultMarkup: false, billingLabel: 'Phí lưu bãi', category: ExpenseTypeCategory.DROP },
  CONTAINER_DEMURRAGE: { name: 'Phí lưu cont (DEM/DET)', defaultMarkup: false, billingLabel: 'Phí lưu vỏ', category: ExpenseTypeCategory.DROP },
  FEE_EXTENSION:  { name: 'Phí gia hạn',                 defaultMarkup: false, billingLabel: 'Phí gia hạn', category: ExpenseTypeCategory.KHAC },
  FEE_CLEANING:   { name: 'Phí vệ sinh',                 defaultMarkup: false, billingLabel: 'Phí vệ sinh', category: ExpenseTypeCategory.KHAC },
  FEE_SCANNING:   { name: 'Phí soi chiếu',               defaultMarkup: false, billingLabel: 'Phí soi chiếu', category: ExpenseTypeCategory.KHAC },
  FEE_STEVEDORING: { name: 'Phí bốc xếp',                defaultMarkup: false, billingLabel: 'Phí bốc xếp', category: ExpenseTypeCategory.KHAC },
  FEE_LABOR:      { name: 'Phí công nhân',               defaultMarkup: false, billingLabel: 'Phí công nhân', category: ExpenseTypeCategory.KHAC },
  FEE_WAREHOUSE:  { name: 'Phí lưu kho',                 defaultMarkup: false, billingLabel: 'Phí lưu kho', category: ExpenseTypeCategory.KHAC },
  // Card _2: dispatcher-entered zone surcharge — the structural kind the 2.3
  // ladder reads (payee ruling (i): carrier-paid costs via ops intake).
  ZONE_SURCHARGE: { name: 'Phí nâng/hạ theo vùng',        defaultMarkup: false, billingLabel: 'Phí nâng/hạ theo vùng', category: ExpenseTypeCategory.PHAT_SINH },
  // Card 20260928_165 — the driver's road-repair fee ("phí sửa chữa dọc
  // đường"). It is a ROAD-bucket fee (never billed to the customer) whose
  // support is the hand-written receipt (ROAD_REPAIR_EVIDENCE_TYPE), so it must
  // also join a seed POLICY class — a catalog code with no class lands in the
  // contradictory requiresInvoice:false + substituteEvidenceAllowed:false state
  // card 20260928_181 fixed for CUSTOMS/ZONE_SURCHARGE.
  ROAD_REPAIR:    { name: 'Phí sửa chữa dọc đường',      defaultMarkup: false, billingLabel: 'Phí sửa chữa dọc đường', category: ExpenseTypeCategory.REPAIR_ADVANCE },
  // Card 20261004_355 — fuel spend gets its own row so OPS Khai chi phí stops
  // filing diesel under "Phí chi hộ khác" and the fuel class vanishes from
  // reports. No-invoice class (see the seed policy): the driver-side analog is
  // the refill-report flow, and OPS fuel claims ride receipts; the admin
  // surface can reclassify if the owner wants the invoice gate instead.
  FUEL:           { name: 'Phí nhiên liệu / dầu',        defaultMarkup: false, billingLabel: 'Phí nhiên liệu', category: ExpenseTypeCategory.KHAC },
};

/** SIL-770 (owner decision 09/11/2026, "khách hàng bảo thế nào thì làm thế") —
 *  the catalog codes that belong to the DRIVER's own cost buckets (tiền dầu,
 *  sửa chữa dọc đường/vá vỏ). "Chi phí của ai người đó tự khai": they stay
 *  full on the driver side (its own expense endpoints are untouched) and are
 *  filtered OUT of the Ops/CUS "Khai báo chi phí" picker
 *  (`listActiveOpsExpenseTypes`) so Ops cannot mis-declare a driver cost.
 *  Codes, not names: an admin rename must not resurrect the row in the Ops
 *  list. Supersedes card 20261004_355's OPS-fuel intent on this picker only —
 *  historical ops rows keep their codes. */
export const DRIVER_EXPENSE_TYPE_CODES: Record<string, true> = {
  FUEL: true,
  ROAD_REPAIR: true,
};

export const NO_INVOICE_EVIDENCE_TYPES = [
  'RECEIPT',
  'BANK_TRANSFER',
  'ONSITE_PHOTO',
  'SIGNED_CONFIRMATION',
] as const;

/** Card 20260921_4 — the customer's three chi-hộ fee families, derived from
 *  the settlement category (never the name, which is rename-proof data):
 *  LIFT → Nâng, DROP → Hạ, everything else → Phí khác (the catch-all). */
export const EXPENSE_FEE_GROUP_LABELS = {
  LIFT: 'Nâng',
  DROP: 'Hạ',
  OTHER: 'Phí khác',
} as const;
export type ExpenseFeeGroup = keyof typeof EXPENSE_FEE_GROUP_LABELS;

export function expenseFeeGroupOf(category: string | null | undefined): ExpenseFeeGroup {
  if (category === 'LIFT') return 'LIFT';
  if (category === 'DROP') return 'DROP';
  return 'OTHER';
}

/** Card 20260928_161 — the Ops cost group ('Nâng' / 'Hạ' / 'Phí khác') of an
 *  invoice-bearing chi-hộ fee. Both the Ops declaration form and the server
 *  side of `POST /api/ops/expenses` derive the group from the catalog row's
 *  settlement `category` through this ONE rule, so a code like `LIFT_EMPTY`,
 *  `LIFT_CARGO` or `YARD_STORAGE_LIFT` lands in Nâng instead of the Phí khác
 *  catch-all, and re-categorising a fee in the admin catalog moves it without
 *  a code change. Codes are never matched: they are data an admin can rename.
 *  Non-invoice rows are out of scope — the caller's default (`OPS_REGULAR`)
 *  stands, because "có hóa đơn hay không" is a separate axis. */
export function opsInvoicedCostGroupOf(category: string | null | undefined): 'INVOICED_LIFT' | 'INVOICED_DROP' | 'INVOICED_OTHER' {
  const group = expenseFeeGroupOf(category);
  if (group === 'LIFT') return 'INVOICED_LIFT';
  if (group === 'DROP') return 'INVOICED_DROP';
  return 'INVOICED_OTHER';
}

export type NoInvoiceEvidenceType = typeof NO_INVOICE_EVIDENCE_TYPES[number];

export const NO_INVOICE_EVIDENCE_TYPE_LABELS: Record<NoInvoiceEvidenceType, string> = {
  RECEIPT: 'Phiếu thu / biên nhận / vé lẻ',
  BANK_TRANSFER: 'Chuyển khoản / ví điện tử',
  ONSITE_PHOTO: 'Ảnh hiện trường có thời gian / địa điểm',
  SIGNED_CONFIRMATION: 'Xác nhận ký nhận của người nhận / quản lý',
};

export const DEFAULT_NO_INVOICE_EVIDENCE_TYPES: readonly NoInvoiceEvidenceType[] = [
  'RECEIPT',
  'BANK_TRANSFER',
  'ONSITE_PHOTO',
  'SIGNED_CONFIRMATION',
] as const;

/** Card 20260928_165 — the road-repair fee's supporting document is the
 *  hand-written receipt the PM calls "phiếu thu viết tay": the driver must
 *  attach it, and the accountant files and settles the phơi-phiếu row against
 *  it. One named slug (not a literal at each call site) so the driver form, the
 *  server guard and the accountant's screen cannot drift apart. */
export const ROAD_REPAIR_EVIDENCE_TYPE: NoInvoiceEvidenceType = 'RECEIPT';

/** The expense codes whose supporting document IS the hand-written receipt
 *  (never a VAT invoice), keyed to the evidence kind that names it. One fact,
 *  three consumers: the driver form requires the receipt for these codes, the
 *  server refuses an entry without it, and the phơi-phiếu row labels the
 *  attachment with the same kind — so the requirement cannot drift per side. */
export const RECEIPT_EVIDENCE_EXPENSE_TYPE_CODES: Readonly<Record<string, NoInvoiceEvidenceType>> = {
  ROAD_REPAIR: ROAD_REPAIR_EVIDENCE_TYPE,
};

export const NO_INVOICE_REQUIRED_SCOPE = 'TRIP_OR_SHIPMENT' as const;

export const NO_INVOICE_DEFAULT_CATEGORY_ALIASES: Record<string, readonly string[]> = {
  LIFTING: ['Bốc xếp tại hiện trường', 'Lao động thời vụ tại hiện trường'],
  LOWERING: ['Hạ container tại hiện trường', 'Lao động thời vụ tại hiện trường'],
  WEIGHING: ['Vé cân hàng', 'Phiếu cân hàng'],
  INFRASTRUCTURE: ['Vé bãi/đò/đường', 'Phí nhỏ có phiếu lẻ'],
  INSPECTION: ['Xử lý khẩn cấp tại cảng/kho', 'Phí kiểm hóa tại cảng/kho'],
  INSPECTION_SVC: ['Dịch vụ xử lý khẩn cấp tại cảng/kho', 'Phục vụ kiểm hóa tại cảng/kho'],
  OTHER: ['Vật tư nhỏ phục vụ chuyến', 'Chi phí hiện trường nhỏ lẻ'],
};

export const NO_INVOICE_POLICY_DEFAULTS = {
  perItemLimit: 1_000_000,
  perDayLimit: 5_000_000,
};

export enum AdvanceRequestStatus {
  // Card 20261005 — Ops tạo yêu cầu tạm ứng ở trạng thái chờ duyệt; Kế toán
  // duyệt mới ghi ledger + treasury. Các truy vấn số dư đang lọc RECORDED nên
  // khoản PENDING tự động không lọt vào ví hay báo cáo hoàn ứng.
  PENDING = 'PENDING',
  RECORDED = 'RECORDED',
  DRAFT = 'DRAFT',
  VOIDED = 'VOIDED',
}

export enum AdvanceSettlementStatus {
  DRAFT = 'DRAFT',
  RECORDED = 'RECORDED',
  VOIDED = 'VOIDED',
  REVERSED = 'REVERSED',
}

export enum ExpenseEntryStatus {
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
}

export const CARRIER_TYPE_LABELS: Record<CarrierType, string> = {
  [CarrierType.OWN]: 'Xe nhà',
  [CarrierType.EXTERNAL]: 'Xe ngoài',
};

/** `shipments.tradeDirection` (backend/src/db/schema/shipments.ts) — nhập khẩu
 *  / xuất khẩu, NOT trong nước. The wire value is the raw enum; the board
 *  paints the label from this map (card 20261005_383). */
export type TradeDirection = 'IMPORT' | 'EXPORT';

export const TRADE_DIRECTION_LABELS: Record<TradeDirection, string> = {
  IMPORT: 'Nhập',
  EXPORT: 'Xuất',
};

export const SETTLEMENT_METHOD_LABELS: Record<SettlementMethod, string> = {
  [SettlementMethod.COMPANY_DIRECT]: 'Công ty trả trực tiếp',
  [SettlementMethod.OPS_ADVANCE]: 'Chi hộ tạm ứng',
};

/** B2 — Vietnamese labels for `truck_cap_table.role`. */
export const TRUCK_CAP_ROLE_LABELS: Record<TruckCapRole, string> = {
  [TruckCapRole.INVESTOR]: 'Đối tác',
  [TruckCapRole.DRIVER]: 'Lái xe',
};

export const ADVANCE_REQUEST_STATUS_LABELS: Record<AdvanceRequestStatus, string> = {
  [AdvanceRequestStatus.PENDING]: 'Chờ phê duyệt',
  [AdvanceRequestStatus.RECORDED]: 'Đã ghi nhận',
  [AdvanceRequestStatus.DRAFT]: 'Chưa ghi sổ',
  [AdvanceRequestStatus.VOIDED]: 'Đã hủy',
};

export const ADVANCE_SETTLEMENT_STATUS_LABELS: Record<AdvanceSettlementStatus, string> = {
  [AdvanceSettlementStatus.DRAFT]: 'Chưa hoàn tất',
  [AdvanceSettlementStatus.RECORDED]: 'Đã ghi nhận',
  [AdvanceSettlementStatus.VOIDED]: 'Đã hủy',
  [AdvanceSettlementStatus.REVERSED]: 'Đã hoàn tác',
};

export const TRAILER_STATUS_LABELS: Record<TrailerStatus, string> = {
  [TrailerStatus.ACTIVE]: 'Hoạt động',
  [TrailerStatus.MAINTENANCE]: 'Bảo trì',
  [TrailerStatus.INACTIVE]: 'Ngưng hoạt động',
};

export const TRAILER_TYPE_LABELS: Record<TrailerType, string> = {
  [TrailerType.FT20]: '20FT',
  [TrailerType.FT40]: '40FT',
};

export const TIRE_STATUSES = ['IN_STOCK', 'IN_USE', 'DISPOSED'] as const;
export type TireStatus = typeof TIRE_STATUSES[number];

export const TIRE_STATUS_LABELS: Record<TireStatus, string> = {
  IN_STOCK: 'Dự phòng',
  IN_USE: 'Đang dùng',
  DISPOSED: 'Đã thanh lý',
};

// Lý do thanh lý lốp (chọn từ danh sách khi tháo lốp để thanh lý). "Khác" cho
// phép nhập ghi chú tự do ở phía UI; backend chỉ bắt buộc chuỗi khác rỗng.
export const TIRE_DISPOSAL_REASONS = [
  'Hư hỏng',
  'Mòn gai lốp',
  'Rò rỉ',
  'Hết tuổi thọ',
  'Bán',
  'Mất',
  'Khác',
] as const;

// ─── Notification ───────────────────────────────────────────────────────────
export enum NotificationType {
  TRIP_CREATED = 'TRIP_CREATED',
  TRIP_DISPATCHED = 'TRIP_DISPATCHED',
  TRIP_IN_TRANSIT = 'TRIP_IN_TRANSIT',
  TRIP_COMPLETED = 'TRIP_COMPLETED',
  TRIP_CANCELED = 'TRIP_CANCELED',
  PAYMENT_RECEIVED = 'PAYMENT_RECEIVED',
  PENALTY_CREATED = 'PENALTY_CREATED',
  PENALTY_CANCELED = 'PENALTY_CANCELED',
  OVERDUE_PAYMENT = 'OVERDUE_PAYMENT',
  SALARY_PERIOD_CLOSING = 'SALARY_PERIOD_CLOSING',
  SYSTEM_ANNOUNCEMENT = 'SYSTEM_ANNOUNCEMENT',
  ADVANCE_SETTLEMENT_APPROVED = 'ADVANCE_SETTLEMENT_APPROVED',
  SHIPMENT_HANDOFF = 'SHIPMENT_HANDOFF',
  /** Card 051026231511 — the bell counterpart of the overview 'Quỹ âm' strip. */
  FUND_NEGATIVE = 'FUND_NEGATIVE',
}

export const NOTIFICATION_TYPE_LABELS: Record<NotificationType, string> = {
  [NotificationType.TRIP_CREATED]: 'Chuyến mới',
  [NotificationType.TRIP_DISPATCHED]: 'Chuyến đã điều phối',
  [NotificationType.TRIP_IN_TRANSIT]: 'Chuyến đang chạy',
  [NotificationType.TRIP_COMPLETED]: 'Chuyến hoàn thành',
  [NotificationType.TRIP_CANCELED]: 'Chuyến đã hủy',
  [NotificationType.PAYMENT_RECEIVED]: 'Thanh toán nhận được',
  [NotificationType.PENALTY_CREATED]: 'Phạt mới',
  [NotificationType.PENALTY_CANCELED]: 'Hủy phạt',
  [NotificationType.OVERDUE_PAYMENT]: 'Thanh toán quá hạn',
  [NotificationType.SALARY_PERIOD_CLOSING]: 'Sắp chốt kỳ lương',
  [NotificationType.SYSTEM_ANNOUNCEMENT]: 'Thông báo hệ thống',
  [NotificationType.ADVANCE_SETTLEMENT_APPROVED]: 'Phiếu hoàn ứng đã duyệt',
  [NotificationType.SHIPMENT_HANDOFF]: 'Lô hàng được giao cho điều vận',
  [NotificationType.FUND_NEGATIVE]: 'Quỹ âm',
};

/**
 * High-value push whitelist — the ONLY notification types that wake a device,
 * and the role audience each pushes to. Everything else stays in-app only
 * (still recorded in the notification drawer) so low-signal events don't spam
 * every role. Absent types => no push. This is the single knob to tune.
 *
 * Audiences (per `docs/prd/QuyTrinhO2C.docx` push MVP — scoped to Driver + Điều vận):
 *  - 'driver'      → DRIVER role only.
 *  - 'dispatcher'  → Điều vận authority (MANAGER/ADMIN in the dispatcher seat).
 *  - 'financial'   → ACCOUNTANT + MANAGER/ADMIN (financial office action).
 *  - 'all'         → every role (avoid; the PRD narrows this to truly universal events).
 */
export type PushAudience = 'driver' | 'dispatcher' | 'financial' | 'all';
export const PUSH_RULES: Partial<Record<NotificationType, PushAudience>> = {
  // Driver must act now:
  [NotificationType.TRIP_DISPATCHED]: 'driver',
  [NotificationType.TRIP_CANCELED]: 'driver',
  [NotificationType.PENALTY_CREATED]: 'driver',
  [NotificationType.PENALTY_CANCELED]: 'driver',
  // Office action needed:
  [NotificationType.PAYMENT_RECEIVED]: 'financial',
  // PRD push MVP: settlement-approved is Driver + Điều vận only. Previously
  // pushed to every role ('all'), which violated the MVP scope.
  [NotificationType.ADVANCE_SETTLEMENT_APPROVED]: 'driver',
  // FUND_NEGATIVE is deliberately absent — in-app only, like OVERDUE_PAYMENT
  // (the receivable reminder it sits beside). A negative balance is a
  // same-day accounting warning, not a "stop what you are doing" device wake.
};

export * from './api-paths';
export * from './lcl-cargo-fit';
export * from './lcl-lot-cont';
export * from './billing-plate';

// ─── Supplier type taxonomy (Wave 3 M6.2) ──────────────────────────────────

/**
 * Canonical supplier-type taxonomy. A supplier may have multiple types
 * (e.g. a PORT that is also a WAREHOUSE, or a CARRIER that also sells
 * FUEL). Stored on `suppliers.types` as a Postgres text[].
 *
 * Backward-compat: `isFuelSupplier` (boolean) is mirrored from
 * `types.includes('FUEL')` by supplier-types.service.syncFuelFlag.
 */
export enum SupplierType {
  CARRIER = 'CARRIER',
  PORT = 'PORT',
  WAREHOUSE = 'WAREHOUSE',
  SHIPPING_LINE = 'SHIPPING_LINE',
  CUSTOMS = 'CUSTOMS',
  SERVICE = 'SERVICE',
  FUEL = 'FUEL',
}

/** Customer-portal scope policy. Multi-entity access is an explicit exception. */
export enum CustomerAccountType {
  SINGLE_ENTITY = 'SINGLE_ENTITY',
  CORPORATE_GROUP = 'CORPORATE_GROUP',
  AGENCY = 'AGENCY',
}

export const SUPPLIER_TYPES: readonly SupplierType[] = Object.freeze([
  SupplierType.CARRIER,
  SupplierType.PORT,
  SupplierType.WAREHOUSE,
  SupplierType.SHIPPING_LINE,
  SupplierType.CUSTOMS,
  SupplierType.SERVICE,
  SupplierType.FUEL,
]);

export const SUPPLIER_TYPE_LABELS: Record<SupplierType, string> = {
  [SupplierType.CARRIER]: 'Vận chuyển',
  [SupplierType.PORT]: 'Cảng',
  [SupplierType.WAREHOUSE]: 'Kho',
  [SupplierType.SHIPPING_LINE]: 'Hãng tàu',
  [SupplierType.CUSTOMS]: 'Hải quan',
  [SupplierType.SERVICE]: 'Dịch vụ',
  [SupplierType.FUEL]: 'Nhiên liệu',
};

// ─── FB-090: LCL vehicle sourcing rule (DEV SPEC Hàng lẻ §I) ────────────────
//
// "Hàng lẻ Xe tải = 100% Xe ngoài; Hàng lẻ Cont 20'/40' = Xe nội bộ hoặc
// Xe ngoài." The rule keys on the vehicle-class KIND (truck tonnage vs
// container), which is exactly `vehicle_size_classes.is_container` — so it
// is DERIVED, never a stored column: an operator cannot flip a truck class
// to internal-only by editing a row. FB-092's gán-xe popup and FB-093's
// settlement consume this to gate the internal-fleet option.
export enum LclVehicleSourcing {
  /** 100% xe ngoài — truck tonnage classes (LCL xe tải). */
  EXTERNAL_ONLY = 'EXTERNAL_ONLY',
  /** Xe nội bộ hoặc xe ngoài — container classes (LCL cont 20'/40'). */
  INTERNAL_OR_EXTERNAL = 'INTERNAL_OR_EXTERNAL',
}

export const LCL_VEHICLE_SOURCING_LABELS: Record<LclVehicleSourcing, string> = {
  [LclVehicleSourcing.EXTERNAL_ONLY]: '100% xe ngoài',
  [LclVehicleSourcing.INTERNAL_OR_EXTERNAL]: 'Xe nội bộ hoặc xe ngoài',
};

/** Resolve the LCL sourcing rule for a vehicle size class. */
export function lclVehicleSourcingRule(isContainer: boolean): LclVehicleSourcing {
  return isContainer
    ? LclVehicleSourcing.INTERNAL_OR_EXTERNAL
    : LclVehicleSourcing.EXTERNAL_ONLY;
}

/**
 * Company VAT default (card 081026104400-511, LEAD RULING 2026-10-08): VN VAT
 * standard 10%; the 2% reduction → 8% applies to eligible services
 * 01/07/2025–31/12/2026 and transport/logistics qualifies. Admin-configurable
 * within {0, 5, 8, 10}%; until configured (or after a future owner review past
 * 31/12/2026) this is the fallback wherever a VAT computation has no rate.
 */
export const DEFAULT_VAT_RATE = 0.08;

/**
 * Standard container shipping lines operating in Vietnam (Hải Phòng, Cát Lái, Cái Mép).
 * Used as standard suggestions for shipment creation and container tracking.
 */
export const DEFAULT_SHIPPING_LINES = Object.freeze([
  'Maersk',
  'MSC',
  'COSCO',
  'CMA CGM',
  'Hapag-Lloyd',
  'ONE',
  'Evergreen',
  'OOCL',
  'Yang Ming',
  'Wan Hai',
  'SITC',
  'ZIM',
  'HMM',
  'PIL',
  'KMTC',
  'TS Lines',
  'Sinokor',
  'Heung-A',
  'RCL',
  'Samudera',
] as const);

/**
 * LCL "Quy cách đóng gói" suggestion vocabulary — the manufacturer-style
 * formats dispatchers name when calling an order in ("để trưởng gọi ý giống
 * nhà máy", round 19). Suggestions only: the field stays free-text, so a
 * format the list misses still types through (FB-079's 2026-09-06
 * guarantee). A fixed catalog is a separate owner card ("sau thêm trường
 * cố định") and would consume this same constant.
 */
export const LCL_PACKAGE_TYPE_SUGGESTIONS = Object.freeze([
  'Thùng gỗ',
  'Pallet',
  'Roll',
  'Carton',
  'Box',
  'Crate',
  'Khung',
  'Bao',
  'Can',
] as const);

// ─── Dispatch planning ──────────────────────────────────────────────────────────

// Dispatch-zone taxonomy is DB-owned (dispatch_zones table, seeded) — codes
// and labels are read from the API (GET /dispatch-zones), never listed in
// code. Zone membership of a port is ports.dispatch_zone, validated against
// the live taxonomy at the write boundary. Never infer zone from port names.

/**
 * Fulfillment-owned operational classification: SINGLE (Đơn), DOUBLE (Kẹp),
 * COMBINED (Kết hợp), LCL (Lẻ), LCL_PICKUP (Lấy Lẻ). A label only — it never
 * infers trip pairing, vehicle sharing, or shipment-level `Đóng kết hợp`.
 *
 * The four cont models describe how many shells a run moves and in how many
 * legs: Đơn = one 40' shell, closed then dropped at the port, one way. Kẹp =
 * two 20' shells. Kết hợp = deliver the return load first, then close the
 * outbound load on the way back, two ways.
 *
 * LCL_PICKUP is the LCL-specific fourth case: the truck takes an EMPTY shell
 * (one already emptied, or one whose previous load was delivered), runs a
 * combined leg to close LCL cargo into it for the warehouse transfer, then
 * either comes back with the shell empty OR closes it and returns to the
 * port. The ending is a dispatcher's task-tag choice, not a second
 * classification — the ending is purely the dispatcher's manual tag choice
 * (card 20261005_362 removed the shell-tag auto-seed).
 */
export const DISPATCH_CLASSIFICATIONS = ['SINGLE', 'DOUBLE', 'COMBINED', 'LCL', 'LCL_PICKUP'] as const;
export type DispatchClassification = (typeof DISPATCH_CLASSIFICATIONS)[number];

/** Vietnamese operator labels for each classification. */
export const DISPATCH_CLASSIFICATION_LABELS: Record<DispatchClassification, string> = {
  SINGLE: 'Đơn',
  DOUBLE: 'Kẹp',
  COMBINED: 'Kết hợp',
  LCL: 'Lẻ',
  LCL_PICKUP: 'Lấy Lẻ',
};

/**
 * SIL-638 (id 742) TC5 — the per-container intake classification vocabulary
 * (a strict subset of DISPATCH_CLASSIFICATIONS). SIL-643 (id 748, owner
 * 01/11) removed the CUS create form's Phân loại picker — the intake now
 * always sends 'SINGLE' (ĐƠN); the field stays on the wire for the BE
 * reconcile and the dispatch plan-PATCH flow, which remain the only
 * classification writers. Omitted on the wire still = SINGLE.
 */
export const CONTAINER_CLASSIFICATIONS = ['SINGLE', 'DOUBLE', 'COMBINED'] as const;
export type ContainerClassification = (typeof CONTAINER_CLASSIFICATIONS)[number];

/**
 * The Lảy Lẻ run always moves one 40' empty shell, whatever the row's own
 * container code says — the shell is the truck's, not the lot's.
 */
export const LCL_PICKUP_TRAILER_TYPE = '40FT' as const;

/**
 * Task tag pre-selected when a row is classified Lấy Lẻ: the run's defining
 * move is taking an already-empty shell and closing LCL cargo into it
 * (canonical pool label, migration 0066). The dispatcher then adds the
 * ending tag — `HẠ VỎ ...` to come back with the shell empty, or a
 * port/bãi tag to close it and return to the port.
 */
