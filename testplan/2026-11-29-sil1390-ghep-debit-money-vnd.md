# SIL-1390 (id 1777) — /accounting/ghep-bo-debit: cột CƯỚC hiện số tiền không có ₫ (regression case)

Case ID: TC-SIL1390-01 (cột CƯỚC @1440px + thẻ mobile) — có fix.
Feature: /accounting/ghep-bo-debit — DebitMergeGrid (bảng desktop) + DebitMergeMobileList (thẻ ≤767px) + dòng 'Tổng tiền bị loại khỏi chốt' (DebitMergePage).

## Đặc tả (nguồn: thẻ SIL-1390, ảnh BUG_ghep_cuoc_no_dong_annotated.png)
- Trước fix: cột CƯỚC (nhóm CƯỚC PHẢI THU) hiện '3.978.000', '7.956.000' không có ₫ @1440px; thẻ mobile hiện 'Cước phải thu 4.638.000' cũng không ₫. Cùng loại lỗi SIL-1285 (đã Done — /shipments-detail + drawer Chi tiết lô) nhưng khác màn hình.
- Mong đợi (ticket): MỌI số tiền hiện đủ ₫ (vd '3.978.000 ₫'), thống nhất /debt, /payables, /phoi-phieu, /shipments-detail (đã kiểm 10/10 số tiền có ₫).
- Kiểm chứng trước fix trên build staging 134baa67, 29/11/2026, vai Kế toán (hoapt).

## Nguyên nhân (chẩn đoán 29/11)
DebitMergeGrid MoneyCell/FeeStack/NoInvoiceFeeStack/tfoot dùng `formatMoney` (suffix-less — contract SIL-1081-era 'the grid's money face is formatMoney'), trong khi luật tiền nhà (SIL-1285, FreightMoneyCell trong ShipmentContainerLedger) là `formatCurrency`: số gom nhóm + ' ₫', '—' = chưa xác định. DebitMergeMobileList (card amount + fee breakdown) và dòng 'Tổng tiền bị loại khỏi chốt' cùng dính.

## Fix (commit này)
- Mọi face tiền của /accounting/ghep-bo-debit → `formatCurrency(x, { empty: '—' })`: MoneyCell (cuoc/lachHuyen/phuPhi/phatSinh/tong/gnPaid/psPaid/tongTc), FeeStack amount/actual, NoInvoiceFeeStack, tfoot tổng, card amount + breakdown mobile, 'Tổng tiền bị loại khỏi chốt'.
- Ghost '—' (chưa xác định) GIỮ nguyên — không thành '— ₫', không 0 bịa (money law SIL-1081 giữ nguyên).
- DebitMergeMobileList.css: `.debit-merge-card__amount` thêm nowrap — cặp số+đơn vị nguyên tử, không gãy '4.638.000' / '₫' kiểu SIL-1392.

## Automated pins (commit này)
- DebitMergeGrid.test.tsx — face '7.904.000 ₫' (cuoc + tong), '0 ₫' (0 thật muted), foot '251.000 ₫'/'5.000 ₫'/'1.000 ₫'/'250.000 ₫', fee line '200.000 ₫', approved '1.200.000 ₫'; ghost '—' giữ (null leaf + null foot).
- DebitMergeGrid.sil1072-tentative.test.tsx — '3.954.000 ₫' (pending face + tag 'tạm tính').
- DebitMergeMobileList.test.tsx — '60.000 ₫' card amount + breakdown '60.000 ₫'/'12.000 ₫' pending; ghost '—' ≥3 unknown leaves giữ.
- DebitMergePage.view.test.tsx — 'Tổng tiền bị loại khỏi chốt: 150.000 ₫'; nhánh 'Chưa xác định' giữ.
- Kế cận re-run: DebitMergePage sil1371/sil1369/chot-refetch/filterbar family.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- 'Numbers and units never join into one word' (design-guidelines §4) — '3.978.000 ₫' cách nhau đúng 1 khoảng trắng, mẫu FreightMoneyCell ('3.952.000 ₫' — SIL-1285 house money law).
- 'A column with no value is not a column — absence is not data': '—' = chưa xác định giữ nguyên; 0 thật là số liệu → '0 ₫' (SIL-1081).
- Con số phải trả lời đúng câu hỏi ('misleads the user' là HIGH): tiền trần không đơn vị trên bảng công nợ khiến người dùng không chốt được loại tiền — bổ sung đơn vị thay vì đổi số.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN 1440/390px trên build mới): thuộc QA trên build staging — lane không deploy (quy tắc dispatch).
- Các màn hình khác dùng `formatMoney` + '₫' rời (CostReconciliationPage, DepositRefundTrackerPage, OpsReconciliationReportPage…) — ngoài phạm vi ticket (ticket chỉ /accounting/ghep-bo-debit), để nguyên.
