# SIL-1453 (id 1927) — Máy chủ nhận số tiền 1.000.000.000.000 ₫ khi khai chi phí, vượt trần 12 chữ số

- **Case ID:** REG-SIL-1453 (QA13 round, qa13-02-evidence.png)

## Reproduction (QA, staging build a795bca4, vai Ops hoangnh)

1. POST /api/ops/expenses với amount = 1000000000000 (số) → thực tế 201 (khoản chi 381, 382, 385, 387).
2. POST /api/ops/expenses với amount = "1000000000000" (chuỗi) → thực tế 201.
3. PATCH /api/ops/expenses/:id sửa amount thành 1000000000000 → thực tế 200, đã lưu "1000000000000".

## Rule (KB §2.5.1 V05)

Số tiền tối đa 12 chữ số (không vượt 999.999.999.999 ₫), chặn cả khi nhập và khi lưu.

## Expected

- Máy chủ trả 400/422 ở cả POST (số lẫn chuỗi) và PATCH; không tạo và không lưu bản ghi nào.
- Ô nhập tiền trên form khai chi phí / sửa khoản chi chặn 13 chữ số tại chỗ (thông báo nêu đúng trần 999.999.999.999 ₫, [Lưu] khóa).

## Fix

- BE: `parseOpsMoney` trần 999.999.999.999 (BigInt, số lẫn chuỗi) cho create + patch; `receivableForCost` (Thực-thu override) cùng trần — commit `4b7ffa7a`.
- FE create form: `AMOUNT_MAX` + inline error + [Lưu] khóa (QA 28/11 F-A) — commit `4b7ffa7a`.
- FE edit modal: cùng một luật tiền với form tạo (hằng dùng chung, hết bản thông báo lỗi 15 chữ số còn sót) — commit kế tiếp.

## Regression pin

- `backend/src/tests/unit/ops-expense-money.test.ts` (parseOpsMoney 1e12 số + chuỗi + 1e15 → throw).
- `frontend/src/features/ops/OpsExpenseFormModal.sil1059.test.tsx` (F-A: 13 chữ số → lỗi trần + [Lưu] khóa, cả form tạo lẫn form sửa).
