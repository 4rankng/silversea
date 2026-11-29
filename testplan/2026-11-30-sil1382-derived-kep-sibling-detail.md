# SIL-1382 (id 1753) — DRI-03: cặp kẹp legacy không link vẫn phải thấy cả 2 card container

Case ID: TC-SIL1382-05 (partner fallback trong driver detail — hàng cặp là identity, thiếu thì suy đoán đồng đội) — có fix.
Feature: /my-trips/:id + getTaskDetail — 'Số cont & seal' (DriverFulfillmentDetail.partner → DriverContainerCard own + partner).

## Đặc tả (nguồn: thẻ SIL-1382; QA fail #12791 29/11 16:02 build 7f3c8512; AC 234)
- AC 234: "Mở 1 trong 2 offer của cặp kẹp thấy cả 2 card container cạnh nhau — mỗi card có số cont, seal, trọng lượng và nút Sửa riêng." — KHÔNG có điều kiện trước "phải có hàng cặp".
- QA fail 16:02 (repro trips 783/784, QATU1360314/320, xe 15E-019.80): mỗi chi tiết chỉ 1 card + 1 nút 'Sửa' trần; "Đúng trạng thái lỗi gốc của ticket".
- Build 7f3c8512 CHỨA đủ mọi fix lane trước (a74bf088 nhãn số, d68b2616 badge, 389ef164 gate, 3668241e→8ee889fa auto-pair SIL-1414 — đã đối chiếu ancestry) → fail KHÔNG phải stale build.

## Bounce analysis (đối chiếu 6 fail 29/11)
- Các lane trước chỉ render partner card từ trips.active_trip_pair_id + hàng trip_pairs (b3c0c00d/eb286a2c): ĐÚNG cho dữ liệu tạo sau auto-pair, nhưng cặp phát lệnh TRƯỚC thời đại auto-pair (783/784, 840/841, 851/852) không có hàng cặp → 1 card vĩnh viễn. QA retest luôn mở lại các trip này → fail lặp.
- Thiếu sót thật trong main: đường đọc detail không có luật fallback cho 2 nhánh (a) hàng cặp ACTIVE còn nhưng mất stamp (row là identity — SIL-631), (b) 2 chân DOUBLE cùng lô/cùng xe/ngày chưa link.

## Fix (commit này)
- dispatch-resource-availability.service.ts — `findKepDetailPartnerTrip` (READ-ONLY):
  1. hàng cặp ACTIVE KEP liệt kê trip này (mất stamp vẫn đọc đúng — row wins);
  2. đúng MỘT đồng đội DOUBLE chưa link của cùng shipment trên cùng truck+trailer+departure day (đúng luật chọn partner của ensureKepPairAtIssue, bỏ lọc status CREATED vì chân legacy đã qua CREATED);
  mơ hồ (>1 ứng viên) / ứng viên đã cặp nơi khác / khác rig / không phải DOUBLE → null (card đơn + 'KẸP chờ ghép' — sai đối tác tệ hơn card đơn).
- driver.service.ts getDriverFulfillmentDetail: partnerTripId = pair stamp → fallback trên.
- KHÔNG tạo hàng cặp tại đường đọc (auto-pair vẫn là việc của phát lệnh — SIL-1414; accept path không auto-pair). Badge/label giữ nguyên luật relation thật: chưa có hàng cặp → 'KẸP chờ ghép' (SIL-815), số nút 'Sửa số cont 1/2' tự có khi màn hình ≥2 cont (TC-SIL1382-04).

## Automated pins
- backend/src/tests/sil1382-derived-kep-sibling-detail.test.ts 10/10 (RED 9/10 trước fix): repro 783/784 hai chiều · hàng cặp mất stamp đọc từ row · ứng viên cặp nơi khác → null · khác mooc/xe → null · chân Đơn → null · 3 chân mơ hồ → null · canceled/deleted → null · wiring pin driver.service.
- Kế cận: sil1382-kep-pair-link-issue-gate + sil1414-kep-pair-declared-materialize + o01-trip-pairing = 31/31 · sil668-manual-pair-only 9/9 · tsc BE 0 lỗi trong file đổi (6 lỗi sẵn có ngoại lai: sil1147 ×5, lcl-group ×1) · FE DriverTripDetailPage + DriverContainerCard + DriverTripsPage = 186/186 · tsc FE 0 lỗi.

## Quy tắc hiển thị (shipmate-uiux doctrine, ruling 29/11)
- Diff BE-only (dữ liệu wire) — không UI string/sizing mới; verdict trước (#12519, #12336 Approve) còn nguyên giá trị.
- Ruling 29/11 giữ: không thêm 16px/44px; ₫ không liên quan scope này.

## Not covered bởi hồ sơ này
- UI DRIVEN rung 3 trên staging: lane không deploy — QA verify trên build mới: mở trip 783/784 (hoặc lặp với 2 số cont + seal khác) thấy 2 card cạnh nhau + 'Sửa số cont 1'/'Sửa số cont 2'; sửa 1 cont chỉ cont đó đổi sau reload (cả Dispatch).
- Cặp KET_HOP mất stamp (hàng cặp không-KEP) vẫn 1 card — ngoài scope nhánh Kẹp của ticket.
