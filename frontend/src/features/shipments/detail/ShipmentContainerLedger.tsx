import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button as AriaButton } from 'react-aria-components';
import { CalendarOff, ChevronDown } from 'lucide-react';
import type {
  ShipmentCusContainerFlatRow,
  ShipmentCusWorkspaceContainerLine,
  ShipmentCusWorkspaceDetail,
} from '@tingting/shared';
import { useClickOutside } from '../../../hooks/useClickOutside';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { usePopoverPosition } from '../../../hooks/usePopoverPosition';
import { canCompleteExternalTrip, canUpdateExternalTripPlate, displayNote } from '../cus/cusUtils';
import { checkContainerNumber } from '../../../components/trip/container-instance-helpers';
import { StatusStrip } from '../../../components/shared/StatusStrip';
import { FloatingCellEditor } from '../../../components/FloatingCellEditor';
import { Badge, BadgeWithDot } from '../../../components/untitled-ui/base/badges/badges';
import { TextArea as UUITextArea } from '../../../components/untitled-ui/base/textarea/textarea';
import { SearchableSelect, SummaryRail } from '../../../design-system';
import { UuiSelectField } from '../../../design-system/forms/UuiSelectField';
import { USearchableField } from '../create/uui-fields';
import { NumberField } from '../../../design-system';
import { externalVendorPlateOptions } from '../external-plate-options';
import { normalizePlate } from '../../dispatch/detailed-plan/DispatchPlanCellValues';
import { listDispatchFleetResources, setLclLotRevClass, updateLclTruck } from '../../../api/dispatchPlanningClient';
import { useVehicleSizeClasses } from '../../../hooks/useCatalogQueries';
import { vehicleClassSectionedOptions } from '../../../lib/vehicle-class-options';
import { EditActions } from './ShipmentContainerEditActions';
import { ExternalTripCompleteAction } from './ExternalTripCompleteAction';
import { ScheduleEditorBody } from './ShipmentContainerScheduleEditor';
import { directionLabel, fallback, formatScheduleTime, lclClassificationLabel, lotScheduleInstantFor } from './shipment-container-ledger-utils';
import { ShipmentMissingFieldsSummary } from './ShipmentMissingFieldsSummary';
import { UnmergeRevGroupAction } from '../debit/UnmergeRevGroupAction';
import { ShipmentIdentityEditor } from './ShipmentIdentityEditor';
import { formatVietnamDateTimeInput, revOutputGroupLock } from '../../../lib/shipment-operations';
import type { TableSortState } from '../../../lib/table-sort';
import { SortHeader } from '../../../components/shared/SortHeader';
import { NameCell } from '../../../components/shared/NameCell';
import { formatCurrency, formatDateTimeShort, formatISODate, stripDecimalTrailingZeros } from '../../../lib/format';
import '../../../styles/table-sort.css';
import type { LedgerColumn } from '../../../lib/column-visibility';
import { modeLabelForTrigger, type ShipmentDetailEditMode } from './edit-mode';

export interface ActiveShipmentDetailEdit {
  row: ShipmentCusContainerFlatRow;
  detail: ShipmentCusWorkspaceDetail;
  line: ShipmentCusWorkspaceContainerLine;
  mode: ShipmentDetailEditMode;
  recoveryMessage?: string;
}

export interface ShipmentRouteDraft {
  routeId: number | null;
  liftSiteId: number | null;
  dropoffSiteId: number | null;
}

export interface ShipmentIdentityDraft {
  operationalSiteId?: number | null;
  factoryName: string | null;
  routeId: number | null;
  deliveryLocation: string | null;
}

export interface ShipmentDocumentsDraft {
  blNumber: string | null;
  bookingRef: string | null;
  tradeDirection: 'IMPORT' | 'EXPORT' | null;
  shippingLineName: string | null;
  /** Card 261013200312: this CONTAINER's tờ khai number — per-cont entry per
   *  the dev-lead ruling. Rides the container-line command on save, never the
   *  shipment PATCH. */
  declarationNumber: string | null;
  /** SIL-659 (id 766): this container's số cont as typed in the documents
   *  dialog — rides the SAME container-line command the THÔNG SỐ CONTAINER
   *  cell uses (normalize + in-lot duplicate + the SIL-653 identity bridge),
   *  never the shipment PATCH, so both entry points write one record. Omitted
   *  on lot-level rows: a container-less LCL lot owns no number. */
  containerNumber?: string | null;
}

/** Result of a documents save, reported to the hosting page so it can toast.
 *  `sync` is present only when the save carried a non-empty tờ khai update
 *  and the container-line command wrote the number onto at least one OTHER
 *  still-empty container of the lot in the same transaction (card
 *  171026122100 FB-109 — the save IS the auto-copy; there is no second
 *  fan-out call to fail after the fact, and a filled container is never
 *  overwritten). Absent on a clear, a single-container lot, a lot with no
 *  empty sibling, or an identical echo. */
export type ShipmentDocumentsSaveOutcome = {
  sync?: { written: number };
};

export interface ShipmentContainerDraft {
  containerNumber: string | null;
  containerTypeId: number | null;
  cargoWeightKg: string | null;
  cargoVolumeCbm: string | null;
}

export interface ShipmentVehicleDraft {
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId: number | null;
  externalCarrierVehicleId: number | null;
  plateNumber: string | null;
  newExternalCarrier: { name: string; plateNumber: string } | null;
  /** Explicit removal: an emptied plate alone is NOT a clear on EXTERNAL
   *  rows (the service falls back to the carrier vehicle's stored plate). */
  clearVehicle?: boolean;
  /** SIL-1508 (DIS-09) — 'Tên/SĐT tài xế (nhà xe ngoài)': external-vehicle
   *  drafts carry the pair; omitted = the save must not touch it (an OWN
   *  draft never names an external driver). */
  externalDriverName?: string | null;
  externalDriverPhone?: string | null;
}

export interface ShipmentScheduleDraft {
  transportDate: string | null;
  customerAppointmentAt: string | null;
}

export interface ShipmentNotesDraft {
  customerNotes: string | null;
  operationalNotes: string | null;
}

type DispatchStatus = ShipmentCusContainerFlatRow['dispatchStatus'];
 
export const DISPATCH_STATUS: Record<DispatchStatus, { label: string; color: 'warning' | 'brand' | 'blue' | 'indigo' | 'purple' | 'success' }> = {
  AWAITING_VEHICLE: { label: 'Chờ phân xe', color: 'warning' },
  PLANNED: { label: 'Đã điều xe', color: 'blue' },
  CREATED: { label: 'Đã tạo chuyến', color: 'indigo' },
  IN_TRANSIT: { label: 'Đang chạy', color: 'purple' },
  COMPLETED: { label: 'Hoàn thành', color: 'success' },
};

/* Row markers follow the status-signal contract: semantic tones only, mirroring
   the workboard's StatusStrip lane — the badge column carries the precise
   five-state label. */
const DISPATCH_STRIP_COLORS: Record<DispatchStatus, string> = {
  AWAITING_VEHICLE: 'var(--warning)',
  PLANNED: 'var(--info)',
  CREATED: 'var(--info)',
  IN_TRANSIT: 'var(--info)',
  COMPLETED: 'var(--success)',
};

/* ── Card 161026232339 (DEV SPEC Hàng lẻ §II.3.1) ─────────────────────────
 * A lot-level row (a container-less LCL lot) has no container line, so its
 * THÔNG SỐ CONTAINER and PHÂN XE cells carry the LOT's own billing facts:
 * the chosen cước classes and the two plates Điều vận bills under. Both
 * helpers answer from the row alone — the read model already resolved the
 * class CODES (one batched lookup per page), so no fetch happens here.
 */

/** Bit 1: "Lô hàng lẻ | Thu: Xe 3.5T | Trả: Xe 10T" — the settlement strip's
 *  exact line (DebitLotLclFacts), in the spec's Thu → Trả order. Only the
 *  classes the lot actually bills into appear; a lot with none keeps its own
 *  label rather than echoing a container-less string. `revCode` is the
 *  override-aware value (SIL-548: the in-cell cước-thu editor updates the
 *  display the moment its save lands, before the refetch). */
function lotSpecLine(row: ShipmentCusContainerFlatRow, revCode: string | null): string {
  // SIL-1526 follow-through: the settlement strip is the HÀNG LẺ lot's own
  // line. A container-less lot classified SINGLE/COMBINED (the shared
  // lotRowClassificationFallback: FCL/null → SINGLE, ghép → COMBINED) is not
  // hàng lẻ — it keeps a neutral lot identity, never "Lô hàng lẻ", and the
  // Thu/Trả truck classes stay LCL-only.
  if (row.classification !== 'LCL') {
    return row.billOrBookNumber ? `lô ${row.billOrBookNumber}` : 'lô hàng';
  }
  const parts = ['Lô hàng lẻ'];
  if (revCode) parts.push(`Thu: Xe ${revCode}`);
  if (row.costVehicleClassCode) parts.push(`Trả: Xe ${row.costVehicleClassCode}`);
  return parts.join(' | ');
}

/** SIL-503: what the edit chrome calls the row — the container number, or for
 *  a container-less LCL lot the lot itself (its Bill/Booking; a lot without
 *  one stays "Lô hàng lẻ"). The editor heading and the cell-trigger's
 *  announced purpose must never call a lot a "container số N". */
function rowSubjectFor(row: ShipmentCusContainerFlatRow): string {
  if (row.containerNumber) return row.containerNumber;
  if (row.isLotLevel) {
    if (row.billOrBookNumber) return `lô ${row.billOrBookNumber}`;
    // SIL-1526 follow-through: "hàng lẻ" is the LCL reading only — a
    // container-less SINGLE/COMBINED lot stays neutral "lô hàng".
    return row.classification === 'LCL' ? 'lô hàng lẻ' : 'lô hàng';
  }
  return `container số ${row.ordinal}`;
}

/** Bill/Booking · Nhập/Xuất · Hãng tàu are view-only and copyable: the
 *  documents editor behind Số tờ khai already edits them. The class is the
 *  one marker both halves read — the row's lot-editor click guard here and
 *  the text cursor + selection law in ShipmentContainersPage.css. */
const COPYABLE_CELL_SELECTOR = '.shipment-container-ledger__cell--copyable';

/**
 * SIL-631 (owner 28/10, GLOBAL) — the floating host for the ledger's in-cell
 * quick editors (BKS Ảo/Thực, cước thu khách). The trigger stays mounted
 * (dimmed, inert) while the editor card floats OUTSIDE the row through a body
 * portal, so the cell/`__multiline` rail can never clip the editor — the same
 * law as the shared FloatingCellEditor, on the bare-chrome variant (the
 * `.shipment-container-ledger__inline-editor` card owns its own surface).
 */
