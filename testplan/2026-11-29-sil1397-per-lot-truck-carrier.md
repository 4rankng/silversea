# SIL-1397 (id 1786) — DSP-06: form Đổi nhà xe/BKS chỉ có 1 biển số chung cho cả nhóm

Case ID: TC-SIL1397-01 (2 lô đổi được riêng) + TC-SIL1397-02 (tùy chọn KHÁCH TỰ VC) — có fix.
Feature: /dispatch-detail — badge menu / row ⋯ menu 'Đổi nhà xe/BKS' của nhóm ghép COST (DetailedPlanGrid) + wire POST /api/shipments/lcl/truck.

## Đặc tả (nguồn: thẻ SIL-1397, QA-R11-LCL-B; ảnh evidence mô tả trong mô tả thẻ)
- Trước fix: mở form cho nhóm 2 thành viên chỉ có ô 'BKS thực (cả nhóm ghép)' — lưu là ép CẢ NHÓM một biển số (updateLclTruck viết lại mọi thành viên); không có nhà xe select, không KHÁCH TỰ VC, không lựa chọn riêng từng lô.
- Mong đợi (ticket): form đổi nhà xe phải cho phép chọn/đổi từng lô + tùy chọn KHÁCH TỰ VC. Verify: 2 lô đổi được riêng, không ép 1 biển số chung.

## Nguyên nhân (chẩn đoán 29/11)
- Form là inline draft MỘT ô (groupTruckDraft {actual}) pre-fill từ group.actualTruckNo; save gọi updateLclTruck không phân biệt scope.
- Backend updateLclGroupTruck: mọi edit actualTruckNo của lô trong cost group → groupTargets = ALL members (luật card 181026145000 'một xe chạy cả nhóm') + mirror plannedVehiclePlateNumber cả nhóm — không có lối ra per-lot.
- Nhà xe là GROUP fact (FB-090/161026232309) — 'Đổi nhà xe/BKS' chỉ edit BKS (GP-03), không có nhà xe select (KHÁCH TỰ VC chỉ có ở 'Gán xe nhóm'/quick-assign).

## Fix (commit này)
- Wire (shared/src/schemas/lcl-grouping.ts): `updateLclTruckSchema` += `applyToGroup?: boolean` — `false` = per-lot mode (chỉ lô được gọi), omitted/true = group-wide như cũ ('Đổi BKS nhóm'/'Phân bổ xe' giữ nguyên).
- Service (lcl-grouping.service.ts): groupTargets gated `input.applyToGroup !== false` — per-lot chỉ touch named lot + 'phân bổ xe' stamp của nó; sibling không bị ép biển.
- Form (DetailedPlanGrid.tsx): draft PER MEMBER (mỗi thành viên trên trang = khối 'Lô N · BILL' với nhà xe select [catalog 'Gán xe nhóm': SilverSea + nhà xe ngoài gồm KHÁCH TỰ VC] + ô BKS thực riêng). Lưu CHỈ lô đổi: nhà xe qua `assignDispatchDetailCarrier` (per-lot channel, expectedVersion của fulfillment), BKS qua `updateLclTruck({applyToGroup:false})`. Seed mỗi lô từ identity của LÔ đó (dispatch.assignedPlate ?? group plate; carrier từ dispatch). Validate: đổi mà để trống biển → 'Nhập BKS thực — Lô N'; clear nhà xe ('— chưa chọn —') → từ chối (không bao giờ post carrier id rỗng); lô chưa có phân xe → không đổi nhà xe được. Thành viên ở trang khác: ghi rõ ngoài phạm vi form.
- Group-wide edit giữ nguyên qua 'Đổi BKS nhóm' (LclGroupTruckEditDialog) — cùng luật cũ.

