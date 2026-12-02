// Receipt-tracking service (CR12-04 / SIL-1465) — THEO DÕI PHIẾU THU.
//
// One read that aggregates EVERY Phiếu-thu declaration across the four cost
// stores: ops_expense_entries + trip_expenses + expenses rows carrying
// is_receipt = true, plus driver_incidental_costs rows whose phiếu-thu law is
// evidence_kind = 'RECEIPT' (SIL-769 — that column IS the driver declaration;
// the driver store has no is_receipt columns and never gets one).
//
// Status is derived, never stored: invoiceNumber null → CHO_DOI (chờ đổi),
// non-null → DA_DOI (đã đổi). The [Đổi sang Hóa đơn] conversion overwrites
// the source row IN PLACE (never a second cost row, never a money movement),
// applying the V17 invoice-number dedup ON THE CONVERTING ROW'S LOT (CR12-04
// SIL-1465: "áp chống trùng Số HĐ trên cùng lô theo V17" — Folio Ch.6 checks
// the lot; one paper may cover two lots, the CR-011 §5.1.6 rationale. The
// SIL-1101 ledger-wide law — K2.119's duplicate-payment harm — stays on every
// CREATION lane). is_receipt stays true after the conversion so the row remains
// listed — now as DA_DOI — and every wire reading invoice numbers (phoi-phieu,
// wallet, debit) sees the new number after a refetch.
//
// The audit trail rides two layers: the declareMaterialWrite/idempotency
// middleware captures actor + payload, and the conversion writes an
// EXPENSE_ACCOUNTING_UPDATED-style auditLogs row with old -> new values.

