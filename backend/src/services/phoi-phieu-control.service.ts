/** Card 20260921_12 — Bảng kiểm soát phơi phiếu / tiền đường (accountant).
 *  Row grain = the trip (one phơi event). Chi hộ sums read the SAME
 *  expense_accounting_sources rows the consolidated voucher consumes, so the
 *  board total and the phiếu total match to the đồng by construction (AC5).
 *  The consolidated phiếu reuses createExpenseVoucher: one call posts ONE
 *  treasury movement against the chosen STK — the quỹ ledger adjusts through
 *  the existing engine (card 9 owns the nguồn-quỹ dimension on top). */
import { createHash } from 'node:crypto';
import { aliasedTable, and, asc, desc, eq, exists, gte, ilike, inArray, isNotNull, isNull, like, lte, ne, not, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db';
import { operationalName } from '../db/master-data-name';
import { billBookingTitle } from '../lib/business-keys';
import * as s from '../db/schema';
import { ApiError } from '../errors';
import { qaFixtureDriverMarkerCondition, qaFixtureExternalCarrierMarkerCondition, qaFixturePartyMarkerCondition, qaFixtureShipmentMarkerCondition, qaFixtureSiteMarkerCondition, qaFixtureTruckMarkerCondition, qaFixtureTripMarkerCondition } from './qa-fixture-markers';
import { assertDriverCostOnOwnCarrier } from './trip-carrier-scope';
import type { AuthUser } from '../middleware/auth';
import type { Executor, Tx } from './trip-shared';
import { loadDispatchExpenseNotes } from './dispatch-expense-notes.service';
import { phoiPhieuRoadMoney } from './phoi-phieu-road-money';
import { dispatchDetailTransportDateSql } from './dispatch-planning-utils.service';
import { liveDebitTripExpense } from './live-debit-expense-scope';
import { todayIsoVn } from '../lib/vn-date';
import { createExpenseVoucher, getExpenseCashTotalsAsOfBatch, getExpenseCashTotalsBatch } from './expense-accounting-voucher.service';
import { lockApplicationOwnedUniqueness } from './application-owned-uniqueness.service';
import { FUND_SOURCES } from './treasury-fund-book.service';
import { normalizeTreasuryPhysicalReference } from './treasury.service';
import { propagateRecordedExpense } from './source-change.service';
import { assertShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { assertShipmentCostUnlocked } from './shipment-cost-lock.service';
import { expenseVndSchema, round2dp, sumExcludingNegative, TripStatus } from '@tingting/shared';
import type { ShipmentDebitDetail } from '@tingting/shared';
void expenseVndSchema;

const carrierCustomer = aliasedTable(s.customers, 'carrier_customer');
const liftPort = aliasedTable(s.ports, 'lift_port');
const dropPort = aliasedTable(s.ports, 'drop_port');
const containerFactory = aliasedTable(s.operationalSites, 'phoi_container_factory');
const shipmentFactory = aliasedTable(s.operationalSites, 'phoi_shipment_factory');
const carrierSupplier = aliasedTable(s.suppliers, 'phoi_carrier_supplier');
const supplierCarrierCustomer = aliasedTable(s.customers, 'phoi_supplier_carrier_customer');
const externalCarrierName = sql<string | null>`case when ${s.tripCarrierInfo.externalEntityId} is null then null
  when ${s.tripCarrierInfo.externalEntityType} = 'CUSTOMER' then coalesce(${operationalName(carrierCustomer.shortName, carrierCustomer.name)}, N'Đơn vị vận chuyển không còn trong danh mục')
  when ${s.tripCarrierInfo.externalEntityType} = 'SUPPLIER' then coalesce(${operationalName(supplierCarrierCustomer.shortName, supplierCarrierCustomer.name)}, ${operationalName(carrierSupplier.shortName, carrierSupplier.name)}, N'Đơn vị vận chuyển không còn trong danh mục')
  else N'Chưa xác định đơn vị vận chuyển' end`;

type ChiHoConfirmation = 'CONFIRMED' | 'UNCONFIRMED';
function confirmationCondition(value?: ChiHoConfirmation): SQL | undefined {
  return value === 'CONFIRMED' ? isNotNull(s.expenseAccountingSources.confirmedAt)
    : value === 'UNCONFIRMED' ? isNull(s.expenseAccountingSources.confirmedAt) : undefined;
}

// SIL-729 r7 (KB Silversea Spec Ch.6 §6.7, owner instruction 10/11): a
// lot-attached source whose join could not name the direction's party
// reports under the label of WHAT is missing — never 0, never the generic
// unknown. 'Chưa xác định' is reserved for money attached to NO trip and NO
// lot (the law's chi-rời bucket). FB-061 keeps its two halves intact: a
// soft-deleted master never prints, and the money never leaves the report.
const MISSING_CARRIER_LABEL = 'Thiếu nhà xe';
const MISSING_CUSTOMER_LABEL = 'Thiếu khách hàng';
const UNATTACHED_LABEL = 'Chưa xác định';

/**
 * Ticket 18/11 Task 3.1 — trục nguồn của lô trên bảng Kiểm soát phơi phiếu:
 * vai trò của tài khoản ĐÃ TẠO lô (`shipments.created_by → users.role`).
 *  - DISPATCHER — 'điều vận nhập lên hệ thống' (sản lượng vận tải ngoài):
 *    chi phí nâng/hạ Ops khai VẪN hiện trên bảng này.
 *  - mọi vai trò khác (khách Silver Sea ký trực tiếp) — chi phí nâng/hạ Ops
 *    khai thuộc luồng Ghép bộ Debit và RỜI bảng này.
 * Lô không còn tác giả (created_by NULL — seed/legacy) đọc như khách ký
 * trực tiếp. Đọc theo lô, không theo chuyến.
 */
export function isDispatchIntakeLot(creatorRole: string | null | undefined): boolean {
  return creatorRole === 'DISPATCHER';
}

/** The excluded OPS family by the expense TYPE's structural category — nâng
 *  (LIFT) and hạ (DROP). PS khác stays on the board (bucketByCategory law). */
function isOpsNangHaCategory(category: string | null | undefined): boolean {
  return category === 'LIFT' || category === 'DROP';
}

/** The source rule as one predicate over an OPS board source: a direct-signed
 *  lot's Ops-declared nâng/hạ row leaves the board and its phiếu. The three
 *  admitted sources the rule never touches: accountant manual entries,
 *  own-fleet trucking costs (TRIP/tiền đường), DRIVER-declared rows. */
function isExcludedOpsNangHaSource(
  source: { category?: string | null; shipmentId: number },
  intakeRoleByShipment: Map<number, string | null>,
): boolean {
  return isOpsNangHaCategory(source.category)
    && !isDispatchIntakeLot(intakeRoleByShipment.get(source.shipmentId));
}

/** SIL-1014 (CR-011 Task 3.1 fix 3, Spec §5.1.6/§6.2) — the ONE money-partition
 *  rule for driver costs: a khoản chi belongs EITHER to the TIỀN ĐƯỜNG surfaces
 *  (the "Chi tiết tiền đường" dialog + the Tiền đường column) OR to the
 *  "CHI PHÍ PHÁT SINH / SỐ HĐ" column — never both. Explicit costGroup wins;
 *  legacy NULL-group rows follow the same fallback the write path and the
 *  driver cost form use (TOLL/PARKING/PER_DIEM are road money, everything
 *  else is a lot cost — ShipmentCostEntryForm.tableGroupOf). */
function effectiveDriverCostGroup(
  costGroup: string | null | undefined,
  costType: string,
): 'DRIVER_ROAD' | 'DRIVER_SHIPMENT' {
  if (costGroup === 'DRIVER_ROAD' || costGroup === 'DRIVER_SHIPMENT') return costGroup;
  return costType === 'TOLL' || costType === 'PARKING' || costType === 'PER_DIEM'
    ? 'DRIVER_ROAD'
    : 'DRIVER_SHIPMENT';
}

/** Batched creator-role read for the source rule (ticket 18/11 Task 3.1): ONE
 *  shipments⋈users read per shipment set — never a per-row lookup. Executor
 *  injected so the consolidated phiếu transaction shares the same rule read. */
async function phoiLotIntakeRoles(exec: Executor, shipmentIds: number[]): Promise<Map<number, string | null>> {
  const map = new Map<number, string | null>();
  const distinct = [...new Set(shipmentIds)];
  if (distinct.length === 0) return map;
  const rows = await exec.select({ shipmentId: s.shipments.id, role: s.users.role })
    .from(s.shipments)
    .leftJoin(s.users, eq(s.users.id, s.shipments.createdBy))
    .where(inArray(s.shipments.id, distinct));
  for (const row of rows) map.set(row.shipmentId, row.role ?? null);
  return map;
}

/** Ticket 18/11 Task 3.1/3.2 — ghi chú composed: CUS customerNotes trước, điều
 *  vận operationalNotes sau (kiểu copy 'Ghi chú & Đối soát'), nối bằng '; '.
 *  Null — never an empty string — so the cell prints the house dash. */
function phoiComposedNote(
  customerNotes: string | null | undefined,
  operationalNotes: string | null | undefined,
): string | null {
  const parts = [customerNotes, operationalNotes]
    .filter((value): value is string => Boolean(value && value.trim()));
  return parts.length > 0 ? parts.join('; ') : null;
}

export interface PhoiPhieuRow {
  tripId: number;
  tripCode: string | null;
  shipmentId: number;
  shipmentCode: string | null;
  billOrBooking: string | null;
  customerName: string | null;
  factoryName: string | null;
  routeName: string | null;
  containerNumber: string | null;
  containerTypeLabel: string | null;
  /** Card 20260921_15 — trọng lượng HÀNG (the cargo weight from intake). */
  cargoWeightKg: number | null;
  /** Card 20260928_172 — TRỌNG TẢI CONTAINER: the type's rated capacity, which
   *  is what the PM asked for and is NOT the cargo weight above. null = the
   *  type has no rating, and the UI prints "—" instead of guessing. */
  containerPayloadKg: number | null;
  liftSite: string | null;
  dropSite: string | null;
  plateNumber: string | null;
  driverName: string | null;
  carrierName: string | null;
  /** FB-097 (card 141026230740) — nhà xe chạy chuyến dưới dạng danh mục NCC:
   *  `trip_carrier_info.external_entity_id` khi `external_entity_type='SUPPLIER'`.
   *  Form "Thêm khoản chi" khớp danh mục nhà cung cấp theo id, dự phòng tên. */
  carrierSupplierId: number | null;
  departureDate: string | null;
  transportDate: string | null;
  tripStatus: string | null;
  /** SIL-1246 reopen — the LOT (shipment) status: keys the '+ Chi phí'
   *  drawer's completed-lot warning (KB §1.1.4). */
  shipmentStatus: string | null;
  /** The day the POD paper was taken (ngày lấy phơi), as entered on the
   *  desktop detail dialog — the register's "đã nhận phơi" state and its date
   *  read from this pair. Null = the paper has not been taken yet. */
  phoiTakenDate: string | null;
  /** The accountant's free-text take status ("Trạng thái lấy"); ride-along
   *  detail under the binary phoi state, never a second state machine. */
  phoiTakeStatus: string | null;
  /** Chi hộ Phải trả = what SS pays the field (Σ source amount). 0 when the
   *  lot holds no OPS/TRIP chi-hộ rows — a verified zero, never null
   *  (SIL-729 r8, KB §6.7: a lot-attached cell never reads 'Chưa xác định'). */
  chiHoTra: number;
  /** Chi hộ Phải thu = what is collected from the customer (Σ charges). Same
   *  verified-zero law as chiHoTra. */
  chiHoThu: number;
  /** Card 20261002_292: per-kind composition of the totals — the COMPANY-paid
   *  (TRIP-kind) slice labeled separately so the widening is visible to the
   *  operator instead of silently blending kinds. Null when no TRIP slice. */
  chiHoTripTra: number | null;
  chiHoTripThu: number | null;
  tienDuong: number | null;
  pendingTienDuongAmount: number;
  pendingTienDuongCount: number;
  /** Case QA-2026-09-24-01: per-direction eligible-entry counts (approved ∧
   *  remaining>0) — the toolbar counter previews exactly what the voucher
   *  will consume. */
  eligibleIn: number;
  eligibleOut: number;
  cusDispatchNotes: string[];
  /** Card 20260928_162 — the OPS expense-note family (the not-charged REASON
   *  foremost), from the SAME projection the dispatch plan grids read
   *  (`loadDispatchExpenseNotes`): free text only, never an amount (that
   *  file's standing ruling). Same field name as the plan grids so the two
   *  ruled surfaces cannot drift apart. */
  opsRecoveryNotes: string[];
  driverNote: string | null;
  /**
   * Ticket 18/11 Task 3.1 — cột GHI CHÚ đứng ngay sau TRẠNG THÁI: ghi chú
   * composed của lô (`phoiComposedNote` — CUS customerNotes trước, điều vận
   * operationalNotes sau). The three separate note columns keep printing
   * their own cells; this is the composed cell the ticket adds.
   */
  ghiChu: string | null;
  /** CR12-03 (SIL-1464) — the accountant's OWN note (trip_financial_state.
   *  phoi_accountant_note). Fully separate data from `ghiChu`/cusDispatchNotes:
   *  writing it never touches shipments.customer_notes / operational_notes.
   *  Null = the trip has no note yet (or no financial-state row at all). */
  accountantNote: string | null;
  confirmable: boolean;
  openSources: Array<{ sourceId: number; expectedVersion: number; remaining: number }>;
  /** SIL-783 (id 906) — the trip's chi-hộ rows in edit-ready shape so the
   *  accountant edits the invoice number (Số HĐ) straight on the board, phoi
   *  received or not. `version` is the optimistic-concurrency token the
   *  update/correct route requires; `confirmed` picks correct over update,
   *  the same split the chi-hộ detail dialog applies.
   *  SIL-807 (UAT 12/11) — the board shows EVERY expense row of the lot, not
   *  just OPS: DRIVER (lái xe khai) rides the trip's registry rows, TRIP
   *  (chi phí chuyến) rides the shipment's. `sourceKind` picks the mutation
   *  route's id space (entries/:kind/:id); DRIVER rows carry `costType` for
   *  the fee-label fallback when their custom feeName is blank. */
  chiHoRows: Array<{
    entryId: number;
    sourceId: number;
    version: number;
    sourceKind: 'OPS' | 'DRIVER' | 'TRIP';
    costType?: string | null;
    feeName: string | null;
    invoiceNumber: string | null;
    /** CR12-04 (SIL-1465) — the Phiếu-thu declaration of OPS/TRIP entries
     *  (DRIVER rows keep the evidence_kind law and carry neither field). */
    isReceipt?: boolean;
    receiptNumber?: string | null;
    confirmed: boolean;
  }>;
  /** CR12-04 (SIL-1465) — row-level rollup over the lot's invoice-bearing
   *  (OPS + TRIP) entries: isReceipt = OR of their flags, receiptNumber =
   *  the first non-null paper số. Absent fields mean no entries declared. */
  isReceipt?: boolean;
  receiptNumber?: string | null;
  /** SIL-1085 (K2.71) — the per-direction disposition of this row's chi-hộ
   *  khoản: the ones the consolidated phiếu will carry, and the ones it
   *  leaves out, EACH WITH ITS REASON.
   *
   *  The rule is the counter's own (đã xác nhận ∧ còn khoản mở theo chiều),
   *  so `eligibleIn/eligibleOut` and this breakdown can never disagree: a
   *  khoản the counter counts is carried, a khoản it does not count is named
   *  here with the reason. Before SIL-1085 the khoản left out were dropped in
   *  silence — the counter said "5 khoản" over 8 chips and nothing named the
   *  three missing (KB OpsVanHanh §9.2 rule 1: "màn hình nêu tên từng khoản
   *  chưa đối chiếu theo tên phí, không nêu mã nội bộ"). */
  voucherSources: { IN: PhoiPhieuVoucherSource[]; OUT: PhoiPhieuVoucherSource[] };
}

/** SIL-1085 (K2.71) — one chi-hộ khoản's disposition in the consolidated
 *  phiếu. `feeName` + `invoiceNumber` are the DISPLAY name (the KB asks for
 *  the fee name, never an internal code); `reason` is why the phiếu leaves
 *  the khoản out, so the screen can say it out loud instead of dropping it
 *  silently. */
export interface PhoiPhieuVoucherSource {
  /** `expense_accounting_sources.id` — the id the phiếu's entries carry. */
  sourceId: number;
  entryId: number;
  sourceKind: 'OPS' | 'DRIVER' | 'TRIP';
  /** The lái-xe cost type — the fee-label fallback when feeName is blank. */
  costType?: string | null;
  feeName: string | null;
  invoiceNumber: string | null;
  confirmed: boolean;
  /** The money this khoản carries on this direction (0 when it carries none). */
  amount: number;
  /** True = the consolidated phiếu will carry this khoản. */
  included: boolean;
  /** Why the phiếu leaves it out; null when it is carried. */
  reason: 'UNCONFIRMED' | 'SETTLED' | 'NO_PAYABLE' | 'NO_RECEIVABLE' | 'NOT_CHI_HO' | null;
}

/** The same khoản, read flat — what the disposition rule needs. */
export interface PhoiPhieuVoucherCandidate {
  sourceId: number;
  entryId: number;
  sourceKind: 'OPS' | 'DRIVER' | 'TRIP';
  costType?: string | null;
  feeName: string | null;
  invoiceNumber: string | null;
  confirmed: boolean;
  /** The company-side cost of the khoản (0 when it carries none). */
  amount: number;
  /** What the customer is charged for it (0 when it carries none). */
  customerChargeAmount: number;
  /** The advance already allocated against the cost. */
  allocatedAdvanceAmount: number;
  /** Cash already received (IN) / paid (OUT) against it. */
  cash: { IN: number; OUT: number };
}

/** SIL-1085 (K2.71) — the disposition of one chi-hộ khoản on one direction.
 *
 *  The rule mirrors the board's counter (`eligibleIn`/`eligibleOut`) exactly:
 *  a khoản is CARRIED when it is confirmed and still carries money on that
 *  side — nothing else. Every other khoản is left out with the reason the
 *  accountant must read, in this order:
 *   1. chưa xác nhận (K2.71's own case — the khoản the phiếu skips for
 *      want of reconciliation);
 *   2. không phải khoản chi hộ — OUT only: a lái-xe khai row's payment road
 *      (hoàn ứng/tiền đường) is its own flow, never the phiếu chi. On the
 *      phiếu-THU side the row's own thu-khách charge DOES ride (SIL-1099
 *      Điểm thêm: '+ Chi phí' creates DRIVER_SHIPMENT khoản and the phiếu thu
 *      head must accept them); road money never reaches this rule because the
 *      loaders pre-filter DRIVER_ROAD;
 *   3. không có khoản chi/thu trên lô (the side carries no money);
 *   4. đã thanh toán/ứng trước — không còn khoản mở.
 *
 *  "chưa xác nhận" comes FIRST on purpose: an unconfirmed lái-xe khai row is
 *  missing its reconciliation AND its payment road, and the rule K2.71 names
 *  is the one the accountant can act on today. */
export function phoiPhieuVoucherSource(
  candidate: PhoiPhieuVoucherCandidate,
  direction: 'IN' | 'OUT',
): PhoiPhieuVoucherSource {
  const base = {
    sourceId: candidate.sourceId,
    entryId: candidate.entryId,
    sourceKind: candidate.sourceKind,
    costType: candidate.costType ?? null,
    feeName: candidate.feeName,
    invoiceNumber: candidate.invoiceNumber,
    confirmed: candidate.confirmed,
  };
  if (!candidate.confirmed) return { ...base, amount: 0, included: false, reason: 'UNCONFIRMED' };
  if (candidate.sourceKind === 'DRIVER' && direction === 'OUT') return { ...base, amount: 0, included: false, reason: 'NOT_CHI_HO' };
  const side = direction === 'IN'
    ? Math.max(candidate.customerChargeAmount, 0)
    : Math.max(candidate.amount - candidate.allocatedAdvanceAmount, 0);
  if (side <= 0) {
    return { ...base, amount: 0, included: false, reason: direction === 'IN' ? 'NO_RECEIVABLE' : 'NO_PAYABLE' };
  }
  const remaining = Math.max(side - (direction === 'IN' ? candidate.cash.IN : candidate.cash.OUT), 0);
  if (remaining <= 0) return { ...base, amount: 0, included: false, reason: 'SETTLED' };
  return { ...base, amount: remaining, included: true, reason: null };
}

function billOrBookingOf(direction: string | null, bl: string | null, booking: string | null): string | null {
  if (direction === 'IMPORT') return bl ?? booking;
  if (direction === 'EXPORT') return booking ?? bl;
  return bl ?? booking;
}

/** Card 20260921_16: 'grouped' (default) keeps same-plate rows consecutive —
 *  kẹp-paired trips of one truck land adjacent — while 'date' is the user's
 *  explicit override back to pure chronological order. Filters apply either
 *  way; the sort choice never narrows the row set. */
export async function listPhoiPhieuRows(query: {
  dateFrom?: string; dateTo?: string; status?: string; search?: string;
  sortBy?: 'grouped' | 'date'; confirmation?: ChiHoConfirmation;
}): Promise<PhoiPhieuRow[]> {
  const transportDate = dispatchDetailTransportDateSql();
  // A live trip of a soft-deleted shipment is orphaned data - never listed.
  const tripConditions: (SQL | undefined)[] = [
    isNull(s.trips.deletedAt),
    isNull(s.shipments.deletedAt),
    ne(s.trips.status, 'CANCELED'),
  ];
  if (query.dateFrom) tripConditions.push(gte(transportDate, query.dateFrom));
  if (query.dateTo) tripConditions.push(lte(transportDate, query.dateTo));
  if (query.status) tripConditions.push(eq(s.trips.status, query.status as TripStatus));
  // FB-061 (card 141026012010): the QA-fixture data class must never reach a
  // production-facing board. Fixture rows written between deploys would
  // re-surface otherwise, which is exactly how this card kept re-verifying
  // as FAIL. The marker signatures live in ONE owner
  // (services/qa-fixture-markers.ts) shared with the fixture registry, so
  // the read filter and the data-class definition cannot drift. NULL-safe by
  // construction: each
  // comparison reads coalesce(col, ''), so an absent optional column never
  // turns the negation into NULL and silently drops a real row.
  // Scope: the board only. The monthly money report (getPhoiPhieuReport) is
  // an audit surface and deliberately keeps reporting its rows.
  tripConditions.push(not(or(
    qaFixtureShipmentMarkerCondition(),
    qaFixtureTripMarkerCondition(),
    qaFixtureExternalCarrierMarkerCondition(),
    qaFixtureTruckMarkerCondition(),
    qaFixtureDriverMarkerCondition(),
    qaFixturePartyMarkerCondition(s.customers.name),
    qaFixturePartyMarkerCondition(carrierCustomer.name),
    qaFixturePartyMarkerCondition(carrierSupplier.name),
    qaFixturePartyMarkerCondition(supplierCarrierCustomer.name),
    qaFixtureSiteMarkerCondition(containerFactory),
    qaFixtureSiteMarkerCondition(shipmentFactory),
  )!));
  if (query.confirmation) tripConditions.push(or(
    exists(db.select({ id: s.expenseAccountingSources.id })
      .from(s.expenseAccountingSources)
      .innerJoin(s.opsExpenseEntries, eq(s.opsExpenseEntries.id, s.expenseAccountingSources.sourceId))
      .where(and(eq(s.expenseAccountingSources.shipmentId, s.shipments.id),
        eq(s.expenseAccountingSources.sourceKind, 'OPS'), eq(s.expenseAccountingSources.status, 'RECORDED'),
        confirmationCondition(query.confirmation)))),
    exists(db.select({ id: s.expenseAccountingSources.id })
      .from(s.expenseAccountingSources)
      .innerJoin(s.tripExpenses, eq(s.tripExpenses.id, s.expenseAccountingSources.sourceId))
      .where(and(eq(s.expenseAccountingSources.shipmentId, s.shipments.id),
        eq(s.expenseAccountingSources.sourceKind, 'TRIP'), eq(s.expenseAccountingSources.status, 'RECORDED'),
        confirmationCondition(query.confirmation)))),
  )!);
  const search = query.search?.trim();
  if (search) {
    const needle = `%${search}%`;
    tripConditions.push(or(
      ilike(s.trips.tripCode, needle),
      ilike(s.shipments.blNumber, needle),
      ilike(s.shipments.bookingRef, needle),
      ilike(s.shipmentContainers.containerNumber, needle),
      ilike(s.customers.name, needle),
      exists(db.select({ id: s.expenseAccountingSources.id }).from(s.expenseAccountingSources)
        .innerJoin(s.opsExpenseEntries, eq(s.opsExpenseEntries.id, s.expenseAccountingSources.sourceId))
        .where(and(eq(s.expenseAccountingSources.shipmentId, s.shipments.id),
          eq(s.expenseAccountingSources.sourceKind, 'OPS'), eq(s.expenseAccountingSources.status, 'RECORDED'),
          confirmationCondition(query.confirmation),
          or(ilike(s.opsExpenseEntries.feeName, needle), ilike(s.opsExpenseEntries.invoiceNumber, needle))))),
      exists(db.select({ id: s.expenseAccountingSources.id }).from(s.expenseAccountingSources)
        .innerJoin(s.tripExpenses, eq(s.tripExpenses.id, s.expenseAccountingSources.sourceId))
        .where(and(eq(s.expenseAccountingSources.shipmentId, s.shipments.id),
          eq(s.expenseAccountingSources.sourceKind, 'TRIP'), eq(s.expenseAccountingSources.status, 'RECORDED'),
          confirmationCondition(query.confirmation),
          or(ilike(s.tripExpenses.feeName, needle), ilike(s.tripExpenses.invoiceNumber, needle))))),
      exists(db.select({ id: s.expenseAccountingSources.id }).from(s.expenseAccountingSources)
        .innerJoin(s.driverIncidentalCosts, eq(s.driverIncidentalCosts.id, s.expenseAccountingSources.sourceId))
        .where(and(eq(s.driverIncidentalCosts.tripId, s.trips.id),
          eq(s.expenseAccountingSources.sourceKind, 'DRIVER'), eq(s.expenseAccountingSources.status, 'RECORDED'),
          or(ilike(s.driverIncidentalCosts.feeName, needle), ilike(s.driverIncidentalCosts.invoiceNumber, needle))))),
    )!);
  }

  const rows = await db.select({
    tripId: s.trips.id,
    tripCode: s.trips.tripCode,
    departureDate: s.trips.departureDate,
    transportDate,
    tripStatus: s.trips.status,
    phoiTakenDate: s.tripFinancialState.phoiTakenDate,
    phoiTakeStatus: s.tripFinancialState.phoiTakeStatus,
    // CR12-03 (SIL-1464) — the accountant's own board note. The rows query
    // already LEFT-JOINs trip_financial_state, so a trip without a financial
    // row reads null — never drops the row.
    phoiAccountantNote: s.tripFinancialState.phoiAccountantNote,
    tienDuong: s.tripFinancialState.totalRoadAllowance,
    roadAllowanceOverride: s.tripFinancialState.roadAllowanceOverride,
    carrierType: s.tripCarrierInfo.carrierType,
    tripNotes: s.trips.notes,
    shipmentId: s.shipments.id,
    shipmentCode: s.shipments.shipmentCode,
    // SIL-1246 reopen (29/11) — the '+ Chi phí' drawer's completed-lot
    // warning keys on the LOT status (KB §1.1.4, same law the Ops popup
    // uses): the row carries it so the accountant's board mount can pass
    // `completed` to the shared ExpenseCreateDrawer.
    shipmentStatus: s.shipments.status,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    tradeDirection: s.shipments.tradeDirection,
    // SIL-877 (CR-009.1 3.1) — cột 2 rút gọn tên KH qua the house short-name
    // law (customers.shortName, 'Long Minh' over the full legal name); the
    // full name stays reachable through the global search box, which still
    // matches s.customers.name below.
    customerName: operationalName(s.customers.shortName, s.customers.name),
    factoryName: sql<string | null>`case when ${s.trips.factorySiteName} is not null or ${s.trips.factorySiteAddress} is not null
      then nullif(btrim(${s.trips.factorySiteName}), '') else coalesce(
        nullif(btrim(${s.shipmentContainers.factoryNameSnapshot}), ''),
        ${operationalName(containerFactory.shortName, containerFactory.name)},
        nullif(btrim(${s.shipments.factoryNameSnapshot}), ''),
        ${operationalName(shipmentFactory.shortName, shipmentFactory.name)}, nullif(btrim(${s.shipments.factoryName}), '')) end`,
    customerNote: s.shipments.customerNotes,
    operationalNotes: s.shipments.operationalNotes,
    routeName: s.routes.name,
    containerNumber: s.shipmentContainers.containerNumber,
    containerTypeLabel: s.containerTypes.name,
    cargoWeightKg: s.shipmentContainers.cargoWeightKg,
    containerPayloadKg: s.containerTypes.payloadKg,
    liftSite: sql<string | null>`coalesce(nullif(btrim(${s.shipmentContainers.pickupPortNameSnapshot}), ''), ${liftPort.name})`,
    dropSite: sql<string | null>`coalesce(nullif(btrim(${s.shipmentContainers.dropoffPortNameSnapshot}), ''), ${dropPort.name})`,
    plateNumber: sql<string | null>`case when ${s.tripCarrierInfo.carrierType} = 'EXTERNAL' then ${s.tripCarrierInfo.externalPlateNumber} else ${s.trucks.licensePlate} end`,
    driverName: sql<string | null>`case when ${s.tripCarrierInfo.carrierType} = 'EXTERNAL' then nullif(btrim(${s.tripCarrierInfo.externalDriverName}), '') else ${s.drivers.name} end`,
    carrierName: sql<string | null>`case when ${s.tripCarrierInfo.carrierType} = 'OWN' then N'Xe nhà' else ${externalCarrierName} end`,
    // Card 181026183500 — resolve the carrier's NCC id for BOTH external
    // shapes: the direct supplier reference (`'SUPPLIER'`) and the one every
    // current writer emits (`'CUSTOMER'` — external carrier recorded as a
    // carrier customer, whose `customers.linked_supplier_id` is the carrier
    // supplier). Leaving the CUSTOMER shape null made the expense drawer's
    // "Bên thực chi"=Nhà cung cấp default dead on this surface (id match
    // never hit; name fallback misses when the customer and supplier names
    // differ). The carrierCustomer join is soft-delete filtered, so a
    // tombstoned carrier still resolves to null → manual pick.
    carrierSupplierId: sql<number | null>`case when ${s.tripCarrierInfo.externalEntityType} = 'SUPPLIER' then ${s.tripCarrierInfo.externalEntityId}
      when ${s.tripCarrierInfo.externalEntityType} = 'CUSTOMER' then ${carrierCustomer.linkedSupplierId}
      else null end`,
  })
    .from(s.trips)
    // Card 191026100030 (class fix, read twin of `resolveTripShipmentId`):
    // a wave-model trip carries its lot ONLY on `trips.fulfillmentId`
    // (`trips.shipment_id` stays NULL until materialization), so joining the
    // shipments row on the direct link alone dropped every hàng-lẻ trip from
    // the phơi phiếu board. Direct link wins; the fulfillment's lot is the
    // fallback; a genuinely lotless trip still drops (inner join on NULL).
    .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .innerJoin(s.shipments, eq(s.shipments.id, sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`))
    .leftJoin(s.customers, and(eq(s.customers.id, s.shipments.customerId), isNull(s.customers.deletedAt)))
    .leftJoin(s.routes, eq(s.routes.id, s.trips.routeId))
    .leftJoin(s.tripFinancialState, eq(s.tripFinancialState.tripId, s.trips.id))
    .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
    // FB-061: carrier masters are soft-delete filtered — a tombstoned customer
    // or supplier must never surface by name; the coalesce chain then renders
    // the designed 'Đơn vị vận chuyển không còn trong danh mục' fallback.
    .leftJoin(carrierCustomer, and(eq(carrierCustomer.id, s.tripCarrierInfo.externalEntityId), eq(s.tripCarrierInfo.externalEntityType, 'CUSTOMER'), isNull(carrierCustomer.deletedAt)))
    .leftJoin(carrierSupplier, and(eq(carrierSupplier.id, s.tripCarrierInfo.externalEntityId), eq(s.tripCarrierInfo.externalEntityType, 'SUPPLIER'), isNull(carrierSupplier.deletedAt)))
    .leftJoin(supplierCarrierCustomer, and(eq(supplierCarrierCustomer.id, carrierSupplier.linkedCustomerId), eq(supplierCarrierCustomer.isCarrier, true), eq(supplierCarrierCustomer.status, 'ACTIVE'), isNull(supplierCarrierCustomer.deletedAt)))
    .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id,
      sql`(select fc.shipment_container_id from shipment_fulfillments fc where fc.id = ${s.trips.fulfillmentId} limit 1)`))
    .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
    .leftJoin(containerFactory, eq(containerFactory.id, s.shipmentContainers.operationalSiteId))
    .leftJoin(shipmentFactory, eq(shipmentFactory.id, s.shipments.operationalSiteId))
    .leftJoin(aliasedTable(s.ports, 'lift_port'), eq(liftPort.id, s.shipmentContainers.pickupPortId))
    .leftJoin(aliasedTable(s.ports, 'drop_port'), eq(dropPort.id, s.shipmentContainers.dropoffPortId))
    .leftJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
    .leftJoin(s.drivers, eq(s.drivers.id, s.trips.driverId))
    .where(and(...tripConditions))
    // Card 20260928_172 criterion 3. The WINDOW is always chosen in date order,
    // so `limit(300)` returns the same row SET whichever display order the board
    // asks for. Grouping becomes a display-order rule (below), never a
    // re-ordering of this query: an ORDER BY before this LIMIT let the two modes
    // return different 300-row windows, which is exactly what the card forbids —
    // and what this function's own doc comment already promised.
    .orderBy(asc(isNull(transportDate)), desc(transportDate), desc(s.trips.id))
    .limit(300);
  if (rows.length === 0) return [];

  // The DEFAULT view's sort key order: plate → container → newest inside the
  // equal group. It runs whenever the request carries no sort instruction
  // (the programmatic default) or the explicit `grouped` pick; only a
  // user-selected `date` overrides the grouping. The sort applies to the
  // already-selected window, so the row identity SET is identical to
  // `sortBy='date'` — the property the window test proves, and the reason the
  // grouping cannot live in the query's own ORDER BY before the LIMIT.
  const groupKeyOf = (value: string | null) => (value ?? '').trim().toUpperCase();
  const displayRows = query.sortBy === 'date' ? rows : [...rows].sort((a, b) => {
    // Keys are normalized: registry rows store plates/containers in raw
    // variants (case, surrounding whitespace) and one truck's lots must land
    // in ONE group despite that — a raw-string compare scattered the same
    // displayed plate rows apart. Unplated rows group last.
    const aPlate = groupKeyOf(a.plateNumber);
    const bPlate = groupKeyOf(b.plateNumber);
    if (aPlate !== bPlate) {
      if (aPlate === '') return 1;
      if (bPlate === '') return -1;
      return aPlate < bPlate ? -1 : 1;
    }
    // Same plate (or both unplated): the container number is the next
    // grouping key, so paired handovers of one container land adjacent
    // inside the truck group.
    const aContainer = groupKeyOf(a.containerNumber);
    const bContainer = groupKeyOf(b.containerNumber);
    if (aContainer !== bContainer) {
      if (aContainer === '') return 1;
      if (bContainer === '') return -1;
      return aContainer < bContainer ? -1 : 1;
    }
    // Newest first inside the finest equal group, deterministic down to the
    // trip id (no reliance on the input order staying date-sorted).
    const aDate = a.transportDate ?? '';
    const bDate = b.transportDate ?? '';
    if (aDate !== bDate) return aDate < bDate ? 1 : -1;
    return b.tripId - a.tripId;
  });

  const shipmentIds = [...new Set(rows.map((row) => row.shipmentId))];
  const tripIds = rows.map((row) => row.tripId);

  // Ticket 18/11 Task 3.1 — the lot intake axis for the source rule, batched
  // once for the whole listed window (one shipments⋈users read).
  const intakeRoleByShipment = await phoiLotIntakeRoles(db, shipmentIds);

  // Chi hộ sums + open sources per shipment: the SAME rows the voucher reads.
  // The category rides the expense TYPE (the structural LIFT/DROP split the
  // report surfaces already use) so the source rule never matches by fee name.
  const opsSourceRows = await db.select({
    id: s.expenseAccountingSources.id,
    sourceKind: s.expenseAccountingSources.sourceKind,
    shipmentId: s.expenseAccountingSources.shipmentId,
    version: s.expenseAccountingSources.version,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
    allocatedAdvanceAmount: s.expenseAccountingSources.allocatedAdvanceAmount,
    amount: s.opsExpenseEntries.amount,
    customerChargeAmount: s.opsExpenseEntries.customerChargeAmount,
    // SIL-783 (id 906) — the invoice-number line the board edits inline.
    entryId: s.opsExpenseEntries.id,
    feeName: s.opsExpenseEntries.feeName,
    invoiceNumber: s.opsExpenseEntries.invoiceNumber,
    // CR12-04 (SIL-1465) — the Phiếu-thu declaration behind the row.
    isReceipt: s.opsExpenseEntries.isReceipt,
    receiptNumber: s.opsExpenseEntries.receiptNumber,
    category: s.forwarderExpenseTypes.category,
  })
    .from(s.expenseAccountingSources)
    .innerJoin(s.opsExpenseEntries, eq(s.opsExpenseEntries.id, s.expenseAccountingSources.sourceId))
    .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
    .where(and(inArray(s.expenseAccountingSources.shipmentId, shipmentIds),
      eq(s.expenseAccountingSources.status, 'RECORDED'), eq(s.expenseAccountingSources.sourceKind, 'OPS'),
      confirmationCondition(query.confirmation)));
  // Ticket 18/11 Task 3.1 — nguồn rule: a direct-signed lot's Ops-declared
  // nâng/hạ rows leave the board (they belong to the Ghép bộ Debit flow);
  // a dispatch-intake lot keeps them. The SAME predicate filters the phiếu
  // below, so the board cell and the phiếu never drift apart.
  const opsSources = opsSourceRows.filter((source) => !isExcludedOpsNangHaSource(source, intakeRoleByShipment));

  const tripSources = await db.select({
    id: s.expenseAccountingSources.id,
    sourceKind: s.expenseAccountingSources.sourceKind,
    shipmentId: s.expenseAccountingSources.shipmentId,
    version: s.expenseAccountingSources.version,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
    allocatedAdvanceAmount: s.expenseAccountingSources.allocatedAdvanceAmount,
    amount: s.tripExpenses.buyAmount,
    customerChargeAmount: s.tripExpenses.sellAmount,
    // SIL-807 — the board's inline Số-HĐ editors now cover TRIP rows too.
    entryId: s.tripExpenses.id,
    feeName: s.tripExpenses.feeName,
    invoiceNumber: s.tripExpenses.invoiceNumber,
    // CR12-04 (SIL-1465) — the Phiếu-thu declaration behind the row.
    isReceipt: s.tripExpenses.isReceipt,
    receiptNumber: s.tripExpenses.receiptNumber,
  })
    .from(s.expenseAccountingSources)
    .innerJoin(s.tripExpenses, eq(s.tripExpenses.id, s.expenseAccountingSources.sourceId))
    .where(and(inArray(s.expenseAccountingSources.shipmentId, shipmentIds),
      eq(s.expenseAccountingSources.status, 'RECORDED'), eq(s.expenseAccountingSources.sourceKind, 'TRIP'),
      confirmationCondition(query.confirmation)));

  // SIL-807 — lái xe khai rides the board's Số-HĐ editors too: DRIVER
  // registry rows of these trips, hydrated with the incidental-cost's native
  // id (the entries/:kind mutation id space) + invoice fields. Keyed by
  // tripId — a DRIVER row belongs to its trip the way the tien-duong spine
  // reads it.
  const driverSources = await db.select({
    id: s.expenseAccountingSources.id,
    tripId: s.expenseAccountingSources.tripId,
    version: s.expenseAccountingSources.version,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
    costGroup: s.driverIncidentalCosts.costGroup,
    entryId: s.driverIncidentalCosts.id,
    feeName: s.driverIncidentalCosts.feeName,
    costType: s.driverIncidentalCosts.costType,
    invoiceNumber: s.driverIncidentalCosts.invoiceNumber,
    // SIL-1099 (K2.113 Điểm thêm) — the thu-khách side of a lái-xe khai row:
    // the phiếu-thu disposition counts it (road money stays out via the
    // DRIVER_ROAD filter below; it never enters receivables).
    customerChargeAmount: s.driverIncidentalCosts.customerChargeAmount,
  })
    .from(s.expenseAccountingSources)
    .innerJoin(s.driverIncidentalCosts, eq(s.driverIncidentalCosts.id, s.expenseAccountingSources.sourceId))
    .where(and(inArray(s.expenseAccountingSources.tripId, tripIds),
      eq(s.expenseAccountingSources.status, 'RECORDED'), eq(s.expenseAccountingSources.sourceKind, 'DRIVER'),
      confirmationCondition(query.confirmation)));
  const driverByTrip = new Map<number, typeof driverSources>();
  for (const source of driverSources) {
    if (source.tripId == null) continue;
    // SIL-1014: road money (explicit DRIVER_ROAD, or legacy TOLL/PARKING/PER_DIEM
    // on a NULL-group row) never enters the CHI PHÍ PHÁT SINH / SỐ HĐ column —
    // it lives exclusively on the TIỀN ĐƯỜNG surfaces; every other driver cost
    // is column-only and must not list in the tiền-đường dialog.
    if (effectiveDriverCostGroup(source.costGroup, source.costType) === 'DRIVER_ROAD') continue;
    const bucket = driverByTrip.get(source.tripId) ?? [];
    bucket.push(source);
    driverByTrip.set(source.tripId, bucket);
  }

  const sources = [...opsSources, ...tripSources];
  // Card 20260921_14 rework: the parent Tien-duong cell sums CONFIRMED
  // driver-entered costs for the trip — the same spine the detail dialog reads.
  // Task 3.1: Also aggregate PENDING (unconfirmed) driver road costs so the
  // TIỀN ĐƯỜNG cell displays 'Chờ duyệt: X đ (N)' right under the approved total.
  const allRoadRows = await db.select({
    tripId: s.expenseAccountingSources.tripId,
    amount: s.driverIncidentalCosts.amount,
    costGroup: s.driverIncidentalCosts.costGroup,
    costType: s.driverIncidentalCosts.costType,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
  })
    .from(s.expenseAccountingSources)
    .innerJoin(s.driverIncidentalCosts, eq(s.driverIncidentalCosts.id, s.expenseAccountingSources.sourceId))
    .where(and(inArray(s.expenseAccountingSources.tripId, tripIds),
      eq(s.expenseAccountingSources.sourceKind, 'DRIVER'), eq(s.expenseAccountingSources.status, 'RECORDED')));
  const confirmedRoadByTrip = new Map<number, number>();
  const confirmedRoadRows = new Map<number, Array<{ amount: string }>>();
  const pendingRoadRows = new Map<number, Array<{ amount: string }>>();
  for (const row of allRoadRows) {
    if (row.tripId == null) continue;
    // SIL-1014: the Tiền đường cell (đã duyệt + chờ duyệt) sums ROAD money
    // only — exactly the rows the "Chi tiết tiền đường" dialog lists, so the
    // column total equals the dialog total by construction; lot costs feed
    // only the CHI PHÍ PHÁT SINH column items.
    if (effectiveDriverCostGroup(row.costGroup, row.costType) !== 'DRIVER_ROAD') continue;
    if (row.confirmedAt != null) {
      const bucket = confirmedRoadRows.get(row.tripId) ?? [];
      bucket.push({ amount: row.amount });
      confirmedRoadRows.set(row.tripId, bucket);
    } else {
      const bucket = pendingRoadRows.get(row.tripId) ?? [];
      bucket.push({ amount: row.amount });
      pendingRoadRows.set(row.tripId, bucket);
    }
  }
  const pendingRoadByTrip = new Map<number, { amount: number; count: number }>();
  for (const [tripId, bucket] of pendingRoadRows) {
    pendingRoadByTrip.set(tripId, {
      amount: sumExcludingNegative(bucket, (row) => row.amount),
      count: bucket.length,
    });
  }
  // Card 20260928_197 — the driver cost amount is signed, so a negative row
  // must leave the Tien-duong cell exactly as if it did not exist. The map is
  // set only for trips that still hold a counted row, so a trip whose rows are
  // all negative reads "chưa xác định" (null) rather than a known 0.
  for (const [tripId, bucket] of confirmedRoadRows) {
    if (bucket.some((row) => Number(row.amount) >= 0)) {
      confirmedRoadByTrip.set(tripId, sumExcludingNegative(bucket, (row) => row.amount));
    }
  }
  // Eligible-set preview (case QA-2026-09-24-01): the per-source cash ledger
  // grouped once for the listed rows, mirroring getExpenseCashTotals.
  // SIL-1099 (K2.113 Điểm thêm) — the lái-xe khai rows ride the same ledger:
  // their phiếu-thu remaining reads the cash IN already collected on them.
  const boardSourceIds = [
    ...sources.map((source) => source.id),
    ...[...driverByTrip.values()].flat().map((source) => source.id),
  ];
  const cashRows = boardSourceIds.length > 0 ? await db.select({
    sourceId: s.expenseCashAllocations.expenseAccountingSourceId,
    direction: s.treasuryMovements.direction,
    paid: sql<string>`sum(${s.expenseCashAllocations.amount})`,
  })
    .from(s.expenseCashAllocations)
    .innerJoin(s.expenseCashVouchers, eq(s.expenseCashVouchers.id, s.expenseCashAllocations.voucherId))
    .innerJoin(s.treasuryMovements, eq(s.treasuryMovements.id, s.expenseCashVouchers.treasuryMovementId))
    .where(inArray(s.expenseCashAllocations.expenseAccountingSourceId, boardSourceIds))
    .groupBy(s.expenseCashAllocations.expenseAccountingSourceId, s.treasuryMovements.direction) : [];
  const cashBySource = new Map<number, { IN: number; OUT: number }>();
  for (const row of cashRows) {
    const slot = cashBySource.get(row.sourceId) ?? { IN: 0, OUT: 0 };
    if (row.direction === 'IN') slot.IN += Number(row.paid);
    else slot.OUT += Number(row.paid);
    cashBySource.set(row.sourceId, slot);
  }
  // Card 20260928_162 — the phơi-phiếu board is the second ruled surface for
  // the not-charged reason. It reads the SAME projection the dispatch plan
  // grids read, so "same content on both surfaces" holds by construction.
  // These OPS cost notes USED to ride inside `cusDispatchNotes` under a column
  // titled "Ghi chú vận tải" — a cost reason is not a transport note, and the
  // merge is exactly what made the reason hard to find here.
  const opsExpenseNotes = await loadDispatchExpenseNotes(shipmentIds);

  // Driver notes: latest NOTE progress event per trip.
  const driverNotes = await db.select({ tripId: s.driverProgressEvents.tripId, note: s.driverProgressEvents.note, createdAt: s.driverProgressEvents.createdAt })
    .from(s.driverProgressEvents)
    .where(and(inArray(s.driverProgressEvents.tripId, tripIds), eq(s.driverProgressEvents.eventType, 'NOTE')))
    .orderBy(desc(s.driverProgressEvents.createdAt));

  const byShipment = new Map<number, typeof sources>();
  for (const source of sources) {
    const bucket = byShipment.get(source.shipmentId) ?? [];
    bucket.push(source);
    byShipment.set(source.shipmentId, bucket);
  }
  // SIL-783 (id 906) — the board's inline Số-HĐ editors read ONLY OPS rows,
  // grouped from opsSources so the shape carries entryId/feeName/invoiceNumber
  // (the combined `sources` union loses that narrowing).
  const opsByShipment = new Map<number, typeof opsSources>();
  for (const source of opsSources) {
    const bucket = opsByShipment.get(source.shipmentId) ?? [];
    bucket.push(source);
    opsByShipment.set(source.shipmentId, bucket);
  }
  // SIL-807 — TRIP rows group by shipment like OPS so one lot's chi phí
  // chuyến land in the same board cell.
  const tripByShipment = new Map<number, typeof tripSources>();
  for (const source of tripSources) {
    const bucket = tripByShipment.get(source.shipmentId) ?? [];
    bucket.push(source);
    tripByShipment.set(source.shipmentId, bucket);
  }
  const noteByTrip = new Map<number, string>();
  for (const event of driverNotes) {
    if (!noteByTrip.has(event.tripId) && event.note) noteByTrip.set(event.tripId, event.note);
  }

  const out: PhoiPhieuRow[] = [];
  for (const row of displayRows) {
    const shipmentSources = byShipment.get(row.shipmentId) ?? [];
    // Card 20260928_197 — `amount` is signed; a negative row leaves the chi-hộ
    // total exactly as if it did not exist (`sumExcludingNegative`).
    // SIL-729 r8 (KB §6.7) — a board row is ALWAYS lot-attached, so its chi-hộ
    // cell never reads 'Chưa xác định': that label is reserved for money
    // attached to no trip AND no lot. No OPS/TRIP chi-hộ rows — including a
    // DRIVER-only lot, whose signed rows are road money on the tien-duong
    // spine — is a VERIFIED zero: the chi-hộ dialog prints the same 0. So the
    // empty branch is 0, never null (null rendered 'Chưa xác định' — staging
    // verdict 11/11: R3B-BILL01/02, K4KFP-M4).
    const chiHoTra = shipmentSources.length ? sumExcludingNegative(shipmentSources, (source) => source.amount ?? 0) : 0;
    const chiHoThu = shipmentSources.length
      ? shipmentSources.reduce((sum, source) => sum + Number(source.customerChargeAmount ?? 0), 0)
      : 0;
    // Card 20261002_292 guardrail 1: the COMPANY-paid (TRIP-kind) slice is
    // labeled separately — the widening must be visible, never a silent blend.
    const tripSlice = shipmentSources.filter((source) => source.sourceKind === 'TRIP');
    const chiHoTripTra = tripSlice.length
      ? round2dp(tripSlice.reduce((sum, source) => sum + Number(source.amount ?? 0), 0))
      : null;
    const chiHoTripThu = tripSlice.length
      ? round2dp(tripSlice.reduce((sum, source) => sum + Number(source.customerChargeAmount ?? 0), 0))
      : null;
    const openSources: PhoiPhieuRow['openSources'] = [];
    for (const source of shipmentSources) {
      if (!source.confirmedAt) continue;
      const remaining = Number(source.amount ?? 0) - Number(source.allocatedAdvanceAmount ?? 0);
      if (remaining > 0) openSources.push({ sourceId: source.id, expectedVersion: source.version, remaining });
    }
    const cusDispatchNotes = [row.customerNote, row.operationalNotes]
      .filter((value): value is string => Boolean(value && value.trim()));
    // Eligible-set preview counts (case QA-2026-09-24-01): approved ∧
    // remaining>0 per direction — the same set the consolidated voucher
    // consumes, so the toolbar preview equals the voucher contents.
    let eligibleIn = 0;
    let eligibleOut = 0;
    for (const source of shipmentSources) {
      const cash = cashBySource.get(source.id) ?? { IN: 0, OUT: 0 };
      if (source.confirmedAt == null) continue;
      if (Math.max(Number(source.customerChargeAmount ?? 0) - cash.IN, 0) > 0) eligibleIn += 1;
      if (Math.max(Number(source.amount ?? 0) - Number(source.allocatedAdvanceAmount ?? 0) - cash.OUT, 0) > 0) eligibleOut += 1;
    }
    // SIL-1099 (K2.113 Điểm thêm) — the confirmed lái-xe khai rows (the board's
    // '+ Chi phí' DRIVER_SHIPMENT khoản) count on the phiếu-thu side like any
    // other thu-khách money, so the button's number stays the phiếu's content.
    // DRIVER_ROAD rows never reach here (filtered out of driverByTrip above) —
    // tiền đường has its own road and never enters receivables.
    for (const source of driverByTrip.get(row.tripId) ?? []) {
      const cash = cashBySource.get(source.id) ?? { IN: 0, OUT: 0 };
      if (source.confirmedAt == null) continue;
      if (Math.max(Number(source.customerChargeAmount ?? 0) - cash.IN, 0) > 0) eligibleIn += 1;
    }
    // SIL-1085 (K2.71) — the per-khoản disclosure the board's preview reads:
    // EVERY chi-hộ khoản of this row, with the direction-side disposition.
    // The candidates are the SAME rows the counter walked above (OPS + TRIP
    // of the lot) plus the trip's lái-xe khai rows (DRIVER) the chip list
    // shows — so the preview can name every khoản the phiếu leaves out, and
    // the carried ones stay exactly the counter's set.
    const voucherCandidates: PhoiPhieuVoucherCandidate[] = [
      ...(opsByShipment.get(row.shipmentId) ?? []).map((source) => ({
        sourceId: source.id,
        entryId: source.entryId,
        sourceKind: 'OPS' as const,
        feeName: source.feeName,
        invoiceNumber: source.invoiceNumber,
        confirmed: source.confirmedAt != null,
        amount: Number(source.amount ?? 0),
        customerChargeAmount: Number(source.customerChargeAmount ?? 0),
        allocatedAdvanceAmount: Number(source.allocatedAdvanceAmount ?? 0),
        cash: cashBySource.get(source.id) ?? { IN: 0, OUT: 0 },
      })),
      ...(driverByTrip.get(row.tripId) ?? []).map((source) => ({
        sourceId: source.id,
        entryId: source.entryId,
        sourceKind: 'DRIVER' as const,
        costType: source.costType,
        feeName: source.feeName,
        invoiceNumber: source.invoiceNumber,
        confirmed: source.confirmedAt != null,
        // SIL-1099 (K2.113 Điểm thêm) — the row's thu-khách side is REAL money
        // on the phiếu-thu direction (amount/advance stay 0: the payout road
        // remains the OUT-only flow it always was). Road money never gets
        // here — driverByTrip pre-filters DRIVER_ROAD.
        amount: 0,
        customerChargeAmount: Number(source.customerChargeAmount ?? 0),
        allocatedAdvanceAmount: 0,
        cash: cashBySource.get(source.id) ?? { IN: 0, OUT: 0 },
      })),
      ...(tripByShipment.get(row.shipmentId) ?? []).map((source) => ({
        sourceId: source.id,
        entryId: source.entryId,
        sourceKind: 'TRIP' as const,
        feeName: source.feeName,
        invoiceNumber: source.invoiceNumber,
        confirmed: source.confirmedAt != null,
        amount: Number(source.amount ?? 0),
        customerChargeAmount: Number(source.customerChargeAmount ?? 0),
        allocatedAdvanceAmount: Number(source.allocatedAdvanceAmount ?? 0),
        cash: cashBySource.get(source.id) ?? { IN: 0, OUT: 0 },
      })),
    ];
    const voucherSources: PhoiPhieuRow['voucherSources'] = {
      IN: voucherCandidates.map((candidate) => phoiPhieuVoucherSource(candidate, 'IN')),
      OUT: voucherCandidates.map((candidate) => phoiPhieuVoucherSource(candidate, 'OUT')),
    };
    out.push({
      tripId: row.tripId,
      tripCode: row.tripCode,
      shipmentId: row.shipmentId,
      shipmentCode: row.shipmentCode,
      billOrBooking: billOrBookingOf(row.tradeDirection, row.blNumber, row.bookingRef),
      customerName: row.customerName,
      factoryName: row.factoryName,
      routeName: row.routeName,
      containerNumber: row.containerNumber,
      containerTypeLabel: row.containerTypeLabel,
      cargoWeightKg: row.cargoWeightKg == null ? null : Number(row.cargoWeightKg),
      containerPayloadKg: row.containerPayloadKg == null ? null : Number(row.containerPayloadKg),
      liftSite: row.liftSite,
      dropSite: row.dropSite,
      plateNumber: row.plateNumber,
      driverName: row.driverName,
      carrierName: row.carrierName,
      carrierSupplierId: row.carrierSupplierId,
      departureDate: row.departureDate,
      transportDate: row.transportDate,
      tripStatus: row.tripStatus,
      shipmentStatus: row.shipmentStatus,
      phoiTakenDate: row.phoiTakenDate,
      phoiTakeStatus: row.phoiTakeStatus,
      // CR12-03 (SIL-1464) — null-safe: a trip with no trip_financial_state
      // row reads null, the FE prints the house dash.
      accountantNote: row.phoiAccountantNote ?? null,
      chiHoTra,
      chiHoThu,
      chiHoTripTra,
      chiHoTripThu,
      eligibleIn,
      eligibleOut,
      // SIL-1068 (K2.108) — thiếu định mức (zero computed allowance, no
      // override) is an UNKNOWN money, never a fabricated 0: the cell reads
      // 'Chưa xác định'. Confirmed driver road rows stay the first source.
      // SIL-1380 (FIN-03) — a trip holding PENDING road rows has a KNOWN
      // approved total (its confirmed sum, 0 when nothing approved survives):
      // the cell reads that number instead of the speculative allowance
      // fallback that rendered 'Chưa xác định' beside a live 'Chờ duyệt'
      // line the detail dialog already contradicted with 'Đã duyệt 0 ₫'.
      // The fallback remains for trips with no road rows at all (SIL-1068)
      // and for confirmed-only all-negative trips (Card 20260928_197).
      tienDuong: (confirmedRoadByTrip.has(row.tripId) || pendingRoadByTrip.has(row.tripId))
        ? confirmedRoadByTrip.get(row.tripId) ?? 0
        : phoiPhieuRoadMoney({
          carrierType: row.carrierType,
          totalRoadAllowance: row.tienDuong,
          roadAllowanceOverride: row.roadAllowanceOverride,
        }),
      pendingTienDuongAmount: pendingRoadByTrip.get(row.tripId)?.amount ?? 0,
      pendingTienDuongCount: pendingRoadByTrip.get(row.tripId)?.count ?? 0,
      cusDispatchNotes,
      // Ticket 18/11 Task 3.1 — the composed Ghi chú cell (CUS trước, điều vận sau).
      ghiChu: phoiComposedNote(row.customerNote, row.operationalNotes),
      opsRecoveryNotes: opsExpenseNotes.get(row.shipmentId) ?? [],
      driverNote: noteByTrip.get(row.tripId) ?? row.tripNotes ?? null,
      confirmable: openSources.length > 0,
      openSources,
      // SIL-783 (id 906) — inline Số-HĐ editors. SIL-807 (UAT 12/11) — every
      // expense row of the lot shows with its editor, not just OPS: DRIVER
      // (lái xe khai) + TRIP (chi phí chuyến) join the same cell, each keyed
      // to its own entries/:kind mutation route.
      chiHoRows: [
        ...(opsByShipment.get(row.shipmentId) ?? []).map((source) => ({
          entryId: source.entryId,
          sourceId: source.id,
          version: source.version,
          sourceKind: 'OPS' as const,
          feeName: source.feeName,
          invoiceNumber: source.invoiceNumber,
          isReceipt: source.isReceipt,
          receiptNumber: source.receiptNumber,
          confirmed: source.confirmedAt != null,
        })),
        ...(driverByTrip.get(row.tripId) ?? []).map((source) => ({
          entryId: source.entryId,
          sourceId: source.id,
          version: source.version,
          sourceKind: 'DRIVER' as const,
          costType: source.costType,
          feeName: source.feeName,
          invoiceNumber: source.invoiceNumber,
          confirmed: source.confirmedAt != null,
        })),
        ...(tripByShipment.get(row.shipmentId) ?? []).map((source) => ({
          entryId: source.entryId,
          sourceId: source.id,
          version: source.version,
          sourceKind: 'TRIP' as const,
          feeName: source.feeName,
          invoiceNumber: source.invoiceNumber,
          isReceipt: source.isReceipt,
          receiptNumber: source.receiptNumber,
          confirmed: source.confirmedAt != null,
        })),
      ],
      // CR12-04 (SIL-1465) — the row-level rollup over the lot's OPS + TRIP
      // entries: OR of their declaration flags; the first non-null paper số
      // (OPS entries first, then TRIP — the chiHoRows order).
      isReceipt: (opsByShipment.get(row.shipmentId) ?? []).some((source) => source.isReceipt)
        || (tripByShipment.get(row.shipmentId) ?? []).some((source) => source.isReceipt),
      receiptNumber: (opsByShipment.get(row.shipmentId) ?? []).map((source) => source.receiptNumber)
        .concat((tripByShipment.get(row.shipmentId) ?? []).map((source) => source.receiptNumber))
        .find((value) => value != null && value !== '') ?? null,
      voucherSources,
    });
  }
  return out;
}

/** SIL-974 (K10.54 §10.8.6) — the ngoài-chốt trips riding the board's window:
 *  fulfillment-NULL work the debit surfaces show as the display-only section
 *  (card 20260924_3). The phoi-phieu board itself cannot list them — a
 *  lotless trip drops on the shipment inner-join — so the read returns them
 *  beside the rows, same active-trip + live-expense law as the debit-detail
 *  producer, scoped by the board's own date/status filters. */
export async function listPhoiPhieuUnattachedTrips(query: {
  dateFrom?: string; dateTo?: string; status?: string;
}): Promise<ShipmentDebitDetail['unattachedTrips']> {
  const transportDate = dispatchDetailTransportDateSql();
  const tripConditions: (SQL | undefined)[] = [
    isNull(s.trips.deletedAt),
    ne(s.trips.status, 'CANCELED'),
    // The ngoài-chốt definition itself (summary card 20260924_2 / detail
    // card 20260924_3): work with no fulfillment link.
    isNull(s.trips.fulfillmentId),
    // FB-061 — the QA fixture class never reaches a production board.
    not(qaFixtureTripMarkerCondition()),
  ];
  if (query.dateFrom) tripConditions.push(gte(transportDate, query.dateFrom));
  if (query.dateTo) tripConditions.push(lte(transportDate, query.dateTo));
  if (query.status) tripConditions.push(eq(s.trips.status, query.status as TripStatus));

  const tripRows = await db.select({
    id: s.trips.id,
    code: s.trips.tripCode,
    departureDate: s.trips.departureDate,
    status: s.trips.status,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    // SIL-1059 — the Ngoài chốt block identifies a trip by its Bill/Booking,
    // and falls back to the customer name when the lot has none (spec §10.8.1:
    // "khối Ngoài chốt trên màn phơi phiếu dùng cùng tên ngắn"). The raw legal
    // name broke that cell mid-word; the house short-name law is the same
    // projection SIL-877 gave the board rows above.
    customerName: operationalName(s.customers.shortName, s.customers.name),
  }).from(s.trips)
    .leftJoin(s.shipments, eq(s.shipments.id, s.trips.shipmentId))
    // SIL-1016 — a dateFrom/dateTo window compiles the transport date, whose
    // SQL names shipment_containers; without a join any dated read threw
    // 'missing FROM-clause entry for table "shipment_containers"' (HTTP 500;
    // a bare load never touches the column, which is why only filters died).
    // Same container law as the board rows query above: the container rides
    // the trip's fulfillment link, so an unattached trip (fulfillmentId NULL)
    // reads NULL and the date falls back to the lot's expectedDeliveryDate.
    .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id,
      sql`(select fc.shipment_container_id from shipment_fulfillments fc where fc.id = ${s.trips.fulfillmentId} limit 1)`))
    .leftJoin(s.customers, eq(s.customers.id, sql<number | null>`coalesce(${s.trips.customerId}, ${s.shipments.customerId})`))
    .where(and(...tripConditions))
    .orderBy(desc(s.trips.departureDate), desc(s.trips.id))
    .limit(300);
  if (tripRows.length === 0) return [];

  const expenseRows = await db.select({
    tripId: s.tripExpenses.tripId,
    id: s.tripExpenses.id,
    expenseType: s.tripExpenses.expenseType,
    feeName: s.tripExpenses.feeName,
    buyAmount: s.tripExpenses.buyAmount,
    sellAmount: s.tripExpenses.sellAmount,
    note: s.tripExpenses.recoveryNote,
    invoiceNumber: s.tripExpenses.invoiceNumber,
    // CR12-04 (SIL-1465) — the Phiếu-thu declaration behind the fee line.
    isReceipt: s.tripExpenses.isReceipt,
    receiptNumber: s.tripExpenses.receiptNumber,
  }).from(s.tripExpenses)
    .where(and(
      inArray(s.tripExpenses.tripId, tripRows.map((trip) => trip.id)),
      liveDebitTripExpense(),
    ));

  return tripRows.map((trip) => {
    const rows = expenseRows.filter((row) => row.tripId === trip.id);
    return {
      tripId: trip.id,
      tripCode: trip.code,
      billOrBooking: billOrBookingOf(null, trip.blNumber, trip.bookingRef),
      customerName: trip.customerName ?? null,
      departureDate: trip.departureDate,
      status: trip.status,
      chotIncluded: false as const,
      items: rows.map((expense) => ({
        id: expense.id,
        expenseType: expense.expenseType,
        feeName: expense.feeName,
        amount: Number(expense.buyAmount),
        // The same recharge semantics as the debit-detail section: invoiced
        // rows recharge at cost; Phí khác carries the typed sell.
        thuKhach: expense.expenseType === 'OTHER'
          ? (expense.sellAmount == null ? null : Number(expense.sellAmount))
          : Number(expense.buyAmount),
        note: expense.note,
        invoiceNumber: expense.invoiceNumber,
        isReceipt: expense.isReceipt,
        receiptNumber: expense.receiptNumber,
      })),
      feeTotal: sumExcludingNegative(rows, (expense) => expense.buyAmount),
    };
  });
}

export interface PhoiPhieuVoucherInput {
  tripIds: number[];
  /** SIL-1030 (K6.13) — the shared lot's shipment id (a shipment's fees with
   *  no single live trip, SIL-729). The engine is shipment-grained already —
   *  a trip selection books the shipment's confirmed OPS sources — so the
   *  shipment-keyed pick joins the same working set and books the same money
   *  a live trip of that shipment would. */
  shipmentIds?: number[];
  direction: 'IN' | 'OUT';
  treasuryAccountId: number;
  /** SIL-1030 (K6.13) — "ngày chi" of the phiếu form; omitted = today. */
  valueDate?: string;
  physicalReference?: string;
  /** SIL-1099 (K2.113) — per-source amounts the accountant typed in the drawer's
   *  "Ô lập phiếu" (partial collection). OPS keys are the bare OPS source id
   *  the drawer's lot entries carry; a lái-xe khai khoản keys `DRIVER:<native
   *  id>` (SIL-1099 Điểm thêm — the two native id spaces must never claim each
   *  other's numbers). Absent keys keep the engine's full-remaining default.
   *  createExpenseVoucher still refuses anything above the source's remaining. */
  amountBySourceId?: Record<string, number>;
  /** SIL-1099 (K2.113 §2.2.8.4) — thu một phần, giữ phần còn lại: the bare
   *  split shorthand for a single-khoản phiếu — `amount` collected now, `part`
   *  kept open. A multi-khoản selection uses `amountBySourceId` instead. */
  amount?: number;
  part?: number;
  actor: AuthUser;
}

/** Card 20260928_170 — the reference the phơi-phiếu screen generates for itself.
 *
 *  The screen never sends a `physicalReference`, so this fallback is what every
 *  consolidated phiếu used to carry. It joined EVERY selected trip id, and the
 *  treasury authority (`normalizeTreasuryPhysicalReference`, treasury.service.ts)
 *  rejects anything over 160 chars — so "tích chọn All" could never issue a
 *  phiếu on a lot with enough trips. Ticket "All" itself.
 *
 *  The reference is also the uniqueness key
 *  (`lockApplicationOwnedUniqueness` keys on treasuryAccountId + direction +
 *  physicalReference), so the fallback must be DETERMINISTIC: the ids are
 *  sorted before hashing, and a too-long value is hashed rather than truncated —
 *  two different selections can never collide on a truncated prefix. This
 *  mirrors `expenseVoucherCode`, the house pattern on the sibling path. */
export function phoiPhieuPhysicalReference(groupKey: string, tripIds: number[], shipmentIds: number[] = []): string {
  // SIL-1030 — a selection carrying shipment-keyed lots namespaces its id
  // spaces (t<i> / s<j>): trip 5 and shipment 5 are different money, and the
  // reference is the treasury uniqueness key, so they can never share one.
  // The legacy trip-only form stays byte-identical to the old joins.
  const selection = shipmentIds.length > 0
    ? [...tripIds.map((id) => `t${id}`), ...shipmentIds.map((id) => `s${id}`)].sort().join('-')
    : [...tripIds].sort((a, b) => a - b).join('-');
  const raw = `PHOI-PHIEU-${groupKey}-${selection}`;
  return raw.length <= 150
    ? raw
    : `PHOI-PHIEU-${createHash('sha256').update(raw).digest('hex')}`;
}

/** SIL-1102 (K2.124 Điểm thêm) — the fallback reference names the SELECTION,
 *  not the issuance, so a second phiếu over the same selection (new confirmed
 *  khoản confirmed later — QA 26/11 repro: chuyến 6's khoản 89/90) collided on
 *  the payment-receipt id (`CP-…-PHOI-PHIEU-OPS:1-6` → 409 'Mã biên lai đã tồn
 *  tại với khách hàng hoặc nội dung khác') and one chuyến could only ever hold
 *  ONE phiếu thu. This rotates: the first issuance keeps the readable base,
 *  every later one takes the next free `-rN` suffix, so the treasury
 *  uniqueness key (treasuryAccountId + direction + physicalReference) stays
 *  collision-free while different selections can still never collide (the
 *  suffix space sits below the base of a DIFFERENT selection only by exact
 *  string equality, which the sorted selection rule already prevents).
 *
 *  The BASE key is locked first, so two concurrent issuances of the same
 *  selection serialize: the loser recomputes the entries' remaining AFTER the
 *  winner committed and dies on 'không còn khoản mở' instead of double-booking
 *  the same khoản under two references. */
export async function nextPhoiPhieuPhysicalReference(
  tx: Tx,
  treasuryAccountId: number,
  direction: 'IN' | 'OUT',
  baseRef: string,
): Promise<string> {
  // The engine stores the reference through normalizeTreasuryPhysicalReference
  // (trim + whitespace-collapse + UPPERCASE — treasury.service.ts) and the
  // receipt id is the uppercased code, so the rotation must judge the STORED
  // form: judging the raw base matches nothing and the second phiếu collides
  // on 'Mã biên lai đã tồn tại' (the exact 409 SIL-1102 pins shut). The suffix
  // is uppercase too, so the engine's re-normalization is a no-op on it.
  const base = normalizeTreasuryPhysicalReference(baseRef) ?? baseRef;
  await lockApplicationOwnedUniqueness(tx, 'phoi-phieu-reference', [treasuryAccountId, direction, base]);
  // One prefix read for every reference this base ever minted. `like` is only
  // a pre-filter — the exact taken-check below is set membership, so a longer
  // sibling selection ('…-1-60' under '…-1-6') can pollute the set but never a
  // verdict. LIKE wildcards in the base are literal here (groupKey is
  // `ops:<id>`, selections are sorted ids/hashes) — escaped anyway.
  const pattern = base.replace(/[\\%_]/g, (char) => `\\${char}`) + '%';
  const rows = await tx.select({ reference: s.treasuryMovements.physicalReference })
    .from(s.treasuryMovements)
    .where(and(
      eq(s.treasuryMovements.treasuryAccountId, treasuryAccountId),
      eq(s.treasuryMovements.direction, direction),
      like(s.treasuryMovements.physicalReference, pattern),
    ));
  const taken = new Set(rows.map((row) => row.reference));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-R${n}`;
    const final = candidate.length <= 150
      ? candidate
      : `PHOI-PHIEU-${createHash('sha256').update(candidate).digest('hex')}`;
    if (!taken.has(final)) return final;
  }
}

/** Consolidated phiếu: one createExpenseVoucher call over every open OPS
 *  source of the selected shipments — ONE treasury movement adjusts the quỹ.
 *  SIL-1030 (K6.13): the selection arrives as tripIds, shipmentIds (the
 *  drawer's shared lot), or both — they resolve to one shipment working set,
 *  so a shipment picked through either path books exactly once. */
export async function createPhoiPhieuVoucher(args: PhoiPhieuVoucherInput, outer?: Tx): Promise<{ voucherId: number; code: string; total: number; entries: number }> {
  const wantedTripIds = Array.isArray(args.tripIds) ? args.tripIds : [];
  const wantedShipmentIds = Array.isArray(args.shipmentIds) ? args.shipmentIds : [];
  if (wantedTripIds.length === 0 && wantedShipmentIds.length === 0) {
    throw new ApiError(400, 'Chưa chọn dòng nào để lập phiếu.');
  }
  const run = async (tx: Tx) => {
    const tripRows = wantedTripIds.length === 0 ? [] : await tx.select({
      tripId: s.trips.id,
      // Card 191026100030 — wave-model trips link their lot only through the
      // fulfillment; the direct-link join 404'd "Có chuyến không còn hợp lệ."
      // on every hàng-lẻ row picked for a phiếu.
      shipmentId: sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`,
      blNumber: s.shipments.blNumber, bookingRef: s.shipments.bookingRef,
    })
      .from(s.trips)
      .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
      .innerJoin(s.shipments, eq(s.shipments.id, sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`))
      .where(and(inArray(s.trips.id, wantedTripIds), isNull(s.trips.deletedAt), ne(s.trips.status, 'CANCELED')));
    if (tripRows.length !== wantedTripIds.length) throw new ApiError(404, 'Có chuyến không còn hợp lệ.');
    // SIL-1030 (K6.13) — the shared lot books through its shipment: the same
    // alive checks a trip gets, then it joins the working set below.
    const directShipments = wantedShipmentIds.length === 0 ? [] : await tx.select({
      shipmentId: s.shipments.id, blNumber: s.shipments.blNumber, bookingRef: s.shipments.bookingRef,
    })
      .from(s.shipments)
      .where(and(inArray(s.shipments.id, wantedShipmentIds), isNull(s.shipments.deletedAt)));
    if (directShipments.length !== wantedShipmentIds.length) throw new ApiError(404, 'Có lô không còn hợp lệ.');
    // One working entry per shipment: a multi-trip shipment picked through two
    // trips books once (the per-source dedupe below always relied on that),
    // and its shared lot's pick lands on the SAME entry instead of doubling.
    const shipmentWork = new Map<number, { blNumber: string | null; bookingRef: string | null }>();
    for (const row of tripRows) {
      if (row.shipmentId != null) shipmentWork.set(row.shipmentId, { blNumber: row.blNumber, bookingRef: row.bookingRef });
    }
    for (const row of directShipments) {
      if (!shipmentWork.has(row.shipmentId)) shipmentWork.set(row.shipmentId, { blNumber: row.blNumber, bookingRef: row.bookingRef });
    }
    const shipmentIds = [...shipmentWork.keys()];
    // Ticket 18/11 Task 3.1 — the phiếu reads the SAME filtered set the board
    // cell shows: a direct-signed lot's Ops-declared nâng/hạ rows left the
    // board (Ghép bộ Debit flow), so they leave the phiếu too. Batched rule
    // read inside the caller's transaction.
    const intakeRoleByShipment = await phoiLotIntakeRoles(tx, shipmentIds);

    const sources = (await tx.select({
      id: s.expenseAccountingSources.id,
      // Native OPS entry id — the id space the cash-voucher engine resolves
      // (source-row ids are a DIFFERENT sequence; passing them 404s or hits a
      // wrong-entry lookalike when the sequences diverge).
      nativeId: s.expenseAccountingSources.sourceId,
      shipmentId: s.expenseAccountingSources.shipmentId,
      version: s.expenseAccountingSources.version,
      allocatedAdvanceAmount: s.expenseAccountingSources.allocatedAdvanceAmount,
      entryAmount: s.opsExpenseEntries.amount,
      entryCharge: s.opsExpenseEntries.customerChargeAmount,
      category: s.forwarderExpenseTypes.category,
    })
      .from(s.expenseAccountingSources)
      .innerJoin(s.opsExpenseEntries, eq(s.opsExpenseEntries.id, s.expenseAccountingSources.sourceId))
      .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
      .where(and(inArray(s.expenseAccountingSources.shipmentId, shipmentIds),
        eq(s.expenseAccountingSources.sourceKind, 'OPS'), eq(s.expenseAccountingSources.status, 'RECORDED'),
        // Case QA-2026-09-24-01: only APPROVED (confirmedAt) chi-hộ sources
        // enter the consolidated phiếu — the contract wording is verbatim
        // ("Chỉ những khoản ĐÃ DUYỆT mới đủ điều kiện được đưa vào phiếu chi").
        isNotNull(s.expenseAccountingSources.confirmedAt))))
      // Ticket 18/11 Task 3.1 — the board/phiếu lockstep predicate.
      .filter((source) => !isExcludedOpsNangHaSource(source, intakeRoleByShipment));
    // SIL-1099 (K2.113 Điểm thêm) — the phiếu-THU side also books the lot's
    // confirmed lái-xe khai (DRIVER_SHIPMENT) khoản: the board's '+ Chi phí'
    // box creates exactly this kind, and the phiếu-thu head must accept it
    // (QA 26/11: trip 204's driver-only lot 409'd 'chưa có khoản chi hộ để
    // lập phiếu'). Road money (DRIVER_ROAD incl. the legacy TOLL/PARKING/
    // PER_DIEM fallback) never enters — tiền đường has its own road and stays
    // out of receivables. OUT keeps the OPS-only set: a driver row's payout
    // road is the hoàn-ứng flow, unchanged.
    const driverRows = args.direction === 'IN' ? (await tx.select({
      id: s.expenseAccountingSources.id,
      nativeId: s.driverIncidentalCosts.id,
      shipmentId: s.expenseAccountingSources.shipmentId,
      version: s.expenseAccountingSources.version,
      costGroup: s.driverIncidentalCosts.costGroup,
      costType: s.driverIncidentalCosts.costType,
      customerChargeAmount: s.driverIncidentalCosts.customerChargeAmount,
    })
      .from(s.expenseAccountingSources)
      .innerJoin(s.driverIncidentalCosts, eq(s.driverIncidentalCosts.id, s.expenseAccountingSources.sourceId))
      .where(and(inArray(s.expenseAccountingSources.shipmentId, shipmentIds),
        eq(s.expenseAccountingSources.sourceKind, 'DRIVER'), eq(s.expenseAccountingSources.status, 'RECORDED'),
        isNotNull(s.expenseAccountingSources.confirmedAt))))
      .filter((row) => effectiveDriverCostGroup(row.costGroup, row.costType) === 'DRIVER_SHIPMENT')
    : [];
    // The voucher engine is one-counterparty-per-phiếu: group the selection by
    // customer and issue one consolidated voucher per group.
    const customerIdByShipment = new Map<number, number>();
    const shipmentCustomer: Array<{ shipmentId: number; customerId: number | null }> = await tx
      .select({ shipmentId: s.shipments.id, customerId: s.shipments.customerId })
      .from(s.shipments).where(inArray(s.shipments.id, shipmentIds));
    for (const row of shipmentCustomer) {
      if (row.shipmentId != null && row.customerId != null) customerIdByShipment.set(row.shipmentId, row.customerId);
    }
    const groups = new Map<string, Array<{ sourceKind: 'OPS' | 'DRIVER'; sourceId: number; expectedVersion: number; amount: number }>>();
    const totalsByGroup = new Map<string, number>();
    const seenSourceIds = new Set<number>();
    // Card 20260927_147 — the row loop below needs one source's recorded cash totals to
    // decide its remaining amount; read the whole selection once instead of once per source.
    const cashBySourceId = await getExpenseCashTotalsBatch(tx,
      [...sources.map((source) => source.id), ...driverRows.map((row) => row.id)]);
    for (const [shipmentId, identity] of shipmentWork) {
      const customerId = customerIdByShipment.get(shipmentId);
      const shipmentSources = sources.filter((source) => source.shipmentId === shipmentId);
      const shipmentDriverRows = driverRows.filter((row) => row.shipmentId === shipmentId);
      if (shipmentSources.length === 0 && shipmentDriverRows.length === 0) throw new ApiError(409, `Lô ${billBookingTitle(identity.blNumber, identity.bookingRef)} chưa có khoản chi hộ để lập phiếu.`);
      const entries: Array<{ sourceKind: 'OPS' | 'DRIVER'; sourceId: number; expectedVersion: number; amount: number }> = [];
      for (const source of shipmentSources) {
        if (customerId == null) throw new ApiError(409, `Lô ${billBookingTitle(identity.blNumber, identity.bookingRef)} chưa có khách hàng.`);
        if (seenSourceIds.has(source.id)) {
          continue;
        }
        seenSourceIds.add(source.id);
        const cash = cashBySourceId.get(source.id) ?? { IN: 0, OUT: 0 };
        const chargeSide = Number(source.entryCharge ?? 0);
        const costSide = Number(source.entryAmount) - Number(source.allocatedAdvanceAmount ?? 0);
        const remaining = Math.max(args.direction === 'IN' ? chargeSide - cash.IN : costSide - cash.OUT, 0);
        if (remaining <= 0) {
          continue;
        }
        // SIL-1099 (K2.113) — the drawer's per-line Số tiền (partial collection);
        // omitted keys keep the full-remaining default. Anything above remaining
        // still dies in createExpenseVoucher's 'chỉ còn Xđ' law.
        const requested = args.amountBySourceId?.[String(source.nativeId)];
        entries.push({ sourceKind: 'OPS', sourceId: source.nativeId, expectedVersion: source.version, amount: requested ?? remaining });
      }
      // SIL-1099 (K2.113 Điểm thêm) — the lot's lái-xe khai khoản ride the
      // phiếu THU with their thu-khách remainder. Their per-line edits key
      // `DRIVER:<nativeId>`: OPS and DRIVER native ids live on different
      // tables, so the bare-number OPS key space must never claim them.
      for (const row of shipmentDriverRows) {
        if (customerId == null) throw new ApiError(409, `Lô ${billBookingTitle(identity.blNumber, identity.bookingRef)} chưa có khách hàng.`);
        if (seenSourceIds.has(row.id)) continue;
        seenSourceIds.add(row.id);
        const cash = cashBySourceId.get(row.id) ?? { IN: 0, OUT: 0 };
        const remaining = Math.max(Number(row.customerChargeAmount ?? 0) - cash.IN, 0);
        if (remaining <= 0) continue;
        const requested = args.amountBySourceId?.[`DRIVER:${row.nativeId}`];
        entries.push({ sourceKind: 'DRIVER', sourceId: row.nativeId, expectedVersion: row.version, amount: requested ?? remaining });
      }
      // Chi hộ leg groups by its counterparty — the customer (the engine is
      // one-counterparty-per-phiếu).
      if (entries.length > 0 && customerId != null) {
        const key = `ops:${customerId}`;
        const bucket = groups.get(key) ?? [];
        groups.set(key, [...bucket, ...entries]);
        // Card 20260928_197 — the voucher group total drops negative rows via
        // the shared rule. Entries are `remaining` amounts (already floored at
        // 0 upstream), so this is a guard, not a behaviour change today.
        totalsByGroup.set(key, (totalsByGroup.get(key) ?? 0) + sumExcludingNegative(entries, (entry) => entry.amount));
      }
    }
    // SIL-1099 (K2.113 §2.2.8.4) — thu một phần, giữ phần còn lại: the bare
    // `amount` (thu) / `part` (giữ lại) split is the single-khoản shorthand.
    // Both keys are recognized (the card's own API probes sent `amount` and
    // died on 'Unrecognized key'); a multi-khoản selection keys its per-line
    // amounts by source instead. The split must name the khoản's full open
    // money: thu + giữ lại = số còn mở.
    if (args.amount != null || args.part != null) {
      const openEntries = [...groups.values()].flat();
      if (openEntries.length !== 1) {
        throw new ApiError(400, 'Nhiều khoản hơn một: nhập số tiền từng khoản qua amountBySourceId.');
      }
      const entry = openEntries[0]!;
      if (args.amount != null && args.part != null && args.amount + args.part !== entry.amount) {
        throw new ApiError(400, `Số tiền thu + phần còn lại phải bằng số còn mở (${entry.amount}).`);
      }
      const collected = args.amount ?? entry.amount - (args.part ?? 0);
      if (collected <= 0 || collected > entry.amount) {
        throw new ApiError(400, 'Số tiền thu phải lớn hơn 0 và không vượt phần còn lại.');
      }
      entry.amount = collected;
      for (const [key, entries] of groups) {
        totalsByGroup.set(key, sumExcludingNegative(entries, (item) => item.amount));
      }
    }
    let grandTotal = 0;
    const issued: Array<{ id: number; code: string; total: number }> = [];
    for (const [groupKey, entries] of groups) {
      const voucher = await createExpenseVoucher(tx, args.actor, {
        direction: args.direction,
        treasuryAccountId: args.treasuryAccountId,
        // SIL-1030 — "ngày chi" from the phiếu form (K6.13); omitted = today.
        valueDate: args.valueDate ?? new Date().toISOString().slice(0, 10),
        // SIL-1102 (K2.124 Điểm thêm) — the fallback reference ROTATES per
        // issuance: the deterministic base names the selection, and an already
        // issued phiếu over the same selection takes the next free `-rN`
        // suffix instead of colliding on the receipt id (one chuyến may hold
        // many phiếu thu). An explicit physicalReference from the caller is
        // the accountant's own slip id and passes through untouched.
        physicalReference: args.physicalReference ?? await nextPhoiPhieuPhysicalReference(tx, args.treasuryAccountId, args.direction, phoiPhieuPhysicalReference(groupKey, tripRows.map((row) => row.tripId), wantedShipmentIds)),
        entries,
      });
      grandTotal += totalsByGroup.get(groupKey) ?? 0;
      issued.push({ id: voucher.id, code: voucher.code, total: totalsByGroup.get(groupKey) ?? 0 });
    }
    if (issued.length === 0) {
      throw new ApiError(409, 'Các dòng đã chọn không còn khoản mở để lập phiếu.');
    }
    return { voucherId: issued[0]!.id, code: issued.map((voucher) => voucher.code).join(', '), total: grandTotal, entries: issued.length, issued };
  };
  return outer ? run(outer) : db.transaction(run);
}

/** Card 20260928_167/170, corrected by 20260929_212 — the STK field offers
 *  the TWO fund sources PM defined, whichever account TYPE they live in.
 *
 *  The original `type='CASH'` filter was doing two jobs and only one of them
 *  was real. It did stop fund-less accounts leaking in (`fund_code IS NULL`),
 *  but it ALSO hid every bank account — and PM's own document names the two
 *  sources as "TK công ty – Ngân hàng ACB" and "TK TM", i.e. bank accounts.
 *  Measured on staging (2026-09-29): with ACB/BANK/COMPANY and TM/BANK/TM
 *  both present, this list returned nothing; adding one CASH account made it
 *  return exactly that one. So the accountant could not pick either source PM
 *  named, and a selected row could not be issued.
 *
 *  The `FUND_SOURCES` filter is the one that actually carries the meaning, and
 *  it is the same constant the fund book groups by. It also keeps the picker
 *  and the posting guard in step: `assertVoucherFundMatches` judges the chosen
 *  account by its `fundCode` and never looks at `type`, so restricting the
 *  list by type while the guard ignores it is exactly how the two drift apart.
 */
export async function listPhoiPhieuStk(): Promise<Array<{ id: number; code: string; name: string }>> {
  return db.select({ id: s.treasuryAccounts.id, code: s.treasuryAccounts.code, name: s.treasuryAccounts.name })
    .from(s.treasuryAccounts)
    .where(and(eq(s.treasuryAccounts.status, 'ACTIVE'),
      inArray(s.treasuryAccounts.fundCode, [...FUND_SOURCES])))
    .orderBy(asc(s.treasuryAccounts.code));
}

// ── Card 20260921_13: the accountant chi-ho detail dialog ──────────────────

export interface PhoiPhieuFeeRow {
  /** The OPS EXPENSE entry id — the id space every mutation route keys on.
   *  TRIP-kind rows carry the trip_expenses id and render read-only. */
  entryId: number;
  sourceId: number;
  version: number;
  /** Card 20261002_292: per-kind display — OPS rows mutate through this
   *  dialog, TRIP rows are read-only here. */
  sourceKind: 'OPS' | 'TRIP';
  feeName: string | null;
  /** Card 2026-10-05_373 spec table 1.1.3 — the "Nội dung phí" cell is
   *  "nội dung phải/đã đưa kèm mã đơn". The table's own "Hóa đơn" column
   *  already carries the invoice number, so "mã đơn" here is the LOT /
   *  shipment code (`shipments.shipmentCode`), read once per dialog. */
  shipmentCode: string | null;
  invoiceNumber: string | null;
  amountTra: number;
  amountThu: number | null;
  payerName: string | null;
  payerUserId: number | null;
  confirmed: boolean;
}

export async function getPhoiPhieuChiHo(tripId: number, confirmation?: ChiHoConfirmation): Promise<{
  tripId: number; tripCode: string | null; shipmentId: number;
  ngayLayPhoi: string | null; trangThaiLay: string | null;
  rows: PhoiPhieuFeeRow[]; totals: { thu: number; tra: number };
}> {
  const [trip] = await db.select({
    tripId: s.trips.id,
    tripCode: s.trips.tripCode,
    // Card 191026100030 — wave-model trips link their lot only through the
    // fulfillment; the direct-link read 404'd "Không tìm thấy chuyến." on
    // every hàng-lẻ trip's chi-hộ dialog. Direct link wins, fulfillment
    // fallback; a genuinely lotless trip still answers the same 404 below.
    shipmentId: sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`,
    shipmentCode: s.shipments.shipmentCode,
  }).from(s.trips)
    .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    // LEFT join so the "no shipment" 404 below stays exactly the one this
    // function has always thrown, instead of turning into "no trip row".
    .leftJoin(s.shipments, eq(s.shipments.id, sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`))
    .where(eq(s.trips.id, tripId)).limit(1);
  if (!trip || trip.shipmentId == null) throw new ApiError(404, 'Không tìm thấy chuyến.');
  const [state] = await db.select({ taken: s.tripFinancialState.phoiTakenDate, status: s.tripFinancialState.phoiTakeStatus })
    .from(s.tripFinancialState).where(eq(s.tripFinancialState.tripId, tripId)).limit(1);
  // Card 20261002_292 rework (ruling A): the dialog reads every RECORDED
  // chi-hộ source of the shipment — OPS entries AND TRIP-kind rows the
  // dialog's own ＋Thêm dòng panel creates through the COMPANY-payer branch.
  // Per-kind hydration keeps each row's native id space: `entryId` stays the
  // OPS expense id for OPS rows (the mutation routes key on it), while TRIP
  // rows carry `sourceKind: 'TRIP'` and render read-only (their corrections
  // live in the expense-accounting workspace routes).
  const sources = await db.select({
    id: s.expenseAccountingSources.id,
    sourceKind: s.expenseAccountingSources.sourceKind,
    sourceId: s.expenseAccountingSources.sourceId,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
    version: s.expenseAccountingSources.version,
  })
    .from(s.expenseAccountingSources)
    .where(and(eq(s.expenseAccountingSources.shipmentId, trip.shipmentId),
      inArray(s.expenseAccountingSources.sourceKind, ['OPS', 'TRIP']),
      eq(s.expenseAccountingSources.status, 'RECORDED'),
      confirmationCondition(confirmation)))
    .orderBy(asc(s.expenseAccountingSources.id));
  const feeRows: PhoiPhieuFeeRow[] = [];
  for (const source of sources) {
    if (source.sourceKind === 'OPS') {
      const [entry] = await db.select({
        entryId: s.opsExpenseEntries.id,
        feeName: s.opsExpenseEntries.feeName,
        invoiceNumber: s.opsExpenseEntries.invoiceNumber,
        amountTra: s.opsExpenseEntries.amount,
        amountThu: s.opsExpenseEntries.customerChargeAmount,
        paidById: s.opsExpenseEntries.paidById,
        payerName: s.users.fullName,
      })
        .from(s.opsExpenseEntries)
        .leftJoin(s.users, eq(s.users.id, s.opsExpenseEntries.paidById))
        .where(eq(s.opsExpenseEntries.id, source.sourceId)).limit(1);
      if (!entry) continue;
      feeRows.push({
        entryId: entry.entryId,
        sourceId: source.id,
        version: source.version,
        sourceKind: 'OPS',
        feeName: entry.feeName,
        shipmentCode: trip.shipmentCode,
        invoiceNumber: entry.invoiceNumber,
        amountTra: Number(entry.amountTra ?? 0),
        amountThu: entry.amountThu == null ? null : Number(entry.amountThu),
        payerName: entry.payerName,
        payerUserId: entry.paidById,
        confirmed: source.confirmedAt != null,
        ordinal: feeRows.length + 1,
      } as PhoiPhieuFeeRow & { ordinal: number });
      continue;
    }
    // TRIP-kind: the COMPANY/SUPPLIER-payer branch writes trip_expenses and
    // mirrors it here. Read-only in this dialog — the entryId space above is
    // not theirs.
    const [expense] = await db.select({
      expenseId: s.tripExpenses.id,
      feeName: s.tripExpenses.feeName,
      invoiceNumber: s.tripExpenses.invoiceNumber,
      amountTra: s.tripExpenses.buyAmount,
      amountThu: s.tripExpenses.sellAmount,
      forwarderId: s.tripExpenses.forwarderId,
      forwarderName: s.users.fullName,
    })
      .from(s.tripExpenses)
      .leftJoin(s.users, eq(s.users.id, s.tripExpenses.forwarderId))
      .where(eq(s.tripExpenses.id, source.sourceId)).limit(1);
    if (!expense) continue;
    feeRows.push({
      entryId: expense.expenseId,
      sourceId: source.id,
      version: source.version,
      sourceKind: 'TRIP',
      feeName: expense.feeName,
      shipmentCode: trip.shipmentCode,
      invoiceNumber: expense.invoiceNumber,
      amountTra: Number(expense.amountTra ?? 0),
      amountThu: expense.amountThu == null ? null : Number(expense.amountThu),
      payerName: expense.forwarderName ?? 'Công ty',
      payerUserId: expense.forwarderId,
      confirmed: source.confirmedAt != null,
      ordinal: feeRows.length + 1,
    } as PhoiPhieuFeeRow & { ordinal: number });
  }
  return {
    tripId, tripCode: trip.tripCode, shipmentId: trip.shipmentId,
    ngayLayPhoi: state?.taken ?? null,
    trangThaiLay: state?.status ?? null,
    rows: feeRows,
    totals: {
      thu: feeRows.reduce((sum, row) => sum + (row.amountThu ?? 0), 0),
      // Card 20260928_197 — `tra` is the signed cost side: a negative row must
      // leave Tổng trả exactly as if it did not exist. `thu` is the receivable
      // side (customerChargeAmount) and is NOT signed, so it keeps its add.
      tra: sumExcludingNegative(feeRows, (row) => row.amountTra),
    },
  };
}

/** CR12-03 (SIL-1464) — the accountant's OWN note for the phoi-phieu board.
 *  Update-or-insert on trip_financial_state (modeled on updatePhoiPhieuMeta:
 *  SELECT … FOR UPDATE, then update the row or insert the missing one), so a
 *  trip without a financial-state row gains one instead of failing. It writes
 *  ONLY `phoi_accountant_note` — never shipments.customer_notes /
 *  operational_notes (the dispatch notes stay read-only everywhere on this
 *  surface). */
export async function updatePhoiPhieuAccountantNote(
  tripId: number, note: string | null, outer?: Tx,
): Promise<{ tripId: number; accountantNote: string | null; updatedAt: string }> {
  const run = async (tx: Tx): Promise<{ tripId: number; accountantNote: string | null; updatedAt: string }> => {
    const savedAt = new Date();
    const [existing] = await tx.select({ id: s.tripFinancialState.id })
      .from(s.tripFinancialState).where(eq(s.tripFinancialState.tripId, tripId)).limit(1).for('update');
    if (existing) {
      const [updated] = await tx.update(s.tripFinancialState)
        .set({ phoiAccountantNote: note, updatedAt: savedAt })
        .where(eq(s.tripFinancialState.id, existing.id))
        .returning({ updatedAt: s.tripFinancialState.updatedAt });
      return { tripId, accountantNote: note, updatedAt: (updated?.updatedAt ?? savedAt).toISOString() };
    }
    await tx.insert(s.tripFinancialState).values({ tripId, phoiAccountantNote: note, updatedAt: savedAt });
    return { tripId, accountantNote: note, updatedAt: savedAt.toISOString() };
  };
  return outer ? run(outer) : db.transaction(run);
}

export async function updatePhoiPhieuMeta(tripId: number, input: {
  ngayLayPhoi?: string | null; trangThaiLay?: string | null;
}, outer?: Tx): Promise<{ ok: true }> {
  const run = async (tx: Tx): Promise<{ ok: true }> => {
    const [existing] = await tx.select({ id: s.tripFinancialState.id })
      .from(s.tripFinancialState).where(eq(s.tripFinancialState.tripId, tripId)).limit(1).for('update');
    if (existing) {
      await tx.update(s.tripFinancialState).set({
        ...(input.ngayLayPhoi !== undefined ? { phoiTakenDate: input.ngayLayPhoi || null } : {}),
        ...(input.trangThaiLay !== undefined ? { phoiTakeStatus: input.trangThaiLay } : {}),
        updatedAt: new Date(),
      }).where(eq(s.tripFinancialState.id, existing.id));
      return { ok: true };
    }
    await tx.insert(s.tripFinancialState).values({
      tripId,
      ...(input.ngayLayPhoi ? { phoiTakenDate: input.ngayLayPhoi } : {}),
      ...(input.trangThaiLay ? { phoiTakeStatus: input.trangThaiLay } : {}),
    });
    return { ok: true };
  };
  return outer ? run(outer) : db.transaction(run);
}

/** Card 20261005 — "Cược" Bill/Book trên phơi phiếu.
 *
 *  Lưu số Bill/Book mà lái xe được giao để đi cược, gắn với chính lô hàng đã
 *  chọn từ ô gợi ý. `expectedVersion` là optimistic lock của trips (mọi màn
 *  hình tài chính khác đều vậy): gửi sai bản thì 409 chứ không ghi đè âm thầm.
 *  Xóa cược là hợp lệ — gửi cả hai giá trị null. */
export async function setPhoiPhieuDeposit(tripId: number, input: {
  depositShipmentId: number | null;
  depositBillNumber: string | null;
  expectedVersion: number;
}, userId: number, outer?: Tx): Promise<{ ok: true; version: number }> {
  const run = async (tx: Tx): Promise<{ ok: true; version: number }> => {
    const [trip] = await tx.select({ id: s.trips.id, version: s.trips.version })
      .from(s.trips).where(eq(s.trips.id, tripId)).limit(1).for('update');
    if (!trip) throw new ApiError(404, 'Không tìm thấy chuyến.');
    if (trip.version !== input.expectedVersion) {
      throw new ApiError(409, 'Số liệu chuyến đã thay đổi. Tải lại trước khi lưu cược.');
    }
    const version = trip.version + 1;
    await tx.update(s.trips).set({
      depositShipmentId: input.depositShipmentId,
      depositBillNumber: input.depositBillNumber,
      version,
    }).where(eq(s.trips.id, tripId));
    await tx.insert(s.auditLogs).values({
      userId, entityType: 'trip', entityId: tripId,
      message: 'PHOI_PHEU_DEPOSIT_SET',
      payload: { depositShipmentId: input.depositShipmentId, depositBillNumber: input.depositBillNumber },
    });
    return { ok: true, version };
  };
  return outer ? run(outer) : db.transaction(run);
}

/** Card 20261005 — đọc trạng thái "Cược" hiện tại của một chuyến cho ô nhập.
 *  Tách riêng khỏi getPhoiPhieuTienDuong/ChiHo để hai payload chi tiết kia
 *  không phải đổi shape. `depositCustomerName` là khách của LÔ ĐƯỢC CƯỢC
 *  (không phải khách của chuyến) — join qua deposit_shipment_id. */
export async function getPhoiPhieuDeposit(tripId: number): Promise<{
  depositBillNumber: string | null;
  depositShipmentId: number | null;
  depositCustomerName: string | null;
  tripVersion: number;
}> {
  const [trip] = await db.select({
    depositBillNumber: s.trips.depositBillNumber,
    depositShipmentId: s.trips.depositShipmentId,
    version: s.trips.version,
  }).from(s.trips).where(eq(s.trips.id, tripId)).limit(1);
  if (!trip) throw new ApiError(404, 'Không tìm thấy chuyến.');
  let depositCustomerName: string | null = null;
  if (trip.depositShipmentId) {
    const [bid] = await db.select({ customerName: s.customers.name })
      .from(s.shipments)
      // FB-061 sibling sweep: same soft-delete law — a deleted customer never
      // names the deposit leg; the dialog falls back to its empty state.
      .leftJoin(s.customers, and(eq(s.customers.id, s.shipments.customerId), isNull(s.customers.deletedAt)))
      .where(eq(s.shipments.id, trip.depositShipmentId)).limit(1);
    depositCustomerName = bid?.customerName ?? null;
  }
  return {
    depositBillNumber: trip.depositBillNumber,
    depositShipmentId: trip.depositShipmentId,
    depositCustomerName,
    tripVersion: trip.version,
  };
}
/** Card 2026-10-05_373 — a DRIVER row is a value the DRIVER entered, and the
 *  accountant rejecting it is exactly the "Từ chối" action: the row leaves the
 *  dialog while the driver's own cost record (including `driverEnteredAmount`)
 *  is kept for history. Carrier type lives on `tripCarrierInfo` (1:1 per trip;
 *  `trips.carrier_type` was dropped in migration 0056), and a trip with no
 *  carrier row is in-house by the column default. */
/** Remove a fee row from the dialog: VOID the source (history kept — the
 *  accounting rule) and void the entry, never a hard delete.
 *
 *  Card 2026-10-05_373 — the void accepts an OPS row (chi hộ) or a DRIVER row
 *  (chi tiền đường do tài xế nhập). The two are modelled on different native
 *  tables, so the per-table work is split by `sourceKind`:
 *
 *  - OPS: `opsExpenseEntries.approvalStatus = 'VOIDED'`, exactly as before.
 *  - DRIVER: `driver_incidental_costs` has NO status/approval column of its own
 *    (see costs.ts) — unlike ops_expense_entries there is no second flag to
 *    flip. `expense_accounting_sources.status` IS the row's status of record,
 *    and `getPhoiPhieuTienDuong` already filters on it (`ne(status,'VOIDED')`),
 *    so voiding the source is the complete and correct model: the cost row and
 *    the driver's original amount stay for history while the row leaves the
 *    dialog and its amount leaves the road-fee totals.
 *
 *  CONFIRMED rows (either kind) stay refused with a pointer to
 *  `correctAccountingExpense`: that path preserves the original and records a
 *  linked replacement, so it is the sanctioned way to fix an amount that has
 *  already been đối chiếu. Building an "un-confirm" flow here would let a
 *  settled amount be erased, which is why this card does not add one.
 *
 *  `propagateRecordedExpense` stays keyed on `linkedTripExpenseId` rather than
 *  on `sourceKind`: only confirmation mints that link, and a confirmed row is
 *  refused above, so for an unconfirmed DRIVER row it is simply null. */
export async function voidPhoiPhieuRow(tripId: number, sourceId: number, actor: AuthUser, reason: string, outer?: Tx) {
  // The reason is the accountant's stated grounds for a rejection and is written
  // to the audit log below, so it is mandatory even for a direct service caller
  // that never passed through the route's zod guard.
  const trimmedReason = (reason ?? '').trim();
  if (!trimmedReason) throw new ApiError(400, 'Lý do từ chối là bắt buộc.');
  const run = async (tx: Tx) => {
    const [source] = await tx.select().from(s.expenseAccountingSources)
      .where(and(eq(s.expenseAccountingSources.id, sourceId),
        inArray(s.expenseAccountingSources.sourceKind, ['OPS', 'DRIVER']))).limit(1).for('update');
    if (!source) throw new ApiError(404, 'Không tìm thấy khoản phí chi hộ.');
    await assertShipmentAccountingUnlocked(tx, source.shipmentId);
    // SIL-679 r2 (QA comment 3834 §3b) — the void is a lot-cost write (the
    // row's amount leaves the phoi-phieu totals and its linked trip expense
    // cancels): under an ACTIVE cost lock it 409s with the lock message,
    // beside the accounting variant. The tracking-reality writes in this
    // file (phoi-meta dates, deposit dates/money-received) stay open per
    // PRD §7.9 — this gate rides the row void only.
    await assertShipmentCostUnlocked(tx, source.shipmentId);
    if (source.shipmentId !== null) {
      // Card 191026100030 — the trip↔lot match resolves through the
      // fulfillment like every other read in this file; matching on
      // trips.shipment_id alone rejected "Khoản phí không thuộc chuyến này."
      // for hàng-lẻ rows whose trip links the lot only via fulfillmentId.
      const [linked] = await tx.select({ id: s.trips.id }).from(s.trips)
        .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
        .where(and(eq(s.trips.id, tripId),
          eq(sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`, source.shipmentId))).limit(1);
      if (!linked) throw new ApiError(404, 'Khoản phí không thuộc chuyến này.');
    }
    if (source.confirmedAt) throw new ApiError(409, 'Khoản đã đối chiếu — dùng điều chỉnh thay vì xóa.');
    // Rejecting a driver-entered cost is an xe nhà action only: on xe ngoài the
    // driver never enters the cost, so the accountant keeps owning the row.
    if (source.sourceKind === 'DRIVER') await assertDriverCostOnOwnCarrier(tx, source.tripId, 'từ chối');
    await tx.update(s.expenseAccountingSources).set({ status: 'VOIDED', updatedAt: new Date() })
      .where(eq(s.expenseAccountingSources.id, sourceId));
    // Only the OPS table carries a native approval flag; running this for a
    // DRIVER source would target an unrelated ops_expense_entries row id.
    if (source.sourceKind === 'OPS') {
      await tx.update(s.opsExpenseEntries).set({ approvalStatus: 'VOIDED', updatedAt: new Date() })
        .where(eq(s.opsExpenseEntries.id, source.sourceId));
    }
    if (source.linkedTripExpenseId) {
      await tx.update(s.tripExpenses).set({ approvalStatus: 'VOIDED', updatedAt: new Date() })
        .where(eq(s.tripExpenses.id, source.linkedTripExpenseId));
      await propagateRecordedExpense(tx, { expenseId: source.linkedTripExpenseId });
    }
    await tx.insert(s.auditLogs).values({
      userId: actor.userId, entityType: 'expense_accounting_source', entityId: sourceId,
      message: 'VOID phoi-phieu fee row', payload: { reason: trimmedReason, tripId, sourceKind: source.sourceKind },
    });
    return { ok: true };
  };
  return outer ? run(outer) : db.transaction(run);
}

// ── Card 20260921_14: the accountant tiền-đường detail dialog ───────────────

export interface PhoiPhieuTienDuongRow {
  sourceId: number;
  version: number;
  costType: string;
  feeName: string | null;
  driverEnteredAmount: number | null;
  amount: number;
  confirmed: boolean;
  driverName: string | null;
  /** Card 20261005_373: who is accountable for paying this road cost, so the
   *  tiền-đường grid can name the payer the way the chi-hộ grid already does.
   *  `null` = nobody to name (company paid, or the driver has no linked user)
   *  and the grid renders `—`. */
  payerName: string | null;
  occurredAt: string | null;
}

export async function getPhoiPhieuTienDuong(tripId: number, executor: Executor = db): Promise<{
  tripId: number; tripCode: string | null;
  rows: PhoiPhieuTienDuongRow[]; totals: { total: number; confirmed: number };
  /** SIL-1068 — the trip's norm allowance when it is the money the board's
   *  Tiền đường cell falls back to (no counted confirmed driver road row),
   *  null otherwise. The dialog prints it so "Đã duyệt" equals the cell by
   *  construction in every combination. */
  normAllowance: number | null;
}> {
  const [trip] = await executor.select({
    tripId: s.trips.id, tripCode: s.trips.tripCode,
    totalRoadAllowance: s.tripFinancialState.totalRoadAllowance,
    roadAllowanceOverride: s.tripFinancialState.roadAllowanceOverride,
    carrierType: s.tripCarrierInfo.carrierType,
  }).from(s.trips)
    .leftJoin(s.tripFinancialState, eq(s.tripFinancialState.tripId, s.trips.id))
    .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
    .where(eq(s.trips.id, tripId)).limit(1);
  if (!trip) throw new ApiError(404, 'Không tìm thấy chuyến.');
  const rows = await executor.select({
    id: s.driverIncidentalCosts.id,
    costType: s.driverIncidentalCosts.costType,
    costGroup: s.driverIncidentalCosts.costGroup,
    feeName: s.driverIncidentalCosts.feeName,
    driverEnteredAmount: s.driverIncidentalCosts.driverEnteredAmount,
    amount: s.driverIncidentalCosts.amount,
    occurredAt: s.driverIncidentalCosts.occurredAt,
    driverName: s.drivers.name,
    payerKind: s.driverIncidentalCosts.payerKind,
    payerName: s.users.fullName,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
    version: s.expenseAccountingSources.version,
    // QA (card 20261005_373, lần 2): every mutation route keys on
    // `expense_accounting_sources.id`, NOT on the driver cost id. Without this
    // projection the tiền-đường row reported the COST id as its `sourceId`, so
    // "Từ chối" from the dialog sent the wrong id and always 404'd — the
    // backend was correct, the row was mislabelled.
    sourceTableId: s.expenseAccountingSources.id,
  })
    .from(s.driverIncidentalCosts)
    .leftJoin(s.drivers, eq(s.drivers.id, s.driverIncidentalCosts.driverId))
    // Card 20261005_373: the payer of a DRIVER cost is the driver's own user
    // account (`hydrateExpenseAccountingSource`'s DRIVER branch, expense-
    // accounting-source.service.ts:83 — `payerUserId = d.userId`). Joined from
    // `drivers.userId`, never from the cost row, and left-joined so a driver
    // with no linked user still yields its row with a `—` payer.
    .leftJoin(s.users, eq(s.users.id, s.drivers.userId))
    .leftJoin(s.expenseAccountingSources, and(
      eq(s.expenseAccountingSources.sourceKind, 'DRIVER'),
      eq(s.expenseAccountingSources.sourceId, s.driverIncidentalCosts.id),
    ))
    .where(and(eq(s.driverIncidentalCosts.tripId, tripId),
      // Retained correction history is distinct from genuinely unlinked legacy costs.
      or(isNull(s.expenseAccountingSources.id), ne(s.expenseAccountingSources.status, 'VOIDED'))))
    .orderBy(asc(s.driverIncidentalCosts.id));
  // SIL-1014 (CR-011 §5.1.6/§6.2): the dialog lists TIỀN ĐƯỜNG money only —
  // a lot cost (Phí nâng, Chi công nhân tại kho theo nhóm Chi phí lô hàng, …)
  // already lives in the board's CHI PHÍ PHÁT SINH / SỐ HĐ column and must
  // not appear twice. The SAME partition feeds the Tiền đường column sums, so
  // column total = dialog total by construction.
  const feeRows: PhoiPhieuTienDuongRow[] = rows
    .filter((row) => effectiveDriverCostGroup(row.costGroup, row.costType) === 'DRIVER_ROAD')
    .map((row) => ({
    // Fall back to the cost id only for a genuinely unlinked legacy cost (no
    // accounting source at all), which is the pre-existing display behaviour.
    sourceId: row.sourceTableId ?? row.id,
    version: row.version ?? 1,
    costType: row.costType,
    feeName: row.feeName,
    driverEnteredAmount: row.driverEnteredAmount == null ? null : Number(row.driverEnteredAmount),
    amount: Number(row.amount ?? 0),
    confirmed: row.confirmedAt != null,
    driverName: row.driverName,
    // Card 20261005_373: a COMPANY payer means the company fronted the money,
    // so naming the driver's user account would be a lie — the same gate the
    // DRIVER hydration applies. A null/absent payerKind is a legacy row, and
    // the hydration defaults those to USER, so they keep the name.
    payerName: row.payerKind === 'COMPANY' ? null : row.payerName ?? null,
    occurredAt: row.occurredAt,
  }));
  const confirmedRows = feeRows.filter((row) => row.confirmed);
  // SIL-1068 — mirror the board cell's fallback exactly: when no counted
  // confirmed road row decides the money (the cell's `confirmedRoadByTrip`
  // condition is a confirmed row with a non-negative amount), the cell reads
  // the trip's norm allowance, so the dialog carries that same number.
  const hasCountedConfirmedRows = feeRows.some((row) => row.confirmed && row.amount >= 0);
  return {
    tripId,
    tripCode: trip.tripCode,
    rows: feeRows,
    normAllowance: hasCountedConfirmedRows ? null : phoiPhieuRoadMoney({
      carrierType: trip.carrierType,
      totalRoadAllowance: trip.totalRoadAllowance,
      roadAllowanceOverride: trip.roadAllowanceOverride,
    }),
    totals: {
      // Card 20260928_197 — the driver cost amount is signed, so a negative row
      // must leave both road-fee totals exactly as if it did not exist. A trip
      // holding only negative rows still holds rows, so both cells read a known
      // 0 rather than "chưa xác định" — the same distinction the totals below
      // made before the column became signed.
      total: sumExcludingNegative(feeRows, (row) => row.amount),
      confirmed: sumExcludingNegative(confirmedRows, (row) => row.amount),
    },
  };
}

// ── Card 20260921_17: monthly phai-thu / phai-tra reports ───────────────────

export interface PhoiPhieuReportRow {
  party: string;
  /** Card 201026095604b — operational display label (shortName ?? name).
   *  `party` above stays the grouping/drill-down key (full THU name, legacy
   *  operational TRA label); display layers read this field instead of
   *  deriving a short form from the string. */
  partyShortName: string | null;
  /** Ledger-side entity identity — the ID the aging/payables reconciliation
   *  joins by (never a name). Null for the unknown/internal buckets. */
  partyId: number | null;
  /** Which ledger id space the `partyId` lives in: aging customer, payables
   *  carrier (customers.id), or payables vendor (suppliers.id). */
  partyKind: 'customer' | 'carrier' | 'vendor' | null;
  /** SIL-1015 (CR-011 Task 3.2) — the payables split key: true only for the
   *  own-fleet ('XE NHÀ — SILVER SEA') row. The report renders TWO tables on
   *  this field (Xe nhà – Silver Sea vs Nhà xe ngoài Vendor), each with its
   *  own total — never by matching the party display string. */
  isOwnFleet: boolean;
  tienNang: number;
  tienHa: number;
  psKhac: number;
  tongPhaiThuTra: number;
  daThuTra: number;
  conLai: number;
  ghiChu: string | null;
  /** Card 20260928_173 AC2/AC3 "số lượng" — how many times this subject
   *  transacted inside the filtered period: the distinct trips carrying one of
   *  its recorded movements, plus each trip-less movement of its own (a
   *  correct-route linked replacement carries money with no trip to hang on).
   *  Also the AC2 sort key, so the repeat customers land next to each other. */
  soLuong: number;
  /** AC3 — the subject's RECEIVABLE leg in the period (cash IN on its own
   *  movements). Paired with cash OUT by the voucher eligibility set at
   *  `:270-271` and with the board's `chiHoThu`; one side is what the table
   *  already prints, and the other was dropped until AC3 asked for both. */
  phaiThu: number;
  /** AC3 — the subject's PAYABLE leg in the period (cash OUT). */
  phaiTra: number;
}

const INTERNAL_CARRIER_CODE = 'XE NHÀ — SILVER SEA';

/** Bucket an ops fee into the customer's three families via the structural
 *  category (LIFT → nâng, DROP → hạ, else → PS khác) — never by name. */
function bucketByCategory(category: string | null | undefined): 'nang' | 'ha' | 'khac' {
  if (category === 'LIFT') return 'nang';
  if (category === 'DROP') return 'ha';
  return 'khac';
}

export interface PhoiPhieuReportQuery {
  kind: 'THU' | 'TRA'; dateFrom?: string; dateTo?: string;
  /** Card 20260921_8 — per-accountant scope. A staff id filters to trips
   *  whose truck's ACTIVE assignment names them; explicit null = unassigned
   *  only; includeUnassigned adds the unassigned bucket beside an id.
   *  Absent = no filtering (existing callers byte-compatible). */
  accountantId?: number | null; includeUnassigned?: boolean;
}

/** Card 191026160000 — the trip window (period + accountant scope) both report
 *  surfaces read: the per-party summary and the per-party drill-down. One
 *  implementation, so a drill-down can never show a lot the summary left out
 *  (or the reverse). */
async function reportTripIds(query: PhoiPhieuReportQuery, opts: { skipWindow?: boolean } = {}): Promise<number[]> {
  const tripConditions: (SQL | undefined)[] = [isNull(s.trips.deletedAt), ne(s.trips.status, 'CANCELED')];
  if (!opts.skipWindow) {
    if (query.dateFrom) tripConditions.push(gte(s.trips.departureDate, query.dateFrom));
    if (query.dateTo) tripConditions.push(lte(s.trips.departureDate, query.dateTo));
  }
  if (query.accountantId !== undefined) {
    const allAssignedTruckIds = (await db.select({ truckId: s.truckAccountantAssignments.truckId })
      .from(s.truckAccountantAssignments)
      .where(isNull(s.truckAccountantAssignments.endedAt))).map((row) => row.truckId);
    const unassignedTruckFilter = or(
      isNull(s.trips.truckId),
      notInArray(s.trips.truckId, allAssignedTruckIds.length ? allAssignedTruckIds : [0]),
    );
    if (query.accountantId === null) {
      tripConditions.push(unassignedTruckFilter);
    } else {
      const myTruckIds = (await db.select({ truckId: s.truckAccountantAssignments.truckId })
        .from(s.truckAccountantAssignments)
        .where(and(
          eq(s.truckAccountantAssignments.accountantId, query.accountantId),
          isNull(s.truckAccountantAssignments.endedAt),
        ))).map((row) => row.truckId);
      tripConditions.push(query.includeUnassigned
        ? or(inArray(s.trips.truckId, myTruckIds.length ? myTruckIds : [0]), unassignedTruckFilter)
        : inArray(s.trips.truckId, myTruckIds.length ? myTruckIds : [0]));
    }
  }
  return (await db.select({ id: s.trips.id })
    .from(s.trips).where(and(...tripConditions))).map((row) => row.id);
}

/** The recorded OPS sources of the report window. In-trip rows scope by the
 *  trip window; NULL-trip rows (correct-route linked-replacement leaves
 *  trip_id null) scope by the expense's own business date so a correction can
 *  never drop money from the report. Shared with the drill-down for the same
 *  one-implementation reason as `reportTripIds`. SIL-1102: the THU side also
 *  reads the lot's confirmed lái-xe khai khoản (sourceKind DRIVER,
 *  DRIVER_SHIPMENT only — the same set the phiếu-thu engine books, SIL-1099):
 *  before this, a phiếu thu issued over a driver-only lot allocated onto a
 *  source the report never selected, so the customer's 300.000₫ appeared in
 *  NO report row (owner firsthand 27/11, trip 204). Road money (DRIVER_ROAD
 *  incl. the legacy TOLL/PARKING/PER_DIEM fallback) never enters — tiền đường
 *  has its own road and stays out of receivables. TRA stays OPS-only (the
 *  driver payout rides the hoàn-ứng flow, never a phiếu chi). */
async function reportSources(kind: 'THU' | 'TRA', tripIds: number[], dateFrom?: string, dateTo?: string) {
  const opsRows = await db.select({
    id: s.expenseAccountingSources.id,
    tripId: s.expenseAccountingSources.tripId,
    shipmentId: s.expenseAccountingSources.shipmentId,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
    version: s.expenseAccountingSources.version,
    allocatedAdvanceAmount: s.expenseAccountingSources.allocatedAdvanceAmount,
    nativeId: s.opsExpenseEntries.id,
    feeName: s.opsExpenseEntries.feeName,
    amount: s.opsExpenseEntries.amount,
    customerChargeAmount: s.opsExpenseEntries.customerChargeAmount,
    category: s.forwarderExpenseTypes.category,
  })
    .from(s.expenseAccountingSources)
    .innerJoin(s.opsExpenseEntries, eq(s.opsExpenseEntries.id, s.expenseAccountingSources.sourceId))
    // SIL-729 r6 (owner ruling 09/11) — a source attached to a SOFT-DELETED
    // lot is excluded from the report wholesale (deleted lot = no report row,
    // both directions and both windows). The source's own lot id is the
    // authority (NOT NULL column), so one join covers the trip window and the
    // trip-less paidAt window alike.
    .innerJoin(s.shipments, and(eq(s.shipments.id, s.expenseAccountingSources.shipmentId), isNull(s.shipments.deletedAt)))
    .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
    .where(and(
      or(
        inArray(s.expenseAccountingSources.tripId, tripIds),
        and(
          isNull(s.expenseAccountingSources.tripId),
          dateFrom ? gte(s.opsExpenseEntries.paidAt, dateFrom) : undefined,
          dateTo ? lte(s.opsExpenseEntries.paidAt, dateTo) : undefined,
        ),
      ),
      eq(s.expenseAccountingSources.sourceKind, 'OPS'), eq(s.expenseAccountingSources.status, 'RECORDED')));
  if (kind !== 'THU' || tripIds.length === 0) return opsRows;
  const driverRows = (await db.select({
    id: s.expenseAccountingSources.id,
    tripId: s.expenseAccountingSources.tripId,
    shipmentId: s.expenseAccountingSources.shipmentId,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
    version: s.expenseAccountingSources.version,
    allocatedAdvanceAmount: sql<string | null>`null`,
    nativeId: s.driverIncidentalCosts.id,
    feeName: s.driverIncidentalCosts.feeName,
    // Phải thu của khoản lái xe khai là số THU KHÁCH — đúng số bút toán
    // phiếu thu đặt vào (remaining = customerCharge − cash IN), không phải
    // chi phí lái xe ghi sổ.
    amount: s.driverIncidentalCosts.customerChargeAmount,
    customerChargeAmount: s.driverIncidentalCosts.customerChargeAmount,
    category: sql<string | null>`null`,
    costGroup: s.driverIncidentalCosts.costGroup,
    costType: s.driverIncidentalCosts.costType,
  })
    .from(s.expenseAccountingSources)
    .innerJoin(s.driverIncidentalCosts, eq(s.driverIncidentalCosts.id, s.expenseAccountingSources.sourceId))
    .where(and(
      inArray(s.expenseAccountingSources.tripId, tripIds),
      eq(s.expenseAccountingSources.sourceKind, 'DRIVER'), eq(s.expenseAccountingSources.status, 'RECORDED'),
      isNotNull(s.expenseAccountingSources.confirmedAt))))
    // The board/phiếu lockstep predicate: road money never enters receivables.
    .filter((source) => effectiveDriverCostGroup(source.costGroup, source.costType) === 'DRIVER_SHIPMENT');
  return [...opsRows, ...driverRows];
}

/** Party identity for the report surfaces. `party` (the grouping label)
 *  stays the legacy full/operational name the money has always grouped under;
 *  `partyShortName` is the operational display label (shortName ?? name) and
 *  `partyId`+`partyKind` are the ENTITY identity the monthly summary joins
 *  its ledger reconciliation by (card 201026095604b — never derive-by-string:
 *  two "LONG MINH" strings can be different rows, and a shortened display
 *  label no longer matches the aging/payables full-name keys).
 *  `partyKind` follows the ledger's own id spaces: `customer` (aging
 *  customerId), `carrier` (payables carrier branch = customers.id),
 *  `vendor` (payables vendor branch = suppliers.id). */
type ReportPartyKind = 'customer' | 'carrier' | 'vendor';
type ReportPartyInfo = {
  name: string | null;
  ghiChu: string | null;
  shortName: string | null;
  partyId: number | null;
  partyKind: ReportPartyKind | null;
  /** SIL-1015 (CR-011 Task 3.2) — the money's source fleet, structurally:
   *  true only for the own-fleet ('XE NHÀ — SILVER SEA') bucket, so the
   *  payables report splits Xe nhà vs Vendor on a wire fact, never on the
   *  party display string. */
  isOwnFleet: boolean;
};

/** Party attribution for the report surfaces (card FB-061 soft-delete law and
 *  card 191026100030 fulfillment fallback included). Extracted from
 *  `getPhoiPhieuReport` so the drill-down resolves the SAME party label the
 *  summary row prints — the drill-down is reached by clicking that label. */
async function resolveReportTripParties(kind: 'THU' | 'TRA', tripIds: number[]): Promise<Map<number, ReportPartyInfo>> {
  const tripParty = new Map<number, ReportPartyInfo>();
  if (tripIds.length === 0) return tripParty;
  if (kind === 'THU') {
    const parties = await db.select({
      tripId: s.trips.id,
      id: s.customers.id,
      name: s.customers.name,
      // Card 201026095604b — the operational display label rides its own
      // field; `party` above stays the full name the grouping/Drill-down key.
      shortName: sql<string | null>`${operationalName(s.customers.shortName, s.customers.name)}`,
      ghiChu: s.shipments.customerNotes,
    })
      .from(s.trips)
      // FB-061: the THU party must never print a soft-deleted customer's name;
      // its money reports under the 'Thiếu khách hàng' label (SIL-729 r7,
      // KB §6.7 — missing data names what is missing; money is never
      // silently dropped).
      .leftJoin(s.customers, and(eq(s.customers.id, s.trips.customerId), isNull(s.customers.deletedAt)))
      // Card 191026100030 — same trip→lot fallback as the board reads: a
      // wave-model trip's lot lives on the fulfillment, and the customer note
      // (ghiChu) must resolve there too.
      .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
      .leftJoin(s.shipments, eq(s.shipments.id, sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`))
      .where(inArray(s.trips.id, tripIds));
    for (const row of parties) {
      if (!tripParty.has(row.tripId)) {
        tripParty.set(row.tripId, {
          name: row.name, ghiChu: row.ghiChu,
          shortName: row.shortName && row.shortName.trim() ? row.shortName : row.name,
          partyId: row.id ?? null, partyKind: row.id != null ? 'customer' : null,
          isOwnFleet: false,
        });
      }
    }
  } else {
    const parties = await db.select({
      tripId: s.trips.id,
      name: sql<string | null>`case when ${s.tripCarrierInfo.carrierType} = 'EXTERNAL' then ${externalCarrierName}
        when nullif(${s.trucks.licensePlate}, '') is not null then ${INTERNAL_CARRIER_CODE} else null end`,
      // SIL-1015 — the structural xe-nhà fact, projected from the SAME case
      // arms that name the party (EXTERNAL carrier vs the plated own fleet),
      // so the name and the flag can never disagree.
      isOwnFleet: sql<boolean>`case when ${s.tripCarrierInfo.carrierType} = 'EXTERNAL' then false
        when nullif(${s.trucks.licensePlate}, '') is not null then true else false end`,
      // Card 201026095604b — the ledger-side identity: CUSTOMER-shape carriers
      // live in the payables CARRIER branch (customers.id), SUPPLIER-shape in
      // the VENDOR branch (suppliers.id). Null for the internal fleet bucket.
      carrierId: carrierCustomer.id,
      supplierId: carrierSupplier.id,
    })
      .from(s.trips)
      .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
      // FB-061: same soft-delete law as the board — deleted carrier masters
      // fall through to the 'không còn trong danh mục' fallback, never a name.
      .leftJoin(carrierCustomer, and(eq(carrierCustomer.id, s.tripCarrierInfo.externalEntityId), eq(s.tripCarrierInfo.externalEntityType, 'CUSTOMER'), isNull(carrierCustomer.deletedAt)))
      .leftJoin(carrierSupplier, and(eq(carrierSupplier.id, s.tripCarrierInfo.externalEntityId), eq(s.tripCarrierInfo.externalEntityType, 'SUPPLIER'), isNull(carrierSupplier.deletedAt)))
      .leftJoin(supplierCarrierCustomer, and(eq(supplierCarrierCustomer.id, carrierSupplier.linkedCustomerId), eq(supplierCarrierCustomer.isCarrier, true), eq(supplierCarrierCustomer.status, 'ACTIVE'), isNull(supplierCarrierCustomer.deletedAt)))
      .leftJoin(s.trucks, eq(s.trucks.id, s.trips.truckId)).where(inArray(s.trips.id, tripIds));
    for (const row of parties) {
      if (!tripParty.has(row.tripId)) {
        // externalCarrierName already projects the operational label
        // (shortName ?? name) — the TRA side has printed short names since
        // its birth; shortName mirrors it so the FE has ONE display field.
        const partyId = row.carrierId ?? row.supplierId ?? null;
        tripParty.set(row.tripId, {
          name: row.name, ghiChu: null,
          shortName: row.name,
          partyId,
          partyKind: partyId == null ? null : row.carrierId != null ? 'carrier' : 'vendor',
          isOwnFleet: row.isOwnFleet === true,
        });
      }
    }
  }
  return tripParty;
}

/** SIL-729 — the shipment-level party fallback for trip-less OPS sources.
 *  A fee attached to the SHIPMENT (shared by the lot's trips) has tripId NULL;
 *  the bucket step used to drop it into 'Chưa xác định' wholesale. The
 *  fallback resolves:
 *    · THU — the shipment's customer operationalName (FB-061: a soft-deleted
 *      master never prints; its money reports under 'Thiếu khách hàng').
 *    · TRA (SIL-729 r2→r4) — first through EVERY live trip of the shipment
 *      (the exact candidate law `expenseTripCandidates` links sources by:
 *      deletedAt NULL, not CANCELED), read via the
 *      coalesce(trips.shipmentId, fulfillment.shipmentId) union (r4 —
 *      fulfillment-linked trips are no longer invisible). Ops 'chi hộ'
 *      money rides the SHARED lot, so the lot's carrier fact is whatever
 *      ALL its live trips agree on (entity identity, never the display
 *      string). When the trips cannot name a carrier — 0 live trips (the
 *      Hủy phân xe flow cancels the lot's last one, QA 08–09/11) or a trip
 *      whose carrier does not resolve — r4 falls back to the lot's OWN
 *      planned carrier assignment (live `shipment_fulfillments`, all-agree
 *      over fulfillments): an EXTERNAL carrier master or the plated
 *      internal fleet. A never-assigned lot ('Chưa phân xe'), a deleted
 *      carrier master, or disagreeing assignments keep no carrier party
 *      (one shared fee cannot be split across parties, and no fact names
 *      no one).
 *    · TRA (r7, KB §6.7 — owner instruction 10/11, superseding the r6
 *      lot-code label) — lot-attached money NEVER reads 'Chưa xác định',
 *      and missing data names WHAT is missing: whatever the two laws above
 *      could not name is a lot whose carrier fact is missing, so the party
 *      label is 'Thiếu nhà xe'. partyId/partyKind stay null: the label is
 *      not a ledger entity and must never join the carrier ledger by id
 *      (card 201026095604b). THU keeps FB-061 — a soft-deleted customer's
 *      money moves to 'Thiếu khách hàng' (the name still never prints,
 *      the money never drops).
 *  Returns the party plus, when a UNIQUE live trip exists, its id — the
 *  drill-down groups the resolved money under that real trip; a multi-trip
 *  resolution groups under the synthetic shipment key. */
async function resolveShipmentFallbackParties(kind: 'THU' | 'TRA', shipmentIds: number[]): Promise<Map<number, { party: ReportPartyInfo; liveTripId: number | null }>> {
  const map = new Map<number, { party: ReportPartyInfo; liveTripId: number | null }>();
  const ids = [...new Set(shipmentIds.filter((id): id is number => id != null))];
  if (ids.length === 0) return map;
  if (kind === 'THU') {
    const rows = await db.select({
      shipmentId: s.shipments.id,
      id: s.customers.id,
      name: s.customers.name,
      shortName: sql<string | null>`${operationalName(s.customers.shortName, s.customers.name)}`,
      ghiChu: s.shipments.customerNotes,
    })
      .from(s.shipments)
      .leftJoin(s.customers, and(eq(s.customers.id, s.shipments.customerId), isNull(s.customers.deletedAt)))
      .where(inArray(s.shipments.id, ids));
    for (const row of rows) {
      map.set(row.shipmentId, {
        party: {
          name: row.name, ghiChu: row.ghiChu,
          shortName: row.shortName && row.shortName.trim() ? row.shortName : row.name,
          partyId: row.id ?? null, partyKind: row.id != null ? 'customer' : null,
          isOwnFleet: false,
        },
        liveTripId: null,
      });
    }
    return map;
  }
  const liveFulfillments = await db.select({
    shipmentId: s.shipmentFulfillments.shipmentId,
    fulfillmentId: s.shipmentFulfillments.id,
    plannedCarrierType: s.shipmentFulfillments.plannedCarrierType,
    plannedExternalCarrierId: s.shipmentFulfillments.plannedExternalCarrierId,
    plate: s.shipmentFulfillments.plannedVehiclePlateNumber,
  })
    .from(s.shipmentFulfillments)
    .where(and(inArray(s.shipmentFulfillments.shipmentId, ids), isNull(s.shipmentFulfillments.canceledAt)));
  const fulfillmentIds = liveFulfillments.map((row) => row.fulfillmentId);
  // SIL-729 r4 — a lot's trips may link through their FULFILLMENT only
  // (`trips.shipment_id` is nullable; the same coalesce union every other
  // phoi read uses, card 191026100030). Reading `trips.shipment_id` alone
  // made exactly the re-dispatched / hàng-lẻ lots invisible to the r2
  // all-agree law and stranded their shared fees in 'Chưa xác định'.
  const liveTrips = await db.select({
    shipmentId: sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`,
    tripId: s.trips.id,
  })
    .from(s.trips)
    .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .where(and(
      fulfillmentIds.length > 0
        ? or(inArray(s.trips.shipmentId, ids), inArray(s.trips.fulfillmentId, fulfillmentIds))
        : inArray(s.trips.shipmentId, ids),
      isNull(s.trips.deletedAt), ne(s.trips.status, 'CANCELED')));
  const liveByShipment = new Map<number, number[]>();
  for (const row of liveTrips) {
    if (row.shipmentId == null) continue;
    const list = liveByShipment.get(row.shipmentId) ?? [];
    list.push(row.tripId);
    liveByShipment.set(row.shipmentId, list);
  }
  // SIL-729 r2 — resolve through EVERY live trip, not just a unique one: an
  // Ops 'chi hộ' fee rides the SHARED lot, so its carrier fact is whatever the
  // lot's own trips agree on. Identity is the entity pair (kind+id) with the
  // label as a tiebreaker — never compare display strings alone (card
  // 201026095604b: two identical strings can be different entities).
  const allTripIds = [...liveByShipment.values()].flat();
  const tripParty = await resolveReportTripParties('TRA', allTripIds);
  const identityOf = (party: ReportPartyInfo): string =>
    `${party.partyKind ?? ''}:${party.partyId ?? ''}:${party.name ?? ''}`;
  for (const [shipmentId, trips] of liveByShipment) {
    if (trips.length === 0) continue;
    const parties = trips.map((tripId) => tripParty.get(tripId));
    // One trip without a resolvable carrier never names the bucket.
    if (parties.some((party) => party == null)) continue;
    const first = parties[0]!;
    if (!parties.every((party): party is ReportPartyInfo => party != null && identityOf(party) === identityOf(first))) continue;
    map.set(shipmentId, { party: first, liveTripId: trips.length === 1 ? trips[0]! : null });
  }
  // SIL-729 r4 — the lot's OWN carrier fact: whenever the trips cannot name
  // ONE carrier — 0 live trips (the Hủy phân xe flow cancels the lot's last
  // one, QA 08–09/11), a trip whose carrier does not resolve, or live trips
  // that DISAGREE — the fee still rides a lot that holds its planned carrier
  // assignment in `shipment_fulfillments` (the '4GS / Chờ bổ sung biển'
  // shape survives its trip cancel — QA 09/11). The planned assignment is
  // the lot's own booking fact and it wins over the unknown bucket: all live
  // fulfillments naming ONE carrier identity resolve the party — EXTERNAL +
  // planned carrier master (isCarrier, live — FB-061 class: a deleted master
  // never prints) → the operational label, carrier party; OWN + planned
  // plate → the internal fleet code. A fulfillment with no assignment
  // ('Chưa phân xe': plate-less OWN or never planned) or assignments that
  // disagree keep the bucket — a shared fee never invents or splits a
  // party.
  if (fulfillmentIds.length > 0) {
    const externalIds = liveFulfillments
      .map((row) => row.plannedExternalCarrierId)
      .filter((id): id is number => id != null);
    const externalNames = new Map<number, string>();
    if (externalIds.length > 0) {
      const masters = await db.select({
        id: s.customers.id,
        name: sql<string | null>`${operationalName(s.customers.shortName, s.customers.name)}`,
      })
        .from(s.customers)
        .where(and(inArray(s.customers.id, externalIds), eq(s.customers.isCarrier, true), isNull(s.customers.deletedAt)));
      for (const master of masters) {
        if (master.name) externalNames.set(master.id, master.name);
      }
    }
    const factByFulfillment = new Map<number, { identity: string; party: ReportPartyInfo }>();
    for (const row of liveFulfillments) {
      if (row.plannedExternalCarrierId != null) {
        const name = externalNames.get(row.plannedExternalCarrierId);
        if (name == null) continue;
        factByFulfillment.set(row.fulfillmentId, {
          identity: `carrier:${row.plannedExternalCarrierId}:${name}`,
          party: { name, ghiChu: null, shortName: name, partyId: row.plannedExternalCarrierId, partyKind: 'carrier', isOwnFleet: false },
        });
      } else if (row.plate != null && row.plate !== '') {
        factByFulfillment.set(row.fulfillmentId, {
          identity: `internal::${INTERNAL_CARRIER_CODE}`,
          party: { name: INTERNAL_CARRIER_CODE, ghiChu: null, shortName: INTERNAL_CARRIER_CODE, partyId: null, partyKind: null, isOwnFleet: true },
        });
      }
    }
    const identitiesByShipment = new Map<number, string[]>();
    const partyByShipment = new Map<number, ReportPartyInfo>();
    for (const row of liveFulfillments) {
      const fact = factByFulfillment.get(row.fulfillmentId);
      const list = identitiesByShipment.get(row.shipmentId) ?? [];
      if (fact) {
        list.push(fact.identity);
        partyByShipment.set(row.shipmentId, fact.party);
      } else {
        // An unassigned fulfillment poisons its lot: 'Chưa phân xe' names nobody.
        list.push('');
      }
      identitiesByShipment.set(row.shipmentId, list);
    }
    for (const [shipmentId, identities] of identitiesByShipment) {
      if (map.has(shipmentId)) continue;
      const first = identities[0] ?? '';
      if (first === '' || !identities.every((identity) => identity === first)) continue;
      const party = partyByShipment.get(shipmentId);
      if (!party) continue;
      map.set(shipmentId, { party, liveTripId: null });
    }
  }
  // SIL-729 r7 (KB §6.7, owner instruction 10/11 — supersedes the r6 lot-code
  // label): lot-attached money NEVER reads 'Chưa xác định', and missing data
  // names WHAT is missing. Whatever the two carrier laws above could not name
  // is a lot whose CARRIER fact is missing — a 'Chưa phân xe' lot, a
  // never-planned one, a mixed-carrier one — so the party label is
  // 'Thiếu nhà xe'. The label is not a ledger entity — partyId/partyKind stay
  // null so the payables reconciliation can never join it to a carrier id
  // (card 201026095604b).
  for (const id of ids) {
    if (!map.has(id)) {
      map.set(id, {
        party: { name: MISSING_CARRIER_LABEL, ghiChu: null, shortName: MISSING_CARRIER_LABEL, partyId: null, partyKind: null, isOwnFleet: false },
        liveTripId: null,
      });
    }
  }
  return map;
}

/** SIL-1102 — the raw allocation rows answered AS OF a close date (the same
 *  reversal law as getExpenseCashTotalsAsOfBatch): an allocation counts when
 *  its voucher movement's valueDate ≤ asOfDate and the voucher is RECORDED, or
 *  REVERSED with the reversal movement dated AFTER asOfDate (the money was
 *  there at close, the later reversal must not rewrite history). Read over the
 *  WHOLE recorded source set — tiền ĐÃ THU/TRẢ là TIỀN: nó theo ngày giá trị
 *  của movement và đi theo ĐỐI TƯỢNG, không bị chặn bởi cửa sổ departureDate
 *  của chuyến (phiếu ngày giá trị 10/11 trên chuyến 20/12 phải hiện ở mọi
 *  chốt từ 10/11 — owner firsthand 27/11, trip 204). Scope + party attribution
 *  happen at the fold in getPhoiPhieuReport. */
async function reportCashRowsAsOf(asOfDate: string) {
  const reversalMovement = alias(s.treasuryMovements, 'phoi_report_cash_reversal');
  return db.select({
    sourceId: s.expenseAccountingSources.id,
    tripId: s.expenseAccountingSources.tripId,
    shipmentId: s.expenseAccountingSources.shipmentId,
    amount: s.expenseCashAllocations.amount,
    direction: s.treasuryMovements.direction,
    status: s.expenseCashVouchers.status,
    reversalValueDate: reversalMovement.valueDate,
  })
    .from(s.expenseCashAllocations)
    .innerJoin(s.expenseCashVouchers, eq(s.expenseCashVouchers.id, s.expenseCashAllocations.voucherId))
    .innerJoin(s.treasuryMovements, eq(s.treasuryMovements.id, s.expenseCashVouchers.treasuryMovementId))
    .innerJoin(s.expenseAccountingSources, eq(s.expenseAccountingSources.id, s.expenseCashAllocations.expenseAccountingSourceId))
    .leftJoin(reversalMovement, and(
      eq(reversalMovement.reversalOfId, s.treasuryMovements.id),
      eq(reversalMovement.status, 'POSTED'),
      eq(reversalMovement.amount, s.treasuryMovements.amount),
    ))
    .where(lte(s.treasuryMovements.valueDate, asOfDate));
}

export async function getPhoiPhieuReport(query: PhoiPhieuReportQuery): Promise<{ rows: PhoiPhieuReportRow[]; grand: PhoiPhieuReportRow }> {
  const tripIds = await reportTripIds(query);
  const sources = await reportSources(query.kind, tripIds, query.dateFrom, query.dateTo);
  // SIL-1102 — the party cash answers AS OF the close date over the whole
  // recorded source set. The accountant SCOPE still gates it (SELF/UNASSIGNED
  // must never leak another accountant's phiếu), but the trip WINDOW must not:
  // tiền theo ngày giá trị, không theo ngày departure của chuyến.
  const asOfDate = query.dateTo ?? todayIsoVn();
  const scopeTripIdSet = query.dateFrom || query.dateTo
    ? new Set(await reportTripIds(query, { skipWindow: true }))
    : null;
  const cashRows = (await reportCashRowsAsOf(asOfDate)).filter((row) => {
    const counted = row.status === 'RECORDED'
      || (row.status === 'REVERSED' && row.reversalValueDate != null && row.reversalValueDate > asOfDate);
    if (!counted) return false;
    if (row.tripId != null && scopeTripIdSet && !scopeTripIdSet.has(row.tripId)) return false;
    return true;
  });
  const cashTripIds = [...new Set(cashRows.map((row) => row.tripId).filter((id): id is number => id != null))];
  // Party attribution — ONE read covering the fee window AND the cash trips,
  // so a cash-only party resolves through the same trip party map the fees use.
  const tripParty = await resolveReportTripParties(query.kind, [...new Set([...tripIds, ...cashTripIds])]);
  // SIL-729 — every source's lot resolves through the fallback map: trip-less
  // sources take their party from it, and a trip whose carrier does not
  // resolve (r6) falls back to the lot party the map now always carries.
  const fallbackShipmentIds = [...new Set([
    ...sources.map((source) => source.shipmentId),
    ...cashRows.map((row) => row.shipmentId),
  ].filter((id): id is number => id != null))];
  const shipmentFallback = await resolveShipmentFallbackParties(query.kind, fallbackShipmentIds);
  // Party-level as-of cash: {IN, OUT} + movement keys per party label — the
  // SAME label the fee buckets group under, so one merge folds it in.
  const cashByParty = new Map<string, { IN: number; OUT: number; movements: Set<string>; partyInfo: ReportPartyInfo | null }>();
  for (const row of cashRows) {
    const resolvedParty = row.tripId != null ? tripParty.get(row.tripId)
      : row.shipmentId != null ? shipmentFallback.get(row.shipmentId)?.party : undefined;
    const partyInfo = resolvedParty?.name != null ? resolvedParty
      : row.shipmentId != null ? shipmentFallback.get(row.shipmentId)?.party : undefined;
    const party = partyInfo?.name ?? (row.shipmentId != null
      ? (query.kind === 'TRA' ? MISSING_CARRIER_LABEL : MISSING_CUSTOMER_LABEL)
      : UNATTACHED_LABEL);
    const bucket = cashByParty.get(party) ?? {
      IN: 0, OUT: 0, movements: new Set<string>(),
      partyInfo: partyInfo?.name != null ? partyInfo : null,
    };
    if (row.direction === 'IN') bucket.IN += Number(row.amount);
    else bucket.OUT += Number(row.amount);
    bucket.movements.add(row.tripId != null ? `trip:${row.tripId}` : `source:${row.sourceId}`);
    cashByParty.set(party, bucket);
  }
  const groups = new Map<string, { tienNang: number; tienHa: number; psKhac: number; da: number; ghiChu: string | null; soLuong: number; phaiThu: number; phaiTra: number; movements: Set<string>; partyInfo: ReportPartyInfo | null }>();
  for (const source of sources) {
    // A NULL trip (the correct-route linked-replacement nulls the source's
    // trip_id, or the fee attaches to the shared shipment) must not silently
    // drop the money from the report — SIL-729: a trip-less source first
    // tries the shipment fallback, and only truly unresolved money reports
    // under the unknown party.
    const resolvedParty = source.tripId != null ? tripParty.get(source.tripId)
      : source.shipmentId != null ? shipmentFallback.get(source.shipmentId)?.party : undefined;
    // SIL-729 r7 (KB §6.7) — a trip whose carrier does not resolve is still
    // lot-attached money: the lot party names it before the unknown bucket
    // may, and a lot-attached party the joins could not name reads the
    // missing-datum label ('Thiếu nhà xe' / 'Thiếu khách hàng'), never 0.
    const partyInfo = resolvedParty?.name != null ? resolvedParty
      : source.shipmentId != null ? shipmentFallback.get(source.shipmentId)?.party : undefined;
    const party = partyInfo?.name ?? (source.shipmentId != null
      ? (query.kind === 'TRA' ? MISSING_CARRIER_LABEL : MISSING_CUSTOMER_LABEL)
      : UNATTACHED_LABEL);
    const bucket = groups.get(party) ?? {
      tienNang: 0, tienHa: 0, psKhac: 0, da: 0, ghiChu: partyInfo?.ghiChu ?? null,
      soLuong: 0, phaiThu: 0, phaiTra: 0, movements: new Set<string>(),
      // Card 201026095604b — first-non-null identity wins for the bucket: one
      // grouping label maps to one entity (the grouping itself is name-keyed,
      // so a second different id under the same name is the soft-deleted/
      // fallback case the name-join already could not disambiguate either).
      partyInfo: partyInfo?.name != null ? partyInfo : null,
    };
    const bucketKey = bucketByCategory(source.category);
    // Card 20260928_197 — the signed cost side drops negative rows; the ĐÃ
    // THU/TRẢ cash is a SEPARATE money flow merged party-wide below (SIL-1102
    // — theo ngày giá trị của phiếu, không theo cửa sổ chuyến), so this loop
    // only builds the PHẢI side + transaction keys.
    const amount = sumExcludingNegative([source], (row) => row.amount ?? 0);
    if (bucketKey === 'nang') bucket.tienNang += amount;
    else if (bucketKey === 'ha') bucket.tienHa += amount;
    else bucket.psKhac += amount;
    // AC2/AC3 `số lượng`: one per trip the subject transacted on, with a
    // trip-less movement counted as its own transaction. The Set is what makes
    // a lot with several fees on one trip read as ONE transaction, matching
    // "xhd nhiều lần 1 tháng" rather than "fee line nhiều lần". The cash side
    // (phiếu) adds the same-shaped keys in the merge below.
    bucket.movements.add(source.tripId != null ? `trip:${source.tripId}` : `source:${source.id}`);
    groups.set(party, bucket);
  }

  // SIL-1102 — merge the party-level as-of cash: da/phaiThu/phaiTra are CASH,
  // dated by the phiếu's valueDate (as-of the close), attributed per party.
  // A cash-only party creates its row (phải 0 + đã thu X — trả trước, con lại
  // âm is the over-pay annotation the FE already prints); a later reversal
  // erases the money only from closes AFTER the reversal day.
  for (const [party, cash] of cashByParty) {
    const bucket = groups.get(party) ?? {
      tienNang: 0, tienHa: 0, psKhac: 0, da: 0, ghiChu: cash.partyInfo?.ghiChu ?? null,
      soLuong: 0, phaiThu: 0, phaiTra: 0, movements: new Set<string>(),
      partyInfo: cash.partyInfo,
    };
    bucket.da += query.kind === 'THU' ? cash.IN : cash.OUT;
    bucket.phaiThu += cash.IN;
    bucket.phaiTra += cash.OUT;
    for (const movementKey of cash.movements) bucket.movements.add(movementKey);
    groups.set(party, bucket);
  }

  const rows: PhoiPhieuReportRow[] = [...groups.entries()].map(([party, bucket]) => {
    const tong = bucket.tienNang + bucket.tienHa + bucket.psKhac;
    const conLai = tong - bucket.da;
    // Honest-and-additive: daThuTra reports the over-paid actual (may exceed
    // tong, conLai goes negative) so the FE over-pay annotation can fire.
    return { party, partyShortName: bucket.partyInfo?.shortName ?? null,
      partyId: bucket.partyInfo?.partyId ?? null, partyKind: bucket.partyInfo?.partyKind ?? null,
      isOwnFleet: bucket.partyInfo?.isOwnFleet ?? false,
      tienNang: bucket.tienNang, tienHa: bucket.tienHa, psKhac: bucket.psKhac,
      tongPhaiThuTra: tong, daThuTra: bucket.da, conLai, ghiChu: bucket.ghiChu,
      soLuong: bucket.movements.size, phaiThu: bucket.phaiThu, phaiTra: bucket.phaiTra };
  })
    // Card 20260928_173 AC2 — the PM's order: "Ưu tiên thứ tự, với những khách
    // xhd nhiều lần 1 tháng, được ưu tiên xếp nối tiếp" — the subjects that
    // transacted most come first, so the repeat customers sit side by side. The
    // name is the tiebreaker the PM's own ruling asks for: without it two
    // subjects with the same count could swap places between two renders of one
    // period. `localeCompare(…, 'vi')` is total and stable, so equal names
    // cannot reorder either — and the grouping above already merged them.
    .sort((a, b) => b.soLuong - a.soLuong || a.party.localeCompare(b.party, 'vi'));
  const grand = rows.reduce((acc, row) => ({
    party: 'TỔNG CỘNG', partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false,
    tienNang: acc.tienNang + row.tienNang, tienHa: acc.tienHa + row.tienHa,
    psKhac: acc.psKhac + row.psKhac, tongPhaiThuTra: acc.tongPhaiThuTra + row.tongPhaiThuTra,
    daThuTra: acc.daThuTra + row.daThuTra, conLai: acc.conLai + row.conLai, ghiChu: null,
    soLuong: acc.soLuong + row.soLuong, phaiThu: acc.phaiThu + row.phaiThu, phaiTra: acc.phaiTra + row.phaiTra,
  }), { party: 'TỔNG CỘNG', partyShortName: null as string | null, partyId: null as number | null, partyKind: null as PhoiPhieuReportRow['partyKind'], isOwnFleet: false, tienNang: 0, tienHa: 0, psKhac: 0, tongPhaiThuTra: 0, daThuTra: 0, conLai: 0, ghiChu: null, soLuong: 0, phaiThu: 0, phaiTra: 0 });
  return { rows, grand };
}

/** Card 191026160000 — one lot row of the report drill-down ("bảng các lô
 *  chưa thanh toán" of the clicked party). The amounts are the SAME split the
 *  summary prints (nâng / hạ / PS khác via the category bucket), and `entries`
 *  carries each source's open remainder so the batch phiếu the drawer issues
 *  previews exactly what the voucher engine will consume. */
export interface PhoiPhieuPartyLot {
  /** The trip the lot books through; NULL for a shared shipment's fees with
   *  no single live trip (SIL-729). SIL-1030 (K6.13): those book through
   *  their shipmentId in the batch phiếu — negated as the drawer's selection
   *  key, never colliding with trip ids. */
  tripId: number | null;
  shipmentId: number;
  billOrBooking: string | null;
  containerNumber: string | null;
  plateNumber: string | null;
  departureDate: string | null;
  tienNang: number;
  tienHa: number;
  psKhac: number;
  /** The direction's total: Phải thu (THU) or Phải trả (TRA) of the lot. */
  total: number;
  daThuTra: number;
  /** `total - daThuTra` — only lots with a positive remainder are returned. */
  conLai: number;
  /** SIL-916 (KB §6.1/§6.2): the party this lot's money belongs to. The
   *  per-party drill-down already knew it (the drawer was opened FROM the
   *  party row); the BATCH drill-down ("Lập phiếu thu" / "Lập phiếu chi"
   *  over every party in the window) needs it on the row itself. */
  party: string;
  /** Ticket 18/11 Task 3.2 — the main board's composed Ghi chú carried down
   *  to the drill-down lot (`phoiComposedNote`: CUS trước, điều vận sau). */
  ghiChu: string | null;
  entries: Array<{ sourceId: number; expectedVersion: number; amount: number; bucket: 'nang' | 'ha' | 'khac' }>;
  /** SIL-1085 (K2.71a) — the khoản this lot's phiếu leaves out because they
   *  still wait for their đối chiếu (unconfirmed): the voucher engine reads
   *  `confirmedAt` only, so these used to ride the bookable lines and then
   *  vanish from the issued phiếu in silence. Named by fee (KB §9.2 rule 1:
   *  tên phí, không mã nội bộ) with the amount that would have booked. */
  excluded: Array<{ sourceId: number; feeName: string | null; amount: number }>;
}

export async function getPhoiPhieuPartyLots(query: PhoiPhieuReportQuery & { party?: string | null }): Promise<{ items: PhoiPhieuPartyLot[] }> {
  const tripIds = await reportTripIds(query);
  const sources = await reportSources(query.kind, tripIds, query.dateFrom, query.dateTo);
  const tripParty = await resolveReportTripParties(query.kind, tripIds);
  // SIL-729 — the drill-down resolves the SAME fallback the summary row
  // prints, so a clicked label opens exactly the money that carries its name.
  // r6: every source's lot (a trip whose carrier does not resolve joins under
  // its lot party too).
  const shipmentFallback = await resolveShipmentFallbackParties(query.kind,
    sources.map((source) => source.shipmentId).filter((id): id is number => id != null));
  // SIL-916 — a party-less query is the BATCH drill-down ("Lập phiếu thu" /
  // "Lập phiếu chi" over every party in the window); a party-scoped query is
  // the per-party drill-down the party row opens. Same money, same engine.
  const wanted = query.party?.trim() || null;
  // Card 20260927_147 sweep — one cash read for the whole selection, never one
  // per source.
  // SIL-1102 (K2.124) — the report answers AS OF the close date: a phiếu with an
  // old value date counts at closes it predates, and a later reversal only erases
  // it from closes AFTER the reversal (expense reads law, same window).
  const cashBySourceId = query.dateTo
    ? await getExpenseCashTotalsAsOfBatch(db, sources.map((source) => source.id), query.dateTo)
    : await getExpenseCashTotalsBatch(db, sources.map((source) => source.id));
  const lots = new Map<number, PhoiPhieuPartyLot>();
  for (const source of sources) {
    // The drill-down opens from a summary row, so the party label must match
    // it exactly — the same resolve (trip party, then the SIL-729 shipment
    // fallback) and the same effective label, INCLUDING the r7 missing-datum
    // labels (KB §6.7): lot-attached money whose party is missing opens the
    // 'Thiếu nhà xe' / 'Thiếu khách hàng' drawer (FB-061 money included —
    // the deleted name still never prints). Only money attached to no trip
    // AND no lot keeps no lot row (the summary bucket is the audit surface;
    // defensive — `shipment_id` is NOT NULL, so this reports nothing today).
    const fallback = source.tripId == null && source.shipmentId != null
      ? shipmentFallback.get(source.shipmentId)
      : undefined;
    const resolvedParty = source.tripId != null ? tripParty.get(source.tripId) : fallback?.party;
    const partyInfo = resolvedParty?.name != null ? resolvedParty
      : source.shipmentId != null ? shipmentFallback.get(source.shipmentId)?.party : undefined;
    const party = partyInfo?.name ?? (source.shipmentId != null
      ? (query.kind === 'TRA' ? MISSING_CARRIER_LABEL : MISSING_CUSTOMER_LABEL)
      : UNATTACHED_LABEL);
    if (wanted !== null && party !== wanted) continue;
    // Group under the source's own trip; a resolved trip-less source groups
    // under the shipment's unique live trip (a REAL trip lot — bookable), or
    // under a synthetic shipment key when no single trip exists (the shared
    // lot's fees — shown, not bookable: the voucher engine books trips).
    const lotKey = source.tripId ?? fallback?.liveTripId
      ?? (source.shipmentId != null ? -source.shipmentId! : null);
    if (lotKey == null) continue;
    const cash = cashBySourceId.get(source.id) ?? { IN: 0, OUT: 0 };
    const amount = sumExcludingNegative([source], (row) => row.amount ?? 0);
    const bucket = bucketByCategory(source.category);
    const chargeSide = Number(source.customerChargeAmount ?? 0);
    const costSide = Number(source.amount) - Number(source.allocatedAdvanceAmount ?? 0);
    const remaining = Math.max(query.kind === 'THU' ? chargeSide - cash.IN : costSide - cash.OUT, 0);
    let lot = lots.get(lotKey);
    if (!lot) {
      lot = {
        tripId: lotKey > 0 ? lotKey : null, shipmentId: source.shipmentId, billOrBooking: null, containerNumber: null, plateNumber: null,
        departureDate: null, tienNang: 0, tienHa: 0, psKhac: 0, total: 0, daThuTra: 0, conLai: 0, party, ghiChu: null, entries: [], excluded: [],
      };
      lots.set(lotKey, lot);
    }
    if (bucket === 'nang') lot.tienNang += amount;
    else if (bucket === 'ha') lot.tienHa += amount;
    else lot.psKhac += amount;
    lot.daThuTra += query.kind === 'THU' ? cash.IN : cash.OUT;
    if (remaining > 0) {
      // SIL-1085 (K2.71a) — an unconfirmed khoản can never book: the phiếu
      // engine's own predicate is `confirmedAt IS NOT NULL`. It leaves the
      // bookable lines (so no Số tiền control on money the phiếu cannot
      // carry) and names itself instead of vanishing at issuance.
      if (!source.confirmedAt) lot.excluded.push({ sourceId: source.nativeId, feeName: source.feeName, amount: remaining });
      else lot.entries.push({ sourceId: source.nativeId, expectedVersion: source.version, amount: remaining, bucket });
    }
  }
  // Identity columns in one batched read; the lot's money comes only from the
  // sources above, so these lookups never change an amount. Trip lots read
  // through the trip (fulfillment-aware); SIL-729 shipment-keyed lots (no
  // single live trip) read the shipment row directly.
  const tripLotIds = [...lots.keys()].filter((key) => key > 0);
  if (tripLotIds.length > 0) {
    const identities = await db.select({
      tripId: s.trips.id,
      departureDate: s.trips.departureDate,
      shipmentId: sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`,
      blNumber: s.shipments.blNumber, bookingRef: s.shipments.bookingRef,
      containerNumber: s.shipmentContainers.containerNumber,
      plateNumber: sql<string | null>`coalesce(${s.trucks.licensePlate}, ${s.tripCarrierInfo.externalPlateNumber})`,
      customerNotes: s.shipments.customerNotes, operationalNotes: s.shipments.operationalNotes,
    })
      .from(s.trips)
      .leftJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
      .innerJoin(s.shipments, eq(s.shipments.id, sql<number | null>`coalesce(${s.trips.shipmentId}, ${s.shipmentFulfillments.shipmentId})`))
      .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.shipmentFulfillments.shipmentContainerId))
      .leftJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
      .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
      .where(inArray(s.trips.id, tripLotIds));
    for (const identity of identities) {
      const lot = lots.get(identity.tripId);
      if (!lot) continue;
      lot.billOrBooking = billOrBookingOf(
        // The shipment's own trade direction picks Bill vs Booking — read it
        // through the same row so no second query is needed.
        null, identity.blNumber, identity.bookingRef);
      lot.containerNumber = identity.containerNumber ?? null;
      lot.plateNumber = identity.plateNumber ?? null;
      lot.departureDate = identity.departureDate ?? null;
      lot.shipmentId = identity.shipmentId ?? lot.shipmentId;
      // Ticket 18/11 Task 3.2 — the main board's composed Ghi chú rides the
      // same identity read; the drawer never re-derives it.
      lot.ghiChu = phoiComposedNote(identity.customerNotes, identity.operationalNotes);
    }
  }
  const sharedLotKeys = [...lots.keys()].filter((key) => key < 0);
  if (sharedLotKeys.length > 0) {
    const sharedIds = sharedLotKeys.map((key) => -key);
    const identities = await db.select({
      shipmentId: s.shipments.id,
      blNumber: s.shipments.blNumber, bookingRef: s.shipments.bookingRef,
      customerNotes: s.shipments.customerNotes, operationalNotes: s.shipments.operationalNotes,
    }).from(s.shipments).where(inArray(s.shipments.id, sharedIds));
    for (const identity of identities) {
      const lot = lots.get(-identity.shipmentId);
      if (!lot) continue;
      lot.billOrBooking = billOrBookingOf(null, identity.blNumber, identity.bookingRef);
      // Ticket 18/11 Task 3.2 — shared-lot rows carry the composed Ghi chú too.
      lot.ghiChu = phoiComposedNote(identity.customerNotes, identity.operationalNotes);
    }
  }
  const items = [...lots.values()]
    .map((lot) => ({ ...lot, total: lot.tienNang + lot.tienHa + lot.psKhac }))
    .map((lot) => ({ ...lot, conLai: round2dp(lot.total - lot.daThuTra) }))
    // "Các lô CHƯA thanh toán": a settled lot (remainder ≤ 0, overpaid
    // included) is not the drawer's subject — the summary already shows it at 0.
    .filter((lot) => lot.entries.length > 0)
    .sort((a, b) => (a.departureDate ?? '').localeCompare(b.departureDate ?? '')
      || (a.tripId ?? Number.MAX_SAFE_INTEGER) - (b.tripId ?? Number.MAX_SAFE_INTEGER));
  return { items };
}

/** Card 20260921_8 — the assignment board data: ACTIVE truck assignments with
 *  the accountant resolved, plus the distinct UNASSIGNED bucket (ACTIVE
 *  trucks with no active assignment) so nothing is missed. */
export async function listPhoiPhieuTruckAssignments(): Promise<{
  assignments: Array<{ truckId: number; plate: string; accountantId: number | null; accountantName: string | null; version: number }>;
  unassignedTrucks: Array<{ truckId: number; plate: string }>;
  accountants: Array<{ id: number; fullName: string | null }>;
}> {
  const assignments = await db.select({
    truckId: s.truckAccountantAssignments.truckId,
    plate: s.trucks.licensePlate,
    accountantId: s.truckAccountantAssignments.accountantId,
    accountantName: s.users.fullName,
    accountantUsername: s.users.username,
    version: s.truckAccountantAssignments.version,
  }).from(s.truckAccountantAssignments)
    .innerJoin(s.trucks, eq(s.trucks.id, s.truckAccountantAssignments.truckId))
    .leftJoin(s.users, eq(s.users.id, s.truckAccountantAssignments.accountantId))
    .where(isNull(s.truckAccountantAssignments.endedAt))
    .orderBy(asc(s.trucks.licensePlate));
  const assignedIds = assignments.map((row) => row.truckId);
  const unassignedTrucks = assignedIds.length
    ? await db.select({ truckId: s.trucks.id, plate: s.trucks.licensePlate })
        .from(s.trucks)
        .where(and(
          eq(s.trucks.status, 'ACTIVE'),
          notInArray(s.trucks.id, assignedIds),
        )).orderBy(asc(s.trucks.licensePlate))
    : await db.select({ truckId: s.trucks.id, plate: s.trucks.licensePlate })
        .from(s.trucks)
        .where(eq(s.trucks.status, 'ACTIVE')).orderBy(asc(s.trucks.licensePlate));
  const accountants = await db.select({ id: s.users.id, fullName: s.users.fullName, username: s.users.username })
    .from(s.users)
    .where(and(eq(s.users.role, 'ACCOUNTANT'), isNull(s.users.deletedAt)))
    .orderBy(asc(s.users.fullName));
  return {
    assignments: assignments.map((row) => ({
      truckId: row.truckId,
      plate: row.plate,
      accountantId: row.accountantId,
      accountantName: row.accountantName?.trim() || row.accountantUsername?.trim() || null,
      version: row.version,
    })),
    unassignedTrucks,
    accountants: accountants.map((row) => ({
      id: row.id,
      fullName: row.fullName?.trim() || row.username?.trim() || null,
    })),
  };
}
