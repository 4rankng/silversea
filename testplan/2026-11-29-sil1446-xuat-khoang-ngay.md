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

## Vòng 3 — QA #13095 (build a795bca4): chặn PHẢI nằm ở API

**Bounce:** vòng 1 chỉ gate UI (nút TẮT + notice) — QA #12971 test thẳng export
API: `GET /api/ledger/customers/76/statement/export?dateFrom=2026-11-30&
dateTo=2026-11-01` → HTTP 200 (file rỗng, đã ghi kỳ trong file) — "NOT
blocked". Vòng 2 làm file tự khai kỳ + hết leak dữ liệu kỳ trước (đúng) NHƯNG
API vẫn 200 → QA #13095: "Expected: blocked (the fix claim 'chặn date-range
không hợp lệ')". UI-only fix không đủ — QA là judge trên API.

**Fix:** `assertValidStatementRange` (statement-shared.service, re-export từ
statement.service) — `dateFrom > dateTo` → `ApiError(400)` "Khoảng ngày không
hợp lệ: Từ … đến … — ngày bắt đầu phải trước hoặc bằng ngày kết thúc" (message
tên cả giá trị lẫn luật + đường sửa — trigger #11 uiux). Gọi TRƯỚC mọi đọc dữ
liệu ở cả 3 route export cùng contract:
- `GET /ledger/customers/:id/statement/export` (QA repro URL),
- `GET /portal/statement/export` (parse + assert TRƯỚC resolveSelectedCustomerId),
- `GET /ledger/suppliers/:id/statement/export` (cùng lỗ hổng lớp họ sao kê).
Equal bounds (29–29), open-ended (một đầu) và absent vẫn hợp lệ. Kỳ hợp lệ
29–29/11 xuất đúng ngày + file ghi kỳ: giữ nguyên vòng 2.

**Pin (failing-first — 3 route pin RED trước khi wiring, xanh 7/7 sau):**
`sil1446-export-range-block.test.ts` — law 4 pin (inverted QA-exact → 400 có
message + luật; equal; open-ended; absent) + 3 route pin gọi ĐÚNG handler đã
đăng ký của express router (fake req/res, next(ApiError) 400, không hề gửi
file — assert nổ trước mọi data read nên không đụng DB) + valid-range
pass-through (assert không bắn). Scoped: statement family 29/29 · FE
sil1446-export-gate 3/3 (UI gate 4afc046d giữ nguyên — không đổi FE) ·
BE tsc exit 0.

**RETEST (QA):** build chứa commit này — đúng URL repro #13095 → HTTP 400 với
message "Khoảng ngày không hợp lệ: Từ 30/11/2026 đến 01/11/2026 — ngày bắt
đầu phải trước hoặc bằng ngày kết thúc" cho CẢ format=xlsx lẫn format=pdf;
`/portal/statement/export` tương tự; kỳ hợp lệ 29–29/11 vẫn 200 + file ghi
"Kỳ sao kê: Từ 29/11/2026 đến 29/11/2026".
