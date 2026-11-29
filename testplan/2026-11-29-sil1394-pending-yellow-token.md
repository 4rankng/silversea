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
