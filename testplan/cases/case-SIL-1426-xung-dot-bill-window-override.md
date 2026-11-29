# Case SIL-1426 — Cảnh báo xung đột chỉ nêu mã nội bộ SHP-2611-01133, thiếu Bill/Booking + khung giờ

Ticket: SIL-1426 (id 1874) — SS29-007 QA-R14-OVERLAP (29/11/2026), liên quan DSP-03
(SIL-1367) đang có lane.
Matrix: KB Ch.1 (mã nội bộ không bao giờ hiển thị) + KB Ch.8 (trùng lịch phải báo
rõ lý do) + Folio: Bill/Booking là mã nghiệp vụ hiển thị. Trạng thái matrix:
**Đã có — cần kiểm tra lại** (line law DSP-03 đã có ở busy/same-lot; tier trùng
yếu + Kẹp forming vẫn nêu mã nội bộ trần).

## Repro (QA 29/11 — QA-R14-OVERLAP)

1. Vai Điều vận, /dispatch-detail, gán xe cho lô SHP-2611-01133 (mã nội bộ) mà
   xe đã có claim khác trong ngày / khung giờ trùng.
2. Bấm Lưu / Phát lệnh → hộp "Vẫn lưu?" hiện cảnh báo xung đột.

## Actual (QA)

- Cảnh báo chỉ nêu "Lô SHP-2611-01133" (mã nội bộ) — không Số Bill/Booking, không
  khung giờ; điều phái viên không biết lô nào trước khi bấm "Vẫn lưu?".

## Expected (AC)

- Mỗi dòng xung đột nêu business record theo line law DSP-03: «Lô <Bill/Booking>
  (<mã nội bộ>) · <khách> · <ngày-giờ>» — tier trùng yếu (same-day) cũng mang
  Bill/Booking + khung giờ của claim; fallback mã nội bộ CHỈ khi lô thật sự không
  có Bill/Booking.
- Override rõ ràng cho xung đột hợp lệ: warn tier giữ «Vẫn lưu?» (Xác nhận = lưu
  tiếp với cờ confirm; Hủy = giữ nguyên phân gán đã lưu, không lưu gì thêm).
- Override đã confirm sống sót sau reload: retry mang cờ `rigOverlapCompletedConfirmed`
  (hoặc `confirmOverlap`), bản ghi phân gán lưu bền trên server → reload đọc lại
  còn nguyên.

## Surfaces under test

1. **Shared label law** — `backend/src/services/trip-pair-rules.service.ts`
   (`RigHolderClaim`, `rigHolderIdentityClause`, `sameDayRigOverlapWarnMessage`,
   `kepFormingOverlapWarnMessage`) — chủ sở hữu chung của copy trùng lịch.
2. **Data feed** — `backend/src/services/dispatch-planning-detail-plan.service.ts`
   (`sameDayTripClaims` query: thêm blNumber/bookingRef + plannedStartAt/plannedEndAt).
3. **FE confirm contract** — `frontend/src/features/dispatch/detailed-plan/DispatchPlanEditorCell.tsx`
   (+ `dispatchSoftConfirm.ts`): Hủy không save, Xác nhận retry mang cờ; bulkIssueOrders
   cùng contract.
4. Không đụng (lane DSP-03 / SIL-1414 đang sở hữu): `dispatch-plan-conflict-scan.service.ts`
   busy/same-lot tiers (đã có line law), `dispatch-resource-availability.service.ts`
   (dirty — claim feed cho Kẹp forming để lại, ghi Concerns).

## Verify

- BE unit: rig-conflict-lines + sil1351 pins cập nhật theo law mới (Bill/Booking
  trước, mã nội bộ secondary, window suffix); fallback trần chỉ khi thiếu Bill.
- FE scoped vitest: confirm dialog hiển thị bản copy mới; Hủy → không gọi save;
  retry body mang cờ confirm (sống sót sau reload = server-side persist).
- tsc BE + FE 0 lỗi.
