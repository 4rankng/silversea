# SIL-1391 (id 1778) — /ops/orders: placeholder ô Tìm kiếm bị cắt @1440 (regression case)

Case ID: TC-SIL1391-01 (ô Tìm kiếm @1440px) — có fix.
Feature: /ops/orders — OpsOrdersPage dùng shared ListFilterBar (`search.placeholder = 'Bill/Booking · Khách hàng · Số cont'`).

## Đặc tả (nguồn: thẻ SIL-1391, ảnh ann-ops-orders-placeholder.png + ops-orders-1440.png; số đo trình duyệt)
- Trước fix: placeholder hiện 'Bill/Booking · Khách hàng · Số c…' — thiếu chữ 'ont'. Đo: placeholder 203px, chỗ hiển thị 154px (thiếu 49px); ô search rộng 238px @ x=288,y=153; build 134baa67, vai Ops (hoangnh), 1440×900.
- Mong đợi (ticket): placeholder hiển đầy đủ, HOẶC rút ngắn gợi ý, HOẶC nới rộng ô.
- Cùng loại SIL-1383 (Done — /shipments-debit, thiếu 16px, cure bằng modifier --search floor 260px); /ops/orders vẫn bị.

## Nguyên nhân (chẩn đoán 29/11)
Bar là `.filter-bar--card { width: fit-content }` (SIL-1309 — strip gọn theo nội dung) nên flex-grow không có free space để phân phối: ô search đứng nguyên ở flex-basis 240px của family (`FilterBar.css` `.filter-bar__search-cell` min-width 240px, max-width 300px) → shell 238px, text area ~154px < 203px placeholder.

## Fix (commit này)
- Chọn phương án NỚI RỘNG Ô (precedent SIL-1383 + doctrine SIL-1253 'control đủ rộng hiển thị trọn placeholder' — không rút ngắn copy).
- `OpsOrdersPage.css` — floor page-scoped `@media (min-width: 768px)`: `.ops-orders .filter-bar > .filter-bar__search, .ops-orders .filter-bar .filter-bar__search-cell { flex-basis: 300px; min-width: 300px }`. Số liệu: shell cần ≥287px (203px text + 84px overhead đã đo trên shell 238px) → 300px = đúng max-width cap của family, text area ~216px > 203px.
- ≤767px giữ nguyên hợp đồng SIL-1376 (phone yield floor 140px @≤480 — 'both complete inputs fit one line'); ≥768px luôn chứa được search 300 + date trên một baseline.

## Automated pins (commit này)
- `OpsOrdersPage.sil1391-search-floor.styles.test.ts` — pin: desktop block min-width/flex-basis 300px (≥287 cần), page-scoped `.ops-orders`, placeholder trong OpsOrdersPage.tsx giữ nguyên chuỗi đầy đủ 'Bill/Booking · Khách hàng · Số cont'.
- Kế cận re-run: OpsOrdersPage family (sil1376/sil1377/styles) + FilterBar family (shared law untouched).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Trigger 'Truncated content with no way to the full value' (#9) với placeholder cắt — SIL-1253 doctrine: không truncate placeholder, control đủ rộng hiển thị trọn ('Gõ chọn hoặc nhập hãng tàu' precedent).
- Không sửa shared FilterBar law (max-width 300px family cap giữ) — page-scoped floor, đúng kỷ luật 'một pattern, một implementation' + không override shared band ngoài phạm vi ticket.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN 1440px trên build mới): thuộc QA trên build staging — lane không deploy.
- Band 481–767px: giữ shared floor 200px (placeholder có thể cắt ở tablet-portrait — ticket repro là 1440; nếu owner muốn trọn mọi band → ticket riêng, tránh phá hợp đồng SIL-1376 stacking).
