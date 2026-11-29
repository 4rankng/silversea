# SIL-1396 (id 1785) — FIN-06: bộ chọn 'Nhân viên được quyết toán' thiếu nhân viên sổ = 0 có hoạt động

Case ID: TC-SIL1396-01 (5 báo cáo = 5 bộ chọn) — có fix.
Feature: /admin/advances + /admin/advance-settlements (AdminAdvanceSettlementCreateDialog) — bộ chọn 'Nhân viên được quyết toán' + KPI 'Tồn tạm ứng' đọc chung GET /api/finance/advance-balances?includeAll=true → `getSettlementEligibleStaffBalances` (advance-shared.service.ts).

## Đặc tả (nguồn: thẻ SIL-1396, ảnh evidence mô tả trong mô tả thẻ)
- Trước fix: sau phiếu PT-2611-0027, Báo cáo hoàn ứng liệt kê 5 nhân viên có hoạt động (gồm Trần Thiên Dương + QA Ui qaops 1128, sổ = 0) nhưng bộ chọn chỉ tải 3 người — 2 người sổ 0 biến mất; KPI (count + tổng đã ký = totalOutstanding trên cùng wire) lệch theo.
- Mong đợi (ticket): bộ chọn phải trùng báo cáo (gồm người sổ 0 có hoạt động); KPI tổng đã ký phải khớp. Verify: 5 người trong báo cáo = 5 người trong bộ chọn.

## Nguyên nhân (chẩn đoán 29/11)
- `getSettlementEligibleStaffBalances` (advance-shared.service.ts) dựng roster từ union 4 bảng hoạt động (tạm ứng đã ghi · ĐNTT đã xác nhận · đã nộp lại · đã tất toán) — đúng contract (a)(b) — nhưng filter cuối `.filter((row) => row.outstanding !== 0)` đá mọi nhân viên sổ = 0, TỰ PHỦ NHẬN contract dòng 676-682 ('Returns EVERY staff who has (a)… OR (b)… OR (c)…'). Báo cáo (ops-reconciliation-report.service.ts, keep-guard :296) giữ dòng có hoạt động → 5 vs 3.
- KPI 'Tồn tạm ứng' (value = items.length, meta = totalOutstanding = tổng đã ký) + drill-down đọc cùng response → một filter gây lệch cả bộ chọn lẫn KPI.

## Fix (commit này)
- `advance-shared.service.ts` — thêm pure law `isSettlementEligibleRow` (export, unit-pinned): giữ ghế khi (c) sổ đã ký ≠ 0 HOẶC bất kỳ thành phần hoạt động nào ≠ 0 (recorded/dntt/returned/settled); chỉ dòng toàn 0 (không hoạt động) bị loại — filter cuối đổi `.filter(isSettlementEligibleRow)`, xóa drop `outstanding !== 0`.
- `AdminAdvanceSettlementCreateDialog.tsx` — cập nhật comment directionSource (list cũ 'drops a settled staff' hết đúng; fallback initialRemaining giữ nguyên — logic không đổi: nguồn hướng vẫn là giá trị khác 0 đầu tiên).
- Backend wire shape không đổi (SettlementEligibleStaffBalanceItem giữ nguyên) — FE tự khớp: bộ chọn render thêm dòng '+0 ₫' sẵn có, KPI count 3→5, tổng đã ký không đổi (0 ₫ không cộng).

## Automated pins (commit này)
- `backend/src/tests/unit/advance-settlement-eligible-activity.test.ts` — pin: (1) sổ = 0 có hoạt động (PT-2611-0027: ứng = ĐNTT + nộp lại + tất toán) GIỮ ghế — 5 báo cáo = 5 bộ chọn; (2) sổ ≠ 0 hai chiều (+ ứng trước, − chi vượt ứng) giữ ghế; (3) chỉ dòng toàn 0 bị loại; (4) source pin: filter cuối đi qua isSettlementEligibleRow, drop `outstanding !== 0` (call-site) không còn.
- Kế cận re-run: advance/sil1146/sil830 unit families 31/31 + FE AdminAdvances/AdminAdvanceSettlement families 52/52 (directionSource comment thuần, logic giữ) + tsc BE/FE 0 lỗi.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Không đổi bề mặt: dòng sổ 0 render qua nhánh sẵn có — 'Còn tạm ứng 0 ₫' đúng luật tiền nhà (SIL-1081: 0 thật hiện '0 ₫', không '—', không dấu +/−). Trigger #7/#9 không phát sinh (giá trị tự giải thích, không cắt). uiux POLISH Approve.

## Not covered bởi hồ sơ này
- getOutstandingAdvanceBalances / getSignedOutstandingAdvanceBalances (drop sổ ≠ 0/0 dương) — hai surface khác (Ví Ops / Số dư quỹ), khác luật với roster quyết toán; không đụng.
- Đối soát theo kỳ (report period scope) vs roster all-time: verify 5=5 trên data QA kỳ PT-2611-0027; lệch kỳ khác nếu nhân viên hoạt động ngoài kỳ — đặc tả báo cáo, không thuộc ticket.
- Integration sil911-advance-held-parity (DB) — không chạy ở lane unit-only; wire shape giữ nguyên nên không có mặt cắt hành vi mới.

## Bounce 29/11 — SSQA5-A / SS_QA 004 / SSQA6-C đều là build 134baa67 stale

Cả 3 fail (#12265, #12297, #12458) đo trên **staging build 134baa67** (12:22:35
+0800) — git topology: TRƯỚC `86935706` (16:07:09) lẫn `19ee5f82` (19:33:46).
Khoảng trống SSQA6-C đo được ("Trần Thiên Dương — 0 ₫ WITH activity missing
everywhere except the report") đúng là trạng thái TRƯỚC bộ đôi fix — không
phải thiếu fix trên main.

Re-run trên main (sau lane song song): BE unit
advance-settlement-eligible-activity + sil1146 7/7 ('a 0-balance staff WITH
activity stays eligible — 5 report = 5 selection'; chỉ dòng toàn 0 bị loại) ·
integration sil1083-advance-balance-consistency 5/5 (dev DB — includeAll giữ
dòng 0₫ settled, cùng người cùng số với report) · FE
AdminAdvanceSettlementCreateDialog + AdminAdvanceSettlementsPage (KPI
population) + AdminAdvancesPage 7 files/65 tests xanh.

Chuỗi fix hoàn tất trên main: `86935706` (luật dân số isSettlementEligibleRow)
+ `19ee5f82` (contract sil1083 theo luật mới + dòng 0₫ giải thích 'Không còn
số dư phải quyết toán' — SUPERSEDE câu 'Còn tạm ứng 0₫' ở mục Quy tắc hiển
thị phía trên — + pin KPI count 5). Retest cần build chứa `19ee5f82` trở đi.
