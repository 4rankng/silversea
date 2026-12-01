// Quotation service (card 20260922_66) — CRUD for the per-customer quotation
// frame + live-view grid assembly. Reuses the QA-passed pricing engine per
// container pair (no second engine — card ban): the engine is invoked with
// the base class code; the LIGHT column uses its freight/liters/surcharge and
// the HEAVY column derives the surcharge-only line (its Giá cos is missing
// data per operator ruling 2, never light-fallback).

import { and, desc, eq, inArray, isNull, lte, ne } from 'drizzle-orm';
import { db } from '../db';
import * as s from '../db/schema';
import { operationalName } from '../db/master-data-name';
import { ApiError } from '../errors';
import {
  QUOTATION_GRID_COLUMNS,
  defaultFeeRouting,
  identityLabels,
  quotationBaseClassCode,
} from '@tingting/shared';
import type {
  QuotationCellData, QuotationCellView, QuotationCreateData, QuotationUpdateData, QuotationView,
  QuotationFeeData, QuotationFeeView,
} from '@tingting/shared';
import type { ResolvedFreightRate } from './freight-pricing-engine.service';
import { resolveFreightRate } from './freight-pricing-engine.service';
import { partitionTablePricingLane, pickTablePricingRow } from './pricing-table-selection';
import { resolveFreightRateWithManualFallback } from './freight-rate-snapshot-lifecycle.service';
import type { Tx } from './trip-shared';

type DbOrTx = typeof db | Tx;

async function assertCustomerExists(customerId: number, ex: DbOrTx): Promise<void> {
  const [row] = await ex.select({ id: s.customers.id }).from(s.customers)
    .where(and(eq(s.customers.id, customerId), isNull(s.customers.deletedAt)))
    .limit(1);
  if (!row) throw new ApiError(400, 'Khách hàng không tồn tại');
}

async function resolveClassIds(codes: string[], ex: DbOrTx): Promise<Map<string, number>> {
  if (codes.length === 0) return new Map();
  const rows = await ex.select({ id: s.vehicleSizeClasses.id, code: s.vehicleSizeClasses.code })
    .from(s.vehicleSizeClasses)
    .where(inArray(s.vehicleSizeClasses.code, codes));
  const byCode = new Map(rows.map((r) => [r.code, r.id]));
  const unknown = codes.filter((c) => !byCode.has(c));
  if (unknown.length > 0) throw new ApiError(400, `Hạng xe không tồn tại: ${unknown.join(', ')}`);
  return byCode;
}

async function writeCells(quotationId: number, cells: QuotationCellData[], ex: DbOrTx): Promise<void> {
  if (cells.length === 0) return;
  const codes = [...new Set(cells.map((c) => c.vehicleSizeClassCode))];
  const classIdByCode = await resolveClassIds(codes, ex);
  await ex.insert(s.quotationCells).values(cells.map((c) => ({
    quotationId,
    routeId: c.routeId,
    vehicleSizeClassId: classIdByCode.get(c.vehicleSizeClassCode)!,
    heSo: String(c.heSo ?? 1),
  })));
}

/** Card _64: persist the Chi-phí-khác catalog (replace-all with the cells). */
async function writeFees(quotationId: number, fees: QuotationFeeData[], ex: DbOrTx): Promise<void> {
  if (fees.length === 0) return;
  await ex.insert(s.quotationFees).values(fees.map((fee, index) => ({
    quotationId,
    feeName: fee.feeName,
    subType: fee.subType ?? null,
    defaultAmount: fee.defaultAmount == null ? null : String(fee.defaultAmount),
    routing: fee.routing ?? defaultFeeRouting(fee.feeName),
    note: fee.note ?? null,
    sortOrder: fee.sortOrder ?? index,
  })));
}

/** Card _64: the _57 importer's catalog seam — replace-all on commit. */
export async function upsertQuotationFees(
  quotationId: number,
  fees: QuotationFeeData[],
  ex: DbOrTx = db,
): Promise<void> {
  const [frame] = await ex.select({ id: s.quotations.id }).from(s.quotations)
    .where(and(eq(s.quotations.id, quotationId), isNull(s.quotations.deletedAt)))
    .limit(1);
  if (!frame) throw new ApiError(404, 'Không tìm thấy báo giá');
  await ex.delete(s.quotationFees).where(eq(s.quotationFees.quotationId, quotationId));
  await writeFees(quotationId, fees, ex);
}

