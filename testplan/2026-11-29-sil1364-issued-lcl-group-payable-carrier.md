# SIL-1364 (FIN-04) — Hồi quy: đợt phải trả của nhóm LCL ĐÃ phát lệnh giữ nhà xe

Ngày: 2026-11-29 · QA wave "SS QA 29 Nov 005" · FIN-04 · khối P1

## Lỗi báo cáo

CUS ghép 2 bill LCL (QA-R12-LCL-A/B, cước thu khách 180.000₫) → Điều phối
"Gán xe nhóm" với nhà xe 'QA R12 Carrier' 90.000₫ → phát lệnh CẢ HAI đơn
(nhàxe hiện đúng trên cả 2 dòng trong list Điều phối) → khóa 2 lô → Kế toán
chọn cả 2, Chọn Debit, tick **Phải trả**.

Quan sát (trên build trước fix `ad8770d1`): ô Nhà xe TRỐNG + note "Chốt phải
trả yêu cầu các lô cùng một nhà xe", Số tiền "Chưa xác định", nút Chốt đợt
disabled — dù cả 2 lô đã phát lệnh cùng một nhà xe. Đ-legged payable không thể
chốt.

Nguyên nhân gốc: chốt-debit board và `createDebitSettlementRound` trước đây
chỉ suy ra nhà xe từ CHUYẾN (trips); nhóm "Gán xe nhóm" lưu thân phận nhà xe
trên kênh "phân bổ xe" (shipment_fulfillments) + `shipments.cost_group_*`, còn
chuyến phát lệnh chỉ mang loại xe + tiền — nên payable không thấy nhà xe nào.
Fix `ad8770d1` (đã trên main): MỘT derivation dùng chung
(`lotCarrierKeys` — `debit-settlement-shared.ts`) đọc thân phận nhóm đã lưu
cho CẢ board lẫn guard chốt; cột Phải trả fallback theo giá nhóm đã lưu
(Lô 1 = `cost_group_freight_manual` → plan cost, lô phụ 2..N = 0₫ "nhảy tiền").

## Kỳ vọng (Folio §5.5.5, §9.4, Rule 8)

- Ô Nhà xe điền sẵn 'QA R12 Carrier'; đúng 1 carrier key trên cả 2 dòng →
  hết note, hết "Chưa xác định", Chốt đợt mở.
- Chốt Phải trả tạo ĐÚNG MỘT khoản 90.000₫ cho chuyến (Lô 1 = 90.000₫, lô phụ
  = 0₫); chiều Phải thu của cùng selection = 180.000₫ → margin 90.000₫.
- Chốt thành công; mở lại 2 tài liệu đối chiếu margin khớp.

## Trường hợp hồi quy

| # | Bước | Kỳ vọng |
|---|---|---|
| R1 | Nhóm LCL đã phát lệnh, board chốt-debit | `phanXe` gọi tên nhà xe điều phối; `carrierKeys` = ['CUST:<id>'] trên cả thành viên |
| R2 | Cột Phải trả của nhóm | Lô 1 = cước nhóm đã lưu (nhập tay thắng bảng giá); lô phụ 0₫; thiếu giá nhóm → ô "Chưa xác định" (không bịa 0₫) |
| R3 | Chọn Debit tick Phải trả | không có note "cùng một nhà xe"; Số tiền 90.000₫; Chốt đợt enabled; body chốt `{direction:'TRA', shipmentIds:[cả 2 lô]}` |
| R4 | Phát lệnh lại (đổi nhà xe ngoài) trên 1 thành viên | nhóm VẪN giữ nhà xe đã lưu của điều phối (nhà xe không bị nhóm tái định danh) |
| R5 | Lô vẫn không suy ra được nhà xe | vẫn chặn, nêu TÊN lô ("chưa có phân xe …") |
| R6 | Chốt TRA thật qua `createDebitSettlementRound` | `carrierKey` = CUST:<nhà xe>, amount 90.000₫, per-lot bases 90.000₫/0₫ |

## Bằng chứng & pin

- Repro đầu-đầu-cuối qua service thật (rev merge 180k → gán nhóm EXTERNAL 90k
  → phát lệnh cascade → board → chốt TRA): carrierKey CUST:<id>, amount
  90.000₫, board 180.000₫/90.000₫/0₫ — chạy trên DB dev local, fixture dọn
  sạch (đợt chạy 29/11).
- BE unit: `backend/src/tests/unit/debit-lot-carrier-plan-law.test.ts`
  (issued-group shapes: R1/R4 — 14/14).
- BE integration: `backend/src/tests/lcl-group-payable-carrier-derivation.test.ts`
  (board + chốt 90.000₫/0₫, chặn theo tên lô — 2/2).
- FE dialog: `frontend/src/pages/accounting/DebitSettlementRoundDialog.sil1364-issued-payable.test.tsx`
  (R3/R5 ở mặt hộp thoại, số QA thật — 3/3).

## Bounce 29/11 — SSQA5-A / QA-R13 / SSQA6-C đều là build 134baa67 stale

Cả 4 fail sau (#12262 SSQA5-A, #12291 hoapt, #12414 QA-R13, #12457 SSQA6-C)
đều đo trên **staging build 134baa67** — git topology: `134baa67` (12:22:35
+0800) là TRƯỚC `458c278a` (19:28:58 +0800, commit mang wire
carrierKeys/phanXe/carrierPayable cho `debit-merge` + adapter 2 surface).
Phép đo "0 lần xuất hiện carrier trong payload GET /api/accounting/debit-merge"
là contract ĐÚNG của build trước `458c278a` — không phải thiếu fix trên main.

Re-run trên main (sau các lane song song): BE unit
debit-lot-carrier-plan-law + debit-merge-live-scope + debit-board-rate-overrides
38/38 · integration (dev DB) lcl-group-payable-carrier-derivation +
debit-merge-member-zero-law 5/5 (đúng repro QA: 2 bill LCL cùng nhóm, carrier
gán bên Dispatch, trips không identity → ô nhà xe điền sẵn, chốt TRA
90.000 ₫/0 ₫) · FE DebitSettlementRoundDialog (+sil1364/sil1395) +
DebitMergePage + ShipmentDebitPage + DebitNotePreviewDialog 21 files/123
tests xanh. Ghi nhận ngoài scope: debit-round-payable-ledger 'THU round … BKS
báo khách' fail SẴN CÓ (fixture thiếu amount, lane SIL-1363 — đã ghi nhận
#12364).

Retest cần build chứa `458c278a` trở đi (fix chain trên main:
`ad8770d1` + `458c278a` + pin `82a99c94`).
