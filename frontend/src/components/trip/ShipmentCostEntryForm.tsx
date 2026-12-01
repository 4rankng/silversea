import { PhotoImage } from '../shared/PhotoImage';
import { useEffect, useRef, useState } from 'react';
import { Camera, Plus, ReceiptText, StickyNote, Trash2 } from 'lucide-react';
import {
  DRIVER_INCIDENTAL_COST_LABELS,
  NO_INVOICE_EVIDENCE_TYPE_LABELS,
  DriverIncidentalCostType,
} from '@tingting/shared';
import { driverClient, type DriverIncidentalCostView } from '../../api/driverClient';
import { NumberField, TextField, UuiSelectField } from '../../design-system';
import { formatCurrency, formatISODate } from '../../lib/format';
import { useAuthedPhotoUrls } from '../../lib/api/photo';
import { actionErrorMessage } from '../../lib/api/action-error';
import { driverExpenseOption, requiredEvidenceTypeForExpenseCode, type DriverExpenseOption } from '../../features/driver/driver-expense-options';
import { driverLotCostRequiresReceipt } from '@tingting/shared';
import { useDriverExpenseEntry, type DriverExpenseDraft } from '../../features/driver/useDriverExpenseEntry';
import { registerOverlay, unregisterOverlay } from '../../lib/overlayState';
import './ShipmentCostEntryForm.css';
import { DriverSavedExpenseProofs, EvidenceKindTicks } from './DriverSavedExpenseProofs';
import { DriverExpenseCorrection } from './DriverExpenseCorrection';

export interface ShipmentCostEntryFormProps {
  tripId: number;
  totalRoadAllowance: string | null;
  costSubmissionNote?: string | null;
  readOnly?: boolean;
  /** Card 20260926_30 item 16: the page's top progress strip shows the saved
   *  cost-entry count without scrolling — the form owns the entry list, so it
   *  reports the count up whenever it changes. */
  onEntriesCountChange?: (count: number) => void;
  /** QA: the fixed bottom action bars otherwise paint over the inline
   *  entry form's own Hủy / Lưu tất cả row once [+ Thêm chi phí] expands
   *  the form past them. The page hides those bars while the form is open —
   *  this reports every open ⇄ closed transition, whatever closed it
   *  (Hủy, a successful save, or re-opening). */
  onOpenChange?: (open: boolean) => void;
}

/**
 * The ONE photo rule for a draft row, shared by the row's reminder/disable and
 * the form's submit gate — a mirror of the server's single rule set
 * (`insertDriverIncidentalCostTx`), never a wider or narrower local reading.
 * SIL-769 (09/11, customer CR-006 2B — "khách hàng bảo thế nào thì làm thế"):
 * the biên lai photo is mandatory for EXACTLY the three shared lot fees
 * (Phí Nâng / Phí Hạ / Lưu vỏ — DRIVER_RECEIPT_REQUIRED_EXPENSE_TYPE_CODES);
 * every other lot row saves without a photo, superseding CP700-03's group law.
 * A required-evidence code (Sửa chữa dọc đường's hand-written receipt) still
 * needs its paper whatever the picker says.
 *
 * SIL-759 (spec_fix 09/11 Phần II Epic 1 mục 2): the [+ Thêm chi phí] form is
 * LOT-ONLY, one horizontal row per draft — the Tiền đường bucket is system
 * money (định mức tạm tính) the driver only views, with the "Ghi chú tiền
 * đường" for discrepancies, so the road options/norms are no longer offered
 * here. The evidence-kind ticks ride along: a catalog-classified lot fee's
 * paper kind follows the catalog itself (INVOICED ⇒ INVOICE, else RECEIPT) —
 * the same classification the server applies on the receivable side, whose
 * `evidenceKind === 'RECEIPT'` photo clause now guards ROAD rows only — lot
 * rows answer to the SIL-769 fee set above.
 */
