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

## Vòng 2 — QA #12869 (build 7f3c8512) với ĐÚNG kịch bản hai phiếu thu

QA retest trên build 7f3c8512 — build này TRƯỚC 272267ea (23:34 29/11) →
stale-build, hành vi lặp lại là hành vi pre-fix. Kịch bản QA (customer QA
Silversea UI 1128, Toàn bộ lịch sử): số dư đầu kỳ 0; hai phiếu thu chưa phân
bổ trong kỳ: 17.453 ₫ (QA-PORTAL/000753, 29/11) + 17.863 ₫ (QA-AUD/00862,
30/11). QA thấy band "đầu kỳ 0 + phát sinh 0 = cuối kỳ 0" cạnh dòng chạy
−17.453 ₫ và −35.316 ₫; PDF "Số dư: 0 ₫" cạnh "Số dư: -35.316 ₫"; XLSX
"TỔNG CỘNG NỢ HIỆN TẠI: 0" cạnh số dư dòng −35.316/−17.453. Món sắc nhất:
"Phát sinh trong kỳ 0 ₫" dù 35.316 ₫ phiếu thu trong kỳ — phép cộng không
đối chiếu được gì.

### Quy ước dấu (nguồn duy nhất — pin theo code, không đoán)
`statement-shared.service.ts`: số dư phải thu = Σ(ghi nợ − thực thu);
thực thu (credit) ĐẨY số dư xuống âm (QA quan sát −17.453/−35.316 khớp).
`computePeriodSummary` CUSTOMER: `periodActivity = debitTotal − creditTotal`;
cùng luật với `withReceivableProjectionBalances` (`balance += debit − credit`)
và `LedgerService.postEntry` (docstring của computePeriodSummary). Một phép
duy nhất cho "Số dư cuối kỳ": `computePeriodSummary(...).closingBalance`
— band web, PDF, XLSX, HTML letter cùng đọc số này (fallback vắng summary =
metric số dư dòng — số dư dòng cuối bảng, không bao giờ là số snapshot —
một luật duy nhất qua `statementClosingBalance`).

### Pin vòng 2 (chạy TRƯỚC sửa — failing-first; nếu xanh thì mutation-proof)
Kịch bản gốc: 2 dòng phiếu thu (17.453 ₫ ngày 29/11, 17.863 ₫ ngày 30/11,
đều chưa phân bổ), full history. Số kỳ vọng: đầu kỳ 0; phát sinh −35.316 ₫;
cuối kỳ −35.316 ₫; dư nợ phải thu 0 ₫; tiền thu chưa phân bổ 35.316 ₫; số dư
dòng chạy −17.453 ₫ (sau phiếu 1) và −35.316 ₫ (sau phiếu 2).

- a. Metric cuối kỳ (band + giá trị kết thúc) == số dư dòng cuối cùng của bảng
  (−35.316) ở Toàn bộ lịch sử VÀ chế độ lọc tháng (11/2026); band tự thân
  đúng phép cộng: đầu kỳ + phát sinh = cuối kỳ.
- b. "Phát sinh trong kỳ" ĐẾM CẢ hai phiếu thu, đúng dấu (−35.316 = 0 −
  35.316, không phải 0, không phải −17.453 lẻ) — phép đối chiếu của band
  khớp số dòng cuối bảng.
- c. Nhãn riêng "Dư nợ phải thu" (0 ₫) + "Tiền thu chưa phân bổ" (35.316 ₫);
  band đối chiếu đủ 3 số (0, 35.316, −35.316); aria-label đọc đúng phép đối
  chiếu; hết "Số dư hiện tại".
- d. PDF: 3 dòng có nhãn + dòng phép đối chiếu; không dòng tóm tắt nào mang
  nhãn mơ hồ "Số dư: "; số bằng số web (0 / 35.316 / −35.316); số dư dòng
  −35.316/−17.453 bằng bảng.
- e. XLSX: hàng "TIỀN THU CHƯA PHÂN BỔ" + hàng kết "SỐ DƯ CUỐI KỲ = DƯ NỢ
  PHẢI THU − TIỀN THU CHƯA PHÂN BỔ" == metric cuối kỳ duy nhất (−35.316 ==
  số dư dòng cuối bảng); nhãn "TỔNG CỘNG NỢ HIỆN TẠI" luôn mang hậu tố
  "(DƯ NỢ PHẢI THU)" — không bao giờ "TỔNG CỘNG NỢ HIỆN TẠI: 0" trần cạnh
  −35.316; header ₫ only.
- f. Trước/sau PHÂN BỔ: phiếu 17.863 phân bổ cho một giấy báo nợ 50.000 →
  "Tiền thu chưa phân bổ" 35.316 → 17.453 (đúng bằng mức phiếu còn lại),
  "Dư nợ phải thu" 50.000 → 32.137; phương trình đối chiếu đúng CẢ hai trạng
  thái (0 − 35.316 = −35.316; 32.137 − 17.453 = 14.684 == số dư dòng cuối).
