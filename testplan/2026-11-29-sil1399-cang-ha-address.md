# SIL-1399 (id 1788) — DRI-06: ô 'Cảng hạ' thiếu địa chỉ đầy đủ (offer lái xe, QA-R11-RETURN NEWEB)

Case ID: TC-SIL1399-01 (Cảng hạ import thiếu địa chỉ) — có fix.
Feature: app lái xe — chi tiết lệnh, khối LỘ TRÌNH ('Cảng hạ') + Thông tin lệnh ('Địa chỉ giao hàng').

## Đặc tả (nguồn: thẻ SIL-1399, QA-R11-RETURN)
- Trước fix: offer lái xe hiện 'NEWEB' + địa chỉ đầy đủ ở 'Địa chỉ giao hàng' nhưng 'Cảng hạ' chỉ hiện 'NEWEB' (thiếu địa chỉ).
- Folio Ch.4 §4.2.2: container nhập khẩu KHÔNG chọn cảng hạ nhưng có điểm trả hàng → 'Cảng hạ' = tên điểm trả/nhà máy + địa chỉ giao riêng.
- Verify: mỗi ô cảng hạ/giao hàng đều có địa chỉ đầy đủ.

## Nguyên nhân (chẩn đoán 29/11)
`tripRouteFacts` (DriverTaskInfoSections.tsx) — `cangHa` lấy tên điểm rơi từ chuỗi drop (dropPortName → dropWarehouseName) KHÔNG kèm địa chỉ; 'Địa chỉ giao hàng' ghép `driverDeliveryDestination(factoryFullName + factoryAddress)`. Cùng một chỗ (điểm trả/nhà máy) nhưng ô Cảng hạ chỉ có tên. Luật cũ FB-020 'Hạ never leaks the address' bị DRI-06 + Folio §4.2.2 thay thế cho shape này.

## Fix (commit này)
- `DriverTaskInfoSections.tsx` tripRouteFacts: khi IMPORT + KHÔNG chọn cảng hạ (dropPortName trống) + không có depot legacy dẫn đầu + drop resolve được → ô 'Cảng hạ' ghép `driverDeliveryDestination({ fullName: <tên điểm rơi>, address: factoryAddress })` — cùng format name, address với 'Địa chỉ giao hàng'.
- GIỮ NGUYÊN tên trần khi: cảng hạ thật đã chọn (dropPortName — FB-082 'Bãi JJ LOGISTICS'/'Bãi ICD Mỹ Đình' pins), depot legacy dẫn đầu (địa chỉ depot ≠ địa chỉ giao — không ghép bịa), chiều undetermined/không resolve (fallback 'Chưa có thông tin'/'Chưa có cảng hạ'), hàng xuất (điểm hạ = cảng theo lệnh).
- Card <640px (DriverTripsPage) giữ chip tên trần — card không hiển thị địa chỉ ở đâu cả (compact law); ô có địa chỉ là 2 ô của chi tiết lệnh mà ticket nêu.

## Automated pins (commit này)
- DriverTaskInfoSections.test.tsx — pin mới: repro NEWEB (IMPORT, không dropPortName, dropWarehouseName 'NEWEB', factoryAddress) → 'Cảng hạ' = 'NEWEB, <địa chỉ>' (đủ địa chỉ như giao hàng); depot legacy dẫn đầu → tên trần, không ghép địa chỉ chỗ khác. Cập nhật pin C.1 LCL-Nhập (cũ: 'Hạ never leaks the address') theo luật mới DRI-06.
- Kế cận re-run: DriverTaskInfoSections + DriverTripDetailPage + features/driver: 6 files / 178 tests PASS · `tsc -b` FE 0 lỗi phạm vi ticket.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Không truncate: giá trị ô wrap trọn (TaskFact value); name+address ghép format `name, address` — cùng pattern với 'Địa chỉ giao hàng' ("như ở giao hàng").
- Không bịa dữ liệu: địa chỉ chỉ ghép khi nguồn địa chỉ thuộc đúng điểm (factoryAddress = địa chỉ giao riêng của điểm trả/nhà máy); depot/cảng thật không có địa chỉ trên wire → giữ tên trần.

## Not covered bởi hồ sơ này
- Cảng hạ là CẢNG THẬT (dropPortName chọn) — wire không mang địa chỉ cảng/bãi (master data không có cột address cho ports) → giữ tên; nếu owner muốn địa chỉ cảng → thêm address vào danh mục cảng + wire, ticket riêng.
- 'Địa chỉ giao hàng' hàng XUẤT (= điểm hạ cảng) — không có địa chỉ cảng để ghép (cùng lý do trên).
- Card phone: chip tên trần (không có ô địa chỉ trên card).

## Bounce analysis + re-run (29/11 QA-R13/R14)
- Evidence QA-R13 (hermes-ops 20:25 +08 "trip 853 Cảng hạ vẫn hiện NEWEB thiếu địa chỉ KCN ĐỒNG VĂN, HÀ NAM") + QA fail #12448 (SSQA6-E 21:00 +08, cùng fixture 006): cả hai trên build 134baa67 (cut 12:22 +08) CHƯA chứa 1eb81376/7ec6cf3c (#12448 tự ghi nhận). Bounce = stale build, KHÔNG phải thiếu fix trên main.
- Re-run trên main: FE DriverTaskInfoSections + driver-display = 64/64 xanh ('Cảng hạ' = 'NEWEB, KCN ĐỒNG VĂN, HÀ NAM' shape, degrade tên trần, port/override thắng, EXPORT port-only) + BE delivery-stage + driver-journey-board 5 suite = 27/27 xanh (persist sau reload, SIL-1319 parity). Đúng verify ticket: mọi ô cảng hạ/giao hàng đều có địa chỉ đầy đủ.
