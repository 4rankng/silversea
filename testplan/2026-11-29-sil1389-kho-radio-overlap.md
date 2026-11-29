# SIL-1389 (id 1776) — Form tạo lô hàng lẻ: radio 'Xuất khẩu' che nhãn kho @1440 (regression case)

Case ID: TC-SIL1389-01 (NK: che 'Kho' của 'Kho lấy hàng *') · TC-SIL1389-02 (XK: che 'Kho trả' của 'Kho trả hàng (CFS/Cảng) *') — có fix.
Feature: /shipments/new tab Hàng lẻ — ShipmentCreateLclRouteSection mục 'Điểm vận hành & tuyến' (`shipment-warehouse-direction` fieldset `.csc-mode` + ô kho `shipment-pickup-warehouse`).

## Đặc tả (nguồn: thẻ SIL-1389, ảnh overlap_annotated_nk.png / overlap_annotated_xk.png; bounding box đo 2 lần độc lập)
- Trước fix @1440: nút 'Xuất khẩu' (x 914.2, y 502.9, 86.2×28) giao nhãn 'Kho lấy hàng *' (x 963.6, y 501.9, 223.2×18) = 36.8×17px — chữ 'Kho' bị che (NK); XK tương tự che 'Kho trả'. Cả 2 trạng thái.
- Mong đợi (ticket): nhãn kho hiện đầy đủ, không bị nút radio che ở cả hai trạng thái.
- Khác SIL-402 (nhãn đổi chữ NK/XK — Done), SIL-765 ('+ Thêm kho lấy hàng' — Done), SIL-1353 (radio + hộp thoại 'Thêm kho trả hàng' — đang QA, CHỨC NĂNG ĐÚNG, giữ nguyên không mở lại): ticket này chỉ là lỗi BỐ CỤC mới đi kèm bản SIL-1353.

## Nguyên nhân (chẩn đoán 29/11 — khớp số đo)
Grid `shipmentCreateGridStyle` (ShipmentCreateSections.tsx:30-32): `repeat(auto-fit, minmax(min(220px,100%),1fr))` — track desktop ≈232px. Luật `.csc-mode` ≥1024 (ClerkShipmentCreatePage.css:383-388, SIL-662/663): `white-space: nowrap` + legend `display: contents` → 'Hình thức kho' + segments 'Nhập khẩu|Xuất khẩu' là MỘT dòng ~271px (legend 88 + margin 10 + chips 172). Nội dung 271px tràn track 232px sang PHẢI ~38px — đúng số đo: chips kết thúc x1000.4, nhãn ô kho bắt đầu x963.6 → giao 36.8px. Luật một dòng được viết cho fieldset 'Loại hàng' trong mode band (container flex `flex: 0 0 auto` — content-sized, không bao giờ tràn); fieldset kho dùng chung class nhưng sống trong track cố định 232px.

## Fix (commit này)
- Override page-scoped (specificity (0,2,0) thắng cả 2 file css — base ≥1024 + onescreen ≥1280): `[data-field-id='shipment-warehouse-direction'] .csc-mode` GIỮ dạng label-trên-control như mọi ô cùng hàng (legend dòng riêng + chips dòng dưới, content max(88, 172) = 172px ≤ 220px track floor — hết tràn ở mọi width desktop).
- Luật một dòng SIL-662/663 của fieldset 'Loại hàng' (mode band) KHÔNG đụng — override chỉ kho fieldset.
- Radio/dialog SIL-1353 giữ nguyên (chỉ đổi bố cục).

## Automated pins (commit này)
- `ShipmentCreateLclRouteSection.sil1389-direction-stack.styles.test.ts` — pin: override tồn tại (legend `display: block` undo `display: contents`, `> div` `margin-left: 0`, `white-space: normal`) scoped `[data-field-id='shipment-warehouse-direction']`; luật mode band một dòng giữ nguyên.
- Kế cận re-run: ShipmentCreateWorkspace family (lcl-points SIL-1353, mode-toggle, sil616 band pins) + ClerkShipmentCreatePage styles family.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- HIGH trigger #5 'Content or a control clipped, overlapped or unreachable at 320px width' — control đè lên nhãn = lỗi thấy được (đo 36.8×17px, 2 lần độc lập).
- 'One pattern, one shared implementation': `.csc-mode` là shared recipe — nhưng override theo VỊ TRÍ ô (field grid vs mode band) là page-scoped, không sửa shared law của band.
- Ô trong field grid là label-trên-control — fieldset kho về đúng hình dạng này thay vì một dòng tràn.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN 1440px trên build mới): thuộc QA trên build staging — lane không deploy. Bằng chứng layout: harness đo bounding-box cách ly (trước: giao ~36.8px khớp ticket; sau: 0) — xem evidence comment.
- Chức năng radio/hộp thoại 'Thêm kho trả hàng' (SIL-1353, đang QA) — không đụng.
