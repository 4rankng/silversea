import { localDateTimeToIso } from '../../../lib/shipment-operations';
import { ShipmentStatus, shipmentVolumeCbm } from '@tingting/shared';

export type CargoMode = 'FCL' | 'LCL';
export type SaveIntent = 'DRAFT' | 'CREATE' | 'SUBMIT';

export interface ShipmentCreateFormState {
  customerId: string;
  /** Lệnh chạy ngoài (MasterDataNhaMay §4): free-text customer when no
   *  catalog row is selected — payload sends rawCustomerName + null id. */
  isAdHoc: boolean;
  rawCustomerName: string;
  rawRouteName: string;
  /** Ad-hoc LCL free-text factory (payload factoryName; catalog LCL derives
   *  it from the picked site instead). */
  factoryName: string;
  routeId: string;
  cargoTypeId: string;
  bookingRef: string;
  blNumber: string;
  shippingLineName: string;
  tradeDirection: '' | 'IMPORT' | 'EXPORT';
  cargoMode: CargoMode;
  isCombined: boolean;
  /** Card 20260922_6 — "có cược" intake tick + expected amount (string input
   *  state; payload coerces digits). Intake intent only — the persisted
   *  outcome is the deposit_refund_trackers row from the create tx. */
  hasDeposit: boolean;
  depositAmount: string;
  operationalSiteId: string;
  pickupWarehouseSiteId: string;
  /** Kho (CFS/Cảng) free text for hàng lẻ (FB-105 spec §2: the picker accepts a
   *  catalog pick OR typed text). Meaning follows `tradeDirection`: Nhập khẩu =
   *  "Kho lấy hàng", Xuất khẩu = "Kho trả hàng". The payload maps it onto the
   *  lot's direction-correct lift/drop name (pickup_location /
   *  delivery_location); the catalog pick still rides `pickupWarehouseSiteId`. */
  pickupWarehouseName: string;
  /** SIL-765 — additional "Kho lấy hàng" rows (điểm bốc hàng 2..N) of the same
   *  lot. Each row is the SAME hybrid pick as the primary field (catalog site
   *  id XOR typed text); an empty row never reaches the payload. */
  extraPickupWarehouses: Array<{ siteId: string; name: string }>;
  customsCutoffAt: string;
  closingAt: string;
  plannedReturnAt: string;
  expectedDeliveryDate: string;
  /**
   * SIL-587 (id 687, khách 29/10): LCL's single schedule field is
   * "Ngày giờ đóng trả" — a complete Vietnam wall-clock datetime
   * ("YYYY-MM-DDTHH:mm", the SplitDateTimeField wire shape). The payload maps
   * it direction-correct (IMPORT → plannedReturnAt, else closingAt — the same
   * law the overview quick-edit writes) and derives expectedDeliveryDate from
   * its VN date part, so the day keeps driving the transport-date filter and
   * the auto-status rule. `expectedDeliveryDate` itself stays edit-prefill
   * only (a legacy LCL lot's stored day).
   */
  lclClosingAt: string;
  /**
   * LCL split-lot extra delivery dates (doc Create Shipment Block 2B: "[+]"
   * adds more delivery days). The backend has no array column for these yet,
   * so they persist formatted inside the driver note; the first date is
   * `expectedDeliveryDate` proper and drives the auto-status rule.
   */
  extraDeliveryDates: string[];
  /**
   * SIL-660 (owner ruling 02/11): Số tờ khai CẤP LÔ cho hàng lẻ — bản hẹp
   * của máy declaration pre-SIL-521, sống lại CHỈ cho tab LCL (SIL-601: lẻ
   * = 1 lô 1 cont nên tờ khai là thuộc tính của cả lô). Persist vào entity
   * `shipment_declarations` qua POST/PUT /shipments/:id/declarations (xem
   * buildShipmentDeclarationPayload + workflow reconcile) — root payload
   * vẫn KHÔNG mang declarationNumber. FCL bỏ trống trường này: per-cont là
   * luật (SIL-600/SIL-701).
   */
  declarationNumber: string;
  cargoWeightKg: string;
  cargoVolumeCbm: string;
  packageCount: string;
  packageType: string;
  /** SIL-1133 (KB Ch.3 §3.2.4) — "Mô tả hàng hóa" (hàng lẻ, optional). */
  cargoDescription: string;
  /**
   * SIL-846 (id 975, KH 15/11): 'Trọng tải (Loại xe tính cước)' — the LCL
   * lot's vehicle-size-class pick (vehicle_size_classes catalog). The value
   * is the basis the hệ thống tra Bảng giá cước thu khách on. Optional: an
   * empty pick creates the lot and leaves the pricing class for the CUS
   * debit workspace / LCL allocation to settle.
   */
  revVehicleClassId: string;
  operationalNotes: string;
}

