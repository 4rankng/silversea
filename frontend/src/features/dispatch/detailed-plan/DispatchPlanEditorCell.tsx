import { DispatchIssueStatusChip, deriveDispatchIssueStatus } from '../components/DispatchIssueStatus';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Save } from 'lucide-react';
import type { DispatchClassification } from '@tingting/shared';
import {
  listDispatchFleetResources,
  updateLclTruck,
  type DispatchCarrierVehicle,
  type DispatchDetailPlanRow,
  type DispatchExternalCarrier,
  costGroupOf,
  type DispatchTruck,
} from '../../../api/dispatchPlanningClient';
import { api } from '../../../lib/api';
import { useCarrierPricePreview, useFreightPreview } from '../../../hooks/usePricingQueries';
import type { DispatchShipmentRequest, DispatchShipmentResponse } from '../../../api/shipmentClient';
import { Modal, useConfirm } from '../../../components/UI';
import { detectSaveSoftConfirm, type SoftSaveConfirmFlag } from './dispatchSoftConfirm';
import { DisabledActionTip } from '../../../components/shared/DisabledActionTip';
import { WaitingPlateChip } from '../../../components/shared/WaitingPlateChip';
import { billBookingReference } from '../../../lib/business-reference';
import { DateTimeField, NumberField, SearchableSelect, TextField, type SearchableSelectOption } from '../../../design-system';
import {
  CURRENT_PLATE_PREFIX,
  DEFERRED_PLATE_PREFIX,
  EXTERNAL_VEHICLE_PREFIX,
  EXTERNAL_CARRIER_PREFIX,
  FREE_TEXT_PREFIX,
  OWN_CARRIER_VALUE,
  SUGGESTION_LABELS,
  canReassignIssuedTrip,
  carrierValueForRow,
  detailRowKey,
  normalizePlate,
  parseCarrier,
  plateCompareKey,
  seededFees,
  vehiclePlateKey,
  vehicleValueForRow,
} from './DispatchPlanCellValues';
import { DispatchTaskTagEditor } from './DispatchTaskTagEditor';
import { draftGroupPlate, LclGroupTruckLine } from './LclGroupTruckEditDialog';
import { DispatchClassificationField } from './DispatchClassificationField';
import { IssueOrderFields } from './IssueOrderFields';
import { useIssueOrder } from './useIssueOrder';
import { QuickAddVehicleDialog } from './QuickAddVehicleDialog';
import { resolveContainerPriceClass, lclVehicleSourcingRule, LclVehicleSourcing } from '@tingting/shared';
import { useVehicleSizeClasses } from '../../../hooks/useCatalogQueries';
import { ownTruckLabel, requiredTrailerTypeForContainer, trailerFitRank, vehicleWarningSuffix, type VehicleFit } from './trailerFit';
import './DispatchPlanEditorCell.css';

export type IssueOrderResult = DispatchShipmentResponse;

const PAGE_LOAD_SIZE = 50;
const OWN_TRUCK_PREFIX = 'truck:';
const OWN_CARRIER_LABEL = 'SilverSea — xe nội bộ';

export interface AtomicPlanSaveResult {
  fulfillmentVersion: number;
  shipmentVersion: number;
  classification: DispatchClassification;
  isCombined: boolean;
  /** Stored driver-facing note after the save. */
  operationalNotes: string | null;
  plannedEndAt: string | null;
  dispatch: {
    carrierType: 'OWN' | 'EXTERNAL' | null;
    carrierName: string | null;
    externalCarrierId: number | null;
    externalCarrierVehicleId: number | null;
    assignedPlate: string | null;
    assignedDriverName?: string | null;
    /** FB-036 (card 201026135900): SĐT lái xe, hiện kèm tên/biển số. */
    assignedDriverPhone?: string | null;
  };
  estimates: { plannedRevenue: string | null; plannedCarrierCost: string | null };
  lotFullyPlated: boolean;
}

interface DispatchPlanEditorCellProps {
  row: DispatchDetailPlanRow;
  onAtomicSave: (
    row: DispatchDetailPlanRow,
    body: {
      carrierType: 'OWN' | 'EXTERNAL' | null;
      externalCarrierId?: number | null;
      truckId?: number | null;
      externalCarrierVehicleId?: number | null;
      plateNumber?: string | null;
      clearVehicle?: boolean;
      plannedRevenue: number | null;
      plannedCarrierCost: number | null;
      /** SIL-1138 — 'Tên/SĐT tài xế (nhà xe ngoài)': omit = unchanged, null = clear. */
      externalDriverName?: string | null;
      externalDriverPhone?: string | null;
      plannedEndAt?: string | null;
      /** SIL-473 (DIS-05 theo SIL-80) — Giờ điều vận. The hook sequences the
       *  persistence as the separate cus-workspace appointment write;
       *  SIL-1539: the value also rides the plan PATCH so the save's
       *  rig-overlap gates judge the declared hour. Omit = untouched, null =
       *  clear, zone-aware ISO = set. */
      customerAppointmentAt?: string | null;
      /** SIL-644 (id 749) — Trọng lượng (kg) of the row's container. The hook
       *  sequences it through the same cus-workspace container-line write
       *  (never the strict plan schema). Omit = untouched, null = clear. */
      containerCargoWeightKg?: number | null;
      classification: DispatchClassification;
      operationalNotes?: string | null;
      /** dis-03 (card 211026131857) — confirmed kẹp-candidate overlap retry. */
      rigOverlapCompletedConfirmed?: boolean;
      /** SIL-638 TC6.2 (id 742) — soft weight warning confirmation retry. */
      kepWeightWarningConfirmed?: boolean;
      /** SIL-718 — confirm saving a Kẹp pair leg on a plate different from partner leg. */
      kepPairSplitConfirmed?: boolean;
    },
  ) => Promise<AtomicPlanSaveResult>;
  /** Staff close for external-carrier trips: opens the confirm dialog so
   *  dispatch/CUS can complete the trip the external driver can't (no app). */
  onCompleteExternalTrip?: (row: DispatchDetailPlanRow) => void;
  /** Fulfillment-less branch rows must decompose before the editor can open;
   *  resolves to the fresh (fulfilled) row, or null when the write fails.
   *  Omitting `options` keeps the surviving-cell auto-open (20260916_9). */
  onEnsureFulfillment?: (row: DispatchDetailPlanRow, options?: { autoOpen?: boolean }) => Promise<DispatchDetailPlanRow | null>;
  /** Surviving-cell auto-open after a decompose re-key (20260916_9). */
  autoOpenFulfillmentId?: number | null;
  /** Clears the parent's pending auto-open once consumed. */
  onAutoOpenConsumed?: (id: number) => void;
  /** "Phát lệnh" — issues the order for the already-saved plan (carrier +
   *  vehicle), creating the live trip and notifying the driver. */
  onIssueOrder: (
    row: DispatchDetailPlanRow,
    body: Omit<DispatchShipmentRequest, 'fulfillmentId' | 'expectedVersion'>,
  ) => Promise<IssueOrderResult>;
  /** Card 191026100010 (DV-B1-04) — "Đổi BKS nhóm" từ popup điều phối: dòng
   *  LCL đã ghép nhóm render một dòng nhóm + nút raise page (page owns
   *  dialog + refetch). Unwired = không dòng, không nút chết. */
  onChangeGroupTruck?: (row: DispatchDetailPlanRow) => void;
  /** Owner redesign 23/10 — the inline "Sửa" trigger is gone from the cell
   *  (it lives in the row ⋯ menu now). The menu opens the editor through
   *  this signal: the grid bumps `nonce` with the row's `detailRowKey`, the
   *  matching cell calls its own openEditor (decompose + live-trip reroute
   *  included), then consumes the request.
   *
   *  DIS-10 / K4.19 (SIL-955): the ⋯ menu's 'Đổi nhà xe/BKS' asks for the
   *  SAME governed editor but names the vehicle intent — `focusVehicle`
   *  moves the caret to the Xe / biển số picker so the verb and the field
   *  agree. */
  openRequest?: { key: string; nonce: number; focusVehicle?: boolean } | null;
  /** Clears the grid's pending open-request once consumed. */
  onOpenRequestConsumed?: () => void;
  /** SIL-1529 (QA 09/12) — the unassigned carrier placeholder is click-to-assign
   *  through the SAME full 'Chỉnh sửa điều phối' editor assigned rows use: the
   *  click runs the cell's own openEditor (decompose included), so one dialog
   *  carries nhà xe → xe/biển số → tài xế → phân loại → cước/phí for both
   *  shapes. The quick-assign modal stays the BATCH [Gán xe] flow only. */
  disabled?: boolean;
}

interface PlanEditorDraft {
  carrierValue: string;
  vehicleValue: string;
  /** Money via NumberField — number | '' (the field's contract; '' = unset). */
  plannedRevenue: number | '';
  plannedCarrierCost: number | '';
  /** SIL-644 (id 749) — Trọng lượng (kg) of the row's container, the exact
   *  price input the Phát lệnh backstop demands. NumberField contract:
   *  number | '' ('' = clear → null on the wire). */
  cargoWeight: number | '';
  /** SIL-473 (DIS-05 theo SIL-80) — Giờ điều vận: the row's run timestamp
   *  (container appointment → closing → planned return). Local
   *  'YYYY-MM-DDTHH:mm' in Vietnam wall-clock; '' = unset. Persists to the
   *  container's customer appointment through the cus-workspace line write. */
  runAt: string;
  classification: DispatchClassification;
  /** Composed driver note (tags + manual text) — see DispatchTaskTagEditor. */
  operationalNotes: string | null;
}