/**
 * KB Ch.5 §5.1.5 (K5.6, SIL-1070) — a new frame for a customer inherits the
 * customer's previous frame's "Chi phí khác" catalog VERBATIM: fee name,
 * sub type, default amount, dedicated-column routing, note and order. The
 * config page edits the copy afterwards (replace-all via updateQuotation).
 * The xlsx import carries the same law (ruling (ii) INHERIT, card _57
 * follow-up): a payload-carried catalog supersedes inheritance; a
 * first-ever frame (no prior frame) stays fee-less until configured. The
 * prior frame is the customer's newest not-deleted one (Ngày hiệu lực, then
 * id); soft-deleted fee rows of that frame do not carry over — the new
 * frame inherits the catalog the prior frame actually shows.
 * Returns the number of copied rows.
 */
export async function inheritPriorFrameFees(
  customerId: number,
  newQuotationId: number,
  ex: DbOrTx,
): Promise<number> {
  const [priorFrame] = await ex.select({ id: s.quotations.id })
    .from(s.quotations)
    .where(and(
      eq(s.quotations.customerId, customerId),
      ne(s.quotations.id, newQuotationId),
      isNull(s.quotations.deletedAt),
    ))
    // Same selection law as listQuotations' isActiveFrame: newest effective
    // date, and updatedAt breaks same-day ties toward the frame a re-import
    // or manual edit just refreshed (never the bare higher id of a stray).
    .orderBy(desc(s.quotations.effectiveDate), desc(s.quotations.updatedAt))
    .limit(1);
  if (!priorFrame) return 0;
  const priorFees = await ex.select({
    feeName: s.quotationFees.feeName,
    subType: s.quotationFees.subType,
    defaultAmount: s.quotationFees.defaultAmount,
    routing: s.quotationFees.routing,
    note: s.quotationFees.note,
    sortOrder: s.quotationFees.sortOrder,
  })
    .from(s.quotationFees)
    .where(and(
      eq(s.quotationFees.quotationId, priorFrame.id),
      isNull(s.quotationFees.deletedAt),
    ));
  if (priorFees.length === 0) return 0;
  await ex.insert(s.quotationFees).values(priorFees.map((fee) => ({
    quotationId: newQuotationId,
    ...fee,
  })));
  return priorFees.length;
}

/** Card _64: fee rows for the view (not deleted, catalog order). */
async function loadFees(quotationId: number, ex: DbOrTx = db): Promise<QuotationFeeView[]> {
  const rows = await ex.select({
    id: s.quotationFees.id,
    feeName: s.quotationFees.feeName,
    subType: s.quotationFees.subType,
    defaultAmount: s.quotationFees.defaultAmount,
    routing: s.quotationFees.routing,
    note: s.quotationFees.note,
    sortOrder: s.quotationFees.sortOrder,
  }).from(s.quotationFees)
    .where(and(eq(s.quotationFees.quotationId, quotationId), isNull(s.quotationFees.deletedAt)))
    .orderBy(s.quotationFees.sortOrder, s.quotationFees.id);
  return rows.map((row) => ({
    id: row.id,
    feeName: row.feeName,
    subType: row.subType,
    defaultAmount: row.defaultAmount == null ? null : Number(row.defaultAmount),
    routing: row.routing as QuotationFeeView['routing'],
    note: row.note,
    sortOrder: row.sortOrder,
  }));
}

export async function createQuotation(
  input: QuotationCreateData,
  ex: DbOrTx = db,
): Promise<{ id: number }> {
  await assertCustomerExists(input.customerId, ex);
  const [row] = await ex.insert(s.quotations).values({
    customerId: input.customerId,
    templateName: input.templateName,
    effectiveDate: input.effectiveDate,
    // SIL-1038 (K5.11) — fallback = mức làm tròn của KB, không phải NONE.
    surchargeRoundingMode: input.surchargeRoundingMode ?? 'TEN_THOUSAND',
    fuelPriceLagDays: input.fuelPriceLagDays ?? 1,
    note: input.note ?? null,
  }).returning({ id: s.quotations.id });
  await writeCells(row.id, input.cells ?? [], ex);
  if (input.fees.length > 0) {
    await writeFees(row.id, input.fees, ex);
  } else {
    // KB K5.6 (SIL-1070): an empty payload catalog inherits the customer's
    // previous frame's Chi-phí-khác lines verbatim — a manual "Tạo báo giá"
    // frame never opens fee-less when the customer already has one.
    await inheritPriorFrameFees(input.customerId, row.id, ex);
  }
  return { id: row.id };
}

