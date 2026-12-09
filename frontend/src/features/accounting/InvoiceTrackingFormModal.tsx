import { useRef, useState } from 'react';
import { randomId } from "../../lib/random-id";
import { INVOICE_TRACKING_PROGRESS, INVOICE_TRACKING_PROGRESS_LABELS, type InvoiceTrackingProgress, type InvoiceTrackingRow } from '@tingting/shared';
import { Btn, Modal } from '../../components/UI';
import { Input } from '../../components/untitled-ui/base/input/input';
import { UuiSelectField } from '../../design-system/forms/UuiSelectField';
import { createInvoiceTracking, updateInvoiceTracking } from '../../api/invoiceTrackingClient';
import { getShipmentDetail, listShipments } from '../../api/shipmentClient';
import { businessDateISO } from '../../lib/format';
import { BufferedUuiDateInput } from '../../design-system/forms/BufferedUuiDateInput';
import { billBookingReference } from '../../lib/business-reference';

interface LotOption {
  id: number;
  shipmentCode: string | null;
  blNumber: string | null;
  bookingRef: string | null;
  customerName: string | null;
}

interface TripOption {
  tripId: number;
  label: string;
}

interface InvoiceTrackingFormModalProps {
  mode: 'create' | 'edit';
  row: InvoiceTrackingRow | null;
  onClose: () => void;
  onSaved: () => void;
}

