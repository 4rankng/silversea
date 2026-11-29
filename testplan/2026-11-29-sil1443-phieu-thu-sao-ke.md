# SIL-1443 (id 1916) — Mã phiếu thu trên dòng thanh toán sao kê

## Root cause
Sao kê khách hàng (cổng + bản in + PDF + XLSX) render dòng thanh toán chỉ bằng
`note` ("Thanh toán thừa — giữ ở trạng thái chưa phân bổ" / "Thanh toán chuyến
TRP-… — Giấy báo nợ #12"). Mã phiếu thu kế toán nhập (QA-PORTAL/000753,
LM-PORTAL/000754) có sẵn, chuẩn hoá trên `ledger.receiptId` từ lúc ghi nhận
(payment-allocation.service.ts posting) nhưng KHÔNG đầu ra nào đọc nó — khách
hàng không đối chiếu được theo phiếu gốc (vi phạm Folio §6.2 chứng từ).

## Fix
- `statement-export-render.service.ts`: `statementReceiptCode` (PAYMENT_RECEIVED
  + receiptId → mã nguyên văn) làm nguồn duy nhất; `statementNoteText` (ô Ghi
  chú XLSX = note + dòng mã, wrapText, hàng tự co chiều cao) và
  `statementNoteHtml` (ô Ghi chú PDF = note + `<span class="ref">mã</span>`)
  đều dẫn từ nó. Kẻ cả phiếu phân bổ đủ và chưa phân bổ; số 0 đầu và dấu "/"
  giữ nguyên (chuỗi raw, không normalize).
- `pdf-export.service.ts` (PDFKit — đường PDF thật của cổng):
  `customerStatementPdfRowLines` = seam thuần, dòng mã nằm giữa dòng mô tả và
  dòng số tiền; `exportCustomerStatementPdf` render qua seam đó.
- `PortalStatementPage.tsx` ô "Nội dung": note + `<small
  class="portal-table__receipt">{receiptId}</small>` — desktop 1440, mobile
  390 (card collapse), bản in trình duyệt cùng một DOM → 5 đầu ra đủ.
- Non-payment hàng (điều chỉnh GBN-ADJ, hoàn tiền…) giữ nguyên tham chiếu
  riêng, không mọc dòng mã.
- Ruling owner 29/11 (SIL-1413 supersession — ₫ là ký hiệu VND duy nhất):
  headers XLSX `Nợ/Có/Số dư (VND)` → `(₫)` (`STATEMENT_XLSX_HEADERS`) + sweep
  headers báo cáo tuổi nợ `Tổng nợ/… (VND)` → `(₫)`.

## Verification
- BE unit sil1443-statement-receipt-code: 5/5 (unallocated verbatim leading
  zeros + "/", allocated cùng luật, non-payment bò trừ, HTML escape, headers ₫).
- FE sil1443-receipt-code: 3/3 (ô Nội dung hiện nguyên văn 2 loại phiếu,
  GBN-ADJ:9 không hiện).
- FE portal family: 6 files / 38 tests pass (sort + PortalPages source-pins
  không vỡ). BE tsc: 0 lỗi mới (sil1147-family + lcl-group-payable-carrier-
  derivation sẵn có trên main). FE tsc -b: 0.
- QA retest (sau deploy): cùng 1 phiếu thu xem desktop 1440 / mobile 390 /
  print / PDF / XLSX — mã hiện nguyên văn ở dòng thanh toán cả 5 nơi; thử
  thêm mã số 0 đầu + dấu "/".

## Vòng 2 (30/11) — QA fail #12865 + hiện tượng số 0 thừa

### Bối cảnh QA
- QA fail #12865 (29/11 16:45) trên build **7f3c8512** (staging, xác nhận qua
  `/api/health` `buildHash`): 5 đầu ra không có mã. Hai commit sửa
  (00392a02, f4be7adf) được push SAU khi build này lên staging (22:29 SGT) —
  fail là **stale build**. Pin vòng 2 chốt luật trên main để QA retest sau
  deploy.
- Quan sát thêm của QA ("không phải căn cứ verdict"): bảng kế toán
  /customers/76 hiện mã kèm số 0 thừa — 'QA-PORTAL/0007530'. Kèm case pin
  chống số 0 thừa dưới đây.

