-- CR12-03: per-trip accountant note on the phoi-phieu board (SIL-1464).
-- Read-only dispatch notes (shipments.customer_notes / operational_notes)
-- stay untouched; this column is the accountant's own note field.
ALTER TABLE "trip_financial_state" ADD COLUMN "phoi_accountant_note" text;
