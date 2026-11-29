# SIL-1449 (id 1922) — Chấm công báo đã lưu 'Nghỉ riêng' nhưng ô vẫn 'Chờ việc'

Case ID: TC-SIL1449-PERSIST (lưu thật + đọc lại sau tải trang; từ chối mềm không bịa 'Đã lưu') — xác minh + pin BE.
Feature: /salary lịch công — useSalaryAttendancePage.saveWorkDay · useUpdateWorkDays · attendance.service batchUpsertWorkDays.

## Đặc tả (nguồn: thẻ SIL-1449; QA fail #12857 29/11 16:35 build 7f3c8512)
- Repro QA: /salary tháng 11, tài xế 'QA R12 Pair Driver', bấm ô 25/11 'Chờ việc' 1 lần → toast 'Đã lưu: Nghỉ riêng' nhưng ô (aria + class + ký hiệu) vẫn 'Chờ việc'; tải lại trang → vẫn 'Chờ việc'; 'Lương chờ việc (25 ngày)' không đổi.
- Nghiệm thu: sau lưu THÀNH CÔNG ô/chú giải truy cập/số ngày phản ánh thay đổi, giữ nguyên sau tải lại; nếu KHÔNG lưu được phải thông báo lỗi (không bịa 'Đã lưu').

## Bounce analysis (root cause thật, không chỉ stale build)
- Fix FE 32e7a6da có trên main nhưng MISSING khỏi build 7f3c8512 (ancestry) → fail là stale build. NHƯNG root cause cần chốt để hết bounce:
  - FE cũ gửi PERSONAL_LEAVE KHÔNG kèm lý do → BE batchUpsertWorkDays soft-reject ('PERSONAL_LEAVE requires note', HTTP 200, không ghi row) → FE vẫn toast 'Đã lưu' → đúng triệu chứng 3 nhánh của QA (ô không đổi ngay + mất sau reload + số ngày sai).
  - 32e7a6da: click sang Nghỉ riêng mở hộp lý do (bắt buộc), gửi kèm note, chỉ toast 'Đã lưu' khi kết quả 'upserted'; từ chối mềm → toast lỗi.
  - Ô lật NGAY khi lưu: useUpdateWorkDays onMutate optimistic setQueryData + onSettled invalidate (workdays + salary + list) — cache hội tụ về sự thật server cả nhánh thành công lẫn bị từ chối.

## Xác minh (commit này)
- backend/src/tests/sil1449-personal-leave-persist.test.ts 3/3 (throwaway DB, service THẬT — đọc lại = 'tải lại trang'):
  1. repro QA: STANDBY(25/11) → PERSONAL_LEAVE + 'Việc gia đình' → 'upserted'; đọc lại: status PERSONAL_LEAVE, note giữ — KHÔNG mất sau tải lại;
  2. thiếu lý do (note blank) → 'rejected' đúng reason 'PERSONAL_LEAVE requires note', KHÔNG row mới, ô cũ giữ STANDBY;
  3. đổi lý do ngày nghỉ riêng sẵn có → 'upserted' cập nhật note.
- FE (32e7a6da, giữ): workday-save 4/4 — hộp lý do mở TRƯỚC khi lưu (chưa gọi API/chưa báo thành công) · thiếu lý do báo lỗi không lưu · có lý do gửi payload {date, status:'PERSONAL_LEAVE', note} + 'Đã lưu: Nghỉ riêng' · server từ chối mềm → 'Không lưu được: …' + KHÔNG có 'Đã lưu'.

## Gates
- sil1449-personal-leave-persist 3/3 · FE salary family (workday-save + sil1421-lock + driver-identity + base + useSalaryAttendancePage) 28/28 · tsc FE 0 lỗi · tsc BE 0 lỗi trong file đổi.

## Not covered bởi hồ sơ này
- UI DRIVEN rung 3 staging: lane không deploy — QA retest trên build chứa 32e7a6da: bấm 25/11 → hộp lý do → nhập lý do → Lưu → ô lật 'Nghỉ riêng' ngay + 'Đã lưu: Nghỉ riêng'; F5/tải lại → ô vẫn 'Nghỉ riêng', 'Lương chờ việc' giảm, 'Nghỉ riêng (1 ngày)' tăng; đối chiếu bảng công (Timesheet) cùng ngày.
- Ô lật ngay (optimistic + invalidate) là mechanism code-review (rung 1) — QA rung 3 xác nhận trên staging.