function receiptStillNeeded(selected: DriverExpenseOption): boolean {
  if (requiredEvidenceTypeForExpenseCode(selected.expenseTypeCode) != null) return true;
  return driverLotCostRequiresReceipt(selected.expenseTypeCode);
}

/** Saved-row caption: the paper the row carries. Legacy rows (`evidence_kind`
 *  NULL) were never backfilled — "Chưa phân loại chứng từ"; SIL-1132's
 *  kind-aware panel writes/changes the value on the saved row. Card
 *  141026230700: drivers no longer type invoice numbers, so an INVOICE row
 *  without one just says its kind (the number lives on the photographed paper
 *  for kế toán phơi phiếu). */
function evidenceCaption(entry: DriverIncidentalCostView): string {
  if (entry.evidenceKind == null) return 'Chưa phân loại chứng từ';
  // SIL-1465 QA retest (comment 13738) — a converted receipt must show its
  // official invoice number ("dòng gốc … không thấy số hóa đơn mới" was the
  // fail): the caption prefers the live Số HĐ whatever the declared kind.
  if (entry.invoiceNumber) return `HĐ ${entry.invoiceNumber}`;
  return entry.evidenceKind === 'INVOICE' ? 'Hóa đơn' : 'Phiếu thu';
}

/** Which of the two card-141026230700 tables a SAVED row belongs to. Rows
 *  written before `costGroup` existed (NULL) follow the same fallback the
 *  write path uses: TOLL/PARKING/PER_DIEM are road money, everything else is
 *  a lot cost. */
function tableGroupOf(entry: DriverIncidentalCostView): 'DRIVER_SHIPMENT' | 'DRIVER_ROAD' {
  if (entry.costGroup === 'DRIVER_SHIPMENT' || entry.costGroup === 'DRIVER_ROAD') return entry.costGroup;
  return ([
    DriverIncidentalCostType.TOLL,
    DriverIncidentalCostType.PARKING,
    DriverIncidentalCostType.PER_DIEM,
  ] as DriverIncidentalCostType[]).includes(entry.costType) ? 'DRIVER_ROAD' : 'DRIVER_SHIPMENT';
}

interface CostDraftRowProps {
  index: number;
  row: DriverExpenseDraft;
  options: DriverExpenseOption[];
  disabled: boolean;
  /** This row's photo upload is in flight. */
  uploading: boolean;
  /** This row's upload failed; the file is kept so "Thử tải lại ảnh" can replay it. */
  pendingFile: File | null;
  onPatch: (next: Partial<DriverExpenseDraft>) => void;
  onChooseOption: (code: string) => void;
  onUpload: (file: File) => void;
  onRemove: () => void;
  onDiscardPendingFile: () => void;
}

/** SIL-759 — one draft row = ONE horizontal line with exactly four parts:
 *  Tên chi phí (dropdown, lot fees only) · Số tiền · camera icon · Xóa dòng.
 *  The day is system-assigned at entry time (occurredAt defaults to today);
 *  below the line ride the SIL-1132 Hóa đơn / Phiếu thu tick pair, then the
 *  "Chi phí lô hàng khác" name field, the compact upload states and the
 *  CP700-03 gate. */