export default function InvoiceTrackingFormModal({ mode, row, onClose, onSaved }: InvoiceTrackingFormModalProps) {
  const today = businessDateISO();
  const [invoiceNumber, setInvoiceNumber] = useState(row?.invoiceNumber ?? '');
  const [invoiceAmount, setInvoiceAmount] = useState(mode === 'edit' && row ? String(Number(row.invoiceAmount)) : '');
  const [supplierPayment, setSupplierPayment] = useState(mode === 'edit' && row ? String(Number(row.supplierPayment)) : '');
  const [taxCode, setTaxCode] = useState(row?.taxCode ?? '');
  const [supplierName, setSupplierName] = useState(row?.supplierName ?? '');
  // Card 2026-10-05_384: COM enters as MONEY (`comAmount`), while `comNote`
  // stays the free-text note it has always been. Both remain editable — a row
  // that only has the legacy note must still be openable and savable.
  const [comAmount, setComAmount] = useState(mode === 'edit' && row && row.comAmount != null ? String(Number(row.comAmount)) : '');
  const [comNote, setComNote] = useState(row?.comNote ?? '');
  const [expenseDate, setExpenseDate] = useState(row?.expenseDate ?? today);
  const [progress, setProgress] = useState<InvoiceTrackingProgress>(row?.progress ?? 'CHUA_GUI');
  const [note, setNote] = useState(row?.note ?? '');
  // SIL-762 — cột "Ngày gửi HĐ": fillable on the board's edit dialog; blank
  // rides the patch/create schema as null (chưa gửi).
  const [invoiceSentAt, setInvoiceSentAt] = useState(row?.invoiceSentAt ?? '');
  const [formError, setFormError] = useState<string | null>(null);
  // Lot picker (create only): the patch schema pins the lot/trip, so the edit
  // mode renders them read-only text instead of a picker.
  const [lotQuery, setLotQuery] = useState('');
  const [lotResults, setLotResults] = useState<LotOption[]>([]);
  const [pickedLot, setPickedLot] = useState<LotOption | null>(null);
  const [tripOptions, setTripOptions] = useState<TripOption[]>([]);
  const [tripId, setTripId] = useState<number | null>(null);
  const [lotError, setLotError] = useState<string | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const searchSeq = useRef(0);
  const detailSeq = useRef(0);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const command = useRef<{ payload: string; key: string } | null>(null);
  const closeWhenIdle = () => { if (!savingRef.current) onClose(); };

  const searchLots = async (text: string) => {
    const seq = ++searchSeq.current;
    setLotQuery(text);
    const q = text.trim();
    if (q.length < 4) {
      setLotResults([]);
      setSearchLoading(false);
      return;
    }
    setSearchLoading(true);
    try {
      const response = await listShipments({ q, limit: 8 });
      if (searchSeq.current !== seq) return;
      setLotResults(response.items.map((item) => ({ id: item.id, shipmentCode: item.shipmentCode, blNumber: item.blNumber, bookingRef: item.bookingRef, customerName: item.customerName })));
    } catch {
      if (searchSeq.current === seq) setLotResults([]);
    } finally {
      if (searchSeq.current === seq) setSearchLoading(false);
    }
  };

  const pickLot = async (lot: LotOption) => {
    const seq = ++detailSeq.current;
    ++searchSeq.current;
    setSearchLoading(false);
    setPickedLot(lot);
    setLotResults([]);
    setLotQuery('');
    setTripId(null);
    setTripOptions([]);
    setLotError(null);
    setDetailLoading(true);
    try {
      const detail = await getShipmentDetail(lot.id);
      if (detailSeq.current !== seq) return;
      const seen = new Set<number>();
      const trips: TripOption[] = [];
      for (const item of detail.podReviews) {
        if (item.tripId == null || seen.has(item.tripId)) continue;
        seen.add(item.tripId);
        const label = [billBookingReference(lot.blNumber, lot.bookingRef), item.containerNumber, item.tripStatus].filter(Boolean).join(' · ');
        trips.push({ tripId: item.tripId, label: label || 'Chuyến chưa có mã' });
      }
      setTripOptions(trips);
      if (trips.length === 1) setTripId(trips[0].tripId);
      if (trips.length === 0) setLotError('Lô chưa có chuyến nào để gắn chi phí hóa đơn.');
    } catch {
      if (detailSeq.current === seq) setLotError('Không tải được danh sách chuyến của lô.');
    } finally {
      if (detailSeq.current === seq) setDetailLoading(false);
    }
  };

  const handleSubmit = async () => {
    if (savingRef.current) return;
    const trimmedInvoiceNumber = invoiceNumber.trim();
    const invoiceAmountValue = Number(invoiceAmount);
    const supplierPaymentValue = Number(supplierPayment);
    // Card 2026-10-05_384: blank COM means "not recorded" (null), NOT zero —
    // the same distinction the board and the export both preserve.
    const comAmountTrimmed = comAmount.trim();
    const comAmountValue = comAmountTrimmed === '' ? null : Number(comAmountTrimmed);
    // CPB-02: a picked lot whose trip list is still loading is NOT a missing
    // lot — refuse with the loading state instead of the recurring
    // 'Chọn lô hàng và chuyến trước khi lưu.' the accountants kept hitting.
    if (mode === 'create' && detailLoading) {
      setFormError('Đang tải thông tin lô — chờ danh sách chuyến rồi lưu lại.');
      return;
    }
    const problems: string[] = [];
    // SIL-762: a "Chưa lấy HĐ" auto row has no invoice number yet — the edit
    // stays legal without one (the patch omits it). Every other path keeps
    // the number mandatory.
    const invoiceNumberOptional = mode === 'edit' && row != null && row.invoiceNumber == null;
    if (!trimmedInvoiceNumber && !invoiceNumberOptional) problems.push('Số hóa đơn là bắt buộc.');
    if (!Number.isInteger(invoiceAmountValue) || invoiceAmountValue < 0) problems.push('Số tiền hóa đơn phải là số nguyên không âm.');
    if (!Number.isInteger(supplierPaymentValue) || supplierPaymentValue < 0) problems.push('Số tiền trả NCC phải là số nguyên không âm.');
    if (comAmountValue !== null && (!Number.isInteger(comAmountValue) || comAmountValue < 0)) problems.push('COM phải là số nguyên không âm.');
    if (problems.length > 0) {
      setFormError(problems.join(' '));
      return;
    }
    setFormError(null);
    const base = {
      invoiceAmount: invoiceAmountValue,
      supplierPayment: supplierPaymentValue,
      taxCode: taxCode.trim() || null,
      supplierName: supplierName.trim() || null,
      comAmount: comAmountValue,
      comNote: comNote.trim() || null,
      expenseDate,
      progress,
      note: note.trim() || null,
      invoiceSentAt: invoiceSentAt.trim() || null,
    };
    if (mode === 'create' && (pickedLot == null || tripId == null)) {
      setFormError('Chọn lô hàng và chuyến trước khi lưu.');
      return;
    }
    // SIL-762: a "Chưa lấy HĐ" edit with no number yet patches WITHOUT the
    // invoice field — a blank string would fail the schema's min(1).
    const payload = trimmedInvoiceNumber ? { ...base, invoiceNumber: trimmedInvoiceNumber } : base;
    const fingerprint = JSON.stringify({ mode, id: row?.id, shipmentId: pickedLot?.id, tripId, ...payload });
    if (command.current?.payload !== fingerprint) command.current = { payload: fingerprint, key: randomId() };
    savingRef.current = true;
    setSaving(true);
    try {
      if (mode === 'create' && pickedLot != null && tripId != null) {
        // Create keeps the number mandatory (guard above), so the spread is
        // always the full create shape here.
        await createInvoiceTracking({ ...payload, invoiceNumber: trimmedInvoiceNumber, shipmentId: pickedLot.id, tripId }, command.current.key);
      } else if (row) {
        await updateInvoiceTracking(row.id, payload, command.current.key);
      }
      onSaved();
      onClose();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Không lưu được thông tin hóa đơn.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Modal isOpen title={mode === 'create' ? 'Thêm chi phí lô hàng' : 'Sửa theo dõi hóa đơn'} onClose={closeWhenIdle} maxWidth={560}>
      <fieldset className="invoice-tracking-form" disabled={saving} aria-busy={saving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        {mode === 'create' && (
          <div className="invoice-tracking-lot-picker">
            <Input
              id="ivt-lot"
              size="sm"
              label="Bill / Booking"
              value={lotQuery}
              placeholder="Nhập tối thiểu 4 ký tự để tìm lô"
              onChange={(value) => void searchLots(value)}
            />
            {(searchLoading || detailLoading) && <p className="ivt-hint">Đang tìm lô…</p>}
            {lotResults.length > 0 && (
              <ul className="ivt-lot-results">
                {lotResults.map((lot) => (
                  <li key={lot.id}>
                    <button type="button" onClick={() => void pickLot(lot)}>
                      <span className="ivt-stack__primary">{billBookingReference(lot.blNumber, lot.bookingRef)}</span>
                      <span className="ivt-stack__sub">{lot.customerName ?? ''}</span>
                    </button>
 </li>
                ))}
              </ul>
            )}
            {pickedLot && (
              <p className="ivt-hint">
                Lô đã chọn: <strong>{billBookingReference(pickedLot.blNumber, pickedLot.bookingRef)}</strong>{pickedLot.customerName ? ` — ${pickedLot.customerName}` : ''}
              </p>
            )}
            {tripOptions.length > 0 && (
              <UuiSelectField
                id="ivt-trip"
                label="Chuyến (cont)"
                value={tripId != null ? String(tripId) : ''}
                onChange={(event) => setTripId(Number(event.target.value))}
                options={tripOptions.map((trip) => ({ value: String(trip.tripId), label: trip.label }))}
              />
            )}
            {lotError && <p className="ivt-hint ivt-hint--error" role="alert">{lotError}</p>}
          </div>
        )}

        {/* One field anatomy per form (audit 2026-10-16 Wave 1, pattern C):
            every control rides the UUI field family at one size — Input /
            BufferedUuiDateInput / UuiSelectField — no raw `.input` fields
            beside the selects. Field ids and labels are unchanged. */}
        <div className="invoice-tracking-form__grid">
          <Input
            id="ivt-invoice-number"
            size="sm"
            label="Số hóa đơn"
            value={invoiceNumber}
            onChange={setInvoiceNumber}
          />
          <BufferedUuiDateInput
            id="ivt-expense-date"
            size="sm"
            label="Ngày"
            value={expenseDate}
            onChange={setExpenseDate}
          />
          {/* SIL-762 — cột "Ngày gửi HĐ" của bảng 21 cột. */}
          <BufferedUuiDateInput
            id="ivt-invoice-sent-at"
            size="sm"
            label="Ngày gửi HĐ"
            value={invoiceSentAt}
            onChange={setInvoiceSentAt}
          />
          <Input
            id="ivt-invoice-amount"
            size="sm"
            label="Số tiền hóa đơn (₫)"
            type="number"
            inputProps={{ min: 0, step: 1 }}
            value={invoiceAmount}
            onChange={setInvoiceAmount}
          />
          <Input
            id="ivt-supplier-payment"
            size="sm"
            label="Số tiền trả NCC (₫)"
            type="number"
            inputProps={{ min: 0, step: 1 }}
            value={supplierPayment}
            onChange={setSupplierPayment}
          />
          <Input
            id="ivt-tax-code"
            size="sm"
            label="MST"
            value={taxCode}
            onChange={setTaxCode}
          />
          <Input
            id="ivt-supplier-name"
            size="sm"
            label="Nhà cung cấp"
            value={supplierName}
            onChange={setSupplierName}
          />
          <Input
            id="ivt-com-amount"
            size="sm"
            label="COM (₫)"
            type="number"
            inputProps={{ min: 0, step: 1 }}
            value={comAmount}
            onChange={setComAmount}
          />
          <Input
            id="ivt-com-note"
            size="sm"
            label="Ghi chú COM"
            value={comNote}
            onChange={setComNote}
          />
          <UuiSelectField
            id="ivt-progress"
            label="Tiến độ"
            value={progress}
            onChange={(event) => setProgress(event.target.value as InvoiceTrackingProgress)}
            options={INVOICE_TRACKING_PROGRESS.map((value) => ({ value, label: INVOICE_TRACKING_PROGRESS_LABELS[value] }))}
          />
          <div style={{ gridColumn: '1 / -1' }}>
            <Input
              id="ivt-note"
              size="sm"
              label="Ghi chú"
              value={note}
              onChange={setNote}
            />
          </div>
        </div>

        {formError && <p className="ivt-hint ivt-hint--error" role="alert">{formError}</p>}

        <footer className="invoice-tracking-form__footer">
          <Btn variant="secondary" size="sm" onClick={closeWhenIdle} disabled={saving}>Hủy</Btn>
          <Btn variant="primary" size="sm" onClick={() => void handleSubmit()} disabled={saving || detailLoading} title={detailLoading ? 'Đang tải thông tin lô' : undefined}>{saving ? 'Đang lưu…' : detailLoading ? 'Đang tải lô…' : 'Lưu'}</Btn>
        </footer>
      </fieldset>
    </Modal>
  );
}