export async function updateQuotation(
  quotationId: number,
  input: QuotationUpdateData,
  ex: DbOrTx = db,
): Promise<void> {
  const [frame] = await ex.select({ id: s.quotations.id }).from(s.quotations)
    .where(and(eq(s.quotations.id, quotationId), isNull(s.quotations.deletedAt)))
    .limit(1);
  if (!frame) throw new ApiError(404, 'Không tìm thấy báo giá');
  await ex.update(s.quotations).set({
    templateName: input.templateName,
    effectiveDate: input.effectiveDate,
    surchargeRoundingMode: input.surchargeRoundingMode ?? 'TEN_THOUSAND',
    fuelPriceLagDays: input.fuelPriceLagDays ?? 1,
    note: input.note ?? null,
    updatedAt: new Date(),
  }).where(eq(s.quotations.id, quotationId));
  // Replace-all cell semantics (sparse overrides; absent = hệ số 1).
  await ex.delete(s.quotationCells).where(eq(s.quotationCells.quotationId, quotationId));
  await writeCells(quotationId, input.cells ?? [], ex);
  // Replace-all fee-catalog semantics (card _64): the frame payload carries
  // the whole Chi-phí-khác list.
  await ex.delete(s.quotationFees).where(eq(s.quotationFees.quotationId, quotationId));
  await writeFees(quotationId, input.fees ?? [], ex);
}

export async function deleteQuotation(quotationId: number, ex: DbOrTx = db): Promise<void> {
  await ex.update(s.quotations).set({ deletedAt: new Date() })
    .where(and(eq(s.quotations.id, quotationId), isNull(s.quotations.deletedAt)));
}

// ─── Read side: live-view grid ──────────────────────────────────────────────
// Routes = the customer's freight_rate_terms routes at the quotation's
// effective date (the live ref itself); cells resolve through the QA-passed
// engine at the BASE class code of each grid column.

type EngineCell = QuotationCellView;

type CellColumn = {
  routeId: number; routeName: string; vehicleSizeClassCode: string; heSo: number;
  baseFuelPrice: number; fuelLagDays: number;
};

function cellFromEngine(rate: ResolvedFreightRate, col: CellColumn): EngineCell {
  // SIL-1039 (K5.18) — cột hạng nặng KHÔNG còn bị ép thiếu giá: ô có giá của
  // chính mình thì hiện giá đó; ô trống được buildGrid kế thừa giá hạng nhẹ
  // kèm nhãn. missing = thiếu giá thật sự (engine MANUAL).
  const missing = rate.source === 'MANUAL';
  const giaCos = !missing ? rate.freight : null;
  const liters = missing ? null : rate.liters;
  // Card 20260922_59: the ENGINE applies the cell factor (resolveCellHeSo →
  // Math.round(engine surcharge × heSo)) — rate.surcharge arrives already
  // scaled, so the grid must NOT multiply again (double-application guard).
  const surcharge = missing ? null : rate.surcharge;
  // Card 20260922_60: pre-rounding raw rides the engine result (== surcharge
  // when the customer's rounding mode is NONE).
  const surchargeRaw = missing ? null : (rate.surchargeRaw ?? rate.surcharge);
  return {
    routeId: col.routeId,
    routeName: col.routeName,
    vehicleSizeClassCode: col.vehicleSizeClassCode,
    heSo: col.heSo,
    giaCos,
    missingPrice: missing,
    liters,
    surcharge,
    surchargeRaw,
    total: giaCos == null ? null : giaCos + (surcharge ?? 0),
    baseFuelPrice: col.baseFuelPrice,
    fuelLagDays: col.fuelLagDays,
    formula: rate.formula,
  };
}

