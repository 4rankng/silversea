-- SIL-1465 (CR12-04) — [Đổi sang Hóa đơn] chống trùng Số HĐ TRÊN CÙNG LÔ
-- ("áp chống trùng Số HĐ trên cùng lô theo V17", Folio Ch.6): đường ĐỔI chỉ
-- ghi nhãn một nghĩa vụ đã có, không tạo tiền — một hóa đơn giấy có thể che
-- nhiều lô (cùng lập luận CR-011 §5.1.6 đã miễn kho driver). Luật SIL-1101
-- (K2.119 — nhân đôi nghĩa vụ thanh toán) giữ nguyên trên MỌI đường TẠO:
-- assertInvoiceNumberAvailable + advisory lock trong
-- invoice-number-conflict.service không đổi. Hai index backing của chi phí
-- thu hẹp theo lô/chuyến để đường ĐỔI sang lô khác không vấp 23505
-- (withInvoiceNumberUniqueGuard vẫn map 23505 còn sót về luật per-lô).
-- ops: per-lô (shipment_id, số HĐ fold); trip: per-chuyến (trip_id, số HĐ
-- fold) vì lô của trip nằm ở bảng trips (không index chéo bảng được) —
-- luật per-lô đầy đủ cho trip nằm ở code (assertInvoiceNumberFreeOnLot).
-- invoice_tracking_live_invoice_number_key giữ nguyên: các đường tạo của
-- bảng theo dõi hóa đơn vẫn là luật ledger-wide.
DROP INDEX IF EXISTS "ops_expense_entries_live_invoice_number_key";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ops_expense_entries_lot_invoice_number_key"
  ON "ops_expense_entries" (shipment_id, regexp_replace(lower("invoice_number"), '[[:space:]]+', '', 'g'))
  WHERE "invoice_number" IS NOT NULL AND "approval_status" NOT IN ('VOIDED', 'REJECTED');--> statement-breakpoint
DROP INDEX IF EXISTS "trip_expenses_live_invoice_number_key";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "trip_expenses_trip_invoice_number_key"
  ON "trip_expenses" (trip_id, regexp_replace(lower("invoice_number"), '[[:space:]]+', '', 'g'))
  WHERE "invoice_number" IS NOT NULL AND "approval_status" NOT IN ('VOIDED', 'REJECTED');
