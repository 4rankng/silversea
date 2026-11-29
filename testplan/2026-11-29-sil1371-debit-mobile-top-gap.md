# SIL-1371 (id 1738) — UX-01/06: Debit mobile — bill đầu thấp + chữ ngày/filter (regression case)

Case ID: TC-SIL1371-01 (UX-01, có fix) · TC-SIL1371-02 (UX-06, disposition theo ruling)
Feature: /accounting/ghep-bo-debit ≤767px — băng toolbar trước card list (DebitMergeGrid toolbar-actions + presets + ColumnPicker) vs DebitMergeMobileList.

## Đặc tả (nguồn: thẻ SIL-1371 + report 'SS QA 29 Nov 002' §UX-01/06, ảnh image_20/21)
- UX-01 trước fix: tại 390×844 (filter đóng), bill đầu tiên bắt đầu ở y=423 (identifier y=434) — 767px là y=322. Trước card đầu là vùng '4 nút thao tác chưa chọn + tabs chế độ xem cột + cài đặt cột' (report: "Four unselected action controls, tabs and column settings still push the first card to y=423… an action area that delayed access to bill data"). Người dùng gọi đúng tên: 'khoảng trống đầu danh sách'. Mong đợi (ticket): bỏ khoảng trống đầu; report đặt target identifier ≤ y=300 @390.
- UX-06 trước fix: chữ Search/Route 11px, ô ngày 12px @390/767 — ticket kêu 'dưới chuẩn (Folio 10.209 yêu cầu input mobile 16px)'.

## Ruling chain (UY QUYỀN CAO NHẤT — đọc trước khi QA FAIL UX-06)
- **Owner ruling 29/11/2026 12:06 SGT (commit ae02d3dd, design-guidelines §5, verbatim: "I don't fucking care about zoom, mobile design must be data dense 11px 12px")**: mobile labels/supporting 11px, values + actions 12px — GIỐNG compact desktop. Hướng dẫn 'editable mobile fields at 16px to avoid zoom' bị **REJECTED**; input/field text theo data-dense scale, KHÔNG BAO GIỜ theo floor chống zoom. 44×44 giữ làm hit-AREA floor (kích thước vùng chạm, không phải cỡ chữ). Token `--control-zoom-safe-font-size` = 12px; `ios-input-zoom.styles.test` pin 12px + CẤM quay lại 16px.
- Hệ quả với SIL-1371 UX-06: đo '12px value / 11px label' ĐÚNG chuẩn mới (không phải dưới chuẩn), và 'input mobile 16px' là guidance đã bị owner reject trực tiếp. **UX-06 = WON'T-FIX theo ruling** — không sửa cỡ chữ, QA không được FAIL mục này theo thước 16px (đối chiếu ruling ae02d3dd trước khi phán).

## Nguyên nhân UX-01 (chẩn đoán 29/11)
`.debit-merge__toolbar-actions` (đếm + Khóa lô/Chọn Debit/Xuất + Tách nhóm) + `.debit-merge__presets` + ColumnPicker render ở MỌI width, trong khi ≤767px bảng desktop đã ẩn (card list thay): các control này (a) không khả dụng khi chưa chọn gì (chúng là batch actions — đã có đủ trong floating bulk bar khi chọn), (b) presets/đổi cột chỉ điều khiển bảng desktop ĐANG ẨN — dead UI. Cụm này chiếm ~2 hàng trước card đầu.

## Fix (commit này — UX-01)
- `DebitMergePage.tsx`: root mang `data-selection="on|off"` theo `selectedIds`.
- `DebitMergePage.css` ≤767px: `[data-selection='off'] .debit-merge__toolbar-actions { display: none }` (band actions tan khi chưa chọn; chọn lô → band hiện lại cho entry Tách nhóm single-mount, tiền thao tác vẫn ở bulk bar) + `.debit-merge__presets, [data-component='column-picker'] { display: none }` (dead trên card face — bảng desktop ẩn).

## Automated pins (commit này)
- `DebitMergePage.sil1371-top-gap.test.tsx` — behavior: `data-selection` đảo theo chọn/bỏ chọn card (phone band); styles: band actions ẩn khi off ≤767px, presets + column-picker ẩn ≤767px trên page này.
- Kế cận re-run: sil1369 suite (bulkbar clearance), DebitMergeGrid.test (ColumnPicker vẫn render ở surface khác — CSS page-scoped).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "Content or a control reachable only past a scroll edge" (HIGH #10) / hiệu suất tiếp cận dữ liệu: bill đầu phải tới tay trong một glance + tối thiểu scroll — dead action area trước list là friction, gỡ bỏ thay vì buộc user cuộn qua.
- Ruling density (design-guidelines §5) là documented project convention — nó SETTLE mục cỡ chữ: 11/12px đúng, 16px floor sai. Doctrine không đè ruling của owner.

## Not covered bởi hồ sơ này
- Report §UX-01 bản đầy đủ ('collapse ineligible actions INTO THE SELECTION STATE, move secondary settings into a MENU') — bản này ẩn presets/ColumnPicker trên mobile (dead với card face) thay vì làm menu; nếu owner muốn menu riêng → ticket riêng.
- UX-06 cỡ chữ: theo ruling ae02d3dd — KHÔNG sửa; tách riêng nếu owner đảo ruling.
- Rung 3 (UI DRIVEN 390px/zoom 200%): đo lại y của identifier bill đầu với filter đóng (target ≤ y=300) — thuộc QA trên build mới.
