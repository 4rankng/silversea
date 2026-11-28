// Chi phí - Quyết toán (Debit CUS) Lớp 1 — per-lot revenue rollup.
//
// One read-only service behind GET /api/shipments/debit-summary: per lot the
// auto freight (freight-rate snapshots; F-2 ruling (b): LCL REV-grouped or
// override-stamped lots read the trip_financial_state.revenue override
// channel instead), tổng chi hộ (trip expenses = what SS pays on the
// customer's behalf), tổng phải thu khách (attributed debit-note lines) and
// the derived profit. PRD money fields are nullable; null means
// "chưa xác định" — never a false 0.
//
// Debit-lock sync: 🔓/🔒 follows the shipment_cost_locks active lock (a lô
// lock, NOT the kỳ kế toán lock) — LOCKED + lockedAt while one is active.
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import * as s from '../db/schema';
import { db } from '../db';
import { liveDebitOpsExpense, liveDebitTripExpense, standaloneDebitTripRevenue } from './live-debit-expense-scope';
import type { ShipmentDebitSummaryItem, ShipmentDebitSummaryResponse } from '@tingting/shared';
import { effectiveLotContainerCount, Role } from '@tingting/shared';
import { loadFreightSnapshotChannelByLot, loadRevManualPriceByLot, loadRevenueOverrideByLot } from './revenue-override-read.service';
import { billOrBookNumberFor } from './cus-workspace-mapping.service';
import { effectiveLclFreight, type EffectiveLclFreight } from './lcl-effective-freight';
import { receivableCellFreightKnown, receivableDetermined, receivableDisplayValue, sellSplitDisplayValue, derivedTripReceivable } from './debit-receivable-arming';
import { cusVisibilityCondition } from './cus-visibility.service';
import type { AuthUser } from '../middleware/auth';

function toNumber(value: string | number | null | undefined): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

/** The knowns-sum helper (SIL-776 REV2 precedent): sum the KNOWN money
 *  components; null only when NOTHING is known — an unknown component never
 *  fabricates a 0 into the sum. */
function knownSum(...values: Array<number | null | undefined>): number | null {
  let known = false;
  let sum = 0;
  for (const value of values) {
    if (value != null && Number.isFinite(value)) { known = true; sum += value; }
  }
  return known ? sum : null;
}

/**
 * SIL-1238 round 2 (QA bounce build 61999831) — the TỔNG PHẢI TRẢ row law
 * (KB Ch.2 §2.2.9, K2.74: "lớp tổng … tính từ cả hai bảng của lô"), pure so
 * the unit tree pins it without a db import (the lcl-effective-freight seam):
 * the lot's payable-side cost ROWS are summed row by row — cước trả ĐV rows
 * (trip_carrier_info.external_freight_cost) and chi hộ ops rows
 * (ops_expense_entries.amount). A row with no recorded amount contributes
 * nothing (never an invented value); a negative ops row behaves as absent
 * (card 20260928_181 — the money total skips it while the row still counts
 * for visibility, so an all-negative lot reads a known 0); the total goes
 * null ONLY when the lot has no known payable row (Chưa xác định — never a
 * fabricated 0).
 *
 * Lock state is deliberately NOT an input: the composition reads the same
 * rows for a LOCKED lot as for an open one ("REGARDLESS of lot locked state",
 * QA repro MATS8322408000: ops 1.600.000₫ → Tổng phải trả 1.600.000). The
 * bounce's lock gate read only the snapshot's `payableTotal` key — frozen
 * under the old both-sides-must-be-known law and absent on legacy locks — and
 * nulled 45/45 locked lots while the response carried their real rows. KB
 * §7.9 ("tổng phải trả … giữ đúng tại thời điểm khóa") still holds: every
 * money write runs assertShipmentCostUnlocked, so live rows ARE the
 * lock-time rows. */
export function composeLotPayableCosts(input: {
  carrierCostRows: ReadonlyArray<{ externalFreightCost: number | string | null | undefined }>;
  opsCostRows: ReadonlyArray<{ amount: number | string | null | undefined }>;
}): { carrierCostTotal: number | null; opsCostTotal: number | null; payableTotal: number | null } {
  let carrierKnown = false;
  let carrierSum = 0;
  for (const row of input.carrierCostRows) {
    const raw = row.externalFreightCost;
    const value = Number(raw);
    if (raw != null && raw !== '' && Number.isFinite(value)) { carrierKnown = true; carrierSum += value; }
  }
  const opsKnown = input.opsCostRows.length > 0;
  let opsSum = 0;
  for (const row of input.opsCostRows) {
    const value = Number(row.amount);
    if (Number.isFinite(value) && value > 0) opsSum += value;
  }
  const carrierCostTotal = carrierKnown ? carrierSum : null;
  const opsCostTotal = opsKnown ? opsSum : null;
  return {
    carrierCostTotal,
    opsCostTotal,
    payableTotal: knownSum(carrierCostTotal, opsCostTotal),
  };
}

/**
 * The lot's số tờ khai list from BOTH stores (K3.61, the SIL-657 merge law):
 * the per-cont attribute (shipment_containers.declarationNumber — the CUS
 * operational truth) first in container-id order, then the lot-level entity
 * rows (shipment_declarations) in id order; DISTINCT case-insensitively (the
 * first copy keeps its casing), blank-only values skipped, joined ', ' at the
 * call site. Callers feed the two row lists in id order — the merge preserves
 * input order. This is the JS mirror of lotDeclarationNumbersSql
 * (forwarder-trip-query) and the merge half of loadDeclarationNumbers
 * (dispatch-planning-utils); keep the law identical across all three.
 */
