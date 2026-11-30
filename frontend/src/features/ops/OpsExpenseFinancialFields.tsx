import { useState } from 'react';
import { opsInvoicedCostGroupOf } from '@tingting/shared';
import { DateField, TextField, UuiSelectField } from '../../design-system';
import { formatCurrency } from '../../lib/format';
import { ExpenseNameSuggestions } from '../expense-accounting/ExpenseNameSuggestions';

export type OpsCostGroup = 'INVOICED_LIFT' | 'INVOICED_DROP' | 'INVOICED_OTHER' | 'OPS_REGULAR' | 'OPS_INCIDENTAL';

export interface OpsExpenseFinancialDraft {
  costGroup: OpsCostGroup;
  feeName: string;
  invoiceNumber: string;
  invoiceDate: string;
  /** SIL-1465 — the '[ ] Phiếu thu' flag on an INVOICED_ row: the row waits
   *  for its invoice conversion carrying the optional receipt number; the
   *  Số-hóa-đơn field yields to 'Số phiếu thu (tùy chọn)' while it is on. */
  isReceipt: boolean;
  receiptNumber: string;
  recoveryNote: string;
  /** Card 20260921_5 — Thực-thu side of the no-invoice pair (display text;
   *  parsed server-side). Empty = not collected from the customer. */
  customerChargeAmount: string;
}

export const OPS_COST_GROUP_OPTIONS = [
  { value: 'INVOICED_LIFT', label: 'Có hóa đơn · Nâng' },
  { value: 'INVOICED_DROP', label: 'Có hóa đơn · Hạ' },
  { value: 'INVOICED_OTHER', label: 'Có hóa đơn · Phí khác' },
  { value: 'OPS_REGULAR', label: 'Không hóa đơn · Giao nhận' },
  { value: 'OPS_INCIDENTAL', label: 'Không hóa đơn · Phát sinh' },
];

/** Card 20260928_161 — the initial "Nhóm chi phí" of a CATALOG row. Derived
 *  from the row's settlement `category` through the shared rule the server
 *  uses too (`opsInvoicedCostGroupOf`): LIFT → Nâng, DROP → Hạ, the rest →
 *  Phí khác, so `LIFT_EMPTY` / `LIFT_CARGO` / `YARD_STORAGE_LIFT` and the
 *  DROP equivalents no longer land in the Phí khác catch-all. Codes are never
 *  matched — an admin can rename or re-categorise them. Non-invoice rows keep
 *  the OPS_REGULAR default; "Không hóa đơn · Phát sinh" stays a manual pick. */
export function opsGroupForType(
  type: { requiresInvoice?: boolean | null; category?: string | null } | null | undefined,
): OpsCostGroup {
  if (type?.requiresInvoice !== true) return 'OPS_REGULAR';
  return opsInvoicedCostGroupOf(type.category);
}

export function useOpsExpenseFinancialDraft(initial?: Partial<OpsExpenseFinancialDraft>) {
  return useState<OpsExpenseFinancialDraft>({
    costGroup: initial?.costGroup ?? 'OPS_REGULAR',
    feeName: initial?.feeName ?? '',
    invoiceNumber: initial?.invoiceNumber ?? '',
    invoiceDate: initial?.invoiceDate ?? '',
    // SIL-1465 — the edit modal seeds these from the wire so a saved phiếu-thu
    // row loads with the checkbox pre-checked (badge flag persists on reload).
    isReceipt: initial?.isReceipt ?? false,
    receiptNumber: initial?.receiptNumber ?? '',
    recoveryNote: initial?.recoveryNote ?? '',
    customerChargeAmount: initial?.customerChargeAmount ?? '',
  });
}

