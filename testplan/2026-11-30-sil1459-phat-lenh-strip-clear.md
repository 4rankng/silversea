# SIL-1459 — /dispatch-detail: dải "Vẫn phát lệnh?" biến mất sau khi phát lệnh thành công

## Case ID
SIL-1459 (QA13-09 wave; build 4b7ffa7a; vai Điều vận dungnv; lô lẻ QA-C9-1130-C).

## Reproduction
1. Đăng nhập Điều vận (dungnv), mở /dispatch-detail — lô lẻ chưa có biển số xe nhà xe ngoài.
2. Bấm Phát lệnh → hộp xác nhận "Vẫn phát lệnh?" (PLATE_DEFERRED_CONFIRM) + dải đỏ
   "Phát lệnh chưa có biển số xe nhà xe ngoài — … Vẫn phát lệnh?" (nút "Vẫn lưu?" / "Hủy")
   cùng hiện (double-arm).
3. Bấm Xác nhận → phát lệnh thành công (toast "Đã phát lệnh cho tài xế — tự phát thêm
   1 lô ghép cùng xe (QA-C9-1130-D)", chuyến 882 tạo).

## Actual (4b7ffa7a)
Dải đỏ vẫn hiện ở đầu bảng dù lệnh đã phát thành công — `localWeightWarning` (grid state)
chỉ được clear khi bấm "Vẫn lưu?" hay "Hủy", KHÔNG bao giờ trên success path; dialog-confirm
retry đi qua `handleQuickIssueOrder` → success mà không đụng tới state này.

## Expected
Sau khi phát lệnh thành công, dải xác nhận biến mất (cùng mọi soft-confirm của hành động đã resolve).

## Fix
`DetailedPlanGrid.tsx`: `localWeightWarning` mang `kind: 'issue' | 'save'`;
`handleQuickIssueOrder` success branch clear strip kind `'issue'` (kind-scoped —
strip của save flow (phân loại) giữ nguyên). Strip arm khi soft-409 mang `kind: 'issue'`,
scheduleInlineConfirm mang `kind: 'save'`.

## Regression test
`DetailedPlanGrid.test.tsx` — describe "SIL-1459 issue soft-confirm strip lifecycle":
mock `onIssueOrder` rejectOnce(PLATE_DEFERRED_CONFIRM) → resolve; click Phát lệnh →
dải + dialog hiện; click Xác nhận → assert dải ("Vẫn lưu?") biến mất sau success.

## Verification
- `cd frontend && pnpm vitest run src/features/dispatch/detailed-plan/DetailedPlanGrid.test.tsx` — pass.
- `cd frontend && npx tsc -b` — 0 errors.
- Rung 1 (CODE-READ) + behavior test; UI DRIVEN thuộc QA retest đúng repro.
- Ngoài phạm vi: nhãn nút "Vẫn lưu?" trên dải PHÁT LỆNH (copy không khớp hành động —
  QA mô tả trong ticket) — không đổi vì AC chỉ yêu cầu dải biến mất; ghi nhận để mở ticket riêng nếu owner muốn.
