# SIL-1369 (id 1736) — UX-07: panel chọn hàng loạt che nút 'Phí chi tiết' (390px) (regression case)

Case ID: TC-SIL1369-01
Feature: /accounting/ghep-bo-debit — floating bulk bar `debit-merge__bulkbar` (DebitMergeGrid) vs card list `DebitMergeMobileList` (≤767px).

## Đặc tả (nguồn: thẻ SIL-1369 + report 'SS QA 29 Nov 002' §UX-07, ảnh image_19)
- Trước fix: tại 390×844 chọn 2 lô (QA-R29-LCL-B 0đ + QA-R29-LCL-A 120.000đ), panel 'Đã chọn 2 lô / Chọn Debit / Xuất Debit Note' (position: fixed, top edge y=658) phủ lên nút 'Phí chi tiết' của lô A (button kéo tới y=677); tap (137.85, 663.8) lọt vào panel ở cả 320px và 390px. Panel wrap tự do theo bề rộng → chiều cao không chặn trước (đo ~170px @390).
- Mong đợi (ticket): panel chọn KHÔNG che control (offset/padding). Verify: chọn/bỏ chọn, mọi nút luôn bấm được.

## Nguyên nhân (chẩn đoán 29/11)
Bulk bar `position: fixed; bottom: 16px + safe-area` không có band dự trữ: nội dung cuộn tới đâu cũng có thể nằm dưới panel, và cuối cuộn thì card cuối cùng (cụ thể nút 'Phí chi tiết') nằm trọn trong band của panel. Chiều cao panel không deterministic (flex-wrap tự do) nên không thể biết trước band để trừ.

## Fix (commit này — 2 mặt)
1. Panel mobile deterministic: `≤767px` count 'Đã chọn N lô' chiếm 1 dòng riêng (`flex: 1 0 100%`), action labels `white-space: nowrap` → panel đúng 2 dòng (3 dòng < 380px khi 3 action không vừa một hàng).
2. Band dự trữ: `--debit-merge-bulkbar-reserve` (16px offset + 82px bar 2 dòng + 8px clearance + safe-area; 124px bar 3 dòng < 380px) — `.debit-merge-page--bulkbar-clearance` (bật khi `selectedIds.size > 0`) cộng `padding-bottom` vào root page trong band ≤767px.

## Giải quyết repro (cho QA)
- Tại max scroll, card cuối + nút 'Phí chi tiết' luôn kết thúc trên band panel (reserve ≥ panel + offset + gap) → tap trúng button, không trúng panel. Chọn/bỏ chọn bật/tắt reserve theo đúng số lô chọn — bỏ chọn hết thì mất khoảng trống (không để 'khoảng trống đầu/cuối' thường trực kiểu UX-01).
- Về mặt hình học, panel fixed vẫn có thể bay qua control ở scroll vị trí giữa (bất kỳ fixed bottom bar nào); contract đạt được là MỌI control đều cuộn về được vị trí clear hoàn toàn (không bị che vĩnh viễn, không mất tap target).

## Automated pins (commit này)
- `frontend/src/pages/accounting/DebitMergePage.sil1369-bulkbar-clearance.test.tsx` — behavior: chọn card trong phone band → root mang class reserve + bulkbar hiện; bỏ chọn → class mất (reserve = 0). Styles pins: rule reserve đọc `var(--debit-merge-bulkbar-reserve)` trong `@media (max-width: 767px)`; var khai báo kèm `env(safe-area-inset-bottom` + band 3 dòng < 380px; face mobile deterministic (count full-width + action nowrap) trong DebitMergeGrid.css.
- Kế cận re-run: `DebitMergeGrid.bulkbar.test.tsx`, `DebitMergeMobileList.test.tsx`, `DebitMergePage.filterbar.test.tsx` (selection parity grid ↔ card).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- HIGH trigger #5 "Content or a control clipped, overlapped or unreachable at 320px width" — control bị che = lỗi trên thấy; fix xong thì mọi control của card đều reach được (reserve band).
- Panel đáy là control surface: band của panel phải được layout trả chỗ (reserve), không được ăn vào hit area của control khác; hit target card giữ sàn 44px (GP-06) — không đổi bởi fix này.

## Not covered bởi hồ sơ này
- Report §UX-07 bản đầy đủ ("one contextual action surface… allow the selected bar to be dismissed") — redesign panel + dismiss KHÔNG thuộc scope ticket này (ticket chốt: offset/padding). Nếu QA/owner muốn full redesign → ticket riêng.
- Surface /shipments-debit (CUS) cùng dùng bulk bar: face mobile deterministic áp dụng chung (component), nhưng reserve band chỉ wiring cho DebitMergePage (ticket: 'Ghep bo Debit 390px').
- Rung 3 (UI DRIVEN trên build staging mới) thuộc cột QA: repro 390/320px chọn 2 lô → tap tâm + rìa nút 'Phí chi tiết' của lô cuối, cả khi chọn lẫn bỏ chọn.
