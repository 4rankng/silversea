# Case SIL-1416 — BUG-06: CUS toolbar thiếu Xuất Debit Note, fail test 3-tooltip

Ticket: SIL-1416 (id 1857) — QA round SS29-006, 29/11/2026.
Spec: Folio §6.3 (Khóa lô cho CẢ 2 role: Kế toán + Chứng từ) + §10.7.4 (thanh công cụ
màn Debit; "Khi lô đã đủ chi phí, Chứng từ bấm [Khóa lô] và [Chọn Debit] như Kế toán";
"Khi Chứng từ bấm [Khóa lô], toàn bộ ô nhập liệu khóa cứng để xuất Debit Note").

## Repro (QA 29/11)

1. Có khoản chi chờ duyệt trên các lô đã chọn.
2. Kế toán, /accounting/ghep-bo-debit: toolbar hiện **3 hành động vô hiệu + tooltip đầy đủ**.
3. CUS, /shipments-debit (Chi phí - Quyết toán): chỉ hiện **Khóa lô + Chọn Debit**
   (kèm số khoản chờ duyệt) — toolbar **THIẾU Xuất Debit Note**.

## Actual

CUS toolbar không đủ 3 hành động + tooltip → fail test 3-tooltip.

## Expected

- CUS thấy đủ **3 hành động** (Khóa lô · Chọn Debit · Xuất Debit Note) + tooltip lý do
  khi hành động vô hiệu (đồng bộ treatment với Accounting — DisabledActionTip).
- **Export theo quy định role**: `POST /shipments/debit-notes` gate CUS | ACCOUNTANT |
  ADMIN (`DebitMergePage.tsx` role model) → CUS có Export như Accounting. Folio §6.3
  im lặng về role của Export → ticket chỉ định gán cho CUS như Accounting.

## Files under test

- `frontend/src/pages/DebitMergePage.tsx` — toolbar wiring (onExportDebitNote /
  canExportDebitNote) cho surface CUS.
- `frontend/src/features/accounting/DebitMergeGrid.tsx` — cluster Khóa lô / Chọn Debit /
  Xuất Debit Note + DisabledActionTip.

## Verify

Scoped vitest (ShipmentDebitPage + DebitMergeGrid tooltip pins) + tsc -b.