function CostDraftRow({ index, row, options, disabled, uploading, pendingFile, onPatch, onChooseOption, onUpload, onRemove, onDiscardPendingFile }: CostDraftRowProps) {
  const selected = driverExpenseOption(row.option, options);
  const catalogClassified = selected.expenseTypeCode != null;
  const requiredEvidence = requiredEvidenceTypeForExpenseCode(selected.expenseTypeCode);
  const requiresReceipt = requiredEvidence != null;
  const evidenceLabel = requiredEvidence == null ? '' : NO_INVOICE_EVIDENCE_TYPE_LABELS[requiredEvidence];
  const receiptMissing = receiptStillNeeded(selected) && !row.receiptStorageKey;
  // SIL-769 — the three shared lot fees keep the "(bắt buộc)" affordance and
  // name THE FEE in the blocking line; every other row shows the optional
  // label and never blocks the save.
  const cameraLabel = uploading ? 'Đang tải ảnh biên lai'
    : row.receiptStorageKey ? 'Thay ảnh biên lai — đã đính kèm'
    : requiresReceipt ? `Chụp / chọn ${evidenceLabel} (bắt buộc)`
    : receiptMissing ? 'Chụp / chọn biên lai (bắt buộc)'
    : 'Chụp / chọn biên lai';

  return (
    <section className="shipment-cost-entry__draft-row" aria-label={`Khoản chi ${index + 1}`}>
      <div className="shipment-cost-entry__draft-line">
        <UuiSelectField label="Tên chi phí" value={row.option} disabled={disabled} onChange={(event) => onChooseOption(event.target.value)}
          options={options.filter(option => option.group === 'DRIVER_SHIPMENT').map(option => ({ value: option.code, label: option.label }))} />
        <NumberField controlSize="sm" label="Số tiền" grouped signed value={row.amount} onChange={(amount) => onPatch({ amount })} min={-999_999_999_999} step={1} max={999_999_999_999} required disabled={disabled} />
        <div className="shipment-cost-entry__row-actions">
          {/* SIL-759 — the camera rides the money field as a small icon button
              (action icon, aria-labelled — house law §4), replacing the old
              full-width "Chụp / chọn biên lai" block. Attached state flips the
              glyph to the receipt icon; the compact status line below is the
              text confirmation. */}
          <label className="btn btn--secondary btn--icon btn--sm shipment-cost-entry__camera-icon" title={cameraLabel}>
            {row.receiptStorageKey ? <ReceiptText size={16} aria-hidden="true" /> : <Camera size={16} aria-hidden="true" />}
            <input type="file" accept="image/*" className="sr-only" aria-label="Chọn ảnh biên lai" disabled={disabled} onChange={(event) => { const file = event.target.files?.[0]; event.currentTarget.value = ''; if (file) onUpload(file); }} />
          </label>
          <button type="button" className="btn btn--ghost btn--icon btn--sm" aria-label={`Xóa dòng ${index + 1}`} title="Xóa dòng" disabled={disabled} onClick={onRemove}><Trash2 size={16} aria-hidden="true" /></button>
        </div>
      </div>
      {/* SIL-1132 (KB §10.6.2 / SIL-271) — the Hóa đơn / Phiếu thu tick pair
          returns as a one-of-two choice below the line. The preselected tick is
          the SIL-759 catalog derivation; the driver's flip is the row's kind
          and rides the create body. Số/Ngày hóa đơn stay gone (card
          141026230700): the number lives on the photographed paper. */}
      <EvidenceKindTicks value={row.evidenceKind} disabled={disabled} onSelect={(kind) => onPatch({ evidenceKind: kind })} />
      {/* SIL-1465 (QA 13738 — Folio Ch.6 / §10.6.2): a Phiếu-thu row offers
          its optional paper số. The removed card-141026230700 pair is the
          INVOICE pair (Số/Ngày hóa đơn) — this one is the receipt lane. */}
      {row.evidenceKind === 'RECEIPT' && (
        <TextField controlSize="sm" label="Số phiếu thu (tùy chọn)" value={row.receiptNumber} disabled={disabled} maxLength={100}
          placeholder="Để trống nếu chưa có số" onChange={(event) => onPatch({ receiptNumber: event.target.value })} />
      )}
      {!catalogClassified && (
        <TextField controlSize="sm" label="Tên khoản chi" value={row.feeName} disabled={disabled} maxLength={200} placeholder={selected.label} onChange={(event) => onPatch({ feeName: event.target.value })} />
      )}
      {/* SIL-1042 (K5.49) — typing a negative is now a FIELD ERROR, not an
          informational note: the driver input screen requires a positive
          amount, and the save refuses the row (same refusal as the hook's
          row-numbered check and the server guard). The old "excluded from
          totals" explanation lives on the SAVED-row caption instead. */}
      {Number(row.amount) < 0 && (
        <p className="shipment-cost-entry__banner--error" role="alert" data-testid="shipment-cost-negative-error">
          Số tiền phải là số dương — màn nhập không nhận số âm; khoản hoàn lại do kế toán ghi ở tầng đối soát.
        </p>
      )}
      {row.receiptStorageKey && <p className="shipment-cost-entry__empty" role="status">Đã đính kèm biên lai.</p>}
      {pendingFile && <div className="shipment-cost-entry__upload-retry" role="status"><span>{pendingFile.name} · Chưa tải thành công</span><button type="button" className="btn btn--secondary btn--sm" disabled={disabled} onClick={() => onUpload(pendingFile)}>Thử tải lại ảnh</button><button type="button" className="btn btn--ghost btn--sm" disabled={disabled} onClick={onDiscardPendingFile}>Bỏ ảnh chưa tải</button></div>}
      {/* SIL-769 — the blocking line NAMES the fee that is missing its biên
          lai (Phí nâng / Phí hạ / Phí lưu bãi), mirroring the server's own
          refusal; a mandated-evidence code names its paper instead. The form
          blocks the submit (never silently) until the paper is attached, and
          the server refuses the row without it. */}
      {receiptMissing && <p className="shipment-cost-entry__empty" role="status" data-testid="shipment-cost-receipt-required">{requiresReceipt ? `${selected.label} phải kèm ${evidenceLabel} — kế toán phơi phiếu đối chiếu chứng từ giấy này.` : `${selected.label} phải kèm ảnh biên lai trước khi lưu.`}</p>}
    </section>
  );
}

