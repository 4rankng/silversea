# SIL-1452 — Chi phí Ops: mã BILL/Booking không đè sang cột CONT (expand, không bleed)

## Case ID
SIL-1452 (QA 30/11 wave; build a795bca4; vai Kế toán hoapt; /advances → tab Chi phí Ops; 1920×1080).

## Reproduction
1. Đăng nhập Kế toán (hoapt), mở /advances → tab Chi phí Ops.
2. 3 dòng đầu: cột BILL/BOOKING hiện 'QA-FULL-1129-S4-V33-0' rồi số cont đè lên nhau.

## Actual (a795bca4)
Ô BILL/BOOKING scrollWidth 216px vs clientWidth 160px (3/3 dòng đầu); chữ tràn VISIBLE
đè lên số container 'QASB0127376' ở cột CONT — hai chuỗi dính/đè nhau. Cơ chế: fixed
track 160px + `white-space: nowrap` không có overflow rule → token unbounded tràn.

## Expected
Mã BILL/Booking hiển thị trọn vẹn trong ô của mình, không đè sang CONT (AC: nới cột,
hoặc cắt có '...' + tooltip).

## Fix (lớp cơ chế — đã chung với SIL-1442, commit 655cc29a)
`ops-accountant-tab.css`: auto layout + min-width floors — ô BILL nowrap, track GROW theo
mã rộng nhất (§4 expand, ruling 29/11). Chọn "nới cột" theo AC; KHÔNG chọn phương án
ellipsis+tooltip vì design law §4 cấm ellipsis trên data cell. Comment P2-04 ("160px
admits the widest measured code") được sửa: claim cũ sai với mã unbounded.

## Regression pins
- `OpsAccountantTab.styles.test.ts` — 'SIL-1452 — the BILL/Booking code expands inside
  its own cell, never bleeding over CONT' (nowrap + không clip + keep-together pair +
  floor 160px đủ cho token QA phổ biến).
- `table-no-truncation.styles.test.ts` — case 'ops-cost BILL/Booking codes expand to content'.

## Verification
- `cd frontend && pnpm vitest run src/features/ops/OpsAccountantTab.styles.test.ts src/styles/table-no-truncation.styles.test.ts` — pass (trừ 1 đỏ có sẵn của pin deposit-tracker, thuộc SIL-1456).
- `cd frontend && npx tsc -b` — 0 errors.
- Rung 1 (CODE-READ) + contract pins; rung 3 (đo 2 ô không đè nhau với mã 26 ký tự) thuộc QA retest.
