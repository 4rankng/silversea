import { Copy, Eye, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { CatalogData } from '../../../api/tripClient';
import type { OperationalSite } from '../../../api/shipmentClient';
import { useClickOutside } from '../../../hooks/useClickOutside';
import { usePopoverPosition } from '../../../hooks/usePopoverPosition';
import { formatDateTime24, formatWeight } from '../../../lib/format';
import {
  USearchableField as SearchableField,
  UTextField as TextField,
} from './uui-fields';
import { UDateTimeField as DateTimeField } from './uui-datetime-field';
import { ShipmentContainerCell } from './ShipmentContainerCell';
import { DeclarationInlineCell } from '../detail/DeclarationInlineCell';
import { buildFactoryOptionSearchText } from './ShipmentCreateContainerRow.factorySearch';
import { ContainerTypeCellPicker } from './ContainerTypeCellPicker';
import type { ShipmentContainerDraft } from './shipment-create-model';
import './ShipmentDeclarationInline.css';

type ContainerRow = ShipmentContainerDraft;

function formatContainerAppointment(value: string) {
  return formatDateTime24(value) || value;
}

export interface ShipmentCreateContainerRowProps {
  row: ContainerRow;
  index: number;
  containersLength: number;
  /** SIL-1266: nullable on the pinned-lot routes — a view/edit whose catalog
   *  fetch failed or a portal-stripped blob still renders the lot, with the
   *  catalog-backed labels degrading through the `?? []` fallbacks below. */
  catalogs: CatalogData | null;
  operationalSites: OperationalSite[];
  /** SIL-513: the STT hover copy duplicates the row right below itself. */
  onDuplicate: (fromKey: string) => void;
  /** FB-009: surfaces the copied text for the workspace's "Đã copy" toast. */
  onAppointmentCopied?: (formatted: string) => void;
  updateContainer: (key: string, field: keyof Omit<ContainerRow, 'key'>, value: string) => void;
  removeContainer: (row: ContainerRow, scope: HTMLTableRowElement | null) => void;
  selectContainerFactory: (key: string, value: string) => void;
  containerFactoryCustomText: (key: string, text: string) => void;
  containerRouteCustomText: (key: string, text: string) => void;
  portCustomText: (key: string, field: 'pickupPortId' | 'dropoffPortId', rawField: 'rawPickupPortName' | 'rawDropoffPortName', text: string) => void;
  setRouteDialogTargetKey: (key: string) => void;
  setRouteDialogInitialName: (name: string) => void;
  setRouteDialogOpen: (open: boolean) => void;
  setPortDialog: (val: { open: boolean; target: { key: string; field: 'pickupPortId' | 'dropoffPortId'; name: string } | null }) => void;
  issueByField: Map<string, string>;
  isAdHoc: boolean;
  customerId: string;
  sitesLoading: boolean;
  /** SIL-626 (id 730): the dropdown's "+ Thêm nhà máy..." footer opens the
   *  workspace quick-add dialog (the customer-not-chosen gate lives there). */
  onAddFactory: () => void;
  saving: boolean;
  viewMode?: boolean;
  /** SIL-720 (id 840): on the lot page (view mode) the SỐ TỜ KHAI cell edits
   *  INLINE — the same shared cell the dispatch grid uses. The context carries
   *  the lot identity + version (the container-line command guards a stale
   *  write), the writer gate and the refresh after the save (the FB-109
   *  auto-copy fills the lot's still-empty sibling containers). */
  declarationContext?: {
    /** The lot that owns the container — null when the workspace has no
     *  pinned lot yet (the command must never target a made-up id). */
    shipmentId: number | null;
    version: number | null;
    canEdit: boolean;
    /** SIL-789 (KB Ch3 §3.4.3): the lot carries an accounting lock — the cell
     *  is dead server-side, so it names the lock instead of reading as a bug. */
    lockedReason?: string;
    onSaved: () => void;
  };
  routeOptions: { value: string; label: string }[];
  portOptions: { value: string; label: string }[];
  /** SIL-653: container number input is locked once lot is dispatched */
  dispatchedLocked?: boolean;
  /** SIL-1160 (K10.16): the Sửa lô form offers per-row Xóa even on the last
   *  row — a persisted container may leave the lot (the save's reconcile
   *  re-asserts the row set). Create mode keeps its >1 gate (a fresh sheet
   *  never renders zero rows). */
  isEditMode?: boolean;
  /** SIL-1161 (KB 10.2.1): opens the nhà máy details dialog for the row's
   *  picked factory (Địa chỉ, MST, liên hệ…). Absent → no detail affordance
   *  renders (Lệnh chạy ngoài's typed-only factories have no data to show). */
  onOpenFactoryDetail?: (site: OperationalSite) => void;
}

export function ShipmentCreateContainerRow({
  row,
  index,
  containersLength,
  catalogs,
  operationalSites,
  onDuplicate,
  onAppointmentCopied,
  updateContainer,
  removeContainer,
  selectContainerFactory,
  containerFactoryCustomText,
  containerRouteCustomText,
  portCustomText,
  setRouteDialogTargetKey,
  setRouteDialogInitialName,
  setRouteDialogOpen,
  setPortDialog,
  issueByField,
  isAdHoc,
  customerId,
  sitesLoading,
  onAddFactory,
  saving,
  viewMode = false,
  declarationContext,
  routeOptions,
  portOptions,
  dispatchedLocked = false,
  isEditMode = false,
  onOpenFactoryDetail,
}: ShipmentCreateContainerRowProps) {
  const containerType = (catalogs?.containerTypes ?? []).find((item) => String(item.id) === row.containerTypeId);
  // SIL-720 (id 840): the lot page (view mode) edits the tờ khai INLINE. The
  // cell needs the persisted container id and the lot version; without them
  // the container-line command has nothing to write, so the cell keeps the
  // frozen input it has always shown.
  const declarationInline = viewMode
    && declarationContext != null
    && declarationContext.canEdit
    && declarationContext.shipmentId != null
    && row.id != null
    && declarationContext.version != null
    ? {
      shipmentId: declarationContext.shipmentId,
      containerId: row.id,
      version: declarationContext.version,
      onSaved: declarationContext.onSaved,
    }
    : null;
  const pickupPort = (catalogs?.ports ?? []).find((item) => String(item.id) === row.pickupPortId);
  const dropoffPort = (catalogs?.ports ?? []).find((item) => String(item.id) === row.dropoffPortId);
  const factory = operationalSites.find((site) => String(site.id) === row.operationalSiteId);
  // Card 20261002_272: open handle for the paired-field Tab hand-off.
  const typePickerOpenApi = useRef<{ open: () => void } | null>(null);
  // SIL-552 (QA 29/10) — the LOẠI / TRỌNG LƯỢNG group lines are ghost lines
  // (label + value only): clicking a line opens the shared floating editor
  // (FloatingCellEditor, SIL-631) instead of editing inside the cell — the
  // same owner decision the drawer's SỐ CONTAINER cell already runs. One
  // line edits at a time; the draft is row-local (the create form commits
  // into the draft row, no API call per line).
  const [openLine, setOpenLine] = useState<'type' | 'weight' | 'volume' | null>(null);
  const [weightDraft, setWeightDraft] = useState('');
  const [volumeDraft, setVolumeDraft] = useState('');
  const typeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const weightTriggerRef = useRef<HTMLButtonElement | null>(null);
  const volumeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const typePanelRef = useRef<HTMLDivElement | null>(null);
  const weightPanelRef = useRef<HTMLDivElement | null>(null);
  const volumePanelRef = useRef<HTMLDivElement | null>(null);
  // The 20261002_272 hand-off asks the LOẠI menu to be open the moment its
  // line opens (Tab leaving SỐ): the picker mounts inside the panel, so the
  // open() call waits for the mount effect below.
  const typeMenuOnOpenRef = useRef(false);
  const panelIdBase = useId();
  const typePanelId = `${panelIdBase}-type-editor`;
  const weightPanelId = `${panelIdBase}-weight-editor`;
  const volumePanelId = `${panelIdBase}-volume-editor`;
  const typeError = issueByField.get(`container-${row.key}-type`);
  const weightSeed = row.cargoWeightKg;
  const volumeSeed = row.cargoVolumeCbm;

  const openGroupLine = (line: 'type' | 'weight' | 'volume', openMenu = false) => {
    typeMenuOnOpenRef.current = line === 'type' && openMenu;
    setWeightDraft(line === 'weight' ? weightSeed : '');
    setVolumeDraft(line === 'volume' ? volumeSeed : '');
    setOpenLine((current) => (current === line ? null : line));
  };
  const closeGroupLine = (line: 'type' | 'weight' | 'volume', restoreFocus: boolean) => {
    setOpenLine((current) => (current === line ? null : current));
    if (restoreFocus) {
      const triggerByLine = { type: typeTriggerRef, weight: weightTriggerRef, volume: volumeTriggerRef };
      triggerByLine[line].current?.focus();
    }
  };
  const commitWeight = () => {
    const next = weightDraft.trim();
    if (next === weightSeed.trim()) {
      closeGroupLine('weight', true);
      return;
    }
    updateContainer(row.key, 'cargoWeightKg', next);
    closeGroupLine('weight', true);
  };
  // SIL-917 (KB §3.2.5): the Thể tích (CBM) line commits like the weight
  // line — an unchanged draft closes, an emptied draft is a real clear, and
  // the value rides the row draft into the create payload (the model maps
  // blank → null, so an untouched cell never reaches the wire).
  const commitVolume = () => {
    const next = volumeDraft.trim();
    if (next === volumeSeed.trim()) {
      closeGroupLine('volume', true);
      return;
    }
    updateContainer(row.key, 'cargoVolumeCbm', next);
    closeGroupLine('volume', true);
  };
  const commitType = (value: string) => {
    updateContainer(row.key, 'containerTypeId', value);
    closeGroupLine('type', true);
  };

  // Focus lands ONCE per panel opening; the Tab hand-off additionally opens
  // the picker menu after the combobox exists (the 272 contract: leaving SỐ
  // opens the LOẠI menu exactly once — bare focus alone stays closed).
  //
  // SIL-656 (id 763): the TRỌNG LƯỢNG card joins this effect. It used to be
  // guarded on `openLine !== 'type'`, so opening it left document.activeElement
  // on the "Nhập kg" trigger and the operator had to click the input a second
  // time (staging ed0056e1, role CUS). The panel is row-scoped (weightPanelRef
  // belongs to THIS row), so the focus lands on the right line's input in a
  // multi-row table. focus()+select() is the house pattern for numeric
  // table-cell editors (DispatchContainerNumberCell): the seeded draft is the
  // persisted weight, so selecting lets the operator type straight over it.
  useEffect(() => {
    if (openLine !== 'type' && openLine !== 'weight' && openLine !== 'volume') return;
    const frame = requestAnimationFrame(() => {
      if (openLine === 'weight' || openLine === 'volume') {
        const panel = openLine === 'weight' ? weightPanelRef : volumePanelRef;
        const input = panel.current?.querySelector<HTMLInputElement>('input');
        input?.focus();
        input?.select();
        return;
      }
      const input = typePanelRef.current?.querySelector<HTMLElement>('input, [role="combobox"]');
      input?.focus();
      if (typeMenuOnOpenRef.current) {
        typeMenuOnOpenRef.current = false;
        typePickerOpenApi.current?.open();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [openLine]);
  const factoryName = factory?.shortName || factory?.name || (isAdHoc ? row.rawFactoryName : '');
  // SIL-1155 (HOT-01): in theo-nhà-máy mode the route follows the factory —
  // a chosen factory's own route auto-fills and locks ('Theo nhà máy'), and
  // with NO factory chosen the field locks too (a free route pick before its
  // factory is the exact HOT-01 leak). A chosen factory without a configured
  // route keeps the manual channel open (TC-CUS-FACTORY-SEARCH-05/08, KB
  // §3.2 exception). Lệnh chạy ngoài keeps its free-text channel.
  const routeFollowsFactory = !isAdHoc && (factory?.routeId != null || !row.operationalSiteId);

  return (
    <tr key={row.key} className="csc-container-row">
      <th scope="row" className="csc-container-row__index">
        {/* SIL-513 (owner 26/10): the copy affordance lives HERE — a small
            icon BESIDE the ordinal on row hover. Click duplicates the row
            (full-value clone right below); the old appointment-copy-down
            behavior moved out with the STT swap. The ordinal stays visible:
            the icon sits next to it, it no longer replaces it. */}
        <span className="csc-container-row__index-row">
          <span className="csc-container-row__desktop-index">{index + 1}</span>
          {!saving && !viewMode && (
            <button
              type="button"
              className="csc-container-row__copy"
              onClick={() => onDuplicate(row.key)}
              title={`Nhân bản dòng ${index + 1} — tạo dòng mới copy toàn bộ giá trị (cont, loại, nhà máy, tuyến, cảng, kg, giờ đóng/trả)`}
              aria-label={`Nhân bản container ${index + 1}`}
            >
              <Copy size={14} aria-hidden="true" />
            </button>
          )}
        </span>
        <span className="csc-container-row__mobile-index">Container {index + 1}</span>
      </th>
      {/* Mobile UX consult 16/10: the stacked phone record groups its fields
          into three labelled sub-sections. Desktop hides these bands
          (.csc-container-row__group below + thead owns the column labels);
          the ≤620px container rules turn them into uppercase dividers. */}
      <td className="csc-container-row__group" aria-hidden="true">Thông tin container</td>
      {/* SIL-508 (owner 26/10) — the drawer's merged SỐ CONTAINER group lands
          on the create form: the cell stacks SỐ / LOẠI / TRỌNG LƯỢNG as three
          micro-labelled, click-to-edit lines (the same value-first per-line
          editors as the standalone cells they replace — SIL-483 ghost-line
          law). The standalone LOẠI CONTAINER / TRỌNG LƯỢNG (KG) columns die
          with the merge. The 20261002_272 Tab hand-off (SỐ → open the LOẠI
          picker) survives: both lines share this cell, in tab order. */}
      <td className="csc-contgroup-cell" data-label="Số container">
        <div className="csc-contgroup">
          <ShipmentContainerCell
            as="div"
            microLabel
            microLabelText="Số"
            label="Số container"
            value={row.containerNumber}
            placeholder="Nhập số container"
            fieldId={`container-${row.key}-number`}
            error={issueByField.get(`container-${row.key}-number`)}
            displayTitle={dispatchedLocked ? 'Lô hàng đã phát lệnh điều xe — chỉ bổ sung trước phát lệnh' : undefined}
            onRevert={(value) => updateContainer(row.key, 'containerNumber', value)}
          >
            <div title={dispatchedLocked ? 'Lô hàng đã phát lệnh điều xe — chỉ bổ sung trước phát lệnh' : undefined}>
              <TextField
                id={`container-${row.key}-number`}
                label="Số container"
                hideLabel
                value={row.containerNumber}
                onChange={(event) => updateContainer(row.key, 'containerNumber', event.target.value.toUpperCase())}
                onKeyDown={(event) => {
                  // Card 20261002_272 (PM 03/10, option a): Tab LEAVING the paired
                  // Số container field opens the Loại container editor's menu
                  // exactly once — a deliberate navigation act. Bare focus and
                  // pass-through stay closed (the 2026-09-21 ruling stands). The
                  // default Tab proceeds: focus lands on the line trigger's
                  // floating editor (SIL-552), then we open its menu.
                  if (event.key === 'Tab' && !event.shiftKey) {
                    window.setTimeout(() => openGroupLine('type', true), 0);
                  }
                }}
                disabled={saving || dispatchedLocked}
                error={issueByField.get(`container-${row.key}-number`)}
              />
            </div>
          </ShipmentContainerCell>
          {/* SIL-552 (QA 29/10) — LOẠI + TRỌNG LƯỢNG are ghost lines: label +
              value trigger; activating a line floats its editor outside the
              table (the drawer's SỐ CONTAINER pattern, owner 28/10). The
              editors stay MOUNTED in the line at rest (invisible — the
              value-first law): the react-aria constraint walk and the
              field order keep treating LOẠI as the first container control,
              exactly as before. The combobox keeps its "+ Thêm" create flow
              inside the floating card (TC-CUS-CREATE-020). */}
          <GroupFloatingLine
            anchorRef={typeTriggerRef}
            cardRef={typePanelRef}
            panelId={typePanelId}
            microLabelText="Loại"
            required
            contractLabel="Loại container *"
            fieldId={`container-${row.key}-type`}
            error={typeError}
            value={containerType?.code ?? ''}
            emptyText="Chọn loại"
            displayTitle={containerType ? `${containerType.code} — ${containerType.name}` : undefined}
            triggerAriaLabel={`Chỉnh sửa loại container — dòng ${index + 1}`}
            panelLabel={`Chỉnh sửa loại container — dòng ${index + 1}`}
            open={openLine === 'type'}
            disabled={saving}
            // SIL-608 remainder (owner 30/10, qa/2026-10-30_sil608_picker_ui):
            // the LOẠI line's own click is a DELIBERATE activation, so it
            // opens the suggestion menu exactly like the 272 Tab hand-off —
            // the old openGroupLine('type') floated a bare caret the operator
            // had to click (or type over) a second time before any option
            // showed, which read as a broken picker ("bấm chọn loại cont…
            // dropdown không lên"). The drawer solved the same narrow panel
            // with a click-to-open listbox (CusLotView "collapses to a bare
            // caret"); the create form keeps the searchable combobox for the
            // "+ Thêm" create flow and opens it on the click instead.
            // Bare focus alone still never opens (the 2026-09-21 law).
            onToggle={() => openGroupLine('type', true)}
            onOpen={() => openGroupLine('type')}
            onClose={() => closeGroupLine('type', false)}
            onCancel={() => closeGroupLine('type', true)}
          >
            <ContainerTypeCellPicker
              value={row.containerTypeId}
              onChange={commitType}
              options={catalogs?.containerTypes ?? []}
              fieldId={`container-${row.key}-type`}
              saving={saving}
              error={typeError}
              openApiRef={typePickerOpenApi}
            />
          </GroupFloatingLine>
          <GroupFloatingLine
            anchorRef={weightTriggerRef}
            cardRef={weightPanelRef}
            panelId={weightPanelId}
            microLabelText="Trọng lượng (kg)"
            contractLabel="Trọng lượng (kg)"
            fieldId={`container-${row.key}-weight`}
            // SIL-930 (KB §3.7.4 K3.99) + CTO 02/12 (SIL-1523): this row is
            // FCL-only, so weight DISPLAYS in tấn ("18.500 kg → 18,5 tấn",
            // vi-VN) via the shared formatWeight — the old local formatter
            // printed bare kg "18.500", reading as 18.500 tấn. The EDIT stays
            // raw kg (contractLabel + unit span below).
            value={formatWeight(row.cargoWeightKg, 'FCL', { empty: '' })}
            emptyText="Nhập kg"
            numeric
            triggerAriaLabel={`Chỉnh sửa trọng lượng — dòng ${index + 1}`}
            panelLabel={`Chỉnh sửa trọng lượng — dòng ${index + 1}`}
            open={openLine === 'weight'}
            disabled={saving}
            onToggle={() => openGroupLine('weight')}
            onOpen={() => openGroupLine('weight')}
            onClose={() => closeGroupLine('weight', false)}
            onCancel={() => closeGroupLine('weight', true)}
          >
            <div className="csc-fline__editor">
              {/* SIL-1523 (QA 08/12): the kg suffix rides INSIDE the ô — the
                  LCL UnitInput law (in-field overlay, never a placeholder) —
                  so the unit stays pinned while the operator types. */}
              <div className="csc-fline__inputwrap">
                <input
                  className="csc-fline__input"
                  type="number"
                  min={0}
                  step={0.01}
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label={`Trọng lượng (kg) — dòng ${index + 1}`}
                  disabled={saving}
                  value={weightDraft}
                  onChange={(event) => setWeightDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Escape') { event.preventDefault(); closeGroupLine('weight', true); }
                    if (event.key === 'Enter') { event.preventDefault(); commitWeight(); }
                  }}
                />
                <span className="csc-fline__unit" aria-hidden="true">kg</span>
              </div>
              <button
                type="button"
                className="csc-fline__save"
                // The button and Enter share ONE guard: a draft equal to the
                // persisted value is nothing to save; an emptied draft IS a
                // real change (the operator cleared the field).
                disabled={weightDraft.trim() === weightSeed.trim()}
                onClick={commitWeight}
              >
                Lưu
              </button>
            </div>
          </GroupFloatingLine>
          {/* SIL-917 (KB §3.2.5): the THỂ TÍCH (CBM) line joins the SỐ / LOẠI /
              TRỌNG LƯỢNG ghost-line group — same value-first click-to-edit
              pattern, optional (no *), unit CBM. Blank stays blank: the model
              maps an empty draft to a null payload field. */}
          <GroupFloatingLine
            anchorRef={volumeTriggerRef}
            cardRef={volumePanelRef}
            panelId={volumePanelId}
            microLabelText="Thể tích"
            contractLabel="Thể tích (CBM)"
            fieldId={`container-${row.key}-volume`}
            value={row.cargoVolumeCbm}
            emptyText="Nhập CBM"
            numeric
            triggerAriaLabel={`Chỉnh sửa thể tích — dòng ${index + 1}`}
            panelLabel={`Chỉnh sửa thể tích — dòng ${index + 1}`}
            open={openLine === 'volume'}
            disabled={saving}
            onToggle={() => openGroupLine('volume')}
            onOpen={() => openGroupLine('volume')}
            onClose={() => closeGroupLine('volume', false)}
            onCancel={() => closeGroupLine('volume', true)}
          >
            <div className="csc-fline__editor">
              <input
                className="csc-fline__input"
                type="number"
                min={0}
                step={0.001}
                inputMode="decimal"
                autoComplete="off"
                aria-label={`Thể tích (CBM) — dòng ${index + 1}`}
                disabled={saving}
                value={volumeDraft}
                onChange={(event) => setVolumeDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'Escape') { event.preventDefault(); closeGroupLine('volume', true); }
                  if (event.key === 'Enter') { event.preventDefault(); commitVolume(); }
                }}
              />
              <span className="csc-fline__unit" aria-hidden="true">CBM</span>
              <button
                type="button"
                className="csc-fline__save"
                disabled={volumeDraft.trim() === volumeSeed.trim()}
                onClick={commitVolume}
              >
                Lưu
              </button>
            </div>
          </GroupFloatingLine>
        </div>
      </td>
      {/* SIL-701/SIL-600 (owner ruling 30/10): per-cont số tờ khai enters at
          create time — one always-editable inline input per row (the number
          is typed, never picked), placed right after the SỐ CONTAINER group
          for parity with the drawer's locked sheet order (STT · Số container
          · Số tờ khai · Nhà máy · …, SIL-508/552 family). Same-lot repeats
          are legal (SIL-521) — no duplicate guard here.

          SIL-720 (id 840): on the lot page (view mode) the same cell becomes
          the SHARED inline declaration cell — click the value, edit it in the
          floating editor, Enter saves (the FB-109 auto-copy to the lot's
          still-empty sibling containers runs server-side; the page refreshes
          to show it). The create/edit path keeps the typed input. */}
      <ShipmentContainerCell
        label="Số tờ khai"
        alwaysVisible
        value={row.declarationNumber}
        placeholder="Nhập số tờ khai"
        fieldId={`container-${row.key}-declaration`}
        onRevert={(value) => updateContainer(row.key, 'declarationNumber', value)}
        mobileFieldChrome
        className={declarationInline ? 'csc-container-cell--inline-declaration' : undefined}
        subValue={viewMode ? declarationContext?.lockedReason : undefined}
      >
        {declarationInline ? (
          <DeclarationInlineCell
            shipmentId={declarationInline.shipmentId}
            containerId={declarationInline.containerId}
            expectedShipmentVersion={declarationInline.version}
            value={row.declarationNumber}
            canEdit
            onSaved={declarationInline.onSaved}
            ariaLabel={`Sửa số tờ khai · ${row.containerNumber.trim() || `container ${index + 1}`}`}
            classNames={{
              body: 'csc-decl-inline',
              value: 'csc-decl-inline__value',
              missing: 'csc-decl-inline__value csc-decl-inline__value--empty',
              trigger: 'csc-decl-inline__trigger',
              editor: 'csc-decl-inline__editor',
              input: 'csc-decl-inline__input',
              hint: 'csc-decl-inline__hint',
            }}
          />
        ) : (
          <TextField
            id={`container-${row.key}-declaration`}
            label="Số tờ khai"
            hideLabel
            value={row.declarationNumber}
            onChange={(event) => updateContainer(row.key, 'declarationNumber', event.target.value)}
            placeholder="Nhập số tờ khai"
            maxLength={50}
            disabled={saving}
          />
        )}
      </ShipmentContainerCell>
      <td className="csc-container-row__group" aria-hidden="true">Lộ trình</td>
      <ShipmentContainerCell
        label={isAdHoc ? 'Nhà máy' : 'Nhà máy *'}
        value={factoryName}
        placeholder={isAdHoc ? 'Chọn hoặc gõ tên nhà máy' : 'Chọn nhà máy'}
        fieldId={`container-${row.key}-factory`}
        error={issueByField.get(`container-${row.key}-factory`)}
        picker
        // Card 171026113500 (FB-006 round 17): a chosen factory must leave the
        // cell as the name — the full combobox and its "Xoá" button must not
        // sit in the DOM beside them. Lệnh chạy ngoài keeps its free-text
        // behaviour (the operator types into the field, so the editor stays
        // put).
        // SIL-628 (id 732, owner 31/10): the factory detail magnifier is
        // RETIRED — its absolute overlay anchored to the section card (the
        // cell had no positioned ancestor on desktop) and landed on the last
        // column's delete button, intercepting its clicks (SIL-629's exact
        // mechanism, measured in qa/2026-10-31_sil619-629/before). No cell
        // renders `actions` anymore; ShipmentContainerCell.css pins every
        // overlay to its own cell so the overlap can never come back.
        collapsePickedEditor={!isAdHoc}
        mobileFieldChrome
        // SIL-1161 (KB 10.2.1): the [Chi tiết] affordance rides the picked
        // factory — in-cell (the cell is its own containing block, SIL-628's
        // containment pin), visible once a factory resolves, opening the
        // house details dialog on click. The retired ⓘ magnifier's overlay
        // bug cannot return: .csc-container-cell is position:relative, and
        // the actions band fades while the picker menu is open.
        actions={factory && onOpenFactoryDetail ? (
          <button
            type="button"
            className="csc-icon-button"
            aria-label="Xem chi tiết nhà máy"
            title="Chi tiết nhà máy"
            onClick={() => onOpenFactoryDetail(factory)}
          >
            <Eye size={15} aria-hidden="true" />
          </button>
        ) : undefined}
      >
        <SearchableField
          id={`container-${row.key}-factory`}
          label="Nhà máy"
          hideLabel
          required={!isAdHoc}
          value={row.operationalSiteId}
          onChange={(value) => selectContainerFactory(row.key, value)}
          options={operationalSites.map((site) => ({
            value: String(site.id),
            label: site.shortName || site.name,
            searchText: buildFactoryOptionSearchText(site),
            // FB-007 round 16: the phone is visible in the option (same
            // contact_phone the detail popover reads); blank stays blank —
            // no "undefined" line for phone-less factories.
            supportingText: site.contactPhone?.trim() || undefined,
          }))}
          placeholder={isAdHoc ? 'Chọn hoặc gõ tên nhà máy' : 'Chọn nhà máy'}
          disabled={(!customerId && !isAdHoc) || sitesLoading || saving}
          error={issueByField.get(`container-${row.key}-factory`)}
          searchable
          allowsCustomValue={isAdHoc}
          {...(isAdHoc ? { onCustomValue: (text: string) => containerFactoryCustomText(row.key, text) } : {})}
          // SIL-626 (id 730, owner 31/10): quick-add lives INSIDE the picker —
          // the header button is retired. Same house createOption footer the
          // Tuyến đường/Cảng rows run (20260920_26); it always matches the
          // filter (its search text rides the typed value) and sits at the
          // end of the list. The workspace gate (chọn khách hàng trước)
          // stays: onAddFactory opens the same quick dialog.
          createOption={{ label: () => '+ Thêm nhà máy...', onSelect: () => onAddFactory() }}
          // SIL-1077 (KB Ch.3 §3.1.6): a customer with 0 factories must see
          // WHY the list is empty, not a failed-search line. During the sites
          // fetch the field is disabled anyway, so the explanation only shows
          // on a settled empty catalog.
          {...(!sitesLoading && operationalSites.length === 0
            ? { emptyCatalogLabel: 'Khách hàng này chưa có nhà máy — thêm nhà máy cho khách hàng trước' }
            : {})}
        />
      </ShipmentContainerCell>
      <ShipmentContainerCell
        label={isAdHoc ? 'Tuyến đường' : 'Tuyến đường *'}
        value={routeOptions.find((item) => item.value === row.routeId)?.label || (isAdHoc ? row.rawRouteName : '')}
        placeholder={isAdHoc ? 'Chọn hoặc gõ tên tuyến' : (routeFollowsFactory ? '' : 'Chọn tuyến đường')}
        fieldId={`container-${row.key}-route`}
        error={issueByField.get(`container-${row.key}-route`)}
        picker
        mobileFieldChrome
        // SIL-948 (KB Ch.10 §10.5.2 — MasterDataNhaMay §3.1) + HOT-01/SIL-1155:
        // the route follows the factory in theo-nhà-máy mode — the 'Theo nhà
        // máy' note names the lock in both locked states (factory route
        // auto-filled, or no factory chosen yet); a chosen factory without a
        // configured route keeps the field editable with no note (KB §3.2
        // exception, TC-CUS-FACTORY-SEARCH-05/08).
        // SIL-1168: the note is the ONLY 'Theo nhà máy' — the locked picker
        // carries no echo of it in its placeholder (a route input showing a
        // non-route string in its ghost text read as two stacked lines).
        labelNote={routeFollowsFactory ? 'Theo nhà máy' : undefined}
      >
        <div className="csc-route-picker">
          <SearchableField
            id={`container-${row.key}-route`}
            label="Tuyến đường"
            hideLabel
            required={!isAdHoc}
            value={row.routeId}
            onChange={(value) => updateContainer(row.key, 'routeId', value)}
            options={routeOptions}
            // SIL-1168: '' when locked — the label note above names the lock;
            // an input ghost text repeating it stacked the same words twice.
            placeholder={isAdHoc ? 'Chọn hoặc gõ tên tuyến' : (routeFollowsFactory ? '' : 'Chọn tuyến đường')}
            disabled={saving || routeFollowsFactory}
            error={issueByField.get(`container-${row.key}-route`)}
            searchable
            allowsCustomValue={isAdHoc}
            {...(isAdHoc ? { onCustomValue: (text: string) => containerRouteCustomText(row.key, text) } : {})}
            createOption={{
              label: () => '+ Thêm',
              onSelect: (typed) => {
                const name = typed.trim();
                setRouteDialogTargetKey(row.key);
                setRouteDialogInitialName(name);
                setRouteDialogOpen(true);
              },
            }}
          />
        </div>
      </ShipmentContainerCell>
      <ShipmentContainerCell
        label="Cảng nâng *"
        value={pickupPort?.name ?? ''}
        placeholder="Chọn cảng nâng"
        fieldId={`container-${row.key}-pickup-port`}
        error={issueByField.get(`container-${row.key}-pickup-port`)}
        picker
        mobileFieldChrome
      >
        <div className="csc-route-picker">
          <SearchableField
            id={`container-${row.key}-pickup-port`}
            label="Cảng nâng"
            hideLabel
            required
            value={row.pickupPortId}
            onChange={(value) => updateContainer(row.key, 'pickupPortId', value)}
            allowsCustomValue={isAdHoc}
            options={portOptions}
            placeholder={isAdHoc ? 'Chọn hoặc gõ tên cảng' : 'Chọn cảng nâng'}
            disabled={saving}
            error={issueByField.get(`container-${row.key}-pickup-port`)}
            searchable
            {...(isAdHoc ? { onCustomValue: (text: string) => portCustomText(row.key, 'pickupPortId', 'rawPickupPortName', text) } : {})}
            createOption={{
              label: () => '+ Thêm',
              onSelect: (typed) => {
                const name = typed.trim();
                setPortDialog({ open: true, target: { key: row.key, field: 'pickupPortId', name } });
              },
            }}
          />
        </div>
      </ShipmentContainerCell>
      <ShipmentContainerCell
        label="Cảng hạ *"
        value={dropoffPort?.name ?? ''}
        placeholder="Chọn cảng hạ"
        fieldId={`container-${row.key}-dropoff-port`}
        error={issueByField.get(`container-${row.key}-dropoff-port`)}
        picker
        mobileFieldChrome
      >
        <div className="csc-route-picker">
          <SearchableField
            id={`container-${row.key}-dropoff-port`}
            label="Cảng hạ"
            hideLabel
            required
            value={row.dropoffPortId}
            onChange={(value) => updateContainer(row.key, 'dropoffPortId', value)}
            // TiepVu22Oct-3 sweep: the EXACT twin of Cảng nâng above — the
            // ad-hoc dropoff port accepts typed free text through
            // onCustomValue (rawDropoffPortName), so it needs the same
            // allowsCustomValue flag or every non-matching keystroke flips
            // dropoffPortId → '' outside the typing-session guard and the
            // sync effect eats the character (the GLC bug class).
            allowsCustomValue={isAdHoc}
            options={portOptions}
            placeholder={isAdHoc ? 'Chọn hoặc gõ tên cảng' : 'Chọn cảng hạ'}
            disabled={saving}
            error={issueByField.get(`container-${row.key}-dropoff-port`)}
            searchable
            {...(isAdHoc ? { onCustomValue: (text: string) => portCustomText(row.key, 'dropoffPortId', 'rawDropoffPortName', text) } : {})}
            createOption={{
              label: () => '+ Thêm',
              onSelect: (typed) => {
                const name = typed.trim();
                setPortDialog({ open: true, target: { key: row.key, field: 'dropoffPortId', name } });
              },
            }}
          />
        </div>
      </ShipmentContainerCell>
      <td className="csc-container-row__group" aria-hidden="true">Thời gian</td>
      {/* SIL-597 (ticket 697): value-first like every sibling cell — the
          resting surface is label + formatted value text; the datetime input
          frames only appear while editing (the shared reveal contract). The
          old `alwaysVisible` forced both HH:mm and DD/MM/YYYY frames on
          screen inside the cell. */}
      <ShipmentContainerCell
        label="Ngày giờ đóng trả *"
        className="csc-container-cell--appointment"
        value={formatContainerAppointment(row.customerAppointmentAt)}
        placeholder="Chọn ngày giờ"
        fieldId={`container-${row.key}-customer-appointment`}
        error={issueByField.get(`container-${row.key}-customer-appointment`)}
        onRevert={(value) => updateContainer(row.key, 'customerAppointmentAt', value)}
        mobileFieldChrome
      >
        <DateTimeField
          id={`container-${row.key}-customer-appointment`}
          label="Ngày giờ đóng trả"
          hideLabel
          value={row.customerAppointmentAt}
          onChange={(event) => updateContainer(row.key, 'customerAppointmentAt', event.target.value)}
          disabled={saving}
          error={issueByField.get(`container-${row.key}-customer-appointment`)}
          onCopied={onAppointmentCopied}
          combinedPicker
        />
      </ShipmentContainerCell>
      {/* P2-19 (audit 2026-11-27): the column itself renders only when it can
          hold a control (edit mode or >1 rows) — the empty trailing column
          on a single read-only row is gone with it. */}
      {!viewMode && (isEditMode || containersLength > 1) && (
        <td className="csc-container-row__actions">
          {/* SIL-481: hidden while `saving` (the view mode's channel) — the
              delete confirm reaches discardContainer → setContainers, a
              mutation the read-only review must not offer. SIL-709: in view mode
              the entire column is omitted. SIL-1160 (K10.16): the Sửa lô form
              keeps the affordance on the last row too — a persisted container
              may leave the lot; the workspace's removeContainer decides
              between the blocked-reasons dialog, the confirm, and the
              discard, so the click is never a silent no-op. */}
          {!saving && (
            <button
              type="button"
              className="csc-icon-button csc-icon-button--danger"
              aria-label={`Xóa container ${index + 1}`}
              onClick={(event) => removeContainer(row, event.currentTarget.closest('tr'))}
            >
              <Trash2 size={18} aria-hidden="true" />
            </button>
          )}
        </td>
      )}
    </tr>
  );
}

/** SIL-552 (QA 29/10) — one SỐ CONTAINER group line on the create form: a
 *  ghost line (micro-label + value trigger) whose activation floats its
 *  editor OUTSIDE the table on the SIL-631 position law (bottom-start under
 *  the line, viewport-clamped, `role="dialog"` card with the accent arrow —
 *  the same chrome the drawer's cell editor renders).
 *
 *  Unlike the shared FloatingCellEditor host this card does NOT portal: the
 *  editor control stays mounted INSIDE the line at every moment. Two house
 *  laws demand that:
 *  - the react-aria constraint walk (submit focuses the first invalid
 *    control) must still meet LOẠI as the row's first container control — an
 *    unmounted combobox silently shifts that focus to the FACTORY field,
 *    whose focus-trigger menu then paints the whole page aria-hidden
 *    (reproduced 29/10: the footer-actions save raced a leaked
 *    `ariaHideOutside`);
 *  - the cursor-advance/Tab order reaches the line's control the same way it
 *    does today — arriving focus REVEALS the floating card (the value-first
 *    reveal, relocated), bare pass-through commits nothing.
 *
 *  At rest the card rides invisible inside the line (`opacity: 0`,
 *  `pointer-events: none` — the value-first law the cell already runs);
 *  open it switches to `position: fixed` coordinates from the shared
 *  `usePopoverPosition` (hidden until measured), so the sheet's
 *  `overflow-x` scroll box can never clip the editor. */
function GroupFloatingLine({
  anchorRef,
  cardRef,
  panelId,
  microLabelText,
  required,
  contractLabel,
  fieldId,
  error,
  value,
  emptyText,
  displayTitle,
  numeric,
  triggerAriaLabel,
  panelLabel,
  open,
  disabled,
  onToggle,
  onOpen,
  onClose,
  onCancel,
  children,
}: {
  anchorRef: RefObject<HTMLButtonElement | null>;
  cardRef: RefObject<HTMLDivElement | null>;
  panelId: string;
  /** Short display label beside the value (LOẠI / TRỌNG LƯỢNG). */
  microLabelText: string;
  required?: boolean;
  /** Full data-label contract string (QA1-007 asterisk contract). */
  contractLabel: string;
  fieldId: string;
  error?: string;
  value: string;
  emptyText: string;
  displayTitle?: string;
  /** Numeric values right-align in the lane (the old numeric cell law). */
  numeric?: boolean;
  triggerAriaLabel: string;
  panelLabel: string;
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  /** Arriving focus (keyboard walk / validation) reveals the card. */
  onOpen: () => void;
  /** Outside press — the draft is discarded, the focus is NOT stolen. */
  onClose: () => void;
  /** Escape — the draft is discarded and the focus returns to the trigger. */
  onCancel: () => void;
  children: ReactNode;
}) {
  const position = usePopoverPosition(cardRef, anchorRef, open, 300, 120, 'start');
  // The dismiss layer must ignore portalled react-aria popovers (the
  // combobox listbox) and the type-create dialog: a press there is neither
  // inside the card nor on the trigger — the editor must not close under
  // the operator's finger (the drawer's S2 law).
  const additionalRefs = useMemo(() => [anchorRef as RefObject<HTMLElement | null>], [anchorRef]);
  useClickOutside(cardRef, onClose, {
    enabled: open,
    escapeKey: true,
    onEscape: onCancel,
    additionalRefs,
    ignoreSelector: '.react-aria-Popover, [role="listbox"], [role="dialog"], [role="alertdialog"]',
  });

  const cardStyle = open
    ? (position
      ? { top: position.top, left: position.left, ...(position.maxHeight != null ? { maxHeight: position.maxHeight } : {}) }
      // Hidden until measured — the hook returns null for an unmeasured
      // anchor so the card never paints at the padding corner first.
      : { opacity: 0, pointerEvents: 'none' as const })
    : undefined;

  return (
    <div
      className={`csc-fline${numeric ? ' csc-fline--numeric' : ''}${error ? ' csc-fline--error' : ''}${open ? ' is-open' : ''}`}
      data-field-id={fieldId}
      data-label={contractLabel}
    >
      <span className="csc-fline__microlabel" aria-hidden="true">
        {microLabelText}
        {required ? <span className="csc-req" aria-hidden="true">*</span> : null}
      </span>
      <button
        type="button"
        ref={anchorRef}
        className={`csc-fline__trigger${value.trim() ? '' : ' csc-fline__trigger--empty'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={triggerAriaLabel}
        data-invalid={error ? 'true' : undefined}
        disabled={disabled}
        title={displayTitle}
        onClick={onToggle}
      >
        <span className="csc-fline__value">{value.trim() ? value : emptyText}</span>
      </button>
      {error ? <span className="csc-fline__error">{error}</span> : null}
      <div
        ref={cardRef}
        id={panelId}
        /* SIL-989 (QA tablet 25/11): the CLOSED card keeps its DOM presence
           (the Tab-walk focus-reveal law) but must not claim `role="dialog"`
           while closed — the global isOverlayOpen() DOM fallback counts any
           mounted [role="dialog"], so three closed cards pinned every table
           on /shipments/new into the 'overlay owns the arrows' yield and
           §10.8.1's ←/→ scroll never fired anywhere on the page. The role
           arrives with is-open, when the card genuinely is one. */
        role={open ? 'dialog' : undefined}
        aria-label={panelLabel}
        className={`csc-fline__card${open ? ' is-open' : ''}`}
        style={cardStyle}
        onFocusCapture={() => {
          // Arriving focus reveals the card (Tab walk, validation focus).
          // Bare pass-through commits nothing — the 2026-09-21 ruling only
          // ever banned focus-OPENED listbox MENUS, not the editor itself.
          if (!open && !disabled) onOpen();
        }}
      >
        <span className="csc-fline__arrow" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
}
