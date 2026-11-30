import { expenseMetadataColumns } from './expense-metadata';
// ─── Ops field-operations module (docs/prd/OpsVanHanh.docx) ───────────────────
// Personal shipment pins, per-truck ops oversight, cash expenses with receipt
// photos, and settlement batches. Money is numeric(15,0) VND, no decimals.
// Cross-table FKs are application-level per project convention (no
// .references()); only uniqueness within a table is enforced in the DB.
import { boolean, date, index, integer, numeric, pgTable, serial, text, timestamp, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { opsExpenseStatusEnum, opsSettlementStatusEnum } from './_enums';

// Personal bookmark: an Ops pins a shipment (lô) to the top of their own
// /ops/orders list. One row per (user, shipment); unpin deletes the row.
export const userShipmentPins = pgTable('user_shipment_pins', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull(),
  shipmentId: integer('shipment_id').notNull(),
  pinnedAt: timestamp('pinned_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('user_shipment_pins_pair_uniq').on(table.userId, table.shipmentId),
  index('user_shipment_pins_shipment_idx').on(table.shipmentId),
]);

// Admin assigns each truck at most one ACTIVE ops owner; one ops user may own
// many trucks. Reassignment deactivates the previous row for that truck.
export const truckOpsAssignments = pgTable('truck_ops_assignments', {
  id: serial('id').primaryKey(),
  truckId: integer('truck_id').notNull(),
  opsUserId: integer('ops_user_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  assignedAt: timestamp('assigned_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('truck_ops_assignments_active_truck_uniq')
    .on(table.truckId)
    .where(sql`${table.isActive} is true`),
  index('truck_ops_assignments_ops_idx').on(table.opsUserId, table.isActive),
]);

// One cash expense declared by an Ops against a shipment (lô), optionally
// scoped to one container of that lô (null = phí chung lô). Valid saves are
// RECORDED directly; the author may correct an unlinked entry. A recorded
// settlement freezes its entries. Legacy review fields are historical only.
export const opsExpenseEntries = pgTable('ops_expense_entries', {
  ...expenseMetadataColumns(),
  // CR12-04 (SIL-1465) — the Phiếu-thu declaration: is_receipt marks a cash
  // cost backed by a paper phiếu thu instead of an invoice; receipt_number
  // holds that paper's số while invoice_number stays NULL until the
  // [Đổi sang Hóa đơn] conversion overwrites it (V17 guard still applies to
  // non-null numbers). Lives beside the helper columns because
  // expense_metadata_columns also feeds driver_incidental_costs, whose
  // phiếu-thu law stays evidence_kind = 'RECEIPT' (SIL-769) — never these.
  isReceipt: boolean('is_receipt').notNull().default(false),
  receiptNumber: text('receipt_number'),
  id: serial('id').primaryKey(),
  shipmentId: integer('shipment_id').notNull(),
  shipmentContainerId: integer('shipment_container_id'),
  // SIL-881 — the FULL container set of one declaration: K cont + tổng X =
  // ONE row with amount X carrying all K ids (never K rows × X). Exactly one
  // cont keeps both columns in sync; chung lô leaves both NULL. The legacy
  // single column stays authoritative for 1-cont rows so every existing
  // join/keep working unchanged.
  shipmentContainerIds: integer('shipment_container_ids').array(),
  // App-level FK → forwarder_expense_types.code.
  expenseTypeCode: varchar('expense_type_code', { length: 50 }).notNull(),
  amount: numeric('amount', { precision: 15, scale: 0 }).notNull(),
  // Card 20261005 — nullable: a shipment-level accountant expense has no
  // individual payer (the company paid it directly). NULL rows match no user,
  // so wallet/reconciliation aggregations never fold them into someone's
  // advance balance.
  paidById: integer('paid_by_id'),
  paidAt: date('paid_at').notNull(),
  note: text('note'),
  approvalStatus: opsExpenseStatusEnum('approval_status').default('RECORDED').notNull(),
  approvedById: integer('approved_by_id'),
  approvedAt: timestamp('approved_at'),
  rejectionReason: text('rejection_reason'),
  // Set when the entry is frozen into a recorded settlement batch; later
  // expenses fall into the next batch. Incomplete legacy drafts may release
  // their entries through the audited owner-only correction action.
  opsSettlementId: integer('ops_settlement_id'),
  // Q10 (card 20260922_78): owner deletes are soft voids with a mandatory
  // free-text reason — the governed trail sits on the row.
  deletionReason: text('deletion_reason'),
  deletedBy: integer('deleted_by'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('ops_expense_entries_payer_status_idx').on(table.paidById, table.approvalStatus),
  index('ops_expense_entries_shipment_idx').on(table.shipmentId),
  index('ops_expense_entries_settlement_idx').on(table.opsSettlementId),
]);

// Receipt photos for an ops expense. storage_key comes from the shared upload
// pipeline and is served through /api/photos.
export const opsExpensePhotos = pgTable('ops_expense_photos', {
  id: serial('id').primaryKey(),
  opsExpenseId: integer('ops_expense_id').notNull(),
  storageKey: text('storage_key').notNull(),
  uploadedById: integer('uploaded_by_id').notNull(),
  uploadedAt: timestamp('uploaded_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('ops_expense_photos_pair_uniq').on(table.opsExpenseId, table.storageKey),
]);

// Settlement batch: directly records the owner's eligible open expenses after
// validating evidence and exact totals. RECORDED is final; incomplete legacy
// batches remain DRAFT and can be voided with audited release for correction.
// Approval metadata below is retained solely for historical compatibility.
export const opsSettlements = pgTable('ops_settlements', {
  id: serial('id').primaryKey(),
  code: varchar('code', { length: 20 }).notNull(),
  opsUserId: integer('ops_user_id').notNull(),
  status: opsSettlementStatusEnum('status').default('RECORDED').notNull(),
  totalAmount: numeric('total_amount', { precision: 15, scale: 0 }).notNull(),
  note: text('note'),
  approvedById: integer('approved_by_id'),
  approvedAt: timestamp('approved_at'),
  rejectionReason: text('rejection_reason'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('ops_settlements_code_uniq').on(table.code),
  index('ops_settlements_user_idx').on(table.opsUserId, table.status),
]);