/** ISO instant → Vietnam wall-clock 'YYYY-MM-DDTHH:mm' for datetime-local inputs. */
function isoToVietnamLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}`;
}

/** Local 'YYYY-MM-DDTHH:mm' → zone-aware ISO (+07:00). Null when incomplete. */
function vietnamLocalInputToIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  return new Date(`${local}:00+07:00`).toISOString();
}

/**
 * SIL-473 (DIS-05 theo SIL-80) — the row's Giờ điều vận: the run timestamp the
 * grid's "Thời gian & lịch trình" column displays (container appointment →
 * closing → planned return, the read model's own precedence). Since id 712
 * (owner 30/10) removed the Giờ trả hàng field this is the dialog's ONLY
 * datetime field — it shows the schedule itself, and saving writes the
 * container appointment that feeds it.
 */
function effectiveRunLocal(row: DispatchDetailPlanRow): string {
  return isoToVietnamLocalInput(row.time.runAt ?? null);
}

/** Stored estimates are digit strings; NumberField drafts hold number | ''. */
const estimateToDraft = (value: string | null): number | '' => (value && value.trim() ? Number(value) : '');

function draftForRow(row: DispatchDetailPlanRow): PlanEditorDraft {
  return {
    carrierValue: carrierValueForRow(row),
    vehicleValue: vehicleValueForRow(row),
    plannedRevenue: estimateToDraft(row.estimates.plannedRevenue),
    plannedCarrierCost: estimateToDraft(row.estimates.plannedCarrierCost),
    // Stored weights are decimal strings ('21500.00'); the field wants the
    // plain number, '' when the container is still weightless. Seeds from the
    // CONTAINER's own column (SIL-644): the grid cell may still show the
    // legacy lot-level fallback, but the editor must edit what a save writes.
    cargoWeight: estimateToDraft(row.container.cargoWeightKgRaw !== undefined
      ? row.container.cargoWeightKgRaw
      : row.container.cargoWeightKg),
    runAt: effectiveRunLocal(row),
    classification: row.classification,
    operationalNotes: row.notes.vehicleNote,
  };
}

function parseVnd(value: string): { valid: true; value: number | null } | { valid: false; value: null } {
  const normalized = value.trim();
  if (!normalized) return { valid: true, value: null };
  const amount = Number(normalized);
  return Number.isInteger(amount) && amount >= 0
    ? { valid: true, value: amount }
    : { valid: false, value: null };
}

interface VehicleBody {
  truckId?: number | null;
  externalCarrierVehicleId?: number | null;
  plateNumber?: string | null;
  clearVehicle?: boolean;
}

/** Vehicle body for the atomic save. '' → explicit clear (Bỏ gán biển số);
 *  CURRENT_PLATE → keep stored columns (the snapshot is the stored value);
 *  DEFERRED → carrier stays, plate ships empty (Bổ sung sau — card
 *  20261004_359): SIL-494 — the pick MUST wire `clearVehicle` or the backend
 *  reads the absent vehicle block as "keep stored columns" and the row's old
 *  plate survives the save (the QA revert: plate changed to "Bổ sung sau",
 *  saved, reloaded — 15C-99999 still there). */
function vehicleBody(value: string): VehicleBody | null {
  if (!value) return { clearVehicle: true };
  if (value.startsWith(OWN_TRUCK_PREFIX)) return { truckId: Number(value.slice(OWN_TRUCK_PREFIX.length)) };
  if (value.startsWith(EXTERNAL_VEHICLE_PREFIX)) return { externalCarrierVehicleId: Number(value.slice(EXTERNAL_VEHICLE_PREFIX.length)) };
  if (value.startsWith(FREE_TEXT_PREFIX)) return { plateNumber: value.slice(FREE_TEXT_PREFIX.length) };
  if (value.startsWith(CURRENT_PLATE_PREFIX)) return {};
  if (value === DEFERRED_PLATE_PREFIX) return { clearVehicle: true };
  return null;
}

/**
 * One compact assignment action and one atomic editor for the whole detailed-plan row:
 * carrier, vehicle, estimates and Phân loại (Đơn/Kẹp/Kết hợp — the dispatcher's
 * call since 2026-09-08) save together through PATCH
 * /dispatch-detail-plan-rows/:id/plan or not at all. The lot-level Đóng kết
 * hợp flag is CUS-owned and has no control here — the checkbox was removed as
 * redundant with the Kết hợp classification.
 */
export function DispatchPlanEditorCell({ row, onAtomicSave, onCompleteExternalTrip, onIssueOrder, onEnsureFulfillment, autoOpenFulfillmentId, onAutoOpenConsumed, onChangeGroupTruck, openRequest, onOpenRequestConsumed, disabled = false }: DispatchPlanEditorCellProps) {
  const [open, setOpen] = useState(false);
  // SIL-1244 round 2 — the race arm is the dialog-OPEN snapshot of
  // driverAccepted: a grid refetch mid-edit (the driver's acceptance lands
  // on the wire and flips the row) must not re-read the row at save time and
  // silently disarm the backend's 'lái xe vừa nhận lệnh' probe. Three-state
  // (SIL-2142): true = accepted at open (the save declares the snapshot so a
  // COMPLETED row's acceptance is history, not a race), false = unaccepted
  // at open (arms the probe), null = no live trip to snapshot.
  const [openDriverAccepted, setOpenDriverAccepted] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<PlanEditorDraft>(() => draftForRow(row));
  // DIS-10 / K4.19 (SIL-955) — the row ⋯ menu's 'Đổi nhà xe/BKS' opens the
  // same governed editor but names the vehicle intent: the caret lands on the
  // Xe / biển số picker instead of the dialog's first control. The flag
  // clears only once the picker was actually found and focused, so a
  // fulfillment-less row (decomposed first) still focuses after the rewrite.
  const focusVehicleRef = useRef(false);
  // SIL-796 — the dialog consults the SIGNED price tables BEFORE showing a
  // fee. A stored estimate of ''/0 is "chưa định giá", not a price, and the
  // two sides read DIFFERENT tables (owner law 04/11: "giá đã ký phải dùng
  // đúng theo loại xe/cont, không trả 0"):
  //   - Cước thu ← the pricing engine (customer × effective route × container
  //     class × transport date — the same key the Phát lệnh freeze uses). An
  //     engine MANUAL answer surfaces its reason under the field.
  //   - Cước trả ← the nhà-xe board cascade (route × loại xe LIGHT/HEAVY by
  //     the container's own cargo weight × [supplier]) — QA r2 proved the
  //     board price is NOT the customer total. The lookup re-runs on the
  //     carrier pick (OWN reads giá chung; an external carrier rides its id),
  //     so a carrier chosen after the preview lands still seeds — the r1
  //     shape left exactly that case staring at a 0.
  const previewSizeClass = useMemo(() => {
    const code = row.pricing?.containerTypeCode?.trim();
    if (!code) return null;
    // The CUS intake mapping (ShipmentCreateWorkspace): the container-type
    // code folds onto the price class the sheet keys (20*→CONT20, 40/45*→CONT40).
    return code.startsWith('20') ? 'CONT20'
      : (code.startsWith('40') || code.startsWith('45')) ? 'CONT40'
      : null;
  }, [row.pricing?.containerTypeCode]);
  // SIL-1356 (K9.11, KB Ch.9 §9.6) — the revenue preview's class key: FCL
  // folds the container type (above); an LCL lot owns no container line, so
  // its lane keys the lot's own sourcing class — the SAME key the merge
  // popup and setLclLotRevClass resolve with (KB Ch.6 §6.3). Without it the
  // ask never fired and the dialog printed the stored 0 even on signed
  // lanes. A REV-merge MEMBER (order > 1) never asks: Lô 1 carries 100% of
  // the group's cước thu, members read the law's 0₫ — seeding the lane
  // price here would fake group money onto the member row.
  const revenuePreviewClass = useMemo(() => {
    if (row.cargoMode === 'LCL') {
      const group = row.lcl?.group;
      if (group != null && group.dimension === 'REV' && (group.order ?? 1) > 1) return null;
      return row.lcl?.sourcingVehicleClassCode?.trim() || null;
    }
    return previewSizeClass;
  }, [row.cargoMode, row.lcl?.group, row.lcl?.sourcingVehicleClassCode, previewSizeClass]);
  const { data: vehicleClasses } = useVehicleSizeClasses();
  // The board keys container lanes by the LIGHT/HEAVY split (card _58: < 20t
  // light, ≥ 20t heavy, missing weight blocks) — the SAME law resolveContainerPriceClass
  // applies at Phát lệnh, so the dialog asks the row the save will freeze.
  const carrierClassId = useMemo(() => {
    if (!previewSizeClass || !vehicleClasses) return null;
    const weight = typeof draft.cargoWeight === 'number' && Number.isFinite(draft.cargoWeight) && draft.cargoWeight > 0
      ? draft.cargoWeight / 1000
      : null;
    const resolution = resolveContainerPriceClass(previewSizeClass, weight);
    if (!resolution.ok) return null;
    return vehicleClasses.find((entry) => entry.code === resolution.code)?.id ?? null;
  }, [previewSizeClass, draft.cargoWeight, vehicleClasses]);
  const freightPreviewInput = useMemo(() => {
    const pricing = row.pricing;
    if (!open || !pricing?.customerId || !pricing.routeId || !revenuePreviewClass) return null;
    const transportDate = row.time.deliveryDate;
    return transportDate
      ? { customerId: pricing.customerId, routeId: pricing.routeId, vehicleSizeClassCode: revenuePreviewClass, transportDate }
      : null;
  }, [open, row.pricing, row.time.deliveryDate, revenuePreviewClass]);
  const carrierPriceInput = useMemo(() => {
    const pricing = row.pricing;
    if (!open || !pricing?.routeId || !carrierClassId) return null;
    const transportDate = row.time.deliveryDate;
    if (!transportDate) return null;
    const carrier = parseCarrier(draft.carrierValue);
    return {
      routeId: pricing.routeId,
      vehicleSizeClassId: carrierClassId,
      supplierId: carrier?.carrierType === 'EXTERNAL' && carrier.externalCarrierId != null ? carrier.externalCarrierId : null,
      transportDate,
    };
  }, [open, row.pricing, row.time.deliveryDate, carrierClassId, draft.carrierValue]);
  const freightPreview = useFreightPreview(freightPreviewInput);
  const carrierPrice = useCarrierPricePreview(carrierPriceInput);
  useEffect(() => {
    // Deps include `open` and the carrier ask: the dialog's reset-on-mount
    // effect runs LATER in declaration order and clobbers a mount-time seed
    // with the stored 0 — the seed must re-apply on the open flip, when a
    // preview/board answer lands, and when the carrier pick changes the
    // board ask. Clearing a field by hand never retriggers this.
    setDraft((current) => {
      const seeded = seededFees(current, freightPreview.data, carrierPrice.data);
      return seeded ? { ...current, ...seeded } : current;
    });
  }, [freightPreview.data, carrierPrice.data, open]);
  // Live completeness of the Giờ điều vận segments ('complete' | 'empty' |
  // 'incomplete') — 'incomplete' must BLOCK the save; '' from the field alone
  // can't distinguish an intentional clear from a half-typed edit.
  const runCompletenessRef = useRef<'complete' | 'empty' | 'incomplete'>('empty');
  const [carrierOptions, setCarrierOptions] = useState<SearchableSelectOption[]>([]);
  const [carrierSearch, setCarrierSearch] = useState('');
  const [carrierCursor, setCarrierCursor] = useState<string | null>(null);
  const [loadingCarriers, setLoadingCarriers] = useState(false);
  const [vehicleOptions, setVehicleOptions] = useState<SearchableSelectOption[]>([]);
  const [vehicleSearch, setVehicleSearch] = useState('');
  const [vehicleCursor, setVehicleCursor] = useState<string | null>(null);
  const [loadingVehicles, setLoadingVehicles] = useState(false);
  const [suggestions, setSuggestions] = useState<Array<{ truckId: number; plateNumber: string; reasons: Array<'D-1_DROP' | 'D+1_PICKUP'> }>>([]);
  // Trailer type + capacity per loaded truck id — lets the pinned D±1
  // suggestion labels carry the same advisories as the page list, no refetch.
  const truckFitRef = useRef(new Map<number, VehicleFit>());
  // Truck fleet-page carrier links (id → link) from the loaded pages — the
  // own-truck promotion reads this so an explicit link wins over the generic
  // internal default.
  const truckCarrierLinksRef = useRef(new Map<number, { plate: string; carrierId: number; carrierName: string }>());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Card 061026172804 (FB-038): the completed-trip overlap warning rides a
  // confirm dialog — the house confirm idiom, not an inline alert.
  const { confirm, dialog: overlapConfirmDialog } = useConfirm();
  // Fleet fetches must never masquerade as "no data": a failed list load
  // renders a retry affordance instead of the misleading empty message
  // (debug order #2 — QA's combobox evidence came from this swallow).
  const [carrierError, setCarrierError] = useState(false);
  const [vehicleError, setVehicleError] = useState(false);
  const [fleetRetryNonce, setFleetRetryNonce] = useState(0);
  // Card 20261004_357 — quick-add plate for the selected external carrier.
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  // Manually added plates ride the option list until the refetch lands them —
  // keyed by the option value (`truck:{id}` / `vehicle:{id}`, card
  // 101026043010) so an interim entry can never leak across the two pickers.
  const [manualVehicles, setManualVehicles] = useState<Map<string, string>>(() => new Map());
  // Branch-row decompose in flight (fulfillment-less rows must decompose
  // before the editor can target a fulfillment identity).
  const [ensuring, setEnsuring] = useState(false);

  const selectedCarrier = parseCarrier(draft.carrierValue);
  // SIL-939 (KB §9.2 K9.9, FB-090 law — same rule the "Gán xe nhóm" dialog
  // already serves, SIL-545): an LCL lot on a TRUCK-tonnage class is 100% xe
  // ngoài — the internal fleet is neither offered nor accepted in this
  // dialog. The class resolves from the row's effective sourcing class
  // (cost class first, else the lot's own rev class — the only signal an
  // ungrouped lot like QA's R4B-A14-EMPTY2 carries) through the shared
  // vehicle_size_classes catalog; an absent/unknown class keeps the legacy
  // behavior (no restriction — never guess the kind).
  const vehicleClassesQuery = useVehicleSizeClasses();
  const lclTruckExternalOnly = useMemo(() => {
    if (row.cargoMode !== 'LCL') return false;
    const classCode = row.lcl?.sourcingVehicleClassCode;
    if (!classCode) return false;
    const vehicleClass = vehicleClassesQuery.data?.find((vc) => vc.code === classCode);
    return vehicleClass != null && lclVehicleSourcingRule(vehicleClass.isContainer) === LclVehicleSourcing.EXTERNAL_ONLY;
  }, [row.cargoMode, row.lcl?.sourcingVehicleClassCode, vehicleClassesQuery.data]);
  const [carrierResetWarning, setCarrierResetWarning] = useState<string | null>(null);
  // A row SAVED as OWN before this gate (legacy data) must not sit silently
  // in the dialog: loud reset to the required external pick — same contract
  // as AssignTruckGroupDialog's class flip warning.
  useEffect(() => {
    if (!open) {
      setCarrierResetWarning(null);
      return;
    }
    if (!lclTruckExternalOnly) return;
    if (selectedCarrier?.carrierType !== 'OWN') return;
    setDraft((current) => ({ ...current, carrierValue: '', vehicleValue: '' }));
    setVehicleOptions([]);
    setVehicleSearch('');
    setSuggestions([]);
    setCarrierResetWarning('Loại xe tải 100% xe ngoài — đã bỏ lựa chọn Đội xe nội bộ. Chọn lại Nhà xe.');
  }, [open, lclTruckExternalOnly, selectedCarrier?.carrierType]);
  const draftUsesOwnFleet = selectedCarrier?.carrierType === 'OWN';
  const quickAddCarrierName = selectedCarrier?.carrierType === 'OWN'
    ? OWN_CARRIER_LABEL
    : selectedCarrier?.carrierType === 'EXTERNAL' && selectedCarrier.externalCarrierId != null
      ? carrierOptions.find((option) => option.value === `${EXTERNAL_CARRIER_PREFIX}${selectedCarrier.externalCarrierId}`)?.label
        ?? row.dispatch.carrierName ?? ''
      : '';

  const handleVehicleCreated = (vehicleId: number, licensePlate: string) => {
    // Card 20261004_357 — preselect the new plate and let the refetch fold it
    // into the fetched list (manualVehicles covers the interim). Card
    // 101026043010 — the internal quick-add lands a TRUCK, so the option
    // value follows the picker's current mode.
    const valuePrefix = selectedCarrier?.carrierType === 'OWN' ? OWN_TRUCK_PREFIX : EXTERNAL_VEHICLE_PREFIX;
    const createdValue = `${valuePrefix}${vehicleId}`;
    setManualVehicles((current) => {
      const next = new Map(current);
      next.set(createdValue, licensePlate);
      return next;
    });
    setFleetRetryNonce((nonce) => nonce + 1);
    setDraft((current) => ({ ...current, vehicleValue: createdValue }));
    setError(null);
    setQuickAddOpen(false);
  };

  const issueStatus = deriveDispatchIssueStatus({
    vehicleAssigned: row.dispatch.assignedPlate != null,
    carrierAssigned: row.dispatch.externalCarrierId != null,
    issued: row.taskStatus === 'DISPATCHED' && row.dispatch.tripId != null,
    completed: row.taskStatus === 'COMPLETED',
    driverAccepted: row.dispatch.driverAccepted === true,
  });
  // Issuing acts on the saved plan, not unsaved draft edits — block it while
  // any plan field is edited, including costs and driver-facing notes.
  // Otherwise releasing would close the dialog and silently discard edits.
  const carrierSwitched = draft.carrierValue !== carrierValueForRow(row);
  const vehicleChanged = carrierSwitched
    ? draft.vehicleValue !== ''
    : vehiclePlateKey(draft.vehicleValue, vehicleOptions) !== vehiclePlateKey(vehicleValueForRow(row), vehicleOptions);
  // NumberField guarantees a finite number or '' — the invalid-state branches
  // of the old parseVnd flow are structurally gone for the draft values.
  const draftRevenue = draft.plannedRevenue === '' ? null : draft.plannedRevenue;
  const draftCarrierCost = draft.plannedCarrierCost === '' ? null : draft.plannedCarrierCost;
  const storedRevenue = parseVnd(row.estimates.plannedRevenue ?? '');
  const storedCarrierCost = parseVnd(row.estimates.plannedCarrierCost ?? '');
  // SIL-644 (id 749) — the container weight's editability law mirrors the
  // backend write guard exactly (cus-shipment-workspace-writes.service.ts):
  // the assignment window (no live trip, or a live trip still CREATED) keeps
  // the cargo measures writable; a trip that LEFT CREATED is an issued order
  // and locks them. The plan editor only opens for READY rows in practice
  // (openEditor reroutes live-trip rows to the reassignment flow), but the
  // gate is defensive so the field can never offer a write the server 409s.
  // The seed reads the CONTAINER's own column (cargoWeightKgRaw) — the price
  // backstop prices that column, so a weightless container must show empty
  // even when the legacy lot-level fallback still decorates the grid cell.
  const containerWeightSeed = row.container.cargoWeightKgRaw !== undefined
    ? row.container.cargoWeightKgRaw
    : row.container.cargoWeightKg;
  const weightFieldOpen = row.shipmentContainerId != null
    && row.taskStatus !== 'COMPLETED'
    && (row.dispatch.tripId == null || row.dispatch.tripStatus === 'CREATED');
  const storedCargoWeight = estimateToDraft(containerWeightSeed);
  const weightTouched = weightFieldOpen && draft.cargoWeight !== storedCargoWeight;
  const planDirty = carrierSwitched || vehicleChanged
    || draft.classification !== row.classification
    || (draft.operationalNotes ?? '') !== (row.notes.vehicleNote ?? '')
    || !storedRevenue.valid || !storedCarrierCost.valid
    || draftRevenue !== storedRevenue.value
    || draftCarrierCost !== storedCarrierCost.value
    // SIL-473 — an edited Giờ điều vận is an unsaved plan change too: Phát
    // lệnh must not ride a schedule the operator typed but didn't store.
    || draft.runAt !== effectiveRunLocal(row)
    // SIL-644 — an edited Trọng lượng is an unsaved change as well: Phát
    // lệnh prices the STORED weight, so an unsaved value must block it.
    || weightTouched;
  // Card 20261004_359 — a deferred-plate external assignment is issuable too.
  // An ISSUED row never reissues here — including the plate-less issued row
  // that now reads AWAITING_PLATE (the waiting chip is display state, not a
  // second release; the plate update is its own act).
  const issuedRow = row.taskStatus === 'DISPATCHED' && row.dispatch.tripId != null;
  const canIssue = (issueStatus === 'PLATED_NOT_ISSUED' || issueStatus === 'AWAITING_PLATE') && !planDirty && !issuedRow;
  // K4.20 (SIL-956, QA 24/11): the 'Phát lệnh cho tài xế' fieldset and the
  // footer 'Phát lệnh' render on UNASSIGNED rows too — muted with the reason
  // until the dispatcher saves an assignment (the row refetch flips the
  // status to PLATED_NOT_ISSUED and canIssue opens the flow).
  const showsIssueFlow = canIssue
    || issueStatus === 'PLATED_NOT_ISSUED'
    || issueStatus === 'AWAITING_PLATE'
    || issueStatus === 'UNASSIGNED';
  // SIL-1508 (DIS-09) — the external driver-contact pair ('Tên/SĐT tài xế
  // (nhà xe ngoài)') is recordable AFTER issuance too: pre-issuance it lives
  // in the 'Phát lệnh cho tài xế' fieldset (IssueOrderFields), and once that
  // fieldset unmounts on 'Đã phát lệnh' the SAME shared draft (useIssueOrder)
  // renders it in the Nhà xe / Xe-biển số cluster — one source of truth for
  // the pair wherever it shows. The pair belongs to external vehicles only.
  const showsPostIssueContact = (issueStatus === 'ISSUED' || issueStatus === 'ACCEPTED')
    && (row.dispatch.carrierType === 'EXTERNAL' || selectedCarrier?.carrierType === 'EXTERNAL');

  const {
    ownTruck,
    loadingOwnTruck,
    trailerOptions,
    issueDraft,
    setIssueDraft,
    issuing,
    issueError,
    setIssueError,
    issue,
    issueConfirmDialog,
  } = useIssueOrder({
    row,
    open,
    canIssue,
    onIssueOrder,
    onIssued: () => setOpen(false),
  });

  useEffect(() => {
    if (!open) setDraft(draftForRow(row));
  }, [open, row]);

  // A decompose re-keys the grid row mid-await, unmounting the cell that
  // handled the press — its setOpen died with it. The surviving cell for the
  // fresh fulfillment id opens the editor in its place (20260916_9).
  useEffect(() => {
    if (open || autoOpenFulfillmentId == null || row.fulfillmentId !== autoOpenFulfillmentId) return;
    setDraft(draftForRow(row));
    setOpenDriverAccepted(row.dispatch.driverAccepted === true ? true : row.dispatch.driverAccepted === false ? false : null);
    setOpen(true);
    onAutoOpenConsumed?.(autoOpenFulfillmentId);
  }, [autoOpenFulfillmentId, row, open, onAutoOpenConsumed]);

  // Owner redesign 23/10 — the row menu's "Sửa điều phối" lands here: the
  // grid bumps the signal for THIS row's key, the cell opens its editor
  // through the same guarded path the old inline trigger drove (live-trip
  // reroute + branch decompose included), then hands the request back.
  const openRequestRef = useRef<{ key: string; nonce: number } | null>(null);
  useEffect(() => {
    if (openRequest == null || openRequest.nonce === openRequestRef.current?.nonce) return;
    openRequestRef.current = openRequest;
    if (openRequest.key !== detailRowKey(row)) return;
    onOpenRequestConsumed?.();
    void openEditor({ focusVehicle: openRequest.focusVehicle === true });
  }, [openRequest, row, onOpenRequestConsumed]); // eslint-disable-line react-hooks/exhaustive-deps

  // DIS-10 / K4.19 (SIL-955, SIL-1117) — the vehicle verb's focus must land
  // AFTER Modal mounts its portal and useFocusTrap focuses the first control
  // (BUTTON.modal__close). Retry across frames until the picker mounts and
  // holds focus so neither portal-mount lag nor useFocusTrap wins the race.
  useEffect(() => {
    if (!open || !focusVehicleRef.current || row.fulfillmentId == null) return undefined;
    let cancelled = false;
    let rafId: number | null = null;
    let confirmRafId: number | null = null;
    let attempts = 0;
    const focusPicker = () => {
      if (cancelled || !focusVehicleRef.current) return;
      const picker = document.getElementById(`dispatch-vehicle-${row.fulfillmentId}`);
      if (picker) {
        picker.focus();
        // Verify focus wasn't immediately reclaimed by Modal's useFocusTrap on
        // the next frame; once it sticks, consume the one-shot request.
        confirmRafId = window.requestAnimationFrame(() => {
          if (cancelled || !focusVehicleRef.current) return;
          const settled = document.getElementById(`dispatch-vehicle-${row.fulfillmentId}`);
          if (settled && document.activeElement !== settled) {
            settled.focus();
          }
          focusVehicleRef.current = false;
        });
        return;
      }
      attempts += 1;
      if (attempts < 12) {
        rafId = window.requestAnimationFrame(focusPicker);
      }
    };
    const timer = window.setTimeout(focusPicker, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (rafId != null) window.cancelAnimationFrame(rafId);
      if (confirmRafId != null) window.cancelAnimationFrame(confirmRafId);
    };
  }, [open, row.fulfillmentId]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setLoadingCarriers(true);
    listDispatchFleetResources('EXTERNAL_CARRIER', { limit: PAGE_LOAD_SIZE, q: carrierSearch || undefined })
      .then((response) => {
        if (cancelled) return;
        setCarrierOptions((response.items as DispatchExternalCarrier[])
          .filter((carrier) => carrier.isActive !== false)
          .map((carrier) => ({ value: `${EXTERNAL_CARRIER_PREFIX}${carrier.id}`, label: carrier.name })));
        setCarrierCursor(response.nextCursor);
        setCarrierError(false);
      })
      .catch(() => {
        if (!cancelled) {
          setCarrierOptions([]);
          setCarrierCursor(null);
          setCarrierError(true);
        }
      })
      .finally(() => { if (!cancelled) setLoadingCarriers(false); });
    return () => { cancelled = true; };
  }, [carrierSearch, open, fleetRetryNonce]);

  // A carrier-less row (dispatch.carrierType null) has no carrier option to
  // pick first, so waiting for one would leave the vehicle combobox empty
  // forever — auto-load the own-fleet TRUCK list instead; picking a truck
  // below promotes it to the OWN carrier (ticket 8afc13a9, Option B).
  const rowIsCarrierLess = row.dispatch.carrierType == null;
  useEffect(() => {
    if (!open) return undefined;
    if (!selectedCarrier && !rowIsCarrierLess) return undefined;
    // SIL-939 — an LCL-truck (external-only) row with no carrier yet waits
    // for the nhà xe pick: the carrier-less default must NOT be the internal
    // fleet's truck list (the option is not even offered).
    if (lclTruckExternalOnly && !selectedCarrier) return undefined;
    let cancelled = false;
    setLoadingVehicles(true);
    // OWN once picked; carrier-less with nothing picked yet defaults to the
    // own-fleet TRUCK list; an EXTERNAL pick always wins over the row's
    // carrier-less origin.
    const isOwnFleet = selectedCarrier?.carrierType === 'OWN'
      || (rowIsCarrierLess && selectedCarrier == null && !lclTruckExternalOnly);
    // Own-truck loads carry the row context so the backend can pin LH
    // D-1/D+1 suggestions beside the page.
    const request = isOwnFleet
      ? listDispatchFleetResources('TRUCK', {
        limit: PAGE_LOAD_SIZE,
        q: vehicleSearch || undefined,
        fulfillmentId: row.fulfillmentId,
      })
      : listDispatchFleetResources('EXTERNAL_VEHICLE', {
        limit: PAGE_LOAD_SIZE,
        q: vehicleSearch || undefined,
        carrierId: selectedCarrier!.externalCarrierId,
      });
    request.then((response) => {
      if (cancelled) return;
      let mapped: SearchableSelectOption[];
      if (isOwnFleet) {
        // Card 091026164540 — a tractor that is no longer ACTIVE must never
        // reach the picker. Offering one made the operator discover the
        // problem only on save ("Xe đầu kéo không còn hiệu lực"), because the
        // backend correctly refuses the write (dispatch-planning-detail-plan
        // .service.ts checks status !== 'ACTIVE'). That save-time guard stays
        // as the server-side backstop — this only removes the dead option.
        // Only the option list is filtered: truckFitRef / truckCarrierLinksRef
        // still index every row the endpoint returned, so the fit hints and
        // carrier autofill for an already-assigned plate keep working.
        const trucks = response.items as DispatchTruck[];
        const selectableTrucks = trucks.filter((truck) => truck.status === 'ACTIVE');
        truckFitRef.current = new Map(trucks.map((truck) => [truck.id, { trailerType: truck.trailerType, capacityKg: truck.capacityKg }]));
        truckCarrierLinksRef.current = new Map(trucks
          .filter((truck) => truck.carrierId != null)
          .map((truck) => [truck.id, { plate: truck.licensePlate, carrierId: truck.carrierId!, carrierName: truck.carrierName ?? '' }]));
        const requiredTrailerType = requiredTrailerTypeForContainer(row.pricing?.containerTypeCode, draft.classification, row.container.containerTypeLabel);
        // Stable sort (ES2019+): fits first, unknowns keep page order, mismatches sink.
        const ranked = requiredTrailerType != null
          ? [...selectableTrucks].sort((a, b) => trailerFitRank(a.trailerType, requiredTrailerType) - trailerFitRank(b.trailerType, requiredTrailerType))
          : selectableTrucks;
        mapped = ranked.map((truck) => ({ value: `${OWN_TRUCK_PREFIX}${truck.id}`, label: ownTruckLabel(truck, requiredTrailerType, row.container.cargoWeightKg) }));
      } else {
        mapped = (response.items as DispatchCarrierVehicle[]).map((vehicle) => ({ value: `${EXTERNAL_VEHICLE_PREFIX}${vehicle.id}`, label: vehicle.licensePlate }));
      }
      const normalizedSearch = normalizePlate(vehicleSearch);
      // Free-text entry must also exist on a carrier-less row: the plate→
      // carrier autofill only fires when NO carrier is selected, and the
      // carrier-less default list is own-fleet — without this the operator
      // could never reach the free-text option that triggers the lookup.
      const freeTextOption = (!isOwnFleet || rowIsCarrierLess)
        && normalizedSearch.length >= 4
        && !mapped.some((option) => option.label === normalizedSearch)
        ? [{ value: `${FREE_TEXT_PREFIX}${normalizedSearch}`, label: `Dùng biển số: ${normalizedSearch}` }]
        : [];
      // Card 20261004_357 — plates added through the quick-add dialog ride the
      // list immediately (before the refetch returns them from the server);
      // card 101026043010 extends the interim ride to the internal list. The
      // map is keyed by option value, so only the current picker's entries
      // surface here.
      const manualOptions = [...manualVehicles.entries()]
        .filter(([value]) => value.startsWith(isOwnFleet ? OWN_TRUCK_PREFIX : EXTERNAL_VEHICLE_PREFIX)
          && !mapped.some((option) => option.value === value))
        .map(([value, label]) => ({ value, label }));
      // Card 20261004_359 — "Bổ sung sau" leads the EXTERNAL list (CTO
      // direction): issue now, plate rides in later. OWN keeps no such choice.
      const deferredOption = isOwnFleet ? [] : [{ value: DEFERRED_PLATE_PREFIX, label: 'Bổ sung sau' }];
      setVehicleOptions([...deferredOption, ...freeTextOption, ...manualOptions, ...mapped]);
      setVehicleCursor(response.nextCursor);
      setSuggestions(isOwnFleet ? response.suggestedItems ?? [] : []);
      setVehicleError(false);
    }).catch(() => {
      if (!cancelled) {
        setVehicleOptions([]);
        setVehicleCursor(null);
        setSuggestions([]);
        setVehicleError(true);
      }
    }).finally(() => { if (!cancelled) setLoadingVehicles(false); });
    return () => { cancelled = true; };
    // `selectedCarrier` is a fresh object every render (parseCarrier of the
    // draft); the effect keys on the two primitives it actually consumes so
    // the vehicle list doesn't reload on every keystroke elsewhere.
  }, [open, row.fulfillmentId, selectedCarrier?.carrierType, selectedCarrier?.externalCarrierId, vehicleSearch, rowIsCarrierLess, fleetRetryNonce, draft.classification, manualVehicles]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectableCarrierOptions = useMemo(() => {
    // SIL-939 — external-only LCL-truck rows never see the internal fleet:
    // the law blocks the pick at the option list, not just at save.
    const options = lclTruckExternalOnly
      ? [...carrierOptions]
      : [{ value: OWN_CARRIER_VALUE, label: OWN_CARRIER_LABEL }, ...carrierOptions];
    // Fallback option only for a real selection — '' (unassigned) keeps the
    // placeholder. A carrier promoted from a truck link resolves its name
    // from the link before falling back to the row's saved carrier.
    if (draft.carrierValue && !options.some((option) => option.value === draft.carrierValue)) {
      const promotedId = draft.carrierValue.startsWith(EXTERNAL_CARRIER_PREFIX)
        ? Number(draft.carrierValue.slice(EXTERNAL_CARRIER_PREFIX.length))
        : null;
      const promotedName = promotedId != null
        ? [...truckCarrierLinksRef.current.values()].find((link) => link.carrierId === promotedId)?.carrierName
        : null;
      options.splice(lclTruckExternalOnly ? 0 : 1, 0, { value: draft.carrierValue, label: promotedName ?? row.dispatch.carrierName ?? 'Nhà xe đã ngừng hoạt động' });
    }
    return options;
  }, [carrierOptions, draft.carrierValue, row.dispatch.carrierName, lclTruckExternalOnly]);

  // Pinned LH suggestions render ahead of the page's trucks, deduped by option
  // value; reason tags travel in the label so screen readers get the same
  // signal as sighted users, and a trailer mismatch warns there too.
  const selectableVehicleOptions = useMemo(() => {
    // CR-010.1 (SIL-898 c) — the CODE leads (the same containerTypes.code
    // column the issue gate reads), the label only stands in.
    const requiredTrailerType = requiredTrailerTypeForContainer(row.pricing?.containerTypeCode, draft.classification, row.container.containerTypeLabel);
    const suggestionOptions: SearchableSelectOption[] = suggestions
      .filter((suggestion) => vehicleOptions.some((option) => option.value === `${OWN_TRUCK_PREFIX}${suggestion.truckId}`))
      .map((suggestion) => {
        const tags = suggestion.reasons.map((reason) => SUGGESTION_LABELS[reason]).join(' · ');
        const warning = vehicleWarningSuffix(truckFitRef.current.get(suggestion.truckId), requiredTrailerType, row.container.cargoWeightKg);
        return {
          value: `${OWN_TRUCK_PREFIX}${suggestion.truckId}`,
          label: `${suggestion.plateNumber} — ${tags}${warning}`,
        };
      });
    const merged: SearchableSelectOption[] = [];
    for (const option of [...suggestionOptions, ...vehicleOptions]) {
      if (!merged.some((existing) => existing.value === option.value)) merged.push(option);
    }
    if (!draft.vehicleValue || merged.some((option) => option.value === draft.vehicleValue)) return merged;
    // The row's own-fleet placeholder (`current:{plate}`) is the same truck as
    // its fetched `truck:{id}` option — fold them into one entry (keeping the
    // fetched option's driver-name label) instead of listing the plate twice.
    const currentPlateKey = vehiclePlateKey(draft.vehicleValue, vehicleOptions);
    const matchIndex = merged.findIndex((option) => vehiclePlateKey(option.value, vehicleOptions) === currentPlateKey);
    const label = matchIndex !== -1
      ? merged[matchIndex].label
      : (draft.vehicleValue.startsWith(CURRENT_PLATE_PREFIX)
        ? draft.vehicleValue.slice(CURRENT_PLATE_PREFIX.length)
        : row.dispatch.assignedPlate ?? 'Biển số hiện tại');
    const withoutDuplicate = matchIndex !== -1 ? merged.filter((_, index) => index !== matchIndex) : merged;
    return [{ value: draft.vehicleValue, label }, ...withoutDuplicate];
  }, [draft.vehicleValue, draft.classification, row.dispatch.assignedPlate, row.pricing?.containerTypeCode, row.container.containerTypeLabel, row.container.cargoWeightKg, suggestions, vehicleOptions]);

  async function openEditor(options: { focusVehicle?: boolean } = {}) {
    if (disabled || ensuring) return;
    // SIL-1236 (KB §2.3.5 Ranh giới sửa phân công): an issued order is
    // editable again through this governed dialog. While the driver has NOT
    // yet acknowledged (no ORDER_RECEIVED), the save is a full re-assignment
    // and the backend syncs the live trip; once the driver HAS acknowledged,
    // the dialog locks the carrier dimension (the select disables below) and
    // the backend refuses anything beyond the vehicle dimension with the
    // reason + the allowed path. SIL-2142: a COMPLETED row opens too — its
    // save corrects cước đầu vào–đầu ra + vận chuyển under the same
    // acceptance laws, and the open-time snapshot below tells the backend
    // the acceptance predates the edit. The row ⋯ menu keeps its separate
    // 'Hủy phân xe' verb (SIL-708) for the release flow.
    // Fulfillment-less branch row: the editor needs a fulfillment identity,
    // so decompose the container first and reopen on the fresh row (the
    // parent patches items, making props.row the created fulfillment).
    if (row.fulfillmentId == null) {
      if (!onEnsureFulfillment) return;
      setEnsuring(true);
      let ensured = false;
      try {
        ensured = (await onEnsureFulfillment(row)) != null;
      } finally {
        setEnsuring(false);
      }
      if (!ensured) return;
    }
    setDraft(draftForRow(row));
    setCarrierSearch('');
    setVehicleSearch('');
    setError(null);
    // SIL-1244 round 2 — the snapshot rides the open, not the save (see the
    // state's comment at the top of the component).
    setOpenDriverAccepted(row.dispatch.driverAccepted === true ? true : row.dispatch.driverAccepted === false ? false : null);
    // DIS-10 / K4.19 (SIL-955): the menu's vehicle verb asks for the caret on
    // the Xe / biển số picker once the dialog is up.
    focusVehicleRef.current = options.focusVehicle === true;
    setOpen(true);
  }

  function closeEditor() {
    if (saving) return;
    setError(null);
    setOpen(false);
  }

  function updateCarrier(value: string) {
    setDraft((current) => ({
      ...current,
      carrierValue: value,
      vehicleValue: value === current.carrierValue ? current.vehicleValue : '',
    }));
    setVehicleOptions([]);
    setVehicleCursor(null);
    setVehicleSearch('');
    setSuggestions([]);
    setError(null);
  }

  function loadMoreCarriers() {
    if (carrierCursor == null || loadingCarriers) return;
    setLoadingCarriers(true);
    listDispatchFleetResources('EXTERNAL_CARRIER', {
      limit: PAGE_LOAD_SIZE,
      q: carrierSearch || undefined,
      cursor: carrierCursor,
    }).then((response) => {
      const fresh = (response.items as DispatchExternalCarrier[])
        .filter((carrier) => carrier.isActive !== false)
        .map((carrier) => ({ value: `${EXTERNAL_CARRIER_PREFIX}${carrier.id}`, label: carrier.name }));
      setCarrierOptions((previous) => [...previous, ...fresh.filter((item) => !previous.some((option) => option.value === item.value))]);
      setCarrierCursor(response.nextCursor);
    }).catch(() => setCarrierCursor(null)).finally(() => setLoadingCarriers(false));
  }

  function loadMoreVehicles() {
    if (vehicleCursor == null || loadingCarriers) return;
    setLoadingVehicles(true);
    const isOwnFleet = selectedCarrier?.carrierType === 'OWN'
      || (rowIsCarrierLess && selectedCarrier == null && !lclTruckExternalOnly);
    const request = isOwnFleet
      ? listDispatchFleetResources('TRUCK', { limit: PAGE_LOAD_SIZE, q: vehicleSearch || undefined, cursor: vehicleCursor, fulfillmentId: row.fulfillmentId })
      : listDispatchFleetResources('EXTERNAL_VEHICLE', {
        limit: PAGE_LOAD_SIZE,
        q: vehicleSearch || undefined,
        carrierId: selectedCarrier!.externalCarrierId,
        cursor: vehicleCursor,
      });
    request.then((response) => {
      let mapped: SearchableSelectOption[];
      if (isOwnFleet) {
        const trucks = response.items as DispatchTruck[];
        for (const truck of trucks) {
          truckFitRef.current.set(truck.id, { trailerType: truck.trailerType, capacityKg: truck.capacityKg });
          if (truck.carrierId != null) {
            truckCarrierLinksRef.current.set(truck.id, { plate: truck.licensePlate, carrierId: truck.carrierId, carrierName: truck.carrierName ?? '' });
          }
        }
        // CR-010.1 (SIL-898 c) — the CODE leads (the same containerTypes.code
        // column the issue gate reads), the label only stands in.
        const requiredTrailerType = requiredTrailerTypeForContainer(row.pricing?.containerTypeCode, draft.classification, row.container.containerTypeLabel);
        // Card 091026164540 — a tractor that is no longer ACTIVE must never
        // reach the picker. Offering one made the operator discover the
        // problem only on save ("Xe đầu kéo không còn hiệu lực"), because the
        // backend correctly refuses the write (dispatch-planning-detail-plan
        // .service.ts checks status !== 'ACTIVE'). That save-time guard stays
        // as the server-side backstop — this only removes the dead option.
        // Only the option list is filtered: truckFitRef / truckCarrierLinksRef
        // still index every row the endpoint returned, so the fit hints and
        // carrier autofill for an already-assigned plate keep working.
        const selectableTrucks = trucks.filter((truck) => truck.status === 'ACTIVE');
        // Stable sort (ES2019+): fits first, unknowns keep page order, mismatches sink.
        const ranked = requiredTrailerType != null
          ? [...selectableTrucks].sort((a, b) => trailerFitRank(a.trailerType, requiredTrailerType) - trailerFitRank(b.trailerType, requiredTrailerType))
          : selectableTrucks;
        mapped = ranked.map((truck) => ({ value: `${OWN_TRUCK_PREFIX}${truck.id}`, label: ownTruckLabel(truck, requiredTrailerType, row.container.cargoWeightKg) }));
      } else {
        mapped = (response.items as DispatchCarrierVehicle[]).map((vehicle) => ({ value: `${EXTERNAL_VEHICLE_PREFIX}${vehicle.id}`, label: vehicle.licensePlate }));
      }
      setVehicleOptions((previous) => [...previous, ...mapped.filter((item) => !previous.some((option) => option.value === item.value))]);
      setVehicleCursor(response.nextCursor);
    }).catch(() => setVehicleCursor(null)).finally(() => setLoadingVehicles(false));
  }

  async function save() {
    if (saving) return;
    const carrier = parseCarrier(draft.carrierValue);
    // SIL-1166 — cost-side group only (rev groups are display-only here).
    const lclGroup = row.cargoMode === 'LCL' ? costGroupOf(row.lcl?.group) : null;
    const isLegacyOwnReset = lclTruckExternalOnly && row.dispatch.carrierType === 'OWN';
    // SIL-1126 — "Bỏ chọn" nhà xe + Lưu là luồng Hủy phân xe của dòng đã gán
    // chưa phát lệnh, kể cả dòng LCL đã ghép nhóm (hủy gán theo TỪNG
    // fulfillment, luật per-row như đợt hủy chuyến SIL-753; BKS chung của
    // nhóm vẫn đi qua "Đổi BKS nhóm").
    const clearingAssignedCarrier = !carrier
      && carrierValueForRow(row) !== ''
      && !isLegacyOwnReset;
    if (!carrier && !clearingAssignedCarrier) {
      setError('Chọn nhà xe trước khi lưu.');
      return;
    }
    // SIL-939 (KB §9.2 K9.9) — the save refuses what the option list already
    // hides: a legacy OWN row (or any OWN draft) on an LCL-truck lot cannot
    // ride the plan save. The backend updateDispatchDetailPlan carries the
    // same refusal as the server-side backstop.
    if (lclTruckExternalOnly && carrier?.carrierType === 'OWN') {
      setError('Hàng lẻ xe tải 100% xe ngoài — không thể chọn Đội xe nội bộ. Chọn Nhà xe (xe ngoài).');
      return;
    }
    const body = clearingAssignedCarrier ? { clearVehicle: true } : vehicleBody(draft.vehicleValue);
    if (body == null) {
      setError('Biển số đã chọn không hợp lệ.');
      return;
    }
    // Card 191026100010 (DV-B1-04) — ô Xe/biển số của dòng LCL đã ghép nhóm
    // không được đẩy plan-save chỉ-hàng: BKS là dữ liệu CHUNG của nhóm (Debit
    // in BKS ảo theo nhóm, grid hiện một BKS cho cả nhóm). Clear ('' →
    // clearVehicle) bị từ chối tại đây — bỏ BKS riêng lẻ sẽ làm vỡ nhóm im
    // lặng; đổi/bỏ BKS đi qua "Đổi BKS nhóm". Draft đổi sang biển MỚI thì
    // updateLclTruck (lan cả nhóm) chạy TRƯỚC plan save; lỗi nó hủy luôn
    // save, không bao giờ để một lô trên BKS mới và các lô còn trên BKS cũ.
    if (lclGroup && vehicleChanged && body.clearVehicle && !clearingAssignedCarrier) {
      setError('Lô này thuộc nhóm ghép — BKS là của cả nhóm. Dùng "Đổi BKS nhóm" để đổi hoặc bỏ BKS cả nhóm.');
      return;
    }
    // Hủy gán cả nhà xe (clearingAssignedCarrier, SIL-1126) không được lan
    // BKS cũ của dòng xuống nhóm — thao tác kết thúc ở fulfillment này.
    const groupNewPlate = lclGroup && vehicleChanged && !clearingAssignedCarrier
      ? draftGroupPlate(draft.vehicleValue, selectableVehicleOptions)
      : null;
    // Cùng biển (re-pick xe đã gán) thì không đả động dữ liệu nhóm.
    const groupPlateChanged = groupNewPlate != null && lclGroup != null
      && plateCompareKey(groupNewPlate) !== plateCompareKey(lclGroup.actualTruckNo ?? '');
    // id 712 (owner 30/10) — the dialog carries exactly ONE datetime field,
    // Giờ điều vận; the Giờ trả hàng field (the SIL-80 addition) is gone and
    // the save body never touches plannedEndAt — a stored return-time
    // override survives every save from here untouched (omit = untouched).
    // SIL-473 (DIS-05 theo SIL-80) — Giờ điều vận completeness law: a
    // half-typed edit must block the save; a completed edit
    // rides the body ONLY when it actually differs from the row's run time.
    // SIL-1539: the edited hour ALSO rides the plan PATCH — the save's
    // rig-overlap gates judge the declared hour (the hook still sequences the
    // separate appointment write as the persistence authority). Rows without
    // a container line (LCL lots) have no per-container appointment
    // authority — the field renders disabled, so a touched value cannot
    // occur; the write gate double-checks that here.
    if (runCompletenessRef.current === 'incomplete') {
      setError('Giờ điều vận chưa hoàn chỉnh — chọn đủ ngày và giờ.');
      return;
    }
    const draftRunIso = draft.runAt === '' ? null : vietnamLocalInputToIso(draft.runAt);
    if (draft.runAt !== '' && draftRunIso == null) {
      setError('Giờ điều vận chưa hoàn chỉnh — chọn đủ ngày và giờ.');
      return;
    }
    const runTouched = row.shipmentContainerId != null
      && draft.runAt !== effectiveRunLocal(row);
    // SIL-1138 — 'Tên/SĐT tài xế (nhà xe ngoài)' of the 'Phát lệnh cho tài
    // xế' section ride the plan save when the draft differs from the row's
    // stored contact (an untouched field must never reach the wire and
    // clobber a value another editor saved). SIL-1508 (DIS-09): the gate
    // follows wherever the shared pair RENDERS — the pre-issue fieldset or
    // the post-issue Nhà xe / Xe-biển số cluster — so a post-issuance edit
    // reaches the wire instead of dying with the unmounted fieldset.
    const driverNameDraft = issueDraft.externalDriverName.trim();
    const driverPhoneDraft = issueDraft.externalDriverPhone.trim();
    const driverContactChanged = (showsIssueFlow || showsPostIssueContact)
      && (driverNameDraft !== (row.dispatch.assignedDriverName ?? '')
        || driverPhoneDraft !== (row.dispatch.assignedDriverPhone ?? ''));
    // SIL-1241 — 'Moóc cho chuyến (ghi đè)' rides the plan save under the
    // same touch-gating law as the driver contact: only a draft that differs
    // from the row's stored override reaches the wire (omit = unchanged,
    // null = clear back to the coupling).
    const trailerChanged = showsIssueFlow
      && (issueDraft.trailerId ?? null) !== (row.dispatch.plannedTrailerId ?? null);
    setSaving(true);
    setError(null);
    const saveBody = {
      carrierType: carrier ? carrier.carrierType : null,
      externalCarrierId: carrier?.carrierType === 'EXTERNAL' ? carrier.externalCarrierId ?? null : null,
      // Send the vehicle block only when the editor actually touches it or
      // when clearing the assigned carrier (SIL-708).
      ...(vehicleChanged || clearingAssignedCarrier ? body : {}),
      plannedRevenue: draft.plannedRevenue === '' ? null : draft.plannedRevenue,
      plannedCarrierCost: draft.plannedCarrierCost === '' ? null : draft.plannedCarrierCost,
      // Same touch-gating as the vehicle block: an untouched field must
      // never reach the wire and clobber a value another editor saved.
      ...(runTouched ? { customerAppointmentAt: draftRunIso } : {}),
      // SIL-644 — same law for the container weight ('' = explicit clear →
      // null on the wire; the hook sequences the line write).
      ...(weightTouched ? { containerCargoWeightKg: draft.cargoWeight === '' ? null : draft.cargoWeight } : {}),
      ...(driverContactChanged ? {
        externalDriverName: driverNameDraft === '' ? null : driverNameDraft,
        externalDriverPhone: driverPhoneDraft === '' ? null : driverPhoneDraft,
      } : {}),
      ...(trailerChanged ? { plannedTrailerId: issueDraft.trailerId } : {}),
      classification: draft.classification,
      // SIL-1244 (KB §2.3.5) — the dialog-load acceptance snapshot arms the
      // mid-edit reception race on the backend: opened before the driver's
      // ORDER_RECEIVED, saved after → refused with 'lái xe vừa nhận lệnh',
      // content kept here for đối chiếu. Round 2: the snapshot is the
      // OPEN-time capture — a mid-edit refetch that flips
      // row.dispatch.driverAccepted no longer disarms the probe.
      // SIL-2142 round 3: the positive arm — a COMPLETED row opened with the
      // driver already acknowledged declares `true`, so its acceptance is
      // history, not a race, and the freight/transport correction saves.
      ...(openDriverAccepted === false
        ? { expectedDriverAccepted: false }
        : openDriverAccepted === true
          ? { expectedDriverAccepted: true }
          : {}),
      operationalNotes: draft.operationalNotes,
    };
    const attemptSave = async (extra: { rigOverlapCompletedConfirmed?: boolean; kepWeightWarningConfirmed?: boolean; kepPairSplitConfirmed?: boolean }) => {
      await onAtomicSave(row, { ...saveBody, ...extra });
    };
    try {
      // SIL-1138 — 'Tên/SĐT tài xế (nhà xe ngoài)' now persist through
      // 'Lưu thay đổi' (the plan PATCH carries them, touch-gated above), so
      // the old 'Vẫn lưu?' drop-warn is gone with the drop it named.
      // Card 191026100010 (DV-B1-04) — nhóm đổi BKS TRƯỚC khi plan save cam
      // kết; lỗi của updateLclTruck (vd 409 "Nhóm ghép đã chốt kế toán")
      // hủy luôn save và hiện đúng message đó trong dialog — không partial.
      if (groupPlateChanged && groupNewPlate != null) {
        try {
          await updateLclTruck({ shipmentId: row.shipmentId, actualTruckNo: groupNewPlate });
        } catch (truckError) {
          setError(truckError instanceof Error ? truckError.message : 'Không thể đổi BKS nhóm. Thử lại.');
          return;
        }
      }
      let confirmedFlags: Partial<Record<SoftSaveConfirmFlag, boolean>> = {};
      while (true) {
        try {
          await attemptSave(confirmedFlags);
          setOpen(false);
          break;
        } catch (saveError) {
          // The grid-level banner renders behind this modal, so the dialog must
          // speak for itself: accumulate confirmed soft-409 flags across retries
          // and stop immediately if the same flag comes back a second time.
          const soft = detectSaveSoftConfirm(saveError);
          if (soft != null && confirmedFlags[soft.flag] !== true) {
            const proceed = await confirm(soft.confirmPrompt);
            if (!proceed) {
              setError(soft.message || 'Đã huỷ lưu.');
              break;
            }
            confirmedFlags = { ...confirmedFlags, [soft.flag]: true };
            continue;
          }
          const err = saveError as { status?: number; message?: string };
          setError(err.status === 409 && err.message
            ? err.message
            : 'Không thể lưu kế hoạch. Kiểm tra thông báo của bảng và thử lại.');
          break;
        }
      }
    } finally {
      setSaving(false);
    }
  }

  const identity = row.container.containerNumber?.trim() || billBookingReference(row.docs.billNumber);
  const currentPlate = row.dispatch.assignedPlate;
  // SIL-500 (KHĐ 26/10): the cell facts are click-to-edit again — the carrier
  // line opens this cell's own editor (the same verb the row ⋯ menu fires via
  // openRequest), the affordance the 23/10 grid redesign dropped. SIL-2142:
  // completed rows are no longer frozen — the editor is their freight/
  // transport correction surface, so the carrier line is clickable there too
  // (the backend bounds what the save may touch). A live issued trip routes
  // through openEditor to the governed reassignment flow.
  const canReassign = canReassignIssuedTrip(row);
  // SIL-1236 — the driver's ORDER_RECEIVED milestone locks the CARRIER
  // dimension of the dialog: nhà vận tải and tài xế stay as accepted, only
  // the vehicle fields remain editable (OWN: tractor/moóc — EXTERNAL: nhà
  // xe/biển số). The backend refuses anything wider with the reason + path.
  const tripAccepted = canReassign && row.dispatch.driverAccepted === true;

  // Sweep (card 20261008_1): every action button here used to disable
  // silently. Each disable cause now carries its own aria-described reason
  // (DisabledActionTip) — reachable on hover AND keyboard focus — and the
  // handlers guard the same conditions the reasons name (aria-disabled does
  // not block clicks the way `disabled` did).
  const cancelDisabledReason = saving
    ? 'Đang lưu thay đổi — chưa hủy được.'
    : issuing
      ? 'Đang phát lệnh — chưa hủy được.'
      : null;
  const saveDisabledReason = saving
    ? 'Đang lưu thay đổi…'
    : issuing
      ? 'Đang phát lệnh — chưa lưu được.'
      : null;
  const issueDisabledReason = saving
    ? 'Đang lưu thay đổi — chưa phát lệnh được.'
    : issuing
      ? 'Đang phát lệnh…'
      : planDirty
        ? 'Lưu thay đổi điều phối trước khi phát lệnh.'
        : issuedRow
          ? 'Đã phát lệnh — Hủy phân xe để phát lệnh mới.'
          : issueStatus === 'UNASSIGNED'
            ? 'Chưa phân nhà xe — chọn nhà xe và lưu điều phối trước khi phát lệnh.'
            : null;
  const completeDisabledReason = saving
    ? 'Đang lưu thay đổi — chưa hoàn thành được.'
    : issuing
      ? 'Đang phát lệnh — chưa hoàn thành được.'
      : null;

  // K3.98 (SIL-932, QA 24/11): an unassigned row reads ONE muted label —
  // every unassigned shape, not just OWN-without-vehicle. The backend sends
  // carrierName null for the whole family (OWN-without-vehicle is what Hủy
  // phân xe leaves behind; a carrier-less planned row used to fall through to
  // a second filler label — that duplicate is what QA counted mixed across
  // one page). The plate line below stays EMPTY — it would only duplicate the
  // same label.
  // FB-151 (SIL-1524, KB Ch.3 §3.7.4): on the Kế hoạch Chi tiết Xe screen the
  // unassigned-carrier state reads 'Chưa phân nhà xe' — 'Chưa phân xe' here
  // was confused with the master plan's lot-level vehicle-assignment states.
  const carrierName = row.dispatch.carrierName;
  const unassigned = carrierName == null;
  const carrierLabel = carrierName ?? 'Chưa phân nhà xe';

  return (
    <div className="dispatch-assignment-cell" data-cell-label="Điều phối">
      {/* K4.14 (SIL-953, QA 24/11): the Điều phối cell's carrier line is
          click-to-edit — the assigned verb opens this cell's own editor (the
          same verb the row ⋯ menu fires via openRequest). SIL-1529 (QA
          09/12) extends the verb to UNASSIGNED rows: the placeholder opens
          the SAME full 'Chỉnh sửa điều phối' dialog (nhà xe, xe/biển số +
          tài xế, phân loại, cước/phí) instead of the old quick-assign modal,
          so a fresh assignment fills every field in one place. SIL-2142:
          completed rows click through too — no dead static text. A live
          issued trip routes through openEditor to the governed reassignment
          flow. */}
      <button
        type="button"
        className={`dispatch-assignment-cell__carrier dispatch-assignment-cell__carrier--action${unassigned ? ' is-placeholder' : ''}`}
        onClick={() => void openEditor()}
        aria-haspopup="dialog"
        aria-label={unassigned
          ? `Phân nhà xe · ${identity}`
          : tripAccepted
            ? `Đổi xe/biển số · ${carrierLabel} · ${identity}`
            : `Sửa điều phối · ${carrierLabel} · ${identity}`}
        title={unassigned
          ? `Bấm để phân nhà xe và điều phối (xe/biển số, tài xế, phân loại…) · ${identity}`
          : tripAccepted
            ? 'Lái xe đã nhận lệnh — chỉ đổi được xe/biển số'
            : canReassign
              ? 'Chuyến đã phát lệnh — sửa điều phối sẽ cập nhật luôn lệnh đang chạy'
              : `Bấm để phân nhà xe / sửa điều phối · ${identity}`}
      >
        {carrierLabel}
      </button>
      <div className="dispatch-assignment-cell__vehicle-group">
        {/* SIL-518 (owner 26/10): a row without a plate renders NO placeholder
            line — the "CUS sẽ bổ sung" italic filler is noise (the owner: the
            line below is EMPTY). K3.98 (SIL-932): when the carrier line itself
            already reads 'Chưa phân nhà xe' (any unassigned row, FB-151/
            SIL-1524), the plate line stays empty instead of printing the label
            twice. SIL-935 (KB §7.2.1 K7.20): an EXTERNAL carrier with no plate
            yet IS a named state — the 'Chờ bổ sung biển' chip sits where the
            plate line would. */}
        {currentPlate ? (
          <span className="dispatch-assignment-cell__plate">{currentPlate}</span>
        ) : row.dispatch.carrierType === 'OWN' && carrierName != null ? (
          <span className="dispatch-assignment-cell__plate is-placeholder">Chờ chọn xe</span>
        ) : row.dispatch.carrierType === 'EXTERNAL' && !currentPlate && issueStatus !== 'AWAITING_PLATE' ? (
          <WaitingPlateChip />
        ) : null}
        {currentPlate && (row.dispatch.assignedDriverName || row.dispatch.carrierType === 'OWN') && (
          <span className={`dispatch-assignment-cell__driver${row.dispatch.assignedDriverName ? '' : ' is-placeholder'}`} title={row.dispatch.assignedDriverName || undefined}>
            {row.dispatch.assignedDriverName || 'Chưa có tài xế'}
          </span>
        )}
        {/* QA 28/11 F-E — "show link status before a dispatcher selects five
            orders": the driver on the row owns no login account (drivers.userId
            null), the exact setup batch issue refuses 5/5 with the Quản trị
            người dùng message. The chip rides the driver line so the wall is
            visible BEFORE issue, and titles the fix surface. */}
        {row.dispatch.driverLinked === false && (
          <span
            className="dispatch-assignment-cell__driver-unlinked"
            title={row.dispatch.driverLinkMessage ?? 'Tài xế chưa được liên kết tài khoản đăng nhập — vào Quản trị người dùng để liên kết, nếu không lệnh sẽ không vào hộp thư của lái xe.'}
          >
            {row.dispatch.driverLinkLabel ?? 'Tài xế chưa liên kết'}
          </span>
        )}
        {/* FB-036 (card 201026135900): SĐT lái xe rides the plate·driver line
            of the Điều phối block — trip driver (or external contact) once
            issued, else the roster driver bound to the planned plate.
            QA 28/11 layout targets: the status chip shares this line
            (phone-row) instead of paying its own grid row — the row-height
            budget (≈64–72px) cannot fit carrier + 3 facts + a chip row. The
            chip wraps below the phone when the column is tight; with no
            phone it owns the line alone. */}
        {(row.dispatch.assignedDriverPhone || issueStatus !== 'UNASSIGNED') && (
          <div className="dispatch-assignment-cell__phone-row">
            {currentPlate && row.dispatch.assignedDriverPhone && (
              <span className="dispatch-assignment-cell__driver-phone" title={`SĐT lái xe: ${row.dispatch.assignedDriverPhone}`}>
                {row.dispatch.assignedDriverPhone}
              </span>
            )}
            <DispatchIssueStatusChip status={issueStatus} />
          </div>
        )}
      </div>
      {(row.lotFullyPlated && !currentPlate) && (
        <div className="dispatch-assignment-cell__actions">
          <span className="detailed-plan-grid__lot-flag">Đã phân xe</span>
        </div>
      )}

      <Modal
        isOpen={open}
        title={`Chỉnh sửa điều phối · ${identity}`}
        onClose={closeEditor}
        // SIL-520 (owner 26/10): the dialog uses the screen's empty side
        // space instead of pinning at 560px — at desktop widths the whole
        // form (the "Phát lệnh cho tài xế" fieldset + the footer included)
        // fits without vertical scrolling. The shared Modal forwards this
        // as --modal-max-w; its density band still caps at the viewport.
        maxWidth="min(1000px, calc(100vw - 96px))"
        footer={(
          <>
            <DisabledActionTip id={`dispatch-plan-cancel-${row.fulfillmentId ?? row.shipmentId}`} reason={cancelDisabledReason}>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => { if (saving || issuing) return; closeEditor(); }}
                aria-disabled={saving || issuing || undefined}
              >
                Hủy
              </button>
            </DisabledActionTip>
            <DisabledActionTip id={`dispatch-plan-save-${row.fulfillmentId ?? row.shipmentId}`} reason={saveDisabledReason}>
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => { if (saving || issuing) return; void save(); }}
                aria-disabled={saving || issuing || undefined}
              >
                <Save size={16} aria-hidden="true" />
                {saving ? 'Đang lưu…' : 'Lưu thay đổi'}
              </button>
            </DisabledActionTip>
            {showsIssueFlow && (
              <DisabledActionTip id={`dispatch-plan-issue-${row.fulfillmentId ?? row.shipmentId}`} reason={issueDisabledReason}>
                <button
                  type="button"
                  className="btn btn--primary dispatch-assignment-dialog__issue-btn"
                  onClick={() => { if (!canIssue || issuing || saving) return; void issue(); }}
                  aria-disabled={!canIssue || issuing || saving || undefined}
                  title={planDirty ? 'Lưu thay đổi điều phối trước khi phát lệnh' : undefined}
                >
                  {issuing ? 'Đang phát lệnh…' : 'Phát lệnh'}
                </button>
              </DisabledActionTip>
            )}
            {onCompleteExternalTrip != null && row.dispatch.carrierType === 'EXTERNAL' && row.dispatch.tripId != null && row.taskStatus === 'DISPATCHED' && (
              <DisabledActionTip id={`dispatch-plan-complete-${row.fulfillmentId ?? row.shipmentId}`} reason={completeDisabledReason}>
                <button
                  type="button"
                  className="btn btn--primary dispatch-assignment-dialog__complete-btn"
                  onClick={() => {
                    if (saving || issuing) return;
                    closeEditor();
                    onCompleteExternalTrip(row);
                  }}
                  aria-disabled={saving || issuing || undefined}
                >
                  Hoàn thành chuyến
                </button>
              </DisabledActionTip>
            )}
          </>
        )}
      >
        <form className="dispatch-assignment-dialog" noValidate aria-busy={saving} onSubmit={(event) => { event.preventDefault(); void save(); }}
          onKeyDown={(event) => {
            // FB-002 (cards 181026000027 + 171026215500): the "Lưu thay đổi"
            // button lives in the modal FOOTER, outside this form, and every
            // in-form button is type="button" — so the browser's implicit
            // submission never fires and Enter went dead in the dialog's
            // fields (the segmented datetime field included). The form answers
            // Enter itself, through the same save the footer button rides
            // (requestSubmit keeps the noValidate contract explicit). The
            // segmented datetime field lets a COMPLETE draft's Enter bubble
            // here and still swallows incomplete ones itself — never steal
            // a key the field already handled.
            if (event.defaultPrevented) return;
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || saving || issuing || saveDisabledReason) return;
            const target = event.target as HTMLElement;
            if (target.closest('[data-date-picker], .time-picker__popup, [data-time-picker-overlay]')) return;
            if (target.isContentEditable || target.tagName === 'SELECT' || target.tagName === 'BUTTON' || target.closest('.searchable-select, [role="listbox"], [role="option"], .dispatch-assignment-dialog__issue')) return;
            // Bare Enter in the note textarea inserts a newline; Ctrl/Cmd+Enter
            // saves — same law as the CUS quick-edit modal.
            if (target.tagName === 'TEXTAREA' && !event.ctrlKey && !event.metaKey) return;
            if (event.shiftKey) return;
            event.preventDefault();
            event.currentTarget.requestSubmit();
          }}>
          {/* Card 191026100010 (DV-B1-04) — dòng LCL đã ghép nhóm: dòng BKS
              nhóm + nút raise page-owned "Đổi BKS nhóm" dialog. Direct form
              child (không nằm trong __fields grid — grid đã chốt areas).
              Unwired = không render (cùng luật badge FB-095). */}
          <LclGroupTruckLine row={row} disabled={saving || issuing} onChange={onChangeGroupTruck} />
          <div className="dispatch-assignment-dialog__fields">
            <label htmlFor={`dispatch-carrier-${row.fulfillmentId}`} className="dispatch-assignment-dialog__carrier">
              <span>Nhà xe</span>
              <SearchableSelect
                id={`dispatch-carrier-${row.fulfillmentId}`}
                value={draft.carrierValue}
                onChange={updateCarrier}
                onSearchChange={setCarrierSearch}
                options={selectableCarrierOptions}
                placeholder={lclTruckExternalOnly ? 'Chọn Nhà xe (xe ngoài)' : 'Chọn nhà xe'}
                searchPlaceholder="Tìm nhà xe…"
                emptyMessage={loadingCarriers ? 'Đang tải…' : 'Không tìm thấy nhà xe phù hợp.'}
                disabled={saving || tripAccepted}
                required={carrierValueForRow(row) === ''}
                clearable={carrierValueForRow(row) !== '' && !tripAccepted}
                hasMore={carrierCursor != null}
                onLoadMore={loadMoreCarriers}
                loadingMore={loadingCarriers && carrierOptions.length > 0}
                size="sm"
              />
            </label>
            {tripAccepted && (
              <p className="dispatch-assignment-dialog__hint">
                Lái xe đã nhận lệnh — nhà vận tải và tài xế giữ nguyên, chỉ đổi được xe/biển số.
              </p>
            )}
            {lclTruckExternalOnly && (
              <p className="dispatch-assignment-dialog__hint" data-testid="lcl-truck-external-only-hint">
                Hàng lẻ xe tải 100% xe ngoài — chỉ chọn Nhà xe (xe ngoài), không dùng Đội xe nội bộ.
              </p>
            )}
            {carrierResetWarning && (
              <p className="dispatch-assignment-dialog__error" role="alert">{carrierResetWarning}</p>
            )}
            {carrierError ? (
              <p className="dispatch-assignment-dialog__error" role="status">
                Không tải được danh sách nhà xe.{' '}
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setFleetRetryNonce((n) => n + 1)}>
                  Thử lại
                </button>
              </p>
            ) : null}
            {/* Card 101026163010 follow-up: the quick-add button used to live
                INSIDE the <label>, so the label carried TWO labelable
                descendants and getByLabelText('Xe / biển số') resolved
                ambiguously (a <label> may label exactly one control). The
                block keeps the same grid area + head row; the label points at
                the select through htmlFor as before. */}
            <div className="dispatch-assignment-dialog__vehicle">
              <div className="dispatch-assignment-dialog__vehicle-head">
                <label htmlFor={`dispatch-vehicle-${row.fulfillmentId}`}>Xe / biển số</label>
                {/* Card 20261004_357 — quick-add registers a plate under the
                    selected external carrier (Xe ngoài API); card 101026043010
                    brings the SAME affordance to the internal fleet picker
                    (truck-catalog create, same dialog). */}
                {(selectedCarrier?.carrierType === 'OWN' || (selectedCarrier?.carrierType === 'EXTERNAL' && selectedCarrier.externalCarrierId != null)) && (
                  <button
                    type="button"
                    className="dispatch-assignment-dialog__quick-add"
                    onClick={(event) => {
                      event.preventDefault();
                      setQuickAddOpen(true);
                    }}
                    disabled={saving}
                  >
                    <Plus size={14} aria-hidden="true" />Thêm nhanh
                  </button>
                )}
              </div>
              <SearchableSelect
                id={`dispatch-vehicle-${row.fulfillmentId}`}
                value={draft.vehicleValue}
                onChange={(value) => {
                  // Explicit fleet carrier link wins over the generic internal
                  // default: picking a subcontracted tractor on a carrier-less
                  // row fills its owning nhà xe and rides as that carrier's
                  // plate. Unlinked trucks keep the OWN promotion (Option B)
                  // so save still passes its carrier check.
                  const truckId = value.startsWith(OWN_TRUCK_PREFIX) ? Number(value.slice(OWN_TRUCK_PREFIX.length)) : null;
                  const linkedCarrier = truckId != null ? truckCarrierLinksRef.current.get(truckId) : undefined;
                  setDraft((current) => {
                    if (truckId == null || current.carrierValue) {
                      return { ...current, vehicleValue: value };
                    }
                    return linkedCarrier
                      ? {
                        ...current,
                        vehicleValue: `${FREE_TEXT_PREFIX}${linkedCarrier.plate}`,
                        carrierValue: `${EXTERNAL_CARRIER_PREFIX}${linkedCarrier.carrierId}`,
                      }
                      : { ...current, vehicleValue: value, carrierValue: OWN_CARRIER_VALUE };
                  });
                  setError(null);
                  // KP-047: When a free-text plate is entered, resolve the
                  // carrier consistently — same result whether the user picks
                  // the truck from the dropdown or types its plate. First
                  // check the loaded vehicle options for a matching truck;
                  // only fall back to the API call when no local match exists.
                  if (value.startsWith(FREE_TEXT_PREFIX)) {
                    const typedPlate = value.slice(FREE_TEXT_PREFIX.length);
                    const typedKey = plateCompareKey(typedPlate);
                    const matchedOption = vehicleOptions.find((option) => {
                      if (!option.value.startsWith(OWN_TRUCK_PREFIX)) return false;
                      return plateCompareKey(option.label.split(' — ')[0]) === typedKey;
                    });
                    if (matchedOption) {
                      // Local match: promote to the truck option and set
                      // carrier (same path as picking from the dropdown).
                      const matchedTruckId = Number(matchedOption.value.slice(OWN_TRUCK_PREFIX.length));
                      const matchedLink = truckCarrierLinksRef.current.get(matchedTruckId);
                      setDraft((current) => {
                        if (current.carrierValue) return { ...current, vehicleValue: matchedOption.value };
                        return matchedLink
                          ? { ...current, vehicleValue: matchedOption.value, carrierValue: `${EXTERNAL_CARRIER_PREFIX}${matchedLink.carrierId}` }
                          : { ...current, vehicleValue: matchedOption.value, carrierValue: OWN_CARRIER_VALUE };
                      });
                    } else if (!draft.carrierValue) {
                      // No local match and no carrier selected: resolve via API.
                      api.get<{ carrierId: number | null }>(`/shipments/carrier-fleet-vehicles/resolve-carrier?plate=${encodeURIComponent(typedPlate)}`).then(({ carrierId }) => {
                        if (carrierId) {
                          setDraft((current) => ({
                            ...current,
                            carrierValue: current.carrierValue || `${EXTERNAL_CARRIER_PREFIX}${carrierId}`,
                          }));
                        }
                      }).catch(() => { /* best-effort */ });
                    }
                  }
                }}
                onSearchChange={setVehicleSearch}
                options={selectableVehicleOptions}
                placeholder={draftUsesOwnFleet || rowIsCarrierLess ? 'Chọn biển số xe' : 'Chọn hoặc nhập biển số'}
                searchPlaceholder="Tìm biển số xe…"
                emptyMessage={loadingVehicles ? 'Đang tải…' : 'Không tìm thấy xe phù hợp.'}
                disabled={saving || (!selectedCarrier && !rowIsCarrierLess)}
                clearable
                clearLabel="Bỏ gán biển số"
                hasMore={vehicleCursor != null}
                onLoadMore={loadMoreVehicles}
                loadingMore={loadingVehicles && vehicleOptions.length > 0}
                size="sm"
              />
              {/* SIL-1508 (DIS-09) — 'Tên/SĐT tài xế (nhà xe ngoài)' rides the
                  Nhà xe / Xe-biển số cluster (the DIS-10 pair) after issuance:
                  the 'Phát lệnh cho tài xế' fieldset has unmounted, and the
                  external order still needs its driver contact recordable —
                  same shared issueDraft the fieldset edits, never a second
                  source of truth. Locked with the carrier dimension once the
                  driver accepted (SIL-1236: 'tài xế giữ nguyên'). */}
              {showsPostIssueContact && (
                <>
                  <TextField
                    id={`dispatch-post-issue-driver-name-${row.fulfillmentId}`}
                    label="Tên tài xế (nhà xe ngoài)"
                    autoComplete="off"
                    value={issueDraft.externalDriverName}
                    onChange={(event) => { setIssueDraft((current) => ({ ...current, externalDriverName: event.target.value })); setIssueError(null); }}
                    disabled={saving || tripAccepted}
                  />
                  <TextField
                    id={`dispatch-post-issue-driver-phone-${row.fulfillmentId}`}
                    label="SĐT tài xế (nhà xe ngoài)"
                    autoComplete="off"
                    inputMode="tel"
                    value={issueDraft.externalDriverPhone}
                    onChange={(event) => { setIssueDraft((current) => ({ ...current, externalDriverPhone: event.target.value })); setIssueError(null); }}
                    disabled={saving || tripAccepted}
                  />
                </>
              )}
            </div>
            {vehicleError ? (
              <p className="dispatch-assignment-dialog__error" role="status">
                Không tải được danh sách xe.{' '}
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setFleetRetryNonce((n) => n + 1)}>
                  Thử lại
                </button>
              </p>
            ) : null}
            <DispatchClassificationField
              row={row}
              classification={draft.classification}
              operationalNotes={draft.operationalNotes}
              onChange={(next, nextNotes) => {
                setDraft((current) => ({ ...current, classification: next, operationalNotes: nextNotes }));
                setError(null);
              }}
              disabled={saving}
            />
            <NumberField
              id={`dispatch-revenue-${row.fulfillmentId}`}
              className="dispatch-assignment-dialog__money dispatch-assignment-dialog__revenue"
              label="Cước thu dự kiến"
              grouped
              autoComplete="off"
              controlSize="sm"
              /* SIL-1356 (K9.11) — the revenue twin of the SIL-931 cost law:
                 a stored 0 is "chưa định giá", never a price. When the seed
                 cannot fire (no class/customer/route/date — an unclassed LCL
                 lot, a REV member) the fake "0 đ" sat in the field; render
                 empty — the help/seed laws name the gap. Real money
                 (FCL 4.462.000₫, a seeded AUTO total) renders unchanged. */
              value={draft.plannedRevenue === 0 ? '' : draft.plannedRevenue}
              placeholder="—"
              suffix="₫"
              onChange={(n) => { setDraft((current) => ({ ...current, plannedRevenue: n })); setError(null); }}
              disabled={saving}
              helpText={freightPreview.data && !('readiness' in freightPreview.data)
                ? (freightPreview.data.source === 'MANUAL'
                  ? `Chưa có giá ký — ${freightPreview.data.formula}`
                  : 'Tự động theo bảng giá đã ký (cước gốc + phụ phí dầu).')
                : undefined}
            />
            <NumberField
              id={`dispatch-cost-${row.fulfillmentId}`}
              className="dispatch-assignment-dialog__money dispatch-assignment-dialog__cost"
              label="Cước trả dự kiến"
              grouped
              controlSize="sm"
              suffix="₫"
              /* SIL-796 FAIL 5079 (r21) — a stored 0 is "chưa định giá",
                 never a price (house law 04/11). The seed law clears it when
                 the nhà-xe board ask ANSWERS a miss, but when the ask cannot
                 fire at all (missing weight / size-class) the fake 0 sat in
                 the field. Render empty — the help text names the gap.
                 SIL-931 (KB §2.4.1 K2.98): the empty field ALSO drops
                 NumberField's default '0' placeholder — that placeholder
                 re-printed the fake "0 đ" QA filed (stored null, display 0).
                 '—' is the house no-value glyph, never a fabricated number. */
              value={draft.plannedCarrierCost === 0 ? '' : draft.plannedCarrierCost}
              placeholder="—"
              onChange={(n) => { setDraft((current) => ({ ...current, plannedCarrierCost: n })); setError(null); }}
              disabled={saving}
              helpText={carrierPrice.data?.matched === 'SUPPLIER'
                ? 'Theo bảng giá nhà xe (giá riêng của nhà xe).'
                : carrierPrice.data?.matched === 'GENERIC'
                  ? 'Theo bảng giá nhà xe (giá chung).'
                  /* SIL-1512 (LCL-04) — a bare empty field is not a dead dash:
                      when no signed carrier price answers, name WHEN the
                      number arrives (deferred determination after completion,
                      lead/follower split) instead of QA's unexplained
                      dash/0 ₫ pre-issue. */
                  : draft.plannedCarrierCost === '' && selectedCarrier?.carrierType === 'EXTERNAL'
                    ? 'Bỏ trống = giá trả tự xác định từ bảng giá nhà xe sau khi hoàn thành chuyến (phân bổ lead/follower theo cấu hình); nhập tay nếu muốn chốt trước.'
                    : 'Chưa có giá ký nhà xe — nhập tay hoặc để trống, không ghi 0.'}
            />
            {/* SIL-644 (id 749) — Trọng lượng (kg) of this row's container: the
                exact input the Phát lệnh price computation demands. FCL rows
                only (an LCL lot owns no container line); rides the same
                "Lưu thay đổi" as everything else through the container-line
                write. Locked once the order is issued (trip left CREATED) —
                disabled with the reason, value still readable. */}
            {row.shipmentContainerId != null && (
              <NumberField
                id={`dispatch-weight-${row.fulfillmentId}`}
                className="dispatch-assignment-dialog__money dispatch-assignment-dialog__weight"
                label="Trọng lượng"
                autoComplete="off"
                controlSize="sm"
                suffix="kg"
                value={draft.cargoWeight}
                onChange={(n) => { setDraft((current) => ({ ...current, cargoWeight: n })); setError(null); }}
                disabled={saving || !weightFieldOpen}
                helpText={weightFieldOpen
                  ? (storedCargoWeight === '' ? 'Trọng tải hàng theo booking — cần cho giá container khi Phát lệnh.' : undefined)
                  : 'Đã phát hành lệnh điều xe — trọng tải theo lệnh; hủy hoặc thay thế lệnh để sửa.'}
              />
            )}
            {/* SIL-473 (DIS-05 theo SIL-80) — Giờ điều vận: the run schedule
                the grid's time column displays, editable pre-issuance.
                id 712 (owner 30/10): this dialog carries exactly ONE datetime
                field — the Giờ trả hàng field (the SIL-80 addition) is gone;
                a stored return-time override stays untouched on every save.
                Always rendered (the SIL-473 regression was the field's
                absence); LCL lot rows own no container appointment — disabled
                with the reason, never a silent dead control. */}
            <DateTimeField
              id={`dispatch-plan-run-${row.fulfillmentId}`}
              className="dispatch-assignment-dialog__run-field"
              label="Giờ điều vận"
              value={draft.runAt}
              onChange={(next) => { setDraft((current) => ({ ...current, runAt: next })); setError(null); }}
              onCompletenessChange={(state) => { runCompletenessRef.current = state; }}
              disabled={saving || row.shipmentContainerId == null}
              hint={row.shipmentContainerId == null
                ? 'Lô hàng lẻ (LCL) không có lịch hẹn theo container — giờ chạy theo lịch của lô.'
                : undefined}
            />
          </div>
          <DispatchTaskTagEditor
            value={draft.operationalNotes}
            onChange={(next) => setDraft((current) => ({ ...current, operationalNotes: next }))}
            disabled={saving}
          />
          {error && <p className="dispatch-assignment-dialog__error" role="alert">{error}</p>}

          {showsIssueFlow && (
            <fieldset className="dispatch-assignment-dialog__issue" disabled={issuing}>
              <legend>Phát lệnh cho tài xế</legend>
              {planDirty || issueStatus === 'UNASSIGNED' ? (
                // K4.20 (SIL-956): an unassigned row has no driver to name yet —
                // the section states what unblocks it instead of the fields.
                <p className="dispatch-assignment-dialog__issue-hint">
                  {planDirty
                    ? 'Lưu thay đổi điều phối ở trên trước khi phát lệnh.'
                    : 'Chưa phân nhà xe — chọn nhà xe và lưu điều phối trước khi phát lệnh.'}
                </p>
              ) : (
                <IssueOrderFields
                  row={row}
                  ownTruck={ownTruck}
                  loadingOwnTruck={loadingOwnTruck}
                  trailerOptions={trailerOptions}
                  issueDraft={issueDraft}
                  setIssueDraft={setIssueDraft}
                  onFieldTouched={() => setIssueError(null)}
                />
              )}
              {issueError && <p className="dispatch-assignment-dialog__error" role="alert">{issueError}</p>}
            </fieldset>
          )}
        </form>
      </Modal>
      {overlapConfirmDialog}
      {issueConfirmDialog}
      {quickAddOpen && (selectedCarrier?.carrierType === 'OWN' || (selectedCarrier?.carrierType === 'EXTERNAL' && selectedCarrier.externalCarrierId != null)) && (
        <QuickAddVehicleDialog
          isOpen
          carrierId={selectedCarrier.carrierType === 'EXTERNAL' ? selectedCarrier.externalCarrierId ?? null : null}
          carrierName={quickAddCarrierName}
          onClose={() => setQuickAddOpen(false)}
          onCreated={handleVehicleCreated}
        />
      )}
    </div>
  );
}
