# SIL-1377 (id 1744) — UX-13: nền row Ops, màu status, mật độ (GIỮ NỀN TRẮNG qua mọi trạng thái)

Case ID: TC-SIL1377-02 (retest QA R2 29/11 — mật độ còn FAIL + ruling màu status) — có fix.
Feature: /ops/orders (Ops → Kế hoạch làm hàng) — row grid 1280/1440, Cont disclosure, opsStatus token.

## Đặc tả (nguồn: thẻ SIL-1377 + QA fail R2 29/11 trên build 134baa67 + ruling comment 12109)
- Nền row TRẮNG qua mọi trạng thái (normal/hover/focus/selection/pinned) — Folio 4.131/8.045; hover chỉ đậm đường viền dưới, không wash; dấu ghim do nút pin (aria-pressed) ghi.
- Status = TEXT màu dùng token đúng: **IN_TRANSIT #00361B (var(--accent-ink) — token RESERVED, ruling comment 12109 + QA R2: "nên giữ #00361B, không đổi sang teal"** — bản sửa sang --info trước đó là đọc sai ruling); READY teal var(--info) #2E675E; COMPLETED var(--ok) #155B39 (trạng thái đích); nhãn chữ phân biệt trạng thái (4.134) — không tô cả row (10.207).
- Mật độ: row 40–52px cho 1/2/5 cont (chuẩn KB 4.128); ô Cont = 1 dòng tóm tắt + disclosure — mọi ID vẫn truy cập được (KB 10.207, không cắt cụt).
- Ruling kèm theo: 16px INPUT/44px TARGET bãi bỏ — không dùng làm tiêu chí; mobile mật độ 11px/12px hợp lệ.

## Hiện trạng main trước commit này (54856a5b đã land + SIL-1376)
- Nền row trắng qua mọi trạng thái ✓ (warn tint 7%/12% + hover wash đã bỏ — QA R2 cũng xác nhận PASS trên build cũ hơn).
- Density: td padding 3px 12px + viền dưới 1px → row đồng đều 51px (44 pin + 6 + 1) cho mọi cont-count; ô Cont là "N cont" + disclosure `<button aria-expanded>` liệt kê đủ số container (SIL-1376 — hết wrap 111px).
- Sai lệch còn lại theo ruling: opsStatus IN_TRANSIT đang trỏ `var(--info)` (teal — đúng phần "Đã sửa" cũ nhưng bị ruling 12109 phủ quyết) và styles-test ghim đúng chữ đọc-sai đó.

## Fix (commit này)
- `opsStatus.ts`: IN_TRANSIT → `var(--accent-ink, #00361B)` (token reserved) + comment luật ruling; READY/COMPLETED giữ token đo được (#2E675E / #155B39).
- `OpsOrdersPage.sil1377-row-surface.styles.test.ts`: lật pin palette theo ruling (IN_TRANSIT reserved; cấm quay lại --info), sửa header comment; các pin trắng/density giữ nguyên.

## Automated pins (commit này)
- Pin ruling: `IN_TRANSIT: var(--accent-ink, #00361B)` và NOT `IN_TRANSIT … var(--info` (chống đọc-sai tái diễn).
- Pin giữ từ 54856a5b: row + is-pinned = var(--surface); không warn tint / hover fill; viền dưới var(--line); focus-visible outline 2px; td padding 3px 12px (thắng .tt-table 10px 12px); ops-cont-set hiện diện (1 dòng + disclosure).
- Kế cận re-run: OpsOrdersPage.sil1377 + OpsOverviewPage + OpsOrdersPage + sil1391: 43/43 pass · FE tsc -b 0 lỗi phạm vi.

## Verify bằng đo thật trước đó (54856a5b, playwright dev local, 471 lô)
- rowH 51–51 @1280 và @1440 (40–52 ✓, mọi cont-count); bg rgb(255,255,255); viền dưới #C8D2CC; nhãn chữ đủ 6 trạng thái; mỗi ID truy cập qua disclosure.
- Sau commit này: in-transit đổi về #00361B (token reserved) — QA retest trên build mới của orchestrator (lane KHÔNG deploy).

## Not covered bởi hồ sơ này
- Wallet surface hierarchy + mobile card 390px (retest-005 bổ sung) — KHÔNG thuộc brief ticket này (nằm trên nhánh fix/ss29-qa-005 chưa merge, orchestrator xử lý); ruling 44px/16px bãi bỏ cũng hủy yêu cầu finger-target ≥44px của retest 005.
- Tô cả row theo trạng thái — đề xuất thiết kế, QA R2 ghi nhận "không làm".
