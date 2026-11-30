-- CR12-04: 'Phiếu thu' declaration on invoice-bearing cost stores (SIL-1465).
-- driver_incidental_costs keeps its existing evidence_kind = 'RECEIPT' law.
-- is_receipt = the declaration flag; receipt_number holds the paper phiếu thu
-- số while invoice_number stays NULL until the [Đổi sang Hóa đơn] conversion
-- overwrites it with the real invoice (audit log carries old -> new).
ALTER TABLE "ops_expense_entries" ADD COLUMN "is_receipt" boolean NOT NULL DEFAULT false;
ALTER TABLE "ops_expense_entries" ADD COLUMN "receipt_number" text;
ALTER TABLE "trip_expenses" ADD COLUMN "is_receipt" boolean NOT NULL DEFAULT false;
ALTER TABLE "trip_expenses" ADD COLUMN "receipt_number" text;
ALTER TABLE "expenses" ADD COLUMN "is_receipt" boolean NOT NULL DEFAULT false;
ALTER TABLE "expenses" ADD COLUMN "receipt_number" text;
