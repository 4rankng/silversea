import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, CopyPlus, Loader2, Trash2 } from 'lucide-react';
import { UuiSelectField } from '../../../design-system';
import { useClickOutside } from '../../../hooks/useClickOutside';
import { usePopoverPosition } from '../../../hooks/usePopoverPosition';
import {
  ShipmentDocumentSetStatus,
  type ShipmentCusFreightGroups,
  type ShipmentCusWorkspaceContainerLine,
  type ShipmentCusWorkspaceDetail,
  type ShipmentCusWorkspaceListItem,
} from '@tingting/shared';
import { formatCurrency, formatDateTimeShort, formatISODate, formatMoney, formatNumber, formatWeight } from '../../../lib/format';
import { formatTimeShortDate } from '../../../lib/shipment-operations';
import {
  accountingConfirmationLabel,
  canCompleteExternalTrip,
  canUpdateExternalTripPlate,
  deriveShipmentSignals,
  dispatchStatusLabel,
} from './cusUtils';
import { ExternalTripCompleteAction } from '../detail/ExternalTripCompleteAction';
import { CusContainerAddSection } from './CusContainerAddSection';
import type { ContainerAddEntry } from '../ContainerAddForm';

/**
 * SIL-485 (owner mockup 25/10, superseding the earlier "workspace view mode"
 * consult for the drawer body): the Tổng quan drawer reads as a designed
 * lot review — status chips on the head row, a four-step workflow stepper
 * (Chốt lịch → Phân xe → Đối soát → Khóa lô), then read-only cards: Nhận
 * diện lô, Thông tin hàng (the container sheet), Lịch & ghi chú and Đối
 * soát. Editing stays out of the drawer: the footer "Sửa" navigates to
 * /shipments/:id/edit where ShipmentCreateWorkspace owns the form.
 *
 * SIL-498 (customer 25/10): a deliberate inline exception is tờ khai —
 * a per-CONT document number the customer enters right in the Thông tin hàng
 * sheet. Each row carries its own input (or plain text when the lot is not
 * writable), and the first row owns the copy affordance that fans the saved
 * number out to the lot's still-empty rows (BE copy endpoint — never
 * overwrites a divergent sibling).
 *
 * SIL-508 (owner 26/10): the second inline exception is the SỐ CONTAINER
 * group — the cell stacks the row's SỐ / LOẠI / TRỌNG LƯỢNG as three
 * click-to-edit ghost lines (number, type pick, weight) through the same
 * container-line command the tờ khai cell rides, each gated by its own
 * fieldAccess mode. The standalone LOẠI / TRỌNG LƯỢNG columns died with the
 * merge so the sheet fits the drawer without a horizontal scrollbar at
 * standard viewports.
 *
 * SIL-717 (id 837, 07/11): the THIRD sanctioned write exception is the
 * "Thêm container" affordance under the sheet — the customer's own rule
 * (SIL-180's card 221026173728): the new row copies the row directly above
 * it, EXCEPT số container + loại container.
 *
 * Every value renders from the same CUS workspace payload the workboard row
 * already reads (list item + lazily loaded detail); a missing value is "—",
 * never an invented default.
 */

const CHIPS_TONE_CLASS: Record<string, string> = {
  warning: 'cus-lot-chip--amber',
  info: 'cus-lot-chip--mint',
  danger: 'cus-lot-chip--danger',
};

/** The head-row chips: cargo mode solid + the operational signal pills
 *  (amber warning / mint informational), exactly the mockup's one-line run. */
export function CusLotStatusChips({ item }: { item: ShipmentCusWorkspaceListItem }) {
  return (
    <span className="cus-lot-chips" aria-label="Trạng thái lô hàng">
      {item.cargoMode && <span className="cus-lot-chip cus-lot-chip--solid">Hàng {item.cargoMode}</span>}
      {deriveShipmentSignals(item).map((signal) => (
        <span key={signal.key} className={`cus-lot-chip ${CHIPS_TONE_CLASS[signal.tone] ?? 'cus-lot-chip--amber'}`}>
          {signal.label}
        </span>
      ))}
    </span>
  );
}

interface LotStep {
  label: string;
  done: boolean;
}

/** Step done/current derivation — the same readiness fields the workboard
 *  tabs count, read left to right; the first unfinished step is current. */
function deriveLotSteps(item: ShipmentCusWorkspaceListItem): LotStep[] {
  return [
    { label: 'Chốt lịch', done: item.operational.scheduleReadiness === 'SCHEDULED' },
    { label: 'Phân xe', done: item.operational.vehicleReadiness === 'READY' },
    { label: 'Đối soát', done: item.accountingConfirmation.status === 'CONFIRMED' },
    { label: 'Khóa lô', done: item.activeLock != null },
  ];
}

