import { useCallback, useEffect, useRef, useState } from 'react';
import { randomId } from "../../lib/random-id";
import { DriverIncidentalCostType } from '@tingting/shared';
import { driverClient, type DriverIncidentalCostItem, type DriverIncidentalCostView } from '../../api/driverClient';
import { actionErrorMessage, backgroundErrorMessage } from '../../lib/api/action-error';
import { businessDateISO } from '../../lib/format';
import { DRIVER_EXPENSE_OPTIONS, driverExpenseOption, driverLotCostInvoiceClass, type DriverExpenseOption } from './driver-expense-options';

export type DriverEvidenceKind = 'INVOICE' | 'RECEIPT';

export interface DriverExpenseDraft {
  // Card 20261005 — "Người chi" gỡ khỏi chi phí lái xe: lái xe ghi khoản đã chi,
  // kế toán quyết định bên thực chi. Draft không còn trường payerKind.
  // Card 141026230700 — Số/Ngày hóa đơn rời màn lái xe: chứng từ là ảnh biên
  // lai (bắt buộc với mọi dòng lô hàng), kế toán đọc số trên ảnh ở màn phơi
  // phiếu. Draft không còn trường invoiceNumber/invoiceDate.
  // SIL-759 → SIL-1132 — lot-only draft row: no per-row note, no driver-picked
  // date (occurredAt is system-set), and still no typed Số/Ngày hóa đơn. The
  // document kind IS on the row again (KB §10.6.2 / SIL-271): the Hóa đơn /
  // Phiếu thu tick pair, one of two. The default stays the SIL-759 catalog
  // derivation (INVOICED ⇒ INVOICE, else RECEIPT) — the driver's tick is the
  // override, and whatever stands at save time is what the create body carries.
  option: string; amount: number | ''; occurredAt: string;
  feeName: string; receiptStorageKey: string | null;
  evidenceKind: DriverEvidenceKind;
  /** SIL-1465 (QA 13738 — Folio Ch.6 / §10.6.2) — the Phiếu-thu paper số,
   *  optional ("Số phiếu thu (tùy chọn)"). Card 141026230700 removed the
   *  INVOICE pair (Số/Ngày hóa đơn), not this one. */
  receiptNumber: string;
}

/** SIL-1132 — the DEFAULT document kind of a fee pick: the SIL-759 catalog
 *  derivation (INVOICED ⇒ INVOICE, else RECEIPT), shared by the blank row and
 *  every option change so the preselected tick can never drift from the
 *  catalog. The driver's explicit tick overrides it per row. */
export function derivedEvidenceKind(option: DriverExpenseOption): DriverEvidenceKind {
  return driverLotCostInvoiceClass(option.expenseTypeCode) === 'INVOICED' ? 'INVOICE' : 'RECEIPT';
}

const blankDraft = (): DriverExpenseDraft => ({
  option: 'lift', amount: '', occurredAt: businessDateISO(), feeName: '', receiptStorageKey: null, receiptNumber: '',
  // 'lift' (Phí nâng — LIFTING, catalog-invoiced) derives Hóa đơn — same law
  // the picker applies on every later option change.
  evidenceKind: derivedEvidenceKind(driverExpenseOption('lift')),
});