import { aliasedTable, and, eq, isNotNull, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { db, type Executor } from '../db';
import * as s from '../db/schema';
import { ApiError } from '../errors';
import {
  assertInvoiceNumberAvailable,
  withInvoiceNumberUniqueGuard,
} from './invoice-number-conflict.service';
import { acquireAdvisoryLock, lockKeys } from './advisory-lock.service';
import { normalizeOpsInvoiceNumber } from './ops-invoice-number';
import { duplicateOpsInvoiceMessage } from './ops-expenses.service';

export type ReceiptSourceKind = 'OPS' | 'TRIP' | 'EXPENSE' | 'DRIVER';
export type ReceiptTrackingStatus = 'CHO_DOI' | 'DA_DOI';

/** The tracking wire row (CR12-04 contract shape — FE is built against it). */
export interface ReceiptTrackingRow {
  sourceKind: ReceiptSourceKind;
  sourceId: number;
  spentAt: string | null;
  customerName: string | null;
  customerShortName: string | null;
  billBooking: string | null;
  containerNo: string | null;
  feeLabel: string;
  amount: number;
  receiptNumber: string | null;
  payerName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  status: ReceiptTrackingStatus;
  updatedAt: string;
}

export interface ReceiptTrackingListFilters {
  from?: string;
  to?: string;
  status?: ReceiptTrackingStatus;
  customerId?: number;
  q?: string;
}

export interface ReceiptTrackingList {
  rows: ReceiptTrackingRow[];
  grand: { count: number; amount: number; choDoiCount: number; daDoiCount: number };
}

const DEAD_ENTRY_STATUSES = ['VOIDED', 'REJECTED'] as const;

/** Derived, never stored: a row without an invoice still awaits the exchange.
 *  Four stores project through this one law so no store can drift. */
function statusOf(invoiceNumber: string | null): ReceiptTrackingStatus {
  return invoiceNumber == null ? 'CHO_DOI' : 'DA_DOI';
}

/** Display key of a lot: IMPORT shows the Bill, EXPORT the Booking, falling
 *  back to the other so the cell never hides data (the house bill-or-booking
 *  law shared by the phoi-phieu/debit surfaces — a local copy, the original
 *  is module-private in cus-workspace-mapping.service). */
function billOrBookingOf(
  tradeDirection: 'IMPORT' | 'EXPORT' | null,
  blNumber: string | null,
  bookingRef: string | null,
): string | null {
  const bill = blNumber?.trim() || null;
  const booking = bookingRef?.trim() || null;
  return tradeDirection === 'EXPORT' ? (booking ?? bill) : (bill ?? booking);
}

// ── Per-store projections ───────────────────────────────────────────────────
// Each store selects the same logical shape; the spent date is the store's own
// display date (the one its page shows): paid_at for Ops, the hydrate law's
// expense_date-else-departure for trips, expense_date for company expenses,
// occurred_at for driver costs.

/** The payer account of an OPS_ADVANCE trip expense and of a driver-paid
 *  incidental cost — both `users`, aliased per role (the aliasedTable
 *  convention ops-expenses.service uses for its factory joins). */
const forwarderUsers = aliasedTable(s.users, 'rt_forwarder_user');
const driverUsers = aliasedTable(s.users, 'rt_driver_user');

interface StoreRawRow {
  sourceId: number;
  spentAt: string | null;
  customerName: string | null;
  customerShortName: string | null;
  tradeDirection: 'IMPORT' | 'EXPORT' | null;
  blNumber: string | null;
  bookingRef: string | null;
  containerNo: string | null;
  feeLabel: string;
  amount: string;
  receiptNumber: string | null;
  payerName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  updatedAt: Date;
}

/** The wire spells dates YYYY-MM-DD (contract shape): a driver/DB layer may
 *  hand back a full timestamp for a date column — cut it to the date part. */
function dateOnly(value: unknown): string | null {
  if (value == null) return null;
  const text = value instanceof Date ? value.toISOString() : String(value);
  return text.slice(0, 10) || null;
}

function rowOfStore(kind: ReceiptSourceKind, billBooking: string | null, raw: StoreRawRow): ReceiptTrackingRow {
  return {
    sourceKind: kind,
    sourceId: raw.sourceId,
    spentAt: dateOnly(raw.spentAt),
    customerName: raw.customerName,
    customerShortName: raw.customerShortName,
    billBooking,
    containerNo: raw.containerNo,
    feeLabel: raw.feeLabel,
    amount: Number(raw.amount),
    receiptNumber: raw.receiptNumber,
    payerName: raw.payerName,
    invoiceNumber: raw.invoiceNumber,
    invoiceDate: dateOnly(raw.invoiceDate),
    status: statusOf(raw.invoiceNumber),
    updatedAt: raw.updatedAt.toISOString(),
  };
}

const opsSelection = {
  sourceId: s.opsExpenseEntries.id,
  spentAt: s.opsExpenseEntries.paidAt,
  customerName: s.customers.name,
  customerShortName: s.customers.shortName,
  tradeDirection: s.shipments.tradeDirection,
  blNumber: s.shipments.blNumber,
  bookingRef: s.shipments.bookingRef,
  containerNo: s.shipmentContainers.containerNumber,
  feeLabel: sql<string>`coalesce(nullif(btrim(${s.opsExpenseEntries.feeName}), ''), ${s.forwarderExpenseTypes.name}, ${s.opsExpenseEntries.expenseTypeCode})`,
  amount: s.opsExpenseEntries.amount,
  receiptNumber: s.opsExpenseEntries.receiptNumber,
  payerName: s.users.fullName,
  invoiceNumber: s.opsExpenseEntries.invoiceNumber,
  invoiceDate: s.opsExpenseEntries.invoiceDate,
  updatedAt: s.opsExpenseEntries.updatedAt,
};

function opsFrom(executor: Executor) {
  return executor.select(opsSelection)
    .from(s.opsExpenseEntries)
    .leftJoin(s.shipments, eq(s.shipments.id, s.opsExpenseEntries.shipmentId))
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.opsExpenseEntries.shipmentContainerId))
    .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
    .leftJoin(s.users, eq(s.users.id, s.opsExpenseEntries.paidById));
}

