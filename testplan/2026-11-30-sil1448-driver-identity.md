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
- ~~Định danh nghiệp vụ khác (SĐT/xe) không hiển thị~~ — SUPERSEDED bởi round 3 (QA #13141: hai người khác nhau mang CÙNG một mã → mã đơn lẻ không phân biệt được).

## Round 3 — QA #13141 (build a795bca4): mã không phân biệt thì bộ nhận diện nghiệp vụ phải phân biệt

**Bounce:** round 2 hiện mã nhân viên — đúng hướng NHƯNG QA xác minh API: hai
driver KHÁC nhau mang cùng code 'QAPAY1128' (id 42 userId null / id 43 userId
74, truck 50) và 'QR101129' (44/45) → hai dòng vẫn giống hệt nhau. "The fix
adds the code but the code is not distinguishing."

**Fix (bộ nhận diện mở rộng, cùng một luật cho 3 bề mặt — `driver-identity.ts`):**
- Roster có tên-trùng + mã-không-phân-biệt-hết-nhóm → MỌI dòng trong nhóm mang
  bộ: `Mã NV · SĐT · GPLX · Xe (biển số)` — hai người khác nhau lệch nhau ở
  thuộc tính nghiệp vụ đầu tiên (42/43: 'Xe: —' vs 'Xe: 51D-…'); CÙNG một
  người liệt kê 2 lần → 2 dòng giống hệt (không bịa định danh — pin round 2
  giữ). Tên duy nhất → dòng gọn 'Mã NV' (không noise).
- 3 bề mặt cùng `driverIdentityParts`: dòng danh sách (meta + aria), option
  VÀ field 'Lái xe *' của hộp Ghi thanh toán (`Tên · Mã · SĐT · GPLX · Xe`),
  dòng nhận diện panel chi tiết (QA #12882: panel mở ra không biết đang xem
  bản ghi nào).
- BE `computeAllDriverSalaries` mang `phone`, `licenseNumber`, `assignedTruckPlate`
  (batch join bảng trucks — biển số, KHÔNG truckId). Không lộ khóa dòng
  kỹ thuật (id/userId/truckId) — pin regex trên mọi dòng + mọi option.
- Ruling 29/11: không floor 16px/44px (dòng nhận diện dùng --fs-2xs có sẵn).

**Pin (failing-first — 5/6 RED trước khi implement → 6/6 GREEN):** driver-identity
6 pin — (1) hai người cùng tên cùng mã phân biệt bằng SĐT/GPLX/Xe + aria đủ
bộ; (2) nhóm round-2 trio: mã giữ nguyên + cả nhóm mang bộ nhận diện; (3) cùng
người 2 lần: giống hệt, không id; (4) tên duy nhất: gọn, không SĐT/GPLX/Xe;
(5) options combobox (type-to-open, luật 20260921_1) 'Tên · Mã · …' + không
id; (6) field sau khi chọn hiện đủ định danh (toHaveDisplayValue). selection-
state-contract styles pin theo aria về helper (luật giữ nguyên). Salary family
69/69 · FE tsc exit 0 · BE tsc exit 0.

**RETEST (QA):** build chứa commit này. /salary tháng 11 —
(1) tìm 'QA UI paydriver': 2 dòng KHÁC mã → phân biệt bằng mã như round 2;
(2) tìm 'QA R10 Shift Driver' (cặp cùng mã QR101129): từng dòng mang
'Mã NV · SĐT · GPLX · Xe' — lệch nhau ở SĐT/Xe, chọn đúng người;
(3) hộp Ghi thanh toán lương: options và field sau chọn đều 'Tên · Mã · SĐT ·
GPLX · Xe' của đúng người; (4) panel chi tiết mang dòng định danh của bản ghi
đang xem; (5) không đâu lộ id/userId/truckId. Lưu ý ranh hiển thị: hai bản
ghi giống hệt NHAU ở cả mã + SĐT + GPLX + xe sẽ hiển thị giống hệt nhau — đó
là tín hiệu "cùng một người bị liệt kê hai lần", không bịa định danh bằng khóa
kỹ thuật (đúng AC).