## Automated pins (commit này)
- `DetailedPlanGrid.lcl-truck-edit.test.tsx` (viết lại theo contract mới — contract củ bị ticket thay): (1) render 2 ô 'BKS thực' theo từng lô (seed 29C-123.45/51K-888.88), KHÔNG còn '(cả nhóm ghép)', không 'BKS báo khách'; (2) verify ticket — đổi riêng lô 2 → updateLclTruck CHỈ {shipmentId:32, applyToGroup:false}; (3) KHÁCH TỰ VC trong catalog + đổi nhà xe lô 2 → assignDispatchDetailCarrier(202, {expectedVersion, EXTERNAL, id 7}); (4) guard clear nhà xe; (5) nothing-changed refusal.
- `DetailedPlanGrid.row-menu.test.tsx` — case DIS-09 cập nhật theo contract mới (row ⋯ → form per-lot + save applyToGroup:false; chủ đề test giữ nguyên).
- `backend/src/tests/unit/sil1397-lcl-truck-per-lot.test.ts` — source pins: schema mang applyToGroup (không default — group-wide là mặc định), service gate `input.applyToGroup !== false`, fallback `[row]`.
- Kế cận re-run: DetailedPlanGrid family 22 files 207/207 (gồm Đổi BKS nhóm/LclGroupTruckEditDialog giữ nguyên) + lcl/debit-lot-carrier BE families 140/140 + tsc FE/BE 0 lỗi phạm vi ticket.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Lặp control theo dòng: nhà xe select mang `ariaLabel 'Nhà xe — Lô N · BILL'` (hợp đồng lặp dòng của UuiSelectField — tên truy cập phân biệt từng lô); ô BKS thực gom dưới heading 'Lô N · BILL' (gần + heading).
- Error copy nêu ĐÚNG lô + cách sửa ('Nhập BKS thực — Lô 2 · BL-LCL-2', 'Chọn nhà xe cho … — hoặc giữ nguyên'), role=alert; success 'Đã đổi nhà xe/BKS — N lô cập nhật.'; pending 'Đang lưu…' + DisabledActionTip. Guard '— chưa chọn nhà xe —' chặn payload NaN (option rỗng = trạng thái seed, không bao giờ lưu).
- Select dùng UuiSelectField (luật nhà: không raw <select>); catalog ≥ ngưỡng tự chuyển combobox tìm kiếm.

## Not covered bởi hồ sơ này
- Thành viên ở trang khác (groupMenuMissing): ngoài form — đã ghi rõ trong UI; edit chúng qua lật trang/lô riêng.
- Sourcing rule 'Hàng lẻ xe tải 100% xe ngoài' khi chọn OWN per-lot: server assignDispatchDetailCarrier là luật per-lot sẵn có; không thêm enforcement mới ngoài phạm vi ticket.
- Nhóm REV (Gộp hàng) — 'Đổi nhà xe/BKS' vẫn là verb cost-side (SIL-1166) như cũ.

## Bounce analysis + re-run (29/11 QA-R13/R14)
- Evidence QA-R13 (hermes-ops 20:25 +08 "dialog đổi nhà xe/biển số của nhóm ghép vẫn chỉ có ô biển số") + QA fail #12444 (SSQA6-B 20:48 +08, kebab dòng nhóm → 'Đổi nhà xe/BKS' vẫn ra hộp 'Nhóm ghép trả ĐV · Lẻ (1/2)' chỉ 1 ô 'BKS thực (cả nhóm ghép)'): cả hai chạy build 134baa67 (cut 12:22 +08) — CHƯA chứa 58624206/b997d12f (#12444 tự ghi nhận). Bounce = stale build, KHÔNG phải thiếu fix trên main.
- Re-run trên main: DetailedPlanGrid.lcl-truck-edit + DetailedPlanGrid.row-menu = 35/35 xanh — kebab → form per-lot (không còn ô '(cả nhóm ghép)'), mỗi thành viên ô BKS riêng + nhà xe searchable 'KHÁCH TỰ VC', lưu CHỈ lô đổi (applyToGroup:false). Đúng verify ticket: 2 lô đổi được riêng, không ép 1 biển số chung.
