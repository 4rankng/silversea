# SIL-1438 (id 1911) — Sweep quyết định 'Kéo ngang' còn lại (chot-debit, timesheet, freight-rate-terms, shipments debit)

Case ID: TC-SIL1438-SWEEP (retirement pin app-wide + text-hint ranh giới) — xác minh + pin bổ sung.
Feature: styles/scroll-hint.css (đã xóa) + 4 adopter surfaces.

## Đặc tả (nguồn: thẻ SIL-1438; QA fail #12820 29/11 16:14 build 7f3c8512; ruling owner 29/11 SIL-1437)
- Quyết định per surface (description 'Owner dislikes the pattern app-wide'): XÓA chip 'Kéo ngang' + fade trên cả 4 surface; unadopt class .scroll-hint/.scroll-hint__lane; xóa @supports static-fallback bands; cập nhật pinning tests; GIỮ overflow riêng từng lane.
- QA fail #12820: chip còn 3/4 surface trên 7f3c8512 (board+rounds chot-debit, timesheet, shipments-debit@1440px) — kèm ghi chú rõ 'lane note ghi KHÔNG deploy, commit ea41f280 chưa lên build này'.

## Bounce analysis (ancestry)
- `git merge-base --is-ancestor ea41f280 7f3c8512` = FALSE → fail là stale build, đúng tự thừa nhận của QA.
- Quan sát 900px 'còn phần tử .shipment-debit-scroll-hint': ĐÚNG nhưng là text hint page-local ('Bảng cuộn ngang — dùng ← → hoặc vuốt để xem đủ cột.') — affordance KHÁC mà chính ticket note 'không thuộc phạm vi ticket này — không kiểm'; không phải chip/fade. Pin mới chốt ranh giới này.

## Xác minh (commit này)
- Retirement pin (styles/scroll-hint.styles.test.ts 4/4): sheet dùng chung chết + không import · 4 adopter + CrudTable không còn class · overflow từng lane giữ (debit-board wrap auto/clip + container-query 1087.98px · record-table wraps · settlement lane overflow+cap 240px) · MỚI: text hints giữ nguyên là text thuần ('Bảng cuộn ngang…'/'Cuộn ngang…'), KHÔNG BAO GIỜ mọc lại chữ 'Kéo ngang' (chốt quan sát 900px của QA).
- Family 92/92 (ShipmentDebitPage styles+page · AccountingDebitClosePage.sticky-rail · TimesheetGridPage + legend-chip · TimesheetGrid · DebitMergePage.styles) · tsc FE 0.

## Sửa stale-pin ngoại lai (ghi nhận trung thực, trong lúc chạy gate 1911)
- ShipmentDebitPage.test.tsx 'renders the 6 group headers' fail trên HEAD thuần (không phải diff của batch này): SIL-1413 data-governed ẩn cột all-empty khiến group header span=0 biến mất khi board rỗng — fixture cũ để trống (chiHo: [], noInvoice fees: []) + query trả items: []. Sửa FIXTURE (1 dòng phí chi hộ + 1 phí không hóa đơn + feed 1 row) khôi phục đúng ý định pin '6 group headers khi có dữ liệu' — không sửa assertion, không sửa product code.

## Not coverage
- UI DRIVEN rung 3 staging: lane không deploy — QA retest trên build chứa ea41f280: 4 bề mặt ở chiều rộng lane tràn ngang → hết chip/fade/.scroll-hint; chot-debit 1280+sidebar mở vẫn scroll/clip đúng SIL-1278; timesheet cuộn bình thường; band shipments-debit cuộn + cap 240px. Text hint 'Bảng cuộn ngang…' (nếu thấy ở 900px) là affordance giữ theo ticket note — không phải sót chip.
