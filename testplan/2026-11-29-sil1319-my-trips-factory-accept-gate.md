# SIL-1319 (id 1625) — /my-trips thẻ R4B-688-T4: thiếu tên nhà máy + vẫn cho 'Nhận lệnh' (regression case)

Case ID: TC-SIL1319-01
Feature: /my-trips "Hành trình của tôi" — journey card (`driver-journey-board.service.ts` → `DriverTripsPage.tsx`) + bước nhận lệnh (`DriverTripDetailPage.tsx` accept bar, `POST /driver/me/fulfillments/:id/progress`).

## Đặc tả (nguồn: thẻ SIL-1319 + ảnh ann-r81-r4b688t4.png, build 61999831, 28/11/2026, lái xe bqhuong)
- Thẻ R4B-688-T4 ('Lệnh mới'): KHÔNG có dòng tên nhà máy (các thẻ khác có, vd 'ASKEY-XƯỞNG 1'); 'Nâng/Hạ: Chưa có thông tin'; cảnh báo 'Chưa xác định chiều chuyến (nhập/xuất) — liên hệ điều phối viên…'; nhưng CTA 'Xem chi tiết & Nhận lệnh' vẫn bấm được (disabled=false).
- Mong đợi: hiện tên nhà máy như các thẻ khác; thẻ thiếu thông tin bắt buộc thì vô hiệu hóa nút Nhận lệnh (hoặc chặn ở bước nhận).

## Nguyên nhân (chẩn đoán 29/11)
1. Thiếu tên nhà máy: mapping card (`driver-journey-board.service.ts`) thiếu fallback siteSnapshot mà wire chi tiết có (`driver.service.ts` factoryName chain: `factoryName ?? factoryNameSnapshot ?? deliverySiteName ?? containerFactoryName`; pickup `pickupLocation ?? pickupWarehouseName ?? containerPickupPortName`) — card im lặng bỏ dòng factory khi 3 nguồn đầu rỗng (`DriverTripsPage.tsx` render có điều kiện), trong khi chi tiết vẫn tên được site từ snapshot CUS.
2. CTA không khóa: accept gate 'Nhận lệnh' chỉ có trên CARD ('Lệnh mới', land 908c8413 SIL-1346) — bước nhận lệnh ở trang chi tiết (`acceptClickable`) và write `recordDriverFulfillmentProgress` KHÔNG có guard → deep-link vẫn nhận được lệnh thiếu chiều chuyến.

## Fix lần 1 (đã land, commit d2f4eefd)
- `delivery-stage.ts`: thêm `readSnapshotPickupWarehouseName` (cùng object-shape rule với reader deliverySite — một owner cho snapshot reads) + `assertOrderAcceptDirection` (hợp đồng write: chiều ≠ IMPORT/EXPORT → 409 kèm recovery wording; save-error law 2026-10-05).
- `driver-journey-board.service.ts` mapping chạy ĐẦY ĐỦ chain fallback của chi tiết: factoryName/factoryShortName += `deliverySiteName`, loadingPortName += `pickupWarehouseName` — card và chi tiết cùng tên một site (wire parity law SIL-815). `driver.service.ts` dùng chung reader pickup (bỏ derivation inline).
- `driver-fulfillment.service.ts`: accept TRANSITION (`ORDER_RECEIVED` trên trip `CREATED`) chạy `assertOrderAcceptDirection(tradeDirection)` — direction ride trên shipment lock read (1 query). TRIP ĐANG CHẠY (IN_TRANSIT) ghi ORDER_RECEIVED muộn là bookkeeping — KHÔNG bị gate (không bao giờ strand chuyến đang chạy).
- `DriverTripDetailPage.tsx`: accept bar mirror gate của card (cùng reason strings + recovery 'liên hệ điều phối viên để bổ sung') — nút khóa + `accept-gate-hint` (dùng style pair-locked message), không nút chết.

## Reopen 29/11 (QA fail build 134baa67 — nhánh TÊN NHÀ MÁY còn lỗi, nhánh chặn nhận lệnh PASS)
QA: thẻ hiện '—', trang chi tiết /my-trips/370 'Tên nhà máy —', API factoryName null — claim "thẻ sẽ hiện tên nhà máy từ snapshot CUS như trang chi tiết" không tái hiện được vì chính trang chi tiết cũng không có tên.

### Ground truth (staging read-only probe 29/11 — field-by-field)
R4B-688-T4 = trip 370 / shipment 901 / fulfillment 871 / container 843 (SILU6881021, bookingRef R4B-688-T4, customer Long Minh). MỌI nguồn tên nhà máy đều rỗng:
- `shipments.factoryName` / `factoryNameSnapshot` / `operationalSiteId` = null
- container 843: `operationalSiteId` / `factoryNameSnapshot` / `rawFactoryName` = null
- fulfillment 871 `siteSnapshot` = null (không có snapshot CUS để đọc)
- trip 370 `factorySite` (trips.factory_site_name, MDN-13) = null
- `effectiveFactoryName` (authority của trang chi tiết / CUS — chính "trang chi tiết" trong claim) = null
Đối chứng QA-R5-LCL-A (cùng customer Long Minh): `factoryNameSnapshot='ASKEY-XƯỞNG 1'` + `operationalSiteId=5` → card + effectiveFactoryName hiện đúng 'ASKEY-XƯỞNG 1' — chain hiển thị đúng khi CÓ data.