export function mergeDeclarationNumbersByLot(
  containerRows: Array<{ shipmentId: number | null; declarationNumber: string | null }>,
  entityRows: Array<{ shipmentId: number | null; declarationNumber: string | null }>,
): Map<number, string[]> {
  const result = new Map<number, string[]>();
  const seen = new Map<number, Set<string>>();
  const add = (shipmentId: number | null, raw: string | null | undefined) => {
    if (shipmentId == null) return;
    const value = raw?.trim();
    if (!value) return;
    const key = value.toLowerCase();
    const seenForLot = seen.get(shipmentId) ?? new Set<string>();
    if (seenForLot.has(key)) return;
    seenForLot.add(key);
    seen.set(shipmentId, seenForLot);
    const bucket = result.get(shipmentId) ?? [];
    bucket.push(value);
    result.set(shipmentId, bucket);
  };
  for (const row of containerRows) add(row.shipmentId, row.declarationNumber);
  for (const row of entityRows) add(row.shipmentId, row.declarationNumber);
  return result;
}

export async function getShipmentDebitSummary(query: {
  /** Card _202: absent = every customer, not "no rows". */
  customerId?: number;
  deliveryDateFrom?: string;
  deliveryDateTo?: string;
  lockStatus: 'ALL' | 'OPEN' | 'LOCKED';
  /** Ticket 18/11 Task 1.2 — 'true' khi nút [Hiện thông tin lô hàng team]
   *  đang bật: mở rộng truy vấn theo nhóm ACTIVE của user CUS. */
  team?: 'true' | 'false';
  /** SIL-776 REV2 (ticket-v2 Phần VI mục 2, 09/11/2026): the CUS settlement
   *  surface carries NO giá vốn — the cost columns (cước trả vendor, tổng chi
   *  phí đầu vào, biên lợi nhuận) are stripped from the wire for the CUS
   *  role; accountant surfaces keep them. */
  viewerRole?: string;
  /** Team-based visibility (18/11): vai CUS chỉ quyết toán lô của mình +
   * nhóm ACTIVE + fallback; staff roles không bao giờ bị scope. */
  actor?: AuthUser;
}): Promise<ShipmentDebitSummaryResponse> {
  const conditions = [isNull(s.shipments.deletedAt)];
  if (query.customerId != null) conditions.push(eq(s.shipments.customerId, query.customerId));
  if (query.deliveryDateFrom) conditions.push(gte(s.shipments.expectedDeliveryDate, query.deliveryDateFrom));
  if (query.deliveryDateTo) conditions.push(lte(s.shipments.expectedDeliveryDate, query.deliveryDateTo));
  // Nhóm CUS: cùng luật một nơi (cus-visibility.service). Lớp 2/3 aggregate
  // theo lotIds của trang Lớp 1 này nên tự nhất quán với trang. Ticket 18/11
  // Task 1.2: `team: 'true'` (nút Hiện thông tin lô hàng team) mới mở rộng
  // theo nhóm ACTIVE — mặc định chỉ lô của chính tài khoản.
  if (query.actor?.role === Role.CUS) {
    conditions.push(...await cusVisibilityCondition(db, query.actor, { includeTeam: query.team === 'true' }));
  }
  const lots = await db.select({
    id: s.shipments.id,
    code: s.shipments.shipmentCode,
    customerId: s.shipments.customerId,
    customerName: s.customers.name,
    factoryName: sql<string | null>`coalesce(nullif(btrim(${s.shipments.factoryNameSnapshot}), ''), ${s.operationalSites.shortName})`,
    factoryAddress: s.operationalSites.address,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    tradeDirection: s.shipments.tradeDirection,
    // SIL-478 — the phone row's meta line rides the lot's own delivery date
    // (the same edd the list orders/filters by).
    expectedDeliveryDate: s.shipments.expectedDeliveryDate,
    // GP-01 (2026-10-23) — cargo measures for the CUS merge bar's total
    // tấn/CBM (same columns the dispatch grids read).
    cargoWeightKg: s.shipments.cargoWeightKg,
    cargoVolumeCbm: s.shipments.cargoVolumeCbm,
    // FB-092/093 LCL grouping facts (read raw here; class codes + member
    // counts resolve in the batched lookups below).
    cargoMode: s.shipments.cargoMode,
    costGroupId: s.shipments.costGroupId,
    costGroupOrder: s.shipments.costGroupOrder,
    revGroupId: s.shipments.revGroupId,
    revGroupOrder: s.shipments.revGroupOrder,
    actualTruckNo: s.shipments.actualTruckNo,
    billingTruckNo: s.shipments.billingTruckNo,
    costVehicleClassId: s.shipments.costVehicleClassId,
    revVehicleClassId: s.shipments.revVehicleClassId,
    // 18/11 Task 1.2 — NV phụ trách (creator identity chain).
    creatorName: s.users.fullName,
    creatorCode: s.users.employeeCode,
  })
  .from(s.shipments)
  .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
  .leftJoin(s.operationalSites, eq(s.operationalSites.id, s.shipments.operationalSiteId))
  // 18/11 Task 1.2 — NV phụ trách: the creator's human name + employee code
  // ride every row so the CUS grid can show who owns a team lot.
  .leftJoin(s.users, eq(s.users.id, s.shipments.createdBy))
    .where(and(...conditions))
    // SIL-867 — newest first (DESC theo ngày vận chuyển), the same law the
    // Ghép bộ Debit board runs: the CUS surface opens on current lots.
    .orderBy(desc(s.shipments.expectedDeliveryDate), desc(s.shipments.id));
  if (lots.length === 0) return { items: [], total: 0, excludedCount: 0, excludedSum: '0', excludedTrips: [] };
  const lotIds = lots.map((lot) => lot.id);

  // CR-011.2 Q6 — the lot's live KẸP pair code for the board's "Mã cặp"
  // chip/filter: both legs of an ACTIVE pair stamp the same
  // trips.active_trip_pair_id, and a lot runs at most one live pair. First
  // live trip wins; a lot with no live pair stays null.
  const tripPairRows = await db.select({
    shipmentId: s.trips.shipmentId,
    pairId: s.trips.activeTripPairId,
  })
    .from(s.trips)
    .where(and(
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
      isNotNull(s.trips.activeTripPairId),
    ))
    .orderBy(asc(s.trips.id));
  const pairIdByLot = new Map<number, number>();
  for (const row of tripPairRows) {
    if (row.shipmentId != null && row.pairId != null && !pairIdByLot.has(row.shipmentId)) pairIdByLot.set(row.shipmentId, row.pairId);
  }

  // FB-092/093 — vehicle class codes for both pricing dimensions (thu ≠ trả
  // by design: the spec prices one group at "Thu: 3.5T | Trả: 10T").
  const vehicleClassIds = [...new Set(
    lots.flatMap((lot) => [lot.costVehicleClassId, lot.revVehicleClassId])
      .filter((id): id is number => id != null),
  )];
  const vehicleClassCodesById = new Map(
    vehicleClassIds.length === 0
      ? []
      : (await db.select({ id: s.vehicleSizeClasses.id, code: s.vehicleSizeClasses.code })
        .from(s.vehicleSizeClasses)
        .where(inArray(s.vehicleSizeClasses.id, vehicleClassIds)))
        .map((row) => [row.id, row.code] as const),
  );
  // Group member counts + each member's principal reference, both dimensions.
  // LIVE rows only — a soft-deleted lot keeps its group id while the §4
  // delete-promotion renumbers the survivors, so ghosts must neither count
  // toward N nor be cited as the principal (card 181026145000).
  const costGroupIds = [...new Set(lots.map((lot) => lot.costGroupId).filter((id): id is string => id != null))];
  const revGroupIds = [...new Set(lots.map((lot) => lot.revGroupId).filter((id): id is string => id != null))];
  const countGroups = async (groupIds: string[], column: AnyPgColumn) => {
    if (groupIds.length === 0) return new Map<string, number>();
    const rows = await db.select({ groupId: column, memberCount: sql<number>`count(*)` })
      .from(s.shipments)
      .where(and(inArray(column, groupIds), isNull(s.shipments.deletedAt)))
      .groupBy(column);
    return new Map(rows.map((row) => [row.groupId as string, Number(row.memberCount)] as const));
  };
  const loadPrincipalRefs = async (
    groupIds: string[],
    groupColumn: AnyPgColumn,
    orderColumn: AnyPgColumn,
  ): Promise<Map<string, string>> => {
    if (groupIds.length === 0) return new Map();
    const principals = await db.select({
      groupId: groupColumn,
      blNumber: s.shipments.blNumber,
      bookingRef: s.shipments.bookingRef,
    }).from(s.shipments)
      .where(and(isNull(s.shipments.deletedAt), eq(orderColumn, 1), inArray(groupColumn, groupIds)));
    return new Map(principals
      .map((row) => [row.groupId!, row.blNumber ?? row.bookingRef ?? ''] as const)
      .filter(([, ref]) => ref !== ''));
  };
  const [costGroupCounts, revGroupCounts, costPrincipalRefs, revPrincipalRefs] = await Promise.all([
    countGroups(costGroupIds, s.shipments.costGroupId),
    countGroups(revGroupIds, s.shipments.revGroupId),
    loadPrincipalRefs(costGroupIds, s.shipments.costGroupId, s.shipments.costGroupOrder),
    loadPrincipalRefs(revGroupIds, s.shipments.revGroupId, s.shipments.revGroupOrder),
  ]);

  // K3.61 — the lot's số tờ khai must resolve BOTH stores: the per-cont
  // attribute (shipment_containers.declarationNumber, the CUS operational
  // truth — W4A-FCL-01's numbers live ONLY there) plus the lot-level entity
  // rows (shipment_declarations). The docs-only read left customsNumber null
  // for every lot whose office saved the number per-cont. Both reads keep id
  // order so the merge preserves the display law (per-cont first).
  const declarationEntityRows = await db.select({
    shipmentId: s.shipmentDeclarations.shipmentId,
    declarationNumber: s.shipmentDeclarations.declarationNumber,
  }).from(s.shipmentDeclarations)
    .where(inArray(s.shipmentDeclarations.shipmentId, lotIds))
    .orderBy(s.shipmentDeclarations.id);
  const declarationContainerRows = await db.select({
    shipmentId: s.shipmentContainers.shipmentId,
    containerNumber: s.shipmentContainers.containerNumber,
    declarationNumber: s.shipmentContainers.declarationNumber,
  }).from(s.shipmentContainers)
    .where(inArray(s.shipmentContainers.shipmentId, lotIds))
    .orderBy(s.shipmentContainers.id);
  const declarationNumbersByLot = mergeDeclarationNumbersByLot(declarationContainerRows, declarationEntityRows);
  // SIL-1051 (K3.61) — the per-container declarations ride the wire AS PAIRS
  // (containerNumber × its OWN per-cont number; null = the container carries
  // none). An entity row is lot-level and maps to no container, so only the
  // per-cont store feeds the pairs — same rows, same id order as the merge.
  const containerDeclarationsByLot = new Map<number, Array<{ containerNumber: string | null; declarationNumber: string | null }>>();
  for (const row of declarationContainerRows) {
    if (row.shipmentId == null) continue;
    const list = containerDeclarationsByLot.get(row.shipmentId) ?? [];
    list.push({ containerNumber: row.containerNumber, declarationNumber: row.declarationNumber });
    containerDeclarationsByLot.set(row.shipmentId, list);
  }

  // Auto freight: the SNAPSHOT channel assembly (INSERT-only supersede
  // semantics, per-trip additive legs vs the trip-NULL intake freeze) lives
  // in revenue-override-read.service — ONE reader rule shared with SIL-548's
  // manual-price prefill (`loadRevManualPriceByLot`), byte-for-byte.
  const snapshotChannelByLot = await loadFreightSnapshotChannelByLot(db, lotIds);

  // Audit 2026-11-04 §2.2 — the strip's SAVED manual "Giá cước thu khách"
  // rides the SAME SIL-548 channel the CUS ledger prefills from
  // (`loadRevManualPriceByLot`: override channel precedence over the
  // snapshot channel); null = auto-trace, never a parallel assembly here.
  const revManualByLot = await loadRevManualPriceByLot(db, lots.map((lot) => ({
    id: lot.id,
    revGroupId: lot.revGroupId ?? null,
    revGroupOrder: lot.revGroupOrder ?? null,
    cargoMode: lot.cargoMode ?? null,
  })));

  // F-2 (card 161026113900, owner ruling b) + FB-145 (card 231026163927):
  // CƯỚC VẬN TẢI (AUTO) follows ONE pure rule — `effectiveLclFreight`
  // (lcl-effective-freight.ts, pinned by unit tests). LCL-only keeps every
  // FCL lot on the snapshot channel byte-for-byte. Spec §3.2: members read
  // 0₫ with the reason note; chi hộ still counts into TỔNG PHẢI THU KHÁCH —
  // only the freight component follows the group law. FB-145: once the lot
  // is UNGROUPED, a group artifact behind its money (member-zero tail or the
  // "chờ định giá lại" citation) reads "Chưa xác định" — never a stale 0₫.
  const overrideByLot = await loadRevenueOverrideByLot(db, lotIds);
  const effectiveFreightByLot = new Map<number, EffectiveLclFreight>();
  for (const lot of lots) {
    const override = overrideByLot.get(lot.id) ?? null;
    effectiveFreightByLot.set(lot.id, effectiveLclFreight({
      snapshotChannel: snapshotChannelByLot.get(lot.id) ?? null,
      override: override == null
        ? null
        : { total: override.total, reason: override.reason, stamped: override.stamped },
      revGroupId: lot.revGroupId ?? null,
      revGroupOrder: lot.revGroupOrder ?? null,
      revPrincipalRef: lot.revGroupId != null ? revPrincipalRefs.get(lot.revGroupId) ?? null : null,
      cargoMode: lot.cargoMode,
    }));
  }

  // SIL-855 QA 23/11 (round 5 posted half its money) — the accountant's
  // SIL-805 cước-thu CELL override (lot-level row, containerId null) is part
  // of the merged Cước thu cell every board bills; the receivable law (Tổng
  // TC / DOANH THU, the freight addend, profit) must read the SAME cell so an
  // entered cước always syncs tongTc with doanh thu. Lot-level only — exactly
  // the board's top-level cells (a container-scoped edit never bleeds in).
  const cuocThuOverrideRows = await db.select({
    shipmentId: s.shipmentDebitRateOverrides.shipmentId,
    cuocThu: s.shipmentDebitRateOverrides.cuocThu,
  }).from(s.shipmentDebitRateOverrides)
    .where(and(
      inArray(s.shipmentDebitRateOverrides.shipmentId, lotIds),
      isNull(s.shipmentDebitRateOverrides.shipmentContainerId),
    ));
  const cuocThuOverrideByLot = new Map(
    cuocThuOverrideRows.map((row) => {
      const raw = row.cuocThu;
      const value = raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
      return [row.shipmentId, value] as const;
    }),
  );

  // Tổng chi hộ: what SS pays on the lot's live trips (CVC + Ops fees).
  // Card 20260928_181 — a negative expense row behaves as if it did not
  // exist, so the SQL aggregate filters it out (buy_amount > 0 means
  // "not negative" here: amounts are whole VND and 0 is rejected at intake).
  const chiHoRows = await db.select({
    shipmentId: s.trips.shipmentId,
    total: sql<string>`coalesce(sum(${s.tripExpenses.buyAmount}) filter (where ${s.tripExpenses.buyAmount} > 0), 0)::text`,
  }).from(s.tripExpenses)
    .innerJoin(s.trips, and(
      eq(s.trips.id, s.tripExpenses.tripId),
      liveDebitTripExpense(),
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
      // Card 20260924_2: fulfillment-NULL trips render nowhere in Lớp 2 —
      // their fees are shadow money, out of the chốt-able totals.
      isNotNull(s.trips.fulfillmentId),
    ))
    .groupBy(s.trips.shipmentId);
  const chiHoByLot = new Map(chiHoRows.map((row) => [row.shipmentId, toNumber(row.total)]));
  const tripCountRows = await db.select({
    shipmentId: s.trips.shipmentId,
    total: sql<number>`count(*)::int`,
    // SIL-478 — the phone meta's "n cont": Σ container_count over the same
    // active-trip scope (physical containers on the lot — NOT the chốt's
    // fulfillment-only money scope; the shadow line still owns that law).
    // SIL-601 (id 702) supersedes that Σ for LCL only: the projection below
    // counts one LCL lot as exactly 1 cont (1 lô cont 1 cont).
    containers: sql<number>`coalesce(sum(${s.trips.containerCount}), 0)::int`,
  }).from(s.trips)
    .where(and(
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
    ))
    .groupBy(s.trips.shipmentId);
  const tripCountByLot = new Map(tripCountRows.map((row) => [row.shipmentId, row.total]));
  const containerCountByLot = new Map(tripCountRows.map((row) => [row.shipmentId, row.containers]));

  // Debit-lock sync (card _19): the active cost lock drives 🔓/🔒 — a lot
  // with an active lock reads LOCKED with its lock time.
  const lockRows = await db.select({
    shipmentId: s.shipmentCostLocks.shipmentId,
    lockedAt: s.shipmentCostLocks.lockedAt,
    snapshot: s.shipmentCostLocks.costSnapshot,
  }).from(s.shipmentCostLocks)
    .where(and(
      inArray(s.shipmentCostLocks.shipmentId, lotIds),
      isNull(s.shipmentCostLocks.unlockedAt),
    ));
  const lockedByLot = new Map(lockRows.map((row) => [row.shipmentId, row]));

  // TỔNG PHẢI THU KHÁCH (user ruling 2026-09-19, doc-proven arithmetic): both
  // revenue tables roll up. 2.2 contributes the thu khách cells — typed on
  // Phí khác rows; for pass-through/invoiced rows the recharge derives from
  // the expense-type rule (cost pass-through today). 2.1 contributes its row
  // totals (freight snapshots, entered PS thực tế, customs bucket) with PS
  // counted once inside the row, never separately. Only a lot with NO data
  // in either table reads null (Chưa xác định).
  const revenueRows = await db.select({
    shipmentId: s.trips.shipmentId,
    expenseType: s.tripExpenses.expenseType,
    buy: s.tripExpenses.buyAmount,
    sell: s.tripExpenses.sellAmount,
  }).from(s.tripExpenses)
    .innerJoin(s.trips, and(
      eq(s.trips.id, s.tripExpenses.tripId),
      liveDebitTripExpense(),
      standaloneDebitTripRevenue(),
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
      // Same shadow exclusion as chi hộ: unrevenuedable in Lớp 2.
      isNotNull(s.trips.fulfillmentId),
    ));
  const revenueByLot = new Map<number, { hasRows: boolean; otherSell: number; derived: number }>();
  for (const row of revenueRows) {
    if (row.shipmentId == null) continue;
    const entry = revenueByLot.get(row.shipmentId) ?? { hasRows: true, otherSell: 0, derived: 0 };
    if (row.expenseType === 'OTHER') {
      entry.otherSell += Number(row.sell ?? 0);
    } else {
      // SIL-1243 — the row's own customer charge governs (0 included — "chi
      // phí khách không trả (thu khách 0 đồng) không được cộng vào tổng phải
      // thu", KB §2.2.7/§2.2.9). Only a row with NO recorded charge falls
      // back to the pass-through recharge at cost; the type's markup rule
      // says otherwise only when a markup mechanism exists — none lands
      // before one does. Card 20260928_181 — a negative buy row behaves as
      // if absent (inside derivedTripReceivable).
      entry.derived += derivedTripReceivable(row);
    }
    revenueByLot.set(row.shipmentId, entry);
  }

  // TỔNG PHẢI TRẢ components, live ROWS (SIL-1238 round 2 — K2.74's "tính từ
  // cả hai bảng của lô"): cước trả ĐV = trip_carrier_info
  // .external_freight_cost per active trip; chi hộ ops = the lot's live
  // ops_expense_entries rows. The row rollup law lives in the pure
  // `composeLotPayableCosts` (unit-pinned): known rows sum, unknown rows
  // contribute nothing, null only when nothing is known. The classification
  // buckets land with card 20260919_3's category column.
  const carrierRows = await db.select({
    shipmentId: s.trips.shipmentId,
    externalFreightCost: s.tripCarrierInfo.externalFreightCost,
  }).from(s.trips)
    .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
    .where(and(
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
    ));
  const carrierRowsByLot = new Map<number, Array<{ externalFreightCost: string | null }>>();
  for (const row of carrierRows) {
    if (row.shipmentId == null) continue;
    const list = carrierRowsByLot.get(row.shipmentId) ?? [];
    list.push({ externalFreightCost: row.externalFreightCost });
    carrierRowsByLot.set(row.shipmentId, list);
  }

  const opsRows = await db.select({
    shipmentId: s.opsExpenseEntries.shipmentId,
    amount: s.opsExpenseEntries.amount,
  }).from(s.opsExpenseEntries)
    .where(and(inArray(s.opsExpenseEntries.shipmentId, lotIds), liveDebitOpsExpense()));
  const opsRowsByLot = new Map<number, Array<{ amount: string }>>();
  for (const row of opsRows) {
    const list = opsRowsByLot.get(row.shipmentId) ?? [];
    list.push({ amount: row.amount });
    opsRowsByLot.set(row.shipmentId, list);
  }

  // 2.1's PS thực tế and customs contributions, bulk per lot.
  const psRows = await db.select({
    shipmentId: s.shipmentContainers.shipmentId,
    total: sql<string>`coalesce(sum(${s.shipmentContainers.psActualAmount}), 0)::text`,
    known: sql<number>`count(${s.shipmentContainers.psActualAmount})::int`,
  }).from(s.shipmentContainers)
    .where(inArray(s.shipmentContainers.shipmentId, lotIds))
    .groupBy(s.shipmentContainers.shipmentId);
  const psByLot = new Map(psRows.map((row) => [row.shipmentId, { known: row.known > 0, total: toNumber(row.total) }]));

  // Receivable side of ops rows (card _56): only the NEGOTIATED customer
  // charge (customer_charge_amount) joins TỔNG PHẢI THU KHÁCH — never the
  // cost amount (PRD AC-CP-OPS-02/03: the two sides are independent). Rows
  // with an un-entered charge (null) stay unknown and contribute nothing.
  const opsChargeRows = await db.select({
    shipmentId: s.opsExpenseEntries.shipmentId,
    total: sql<string>`coalesce(sum(${s.opsExpenseEntries.customerChargeAmount}), 0)::text`,
    known: sql<number>`count(${s.opsExpenseEntries.customerChargeAmount})::int`,
  }).from(s.opsExpenseEntries)
    .where(and(inArray(s.opsExpenseEntries.shipmentId, lotIds), liveDebitOpsExpense()))
    .groupBy(s.opsExpenseEntries.shipmentId);
  const opsChargeByLot = new Map(opsChargeRows.map((row) => [row.shipmentId, {
    known: row.known > 0,
    total: toNumber(row.total),
  }]));

  // Card 20260924_2 — shadow totals: fees on trips with fulfillment_id NULL
  // render nowhere in Lớp 2 (lotTrips join shipment_fulfillments), so they
  // stay OUT of the chốt-able totals above. Silent exclusion is banned —
  // the excluded money surfaces as one explicit line over the same filtered
  // lot scope: N = trips, X = the excluded fees' buy-sum.
  const [shadow] = await db.select({
    trips: sql<number>`count(distinct ${s.trips.id})::int`,
    total: sql<string>`coalesce(sum(${s.tripExpenses.buyAmount}) filter (where ${s.tripExpenses.buyAmount} > 0), 0)::text`,
  }).from(s.tripExpenses)
    .innerJoin(s.trips, and(
      eq(s.trips.id, s.tripExpenses.tripId),
      liveDebitTripExpense(),
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
      isNull(s.trips.fulfillmentId),
    ));

  // Case 2026-10-17 — the line must answer WHICH trips it excludes. Same
  // predicates as the aggregate above and the same >0 buy-sum filter, one row
  // per trip, so Σ feeSum === excludedSum and length === excludedCount. The
  // aggregate query stays the single source of the two pinned scalars.
  const shadowTripRows = await db.select({
    tripId: s.trips.id,
    tripCode: s.trips.tripCode,
    shipmentId: s.trips.shipmentId,
    departureDate: s.trips.departureDate,
    feeSum: sql<string>`coalesce(sum(${s.tripExpenses.buyAmount}) filter (where ${s.tripExpenses.buyAmount} > 0), 0)::text`,
  }).from(s.tripExpenses)
    .innerJoin(s.trips, and(
      eq(s.trips.id, s.tripExpenses.tripId),
      liveDebitTripExpense(),
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
      isNull(s.trips.fulfillmentId),
    ))
    .groupBy(s.trips.id)
    .orderBy(s.trips.id);

  /** Frozen L1 figures for locked lots: missing snapshot keys (locks frozen
   *  before this landing) read null — Chưa xác định, never a fabricated 0. */
  const frozenNumber = (snapshot: unknown, key: string): number | null => {
    if (snapshot == null || typeof snapshot !== 'object') return null;
    const value = (snapshot as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value !== '' && Number.isFinite(Number(value))) return Number(value);
    return null;
  };

  const items: ShipmentDebitSummaryItem[] = lots.map((lot) => {
    // F-2 ruling (b): the override-channel value when the lot qualifies, the
    // snapshot value otherwise — ONE effective freight drives the column, the
    // receivable addend and profit so the merged 100%/0₫ law cannot desync
    // between them. The locked-receivable freeze (card _19) never mutates;
    // only these live columns follow the channel.
    const effectiveFreight = effectiveFreightByLot.get(lot.id) ?? { value: null, reason: null };
    const revManual = revManualByLot.get(lot.id) ?? null;
    // SIL-855 — ONE cước column: the accountant's SIL-805 cell override first,
    // then the auto channel. The merge predicate mirrors
    // applyDebitRateOverridesToCells' 24/10 zero law byte-for-byte: a NON-ZERO
    // override prices the cell; a typed 0 arms only a computed channel zero
    // (D02) — a 0 on an unpriced cell stays unpriced. The merged cell, the
    // receivable total and profit can never disagree again (round 5's
    // tongTc-null-while-revenue-full shape).
    // SIL-1022 — this freightAuto is the summary board's LIVE column only; the
    // lock snapshot freezes the Ghép bộ Debit cell instead (one snapshot law).
    // SIL-1350 (KB §2.4.3) — when the AUTO channel is the override (a merged
    // Lô 1 stamped through F-2), the stamp carries the re-priced CƯỚC face
    // only; the lot's phụ phí dầu still faces the snapshot legs (the boards'
    // Phụ ps cell, 320.000₫ QA case). effectiveFreight.surchargeAddend adds
    // that face back so freightAuto — and the receivable that sums it — read
    // 1.520.000₫ like debit-merge/chot-debit, matching the non-merged
    // freightAuto-includes-phụ-phí law. The cell override keeps its typed
    // face (out-of-scope population: no rev group, no stamp — behavior
    // byte-identical).
    const cuocThuCellOverride = cuocThuOverrideByLot.get(lot.id) ?? null;
    const autoFreight = effectiveFreight.value == null
      ? null
      : effectiveFreight.value + effectiveFreight.surchargeAddend;
    const freightAuto = cuocThuCellOverride != null && (cuocThuCellOverride !== 0 || effectiveFreight.value != null)
      ? cuocThuCellOverride
      : autoFreight;
    const chiHo = chiHoByLot.get(lot.id);
    const hasTrips = (tripCountByLot.get(lot.id) ?? 0) > 0;
    const lock = lockedByLot.get(lot.id);
    const revenue = revenueByLot.get(lot.id);
    const ps = psByLot.get(lot.id);
    const opsCharge = opsChargeByLot.get(lot.id);
    // SIL-731 r2/r3 — arming rides receivableDetermined: a known-but-zero PS,
    // ops charge, or zero revenue rows must not fabricate a DOANH THU 0.
    const hasAnyRevenue = receivableDetermined({
      hasRevenueRows: revenue != null,
      freightKnown: freightAuto != null,
      psKnownTotal: ps?.known ? ps.total : null,
      opsChargeKnownTotal: opsCharge?.known ? opsCharge.total : null,
      revenueRowsTotal: revenue != null ? ((revenue.otherSell ?? 0) + (revenue.derived ?? 0)) : null,
    });
    let receivableValue = lock != null
      ? frozenNumber(lock.snapshot, 'receivableTotal')
      : hasAnyRevenue
        ? (revenue?.otherSell ?? 0)
          + (revenue?.derived ?? 0)
          + (freightAuto ?? 0)
          + (ps?.known ? ps.total : 0)
          + (opsChargeByLot.get(lot.id)?.known ? opsChargeByLot.get(lot.id)!.total : 0)
        : null;

    // Rule 24/10 (SIL-731 r4): chỉ hiện 0 khi đã tính = 0 hoặc lô ghép —
    // lô KHÓA CHI PHÍ không phải ngoại lệ. Snapshot đóng băng '0' khi cước
    // chưa từng được tính (freightAuto == null, revGroupId == null) vẫn là
    // 'chưa chốt' → ô TRỐNG (R3Q-680-B / R4B-693-001, QA 08/11 build e6db602f).
    // SIL-814 (id 942) — locked rows judge the freeze's OWN freight knowledge,
    // not today's channel: a freeze that baked 0/0 before pricing (frozen
    // freightAuto missing) or before the channel re-priced (R3M-KR1: freeze
    // 06/11 froze 0/0 from snapshot 703, live channel now reads 839/840 =
    // 3.952.000 — QA verdict 13/11) renders a stale fabricated '0'. The cell
    // goes TRỐNG; the frozen figure itself is never mutated (freeze, card _19).
    receivableValue = receivableDisplayValue({
      value: receivableValue,
      freightKnown: receivableCellFreightKnown({
        locked: lock != null,
        frozenFreight: lock != null ? frozenNumber(lock.snapshot, 'freightAuto') : null,
        liveFreight: freightAuto,
      }),
      merged: lot.revGroupId != null,
    });
    // SIL-1238 round 2 (KB Ch.2 §2.2.9, K2.74 — QA bounce on build 61999831):
    // the settlement SUMMARY layer's Tổng phải trả is the knowns-sum of the
    // lot's payable-side cost ROWS (cước trả ĐV + chi hộ ops), computed
    // IDENTICALLY for locked and open lots ("REGARDLESS of lot locked state" —
    // QA repro MATS8322408000: ops 1.600.000₫ → Tổng phải trả 1.600.000,
    // chênh lệch 5.682.000 − 1.600.000 = 4.082.000). The bounce's two drop
    // sources are gone: (1) the lock branch read only the snapshot's
    // `payableTotal` key — frozen under the old both-sides-must-be-known law
    // and absent on legacy locks — so 0/45 locked lots showed a total while
    // the response carried their real rows; (2) the carrier leg's
    // known-iff-every-trip gate dropped every known row whenever one active
    // trip lacked its cost. Row law (pure `composeLotPayableCosts`): a row
    // without a recorded amount contributes nothing (never invented); a
    // negative ops row behaves as absent (card 20260928_181); null only when
    // NOTHING is known (Chưa xác định — never a fabricated 0). KB §7.9's
    // freeze law still holds — every money write runs
    // assertShipmentCostUnlocked, so live rows ARE the lock-time rows.
    const payables = composeLotPayableCosts({
      carrierCostRows: carrierRowsByLot.get(lot.id) ?? [],
      opsCostRows: opsRowsByLot.get(lot.id) ?? [],
    });
    const externalFreight = payables.carrierCostTotal;
    const opsTotal = payables.opsCostTotal;
    const payableTotal = payables.payableTotal == null ? null : String(payables.payableTotal);
    // SIL-1022 — a locked row's profit reads its OWN frozen triple (one law:
    // receivableTotal − freightAuto − chi hộ, all from the snapshot). Mixing
    // the frozen receivable with this summary's live freight priced the locked
    // profit on a different law — lô 1225: 4.052.000 − 4.458.714 → negative
    // garbage on every khóa row carrying phụ phí dầu.
    const frozenFreight = lock != null ? frozenNumber(lock.snapshot, 'freightAuto') : null;
    const frozenChiHo = lock != null ? frozenNumber(lock.snapshot, 'chiHoTotal') : null;
    const profit = lock != null
      ? receivableValue != null && frozenFreight != null && frozenChiHo != null
        ? receivableValue - frozenFreight - frozenChiHo
        : null
      : receivableValue != null && freightAuto != null && chiHo != null
        ? receivableValue - freightAuto - chiHo
        : null;
    // SIL-776 REV2 — the flat board's two sell columns, conserved so the
    // three money columns always sum to receivableTotal (knowns-sum law,
    // debit-summary precedent): Chi hộ (Có HĐ) = the pass-through recharge +
    // the negotiated HQGS customer charge; Dịch vụ (Không HĐ) = the typed
    // Phí khác sell + the entered PS thực tế. null = no data behind either
    // component — never a fabricated 0. (The knownSum helper is the
    // module-scope pure law above.)
    const chiHoSellRaw = knownSum(
      revenue != null ? revenue.derived : null,
      opsCharge?.known ? opsCharge.total : null,
    );
    const serviceSellRaw = knownSum(
      revenue != null ? revenue.otherSell : null,
      ps?.known ? ps.total : null,
    );
    // SIL-820 (id 949) — the 24/10 law is VALUE-based and screen-wide: a 0
    // in the sell split renders only as a computed component of a determined
    // total. `receivableValue` already passed the SIL-814 frozen-vs-live
    // gate above, so a locked lot's legit D02 zero keeps its split zeros and
    // a stale frozen zero goes TRỐNG together with its total (R4B-693-001);
    // an OPEN undetermined lot's split 0s (R3Q-680-B / QBOBD39C /
    // 100GX19033 / 339IVN0130626) are fabricated → ô TRỐNG.
    const chiHoSellTotal = sellSplitDisplayValue({ value: chiHoSellRaw, totalDetermined: receivableValue != null });
    const serviceSellTotal = sellSplitDisplayValue({ value: serviceSellRaw, totalDetermined: receivableValue != null });
    const hideCost = query.viewerRole === 'CUS';
    return {
      // The row's OWN customer: the list can span customers, so the L2
      // workspace's fee catalog keys off this, never off the caller's filter.
      customerId: lot.customerId ?? null,
      shipmentId: lot.id,
      code: lot.code,
      customerName: lot.customerName,
      factoryName: lot.factoryName ?? null,
      factoryAddress: lot.factoryAddress,
      billOrBookNumber: billOrBookNumberFor(lot.tradeDirection, lot.blNumber, lot.bookingRef),
      customsNumber: (declarationNumbersByLot.get(lot.id) ?? []).join(', ') || null,
      // CR-011.2 Q6 — the live KẸP pair code behind the "Mã cặp" chip/filter.
      pairId: pairIdByLot.get(lot.id) ?? null,
      // SIL-1051 — the per-container tờ khai pairs (container-id order; null =
      // that container carries none). Optional wire field: an older consumer
      // drops it, a rolling deployment may lag it.
      containerDeclarations: containerDeclarationsByLot.get(lot.id) ?? [],
      // SIL-478 — the phone row's meta segments (ngày giao · n cont). Both
      // null on an intake-only lot: the FE drops the segment, never a 0.
      deliveryDate: lot.expectedDeliveryDate ?? null,
      // SIL-601 (id 702, owner ruling 30/10/2026): one LCL lot ≡ 1-cont lot —
      // never 0 (intake-only lot) and never the Σ over trips (a multi-trip
      // lot read "N cont"). FCL keeps the active-trip Σ.
      containerCount: effectiveLotContainerCount(lot.cargoMode, tripCountByLot.has(lot.id) ? (containerCountByLot.get(lot.id) ?? null) : null),
      documentsSummary: null,
      // GP-01 — the merge bar's cargo totals read the lot's own measures.
      cargoWeightKg: lot.cargoWeightKg ?? null,
      cargoVolumeCbm: lot.cargoVolumeCbm ?? null,
      freightAuto: freightAuto == null ? null : String(freightAuto),
      // F-2: the override stamp behind the money column — the spec §3.2
      // "chú thích nhỏ bên dưới" under CƯỚC VẬN TẢI (AUTO) ("Ghép cước cùng
      // Bill X" / FB-095 re-stamps). null when the snapshot channel
      // produced the value.
      freightOverrideReason: effectiveFreight.reason,
      // §2.2 — the saved manual price for the strip's reopen-prefill law.
      revFreightManual: revManual == null ? null : String(revManual),
      chiHoTotal: hasTrips || chiHo != null ? String(chiHo ?? 0) : null,
      receivableTotal: receivableValue == null ? null : String(receivableValue),
      // SIL-776 REV2 — the flat board's sell columns (see knownSum above).
      chiHoSellTotal: chiHoSellTotal == null ? null : String(chiHoSellTotal),
      serviceSellTotal: serviceSellTotal == null ? null : String(serviceSellTotal),
      // Redesign 23/10 — the payableTotal split, live values (SIL-1238 r2:
      // the total is the knowns-sum of THESE two live components for every
      // lot, locked or open — the wire stays additive).
      // REV2: stripped from the CUS wire — giá vốn ẩn 100%.
      carrierCostTotal: hideCost || externalFreight == null ? null : String(externalFreight),
      opsCostTotal: hideCost || opsTotal == null ? null : String(opsTotal),
      payableTotal: hideCost ? null : payableTotal,
      profit: hideCost ? null : (profit == null ? null : String(profit)),
      lockStatus: (lock != null ? 'LOCKED' : 'OPEN') as 'LOCKED' | 'OPEN',
      lockedAt: lock?.lockedAt.toISOString() ?? null,
      // FB-092/093 LCL grouping facts.
      cargoMode: lot.cargoMode ?? null,
      costGroupId: lot.costGroupId,
      costGroupOrder: lot.costGroupOrder,
      revGroupId: lot.revGroupId,
      revGroupOrder: lot.revGroupOrder,
      costGroupMemberCount: lot.costGroupId != null ? costGroupCounts.get(lot.costGroupId) ?? null : null,
      revGroupMemberCount: lot.revGroupId != null ? revGroupCounts.get(lot.revGroupId) ?? null : null,
      actualTruckNo: lot.actualTruckNo,
      billingTruckNo: lot.billingTruckNo,
      costVehicleClassCode: lot.costVehicleClassId != null
        ? vehicleClassCodesById.get(lot.costVehicleClassId) ?? null
        : null,
      revVehicleClassCode: lot.revVehicleClassId != null
        ? vehicleClassCodesById.get(lot.revVehicleClassId) ?? null
        : null,
      // Members cite their principal's Bill/Booking; a principal cites nothing.
      costGroupPrincipalRef: lot.costGroupId != null && (lot.costGroupOrder ?? 1) > 1
        ? costPrincipalRefs.get(lot.costGroupId) ?? null
        : null,
      revGroupPrincipalRef: lot.revGroupId != null && (lot.revGroupOrder ?? 1) > 1
        ? revPrincipalRefs.get(lot.revGroupId) ?? null
        : null,
      // 18/11 Task 1.2 — NV phụ trách (NULL creator row → null, never '—').
      creatorName: lot.creatorName ?? null,
      creatorCode: lot.creatorCode ?? null,
    };
  });
  const visible = query.lockStatus === 'ALL'
    ? items
    : items.filter((item) => item.lockStatus === query.lockStatus);
  // Identity list rides the un-filtered `items` (every lot in lotIds — the
  // shadow aggregate's own scope), so a lockStatus filter never drops a lot's
  // label out from under a trip the line still counts.
  const lotByIdentity = new Map(items.map((item) => [item.shipmentId, item]));
  const excludedTrips = shadowTripRows.flatMap((trip) => {
    // trips.shipment_id is a nullable column, but the inArray(lotIds) scope
    // above can never match NULL — a shadow row always names its lot. The
    // guard satisfies the column type without widening the payload contract.
    if (trip.shipmentId == null) return [];
    const lot = lotByIdentity.get(trip.shipmentId);
    return [{
      tripId: trip.tripId,
      tripCode: trip.tripCode,
      shipmentId: trip.shipmentId,
      lotLabel: lot ? (lot.billOrBookNumber || lot.customsNumber || '—') : '—',
      customerName: lot?.customerName ?? null,
      departureDate: trip.departureDate,
      feeSum: trip.feeSum,
    }];
  });
  return {
    items: visible,
    total: visible.length,
    excludedCount: shadow?.trips ?? 0,
    excludedSum: String(shadow?.total ?? '0'),
    excludedTrips,
  };
}
