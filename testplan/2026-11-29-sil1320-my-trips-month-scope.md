# SIL-1320 (id 1626) — /my-trips bộ lọc 'Tháng 11/2026' vẫn hiện chuyến ngoài tháng (regression case)

Case ID: TC-SIL1320-01
Feature: /my-trips month chip ('Tháng 11/2026 · 01/11 – 30/11') → journey board scope (`parseDriverJourneyMonthScope` + query predicate `driver-journey-board.service.ts`, FE `useDriverJourneyBoard(month, year)` + belt lọc mọi bucket).

## Đặc tả (nguồn: thẻ SIL-1320 + ảnh ann-r82-oct30 / ann-r82-jan2027 / 1320_FAIL_annotated; build 61999831 → fail build 134baa67, lái xe bqhuong)
- Trước fix: dưới filter 'Tháng 11/2026 · 01/11 – 30/11', tab 'Lệnh mới' hiện TVREQ-LX-C4 (Giờ chạy 30/10/2026 08:00) và tab 'Đã nhận' hiện R3J-655-LCL2 (Giờ chạy 22/01/2027 08:00). Tab 'Lịch sử' tôn trọng tháng (28/11, 27/11, 25/11, 07/11, 06/11).
- Mong đợi: bộ lọc tháng chỉ hiện chuyến có giờ chạy trong tháng đã chọn — ở MỌI tab.

## Nguyên nhân (chẩn đoán 29/11; QA fail 29/11 xác nhận repro 2 còn nguyên)
Filter tháng chạy CLIENT-SIDE và chỉ áp cho bucket HISTORY; query board KHÔNG có scope. Fix lần 1 (908c8413 + pin 43dc6ac5, SIL-1346/47/48) đưa scope xuống API nhưng kèm miễn trừ `or(status='IN_TRANSIT', …)` với lý do 'LUẬT SIL-822 (stranding)'. QA 29/11 đối chiếu nguồn: SIL-822 là ticket lỗi ngắt từ ở /shipments-detail (đã Done) — không phải luật stranding, không nói gì lọc tháng; KB Ch.4 không có quy định miễn lọc tháng cho tab 'Đã nhận'. Miễn trừ không có authority → chính nó là leak còn lại (repro 2).

## Fix lần 2 (lane này) — strict month scope
- Predicate BE: `tripMonthSql = scopeMonth` cho MỌI status (bỏ miễn trừ IN_TRANSIT) — hết đường leak ở cả 3 tab. Key giữ nguyên chain `completedAt ?? plannedStartAt ?? departureDate` = wire `historyAt` (COMPLETED theo tháng hoàn thành; CREATED/RUNNING theo Giờ chạy).
- FE belt lọc áp MỌI bucket (cùng key `historyAt ?? scheduledAt`) — row parity với server scope trên board cache.
- Citation 'SIL-822' sai trong bucket-law comment/test sửa thành SIL-817 (ticket strand IN_TRANSIT thật — luật bucket 'Đã nhận' = RUNNING để completion reachable; luật bucket GIỮ NGUYÊN, không liên quan lọc tháng).

## Giải quyết repro
- TVREQ-LX-C4 (Lệnh mới, Giờ chạy 30/10/2026): key 2026-10 ≠ 2026-11 → loại ✓ (repro 1 — pass từ fix lần 1).
- R3J-655-LCL2 (Đã nhận, Giờ chạy 22/01/2027): key 2027-01 ≠ 2026-11 → LOẠI khỏi board Tháng 11 ở mọi tab ✓ (repro 2 — nhánh QA fail còn lại).
- Ghi nhận phụ: trạng thái IN_TRANSIT của card này là staging data incident (docs/qa/ui-audit-2026-11-27-triage.md, event 1899 'unscoped confirmation'); reconcile thuộc staging owner, ngoài application code.

## Automated pins (lane này)
- `backend/src/tests/unit/driver-journey-board-month-scope.test.ts` — parser contract + pin source predicate STRICT: (1) month key = chain historyAt parity; (2) `scopeMonth ? [sql tripMonthSql = scopeMonth] : []` cho mọi status; (3) doesNotMatch nhánh `or(status='IN_TRANSIT', …)` — miễn trừ không được quay lại.
- Kế cận re-run: `driver-journey-board-bucket.test.ts` (bucket law NEW/RUNNING/HISTORY), FE `DriverTripsPage.test.tsx` (month-scope hook call + belt parity pin: NEW/RUNNING ngoài tháng bị belt loại).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Filter phải TRUNG THỰC với claim của nó: chip 'Tháng … · 01/11 – 30/11' scope đúng dải ở MỌI tab — không tab nào được miễn.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN staging build mới) thuộc cột QA: retest Tháng 11/2026 — cả 'Lệnh mới' lẫn 'Đã nhận' không còn chuyến ngoài tháng.
- Reconcile staging data R3J-655-LCL2 (event 1899) thuộc staging owner — ngoài application code (theo triage note).
- Nếu owner muốn 'Đã nhận' LUÔN hiện chuyến đang chạy ngoài tháng: cần ruling ghi vào KB + ticket riêng (QA 29/11: "Nếu owner muốn chuyến đang chạy luôn hiện, cần ghi luật đó vào KB"). Lưu ý vận hành hiện tại: chuyến chạy xuyên tháng vẫn tới được qua chip tháng của tháng bắt đầu.