export function ShipmentCostEntryForm({ tripId, totalRoadAllowance, costSubmissionNote = null, readOnly = false, onEntriesCountChange, onOpenChange }: ShipmentCostEntryFormProps) {
  const state = useDriverExpenseEntry(tripId, readOnly);

  useEffect(() => {
    onEntriesCountChange?.(state.entries.length);
  }, [state.entries.length, onEntriesCountChange]);

  // Every open ⇄ closed transition rides up, whatever closed the form
  // (Hủy, a successful save) — the effect reads the state, not the buttons.
  useEffect(() => {
    onOpenChange?.(state.open);
  }, [state.open, onOpenChange]);

  // SIL-1273 (QA 28/11): the open expense form is the page's topmost layer.
  // Escape must close ONLY it (Hủy semantics) — never run the page-level
  // back shortcut underneath, or the driver loses the whole unsaved draft to
  // a stray Esc. Mirrors /my-penalties: the open layer consumes the key, the
  // page stays; with the form closed Esc keeps navigating back unchanged.
  // registerOverlay makes useBackShortcut yield; the capture-phase handler
  // runs before window bubble listeners and closes the form itself.
  // Topmost-layer law: a nested layer owns Escape FIRST — an open options
  // list closes via its own combobox handler (aria-expanded flips off the
  // instant the key lands, so a quick second Esc still reaches the form), a
  // photo viewer via its modal. The select popover itself is excluded from
  // the dialog probe — it carries role="dialog" but is the layer closing.
  const cancelRef = useRef(state.cancel);
  cancelRef.current = state.cancel;
  useEffect(() => {
    if (!state.open) return;
    registerOverlay();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[role="combobox"][aria-expanded="true"], [aria-haspopup="listbox"][aria-expanded="true"], [role="dialog"]:not(.uui-select-popover), [role="alertdialog"]')) return;
      event.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      unregisterOverlay();
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [state.open]);

  const disabled = readOnly || state.busy || state.uploading;
  // DRV-DET-08: receipt evidence loads with the Authorization header (blob),
  // never a ?token= query string. Index-aligned with state.entries.
  const receiptUrls = useAuthedPhotoUrls(state.entries.map((entry) => entry.receiptStorageKey));
  const [sectionNote, setSectionNote] = useState(costSubmissionNote ?? '');
  const [savedNote, setSavedNote] = useState(costSubmissionNote ?? '');
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const noteLock = useRef(false);
  // Card 20260926_29 item 14: the note row starts collapsed (the editor
  // opens on tap; a saved note previews as one line).
  const [noteOpen, setNoteOpen] = useState(Boolean(costSubmissionNote));
  async function saveNote() {
    if (disabled || noteLock.current) return;
    noteLock.current = true; setNoteSaving(true); setNoteError(null);
    try { await driverClient.updateCostSubmissionNote(tripId, sectionNote); setSavedNote(sectionNote); setNoteOpen(false); }
    catch (cause) {
      // SIL-1035 — shared mapping: offline comes out as the Vietnamese
      // sentence, server refusals stay verbatim.
      const message = actionErrorMessage('lưu ghi chú tiền đường', cause, 'Chưa lưu được ghi chú.');
      if (message !== null) setNoteError(message);
    }
    finally { noteLock.current = false; setNoteSaving(false); }
  }
  // The submit gate reads the same per-row photo rule the rows display.
  const blockedRow = state.drafts.some(row => receiptStillNeeded(driverExpenseOption(row.option, state.options)) && !row.receiptStorageKey);
  const hasRoadNorm = totalRoadAllowance != null && Number(totalRoadAllowance) > 0;

  const noteEditor = (
    <div className="shipment-cost-entry__section-note" data-testid="cost-note-row">
      {/* Card 20260926_29 item 14, SIL-759 wording: ONE collapsed row inside
          the Tiền đường table — "Ghi chú tiền đường" sits right under the
          system's tạm tính so the driver records the actual money + reason for
          kế toán đối soát. */}
      {noteOpen ? (
        <>
          <TextField controlSize="sm" label="Ghi chú tiền đường" value={sectionNote} maxLength={2000} disabled={readOnly || noteSaving} onChange={(event) => setSectionNote(event.target.value)} />
          {noteError && <p role="alert" className="shipment-cost-entry__banner--error">{noteError}</p>}
          {!readOnly && <button type="button" className="btn btn--secondary btn--sm" disabled={disabled || noteSaving || sectionNote === savedNote} onClick={() => void saveNote()}>{noteSaving ? 'Đang lưu…' : 'Lưu ghi chú'}</button>}
        </>
        ) : savedNote ? (
        <button type="button" className="shipment-cost-entry__note-collapsed" onClick={() => setNoteOpen(true)} title={savedNote}>
          <StickyNote size={14} aria-hidden="true" />
          <span className="shipment-cost-entry__note-text">{savedNote}</span>
        </button>
      ) : (
        <button type="button" className="shipment-cost-entry__note-collapsed" onClick={() => setNoteOpen(true)}>
          <Plus size={14} aria-hidden="true" />
          <span>Ghi chú tiền đường</span>
        </button>
      )}
    </div>
  );

  return <section className="shipment-cost-entry" aria-label="Chi phí chuyến">
    <header className="shipment-cost-entry__head">
      <div><h2 className="shipment-cost-entry__title">Chi phí lô hàng & tiền đường</h2>
        <p className="shipment-cost-entry__subtitle">Ghi khoản thực tế bạn đã chi; kế toán đối chiếu và thanh toán riêng.</p></div>
    </header>
    {state.loadError && <div role="alert" className="shipment-cost-entry__banner--error">{state.loadError} <button type="button" className="btn btn--secondary btn--sm" onClick={() => void state.refresh()}>Thử tải lại</button></div>}
    {/* Card 141026230700 — TWO tables, "Chi phí lô hàng" and "Tiền đường",
        always both visible. SIL-759: the road table leads with the SYSTEM
        tạm tính định mức (locked, read-only — no add control in this area)
        and the "Ghi chú tiền đường" right below it; the [+ Thêm chi phí]
        button lives in the LOT table head only. */}
    {state.loading ? <p role="status">Đang tải chi phí…</p> : !state.loadError && <>
      {/* QA 28/11 slice A: the empty face was a 257px illustration + copy
          between the section heading and the add control. The compact
          'Chưa có chi phí phát sinh' line now sits IN the lot table head,
          beside the [+ Thêm chi phí] button — no illustration block at all. */}
      <div className="shipment-cost-entry__tables">
        {([['lot', 'Chi phí lô hàng', 'DRIVER_SHIPMENT', 'Chưa có chi phí lô hàng phát sinh.'], ['road', 'Tiền đường', 'DRIVER_ROAD', 'Chưa có tiền đường phát sinh.']] as const).map(([key, title, group, emptyText]) => {
          // receiptUrls is index-aligned with state.entries — pair each entry
          // with its URL BEFORE partitioning, or the split shifts the indices.
          const rows = state.entries.map((entry, index) => ({ entry, url: receiptUrls[index] })).filter(({ entry }) => tableGroupOf(entry) === group);
          return (
            <section key={group} className="shipment-cost-entry__table" aria-label={`Bảng ${title}`}>
              <div className="shipment-cost-entry__table-head">
                <h3 className="shipment-cost-entry__table-title">{title}</h3>
                {key === 'lot' && state.entries.length === 0 && <span className="shipment-cost-entry__empty-inline">Chưa có chi phí phát sinh</span>}
                {key === 'lot' && !state.open && !readOnly && <button type="button" className="btn btn--primary btn--sm" onClick={() => { state.setOpen(true); if (state.drafts.length === 0) state.addDraft(); }}><Plus size={15} /> Thêm chi phí</button>}
              </div>
              {key === 'road' && (
                <div className="shipment-cost-entry__road-norm" data-testid="shipment-cost-road-allowance">
                  {hasRoadNorm
                    ? <div className="shipment-cost-entry__road-norm-amount"><span>Tạm tính định mức</span><strong>{formatCurrency(totalRoadAllowance)}</strong></div>
                    : <p className="shipment-cost-entry__empty">Chưa có định mức tiền tuyến.</p>}
                  {noteEditor}
                </div>
              )}
              {rows.length === 0 && (key === 'road' || state.entries.length > 0)
                ? <p className="shipment-cost-entry__empty">{emptyText}</p>
                : <ul className="shipment-cost-entry__list">{rows.map(({ entry, url }) => <li key={entry.id} className="shipment-cost-entry__item">
                  {entry.receiptStorageKey && <a href={url || undefined} target="_blank" rel="noreferrer" aria-label={`Xem biên lai ${entry.feeName || DRIVER_INCIDENTAL_COST_LABELS[entry.costType]}`}><PhotoImage src={url} alt="Biên lai" className="shipment-cost-entry__thumb" /></a>}
                  <div className="shipment-cost-entry__item-body"><div className="shipment-cost-entry__item-top"><strong>{entry.feeName || DRIVER_INCIDENTAL_COST_LABELS[entry.costType]}</strong><span className="shipment-cost-entry__item-amount">{formatCurrency(entry.amount)}</span></div>
                    <div className="shipment-cost-entry__item-meta"><span>{formatISODate(entry.occurredAt)}</span><span>{evidenceCaption(entry)}</span>
                    {/* Card 081026091900 — trip 79 showed a TOLL pair (-30.000 then +30.000),
                        BOTH captioned "Tôi chi / Tiền đường". A negative row is an
                        adjusting entry, not a spend: ruling 20260928_197, shipped and
                        QA PASSED on the Ops wallet (071026210530). That fix reached only
                        that surface — the driver list is the same defect class. Reusing the
                        already-approved wording keeps one rule across both screens. */}
                    {Number(entry.amount) < 0 && (
                      <span
                        className="shipment-cost-entry__item-adjustment"
                        title="Dòng âm là bút toán điều chỉnh — tương đương bỏ/bớt khoản, KHÔNG phải một khoản chi, và không được cộng vào tổng."
                      >
                        — bút toán điều chỉnh (dòng âm)
                      </span>
                    )}
                  </div>
                    {entry.note && <span className="shipment-cost-entry__item-note">{entry.note}</span>}
                    {/* Card 20261005 — dòng hệ thống tự ghi nhận bị khóa với lái xe:
                        "Tiền đường" (ROAD_ALLOWANCE, hệ thống chép từ bảng giá
                        `road_allowances` vào tổng chuyến) và "Phí nâng/hạ theo vùng"
                        (LIFT_DROP_ZONE, giá cấu hình theo cảng). Không nút sửa, không nút
                        chứng từ — sửa sẽ trùng số liệu hệ thống; kế toán điều chỉnh tại
                        màn hình phơi phiếu. Các loại phí khác giữ nguyên nút sửa/chứng từ. */}
                    {entry.costType === DriverIncidentalCostType.ROAD_ALLOWANCE || entry.costType === DriverIncidentalCostType.LIFT_DROP_ZONE ? (
                      <p className="shipment-cost-entry__item-note">Hệ thống tự ghi nhận — Kế toán điều chỉnh tại màn hình phơi phiếu.</p>
                    ) : (
                      <>
                        {/* SIL-1132 — the panel is kind-aware: it carries the
                            row's declared kind and lets the driver declare /
                            attach the right document. The declaration is an
                            edit of the saved row, so readOnly trips keep the
                            panel view-only (no callback, no pair). */}
                        <DriverSavedExpenseProofs expenseId={entry.id} evidenceKind={entry.evidenceKind ?? null} onKindDeclared={readOnly ? undefined : state.refresh} />
                        {!readOnly && <DriverExpenseCorrection expenseId={entry.id} onSaved={state.refresh} />}
                      </>
                    )}
                  </div>
                </li>)}</ul>}
            {/* P2-15 (audit 2026-11-27): the draft form mounts inside the
                'Chi phí lô hàng' section it feeds — it used to render after
                BOTH tables at the very bottom of the panel. */}
            {key === 'lot' && state.open && <form className="shipment-cost-entry__form" onSubmit={(event) => void state.save(event)}>
      {/* Step 3 — draft table: rows accumulate, then ONE all-or-nothing save. */}
      <button type="button" className="btn btn--secondary btn--sm shipment-cost-entry__draft-add" disabled={disabled} onClick={state.addDraft}><Plus size={15} /> Thêm dòng</button>
      {state.error && <div className="shipment-cost-entry__banner--error" role="alert">{state.error}</div>}
      {state.drafts.map((row, index) => <CostDraftRow
        key={index}
        index={index}
        row={row}
        options={state.options}
        disabled={disabled}
        uploading={state.uploadingIndex === index}
        pendingFile={!state.uploading && state.pendingFile?.index === index ? state.pendingFile.file : null}
        onPatch={(next) => state.patchDraft(index, next)}
        onChooseOption={(code) => state.chooseOptionFor(index, code)}
        onUpload={(file) => void state.upload(file, index)}
        onRemove={() => state.removeDraft(index)}
        onDiscardPendingFile={state.discardPendingFile}
      />)}
      <div className="shipment-cost-entry__form-actions"><button type="button" className="btn btn--secondary" disabled={state.busy || state.uploading} onClick={state.cancel}>Hủy</button><button type="submit" className="btn btn--primary" disabled={disabled || state.drafts.length === 0 || blockedRow}>{state.busy ? 'Đang lưu…' : `Lưu tất cả (${state.drafts.length} dòng)`}</button></div>
    </form>}
            </section>
          );
        })}
      </div>
    </>}
  </section>;
}

export default ShipmentCostEntryForm;