function InlineEditHost({ editing, label, trigger, editor }: {
  editing: boolean;
  label: string;
  trigger: ReactNode;
  editor: ReactNode;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  return (
    <span
      className={`shipment-container-ledger__inline-edit-host${editing ? ' is-editing' : ''}`}
      ref={anchorRef}
    >
      {trigger}
      {editing && (
        <FloatingCellEditor anchorRef={anchorRef} label={label} minWidth={420} className="floating-cell-editor--bare">
          {editor}
        </FloatingCellEditor>
      )}
    </span>
  );
}

/**
 * SIL-548 (spec 23/10 §4.1) — the lot's per-lot CƯỚC THU KHÁCH editor body,
 * mounted in the THÔNG SỐ CONTAINER cell ONLY while open (the plate editors'
 * in-cell pattern). Fetches the vehicle_size_classes catalog itself (the same
 * `useVehicleSizeClasses` source the settlement strip's DebitLotLclFacts and
 * the merge popup read) so the board at large never pays for the fetch — a
 * react-query dedupe makes repeat opens cheap. Saves through the SAME
 * `/shipments/lcl/rev-class` endpoint; a lot inside a CUS rev group keeps the
 * group's outputs — every field disables (SIL-621: with NO guidance text, the
 * server refuses the same way). A saved class reports (base, savedCode) upward
 * so the cell's spec line reflects it immediately (the override law).
 */
function LotRevFactsEditor({ row, initialClassCode, initialPrice, onClose, onRevSaved }: {
  row: ShipmentCusContainerFlatRow;
  /** Override-aware saved facts (the parent's self-healing map) — the editor
   *  ALWAYS seeds from the LATEST saved values (QA id 615 round 3: a reopen
   *  showed the pre-save class and a blank price), never a stale cache. */
  initialClassCode: string | null;
  initialPrice: number | '';
  onClose: () => void;
  onRevSaved: (saved: {
    classBase: string;
    classSaved: string;
    priceBase: number | '';
    priceSaved: number | '';
  }) => void;
}) {
  const vehicleClasses = useVehicleSizeClasses();
  const sortedClasses = useMemo(
    () => [...(vehicleClasses.data ?? [])].filter((vc) => !vc.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder),
    [vehicleClasses.data],
  );
  // Reopens on the lot's stored class by matching the catalog's code (the
  // wire carries the CODE, never the id — DebitLotLclFacts's law).
  const currentClassId = useMemo(() => {
    const current = sortedClasses.find((vc) => vc.code === (initialClassCode?.trim() ?? ''));
    return current ? String(current.id) : '';
  }, [sortedClasses, initialClassCode]);
  const [revClassId, setRevClassId] = useState(currentClassId);
  // Spec 23/10 §4.1 field 2 — the SAVED negotiated override prefills the
  // field on reopen (QA id 615 round 3); a typed price is that override
  // (blank = auto-trace bảng giá).
  const [revPrice, setRevPrice] = useState<number | ''>(initialPrice);
  const [revSaving, setRevSaving] = useState(false);
  const [revError, setRevError] = useState<string | null>(null);

  useEffect(() => {
    setRevClassId(currentClassId);
  }, [row.shipmentId, currentClassId]);
  useEffect(() => {
    setRevPrice(initialPrice);
  }, [row.shipmentId, initialPrice]);

  const groupLock = revOutputGroupLock(row);
  const classDirty = revClassId !== '' && revClassId !== currentClassId;
  const priceDirty = revPrice !== initialPrice;
  // "Bỏ trống = tự tra": clearing a SAVED override arms the save only when a
  // class exists to re-trace from — without one the wire (which needs one of
  // the two outputs) has nothing to say, so that clear cannot arm.
  const clearToAuto = priceDirty && revPrice === '' && currentClassId !== '';
  const revOutputDirty = classDirty || (priceDirty && revPrice !== '') || clearToAuto;

  async function save() {
    const selected = sortedClasses.find((vc) => String(vc.id) === revClassId);
    if (classDirty && !selected) {
      setRevError('Chọn loại xe tính cước thu khách');
      return;
    }
    setRevSaving(true);
    setRevError(null);
    try {
      const result = await setLclLotRevClass({
        shipmentId: row.shipmentId,
        ...(classDirty && selected ? { vehicleSizeClassId: selected.id } : {}),
        ...(revPrice !== '' ? { freightRevenue: revPrice } : {}),
        // "Bỏ trống = tự tra": a cleared override re-traces the CURRENT
        // class' lane price — re-picking the stored class is the auto-trace
        // command the wire can express (it needs one of the two outputs).
        ...(clearToAuto && !classDirty ? { vehicleSizeClassId: Number(currentClassId) } : {}),
      });
      onRevSaved({
        classBase: row.revVehicleClassCode?.trim() ?? '',
        classSaved: result.vehicleClassCode ?? '',
        priceBase: row.revFreightManual ?? '',
        priceSaved: result.freightManual == null ? '' : Number(result.freightManual),
      });
      onClose();
    } catch (err) {
      setRevError(err instanceof Error ? err.message : 'Lưu cước thu khách thất bại');
    } finally {
      setRevSaving(false);
    }
  }

  return (
    <div className="shipment-container-ledger__inline-editor">
      <div className="shipment-container-ledger__editor-grid">
        {/* SIL-621 (owner 30/10): the popup carries NO guidance text — the
            group-lock hint and the long auto-trace helpText are gone; the
            placeholder («Bỏ trống = tự tra bảng giá») is the only trace of
            the auto-trace law. A grouped lot still locks every field. */}
        <USearchableField
          label="Loại xe tính cước thu khách"
          value={revClassId}
          onChange={setRevClassId}
          options={vehicleClassSectionedOptions(sortedClasses)}
          placeholder="Chọn loại xe (trọng tải / cont)"
          searchable
          disabled={revSaving || groupLock.locked}
        />
        <NumberField
          label="Giá cước thu khách (₫)"
          value={revPrice}
          onChange={setRevPrice}
          grouped
          min={0}
          placeholder="Bỏ trống = tự tra bảng giá"
          disabled={revSaving || groupLock.locked}
        />
      </div>
      <div className="shipment-container-ledger__editor-footer">
        {revError && <span className="shipment-container-ledger__edit-error" role="alert">{revError}</span>}
        <EditActions
          saving={revSaving}
          saveDisabled={revSaving || groupLock.locked || !revOutputDirty}
          label="cước thu khách"
          onCancel={onClose}
          onSave={() => void save()}
        />
      </div>
    </div>
  );
}

function InlineEditor({
  id,
  edit,
  variant,
  onCancel,
  onSaveRoute,
  onSaveVehicle,
  onSaveSchedule,
  onSaveNotes,
  onSaveIdentity,
  onSaveDocuments,
  onSaveContainer,
  onCopyDeclaration,
  routeOptions,
}: {
  id: string;
  edit: ActiveShipmentDetailEdit;
  /** Card 20261009_3: `sheet` docks the editor to the viewport bottom on
   *  phones (≤640px) — same element, same chrome, only the geometry moves. */
  variant?: 'sheet';
  onCancel: () => void;
  onSaveRoute: (line: ShipmentCusWorkspaceContainerLine, draft: ShipmentRouteDraft) => Promise<void>;
  onSaveVehicle: (line: ShipmentCusWorkspaceContainerLine, draft: ShipmentVehicleDraft) => Promise<void>;
  onSaveSchedule: (line: ShipmentCusWorkspaceContainerLine, row: ShipmentCusContainerFlatRow, draft: ShipmentScheduleDraft) => Promise<void>;
  onSaveNotes: (row: ShipmentCusContainerFlatRow, draft: ShipmentNotesDraft) => Promise<void>;
  onSaveIdentity: (row: ShipmentCusContainerFlatRow, draft: ShipmentIdentityDraft) => Promise<void>;
  onSaveDocuments: (row: ShipmentCusContainerFlatRow, draft: ShipmentDocumentsDraft) => Promise<ShipmentDocumentsSaveOutcome | void>;
  onSaveContainer: (line: ShipmentCusWorkspaceContainerLine, draft: ShipmentContainerDraft) => Promise<void>;
  /** Card 261013200312: copy this row's tờ khai number onto the lot's
   *  still-empty containers — returns how many containers were written. */
  onCopyDeclaration: (row: ShipmentCusContainerFlatRow) => Promise<number>;
  routeOptions: Array<{ value: string; label: string; searchText?: string }>;
}) {
  const { detail, line, mode, row } = edit;
  // 2026-09-10: the container/route edit approval flow (REQUEST mode +
  // "gửi yêu cầu để Điều vận xem xét") is removed — edits save directly.
  const [liftSiteId, setLiftSiteId] = useState(line.liftSiteId ? String(line.liftSiteId) : '');
  const [dropoffSiteId, setDropoffSiteId] = useState(line.dropoffSiteId ? String(line.dropoffSiteId) : '');
  const [containerRouteId, setContainerRouteId] = useState(line.routeId ? String(line.routeId) : '');
  const initialCarrier = line.carrierType === 'OWN'
    ? 'OWN'
    : line.externalCarrierId ? String(line.externalCarrierId) : '';
  const [carrierId, setCarrierId] = useState(initialCarrier);
  const [newCarrierName, setNewCarrierName] = useState('');
  const [plateNumber, setPlateNumber] = useState(line.plateNumber ?? '');
  // SIL-1508 (DIS-09) — 'Tên/SĐT tài xế (nhà xe ngoài)': seeded from the
  // line's contact readback, so save + reopen keeps the stored pair beside
  // the plate (the same round-trip law as the dispatch plan editor).
  const [externalDriverName, setExternalDriverName] = useState(line.externalDriverName ?? '');
  const [externalDriverPhone, setExternalDriverPhone] = useState(line.externalDriverPhone ?? '');
  // 20260916_6: an explicit clear action — an emptied plate alone is NOT a
  // clear on EXTERNAL rows (the service falls back to the carrier vehicle's
  // stored plate), so the save must carry the clearVehicle flag.
  const [clearVehicleRequested, setClearVehicleRequested] = useState(false);
  const appointmentInput = formatVietnamDateTimeInput(row.customerAppointmentAt);
  const [appointmentDate, setAppointmentDate] = useState(appointmentInput?.slice(0, 10) ?? '');
  const [scheduleTime, setScheduleTime] = useState(formatScheduleTime(row) ?? '');
  // Non-FCL transport date (shipments.expectedDeliveryDate) — the lot-level
  // schedule field the schedule editor also owns; FCL never edits it (its
  // transport date derives from the container appointments).
  const [transportDate, setTransportDate] = useState(row.transportDate ?? '');
  const [customerNotes, setCustomerNotes] = useState(row.customerNotes ?? '');
  const [operationalNotes, setOperationalNotes] = useState(row.operationalNotes ?? '');
  const [factoryName, setFactoryName] = useState(detail.summary.raw.factoryName ?? '');
  const [operationalSiteId, setOperationalSiteId] = useState(line.operationalSiteId ? String(line.operationalSiteId) : '');
  const [routeId, setRouteId] = useState(detail.summary.raw.routeId ? String(detail.summary.raw.routeId) : '');
  const [deliveryLocation, setDeliveryLocation] = useState(detail.summary.raw.deliveryLocation ?? '');
  const [blNumber, setBlNumber] = useState(detail.summary.raw.blNumber ?? '');
  const [bookingRef, setBookingRef] = useState(detail.summary.raw.bookingRef ?? '');
  const [tradeDirection, setTradeDirection] = useState(detail.summary.raw.tradeDirection ?? '');
  const [shippingLineName, setShippingLineName] = useState(detail.summary.raw.shippingLineName ?? '');
  // Card 261013200312: THIS container's tờ khai (per-cont entry; the flat row
  // carries the container's own number). The version-keyed remount reseeds
  // after a conflict recovery.
  const [declarationNumber, setDeclarationNumber] = useState(row.declarationNumber ?? '');
  const declarationAccess = detail.summary.fieldAccess.declarationNumber;
  // Copy affordance targets: siblings of the same lot still without a number.
  const emptyDeclarationSiblingCount = detail.containers.filter((candidate) => (
    candidate.id !== line.id && !(candidate.declarationNumber ?? '').trim()
  )).length;
  const [copyingDeclaration, setCopyingDeclaration] = useState(false);
  const [containerNumber, setContainerNumber] = useState(line.raw.containerNumber ?? '');
  // SIL-1415 (id 1856 — CUS-04): paired-field Tab hand-off handle for the
  // Loại container combobox (card 20261002_272). QA-R13-FIVE dead-ended on a
  // click-only SearchableSelect here — typing surfaced nothing; the field is
  // the type-to-open combobox now (openOnType 20260921_1).
  const typeOpenApi = useRef<{ open: () => void } | null>(null);
  // Card 261022095235b: live ISO 6346 pre-check for the số cont editor — the
  // same shared hint + one-tap correction the drawer's add row shows.
  const containerNumberHint = checkContainerNumber(containerNumber);
  const [containerTypeId, setContainerTypeId] = useState(line.raw.containerTypeId ? String(line.raw.containerTypeId) : '');
  const [cargoWeightKg, setCargoWeightKg] = useState(stripDecimalTrailingZeros(line.raw.cargoWeightKg));
  const [cargoVolumeCbm, setCargoVolumeCbm] = useState(line.raw.cargoVolumeCbm ?? '');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    anchorRef.current = variant === 'sheet' ? null : editorRef.current?.parentElement ?? null;
  }, [variant]);
  const floatingAlign: 'start' | 'end' = mode === 'vehicle' || mode === 'notes' || mode === 'schedule' ? 'end' : 'start';
  const floatingCoords = usePopoverPosition(editorRef, anchorRef, variant !== 'sheet', 420, 320, floatingAlign);
  const floatingStyle: CSSProperties | undefined = floatingCoords
    ? ({
      '--led-editor-top': `${floatingCoords.top}px`,
      '--led-editor-left': `${floatingCoords.left}px`,
      ...(floatingCoords.maxHeight != null ? { '--led-editor-max-h': `${floatingCoords.maxHeight}px` } : {}),
    } as CSSProperties)
    : undefined;
  // Outside pointerdown / global Escape dismisses the editor, matching the CUS
  // appointment popover; paused while a portaled select popover (SearchableSelect
  // / UuiSelectField) is open so picking an option never cancels the draft.
  useClickOutside(editorRef, () => {
    if (!saving) onCancel();
  }, {
    escapeKey: true,
    ignoreSelector: '.searchable-select__popover, .searchable-select__backdrop, .react-aria-Popover, [data-time-picker-overlay], .time-picker__popup, [data-date-picker]',
  });
  const siteOptions = useMemo(() => detail.selectors.ports.map((port) => ({
    value: String(port.id), label: port.label, searchText: `${port.code ?? ''} ${port.name}`,
  })), [detail.selectors.ports]);
  const carrierOptions = useMemo(() => [
    { value: 'OWN', label: 'Đội xe SilverSea', searchText: 'đội xe nội bộ silversea' },
    ...detail.selectors.externalCarriers.map((carrier) => ({
      value: String(carrier.id), label: carrier.label, searchText: `${carrier.name} ${carrier.shortName ?? ''}`,
    })),
    { value: 'NEW_EXTERNAL', label: 'Nhập nhà xe mới', searchText: 'nhà xe mới' },
  ], [detail.selectors.externalCarriers]);
  // SIL-167: the plate list is scoped to the chosen nhà xe. OWN ("Đội xe
  // SilverSea") plates live in the trucks catalog behind the dispatch-fleet
  // TRUCK resource — the same source every dispatch plate picker uses
  // (AssignTruckGroupDialog / LclGroupTruckEditDialog / DispatchAllocationLclDialog).
  // The workspace selectors' carrierVehicles only carries external carriers'
  // fleets (carrier_fleet_vehicles), and Number('OWN') is NaN, so the old
  // selector-only filter could never surface a single own-fleet plate.
  const [ownFleetPlates, setOwnFleetPlates] = useState<Array<{ id: number; licensePlate: string }>>([]);
  const [ownFleetStatus, setOwnFleetStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  useEffect(() => {
    if (carrierId !== 'OWN' || mode !== 'vehicle') {
      setOwnFleetStatus('idle');
      return undefined;
    }
    let cancelled = false;
    setOwnFleetStatus('loading');
    listDispatchFleetResources('TRUCK', { limit: 50 })
      .then((response) => {
        if (cancelled) return;
        setOwnFleetPlates(response.items.map((truck) => ({ id: truck.id, licensePlate: truck.licensePlate })));
        setOwnFleetStatus('ready');
      })
      .catch(() => {
        // A failed load degrades to free text (the field allows custom
        // values); the empty-state hint below names the reason out loud.
        if (cancelled) return;
        setOwnFleetPlates([]);
        setOwnFleetStatus('error');
      });
    return () => { cancelled = true; };
  }, [carrierId, mode]);
  const vehicleOptions = useMemo(() => {
    if (carrierId === 'OWN') {
      return ownFleetPlates.map((truck) => ({ value: String(truck.id), label: truck.licensePlate, searchText: truck.licensePlate }));
    }
    const externalId = Number(carrierId);
    if (!Number.isFinite(externalId)) return [];
    return detail.selectors.carrierVehicles
      .filter((vehicle) => vehicle.carrierId === externalId)
      .map((vehicle) => ({ value: String(vehicle.id), label: vehicle.label, searchText: vehicle.licensePlate }));
  }, [carrierId, detail.selectors.carrierVehicles, ownFleetPlates]);
  // Card 20260925_6: on the new-external-vendor path the typed name selects
  // the quick-select source — plates already used with THAT vendor (matched
  // by name or short name), restored after 16fc0d89 dropped the field.
  const newVendorPlateOptions = useMemo(
    () => externalVendorPlateOptions(detail.selectors.externalCarriers, detail.selectors.carrierVehicles, newCarrierName),
    [detail.selectors.externalCarriers, detail.selectors.carrierVehicles, newCarrierName],
  );
  const matchedVehicle = detail.selectors.carrierVehicles.find((vehicle) => (
    vehicle.carrierId === Number(carrierId)
    && vehicle.licensePlate.localeCompare(plateNumber.trim(), 'vi', { sensitivity: 'base' }) === 0
  ));
  const appointmentScheduleDirty = appointmentDate !== (appointmentInput?.slice(0, 10) ?? '')
    || scheduleTime !== (formatScheduleTime(row) ?? '');
  const dirty = mode === 'identity'
    ? detail.summary.cargoMode === 'FCL'
      ? operationalSiteId !== (line.operationalSiteId ? String(line.operationalSiteId) : '')
      : factoryName.trim() !== (detail.summary.raw.factoryName ?? '')
      || routeId !== (detail.summary.raw.routeId ? String(detail.summary.raw.routeId) : '')
      || deliveryLocation.trim() !== (detail.summary.raw.deliveryLocation ?? '')
    : mode === 'documents'
      ? blNumber.trim() !== (detail.summary.raw.blNumber ?? '')
        || bookingRef.trim() !== (detail.summary.raw.bookingRef ?? '')
        || tradeDirection !== (detail.summary.raw.tradeDirection ?? '')
        || shippingLineName.trim() !== (detail.summary.raw.shippingLineName ?? '')
        || declarationNumber.trim() !== (row.declarationNumber ?? '').trim()
        // SIL-659: the Số cont field joins the dirty set on container rows —
        // the same raw comparison the container mode performs (an emptied
        // field IS a real change: it clears the number).
        || (!row.isLotLevel && containerNumber.trim() !== (line.raw.containerNumber ?? ''))
    : mode === 'container'
      ? containerNumber.trim() !== (line.raw.containerNumber ?? '')
        || containerTypeId !== (line.raw.containerTypeId ? String(line.raw.containerTypeId) : '')
        || cargoWeightKg.trim() !== (line.raw.cargoWeightKg ?? '')
        || cargoVolumeCbm.trim() !== (line.raw.cargoVolumeCbm ?? '')
    : mode === 'route'
    ? containerRouteId !== (line.routeId ? String(line.routeId) : '')
      || liftSiteId !== (line.liftSiteId ? String(line.liftSiteId) : '')
      || dropoffSiteId !== (line.dropoffSiteId ? String(line.dropoffSiteId) : '')
    : mode === 'vehicle'
      ? carrierId !== initialCarrier || plateNumber.trim() !== (line.plateNumber ?? '') || newCarrierName.trim() !== ''
        || externalDriverName.trim() !== (line.externalDriverName ?? '')
        || externalDriverPhone.trim() !== (line.externalDriverPhone ?? '')
    : mode === 'schedule'
        ? appointmentScheduleDirty || transportDate !== (row.transportDate ?? '')
        : customerNotes.trim() !== (row.customerNotes ?? '').trim()
          || operationalNotes.trim() !== (row.operationalNotes ?? '').trim();
  const modeLabel = mode === 'identity' ? 'khách hàng và lộ trình'
    : mode === 'documents' ? 'chứng từ và hãng tàu'
      : mode === 'container' ? 'thông số container'
        : mode === 'route' ? 'hành trình'
          : mode === 'vehicle' ? 'phân xe'
            : mode === 'schedule' ? 'lịch trình'
              : 'ghi chú';
  const label = `${modeLabel} ${rowSubjectFor(row)}`;

  // Focus silently on mount: the browser's focusing steps would otherwise
  // scroll the expanded editor (330–400px tall) fully into view and yank the
  // tapped cell away from the user's finger (report 2026-09-19). The editor
  // opens directly under the tapped cell, so its leading edge is already in
  // view; anything past the fold is reached by natural scrolling.
  useEffect(() => {
    editorRef.current?.focus({ preventScroll: true });
  }, []);

  const save = async () => {
    const invalidInput = Array.from(editorRef.current?.querySelectorAll<HTMLInputElement>('input') ?? [])
      .find((input) => !input.validity.valid);
    if (invalidInput) {
      setSaveError(invalidInput.validationMessage || 'Kiểm tra thông tin chưa hợp lệ trước khi lưu.');
      invalidInput.focus();
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (mode === 'identity') {
        await onSaveIdentity(row, {
          operationalSiteId: operationalSiteId ? Number(operationalSiteId) : null,
          factoryName: factoryName.trim() || null,
          routeId: routeId ? Number(routeId) : null,
          deliveryLocation: deliveryLocation.trim() || null,
        });
      } else if (mode === 'documents') {
        await onSaveDocuments(row, {
          blNumber: tradeDirection === 'EXPORT' ? null : blNumber.trim() || null,
          bookingRef: tradeDirection === 'IMPORT' ? null : bookingRef.trim() || null,
          tradeDirection: tradeDirection === 'IMPORT' || tradeDirection === 'EXPORT' ? tradeDirection : null,
          // SIL-1373 (CUS-12) — FCL-only carrier: an LCL documents save sends
          // the stored value back untouched (the field is hidden), so the
          // saved carrier can never be dropped by a round-trip (SIL-681's
          // data law), and never edited either (Folio ch.3/10 field rule).
          shippingLineName: detail.summary.cargoMode === 'FCL' ? (shippingLineName.trim() || null) : row.shippingLineName,
          declarationNumber: declarationNumber.trim() || null,
          // SIL-659: the dialog's Số cont rides the SAME container-line
          // command as the container cell — normalized the same way here
          // (trim + uppercase; null when cleared). A lot-level row omits the
          // field entirely: its documents save can never carry a number.
          containerNumber: row.isLotLevel ? undefined : containerNumber.trim().toUpperCase() || null,
        });
      } else if (mode === 'container') {
        await onSaveContainer(line, {
          containerNumber: containerNumber.trim().toUpperCase() || null,
          containerTypeId: containerTypeId ? Number(containerTypeId) : null,
          cargoWeightKg: cargoWeightKg.trim() || null,
          cargoVolumeCbm: cargoVolumeCbm.trim() || null,
        });
      } else if (mode === 'route') {
        await onSaveRoute(line, {
          routeId: containerRouteId ? Number(containerRouteId) : null,
          liftSiteId: liftSiteId ? Number(liftSiteId) : null,
          dropoffSiteId: dropoffSiteId ? Number(dropoffSiteId) : null,
        });
      } else if (mode === 'vehicle') {
        // SIL-1508 (DIS-09) — external drafts carry 'Tên/SĐT tài xế (nhà xe
        // ngoài)'; the wire builder drops an untouched pair (omit = unchanged).
        const externalContact = {
          externalDriverName: externalDriverName.trim() || null,
          externalDriverPhone: externalDriverPhone.trim() || null,
        };
        if (carrierId === 'OWN') {
          await onSaveVehicle(line, {
            carrierType: 'OWN',
            externalCarrierId: null,
            externalCarrierVehicleId: null,
            plateNumber: plateNumber.trim() || null,
            newExternalCarrier: null,
          });
          return;
        }
        if (carrierId === 'NEW_EXTERNAL' && (!newCarrierName.trim() || !plateNumber.trim())) {
          throw new Error('Nhập đủ tên nhà xe mới và biển số xe.');
        }
        if (!carrierId) throw new Error('Chọn nhà xe trước khi lưu.');
        if (clearVehicleRequested) {
          // The explicit clear beats any draft plate text: the user asked to
          // remove the assignment, so drop the vehicle selection too.
          await onSaveVehicle(line, {
            carrierType: 'EXTERNAL',
            externalCarrierId: carrierId === 'NEW_EXTERNAL' ? null : Number(carrierId),
            externalCarrierVehicleId: null,
            plateNumber: null,
            newExternalCarrier: null,
            clearVehicle: true,
            ...externalContact,
          });
          return;
        }
        await onSaveVehicle(line, {
          carrierType: 'EXTERNAL',
          externalCarrierId: carrierId === 'NEW_EXTERNAL' ? null : Number(carrierId),
          externalCarrierVehicleId: matchedVehicle?.id ?? null,
          plateNumber: plateNumber.trim() || null,
          newExternalCarrier: carrierId === 'NEW_EXTERNAL'
            ? { name: newCarrierName.trim(), plateNumber: plateNumber.trim() }
            : null,
          ...externalContact,
        });
      } else if (mode === 'schedule') {
        if (scheduleTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduleTime)) throw new Error('Nhập giờ từ 00:00 đến 23:59 (HH:mm).');
        if (scheduleTime && !appointmentDate) throw new Error('Chọn ngày đóng/trả trước khi nhập giờ.');
        if (appointmentDate && !scheduleTime) throw new Error('Vui lòng nhập đầy đủ cả Ngày và Giờ giao hàng.');
        await onSaveSchedule(line, row, {
          transportDate: transportDate || null,
          customerAppointmentAt: appointmentDate ? `${appointmentDate}T${scheduleTime || '12:00'}` : null,
        });
      } else {
        await onSaveNotes(row, {
          customerNotes: customerNotes.trim() || null,
          operationalNotes: operationalNotes.trim() || null,
        });
      }
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Không thể lưu thay đổi.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      id={id}
      ref={editorRef}
      className={`shipment-container-ledger__inline-editor${variant === 'sheet' ? ' shipment-container-ledger__inline-editor--sheet' : ''}${floatingCoords ? ' shipment-container-ledger__inline-editor--floating' : ''}`}
      style={floatingStyle}
      data-mode={mode}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if ((event.target as HTMLElement).closest('[data-date-picker], .time-picker__popup, [data-time-picker-overlay]')) return;
        if (event.key === 'Escape' && !saving) {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
          return;
        }
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || !dirty || saving) return;
        const target = event.target as HTMLElement;
        if (target.isContentEditable || target.tagName === 'SELECT' || target.tagName === 'BUTTON' || target.closest('.searchable-select, [role="listbox"], [role="option"]')) return;
        // Multiline notes: bare Enter inserts a newline; the modified
        // Enter combo (Ctrl+Enter / Cmd+Enter) is what saves instead.
        if (target.tagName === 'TEXTAREA' && !event.ctrlKey && !event.metaKey) return;
        if (event.shiftKey) return;
        event.preventDefault();
        void save();
      }}
    >
      {mode === 'schedule' ? (
        <ScheduleEditorBody
          row={row}
          appointmentDate={appointmentDate}
          scheduleTime={scheduleTime}
          saving={saving}
          canEdit={line.permissions.customerAppointmentEditable}
          onAppointmentDateChange={setAppointmentDate}
          onScheduleTimeChange={setScheduleTime}
          onClose={onCancel}
          cargoMode={detail.summary.cargoMode}
          transportDate={transportDate}
          canEditTransport={row.shipmentScheduleEditable}
          onTransportDateChange={setTransportDate}
        />
      ) : (
        <div className="shipment-container-ledger__editor-heading">
          <strong>Chỉnh sửa {modeLabel}</strong>
          {/* SIL-1526 follow-through: "Lô hàng lẻ" names an LCL lot only — a
              container-less SINGLE/COMBINED lot edits as neutral "Lô hàng". */}
          <span>{row.containerNumber || (row.isLotLevel ? (row.billOrBookNumber ? `Lô ${row.billOrBookNumber}` : (row.classification === 'LCL' ? 'Lô hàng lẻ' : 'Lô hàng')) : `Container số ${row.ordinal}`)}</span>
        </div>
      )}
      {mode === 'identity' && (
        <ShipmentIdentityEditor detail={detail} line={line} customerName={row.customerName} currentFactoryName={row.factoryName} saving={saving}
          factoryName={factoryName} setFactoryName={setFactoryName} operationalSiteId={operationalSiteId} setOperationalSiteId={setOperationalSiteId}
          routeId={routeId} setRouteId={setRouteId} deliveryLocation={deliveryLocation} setDeliveryLocation={setDeliveryLocation} routeOptions={routeOptions} />
      )}
      {mode === 'documents' && (
        <div className="shipment-container-ledger__editor-grid shipment-container-ledger__editor-grid--docs">
          {/* Card 171026122140 (FB-113): the operator asked for the four
              document fields in the order Số Bill/Số Booking → Số tờ khai →
              Nhập/Xuất → Hãng tàu, so the reference number now leads and the
              direction select moved below the declaration. */}
          {tradeDirection === 'IMPORT' && <label><span>Số Bill</span><input value={blNumber} onChange={(event) => setBlNumber(event.target.value)} maxLength={100} disabled={saving || detail.summary.fieldAccess.blNumber.mode === 'READ_ONLY'} /></label>}
          {tradeDirection === 'EXPORT' && <label><span>Số Booking</span><input value={bookingRef} onChange={(event) => setBookingRef(event.target.value)} maxLength={100} disabled={saving || detail.summary.fieldAccess.bookingRef.mode === 'READ_ONLY'} /></label>}
          {!tradeDirection && <small>Chọn Nhập hoặc Xuất trước khi cập nhật số chứng từ.</small>}
          {/* Card 261013200312 (dev-lead ruling): số tờ khai nhập theo TỪNG
              CONT — entered and edited right here, no tab-out to another
              surface. Entering the lot's FIRST declaration auto-copies it
              onto the still-empty siblings (tickets 141026201700 / FB-085 /
              131026200630), and the explicit copy button (the ruling's
              "(hoặc nút copy)" option) repeats the same one-call fan-out on
              demand; never overwrites, so divergence stays possible
              afterwards. Mirrors the reviewed appointment-copy affordance on
              the sibling CUS drawer. */}
          <label><span>Số tờ khai</span><input value={declarationNumber} onChange={(event) => setDeclarationNumber(event.target.value)} maxLength={50} disabled={saving || declarationAccess.mode === 'READ_ONLY'} title={declarationAccess.mode === 'READ_ONLY' ? declarationAccess.reason : undefined} /></label>
          {/* Review M2 (card 261013200312): the server copies the PERSISTED
              number, so the button only shows when the input still matches it
              — a retyped-but-unsaved value must never look copyable (the copy
              would silently fan out the old number). */}
          {declarationNumber.trim() === (row.declarationNumber ?? '').trim() && declarationNumber.trim() && emptyDeclarationSiblingCount > 0 && declarationAccess.mode !== 'READ_ONLY' && (
            <div className="shipment-container-ledger__declaration-copy">
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={saving || copyingDeclaration}
                onClick={() => {
                  setCopyingDeclaration(true);
                  void onCopyDeclaration(row).finally(() => setCopyingDeclaration(false));
                }}
              >
                {copyingDeclaration ? 'Đang copy…' : `Copy số tờ khai sang ${emptyDeclarationSiblingCount} cont chưa có số`}
              </button>
            </div>
          )}
          {/* SIL-661: the per-container persistence guidance line is gone —
              the 2-column dialog drops prose. The LCL variant (SIL-503) is a
              separate ruling and stays for lot-level rows only. */}
          {row.isLotLevel && <small>Số tờ khai lưu theo LÔ{row.classification === 'LCL' ? ' hàng lẻ' : ''} — nhập hoặc sửa số một lần cho cả lô.</small>}
          {/* Card 171026122140 (FB-113): positions 3 and 4 of the requested
              order. The direction select keeps its handler verbatim — it still
              owns the Bill-vs-Booking switch and clears the other side. */}
          <label><span>Nhập / Xuất</span><UuiSelectField
            label="Nhập / Xuất"
            hideLabel
            value={tradeDirection}
            onChange={(event) => {
              const direction = event.target.value;
              setTradeDirection(direction);
              if (direction === 'IMPORT') setBookingRef('');
              if (direction === 'EXPORT') setBlNumber('');
            }}
            disabled={saving || detail.summary.fieldAccess.tradeDirection.mode === 'READ_ONLY'}
            options={[
              { value: '', label: 'Chưa xác định' },
              { value: 'IMPORT', label: 'Nhập' },
              { value: 'EXPORT', label: 'Xuất' },
            ]}
          /></label>
          {detail.summary.cargoMode === 'FCL' && <label><span>Hãng tàu</span><input value={shippingLineName} onChange={(event) => setShippingLineName(event.target.value)} maxLength={255} disabled={saving || detail.summary.fieldAccess.shippingLineName.mode === 'READ_ONLY'} /></label>}
          {/* SIL-659 (id 766, DESIGN LOCK 02/11 — webchat consult, option C):
              the dialog gains the container's own SỐ CONT — LAST, after Hãng
              tàu, so the operator's FB-113 four-field order stays intact. It
              edits the SAME record as the THÔNG SỐ CONTAINER cell: same
              container-line command, same normalization, same SIL-653
              identity bridge — never a divergent number. The gate is the
              container cell's own fieldAccess (READ_ONLY keeps its reason on
              the disabled field); a container-less LCL lot row renders no
              field at all. */}
          {!row.isLotLevel && (
            <>
              <label><span>Số cont</span><input value={containerNumber} onChange={(event) => setContainerNumber(event.target.value.toUpperCase())} maxLength={20} disabled={saving || line.fieldAccess.containerNumber.mode === 'READ_ONLY'} title={line.fieldAccess.containerNumber.mode === 'READ_ONLY' ? line.fieldAccess.containerNumber.reason : undefined} /></label>
              {/* The SAME live ISO 6346 pre-check + one-tap correction the
                  container cell shows (card 261022095235b) — a mistyped number
                  must not dead-end at the server's 400. Informational only. */}
              {containerNumberHint.warning && (
                <div className="shipment-container-ledger__number-hint" role="note">
                  <span>{containerNumberHint.warning}</span>
                  {containerNumberHint.suggestion && (
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => setContainerNumber(containerNumberHint.suggestion!)}
                    >
                      Đổi thành {containerNumberHint.suggestion}
                    </button>
                  )}
                </div>
              )}
              {/* SIL-661: the «lưu theo từng container» guidance line is gone —
                  the field's sync contract lives in the save path (same
                  container-line command as the cell), not in dialog prose. */}
            </>
          )}
        </div>
      )}
      {mode === 'container' && (
        <div className="shipment-container-ledger__editor-grid">
          <label><span>Số container</span><input value={containerNumber} onChange={(event) => setContainerNumber(event.target.value.toUpperCase())} onKeyDown={(event) => {
            // SIL-1415 (CUS-04, card 20261002_272 hand-off): Tab rời Số
            // container mở menu Loại đúng một lần; gõ sau Tab lọc (20DC…).
            if (event.key === 'Tab' && !event.shiftKey) {
              window.setTimeout(() => typeOpenApi.current?.open(), 0);
            }
          }} maxLength={20} disabled={saving || line.fieldAccess.containerNumber.mode === 'READ_ONLY'} /></label>
          {/* Card 261022095235b: the SAME live ISO 6346 pre-check + one-tap
              correction the drawer's add row shows (card 191026100000) — a
              mistyped "đổi số cont" used to dead-end at the server's 400 with
              no way to fix the check digit. Informational only; the save
              still rides the server's strict gate. */}
          {containerNumberHint.warning && (
            <div className="shipment-container-ledger__number-hint" role="note">
              <span>{containerNumberHint.warning}</span>
              {containerNumberHint.suggestion && (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => setContainerNumber(containerNumberHint.suggestion!)}
                >
                  Đổi thành {containerNumberHint.suggestion}
                </button>
              )}
            </div>
          )}
          {/* SIL-1415 (id 1856 — CUS-04): type-to-open combobox (SIL-68
              contract, same primitive the create-form picker runs) — the old
              click-only SearchableSelect showed no suggestions when the
              operator typed after Tab (QA-R13-FIVE). Arrow Down + Enter
              commits a pick; click-to-open still works (openOnPress). */}
          <label><span>Loại container</span><USearchableField id={`shipment-detail-container-type-${line.id}`} label="Loại container" hideLabel openOnType openApiRef={typeOpenApi} value={containerTypeId} onChange={setContainerTypeId} options={detail.selectors.containerTypes.map((item) => ({ value: String(item.id), label: item.label, searchText: `${item.code} ${item.name}` }))} placeholder="Chọn loại container" disabled={saving || line.fieldAccess.containerTypeId.mode === 'READ_ONLY'} /></label>
          <label><span>Trọng lượng (kg)</span><div className="shipment-container-ledger__unit-row"><input type="number" aria-label="Trọng lượng (kg)" min="0" step="0.01" value={cargoWeightKg} onChange={(event) => setCargoWeightKg(event.target.value)} disabled={saving || line.fieldAccess.cargoWeightKg.mode === 'READ_ONLY'} /><span className="shipment-container-ledger__unit" aria-hidden="true">kg</span></div></label>
          <label><span>Thể tích (CBM)</span><input type="number" min="0" step="0.001" value={cargoVolumeCbm} onChange={(event) => setCargoVolumeCbm(event.target.value)} disabled={saving || line.fieldAccess.cargoVolumeCbm.mode === 'READ_ONLY'} /></label>
        </div>
      )}
      {mode === 'route' && (
        <div className="shipment-container-ledger__editor-grid">
          <label><span>Tuyến đường</span><SearchableSelect id={`shipment-detail-container-route-${line.id}`} value={containerRouteId} onChange={setContainerRouteId} options={routeOptions} placeholder="Chọn tuyến đường" searchPlaceholder="Tìm tuyến đường" disabled={saving || line.fieldAccess.routeId.mode === 'READ_ONLY'} /></label>
          <label><span>Cảng nâng</span><SearchableSelect id={`shipment-detail-lift-${line.id}`} value={liftSiteId} onChange={setLiftSiteId} options={siteOptions} placeholder="Chọn cảng nâng" searchPlaceholder="Tìm cảng nâng" disabled={saving || line.fieldAccess.liftSiteId.mode === 'READ_ONLY'} /></label>
          <label><span>Cảng hạ</span><SearchableSelect id={`shipment-detail-dropoff-${line.id}`} value={dropoffSiteId} onChange={setDropoffSiteId} options={siteOptions} placeholder="Chọn cảng hạ" searchPlaceholder="Tìm cảng hạ" disabled={saving || line.fieldAccess.dropoffSiteId.mode === 'READ_ONLY'} /></label>
        </div>
      )}
      {mode === 'vehicle' && (
        <div className="shipment-container-ledger__editor-grid">
          <label><span>Nhà xe</span><SearchableSelect id={`shipment-detail-carrier-${line.id}`} value={carrierId} onChange={(value) => { setCarrierId(value); setPlateNumber(''); }} options={carrierOptions} placeholder="Chọn nhà xe" searchPlaceholder="Tìm nhà xe" disabled={saving || !line.permissions.carrierEditable} /></label>
          {carrierId === 'NEW_EXTERNAL' && <label><span>Tên nhà xe mới</span><input value={newCarrierName} onChange={(event) => setNewCarrierName(event.target.value)} maxLength={255} disabled={saving} /></label>}
          {carrierId && carrierId !== 'NEW_EXTERNAL' && <label><span>Biển số xe</span><USearchableField id={`shipment-detail-vehicle-${line.id}`} label="Biển số xe" hideLabel value={plateNumber} onChange={(plate) => setPlateNumber(plate.toUpperCase())} onCustomValue={(text) => setPlateNumber(text.toUpperCase().slice(0, 20))} options={vehicleOptions.map((vehicle) => ({ value: vehicle.label, label: vehicle.label, searchText: vehicle.searchText }))} placeholder="Chọn hoặc nhập biển số" disabled={saving || !line.permissions.plateEditable} allowsCustomValue searchable /></label>}
          {/* SIL-167: a silent blank dropdown is a dead end — when the chosen
              nhà xe has no plates to offer, say WHY under the field (AC2) and
              point at the free-text escape the field already allows. */}
          {carrierId && carrierId !== 'NEW_EXTERNAL' && vehicleOptions.length === 0 && (
            <small className="shipment-container-ledger__plate-empty-hint" data-testid="plate-options-empty-hint">
              {carrierId === 'OWN'
                ? ownFleetStatus === 'loading'
                  ? 'Đang tải danh sách xe nội bộ…'
                  : ownFleetStatus === 'error'
                    ? 'Không tải được danh sách xe nội bộ — gõ trực tiếp để nhập biển số kế hoạch.'
                    : 'Chưa có xe nào trong đội xe nội bộ — gõ trực tiếp để nhập biển số kế hoạch.'
                : 'Nhà xe này chưa có biển số trong danh mục — gõ trực tiếp để nhập biển số kế hoạch.'}
            </small>
          )}
          {carrierId === 'NEW_EXTERNAL' && <label><span>Biển số xe</span><USearchableField id={`shipment-detail-vehicle-new-${line.id}`} label="Biển số xe" hideLabel value={plateNumber} onChange={(plate) => setPlateNumber(plate.toUpperCase())} onCustomValue={(text) => setPlateNumber(text.toUpperCase().slice(0, 20))} options={newVendorPlateOptions} placeholder="Chọn hoặc nhập biển số" disabled={saving || !line.permissions.plateEditable} allowsCustomValue searchable /></label>}
          {carrierId && carrierId !== 'NEW_EXTERNAL' && line.plateNumber && line.permissions.plateEditable && (
            <small className="shipment-container-ledger__plate-clear">
              <button type="button" disabled={saving} onClick={() => { setPlateNumber(''); setClearVehicleRequested(true); }}>Xóa biển số</button>
            </small>
          )}
          {/* SIL-1508 (DIS-09) — 'Tên/SĐT tài xế (nhà xe ngoài)' in the SAME
              vehicle cluster (external picks incl. the inline new vendor):
              the pair records the carrier's driver beside the plate and
              persists through this editor's save into the plan PATCH's
              contact stores. Gated exactly like the carrier/plate pair —
              whoever may update the carrier/plate may update the contact. */}
          {carrierId !== 'OWN' && carrierId && (
            <>
              <label><span>Tên tài xế (nhà xe ngoài)</span><input value={externalDriverName} onChange={(event) => setExternalDriverName(event.target.value)} maxLength={100} autoComplete="off" disabled={saving || (!line.permissions.carrierEditable && !line.permissions.plateEditable)} /></label>
              <label><span>SĐT tài xế (nhà xe ngoài)</span><input value={externalDriverPhone} onChange={(event) => setExternalDriverPhone(event.target.value)} maxLength={20} inputMode="tel" autoComplete="off" disabled={saving || (!line.permissions.carrierEditable && !line.permissions.plateEditable)} /></label>
            </>
          )}
          {carrierId === 'OWN' && <small data-testid="plate-plan-note">Biển số ở đây là kế hoạch; lệnh điều xe là nguồn xác nhận cuối.</small>}
          {carrierId !== 'OWN' && carrierId && <small>Biển số ở đây là kế hoạch; lệnh điều xe là nguồn xác nhận cuối.</small>}
        </div>
      )}
      {mode === 'notes' && (
        <div className="shipment-container-ledger__editor-grid">
          <UUITextArea label="Ghi chú cho khách hàng" size="sm" rows={2} maxLength={2000} value={customerNotes} onChange={setCustomerNotes} isDisabled={saving} />
          <UUITextArea label="Ghi chú cho lái xe" size="sm" rows={2} maxLength={2000} value={operationalNotes} onChange={setOperationalNotes} isDisabled={saving} />
          <small>Thay đổi áp dụng cho toàn bộ container trong lô hàng này.</small>
        </div>
      )}
      <div className="shipment-container-ledger__editor-footer">
        {mode === 'schedule' ? (
          (appointmentDate || scheduleTime) ? (
            <button
              type="button"
              className="shipment-container-ledger__schedule-clear"
              onClick={() => {
                setAppointmentDate('');
                setScheduleTime('');
              }}
              title="Xóa giờ hẹn đã chọn, nhấn Lưu để áp dụng"
            >
              Xóa hẹn
            </button>
          ) : <span aria-hidden="true" />
        ) : (
          <span className="shipment-container-ledger__keyboard-hint">Enter để lưu · Esc để hủy</span>
        )}
        <EditActions saving={saving} saveDisabled={!dirty || (mode === 'schedule' && appointmentScheduleDirty && ((!!appointmentDate && !scheduleTime) || (!appointmentDate && !!scheduleTime)))} label={label} onSave={() => void save()} onCancel={onCancel} />
      </div>
      {edit.recoveryMessage && <span className="shipment-container-ledger__recovery" role="status">{edit.recoveryMessage}</span>}
      {saveError && <span className="shipment-container-ledger__edit-error" role="alert">{saveError}</span>}
    </div>
  );
}

