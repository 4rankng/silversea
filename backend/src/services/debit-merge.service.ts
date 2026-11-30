// Task 2.3 (18/11) — Bảng Ghép bộ Debit: ONE per-lot 6-group rollup behind
// GET /api/accounting/debit-merge, read by BOTH the staff surface
// (/accounting/ghep-bo-debit) and the rebuilt CUS settlement screen
// (/shipments-debit).
//
// Every money column follows an EXISTING seam — nothing here invents a new
// aggregation:
//   Group 3 (Cước phải thu: Cước | Lạch Huyện | Phụ phí | Phát sinh | Tổng)
//     = the chot-debit board's thu cells (accounting-debit-close.service):
//     the same freight-rate grain query, the same `effectiveLclFreight`
//     channel, the same ZONE_SURCHARGE charge side, the same OTHER sell side,
//     merged through `applyDebitRateOverridesToCells` so kế toán's per-cell
//     overrides read identically on both boards.
//   Group 4 (PHÍ CHI HỘ Có hóa đơn) = live ops_expense_entries rows whose
//     costGroup is INVOICED_* (card 20260921_4's invoice-bearing chi-hộ
//     families), sub-grouped by the expense-type catalog's settlement
//     `category` (CSHT / LIFT / DROP / everything else) — the same
//     data-driven rule `opsInvoicedCostGroupOf` writes, read back here.
//   Group 5 (PHÍ KHÔNG HÓA ĐƠN) = the costGroup families OPS_REGULAR
//     ('Giao nhận Ops' — the ticket's 'GN') and OPS_INCIDENTAL ('Phát sinh
//     Ops' — 'PS'); per family Phí = entry amount and Thực thu =
//     customerChargeAmount (receivableForCost law) — SIL-876's five
//     columns: Phí GN OP TC | Thực thu | Phí PS OP TC | Thực thu | Tên phí.
//   Group 6 (KIỂM SOÁT) = Tổng TC reads the summary's receivable law
//     (receivableDetermined / receivableDisplayValue + the frozen-lock
//     snapshot); lockStatus follows the ACTIVE shipment_cost_locks row.
//
// Scoping: a CUS actor resolves through cusVisibilityCondition (same law as
// getShipmentDebitSummary — own-only by default, `team: 'true'` widens to the
// ACTIVE groups). Staff roles are never scoped. The contract carries NO giá
// vốn by construction (SIL-776 REV2): only the thu-khách side and the chi-hộ
// rows the CUS detail already shows ride the wire.
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import * as s from '../db/schema';
import { db } from '../db';
import { liveDebitOpsExpense, liveDebitTripExpense, standaloneDebitTripRevenue } from './live-debit-expense-scope';
import { Role, sumExcludingNegative, OWN_FLEET_CARRIER_LABEL } from '@tingting/shared';
import { lotCarrierKeys, deriveDebitCarrierPayableCell, type CarrierDerivationEntry, type PlannedCarrierIdentity } from './debit-settlement-shared';
import type {
  DebitMergeChiHo,
  DebitMergeInvoiceFee,
  DebitMergeItem,
  DebitMergeResponse,
  ShipmentDebitDetail,
} from '@tingting/shared';
import { effectiveLclFreight } from './lcl-effective-freight';
import { isRevGroupNote } from './lcl-rev-notes';
import { intakeFreezeCountsForLot, loadLotTripPresence, loadRevenueOverrideByLot } from './revenue-override-read.service';
import { applyDebitRateOverridesToCells } from './accounting-debit-close.service';
import { billOrBookNumberFor } from './cus-workspace-mapping.service';
import { activeTripConditions } from './active-trip-scope';
import { cusVisibilityCondition } from './cus-visibility.service';
import { resolveLotPortZoneConfigBatch } from './zone-surcharge.service';
import { receivableCellFreightKnown, receivableDetermined, receivableDisplayValue, opsChargeReceivableContribution, derivedTripReceivable, zoneFeeBillsLachHuyenCells, ZONE_SURCHARGE_CODE } from './debit-receivable-arming';
import { operationalName } from '../db/master-data-name';
import type { AuthUser } from '../middleware/auth';

