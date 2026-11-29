# Case SIL-1438 — Sweep 'Kéo ngang': gỡ nốt overlay cuộn ngang trên 4 surface còn lại

Ticket: SIL-1438 (id 1911) — follow-up owner ruling 29/11 (SIL-1437 đã gỡ
/Kế hoạch điều động + /Kế hoạch chi tiết). Owner không thích pattern này toàn
app → QUYẾT ĐỊNH: **XÓA trên tất cả surface còn lại** (chip là presentation-only,
overflow của từng lane giữ nguyên).

## Repro

1. /accounting/chot-debit, /timesheet, /config/freight-rate-terms,
   /shipments-debit (band quyết toán): mở ở chiều rộng lane tràn ngang.
2. Quan sát fade + chip 'Kéo ngang' ở mép phải lane (styles/scroll-hint.css).

## Actual (trước sweep)

- board.tsx + rounds.tsx (.debit-board__wrap), TimesheetGridPage
  (.record-table-wrap), DebitLotSettlementSummary (.debit-settlement-band__lane)
  đều adopt `.scroll-hint` / `.scroll-hint__lane`; freight-rate-terms bind qua
  cấu trúc CrudTable trong styles/scroll-hint.css.

## Expected (AC)

- Hết chip 'Kéo ngang' + fade trên cả 4 surface; không còn class dùng chung
  `.scroll-hint` / `.scroll-hint__lane` anywhere.
- styles/scroll-hint.css + import index.css + các @supports static-fallback
  band chết theo adopter cuối cùng.
- Mỗi lane GIỮ NGUYÊN overflow riêng: debit wrap (auto < 1184px, clip ≥ 1184px,
  container-query SIL-1278 trên .debit-board__hint-host), record-table-wrap
  (styles/record-table.css), settlement lane (overflow auto + cap 240px).
- Pin cập nhật: styles/scroll-hint.styles.test.ts (retirement pin),
  ShipmentDebitPage.styles.test.ts + ShipmentDebitPage.test.tsx (band không
  adopt, lane giữ overflow), AccountingDebitClosePage.sticky-rail.styles.test.ts
  (container selector).

## Out of scope

- Text hint page-local ('Bảng cuộn ngang…', 'Cuộn ngang để xem thêm') — khác
  affordance, giữ nguyên.
- /dispatch + /dispatch-detail — đã xong ở SIL-1437.

## Verify

- FE scoped vitest: retirement pin 3/3 + settlement band pins + sticky-rail +
  accounting family + timesheet family xanh · `tsc -b` FE 0 lỗi.
