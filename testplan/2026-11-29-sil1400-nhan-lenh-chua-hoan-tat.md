# SIL-1400 (id 1789) — DRI-05: nhận lệnh tiếp khi còn chuyến chưa hoàn tất (thống nhất quy tắc ràng buộc với smoke checklist)

Case ID: TC-LX-NHANLENH-021 (testplan/flows/03-laixe-nhan-lenh.md) — quy tắc chốt, không có code defect.
Feature: app lái xe — chi tiết lệnh, nút `Nhận lệnh vận chuyển` + khung nhắc 'chuyến khác chưa hoàn tất'.

## Đặc tả (nguồn: thẻ SIL-1400, QA-R10-AFTERNOON)
- Repro QA: offer 799 (bill active); lái xe còn 1 chuyến chưa hoàn tất; bấm `Nhận lệnh vận chuyển` → số lệnh đã nhận tăng 1 → 2 (HTTP 201) — smoke checklist cũ yêu cầu ràng buộc khác.
- Yêu cầu ticket: kiểm tra lại quy tắc ràng buộc nhận lệnh khi còn chuyến chưa hoàn tất; thống nhất hành động 'Nhận lệnh vận chuyển' với cảnh báo; verify theo quy tắc Folio, smoke checklist khớp thực hành.

## Quy tắc chốt (Folio Ch.4 §4.2.3 — căn cứ quyết định)
- Một tài xế CÓ THỂ giữ nhiều chuyến đang chạy cùng lúc: khi còn chuyến chưa hoàn tất mà nhận thêm lệnh, hệ thống **KHÔNG chặn** — việc tiếp nhận do lái xe chủ động xác nhận; mỗi chuyến hoàn tất độc lập.
- Thẻ lệnh chỉ hiện **thông báo mềm nền vàng** `Lưu ý: Bạn đang có N chuyến khác chưa hoàn tất (BILL).` kèm nút `Mở chuyến đang chạy`; khung đặt ngay trên khối Tiến độ chuyến, dưới dòng đếm chứng từ/ảnh/chi phí; vùng cuộn giữ đệm đáy ≥80px trên nút dính đáy.
- Ràng buộc CHẶN duy nhất thuộc nhánh khác: TRÙNG XE (xe đang chạy chuyến khác — 409 DRIVER_TRIP_BLOCKED, case DRIVER-BUSY-01 2026-11-22) — không áp cho "cùng tài xế nhiều chuyến".

## Kết luận đối chiếu (29/11)
- Hành vi 201 của QA là **ĐÚNG theo Folio** (không chặn) — không phải bug để chặn lại.
- Smoke checklist cũ ("ràng buộc khác") **sai với Folio** → checklist được sửa khớp thực hành (TC-LX-NHANLENH-021).
- "Thống nhất hành động với cảnh báo" đã đúng trên mọi bề mặt nhận lệnh: chỉ chi tiết lệnh có nút nhận (card 'Lệnh mới' chỉ điều hướng 'Xem chi tiết & Nhận lệnh'); khung nhắc vàng đồng hành đúng vị trí (HOT-06); nút vẫn bật.

## Automated pins
- CR-011 block (DriverTripDetailPage.test.tsx) đã pin: khung nhắc + tên BILL + link 'Mở chuyến đang chạy' + nút nhận bật + không blocking banner + HOT-06 placement + các ca null.
- Pin mới (commit này): SIL-1400 — bấm nhận khi còn chuyến chạy → recordProgress được gọi (đường 201, KHÔNG client-block) + khung nhắc vàng hiện đồng hành + không blocking banner.

## Smoke checklist (cập nhật — khớp thực hành)
- `testplan/flows/03-laixe-nhan-lenh.md` — TC-LX-NHANLENH-021 + dòng bảng nghiệm thu: nhận thêm lệnh khi còn chuyến chưa hoàn tất = **không chặn (201)** + khung nhắc vàng + nút 'Mở chuyến đang chạy' + đệm đáy ≥80px; Fail nếu chặn cứng / thiếu khung nhắc / khung bị che.

## Not covered bởi hồ sơ này
- Ràng buộc TRÙNG XE (409 DRIVER_TRIP_BLOCKED) — khác nhánh, giữ nguyên (DRIVER-BUSY-01).
- Deploy/verify staging — lane không deploy; QA verify trên build sau deploy.