function missingCell(col: CellColumn, hint: string | null, litersFallback: number | null): EngineCell {
  return {
    routeId: col.routeId,
    routeName: col.routeName,
    vehicleSizeClassCode: col.vehicleSizeClassCode,
    heSo: col.heSo,
    giaCos: null,
    missingPrice: true,
    liters: litersFallback,
    surcharge: null,
    surchargeRaw: null,
    total: null,
    baseFuelPrice: col.baseFuelPrice,
    fuelLagDays: col.fuelLagDays,
    formula: hint ?? (litersFallback != null
      ? `Giá cos chưa có — ${litersFallback} lít/chuyến suy ra từ km × định mức (ruling 2: không tự điền giá)`
      : null),
    };
}

async function buildGrid(
  quotationId: number,
  customerId: number,
  effectiveDate: string,
): Promise<QuotationCellView[]> {
  // Hệ số overrides the quotation actually owns (sparse rows).
  const overrideRows = await db.select({
    routeId: s.quotationCells.routeId,
    code: s.vehicleSizeClasses.code,
    heSo: s.quotationCells.heSo,
  }).from(s.quotationCells)
    .innerJoin(s.vehicleSizeClasses, eq(s.vehicleSizeClasses.id, s.quotationCells.vehicleSizeClassId))
    .where(eq(s.quotationCells.quotationId, quotationId));
  const heSoByKey = new Map(overrideRows.map((r) => [`${r.routeId}:${r.code}`, Number(r.heSo)]));

  // QA R32: lag displayed per route strip = the FRAME's lag — the value the
  // engine prefers when this frame is effective (BaoGia.md §2). Terms lag
  // stays the engine fallback for frame-less customers.
  const [frameRow] = await db.select({ fuelPriceLagDays: s.quotations.fuelPriceLagDays })
    .from(s.quotations).where(eq(s.quotations.id, quotationId)).limit(1);
  const frameLagDays = frameRow != null ? Number(frameRow.fuelPriceLagDays) : null;

  // Route sections = the customer's terms rows at the effective date.
  const termRows = await db.select({
    routeId: s.freightRateTerms.routeId,
    routeName: s.routes.name,
    routeShortName: s.routes.shortName,
    routeCode: s.routes.code,
    baseFuelPrice: s.freightRateTerms.baseFuelPrice,
    fuelLagDays: s.freightRateTerms.fuelLagDays,
    billingKmOneWay: s.freightRateTerms.billingKmOneWay,
    billingKmMultiplier: s.freightRateTerms.billingKmMultiplier,
  }).from(s.freightRateTerms)
    .innerJoin(s.routes, eq(s.routes.id, s.freightRateTerms.routeId))
    .where(and(
      eq(s.freightRateTerms.customerId, customerId),
      lte(s.freightRateTerms.effectiveDate, effectiveDate),
      isNull(s.freightRateTerms.deletedAt),
    ))
    .orderBy(desc(s.freightRateTerms.effectiveDate));
  const seen = new Set<number>();
  const routes: typeof termRows = [];
  for (const row of termRows) {
    if (seen.has(row.routeId)) continue;
    seen.add(row.routeId);
    routes.push(row);
  }
  // SIL-1511 — the grid names each route under the SAME identity label law
  // as the tariff pickers (operationalName + same-name disambiguation), so
  // 'KCN ĐÔNG VĂN, HÀ NAM' reads identically in picker and grid.
  const routeLabels = identityLabels(routes.map((row) => ({
    id: row.routeId, name: row.routeName, shortName: row.routeShortName, code: row.routeCode,
  })));

  const BASE_CODES = [...new Set(QUOTATION_GRID_COLUMNS.map((c) => quotationBaseClassCode(c.vehicleSizeClassCode)))];
  const cells: QuotationCellView[] = [];
  for (const route of routes) {
    // Liters derivation (pure card formula, price-independent): the liters
    // row of Mẫu 1 stays complete even where Giá cos is missing.
    const billedKm = Number(route.billingKmOneWay) * Number(route.billingKmMultiplier);
    const normRows = await db.select({
      code: s.vehicleSizeClasses.code,
      litersPerKm: s.fuelConsumptionNorms.litersPerKm,
    }).from(s.fuelConsumptionNorms)
      .innerJoin(s.vehicleSizeClasses, eq(s.vehicleSizeClasses.id, s.fuelConsumptionNorms.vehicleSizeClassId))
      .where(and(
        inArray(s.vehicleSizeClasses.code, BASE_CODES),
        lte(s.fuelConsumptionNorms.effectiveDate, effectiveDate),
        isNull(s.fuelConsumptionNorms.deletedAt),
      ))
      .orderBy(desc(s.fuelConsumptionNorms.effectiveDate));
    const lpkByCode = new Map<string, number>();
    for (const row of normRows) {
      if (!lpkByCode.has(row.code)) lpkByCode.set(row.code, Number(row.litersPerKm));
    }
    // SIL-1039 — one engine resolve per grid column per route; split columns
    // price-select their own class (card _58 chain falls back to the base).
    const rateByCode = new Map<string, ResolvedFreightRate | null>();
    // SIL-1039 (K5.18) — own-price probe per split column via the SIL-676
    // pure law, exact bucket only (a heavy cell with its own keyed row shows
    // that price; a blank one inherits the light twin's Giá cos + nhãn).
    const laneRows = await db.select({
      id: s.pricingTables.id,
      effectiveDate: s.pricingTables.effectiveDate,
      rateKey: s.pricingTables.rateKey,
      containerTypeId: s.pricingTables.containerTypeId,
      price: s.pricingTables.price,
    }).from(s.pricingTables)
      .where(and(
        eq(s.pricingTables.customerId, customerId),
        eq(s.pricingTables.routeId, route.routeId),
        lte(s.pricingTables.effectiveDate, effectiveDate),
        isNull(s.pricingTables.deletedAt),
      ));
    const hasOwnPrice = (code: string): boolean =>
      pickTablePricingRow(partitionTablePricingLane(laneRows, null, code), {
        containerTypeId: null,
        pricingRateKey: code,
      }).row != null;

    for (const column of QUOTATION_GRID_COLUMNS) {
      const code = column.vehicleSizeClassCode;
      const heSo = heSoByKey.get(`${route.routeId}:${code}`) ?? 1;
      const col = {
        routeId: route.routeId,
        routeName: routeLabels.get(route.routeId) ?? route.routeName,
        vehicleSizeClassCode: code,
        heSo,
        baseFuelPrice: Number(route.baseFuelPrice),
        fuelLagDays: frameLagDays ?? Number(route.fuelLagDays ?? 0),
      };
      const base = quotationBaseClassCode(code);
      const isHeavy = code.endsWith('.HEAVY');
      let rate = rateByCode.get(code);
      if (rate === undefined) {
        try {
          rate = await resolveFreightRate({
            customerId,
            routeId: route.routeId,
            vehicleSizeClassCode: base,
            // Split columns price-select their own class first and inherit
            // the base row via the engine's card-_58 chain when blank.
            ...(base !== code ? { priceVehicleSizeClassCode: code } : {}),
            transportDate: effectiveDate,
          });
        } catch {
          rate = null;
        }
        rateByCode.set(code, rate);
      }
      const lpk = lpkByCode.get(base);
      let cell: EngineCell = rate == null || rate.source === 'MANUAL'
        ? missingCell(col, rate?.formula ?? null, lpk != null ? billedKm * lpk : null)
        : cellFromEngine(rate, col);
      // K5.18: thiếu giá hạng nặng thì KHÔNG chặn — kế thừa giá hạng nhẹ và
      // gắn nhãn "kế thừa hạng nhẹ / giá tạm"; thiếu trọng tải mới là chặn.
      if (isHeavy && !hasOwnPrice(code)) {
        const lightCode = `${base}.LIGHT`;
        const lightCell = cells.find(
          (c) => c.routeId === route.routeId && c.vehicleSizeClassCode === lightCode,
        );
        const inherited = lightCell?.giaCos ?? null;
        cell = {
          ...cell,
          giaCos: inherited,
          giaCosInherited: inherited != null,
          missingPrice: inherited == null,
          total: inherited == null ? null : inherited + (cell.surcharge ?? 0),
          formula: inherited != null
            ? `Giá cos kế thừa giá hạng nhẹ (${lightCode}) — 'kế thừa hạng nhẹ / giá tạm' (K5.18)`
            : cell.formula,
        };
      }
      cells.push(cell);
    }
  }
  return cells;
}

