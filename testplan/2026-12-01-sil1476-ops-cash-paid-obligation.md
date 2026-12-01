# SIL-1476 — phiếu chi áp khoản trả vào nghĩa vụ nhân viên, chặn trả 2 lần

## Scope

Luồng **phiếu chi** (Kiểm soát phơi phiếu → Báo cáo thu/trả phơi → Xe nhà
Silver Sea → Lô chưa thanh toán) + Báo cáo hoàn ứng / Lập phiếu hoàn ứng.
Repro QA: phí 29.371 ₫ (QA-CASH-DEC01-1710) trả bằng phiếu chi (Sổ quỹ + ví
OPS đúng) nhưng "Còn phải hoàn ứng" vẫn −94.376 ₫ (kỳ vọng −65.005 ₫) và vẫn
mời Lập phiếu hoàn ứng cho toàn bộ — nguy cơ trả 2 lần.

## Luật (Folio ch.6)

- `Còn phải hoàn ứng = Tổng đã ứng − ĐNTT − Đã nộp lại − Đã tất toán qua
  phiếu + Đã chi tiền mặt` — khoản trả bằng tiền thật (phiếu chi FORWARDER
  OUT đã áp vào chi phí) làm GIẢM nghĩa vụ của đúng nhân viên.
- Phần đã trả tiền mặt **không được claim/đòi lại lần hai** (phiếu hoàn ứng,
  picker khoản chi, validator).
- Phiếu cân đối số dư không được đẩ số dư sang phía đối diện — refund vượt
  số còn phải hoàn ứng bị từ chối (chặn trả 2 lần).

## Cases

| # | Case | Kỳ vọng |
|---|------|---------|
| 1 | Nhân viên 2 chi phí 29.371 + 65.005, chưa trả | Còn phải hoàn ứng −94.376, paidOut 0 |
| 2 | Phiếu chi 29.371 áp vào chi phí thứ nhất | Còn phải hoàn ứng −65.005, components.paidOut 29.371 |
| 3 | Lập phiếu hoàn ứng refund −94.376 | 400 "vượt quá số còn phải hoàn ứng", nêu số còn 65.005 |
| 4 | Lập phiếu hoàn ứng refund −65.005 | Ghi nhận; claim đúng 1 lát 65.005 — phần đã trả không claim lại |
| 5 | Sau tất toán | Còn phải hoàn ứng 0; components {paidOut 29.371, settled −65.005} |
| 6 | Component law (unit) | recorded − dntt − returned − settled + paidOut == remainingSigned; dân số eligible = 5 footprint |
| 7 | FE bảng Quỹ cá nhân + drill | cột "Đã chi tiền mặt" + công thức đủ5 thành phần; Σ nhóm drill = ô click |

## Evidence plan

Scoped: `sil1476-ops-cash-paid-obligation.test.ts` (DB thật),
`sil1420-chibu-settlement-story.test.ts` (không vỡ guard),
`sil1146`/`sil1396`/`advance-settlement-eligible-activity` (unit),
`sil1083`/`sil1100`/`sil1098`/`phoi-phieu-party-lots` (hàng xóm),
`CostReconciliationPage`/`OpsReconciliationReportPage` (FE) + tsc cả hai.
Commit trên main, ticket sang QA kèm SHA + test counts. Không deploy.
