# SIL-1321 (id 1627) — /my-earnings 'LƯƠNG CHƯA THANH TOÁN 0 đ' dù 920.000 đ chưa trả (regression case)

Case ID: TC-SIL1321-01
Feature: /my-earnings "Thu nhập" (driver bqhuong, Tháng 11/2026) — hero 'chưa thanh toán', hộp icon hero, thẻ 'Lương ngày công' (`DriverEarningsPage.tsx`; wire `driver-earnings.service.ts`).

## Đặc tả (nguồn: thẻ SIL-1321 + ảnh ann-r85-earnings.png, build 61999831, 28/11/2026)
- Hero 'LƯƠNG CHƯA THANH TOÁN — 0 đ' + hộp xám chỉ chứa dấu '—' không nhãn; trong khi 'Tóm tắt kỳ này' ghi 'Lương chuyến + đi đường 920.000 đ | Đã tạm ứng/đã thanh toán 0 đ | Còn chưa thanh toán 0 đ'.
- 'Lương ngày công': Lương cơ bản/Khấu trừ/Lương thực tế toàn 0 đ dù 'Công hưởng lương: 30 ngày' — không giải thích vì sao.
- Mong đợi: chưa thanh toán = phát sinh − đã trả (920.000 − 0 = 920.000 đ); lương ngày công tính theo 30 ngày công; hộp '—' có nhãn hoặc bỏ đi.

## Nguyên nhân (chẩn đoán 29/11)
1. 'Chưa thanh toán' lấy `LedgerService.getBalance('DRIVER', driverId)` (số dư sổ lương — posted accounting rows; tiền đường không vào sổ lương, xem 'tiền đường has its own road' phoi-phieu-control.service) — KHÔNG phải incurred − paid. SIL-1346 (908c8413) chỉ sửa hiển thị (nhãn nguồn, tick khi earned==paid) và ghi rõ "Whether 'chưa thanh toán' should equal earned − paid stays a business rule (reported, not changed here)" — câu hỏi business rule đó được trả lời bằng expected-results của ticket SIL-1321.
2. Hộp icon hero chỉ thay '—' bằng tick khi earned==paid — earned>paid/paid=0 vẫn là dấu gạch mồ côi vô nghĩa.
3. 'Lương ngày công' 0 đ của bqhuong là FLAT_MONTHLY KHÔNG cấu hình lương cơ bản (base_salary=null, không board flatAmount → dailyRate 0 × 30 công = 0) — số học đúng nhưng hiển thị không giải thích.

## Fix (commit này — DriverEarningsPage.tsx, FE-only; wire giữ nguyên)
- `unpaidNum = earned − paid` (`netIncome + productionSalary + roadAllowance − paidOrAdvanced`): hero + dòng 'Còn chưa thanh toán (chưa trả)' cùng con số; nhãn hero 'Thu nhập chưa thanh toán' (không còn 'Lương' — tiền đường không phải lương); nhánh âm KP-172 đổi 'Tạm ứng vượt thu nhập' / 'Khấu trừ vượt thu nhập'.
- Số dư sổ lương GIỮ NGUYÊN như một fact có nhãn ở hero note ('Số dư sổ lương (kế toán): … đ') + 'Ghi chú' thẻ chuyến đảo công thức mới — không mất dữ liệu kế toán, chỉ hết mâu thuẫn.
- Hộp '—' bỏ (dead branch: zero hero ⟺ earned==paid ⟺ tick 'Đã thanh toán đủ' — absence is not data); icon tick/TrendingUp/TrendingDown mang nghĩa.
- Thẻ 'Lương ngày công' khi KHÔNG cấu hình lương cơ bản (không PER_TRIP): thêm dòng Ghi chú 'Chưa cấu hình lương cơ bản — các dòng ngày công tính ra 0.' (PRD ManHinhLaiXe §2.3 hiển thị rõ thiếu thông tin; 0 là số liệu nhưng lý do phải nói — D02: computed zero là giá trị, nhưng thiếu cấu hình là thiếu dữ liệu).

## Automated pins
- `frontend/src/pages/DriverEarningsPage.test.tsx` — pin mới 'SIL-1321: unpaid = incurred − paid' (repro bqhuong: hero + summary = 920.000 đ, ledger fact 'Số dư sổ lương (kế toán): 0 đ', hero --positive (không dash box), dòng 'Chưa cấu hình lương cơ bản'); pin cũ 'Lương chưa thanh toán' → 'Thu nhập chưa thanh toán' (label contract đổi theo expected-results). Suite 14/14 (29/11) — các pin SIL-1346 còn lại (nguồn tiền, tick earned==paid, ẩn dòng 0 đ PER_TRIP, FLAT_MONTHLY giữ dòng) xanh nguyên vẹn.
- tsc `npx tsc -b` 0 lỗi.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Con số phải trả lời đúng câu hỏi ('misleads the user' là HIGH): hero trả lời 'chưa được trả bao nhiêu' = incurred − paid; sổ lương là fact phụ có nhãn.
- 'A column with no value is not a column — absence is not data': hộp '—' vô nghĩa bị xóa; icon chỉ render khi mang nghĩa (tick/Trending).
- Thiếu dữ liệu nói rõ (PRD §2.3 'Chưa có thông tin'): zero do thiếu cấu hình kèm lý do, không để 0 trần.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN staging build mới) thuộc cột QA: retest bqhuong /my-earnings?month=11&year=2026 — hero 'Thu nhập chưa thanh toán 920.000 đ', không hộp '—', dòng Ghi chú lương cơ bản.
- Cấu hình lương cơ bản cho bqhuong (data) thuộc thao tác admin /users — ngoài ticket.
- Wire `payableBalance` (ledger) giữ nguyên tên/contract — chỉ đổi vai trò hiển thị; nếu owner muốn BE tính trực tiếp unpaid → refactor wire riêng.