export async function getQuotation(quotationId: number): Promise<QuotationView> {
  const [frame] = await db.select({
    id: s.quotations.id,
    customerId: s.quotations.customerId,
    customerName: s.customers.name,
    templateName: s.quotations.templateName,
    effectiveDate: s.quotations.effectiveDate,
    surchargeRoundingMode: s.quotations.surchargeRoundingMode,
    fuelPriceLagDays: s.quotations.fuelPriceLagDays,
    note: s.quotations.note,
  }).from(s.quotations)
    .innerJoin(s.customers, eq(s.customers.id, s.quotations.customerId))
    .where(and(eq(s.quotations.id, quotationId), isNull(s.quotations.deletedAt)))
    .limit(1);
  if (!frame) throw new ApiError(404, 'Không tìm thấy báo giá');
  const grid = await buildGrid(quotationId, frame.customerId, frame.effectiveDate);
  const fees = await loadFees(quotationId);
  return {
    ...frame,
    surchargeRoundingMode: frame.surchargeRoundingMode as QuotationView['surchargeRoundingMode'],
    fuelPriceLagDays: Number(frame.fuelPriceLagDays),
    cells: grid,
    fees,
  };
}

export async function listQuotations(): Promise<QuotationView[]> {
  const rows = await db.select({
    id: s.quotations.id,
    customerId: s.quotations.customerId,
    customerName: s.customers.name,
    templateName: s.quotations.templateName,
    effectiveDate: s.quotations.effectiveDate,
    surchargeRoundingMode: s.quotations.surchargeRoundingMode,
    fuelPriceLagDays: s.quotations.fuelPriceLagDays,
    note: s.quotations.note,
    updatedAt: s.quotations.updatedAt,
  }).from(s.quotations)
    .innerJoin(s.customers, eq(s.customers.id, s.quotations.customerId))
    .where(isNull(s.quotations.deletedAt))
    .orderBy(desc(s.quotations.createdAt));
  // SIL-1152 (K5.48): the unfiltered list may show only ONE frame per
  // customer — the one that applies (the same selection rule every pricing
  // probe uses). 'Đang hiệu lực' is derived (effectiveDate ≤ today, no end
  // date), so duplicate same-day frames (the staging Long Minh pair the old
  // import bug created) both read active and hide which khung prices a lot.
  // Frames only — the live grid assembles on the detail route.
  const today = new Date().toISOString().slice(0, 10);
  const activeIds = selectActiveFrameIds(rows, today);
  return rows.map((r) => ({
    ...r,
    surchargeRoundingMode: r.surchargeRoundingMode as QuotationView['surchargeRoundingMode'],
    fuelPriceLagDays: Number(r.fuelPriceLagDays),
    cells: [],
    fees: [],
    isActiveFrame: activeIds.has(r.id),
  }));
}

