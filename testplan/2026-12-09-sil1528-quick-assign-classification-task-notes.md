# SIL-1528 (issue 2138) — Điều xe 1 bước: gán xe nhanh + Phân loại + Ghi chú tác vụ (regression case)

Case ID: TC-SIL1528-01
Feature: hộp thoại "Gán nhà xe nhanh (N dòng)" trên Kế hoạch Chi tiết Xe (/dispatch-detail) — thêm 2 trường tùy chọn Phân loại + Ghi chú tác vụ.

## Repro (trước khi sửa — staging build 742fcf4d, vai trò Điều vận dungnv, lô R3J-666-A, cont RTAU1234704, ngày 20/12/2026 08:00)
1. Mở Kế hoạch Chi tiết Xe, chọn dòng chưa gán xe.
2. Bấm ô "Chưa phân nhà xe" → hộp thoại "Gán nhà xe nhanh (1 dòng)" chỉ có 4 trường: Nhà xe, Biển số xe, Tên tài xế, SĐT tài xế.
3. Không có Phân loại, không có Ghi chú tác vụ — phải mở menu "…" → "Sửa điều phối" (hộp "Chỉnh sửa điều phối") mới đặt được 2 trường này → điều xe mất 2 bước.

## Expected
- Hộp gán nhanh có thêm **Phân loại** (select, cùng nguồn options + cổng 40ft Kẹp với hộp "Chỉnh sửa điều phối" — `classificationOptionsForRow` theo cargoMode của các dòng chọn; Kẹp disabled kèm lý do khi dòng nào chọn là cont 40ft) và **Ghi chú tác vụ** (tái dùng đúng `DispatchTaskTagEditor`: chip HẾT HẠN, ĐẢO VỎ, … + ô "Ghi chú thêm" + quản lý tag).
- Cả 2 trường TÙY CHỌN: bỏ trống → payload save KHÔNG mang key `classification`/`operationalNotes` → giá trị đã lưu của từng dòng giữ nguyên (luật omit của PATCH /dispatch-detail-plan-rows/:id/plan — BE không đổi).
- Có chọn → mỗi dòng chọn được save kèm `classification` + `operationalNotes`; sau refresh, dòng và hộp "Sửa điều phối" hiển thị đúng giá trị đã lưu (round-trip qua `row.classification` + `row.notes.vehicleNote`).
- Chọn nhiều dòng gồm cả cont và hàng lẻ → select Phân loại tự khóa kèm giải thích (một phân loại không thể hợp lệ trên cả hai loại lô); gán xe vẫn lưu bình thường.
- Giữ nguyên 4 trường cũ; save thành công khi bỏ trống 2 trường mới; hộp "Chỉnh sửa điều phối" không đổi; gán nhanh nhiều dòng và các luồng dispatch khác không ảnh hưởng.

## Automated pins
- `frontend/src/features/dispatch/detailed-plan/QuickAssignCarrierModal.test.tsx` — describe SIL-1528: payload giữ nguyên khi bỏ trống 2 trường; Phân loại + chip tác vụ ride payload; Kẹp disabled trên dòng 40ft.
- `frontend/src/pages/DispatchDetailPlanPage.quick-assign.test.tsx` — SIL-1528: savePlan body mang `classification` + `operationalNotes` khi chọn; KHÔNG mang 2 key khi bỏ trống (luật omit).
- Gates: scoped vitest + `tsc --noEmit` 0 errors.

## Not covered bằng hồ sơ này
- Bằng chứng UI rung 3 (UI DRIVEN, screenshot + DB side effect) — ticket chốt gate scoped vitest + tsc; không chạy make dev trong phạm vi này.
