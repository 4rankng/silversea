# SIL-1394 (id 1783) — UX-20: ô 'Chờ phê duyệt' thiếu màu cảnh báo vàng (Folio 6.027)

Case ID: TC-SIL1394-01 (ô trạng thái chờ duyệt) — có fix.
Feature: /admin/advances — AdminAdvancesPage trạng thái AdvanceRequestStatus.PENDING ('Chờ phê duyệt').

## Đặc tả (nguồn: thẻ SIL-1394, QA-R11-SEMANTIC build 32.111d)
- Trước fix: ô 'Chờ phê duyệt' hiện màu xám-lá #4D5852 (`--ink-2`) trên nền trong — hệt neutral của StatusText.
- Folio 6.027 (Ch.6 §6.3): khoản còn treo dòng tiền (chưa thu, thu một phần, chưa thanh toán, **chờ duyệt chi**) hiện **màu vàng cảnh báo**, đồng bộ trên mọi màn hình tài chính/công nợ/quyết toán; xanh lá chỉ dành cho trạng thái đã xong.
- Mong đợi: mỗi ô 'Chờ phê duyệt' đều vàng, dùng token vàng pending.

## Nguyên nhân (chẩn đoán 29/11)
`frontend/src/lib/status-variants.ts` — `advanceRequestStatusVariant` không có nhánh PENDING, rơi `default: 'neutral'` → StatusPill → StatusText neutral → `color: var(--ink-2, #4D5852)`, `background: transparent` (đúng chuỗi QA đo được). Cùng lỗi màu ở cả desktop row lẫn phone card (2 site render cùng map).

## Fix (commit này)
- `status-variants.ts`: `case 'PENDING': return 'warn'` — StatusPill `warn` → StatusText `warning` = token vàng pending (`--warning-text` #6F3C10 / dot `--warning` #A45D1C). RECORDED giữ success, VOIDED giữ danger; DRAFT ('Chưa ghi sổ') giữ neutral — ngoài phạm vi ô chờ duyệt của ticket.
- Không sửa StatusText/StatusPill shared — đổi đúng tầng variant, mọi consumer hưởng.

## Automated pins (commit này)
- `AdminAdvancesPage.sil1394-pending-yellow.test.tsx` — pin: mọi ô 'Chờ phê duyệt' (row + card) mang `--warning-text`, không `--ink-2`, nền trong; ô Đã ghi nhận/Đã hủy giữ tam phân success/danger.
- Kế cận re-run: AdminAdvancesPage + AdminAdvanceSettlementsPage + src/lib + StatusText family — 50 files/520 tests xanh; `tsc -b` FE 0 lỗi.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Phân biệt trạng thái bằng nhãn/chữ + màu token (không pill bubble — StatusText text+dot law); pending = warning yellow theo Folio 6.027, không dùng neutral grey-green cho tiền còn treo.
- Token dùng là token hệ thống có sẵn (`--warning*` family), không hardcode hex mới.

## Not covered bởi hồ sơ này
- Các trạng thái pending khác ngoài AdvanceRequest PENDING (vd settlement DRAFT 'Chưa hoàn tất') — ticket chỉ nêu ô 'Cho phép duyệt'; nếu QA-R11 mở rộng → ticket riêng.
- Deploy/verify trên staging: lane không deploy (quy tắc orchestrator).

## Bounce 29/11 — SSQA 005-B / SS_QA 004 / SSQA6-C đều là build 134baa67 stale

Cả 3 fail (#12223, #12299, #12459) đo trên **staging build 134baa67**
(12:22:35 +0800) — git topology: TRƯỚC `31927daa` (15:58:38) lẫn `1c5d1b29`
(19:35:41). Giá trị QA đo (#4D5852 = neutral fallthrough, nền trong) đúng là
contract của build trước fix.

Trạng thái fix ĐẦY ĐỦ trên main (SUPERSEDE mục Not covered phía trên —
retest #12020 mở rộng 'MỘT treatment pending dùng chung
requests/collections/settlements'): `31927daa` advanceRequestStatusVariant
PENDING→warn (mọi ô 'Chờ phê duyệt') + `1c5d1b29`
advanceSettlementStatusVariant DRAFT→warn ('Chưa hoàn tất') +
SettlementMobileCard bọc StatusPill cùng map. Audit surface trên main hiện
tại: 'Chờ phê duyệt' chỉ render qua AdminAdvancesPage.tsx:181 (desktop row)
+:247 (phone card) — cả hai qua advanceRequestStatusVariant; 'Chưa hoàn tất'
qua AdminAdvanceSettlementsPage.tsx:263+:342 — một map, hai surface, hết
xám-lá --ink-2. (Chip lọc 'Chờ duyệt N' là filter, không phải ô trạng thái.)

Re-run trên main: status-variants.sil1394 (4 map pin — PENDING→warn ·
DRAFT→warn · RECORDED→success · VOIDED→danger) + AdminAdvancesPage +
AdminAdvanceSettlementsPage.sil1394-pending-yellow (desktop row + phone card
đều --warning-text, không --ink-2, nền trong) + families + StatusText:
8 files / 66 tests xanh. Ruling 29/11: ₫ là ký hiệu VND duy nhất —
formatCurrency/Money ₫ house-wide (pin SIL-1413 supersession); 'đ' trên ảnh
QA là build cũ. Retest cần build chứa `1c5d1b29` trở đi.