const tripSelection = {
  sourceId: s.tripExpenses.id,
  spentAt: sql<string | null>`coalesce(${s.tripExpenses.expenseDate}, ${s.trips.departureDate})`,
  customerName: s.customers.name,
  customerShortName: s.customers.shortName,
  tradeDirection: s.shipments.tradeDirection,
  blNumber: s.shipments.blNumber,
  bookingRef: s.shipments.bookingRef,
  containerNo: s.tripExpenses.containerNumber,
  feeLabel: sql<string>`coalesce(nullif(btrim(${s.tripExpenses.feeName}), ''), ${s.tripExpenses.expenseType})`,
  amount: s.tripExpenses.buyAmount,
  receiptNumber: s.tripExpenses.receiptNumber,
  // Payer law mirrors ensureTripExpenseAccountingSource: OPS_ADVANCE = the
  // forwarder user, supplier = the vendor, company-paid = nobody.
  payerName: sql<string | null>`case when ${s.tripExpenses.settlementMethod} = 'OPS_ADVANCE'
    then ${forwarderUsers.fullName} else ${s.suppliers.name} end`,
  invoiceNumber: s.tripExpenses.invoiceNumber,
  invoiceDate: s.tripExpenses.invoiceDate,
  updatedAt: s.tripExpenses.updatedAt,
};

function tripFrom(executor: Executor) {
  return executor.select(tripSelection)
    .from(s.tripExpenses)
    .innerJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
    .leftJoin(s.customers, eq(s.customers.id, s.trips.customerId))
    .leftJoin(s.shipments, eq(s.shipments.id, s.trips.shipmentId))
    .leftJoin(forwarderUsers, eq(forwarderUsers.id, s.tripExpenses.forwarderId))
    .leftJoin(s.suppliers, eq(s.suppliers.id, s.tripExpenses.supplierId));
}

const expenseSelection = {
  sourceId: s.expenses.id,
  spentAt: s.expenses.expenseDate,
  // The company-expense store has no lot/customer linkage — those wire fields
  // are null by store shape (the contract's per-store escape hatch).
  customerName: sql<string | null>`null`,
  customerShortName: sql<string | null>`null`,
  tradeDirection: sql<'IMPORT' | 'EXPORT' | null>`null`,
  blNumber: sql<string | null>`null`,
  bookingRef: sql<string | null>`null`,
  containerNo: sql<string | null>`null`,
  feeLabel: sql<string>`coalesce(${s.expenseCategories.name}, 'Chi phí công ty')`,
  amount: s.expenses.amount,
  receiptNumber: s.expenses.receiptNumber,
  payerName: s.suppliers.name,
  // The store's invoice reference IS receipt_id ("Mã biên lai" — the audit
  // trail names it Số hóa đơn); there is no separate invoice column.
  invoiceNumber: s.expenses.receiptId,
  invoiceDate: sql<string | null>`null`,
  updatedAt: s.expenses.updatedAt,
};

function expenseFrom(executor: Executor) {
  return executor.select(expenseSelection)
    .from(s.expenses)
    .leftJoin(s.expenseCategories, eq(s.expenseCategories.id, s.expenses.categoryId))
    .leftJoin(s.suppliers, eq(s.suppliers.id, s.expenses.supplierId));
}