/** Pure K5.48 selection law, exported for the unit suite (backend tests are
 *  unit-only — no db in the suite). One winner per customer:
 *  - an in-force frame (effectiveDate ≤ today) beats a future frame,
 *  - among in-force frames the later effective date wins, and updatedAt
 *    breaks same-day ties (a re-import bump outranks a same-day stray),
 *  - a customer with only future frames keeps the frame that takes effect
 *    NEXT (earliest future date — the one being prepared) visible. */
export function selectActiveFrameIds(
  rows: Array<{ id: number; customerId: number; effectiveDate: string; updatedAt: Date }>,
  today: string,
): Set<number> {
  const beats = (a: { effectiveDate: string; updatedAt: Date; id: number }, b: { effectiveDate: string; updatedAt: Date; id: number }): boolean => {
    const aInForce = a.effectiveDate <= today;
    const bInForce = b.effectiveDate <= today;
    if (aInForce !== bInForce) return aInForce;
    if (a.effectiveDate !== b.effectiveDate) {
      return aInForce ? a.effectiveDate > b.effectiveDate : a.effectiveDate < b.effectiveDate;
    }
    return a.updatedAt.getTime() >= b.updatedAt.getTime();
  };
  const winnerByCustomer = new Map<number, { id: number; effectiveDate: string; updatedAt: Date }>();
  for (const row of rows) {
    const current = winnerByCustomer.get(row.customerId);
    if (current == null || beats(row, current)) {
      winnerByCustomer.set(row.customerId, row);
    }
  }
  return new Set(Array.from(winnerByCustomer.values(), (winner) => winner.id));
}

// ─── QA R32: preview-rate (admin/test engine probe, BaoGia.md) ──────────────