export function CusLotStepper({ item }: { item: ShipmentCusWorkspaceListItem }) {
  const steps = deriveLotSteps(item);
  const current = steps.findIndex((step) => !step.done);  return (
    <ol className="cus-lot-stepper" aria-label="Tiến trình lô hàng">
      {steps.map((step, index) => {
        const state = step.done ? 'done' : index === current ? 'current' : 'todo';
        return (
          <li key={step.label} className={`cus-lot-stepper__step cus-lot-stepper__step--${state}`} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="cus-lot-stepper__dot">{index + 1}</span>
            <span className="cus-lot-stepper__label">{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function FactCell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="cus-lot-fact">
      <span className="cus-lot-microlabel">{label}</span>
      <span className="cus-lot-fact__value">{children}</span>
    </div>
  );
}

const dash = '—';

function carrierLine(line: ShipmentCusWorkspaceContainerLine): string {
  // SIL-1508 (DIS-09) — the recorded external driver contact rides the
  // Nhà xe / BKS line ('Tài xế: …'), so the lot detail is the discoverable
  // readback of the pair saved beside the plate. Blank pair adds nothing.
  const contact = [line.externalDriverName, line.externalDriverPhone].filter(Boolean).join(' · ');
  return [line.carrierName, line.plateNumber]
    .filter(Boolean)
    .concat(contact ? [`Tài xế: ${contact}`] : [])
    .join(' · ') || dash;
}

const DISPATCH_CHIP_CLASS: Record<ShipmentCusWorkspaceContainerLine['dispatchStatus'], string> = {
  AWAITING_VEHICLE: 'cus-lot-dispatch--awaiting',
  PLANNED: 'cus-lot-dispatch--planned',
  CREATED: 'cus-lot-dispatch--created',
  IN_TRANSIT: 'cus-lot-dispatch--transit',
  COMPLETED: 'cus-lot-dispatch--completed',
};

/** SIL-498 callbacks the host page owns: the drawer stays presentational, the
 *  page performs the container-line write / copy call, reloads the detail and
 *  surfaces the toast. A rejected promise leaves the draft standing so the
 *  user can retry or Escape-revert. */
export interface CusLotDeclarationActions {
  onSaveDeclaration: (line: ShipmentCusWorkspaceContainerLine, value: string) => Promise<void>;
  onCopyDeclaration: (line: ShipmentCusWorkspaceContainerLine) => Promise<void>;
}

/** One row's tờ khai cell: an inline input when the lot is writable (the
 *  customer enters the number right here, per-cont — SPEC SIL-498), plain
 *  text otherwise. Commit rides Enter or blur, only when the trimmed draft
 *  actually differs from the persisted value; Escape reverts the draft. The
 *  copy affordance (first row only) repeats the reviewed ledger rule: it
 *  fans the PERSISTED number out to still-empty siblings, so it shows only
 *  while the draft matches the saved value — a retyped-but-unsaved value
 *  must never look copyable. */
function DeclarationCell({
  line,
  isFirst,
  emptySiblingCount,
  editable,
  lockReason = null,
  actions,
}: {
  line: ShipmentCusWorkspaceContainerLine;
  isFirst: boolean;
  emptySiblingCount: number;
  editable: boolean;
  lockReason?: string | null;
  actions?: CusLotDeclarationActions;
}) {
  const persisted = (line.declarationNumber ?? '').trim();
  const [draft, setDraft] = useState(persisted);
  const [busy, setBusy] = useState(false);
  const [copying, setCopying] = useState(false);
  // The drawer reloads the detail after every save; reseed the draft from
  // the persisted value so the round-trip never reads as an unsaved edit.
  useEffect(() => { setDraft(persisted); }, [persisted]);
  const dirty = draft.trim() !== persisted;

  const commit = async () => {
    if (!editable || busy || !dirty || !actions) return;
    setBusy(true);
    try {
      await actions.onSaveDeclaration(line, draft.trim());
    } finally {
      setBusy(false);
    }
  };

  if (!editable || !actions) {
    return (
      <span className="cus-lot-decl cus-lot-decl--static">
        {persisted
          ? <span className="cus-lot-decl__value" title={persisted}>{persisted}</span>
          : <span className="cus-lot-quiet">Chưa có tờ khai</span>}
        {lockReason && <small className="cus-lot-decl__lock" role="note">{lockReason}</small>}
      </span>
    );
  }

  const copyReady = isFirst && persisted !== '' && emptySiblingCount > 0 && !dirty;

  return (
    <div className="cus-lot-decl">
      <input
        className="cus-lot-decl__input"
        type="text"
        inputMode="text"
        autoComplete="off"
        maxLength={50}
        aria-label={`Số tờ khai — container ${line.ordinal}${line.containerNumber ? ` (${line.containerNumber})` : ''}`}
        // SIL-552 (owner 28/10): the 11ch mono box shows its hint WHOLE — the
        // old "Nhập số tờ khai…" was clipped mid-word inside the box (the
        // no-truncation doctrine reaches the field's own placeholder).
        // SIL-754: provide title tooltip with full value when text overflows box.
        placeholder="Số tờ khai"
        title={draft || undefined}
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void commit();
          } else if (event.key === 'Escape') {
            setDraft(persisted);
          }
        }}
        onBlur={() => { void commit(); }}
      />
      {copyReady && (
        <button
          type="button"
          className="cus-lot-decl__copy"
          aria-label={`Copy tờ khai cho các dòng dưới (${emptySiblingCount} dòng trống)`}
          title={`Copy tờ khai cho các dòng dưới — điền ${emptySiblingCount} dòng trống, không ghi đè dòng đã có số`}
          disabled={copying || busy}
          onClick={() => {
            setCopying(true);
            actions.onCopyDeclaration(line).finally(() => setCopying(false));
          }}
        >
          <CopyPlus size={14} aria-hidden="true" />
          {copying ? 'Đang copy…' : 'Copy tờ khai'}
        </button>
      )}
    </div>
  );
}

/** SIL-508 callbacks the host page owns — the same presentational-drawer
 *  contract as `CusLotDeclarationActions`: the page performs the
 *  container-line write, force-reloads the detail and surfaces the toast.
 *  The commit resolves `true` only when the value landed; `false` keeps the
 *  line editor open (the error rode the host toast) — the SIL-483 ledger
 *  ghost-line contract. */
export interface CusLotContainerLineActions {
  onSaveField: (
    line: ShipmentCusWorkspaceContainerLine,
    field: 'containerNumber' | 'containerTypeId' | 'cargoWeightKg',
    value: string,
  ) => Promise<boolean>;
}

/** The three fields of the SỐ CONTAINER group. */
type ContainerGroupField = 'containerNumber' | 'containerTypeId' | 'cargoWeightKg';

/** One line of the SỐ CONTAINER group: micro-label + value, NOTHING else.
 *
 *  SIL-552 (owner 28/10, second decision): the cell holds only the label and
 *  the value — the editor FLOATS over the sheet instead of occupying the
 *  cell. An inline editor was squeezed by the 240px column, which shredded
 *  the placeholder into vertical characters ("Nh\nập\nkg") and pushed the
 *  label off the control's baseline. A floating editor has no width limit.
 *
 *  Read-only when the line's fieldAccess (or the page's intake gate) denies
 *  the edit — a line the save path would refuse never advertises "press to
 *  edit" (SIL-483 law). The micro-label is presentational: the accessible
 *  name comes from the trigger. */
function ContainerGroupLine({
  label,
  value,
  placeholder,
  emptyText,
  ariaLabel,
  mono,
  editable,
  expanded,
  panelId,
  laneClassName,
  triggerRef,
  onOpen,
}: {
  label: string;
  /** The persisted value, already formatted for display. */
  value: string;
  /** The hint an empty editable line shows instead of a value. */
  placeholder: string;
  /** Read-only empty fallback — names the missing fact in words
   *  (QA-AUDIT-UI-08), never a bare dash where the phrase matters. */
  emptyText: string;
  /** The trigger's accessible name — the ACTION it performs. */
  ariaLabel: string;
  mono?: boolean;
  editable: boolean;
  /** Whether THIS line's floating editor is the open one. */
  expanded?: boolean;
  /** The id of the floating panel this trigger opens. */
  panelId?: string;
  /** Lane modifier — the ch floor of this row's value lane. */
  laneClassName?: string;
  /** The floating editor anchors itself to this trigger. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  onOpen?: () => void;
}) {
  if (!editable) {
    return (
      <div className={`cus-lot-line${laneClassName ? ` ${laneClassName}` : ''}`}>
        <span className="cus-lot-line__label" aria-hidden="true">{label}</span>
        <span className={`cus-lot-line__value${mono ? ' cus-lot-line__value--mono' : ''}`}>{value || emptyText}</span>
      </div>
    );
  }
  // SIL-552 (owner 28/10, second decision) + SIL-631: the editor floats
  // OUTSIDE the row through a body portal — the 240px SỐ CONTAINER cell
  // (SIL-552 design lock) can no longer clip a long value. The line keeps
  // its (dimmed) value while editing (SIL-631 doctrine: the row context
  // survives the edit); the editor keeps its SIL-552 internal geometry
  // (label and control on one row, unit beside the number) in the panel.
  return (
    <div className={`cus-lot-line${laneClassName ? ` ${laneClassName}` : ''}`}>
      <span className="cus-lot-line__label" aria-hidden="true">{label}</span>
      <button
        type="button"
        ref={triggerRef}
        className={`cus-lot-line--trigger${value ? '' : ' cus-lot-line--empty'}`}
        onClick={onOpen}
        aria-label={ariaLabel}
        title={ariaLabel}
        // The trigger OWNS the panel: AT is told it opens a dialog, whether
        // that dialog is open, and which one it is (the house rule — the
        // drawer reads `aria-expanded` to know who owns Escape).
        aria-haspopup="dialog"
        aria-expanded={Boolean(expanded)}
        aria-controls={panelId}
      >
        <span className={`cus-lot-line__value${expanded ? ' is-editing' : ''}${mono ? ' cus-lot-line__value--mono' : ''}`}>{value || placeholder}</span>
        <ChevronDown size={12} aria-hidden="true" className="cus-lot-line__chevron" />
      </button>
    </div>
  );
}

/** The FLOATING editor of the SỐ CONTAINER group.
 *
 *  SIL-552 (owner 28/10, second decision): the editor leaves the cell and
 *  floats over the sheet — portalled to the body (the table's scroll wrapper
 *  is a scroll container, so a panel inside the table would be cut off by its
 *  clipping box), fixed positioned under the line it edits, and free of the
 *  column's width. The panel is `role="dialog"` with the line's own
 *  accessible name, an arrow pointing at the row it belongs to, and Escape /
 *  outside-press to revert.
 *
 *  The panel CONTAINS the keyboard focus: it is portalled OUTSIDE the
 *  drawer's own focus trap, so Tab would otherwise walk out of the editor
 *  while it is still open. The LOẠI line's listbox (react-aria) keeps its own
 *  body-level popover, so it is never clipped by the panel. */
function ContainerGroupEditor({
  open,
  anchorRef,
  field,
  panelId,
  panelLabel,
  ariaLabel,
  draft,
  persistedValue,
  typeId,
  typeOptions,
  busy,
  onDraftChange,
  onCommitType,
  onCommitText,
  onClose,
  onCancel,
}: {
  open: boolean;
  anchorRef?: RefObject<HTMLElement | null>;
  field: ContainerGroupField;
  /** The panel's DOM id — the trigger points at it with aria-controls. */
  panelId: string;
  /** The panel's own name — what it edits. */
  panelLabel: string;
  /** The open field's accessible name — what the input is called. */
  ariaLabel: string;
  /** The open line's draft (the editor seeds it from the persisted value). */
  draft: string;
  /** The persisted value the draft was seeded from. */
  persistedValue: string;
  typeId: number | null;
  typeOptions: ReadonlyArray<{ id: number; code: string; name: string }>;
  busy: boolean;
  onDraftChange: (value: string) => void;
  /** LOẠI commits the moment an option is picked (the SIL-508 contract). */
  onCommitType: (value: string) => void;
  /** SỐ / TRỌNG LƯỢNG commit on Enter or the Lưu button. */
  onCommitText: () => void;
  /** Outside press — the draft is discarded, the focus is NOT stolen. */
  onClose: () => void;
  /** Escape — the draft is discarded and the focus returns to the trigger. */
  onCancel: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const position = usePopoverPosition(panelRef, anchorRef, open, 300, 54, 'start');
  // The dismiss layer must ignore the react-aria listbox: it is portalled to
  // the body, so a press on it is neither inside the panel nor on the
  // trigger — the editor would close under the operator's finger.
  const additionalRefs = useMemo(() => (anchorRef ? [anchorRef] : []), [anchorRef]);
  useClickOutside(panelRef, onClose, {
    enabled: open,
    escapeKey: true,
    onEscape: onCancel,
    additionalRefs,
    ignoreSelector: '.react-aria-Popover, [role="listbox"]',
  });

  // The focus lands ONCE per opening: the position object is rebuilt on every
  // scroll, and re-focusing on each rebuild would yank the keyboard back to
  // the input while the operator is on the Lưu button.
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!open) {
      focusedRef.current = false;
      return;
    }
    if (!position || focusedRef.current) return;
    focusedRef.current = true;
    const first = panelRef.current?.querySelector<HTMLElement>('input, button:not([disabled])');
    first?.focus();
  }, [open, position]);

  // The panel keeps the keyboard inside itself — it sits outside the drawer's
  // focus trap, so an untrapped Tab would leave the editor open while the
  // focus walked away.
  const containTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const focusables = panelRef.current?.querySelectorAll<HTMLElement>(
      'input:not([disabled]), button:not([disabled]), [role="combobox"], select, [tabindex]:not([tabindex="-1"])',
    );
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !panelRef.current?.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  if (!open || !position) return null;
  return createPortal(
    <div
      ref={panelRef}
      id={panelId}
      className="cus-lot-editor"
      role="dialog"
      aria-label={panelLabel}
      onKeyDown={containTab}
      style={{
        top: position.top,
        left: position.left,
        ...(position.maxHeight != null ? { maxHeight: position.maxHeight } : {}),
      }}
    >
      <span className="cus-lot-editor__arrow" aria-hidden="true" />
      {field === 'containerTypeId' ? (
        <UuiSelectField
          label={ariaLabel}
          hideLabel
          ariaLabel={ariaLabel}
          size="sm"
          width="stretch"
          // A finite type catalog stays a plain click-to-open listbox — the
          // type-to-search combobox collapses to a bare caret inside this
          // narrow panel.
          searchable={false}
          value={typeId != null ? String(typeId) : ''}
          placeholder="Chọn loại"
          disabled={busy}
          onChange={(event) => onCommitType(event.target.value)}
          options={typeOptions.map((option) => ({ value: String(option.id), label: option.code }))}
        />
      ) : (
        <>
          <input
            className={`cus-lot-editor__input${field === 'containerNumber' ? ' cus-lot-line__value--mono' : ''}`}
            type={field === 'cargoWeightKg' ? 'number' : 'text'}
            inputMode={field === 'cargoWeightKg' ? 'decimal' : 'text'}
            min={field === 'cargoWeightKg' ? '0' : undefined}
            step={field === 'cargoWeightKg' ? '0.01' : undefined}
            autoComplete="off"
            // The schema caps the container number at 50 characters.
            maxLength={field === 'containerNumber' ? 50 : undefined}
            aria-label={ariaLabel}
            value={draft}
            readOnly={busy}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
              if (event.key === 'Enter') { event.preventDefault(); onCommitText(); }
            }}
          />
          {field === 'cargoWeightKg' ? <span className="cus-lot-editor__unit" aria-hidden="true">kg</span> : null}
          <button
            type="button"
            className="cus-lot-editor__save"
            // The button and Enter share ONE guard: the draft that equals the
            // persisted value is nothing to save. An emptied draft IS a real
            // change (the operator cleared the field) — both paths agree.
            disabled={busy || draft.trim() === persistedValue}
            onClick={onCommitText}
          >
            {busy ? 'Đang lưu…' : 'Lưu'}
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

/** SIL-508 — the SỐ CONTAINER cell as a three-line group (SỐ / LOẠI /
 *  TRỌNG LƯỢNG). Each line click-to-edits its own container-line field
 *  (number, type pick, weight) through the host's container-line command;
 *  a non-editable lot renders the same three lines as plain text.
 *
 *  SIL-552 (owner 28/10): the cell holds the label + the value only; the
 *  editor FLOATS (see ContainerGroupEditor) so the 240px column never
 *  squeezes it. Each line keeps its own ch lane, so the three rows keep a
 *  stable geometry — the label never wraps and the value never shreds. */
function ContainerGroupCell({
  line,
  detail,
  editable,
  actions,
  weightMode,
}: {
  line: ShipmentCusWorkspaceContainerLine;
  detail?: ShipmentCusWorkspaceDetail;
  editable: boolean;
  actions?: CusLotContainerLineActions;
  /** CTO 02/12 (SIL-1523) — the LOT's cargo kind decides the weight unit
   *  (an LCL lot's container line carries the lot's own cargo). */
  weightMode: 'FCL' | 'LCL';
}) {
  const save = (field: ContainerGroupField, value: string) => (
    actions?.onSaveField(line, field, value) ?? Promise.resolve(false)
  );
  const lineEditable = (field: ContainerGroupField) => (
    editable && Boolean(actions) && line.fieldAccess[field]?.mode === 'DIRECT'
  );
  const weightRaw = (line.raw.cargoWeightKg ?? '').trim();
  const numberValue = (line.containerNumber ?? '').trim();
  const typeValue = (line.containerTypeLabel ?? '').trim();

  // The open line + its draft. Only one line edits at a time.
  const [openField, setOpenField] = useState<ContainerGroupField | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const numberTriggerRef = useRef<HTMLButtonElement | null>(null);
  const typeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const weightTriggerRef = useRef<HTMLButtonElement | null>(null);
  const idBase = useId();

  const triggerRefFor = (field: ContainerGroupField) => (
    field === 'containerNumber' ? numberTriggerRef : field === 'containerTypeId' ? typeTriggerRef : weightTriggerRef
  );
  const panelIdFor = (field: ContainerGroupField) => `${idBase}-${field}-editor`;
  const seedFor = (field: ContainerGroupField) => (
    field === 'containerNumber' ? numberValue : field === 'containerTypeId' ? '' : weightRaw
  );

  const openLine = (field: ContainerGroupField) => {
    if (openField === field) {
      setOpenField(null);
      setDraft('');
      return;
    }
    setDraft(seedFor(field));
    setOpenField(field);
  };

  const closeLine = (restoreFocus: boolean) => {
    const field = openField;
    setOpenField(null);
    setDraft('');
    if (restoreFocus && field) triggerRefFor(field).current?.focus();
  };

  const commitText = async (field: ContainerGroupField, value: string) => {
    const next = value.trim();
    if (busy) return;
    if (next === seedFor(field)) { closeLine(true); return; }
    setBusy(true);
    let ok = false;
    try {
      ok = await save(field, next);
    } finally {
      setBusy(false);
    }
    // false keeps the panel open with the draft (the error rode the host toast).
    if (ok) closeLine(true);
  };

  const commitType = async (value: string) => {
    if (busy) return;
    // Re-picking the same type changes nothing — no write, no toast.
    if (value === (line.containerTypeId != null ? String(line.containerTypeId) : '')) { closeLine(true); return; }
    setBusy(true);
    let ok = false;
    try {
      ok = await save('containerTypeId', value);
    } finally {
      setBusy(false);
    }
    if (ok) closeLine(true);
  };

  const openLabel = openField === 'containerNumber'
    ? `Số container — dòng ${line.ordinal}`
    : openField === 'containerTypeId'
      ? `Loại container — dòng ${line.ordinal}`
      : `Trọng lượng — dòng ${line.ordinal}`;

  return (
    <div className="cus-lot-contgroup">
      <ContainerGroupLine
        label="Số"
        value={numberValue}
        placeholder="Nhập số cont"
        emptyText="Chưa có số cont"
        ariaLabel={`Chỉnh sửa số container — dòng ${line.ordinal}`}
        mono
        editable={lineEditable('containerNumber')}
        expanded={openField === 'containerNumber'}
        panelId={panelIdFor('containerNumber')}
        laneClassName="cus-lot-line--number"
        triggerRef={numberTriggerRef}
        onOpen={() => openLine('containerNumber')}
      />
      <ContainerGroupLine
        label="Loại"
        value={typeValue}
        placeholder="Chọn loại"
        emptyText="Chưa chọn loại"
        ariaLabel={`Chỉnh sửa loại container — dòng ${line.ordinal}`}
        editable={lineEditable('containerTypeId')}
        expanded={openField === 'containerTypeId'}
        panelId={panelIdFor('containerTypeId')}
        laneClassName="cus-lot-line--type"
        triggerRef={typeTriggerRef}
        onOpen={() => openLine('containerTypeId')}
      />
      <ContainerGroupLine
        label="Trọng lượng"
        value={weightRaw ? formatWeight(weightRaw, weightMode) : ''}
        placeholder="Nhập kg"
        emptyText="Chưa có trọng lượng"
        ariaLabel={`Chỉnh sửa trọng lượng — dòng ${line.ordinal}`}
        editable={lineEditable('cargoWeightKg')}
        expanded={openField === 'cargoWeightKg'}
        panelId={panelIdFor('cargoWeightKg')}
        laneClassName="cus-lot-line--weight"
        triggerRef={weightTriggerRef}
        onOpen={() => openLine('cargoWeightKg')}
      />
      <ContainerGroupEditor
        open={openField != null}
        anchorRef={openField ? triggerRefFor(openField) : undefined}
        field={openField ?? 'containerNumber'}
        panelId={openField ? panelIdFor(openField) : panelIdFor('containerNumber')}
        panelLabel={`Chỉnh sửa thông tin container — dòng ${line.ordinal}`}
        ariaLabel={openLabel}
        draft={draft}
        persistedValue={openField ? seedFor(openField) : ''}
        typeId={line.containerTypeId}
        typeOptions={detail?.selectors.containerTypes ?? []}
        busy={busy}
        onDraftChange={setDraft}
        onCommitType={(value) => void commitType(value)}
        onCommitText={() => {
          if (!openField) return;
          void commitText(openField, draft);
        }}
        onClose={() => closeLine(false)}
        onCancel={() => closeLine(true)}
      />
    </div>
  );
}

/** Đối soát CHI PHÍ — the FinanceEvidence derivation, restated for the
 *  mockup's micro-label pair (value only, no icon rail). */
function financeCostLine(item: ShipmentCusWorkspaceListItem): { text: string; tone: 'ok' | 'danger' | 'quiet' } {
  if (item.finance.isLoss) {
    const revenue = Number(item.finance.customerInvoiceTotal ?? 0) + Number(item.finance.customerNoInvoiceTotal ?? 0);
    const cost = Number(item.finance.totalCost ?? 0);
    return { text: `Lỗ ${formatMoney(String(Math.max(0, cost - revenue)))} ₫`, tone: 'danger' };
  }
  if (item.finance.customerChargeTotalsAvailable) return { text: 'Không ghi nhận lỗ', tone: 'ok' };
  return { text: 'Chưa đủ số liệu', tone: 'quiet' };
}

/**
 * SIL-945/SIL-1149 — one freight cell on the drawer's container table, the
 * SAME KB §3.1.7 two-line shape the workboard renders: the amount on top,
 * money always grouped with the ₫ unit ("3.952.000 ₫" — SIL-1285, the house
 * money law), '—' = chưa xác định, never a fabricated 0; the "Số hóa đơn"
 * line below —
 * one line per invoice attached to the fees behind the cell, and a ghost '—'
 * when the fee carries none (SIL-1257 retired SIL-870's 'X' mark — QA read
 * the X as a leaked placeholder, not a convention), so every component cell
 * prints its two lines. The Tổng cước cell is not a "cột thành phần" — it
 * renders amount-only (`total`).
 */
function FreightMoneyCell({ cell, total }: { cell: { amount: string | null; invoiceNumbers?: readonly string[] }; total?: boolean }) {
  const invoiceList = (cell.invoiceNumbers ?? []).filter((invoice) => invoice.trim() !== '');
  return (
    <div className="cus-lot-money">
      <strong className="money cus-lot-money-amount">{formatCurrency(cell.amount, { empty: '—' })}</strong>
      {!total && cell.amount != null && (invoiceList.length > 0 ? invoiceList.map((invoice) => (
        <span key={invoice} className="cus-lot-money-invoice">Số hóa đơn: {invoice}</span>
      )) : (
        <span className="cus-lot-money-invoice">Số hóa đơn: —</span>
      ))}
    </div>
  );
}

/** SIL-945 — the drawer's freight tracks in KB §3.1.7 order: three groups ×
 *  four physical columns, keyed by the line's freightGroups cell. `total` is
 *  the amount-only track (no invoice lines, same as the workboard). */
const FREIGHT_TRACKS: ReadonlyArray<{
  band: 'outbound' | 'inbound' | 'chiHo';
  sub: string;
  total?: true;
  cell: (groups: ShipmentCusFreightGroups) => { amount: string | null; invoices?: readonly string[] };
}> = [
  { band: 'outbound', sub: 'Vận chuyển', cell: (g) => g.outbound.transport },
  { band: 'outbound', sub: 'Làm hàng', cell: (g) => g.outbound.handling },
  { band: 'outbound', sub: 'Phát sinh', cell: (g) => g.outbound.incidental },
  { band: 'outbound', sub: 'Tổng cước', total: true, cell: (g) => ({ amount: g.outbound.total }) },
  { band: 'inbound', sub: 'Vận chuyển', cell: (g) => g.inbound.transport },
  { band: 'inbound', sub: 'Làm hàng', cell: (g) => g.inbound.handling },
  { band: 'inbound', sub: 'Phát sinh', cell: (g) => g.inbound.incidental },
  { band: 'inbound', sub: 'Tổng cước', total: true, cell: (g) => ({ amount: g.inbound.total }) },
  { band: 'chiHo', sub: 'CSHT', cell: (g) => g.chiHo.csht },
  { band: 'chiHo', sub: 'Nâng', cell: (g) => g.chiHo.lift },
  { band: 'chiHo', sub: 'Hạ', cell: (g) => g.chiHo.drop },
  { band: 'chiHo', sub: 'Khác', cell: (g) => g.chiHo.other },
];

const FREIGHT_TRACK_BAND_LABEL: Readonly<Record<'outbound' | 'inbound' | 'chiHo', string>> = {
  outbound: 'Cước đầu ra',
  inbound: 'Cước đầu vào',
  chiHo: 'Phí chi hộ',
};



/** SIL-1144 (KB Ch.10 §10.6.7, QA-Retest4 28/11) — one row of the drawer's
 *  "Tờ khai hải quan" register: context · completeness pill (§3.4.2 — có tờ
 *  khai cấp container = ĐẦY ĐỦ, không có = VẪN THIẾU) · value · local
 *  delete. The delete rides the drawer's own declaration save command with
 *  an empty value — the same write clearing the sheet's SỐ TỜ KHAI cell
 *  (SIL-498); unwired/read-only rows render without the button, with the
 *  fieldAccess lock reason captioned instead. */
function DeclarationRegisterRow({
  context,
  value,
  present,
  lockReason = null,
  onDelete,
}: {
  context: string;
  value: string;
  present: boolean;
  lockReason?: string | null;
  onDelete?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="cus-lot-decl-reg-row">
      <span className="cus-lot-decl-reg-row__context">{context}</span>
      <span className={`cus-lot-decl-reg-pill${present ? ' cus-lot-decl-reg-pill--ok' : ''}`}>{present ? 'Đầy đủ' : 'Vẫn thiếu'}</span>
      <span className={present ? 'cus-lot-decl-reg-row__value' : 'cus-lot-decl-reg-row__value cus-lot-decl-reg-row__value--empty'}>
        {value || 'Chưa có tờ khai'}
      </span>
      {onDelete && (
        <button
          type="button"
          className="cus-lot-decl-reg-row__delete"
          aria-label={`Xóa tờ khai ${value || context}`}
          title="Xóa tờ khai"
          disabled={busy || !present}
          onClick={() => {
            if (busy) return;
            setBusy(true);
            void Promise.resolve(onDelete()).finally(() => setBusy(false));
          }}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      )}
      {lockReason && <small className="cus-lot-decl-reg-row__lock" role="note">{lockReason}</small>}
    </div>
  );
}

export function CusLotView({
  item,
  detail,
  loading,
  error,
  onRetry,
  canEditDeclaration = false,
  declarationLockReason = null,
  declarationActions,
  canEditCargoLines = false,
  containerLineActions,
  onCompleteExternalTrip,
  onUpdateExternalPlate,
  onAddContainer,
  addContainerSource = null,
}: {
  item: ShipmentCusWorkspaceListItem;
  detail?: ShipmentCusWorkspaceDetail;
  loading: boolean;
  error?: string;
  onRetry: () => void;
  /** SIL-498: the host page resolves the write gate — writable lot field,
   *  intake-mutation role and no accounting lock — before passing true. */
  canEditDeclaration?: boolean;
  declarationActions?: CusLotDeclarationActions;
  /** SIL-789 — when the accounting locks hold, the cell captions WHY it is
      static (the wire's own fieldAccess reason) instead of silently dying. */
  declarationLockReason?: string | null;
  /** SIL-508: the same intake gate for the container group's inline lines —
   *  each line still answers to its own fieldAccess mode. */
  canEditCargoLines?: boolean;
  containerLineActions?: CusLotContainerLineActions;
  /**
   * SIL-592 (id 692) — the CUS staff close for a live external-carrier trip,
   * restored where SIL-485's read-only rewrite dropped it: the per-container
   * Trạng thái cell. Absent outside the backend allowlist; the row gate keeps
   * OWN/terminal/planned lines clean. Rejects keep the dialog open.
   */
  onCompleteExternalTrip?: (line: ShipmentCusWorkspaceContainerLine) => Promise<void>;
  /**
   * SIL-714 (Spec I.4e) — Cập nhật biển số for the line's live external trip
   * still awaiting its plate: the Nhà xe / BKS cell becomes a click-to-edit
   * trigger (D2 quick edit) opening the shared dialog. Absent outside the
   * backend allowlist (ADMIN/MANAGER/DISPATCHER/CUS); the row gate keeps
   * OWN/plated/terminal lines plain text.
   */
  onUpdateExternalPlate?: (line: ShipmentCusWorkspaceContainerLine) => void;
  /** SIL-717 (id 837) — the drawer's "Thêm container" write + the row it
   *  copies (the sheet's LAST row); the host page owns both. */
  onAddContainer?: (entry: ContainerAddEntry) => Promise<boolean>;
  addContainerSource?: ShipmentCusWorkspaceContainerLine | null;
}) {
  const containers = detail?.containers ?? [];
  const totalWeight = containers.reduce((sum, line) => sum + Number(line.raw.cargoWeightKg ?? 0), 0);
  // QA 28/11 finding 12 (Folio LCL-01) — an LCL lot has no container lines by
  // definition, so the container count/weight band always read "0 container ·
  // Trọng lượng —". The saved cargo facts (packages, quy cách, weight) ride
  // the workspace row/summary; surface them for LCL instead of the
  // container-shaped figures. FCL keeps the container band untouched.
  const isLcl = (detail?.summary.cargoMode ?? item.cargoMode) === 'LCL';
  const lclPackageCount = detail?.summary.packageCount ?? item.packageCount ?? null;
  const lclPackageType = detail?.summary.packageType ?? item.packageType ?? null;
  // summary.raw carries the same list-item shape, but pre-dating producers
  // (and the workspace fixtures) may omit it — the card must render, not crash.
  const lclWeightKg = detail?.summary.raw?.cargoWeightKg ?? item.raw.cargoWeightKg ?? null;
  // One authority for count AND join — the same list the workboard row joins
  // (card 20260921_3), so the card can never inflate N past what it prints.
  // SIL-498: prefer the DETAIL summary — an inline tờ khai save force-reloads
  // the detail, so the card's count updates with the sheet; the list item
  // only catches up on the next 30s poll.
  const declarationNumbers = detail?.summary.declarationNumbers ?? item.declarationNumbers ?? [];
  // SIL-1508 (DIS-09) — the lot's distinct recorded external driver contacts,
  // read off the summary's assignment chips ('name · phone' strings). The
  // schema types the pair optional: pre-bfbd105d producers (and hand-built
  // fixtures) may omit it — those contribute nothing instead of crashing.
  const lotDriverContacts = Array.from(new Set((detail?.summary.carrierAssignments ?? item.carrierAssignments ?? [])
    .map((assignment) => [assignment.externalDriverName, assignment.externalDriverPhone]
      .filter((value): value is string => (value ?? '').trim() !== '')
      .join(' · '))
    .filter((contact) => contact !== '')));
  // Per-cont copy targets: rows still without a number, excluding the first
  // row itself (the copy source — SPEC SIL-498: the button lives on dòng đầu).
  const firstLine = containers[0] ?? null;
  const emptyDeclarationSiblingCount = firstLine
    ? containers.filter((candidate) => candidate.id !== firstLine.id && !(candidate.declarationNumber ?? '').trim()).length
    : 0;
  const financeCost = financeCostLine(item);
  const confirmationAttention = item.accountingConfirmation.status !== 'CONFIRMED';

  return (
    <div className="cus-lot-view">
      <CusLotStepper item={item} />

      {loading && !detail ? (
        <div className="cus-lot-loading"><Loader2 className="spin" aria-hidden="true" /> Đang tải chi tiết lô…</div>
      ) : error ? (
        <div className="cus-inline-error" role="alert"><span>{error}</span><button type="button" onClick={onRetry}>Thử lại</button></div>
      ) : (
        <>
          <section className="cus-lot-card" aria-labelledby={`cus-lot-identity-${item.id}`}>
            <header className="cus-lot-card__band">
              <div className="cus-lot-card__band-title">
                <h3 id={`cus-lot-identity-${item.id}`}>Nhận diện lô</h3>
                <p>Khách hàng, chứng từ và hướng xuất nhập khẩu</p>
              </div>
            </header>
            <div className="cus-lot-card__body">
              {/* SIL-710: thứ tự chứng từ: Booking → Tờ khai → Nhập/Xuất → Hãng tàu */}
              <div className="cus-lot-fact-grid">
                <FactCell label="Khách hàng">{item.customerName ?? dash}</FactCell>
                <FactCell label="Số bill/booking">{item.billOrBookNumber ?? dash}</FactCell>
                <FactCell label={`Số tờ khai${declarationNumbers.length > 0 ? ` (${declarationNumbers.length})` : ''}`}>
                  {declarationNumbers.length === 0
                    ? <span className="cus-lot-quiet">Chưa có tờ khai</span>
                    : declarationNumbers.join(', ')}
                </FactCell>
                <FactCell label="Hình thức XNK">{item.raw.tradeDirection === 'EXPORT' ? 'Xuất' : item.raw.tradeDirection === 'IMPORT' ? 'Nhập' : dash}</FactCell>
                {/* SIL-1373 (CUS-12) — 'Hãng tàu' is an FCL-only field (Folio
                    ch.3/10); the LCL view keeps its bill + declaration facts
                    and shows no carrier row at all. */}
                {!isLcl && <FactCell label="Hãng tàu">{item.shippingLineName ?? dash}</FactCell>}
                {/* SIL-1508 (DIS-09) — the recorded external driver contact
                    reads back at lot level from the summary's assignment
                    chips (live trip contact else planned, the plate's
                    read-through law). This is the containerless-LCL lot's
                    ONLY detail surface for the pair — it owns no container
                    line whose Nhà xe / BKS cell could print it. Blank pair
                    adds no fact. */}
                {lotDriverContacts.length > 0 && (
                  <FactCell label="Tài xế">{lotDriverContacts.join(' · ')}</FactCell>
                )}
              </div>
              <div className="cus-lot-fact-grid cus-lot-fact-grid--secondary">
                <div className="cus-lot-fact">
                  <span className="cus-lot-microlabel">Tuỳ chọn</span>
                  <span className="cus-lot-flags">
                    <span className={`cus-lot-flag${item.raw.isAdHoc ? ' cus-lot-flag--on' : ''}`}>Lệnh chạy ngoài: {item.raw.isAdHoc ? 'Có' : 'Không'}</span>
                    <span className={`cus-lot-flag${item.isCombined ? ' cus-lot-flag--on' : ''}`}>Đóng kết hợp: {item.isCombined ? 'Có' : 'Không'}</span>
                  </span>
                </div>
              </div>
            </div>
          </section>

          <section className="cus-lot-card" aria-labelledby={`cus-lot-cargo-${item.id}`}>
            <header className="cus-lot-card__band">
              <h3 id={`cus-lot-cargo-${item.id}`}>Thông tin hàng</h3>
              {isLcl ? (
                <p>
                  {lclPackageCount != null ? `${formatNumber(lclPackageCount)} kiện${lclPackageType?.trim() ? ` · Quy cách ${lclPackageType.trim()}` : ''}` : 'Hàng lẻ (LCL)'}
                  {' · Trọng lượng '}
                  {lclWeightKg ? formatWeight(String(lclWeightKg), 'LCL') : dash}
                </p>
              ) : (
                <p>
                  {containers.length} container · Trọng lượng {containers.length > 0 && totalWeight > 0 ? formatWeight(String(totalWeight), 'FCL') : dash}
                </p>
              )}
            </header>
            <div className="cus-lot-card__body cus-lot-card__body--flush">
              {containers.length === 0 ? (
                isLcl ? (
                  <p className="cus-lot-quiet cus-lot-empty-line">Lô hàng lẻ — hàng nguyên kiện, không có container trong lô.</p>
                ) : (
                  <p className="cus-lot-quiet cus-lot-empty-line">Chưa có container trong lô.</p>
                )
              ) : (
                <div className="cus-lot-table-scroll">
                  <table className="cus-lot-table">
                    <caption className="sr-only">Danh sách container của lô hàng</caption>
                    {/* SIL-552 (owner 28/10): the sheet's column geometry —
                        every column owns its width so the SỐ CONTAINER group
                        keeps the 240px its three label+control rows need. The
                        table grows past the drawer and scrolls inside the card
                        (overflow-x) instead of crushing the group. */}
                    <colgroup>
                      <col className="cus-lot-col__stt" />
                      <col className="cus-lot-col__container" />
                      <col className="cus-lot-col__declaration" />
                      <col className="cus-lot-col__site" />
                      <col className="cus-lot-col__route" />
                      <col className="cus-lot-col__carrier" />
                      <col className="cus-lot-col__lift" />
                      <col className="cus-lot-col__dropoff" />
                      <col className="cus-lot-col__appointment" />
                      {/* SIL-945 — the three freight groups ride the drawer:
                          12 money tracks between Đóng/trả and Trạng thái. */}
                      {FREIGHT_TRACKS.map((track) => (
                        <col key={track.sub + track.band} className={`cus-lot-col__money${track.total ? ' cus-lot-col__money--total' : ''}`} />
                      ))}
                      <col className="cus-lot-col__status" />
                    </colgroup>
                    <thead>
                      {/* SIL-945 — the KB §3.1.7 group band: one row above the
                          column names (9 identity tracks lead, Trạng thái
                          trails), the same band shape the workboard prints. */}
                      <tr className="cus-lot-groups-row">
                        <th colSpan={9} scope="colgroup" />
                        {(['outbound', 'inbound', 'chiHo'] as const).map((band) => (
                          <th key={band} colSpan={4} scope="colgroup">{FREIGHT_TRACK_BAND_LABEL[band]}</th>
                        ))}
                        <th colSpan={1} />
                      </tr>
                      <tr>
                        <th scope="col">STT</th>
                        <th scope="col">Số container</th>
                        <th scope="col">Số tờ khai</th>
                        <th scope="col">Nhà máy</th>
                        <th scope="col">Tuyến đường</th>
                        <th scope="col">Nhà xe / BKS</th>
                        <th scope="col">Cảng nâng</th>
                        <th scope="col">Cảng hạ</th>
                        <th scope="col">Đóng / trả</th>
                        {/* SIL-945 — the freight tracks: read-only money. */}
                        {FREIGHT_TRACKS.map((track) => (
                          <th key={track.sub + track.band} scope="col">{track.sub}</th>
                        ))}
                        <th scope="col">Trạng thái</th>
                      </tr>
                    </thead>
                    <tbody>
                      {containers.map((line, index) => (
                        <tr key={line.id}>
                          <th scope="row">{line.ordinal}</th>
                          <td className="cus-lot-cell--container">
                            <ContainerGroupCell
                              line={line}
                              detail={detail}
                              editable={canEditCargoLines}
                              actions={containerLineActions}
                              weightMode={isLcl ? 'LCL' : 'FCL'}
                            />
                          </td>
                          <td>
                            <DeclarationCell
                              line={line}
                              isFirst={index === 0}
                              emptySiblingCount={index === 0 ? emptyDeclarationSiblingCount : 0}
                              editable={canEditDeclaration}
                              lockReason={declarationLockReason}
                              actions={declarationActions}
                            />
                          </td>
                          <td>{line.factoryName ?? dash}</td>
                          <td>{line.routeName ?? dash}</td>
                          <td>
                            {/* SIL-714 (Spec I.4e): a live external trip still
                                awaiting its plate makes the Nhà xe / BKS cell a
                                click-to-edit trigger (D2 quick edit) — the same
                                house trigger idiom as the SỐ CONTAINER group;
                                plated/OWN/terminal lines stay plain text. */}
                            {onUpdateExternalPlate && canUpdateExternalTripPlate(line) ? (
                              <button
                                type="button"
                                className="cus-lot-line--trigger"
                                aria-haspopup="dialog"
                                aria-label={`Cập nhật biển số xe ngoài cho ${line.containerNumber?.trim() || `cont ${line.ordinal}`}`}
                                title="Bấm để nhập biển số thực tế — Điều vận và Chứng từ đều được sửa"
                                onClick={() => onUpdateExternalPlate(line)}
                              >
                                <span className="cus-lot-line__value">{carrierLine(line)}</span>
                              </button>
                            ) : carrierLine(line)}
                          </td>
                          <td>{line.liftSite ?? dash}</td>
                          <td>{line.dropoffSite ?? dash}</td>
                          <td>{line.customerAppointmentAt ? formatTimeShortDate(line.customerAppointmentAt) : dash}</td>
                          {/* SIL-945/SIL-1149 — the KB §3.1.7 freight cells:
                              two-line money (amount above, the Số hóa đơn
                              line below); '—' for chưa-xác-định, never a
                              fabricated 0; Tổng cước stays amount-only. */}
                          {FREIGHT_TRACKS.map((track) => {
                            const value = line.freightGroups
                              ? track.cell(line.freightGroups)
                              : { amount: null };
                            return (
                              <td key={track.sub + track.band} data-label={`${FREIGHT_TRACK_BAND_LABEL[track.band]} · ${track.sub}`}>
                                <FreightMoneyCell cell={value} total={track.total === true} />
                              </td>
                            );
                          })}
                          <td>
                            <span className={`cus-lot-dispatch ${DISPATCH_CHIP_CLASS[line.dispatchStatus]}`}>{dispatchStatusLabel(line.dispatchStatus)}</span>
                            {/* KB spec/2 §2.2.5 — the carrier payment-term
                                reason reads where the dispatch status reads:
                                while the carrier↔supplier link is broken the
                                row explains its undetermined hạn thanh toán
                                (server-derived read-time field). */}
                            {line.paymentTermWarning && (
                              <span className="cus-lot-payment-term-warn" role="status">{line.paymentTermWarning}</span>
                            )}
                            {/* SIL-592 (id 692) — the staff close for live
                                external trips, right where the dispatch
                                status reads (xe ngoài không dùng app). */}
                            {onCompleteExternalTrip && canCompleteExternalTrip(line) && (
                              <ExternalTripCompleteAction
                                identity={line.containerNumber?.trim() || `cont ${line.ordinal}`}
                                onComplete={() => onCompleteExternalTrip(line)}
                              />
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            {/* SIL-717 (id 837): the CUS Tổng quan drawer's "Thêm container"
                (SIL-180's card 221026173728) — the new row copies the row
                above, EXCEPT số cont + loại cont. The host page owns the
                write AND the source row. */}
            {onAddContainer && (
              <CusContainerAddSection
                source={addContainerSource ?? null}
                detail={detail}
                onAdd={onAddContainer}
              />
            )}
          </section>

          {/* SIL-1144 (KB Ch.10 §10.6.7, QA-Retest4 28/11) — the drawer's
              "Tờ khai hải quan" register: the same management band the
              create form owns, reading the SAME per-container values the
              sheet's SỐ TỜ KHAI column edits (SIL-498). FCL carries one row
              per container (pill + per-row delete + the '+ Thêm tờ khai'
              slot reusing the SIL-717 add flow); an LCL lot has no container
              rows by definition, so its lot-level number reads as one
              register row (no drawer write — the lot-level ô lives on the
              edit form). A locked fieldAccess renders the rows read-only
              with the lock reason captioned, exactly like the sheet's cell. */}
          <section className="cus-lot-card" aria-labelledby={`cus-lot-decl-${item.id}`}>
            <header className="cus-lot-card__band">
              <div className="cus-lot-card__band-title">
                <h3 id={`cus-lot-decl-${item.id}`}>Tờ khai hải quan</h3>
                <p>Có tờ khai cấp container = Đầy đủ · không có = Vẫn thiếu</p>
              </div>
            </header>
            <div className="cus-lot-card__body">
              {isLcl ? (
                <div className="cus-lot-decl-register">
                  <DeclarationRegisterRow
                    context="Tờ khai cấp lô"
                    value={declarationNumbers.join(', ')}
                    present={declarationNumbers.length > 0}
                    lockReason={canEditDeclaration ? null : declarationLockReason}
                  />
                </div>
              ) : (
                <>
                  <div className="cus-lot-decl-register">
                    {containers.map((line) => (
                      <DeclarationRegisterRow
                        key={line.id}
                        context={`Container ${line.ordinal}${line.containerNumber ? ` · ${line.containerNumber}` : ''}`}
                        value={(line.declarationNumber ?? '').trim()}
                        present={Boolean((line.declarationNumber ?? '').trim())}
                        lockReason={canEditDeclaration ? null : declarationLockReason}
                        onDelete={canEditDeclaration && declarationActions
                          ? () => declarationActions.onSaveDeclaration(line, '')
                          : undefined}
                      />
                    ))}
                  </div>
                  {onAddContainer && (
                    <CusContainerAddSection
                      source={addContainerSource ?? null}
                      detail={detail}
                      onAdd={onAddContainer}
                      triggerLabel="Thêm tờ khai"
                      triggerAriaLabel="+ Thêm tờ khai"
                    />
                  )}
                </>
              )}
            </div>
          </section>

          <div className="cus-lot-cards-row">
            <section className="cus-lot-card" aria-labelledby={`cus-lot-schedule-${item.id}`}>
              <header className="cus-lot-card__band"><h3 id={`cus-lot-schedule-${item.id}`}>Lịch &amp; ghi chú</h3></header>
              <div className="cus-lot-card__body">
                <div className="cus-lot-fact-grid cus-lot-fact-grid--two">
                  <FactCell label="Lịch cont">
                    {item.appointmentGroups.length === 0
                      ? <span className="cus-lot-quiet">Chưa có lịch</span>
                      : item.appointmentGroups.map((group) => (
                        <span key={`${group.at}-${group.factoryName ?? ''}`} className="cus-lot-appointment">
                          {formatTimeShortDate(group.at)}{group.factoryName ? ` · ${group.factoryName}` : ''} · {group.containerSummary}
                        </span>
                      ))}
                  </FactCell>
                  <FactCell label="Phơi phiếu">{item.documentCustody.label ?? 'Chưa xác định'}</FactCell>
                  <FactCell label="Hồ sơ gốc">
                    {/* SIL-1073 (KB Ch3 §3.5.4, Lớp 2) — the original-document-
                        set state rides the workspace item; the optional-field
                        branch only fires for producers predating the field. */}
                    {item.documentSet == null ? (
                      <span className="cus-lot-quiet">Chưa xác định</span>
                    ) : (
                      <span className={
                        item.documentSet.status === ShipmentDocumentSetStatus.COMPLETE
                          ? 'cus-lot-tone-ok'
                          : item.documentSet.status === ShipmentDocumentSetStatus.SUPPLEMENTING
                            ? 'cus-lot-tone-warn'
                            : 'cus-lot-tone-danger'
                      }>
                        {item.documentSet.label}
                        {item.documentSet.missingDocuments.length > 0 && (
                          <span className="cus-lot-quiet"> · {item.documentSet.missingDocuments.join(', ')}</span>
                        )}
                      </span>
                    )}
                  </FactCell>
                  <FactCell label="Ngày giờ đóng/trả">
                    {/* SIL-610 (id 713): legacy date-only lots read the
                        trip-derived instant before falling back to the bare
                        day — same chain the workboard cell renders. */}
                    {(() => {
                      const scheduleValue = item.plannedReturnAt ?? item.closingAt ?? item.derivedScheduleAt;
                      return scheduleValue
                        ? formatDateTimeShort(scheduleValue)
                        : (item.transportDate ? formatISODate(item.transportDate) : dash);
                    })()}
                  </FactCell>
                  <FactCell label="Ghi chú">
                    {[item.customerNotes, item.operationalNotes].filter(Boolean).join(' — ') || dash}
                  </FactCell>
                </div>
              </div>
            </section>

            <section className="cus-lot-card" aria-labelledby={`cus-lot-finance-${item.id}`}>
              <header className="cus-lot-card__band"><h3 id={`cus-lot-finance-${item.id}`}>Đối soát</h3></header>
              <div className="cus-lot-card__body">
                <div className="cus-lot-fact-grid cus-lot-fact-grid--two">
                  <FactCell label="Chi phí">
                    <span className={financeCost.tone === 'danger' ? 'cus-lot-tone-danger' : financeCost.tone === 'ok' ? 'cus-lot-tone-ok' : undefined}>{financeCost.text}</span>
                  </FactCell>
                  <FactCell label="Tài chính">
                    <span className={confirmationAttention ? 'cus-lot-tone-warn' : 'cus-lot-tone-ok'}>{accountingConfirmationLabel(item.accountingConfirmation)}</span>
                  </FactCell>
                </div>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
