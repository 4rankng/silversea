# SIL-1319 (id 1625) — /my-trips thẻ R4B-688-T4: thiếu tên nhà máy + vẫn cho 'Nhận lệnh' (regression case)

Case ID: TC-SIL1319-01
Feature: /my-trips "Hành trình của tôi" — journey card (`driver-journey-board.service.ts` → `DriverTripsPage.tsx`) + bước nhận lệnh (`DriverTripDetailPage.tsx` accept bar, `POST /driver/me/fulfillments/:id/progress`).

## Đặc tả (nguồn: thẻ SIL-1319 + ảnh ann-r81-r4b688t4.png, build 61999831, 28/11/2026, lái xe bqhuong)
- Thẻ R4B-688-T4 ('Lệnh mới'): KHÔNG có dòng tên nhà máy (các thẻ khác có, vd 'ASKEY-XƯỞNG 1'); 'Nâng/Hạ: Chưa có thông tin'; cảnh báo 'Chưa xác định chiều chuyến (nhập/xuất) — liên hệ điều phối viên…'; nhưng CTA 'Xem chi tiết & Nhận lệnh' vẫn bấm được (disabled=false).
- Mong đợi: hiện tên nhà máy như các thẻ khác; thẻ thiếu thông tin bắt buộc thì vô hiệu hóa nút Nhận lệnh (hoặc chặn ở bước nhận).

## Nguyên nhân (chẩn đoán 29/11)
1. Thiếu tên nhà máy: mapping card (`driver-journey-board.service.ts`) thiếu fallback siteSnapshot mà wire chi tiết có (`driver.service.ts` factoryName chain: `factoryName ?? factoryNameSnapshot ?? deliverySiteName ?? containerFactoryName`; pickup `pickupLocation ?? pickupWarehouseName ?? containerPickupPortName`) — card im lặng bỏ dòng factory khi 3 nguồn đầu rỗng (`DriverTripsPage.tsx` render có điều kiện), trong khi chi tiết vẫn tên được site từ snapshot CUS.
2. CTA không khóa: accept gate 'Nhận lệnh' chỉ có trên CARD ('Lệnh mới', land 908c8413 SIL-1346) — bước nhận lệnh ở trang chi tiết (`acceptClickable`) và write `recordDriverFulfillmentProgress` KHÔNG có guard → deep-link vẫn nhận được lệnh thiếu chiều chuyến.

## Fix (commit này)
- `delivery-stage.ts`: thêm `readSnapshotPickupWarehouseName` (cùng object-shape rule với reader deliverySite — một owner cho snapshot reads) + `assertOrderAcceptDirection` (hợp đồng write: chiều ≠ IMPORT/EXPORT → 409 kèm recovery wording; save-error law 2026-10-05).
- `driver-journey-board.service.ts` mapping chạy ĐẦY ĐỦ chain fallback của chi tiết: factoryName/factoryShortName += `deliverySiteName`, loadingPortName += `pickupWarehouseName` — card và chi tiết cùng tên một site (wire parity law SIL-815). `driver.service.ts` dùng chung reader pickup (bỏ derivation inline).
- `driver-fulfillment.service.ts`: accept TRANSITION (`ORDER_RECEIVED` trên trip `CREATED`) chạy `assertOrderAcceptDirection(tradeDirection)` — direction ride trên shipment lock read (1 query). TRIP ĐANG CHẠY (IN_TRANSIT) ghi ORDER_RECEIVED muộn là bookkeeping — KHÔNG bị gate (không bao giờ strand chuyến đang chạy).
- `DriverTripDetailPage.tsx`: accept bar mirror gate của card (cùng reason strings + recovery 'liên hệ điều phối viên để bổ sung') — nút khóa + `accept-gate-hint` (dùng style pair-locked message), không nút chết.

## Automated pins
- `backend/src/tests/unit/delivery-stage.test.ts` — pickup reader object-shape + `assertOrderAcceptDirection` (IMPORT/EXPORT pass; null/''/'OTHER'/'import' → 409 'Chưa xác định chiều chuyến…', có recovery).
- `backend/src/tests/unit/driver-fulfillment-order-gate.test.ts` (db-free source pin, pattern driver-journey-board-route) — guard chạy đúng ở accept TRANSITION, direction ride lock read.
- `backend/src/tests/unit/driver-journey-board-route.test.ts` — chain parity card ↔ detail (factoryName/ShortName/loadingPortName mang fallback siteSnapshot).
- `frontend/src/pages/DriverTripDetailPage.test.tsx` — gate: thiếu chiều + thiếu nhà máy → disabled + hint đầy đủ reason/recovery; đủ dữ liệu → enabled, hết hint. CR-011 fixtures thêm `tradeDirection: 'IMPORT'` (test intent 'không blocking' giữ nguyên).
- Chạy 29/11: FE 143/143 (DriverTripDetailPage + DriverTripsPage) · BE 11/11 (3 files) · tsc FE + BE 0 lỗi.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "An error that names no way to recover" là HIGH trigger — gate hint nêu lý do + đường recovery ('liên hệ điều phối viên để bổ sung'), không nút chết không giải thích.
- PRD ManHinhLaiXe §2.3 'không tạo địa điểm giả': fallback chỉ mang TÊN SITE THẬT từ snapshot CUS (reader object-shape, tên rỗng = missing), không bịa tên.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN trên staging build mới) thuộc cột QA theo chỉ đạo lane "Scoped tests + tsc" — QA retest thẻ R4B-688-T4: có dòng tên nhà máy (fallback site snapshot) + CTA 'Nhận lệnh' khóa kèm hint; và thử deep-link /my-trips/:id của lệnh thiếu chiều (nút khóa + hint).
- Guard factory-name phía write: BE chỉ enforce chiều chuyến (invariant cấu trúc); phần tên nhà máy là hiển thị (fallback đã đủ) và gate FE (card + detail) — cần cả 2 mới hết.
- Thẻ badge '—' (chiều undetermined) là design có chủ đích (SIL-797 em-dash fallback) — ngoài AC ticket.