const driverSelection = {
  sourceId: s.driverIncidentalCosts.id,
  spentAt: s.driverIncidentalCosts.occurredAt,
  customerName: s.customers.name,
  customerShortName: s.customers.shortName,
  tradeDirection: s.shipments.tradeDirection,
  blNumber: s.shipments.blNumber,
  bookingRef: s.shipments.bookingRef,
  containerNo: sql<string | null>`null`,
  feeLabel: sql<string>`coalesce(nullif(btrim(${s.driverIncidentalCosts.feeName}), ''), ${s.driverIncidentalCosts.costType})`,
  amount: s.driverIncidentalCosts.amount,
  // The declaration IS evidence_kind='RECEIPT' (SIL-769); SIL-1470 added the
  // paper số the accounting drawer declares alongside it (receipt_number).
  receiptNumber: s.driverIncidentalCosts.receiptNumber,
  // SIL-1465 QA retest (comment 13738) — "Người chi / Bộ phận" must identify
  // the spender of a driver-created row: the driver, whatever the settlement
  // later decides (the sheet's follow-up handle — "—" failed the retest on
  // both driver rows). Card 20261005's "company-paid names nobody" display
  // rule is superseded for THIS column only; payerKind keeps its settlement
  // semantics. A driver without a linked account falls back to the drivers
  // sheet name.
  payerName: sql<string | null>`coalesce(${driverUsers.fullName}, ${s.drivers.name})`,
  invoiceNumber: s.driverIncidentalCosts.invoiceNumber,
  invoiceDate: s.driverIncidentalCosts.invoiceDate,
  updatedAt: s.driverIncidentalCosts.createdAt,
};

function driverFrom(executor: Executor) {
  return executor.select(driverSelection)
    .from(s.driverIncidentalCosts)
    .innerJoin(s.trips, eq(s.trips.id, s.driverIncidentalCosts.tripId))
    .leftJoin(s.customers, eq(s.customers.id, s.trips.customerId))
    .leftJoin(s.shipments, eq(s.shipments.id, s.trips.shipmentId))
    .leftJoin(s.drivers, eq(s.drivers.id, s.driverIncidentalCosts.driverId))
    .leftJoin(driverUsers, eq(driverUsers.id, s.drivers.userId));
}

export async function listReceiptTracking(filters: ReceiptTrackingListFilters = {}): Promise<ReceiptTrackingList> {
  const customerId = filters.customerId;
  const [opsRaw, tripRaw, expenseRaw, driverRaw] = await Promise.all([
    opsFrom(db).where(and(
      eq(s.opsExpenseEntries.isReceipt, true),
      notInArray(s.opsExpenseEntries.approvalStatus, [...DEAD_ENTRY_STATUSES]),
      customerId != null ? eq(s.shipments.customerId, customerId) : undefined,
    )),
    tripFrom(db).where(and(
      eq(s.tripExpenses.isReceipt, true),
      notInArray(s.tripExpenses.approvalStatus, [...DEAD_ENTRY_STATUSES]),
      customerId != null ? eq(s.trips.customerId, customerId) : undefined,
    )),
    // A customerId filter names a lot's customer; company expenses carry no
    // lot, so the filter drops the store entirely instead of guessing.
    customerId != null
      ? Promise.resolve<StoreRawRow[]>([])
      : expenseFrom(db).where(and(
          eq(s.expenses.isReceipt, true),
          notInArray(s.expenses.approvalStatus, [...DEAD_ENTRY_STATUSES]),
          isNull(s.expenses.deletedAt),
        )),
    driverFrom(db).where(and(
      eq(s.driverIncidentalCosts.evidenceKind, 'RECEIPT'),
      customerId != null ? eq(s.trips.customerId, customerId) : undefined,
    )),
  ]);

  let rows: ReceiptTrackingRow[] = [
    ...opsRaw.map((raw) => rowOfStore('OPS', billOrBookingOf(raw.tradeDirection, raw.blNumber, raw.bookingRef), raw)),
    ...tripRaw.map((raw) => rowOfStore('TRIP', billOrBookingOf(raw.tradeDirection, raw.blNumber, raw.bookingRef), raw)),
    ...expenseRaw.map((raw) => rowOfStore('EXPENSE', null, raw)),
    ...driverRaw.map((raw) => rowOfStore('DRIVER', billOrBookingOf(raw.tradeDirection, raw.blNumber, raw.bookingRef), raw)),
  ];

  if (filters.from) rows = rows.filter((row) => row.spentAt != null && row.spentAt >= filters.from!);
  if (filters.to) rows = rows.filter((row) => row.spentAt != null && row.spentAt <= filters.to!);
  if (filters.status) rows = rows.filter((row) => row.status === filters.status);
  const q = filters.q?.trim().toLowerCase();
  if (q) {
    rows = rows.filter((row) =>
      (row.billBooking ?? '').toLowerCase().includes(q)
      || (row.containerNo ?? '').toLowerCase().includes(q)
      || (row.receiptNumber ?? '').toLowerCase().includes(q));
  }

  // CHO_DOI first, then spent date descending (nulls last); sourceKind +
  // sourceId keep the order deterministic across refetches.
  const statusRank = (row: ReceiptTrackingRow) => (row.status === 'CHO_DOI' ? 0 : 1);
  rows.sort((a, b) => {
    if (statusRank(a) !== statusRank(b)) return statusRank(a) - statusRank(b);
    if ((a.spentAt ?? '') !== (b.spentAt ?? '')) return (a.spentAt ?? '') < (b.spentAt ?? '') ? 1 : -1;
    if (a.sourceKind !== b.sourceKind) return a.sourceKind < b.sourceKind ? -1 : 1;
    return a.sourceId - b.sourceId;
  });

  const grand = {
    count: rows.length,
    amount: rows.reduce((sum, row) => sum + (Number.isFinite(row.amount) ? row.amount : 0), 0),
    choDoiCount: rows.filter((row) => row.status === 'CHO_DOI').length,
    daDoiCount: rows.filter((row) => row.status === 'DA_DOI').length,
  };
  return { rows, grand };
}

