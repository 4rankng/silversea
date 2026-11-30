# SIL-1442 — Chi phí Ops: mã SỐ HĐ hiển thị trọn vẹn trên 1 dòng (expand, không cắt)

## Case ID
SIL-1442 (QA-R29 wave; BUG-09; builds 7f3c8512 → a795bca4 → 4b7ffa7a; vai Kế toán hoapt;
/advances → tab Chi phí Ops; 1920×1080 và 1440×900).

## Reproduction
1. Đăng nhập Kế toán (hoapt), mở /advances → tab Chi phí Ops.
2. Cột SỐ HĐ: chuỗi mã dài (QA-R29-3ROW-EDITED, QA-FULL-1129-S2-INV5C-2356, …).

## Actual (sau fix 1 — FAIL lần 2)
c3913c91 nới track 126→184px: mã 'QA-R29-3ROW-EDITED' hết cắt, NHƯNG 7/104 dòng vẫn cắt
cùng cơ chế (white-space nowrap + overflow hidden/scroll + textOverflow clip, không title):
'QA-FULL-1129-S2-INV5C-2356' cần 214px > ô 184px. Bump width cố định KHÔNG BAO GIỜ
đủ cho mã độ dài unbounded (lý do FAIL lần trước — đọc comment QA fail 30/11 01:52).

## Expected (BUG-09)
Mã SỐ HĐ hiển thị trọn vẹn trên 1 dòng ở MỌI độ dài — không cắt, không scroll trong ô.

## Fix (lớp cơ chế — design law §4 expand, owner 29/11)
`ops-accountant-tab.css`: `.ops-wallet__table` chuyển `table-layout: auto`; 13 px track
(SIL-921) thành MIN-WIDTH floor (giữ nguyên số đo SIL-895/921); ô SỐ HĐ bỏ
`overflow-x/y` (per-cell scroll) — nowrap, column size to content; board scroll
qua `.ops-wallet__scroll` (đã có sẵn). Cùng cơ chế sửa luôn SIL-1452 (BILL bleed
sang CONT) — xem testplan 2026-11-30-sil1452-bill-no-bleed.md.

## Supersession
- c3913c91 (fixed 184px bump) FAIL — replaced by expand-to-content.
- Per-cell `overflow-x: auto` (BUG-09 "horizontal scrolling when needed") bị §4 no-truncate
  + AC "trọn vẹn trên 1 dòng" đè: không cuộn trong ô; cuộn ở cấp BOARD (token-table pattern).

## Regression pins
- `OpsAccountantTab.styles.test.ts`: tracks = min-width floors + `table-layout: auto` +
  ô SỐ HĐ nowrap không overflow/text-overflow.
- `table-no-truncation.styles.test.ts`: case "ops-cost invoice codes expand to content".

## Verification
- `cd frontend && pnpm vitest run src/features/ops/OpsAccountantTab.styles.test.ts` — pass.
- `cd frontend && npx tsc -b` — 0 errors.
- Rung 1 (CODE-READ) + contract pins; UI DRIVEN (đo scrollWidth == clientWidth) thuộc QA retest.
