# Case SIL-1424 — NCC bị xóa: cảnh báo hạn thanh toán lộ row ID (#42) + wrap hẹp

Ticket: SIL-1424 (id 1872) — SS29-007 R3K-J3 (Accounting Kiểm soát lô hàng, 29/11/2026).
Matrix: KB Ch.1 (mã nội bộ / row ID database không bao giờ hiển thị cho người thao
tác) + SIL-1082 K2.45 (lý do "Chưa xác định hạn thanh toán" phải nêu TÊN bản ghi
thất lạc). Trạng thái matrix: **Đã có — cần kiểm tra lại**.

## Repro (QA 29/11 — R3K-J3)

1. Vai Kế toán mở /accounting/chot-debit (Kiểm soát lô hàng) với lô của nhà xe có
   "Nhà cung cấp liên kết" đã bị xóa (soft-delete bản ghi NCC trong Danh mục).
2. Quan sát pill cảnh báo điều kiện thanh toán trong cột xe của dòng lô.

## Actual (QA)

- Pill in "Chưa xác định hạn thanh toán: nhà cung cấp liên kết "Tên NCC" (#42) không
  còn tồn tại." — row ID database `(#42)` lộ ra view thao tác.
- Pill bị ép trong cột hẹp, wrap nhiều dòng; không có hướng dẫn khôi phục.

## Expected (AC)

- Pill giữ TÊN NCC + lý do không giải quyết được ("không còn tồn tại" / "đã bị xóa")
  — KHÔNG còn `(#id)` ở bất kỳ biến thể nào (kể cả tên thiếu fallback).
- Hướng dẫn khôi phục nằm trong disclosure ("Hướng dẫn khôi phục") ngay dưới pill —
  không chiếm dòng của cảnh báo chính.
- Ở 11–12px với tên NCC dài (≥ 40 ký tự): text wrap trọn vẹn trong cột, không cắt
  chữ, không tràn ngang (overflow-wrap theo house law).

## Surfaces under test

1. **BE message law** — `backend/src/services/carrier-payment-term.service.ts`
   (`carrierPaymentTermWarning`): nguồn chung của mọi surface; xóa `(#id)` tại đây
   là fix cả lớp.
2. **Accounting Kiểm soát lô hàng** — `frontend/src/pages/accounting/AccountingDebitClosePage.columns.tsx`
   pill `.debit-carrier-warning` trong cột xe + CSS wrap.
3. Sibling consumers (cùng server text, không lộ id sau fix): ShipmentContainerLedger
   `.shipment-container-ledger__row-warning`, CusLotView `.cus-lot-payment-term-warn`,
   ShipmentExternalPlateSection `.external-plate__warning`, TripDetailPage
   `.tdp-warning-banner`, toast useDispatchDetailPlan/ShipmentContainersPage.

## Verify

- BE unit: message law không còn `(#` ở mọi nhánh; tên vẫn giữ.
- FE scoped vitest: pill = tên + lý do; disclosure hiện "Hướng dẫn khôi phục"; không
  có `(#` trong nội dung cảnh báo; wrap class đúng.
- tsc BE + FE 0 lỗi; 11–12px + tên NCC dài: verify thị giác tại surface.
