# SIL-1458 — /shipments/new: dòng "Còn thiếu" đọc đủ danh sách (wrap, không cắt)

## Case ID
SIL-1458 (QA13-12 wave; build 4b7ffa7a; vai Chứng từ tiepvv; 1440px + 390px).
Supersedes SIL-1249 one-line pin và câu trả lời ellipsis+title của QA13-12 round 2.

## Reproduction
1. Đăng nhập Chứng từ (tiepvv), mở /shipments/new (FCL, form trống) ở 1440px (và 390px).
2. Nhìn dòng "Còn thiếu:" trên topline, cạnh chip "Bắt buộc: 0/9".

## Actual (4b7ffa7a)
Một dòng `white-space: nowrap; overflow: hidden; text-overflow: ellipsis` —
622px chứa chuỗi cần 1.280px: hiện tới "…Container …" rồi cắt; ở 390px cắt sau
"…Số Bill/Book…". (Đã có 2 lần sửa trước đó đều FAIL: h-scroll strip bị coi là
ký tự mất; ellipsis + title tooltip bị đánh FAIL vì 390px không có hover.)

## Expected
Đọc đủ 9 mục trên màn hình (không hover, không cắt): Khách hàng, Hình thức xuất
nhập khẩu, Số Bill/Booking, Container 1: Loại container, Container 1: Nhà máy,
Container 1: Tuyến đường, Container 1: Cảng nâng, Container 1: Cảng hạ,
Container 1: Ngày giờ đóng trả.

## Fix
`.csc-topline__missing` (frontend/src/pages/clerk/ClerkShipmentCreatePage.css):
bỏ nowrap/overflow/ellipsis → `white-space: normal; overflow-wrap: break-word`.
Title attribute (span + chip) giữ như bản sao hover phụ. Pin mới
`ShipmentCreateTopline.sil1458-missing-wrap.styles.test.ts` thay pin sil1249
(pin cũ khẳng định đúng hành vi mà ruling mới đảo).

## Supersession / trade-off (ghi vào ticket)
- SIL-1249 (một dòng để container row 1 nằm trên action bar @1366×768, 5 cont)
  bị SIL-1458 + luật no-truncate 29/11 đè: danh sách dài sẽ nới topline theo
  chiều cao thật, không mục nào bị giấu sau dấu "…".
- QA13-12 round 1 (h-scroll) và round 2 (ellipsis + title) đều FAIL — tooltip
  không phải đường đọc trên mobile 390.

## Verification
- `cd frontend && pnpm vitest run src/features/shipments/create/ShipmentCreateTopline.sil1458-missing-wrap.styles.test.ts` — pass.
- `cd frontend && npx tsc -b` — 0 errors.
- Coverage rung 1 (CODE-READ): CSS wrap + pin; UI DRIVEN thuộc vòng QA retest
  (1440/390, cùng repro như trên).