// ── [Đổi sang Hóa đơn] conversion ───────────────────────────────────────────

export interface ReceiptTrackingConvertInput {
  sourceKind: ReceiptSourceKind;
  sourceId: number;
  invoiceNumber: string;
  invoiceDate: string | null;
  note: string | null;
}

/** V17 law surface for the conversion: the ledger-wide refusal (the 400 with
 *  the Vietnamese naming message) and the DB-index race both land here — the
 *  contract pins the convert route to surface them as 409 with the SAME
 *  message. Any other error passes untouched. */
async function convertWithConflictMapping<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ApiError && err.statusCode === 400 && err.payload?.code === 'EXPENSE_INVOICE_NUMBER_CONFLICT') {
      throw new ApiError(409, err.message, undefined, { code: 'EXPENSE_INVOICE_NUMBER_CONFLICT' });
    }
    throw err;
  }
}

function missingRowError(kind: ReceiptSourceKind): ApiError {
  return new ApiError(404, `Không tìm thấy khoản chi cần đổi (${kind}).`);
}

/** CR12-04 (SIL-1465) — the [Đổi sang Hóa đơn] dedup scope is THE LOT ("áp
 *  chống trùng Số HĐ trên cùng lô theo V17"; Folio Ch.6 checks the lot). The
 *  convert labels an obligation that already exists — no second row, no money
 *  movement — so the SIL-1101 ledger-wide law (K2.119's duplicate-payment
 *  harm) stays on every CREATION lane while here one paper may legitimately
 *  cover two lots (the CR-011 §5.1.6 rationale, already law for the driver
 *  store). The lot's live rows in the OPS + TRIP + DRIVER stores conflict —
 *  every cost store joins the per-lô scan (QA 1939: the driver store's
 *  CR-011 exemption let two rows of one lot carry one number); the driver
 *  store stays exempt only from the CREATION lanes' ledger-wide law and from
 *  any DB unique index. A row with no lot
 *  (supplier bills, shipmentless trips) keeps the ledger-wide law: there is
 *  no lot to scope to. Same case/space-insensitive fold as everywhere;
 *  voided/rejected rows never conflict. The folded-number advisory lock
 *  serializes this check against the creation lanes' check-then-insert the
 *  same way assertInvoiceNumberAvailable does. */