/**
 * SIL-945/SIL-1149 — one freight cell, KB §3.1.7's two-line shape: the amount
 * on top, money always grouped with the ₫ unit ("3.952.000 ₫" — SIL-1285,
 * the house money law), '—' = chưa xác định, never a fabricated 0; the
 * "Số hóa đơn" line
 * below — one line per invoice attached to the fees behind the cell, and a
 * ghost '—' when the fee carries none (SIL-1257 retired SIL-870's 'X' mark —
 * QA read the X as a leaked placeholder, not a convention), so every
 * component cell prints its two lines. The Tổng cước cell is not a "cột thành
 * phần" — it renders amount-only (`total`).
 */
function FreightMoneyCell({ amount, invoices, total }: { amount: string | null; invoices?: readonly string[]; total?: boolean }) {
  const invoiceList = (invoices ?? []).filter((invoice) => invoice.trim() !== '');
  return (
    <div className="shipment-container-ledger__money">
      <strong className="money shipment-container-ledger__money-amount">{formatCurrency(amount, { empty: '—' })}</strong>
      {!total && amount != null && (invoiceList.length > 0 ? invoiceList.map((invoice) => (
        <span key={invoice} className="shipment-container-ledger__money-invoice">Số hóa đơn: {invoice}</span>
      )) : (
        <span className="shipment-container-ledger__money-invoice">Số hóa đơn: —</span>
      ))}
    </div>
  );
}

