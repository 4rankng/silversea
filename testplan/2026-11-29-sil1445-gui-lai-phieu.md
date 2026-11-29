# SIL-1445 (id 1918) — Gửi lại phiếu vừa ghi nhận bị báo "dữ liệu cũ"

## Root cause
Lập Phiếu → Ghi nhận đi qua `requestPaymentReceiptGovernance` (auto-apply).
Mỗi lần mở lại hộp thoại sinh một Idempotency-Key mới nên resubmit chạy nhánh
`create`, mà pre-check của nó:
1. `getLegacyReceiptConflict` = true với BẤT KỲ ledger row mang receiptId —
   kể cả row HIỆN ĐẠI do lần ghi nhận trước sinh ra → 409 "Mã biên lai đã
   tồn tại trong dữ liệu cũ … Vui lòng dùng mã biên lai mới." (đúng câu QA
   chụp) — trong khi chính hướng dẫn của hộp thoại yêu cầu GIỮ NGUYÊN mã khi
   gửi lại; đổi mã sẽ ghi nhận thu tiền lần 2.
2. Ngay cả khi qua được (1), `existingReceipt` cũng throw "Mã biên lai đã
   tồn tại." — không có nhánh replay, dù `createOrReplayPaymentReceiptTx`
   đã có replay idempotent (requestHash) ở tầng apply.

## Fix (AC: nhận diện phiếu giống hệt → trả kết quả đã ghi nhận + chỉ rõ phiếu cũ; nội dung khác → giải thích + đối chiếu; KHÔNG hướng dẫn tạo mã mới)
- `requestPaymentReceiptGovernance`: admission đảo thứ tự — paymentReceipts
  trước. Giống hệt (customerId + requestHash) → FALL THROUGH: apply replay
  idempotent (`created: false`), response trả kết quả của phiếu CŨ (id, mã,
  createdAt) với `replayed: true` + HTTP 200. Nội dung khác → 409 nêu phiếu
  cũ (mã, khách, số tiền, ngày) + "Đối chiếu với phiếu cũ" + "giữ nguyên mã
  đang có". Không còn nhánh nào nhắc "mã mới".
- Dữ liệu cũ (ledger/allocation không có paymentReceipts): 409 nêu sổ quỹ
  cũ (khách, tổng, ngày — `getLegacyReceiptSummary`) + "không ghi nhận lại
  để tránh trùng thu — đối chiếu phiếu cũ … giữ nguyên mã đang có".
- Chống ghi trùng khi replay: `insertTreasuryMovement` chỉ chạy khi
  `persisted.created`/`result.created` (cả hai đường: apply governance +
  `recordPaymentReceiptTx` direct) — replay không sinh thêm Sổ quỹ movement.
- Route `/payments/receive`: `replayed = idempotentReplay || applyReplayed`
  (applicationResult mang `created`) → 200 + copy "đã được ghi nhận trước đó".
- Hộp thoại DebtDetailPage: trạng thái kết quả nêu "Phiếu thu <mã> đã được
  ghi nhận trước đó (ngày …)" khi replayed (chỉ rõ phiếu cũ); nhánh thường
  giữ nguyên copy cũ. Toast đã dùng `paymentResultMessage(result, replayed)`.

## Verification
- BE sil1445-payment-receipt-replay 3/3: identity (customer+hash), message
  contract (tên phiếu cũ, "Đối chiếu", "giữ nguyên mã", regex phủ định
  /mã (biên lai )?mới/ trên mọi message). payment-receive-wire-contract 2/2
  (hợp đồng wire-result giữ nguyên literal). payment-allocation
  document/billing authority + statement-period-summary: 42/42 tổng scoped.
- FE DebtDetailPage.payment 9/9 (kèm test mới: resubmit → "đã được ghi nhận
  trước đó (ngày 29/11/2026)" + mã QA-AUD/00862 hiện diện); filters +
  ledger-sort 7/7. BE tsc: 0 lỗi trong file của change. FE tsc: 0 lỗi trong
  file của change.
- QA retest (sau deploy): ghi nhận QA-AUD/00862 → mở lại Lập Phiếu, gửi
  cùng mã + số tiền + khách → kết quả "đã ghi nhận trước đó" chỉ phiếu cũ,
  KHÔNG sinh giao dịch/Sổ quỹ thứ 2, KHÔNG gợi ý mã mới; gửi cùng mã khác
  số tiền → 409 giải thích + đối chiếu.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "An error that names no way to recover" là HIGH trigger — message cũ vừa
  sai hướng dẫn (đổi mã = ghi nhận trùng) vừa không có đường thoát; message
  mới nêu rõ phiếu cũ + hành động đối chiếu + giữ nguyên mã.
- Trạng thái kết quả "chỉ rõ phiếu cũ": mã + ngày ghi nhận (hai fact đối
  chiếu được), copy nhất quán với toast `paymentResultMessage`.
