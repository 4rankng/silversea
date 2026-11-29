# SIL-1450 (id 1923) — Phiếu hoàn ứng PT-2611-0034: Sổ quỹ/Excel không truy được 43.648 ₫ + bút toán đảo

Case ID: TC-SIL1450-CANH-TRU-TRACE (cấn trừ "không phát sinh tiền quỹ" + lịch sử quyết toán/đảo phiếu kèm bút toán đối ứng + Sổ quỹ không có dòng ma).
Feature: /settlements/:id (SettlementPrintPage slip + print/XLSX export) · settlement-export.service (HTML + XLSX phiếu) · settlement/advance services (trace API, postings) · Sổ quỹ / Ngân hàng (/finance/treasury TreasuryPositionPage + XLSX qua listTreasuryLedger).

## Đặc tả (nguồn: thẻ SIL-1450, QA UI qaops 1128, 29/11/2026, build 7f3c8512)
- Repro QA: duyệt phí mới 19.319 ₫ (bill QA-F31-BKG-00931) → báo cáo tạm ứng thấy công ty còn nợ 43.648 ₫ (24.329 ₫ trước đó + 19.319 ₫, raw −43.648 — Ch.6 §6.4 số âm = công ty trả nhân viên thêm) → lập phiếu hoàn ứng PT-2611-0034 đưa báo cáo về 0 → hoàn tác có lý do → báo cáo trở lại −43.648 ₫, phiếu hiện 'Đã hoàn tác'.
- QA fail: Sổ quỹ/Ngân hàng (UI + XLSX ngày + cả kỳ) KHÔNG có dấu vết PT-2611-0034 hay 43.648 ₫ ở bất kỳ giai đoạn nào (71 dòng không đổi across before/post/approved/reversed); phiếu không nói 'tiền thật' hay 'cấn trừ', không dòng quỹ liên kết, không mục lịch sử/đảo phiếu. Slip cũ: 'Còn dư chưa hoàn 43.648 đ', 'Quyết toán tạm ứng: Công ty yêu cầu hoàn trả tạm ứng.'
- Nghiệm thu (owner, dual-branch): (1) phiếu nêu rõ REAL CASH hay OFFSET-ONLY; (2) real cash → dòng gốc + dòng đảo đối ứng truy được (ngày, thu/chi, lý do, liên kết nguồn) ở UI + XLSX, hiệu ứng ròng 0; (3) offset-only → phiếu NÓI 'không phát sinh tiền quỹ' + lộ lịch sử quyết toán/đảo phiếu kèm bút toán đối ứng. Không bao giờ suy 'mất tiền' từ dòng báo cáo vắng.

## Bounce analysis (tại sao QA fail và cái gì còn thiếu trên main)
- Build 7f3c8512 CŨ HƠN cả 21877b3c lẫn SIL-1420 73b436ad (git merge-base --is-ancestor: cả hai NOT in build) → fail #1288x là stale build, NHƯNG:
- Chuỗi QA thấy ('Còn dư chưa hoàn 43.648 đ' + 'Công ty yêu cầu hoàn trả tạm ứng') chính là display ĐẢO CHIỀU của công thức pre-SIL-1420 với phiếu cân đối số dư refund âm (0,0,−43.648 → balance = 0−0−(−43.648) = +43.648): SIL-1420 (QA 12638, fixture −24_329 = đúng số "24.329 prior" của QA 1128) đã sửa FE; build QA chưa có fix.
- Business truth (điều tra của QA + Ch.6 §6.4): offset-only 'chi bù' — công ty còn nợ nhân viên 43.648 ₫; thiếu dòng Sổ quỹ KHÔNG phải mất tiền (71 dòng không đổi là ĐÚNG).
- Còn thiếu trên main (21877b3c + SIL-1420 chưa phủ):
  1. settlement-export (HTML + XLSX phiếu) vẫn dùng công thức + nhãn pre-SIL-1420: 'Còn dư (phải hoàn)' cho shape QA — ĐẢO CHIỀU, suy nhân viên nợ công ty; thiếu thẻ 'Tiền công ty chi bù', thiếu notice ai nợ ai.
  2. Chưa có diễn giải nghĩa số dư ('Còn dư chưa hoàn'/chi bù = ai nợ ai, tiền thật đi qua Phiếu thu/chi) + liên kết tới trail (acceptance iii).
  3. Trace (21877b3c) chưa nêu quan hệ ĐỐI ỨNG + tổng ròng 0; dòng đảo credit âm hiển thị 'Có −43.648 ₫' (sai hướng hiển thị); export chưa render lịch sử (acceptance ii: slip = UI + bản in/XLSX).
  4. Pin 'không dòng quỹ ma' + khẳng định nhánh real-cash chưa có (acceptance 2/pin b,c,d).

