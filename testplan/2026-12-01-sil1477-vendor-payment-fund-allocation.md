# SIL-1477 — trả NCC: bắt quỹ chi + phân bổ vào chi phí + đúng 1 dòng Sổ quỹ

## Scope

Hộp **Ghi thanh toán** (Công nợ phải trả → chi tiết NCC / nhà xe) + POST
`/payments/vendor` (và `/payments/carrier` cùng luật). Repro QA: thanh toán
38.157 ₫ (QA-DEC01-COMPANY-PAY-38157) — AP đóng về 0 ₫ nhưng chi phí vẫn
"Ghi nợ" sau reload, Sổ quỹ/XLSX không có dòng mới, form thiếu ô quỹ chi và
chọn khoản chi.

## Luật (Folio ch.6)

- Mỗi phiếu thu/chi gắn **đúng một nguồn**: thiếu nguồn quỹ hoặc mã giao dịch
  thực tế thì Sổ quỹ không có dòng — bị từ chối TRƯỚC khi ghi ("bắt quỹ chi").
- Đủ quỹ + ngày + mã giao dịch ⇒ **đúng một dòng Sổ quỹ** cho khoản chi.
- **"Số đã thu và đã trả bằng tổng phân bổ"** — áp thanh toán vào chi phí
  được chọn: chọn và đủ phân bổ → "Đã trả" (+ settledByPaymentId); thanh
  toán một phần → phần còn dư giữ nguyên "Ghi nợ".

## Cases

| # | Case | Kỳ vọng |
|---|------|---------|
| 1 | Ghi thanh toán thiếu nguồn quỹ | 400 'Chọn quỹ, ngày và mã giao dịch thực tế.', không dòng Sổ quỹ |
| 2 | Có quỹ + phân bổ 38.157 vào chi phí #1 | đúng 1 dòng Sổ quỹ; chi phí #1 Đã trả + settledByPaymentId; chi phí #2 giữ Ghi nợ |
| 3 | Thanh toán một phần 10.000/20.000 vào chi phí #2 | vẫn Ghi nợ (dư 10.000); 1 dòng Sổ quỹ |
| 4 | FE hộp thoại | ô Quỹ chi (bắt buộc) + chọn khoản chi (tổng phân bổ = số tiền); body mang treasuryAccountId/valueDate/physicalReference + allocations |
| 5 | FE submit | thiếu quỹ/phân bổ → không gửi được |

## Evidence plan

Scoped: `sil1477-vendor-payment-fund-allocation.test.ts` (DB thật),
payment neighbors 30/30 (wire-contract + sil1445 + payment-allocation ×2),
`PayableDetailPage.pay-seed` 2/2, tsc FE + BE. Commit trên main, ticket sang
QA kèm SHA + test counts. Không deploy.
