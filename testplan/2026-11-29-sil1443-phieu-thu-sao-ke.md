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

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "Truncated content with no way to the full value" là HIGH trigger — mã phiếu
  là business reference hiển thị nguyên văn, dòng riêng `display:block` wrap
  tự nhiên (không truncate); XLSX wrapText + auto-height để dòng mã không bị
  cắt trong ô.
- Dòng phụ dùng band typography có sẵn (`--text-label-size` 11px,
  `--font-data`, `--fg-2`) — ruling density 29/11: 16px/44px bãi bỏ, cỡ chữ
  dense giữ nguyên.
