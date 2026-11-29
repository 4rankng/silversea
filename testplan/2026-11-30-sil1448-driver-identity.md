# SIL-1448 (id 1921) — Bảng lương hai lái xe trùng tên không phân biệt được

Case ID: TC-SIL1448-IDENT (mã nhân viên phân biệt trong danh sách + hộp ghi thanh toán, kể cả field sau chọn) — xác minh + pin bổ sung.
Feature: /salary — danh sách lái xe (SalaryAttendancePage) + DriverPayoutModal 'Lái xe *'.

## Đặc tả (nguồn: thẻ SIL-1448; QA fail #12882 29/11 16:56 build 7f3c8512)
- Repro QA: /salary tháng 11, tìm 'QA UI paydriver' → 2 dòng cùng tên 'QA UI paydriver 1128 / Chưa xác nhận', 2 nút cùng accessible name 'Xem bảng công của QA UI paydriver 1128', không thuộc tính phân biệt; hộp 'Ghi thanh toán lương' field 'Lái xe *' chỉ hiện tên. 'QA R10 Shift Driver' tương tự.
- Nghiệm thu: hiện thông tin nhận diện nghiệp vụ đã duyệt (mã nhân viên) trong danh sách VÀ hộp ghi thanh toán; xử lý 2 người trùng tên lẫn 1 người liệt kê 2 lần; KHÔNG lộ khóa dòng kỹ thuật.

## Bounce analysis (ancestry)
- Fix fe47436d ('lương & chấm công hiện mã nhân viên phân biệt lái xe trùng tên (danh sách + hộp ghi thanh toán)') có trên main nhưng `git merge-base --is-ancestor fe47436d 7f3c8512` = FALSE → fail #12882 là stale build.
- Khe hở cam kết thật (không phải code): pin cũ chỉ assert NHÃN OPTION trong dropdown, không assert hiển thị field SAU KHI CHỌN — chính bề mặt QA khiếu nại ('field chỉ hiện tên'). Pin bổ sung đóng khe hở đó.

## Xác minh (commit này)
- SalaryAttendancePage.driver-identity.test.tsx (đã có từ fe47436d, bổ sung 1 pin → 5/5):
  1. 2 người trùng tên khác mã: từng dòng 'Mã NV: A-001'/'Mã NV: B-002' đúng người;
  2. cùng người liệt kê 2 lần: 2 dòng cùng mã, accessible name 'Xem bảng công của …, mã nhân viên A-001' (tên truy cập PHÂN BIỆT được người khác mã; không id kỹ thuật trong nội dung);
  3. thiếu mã → '—' (không trống, không bịa);
  4. dropdown options 'Tên · Mã';
  5. MỚI (QA #12882): field 'Lái xe' SAU KHI CHỌN hiển thị 'QA UI paydriver 1128 · B-002' (không chỉ tên).

## Gates
- driver-identity 5/5 · salary family 6 files/30 tests · tsc FE 0 lỗi.

## Not covered bởi hồ sơ này
- UI DRIVEN rung 3 staging: lane không deploy — QA retest trên build chứa fe47436d: tìm 'QA UI paydriver' → 2 dòng mang 'Mã NV: …' riêng; accessible name nút mang mã; hộp Ghi thanh toán: options + field sau chọn đều 'Tên · Mã'.
- Định danh nghiệp vụ khác (SĐT/xe) không hiển thị — scope ticket chọn mã nhân viên; bổ sung thêm là ticket riêng nếu owner duyệt.
