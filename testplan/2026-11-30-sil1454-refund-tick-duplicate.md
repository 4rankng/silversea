# SIL-1454 (id 1928) — Hoàn cược đúp khi gửi đồng thời 2 yêu cầu hoàn cược khác mã chống trùng

- **Case ID:** REG-SIL-1454 (QA13 round, qa13-03-evidence.png)

## Reproduction (QA, staging build a795bca4, vai Kế toán hoapt)

1. Tạo khoản cược 40.000 ₫ (bill QA1303001, lô 1928).
2. Gửi đồng thời 2 yêu cầu POST /api/accounting/deposits/51/refund, mỗi yêu cầu hoàn 15.001 ₫, khác nhau ở header Idempotency-Key.
3. Đọc lại khoản cược qua danh sách cược.

## Rule (KB §2.5.1 V12)

Hai yêu cầu hoàn cược cùng một dòng gửi đồng thời thì chỉ một được ghi nhận — chống ghi trùng; máy chủ khóa giao dịch khi ghi hoàn cược.

## Expected

- Tối đa 1 yêu cầu thành công; yêu cầu còn lại bị từ chối (409), không hoàn đúp, không bút toán thứ hai.

## Fix (commit 4b7ffa7a)

- `markDepositRefunded`: khóa dòng tracker FOR UPDATE (2 tick đồng thời serialize); đọc tranche vừa post của tick trước DƯỚI khóa; `assertNotDuplicateRefundTick` — tranche trùng số tiền trong cửa sổ 10s kể từ lần post gần nhất (double-click/double-retry với Idempotency-Key mới) → 409 TRƯỚC khi ghi bất kỳ bút toán nào. `runIdempotent` rethrow lỗi này nguyên trạng về HTTP.
- Tick hợp lệ lệch số tiền hoặc cách nhau ngoài cửa sổ vẫn ghi nhận (đợt trả góp — resolveRefundTick giữ nguyên luật partial).

## Regression pin

- `backend/src/tests/unit/deposit-refund-duplicate-tick.test.ts` (logic guard: trong/coài cửa sổ, lệch số tiền, tick đầu).
- `backend/src/tests/unit/deposit-refund-partial.test.ts` (luật resolveRefundTick).
- `backend/src/tests/unit/deposit-refund-tick-guard-wiring.test.ts` (kim wiring: FOR UPDATE + guard nạp tranche dưới khóa + guard chạy trước mọi post — refactor không được làm rơi).
