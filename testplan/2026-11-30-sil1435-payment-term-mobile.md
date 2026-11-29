# SIL-1435 (id 1908) — Retest QA #12799: cảnh báo hạn thanh toán phải đọc được trên MẶT THẺ mobile (390px)

Case ID: **CASE-SIL-1435-RETEST-12799** (dòng dõi đầy đủ:
`testplan/cases/case-SIL-1435-payment-term-mobile-card.md`, KB Ch.1 §1.4.3 +
SIL-1424 K2.45).

## Bối cảnh

QA fail #12799 (build 7f3c8512): ở 390px thẻ lô R3K-J3 KHÔNG hiện fact
'Hạn thanh toán', chuỗi lý do không có ở đâu trong trang mobile. Build
7f3c8512 **đứng trước** e301a1c4 (fix mặt thẻ) → nghi ngờ stale-build, nhưng
phải chứng minh fix render đúng TRÊN MẶT NÀY. Surface đã trace lại:
`/accounting/chot-debit` → `AccountingDebitClosePage.tsx` (829/847) →
`AccountingDebitRecords.tsx` (fact 'Hạn thanh toán' full-width trên mặt thẻ) →
`LedgerRecordList` (`article.ledger-record` ≤640px) — đúng bộ fact QA liệt kê
(Ngày, Hàng hóa & Cont, Thông số, Cước phải thu, Tổng thu, Tổng trả, Lợi nhuận,
Ghi chú & Đối soát + fold 'Chi tiết').

## Repro

1. Vai Kế toán mở /accounting/chot-debit, tìm lô R3K-J3 (RTAU2001055 · 20DC,
   nhà xe QA4B-NT01, Long Minh, 02/11/2026, carrier liên kết NCC đã bị xóa
   'CONG TY QA4B NHA THAU TEST').
2. Ở 390px: quan sát THẺ lô R3K-J3 (không mở fold 'Chi tiết').

## Actual (trước fix — build 7f3c8512)

Thẻ không có fact 'Hạn thanh toán'; lý do chỉ nằm trong bảng desktop ẩn
(`div.debit-board__wrap.ledger-desktop`, display:none ≤640px).

## Expected (AC — pin trong `AccountingDebitClosePage.sil1435-payment-term-mobile.test.tsx`)

- **(a)** Lý do + tên NCC đọc được TRÊN MẶT THẺ, không cần mở 'Chi tiết'
  (`/Chưa xác định hạn thanh toán/` + tên NCC, nguyên văn server reason).
- **(b)** Disclosure "Hướng dẫn khôi phục" có mặt, ĐÓNG mặc định, mở được bằng
  bàn phím (native `details`/`summary`, focusable, activation mở được).
- **(c)** Không bao giờ lộ mã nội bộ `(#\d+)` trong toàn pill (KB Ch.1 1.4.3) —
  cả phần desktop lẫn recovery guidance.
- **(d)** Tên NCC ≥ 40 ký tự ở cỡ caption 11–12px wrap trọn vẹn — pill không
  có ellipsis/overflow:hidden/nowrap/line-clamp (`.debit-carrier-warning` CSS).
- **(e)** Mở fold 'Chi tiết' KHÔNG lặp cảnh báo (fact Phương tiện tôn
  `hidePaymentTermWarning`).
- **(f)** Không có điều kiện cảnh báo → thẻ im lặng, không fact trống.
- **(g)** Pill desktop trong ô Phương tiện giữ nguyên hành vi (kèm luật mã nội bộ).

## Verification (2026-11-30)

- Pin chạy TRƯỚC mọi thay đổi code trên trunk: 6/6 GREEN
  (`qa/2026-11-30_sil1435_fe-pins-pre-code-run.txt`) → fix render đúng trên
  mặt QA test; fail #12799 là stale-build.
- Non-tautological mutation proof (`qa/2026-11-30_sil1435_fe-mutation-*.txt`,
  mutation KHÔNG được commit):
  - Mutation A — bỏ fact mặt thẻ trong `AccountingDebitRecords.tsx` → 4/6 RED
    (a, b, d, e fail; f, g xanh đúng kỳ vọng).
  - Mutation B — lật `hidePaymentTermWarning` trong fold context → 4/6 RED
    ('Found multiple elements with the role "status"', dedupe pin length 2).
- Restore → family green: 27 files / 171 tests
  (`qa/2026-11-30_sil1435_fe-green.txt`); `npx tsc -b` = 0 errors
  (`qa/2026-11-30_sil1435_tsc.txt`).