export function opsFinancialPayload(draft: OpsExpenseFinancialDraft) {
  const invoiced = draft.costGroup.startsWith('INVOICED_');
  return {
    costGroup: draft.costGroup,
    feeName: draft.feeName.trim() || undefined,
    // SIL-1465 — a Phiếu-thu row ships invoiceNumber null (the invoice comes
    // later via the convert action) and carries the receipt fields instead;
    // an unchecked row keeps the plain invoice payload exactly.
    invoiceNumber: invoiced && !draft.isReceipt ? draft.invoiceNumber.trim() || null : null,
    invoiceDate: invoiced && !draft.isReceipt ? draft.invoiceDate || null : null,
    isReceipt: invoiced ? draft.isReceipt : false,
    receiptNumber: invoiced && draft.isReceipt ? draft.receiptNumber.trim() || null : null,
    recoveryNote: draft.recoveryNote.trim() || null,
    customerChargeAmount: invoiced ? undefined : (draft.customerChargeAmount.trim() === '' ? undefined : draft.customerChargeAmount.trim()),
  };
}

export function OpsExpenseFinancialFields({ value, onChange, amount, disabled = false, customerFields = true }: {
  value: OpsExpenseFinancialDraft;
  onChange: (value: OpsExpenseFinancialDraft) => void;
  amount: number;
  disabled?: boolean;
  /** SIL-761 — false for an OPS viewer: the correction form hides the
   *  Thực-thu / Ghi-chú-thu-khách pair. The draft keeps its seeded values so
   *  the payload never clears what CUS/chứng từ recorded. */
  customerFields?: boolean;
}) {
  const invoiced = value.costGroup.startsWith('INVOICED_');
  const patch = (next: Partial<OpsExpenseFinancialDraft>) => onChange({ ...value, ...next });
  return <section className="ops-expense-financial" aria-label="Phân loại và hóa đơn">
    <div className="ops-form-grid">
      <UuiSelectField label="Nhóm chi phí" value={value.costGroup} disabled={disabled}
        onChange={(event) => patch({ costGroup: event.target.value as OpsCostGroup })}
        options={OPS_COST_GROUP_OPTIONS} />
      <TextField controlSize="sm" label="Tên khoản chi" value={value.feeName} disabled={disabled}
        onChange={(event) => patch({ feeName: event.target.value })} maxLength={200}
        placeholder="Ví dụ: công nhân ngoài giờ" />
      {invoiced && <>
        {/* SIL-1465 — '[ ] Phiếu thu': on, the pair below reads the optional
            số phiếu thu and the invoice fields yield; off, the plain optional
            Số-hóa-đơn pair renders exactly as before. */}
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--text-caption-size, 12px)' }}>
          <input
            type="checkbox"
            checked={value.isReceipt}
            disabled={disabled}
            onChange={(event) => patch({ isReceipt: event.target.checked })}
          />
          Phiếu thu
        </label>
        {value.isReceipt ? (
          <TextField controlSize="sm" label="Số phiếu thu (tùy chọn)" value={value.receiptNumber} disabled={disabled}
            onChange={(event) => patch({ receiptNumber: event.target.value })} maxLength={50}
            helpText="Để trống nếu chưa có số phiếu thu." />
        ) : (
          <TextField controlSize="sm" label="Số hóa đơn" value={value.invoiceNumber} disabled={disabled}
            onChange={(event) => patch({ invoiceNumber: event.target.value })} maxLength={50}
            helpText="Có thể bổ sung hóa đơn sau trên khoản đã lưu." />
        )}
        <DateField controlSize="sm" label="Ngày hóa đơn" value={value.invoiceDate} disabled={disabled}
          onChange={(invoiceDate) => patch({ invoiceDate })} />
      </>}
      {!invoiced && customerFields && <TextField controlSize="sm" label="Thực thu (thu khách)" value={value.customerChargeAmount} disabled={disabled}
        onChange={(event) => patch({ customerChargeAmount: event.target.value })} inputMode="decimal"
        placeholder="Để trống nếu chưa thu khách" />}
    </div>
    <ExpenseNameSuggestions group={value.costGroup} disabled={disabled} onChoose={feeName => patch({ feeName })} />
    {invoiced && (
      <p className="ops-form-photos__hint">
        {`Thu khách dự kiến: ${formatCurrency(Number.isFinite(amount) ? amount : 0)}.`}
      </p>
    )}
    {customerFields && <TextField controlSize="sm" label="Ghi chú thu khách" value={value.recoveryNote} disabled={disabled}
      onChange={(event) => patch({ recoveryNote: event.target.value })} maxLength={1000}
      placeholder="Đã gồm trong giá trọn gói / đề nghị thu thêm…" />}
  </section>;
}
