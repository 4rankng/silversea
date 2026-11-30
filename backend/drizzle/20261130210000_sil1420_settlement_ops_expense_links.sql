-- SIL-1420 (QA F31 #12673, re-bounce 30/11 a795bca4) — phiếu hoàn ứng VƯỢT ỨNG
-- (balance-only, refundAmount < 0) must carry the expense entries it settles,
-- the same story Báo cáo hoàn ứng tells. The chi-bù phiếu is created from the
-- staff's canonical signed balance, whose overspend is made of confirmed
-- employee-paid ops expense entries (ops_expense_entries, the report's ĐNTT
-- population) — a universe advance_settlements had no link table for, which is
-- why the phiếu stored no expense linkage at all.
-- This table freezes that provenance at creation: which entry, and the slice
-- of it this phiếu records (allocated_amount — same slice law as
-- advance_settlement_requests.allocated_amount), plus a display snapshot so a
-- phiếu keeps describing what it settled even after the entry is corrected or
-- voided later. Reversal never deletes the rows: a REVERSED phiếu releases the
-- slices purely through its status (live-phiếu claim checks exclude
-- VOIDED/REVERSED), so Hoàn tác restores the balance exactly as before.
CREATE TABLE IF NOT EXISTS "advance_settlement_ops_expenses" (
	"id" serial PRIMARY KEY,
	"settlement_id" integer NOT NULL,
	"ops_expense_entry_id" integer NOT NULL,
	"allocated_amount" numeric(15, 0) DEFAULT '0' NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "advance_settlement_ops_expense_uniq" UNIQUE("settlement_id","ops_expense_entry_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "adv_settlement_ops_expense_entry_idx" ON "advance_settlement_ops_expenses" ("ops_expense_entry_id");