## Luật hiển thị (chốt semantics — SIL-1420 pin, không đảo lại)
- Shape QA (balance-only, refund âm): phiếu hiển thị 'Tiền công ty chi bù 43.648 ₫' + 'Chênh lệch sau quyết toán 0 ₫' + 'Công ty thanh toán hoàn ứng' + 'Chiều tiền: Công ty trả — Nhân viên nhận.' (SIL-1420 pins giữ nguyên) + MỚI: diễn giải "công ty còn nợ nhân viên 43.648 ₫ (số dư chưa hoàn ứng) — không phải mất tiền; tiền thật qua Phiếu chi, có dòng Sổ quỹ tại ngày chi" + link 'Lịch sử quyết toán / đảo phiếu'.
- Nhãn 'Còn dư chưa hoàn' (balance > 0, NV đang giữ tiền ứng) được diễn giải đúng hướng tại chỗ: nhân viên hoàn trả qua Phiếu thu.
- ₫ là ký hiệu VND duy nhất trong mọi chuỗi thêm/sửa. Không sàn 16px/44px.

## Pins (red-first trước khi sửa code; QA surfaces)
- a. Slip PT-2611-0034-like (posted→approved→reversed, 'Đã hoàn tác'):
  (i) tuyên bố offset-only ('Không phát sinh tiền quỹ'/'cấn trừ') — assert MEANING;
  (ii) mục 'Lịch sử quyết toán / đảo phiếu': sự kiện hoàn tác (ngày, người, lý do) + bút toán ghi/đảo đối ứng, net 0;
  (iii) diễn giải nghĩa số dư (công ty còn nợ nhân viên 43.648 ₫) + link trail.
  → FE: frontend/src/pages/SettlementPrintPage.fund-trace.test.tsx (mở rộng) + SettlementPrintPage.test.tsx (giữ pin cũ).
- b. Treasury UI + XLSX ngày: phiếu offset-only KHÔNG tạo dòng quỹ (không dòng ma 43.648/65.005 — khớp 4-stage 71 dòng) + không copy nào suy mất tiền; trace rows (nếu có) đánh dấu đối ứng net 0.
  → BE: backend/src/tests/unit/sil1450-offset-no-fund-rows.test.ts (static scan: đường ghi phiếu hoàn ứng không đụng treasuryMovements; listTreasuryLedger chỉ là treasuryMovements; postings FORWARDER-scoped) + net-0 marking pin trong a(ii).
- c. Real-cash branch: trong phạm vi phiếu hoàn ứng KHÔNG có nhánh tiền thật (pin type/branch-level: mọi posting là sổ tạm ứng FORWARDER; dòng quỹ thật chỉ do Phiếu thu/chi tạo ra treasuryMovements kèm dòng đảo reversal — treasury.service.ts) — nêu trung thực trong report.
  → BE: sil1450-offset-no-fund-rows.test.ts (branch statement scan).
- d. Negative pins: slip/export không có claim 'đã ghi quỹ'; shape QA không còn 'Công ty yêu cầu hoàn trả tạm ứng'/'Còn dư (phải hoàn)' đảo chiều; không copy suy mất tiền từ dòng vắng.
  → FE + BE export tests.

## Xác minh (commit này — kết quả)
- Red-first TRƯỚC khi sửa code (2026-11-30_sil1450_red-first_be.txt / _red-first_fe.txt):
  BE sil1450 export render 6 fail (diễn giải / lịch sử+đối ứng / nguồn chi bù+notice / copy đảo
  chiều / nhãn Còn dư chưa hoàn / XLSX) · FE 3 fail (diễn giải / đối ứng net 0 / giải thích
  'Còn dư chưa hoàn') · 5 pass = tuyên bố cấn trừ (21877b3c) + static scans → mutation-proof.
- Sau fix (2026-11-30_sil1450_green_be.txt / _green_fe.txt): BE sil1450 export + scans +
  settlement-trace-mapping (21877b3c) + sil830 + advance-settlement units 28/28 · FE
  fund-trace + SettlementPrintPage.test + settlement-review-policy 32/32.
- Mutation-proof (2026-11-30_sil1450_mutation-proof.txt) 5/5 RED → restore byte-identical:
  M1 gỡ tuyên bố cấn trừ FE · M2 ungating dòng quỹ treasuryMovements trong đường ghi phiếu ·
  M3 đổi tuyên bố bản in · M4 tắt luật hướng tiền balance-only · M5 gỡ dòng đảo reversal.

## Gates
- BE scoped tests 28/28 · FE settlement family 32/32 · `cd frontend && npx tsc -b` 0 lỗi ·
  `cd backend && npx tsc --noEmit` đúng 6 lỗi pre-existing (sil1147-freight-preview-query ×5,
  lcl-group-payable-carrier-derivation ×1) — 0 lỗi mới (2026-11-30_sil1450_tsc_be.txt / _tsc_fe.txt).
- uiux POLISH (mảng copy phiếu): 1 LOW (lặp 'đối ứng/phát sinh tiền quỹ' ở đuôi dòng net —
  đã trim), 0 HIGH/MEDIUM → Approve.

## Not covered bởi hồ sơ này
- UI DRIVEN rung 3 staging: lane không deploy — QA retest trên build chứa commit này: tạo lại flow (duyệt phí 19.319 ₫ → lập PT-2611-0034 → hoàn tác) → phiếu nêu 'Không phát sinh tiền quỹ', mục lịch sử có sự kiện hoàn tác + bút toán đối ứng net 0, diễn giải 'công ty còn nợ nhân viên', Sổ quỹ/XLSX vẫn đúng 71 dòng không có dòng ma (đúng business truth).
- Sửa nội dung Sổ quỹ (tạo dòng trace cho phiếu offset-only) là CẤM theo nghiệm thu (không bịa dòng quỹ).
