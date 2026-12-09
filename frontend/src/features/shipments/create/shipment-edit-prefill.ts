// SIL-171 (FB-147): "Sửa lô" reuses the Tạo lô hàng form in edit mode.
// This module owns the single mapping GET /shipments/:id → the create form's
// state (form + container drafts + customer note) plus the workflow's edit
// seed (id/version). It lives outside ShipmentCreateWorkspace
// so the workspace keeps its structure-guard shape and the mapping is
// unit-testable without React.
import { formatVietnamDateTimeInput } from '../../../lib/shipment-operations';
import { randomId } from "../../../lib/random-id";
import { stripDecimalTrailingZeros } from '../../../lib/format';
import type { ShipmentDetail, ShipmentPricingProjection } from '../../../api/shipmentClient';
import {
  createEmptyContainer,
  formatVnMoney,
  type ShipmentContainerDraft,
  type ShipmentCreateFormState,
} from './shipment-create-model';

/**
 * GET /shipments/:id selects the FULL shipments + shipment_containers rows,
 * but the client's `Shipment`/`ShipmentContainer` interfaces only declare the
 * fields earlier surfaces read. The edit form needs the rest (catalog ids,
 * ad-hoc raw names, the customer note) — declared here instead of growing
 * shipmentClient.ts past its frozen structure ceiling.
 */
export type ShipmentEditDetail = ShipmentDetail & {
  shipment: ShipmentDetail['shipment'] & {
    cargoTypeId?: number | null;
    isCombined?: boolean | null;
    customerNotes?: string | null;
    rawCustomerName?: string | null;
    rawRouteName?: string | null;
    /** SIL-846 — LCL trọng tải tính cước (Bảng giá basis); the full row
     *  select already carries it, the client type just never named it. */
    revVehicleClassId?: number | null;
    /** SIL-878 — the cược tick's persisted state, derived BE-side from the
     *  linked hoàn-cược tracker row. */
    hasDeposit?: boolean;
    depositAmount?: number | null;
  };
  containers: Array<ShipmentDetail['containers'][number] & {
    routeId?: number | null;
    operationalSiteId?: number | null;
    rawRouteName?: string | null;
    rawFactoryName?: string | null;
    rawPickupPortName?: string | null;
    rawDropoffPortName?: string | null;
    declarationNumber?: string | null;
  }>;
};

/** Optimistic-lock identity the create workflow's reconcile
 *  steps need to UPDATE the existing lot instead of creating a new one. */
export interface ShipmentEditSeed {
  shipmentId: number;
  version: number;
  /**
   * SIL-688 (id 800 — QA 06/11): the lot carries at least one fulfillment
   * (carrier leg) — delete UI disables with the lifecycle reason, mirroring
   * the list workspace's `operational.deletable` gate. The BE DELETE stays
   * the authority (a direct lot trip still 409s with its own message).
   */
  hasDispatchedLegs: boolean;
  /**
   * SIL-1160 (K10.16) — the persisted container ids whose carrier assignment
   * rides a LIVE trip (not soft-deleted, not CANCELED): the edit form's
   * per-row Xóa container guard blocks these with the drawer's own reason
   * instead of letting the save's reconcile 409 silently. Optional like the
   * wire field: absent (stale fixture/deployment) → the gate falls back to
   * the tờ khai reason only.
   */
  liveTripContainerIds?: number[];
  /** FCL lots seed the container reconcile so the first save re-asserts the
   *  row set (and a delete-all edit still reaches the server). LCL is
   *  containerless by design and never reconciles. */
  fclContainers: boolean;
  /**
   * SIL-660 (owner ruling 02/11): the LCL lot-level declaration state the
   * workflow reconciles through POST/PUT /shipments/:id/declarations.
   * `rowId` null = the lot carries no declaration row yet (the first save
   * with a number POSTs one; a rowid-bearing save PUTs — the entity POST is
   * an insert, so the FE must track the id). Absent on FCL lots: per-cont
   * số tờ khai is the law there (SIL-600) and the workflow never touches
   * the entity.
   */
  declaration?: { rowId: number | null; declarationNumber: string | null };
  /**
   * SIL-1089 (K2.24) — the detail payload's pricing readiness, carried so the
   * review/edit cước block can show "Chưa xác định" + the missing part while
   * the pricing terms are incomplete (the quote numbers must not read as
   * issuable). null = the payload carried none (stale fixture) — the block
   * falls back to the live quote display.
   */
  pricingProjection?: ShipmentPricingProjection | null;
}