/**
 * The ledger's columns in table order (card 20260928_193). The ledger owns the
 * keys because it owns the cells they name; the page reads this list to build the
 * picker, so the two can never disagree about what exists.
 *
 * Pins follow card 20260917_4's own contract — the THREE identity columns
 * (khách hàng, chứng từ, thông số container) cannot hide, because a container row
 * scrolled out of its own context is unreadable. `notes` carries the same
 * auto-hide rule as the workboard: hidden by default only while every rendered
 * row's note cell is empty.
 */
export const LEDGER_COLUMNS: readonly LedgerColumn[] = [
  { key: 'customer', label: 'Khách hàng & lộ trình', pinned: true },
  { key: 'documents', label: 'Chứng từ & hãng tàu', pinned: true },
  { key: 'container', label: 'Thông số container', pinned: true },
  { key: 'route', label: 'Nâng / hạ' },
  { key: 'schedule', label: 'Lịch trình' },
  { key: 'vehicle', label: 'Phân xe' },
  // SIL-945 (KB Ch.3 §3.1.7 / Ch.10 §10.1.4) — the three freight column
  // groups. Each key owns FOUR physical columns (one band row per group);
  // the picker toggles a whole group, the cells stay read-only money.
  { key: 'outboundFreight', label: 'Cước đầu ra' },
  { key: 'inboundFreight', label: 'Cước đầu vào' },
  { key: 'chiHo', label: 'Phí chi hộ' },
  { key: 'notes', label: 'Ghi chú', defaultHidden: true },
  { key: 'status', label: 'Trạng thái' },
];

/**
 * SIL-872 (hotfix CR-009.1 4.1) — the customer's chốt column FLOORS (px), the
 * single TSX mirror of the `--led-w-*` min-width floors in
 * ShipmentContainersPage.css (both sides pinned by
 * ShipmentContainersPage.styles.test.ts — change them together). The P2 QA
 * round widened the identifier tracks (+23 Bill/Booking, +23 Số tờ khai,
 * +15 Phân xe), so the ten spec columns sum to 1145px — the horizontal-scroll
 * floor — and the CSS col rules carry the ticket's exact % shares; the
 * table's inline style derives from the RENDERED colgroup so hiding a column
 * or toggling Gộp hàng/Ghi chú relaxes the horizontal-scroll floor (--led-min)
 * instead of over-constraining `table-layout: fixed` into compressing tokens
 * (the SIL-822 shatter class), and --led-share-scale re-bases the % shares
 * onto the rendered set.
 */
const LEDGER_COL_WIDTHS: Readonly<Record<string, number>> = {
  select: 44,
  customer: 150,
  billbook: 128,
  declaration: 128,
  direction: 64,
  shippingline: 80,
  container: 115,
  route: 120,
  schedule: 125,
  vehicle: 120,
  // SIL-945 freight groups: money tracks hold a 9-digit vi-VN amount
  // ("39.952.000" ≈ 76px) plus cell padding; Tổng cước carries the sum.
  outTransport: 96,
  outHandling: 92,
  outIncidental: 92,
  outTotal: 96,
  inTransport: 96,
  inHandling: 92,
  inIncidental: 92,
  inTotal: 96,
  chihoCsht: 92,
  chihoLift: 92,
  chihoDrop: 92,
  chihoOther: 92,
  notes: 120,
  status: 115,
};

/** SIL-872: the share base — the spec-ten floor sum (1145 after the P2 QA
 *  widening) the CSS % proportions ride. Computed from the map so the two
 *  can never drift. */
const LEDGER_SPEC_TEN_SUM = ([
  'customer',
  'billbook',
  'declaration',
  'direction',
  'shippingline',
  'container',
  'route',
  'schedule',
  'vehicle',
  'status',
] as const).reduce((sum, key) => sum + LEDGER_COL_WIDTHS[key], 0);

interface ShipmentContainerLedgerProps {
  rows: ShipmentCusContainerFlatRow[];
  totalContainers: number;
  today: string;
  footer?: ReactNode;
  sort: TableSortState | null;
  onSortChange: (key: string) => void;
  activeEdit: ActiveShipmentDetailEdit | null;
  editLoadingRowId: number | null;
  editError: { rowId: number; message: string } | null;
  onStartEdit: (row: ShipmentCusContainerFlatRow, mode: ShipmentDetailEditMode, triggerId: string) => void;
  onCancelEdit: () => void;
  onSaveRoute: (line: ShipmentCusWorkspaceContainerLine, draft: ShipmentRouteDraft) => Promise<void>;
  onSaveVehicle: (line: ShipmentCusWorkspaceContainerLine, draft: ShipmentVehicleDraft) => Promise<void>;
  onSaveSchedule: (line: ShipmentCusWorkspaceContainerLine, row: ShipmentCusContainerFlatRow, draft: ShipmentScheduleDraft) => Promise<void>;
  onSaveNotes: (row: ShipmentCusContainerFlatRow, draft: ShipmentNotesDraft) => Promise<void>;
  onSaveIdentity: (row: ShipmentCusContainerFlatRow, draft: ShipmentIdentityDraft) => Promise<void>;
  onSaveDocuments: (row: ShipmentCusContainerFlatRow, draft: ShipmentDocumentsDraft) => Promise<ShipmentDocumentsSaveOutcome | void>;
  onSaveContainer: (line: ShipmentCusWorkspaceContainerLine, draft: ShipmentContainerDraft) => Promise<void>;
  /**
   * Copy this row's appointment onto every container line of ITS OWN lot that
   * is still without one — one server call for the whole lot, never a per-row
   * write loop. Resolves with the number of lines actually written.
   */
  onCopyAppointment?: (row: ShipmentCusContainerFlatRow) => Promise<number>;
  /** Card 261013200312: copy this row's tờ khai number onto the lot's
   *  still-empty containers — one server call, never overwrites; resolves with
   *  the number of containers actually written. */
  onCopyDeclaration?: (row: ShipmentCusContainerFlatRow) => Promise<number>;
  /**
   * SIL-592 (id 692) — the CUS staff close for a live external-carrier trip
   * (external drivers don't use the app). Absent when the signed-in role sits
   * outside the backend allowlist; the row gate (canCompleteExternalTrip)
   * hides it everywhere else. Resolves on success; rejects to keep the
   * confirm dialog open.
   */
  onCompleteExternalTrip?: (row: ShipmentCusContainerFlatRow) => Promise<void>;
  /**
   * SIL-714 (Spec I.4e) — opens the shared Cập nhật biển số dialog for the
   * row's live external trip. Absent when the signed-in role sits outside
   * the backend allowlist; the row gate (canUpdateExternalTripPlate) hides
   * it everywhere else.
   */
  onUpdateExternalPlate?: (row: ShipmentCusContainerFlatRow) => void;
  /**
   * SIL-1150 (KB Ch.3 §3.1.7) — clicking the container row (outside its cell
   * triggers) opens the SHARED lot editor for that row's lot — the create
   * form in edit mode, `/shipments/:id/edit`. Wired on /shipments-detail;
   * absent elsewhere (the debit board's rows stay inert). Interactive cell
   * triggers never bubble into this.
   */
  onOpenLotEditor?: (row: ShipmentCusContainerFlatRow) => void;
  /**
   * Column keys the picker on the page's filter bar is hiding (card
   * 20260928_193, restoring 20260917_4). The ledger renders `col`/`th`/`td`
   * conditionally so a `table-layout: fixed` table never shows ghost columns.
   * Pinned columns are enforced upstream, at the resolver — a hidden key for an
   * identity column is dropped before it reaches here.
   */
  hiddenColumns?: readonly string[];
  /** SIL-547 (spec 23/10 §2) — the on-demand [Gộp hàng] mode: OFF (default)
   *  keeps the table exactly as before; ON renders the leading CHỌN column.
   *  Only the lot-level LCL rows carry an enabled checkbox — a container
   *  (FCL) line can never join a CUS rev group, so its cell stays empty. */
  mergeMode?: boolean;
  /** The shipment ids picked so far (checkbox state mirror). */
  selectedLotIds?: ReadonlySet<number>;
  /** Pick/unpick one lot by shipment id (the page owns the gates). */
  onSelectLot?: (shipmentId: number, next: boolean) => void;
  /** SIL-1142 — the page decides who may untie a merged group (the same
   *  role set that arms the [Gộp hàng] mode). True mounts the row's
   *  "Tách nhóm" action on merged lot rows; absent/False renders none. */
  showGroupUnmerge?: boolean;
  /** Runs after a successful Tách nhóm (and its Hoàn tác) — the page
   *  reloads the board so the group facts never stay stale. */
  onRevGroupUnmerged?: () => void;
}

