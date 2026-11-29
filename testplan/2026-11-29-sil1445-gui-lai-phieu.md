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

## Round 2 — QA fail #12878 (2026-11-30): chứng minh fix đã ghì trên main, pin failing-first theo đúng repro QA

### Bối cảnh QA fail #12878 (stale build — chứng minh)
QA retest trên staging build `7f3c8512` và vẫn thấy 409 generic "Mã biên lai đã
tồn tại trong dữ liệu cũ và không thể phát lại an toàn. Vui lòng dùng mã biên
lai mới." ở cả 2 đường gửi. Build này LÀ commit `7f3c8512` (SIL-1418,
29/11 21:58:56 +0800) — tổ tiên của `003c85df` (29/11 23:50:25 +0800), cách
21 commit, precede fix 1h52m. Chuỗi thông điệp QA chụp chỉ tồn tại trong code
TRƯỚC `003c85df` (diff của chính commit đó thay đúng chuỗi này) → fail #12878
là quan sát trên build cũ, không phải regression trên HEAD. Round 2 pin hành
vi HEAD trên đúng 2 đường repro của QA + đường legacy, failing-first/mutation.

### Ca round-2 (pin a–e; fixture QA: mã QA-AUD/00863, khách #7, 17.863 ₫ rồi 20.000 ₫)
- **R2-a (replay, gửi lại y hệt)**: POST /payments/receive lần 2 với cùng
  khách + mã + số tiền (nhập lại tay) → HTTP 200 REPLAY, kết quả nêu phiếu
  CŨ (mã QA-AUD/00863 + ngày ghi nhận cũ), KHÔNG phát sinh phiếu thu thứ 2,
  KHÔNG phát sinh Sổ quỹ movement thứ 2 (đường insert không được chạy —
  `created` gate cả 2 call site).
- **R2-b (xung đột nội dung, cùng mã khác số tiền)**: gửi 20.000 ₫ dưới mã
  QA-AUD/00863 đã ghi 17.863 ₫ → 409 nêu phiếu cũ (mã, khách, số tiền, ngày)
  + "Đối chiếu với phiếu cũ" + "giữ nguyên mã đang có"; regex phủ định
  /dùng mã (biên lai )?mới/ trên mọi message string BE + FE = 0 match;
  không re-record (không insert).
- **R2-c (dữ liệu cũ)**: mã có trên sổ quỹ (ledger) nhưng không có
  paymentReceipts → 409 nêu bản ghi Sổ quỹ cũ (khách, tổng, ngày) + đối
  chiếu + giữ nguyên mã; không ghi nhận lại.
- **R2-d (FE dialog)**: trạng thái replayed phân biệt với trạng thái ghi
  nhận thường (kèm ngày); trạng thái xung đột hiện Đối chiếu với phiếu cũ;
  guidance hộp thoại ("Giữ nguyên mã và nội dung…") nhất quán với server
  (cùng giữ nguyên mã, không còn mâu thuẫn).
- **R2-e (identity determinism — seam nguy hiểm)**: 2 lần gửi lại với cùng
  business fields (customerId, mã, amount kể cả decimal string, date,
  allocations) phải cho CÙNG requestHash → replay khớp. Hash là business
  fields only: không key-order/timestamp/float-rounding entropy. Nếu không
  determinstic → sửa identity về business fields rồi pin lại.

### Bằng chứng
- Baseline HEAD: pin a–e xanh ngay (fix `003c85df` đã trên main) → chứng minh
  không-tautological bằng mutation có chủ đích (restore thông điệp generic cũ /
  hash non-deterministic / ungate treasury insert), quan sát RED, restore
  byte-identical, KHÔNG commit mutation. Output trong
  `qa/2026-11-30_sil1445_*.txt`.
- Gate: BE sil1445 + payment-receive-wire-contract + payment-allocation units;
  FE DebtDetailPage.payment family; `cd frontend && npx tsc -b` 0 lỗi;
  `cd backend && npx tsc --noEmit` 0 lỗi mới (6 pre-existing trên main).

### Kết quả round-2 (2026-11-30, bằng chứng trong qa/2026-11-30_sil1445_*.txt)
- Baseline HEAD (fix `003c85df` đã trên main): pin a–e xanh — BE 13/13
  (sil1445+wire-contract), FE payment 11/11. 1 pin e draft RED do test seam
  (hash lấy treasury từ resolved contract, không từ input fields) — sửa pin,
  coupling input→resolve→hash được pin end-to-end bởi R2-a.
- Non-tautological: mutation 5/5 RED rồi restore byte-identical —
  M1 old generic message (5 fail), M2 ungate treasury insert (2 fail),
  M3 hash nonce non-deterministic (2 fail), M4 FE replayed state (2 fail),
  M5 FE nuốt message 409 (3 fail). Không commit mutation.
- Stale-build: `7f3c8512` (29/11 21:58) là tổ tiên `003c85df` (29/11 23:50),
  cách 21 commit; câu QA chụp tồn tại 2 lần trong tree `7f3c8512`, 0 lần ở
  HEAD → fail #12878 là build cũ, không phải regression.
- Gate cuối: BE sil1445+wire+payment-allocation 47/47, FE payment 11/11,
  FE tsc 0 lỗi, BE tsc 6 lỗi pre-existing (0 lỗi mới, 0 trong file đổi).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "An error that names no way to recover" là HIGH trigger — message cũ vừa
  sai hướng dẫn (đổi mã = ghi nhận trùng) vừa không có đường thoát; message
  mới nêu rõ phiếu cũ + hành động đối chiếu + giữ nguyên mã.
- Trạng thái kết quả "chỉ rõ phiếu cũ": mã + ngày ghi nhận (hai fact đối
  chiếu được), copy nhất quán với toast `paymentResultMessage`.