export interface ShipmentEditPrefill {
  form: ShipmentCreateFormState;
  containers: ShipmentContainerDraft[];
  customerNotes: string;
  seed: ShipmentEditSeed;
}

const idString = (value: number | null | undefined) =>
  value != null ? String(value) : '';

const isoDate = (value: string | null | undefined) =>
  value ? value.slice(0, 10) : '';

function containerDraftFromRow(row: ShipmentEditDetail['containers'][number]): ShipmentContainerDraft {
  return {
    // SIL-720 (id 840): a PERSISTED container keeps a STABLE draft key, so a
    // re-read of the lot RECONCILES the rows instead of remounting them — the
    // inline editor (and its draft) of another container survives the refresh
    // that follows a save. A row with no id is a new draft: a random key.
    key: row.id != null ? `c-${row.id}` : randomId(),
    id: row.id,
    containerNumber: row.containerNumber ?? '',
    containerTypeId: idString(row.containerTypeId),
    // SIL-600: the edit form round-trips the per-cont số tờ khai — an edit
    // save re-sends what the cell shows, never silently clears it.
    declarationNumber: row.declarationNumber ?? '',
    routeId: idString(row.routeId),
    rawRouteName: row.rawRouteName ?? '',
    pickupPortId: idString(row.pickupPortId),
    dropoffPortId: idString(row.dropoffPortId),
    rawPickupPortName: row.rawPickupPortName ?? '',
    rawDropoffPortName: row.rawDropoffPortName ?? '',
    cargoWeightKg: row.cargoWeightKg ?? '',
    cargoVolumeCbm: row.cargoVolumeCbm ?? '',
    customerAppointmentAt: formatVietnamDateTimeInput(row.customerAppointmentAt),
    operationalSiteId: idString(row.operationalSiteId),
    rawFactoryName: row.rawFactoryName ?? '',
  };
}

/** Map the lot detail onto the create form's state. Hình thức XNK
 *  (tradeDirection) is the field the QA report called out — it rides the
 *  same radio the create form validates, so an edit cannot lose it. */