async function assertInvoiceNumberFreeOnLot(
  executor: Executor,
  invoiceNumber: string,
  shipmentId: number | null,
  exclude: { sourceKind: ReceiptSourceKind; sourceId: number },
): Promise<void> {
  const normalized = normalizeOpsInvoiceNumber(invoiceNumber);
  if (normalized === '') return;
  await acquireAdvisoryLock(executor, lockKeys.invoiceNumber(normalized));
  if (shipmentId == null) {
    await assertInvoiceNumberAvailable(executor, invoiceNumber,
      exclude.sourceKind === 'TRIP' ? { excludeTripExpenseId: exclude.sourceId } : {});
    return;
  }
  const [opsHit] = await executor.select({ invoiceNumber: s.opsExpenseEntries.invoiceNumber })
    .from(s.opsExpenseEntries)
    .where(and(
      eq(s.opsExpenseEntries.shipmentId, shipmentId),
      isNotNull(s.opsExpenseEntries.invoiceNumber),
      notInArray(s.opsExpenseEntries.approvalStatus, ['VOIDED', 'REJECTED']),
      sql`regexp_replace(lower(${s.opsExpenseEntries.invoiceNumber}), '[[:space:]]+', '', 'g') = ${normalized}`,
      exclude.sourceKind === 'OPS' ? ne(s.opsExpenseEntries.id, exclude.sourceId) : undefined,
    ))
    .orderBy(s.opsExpenseEntries.id)
    .limit(1);
  if (opsHit) {
    throw new ApiError(409, duplicateOpsInvoiceMessage(invoiceNumber), undefined,
      { code: 'INVOICE_NUMBER_DUPLICATE_ON_LOT', invoiceNumber: opsHit.invoiceNumber });
  }
  const [tripHit] = await executor.select({ invoiceNumber: s.tripExpenses.invoiceNumber })
    .from(s.tripExpenses)
    .innerJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
    .where(and(
      eq(s.trips.shipmentId, shipmentId),
      isNotNull(s.tripExpenses.invoiceNumber),
      notInArray(s.tripExpenses.approvalStatus, ['VOIDED', 'REJECTED']),
      sql`regexp_replace(lower(${s.tripExpenses.invoiceNumber}), '[[:space:]]+', '', 'g') = ${normalized}`,
      exclude.sourceKind === 'TRIP' ? ne(s.tripExpenses.id, exclude.sourceId) : undefined,
    ))
    .orderBy(s.tripExpenses.id)
    .limit(1);
  if (tripHit) {
    throw new ApiError(409, duplicateOpsInvoiceMessage(invoiceNumber), undefined,
      { code: 'INVOICE_NUMBER_DUPLICATE_ON_LOT', invoiceNumber: tripHit.invoiceNumber });
  }
  // QA 1939 (SIL-1465 FAIL limb) — the driver store was exempt from conflict
  // scans entirely (CR-011), so two driver rows of ONE lot could convert the
  // same paper number and mint it twice. The per-lô law covers every cost
  // store on the lot ("kể cả qua dòng khác của lô"); the CR-011 §5.1.6
  // exemption survives only as CROSS-lô freedom — rows of another lot never
  // reach this scan. No approval filter: the store has no void/reject state.
  const [driverHit] = await executor.select({ invoiceNumber: s.driverIncidentalCosts.invoiceNumber })
    .from(s.driverIncidentalCosts)
    .innerJoin(s.trips, eq(s.trips.id, s.driverIncidentalCosts.tripId))
    .where(and(
      eq(s.trips.shipmentId, shipmentId),
      isNotNull(s.driverIncidentalCosts.invoiceNumber),
      sql`regexp_replace(lower(${s.driverIncidentalCosts.invoiceNumber}), '[[:space:]]+', '', 'g') = ${normalized}`,
      exclude.sourceKind === 'DRIVER' ? ne(s.driverIncidentalCosts.id, exclude.sourceId) : undefined,
    ))
    .orderBy(s.driverIncidentalCosts.id)
    .limit(1);
  if (driverHit) {
    throw new ApiError(409, duplicateOpsInvoiceMessage(invoiceNumber), undefined,
      { code: 'INVOICE_NUMBER_DUPLICATE_ON_LOT', invoiceNumber: driverHit.invoiceNumber });
  }
}

