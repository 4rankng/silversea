# SIL-1539 — Chuyến ĐÃ HOÀN THÀNH trùng khung giờ chặn cứng phân xe, không có nút 'Vẫn lưu?'

- **Board:** SIL-1539 (issue id 2150) — báo của Tiệp Vũ (QLVT) trên PROD: "LỖI HOÀN THÀNH TRÙNG LỊCH K PHÁT LỆNH TIẾP CHO XE ĐƯỢC".
- **Reported:** 11/12/2026, tái hiện trên staging build f5471ac6.
- **Ruling:** owner 11/12/2026 theo KB Ch.4 §4.1.6 — trùng với chuyến ĐÃ HOÀN THÀNH (lịch thực), ngoài các ngoại lệ (cặp Kẹp, Kết hợp nối tiếp, ghép LCL), chỉ cảnh báo MỘT LẦN với nút 'Vẫn lưu?' để Điều vận xác nhận — KHÔNG chặn cứng, vì giờ đóng/trả do Chứng từ nhập là ước tính. Khác FB-154 (RIG_OVERLAP_COMPLETED, trùng 2 lệnh đã lên kế hoạch — giữ nguyên).

## Repro (trước fix)

1. Điều vận (dungnv): lô 1 LOG COM Bill HANGN2383400 08:00 11/12, xe nội bộ 15H-119.87 (Lê Ngọc Long) → 'Phát lệnh' → TRP-202612-0266, khung 14:00–16:00.
2. Lái xe: nhận lệnh → đủ 3 mốc → Hoàn tất (COMPLETED).
3. Điều vận: lô 2 SHP-2612-00390 (Bill QA1211-OVLP-D, 09:00 11/12) chưa phân xe → 'Chỉnh sửa điều phối' → chọn 15H-119.87 → 'Lưu thay đổi'.

Kết quả: 409 cứng `RIG_OVERLAP_FINISHED_TRIP`, banner "…không thể ghi đè. Vui lòng chọn khung giờ phân công khác." — không có 'Vẫn lưu?'. Đổi 'Giờ điều vận' sang 17:00 rồi lưu: VẪN 409 (check dùng giờ cũ trong DB vì appointment write chạy SAU plan save) → lời khuyên không thực hiện được, lô 2 kẹt 'Chưa phân nhà xe'.

## Expected (sau fix)

1. Lần lưu đầu vào khung giờ của chuyến đã hoàn thành → 409 warn-once MÃ `RIG_OVERLAP_FINISHED_TRIP`, câu cảnh báo kết 'Vẫn lưu?' (không còn "không thể ghi đè" / "Vui lòng chọn khung giờ phân công khác").
2. FE hiện hộp xác nhận 'Vẫn lưu?'; 'Xác nhận' → retry mang `rigOverlapCompletedConfirmed: true` → lưu thành công; reload giữ phân xe.
3. 'Giờ điều vận' đã sửa trong hộp thoại phải là khung giờ bị kiểm tra: 17:00 (ngoài 14:00–16:00) → không 409, lưu thẳng. Appointment vẫn được ghi đúng qua sequenced cus-workspace write.
4. GIỮ NGUYÊN: `RIG_OVERLAP_COMPLETED` (FB-154), các tier warn-once khác (SIL-1048, SIL-1032), ngoại lệ KB (Kẹp, Kết hợp, ghép LCL), guard CANCELED/COMPLETED của SIL-2142 (commit 060b2e4a), cap actual-run least(plannedEnd, completedAt) của ruling 10/12.

## Regression guards

- `backend/src/tests/unit/sil1539-finished-trip-warn-once.test.ts` — 3 gate đều honor confirm flag; copy warn 'Vẫn lưu?'; code giữ tên riêng; cap actual-run; scan-before-invite (DSP-03); schema/service/FE đuy hour từ payload.
- `frontend/src/features/dispatch/detailed-plan/dispatchSoftConfirm.test.ts` — detector map code mới → flag chung.
- `frontend/src/features/dispatch/detailed-plan/DispatchPlanEditorCell.test.tsx` — dialog lưu: warn → 'Vẫn lưu?' → retry flag.
- `frontend/src/features/dispatch/detailed-plan/QuickIssueOrderButton.test.tsx`, `bulkIssueOrders.test.ts` — Phát lệnh nhanh/batch confirm + flag.
- `frontend/src/features/dispatch/detailed-plan/useDispatchDetailPlan.test.tsx` — plan PATCH mang `customerAppointmentAt`; line write vẫn là persistence authority.
