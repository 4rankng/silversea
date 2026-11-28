# SIL-1320 (id 1626) — /my-trips bộ lọc 'Tháng 11/2026' vẫn hiện chuyến ngoài tháng (regression case)

Case ID: TC-SIL1320-01
Feature: /my-trips month chip ('Tháng 11/2026 · 01/11 – 30/11') → journey board scope (`parseDriverJourneyMonthScope` + query predicate `driver-journey-board.service.ts`, FE `useDriverJourneyBoard(month, year)` + belt lọc HISTORY).

## Đặc tả (nguồn: thẻ SIL-1320 + ảnh ann-r82-oct30/ann-r82-jan2027, build 61999831, 28/11/2026, lái xe bqhuong)
- Trước fix: dưới filter 'Tháng 11/2026 · 01/11 – 30/11', tab 'Lệnh mới' hiện TVREQ-LX-C4 (Giờ chạy 30/10/2026 08:00) và tab 'Đã nhận' hiện R3J-655-LCL2 (Giờ chạy 22/01/2027 08:00). Tab 'Lịch sử' tôn trọng tháng (28/11, 27/11, 25/11, 07/11, 06/11).
- Mong đợi: bộ lọc tháng chỉ hiện chuyến có giờ chạy trong tháng đã chọn.

## Nguyên nhân (chẩn đoán 29/11)
Filter tháng chạy CLIENT-SIDE và chỉ áp cho bucket HISTORY (`DriverTripsPage.tsx` belt lọc `historyAt ?? scheduledAt`); query board KHÔNG có scope → 'Lệnh mới'/'Đã nhận' load mọi chuyến của lái xe.

## Fix đã land (908c8413, SIL-1346/47/48, 28/11 — không phải commit của lane này)
- Month chip xuống API: `?month=11&year=2026` (`useDriverJourneyBoard(month, year)` → `getJourneyBoard`), `parseDriverJourneyMonthScope` (absent → unscooped; sai → 400).
- Query predicate: `or(status = 'IN_TRANSIT', tripMonthSql = scopeMonth)` với `tripMonthSql = to_char(coalesce(completedAt VN, plannedStartAt VN, departureDate), 'YYYY-MM')` — key order KHỚP wire `historyAt` (COMPLETED lọc theo tháng hoàn thành — luật history đã pin; CREATED theo planned/Giờ chạy). FE giữ belt lọc HISTORY cho board cache (cùng key).

## Giải quyết repro (quan trọng cho QA)
- TVREQ-LX-C4 (Lệnh mới, Giờ chạy 30/10/2026): status CREATED → scope theo plannedStartAt 2026-10 ≠ 2026-11 → LOẠI khỏi board Tháng 11 ✓ (repro 1 fixed).
- R3J-655-LCL2 (Đã nhận, Giờ chạy 22/01/2027): 'Đã nhận' = bucket RUNNING = status IN_TRANSIT (accept flip CREATED→IN_TRANSIT) → MIỄN scope THEO LUẬT SIL-822 (stranding law: chuyến đang chạy phải luôn tới được surface hoàn thành — driver mất surface là strand). KHÔNG phải leak. Thêm nữa: trạng thái IN_TRANSIT của card này là STAGING DATA INCIDENT — docs/qa/ui-audit-2026-11-27-triage.md: "unscoped confirmation also recorded CONFIRMED for bill R3J-655-LCL2 / shipment 732 (event 1899)... Excluded from acceptance evidence; staging-owner reconciliation owed — not addressable from application code."
- Hệ quả thiết kế (owner-visible): tháng chip scope 'Lệnh mới' + 'Lịch sử'; 'Đã nhận' (đang chạy) LUÔN hiện đủ — SIL-822. Muốn 'Đã nhận' cũng lọc theo tháng → phải tách trạng thái accepted-vs-running (đề xuất riêng, ngoài scope lane).

## Automated pins (commit này)
- `backend/src/tests/unit/driver-journey-board-month-scope.test.ts` — parser contract (có sẵn) + pin source predicate: (1) month key = chain `completedAt ?? plannedStartAt ?? departureDate` (historyAt parity), (2) exemption IN_TRANSIT + `tripMonthSql = scopeMonth` cho mọi status khác (db-bound rule — pin trên source theo pattern driver-journey-board-route).
- Kế cận re-run: `driver-journey-board-bucket.test.ts` (bucket law NEW/RUNNING/HISTORY), FE `DriverTripsPage.test.tsx` (month-scope hook call + belt HISTORY).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Filter phải TRUNG THỰC với claim của nó: chip 'Tháng … · 01/11 – 30/11' scope theo đúng dải; các chuyến miễn scope (đang chạy) thuộc luật SIL-822 — evidence này là nguồn cho QA đọc đúng hành vi, không phải filter hỏng.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN staging build mới) thuộc cột QA: retest Tháng 11/2026 — 'Lệnh mới' không còn TVREQ-LX-C4 (30/10); 'Đã nhận' vẫn còn chuyến đang chạy ngoài tháng (luật SIL-822) — đối chiếu ruling trước khi FAIL.
- Reconcile staging data R3J-655-LCL2 (event 1899) thuộc staging owner — ngoài application code (theo triage note).
- Ràng buộc 'Đã nhận' theo tháng (nếu owner quyết khác SIL-822) — cần design tách trạng thái, ticket riêng.
