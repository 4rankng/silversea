-- SIL-1470: the Phiếu-thu paper số of a driver-store cost row. The
-- declaration flag itself stays evidence_kind = 'RECEIPT' (SIL-769 — that
-- column IS the driver declaration; no is_receipt column is added here).
-- This column only carries the paper number the accounting drawer declares
-- ("Số phiếu thu (tùy chọn)"); the [Đổi sang Hóa đơn] conversion keeps
-- writing the real invoice into invoice_number as before.
ALTER TABLE "driver_incidental_costs" ADD COLUMN "receipt_number" text;
