# SIL-1444 (id 1917) — Hai số dư cuối kỳ khác nhau trên sao kê

## Root cause
Hai chỉ tiêu khác nhau dùng chung một nhãn "Số dư":
- `totalOutstanding` (dư nợ phải thu từ receivable snapshot) bị FE dùng làm
  fallback cho "Phát sinh trong kỳ"/"Số dư cuối kỳ" khi `periodSummary` vắng
  (chế độ Toàn bộ lịch sử — `computePeriodSummary` trả về null khi không có
  date bounds) → tóm tắt 0/0/0.
- Cột "Số dư" của bảng là projection balance Σ(ghi nợ − thanh toán) =
  −17.453 ₫ (tiền thu chưa phân bổ 17.453 ₫ đẩy số dư xuống âm).
- PDF (pdfkit) cũng ghi "Số dư: 0 ₫" (đúng dòng totalOutstanding) cạnh
  "Số dư: -17.453 ₫" của dòng — cùng một từ, hai nghĩa.

## Fix (AC: ghi nhãn riêng + thể hiện phép đối chiếu; số cuối bảng = tổng cuối kỳ)
- `computePeriodSummary` không còn trả null khi thiếu bounds: "Toàn bộ lịch
  sử" là một kỳ (opening 0, activity = Σ, closing = Σ) — closing giờ cùng
  metric với số dư dòng cuối bảng ở MỌI chế độ lọc. Contract test
  statement-period-summary viết lại theo contract mới.
- Web (PortalStatementPage):
  - Band "Số dư đầu kỳ + Phát sinh = Số dư cuối kỳ" = projection metric
    (khớp bảng); bỏ fallback `totalOutstanding`.
  - Band đối chiếu thứ hai: `Dư nợ phải thu − Tiền thu chưa phân bổ =
    Số dư cuối kỳ` (aria "Đối chiếu: …"), hai chỉ tiêu có nhãn riêng.
  - Headline "Số dư hiện tại" → "Dư nợ phải thu" (đúng metric).
- PDF (pdfkit): `customerStatementPdfHeaderLines` — "Dư nợ phải thu:",
  "Tiền thu chưa phân bổ:", "Số dư cuối kỳ = Dư nợ phải thu − Tiền thu chưa
  phân bổ:" (STATEMENT_RECONCILIATION); không còn dòng "Số dư:" mơ hồ.
- XLSX: hàng "TỔNG CỘNG NỢ HIỆN TẠI (DƯ NỢ PHẢI THU)" + "TIỀN THU CHƯA PHÂN
  BỔ" + hàng kết "SỐ DƯ CUỐI KỲ = DƯ NỢ PHẢI THU − TIỀN THU CHƯA PHÂN BỔ".
- HTML letter (in/xuất bên kế toán): ".total" tách nhãn + dòng
  ".total-sub" đối chiếu.
- Supplier/NCC cùng kế thừa summary unbounded (contract chung) — không đổi
  nhãn (config mới optional).

## Verification
- BE sil1444-statement-balance-summary 2/2 (trước/sau phân bố: 0 − 17.453 =
  −17.453; sau phân bổ 60 − 0 = 60). statement-period-summary 12/12
  (contract mới). historical-reporting-as-of 9/9 (bounded giữ nguyên).
- FE sil1444-balance-recon 3/3: band closing == số dư dòng cuối bảng
  (khớp AC "số cuối bảng và tổng cuối kỳ phải khớp"), hai chỉ tiêu có nhãn,
  band đối chiếu đủ 3 giá trị, headline hết "Số dư hiện tại".
- FE portal family 7 files/41 tests; debt/payable families 35/35 (sibling
  không vỡ). BE tsc 0 lỗi mới; FE tsc -b 0.
- QA retest (sau deploy): phiếu chưa phân bổ 17.453 ₫ — tóm tắt, bảng, PDF,
  XLSX cùng một số dư cuối kỳ −17.453 ₫; "Dư nợ phải thu 0 ₫" và "Tiền thu
  chưa phân bổ 17.453 ₫" đứng riêng; phép đối chiếu hiện đủ. Lặp trước/sau
  phân bổ.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "Misleads the user" là HIGH trigger — một từ "Số dư" hai nghĩa đã là bug
  nhãn; fix = nhãn riêng + phép đối chiếu, không dùng màu/hint vá.
- Hai band dùng cùng primitive `.portal-balance-equation` (one pattern, one
  shared implementation), modifier `--recon` chỉ thêm khoảng cách.
- Phép đối chiếu hiển thị CẢ BA số đo thực (dư nợ, chưa phân bổ, cuối kỳ):
  nếu dữ liệu lệch, phép trừ lộ ra đúng chỗ — bản chất của đối chiếu.
