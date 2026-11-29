# SIL-1395 (id 1784) DEB-01 — 409 Export Debit Note phải nêu bill + số khoản chờ duyệt

Case ID: TC-SIL1395-E32 (mẫu thông điệp KB Ch.6 §6.3 CR-010 E3.2, hành vi guard — không chỉ source pin) — xác minh.
Feature: POST /api/shipments/debit-notes (stale submit) · assertNoPendingApprovalFees.

## Đặc tả (nguồn: thẻ SIL-1395; QA fail #12867 29/11 16:46 build 7f3c8512; KB Ch.6 §6.3 CR-010 E3.2)
- Repro QA: POST /debit-notes {shipmentIds:[1750]} và {[1750,1751], settlementRoundId:31} trên lô QA-R12-RACE-A (OPEN + 1 phí chờ duyệt 22.784₫) → 409 khối đối chiếu "Lô chưa khóa chi phí — chưa có nền số liệu khóa để đối chiếu".
- Mong đợi (nguyên văn QA): "Không thể xuất Debit Note: Lô QA-R12-RACE-A còn 1 khoản chi phí chưa được Kế toán duyệt."

## Bounce analysis (đối chiếu ancestry)
- Fail #12867 KHÔNG phải stale build mơ hồ: `git merge-base --is-ancestor` xác minh 4908c9b9 (fix guard TRƯỚC khối đối chiếu) THIẾU khỏi build 7f3c8512 → QA thấy đúng hành vi pre-fix. Retest phải trên build chứa 4908c9b9.
- Tuy nhiên các lane trước chỉ pin THỨ TỰ bằng regex source (sil883) — chưa ai chứng minh ĐÚNG MẪU THÔNG ĐIỆP trên dữ liệu thật. Đây là lỗ hổng cam kết "test thật bại trước khi claim" mà hồ sơ này đóng.

## Xác minh (commit này)
- backend/src/tests/sil1395-export-409-pending-message.test.ts (throwaway DB, guard THẬT): 6/6 —
  1. repro QA lô A 1 phí chờ → 409 đúng nguyên văn mong đợi;
  2. chọn [A,B] chỉ A pending → vẫn nêu A + số khoản (không trượt thông điệp khác);
  3. lô sạch → pass;
  4. phí confirmed/REJECTED/VOIDED → không chặn;
  5. 2 phí chờ → 'còn 2 khoản';
  6. mẫu bọc đủ action label 'khóa lô'/'chọn Debit'.
- Route-ordering (guard TRƯỚC buildRoundExportReconciliation trong POST /debit-notes) giữ qua sil883-pending-fees 13/13 source pin; 4 nhánh export (single-lot/consolidated/round preview/round issuance) cùng luật.
- FE remedy '[Làm mới]' + message nguyên văn: DebitNotePreviewDialog.sil1395 3 pin + ShipmentDebitPage.sil1395-conflict-refresh + DebitSettlementRoundDialog.sil1395-state-sync (29/29) — mặt lỗi 409 có đường hồi phục, không nút chết (ticket '409 phải có thông điệp rõ + nút làm mới').

## Gates
- sil1395 message-law 6/6 · sil883 + round-reconciliation-plan + debit-round-variance = 40/40 · tsc BE 0 lỗi trong file đổi (6 lỗi sẵn có ngoại lai) · FE 29/29 · tsc FE 0.

## Not covered bởi hồ sơ này
- UI DRIVEN rung 3 trên staging: lane không deploy — QA retest trên build chứa 4908c9b9 (lặp đúng POST repro #12867 → mong đợi đúng câu E3.2 + [Làm mới] trong hộp xem trước khi submit qua UI).
- Spot-check 301 (CUS team=ON đẩy cột CƯỚC ngoài khung nhìn) thuộc ticket grid/columns khác — không đụng.
