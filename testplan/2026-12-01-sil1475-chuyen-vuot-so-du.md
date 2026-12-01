# SIL-1475 — Chặn thanh toán lương vượt số dư payable CÒN LẠI trước khi post

## Scope

Hộp **Ghi thanh toán lương** (Accounting → Lương và chấm công) + guard
`recordDriverPayoutTx`. Repro QA: kỳ còn 84.761 ₫, nhập 84.762 ₫ + quỹ tiền
mat R2-F2 → thanh toán vẫn post (Treasury/XLSX 84.762 ₫ ra, Payroll 100.001 ₫
đã trả, còn −1 ₫), không có thao tác hoàn tác.

## Luật (Folio ch.6 "Thời điểm trả tiền")

- Hệ thống **chặn chi vượt số tiền còn phải trả** — số tiền > số dư payable
  CÒN LẠI thì bị từ chối **trước khi post**; không nới `+1` làm tròn.
- Bị từ chối ⇒ số dư không đổi (không phát sinh dòng ledger/Sổ quỹ).
- Khoản thanh toán **ghi nhận kỳ lương mà nó thuộc về** (kỳ đích theo ngày chi,
  cùng luật `payoutPeriodLabel` / bucket backend).

## Cases

| # | Case | Kỳ vọng |
|---|------|---------|
| 1 | BE unit guard stub: amount = balance | pass |
| 2 | BE unit guard stub: amount = balance + 1 (84.762 vs 84.761) | 422 |
| 3 | BE unit guard stub: amount ≫ balance | 422, message nêu lái xe + còn + nhập |
| 4 | BE integration (sil1419): trả 14.239 với 100.000 confirm | ok, còn 85.761 |
| 5 | BE integration: amount = 85.762 (= còn + 1) | 422, số dư vẫn 85.761 |
| 6 | BE integration: amount = 85.763 | 422, message nêu lái xe + số dư |
| 7 | FE hộp thoại: nhập 85.762 với 85.761 còn lại | hiện lỗi "Số tiền vượt số dư còn phải trả", khóa nút Ghi nhận, không gọi API |
| 8 | FE hộp thoại: nhập ≤ số dư | không lỗi; gửi được; note mang "Kỳ lương MM/YYYY" |

## Evidence plan

Scoped: `b1-driver-payout.test.ts`, `sil1419-driver-payable-law.test.ts`,
`driver-payout-breakdown.test.tsx` + `tsc` cả BE lẫn FE. Commit trên main,
ticket sang QA kèm SHA + test counts. Không deploy.
