# Case SIL-1435 — Cảnh báo hạn thanh toán lộ mã nội bộ "(#42)" + lý do phải hiện trên thẻ mobile

Ticket: SIL-1435 (id 1908) — SS29-007 R3K-J3 (Accounting Kiểm soát lô hàng, build 3668241e).
Matrix: KB Ch.1 §1.4.3 (mã kỹ thuật nội bộ — mã lô, mã chuyến, mã chứng từ, số thứ
tự — chỉ là khóa kỹ thuật, không bao giờ hiển thị) + SIL-1424 K2.45 (reason nêu tên
bản ghi, hướng dẫn khôi phục sau disclosure). Trạng thái matrix: **Đã có — cần kiểm tra lại**.

## Repro (QA 29/11 — R3K-J3, build 3668241e)

1. Vai Kế toán mở /accounting/chot-debit, tìm lô R3K-J3 (RTAU2001055 20'DC, nhà xe
   QA4B-NT01, Long Minh, 02/11/2026).
2. Xem cảnh báo "Chưa xác định hạn thanh toán" trên dòng R3K-J3 (bảng desktop).
3. Ở 390px/360px: mở thẻ lô R3K-J3.

## Actual (QA)

- Desktop: pill nêu `("CONG TY QA4B NHA THAU TEST" (#42))` — số thứ tự nội bộ lọt
  view thao tác; cột hẹp 101px → cảnh báo 8 dòng (136px), chữ 11px.
- Mobile: thẻ lô R3K-J3 KHÔNG hiện cảnh báo — nó nằm trong bảng desktop ẩn
  (`div.debit-board__wrap.ledger-desktop`, display:none); nếu hiển thị sẽ wrap
  174px / 4,2 dòng (390px), 159px / 5,2 dòng (360px), chữ 11px.

## Phân loại (bounce-check)

- `( #42 )` + disclosure "Hướng dẫn khôi phục" + wrap pill: đã fix tại c7b0bd21
  (SIL-1424, 21:36) — **KHÔNG có trong build 3668241e (21:10)** → stale-build
  bounce cho phần desktop; không viết lại fix.
- Gap THẬT còn lại: lý do không hiện trên mặt thẻ mobile (nằm trong fold 'Chi tiết'
  của fact Phương tiện, không phải mặt thẻ).

## Expected (AC)

- Reason + tên NCC hiển thị TRỰC TIẾP trên mặt thẻ mobile (không cần mở 'Chi tiết'),
  nguyên văn server reason; không bao giờ mang `(#`.
- Hướng dẫn khôi phục đứng sau disclosure "Hướng dẫn khôi phục" (cùng anatomy pill
  desktop) — không chiếm dòng cảnh báo chính.
- Cảnh báo không lặp: face mang cảnh báo thì fact Phương tiện (fold) không mang lần 2.
- Tên NCC dài (≥ 40 ký tự) ở cỡ chữ caption 11–12px: wrap trọn vẹn, không cắt chữ,
  không tràn ngang (overflow-wrap theo house law).
- Không có cảnh báo → thẻ im lặng (không fact trống).

## Surfaces under test

1. `frontend/src/pages/accounting/DebitCarrierWarning.tsx` — pill dùng chung
   (reason + disclosure) cho cả bảng desktop lẫn thẻ mobile.
2. `frontend/src/pages/accounting/AccountingDebitRecords.tsx` — face fact
   'Hạn thanh toán' full-width + suppress pill trong fact Phương tiện (fold).
3. `frontend/src/pages/accounting/AccountingDebitClosePage.columns.tsx` — ô Phương
   tiện dùng pill chung, tôn context flag ẩn pill ở card mode.
4. BE message law giữ nguyên từ SIL-1424 (`carrier-payment-term.service.ts`).

## Verify

- FE scoped vitest: 6 pin (face không cần mở fold · disclosure · không lặp · tên
  dài ≥ 40 ký tự wrap + anti-clip · không cảnh báo thì im · desktop giữ pill).
- tsc -b FE 0 lỗi.
