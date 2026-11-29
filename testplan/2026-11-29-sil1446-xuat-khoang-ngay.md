# SIL-1446 (id 1919) — Sao kê: khoảng ngày không hợp lệ vẫn cho tải PDF/Excel

## Root cause
Draft nhập tay (Từ 30/11/2026, Đến 01/11/2026) bị `BufferedUuiDateInput` từ
chối ở ô Đến (min = từ): draft không phát ra onChange → state trang giữ ISO
hợp lệ cuối, submit bị gate `:invalid` chặn (đó là sao appliedRange không đổi).
Nhưng hai nút XLSX/PDF là `type="button"` — không bị gate — và export theo
`appliedRange` (kỳ cũ) trong khi ô nhập hiển thị kỳ khác: người dùng tải nhầm
phạm vi. File cũng không ghi kỳ nào ("ghi rõ khoảng ngày trong file" — AC).

## Fix (AC: chặn xuất khi nhập không hợp lệ + ghi rõ khoảng ngày trong file; kỳ hợp lệ 29–29/11 xuất đúng ngày đó)
- `BufferedUuiDateInput` + `DateRangeFields`: optional `onValidityChange`
  (live — theo `validation`, không chờ touched) báo hiệu draft hợp lệ/không
  cho host. Prop optional → mọi consumer khác không đổi.
- PortalStatementPage: `draftValid` gate hai nút xuất; khi draft chưa hợp lệ
  → nút tắt + notice "bản xuất bị chặn để tránh xuất nhầm phạm vi. Sửa hoặc
  xóa khoảng ngày; bản xuất luôn theo kỳ đã áp dụng: …" (kèm kỳ đã áp dụng =
  đường hồi phục). Panel heading ghi CHÍNH XÁC kỳ đã áp dụng ("Kỳ đã áp dụng:
  Từ 29/11/2026 đến 29/11/2026") thay vì "Đang lọc theo kỳ" mơ hồ.
- File ghi kỳ: `statementPeriodLabel` ("Kỳ sao kê: Từ … đến … / Toàn bộ lịch
  sử", format DD/MM/YYYY thủ công — không Date parsing lệch TZ) hiện trên
  XLSX (dòng dưới "Ngày xuất"), HTML letter (.meta) và PDF pdfkit (đầu trang).
- Kỳ hợp lệ 29–29/11: export query mang dateFrom=2026-11-29&dateTo=2026-11-29
  (đúng dữ liệu ngày đó — filter backend sẵn có, cùng đường getStatementData).

## Verification
- FE sil1446-export-gate 3/3: draft ngược (Từ 30/11 → Đến 01/11 bị từ chối)
  → XLSX/PDF tắt + notice + "Toàn bộ lịch sử" + getBlob không được gọi; sửa
  draft hợp lệ → nút bật lại; kỳ 29–29/11 → getBlob mang đúng query + heading
  "Kỳ đã áp dụng: Từ 29/11/2026 đến 29/11/2026".
- DateRangeFields 6/6 cũ + callback contract; portal family 9 files/50 tests.
- BE sil1446 3/3 (4 hình thái kỳ label, DD/MM/YYYY thủ công); sil1443 6/6 +
  sil1444 2/2 (renderer siblings không vỡ). BE/FE tsc: 0 lỗi trong file của
  change.
- QA retest (sau deploy): nhập Từ 30/11, Đến 01/11 → XLSX/PDF TẮT + giải
  thích; xóa/sửa Đến → tải lại được; kỳ 29–29/11 tải file đúng ngày, trong
  file có "Kỳ sao kê: Từ 29/11/2026 đến 29/11/2026".

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "Misleads the user" là HIGH trigger — nút tải file cạnh ô nhập khác kỳ là
  chính xác trigger đó; fix = chặn + nói rõ kỳ sẽ xuất + đường hồi phục, không
  im lặng đổi kỳ.
- Error có đường phục hồi ("Sửa hoặc xóa khoảng ngày; bản xuất luôn theo kỳ đã
  áp dụng: …") — trigger #11 "An error that names no way to recover" không
  được phép xuất hiện.
- File phải tự khai kỳ (không ai nhớ file nào thuộc kỳ nào sau khi tải).
