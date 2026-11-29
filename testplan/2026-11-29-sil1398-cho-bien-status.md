# SIL-1398 (id 1787) — DSP-07: thiếu biển số vẫn đọc trạng thái 'Chờ biển' (Folio: trạng thái riêng 'Chờ bổ sung biển số')

Case ID: TC-SIL1398-01 (gán nhà xe ngoài thiếu biển) — có fix.
Feature: /dispatch-detail — trạng thái dòng điều vận (DispatchIssueStatus AWAITING_PLATE), card <640px, hộp thoại Gán xe nhóm.

## Đặc tả (nguồn: thẻ SIL-1398, QA-R11-LOOSE)
- Trước fix: gán nhà xe ngoài với biển số trống → trạng thái đọc 'Đã gán nhà xe · Chờ biển'.
- Folio (Ch.4 §4.1.3/§4.1.6): nhà xe ngoài chưa biển hiện gọn MỘT nhãn chờ bổ sung biển — trạng thái RIÊNG khi thiếu biển số.
- Verify: gán nhà xe ngoài thiếu biển → 'Chờ bổ sung biển số'; nhập biển xong → 'Chờ biển' đúng (hết nhãn chờ; biển là câu trả lời).

## Nguyên nhân (chẩn đoán 29/11)
`DISPATCH_ISSUE_STATUS_LABELS.AWAITING_PLATE` đọc chung chuỗi 'Đã gán nhà xe · Chờ biển' (QA 28/11 UX-05 unify với counters/filters) — không tách trạng thái riêng khi biển trống theo Folio. Cùng map cấp label cho desktop grid (DispatchPlanEditorCell), card phone (DispatchPlanCardList .dpcard__issue) và CUS workspace.

## Fix (commit này)
- `DispatchIssueStatus.tsx`: `AWAITING_PLATE: 'Chờ bổ sung biển số'` — trạng thái riêng khi biển trống (một map, mọi surface hưởng).
- `AssignTruckGroupDialog.tsx`: 2 câu thông điệp xác nhận trích đúng tên trạng thái mới ("trạng thái 'Chờ bổ sung biển số'").
- KHÔNG đổi: bộ lọc/counters 'Đã gán nhà xe · Chờ biển' (từ vựng thanh lọc riêng, verify "'Chờ biển' đúng" = bucket hành vi đúng khi nhập biển — useDispatchDetailPlan invalidation giữ nguyên); chip K7.20 'Chờ biển' cho chuyến ĐÃ phát lệnh (sil935 pins giữ); logic 1 nhãn/dòng (SIL-1157) giữ.

## Automated pins (commit này)
- `DispatchIssueStatus.sil1398-cho-bien-status.test.tsx` — pin: biển trống → 'Chờ bổ sung biển số', không còn 'Đã gán nhà xe · Chờ biển'; nhập biển → 'Đã điều xe', hết nhãn chờ.
- Cập nhật pin cũ theo label mới: DispatchPlanCardList.sil1157 (1 nhãn 'Chờ bổ sung biển số' duy nhất), sil932 (head chip), AssignTruckGroupDialog.test (confirm copy).
- Kế cận re-run: dispatch components + card family + AssignTruckGroupDialog + DetailedPlanFilters + sil935: 13 files / 111 tests PASS · `tsc -b` FE 0 lỗi phạm vi ticket.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Trạng thái phân biệt bằng nhãn chữ + token màu (một khái niệm một chỗ — label map dùng chung); không truncate (chip title tooltip GP-05 giữ).
- Thuật ngữ: biển trống = 'Chờ bổ sung biển số' (Folio); không lặp 'Chờ biển' pill cạnh head chip (luật 1 nhãn SIL-1157).

## Not covered bởi hồ sơ này
- Từ vựng bộ lọc/counters 'Đã gán nhà xe · Chờ biển' (UX-05) — ticket chỉ yêu cầu trạng thái riêng; nếu owner muốn unify toàn thanh lọc theo chữ mới → ticket riêng.
- DSP-06 (P1, lane khác) — form Đổi nhà xe/BKS nhóm: ngoài phạm vi ticket này.