/**
 * Overwrite the source row's invoice identity IN PLACE. The is_receipt flag
 * and every amount/fund posting stay untouched — no second cost row is ever
 * inserted, so the fund balance cannot move.
 */
export async function convertReceiptTrackingRow(
  executor: Executor,
  actorId: number,
  input: ReceiptTrackingConvertInput,
): Promise<ReceiptTrackingRow> {
  const invoiceNumber = input.invoiceNumber.trim();
  if (!invoiceNumber) throw new ApiError(400, 'Số hóa đơn là bắt buộc.');
  return convertWithConflictMapping(() => withInvoiceNumberUniqueGuard(invoiceNumber, async () => {
    if (input.sourceKind === 'OPS') {
      const [row] = await executor.select({
        id: s.opsExpenseEntries.id, shipmentId: s.opsExpenseEntries.shipmentId,
        invoiceNumber: s.opsExpenseEntries.invoiceNumber, invoiceDate: s.opsExpenseEntries.invoiceDate,
      }).from(s.opsExpenseEntries).where(eq(s.opsExpenseEntries.id, input.sourceId)).limit(1);
      if (!row) throw missingRowError('OPS');
      // CR-010 E2 (SIL-882) + CR12-04 (SIL-1465) — the one-invoice-per-lot law,
      // self-excluding (re-entering the row's own paper number never 409s);
      // the lot is the whole scope of the convert dedup (Folio Ch.6).
      await assertInvoiceNumberFreeOnLot(executor, invoiceNumber, row.shipmentId, { sourceKind: 'OPS', sourceId: row.id });
      await executor.update(s.opsExpenseEntries)
        .set({ invoiceNumber, invoiceDate: input.invoiceDate, updatedAt: new Date() })
        .where(eq(s.opsExpenseEntries.id, row.id));
      await writeConvertAudit(executor, actorId, input, row.invoiceNumber, row.invoiceDate);
      const [fresh] = await opsFrom(executor).where(eq(s.opsExpenseEntries.id, row.id)).limit(1);
      if (!fresh) throw missingRowError('OPS');
      return rowOfStore('OPS', billOrBookingOf(fresh.tradeDirection, fresh.blNumber, fresh.bookingRef), fresh);
    }
    if (input.sourceKind === 'TRIP') {
      const [row] = await executor.select({
        id: s.tripExpenses.id,
        invoiceNumber: s.tripExpenses.invoiceNumber, invoiceDate: s.tripExpenses.invoiceDate,
        shipmentId: s.trips.shipmentId,
      }).from(s.tripExpenses)
        .leftJoin(s.trips, eq(s.trips.id, s.tripExpenses.tripId))
        .where(eq(s.tripExpenses.id, input.sourceId)).limit(1);
      if (!row) throw missingRowError('TRIP');
      await assertInvoiceNumberFreeOnLot(executor, invoiceNumber, row.shipmentId, { sourceKind: 'TRIP', sourceId: row.id });
      await executor.update(s.tripExpenses)
        .set({ invoiceNumber, invoiceDate: input.invoiceDate, updatedAt: new Date() })
        .where(eq(s.tripExpenses.id, row.id));
      await writeConvertAudit(executor, actorId, input, row.invoiceNumber, row.invoiceDate);
      const [fresh] = await tripFrom(executor).where(eq(s.tripExpenses.id, row.id)).limit(1);
      if (!fresh) throw missingRowError('TRIP');
      return rowOfStore('TRIP', billOrBookingOf(fresh.tradeDirection, fresh.blNumber, fresh.bookingRef), fresh);
    }
    if (input.sourceKind === 'DRIVER') {
      const [row] = await executor.select({
        id: s.driverIncidentalCosts.id,
        invoiceNumber: s.driverIncidentalCosts.invoiceNumber, invoiceDate: s.driverIncidentalCosts.invoiceDate,
        shipmentId: s.trips.shipmentId,
      }).from(s.driverIncidentalCosts)
        .innerJoin(s.trips, eq(s.trips.id, s.driverIncidentalCosts.tripId))
        .where(eq(s.driverIncidentalCosts.id, input.sourceId)).limit(1);
      if (!row) throw missingRowError('DRIVER');
      // The driver store left the DB-level unique index (SIL-1109 follow-up /
      // CR-011) but joins the conflict scan since QA 1939: the lot's OPS +
      // TRIP + DRIVER rows all conflict (CR12-04 same-lot law), and the
      // guard still wraps the update for the exotic race.
      await assertInvoiceNumberFreeOnLot(executor, invoiceNumber, row.shipmentId, { sourceKind: 'DRIVER', sourceId: row.id });
      await executor.update(s.driverIncidentalCosts)
        .set({ invoiceNumber, invoiceDate: input.invoiceDate })
        .where(eq(s.driverIncidentalCosts.id, row.id));
      await writeConvertAudit(executor, actorId, input, row.invoiceNumber, row.invoiceDate);
      const [fresh] = await driverFrom(executor).where(eq(s.driverIncidentalCosts.id, row.id)).limit(1);
      if (!fresh) throw missingRowError('DRIVER');
      return rowOfStore('DRIVER', billOrBookingOf(fresh.tradeDirection, fresh.blNumber, fresh.bookingRef), fresh);
    }
    const [row] = await executor.select({
      id: s.expenses.id,
      invoiceNumber: s.expenses.receiptId,
    }).from(s.expenses).where(eq(s.expenses.id, input.sourceId)).limit(1);
    if (!row) throw missingRowError('EXPENSE');
    // The store has no invoice columns: its reference (receipt_id) IS the
    // invoice field the conversion overwrites (audit.service names it Số hóa
    // đơn); invoice_date stays null per store shape. Supplier bills carry no
    // lot, so the helper falls back to the SIL-1101 ledger-wide law.
    await assertInvoiceNumberFreeOnLot(executor, invoiceNumber, null, { sourceKind: 'EXPENSE', sourceId: row.id });
    await executor.update(s.expenses)
      .set({ receiptId: invoiceNumber, updatedAt: new Date() })
      .where(eq(s.expenses.id, row.id));
    await writeConvertAudit(executor, actorId, input, row.invoiceNumber, null);
    const [fresh] = await expenseFrom(executor).where(eq(s.expenses.id, row.id)).limit(1);
    if (!fresh) throw missingRowError('EXPENSE');
    return rowOfStore('EXPENSE', null, fresh);
  }));
}

/** EXPENSE_ACCOUNTING_UPDATED-style trail: actor + old -> new invoice values
 *  on the source row (the middleware trail carries the request payload). */
async function writeConvertAudit(
  executor: Executor,
  actorId: number,
  input: ReceiptTrackingConvertInput,
  beforeInvoice: string | null,
  beforeDate: string | null,
): Promise<void> {
  await executor.insert(s.auditLogs).values({
    userId: actorId,
    message: 'RECEIPT_TRACKING_CONVERTED',
    entityType: 'receipt_tracking',
    entityId: input.sourceId,
    payload: {
      sourceKind: input.sourceKind,
      sourceId: input.sourceId,
      before: { invoiceNumber: beforeInvoice, invoiceDate: beforeDate },
      after: { invoiceNumber: input.invoiceNumber.trim(), invoiceDate: input.invoiceDate },
      note: input.note,
    },
  });
}