export function ShipmentContainerLedger({
  rows,
  totalContainers,
  today,
  footer,
  sort,
  onSortChange,
  activeEdit,
  editLoadingRowId,
  editError,
  onStartEdit,
  onCancelEdit,
  onSaveRoute,
  onSaveVehicle,
  onSaveSchedule,
  onSaveNotes,
  onSaveIdentity,
  onSaveDocuments,
  onSaveContainer,
  onCopyAppointment,
  onCopyDeclaration,
  onCompleteExternalTrip,
  onUpdateExternalPlate,
  onOpenLotEditor,
  hiddenColumns = [],
  mergeMode = false,
  selectedLotIds,
  onSelectLot,
  showGroupUnmerge = false,
  onRevGroupUnmerged,
}: ShipmentContainerLedgerProps) {
  const isHidden = (key: string) => hiddenColumns.includes(key);
  const missingDateCount = rows.filter((row) => row.transportDate == null).length;
  const [copyingRowId, setCopyingRowId] = useState<number | null>(null);
  // SIL-149 phase 2 (consultation tie-breaker 24/10): phone rows collapse the
  // four low-frequency cells behind a per-row expander. Default COLLAPSED;
  // expanded ids ride component state keyed by row id, so pagination/filter
  // rerenders never leak one row's expansion into another.
  const [expandedRowIds, setExpandedRowIds] = useState<ReadonlySet<number>>(() => new Set());
  const toggleRowDetails = (rowId: number) => {
    setExpandedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };
  // The workboard is MULTI-LOT, so "still empty" is counted PER LOT: a copy on
  // one row only ever fills its own lot's rows and can never touch a
  // neighbouring lot sharing the page. Counted over the LOADED page (this
  // ledger is paginated) — a lot whose empty rows sit on another page offers
  // no affordance, the honest limit of a page-scoped read; the write itself is
  // whole-lot and reports the real number back.
  const emptyByLot = useMemo(() => {
    const counts = new Map<number, number>();
    for (const row of rows) {
      if (row.customerAppointmentAt == null) counts.set(row.shipmentId, (counts.get(row.shipmentId) ?? 0) + 1);
    }
    return counts;
  }, [rows]);
  const canCopyFrom = (row: ShipmentCusContainerFlatRow) => (
    row.customerAppointmentAt != null && (emptyByLot.get(row.shipmentId) ?? 0) > 0
  );
  // Card 171026182554 + SIL-863 (Bảng 2 spec ten-column table): the Thao tác
  // column is retired — its only affordance (bulk Copy giờ hẹn, thêm/xóa
  // container having moved to the drawer Tổng quan) renders inside the
  // Trạng thái cell on the rows that can source a copy, so the default table
  // is exactly the spec's ten columns. The table's inline style tracks the
  // RENDERED colgroup (LEDGER_COL_WIDTHS): --led-min is the rendered floor
  // sum (the horizontal-scroll floor; the default ten = 1145px) and
  // SIL-877's --led-share-scale re-bases the CSS % shares onto that set
  // (Gộp hàng adds CHỌN 44, an unhidden GHI CHÚ adds 120).
  const renderedColKeys = [
    mergeMode ? 'select' : '',
    'customer',
    'billbook',
    'declaration',
    'direction',
    'shippingline',
    'container',
    isHidden('route') ? '' : 'route',
    isHidden('schedule') ? '' : 'schedule',
    isHidden('vehicle') ? '' : 'vehicle',
    // SIL-945 — the freight groups ride the same rendered-set law: hidden
    // groups drop all four of their tracks from the floor sum.
    ...(!isHidden('outboundFreight') ? ['outTransport', 'outHandling', 'outIncidental', 'outTotal'] : []),
    ...(!isHidden('inboundFreight') ? ['inTransport', 'inHandling', 'inIncidental', 'inTotal'] : []),
    ...(!isHidden('chiHo') ? ['chihoCsht', 'chihoLift', 'chihoDrop', 'chihoOther'] : []),
    isHidden('notes') ? '' : 'notes',
    isHidden('status') ? '' : 'status',
  ].filter(Boolean);
  const tableMinWidth = renderedColKeys.reduce((sum, key) => sum + (LEDGER_COL_WIDTHS[key] ?? 0), 0);
  // The band row's colSpans: the leading tracks (identity → Phân xe), the
  // three group bands (4 tracks each), the trailing tracks (Ghi chú → Trạng
  // thái). No visible group ⇒ no band row at all.
  const freightGroupBand = ([
    { key: 'outboundFreight', label: 'Cước đầu ra', firstCol: 'outTransport' },
    { key: 'inboundFreight', label: 'Cước đầu vào', firstCol: 'inTransport' },
    { key: 'chiHo', label: 'Phí chi hộ', firstCol: 'chihoCsht' },
  ] as const).filter((group) => !isHidden(group.key));
  const bandLeadSpan = freightGroupBand.length > 0 ? renderedColKeys.indexOf(freightGroupBand[0]!.firstCol) : 0;
  const bandTrailSpan = freightGroupBand.length > 0
    ? renderedColKeys.length - bandLeadSpan - freightGroupBand.length * 4
    : 0;
  // SIL-877 (CR-009.1 EPIC 4.1): every CSS share is a proportion of the
  // spec-ten 1084px; this scale (1 for the default ten, ~0.967 with CHỌN,
  // ~0.915 with GHI CHÚ) re-bases them onto the rendered set so the rendered
  // columns keep summing to ~100% — above 100% the fixed layout widens the
  // table past the canvas and phantom-scrolls at every width.
  const ledShareScale = (LEDGER_SPEC_TEN_SUM / tableMinWidth).toFixed(5);

  // A press that began in a copyable cell must never reach the lot editor:
  // browsers dispatch the click that ends such a press on the endpoints'
  // common ancestor — the row, once the pointer leaves the cell — so the
  // click target alone cannot tell where the press started.
  const pressBeganInCopyableCellRef = useRef(false);

  // ── Card 161026232339 + SIL-503 — the lot rows' plate quick edits. ────────
  // A lot-level row owns no container line, so no edit mode can carry these
  // writes: the ledger calls the same endpoint the settlement strip uses
  // (`updateLclTruck`) and holds the saved plate as an optimistic overlay
  // until the page refetches its rows. The overlay is self-healing — the
  // moment the row carries a different value the server is authoritative
  // again. SIL-503 adds the BKS THỰC side (the CUS "phân xe" act on this
  // board): same endpoint, `actualTruckNo`. KB 3.6.6 / spec 23/10 §4.1 splits
  // the two: the BKS báo khách is the CUS's own output and MAY be blank — a
  // blank draft is a CLEAR (`null` on the wire) and the read side falls back
  // to the BKS thực; the BKS THỰC is the opposite, the wire forbids an empty
  // actual plate (`truckNo` = trim().min(1)), so that editor keeps refusing
  // empty drafts.
  type PlateEditorKind = 'billing' | 'actual';
  const [plateEditor, setPlateEditor] = useState<{ rowId: number; kind: PlateEditorKind } | null>(null);
  const [billingDraft, setBillingDraft] = useState('');
  const [billingSaving, setBillingSaving] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingOverrides, setBillingOverrides] = useState<Record<number, { base: string; saved: string }>>({});
  const [actualOverrides, setActualOverrides] = useState<Record<number, { base: string; saved: string }>>({});
  /** Override-aware BKS báo khách — the three call sites (cell render, editor
   *  seed, save baseline) must agree, so the resolution lives here once. */
  function billingPlateFor(row: ShipmentCusContainerFlatRow): string {
    const server = row.billingTruckNo?.trim() ?? '';
    const override = billingOverrides[row.shipmentId];
    return override && server === override.base ? override.saved : server;
  }
  /** Override-aware BKS thực (SIL-503) — same self-healing overlay law as the
   *  Ảo plate, over `shipments.actualTruckNo`. */
  function actualTruckNoFor(row: ShipmentCusContainerFlatRow): string {
    const server = row.actualTruckNo?.trim() ?? '';
    const override = actualOverrides[row.shipmentId];
    return override && server === override.base ? override.saved : server;
  }
  const plateSuggestions = useMemo(() => {
    const plates = new Set<string>();
    for (const row of rows) {
      for (const plate of [row.plateNumber, row.actualTruckNo, row.billingTruckNo]) {
        if (plate?.trim()) plates.add(plate.trim());
      }
    }
    for (const override of Object.values(billingOverrides)) {
      // A CLEARED ảo plate is an EMPTY saved value — never a suggestion.
      if (override.saved.trim()) plates.add(override.saved);
    }
    for (const override of Object.values(actualOverrides)) {
      if (override.saved.trim()) plates.add(override.saved);
    }
    return [...plates].map((plate) => ({ value: plate, label: plate, searchText: plate }));
  }, [rows, billingOverrides, actualOverrides]);

  function openBillingEditor(row: ShipmentCusContainerFlatRow, kind: PlateEditorKind) {
    // SIL-631: one floating session per row — the rev-facts panel and the
    // plate panels are body-level overlays now and must never stack.
    setRevFactsRowId(null);
    setPlateEditor({ rowId: row.id, kind });
    setBillingDraft(kind === 'actual' ? actualTruckNoFor(row) : billingPlateFor(row));
    setBillingError(null);
  }

  async function saveBillingPlate(row: ShipmentCusContainerFlatRow, kind: PlateEditorKind) {
    const base = kind === 'actual' ? actualTruckNoFor(row) : billingPlateFor(row);
    const next = billingDraft.trim();
    // The BKS THỰC is the ĐV's own plate: the wire forbids an empty one
    // (`truckNo` = trim().min(1)), so that editor still refuses a blank draft
    // — it closes without writing.
    if (kind === 'actual' && next === '') {
      setPlateEditor(null);
      return;
    }
    // KB 3.6.6 / spec 23/10 §4.1 splits the two sides: the BKS báo khách is
    // the CUS's OWN output and MAY be blank — a blank draft is a CLEAR, and
    // the wire carries `null` (never '', and never `undefined`, which the
    // server reads as "untouched"). Every read surface then falls back to the
    // ĐV-assigned BKS thực, and the Debit Note prints that plate.
    // An unchanged draft is a no-op either way: close the editor, write
    // NOTHING (no version bump, no audit noise).
    if (next === base) {
      setPlateEditor(null);
      return;
    }
    setBillingSaving(true);
    setBillingError(null);
    try {
      if (kind === 'actual') {
        await updateLclTruck({ shipmentId: row.shipmentId, actualTruckNo: next });
        setActualOverrides((prev) => ({ ...prev, [row.shipmentId]: { base, saved: next } }));
      } else {
        await updateLclTruck({ shipmentId: row.shipmentId, billingTruckNo: next === '' ? null : next });
        setBillingOverrides((prev) => ({ ...prev, [row.shipmentId]: { base, saved: next } }));
      }
      setPlateEditor(null);
    } catch (err) {
      setBillingError(err instanceof Error ? err.message : (kind === 'actual' ? 'Cập nhật BKS thực thất bại' : 'Cập nhật BKS báo khách thất bại'));
    } finally {
      setBillingSaving(false);
    }
  }

  // Card 171026000407 §II.3.1: the BKS báo khách quick edit renders from one
  // place for BOTH branches (Hàng lẻ always, container rows when the ảo plate
  // differs from BKS thực), so the two can never drift. SIL-503: the same
  // editor body also serves the BKS thực kind on lot rows.
  function billingPlateEditor(row: ShipmentCusContainerFlatRow, kind: PlateEditorKind = 'billing') {
    // FB-093a pins the a11y names verbatim: combobox "BKS ảo",
    // save button "Lưu BKS ảo". SIL-503's Thực kind names itself.
    const fieldLabel = kind === 'actual' ? 'BKS thực' : 'BKS ảo';
    const actionLabel = kind === 'actual' ? 'BKS thực' : 'BKS ảo';
    return (
      <div className="shipment-container-ledger__inline-editor">
        <div className="shipment-container-ledger__editor-grid">
          <USearchableField
            label={fieldLabel}
            value={billingDraft}
            onChange={setBillingDraft}
            onCustomValue={setBillingDraft}
            options={plateSuggestions}
            // FB-141 ghost (SIL-548): the Ảo field ghosts the BKS thực — the
            // value the Debit Note falls back to when nothing is set.
            placeholder={kind === 'billing' && actualTruckNoFor(row) ? actualTruckNoFor(row) : 'Chọn hoặc nhập BKS'}
            allowsCustomValue
            searchable
            disabled={billingSaving}
          />
          {/* SIL-516: the helper sits in the grid (the sibling editors' hint
              pattern), above the footer — in the footer's flex row the narrow
              cell squeezed it to min-content, one character per line. As a
              full-width grid item it wraps as normal horizontal lines. */}
          <small>{kind === 'actual' ? 'BKS thực là biển số xe chạy thực tế của lô.' : 'BKS ảo là biển số in cho khách — không đặt = Debit Note in BKS thực.'}</small>
        </div>
        <div className="shipment-container-ledger__editor-footer">
          {billingError && <span className="shipment-container-ledger__edit-error" role="alert">{billingError}</span>}
          <EditActions
            saving={billingSaving}
            // A blank draft is a CLEAR for the BKS ảo (the CUS's own output —
            // the wire carries `billingTruckNo: null`), so its Save button
            // stays LIVE on an empty field. The BKS thực keeps the strict
            // rule: the wire forbids an empty actual plate, so its Save stays
            // disabled until a plate is typed.
            saveDisabled={kind === 'actual' && billingDraft.trim() === ''}
            label={actionLabel}
            onCancel={() => setPlateEditor(null)}
            onSave={() => void saveBillingPlate(row, kind)}
          />
        </div>
      </div>
    );
  }

  // SIL-1237 (QA 1440px, Bill W4A-LCL-03 · lô 1230): the trigger ran
  // "BKS ảo: <plate>" as ONE nowrap line — the fit-content pill clamped to
  // the 114px Phân xe track but the unbreakable line painted 142px past it
  // and the neighbouring cell's background painted over the bleed, so the
  // plate read "29H-9…". KB K1.31: table data is never truncated. The label
  // and the plate now split around their single space: the --trigger
  // variant wraps AT that space (the SIL-863 word-boundary law — the fixed
  // label may take its own line) while the plate cluster stays ONE nowrap
  // token (the __plate-value identifier law; the static chip below keeps
  // its own untouched nowrap rule). The text content — and with it the a11y
  // contract pinned by fb093a (name "BKS ảo: <plate>", title "Sửa BKS ảo")
  // — is byte-identical.
  function billingPlateTrigger(row: ShipmentCusContainerFlatRow, plate: string) {
    return (
      <button
        type="button"
        className="shipment-container-ledger__plate shipment-container-ledger__plate--trigger"
        title="Sửa BKS ảo"
        onClick={() => openBillingEditor(row, 'billing')}
      >
        BKS ảo:{' '}
        <span className="shipment-container-ledger__plate-value">{plate}</span>
      </button>
    );
  }

  // ── SIL-548 (spec 23/10 §4.1) — the lot's own CƯỚC THU KHÁCH outputs on the
  // row: Loại xe thu khách (auto-traces bảng giá thu) + Giá cước nhập tay,
  // saved straight through the SAME per-lot endpoint the settlement strip's
  // DebitLotLclFacts uses (`/shipments/lcl/rev-class`). A lot already inside a
  // CUS rev group keeps the GROUP's outputs — the editor says so and the
  // server refuses the same way. The editor body is the LotRevFactsEditor
  // child below (it mounts ONLY while open, so the catalog fetch fires for
  // editing sessions, never for the board at large); the parent keeps the
  // trigger + an override map (the plate editors' self-healing law) so the
  // cell's "Lô hàng lẻ | Thu: Xe …" line reflects a save without waiting for
  // the page refetch.
  const [revFactsRowId, setRevFactsRowId] = useState<number | null>(null);
  // SIL-548 QA round 3 — the plate editors' self-healing law now covers BOTH
  // saved cước thu outputs (class + manual price): the row wire is the
  // post-refetch truth; until the refetch lands, the save's own response IS
  // the saved state and must seed the reopen. The old map tracked only the
  // class, so a same-session reopen showed the pre-save class and a blank
  // price (the price never had a seed source at all).
  const [revOverrides, setRevOverrides] = useState<Map<number, {
    classBase: string;
    classSaved: string;
    priceBase: number | '';
    priceSaved: number | '';
  }>>(new Map());
  /** Override-aware Thu class code (the three call sites must agree). */
  function revVehicleClassCodeFor(row: ShipmentCusContainerFlatRow): string | null {
    const server = row.revVehicleClassCode?.trim() ?? '';
    const override = revOverrides.get(row.shipmentId);
    return (override && server === override.classBase ? override.classSaved : server) || null;
  }
  /** Override-aware saved manual price (the same self-healing law). */
  function revManualPriceFor(row: ShipmentCusContainerFlatRow): number | '' {
    const server = row.revFreightManual ?? '';
    const override = revOverrides.get(row.shipmentId);
    return override && server === override.priceBase ? override.priceSaved : server;
  }
  function openRevFactsEditor(row: ShipmentCusContainerFlatRow) {
    // SIL-631: one floating session per row — never stack with the plate
    // panels (body-level overlays).
    setPlateEditor(null);
    setRevFactsRowId(row.id);
  }

  // The parent owns feedback (it owns the toast surface for this page); the
  // ledger owns only the busy state, so it stays presentational.
  async function submitCopyAppointment(row: ShipmentCusContainerFlatRow) {
    if (!onCopyAppointment || copyingRowId != null) return;
    setCopyingRowId(row.id);
    try {
      await onCopyAppointment(row);
    } finally {
      setCopyingRowId(null);
    }
  }

  /* Owner 24/10 (SIL-477) supersedes FB-109 v2's always-visible Sửa button
   * here: the whole Số tờ khai cell already is the edit trigger, so the
   * duplicate button read as two competing affordances on one value. The
   * cell click — the canonical `shipment-detail-edit-documents-<row>`
   * trigger below — is the single way into the documents editor again, and
   * the post-save focus restore still lands on it. */

  const missingVehicleTodayCount = rows.filter((row) => row.transportDate === today && (!row.carrierName || !row.plateNumber)).length;
  // Card 20261009_3: at ≤640px every inline editor docks to the viewport as a
  // bottom sheet over a dimmed scrim. It must portal out of the page — the
  // page's `container-type: inline-size` makes `.shipments-detail-page` the
  // containing block for position:fixed descendants, so an in-tree sheet
  // would anchor to the scrolling page box instead of the viewport. Outside
  // the phone band the editor stays anchored under its cell (unchanged).
  const isPhoneSheet = useMediaQuery('(max-width: 640px)');
  const renderInlineEditor = (edit: ActiveShipmentDetailEdit, editorId: string) => {
    const editor = (
      <InlineEditor
        key={`${edit.mode}-${edit.detail.summary.version}-${edit.line.shipmentVersion}`}
        id={editorId}
        edit={edit}
        variant={isPhoneSheet ? 'sheet' : undefined}
        onCancel={onCancelEdit}
        onSaveIdentity={onSaveIdentity}
        onSaveDocuments={onSaveDocuments}
        onSaveContainer={onSaveContainer}
        onSaveRoute={onSaveRoute}
        onSaveVehicle={onSaveVehicle}
        onSaveSchedule={onSaveSchedule}
        onSaveNotes={onSaveNotes}
        onCopyDeclaration={onCopyDeclaration ?? (async () => 0)}
        routeOptions={edit.detail.selectors.routes.map((item) => ({ value: String(item.id), label: item.label, searchText: item.name }))}
      />
    );
    if (!isPhoneSheet) return editor;
    return createPortal(
      <>
        <div className="shipment-container-ledger__sheet-backdrop" aria-hidden="true" />
        {editor}
      </>,
      document.body,
    );
  };
  const editableCell = (
    row: ShipmentCusContainerFlatRow,
    mode: ShipmentDetailEditMode,
    enabled: boolean,
    children: ReactNode,
    options: {
      /** Mobile card label override — the physical column's own header. */
      cellLabel?: string;
    } = {},
  ) => {
    const { cellLabel } = options;
    // SIL-503: lot-level rows (card 365 — container-less LCL lots) stop being
    // blanket display-only. The SỐ TỜ KHAI cell opens the SHARED documents
    // editor — its save path (use-cus-detail) branches to the shipment-level
    // declaration writes, so no container line is needed behind the session.
    // Every other cell group stays read-only here: the lot's PHÂN XE cell
    // keeps its in-cell quick editors (FB-093a Ảo + SIL-503 BKS thực), and
    // the remaining shipment-level edits live on Tổng quan lô hàng.
    const canEdit = enabled && (row.isLotLevel !== true || mode === 'documents');
    const triggerId = `shipment-detail-edit-${mode}-${row.id}`;
    const editorId = `${triggerId}-editor`;
    const busy = editLoadingRowId === row.id;
    const expanded = activeEdit?.row.id === row.id && activeEdit.mode === mode;
    const className = `shipment-container-ledger__cell-trigger${canEdit ? '' : ' shipment-container-ledger__cell-trigger--read-only'}`;
    if (!canEdit) return <div className={className}>{children}</div>;
    return (
      <div
        className={`shipment-container-ledger__cell-editor${expanded ? ' shipment-container-ledger__cell-editor--expanded' : ''}`}
        data-mode={mode}
      >
        <AriaButton
          id={triggerId}
          className={`${className}${expanded ? ' shipment-container-ledger__cell-trigger--expanded' : ''}`}
          onPress={() => onStartEdit(row, mode, triggerId)}
          isDisabled={busy || activeEdit != null}
          aria-busy={busy || undefined}
          aria-controls={expanded ? editorId : undefined}
          aria-expanded={expanded}
          data-cell-label={cellLabel ?? modeLabelForTrigger(mode)}
        >
          <span className="shipment-container-ledger__edit-purpose">Chỉnh sửa {mode === 'identity' || mode === 'documents' || mode === 'container' ? 'ô ' : ''}{modeLabelForTrigger(mode)} {rowSubjectFor(row)}: </span>
          {children}
        </AriaButton>
        {expanded && activeEdit && renderInlineEditor(activeEdit, editorId)}
      </div>
    );
  };

  return (
    <>
      <SummaryRail
        ariaLabel="Tóm tắt container trên trang"
        items={[
          { label: 'Container trên trang', value: rows.length },
          { label: 'Tổng container phù hợp', value: totalContainers },
          { label: 'Thiếu ngày vận chuyển', value: missingDateCount, tone: missingDateCount > 0 ? 'warning' : undefined },
          { label: 'Hôm nay chờ phân xe', value: missingVehicleTodayCount, tone: missingVehicleTodayCount > 0 ? 'warning' : undefined },
        ]}
      />
      <div className="shipment-container-ledger" role="region" aria-label="Bảng chi tiết container theo lô hàng" tabIndex={0}>
        {/* SIL-1211 (R5 retest) — the explicit scroll affordance at the
            board's head: the text renders with the table but its CSS display
            law shows it only inside the 1119–1560px scroll band, where the
            pane genuinely carries horizontal overflow. */}
        <p className="shipment-container-ledger__scroll-hint">Cuộn ngang để xem thêm</p>
        <table style={{ '--led-min': `${tableMinWidth}px`, '--led-share-scale': ledShareScale } as CSSProperties}>
          <caption>Chi tiết container theo tám nhóm thông tin nghiệp vụ</caption>
          <colgroup>
            {/* SIL-547 (spec 23/10 §2) — the CHỌN column leads the table ONLY
                while the page's [Gộp hàng] mode stands. */}
            {mergeMode && <col className="shipment-container-ledger__col--select" />}
            <col className="shipment-container-ledger__col--customer" />
            {/* FB-113 v2: the documents group renders as four headed columns —
                Bill/Booking → Số tờ khai → Nhập/Xuất → Hãng tàu, the QA
                order — sharing the pinned `documents` visibility key. */}
            <col className="shipment-container-ledger__col--billbook" />
            <col className="shipment-container-ledger__col--declaration" />
            <col className="shipment-container-ledger__col--direction" />
            <col className="shipment-container-ledger__col--shippingline" />
            <col className="shipment-container-ledger__col--container" />
            {!isHidden('route') && <col className="shipment-container-ledger__col--route" />}
            {!isHidden('schedule') && <col className="shipment-container-ledger__col--schedule" />}
            {!isHidden('vehicle') && <col className="shipment-container-ledger__col--vehicle" />}
            {/* SIL-945 — the three freight group bands (4 tracks each). */}
            {!isHidden('outboundFreight') && <col className="shipment-container-ledger__col--out-transport" />}
            {!isHidden('outboundFreight') && <col className="shipment-container-ledger__col--out-handling" />}
            {!isHidden('outboundFreight') && <col className="shipment-container-ledger__col--out-incidental" />}
            {!isHidden('outboundFreight') && <col className="shipment-container-ledger__col--out-total" />}
            {!isHidden('inboundFreight') && <col className="shipment-container-ledger__col--in-transport" />}
            {!isHidden('inboundFreight') && <col className="shipment-container-ledger__col--in-handling" />}
            {!isHidden('inboundFreight') && <col className="shipment-container-ledger__col--in-incidental" />}
            {!isHidden('inboundFreight') && <col className="shipment-container-ledger__col--in-total" />}
            {!isHidden('chiHo') && <col className="shipment-container-ledger__col--chiho-csht" />}
            {!isHidden('chiHo') && <col className="shipment-container-ledger__col--chiho-lift" />}
            {!isHidden('chiHo') && <col className="shipment-container-ledger__col--chiho-drop" />}
            {!isHidden('chiHo') && <col className="shipment-container-ledger__col--chiho-other" />}
            {!isHidden('notes') && <col className="shipment-container-ledger__col--notes" />}
            {!isHidden('status') && <col className="shipment-container-ledger__col--status" />}
          </colgroup>
          <thead>
            {/* SIL-945 — the KB §3.1.7 group band. Non-sticky (the sticky
                contract stays on the column-name row below it); hidden while
                every freight group is toggled off. */}
            {freightGroupBand.length > 0 && (
              <tr className="shipment-container-ledger__groups-row">
                {bandLeadSpan > 0 && <th colSpan={bandLeadSpan} scope="colgroup" aria-hidden="true" />}
                {freightGroupBand.map((group) => (
                  <th key={group.key} colSpan={4} scope="colgroup">{group.label}</th>
                ))}
                {bandTrailSpan > 0 && <th colSpan={bandTrailSpan} aria-hidden="true" />}
              </tr>
            )}
            <tr>
            {mergeMode && <th scope="col" className="shipment-container-ledger__col--select"><span className="sr-only">Chọn lô hàng lẻ để gộp</span></th>}
            <SortHeader label="Khách hàng &amp; lộ trình" sortKey="customerName" sort={sort} onSortChange={onSortChange} />
            {/* SIL-863 Bảng 2 cột 2: the class feeds the nowrap header law in
                ShipmentContainersPage.css (the col element alone cannot carry
                it — the th renders its own class). */}
            <SortHeader label="Bill/Booking" sortKey="billOrBookNumber" sort={sort} onSortChange={onSortChange} className="shipment-container-ledger__col--billbook" />
            <th scope="col">Số tờ khai</th>
            {/* SIL-824 + SIL-863: the spec's 72px direction floor (QA FAIL
                01:51 UTC 20/11, build 25c9ffb8 — widest pill 'Nhập lẻ' = 55px)
                can't hold "Nhập/Xuất" as one 93px header token — the slash
                break wraps it to an even 2-line header (card 20260925_47)
                without changing the accessible name. */}
            <th scope="col">Nhập/<wbr />Xuất</th>
            {/* SIL-1373 (CUS-12) — the workboard keeps its carrier COLUMN: this
                table lists MANY lots at once (FCL and LCL rows together), so
                the column is shared documents display of preserved data; the
                EDIT path for an LCL row is closed in the documents dialog
                (the field renders FCL-only there). The lot-level surfaces
                (form/editor/lot drawer) gate the field itself. */}
            <th scope="col">Hãng tàu</th>
            <SortHeader label="Thông số container" sortKey="containerNumber" sort={sort} onSortChange={onSortChange} />
            {!isHidden('route') && <SortHeader label="Nâng / hạ" sortKey="liftSite" sort={sort} onSortChange={onSortChange} />}
            {!isHidden('schedule') && <SortHeader label="Lịch trình" sortKey="transportDate" sort={sort} onSortChange={onSortChange} />}
            {!isHidden('vehicle') && <SortHeader label="Phân xe" sortKey="carrierName" sort={sort} onSortChange={onSortChange} />}
            {/* SIL-945 — the freight tracks: read-only money, no sort key. */}
            {!isHidden('outboundFreight') && <th scope="col" className="shipment-container-ledger__col--out-transport">Vận chuyển</th>}
            {!isHidden('outboundFreight') && <th scope="col" className="shipment-container-ledger__col--out-handling">Làm hàng</th>}
            {!isHidden('outboundFreight') && <th scope="col" className="shipment-container-ledger__col--out-incidental">Phát sinh</th>}
            {!isHidden('outboundFreight') && <th scope="col" className="shipment-container-ledger__col--out-total">Tổng cước</th>}
            {!isHidden('inboundFreight') && <th scope="col" className="shipment-container-ledger__col--in-transport">Vận chuyển</th>}
            {!isHidden('inboundFreight') && <th scope="col" className="shipment-container-ledger__col--in-handling">Làm hàng</th>}
            {!isHidden('inboundFreight') && <th scope="col" className="shipment-container-ledger__col--in-incidental">Phát sinh</th>}
            {!isHidden('inboundFreight') && <th scope="col" className="shipment-container-ledger__col--in-total">Tổng cước</th>}
            {!isHidden('chiHo') && <th scope="col" className="shipment-container-ledger__col--chiho-csht">CSHT</th>}
            {!isHidden('chiHo') && <th scope="col" className="shipment-container-ledger__col--chiho-lift">Nâng</th>}
            {!isHidden('chiHo') && <th scope="col" className="shipment-container-ledger__col--chiho-drop">Hạ</th>}
            {!isHidden('chiHo') && <th scope="col" className="shipment-container-ledger__col--chiho-other">Khác</th>}
            {!isHidden('notes') && <SortHeader label="Ghi chú" sortKey="customerNotes" sort={sort} onSortChange={onSortChange} />}
            {!isHidden('status') && <SortHeader label="Trạng thái" sortKey="dispatchStatus" sort={sort} onSortChange={onSortChange} />}
          </tr></thead>
          <tbody>
            {rows.map((row) => {
              const edit = activeEdit?.row.id === row.id ? activeEdit : null;
              // SIL-1526 follow-through (defect D2): isLotLevel means "row is a
              // container-less lot" (structural). Only a lot CLASSIFIED LCL
              // (the shared lotRowClassificationFallback) carries the hàng-lẻ
              // chrome — "Nhập lẻ", "Lô hàng lẻ", the cước/xe/BKS controls. A
              // container-less FCL/null lot (SINGLE) or ghép leg (COMBINED)
              // renders neutral labels matching the Tổng quan badge.
              const isLclRow = row.classification === 'LCL';
              const missingDate = row.transportDate == null;
              const missingVehicleToday = row.transportDate === today && (!row.carrierName || !row.plateNumber);
              const appointmentInput = formatVietnamDateTimeInput(row.customerAppointmentAt);
              const scheduleTime = formatScheduleTime(row);
              // Card 191026181942 (TRUTH WINS): a lot-level LCL row carries its
              // schedule in transportDate (expectedDeliveryDate) — the backend
              // always nulls customerAppointmentAt there (buildLotFlatRow), so
              // the appointment-only predicate printed "Chưa có lịch hẹn" over
              // a real ngày vận chuyển. Derive the schedule by OBJECT
              // EXISTENCE first; the placeholder wins only when neither the
              // container appointment nor the lot schedule exists.
              const lotScheduleDate = row.isLotLevel ? row.transportDate : null;
              // SIL-645 (id 750): the lot's real schedule instant (stored
              // closingAt/plannedReturnAt, else the SIL-610 derived "Giờ
              // chạy") — rendering it keeps the cell in the same datetime
              // contract the Tổng quan prints for the same lot.
              const lotScheduleInstant = lotScheduleInstantFor(row);
              const hasAppointment = Boolean(appointmentInput);
              const hasLotSchedule = Boolean(lotScheduleDate);
              const hasSchedule = hasAppointment || hasLotSchedule;
              const identityEditable = row.fieldAccess.operationalSiteId?.mode === 'DIRECT';
              const documentsEditable = ['blNumber', 'bookingRef', 'tradeDirection', 'shippingLineName', 'declarationNumber'].some((field) => row.shipmentFieldAccess[field as 'blNumber'].mode !== 'READ_ONLY');
              const containerEditable = row.fieldAccess.containerNumber.mode !== 'READ_ONLY' || row.fieldAccess.containerTypeId.mode !== 'READ_ONLY' || row.fieldAccess.cargoWeightKg.mode !== 'READ_ONLY' || row.fieldAccess.cargoVolumeCbm.mode !== 'READ_ONLY';
              const routeEditable = row.fieldAccess.routeId.mode !== 'READ_ONLY' || row.fieldAccess.liftSiteId.mode !== 'READ_ONLY' || row.fieldAccess.dropoffSiteId.mode !== 'READ_ONLY';
              const vehicleEditable = row.carrierEditable || row.plateEditable;
              // Card 161026232339 — the lot row's two-line phân xe cell. The
              // Ảo line is printed only when the billing plate actually differs
              // from BKS thực (spec §II.3.1); the edit stays reachable either
              // way through the small quick-edit trigger below.
              // SIL-503: BKS thực becomes override-aware (the CUS quick edit
              // holds its save until the page refetch) and the lot row gains
              // the thực trigger beside the Ảo one.
              const lotActualTruckNo = actualTruckNoFor(row);
              const lotActualPlate = lotActualTruckNo || row.plateNumber?.trim() || '—';
              const lotBillingPlate = billingPlateFor(row);
              // SIL-548 — override-aware Thu class for the spec line, the
              // missing label and the in-cell cước-thu editor's current value.
              const lotRevCode = revVehicleClassCodeFor(row);
              const lotBillingDiffers = lotBillingPlate !== '' && normalizePlate(lotBillingPlate) !== normalizePlate(lotActualPlate);
              const lotBillingEditing = plateEditor?.rowId === row.id && plateEditor.kind === 'billing';
              const lotActualEditing = plateEditor?.rowId === row.id && plateEditor.kind === 'actual';
              const detailsExpanded = expandedRowIds.has(row.id);
              // Card 191026181942 (empty allocation = pending label): with
              // NOTHING allocated — no carrier, no plate, not even a hand-typed
              // BKS thực — the cell prints ONE muted "Chưa phân xe" label, and
              // CR-011.2 Q2 makes that THE pending label everywhere (the old
              // container-row "Chưa phân nhà xe" wording is gone — one label,
              // one law). SIL-503 keeps the label law and adds the ACTION
              // below it ("Nhập BKS thực") — the pending lot's way into the
              // same editor.
              const hasLotAllocation = Boolean(row.carrierName?.trim() || row.plateNumber?.trim() || lotActualTruckNo);
              // CR-011.2 Q2 — the lot's container split, for the two-line
              // cell's partial-assignment line: container rows share the lot's
              // shipmentId, and "assigned" mirrors hasLotAllocation (carrier,
              // plate, or a hand-typed/overridden BKS thực).
              const lotContainerRows = row.isLotLevel === true
                ? rows.filter((candidate) => !candidate.isLotLevel && candidate.shipmentId === row.shipmentId)
                : [];
              const lotContainersAssigned = lotContainerRows.filter((candidate) => Boolean(candidate.carrierName?.trim() || candidate.plateNumber?.trim() || actualTruckNoFor(candidate))).length;
              const lotContainersUnassigned = lotContainerRows.length - lotContainersAssigned;
              const cellClassName = (editable: boolean, mode: ShipmentDetailEditMode, extraClassName?: string) => [
                extraClassName,
                editable && 'shipment-container-ledger__editable-cell',
                edit?.mode === mode && 'shipment-container-ledger__editing-cell',
              ].filter(Boolean).join(' ') || undefined;
              return (
                <tr
                  key={row.id}
                  id={`shipment-row-details-${row.id}`}
                  data-expanded={detailsExpanded ? 'true' : 'false'}
                  className={[
                    missingDate ? 'shipment-container-ledger__row--missing-date' : '',
                    edit ? 'shipment-container-ledger__row--editing' : '',
                    onOpenLotEditor ? 'shipment-container-ledger__row--open-editor' : '',
                  ].filter(Boolean).join(' ') || undefined}
                  onMouseDown={onOpenLotEditor ? (event) => {
                    pressBeganInCopyableCellRef.current = Boolean((event.target as HTMLElement).closest(COPYABLE_CELL_SELECTOR));
                  } : undefined}
                  onClick={onOpenLotEditor ? (event) => {
                    // SIL-1150 (KB §3.1.7): the row opens the shared lot
                    // editor; the per-cell triggers keep their own actions
                    // (SIL-503's cell law) and never bubble into this.
                    const beganInCopyableCell = pressBeganInCopyableCellRef.current;
                    pressBeganInCopyableCellRef.current = false;
                    if ((event.target as HTMLElement).closest('button, a, input, select, textarea, label, [role="button"]')) return;
                    // The copyable documents cells are view-only: a press that
                    // begins there opens nothing, so its value can be selected
                    // and copied in peace.
                    if (beganInCopyableCell || (event.target as HTMLElement).closest(COPYABLE_CELL_SELECTOR)) return;
                    onOpenLotEditor(row);
                  } : undefined}
                >
                  {/* SIL-547 (spec 23/10 §2) — the CHỌN cell: an enabled checkbox
                      on LCL-classified lot rows only. A container line can never
                      join a CUS rev group, and neither can a container-less
                      SINGLE/COMBINED lot (SIL-1526) — those cells carry the
                      muted dash — the "lọc mờ dòng Cont" clause, and columns stay
                      aligned under table-layout: fixed. */}
                  {mergeMode && (
                    <td data-label="Chọn" className="shipment-container-ledger__cell--select">
                      {isLclRow && onSelectLot ? (
                        <input
                          type="checkbox"
                          className="shipment-container-ledger__lot-select"
                          checked={selectedLotIds?.has(row.shipmentId) ?? false}
                          aria-label={`Chọn lô ${row.billOrBookNumber || 'hàng lẻ'}`}
                          onChange={(event) => onSelectLot(row.shipmentId, event.target.checked)}
                        />
                      ) : (
                        <span className="shipment-container-ledger__select-empty" aria-hidden="true">—</span>
                      )}
                    </td>
                  )}
                  <th scope="row" data-label="Khách hàng & lộ trình" className={cellClassName(identityEditable, 'identity')}>
                    <StatusStrip color={DISPATCH_STRIP_COLORS[row.dispatchStatus]} />
                    {editableCell(row, 'identity', identityEditable, <div className="shipment-container-ledger__multiline">
                      {/* Card 191026181942: names ride the shared NameCell —
                          wrap-never-clip plus the accessible full-name layer. */}
                      {row.customerName ? <NameCell as="strong" name={row.customerName} /> : fallback(null, 'Chưa có khách hàng')}
                      {row.factoryName ? <NameCell name={row.factoryName} /> : fallback(null, 'Chưa có nhà máy')}
                      {row.routeName ? <NameCell as="em" name={row.routeName} /> : fallback(null, 'Chưa có tuyến đường')}
                      {/* SIL-1526 — boards show every lot, so the owner line
                          (NV phụ trách) renders whenever the row has a
                          creator. A null creator renders nothing; a present
                          name never truncates. */}
                      {row.creatorName != null && (
                        <span className="shipment-container-ledger__owner" data-owner-line>
                          {`NV phụ trách: ${row.creatorName}${row.creatorCode ? ` (${row.creatorCode})` : ''}`}
                        </span>
                      )}
                    </div>)}
                    {/* SIL-149 phase 2 (consultation tie-breaker 24/10): a
                        SIBLING of the cell trigger, never nested inside it —
                        phones collapse the four secondary cells behind this
                        expander; desktop hides it outright. */}
                    <button
                      type="button"
                      className="shipment-container-ledger__row-toggle"
                      aria-expanded={detailsExpanded}
                      aria-controls={`shipment-row-details-${row.id}`}
                      aria-label={`${detailsExpanded ? 'Thu gọn' : 'Xem thêm'} thông tin phụ của ${row.containerNumber || row.billOrBookNumber || `container số ${row.ordinal}`}`}
                      onClick={() => toggleRowDetails(row.id)}
                    >
                      <ChevronDown aria-hidden="true" />
                    </button>
                  </th>
                  {/* FB-113 v2: the documents group, one headed column per
                      field in the QA order. Owner ruling 10/12/2026: only the
                      Số tờ khai cell opens the documents editor (SIL-477 —
                      the cell click is the single trigger); Bill/Booking,
                      Nhập/Xuất and Hãng tàu render display-only — the editor
                      behind Số tờ khai already carries those fields. Those
                      three are COPYABLE: a click opens nothing there, not
                      even the row's lot editor, so their values can be
                      selected and copied. */}
                  <td data-label="Bill/Booking" className="shipment-container-ledger__cell--copyable">
                    {editableCell(row, 'documents', false,
                      <div className="shipment-container-ledger__multiline">
                        <strong className="shipment-container-ledger__code" title={row.billOrBookNumber || undefined}>{fallback(row.billOrBookNumber, 'Chưa có Bill/Booking')}</strong>
                      </div>)}
                  </td>
                  <td data-label="Số tờ khai" className={cellClassName(documentsEditable, 'documents')}>
                    {editableCell(row, 'documents', documentsEditable,
                      <div className="shipment-container-ledger__multiline">
                        <span className="shipment-container-ledger__code" title={row.declarationNumber || undefined}>{fallback(row.declarationNumber, 'Chưa có tờ khai')}</span>
                      </div>,
                      { cellLabel: 'Số tờ khai' })}
                  </td>
                  <td data-label="Nhập/Xuất" className="shipment-container-ledger__cell--copyable">
                    {editableCell(row, 'documents', false,
                      <div className="shipment-container-ledger__multiline">
                        <b className={`shipment-container-ledger__direction shipment-container-ledger__direction--${row.direction?.toLowerCase() ?? 'unknown'}`}>{directionLabel(row.direction, isLclRow)}</b>
                      </div>)}
                  </td>
                  <td data-label="Hãng tàu" className="shipment-container-ledger__cell--copyable">
                    {editableCell(row, 'documents', false,
                      <div className="shipment-container-ledger__multiline">
                        {/* SIL-824: at the 96px floor a rare over-line name
                            ("HK/HPG202610017:"-class) takes the house emergency
                            break — the title keeps the full value reachable
                            (wrap-not-truncate doctrine). Owner ruling
                            10/12/2026: display-only on every row — the carrier
                            edits only inside the documents editor (which gates
                            the field to FCL, SIL-1373). */}
                        <span title={row.shippingLineName || undefined}>{fallback(row.shippingLineName, 'Chưa có hãng tàu')}</span>
                      </div>)}
                  </td>
                  <td data-label="Thông số container" className={cellClassName(containerEditable, 'container')}>
                    {editableCell(row, 'container', containerEditable, <div className="shipment-container-ledger__multiline">
                      {/* Card 161026232339 §II.3.1: a lot-level row prints the
                          chosen cước classes ("Lô hàng lẻ | Thu: Xe 3.5T |
                          Trả: Xe 10T") instead of the retired hard-coded
                          "Không có container" — the lot HAS no container, but
                          that string said nothing about how it bills. The
                          phrase modifier wraps that sentence-like line; real
                          container numbers keep the whole-token nowrap law
                          (SIL-516 doctrine sweep). */}
                      <strong
                        className={row.isLotLevel ? 'shipment-container-ledger__code shipment-container-ledger__code--phrase' : 'shipment-container-ledger__code'}
                        title={row.isLotLevel ? undefined : (row.containerNumber || undefined)}
                      >{row.isLotLevel ? lotSpecLine(row, lotRevCode) : fallback(row.containerNumber, `Container số ${row.ordinal}`)}</strong>
                      {row.classification === 'LCL'
                        ? (lotRevCode == null && row.costVehicleClassCode == null
                          && <span className="shipment-container-ledger__missing">Chưa chọn loại xe tính cước</span>)
                        : row.isLotLevel
                          // SIL-1526: a container-less SINGLE/COMBINED lot has no
                          // container type and no LCL truck classes — neutral,
                          // not the LCL "Chưa chọn loại xe tính cước" hint.
                          ? null
                          : <span>{fallback(row.containerTypeLabel, 'Chưa rõ loại container')}</span>}
                      {/* SIL-548 (spec 23/10 §4.1) — the lot's own CƯỚC THU
                          KHÁCH output lives ON the row: the muted label's
                          action (the card 191026181942 one-label law), the
                          same in-cell pattern as the BKS plate editors.
                          SIL-1526 follow-through: cước-thu khách is an LCL
                          output — a container-less SINGLE/COMBINED lot gets no
                          LCL controls. */}
                      {row.classification === 'LCL' && (
                        <InlineEditHost
                          editing={revFactsRowId === row.id}
                          label={`Sửa cước thu khách cho lô ${row.billOrBookNumber || 'hàng lẻ'}`}
                          trigger={(
                            <button
                              type="button"
                              className="shipment-container-ledger__missing-fields-toggle"
                              aria-label={`Sửa cước thu khách cho lô ${row.billOrBookNumber || 'hàng lẻ'}`}
                              onClick={() => openRevFactsEditor(row)}
                            >Sửa cước thu khách</button>
                          )}
                          editor={(
                            <LotRevFactsEditor
                              row={row}
                              initialClassCode={lotRevCode}
                              initialPrice={revManualPriceFor(row)}
                              onClose={() => setRevFactsRowId(null)}
                              onRevSaved={(saved) => {
                                setRevOverrides((prev) => new Map(prev).set(row.shipmentId, saved));
                              }}
                            />
                          )}
                        />
                      )}
                      {/* SIL-1142 — the group's own inverse verb rides the
                          facts that show it (FB-093: an action never
                          separates from the state it acts on): a lot-level
                          row inside a REV or COST merge renders the shared
                          Tách nhóm action — confirm dialog + the existing
                          `POST /shipments/lcl/unmerge-group` channel, the
                          same one the settlement boards run. Gated by the
                          page's role decision (showGroupUnmerge). */}
                      {row.isLotLevel && showGroupUnmerge && (row.revGroupId != null || row.costGroupId != null) && (
                        <UnmergeRevGroupAction
                          id={`ledger-tach-nhom-${row.shipmentId}`}
                          groupId={(row.revGroupId ?? row.costGroupId) as string}
                          dimension={row.revGroupId != null ? 'REV' : 'COST'}
                          lotRef={row.billOrBookNumber || `lô #${row.shipmentId}`}
                          disabledReason={null}
                          onUnmerged={() => onRevGroupUnmerged?.()}
                        />
                      )}
                      {row.isCombined && <span className="shipment-container-ledger__combined">Đóng kết hợp</span>}
                    </div>)}
                  </td>
{!isHidden('route') && (<td data-label="Nâng / hạ" className={cellClassName(routeEditable, 'route')}>
                    {/* Card 261022093846 (Zalo 22/10): an LCL lot has NO
                        nâng/hạ concept — its real operating points are Điểm
                        đóng hàng / Điểm trả hàng, resolved server-side from
                        the lot's own intake data (kho CFS + nhà máy,
                        direction-swapped). The lot row prints them under
                        Đóng/Trả labels with the law in a tooltip — never the
                        container rows' "Chưa cập nhật" placeholder, which
                        read like data that would never arrive. Container
                        rows keep the Nâng/Hạ pair untouched. */}
                    {editableCell(row, 'route', routeEditable, row.isLotLevel
                      ? (
                        <div
                          className="shipment-container-ledger__route shipment-container-ledger__route--lot"
                          title={`Lô không có container: không nâng/hạ — đóng tại ${row.liftSite ?? 'chưa rõ'}, trả tại ${row.dropoffSite ?? 'chưa rõ'}`}
                        >
                          <span><small>Đóng</small>{fallback(row.liftSite, '—')}</span>
                          <span><small>Trả</small>{fallback(row.dropoffSite, '—')}</span>
                        </div>
                      )
                      : <div className="shipment-container-ledger__route" title={[row.liftSite && `Nâng: ${row.liftSite}`, row.dropoffSite && `Hạ: ${row.dropoffSite}`].filter(Boolean).join(' — ') || undefined}><span><small>Nâng</small>{fallback(row.liftSite, 'Chưa cập nhật')}</span><span><small>Hạ</small>{fallback(row.dropoffSite, 'Chưa cập nhật')}</span></div>)}
                    {editError?.rowId === row.id && <span className="shipment-container-ledger__edit-error" role="alert">{editError.message}</span>}
                  </td>)}
{!isHidden('schedule') && (<td data-label="Lịch trình" className={cellClassName(row.customerAppointmentEditable, 'schedule')}>
                    {editableCell(row, 'schedule', row.customerAppointmentEditable, <div className="shipment-container-ledger__multiline shipment-container-ledger__schedule ops-schedule">
                      {missingDate && <Badge size="sm" color="warning" className="shipment-container-ledger__schedule-gap"><CalendarOff aria-hidden="true" />Thiếu ngày vận chuyển</Badge>}
                      <strong className={hasSchedule ? 'ops-schedule__datetime' : undefined}>{hasAppointment
                        ? [formatISODate(appointmentInput.slice(0, 10), { empty: 'Chưa có ngày' }), scheduleTime].filter(Boolean).join(' ')
                        : hasLotSchedule
                          ? (lotScheduleInstant
                            // SIL-645 (id 750): the lot's stored/derived
                            // instant renders the full "DD/MM/YYYY HH:mm" —
                            // the bare EDD day below stays the last resort
                            // (SIL-586: never fabricate a 00:00).
                            ? formatDateTimeShort(lotScheduleInstant)
                            : formatISODate(lotScheduleDate, { empty: '—' }))
                          : 'Chưa có lịch hẹn'}</strong><span>{hasAppointment
                        ? (row.direction === 'IMPORT' ? 'trả hàng' : 'đóng hàng')
                        : hasLotSchedule
                          ? 'Ngày vận chuyển'
                          : row.isLotLevel ? 'Chốt trên Tổng quan lô hàng' : 'Cập nhật theo từng container'}</span>
                      {/* SIL-1135 (KB Chương 3 layout): PHÂN LOẠI rides the
                          Lịch trình line, not the container cell — the label
                          sits beside the schedule on every row, per-row values
                          kept when containers genuinely differ. */}
                      <span className="shipment-container-ledger__container-classification">{lclClassificationLabel(row)}</span>
                    </div>)}
                  </td>)}
{!isHidden('vehicle') && (<td data-label="Phân xe" className={cellClassName(vehicleEditable, 'vehicle', [
                  missingVehicleToday ? 'shipment-container-ledger__vehicle-pending' : '',
                  // SIL-516: an open BKS plate editor claims the full card row
                  // on card layouts (see __cell--plate-open in the page CSS) —
                  // a half-row cell squeezed the combobox below its
                  // full-placeholder width even at 390px.
                  plateEditor?.rowId === row.id ? 'shipment-container-ledger__cell--plate-open' : '',
                ].filter(Boolean).join(' ') || undefined)}>
                    {editableCell(row, 'vehicle', vehicleEditable, <div className="shipment-container-ledger__multiline shipment-container-ledger__vehicle">
                      {/* Card 20260922_24: the dispatch state ("Chờ phân xe") lives
                          in the Trạng thái cell; repeating it here as a badge made
                          one row read the same status twice. The amber cell tint
                          (__vehicle-pending) keeps the attention cue without the
                          duplicate label. */}
                      {row.classification === 'LCL' ? (
                        !hasLotAllocation ? (
                          <>
                            <span className="shipment-container-ledger__missing">Chưa phân xe</span>
                            {/* SIL-503: the pending lot's "phân xe" act on this
                                board is entering BKS thực — an ACTION under the
                                muted label, never a second data line (card
                                191026181942's one-label law stays intact). */}
                            <InlineEditHost
                              editing={lotActualEditing}
                              label={`Nhập BKS thực cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                              trigger={(
                                <button
                                  type="button"
                                  className="shipment-container-ledger__missing-fields-toggle"
                                  aria-label={`Nhập BKS thực cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                                  onClick={() => openBillingEditor(row, 'actual')}
                                >Nhập BKS thực</button>
                              )}
                              editor={billingPlateEditor(row, 'actual')}
                            />
                            {/* SIL-548 (spec 23/10 §4.1 field 3): BKS báo khách
                                is a LOT-level CUS output — reachable even while
                                Điều vận chưa gán xe (the editor ghosts the BKS
                                thực fallback). QA id 615 re-confirm: the save
                                itself persisted (POST /lcl/truck 200, wire +
                                DB carried the plate) but the pending branch
                                never PRINTED the stored Ảo — before or after
                                reload the cell looked untouched, so the save
                                read as a no-op. A stored plate renders the
                                same pill the allocated branch uses
                                (billingPlateTrigger, override-aware so the
                                save shows without waiting for the refetch);
                                the bare entry action is for the empty state. */}
                            <InlineEditHost
                              editing={lotBillingEditing}
                              label={`Nhập BKS ảo cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                              trigger={lotBillingPlate
                                ? billingPlateTrigger(row, lotBillingPlate)
                                : (
                                  <button
                                    type="button"
                                    className="shipment-container-ledger__missing-fields-toggle"
                                    aria-label={`Nhập BKS ảo cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                                    onClick={() => openBillingEditor(row, 'billing')}
                                  >Nhập BKS ảo</button>
                                )}
                              editor={billingPlateEditor(row, 'billing')}
                            />
                          </>
                        ) : (
                        <>
                          {/* Card 161026232339 §II.3.1 — two lines for Hàng lẻ:
                              BKS thực (display) then BKS báo khách (Ảo), which
                              is click-to-edit. Card 191026181942: the name slot
                              of the composite is "—" (en dash) when N/A — the
                              unallocated case never reaches this branch. */}
                          <strong>{`${row.carrierName?.trim() || '—'} - BKS Thực: ${lotActualPlate}`}</strong>
                          <InlineEditHost
                            editing={lotBillingEditing}
                            label={`Sửa BKS ảo cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                            trigger={lotBillingDiffers
                              ? billingPlateTrigger(row, lotBillingPlate)
                              : (
                                <button
                                  type="button"
                                  className="shipment-container-ledger__missing-fields-toggle"
                                  aria-label={`Sửa BKS ảo cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                                  onClick={() => openBillingEditor(row, 'billing')}
                                >BKS ảo</button>
                              )}
                            editor={billingPlateEditor(row, 'billing')}
                          />
                          {/* SIL-503 — BKS thực quick edit: the composite stays
                              static text (FB-093a's law), the action lives on
                              its own trigger under the Ảo line. */}
                          <InlineEditHost
                            editing={lotActualEditing}
                            label={`BKS thực cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                            trigger={(
                              <button
                                type="button"
                                className="shipment-container-ledger__missing-fields-toggle"
                                aria-label={`BKS thực cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                                onClick={() => openBillingEditor(row, 'actual')}
                              >BKS thực</button>
                            )}
                            editor={billingPlateEditor(row, 'actual')}
                          />
                          {/* CR-011.2 Q2 — partial assignment names itself: the
                              lot's cell keeps the two composite lines but adds
                              the muted remainder count when only some of its
                              containers carry a carrier/plate. */}
                          {lotContainersUnassigned > 0 && lotContainersAssigned > 0 && (
                            <span className="shipment-container-ledger__missing">Còn {lotContainersUnassigned} cont chưa phân xe</span>
                          )}
                        </>
                        )
                      ) : row.isLotLevel ? (
                        // SIL-1526 follow-through: a container-less non-LCL lot
                        // (SINGLE/COMBINED) carries no hàng-lẻ dispatch chrome —
                        // no "Nhập BKS thực/ảo" editors. The cell stays a neutral
                        // pending/done line ("Chưa phân xe" pending label law,
                        // card 191026181942).
                        !hasLotAllocation ? (
                          <span className="shipment-container-ledger__missing">Chưa phân xe</span>
                        ) : (
                          // CR-011.2 Q2 restoration (SIL-1526 r33 D2 follow-through):
                          // the remainder count is dispatch-status info, not
                          // hàng-lẻ chrome — any partly assigned lot-level row
                          // (COMBINED/SINGLE/LCL alike) names its unassigned
                          // remainder. D2 invariant stands: no BKS editors, no
                          // hàng-lẻ labels here.
                          <>
                            <strong>{`${row.carrierName?.trim() || '—'} - BKS Thực: ${lotActualPlate}`}</strong>
                            {lotContainersUnassigned > 0 && lotContainersAssigned > 0 && (
                              <span className="shipment-container-ledger__missing">Còn {lotContainersUnassigned} cont chưa phân xe</span>
                            )}
                          </>
                        )
                      ) : lotBillingDiffers ? (
                        <>
                          {/* Card 171026000407 §II.3.1: "hoặc khi có gán Xe ảo
                              khác Xe thực tế" — a container row whose BKS báo
                              khách differs from BKS thực prints the same two
                              lines as the lot-level branch, the Ảo line
                              click-to-edit. Equal or absent keeps the
                              single-plate cell below byte-for-byte. */}
                          <strong>{`${row.carrierName?.trim() || '—'} - BKS Thực: ${lotActualPlate}`}</strong>
                          <InlineEditHost
                            editing={lotBillingEditing}
                            label={`Sửa BKS ảo cho lô ${row.billOrBookNumber ?? row.shipmentId}`}
                            trigger={billingPlateTrigger(row, lotBillingPlate)}
                            editor={billingPlateEditor(row)}
                          />
                        </>
                      ) : (
                        <>
                          {row.carrierName
                            ? <NameCell as="strong" name={row.carrierName} />
                            : <span className="shipment-container-ledger__missing">Chưa phân xe</span>}
                          {row.plateNumber ? (
                            <span className="shipment-container-ledger__plate">{row.plateNumber}</span>
                          ) : row.carrierType === 'EXTERNAL' ? null : (
                            <BadgeWithDot size="sm" color="warning" className="shipment-container-ledger__plate--missing">Chưa gán biển số</BadgeWithDot>
                          )}
                          {/* SIL-714 (Spec I.4e) — Cập nhật biển số lives in
                              the cell that read "CUS sẽ bổ sung": the operator
                              fills the actual plate without leaving the
                              workboard. Own-fleet rows keep their plate on the
                              plan (Hủy phân xe law) — never here. SIL-731
                              removed the deferred badge itself; an external row
                              awaiting its plate renders blank here. */}
                          {onUpdateExternalPlate && canUpdateExternalTripPlate(row) && (
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm shipment-container-ledger__plate-update"
                              aria-label={`Cập nhật biển số xe ngoài cho ${row.containerNumber?.trim() || row.billOrBookNumber || `cont ${row.ordinal}`}`}
                              onClick={() => onUpdateExternalPlate(row)}
                            >
                              Cập nhật biển số
                            </button>
                          )}
                        </>
                      )}
                      {/* SIL-1508 (DIS-09) — discoverable readback: the saved
                          external driver contact prints beside carrier + plate
                          on every cell shape (one line, no fetch). */}
                      {(row.externalDriverName || row.externalDriverPhone) && (
                        <span className="shipment-container-ledger__driver-contact">
                          {`Tài xế: ${[row.externalDriverName, row.externalDriverPhone].filter(Boolean).join(' · ')}`}
                        </span>
                      )}
                    </div>)}
                  </td>)}
            {/* SIL-945 — the KB §3.1.7 freight cells: two-line money cell,
                amount above, invoice number(s) below; '—' never a 0. */}
            {!isHidden('outboundFreight') && (<>
              <td data-label="Cước đầu ra · Vận chuyển"><FreightMoneyCell amount={row.freightGroups?.outbound.transport.amount ?? null} invoices={row.freightGroups?.outbound.transport.invoiceNumbers} /></td>
              <td data-label="Cước đầu ra · Làm hàng"><FreightMoneyCell amount={row.freightGroups?.outbound.handling.amount ?? null} invoices={row.freightGroups?.outbound.handling.invoiceNumbers} /></td>
              <td data-label="Cước đầu ra · Phát sinh"><FreightMoneyCell amount={row.freightGroups?.outbound.incidental.amount ?? null} invoices={row.freightGroups?.outbound.incidental.invoiceNumbers} /></td>
              <td data-label="Cước đầu ra · Tổng cước"><FreightMoneyCell amount={row.freightGroups?.outbound.total ?? null} total /></td>
            </>)}
            {!isHidden('inboundFreight') && (<>
              <td data-label="Cước đầu vào · Vận chuyển"><FreightMoneyCell amount={row.freightGroups?.inbound.transport.amount ?? null} invoices={row.freightGroups?.inbound.transport.invoiceNumbers} /></td>
              <td data-label="Cước đầu vào · Làm hàng"><FreightMoneyCell amount={row.freightGroups?.inbound.handling.amount ?? null} invoices={row.freightGroups?.inbound.handling.invoiceNumbers} /></td>
              <td data-label="Cước đầu vào · Phát sinh"><FreightMoneyCell amount={row.freightGroups?.inbound.incidental.amount ?? null} invoices={row.freightGroups?.inbound.incidental.invoiceNumbers} /></td>
              <td data-label="Cước đầu vào · Tổng cước"><FreightMoneyCell amount={row.freightGroups?.inbound.total ?? null} total /></td>
            </>)}
            {!isHidden('chiHo') && (<>
              <td data-label="Phí chi hộ · CSHT"><FreightMoneyCell amount={row.freightGroups?.chiHo.csht.amount ?? null} invoices={row.freightGroups?.chiHo.csht.invoiceNumbers} /></td>
              <td data-label="Phí chi hộ · Nâng"><FreightMoneyCell amount={row.freightGroups?.chiHo.lift.amount ?? null} invoices={row.freightGroups?.chiHo.lift.invoiceNumbers} /></td>
              <td data-label="Phí chi hộ · Hạ"><FreightMoneyCell amount={row.freightGroups?.chiHo.drop.amount ?? null} invoices={row.freightGroups?.chiHo.drop.invoiceNumbers} /></td>
              <td data-label="Phí chi hộ · Khác"><FreightMoneyCell amount={row.freightGroups?.chiHo.other.amount ?? null} invoices={row.freightGroups?.chiHo.other.invoiceNumbers} /></td>
            </>)}
{!isHidden('notes') && (<td data-label="Ghi chú" className={cellClassName(row.shipmentNotesEditable, 'notes')}>
                    {editableCell(row, 'notes', row.shipmentNotesEditable, <div className="shipment-container-ledger__multiline shipment-container-ledger__notes">
                      {row.customerNotes && <strong>{displayNote(row.customerNotes)}</strong>}
                      {row.operationalNotes && <span>{displayNote(row.operationalNotes)}</span>}
                      {!row.customerNotes && !row.operationalNotes && <span className="shipment-container-ledger__missing">—</span>}
                    </div>)}
                  </td>)}
{!isHidden('status') && (<td data-label="Trạng thái" className="shipment-container-ledger__cell--status">
                    <div className="shipment-container-ledger__multiline">
                      <span className={`shipment-container-ledger__dispatch-badge shipment-container-ledger__dispatch-badge--${row.dispatchStatus.toLowerCase()}`}>{DISPATCH_STATUS[row.dispatchStatus].label}</span>
                      {/* KB spec/2 §2.2.5 — the carrier payment-term reason
                          reads where the status reads: while the carrier↔
                          supplier link is broken, every row carrying that
                          trip explains its undetermined hạn thanh toán
                          (server-derived read-time field). */}
                      {row.paymentTermWarning && (
                        <span className="shipment-container-ledger__row-warning" role="status">{row.paymentTermWarning}</span>
                      )}
                      {/* SIL-592 (id 692) — the CUS staff close: a live
                          external trip is closable right where its dispatch
                          status reads (xe ngoài không dùng app). The row gate
                          keeps OWN/terminal/planned rows clean. */}
                      {onCompleteExternalTrip && canCompleteExternalTrip(row) && (
                        <ExternalTripCompleteAction
                          identity={row.containerNumber?.trim() || row.billOrBookNumber?.trim() || `cont ${row.ordinal}`}
                          onComplete={() => onCompleteExternalTrip(row)}
                        />
                      )}
                      {/* SIL-863 — the Copy giờ hẹn affordance lives in the
                          Trạng thái cell now (the Thao tác column is retired
                          with the Bảng 2 ten-column table): this row's giờ
                          hẹn lands on every row of ITS OWN lot that is still
                          without one, in one server call. The status cell —
                          like the missing-fields toggles above — is a plain
                          cell, never an editable trigger, so the control
                          stays at rest, one real button (never nested in the
                          Lịch trình cell's editor trigger). Only rows that
                          can actually source a copy carry it. */}
                      {canCopyFrom(row) && onCopyAppointment != null && (
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm shipment-container-ledger__copy"
                          aria-label={`Copy giờ hẹn của container ${row.containerNumber || row.ordinal} sang các container chưa có lịch`}
                          title="Copy giờ hẹn của dòng này sang mọi container trong lô chưa có lịch"
                          disabled={copyingRowId != null || activeEdit != null}
                          onClick={() => void submitCopyAppointment(row)}
                        >Copy giờ hẹn</button>
                      )}
                      {row.informationStatus === 'MISSING' && (
                        <ShipmentMissingFieldsSummary
                          row={row}
                          missingFields={row.missingFields}
                          editableModes={{
                            documents: documentsEditable,
                            container: containerEditable,
                            route: routeEditable,
                            schedule: row.customerAppointmentEditable,
                            vehicle: vehicleEditable,
                          }}
                          editLocked={activeEdit != null || editLoadingRowId === row.id}
                          onStartEdit={onStartEdit}
                        />
                      )}
                    </div>
                  </td>)}
                </tr>
              );
            })}
          </tbody>
        </table>
        {footer}
      </div>
    </>
  );
}