export interface PreviewQuotationRateInput {
  customerId: number;
  /** Nhà máy (FACTORY operational site) — resolves the canonical route. */
  factoryId?: number;
  /** Tuyến — direct alternative to factoryId. */
  routeId?: number;
  /** Hạng xe (vehicle size class code, e.g. CONT40 / 5T / CONT40.HEAVY). */
  vehicleSizeClassCode: string;
  /** Ngày vận chuyển (YYYY-MM-DD) — the date freight locks to. */
  transportDate: string;
}

/**
 * Resolve J/H/K from the pricing engine WITHOUT creating a lot — the QA
 * probe behind POST /api/quotations/preview-rate (QA R32 "engine không gọi":
 * verify the engine + the effective quotation frame on real catalog data).
 * Thiếu căn cứ never invents numbers: the MANUAL fallback's formula names
 * the missing parameter (điều khoản/giá gốc/định mức/kỳ giá dầu).
 */
export async function previewQuotationRate(
  input: PreviewQuotationRateInput,
): Promise<ResolvedFreightRate & { factoryId: number | null; factoryName: string | null; routeId: number }> {
  if (input.factoryId == null && input.routeId == null) {
    throw new ApiError(400, 'Cần nhà máy hoặc tuyến để xem trước giá cước.');
  }
  let routeId = input.routeId ?? null;
  let factoryName: string | null = null;
  if (input.factoryId != null) {
    const [site] = await db.select({
      id: s.operationalSites.id,
      name: s.operationalSites.name,
      // SIL-1511 — operator text names the site by business identity (the
      // house operationalName law), never a raw id.
      displayName: operationalName(s.operationalSites.shortName, s.operationalSites.name),
      siteType: s.operationalSites.siteType,
      customerId: s.operationalSites.customerId,
      siteRouteId: s.operationalSites.routeId,
    })
      .from(s.operationalSites)
      .where(and(
        eq(s.operationalSites.id, input.factoryId),
        isNull(s.operationalSites.deletedAt),
      ))
      .limit(1);
    if (!site) throw new ApiError(404, `Không tìm thấy nhà máy #${input.factoryId}`);
    if (site.customerId !== input.customerId) {
      const [customer] = await db.select({ name: operationalName(s.customers.shortName, s.customers.name) })
        .from(s.customers).where(eq(s.customers.id, input.customerId)).limit(1);
      throw new ApiError(400, `Nhà máy ${site.displayName || `#${input.factoryId}`} không thuộc khách hàng ${customer?.name?.trim() || `#${input.customerId}`}`);
    }
    if (site.siteType !== 'FACTORY') {
      throw new ApiError(400, `Địa điểm ${site.displayName || `#${input.factoryId}`} không phải nhà máy (FACTORY)`);
    }
    factoryName = site.name;
    // MasterDataNhaMay: a FACTORY has one canonical FCL route. The explicit
    // routeId wins when both are supplied; the factory resolves the other.
    routeId = routeId ?? site.siteRouteId;
    if (routeId == null) {
      throw new ApiError(400, `Nhà máy "${site.name}" chưa gắn tuyến đường — chọn tuyến trực tiếp.`);
    }
  }
  const resolved = await resolveFreightRateWithManualFallback({
    customerId: input.customerId,
    routeId: routeId!,
    vehicleSizeClassCode: input.vehicleSizeClassCode.trim().toUpperCase(),
    transportDate: input.transportDate,
  });
  return { ...resolved, factoryId: input.factoryId ?? null, factoryName, routeId: routeId! };
}

// ─── Card 20260922_61: fuel-update approval workflow (ruling 8) ─────────────

/** When kế toán enters a fuel price period, every customer with an ACTIVE
 *  quotation gets one PENDING row for that period. UNIQUE (period, customer)
 *  makes replay/re-entry a no-op. Returns the created count. */
export async function spawnQuotationFuelApprovals(fuelPricePeriodId: number, ex: DbOrTx = db): Promise<number> {
  const activeQuotations = await ex
    .select({ id: s.quotations.id, customerId: s.quotations.customerId })
    .from(s.quotations)
    .where(isNull(s.quotations.deletedAt))
    .orderBy(desc(s.quotations.effectiveDate), desc(s.quotations.id));
  const latestPerCustomer = new Map<number, number>();
  for (const q of activeQuotations) {
    if (!latestPerCustomer.has(q.customerId)) latestPerCustomer.set(q.customerId, q.id);
  }
  if (latestPerCustomer.size === 0) return 0;
  await ex.insert(s.quotationFuelApprovals)
    .values([...latestPerCustomer.entries()].map(([customerId, quotationId]) => ({
      fuelPricePeriodId, customerId, quotationId, status: 'PENDING' as const,
    })))
    .onConflictDoNothing();
  return latestPerCustomer.size;
}

/** Batch list for the kế toán alert — pending (or any status) rows with the
 *  names the UI renders (ids never render as text on this surface). */
export async function listQuotationFuelApprovals(status?: string) {
  const rows = await db
    .select({
      id: s.quotationFuelApprovals.id,
      fuelPricePeriodId: s.quotationFuelApprovals.fuelPricePeriodId,
      customerId: s.quotationFuelApprovals.customerId,
      quotationId: s.quotationFuelApprovals.quotationId,
      status: s.quotationFuelApprovals.status,
      customerName: s.customers.name,
      periodUnitPrice: s.fuelPricePeriods.unitPrice,
      periodEffectiveFrom: s.fuelPricePeriods.effectiveFrom,
      quotationName: s.quotations.templateName,
      quotationEffectiveDate: s.quotations.effectiveDate,
      decidedAt: s.quotationFuelApprovals.decidedAt,
    })
    .from(s.quotationFuelApprovals)
    .innerJoin(s.customers, eq(s.customers.id, s.quotationFuelApprovals.customerId))
    .innerJoin(s.fuelPricePeriods, eq(s.fuelPricePeriods.id, s.quotationFuelApprovals.fuelPricePeriodId))
    .innerJoin(s.quotations, eq(s.quotations.id, s.quotationFuelApprovals.quotationId))
    .where(
      and(
        // Kỳ dầu đã xóa mềm không được sinh banner "ĐỒNG Ý CẬP NHẬT BÁO GIÁ"
        // ma (companion agy r35: join trược deletedAt → PENDING row trỏ kỳ ảo).
        isNull(s.fuelPricePeriods.deletedAt),
        status ? eq(s.quotationFuelApprovals.status, status) : undefined,
      ),
    )
    .orderBy(desc(s.quotationFuelApprovals.id));
  return { items: rows, total: rows.length };
}

/** Đồng ý / Không — batch (many ids) or per-row (one id) through the same
 *  endpoint. Already-decided rows keep their state (idempotent batch);
 *  'Để sau' never calls this (rows simply stay PENDING). */
export async function decideQuotationFuelApprovals(actorId: number, ids: number[], decision: 'AGREED' | 'DECLINED', ex: DbOrTx = db) {
  if (ids.length === 0) throw new ApiError(400, 'Chưa chọn dòng nào.');
  const now = new Date();
  const updated = await ex.update(s.quotationFuelApprovals)
    .set({ status: decision, decidedBy: actorId, decidedAt: now, updatedAt: now })
    .where(and(
      inArray(s.quotationFuelApprovals.id, ids),
      eq(s.quotationFuelApprovals.status, 'PENDING'),
    ))
    .returning({ id: s.quotationFuelApprovals.id, quotationId: s.quotationFuelApprovals.quotationId, customerId: s.quotationFuelApprovals.customerId, status: s.quotationFuelApprovals.status });
  return { updated };
}

// ─── Card _64 Phase A: active-frame fee catalog for lô-level intake ──────────
// The customer's CURRENT frame (latest effectiveDate ≤ today;Lead-approved
// selection rule, pinned by the scoping test) with its Chi-phí-khác rows.
// Routing enum values travel opaque — column labels stay data-driven
// (port-names-are-data), never resolved from these keys.

export async function listActiveQuotationFeesForCustomer(
  customerId: number,
  ex: DbOrTx = db,
): Promise<QuotationFeeView[]> {
  const today = new Date().toISOString().slice(0, 10);
  const [frame] = await ex.select({ id: s.quotations.id })
    .from(s.quotations)
    .where(and(
      eq(s.quotations.customerId, customerId),
      isNull(s.quotations.deletedAt),
      lte(s.quotations.effectiveDate, today),
    ))
    // updatedAt breaks same-day ties (SIL-1152): a frame a re-import just
    // bumped outranks a same-day stray duplicate, matching the display law.
    .orderBy(desc(s.quotations.effectiveDate), desc(s.quotations.updatedAt))
    .limit(1);
  if (!frame) return [];
  return loadFees(frame.id, ex);
}
