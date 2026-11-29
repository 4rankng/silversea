# SIL-1365 (id 1732) — DSP-02: Chọn 2 dòng chỉ gán nhà xe được 1 dòng

Case ID: TC-SIL1365-01 (đếm + gán đủ mọi dòng được chọn, QA-R13-QUICK) — có fix trên main.
Feature: /dispatch-detail — Gộp hàng selection + 'Gán nhà xe nhanh' (QuickAssignCarrierModal) + wire savePlan per row.

## Đặc tả (nguồn: thẻ SIL-1365; QA-R29-DSP2C/QA-R12-QUICK/QA-R13-QUICK; ảnh 1365-FAIL-annotated.png)
- Trước fix: 2 dòng container cùng MỘT bill dùng chung selection key theo lô — tick 1 dòng sáng CẢ HAI checkbox nhưng thanh chỉ đếm '(1 dòng)', tick dòng 2 thì TẮT cả hai; modal 'Gán nhà xe nhanh (1 dòng)'; lưu xong chỉ 1 container được gán, cont kia vẫn 'Chưa phân xe'.
- Mong đợi (ticket): đếm + gán đủ mọi dòng được chọn (checkbox state ≠ 1). Verify: chọn 5 dòng 'Đang chọn 5 dòng để gán nhà xe', lưu xong cả 5 được gán.

## Nguyên nhân (chẩn đoán 29/11)
- detailRowKey từng ghép theo fulfillment/shipment — 1 fulfillment cấp lô (2×20DC) khiến 2 dòng cont rơi CHUNG key → checkbox paint / bộ đếm / modal / save-per-row cùng đọc 1 key.
- Wire thiếu container id (pre-decompose: QA-R12-QUICK QATU1721314/QATU1721320, QA-R13-QUICK QATU1821313…) còn rơi về key lô thuần.

## Fix trên main (không viết lại — bounce do build 134baa67 cắt trước fix)
- b76fcfdc: selection Gộp hàng chuyển row-grained (mỗi dòng cont = 1 pick), nhãn checkbox nêu số cont từng dòng, modal nêu đủ số cont các dòng chọn.
- c8e4bffe: detailRowKey nối SỐ CONTAINER vào key khi wire thiếu container id (f-<id>-cn-<cont> / s-<id>-<cont>); shape có container id giữ f-<id>-c-<cid> / c-<cid>; lot/LCL không cont giữ s-<id>-<code>.

## Automated pins
- `DispatchPlanCellValues.dsp02-row-key.test.ts` — key distinct theo cont ở mọi shape wire (container id / thiếu id / lot / codeless).
- `DispatchDetailPlanPage.quick-assign.test.tsx` — full repro chọn A → thêm B → bỏ A → clear → chọn lại cả 2 → đếm đúng → modal '(2 dòng)' nêu đủ số cont → lưu đủ 2/2; containerless-id shape QA-R12-QUICK.
- (commit này) QA-R13-QUICK + verify ticket: 5 dòng cont 1 bill tick độc lập → 'Đang chọn 5 dòng để gán nhà xe' → modal '(5 dòng)' nêu đủ 5 số cont → lưu đủ 5/5.

## Bounce analysis (29/11)
- Mọi QA fail/retest 29/11 (10:13Z–12:48Z) chạy build 134baa67 (cut 12:22 +08) — CHƯA chứa b76fcfdc/c8e4bffe (commit 11:23/19:16 +08). `git merge-base --is-ancestor` xác nhận. Bounce = stale build, không phải thiếu fix trên main.
- Evidence QA-R13 (hermes-ops, QA-R13-QUICK lô 1760 click QATU1821313 → cả 2 tick) là cùng shape containerless-id đã pin — repro được cover bởi pin QC-R12-QUICK + pin 5 dòng trong commit này.

## Not covered bởi hồ sơ này
- UI DRIVEN rung 3 (click thật trên staging): lane không deploy — QA verify trên build orchestrator sau deploy.