- g. Nguồn duy nhất: closing đến từ computePeriodSummary kể cả khi hai metric
  snapshot lệch (đối chiếu TỰ LỘ khi lệch — doctrine round 1); khi summary
  vắng, mọi bề mặt fallback CÙNG một luật (`statementClosingBalance` = metric
  số dư dòng cuối bảng — không bao giờ trưng số snapshot làm tổng cuối kỳ),
  không bề mặt nào fallback sang metric khác.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "Misleads the user" là HIGH trigger — một từ "Số dư" hai nghĩa đã là bug
  nhãn; fix = nhãn riêng + phép đối chiếu, không dùng màu/hint vá.
- Hai band dùng cùng primitive `.portal-balance-equation` (one pattern, one
  shared implementation); modifier `--recon` thêm khoảng cách + template 4 ô
  riêng cho bridge (mobile: stack danh sách có nhãn, operator gói trong aria).
- Phép đối chiếu hiển thị CẢ BỐN số đo thực (dư nợ, chưa phân bổ, chênh lệch
  đối chiếu, cuối kỳ — round 3): nếu dữ liệu lệch, phép trừ lộ ra đúng chỗ —
  bản chất của đối chiếu.

## Vòng 3 — QA #13177 (build ecb72b26): phép đối chiếu phải là ĐỒNG ĐẰNG, bridge không phải identity

**Bounce:** round 2 converge 4 bề mặt về một phép tính closing — đúng — nhưng
band vẫn in `Dư nợ phải thu − Tiền thu chưa phân bổ = Số dư cuối kỳ` như một
identity. Với Long Minh (API thật): 312.265.482 − 2.673.000 ≠ 296.817.482,
lệch 12.775.000 ₫ → "Partial fix → FAIL". Hai cơ sở tính KHÁC nhau: snapshot
nợ phải thu (obligations + payment_allocations) và số dư sổ cái (Σ ghi nợ −
ghi Có của các dòng). Khoảng chênh đến từ dòng chỉ chạm một phía (thu neo trên
bill còn dư chưa ghép, obligation bị clamp về 0, bút toán ngoài receivable
authority…) — không gắn được một tên nghiệp vụ duy nhất.

**Fix (bridge):** band/xuất in phép đối chiếu có hạng tử bù trừ được ghi nhãn
riêng:

```
Dư nợ phải thu − Tiền thu chưa phân bổ − Chênh lệch đối chiếu = Số dư cuối kỳ
```

- `statementReconciliation` (shared/src/calculations/statement-reconciliation.ts):
  `difference = totalOutstanding − unappliedCash − closingBalance` — DERIVED,
  signed, true by construction trên MỌI dataset; không refit vào metric nào.
  Closing vẫn một nguồn (`statementClosingBalance` như round 2).
- 4 bề mặt cùng đọc một phép tính: web band (ô thứ 4 + operator ± theo dấu,
  cùng idiom `activityOperator`), PDF (dòng `Chênh lệch đối chiếu:`), XLSX
  (hàng `CHÊNH LỆCH ĐỐI CHIẾU:`), HTML letter (`.total-sub`).
- Drift snapshot GIỮ NGUYÊN doctrine round 2: hiện thị là hạng tử có dấu
  (pin g: unapplied 40.000 vs rows −35.316 → "Chênh lệch đối chiếu: −4.684 ₫";
  web band đảo operator sang '+' + |4.684|).
- Định nghĩa rõ (AC câu 1): caption `STATEMENT_METRIC_DEFINITIONS` in kèm
  PDF/XLSX/HTML letter.

**Pin vòng 3 (failing-first — RED trước khi sửa: FE 6 fail, BE 1 fail import):**
- shared statement-reconciliation 5/5 (identity trên QA-1128, Long Minh,
  drift, fallback, zero).
- BE sil1444: 9/9 (gồm pin h Long Minh exact numbers: diff 12.775.000,
  equation 312.265.482 − 2.673.000 − 12.775.000 = 296.817.482 trên PDF/XLSX/HTML).
- BE sil1444-statement-balance-summary 2/2 (5 dòng bridge).
- FE: band fold generic (mọi term ± term = kết quả cuối — equationHolds đọc
  TOÀN BỘ ô hiển thị), 13/13 hai file; h Long Minh + h drift (operator '+').

**RETEST (QA):** build chứa commit này. Verify Long Minh (qacust01 →
/portal/statement): band có 'Chênh lệch đối chiếu 12.775.000 ₫', phép tính
cộng dồn đúng từng số; PDF/XLSX cùng 4 số + caption định nghĩa; ca QA-1128
(0 − 17.453 − 0 = −17.453) không đổi; trước/sau phân bổ như round 2.