### Regression cases (pin — chạy TRƯỚC khi sửa code)
1. **Web 1440 / mobile 390 / bản in (cùng DOM)** — ô Nội dung portal:
   - phiếu CHƯA phân bổ (txnId=0, 'Thanh toán thừa — giữ ở trạng thái chưa
     phân bổ'): dòng mã = 'QA-PORTAL/000753' nguyên văn;
   - phiếu ĐÃ phân bổ ('Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12'):
     dòng mã = 'LM-PORTAL/000754' nguyên văn;
   - không nơi nào trên DOM xuất hiện 'QA-PORTAL/0007530' (chống số 0 thừa);
   - hàng không phải phiếu thu (GBN-ADJ:9) không mọc dòng mã.
2. **PDF pdfkit (customerStatementPdfRowLines)** — dòng mã nguyên văn NẰM GIỮA
   dòng mô tả và dòng số tiền, cả hai loại phiếu, không cắt cụt: với phiếu chưa
   phân bổ lines[1] = 'QA-PORTAL/000753' (đúng bằng, không lệch ký tự); với
   phiếu đã phân bổ lines[1] = 'LM-PORTAL/000754'. Hàng không mã giữ 2 dòng.
3. **XLSX (statementNoteText ô Ghi chú)** — giá trị ô = note + '\n' + mã
   nguyên văn, đúng bằng chuỗi cho cả hai loại phiếu (so sánh bằng tuyệt đối —
   mọi padding/concat/normalize đều fail); hàng không mã giữ note alone.
4. **Chống số 0 thừa trên đường hiển thị /customers/76** (bảng kế toán):
   ReceivableLedgerRow + ReceivableLedgerCard (đường hiển thị của
   /customers/:id và /debt/:id) render receiptId nguyên văn — 'QA-PORTAL/000753'
   (txnId=0) và 'LM-PORTAL/000754' (txnId=88) — và 'QA-PORTAL/0007530' KHÔNG
   BAO GIỜ xuất hiện.
5. **Sweep sibling consumers cùng display path** — mọi surface in mã phiếu thu
   phải nguyên văn: ledger-rows (LedgerRow/PayableLedgerCard — /payables),
   linked-supplier-payable (AP ledger), PortalStatementPage. Pin render từng
   component với receiptId dính số 0 đầu + '/'.

### Root-cause số 0 thừa (tìm thấy bằng pin RED 30/11) — JSX `&&` leak số 0
Pin 4 RED ngay trên main chưa sửa, DOM thật của ô tham chiếu /customers/76:
`29/11/2026QA-PORTAL/0007530Thanh toán thừa — giữ ở trạng thái chưa phân bổ…`
— chữ `0` nằm NGAY SAU mã, cùng một ô. Cơ chế:
- `receivable-ledger.tsx` (ReceivableLedgerRow + ReceivableLedgerCard) render
  dòng phụ `{row.receiptId && tripId && <small>{row.receiptId}</small>}`.
- Phiếu CHƯA phân bổ có `txnId = 0` → `tripId = 0` → biểu thức `&&` trả về
  đúng số `0` — React render số này thành TEXT "0" (cái bẫy `&&` cổ điển).
- Kết quả trên bảng kế toán: `<strong>QA-PORTAL/000753</strong>` + "0" =
  'QA-PORTAL/0007530' — đúng chuỗi QA chụp. Cùng defect cho mọi phiếu chưa
  phân bổ (QA-AUD/00862 → 'QA-AUD/008620').
Dữ liệu KHÔNG sai: ledger id 390 lưu `receiptId: "QA-PORTAL/000753"` nguyên
văn (xác nhận live staging build 7f3c8512 qua `/api/ledger/customers/76/
statement` + `/api/customers/76/payment-history`, createdAt đúng thời điểm QA
lập phiếu). Fix: điều kiện render dạng ternary
`{row.receiptId && tripId ? <small>{row.receiptId}</small> : null}` ở cả hai
consumer (row + card) — sweep sibling cùng display path (ledger-rows,
linked-supplier-payable, PortalStatementPage): không site nào khác leak số 0
(`||`/ternary/boolean hết).

### Mutation-proof (không commit mutation — restore byte-identical)
- Pin 4 RED ngay pre-fix (real gap — xem root-cause) → fix → GREEN; mutation
  đối chứng: quay lại `&&`-chain → RED đúng triệu chứng 'QA-PORTAL/0007530'.
- Pin 1–3 GREEN trên main (fix 00392a02/f4be7adf đã có) — chứng minh không
  tautological bằng mutation:
- Bỏ dòng mã ở PortalStatementPage (`portal-table__receipt`) → pin 1 RED.
- Bỏ `lines.push(receiptCode)` trong customerStatementPdfRowLines → pin 2 RED.
- statementNoteText trả note alone → pin 3 RED.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "Truncated content with no way to the full value" là HIGH trigger — mã phiếu
  là business reference hiển thị nguyên văn, dòng riêng `display:block` wrap
  tự nhiên (không truncate); XLSX wrapText + auto-height để dòng mã không bị
  cắt trong ô.
- Dòng phụ dùng band typography có sẵn (`--text-label-size` 11px,
  `--font-data`, `--fg-2`) — ruling density 29/11: 16px/44px bãi bỏ, cỡ chữ
  dense giữ nguyên.