export interface ShipmentContainerDraft {
  key: string;
  /** Persisted row id when the draft edits an EXISTING container (SIL-171
   *  edit mode). The batch reconcile updates by id and deletes the rest, so
   *  carrying it keeps an unchanged edit an UPDATE — without it every save
   *  would delete + reinsert the lot's containers (and 409 on lots with
   *  issued dispatch orders). Undefined on the create form. */
  id?: number;
  containerNumber: string;
  containerTypeId: string;
  /** Selected independently for this container. */
  routeId: string;
  /** Ad-hoc free-text row route (Lệnh chạy ngoài §4.2) — XOR with routeId. */
  rawRouteName: string;
  pickupPortId: string;
  dropoffPortId: string;
  /** Ad-hoc free-text cảng nâng/hạ (Lệnh chạy ngoài) — XOR with the ids. */
  rawPickupPortName: string;
  rawDropoffPortName: string;
  cargoWeightKg: string;
  cargoVolumeCbm: string;
  /** Ngày giờ đóng/trả của riêng container này, entered in Vietnam local time. */
  customerAppointmentAt: string;
  /** SIL-701: số tờ khai của riêng container này (per-cont, trùng số trong lô
   *  là hợp lệ — entered at create time). Rỗng = chưa có. */
  declarationNumber: string;
  /** Per-container factory authority (SILVER L1): empty inherits nothing —
   *  the shipment factory pre-fills new rows as a suggestion only. */
  operationalSiteId: string;
  /** Ad-hoc free-text row factory (Lệnh chạy ngoài §4.2) — XOR with the id. */
  rawFactoryName: string;
}

/** `mode` is the top-of-form Loại hàng band (cards 211026130215/30315): it
 *  carries no validation issues (the mode is always chosen), so it never joins
 *  `sectionDefinitions` — it exists for the section DOM id only. `schedule`
 *  survives ONLY as the readiness group id for the appointment/closing
 *  datetime requirements — the "Lịch & ghi chú" DOM section it used to name
 *  is gone (SIL-611): those datetime fields live in the top band and the
 *  container rows, and the form's last section is now `notes`. */
export type ShipmentCreateSectionId = 'identity' | 'route' | 'cargo' | 'schedule' | 'notes' | 'mode' | 'declaration';

export interface ShipmentCreateIssue {
  fieldId: string;
  message: string;
  sectionId: ShipmentCreateSectionId;
}

export interface ShipmentCreateSectionReadiness {
  id: ShipmentCreateSectionId;
  label: string;
  complete: boolean;
  missingCount: number;
}

export interface ShipmentCreateReadiness {
  draftReady: boolean;
  dispatchReady: boolean;
  initialStatus: ShipmentStatus.PENDING_DATE | ShipmentStatus.READY_FOR_DISPATCH;
  issues: ShipmentCreateIssue[];
  sections: ShipmentCreateSectionReadiness[];
  firstInvalidFieldId: string | null;
}

export const EMPTY_SHIPMENT_CREATE_FORM: ShipmentCreateFormState = {
  customerId: '',
  isAdHoc: false,
  rawCustomerName: '',
  rawRouteName: '',
  factoryName: '',
  routeId: '',
  cargoTypeId: '',
  bookingRef: '',
  blNumber: '',
  shippingLineName: '',
  tradeDirection: '',
  cargoMode: 'FCL',
  isCombined: false,
  hasDeposit: false,
  depositAmount: '',
  operationalSiteId: '',
  pickupWarehouseSiteId: '',
  pickupWarehouseName: '',
  extraPickupWarehouses: [],
  customsCutoffAt: '',
  closingAt: '',
  plannedReturnAt: '',
  expectedDeliveryDate: '',
  lclClosingAt: '',
  extraDeliveryDates: [],
  declarationNumber: '',
  cargoWeightKg: '',
  cargoVolumeCbm: '',
  packageCount: '',
  packageType: '',
  cargoDescription: '',
  revVehicleClassId: '',
  operationalNotes: '',
};

/** VN đồng formatting for the deposit-amount input: digits in, dotted
 *  thousands out ("5000000" → "5.000.000"). Payload strips non-digits. */
