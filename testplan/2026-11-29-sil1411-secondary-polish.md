# SIL-1411 (id 1811) — B7: secondary polish wave (10 mun nho)

Case ID: TC-SIL1411-01..10 — surfaces 1–6, 8–10 có fix; surfaces 5b + 7 verify-only.
Feature: /shipments-detail, /expenses, /advances?view=settlements, /advances, /ops/orders, /accounting/phoi-phieu, /accounting/chot-debit, /shipments-debit, /my-trips, /config/routes, /dispatch-detail, topbar badge.

## Đặc tả (nguồn: thẻ SIL-1411, report Silversea Staging Build2 = build 134baa67)
1. Left-edge half-pill row clipping (/shipments, /shipments-detail, /expenses, /advances?view=settlements).
2. /ops/orders '1.000.000' chữ đen như prefilled.
3. /advances header thừa + ?view=settlements clip phải.
4. /accounting/phoi-phieu mixed header casing.
5. /accounting/chot-debit nút thừa + sidebar overflow.
6. /shipments-debit cột trống + search cắt.
7. /my-trips badge 99+ cắt + chuyến 22/01/2027 lọt vào Tháng 11/2026.
8. /config/routes KHOANG CACH clip (R7).
9. /dispatch-detail kéo ngang để dòng 6.
Fix yêu cầu: pl-2 table inset · muted placeholder · flex-1 min-w-0 overflow-x-auto tables · API date filter Tháng 11/2026 · top-1 clearance badge.

## Triage (build 134baa67 → HEAD, chẩn đoán 29/11)
- Surface 1 /shipments: ĐÃ có pl-2 từ QA 28/11 T8 (ShipmentsPage.css `.cus-dashboard-viewport`, pin ShipmentsPage.test.tsx) — verify xanh, giữ nguyên.
- Surface 7 chuyến 22/01/2027 lọt Tháng 11/2026: ĐÃ có trên main — SIL-1320/1346 (server month scope `?month=&year=` + key `historyAt` chain + FE belt filter). Verify xanh: BE driver-journey-board-month-scope 4/4 (pin '22/01/2027 fail'), FE DriverTripsPage 59/59 (out-of-month pin).
- Surface 5b chot-debit sidebar overflow: ĐÃ phòng từ HEAD bởi regime SIL-1278 (`.debit-board__wrap` container-query scroll lane keyed theo bề rộng THẬT của wrap — pinned `AccountingDebitClosePage.sticky-rail.styles.test.ts` 'sidebar-squeezed content re-opens the lane'); đo geometry: min track 938+56+32 = 1026px, gutter/clip bands khép kín. Verify xanh — không đổi code.
- Surface 7 badge + surfaces 1 (3 phần còn lại), 2, 3, 4, 5a, 6, 8, 9, 10: có fix trong commit này.

## Fix (commit này)
- Surface 1 (half-pill): /shipments-detail + /expenses mang pl-2 inset `padding-inline-start: 8px` tại clip wrapper (tiền lệ `.cus-dashboard-viewport`; shared StatusStrip giữ nguyên `left: 0` — dời clip edge, không sửa primitive). /advances?view=settlements: bỏ `overflow: 'hidden'` inline trên `.as-grid-row` + `overflow: hidden` CSS trên `.as-mcard` (subpixel clip cạnh strip).
- Surface 2 (/ops/orders): DEFAULT_FEE_AMOUNT là PLACEHOLDER muted — ô chưa chạm hiển '1.000.000' hint qua cơ chế placeholder sẵn có của NumberField (ink-3 ≈ 5.66:1, luật §2), KHÔNG lưu value (SIL-1370 doctrine: default không bao giờ là dữ liệu); chạm → chữ data thường; hint '0' sau khi xóa giữ (SIL-1059 §10.6.3). Typed-default = data (pin). NumberField dùng chung KHÔNG đổi (grep các caller).
- Surface 3 (/advances): (a) xóa h2 lặp nhãn tab (luật 'one page heading' 29/09); region `aria-label` neo lại nhãn view; (b) clip phải = band switch grid/cards đổi sang `@container (max-width: 1100px)` trên `.as-panel` (`container-type: inline-size`) — đúng luật band 'records before compression' (cũ: viewport 1100 → grid render vào panel < 1026px min-fit → row clip ăn track phải); cosmetic giữ `@media`. KHÔNG thêm scroll wrapper nội bộ (hợp đồng head-pin theo app-body giữ).
- Surface 4 (/accounting/phoi-phieu): một giọng casing trong band thead — `.ppc-board thead .column-mini-filter__trigger { text-transform: uppercase }` (join luật uppercase dùng chung; heading trang vẫn sentence case).
- Surface 5 (/accounting/chot-debit): xóa nút 'Đối soát' trùng đích xác ('Xác nhận đối soát' là confirm duy nhất — luật bulk-actions 29/09). 'Lưu' vs 'Lưu & Xác nhận đối soát' KHÔNG phải subset (handler khác: blur-commit inline editor vs confirmMutation) — giữ, ghi nhận ngoài hồ sơ.
- Surface 6 (/shipments-debit): (a) 'Thông số' bật `autoHideWhenEmpty` (card 20260928_193) — cột biến mất khi mọi dòng thiếu `lclParams`, tự về khi 1 dòng có; ColumnPicker wins; totals/identity/action không tham gia; (b) search floor band ≤1023px 0 → 180px (đo fontTools: 'Số Bill, container, khách hàng' 158.4px + 18px chrome = 176.4px; family cap 300px giữ, shared FilterBar law không đổi).
- Surface 8 (/config/routes R7): `.routes-table__distance` 100px → 140px (đo header 'KHOẢNG CÁCH' uppercase: 95.6 + 4 gap + 13 sort icon + 24 padding = 136.6px) — header hết cắt giữa chữ; values nowrap; hard width giữ (table-layout fixed band).
- Surface 9 (/dispatch-detail): `.detailed-plan-grid__wrapper` `flex: 1 1 auto; min-width: 0` (hint-host thành flex link) — pane sở hữu cuộn ngang, board ≥1700px không kéo page; `overflow: auto` pinned giữ (rowheights + sil584/sil572/sil1291 xanh, không đổi).
- Surface 10 (badge): `.icon-btn .badge` bỏ lift âm `translateY(-2px)` → `top: 1px` in-bounds — '99+' hết cắt ở cạnh nút; chip 16px giữ. Glyph overlap corner chấp nhận (chip không cắt > aesthetic; ruling 29/11 không target floor).