→ Tên nhà máy của R4B-688-T4 KHÔNG tồn tại ở bất kỳ đâu trong dữ liệu (kể cả authority chuẩn); mọi surface đều đồng thuận rỗng. Không thể hiện tên bằng code mà không bịa tên (PRD ManHinhLaiXe §2.3). Việc bổ sung thuộc DATA: điều vận/CUS chọn nhà máy cho đơn R4B-688-T4 (tạo operationalSiteId/factoryNameSnapshot như QA-R5-LCL-A) — sau đó chain hiện tên ở card + chi tiết + effectiveFactoryName.

### Fix lần 2 (lane này) — parity trọn vẹn với claim "hiện như trang chi tiết"
Chain `factoryName` / `factoryShortName` / `factoryFullName` trên CẢ card lẫn chi tiết thêm đuôi nguồn canonical còn thiếu:
- `tripFactorySiteName` = `trips.factory_site_name` — label đông cứng tại dispatch (MDN-13), frozen-trước-live;
- `lotFactoryName` / `lotFactoryShortName` = live catalog của `shipments.operational_site_id` (blank-safe short→full, cùng `operationalName`) — đúng đuôi live-catalog `resolveEffectiveFactoryName` có (case Long Minh 2026-09-07: site được gán nhưng label columns rỗng → trang chi tiết tên được, driver surfaces '—').
Không nguồn nào bị ghi đè: các nguồn cũ giữ nguyên thứ tự (SIL-1091 freeze law), đuôi mới chỉ điền blank. `factoryAddress` ngoài scope ticket (ticket chỉ yêu cầu TÊN).

## Automated pins
- `backend/src/tests/unit/delivery-stage.test.ts` — pickup reader object-shape + `assertOrderAcceptDirection` (IMPORT/EXPORT pass; null/''/'OTHER'/'import' → 409 'Chưa xác định chiều chuyến…', có recovery).
- `backend/src/tests/unit/driver-fulfillment-order-gate.test.ts` (db-free source pin, pattern driver-journey-board-route) — guard chạy đúng ở accept TRANSITION, direction ride lock read.
- `backend/src/tests/unit/driver-journey-board-route.test.ts` — chain parity card ↔ detail (factoryName/ShortName/loadingPortName mang fallback siteSnapshot) + pin retest: đuôi `tripFactorySiteName` + `lotFactoryName/lotFactoryShortName` trên cả 2 surface, `factoryFullName` cùng đuôi, lotFactory join, loader `trip-pod.service.ts` expose `factorySiteName`.
- `frontend/src/pages/DriverTripDetailPage.test.tsx` — gate: thiếu chiều + thiếu nhà máy → disabled + hint đầy đủ reason/recovery; đủ dữ liệu → enabled, hết hint. CR-011 fixtures thêm `tradeDirection: 'IMPORT'` (test intent 'không blocking' giữ nguyên).
- Chạy 29/11 (retest round): FE 146/146 (DriverTripDetailPage + DriverTripsPage) · BE 19/19 (route + month-scope + bucket + delivery-stage) · tsc FE + BE 0 lỗi phạm vi ticket.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "An error that names no way to recover" là HIGH trigger — gate hint nêu lý do + đường recovery ('liên hệ điều phối viên để bổ sung'), không nút chết không giải thích.
- PRD ManHinhLaiXe §2.3 'không tạo địa điểm giả': fallback chỉ mang TÊN SITE THẬT từ nguồn canonical (reader object-shape, tên rỗng = missing), không bịa tên.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN trên staging build mới) thuộc cột QA: retest — (a) nhánh chặn nhận lệnh (đã PASS, giữ nguyên); (b) nhánh tên nhà máy: DATA đơn R4B-688-T4 chưa có nhà máy (bằng chứng field-by-field trên) — sau khi điều vận bổ sung, card + chi tiết phải hiện tên (đối chứng QA-R5-LCL-A); trên bill chưa data, card tiếp tục không bịa tên + gate nêu 'chưa có tên nhà máy'.
- Guard factory-name phía write: BE chỉ enforce chiều chuyến (invariant cấu trúc); phần tên nhà máy là hiển thị + gate FE (card + detail).
- Thẻ badge '—' (chiều undetermined) là design có chủ đích (SIL-797 em-dash fallback) — ngoài AC ticket.
- `factoryAddress`/`Địa chỉ nhà máy` vẫn lấy từ container site — ngoài yêu cầu ticket (chỉ TÊN).
