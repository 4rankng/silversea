# SIL-1421 (id 1869) P1 — Kỳ lương chưa chốt vs đã khóa mâu thuẫn (confirm riêng ≠ đóng kỳ)

Case ID: TC-SIL1421-LOCK (nhất quán 3 bề mặt: dòng khóa lịch công · panel toàn kỳ · chip tổng kết) — xác minh + pin.
Feature: /salary (SalaryAttendancePage + salary-attendance-components + useSalaryAttendancePage).

## Đặc tả (nguồn: thẻ SIL-1421; QA fail #12833 29/11 16:22 build 7f3c8512; Folio ch.6)
- Repro QA: /salary tháng 11, confirm riêng 'Bùi Ngọc Long' (1/50 → 2/50), kỳ VẪN MỞ → cùng màn hiện 3 phát biểu mâu thuẫn: panel 'KỲ LƯƠNG TOÀN KỲ — Đang mở — Kỳ lương chưa được chốt' + [Chốt kỳ lương]; dưới lịch công 'Kỳ lương đã khóa — không thể chỉnh sửa ngày công'; chip 'TỔNG KẾT LƯƠNG THÁNG' 'Đã chốt'. Lái xe chưa xác nhận thì không có dòng khóa nào.
- Luật: confirm riêng khóa lịch công CỦA ĐÚNG TÀI XE → nói rõ phạm vi đó; 'Kỳ lương đã khóa' chỉ cho đóng kỳ toàn bộ; chip tổng kết không bao giờ nhận 'Đã chốt' khi kỳ còn mở. Verify: 2 trạng thái nhất quán sau confirm riêng và sau đóng kỳ.

## Bounce analysis (ancestry)
- Cả hai fix đã có trên main trong commit abe4de40 (dòng khóa phân phạm vi 'Bảng công của lái xe này đã xác nhận — không thể chỉnh sửa ngày công' vs 'Kỳ lương đã khóa — …' + chip law SIL-1436 'per-driver chip says XÁC NHẬN, never Đã chốt') — NHƯNG `git merge-base --is-ancestor abe4de40 7f3c8512` = FALSE → fail #12833 là stale build. Ticket này chưa từng có commit riêng (bare move 14:28) và KHÔNG có regression pin — nguy cơ regression vô hình.

## Xác minh (commit này)
- frontend/src/pages/SalaryAttendancePage.sil1421-lock-consistency.test.tsx 3/3 (state đúng repro QA):
  1. kỳ MỞ + confirmed → dòng khóa nói phạm vi 'lái xe này', KHÔNG có 'Kỳ lương đã khóa' trên màn; panel 'Kỳ lương chưa được chốt' + [Chốt kỳ lương]; chip tổng kết 'Đã xác nhận' (không 'Đã chốt'); chip kỳ 'Đang mở' — cả hai chip cùng nói thật;
  2. kỳ ĐÓNG thật → dòng khóa chuyển 'Kỳ lương đã khóa — không thể chỉnh sửa ngày công';
  3. kỳ MỞ + DRAFT → không dòng khóa nào; chip 'Bản nháp'.
- Ghi nhận bounce-test harness: 'Kỳ lương chưa được chốt' là reopenBlockers join từ BE (không phải chuỗi literal FE); 2 chip chung class .salary-summary-dark__status, chip kỳ mang thêm .salary-attendance__period-status.

## Gates
- sil1421-lock-consistency 3/3 · family SalaryAttendancePage (base + driver-identity + workday-save + sil1421) + useSalaryAttendancePage + driver-payout-breakdown = 6 files/29 tests · tsc FE 0 lỗi.

## Not covered bởi hồ sơ này
- UI DRIVEN rung 3 staging: lane không deploy — QA retest trên build chứa abe4de40 (từ 7f3c8512 trở đi): confirm riêng 1 tài xế khi kỳ mở → dòng khóa nói 'Bảng công của lái xe này đã xác nhận — không thể chỉnh sửa ngày công', panel giữ 'Đang mở/Kỳ lương chưa được chốt', chip TỔNG KẾT LƯƠNG THÁNG 'Đã xác nhận' (hoặc 'Bản nháp' khi chưa confirm); sau Chốt kỳ lương → dòng 'Kỳ lương đã khóa'.
- Copy dòng khóa ('đã xác nhận' vs 'đã khóa sau xác nhận') giữ nguyên bản abe4de40 — nếu QA đòi wording sát câu mô tả hơn thì là copy tweak riêng, không đổi luật.