export function useDriverExpenseEntry(tripId: number, readOnly: boolean) {
  // SIL-759 — the driver add form is LOT-ONLY (Phí nâng, Phí hạ, Lưu kho/bãi,
  // Khác…): the Tiền đường bucket is system money the driver only views, so
  // the fee-norm catalog fetch that fed the old road dropdown is gone.
  const options = DRIVER_EXPENSE_OPTIONS;
  const [entries, setEntries] = useState<DriverIncidentalCostView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Step 3 — the form is a DRAFT TABLE: the driver keeps adding rows and saves
  // them once, all-or-nothing. The legacy single-draft members (`draft`,
  // `patch`, `chooseOption`, `upload`, `cancel`, `save`) stay on the return
  // object as aliases of the CURRENT (last) row, so callers that poke one
  // field at a time keep working while the table drives the indexed API.
  const [drafts, setDrafts] = useState<DriverExpenseDraft[]>(() => [blankDraft()]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // One upload at a time (the operation lock below); the index says WHICH row
  // shows the spinner and, on failure, the retry block.
  const [uploadingIndex, setUploadingIndex] = useState<number | null>(null);
  const [pendingFile, setPendingFile] = useState<{ index: number; file: File } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const operation = useRef(false);
  const loadSequence = useRef(0);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const refresh = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    try {
      const items = await driverClient.listIncidentalCosts(tripId);
      if (sequence === loadSequence.current) { setEntries(items.filter(item => item.costType !== DriverIncidentalCostType.FUEL)); setLoadError(null); }
    } catch (cause) {
      // SIL-1035 — background load through the shared layer: a fetch TypeError
      // is the one offline sentence, never engine English; server reasons stay
      // verbatim.
      if (sequence === loadSequence.current) setLoadError(backgroundErrorMessage(cause, 'Không tải được chi phí.'));
    } finally { if (sequence === loadSequence.current) setLoading(false); }
  }, [tripId]);
  useEffect(() => {
    const pending = loadSequence;
    void refresh();
    return () => { pending.current++; };
  }, [refresh]);

  function patchDraft(index: number, next: Partial<DriverExpenseDraft>) {
    setDrafts(current => current.map((row, i) => (i === index ? { ...row, ...next } : row)));
  }
  function chooseOptionFor(index: number, code: string) {
    const option = driverExpenseOption(code, options);
    // SIL-1132 — the fee pick re-derives the row's DEFAULT kind (the catalog
    // law), so the tick pair always preselects the new fee's classification;
    // an explicit tick is the row's kind only until the fee changes.
    setDrafts(current => current.map((row, i) => (i === index
      ? { ...row, option: code, feeName: option.label, amount: option.amount ?? '', evidenceKind: derivedEvidenceKind(option) }
      : row)));
  }
  function addDraft() { setDrafts(current => [...current, blankDraft()]); }
  function removeDraft(index: number) {
    setDrafts(current => current.filter((_, i) => i !== index));
    // A pending (failed) upload belongs to a row — dropping the row drops the
    // retry block with it, and rows after it shift down one.
    setPendingFile(current => {
      if (!current || current.index === index) return null;
      return current.index > index ? { ...current, index: current.index - 1 } : current;
    });
  }
  function cancel() {
    if (operation.current) return;
    setOpen(false); setDrafts([blankDraft()]); setPendingFile(null); setError(null); request.current = null;
  }
  async function upload(file: File, index = drafts.length - 1) {
    if (readOnly || operation.current) return;
    setPendingFile({ index, file });
    operation.current = true; setUploadingIndex(index); setError(null);
    try { const result = await driverClient.uploadReceiptPhoto({ tripId, file }); patchDraft(index, { receiptStorageKey: result.storageKey }); setPendingFile(null); }
    catch (cause) {
      // SIL-1035 — same mapping as every action toast: a raw fetch TypeError
      // surfaces as the offline sentence, never engine English.
      const message = actionErrorMessage('tải ảnh biên lai', cause, 'Chưa tải được ảnh. Giữ nguyên khoản chi để thử lại.');
      if (message !== null) setError(message);
    }
    finally { operation.current = false; setUploadingIndex(null); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (operation.current || readOnly || drafts.length === 0) return;
    // All-or-nothing: validate EVERY row up front so a bad row can never half-
    // write the batch, and the message names the offending 1-based row.
    const items: DriverIncidentalCostItem[] = [];
    for (let index = 0; index < drafts.length; index += 1) {
      const row = drafts[index];
      if (pendingFile && pendingFile.index === index) {
        setError(`Dòng ${index + 1}: Ảnh chưa tải thành công. Thử tải lại hoặc bỏ ảnh trước khi lưu.`); return;
      }
      // SIL-1042 (K5.49) — the input screen requires a POSITIVE amount: a
      // negative line is reconciliation-layer money (kế toán's bút toán điều
      // chỉnh), never a driver entry. Supersedes card 20260928_197's signed
      // rule FOR THE DRIVER FORM; the saved-list caption for legacy negative
      // rows stays untouched.
      if (row.amount !== '' && Number.isSafeInteger(row.amount) && row.amount < 0) {
        setError(`Dòng ${index + 1}: Số tiền phải là số dương — màn nhập không nhận số âm; khoản hoàn lại do kế toán ghi ở tầng đối soát.`); return;
      }
      // Card 20260928_197 — the PM's "mọi màn hình nhập chi phí … cho phép nhập
      // số DƯƠNG và số ÂM". Mirrors the backend `signedExpenseVndSchema` and the
      // Ops modal exactly: a signed integer inside the money ceiling, with 0
      // still rejected — 0 is an empty row, not a signed one. (SIL-1042: the
      // driver screen no longer accepts the ÂM half; Ops keeps it.)
      if (row.amount === '' || !Number.isSafeInteger(row.amount) || row.amount === 0 || Math.abs(row.amount) > 999_999_999_999) {
        setError(`Dòng ${index + 1}: Nhập số tiền nguyên, tối đa 999.999.999.999 ₫ (0 không dùng được).`); return;
      }
      const option = DRIVER_EXPENSE_OPTIONS.find(item => item.code === row.option);
      if (!option) { setError(`Dòng ${index + 1}: Loại chi phí không còn trong danh mục. Chọn lại trước khi lưu.`); return; }
      // One draft row → one batch item. SIL-759 → SIL-1132 — the form offers
      // lot rows only; the paper kind is the row's tick pair value, which
      // defaults to the CATALOG's own invoiced classification (INVOICED ⇒
      // INVOICE, else RECEIPT) and carries the driver's override when they
      // flipped it — the same classification the server applies on the
      // receivable side.
      const lotCost = option.group === 'DRIVER_SHIPMENT';
      items.push({
        ...(option.expenseTypeCode ? { expenseTypeCode: option.expenseTypeCode } : {}),
        ...(option.feeNormCode ? { feeNormCode: option.feeNormCode } : {}),
        costType: option.type, costGroup: option.group, feeName: row.feeName.trim() || option.label,
        amount: row.amount, occurredAt: row.occurredAt,
        ...(lotCost ? { evidenceKind: row.evidenceKind } : {}),
        ...(row.evidenceKind === 'RECEIPT' ? { receiptNumber: row.receiptNumber.trim() || undefined } : {}),
        receiptStorageKey: row.receiptStorageKey ?? undefined });
    }
    // Idempotency discipline unchanged: the key is regenerated the moment the
    // CONTENT changes, and reused verbatim for a same-content retry (Q23).
    const fingerprint = JSON.stringify([tripId, drafts]);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: randomId() };
    operation.current = true; setBusy(true); setError(null);
    try {
      await driverClient.createIncidentalCosts(tripId, items, request.current.key);
      request.current = null; setDrafts([]); setOpen(false);
      await refresh();
    } catch (cause) {
      // SIL-1035 — same mapping as every action toast: a raw fetch TypeError
      // surfaces as the offline sentence, server refusals stay verbatim.
      const message = actionErrorMessage('lưu chi phí', cause, 'Chưa xác định được kết quả lưu. Thử lại cùng nội dung để tra đúng yêu cầu.');
      if (message !== null) setError(message);
    }
    finally { operation.current = false; setBusy(false); }
  }

  // Current (last) row — the alias surface older callers bind to.
  const draft = drafts[drafts.length - 1] ?? blankDraft();
  const patch = (next: Partial<DriverExpenseDraft>) => patchDraft(drafts.length - 1, next);
  function chooseOption(code: string) { chooseOptionFor(drafts.length - 1, code); }
  return { options, entries, loading, loadError, refresh,
    drafts, addDraft, removeDraft, patchDraft, chooseOptionFor,
    draft, patch, chooseOption, upload,
    open, setOpen, busy, uploading: uploadingIndex != null, uploadingIndex, pendingFile, discardPendingFile: () => setPendingFile(null), error, cancel, save };
}
