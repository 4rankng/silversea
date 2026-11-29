# SIL-1382 (id 1753) — DRI-03: 2 nút Sửa trên khối chi tiết kẹp không phân biệt được

Case ID: TC-SIL1382-04 (nhãn số THỊ GIÁC trên nút Sửa — matrix Ch.7 DRI-03) — có fix.
Feature: /my-trips/:id — 'Số cont & seal' (DriverContainerCard, own + partner card).

## Đặc tả (nguồn: thẻ SIL-1382; evidence QA-R13 hermes-ops 29/11 PM; ma trận Chương 7 DRI-03)
- Ma trận (Folio spec/7 — "7. Ma trận yêu cầu chính thức"): "DRI-03 — … chuyến kẹp 2×20ft → mỗi cont một khối riêng + nút 'Sửa số cont N' riêng, cập nhật từng cont."
- Trước fix (build 134baa67 + cả khi 28706a82 đã đánh số aria): 2 nút trên 2 khối cùng nhãn HIỂN THỊ 'Sửa' — mắt thường không phân biệt member 1/2 (QA-R13: "2 nút Sửa … vẫn không phân biệt được (cần nhãn số theo ma trận)").
- Mong đợi: nhãn hiển thị nút mang số theo ma trận — 'Sửa số cont 1' / 'Sửa số cont 2'.

## Bounce analysis (29/11)
- Mọi fail/retest DRI-03 29/11 chạy build 134baa67 (cut 12:22 +08) — chưa chứa dual-card (b3c0c00d/eb286a2c), số aria (28706a82), badge 'KẸP chờ ghép' (d68b2616). Bounce 1 phần = stale build.
- NHƯNG kiểm code hiện tại phát hiện thiếu sót thật: số mang trên aria + eyebrow 'Số cont N', còn nhãn hiển thị nút vẫn 'Sửa' trần → QA-R13 đúng với cả main. Đây là gap cam kết này sửa.

## Fix (commit này)
- DriverContainerCard.tsx: nhãn HIỂN THỊ nút Sửa = 'Sửa số cont N' khi màn hình có ≥2 cont (numbered — đúng copy matrix, khớp aria), giữ 'Sửa' khi đơn card/không cặp. Số tuyệt đối theo màn hình (contNumberBase/contNumberTotal — own + partner card).

## Automated pins
- DriverContainerCard.test.tsx DRI03-R1: textContent2 nút 'Sửa số cont 1'/'Sửa số cont 2' (không còn 2 nhãn 'Sửa' trùng).
- DriverTripDetailPage.test.tsx paired blocks: visible 'Sửa số cont 1'/'Sửa số cont 2' trên own + partner card; unpaired giữ 'Sửa số cont' ×1.
- Kế cận: DriverContainerCard + DriverTripDetailPage + DriverTripsPage = 184/184 · tsc FE 0 lỗi.

## Quy tắc hiển thị (shipmate-uiux doctrine, ruling 29/11)
- Nhãn nút = aria (parity); verb-first 'Sửa số cont N' đúng vocabulary hiện có (journey list 'Sửa số cont N/M', eyebrow 'Số cont N').
- Ruling 29/11: KHÔNG thêm luật 16px/44px — nút giữ nguyên kích thước/hit area (inline-flex, flex-shrink:0, hero flex-wrap mobile — không truncate/clip 360px). ₫ không liên quan scope này.

## Not covered bởi hồ sơ này
- UI DRIVEN rung 3 trên staging (click thật): lane không deploy — QA verify rung 3 trên build mới sau deploy (mở 1 offer cặp kẹp thấy 2 card + 2 nút 'Sửa số cont 1'/'Sửa số cont 2').
- Nhãn journey list 'Sửa số cont N/M' (DriverTripsPage) là surface riêng, giữ nguyên theo contract hiện có.