function toNumber(value: string | number | null | undefined): number {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

/** Group 4 sub-group of an invoiced chi-hộ row: the catalog's settlement
 *  `category` decides (null/unclassified → the Phí khác catch-all, so no
 *  money can silently leave the totals — the card 20260919_3 law). */
export function debitChiHoGroupOf(category: string | null | undefined): keyof DebitMergeChiHo {
  if (category === 'CSHT') return 'csht';
  if (category === 'LIFT') return 'lift';
  if (category === 'DROP') return 'drop';
  return 'other';
}

/** SIL-896 round 8 — the name a fee line renders (Tên phí): the entry's own
 *  feeName when its writer set one, else the expense-type catalog's name.
 *  Round 11 (QA build 2530c955): the advances writer stores '' (never NULL)
 *  when the operator leaves Tên phí blank, and '' is not nullish — the
 *  catalog fallback never fired and QA's 'Hải quan luồng xanh' / 'Chọn vỏ'
 *  rendered empty TÊN PHÍ cells. Blank (empty or whitespace-only) counts as
 *  unset; the name must live somewhere visible. */
export function debitMergeFeeNameOf(row: { feeName: string | null; typeName: string | null }): string | null {
  const entryName = row.feeName?.trim();
  return entryName ? row.feeName : row.typeName ?? null;
}

/** Raw invoiced chi-hộ row shape the pure builder consumes (unit-tested
 *  without a db). `charge` = the customer side (null falls back to the paid
 *  amount — the receivableForCost identity for invoice rows); `paid` = Thực
 *  chi; negative rows are dropped (card 20260928_197: behave as absent).
 *  SIL-883 (3.1) — `pending` = the row awaits Kế toán duyệt (no confirm
 *  stamp on its OPS accounting-source link). */
export interface RawChiHoFeeRow {
  category: string | null;
  charge: string | null;
  paid: string | null;
  feeName: string | null;
  invoiceNumber: string | null;
  /** CR12-04 (SIL-1465) — the Phiếu-thu declaration of the source row.
   *  Optional in the raw seam (unit fixtures predate the pair); the builder
   *  always emits both so the wire stays complete. */
  isReceipt?: boolean;
  receiptNumber?: string | null;
  pending: boolean;
  /** SIL-1024 (K6.24) — the entry's save stamp (ISO); rides pending rows
   *  only (absent/null on approved lines — no đối soát stamp needed). */
  savedAt?: string | null;
}

/** Pure group-4 assembly: bucket the fixture rows into the 4 sub-groups. */
export function buildDebitMergeChiHo(rows: RawChiHoFeeRow[]): DebitMergeChiHo {
  const chiHo: DebitMergeChiHo = { csht: [], lift: [], drop: [], other: [] };
  for (const row of rows) {
    const paid = row.paid == null ? null : toNumber(row.paid);
    if (paid != null && paid < 0) continue;
    const amount = paid ?? 0;
    const base: DebitMergeInvoiceFee = {
      invoiceNumber: row.invoiceNumber,
      // CR12-04 (SIL-1465) — the Phiếu-thu badge + paper số ride the line.
      isReceipt: row.isReceipt ?? false,
      receiptNumber: row.receiptNumber ?? null,
      amount: String(row.charge != null ? toNumber(row.charge) : amount),
    };
    const fee: DebitMergeInvoiceFee = row.pending
      ? (row.savedAt ? { ...base, pending: true, savedAt: row.savedAt } : { ...base, pending: true })
      : base;
    switch (debitChiHoGroupOf(row.category)) {
      case 'csht':
        chiHo.csht.push(fee);
        break;
      case 'lift':
        chiHo.lift.push({ ...fee, actualAmount: paid == null ? null : String(paid) });
        break;
      case 'drop':
        chiHo.drop.push({ ...fee, actualAmount: paid == null ? null : String(paid) });
        break;
      case 'other':
        chiHo.other.push({ ...fee, feeName: row.feeName });
        break;
    }
  }
  return chiHo;
}

/** Group-5 accumulator result for one lot. Per family the pair follows the
 *  card-20260921_5 law: `*Fee` = Phí (the entry amount), `*Paid` = Thực thu
 *  (the negotiated customer charge). `fees` keeps the named rows in row
 *  order (Tên phí column); a side stays null while the lot has no known rows
 *  of it — unknown, never a fabricated 0. SIL-883 (3.1) — the side carries
 *  ≥1 entry awaiting Kế toán duyệt. SIL-896 round 11 — each line also names
 *  its family (`side`), so the Phí GN/PS OP TC cells render ONE money line
 *  per fee (QA build 2530c955 rejected the single 500.000₫ aggregate of
 *  450.000₫ + 50.000₫); a line without a family renders name-only. */
export interface NoInvoiceGroupResult {
  gnFee: number | null;
  gnPaid: number | null;
  psFee: number | null;
  psPaid: number | null;
  /** SIL-883 (3.1) — the side carries ≥1 entry awaiting Kế toán duyệt. */
  gnFeePending: boolean;
  gnPaidPending: boolean;
  psFeePending: boolean;
  psPaidPending: boolean;
  fees: Array<{ name: string | null; amount: number; side?: 'gn' | 'ps'; pending?: boolean; savedAt?: string }>;
}

/** Pure group-5 assembly over the no-invoice Ops rows (costGroup carries the
 *  family: OPS_REGULAR = Giao nhận Ops, OPS_INCIDENTAL = Phát sinh Ops).
 *  Thực thu reads the customer charge (receivableForCost law: 0 when the
 *  row never negotiated one); negative rows are dropped like group 4.
 *  SIL-883 (3.1) — `pending` rides the row; a family side reads pending when
 *  ANY contributing entry of that side still awaits Kế toán duyệt. */
export function buildDebitMergeNoInvoice(
  rows: Array<{ costGroup: string | null; charge: string | null; paid: string | null; feeName: string | null; pending: boolean; savedAt?: string | null }>,
): NoInvoiceGroupResult {
  let gnFeeKnown = false;
  let gnFee = 0;
  let gnFeePending = false;
  let gnPaidKnown = false;
  let gnPaid = 0;
  let gnPaidPending = false;
  let psFeeKnown = false;
  let psFee = 0;
  let psFeePending = false;
  let psPaidKnown = false;
  let psPaid = 0;
  let psPaidPending = false;
  const fees: Array<{ name: string | null; amount: number; pending?: boolean }> = [];
  for (const row of rows) {
    const fee = row.paid == null ? null : toNumber(row.paid);
    if (fee != null && fee < 0) continue;
    const paid = row.charge == null ? null : toNumber(row.charge);
    if (row.costGroup === 'OPS_REGULAR') {
      if (fee != null) { gnFeeKnown = true; gnFee += fee; if (row.pending) gnFeePending = true; }
      if (paid != null) { gnPaidKnown = true; gnPaid += paid; if (row.pending) gnPaidPending = true; }
    } else if (row.costGroup === 'OPS_INCIDENTAL') {
      if (fee != null) { psFeeKnown = true; psFee += fee; if (row.pending) psFeePending = true; }
      if (paid != null) { psPaidKnown = true; psPaid += paid; if (row.pending) psPaidPending = true; }
    }
    const line: { name: string | null; amount: number; side?: 'gn' | 'ps'; pending?: boolean; savedAt?: string } = { name: row.feeName, amount: fee ?? 0 };
    if (row.costGroup === 'OPS_REGULAR') line.side = 'gn';
    else if (row.costGroup === 'OPS_INCIDENTAL') line.side = 'ps';
    if (row.pending) {
      line.pending = true;
      if (row.savedAt) line.savedAt = row.savedAt;
    }
    fees.push(line);
  }
  return {
    gnFee: gnFeeKnown ? gnFee : null,
    gnPaid: gnPaidKnown ? gnPaid : null,
    psFee: psFeeKnown ? psFee : null,
    psPaid: psPaidKnown ? psPaid : null,
    gnFeePending,
    gnPaidPending,
    psFeePending,
    psPaidPending,
    fees,
  };
}

/** 18/11 Task 1.2 — the query→team-widening decision, split out pure so the
 *  scoping test can pin it without a db: only the exact string 'true' (the
 *  FE toggle's wire value) widens the scope past OWN-ONLY. */
export function debitMergeIncludeTeam(team: string | 'true' | 'false' | undefined | null): boolean {
  return team === 'true';
}

/** The WHERE arms for the lots query: staff roles pass unscoped, a CUS actor
 *  resolves the one visibility law (own-only, team-widened on demand). */
export async function debitMergeScopeConditions(
  executor: typeof db,
  actor: Pick<AuthUser, 'userId' | 'role'> | undefined,
  team: string | 'true' | 'false' | undefined | null,
): Promise<SQL[]> {
  if (actor?.role !== Role.CUS) return [];
  return cusVisibilityCondition(executor, actor, { includeTeam: debitMergeIncludeTeam(team) });
}

/**
 * SIL-944 (K9.19) — the dedicated 'Thông số' cell facts for an LCL lot: the
 * 'Lẻ · Thu: X · Trả: Y' label (vehicle-size-class CODES, the FB-094 law —
 * the class name never reaches the cell) plus the group principal ref behind
 * 'Ghép cùng Bill X' (a member reads its group's LIVE order-1 lot's bill/
 * booking; the principal itself carries null). null for FCL/ungrouped lots —
 * absence is not data. Pure so the label/ref precedence stays unit-pinned.
 */
export function debitMergeLclParams(row: {
  cargoMode: string | null;
  revVehicleClassId: number | null;
  costVehicleClassId: number | null;
  revGroupId: string | null;
  revGroupOrder: number | null;
  costGroupId: string | null;
  costGroupOrder: number | null;
}, classCodes: Map<number, string>, principalRefs: Map<string, string>): { label: string; ghepCungRef: string | null } | null {
  if (row.cargoMode !== 'LCL') return null;
  const label = [
    'Lẻ',
    row.revVehicleClassId != null && classCodes.has(row.revVehicleClassId)
      ? `Thu: ${classCodes.get(row.revVehicleClassId)}` : null,
    row.costVehicleClassId != null && classCodes.has(row.costVehicleClassId)
      ? `Trả: ${classCodes.get(row.costVehicleClassId)}` : null,
  ].filter(Boolean).join(' · ');
  const ghepCungRef = row.revGroupId != null && (row.revGroupOrder ?? 1) > 1
    ? principalRefs.get(row.revGroupId) ?? null
    : row.costGroupId != null && (row.costGroupOrder ?? 1) > 1
      ? principalRefs.get(row.costGroupId) ?? null
      : null;
  return { label, ghepCungRef };
}

/** Tổng TC for an UNLOCKED lot — the shipment-debit-summary receivable law
 *  (determination over the four revenue sides, then the rollup). Split out
 *  pure so the SIL-814 regression test can pin the no-trip-revenue shape:
 *  `receivableDetermined` arms on freight/PS/ops-charge alone, so a lot
 *  priced by freight snapshots but without any trip_expense rows reaches the
 *  rollup with `revenue` undefined — its revenue sides contribute 0, never a
 *  TypeError (ab50b4c9 dereferenced `revenue!.otherSell` and 500'd the whole
 *  board for one such lot; mirrors shipment-debit-summary.service.ts's
 *  `(revenue?.otherSell ?? 0) + (revenue?.derived ?? 0)`). */
export interface DebitMergeReceivableInput {
  revenue: { otherSell: number; derived: number } | undefined;
  freightAuto: number | null;
  psKnownTotal: number | null;
  opsChargeKnownTotal: number | null;
  /** Σ AUTO fuel surcharge when the snapshot grain computed one, else null
   *  (QA 28/11 finding 01 — the Phụ ps money the chốt board sums must ride
   *  the same receivable; omitting it made the frozen lock differ from the
   *  đợt by exactly the surcharge). */
  psAutoKnownTotal?: number | null;
  /** Σ Lạch Huyện charge (ops negotiated charge + port-zone fallback) when
   *  known, else null — the chốt board's Tổng thu counts it (spec ch6:
   *  Tổng thu = cước + Lạch Huyện + phát sinh). */
  zoneChargeKnownTotal?: number | null;
}

export function debitMergeTongTcUnlocked(input: DebitMergeReceivableInput): number | null {
  const revenue = input.revenue;
  const hasAnyRevenue = receivableDetermined({
    hasRevenueRows: revenue != null,
    freightKnown: input.freightAuto != null,
    psKnownTotal: input.psKnownTotal,
    opsChargeKnownTotal: input.opsChargeKnownTotal,
    revenueRowsTotal: revenue != null ? revenue.otherSell + revenue.derived : null,
    psAutoKnownTotal: input.psAutoKnownTotal,
    zoneChargeKnownTotal: input.zoneChargeKnownTotal,
  });
  if (!hasAnyRevenue) return null;
  return (revenue?.otherSell ?? 0)
    + (revenue?.derived ?? 0)
    + (input.freightAuto ?? 0)
    + (input.psKnownTotal ?? 0)
    + (input.opsChargeKnownTotal ?? 0)
    + (input.psAutoKnownTotal ?? 0)
    + (input.zoneChargeKnownTotal ?? 0);
}

/** SIL-1404 — the receivable's own money lines: cước gốc / phụ phí dầu / chi
 *  phí đã duyệt. phụ phí dầu rides its OWN line and 'Chi phí đã duyệt' is
 *  summed from its OWN channels — the fuel is NEVER folded into the approved
 *  cost (no `bucket − phụ phí` derivation: that read-time split subtracted a
 *  foreign live fuel into the approved figure — 20.800 − 660.000 = −639.200
 *  on the QA đợt Lần 12 · 2026-11). The total is the ONE receivable law
 *  (debitMergeTongTcUnlocked — unchanged), so the three lines add back to it
 *  by construction. A channel the freeze never knew stays `null` (unknown,
 *  never a fabricated 0₫). */
export function debitMergeReceivableSplit(input: DebitMergeReceivableInput): {
  freight: number | null;
  fuelSurcharge: number | null;
  approvedCost: number | null;
  total: number | null;
} {
  const total = debitMergeTongTcUnlocked(input);
  if (total == null) return { freight: null, fuelSurcharge: null, approvedCost: null, total: null };
  const approvedChannels: Array<number | null> = [
    input.revenue != null ? input.revenue.otherSell + input.revenue.derived : null,
    input.psKnownTotal,
    input.opsChargeKnownTotal,
    input.zoneChargeKnownTotal ?? null,
  ];
  const approvedKnown = approvedChannels.filter((value): value is number => value != null);
  return {
    freight: input.freightAuto,
    fuelSurcharge: input.psAutoKnownTotal ?? null,
    // Knowns-sum of the approved channels ONLY — no fuel term anywhere.
    approvedCost: approvedKnown.length > 0 ? approvedKnown.reduce((sum, value) => sum + value, 0) : null,
    total,
  };
}

export async function getDebitMergeBoard(query: {
  customerId?: number;
  /** SIL-1022 — narrow the board to explicit lots (the cost-lock freeze). */
  shipmentIds?: number[];
  team?: 'true' | 'false';
  actor?: AuthUser;
}): Promise<DebitMergeResponse> {
  const conditions = [isNull(s.shipments.deletedAt)];
  if (query.customerId != null) conditions.push(eq(s.shipments.customerId, query.customerId));
  if (query.shipmentIds != null && query.shipmentIds.length > 0) {
    conditions.push(inArray(s.shipments.id, query.shipmentIds));
  }
  conditions.push(...await debitMergeScopeConditions(db, query.actor, query.team));
  const lots = await db.select({
    id: s.shipments.id,
    code: s.shipments.shipmentCode,
    customerId: s.shipments.customerId,
    customerName: operationalName(s.customers.shortName, s.customers.name),
    // SIL-1280 — NHÀ MÁY reads the lot's factory the way the lot profile
    // resolves it: the shipment-level tiers first (frozen snapshot → live
    // site → legacy free-text), then the CONTAINER-level tiers the profile
    // shows when the shipment row carries nothing (container snapshot
    // SIL-1091, then the container's site). A column that shows what the
    // profile shows — never a blank cell beside a populated profile.
    factoryName: sql<string | null>`coalesce(
      nullif(btrim(${s.shipments.factoryNameSnapshot}), ''),
      ${operationalName(s.operationalSites.shortName, s.operationalSites.name)},
      nullif(btrim(${s.shipments.factoryName}), ''),
      (select nullif(btrim(sc.factory_name_snapshot), '')
         from ${s.shipmentContainers} sc
        where sc.shipment_id = ${s.shipments.id}
          and nullif(btrim(sc.factory_name_snapshot), '') is not null
        order by sc.id
        limit 1),
      (select ${operationalName(s.operationalSites.shortName, s.operationalSites.name)}
         from ${s.shipmentContainers} sc
         join ${s.operationalSites} on ${s.operationalSites}.id = sc.operational_site_id
        where sc.shipment_id = ${s.shipments.id} and sc.operational_site_id is not null
        order by sc.id
        limit 1)
    )`,
    // SIL-1280 — same law for TUYẾN ĐƯỜNG: shipment route → container
    // ad-hoc text → the container routes' catalog labels (the tier that
    // carries e.g. 'KCN QUẾ VÕ' when only the container names a route) →
    // the shipment's own ad-hoc text.
    routeName: sql<string | null>`coalesce(
      ${operationalName(s.routes.shortName, s.routes.name)},
      (select nullif(btrim(sc.raw_route_name), '')
         from ${s.shipmentContainers} sc
        where sc.shipment_id = ${s.shipments.id} and nullif(btrim(sc.raw_route_name), '') is not null
        limit 1),
      (select ${operationalName(s.routes.shortName, s.routes.name)}
         from ${s.shipmentContainers} sc
         join ${s.routes} on ${s.routes}.id = sc.route_id
        where sc.shipment_id = ${s.shipments.id} and sc.route_id is not null
        order by sc.id
        limit 1),
      nullif(btrim(${s.shipments.rawRouteName}), '')
    )`,
    deliveryDate: s.shipments.expectedDeliveryDate,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    tradeDirection: s.shipments.tradeDirection,
    cargoMode: s.shipments.cargoMode,
    revGroupId: s.shipments.revGroupId,
    revGroupOrder: s.shipments.revGroupOrder,
    // SIL-944 (K9.19) — the 'Thông số' cell facts: cost-group identity for
    // the ghép-TRẢ-ĐV principal ref + the two vehicle classes behind the
    // 'Lẻ · Thu: X · Trả: Y' label (FB-094 law, same columns the chot-debit
    // board reads).
    costGroupId: s.shipments.costGroupId,
    costGroupOrder: s.shipments.costGroupOrder,
    // FIN-04 — the saved group's "Cước trả ĐVVC" (the payable fallback the
    // settlement dialog displays when the trips carry no vendor money).
    costGroupFreightManual: s.shipments.costGroupFreightManual,
    revVehicleClassId: s.shipments.revVehicleClassId,
    costVehicleClassId: s.shipments.costVehicleClassId,
    // 18/11 Task 1.2 — NV phụ trách.
    creatorName: s.users.fullName,
    creatorCode: s.users.employeeCode,
  })
    .from(s.shipments)
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(s.operationalSites, eq(s.operationalSites.id, s.shipments.operationalSiteId))
    .leftJoin(s.routes, eq(s.routes.id, s.shipments.routeId))
    .leftJoin(s.users, eq(s.users.id, s.shipments.createdBy))
    .where(and(...conditions))
    // SIL-867 — newest first (DESC theo ngày vận chuyển): the board opens on
    // the CURRENT lots, not September's empty fee rows.
    .orderBy(desc(s.shipments.expectedDeliveryDate), desc(s.shipments.id));
  if (lots.length === 0) return { items: [], total: 0 };
  const lotIds = lots.map((lot) => lot.id);

  // SIL-944 (K9.19) — vehicle-class codes + each grouped lot's LIVE principal
  // reference behind the dedicated 'Thông số' cell ('Ghép cùng Bill X'): the
  // chot-debit board's FB-094 law, same query shapes (card 181026145000's
  // ghost-principal guard — a soft-deleted order-1 row never shadows the
  // promoted principal).
  const lclVehicleClassIds = [...new Set(
    lots.flatMap((lot) => [lot.costVehicleClassId, lot.revVehicleClassId])
      .filter((id): id is number => id != null),
  )];
  const lclClassCodes = new Map(
    lclVehicleClassIds.length === 0
      ? []
      : (await db.select({ id: s.vehicleSizeClasses.id, code: s.vehicleSizeClasses.code })
        .from(s.vehicleSizeClasses)
        .where(inArray(s.vehicleSizeClasses.id, lclVehicleClassIds)))
        .map((row) => [row.id, row.code] as const),
  );
  const lclGroupIds = [...new Set(lots.flatMap((lot) => [lot.costGroupId, lot.revGroupId]).filter((id): id is string => id != null))];
  const lclPrincipalRefs = new Map<string, string>();
  if (lclGroupIds.length > 0) {
    const costPrincipals = await db.select({
      costGroupId: s.shipments.costGroupId,
      blNumber: s.shipments.blNumber,
      bookingRef: s.shipments.bookingRef,
    }).from(s.shipments)
      .where(and(
        isNull(s.shipments.deletedAt),
        eq(s.shipments.costGroupOrder, 1),
        inArray(s.shipments.costGroupId, lclGroupIds),
      ));
    const revPrincipals = await db.select({
      revGroupId: s.shipments.revGroupId,
      blNumber: s.shipments.blNumber,
      bookingRef: s.shipments.bookingRef,
    }).from(s.shipments)
      .where(and(
        isNull(s.shipments.deletedAt),
        eq(s.shipments.revGroupOrder, 1),
        inArray(s.shipments.revGroupId, lclGroupIds),
      ));
    for (const principal of costPrincipals) {
      const ref = principal.blNumber ?? principal.bookingRef;
      if (ref == null || principal.costGroupId == null) continue;
      lclPrincipalRefs.set(principal.costGroupId, ref);
    }
    for (const principal of revPrincipals) {
      const ref = principal.blNumber ?? principal.bookingRef;
      if (ref == null || principal.revGroupId == null) continue;
      lclPrincipalRefs.set(principal.revGroupId, ref);
    }
  }

  // ── Containers (child lines): one shipment_containers row each, loại cont
  // from the container-types catalog (e.g. "20'DC").
  const containerRows = await db.select({
    id: s.shipmentContainers.id,
    shipmentId: s.shipmentContainers.shipmentId,
    containerNumber: s.shipmentContainers.containerNumber,
    containerTypeId: s.shipmentContainers.containerTypeId,
  }).from(s.shipmentContainers)
    .where(inArray(s.shipmentContainers.shipmentId, lotIds));
  const containerTypeRows = await db.select({ id: s.containerTypes.id, name: s.containerTypes.name })
    .from(s.containerTypes);
  const containerTypeLabels = new Map(containerTypeRows.map((row) => [row.id, row.name]));
  const containersByLot = new Map<number, Array<{ id: number; containerNumber: string | null; containerType: string | null }>>();
  for (const row of containerRows) {
    const lot = row.shipmentId;
    if (lot == null) continue;
    const list = containersByLot.get(lot) ?? [];
    list.push({
      id: row.id,
      containerNumber: row.containerNumber ?? null,
      containerType: row.containerTypeId == null ? null : containerTypeLabels.get(row.containerTypeId) ?? null,
    });
    containersByLot.set(lot, list);
  }

  // ── Group 3, Cước + Phụ phí: the freight-rate grain (the chot-debit
  // board's exact query — per-trip additive legs vs the trip-NULL intake
  // freeze, SIL-814 unpriced-freeze guard included).
  const grainRows = await db.select({
    shipmentId: s.freightRateSnapshots.shipmentId,
    tripId: s.freightRateSnapshots.tripId,
    freightAmount: s.freightRateSnapshots.freightAmount,
    surchargeAmount: s.freightRateSnapshots.surchargeAmount,
    rateTermsId: s.freightRateSnapshots.rateTermsId,
    pricingTableId: s.freightRateSnapshots.pricingTableId,
    fuelNormId: s.freightRateSnapshots.fuelNormId,
    fuelPricePeriodId: s.freightRateSnapshots.fuelPricePeriodId,
    formulaText: s.freightRateSnapshots.formulaText,
  }).from(s.freightRateSnapshots)
    .leftJoin(s.trips, eq(s.trips.id, s.freightRateSnapshots.tripId))
    .where(and(
      inArray(s.freightRateSnapshots.shipmentId, lotIds),
      or(isNull(s.freightRateSnapshots.tripId), and(...activeTripConditions())),
      sql`(${s.freightRateSnapshots.id}) = (
        select max(latest.id) from ${s.freightRateSnapshots} latest
        where latest.shipment_id = ${s.freightRateSnapshots.shipmentId}
          and latest.trip_id is not distinct from ${s.freightRateSnapshots.tripId}
      )`,
    ));
  const psAutoByLot = new Map<number, number>();
  const tripLegs = new Map<number, { freight: number; surcharge: number; surchargeComputed: boolean }>();
  const intake = new Map<number, { freight: number; surcharge: number; surchargeComputed: boolean; formulaNote: string | null }>();
  for (const row of grainRows) {
    const lot = row.shipmentId;
    if (lot == null) continue;
    const leg = {
      freight: toNumber(row.freightAmount),
      surcharge: toNumber(row.surchargeAmount),
      // SIL-1081 (K2.120 merge-grid limb): a 0 surcharge with missing fuel
      // trace ids (fuelNormId=0 or fuelPricePeriodId=0) means fuel surcharge
      // was never computed, not 0₫ — the same gate the chot-debit board's
      // twin channel carries (accounting-debit-close.service K2.120), so the
      // merge grid can never read a fabricated '0' Phụ phí the board reads '—'.
      surchargeComputed: toNumber(row.surchargeAmount) > 0
        || (row.fuelNormId !== 0 && row.fuelPricePeriodId !== 0),
    };
    // QA 28/11 finding 09 — the REV merge's own materialized rows
    // (insertRevMergeSnapshot) carry all-zero trace ids BY DESIGN (the merge
    // resolves a class-lane price, not the id-based engine) and the member
    // row cites 0₫ ("Ghép cước cùng Bill X"). The unpriced-freeze guard
    // below must never swallow them: while the group stands those rows ARE
    // the live board price (spec §4 — Lô 1 100%, lô phụ 0₫), and dropping
    // them left a grouped secondary lot "Chưa xác định" so Chọn Debit
    // refused the whole selection. The still-grouped lot's own
    // effectiveLclFreight law keeps reading them (SIL-489); an UNGROUPED
    // lot's cited-zero tail still reads unset through rule FB-145 (1).
    if (leg.freight === 0 && leg.surcharge === 0
      && !isRevGroupNote(row.formulaText)
      && (row.rateTermsId === 0 || row.pricingTableId === 0
        || row.fuelNormId === 0 || row.fuelPricePeriodId === 0)) {
      continue;
    }
    if (row.tripId != null) {
      const acc = tripLegs.get(lot) ?? { freight: 0, surcharge: 0, surchargeComputed: false };
      acc.freight += leg.freight;
      acc.surcharge += leg.surcharge;
      acc.surchargeComputed = acc.surchargeComputed || leg.surchargeComputed;
      tripLegs.set(lot, acc);
    } else {
      intake.set(lot, { ...leg, formulaNote: row.formulaText ?? null });
    }
  }
  // SIL-1050 (K2.61) — chân đã hủy không tính cước: a lot whose every trip
  // is CANCELED must not resurrect the intake freeze through the
  // `tripLegs ?? intake` fallback (its priced legs drop out by the
  // active-trip scope, and the fallback used to re-arm the pre-cancel price).
  const tripPresence = await loadLotTripPresence(db, lotIds);
  for (const lot of lotIds) {
    const legs = tripLegs.get(lot);
    const intakeRow = intake.get(lot);
    const pick = legs ?? (intakeRow != null && intakeFreezeCountsForLot(tripPresence.get(lot)) ? intakeRow : undefined);
    if (pick !== undefined && pick.surchargeComputed) {
      psAutoByLot.set(lot, pick.surcharge);
    }
  }

  // F-2/FB-145 — the ONE effective freight rule (`effectiveLclFreight`), the
  // override channel loaded through the shared reader.
  const overrideByLot = await loadRevenueOverrideByLot(db, lotIds);
  const effectiveFreightByLot = new Map<number, { value: number | null; reason: string | null }>();
  for (const lot of lots) {
    const override = overrideByLot.get(lot.id) ?? null;
    const legs = tripLegs.get(lot.id);
    const intakeRow = intake.get(lot.id);
    const snapshotChannel = legs !== undefined
      ? { total: legs.freight, surcharge: legs.surcharge, formulaNote: null }
      : (intakeRow != null && intakeFreezeCountsForLot(tripPresence.get(lot.id))
        ? { total: intakeRow.freight, surcharge: intakeRow.surcharge, formulaNote: intakeRow.formulaNote }
        : null);
    effectiveFreightByLot.set(lot.id, effectiveLclFreight({
      snapshotChannel,
      override: override == null
        ? null
        : { total: override.total, reason: override.reason, stamped: override.stamped },
      revGroupId: lot.revGroupId ?? null,
      revGroupOrder: lot.revGroupOrder ?? null,
      // SIL-1235 — the member's 0₫ citation names the LIVE Lô 1 (the same
      // ref the 'Ghép cùng Bill X' cell reads).
      revPrincipalRef: lot.revGroupId != null ? lclPrincipalRefs.get(lot.revGroupId) ?? null : null,
      cargoMode: lot.cargoMode,
    }));
  }

  // ── Lạch Huyện charge side + Group 4 + Group 5 + the receivable's
  // ops-charge side: ONE ops-rows read feeding everything. Scope = LIVE
  // money (CR-010.1 SIL-896): liveDebitOpsExpense + not-REJECTED — the same
  // law the summary/lot-payables/zone surfaces ride, so a registry-voided
  // twin (the vantai ×5 merge) can never be reborn as duplicate grid money.
  // The auto Cước/Phụ phí channel above reads freight snapshots, not ops
  // rows, so group 3's Lạch Huyện cell now agrees with zone-surcharge's
  // board value on voided lots too.
  const opsRows = await db.select({
    shipmentId: s.opsExpenseEntries.shipmentId,
    expenseTypeCode: s.opsExpenseEntries.expenseTypeCode,
    costGroup: s.opsExpenseEntries.costGroup,
    category: s.forwarderExpenseTypes.category,
    // SIL-896 r8 — the catalog name behind Tên phí: the advances-flow writer
    // leaves the entry's feeName null, the name lives here.
    typeName: s.forwarderExpenseTypes.name,
    amount: s.opsExpenseEntries.amount,
    charge: s.opsExpenseEntries.customerChargeAmount,
    feeName: s.opsExpenseEntries.feeName,
    invoiceNumber: s.opsExpenseEntries.invoiceNumber,
    isReceipt: s.opsExpenseEntries.isReceipt,
    receiptNumber: s.opsExpenseEntries.receiptNumber,
    // SIL-883 (3.1) — the duyệt axis: the OPS accounting-source link's
    // confirm stamp decides chờ duyệt (null) vs đã duyệt, and the entry's
    // own approval_status decides từ chối (REJECTED — the row vanishes).
    approvalStatus: s.opsExpenseEntries.approvalStatus,
    confirmedAt: s.expenseAccountingSources.confirmedAt,
    // SIL-1024 (K6.24) — giờ lưu của phí: the entry's save stamp rides the
    // wire so pending lines can render HH:MM for đối soát.
    createdAt: s.opsExpenseEntries.createdAt,
  }).from(s.opsExpenseEntries)
    .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
    .leftJoin(s.expenseAccountingSources, and(
      eq(s.expenseAccountingSources.sourceKind, 'OPS'),
      eq(s.expenseAccountingSources.sourceId, s.opsExpenseEntries.id),
    ))
    .where(and(
      inArray(s.opsExpenseEntries.shipmentId, lotIds),
      // CR-010.1 (SIL-896) — LIVE money only: the registry law every other
      // debit money surface rides (summary/detail/lot-payables/zone, via
      // live-debit-expense-scope). A VOIDED row or a registry-voided source
      // is dead money — the vantai ×5-twin merge left voided twins on the
      // books that used to be reborn here as 5 red CSHT lines and an
      // inflated Tổng TC, while /advances (registry-filtered) showed the
      // one real record. A REJECTED row is absent from this grid too
      // (SIL-882's "tự động gỡ" law — it used to leak into the Lạch Huyện
      // and ops-charge sums through the trailing accumulators).
      liveDebitOpsExpense(),
      ne(s.opsExpenseEntries.approvalStatus, 'REJECTED'),
    ));

  const chiHoRawByLot = new Map<number, RawChiHoFeeRow[]>();
  const noInvoiceRawByLot = new Map<number, Array<{ costGroup: string | null; charge: string | null; paid: string | null; feeName: string | null; pending: boolean; savedAt: string | null }>>();
  const opsChargeByLot = new Map<number, { known: boolean; total: number }>();
  // Lạch Huyện charge side (the board's thu seam — `amount` is the điều vận
  // cost, never billed on this grid).
  const zoneCode = ZONE_SURCHARGE_CODE;
  const zoneChargeByLot = new Map<number, number>();
  // SIL-883 (3.1)/(3.2) — per-lot count of saved fees awaiting Kế toán
  // duyệt; the grid renders the cells red and hard-blocks the money chain.
  const pendingFeeCountByLot = new Map<number, number>();
  for (const row of opsRows) {
    const lot = row.shipmentId;
    if (lot == null) continue;
    // The read's live scope (SIL-896) already dropped REJECTED/VOIDED rows,
    // so pending here is exactly "saved, live, not yet Kế-toán-approved".
    const pending = row.confirmedAt == null;
    // SIL-1024 (K6.24) — giờ lưu rides ONLY pending lines (approved fees
    // need no đối soát stamp; absence keeps the wire slim and the old
    // exact-shape fee tests meaningful).
    const savedAt = pending && row.createdAt != null ? row.createdAt.toISOString() : null;
    if (pending) pendingFeeCountByLot.set(lot, (pendingFeeCountByLot.get(lot) ?? 0) + 1);
    if (row.expenseTypeCode === zoneCode) {
      // Lạch Huyện charge side (the board's `lachHuyen` cell). SIL-1226 — a
      // PENDING zone fee bills nothing here: its un-negotiated charge 0 used
      // to read as a negotiated 0 (`charge != null`) and zeroed the cell, so
      // the config fallback never ran. It stays in the group-5 family below
      // until Kế toán duyệt; only an approved row bills the cell.
      if (zoneFeeBillsLachHuyenCells(row.confirmedAt) && row.charge != null) {
        zoneChargeByLot.set(lot, (zoneChargeByLot.get(lot) ?? 0) + toNumber(row.charge));
      }
      // SIL-1072 (K6.55) — a saved-but-unapproved zone fee must still be
      // VISIBLE: with no negotiated charge it enters no bucket (no
      // lachHuyen cell, no group-4/5 line) and only the invisible
      // pendingFeeCount knew it existed — kế toán saw an all-empty row for
      // a lot carrying a pending "Phí nâng/hạ theo vùng". Pending rows
      // also join the group-5 no-invoice family as a named red line (same
      // render as every other pending fee). PENDING ONLY — an approved
      // zone fee bills in the Lạch Huyện cell and never in group 5, and
      // the receivable law (debitMergeOpsChargeContribution) keeps
      // excluding zone rows, so this display bucket never moves Tổng TC.
      if (pending) {
        const bucket = noInvoiceRawByLot.get(lot) ?? [];
        bucket.push({
          costGroup: row.costGroup ?? null,
          charge: row.charge,
          paid: row.amount,
          feeName: debitMergeFeeNameOf({ feeName: row.feeName, typeName: row.typeName }),
          pending,
          savedAt,
        });
        noInvoiceRawByLot.set(lot, bucket);
      }
    } else if (row.costGroup != null && row.costGroup.startsWith('INVOICED_')) {
      // ONE record lands in ONE cluster: an INVOICED_* row bills in group 4
      // (bucketed by the catalog category below) and never in group 5; a
      // live OPS_* row bills in group 5 and never here (SIL-896 law).
      const bucket = chiHoRawByLot.get(lot) ?? [];
      bucket.push({
        category: row.category ?? null,
        charge: row.charge,
        paid: row.amount,
        feeName: debitMergeFeeNameOf({ feeName: row.feeName, typeName: row.typeName }),
        invoiceNumber: row.invoiceNumber,
        isReceipt: row.isReceipt,
        receiptNumber: row.receiptNumber,
        pending,
        savedAt,
      });
      chiHoRawByLot.set(lot, bucket);
    } else {
      const bucket = noInvoiceRawByLot.get(lot) ?? [];
      bucket.push({ costGroup: row.costGroup ?? null, charge: row.charge, paid: row.amount, feeName: debitMergeFeeNameOf({ feeName: row.feeName, typeName: row.typeName }), pending, savedAt });
      noInvoiceRawByLot.set(lot, bucket);
    }
    // Receivable's ops-charge side (card _56 + SIL-896 r8): the negotiated
    // customer charge, and for an UN-negotiated (null-charge) fee the
    // receivableForCost identity (charge ?? paid) — Tổng TC counts the same
    // money the fee cells show (QA round 8: the two pending GN fees'
    // 500.000₫ dropped out of Tổng TC exactly because no charge was entered).
    const contribution = opsChargeReceivableContribution(row);
    if (contribution != null) {
      const entry = opsChargeByLot.get(lot) ?? { known: false, total: 0 };
      entry.known = true;
      entry.total += contribution;
      opsChargeByLot.set(lot, entry);
    }
  }
  const chiHoByLot = new Map<number, DebitMergeChiHo>(
    [...chiHoRawByLot].map(([lot, rows]) => [lot, buildDebitMergeChiHo(rows)]),
  );
  const noInvoiceByLot = new Map<number, ReturnType<typeof buildDebitMergeNoInvoice>>(
    [...noInvoiceRawByLot].map(([lot, rows]) => [lot, buildDebitMergeNoInvoice(rows)]),
  );
  // K2.121: fall back to port_zone_surcharges config when a lot has no Ops
  // ZONE_SURCHARGE override row (matches accounting-debit-close).
  const portZoneConfigByLot = await resolveLotPortZoneConfigBatch(lotIds, db);
  for (const [lot, configAmount] of portZoneConfigByLot) {
    if (!zoneChargeByLot.has(lot)) zoneChargeByLot.set(lot, configAmount);
  }

  // ── Phát sinh cus + the receivable's revenue side: live trip expenses
  // (summary's stricter live scope — voided rows and OPS-projected rows out).
  const revenueRows = await db.select({
    shipmentId: s.trips.shipmentId,
    expenseType: s.tripExpenses.expenseType,
    buy: s.tripExpenses.buyAmount,
    sell: s.tripExpenses.sellAmount,
  }).from(s.tripExpenses)
    .innerJoin(s.trips, and(
      eq(s.trips.id, s.tripExpenses.tripId),
      // Match shipment-debit-summary's live + standalone scope: exclude voided
      // rows and OPS-projected trip_expenses (already counted in opsChargeByLot).
      // Fulfillment-NULL trips remain out of chốt totals.
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
      isNotNull(s.trips.fulfillmentId),
      liveDebitTripExpense(),
      standaloneDebitTripRevenue(),
    ));
  const revenueByLot = new Map<number, { hasRows: boolean; otherSell: number; derived: number }>();
  // SIL-1081 (K2.120 merge-grid limb) — Phát sinh (CUS) known ONLY from
  // OTHER-sell rows, the chot-debit board's exact law (its otherSellKnown
  // set): a lot with only derived-type revenue rows must read '—', never a
  // fabricated '0' carried by the any-row-known accumulator. The receivable
  // (debitMergeTongTcUnlocked) keeps its any-row law — only the CELL narrows.
  const otherSellKnownLots = new Set<number>();
  for (const row of revenueRows) {
    if (row.shipmentId == null) continue;
    const entry = revenueByLot.get(row.shipmentId) ?? { hasRows: true, otherSell: 0, derived: 0 };
    if (row.expenseType === 'OTHER') {
      entry.otherSell += toNumber(row.sell);
      otherSellKnownLots.add(row.shipmentId);
    }
    // SIL-1243 — the row's own customer charge governs (0 included); only a
    // row without a recorded charge falls back to the pass-at-cost recharge.
    else entry.derived += derivedTripReceivable(row);
    revenueByLot.set(row.shipmentId, entry);
  }

  // ── SIL-974 (K10.54 §10.8.6) — the ngoài-chốt trips per lot: fulfillment-
  // NULL work whose fees the board must SHOW (display-only section under the
  // grid) while EXCLUDING from every chốt total. Same scope + wire shape as
  // the per-lot debit-detail section (card 20260924_3): active trips only,
  // live expense rows, feeTotal drops negative rows.
  const unattachedTripRows = await db.select({
    shipmentId: s.trips.shipmentId,
    id: s.trips.id,
    code: s.trips.tripCode,
    departureDate: s.trips.departureDate,
    status: s.trips.status,
  }).from(s.trips)
    .where(and(
      inArray(s.trips.shipmentId, lotIds),
      ...activeTripConditions(),
      isNull(s.trips.fulfillmentId),
    ));
  const unattachedExpenseRows = unattachedTripRows.length === 0 ? [] : await db.select({
    tripId: s.tripExpenses.tripId,
    id: s.tripExpenses.id,
    expenseType: s.tripExpenses.expenseType,
    feeName: s.tripExpenses.feeName,
    buyAmount: s.tripExpenses.buyAmount,
    sellAmount: s.tripExpenses.sellAmount,
    note: s.tripExpenses.recoveryNote,
    invoiceNumber: s.tripExpenses.invoiceNumber,
    isReceipt: s.tripExpenses.isReceipt,
    receiptNumber: s.tripExpenses.receiptNumber,
  }).from(s.tripExpenses)
    .where(and(
      inArray(s.tripExpenses.tripId, unattachedTripRows.map((trip) => trip.id)),
      liveDebitTripExpense(),
    ));
  const unattachedByLot = new Map<number, ShipmentDebitDetail['unattachedTrips']>();
  // SIL-1016 — CR-011 §2.5.1/§10.6.8 display key per ngoài-chốt row: the lot's
  // Bill/Booking (house direction law, same as the board's Chứng từ cell) and
  // customer short name, so /debit-merge identifies the row instead of '—'.
  const lotById = new Map(lots.map((lot) => [lot.id, lot]));
  for (const trip of unattachedTripRows) {
    if (trip.shipmentId == null) continue;
    const identity = lotById.get(trip.shipmentId);
    const rows = unattachedExpenseRows.filter((row) => row.tripId === trip.id);
    const section: ShipmentDebitDetail['unattachedTrips'][number] = {
      tripId: trip.id,
      tripCode: trip.code,
      billOrBooking: identity
        ? billOrBookNumberFor(identity.tradeDirection, identity.blNumber, identity.bookingRef)
        : null,
      customerName: identity?.customerName ?? null,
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
    const lot = unattachedByLot.get(trip.shipmentId) ?? [];
    lot.push(section);
    unattachedByLot.set(trip.shipmentId, lot);
  }

  // ── FIN-04 (SIL-1364) — the Chọn Debit settlement facts: the dispatch
  // carrier identity + labels and the payable fallback. ONE derivation law
  // with the chốt-debit board and the settlement guard (lotCarrierKeys in
  // debit-settlement-shared): for a grouped lot the Gán-xe-nhóm saved group
  // ("phân bổ xe" fulfillment channel) is the vendor truth — that flow's
  // issued trips carry only the type and the money hook — and the trips
  // derive as always otherwise. These ride the wire FOR THE SETTLEMENT
  // DIALOG only (Nhà xe line, TRA payable, the same-carrier guard); the
  // merge grid still renders no giá vốn (SIL-776 REV2).
  const carrierTripRows = await db.select({
    shipmentId: s.trips.shipmentId,
    licensePlate: s.trucks.licensePlate,
    truckCarrierId: s.trucks.carrierId,
    externalEntityId: s.tripCarrierInfo.externalEntityId,
    externalEntityType: s.tripCarrierInfo.externalEntityType,
    externalPlate: s.tripCarrierInfo.externalPlateNumber,
    externalFreightCost: s.tripCarrierInfo.externalFreightCost,
  }).from(s.trips)
    .leftJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
    .leftJoin(s.tripCarrierInfo, eq(s.tripCarrierInfo.tripId, s.trips.id))
    .where(and(
      inArray(s.trips.shipmentId, lotIds),
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
    ));
  const carrierEntriesByLot = new Map<number, CarrierDerivationEntry[]>();
  const carrierNameIds = new Set<number>();
  const tripMoneyByLot = new Map<number, Array<{ externalFreightCost: string | null }>>();
  for (const row of carrierTripRows) {
    if (row.shipmentId == null) continue;
    const entries = carrierEntriesByLot.get(row.shipmentId) ?? [];
    entries.push({
      plate: row.truckCarrierId == null ? row.licensePlate : null,
      carrierId: row.truckCarrierId,
      externalId: row.externalEntityType === 'CUSTOMER' && row.externalEntityId != null ? row.externalEntityId : null,
      externalPlate: row.externalPlate,
    });
    carrierEntriesByLot.set(row.shipmentId, entries);
    if (row.truckCarrierId != null) carrierNameIds.add(row.truckCarrierId);
    if (row.externalEntityType === 'CUSTOMER' && row.externalEntityId != null) carrierNameIds.add(row.externalEntityId);
    const list = tripMoneyByLot.get(row.shipmentId) ?? [];
    list.push({ externalFreightCost: row.externalFreightCost });
    tripMoneyByLot.set(row.shipmentId, list);
  }
  const plannedCarrierRows = await db.select({
    shipmentId: s.shipmentFulfillments.shipmentId,
    carrierType: s.shipmentFulfillments.plannedCarrierType,
    externalCarrierId: s.shipmentFulfillments.plannedExternalCarrierId,
    plate: s.shipmentFulfillments.plannedVehiclePlateNumber,
    plannedCost: s.shipmentFulfillments.plannedCarrierCost,
  }).from(s.shipmentFulfillments)
    .where(and(
      inArray(s.shipmentFulfillments.shipmentId, lotIds),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .orderBy(asc(s.shipmentFulfillments.id));
  const plannedByLot = new Map<number, PlannedCarrierIdentity & { plate: string | null; plannedCost: string | null }>();
  // QA13-09 — the payable fallback scans ALL active fulfillments for the
  // first non-null planned cost (fulfillment-id order), same scan as the
  // chot-debit board.
  const plannedCostsByLot = new Map<number, Array<string | null>>();
  for (const row of plannedCarrierRows) {
    if (row.shipmentId == null) continue;
    const costs = plannedCostsByLot.get(row.shipmentId) ?? [];
    costs.push(row.plannedCost);
    plannedCostsByLot.set(row.shipmentId, costs);
    if (plannedByLot.has(row.shipmentId)) continue;
    plannedByLot.set(row.shipmentId, {
      carrierType: row.carrierType,
      externalCarrierId: row.externalCarrierId,
      plate: row.plate,
      plannedCost: row.plannedCost,
    });
    if (row.externalCarrierId != null) carrierNameIds.add(row.externalCarrierId);
  }
  const carrierNameRows = carrierNameIds.size > 0 ? await db.select({
    id: s.customers.id,
    name: operationalName(s.customers.shortName, s.customers.name),
  }).from(s.customers)
    .where(inArray(s.customers.id, [...carrierNameIds])) : [];
  const carrierNames = new Map(carrierNameRows.map((row) => [row.id, row.name]));
  const settlementFactsByLot = new Map<number, { carrierKeys: string[]; phanXe: string[]; carrierPayable: string | null }>();
  for (const lot of lots) {
    const entries = carrierEntriesByLot.get(lot.id) ?? [];
    const planned = plannedByLot.get(lot.id) ?? null;
    const carrierKeys = lotCarrierKeys(entries, planned, lot.costGroupId != null);
    // Labels — the chốt board's Phân xe law: a trip names its owning carrier
    // (trucks.carrier_id), an own-fleet trip names the fixed internal label,
    // an external-carrier trip names the customer-as-carrier; an LCL lot whose
    // trips yield no identity keeps its saved group's name (the FIN-04 case).
    const labels: string[] = [];
    for (const entry of entries) {
      const carrierName = entry.carrierId != null ? carrierNames.get(entry.carrierId) : null;
      if (carrierName) labels.push(carrierName);
      else if (entry.plate) labels.push(OWN_FLEET_CARRIER_LABEL);
      if (entry.externalId != null) {
        const name = carrierNames.get(entry.externalId);
        if (name) labels.push(name);
        else if (entry.externalPlate) labels.push(entry.externalPlate);
      }
    }
    if (lot.cargoMode === 'LCL' && labels.length === 0 && planned != null) {
      if (planned.carrierType === 'OWN') {
        labels.push(OWN_FLEET_CARRIER_LABEL);
      } else if (planned.externalCarrierId != null) {
        const name = carrierNames.get(planned.externalCarrierId);
        if (name) labels.push(name);
        else if (planned.plate) labels.push(planned.plate);
      } else if (planned.plate) {
        labels.push(planned.plate);
      }
    }
    // The payable fallback — QA13-09, the chốt board's Phải trả law, ONE
    // shared derivation with the board (deriveDebitCarrierPayableCell): the
    // trips' KNOWN vendor-money rows sum, else the saved group (Lô 1 = the
    // group's Cước trả ĐVVC manual else the mirrored plan cost, members 0₫ —
    // the group pays the vendor once). Unknown stays null — never a
    // fabricated 0₫.
    const payable = deriveDebitCarrierPayableCell({
      trips: tripMoneyByLot.get(lot.id) ?? [],
      costGroupId: lot.costGroupId,
      costGroupOrder: lot.costGroupOrder,
      costGroupFreightManual: lot.costGroupFreightManual,
      plannedCosts: plannedCostsByLot.get(lot.id) ?? [],
    });
    settlementFactsByLot.set(lot.id, {
      carrierKeys,
      phanXe: [...new Set(labels)],
      carrierPayable: payable.value,
    });
  }

  // ── PS thực tế (the receivable's container-side component).
  const psRows = await db.select({
    shipmentId: s.shipmentContainers.shipmentId,
    total: sql<string>`coalesce(sum(${s.shipmentContainers.psActualAmount}), 0)::text`,
    known: sql<number>`count(${s.shipmentContainers.psActualAmount})::int`,
  }).from(s.shipmentContainers)
    .where(inArray(s.shipmentContainers.shipmentId, lotIds))
    .groupBy(s.shipmentContainers.shipmentId);
  const psByLot = new Map(psRows.map((row) => [row.shipmentId, { known: row.known > 0, total: toNumber(row.total) }]));

  // ── KIỂM SOÁT: the ACTIVE cost lock drives lockStatus + the frozen
  // receivable snapshot (card _19 law, byte-for-byte with the summary).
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

  // ── Kế toán's per-cell rate overrides (SIL-805): the merge grid shows the
  // SAME merged cells as the chot-debit board. SIL-864 — overrides are per
  // (lot, container); this LOT-level grid reads the BASELINE rows
  // (shipment_container_id NULL) — exactly the board's top-level cells — so
  // a container-scoped edit never bleeds into the lot view, and legacy
  // one-row-per-lot data reads unchanged.
  const rateOverrideRows = await db.select()
    .from(s.shipmentDebitRateOverrides)
    .where(and(
      inArray(s.shipmentDebitRateOverrides.shipmentId, lotIds),
      isNull(s.shipmentDebitRateOverrides.shipmentContainerId),
    ));
  const rateOverrideByLot = new Map(rateOverrideRows.map((row) => [row.shipmentId, row] as const));

  const frozenNumber = (snapshot: unknown, key: string): number | null => {
    if (snapshot == null || typeof snapshot !== 'object') return null;
    const value = (snapshot as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value !== '' && Number.isFinite(Number(value))) return Number(value);
    return null;
  };
  // SIL-855 — the accountant's lot-level SIL-805 cước-thu cell override as a
  // number; null when the cell carries no numeric override.
  const cuocThuOverrideValue = (raw: string | null | undefined): number | null => {
    if (raw == null || raw === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };

  // CR-011.2 Q6 — the lot's live KẸP pair code for the board's "Cặp #N"
  // chip + the exact mã-cặp filter: both legs of an ACTIVE pair stamp the
  // same trips.active_trip_pair_id; a lot with no live pair stays null.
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

  const items: DebitMergeItem[] = lots.map((lot) => {
    const effectiveFreight = effectiveFreightByLot.get(lot.id) ?? { value: null, reason: null };
    // SIL-1235 (KB Ch.9 §9.6) — the REV merge member's read-time zero law:
    // a lô phụ (revGroupOrder > 1) reads 0₫ in the CƯỚC PHẢI THU money
    // cells no matter what a stale SIL-805 cell override or pre-law
    // snapshot holds — Lô 1 carries 100% of the customer revenue. Lô 1 and
    // ungrouped lots keep today's numbers byte-for-byte.
    const isRevMergeMember = lot.revGroupId != null && (lot.revGroupOrder ?? 1) > 1;
    // SIL-855 QA 23/11 (round 5 posted half its money) — Tổng TC reads the
    // SAME merged Cước thu cell the boards bill: the SIL-805 cell override
    // rides ahead of the auto channel, with applyDebitRateOverridesToCells'
    // 24/10 zero law (non-zero prices; typed 0 arms only a computed channel
    // zero) — so entering cước always syncs control.tongTc with doanh thu
    // (QA round 5: revenue full 3.952.000 ₫ while control.tongTc stayed null).
    // A merge member's stale cuoc-thu override never prices the member
    // (SIL-1235) — its cells read the law's 0₫ below.
    const cuocThuCellOverride = isRevMergeMember
      ? null
      : cuocThuOverrideValue(rateOverrideByLot.get(lot.id)?.cuocThu);
    const freightAuto = cuocThuCellOverride != null && (cuocThuCellOverride !== 0 || effectiveFreight.value != null)
      ? cuocThuCellOverride
      : effectiveFreight.value;
    const psAuto = psAutoByLot.get(lot.id);
    const revenue = revenueByLot.get(lot.id);
    const ps = psByLot.get(lot.id);
    const lock = lockedByLot.get(lot.id);
    const cells = applyDebitRateOverridesToCells({
      cuocThu: freightAuto != null ? String(freightAuto) : null, cuocThuKnown: freightAuto != null,
      lachHuyen: zoneChargeByLot.has(lot.id) ? String(zoneChargeByLot.get(lot.id)!) : null,
      lachHuyenKnown: zoneChargeByLot.has(lot.id),
      phuPs: psAuto != null ? String(psAuto) : null, phuPsKnown: psAuto != null,
      phatSinhCus: revenue != null ? String(revenue.otherSell) : null, phatSinhCusKnown: revenue != null,
      // The merge grid carries no trả-ĐV side — giá vốn stays off the wire
      // (SIL-776 REV2); the overrides table still merges without it.
      cuocTraDv: null, cuocTraDvKnown: false,
      lachHuyenDv: null, lachHuyenDvKnown: false,
      phatSinhDv: null, phatSinhDvKnown: false,
      phiRu: null,
    }, rateOverrideByLot.get(lot.id));
    // SIL-1235 — read-time enforcement AFTER the override merge: a stale
    // override row (cuocThu/phuPs) or stale derived channel can never print
    // money on a lô phụ. Lạch Huyện / Phát sinh (CUS) cells keep today's
    // reading — the law zeroes the CƯỚC/PHỤ PHÍ/TỔNG receivable face.
    if (isRevMergeMember) {
      cells.thu = { ...cells.thu, cuocThu: '0', phuPs: '0', tongThu: '0' };
    }

    // Tổng TC — the summary's receivable law (determination → freeze gate →
    // display gate). Locked lots read their own frozen snapshot; an unlocked
    // merge member reads the law's 0₫ (its whole receivable face is 0 —
    // Lô 1 carries 100%).
    const receivableSplit = lock != null
      ? {
        freight: frozenNumber(lock.snapshot, 'freightAuto'),
        fuelSurcharge: frozenNumber(lock.snapshot, 'fuelSurcharge'),
        approvedCost: frozenNumber(lock.snapshot, 'approvedCost'),
        total: frozenNumber(lock.snapshot, 'receivableTotal'),
      }
      : isRevMergeMember
        ? { freight: 0, fuelSurcharge: 0, approvedCost: 0, total: 0 }
        : debitMergeReceivableSplit({
          revenue,
          freightAuto,
          psKnownTotal: ps?.known ? ps.total : null,
          opsChargeKnownTotal: opsChargeByLot.get(lot.id)?.known ? opsChargeByLot.get(lot.id)!.total : null,
          psAutoKnownTotal: psAuto != null ? psAuto : null,
          zoneChargeKnownTotal: zoneChargeByLot.has(lot.id) ? zoneChargeByLot.get(lot.id)! : null,
        });
    let tongTc = receivableSplit.total;
    tongTc = receivableDisplayValue({
      value: tongTc,
      freightKnown: receivableCellFreightKnown({
        locked: lock != null,
        frozenFreight: lock != null ? frozenNumber(lock.snapshot, 'freightAuto') : null,
        liveFreight: freightAuto,
      }),
      merged: lot.revGroupId != null,
    });

    const noInvoice = noInvoiceByLot.get(lot.id) ?? {
      gnFee: null, gnPaid: null, psFee: null, psPaid: null,
      gnFeePending: false, gnPaidPending: false, psFeePending: false, psPaidPending: false, fees: [],
    };
    const settlementFacts = settlementFactsByLot.get(lot.id)
      ?? { carrierKeys: [] as string[], phanXe: [] as string[], carrierPayable: null as string | null };
    return {
      shipmentId: lot.id,
      code: lot.code,
      customerId: lot.customerId ?? null,
      customerName: lot.customerName,
      factoryName: lot.factoryName ?? null,
      routeName: lot.routeName ?? null,
      deliveryDate: lot.deliveryDate ?? null,
      billOrBookNumber: billOrBookNumberFor(lot.tradeDirection, lot.blNumber, lot.bookingRef),
      creatorName: lot.creatorName ?? null,
      creatorCode: lot.creatorCode ?? null,
      // CR-011.2 Q6 — the live KẸP pair code behind "Cặp #N".
      pairId: pairIdByLot.get(lot.id) ?? null,
      containers: containersByLot.get(lot.id) ?? [],
      revenue: {
        cuoc: cells.thu.cuocThu,
        cuocReason: effectiveFreight.reason,
        lachHuyen: cells.thu.lachHuyen,
        phuPhi: cells.thu.phuPs,
        // SIL-1081 — known only when the lot owns OTHER-sell rows (the
        // board's phatSinhCus law); otherwise null — never a fabricated '0'.
        phatSinh: otherSellKnownLots.has(lot.id) ? String(revenue?.otherSell ?? 0) : null,
        tong: cells.thu.tongThu,
      },
      chiHo: chiHoByLot.get(lot.id) ?? { csht: [], lift: [], drop: [], other: [] },
      noInvoice: {
        gnFee: noInvoice.gnFee == null ? null : String(noInvoice.gnFee),
        gnPaid: noInvoice.gnPaid == null ? null : String(noInvoice.gnPaid),
        psFee: noInvoice.psFee == null ? null : String(noInvoice.psFee),
        psPaid: noInvoice.psPaid == null ? null : String(noInvoice.psPaid),
        gnFeePending: noInvoice.gnFeePending,
        gnPaidPending: noInvoice.gnPaidPending,
        psFeePending: noInvoice.psFeePending,
        psPaidPending: noInvoice.psPaidPending,
        fees: noInvoice.fees.map((fee) => ({ name: fee.name, amount: String(fee.amount), side: fee.side, pending: fee.pending, savedAt: fee.savedAt })),
      },
      control: {
        tongTc: tongTc == null ? null : String(tongTc),
        // SIL-1404 — the receivable's own money lines (cước gốc / phụ phí
        // dầu / chi phí đã duyệt) for the cost-lock freeze to snapshot: the
        // fuel is its own line and the approved cost never folds it in. A
        // locked lot reads its frozen lines (the same frozen law as tongTc).
        receivableSplit,
        lockStatus: (lock != null ? 'LOCKED' : 'OPEN') as 'LOCKED' | 'OPEN',
        lockedAt: lock?.lockedAt.toISOString() ?? null,
        pendingFeeCount: pendingFeeCountByLot.get(lot.id) ?? 0,
      },
      cargoMode: (lot.cargoMode ?? null) as 'FCL' | 'LCL' | null,
      revGroupId: lot.revGroupId,
      revGroupOrder: lot.revGroupOrder,
      // SIL-1142 — the cost-group identity the surface's Tách nhóm entry
      // keys on (the chot-debit strip's same law: ghép TRẢ ĐV names only
      // costGroupId; revGroupId is null on those rows).
      costGroupId: lot.costGroupId,
      carrierKeys: settlementFacts.carrierKeys,
      phanXe: settlementFacts.phanXe,
      carrierPayable: settlementFacts.carrierPayable,
      lclParams: debitMergeLclParams(lot, lclClassCodes, lclPrincipalRefs),
      unattachedTrips: unattachedByLot.get(lot.id) ?? [],
    };
  });
  return { items, total: items.length };
}
