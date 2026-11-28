# SIL-1318 (id 1624) — /config hub icon trùng + combobox hiện kính lúp (regression case)

Case ID: TC-SIL1318-01
Feature: /config "Cấu hình hệ thống" hub cards (`CONFIG_ITEMS` → `AssetIcon`) + glyph dẫn hướng của ô chọn (`UuiSelectField`, `USearchableField` → vendored `ComboBox`).

## Đặc tả (nguồn: thẻ SIL-1318 + ảnh ann-r79-hub-icons.png, build 61999831, 28/11/2026, admin 1440px)
- Trước fix: 4 nhóm icon trùng — 13-fuel-nhien-lieu.png ('Định mức nhiên liệu', 'Định mức dầu tính cước', 'Giá dầu theo kỳ'); 38-pricing-rate-bang-gia-cuoc.png ('Phí nâng/hạ theo cảng', 'Bảng giá cước', 'Báo giá', 'Bảng giá cước trả nhà xe', 'Điều khoản cước theo tuyến'); 46-company-profile ('Thông tin công ty', 'Nhà máy / Kho'); 39-salary-period ('Kỳ lương', 'Lịch ngày làm việc'). Mong đợi: mỗi thẻ một icon riêng, nhìn là phân biệt được.
- Ô chọn dạng combobox hiện icon kính lúp dù trông như ô chọn giá trị — vd bộ lọc 'Tất cả lái xe' /penalties, ô 'Khách hàng'/'Tuyến' hộp thoại điều khoản cước — dễ nhầm với ô tìm kiếm.

## Nguyên nhân (chẩn đoán 29/11)
- Hub cards dùng chung `iconName` trong `CONFIG_ITEMS` (`frontend/src/data/searchRegistry.ts`) — trùng tên file ảnh, không phải trùng asset render.
- Glyph SearchLg là default của vendored ComboBox (`components/untitled-ui/base/select/combobox.tsx:226`, `data-default-search-icon`) — mọi ô chọn không truyền icon sẽ mang kính lúp "search" trên trigger ĐÓNG trong khi affordance thật (search) nằm trong popover.

## Fix
- Đã land `48d578f4` (SIL-1345, 28/11): 8 card đổi `iconName` sang asset riêng (fuel-consumption-norms→expense, port-zone-surcharges→location, factories→warehouse, quotations→document, carrier-route-pricing→supplier, fuel-price-periods→cashflow, freight-rate-terms→route, business-calendar→schedule) + `UuiSelectField` nhánh searchable ≥5 mục bỏ SearchLg mặc định (chevron đuôi + search trong popover). Phủ các bề mặt ticket nêu (/penalties 'Tất cả lái xe', freight-terms 'Khách hàng'/'Tuyến').
- Commit này (SIL-1318, class sweep cùng shared owner): `USearchableField` bỏ hợp đồng opt-out `hideSearchIcon` — TRIGGER ICON luôn rỗng (`icon={<></>}`), glyph trang trí không còn xuất hiện trên trigger đóng ở ~20 call sites pickers (Loại xe/Nhà xe/BKS/Khách hàng/Nhà máy/Hãng tàu…), nhất quán luật SIL-641 (ô nhập trong field đọc equal, glyph không giữ chỗ ~42px) và doctrine uiux (một icon family một ý nghĩa; kính lúp là affordance search thật, không phải decoration cho value picker). Call-site dọn: bỏ `hideSearchIcon` ở `ShipmentCreateIdentitySection.tsx` (2 nơi).

## Automated pins
- `frontend/src/data/searchRegistry.test.ts` — DISTINCT_CONFIG_ICONS: 12 card trước-trùng nay 12 asset URL riêng (chạy 48d578f4, xanh).
- `frontend/src/design-system/forms/UuiSelectField.styles.test.ts` — triggerIcon suppression nhánh searchable.
- `frontend/src/features/shipments/create/uui-fields.test.tsx` — pin mới: USearchableField render KHÔNG có `[data-combobox-search]` trên trigger đóng, không cần prop (default icon-less; red tại HEAD cũ).
- Kế cận re-run: `uui-searchable-field.*.test.tsx`, `combobox.test.tsx` (base default/caller-icon contract giữ nguyên).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Icons: "One icon family per surface" — mỗi khái niệm config một glyph riêng, nhìn là phân biệt được (ticket AC).
- Affordance trung thực: kính lúp = ô tìm kiếm thật; ô chọn giá trị mang chevron + search trong popover (không meaning bằng glyph sai).

## Not covered bởi hồ sơ này
- Rung 3 (nhìn rendered tại 1440px trên staging build mới) thuộc cột QA theo chỉ đạo lane "Scoped tests + tsc" — QA so icon 29 thẻ /config và ô 'Tất cả lái xe' /penalties + 2 ô freight-terms dialog.
- `combobox.tsx` base default SearchLg GIỮ NGUYÊN cho caller không truyền icon (contract khác) — chỉ owner field (UuiSelectField, USearchableField) quyết icon của trigger.
