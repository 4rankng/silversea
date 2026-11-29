# Case SIL-1425 — Tham chiếu Sổ quỹ TU-1-1792555472336 quá dài, khó nhận/trích dẫn

Ticket: SIL-1425 (id 1873) — SS29-007 (Sổ quỹ / Ngân hàng, 29/11/2026).
Matrix: K6.51 (bảng sổ quỹ: Số phiếu · ngày · đối tượng · mô tả · tài khoản ·
thu/chi · số dư) + nguyên tắc audit lookup: số đầy đủ luôn tra cứu được.
Trạng thái matrix: **Đã có — cần kiểm tra lại**.

## Repro (QA 29/11)

1. Vai Kế toán mở /finance/treasury (Sổ quỹ / Ngân hàng).
2. Quan sát cột "Số phiếu" của dòng sổ quỹ mang mã sinh tự động
   `TU-1-1792555472336` (mã nguồn từ `TU-<advanceId>-<epochMs>`).
3. Thử trích dẫn mã này sang chứng từ khác / tìm kiếm audit.

## Actual (QA)

- Cột Số phiếu in trọn chuỗi dài — khó nhận dạng, khó gõ/trích dẫn.

## Expected (AC)

- UI hiển thị tham chiếu RÚT GỌN (nhận diện được: giữ đầu mã + đuôi phân biệt) —
  ô cột gọn, một dòng.
- Giá trị ĐẦY ĐỦ giữ nguyên cho audit lookup: click/copy trên ô ra số đầy đủ
  (house CopyCodeButton), tooltip/title mang số đầy đủ.
- Tìm kiếm audit bằng SỐ ĐẦY ĐỦ vẫn lọc đúng dòng (filter chạy trên mã gốc);
  Xuất XLSX vẫn mang số đầy đủ (kênh audit).

## Surfaces under test

1. **/finance/treasury bảng sổ quỹ** — `frontend/src/pages/TreasuryPositionPage.tsx`
   cột "Số phiếu" (`row.code` = voucherCode ?? ledgerReceiptCode ?? receiptCode ??
   physicalReference, `backend/src/services/treasury.service.ts`).
2. Helper rút gọn dùng chung — `frontend/src/lib/business-reference.ts`.
3. Không đụng: `ExpenseHistoryDetail` "Tham chiếu gốc" (detail = audit view, giữ số
  đầy đủ).

## Verify

- FE scoped vitest: ô hiện bản ngắn; title + copy value = số đầy đủ; search theo số
  đầy đủ vẫn ra dòng; export giữ số đầy đủ.
- tsc -b 0 lỗi.