export function formatVnMoney(raw: string): string {
  const digits = raw.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  if (!digits) return '';
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function createEmptyContainer(): ShipmentContainerDraft {
  return {
    key: crypto.randomUUID(),
    containerNumber: '',
    containerTypeId: '',
    declarationNumber: '',
    routeId: '',
    rawRouteName: '',
    pickupPortId: '',
    dropoffPortId: '',
    rawPickupPortName: '',
    rawDropoffPortName: '',
    cargoWeightKg: '',
    cargoVolumeCbm: '',
    customerAppointmentAt: '',
    operationalSiteId: '',
    rawFactoryName: '',
  };
}

/**
 * Start a new FCL row from the preceding row's data (REQ-22 REVERSED, ticket
 * 221026173728 22/10 — SIL-488 closes the workspace gap of reversal 093c5334,
 * which only reached the CUS ledger): pressing "Thêm container" inherits the
 * previous row's shared fields — route, factory, ports, weight and the
 * schedule window — but NEVER its two per-container identifiers: the
 * Số container stays empty for entry and the Loại cont stays blank ("Chọn
 * loại") for the operator's own pick. The payload already sends an EXPLICIT
 * `containerTypeId: null` when unpicked, so the server cannot re-copy either.
 *
 * SIL-701/SIL-600: SỐ TỜ KHAI rides the SHARED half of that split — one
 * declaration usually covers the lot's containers (the SIL-521 "các container
 * trong cùng lô được chia sẻ số" model), so the new row inherits it and each
 * row stays freely editable afterwards (divergence allowed, duplicates never
 * blocked).
 */
export function createContainerFromPrevious(
  previous?: ShipmentContainerDraft,
): ShipmentContainerDraft {
  if (!previous) return createEmptyContainer();

  return {
    ...previous,
    key: crypto.randomUUID(),
    containerNumber: '',
    containerTypeId: '',
    // SIL-171: a cloned row is a NEW container — never inherit the source
    // row's persisted id (the reconcile would overwrite its sibling).
    id: undefined,
  };
}

/**
 * SIL-513 (owner 26/10): the STT column's hover copy DUPLICATES the row — a
 * full-value copy of the source line (số cont, loại, tờ khai, nhà máy, tuyến,
 * cảng, kg, giờ đóng/trả) inserted right below it. Deliberately DIFFERENT
 * from `createContainerFromPrevious` (whose REQ-22-reversed contract leaves
 * số cont + loại + tờ khai empty for "Thêm container"): this is an EXPLICIT
 * row copy ("copy dòng đó" — §3.2 UX note 26/10), so the clone carries the
 * whole line, declaration included (same-lot repeats are legal per SIL-521).
 * Still never inherits the persisted `id` — a duplicated row is a NEW
 * container; the reconcile would overwrite its sibling.
 */
export function duplicateContainerRow(
  previous: ShipmentContainerDraft,
): ShipmentContainerDraft {
  return {
    ...previous,
    key: crypto.randomUUID(),
    id: undefined,
  };
}

function issue(
  fieldId: string,
  message: string,
  sectionId: ShipmentCreateSectionId,
): ShipmentCreateIssue {
  return { fieldId, message, sectionId };
}

export function getShipmentCreateReadiness(
  form: ShipmentCreateFormState,
  containers: ShipmentContainerDraft[],
): ShipmentCreateReadiness {
  const issues: ShipmentCreateIssue[] = [];
  // Ad-hoc bypass (MasterDataNhaMay §4.1): exactly two catalog prerequisites
  // are waived — Nhà máy + Tuyến đường chuẩn/Bảng giá định mức (KB K3.23
  // §3.2.3, PM/PO memo 24/11); the ports stay required and an ad-hoc row may
  // satisfy them with the typed raw name instead of a catalog pick.
  const adHoc = form.isAdHoc;

  if (!adHoc && !form.customerId) {
    issues.push(issue('shipment-customer', 'Chọn khách hàng.', 'identity'));
  }
  if (adHoc && !form.customerId && !form.rawCustomerName.trim()) {
    issues.push(issue('shipment-customer', 'Nhập tên khách hàng (lệnh chạy ngoài).', 'identity'));
  }
  if (!form.tradeDirection) {
    issues.push(issue('shipment-trade-direction', 'Chọn hình thức nhập khẩu hoặc xuất khẩu.', 'identity'));
  } else if (form.tradeDirection === 'IMPORT' && !form.blNumber) {
    issues.push(issue('shipment-booking-ref', 'Hàng Nhập cần Số Bill.', 'identity'));
  } else if (form.tradeDirection === 'EXPORT' && !form.bookingRef) {
    issues.push(issue('shipment-booking-ref', 'Hàng Xuất cần Số Booking.', 'identity'));
  }
  if (!adHoc && form.cargoMode === 'LCL' && !form.routeId) {
    issues.push(issue('shipment-route', 'Chọn tuyến đường.', 'route'));
  }

  if (form.cargoMode === 'FCL') {
    containers.forEach((row, index) => {
      const prefix = `container-${row.key}`;
      const label = `Container ${index + 1}`;
      if (!row.containerTypeId) issues.push(issue(`${prefix}-type`, `${label}: chọn loại container.`, 'cargo'));
      if (!adHoc) {
        if (!row.operationalSiteId) issues.push(issue(`${prefix}-factory`, `${label}: chọn nhà máy.`, 'cargo'));
        if (!row.routeId) issues.push(issue(`${prefix}-route`, `${label}: chọn tuyến đường.`, 'cargo'));
      }
      // KB K3.23 §3.2.3 (SIL-965): Cảng nâng/Cảng hạ are NOT waived — the
      // ad-hoc row just gets the typed raw name as a second satisfying
      // channel (XOR with the catalog id, the same rule the payload applies).
      if (!row.pickupPortId && !(adHoc && row.rawPickupPortName.trim())) issues.push(issue(`${prefix}-pickup-port`, `${label}: chọn cảng nâng.`, 'cargo'));
      if (!row.dropoffPortId && !(adHoc && row.rawDropoffPortName.trim())) issues.push(issue(`${prefix}-dropoff-port`, `${label}: chọn cảng hạ.`, 'cargo'));
      // SIL-1103 (K2.128): giờ đóng/trả is required only for NEW rows — an
      // EXISTING row (persisted id) may clear it (empty = chưa chốt lịch).
      // Treating the clear as a missing field dead-ended the edit save
      // (QA lot 1314: "Bắt buộc 8/9", request never sent) while the API
      // accepts the trip-free clear as a lawful undo of readiness.
      if (!row.customerAppointmentAt && row.id == null) issues.push(issue(`${prefix}-customer-appointment`, `${label}: chọn ngày giờ đóng/trả.`, 'schedule'));
      // SIL-917 (KB §3.2.5): the container row carries an optional
      // Thể tích (CBM) input. A blank cell is legal; a TYPED value must pass
      // the shared volume contract — the form never sends a value the API
      // would answer with 400 (the same law as the lot-level CBM below).
      const rowCbm = row.cargoVolumeCbm.trim();
      if (rowCbm) {
        const parsedRowCbm = shipmentVolumeCbm.safeParse(rowCbm);
        if (!parsedRowCbm.success) {
          issues.push(issue(`${prefix}-volume`, parsedRowCbm.error.issues[0]?.message ?? 'Thể tích không hợp lệ.', 'cargo'));
        }
      }
    });
  } else {
    // FB-105 (spec §2): a hàng lẻ lot needs BOTH operating points — the Nhà máy
    // and the Kho (CFS/Cảng) — and each accepts a catalog pick OR typed text
    // (the "+ Thêm kho" button is the catalog route). Ad-hoc lots waive the
    // catalog prerequisites as before.
    if (!adHoc && !form.operationalSiteId && !form.factoryName.trim()) {
      issues.push(issue('shipment-operational-site', 'Chọn nhà máy.', 'route'));
    }
    if (!adHoc && !form.pickupWarehouseSiteId && !form.pickupWarehouseName.trim()) {
      issues.push(issue('shipment-pickup-warehouse', 'Chọn kho lấy hàng.', 'route'));
    }
    // SIL-765 — an extra pickup-warehouse row is OPTIONAL (AC: một kho vẫn
    // chạy bình thường), but a STARTED row must name a point — catalog pick
    // or typed text, never a blank second line.
    form.extraPickupWarehouses.forEach((row, index) => {
      if (!row.siteId && !row.name.trim()) {
        issues.push(issue(`shipment-pickup-warehouse-extra-${index}`, 'Chọn kho hoặc nhập tên kho lấy hàng.', 'route'));
      }
    });
    // SIL-846 (KH 15/11): Quy cách đóng gói is a SUGGESTION, not a gate —
    // the combobox keeps its curated options and free text, but a blank
    // value no longer blocks Tạo lô hàng (no issue, no *). Số lượng +
    // trọng lượng stay enforced below.
    if (!form.packageCount || Number(form.packageCount) < 1) issues.push(issue('shipment-package-count', 'Nhập số lượng kiện lớn hơn 0.', 'cargo'));
    if (!form.cargoWeightKg || Number(form.cargoWeightKg) <= 0) issues.push(issue('shipment-cargo-weight', 'Nhập trọng lượng lớn hơn 0.', 'cargo'));
    // SIL-719 (id 839): CBM is optional for LCL (SIL-328 dropped `required`)
    // and the shared contract owns the rule — "Thể tích phải là số không âm"
    // — so a typed 0 is a LEGAL value ("không có thể tích" is a real answer)
    // and the customer must be able to save it. Only a negative or malformed
    // volume is an issue, and the shared schema is the single owner of that
    // rule: the form never sends a value the API would answer with 400.
    const cbm = form.cargoVolumeCbm.trim();
    if (cbm) {
      const parsedCbm = shipmentVolumeCbm.safeParse(cbm);
      if (!parsedCbm.success) {
        issues.push(issue('shipment-cargo-volume', parsedCbm.error.issues[0]?.message ?? 'Thể tích không hợp lệ.', 'cargo'));
      }
    }
    // SIL-587: one required "Ngày giờ đóng trả" datetime. A stored EDD
    // (edit-prefilled legacy lot) also satisfies the schedule requirement, so
    // editing an old lot is never blocked on re-entering the new field.
    if (!form.lclClosingAt && !form.expectedDeliveryDate) {
      issues.push(issue('shipment-lcl-closing-at', 'Chọn ngày giờ đóng trả.', 'schedule'));
    }
  }

  const sectionDefinitions: Array<[ShipmentCreateSectionId, string]> = [
    ['identity', 'Nhận diện lô'],
    ['route', 'Điểm vận hành & tuyến'],
    ['cargo', 'Thông tin hàng'],
    ['schedule', 'Lịch & ghi chú'],
  ];
  const sections = sectionDefinitions.map(([id, label]) => {
    const missingCount = issues.filter((item) => item.sectionId === id).length;
    return { id, label, complete: missingCount === 0, missingCount };
  });

  return {
    // Ad-hoc drafts are create-ready with a free-text customer instead of a
    // catalog id (Lệnh chạy ngoài §4.1).
    draftReady: Boolean(form.customerId) || (form.isAdHoc && Boolean(form.rawCustomerName.trim())),
    dispatchReady: issues.length === 0,
    initialStatus: form.cargoMode === 'LCL' && (form.lclClosingAt || form.expectedDeliveryDate || form.closingAt || form.plannedReturnAt)
      ? ShipmentStatus.READY_FOR_DISPATCH
      : ShipmentStatus.PENDING_DATE,
    issues,
    sections,
    firstInvalidFieldId: issues[0]?.fieldId ?? null,
  };
}

/** DRAFT = partial save (customer only). CREATE = full intake validation.
 *  SUBMIT = CREATE + submit-for-dispatch (no UI caller today; pre-existing,
 *  left in place). */
export function validateShipmentCreate(
  intent: SaveIntent,
  readiness: ShipmentCreateReadiness,
): ShipmentCreateIssue[] {
  if (intent === 'DRAFT') {
    return readiness.draftReady
      ? []
      : [issue('shipment-customer', 'Chọn khách hàng để tạo lô hàng.', 'identity')];
  }
  return readiness.issues;
}

interface OperationalSiteName {
  id: number;
  name: string;
  shortName?: string;
}

/** A different customer's factories cannot remain on a draft. Preserve an
 * independently chosen route, including a manual ad-hoc route override. */
export function resetCustomerSite(
  selection: { operationalSiteId: string; routeId: string },
  sites: ReadonlyArray<{ id: number; routeId: number | null }>,
) {
  const factoryRoute = sites.find((site) => String(site.id) === selection.operationalSiteId)?.routeId;
  return {
    operationalSiteId: '',
    routeId: factoryRoute != null && String(factoryRoute) === selection.routeId ? '' : selection.routeId,
  };
}

/**
 * SIL-1080 (K2.16, KB §3.2.2 "đổi khách hàng → bỏ nhà máy sai quan hệ và chỉ
 * rõ trường cần chọn lại"): the EXACT wipe `applyCustomerSwitch` performs on
 * the previous customer's factory/warehouse picks, extracted so the confirm
 * dialog can preview the same state — the names that will be deleted and the
 * chip's before/after — instead of a generic sentence.
 */
export function customerSwitchClearedState(
  form: ShipmentCreateFormState,
  containers: readonly ShipmentContainerDraft[],
  sites: ReadonlyArray<{ id: number; routeId: number | null }>,
): { form: ShipmentCreateFormState; containers: ShipmentContainerDraft[] } {
  return {
    form: {
      ...form,
      ...resetCustomerSite(form, sites),
      pickupWarehouseSiteId: '',
      pickupWarehouseName: '',
      // SIL-765 — the extra "Kho lấy hàng" rows belong to the previous
      // customer exactly like the primary kho pick.
      extraPickupWarehouses: [],
      // FB-105: the typed factory name belongs to the previous customer's
      // factory just like the site id — reset both, or the stale text
      // satisfies the required check for the NEW customer's lot.
      factoryName: '',
    },
    containers: containers.map((row) => ({ ...row, ...resetCustomerSite(row, sites) })),
  };
}

export function buildShipmentRootPayload(
  form: ShipmentCreateFormState,
  containers: ShipmentContainerDraft[],
  sites: OperationalSiteName[],
) {
  // FB-105 (spec §2/§3): hàng lẻ names BOTH operating points, and the Kho
  // (CFS/Cảng) field means "Kho lấy hàng" for hàng Nhập and "Kho trả hàng" for
  // hàng Xuất. Resolve the display names once (catalog short name first, else
  // the typed free text) and store them on the direction-correct lift/drop
  // columns so điều vận prints Nâng/Trả instead of "—".
  const siteLabel = (siteId: string, fallback: string) => {
    const site = siteId ? sites.find((item) => String(item.id) === siteId) : undefined;
    return (site ? site.shortName || site.name : '') || fallback.trim();
  };
  const isLcl = form.cargoMode === 'LCL';
  const exportLot = form.tradeDirection === 'EXPORT';
  // SIL-587: LCL's "Ngày giờ đóng trả" persists direction-correct — IMPORT →
  // plannedReturnAt, else closingAt — the same single-instant law the overview
  // quick-edit's schedule mode writes, so the two surfaces can never fork the
  // lot's schedule. The other direction's stored instant is left untouched
  // (edit round-trips keep whatever the lot already had).
  const lclClosingIso = localDateTimeToIso(form.lclClosingAt);
  // SIL-642 (id 746, owner 31/10): FCL has NO lot-level datetime input — the
  // top band's bulk datetime is retired and the container table's NGÀY GIỜ
  // ĐÓNG TRẢ column (customerAppointmentAt, required per FCL row) is the
  // schedule's source of truth. Of the ticket's two options we DERIVE the
  // lot-level closingAt from the EARLIEST container instant instead of
  // sending null: the column keeps feeding its readers (dispatch run-window
  // coalesce, driver app, CUS workspace) and an edit round-trip re-asserts
  // the derived value rather than wiping a legacy lot's stored instant.
  // Drafts compare as fixed-shape "YYYY-MM-DDTHH:mm" strings, so the
  // lexicographic min IS the chronological min; only the winner converts.
  const fclEarliestAppointmentDraft = containers
    .map((row) => row.customerAppointmentAt)
    .filter(Boolean)
    .sort()[0];
  const fclClosingIso = form.cargoMode === 'FCL'
    ? (fclEarliestAppointmentDraft ? localDateTimeToIso(fclEarliestAppointmentDraft) : null)
    : localDateTimeToIso(form.closingAt);
  const warehouseName = siteLabel(form.pickupWarehouseSiteId, form.pickupWarehouseName);
  const factoryName = siteLabel(form.operationalSiteId, form.factoryName);
  return {
    // Hybrid intake (Lệnh chạy ngoài): catalog id when selected, else null +
    // the raw free text. XOR is normalized again server-side.
    customerId: form.customerId ? Number(form.customerId) : null,
    isAdHoc: form.isAdHoc,
    rawCustomerName: !form.customerId && form.isAdHoc ? form.rawCustomerName.trim() || null : null,
    rawRouteName: !form.routeId && form.isAdHoc ? form.rawRouteName.trim() || null : null,
    // Route authority for FCL lives in shipment_containers. Keep the root
    // column empty so no later reader can mistake it for a lot-level route.
    routeId: form.cargoMode === 'LCL' && form.routeId ? Number(form.routeId) : null,
    cargoTypeId: form.cargoTypeId ? Number(form.cargoTypeId) : null,
    bookingRef: form.tradeDirection === 'EXPORT' ? form.bookingRef || null : null,
    blNumber: form.tradeDirection === 'IMPORT' ? form.blNumber || null : null,
    tradeDirection: form.tradeDirection || null,
    cargoMode: form.cargoMode,
    isCombined: form.isCombined,
    hasDeposit: form.hasDeposit,
    depositAmount: form.hasDeposit ? Number(form.depositAmount.replace(/\D/g, '')) || null : null,
    operationalSiteId: form.cargoMode === 'LCL' && form.operationalSiteId ? Number(form.operationalSiteId) : null,
    pickupWarehouseSiteId: form.cargoMode === 'LCL' && form.pickupWarehouseSiteId ? Number(form.pickupWarehouseSiteId) : null,
    // SIL-765 — additional pickup warehouses ride LCL only; FCL omits the key
    // entirely (JSON.stringify drops undefined) so an FCL save can never touch
    // the point rows. Site rows normalize to name null ("id set → raw null").
    additionalPickupWarehouses: form.cargoMode === 'LCL'
      ? form.extraPickupWarehouses
        .map((row) => ({ siteId: row.siteId ? Number(row.siteId) : null, name: row.siteId ? null : row.name.trim() || null }))
        .filter((row) => row.siteId != null || row.name != null)
      : undefined,
    factoryName: (() => {
      if (form.isAdHoc) return form.factoryName.trim() || null;
      if (!isLcl) return null;
      return factoryName || null;
    })(),
    // FB-105 §3 — the lot's two operating points, direction-correct: Nhập khẩu
    // lấy tại Kho (CFS) giao tại Nhà máy; Xuất khẩu lấy tại Nhà máy giao tại
    // Kho (CFS). FCL keeps these columns untouched (its points live on the
    // containers' ports — never overwrite them from the root payload).
    ...(isLcl ? {
      pickupLocation: (exportLot ? factoryName : warehouseName) || null,
      deliveryLocation: (exportLot ? warehouseName : factoryName) || null,
    } : {}),
    // SIL-681 r2 (QA fail comment 3885, 06/11) once made the carrier ride
    // BOTH modes (the old FCL gate silently dropped LCL carriers on save).
    // SIL-1373 (CUS-12, Folio ch.3/10) supersedes the VISIBILITY half: the
    // field is FCL-only again, and the DATA half is preserved by omission —
    // a LCL save sends NO shippingLineName key (undefined, JSON.stringify
    // drops it), so the stored LCL carrier can never be touched. Omit-key
    // idiom per SIL-765 below.
    shippingLineName: form.cargoMode === 'LCL' ? undefined : (form.shippingLineName || null),
    customsCutoffAt: localDateTimeToIso(form.customsCutoffAt),
    // SIL-642: FCL rides the derived earliest-container instant (see
    // fclClosingIso above); LCL keeps the SIL-587 direction-correct law.
    closingAt: isLcl && form.tradeDirection !== 'IMPORT' ? lclClosingIso : fclClosingIso,
    plannedReturnAt: isLcl && form.tradeDirection === 'IMPORT' ? lclClosingIso : localDateTimeToIso(form.plannedReturnAt),
    // FCL's lot date is derived by the container reconcile in the backend;
    // only LCL retains a shipment-level delivery date — SIL-587: the day is
    // the VN calendar date of "Ngày giờ đóng trả" (string surgery on the naive
    // VN wall-clock draft, never the host timezone), falling back to a stored
    // EDD when the datetime is empty (legacy lot edited without re-entry).
    expectedDeliveryDate: form.cargoMode === 'LCL'
      ? (form.lclClosingAt ? form.lclClosingAt.slice(0, 10) : form.expectedDeliveryDate || null)
      : undefined,
    // Spec 24/11 (item 03, wiki §9.2): the LCL input unit is TẤN — the draft
    // string carries tấn and the payload converts to the kg storage unit
    // (×1000, rounded at the milli-ton step = integer kg) before sending.
    // FCL keeps kg per-container on the rows; the lot-level field stays null.
    cargoWeightKg: form.cargoMode === 'LCL' && form.cargoWeightKg
      ? String(Math.round(Number(form.cargoWeightKg) * 1000))
      : null,
    cargoVolumeCbm: form.cargoMode === 'LCL' ? form.cargoVolumeCbm.trim() || null : null,
    packageCount: form.cargoMode === 'LCL' && form.packageCount ? Number(form.packageCount) : null,
    packageType: form.cargoMode === 'LCL' ? form.packageType || null : null,
    // SIL-846 — trọng tải tính cước rides LCL only (FCL classes come from the
    // container type at dispatch); null when left blank.
    revVehicleClassId: form.cargoMode === 'LCL' && form.revVehicleClassId ? Number(form.revVehicleClassId) : null,
    // SIL-1133 — "Mô tả hàng hóa" rides LCL only (KB §3.2.4 lists it under the
    // hàng-lẻ differences), optional; a blank value stays null.
    cargoDescription: form.cargoMode === 'LCL' ? form.cargoDescription.trim() || null : null,
    driverNotes: [
      form.cargoMode === 'LCL' && form.extraDeliveryDates.length > 0
        ? `Ngày giao bổ sung: ${form.extraDeliveryDates.filter(Boolean).join(', ')}`
        : '',
      form.operationalNotes,
    ].filter(Boolean).join('\n') || null,
  };
}

/**
 * SIL-660 (owner ruling 02/11): the LCL lot-level declaration entity payload.
 * Returns `null` when there is NOTHING for the workflow to write — always on
 * FCL (per-cont số tờ khai is the SIL-600/SIL-701 law; the root payload also
 * never carries a lot-level key per SIL-521), and on LCL the trimmed value or
 * `null` (an empty string reconciles to a deliberate CLEAR of a stored row).
 */
export interface ShipmentDeclarationReconcile {
  declarationNumber: string | null;
}

export function buildShipmentDeclarationPayload(
  form: ShipmentCreateFormState,
): ShipmentDeclarationReconcile | null {
  if (form.cargoMode !== 'LCL') return null;
  return { declarationNumber: form.declarationNumber.trim() || null };
}

export function buildShipmentContainerPayload(
  form: ShipmentCreateFormState,
  containers: ShipmentContainerDraft[],
) {
  const candidates = form.cargoMode === 'FCL' ? containers : [];
  // SIL-1080 (K2.13, KB §3.4.1 "số tờ khai đầu tiên của lô tự điền vào các
  // container còn trống" + §5.5.2 "lô chỉ gán 1 số thì mặc định copy cho toàn
  // bộ cont"): the SAVE is the auto-copy — the same FB-109 behavior the
  // drawer's inline declaration save runs. A container still blank at save
  // receives the lot's first non-empty số tờ khai; a row already holding its
  // own number is never overwritten. The copy runs BEFORE the survival
  // filter: a deliberately added row that is blank apart from the shared
  // number still rides the payload (K2.13 khi lưu), while an all-blank lot
  // keeps dropping its untouched stray rows (nothing to copy).
  const firstDeclaration = candidates.find((row) => row.declarationNumber.trim())?.declarationNumber.trim() ?? null;
  const rows = candidates
    .map((row) => ({ ...row, declarationNumber: row.declarationNumber.trim() || firstDeclaration }))
    .filter((row) => Object.entries(row).some(([key, value]) => key !== 'key' && value));
  return rows.map((row) => ({
    // SIL-171 edit mode: existing rows ride their persisted id so the
    // reconcile updates in place instead of delete + reinsert.
    ...(row.id != null ? { id: row.id } : {}),
    containerNumber: row.containerNumber || null,
    containerTypeId: row.containerTypeId ? Number(row.containerTypeId) : null,
    // SIL-1373 (CUS-12) — FCL-only carrier; an LCL save omits the key so the
    // stored container carriers are never touched (see the lot-level note).
    shippingLineName: form.cargoMode === 'LCL' ? undefined : (form.shippingLineName || null),
    routeId: row.routeId ? Number(row.routeId) : null,
    rawRouteName: !row.routeId && form.isAdHoc ? row.rawRouteName.trim() || null : null,
    pickupPortId: row.pickupPortId ? Number(row.pickupPortId) : null,
    dropoffPortId: row.dropoffPortId ? Number(row.dropoffPortId) : null,
    rawPickupPortName: !row.pickupPortId && form.isAdHoc ? row.rawPickupPortName.trim() || null : null,
    rawDropoffPortName: !row.dropoffPortId && form.isAdHoc ? row.rawDropoffPortName.trim() || null : null,
    operationalSiteId: row.operationalSiteId ? Number(row.operationalSiteId) : null,
    rawFactoryName: !row.operationalSiteId && form.isAdHoc ? row.rawFactoryName.trim() || null : null,
    // SIL-600: per-cont số tờ khai rides the create payload (null when the
    // operator left it empty AND the lot has no number to copy) — the
    // reconcile stores it on the container row. SIL-1080's save-time
    // auto-copy already filled the blanks above.
    declarationNumber: row.declarationNumber || null,
    // SIL-643 (id 748, owner 01/11 — reverses SIL-638 TC5): the create form
    // has NO Phân loại picker; every row the CUS intake sends is ĐƠN, so the
    // payload always carries 'SINGLE' explicitly. The BE reconcile stamps it
    // on the container column while fulfillment classification stays the
    // dispatch flow's own (its reclassify sync only fires on DOUBLE/COMBINED).
    classification: 'SINGLE' as const,
    cargoWeightKg: row.cargoWeightKg || null,
    cargoVolumeCbm: row.cargoVolumeCbm || null,
    customerAppointmentAt: localDateTimeToIso(row.customerAppointmentAt),
  }));
}