export function buildShipmentEditPrefill(detail: ShipmentEditDetail): ShipmentEditPrefill {
  const { shipment } = detail;
  const isLcl = shipment.cargoMode === 'LCL';
  // The create payload stores the kho free text on the direction-correct
  // lift/drop column (FB-105 §3); read it back the same way when no catalog
  // site was picked.
  const warehouseFreeText = shipment.tradeDirection === 'EXPORT'
    ? shipment.deliveryLocation ?? ''
    : shipment.pickupLocation ?? '';
  // SIL-660 (owner ruling 02/11): tờ khai cấp lô sống lại CHO RIÊNG LCL —
  // prefill từ entity row đầu (id nhỏ nhất) khi lô đã có; rowId đi theo seed
  // để save đi PUT thay vì POST thêm row trùng. FCL bỏ qua hoàn toàn
  // (per-cont là luật SIL-600).
  const lclDeclarationRow = isLcl
    ? (detail.declarations ?? []).slice().sort((a, b) => a.id - b.id)[0] ?? null
    : null;

  const form: ShipmentCreateFormState = {
    customerId: shipment.customerId != null ? String(shipment.customerId) : '',
    isAdHoc: shipment.isAdHoc ?? false,
    rawCustomerName: shipment.rawCustomerName ?? '',
    rawRouteName: shipment.rawRouteName ?? '',
    // Root factory/kho text only stands in when no catalog site is linked —
    // otherwise the pickers show the catalog selection.
    factoryName: isLcl && shipment.operationalSiteId == null ? shipment.factoryName ?? '' : '',
    routeId: isLcl ? idString(shipment.routeId) : '',
    cargoTypeId: idString(shipment.cargoTypeId),
    bookingRef: shipment.bookingRef ?? '',
    blNumber: shipment.blNumber ?? '',
    shippingLineName: shipment.shippingLineName ?? '',
    tradeDirection: shipment.tradeDirection ?? '',
    cargoMode: shipment.cargoMode ?? 'FCL',
    isCombined: shipment.isCombined ?? false,
    // SIL-878 — the cược tick reflects its persisted state: the hoàn-cược
    // tracker row the intake synced (hasDeposit + its amount ride the detail
    // wire). The old hardcoded false rendered a stale unchecked box on the
    // lot's own page after the tick saved. Edit mode still never RE-collects
    // the tick (SIL-171 stands — the update contract ignores these fields);
    // the amount prefills the KT display so view mode reads the same number
    // the tracker dialog shows.
    hasDeposit: shipment.hasDeposit ?? false,
    depositAmount: shipment.depositAmount != null ? formatVnMoney(String(shipment.depositAmount)) : '',
    operationalSiteId: isLcl ? idString(shipment.operationalSiteId) : '',
    pickupWarehouseSiteId: isLcl ? idString(shipment.pickupWarehouseSiteId) : '',
    pickupWarehouseName: isLcl && shipment.pickupWarehouseSiteId == null ? warehouseFreeText : '',
    // SIL-765 — the additional "Kho lấy hàng" points round-trip through the
    // edit form: a site row prefills its catalog id (the picker resolves the
    // label), a typed row keeps its text. FCL lots carry none.
    extraPickupWarehouses: isLcl
      ? (shipment.additionalPickupWarehouses ?? []).map((row) => ({
        siteId: row.siteId != null ? String(row.siteId) : '',
        name: row.siteId != null ? '' : row.name ?? '',
      }))
      : [],
    customsCutoffAt: formatVietnamDateTimeInput(shipment.customsCutoffAt),
    closingAt: formatVietnamDateTimeInput(shipment.closingAt),
    plannedReturnAt: formatVietnamDateTimeInput(shipment.plannedReturnAt),
    expectedDeliveryDate: isLcl ? isoDate(shipment.expectedDeliveryDate) : '',
    // SIL-587: prefill the LCL "Ngày giờ đóng trả" from the lot's
    // direction-correct instant (IMPORT → plannedReturnAt, else closingAt —
    // the same law the payload and the overview quick-edit apply). A legacy
    // lot with only an EDD prefills EMPTY here; its stored day still
    // satisfies the schedule requirement and survives the save untouched.
    lclClosingAt: isLcl
      ? formatVietnamDateTimeInput(shipment.tradeDirection === 'IMPORT' ? shipment.plannedReturnAt : shipment.closingAt)
      : '',
    // Extra delivery days persist inside the driver note (create model §);
    // they are not parsed back out — the note itself round-trips below.
    extraDeliveryDates: [],
    // SIL-660: the LCL lot-level declaration round-trips through the edit
    // form (empty on FCL — the field is LCL-only).
    declarationNumber: lclDeclarationRow?.declarationNumber ?? '',
    // CTO 02/12 (SIL-1523): the LCL input enters KG uniformly (the 24/11 tấn
    // ÷1000 hydration is superseded) — the field seeds the STORED kg with the
    // dead decimals stripped ("15000.00" → "15000"), the FB-069 edit-input
    // contract. The value only renders/sends on LCL (the FCL path reads the
    // per-container rows), so the seeding is safe for both prefills.
    cargoWeightKg: stripDecimalTrailingZeros(shipment.cargoWeightKg),
    cargoVolumeCbm: shipment.cargoVolumeCbm ?? '',
    packageCount: shipment.packageCount != null ? String(shipment.packageCount) : '',
    packageType: shipment.packageType ?? '',
    // SIL-846 — the trọng tải pick round-trips on LCL (FCL has no lot class).
    revVehicleClassId: isLcl ? idString(shipment.revVehicleClassId) : '',
    // SIL-1133 — "Mô tả hàng hóa" (hàng lẻ, optional) round-trips from its
    // cargo_description column.
    cargoDescription: shipment.cargoDescription ?? '',
    operationalNotes: shipment.operationalNotes ?? '',
  };

  const containers = isLcl
    ? []
    : detail.containers.map(containerDraftFromRow);

  return {
    form,
    // An FCL lot with zero persisted container rows still opens the editor
    // with one empty row — the create form's own starting shape.
    containers: containers.length > 0 ? containers : (isLcl ? [] : [createEmptyContainer()]),
    customerNotes: shipment.customerNotes ?? '',
    seed: {
      shipmentId: shipment.id,
      version: shipment.version,
      // SIL-688 r2: the delete UI's lifecycle guard reads the BE's live-trip
      // law straight off the detail wire (hasLiveTrips). Counting
      // carrierAssignments counted fulfillment PLANS — every LCL lot always
      // carries ≥1 plan fulfillment, so its delete button was permanently
      // disabled. A payload missing the field (stale fixture) fails OPEN:
      // the BE delete re-checks the law server-side and answers 409.
      // SIL-688 r4 (QA fail build 8f29bea4 + re-open 07/11): owner law —
      // deletion blocks on whether the CHUYẾN XE has issued orders, NEVER on
      // the lot's own status. The status ORs (DISPATCHED/COMPLETED, added by
      // SIL-653's 04627a9a on this shared seed) re-created the QA-fail class:
      // a lot whose status moved but whose containers carry no issued order
      // (stale status, canceled legs) had its Xóa lô button dead while the BE
      // admits DELETE 200. Live trip = order issued (phát lệnh creates the
      // trip row); no live trip ⇒ armed, whatever the status reads. The
      // container-row edit lock shares this signal and stays correct: the BE
      // container write law 409s on issued orders, which is exactly what a
      // live trip proves.
      hasDispatchedLegs: detail.hasLiveTrips === true,
      // SIL-1160 (K10.16): the container ids whose fulfillment rides a LIVE
      // trip — the Sửa lô form's per-row Xóa guard names 'Container đã gắn
      // chuyến xe …' for exactly these rows. Optional wire field: an absent
      // hasLiveTrip (stale deployment) contributes no id, so the gate falls
      // back to the tờ khai reason only; the save's reconcile stays the
      // server-side authority either way.
      liveTripContainerIds: Array.from(new Set((detail.carrierAssignments ?? [])
        .filter((assignment) => assignment.shipmentContainerId != null && assignment.hasLiveTrip === true)
        .map((assignment) => assignment.shipmentContainerId as number))),
      fclContainers: !isLcl,
      // SIL-1089 (K2.24): the cước block's readiness gate reads the SAME
      // projection the detail API computed — never a client-side re-derivation.
      pricingProjection: shipment.pricingProjection ?? null,
      // SIL-660: LCL carries its declaration entity state (rowId null = no
      // row yet); FCL omits the key entirely.
      ...(isLcl ? {
        declaration: {
          rowId: lclDeclarationRow?.id ?? null,
          declarationNumber: lclDeclarationRow?.declarationNumber ?? null,
        },
      } : {}),
    },
  };
}

/**
 * SIL-1508 (DIS-09) — the lot's distinct recorded external driver contacts
 * ('tên · sđt' strings) off the detail wire's carrier assignments (the plate's
 * read-through law: live trip contact else planned). This is the chi tiết lô
 * page's ONLY source for the pair — the intake-shaped workspace owns no
 * PHÂN XE section, so without this rollup a containerless LCL lot (no
 * container line anywhere on the page) could never show the recorded contact.
 * Optional wire fields: a rolling deployment may omit them; those
 * assignments contribute nothing. Pure so the view block and its unit test
 * share ONE rule.
 */
export function shipmentDriverContacts(
  assignments: ShipmentEditDetail['carrierAssignments'] | undefined,
): string[] {
  return Array.from(new Set((assignments ?? [])
    .map((assignment) => [assignment.externalDriverName, assignment.externalDriverPhone]
      .map((value) => (value ?? '').trim())
      .filter((value) => value !== '')
      .join(' · '))
    .filter((contact) => contact !== '')));
}