## RULING OWNER 29/11 (Folio 10.209) — áp dụng trong hồ sơ này
- 16px input / 44px target BỊ BÃI BỎ tuyệt đối — mobile chạm theo mật độ 11px/12px dense; không có yêu cầu 16px/44px nào trong spec/code/pin của wave này (KPI 16px value desktop giữ nguyên). Law book cập nhật: `docs/design-guidelines.md` §5 + change log (supersession).
- Report items 124 (giám đốc thêm user — đúng KB), 127 (Eye toggle — trùng 110), 128 (chuông — xóa by design): KHÔNG làm (ngoài phạm vi 2 ticket).

## Automated pins (commit này)
- `ShipmentContainersPage.sil1411-strip-inset.styles.test.ts` 2/2 + `ExpenseListPage.sil1411-strip-inset.styles.test.ts` 1/1 — pl-2 tại clip edge; StatusStrip anchor không đổi.
- `AdminAdvanceSettlementsPage.test.tsx` + `.styles.test.ts` 32/32 (7 pin mới: strip host không clip; switch trong @container; min-fit 1026 tính từ minmax live).
- `OpsExpenseFormModal.defaults.test.tsx` / `.sil1059.test.tsx` / `AdvanceWorkspacePage.test.tsx` — contract mới: hint '1.000.000' muted, không value khi chưa chạm, typed default = data; một heading duy nhất (29 tests acceptance).
- `PhoiPhieuControlPage.styles.test.ts` (một giọng casing) + `AccountingDebitClosePage.test.tsx` (một nút confirm) — families 38 files / 299 tests xanh.
- `DebitMergeGrid.test.tsx` (autoHide 2 chiều) + `ShipmentDebitPage.styles.test.ts` (floor đo) + `RoutesConfigPage.test.tsx` (track 140px) + `Topbar.styles.test.ts` (badge in-bounds) + pill-ban giữ.
- Sửa nghèn fixture `ShipmentContainersPage.test.tsx` authority-edit theo hợp đồng CUS-12 FCL-only (test ĐỎ tại HEAD từ `601df84d` — commit ấy đổi gate 'Hãng tàu' nhưng quên test này): identity phase giữ lot thường, post-save refresh mang `cargoMode: 'FCL'`; ShipmentContainersPage 54/54 xanh.
- Kế cận re-run (controller): consolidated matrix 17 files / 306 tests PASS · strip-inset set 4 files / 72 tests PASS · `tsc -b` FE 0 lỗi (kèm sửa kiểu `aria-label` region về string) · verify-only: BE month-scope 4/4, DriverTripsPage 59/59, chot-debit sticky-rail xanh.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Trigger #5/#9/#10 (clip / truncate / unreachable) sửa tại clip edge hoặc primitive — pl-2 inset đi cạnh clip edge, không sửa shared StatusStrip; placeholder luôn hiện trọn (SIL-1253/1391 doctrine); 'KHOẢNG CÁCH' không bao giờ cắt giữa chữ (header law §4).
- Default là placeholder hiển thị, không phải dữ liệu (SIL-1370) — placeholder ≥4.5:1 muted ink (§2), phân biệt được với data ink.
- 'A column with no value is not a column' (autoHideWhenEmpty, card 20260928_193) — absence is not data.
- Bảng cuộn trong khung của nó (row pane tự sở hữu cuộn ngang); band switch theo bề rộng thật của container ('records before compression' — chính luật của band này).
- ₫ là ký hiệu VND duy nhất — không trộn đ/₫.
- RULING 29/11: hit area theo dense scale, không 16px/44px floor.

## Not covered bởi hồ sơ này
- Comment-only edit không rõ nguồn trong `AdminAdvancesPage.tsx/.css` (trích 'SIL-1412', không thuộc 2 ticket) — không commit, giữ nguyên trong tree.
- 'Lưu' vs 'Lưu & Xác nhận đối soát' trên chot-debit — không phải duplicate (handler khác nhau) — giữ nguyên.
- Glyph-corner overlap của badge (chấp nhận có chủ đích — chip không cắt).
- Count-up hero /profit + forwarder pages (lớp khác với dải KPI tiền) — luật 'tiền không count-up' toàn app nếu owner muốn → ticket riêng.
- Report items 124/127/128 — ruling 29/11: non-actions.
