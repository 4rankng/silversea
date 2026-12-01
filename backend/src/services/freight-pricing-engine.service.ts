/**
 * Freight Pricing Engine — Automatic freight calculation per docx PRD.
 *
 * Implements the 3-step pricing engine from CuocPhiThietKeDB.docx §4.1:
 *   1. Determine target date (transport_date − lag_days)
 *   2. Retrieve & check fuel price against threshold
 *   3. Lock freight price (system_calculated_freight, read-only)
 *
 * Source: `Phương án tính cước tự động.docx` + PRD `CuocPhiThietKeDB.docx`.
 *
 * ── Công thức mapping (QA R32, CuocPhiPhuPhiDau.md §2 — Long Minh NEWEB) ──
 * Step 3 below resolves D from fuel_consumption_norms (KHÔNG nhập tay);
 * Steps 5-10 call shared computeFreightRate():
 *   C (km khứ hồi) = billingKmOneWay × billingKmMultiplier      → billedKm
 *   E (lít/chuyến) = C × D (định mức lít/km theo loại xe)       → liters
 *   F (giá dầu mốc) = freight_rate_terms.baseFuelPrice
 *   G (giá dầu kỳ)  = fuel_price_periods.unitPrice hiệu lực tại (ngày vận
 *                     chuyển − lag) sau ngưỡng — lag = lag khung giá hiệu
 *                     lực, fallback terms (BaoGia.md §2, §7 lag)
 *   H (phụ phí dầu) = max(0, (G − F) × E)                       → surcharge
 *                     (rồi × hệ số ô heSo, làm tròn theo khung)
 *   J (giá cos)     = I × (1 + %chia sẻ)                        → freight
 *   K (cước cuối)   = J + H                                     → total
 * Ví dụ NEWEB CONT 40 (260 km × 0,35 = 91 lít, I=4.100.000, chia sẻ 2%):
 *   J = 4.182.000; G=27.620 → H = 9.777,4074 × 91 = 889.744 → K = 5.071.744;
 *   G=16.000 (≤ F) → H = 0, K = J = 4.182.000 (dầu rẻ không giảm cước).
 */

import { db, type Executor } from '../db';
import * as s from '../db/schema';
import { and, desc, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { computeFreightRate, identityLabel, roundHalfAwayFromZero } from '@tingting/shared';
import type { ComputeFreightRateResult } from '@tingting/shared';
import { ApiError } from '../errors';
import { operationalName } from '../db/master-data-name';
import { effectiveFuelLagDays } from './freight-lot-basis';
import { partitionTablePricingLane } from './pricing-table-selection';
import { pickHeSoCell, heSoInheritsLightOnHeavy, type HeSoCellSource } from './quotation-heso-family';


// ─── Types ──────────────────────────────────────────────────────────────────

export interface QuotationFrameSource {
  /** The quotation frame the engine priced against (nguồn frame). */
  id: number;
  templateName: string;
  effectiveDate: string;
  /** Độ trễ áp giá dầu (ngày) the engine applied — BaoGia.md §2. */
  fuelPriceLagDays: number;
}

export interface ResolveFreightRateInput {
  customerId: number;
  routeId: number;
  /** Norms class — liters NEVER change with weight (card 20260922_58). */
  vehicleSizeClassCode: string;
  /** Card 20260922_58: the class whose PRICING row applies when the catalog
   *  splits container classes by cargo weight (CONT20.LIGHT/…). Absent ⇒
   *  identical behavior (the pricing row is looked up on this same code). */
  priceVehicleSizeClassCode?: string;
  /** Transport date (Trigger_Type) — the date freight is locked to. */
  transportDate: string;
}

export interface ResolvedFreightRate extends ComputeFreightRateResult {
  /** Which fuel price period was used. */
  fuelPricePeriodId: number;
  /** Which rate terms were used. */
  rateTermsId: number;
  /** Which pricing table row was used. */
  pricingTableId: number;
  /** Which fuel consumption norm was used. */
  fuelNormId: number;
  /** Billed km (one-way × multiplier). */
  billedKm: number;
  /** Liters consumed (billedKm × litersPerKm). */
  liters: number;
  /** Share percentage used. */
  sharePct: number;
  /** Per-cell fuel-surcharge multiplier applied (card 20260922_59; 1 = none).
   * Optional: MANUAL fallbacks elsewhere may omit it; persist defaults to 1. */
  heSo?: number;
  /** Pre-rounding surcharge (card 20260922_60): the value AFTER the heSo
   * multiplication but BEFORE the customer's rounding rule. Equals `surcharge`
   * when no rounding mode is configured. Absent on MANUAL fallbacks. */
  surchargeRaw?: number;
  /** SIL-1039 (K5.18) — the Hệ số came from the LIGHT split cell while the
   *  priced leg is the HEAVY split: 'kế thừa hạng nhẹ / giá tạm'. The label
   *  also rides the formula's provenance note; this flag is the programmatic
   *  half for FE tagging. Absent otherwise; MANUAL fallbacks omit it.
   *  Resolution provenance — the snapshot freezes numbers + the formula
   *  note, never this flag. */
  heSoInheritedFromLight?: boolean;
  /** Whether the result should be treated as MANUAL (missing data). */
  source: 'AUTO' | 'MANUAL';
  /** Human-readable formula for the UI. */
  formula: string;
  /** Frozen prose for states the id-based rebuild cannot express (e.g. the
   *  surcharge-pending path). Persisted on the snapshot; the read side
   *  prefers it over the rebuilt hint. Absent elsewhere. */
  formulaText?: string;
  /** QA R32: the effective quotation frame whose Hệ số / rounding / lag the
   *  engine applied. Absent when the customer has no frame effective at the
   *  transport date (pure terms/pricing resolution). Never persisted — the
   *  snapshot freezes numbers; this is resolution provenance for previews. */
  quotationFrame?: QuotationFrameSource;
}

// ─── Resolve freight rate (3-step engine) ───────────────────────────────────

interface QuotationHints {
  heSo: number;
  roundingMode: string;
  /** Which candidate family supplied the Hệ số — the K5.18 label's ground
   *  truth ('LIGHT' on a heavy ask = kế thừa hạng nhẹ / giá tạm). */
  heSoSource: HeSoCellSource;
  /** The frame the hints came from — null when the customer has no frame
   *  effective at the transport date (QA R32: also carries the frame lag). */
  frame: QuotationFrameSource | null;
}

/**
 * Per-cell Hệ số + the quotation frame's rounding mode + the frame's fuel
 * lag (cards _59/_60 + QA R32): the customer's latest active quotation at
 * the transport date. Cell candidates ride the SIL-1039/K5.18 family law
 * (`quotation-heso-family.ts`), asked with the priced split code — a
 * .HEAVY/base ask falls back .HEAVY → .LIGHT → base (heavy legs inherit
 * the light cell), a .LIGHT ask never falls back to .HEAVY (r30b). The
 * pure seam carries the full doc. No quotation / no cell ⇒
 * { heSo: 1, roundingMode: 'NONE' } (ruling 5/7 deterministic defaults —
 * pre-card behavior intact).
 */
async function resolveQuotationHints(
  customerId: number,
  routeId: number,
  priceClassCode: string,
  transportDate: string,
): Promise<QuotationHints> {
  const [quotation] = await db
    .select({
      id: s.quotations.id,
      templateName: s.quotations.templateName,
      effectiveDate: s.quotations.effectiveDate,
      fuelPriceLagDays: s.quotations.fuelPriceLagDays,
      roundingMode: s.quotations.surchargeRoundingMode,
    })
    .from(s.quotations)
    .where(and(
      eq(s.quotations.customerId, customerId),
      lte(s.quotations.effectiveDate, transportDate),
      isNull(s.quotations.deletedAt),
    ))
    .orderBy(desc(s.quotations.effectiveDate), desc(s.quotations.id))
    .limit(1);
  if (!quotation) return { heSo: 1, roundingMode: 'NONE', heSoSource: 'DEFAULT', frame: null };

  const rows = await db
    .select({ code: s.vehicleSizeClasses.code, heSo: s.quotationCells.heSo })
    .from(s.quotationCells)
    .innerJoin(s.vehicleSizeClasses, eq(s.vehicleSizeClasses.id, s.quotationCells.vehicleSizeClassId))
    .where(and(
      eq(s.quotationCells.quotationId, quotation.id),
      eq(s.quotationCells.routeId, routeId),
    ));
  const { heSo, source: heSoSource } = pickHeSoCell(priceClassCode, rows);
  return {
    heSo,
    roundingMode: quotation.roundingMode,
    heSoSource,
    frame: {
      id: quotation.id,
      templateName: quotation.templateName,
      effectiveDate: quotation.effectiveDate,
      fuelPriceLagDays: Number(quotation.fuelPriceLagDays),
    },
  };
}

/**
 * Card 20260922_60: apply the customer's surcharge rounding rule — Excel
 * ROUND(x; -n) half-away-from-zero (ruling 7). 'NONE' = unconfigured ⇒ the
 * value passes through unchanged (deterministic default). Surcharge is
 * always ≥ 0 (MAX(0, …) clamp upstream), but the helper stays sign-safe.
 */
function applySurchargeRounding(mode: string, value: number): number {
  if (mode === 'THOUSAND') return roundHalfAwayFromZero(value, -3);
  if (mode === 'TEN_THOUSAND') return roundHalfAwayFromZero(value, -4);
  return value;
}

/**
 * Resolve the freight rate for a trip/shipment per the automatic pricing engine.
 *
 * Implements CuocPhiThietKeDB.docx §4.1:
 *   Step 1: Lookup freight_rate_terms (contract terms per customer × route)
 *   Step 2: Lookup pricing_tables (base price per customer × route × vehicle class)
 *   Step 3: Lookup fuel_consumption_norms (liters per km per vehicle class)
 *   Step 4: Lookup fuel_price_periods with lag + threshold check
 *   Step 5-10: Compute freight, surcharge, total
 *
 * Returns MANUAL if any required parameter is missing (e.g. no base price for 15T).
 */
export async function resolveFreightRate(
  input: ResolveFreightRateInput,
): Promise<ResolvedFreightRate> {
  const { customerId, routeId, vehicleSizeClassCode, transportDate } = input;
  const priceClassCode = input.priceVehicleSizeClassCode ?? vehicleSizeClassCode;

  // ── Step 1: freight_rate_terms ──
  const terms = await db
    .select()
    .from(s.freightRateTerms)
    .where(
      and(
        eq(s.freightRateTerms.customerId, customerId),
        eq(s.freightRateTerms.routeId, routeId),
        lte(s.freightRateTerms.effectiveDate, transportDate),
        isNull(s.freightRateTerms.deletedAt),
      ),
    )
    .orderBy(desc(s.freightRateTerms.effectiveDate))
    .limit(1)
    .then((rows) => rows[0]);

  if (!terms) {
    // SIL-1511 (LCL-03) — house convention: no raw IDs in operator text. The
    // missing RECORD is named by business identity, under the SAME label law
    // the tariff picker and the tariff grid render (operationalName +
    // same-name disambiguation — QA's two 'KCN Đồng Văn' routes, Hà Nam vs
    // Ninh Bình, must not read as one), and the message leads to the edit
    // action that creates the record. A row that no longer exists falls back
    // to its id: with no business identity left, the id is the only anchor.
    const routeRows = await db
      .select({ id: s.routes.id, name: s.routes.name, shortName: s.routes.shortName, code: s.routes.code })
      .from(s.routes)
      .where(or(isNull(s.routes.deletedAt), eq(s.routes.id, routeId)));
    const missedRoute = routeRows.find((row) => row.id === routeId);
    const [missedCustomer] = await db
      .select({ name: operationalName(s.customers.shortName, s.customers.name) })
      .from(s.customers)
      .where(eq(s.customers.id, customerId))
      .limit(1);
    throw new ApiError(
      404,
      `Không tìm thấy điều khoản cước cho ${missedCustomer?.name?.trim() || `khách hàng #${customerId}`} trên tuyến ${missedRoute ? identityLabel(missedRoute, routeRows) : `#${routeId}`} (bổ sung tại danh mục Điều khoản cước theo tuyến)`,
    );
  }

  // ── Card 20260922_59/_60 + QA R32: per-cell Hệ số + the frame's rounding
  // mode + the frame's fuel lag ── All live on the customer's active
  // quotation (quotation frame + cells, _66). Defaults keep pre-card
  // behavior intact: multiplier 1, no rounding, terms lag.
  const { heSo, roundingMode, heSoSource, frame: quotationFrame } = await resolveQuotationHints(
    // SIL-1039 r30b: the family must be asked with the PRICED split (e.g.
    // CONT20.LIGHT), not the base — with both splits priced, asking the
    // base read the .HEAVY cell first and surcharged every light trip.
    customerId, routeId, priceClassCode, transportDate,
  );
  // SIL-1039 (K5.18) — a heavy leg whose own Hệ số cell is blank inherits the
  // LIGHT cell: the surcharge still computes (never null), and the figure is
  // flagged provisional ('kế thừa hạng nhẹ / giá tạm') on the formula + flag.
  const heSoInheritedFromLight = heSoInheritsLightOnHeavy(vehicleSizeClassCode, priceClassCode, heSoSource);

  // ── Step 2: pricing_tables (base price) — ONE lane read, selected by the
  // SIL-676 pure law (pricing-table-selection.ts, the same law as the lookup
  // endpoint). Selection chain: the asked class's keyed row → the base
  // class's keyed row (card _58 inheritance) → the lane's general row → the
  // lane's GIÁ ĐẦU BẢNG (latest effectiveDate, lowest id). The first FOUND
  // row wins at every level — a price-0 row is an operator statement and
  // stops the chain, exactly like the pre-round-2 exact-key behavior.
  //
  // SIL-676 round 2 (QA round-3c): the vehicle-class CATALOG row no longer
  // gates this step and is no longer read at all. The staging mirror's
  // vehicle_size_classes lacks the plain CONT20/CONT40 rows, so every
  // container leg died on the old class-catalog gate with
  // pricingTableId 0 + all amounts 0/null although the customer's sheet had
  // the priced row (snapshot rateTermsId resolved, driver detail "Chi phí
  // 0"). The catalog row was never used below — the norm lookup is keyed on
  // the class CODE family — so the gate only destroyed price provenance.
  const laneRows = await db
    .select()
    .from(s.pricingTables)
    .where(
      and(
        eq(s.pricingTables.customerId, customerId),
        eq(s.pricingTables.routeId, routeId),
        lte(s.pricingTables.effectiveDate, transportDate),
        isNull(s.pricingTables.deletedAt),
      ),
    );
  const exactBuckets = partitionTablePricingLane(laneRows, null, priceClassCode);
  const baseBuckets = priceClassCode !== vehicleSizeClassCode
    ? partitionTablePricingLane(laneRows, null, vehicleSizeClassCode)
    : null;

  let basePriceRow = exactBuckets.rateKey[0] ?? null;
  let basePriceSource: 'EXACT' | 'INHERITED' | 'GENERAL' = 'EXACT';
  // Card 20260922_58 (PM đợt-2 doctrine): a customer whose catalog predates
  // the 4-class split (or whose weight-class row is blank) inherits the BASE
  // class row instead of dropping to MANUAL — the formula records the
  // inheritance so the giá-tạm marking has its ground truth.
  if (!basePriceRow && baseBuckets?.rateKey[0]) {
    basePriceRow = baseBuckets.rateKey[0];
    basePriceSource = 'INHERITED';
  }
  // A selector-free (áp dụng chung) row prices the whole lane by operator
  // intent — same case, not another class's price.
  if (!basePriceRow && exactBuckets.general[0]) {
    basePriceRow = exactBuckets.general[0];
    basePriceSource = 'GENERAL';
  }
  // SIL-796 r2 (owner law 04/11: "giá đã ký phải dùng đúng theo loại xe/
  // cont"): a KEYED ask stops here — the old giá-đầu-bảng (LANE_HEAD) stop
  // priced the leg with ANOTHER class's signed row (a CONT40 leg autofilled
  // with the lane's CONT20 price). No keyed row of this class and no
  // lane-wide row = no signed price → MANUAL names the gap (never a
  // cross-class number, never 0). The selector-LESS caller keeps the
  // giá-đầu-bảng law inside pricing-table-selection (S676-R1).

  // No base price ⇒ MANUAL mode (e.g. 15T with no data)
  if (!basePriceRow || Number(basePriceRow.price) === 0) {
    return {
      freight: 0,
      surcharge: 0,
      total: 0,
      fuelDelta: 0,
      fuelPricePeriodId: 0,
      rateTermsId: terms.id,
      pricingTableId: basePriceRow?.id ?? 0,
      fuelNormId: 0,
      billedKm: 0,
      liters: 0,
      sharePct: Number(terms.sharePct),
      heSo: 1,
      source: 'MANUAL',
      // SIL-1511 — a missing price tier leads to the edit action that adds it.
      formula: `Thiếu giá gốc cho ${priceClassCode} — cần nhập tay (bổ sung tại danh mục Bảng giá cước)`,
      quotationFrame: quotationFrame ?? undefined,
    };
  }

  // ── Step 3: fuel_consumption_norms ──
  // Norms are keyed on the BASE class (weight never splits consumption —
  // _58), but staging data seeded on the weight-split rows must still
  // resolve: the family lookup covers base + LIGHT/HEAVY members.
  const normFamilyCodes = [vehicleSizeClassCode, `${vehicleSizeClassCode}.LIGHT`, `${vehicleSizeClassCode}.HEAVY`]
    .filter((code, index, all) => all.indexOf(code) === index);
  const norm = await db
    .select({ id: s.fuelConsumptionNorms.id, litersPerKm: s.fuelConsumptionNorms.litersPerKm })
    .from(s.fuelConsumptionNorms)
    .innerJoin(s.vehicleSizeClasses, eq(s.vehicleSizeClasses.id, s.fuelConsumptionNorms.vehicleSizeClassId))
    .where(
      and(
        inArray(s.vehicleSizeClasses.code, normFamilyCodes),
        lte(s.fuelConsumptionNorms.effectiveDate, transportDate),
        isNull(s.fuelConsumptionNorms.deletedAt),
      ),
    )
    .orderBy(desc(s.fuelConsumptionNorms.effectiveDate))
    .limit(1)
    .then((rows) => rows[0]);

  if (!norm) {
    // SIL-676: MANUAL with the ids already resolved (terms + base price) —
    // throwing zeroed every trace id so the read side printed the false
    // "terms unconfigured" hint. NO formulaText here: the view infers
    // source = AUTO from a present formulaText, and buildFormulaHint
    // rebuilds the correct missing-norm message from fuelNormId = 0.
    return {
      freight: 0,
      surcharge: 0,
      total: 0,
      fuelDelta: 0,
      fuelPricePeriodId: 0,
      rateTermsId: terms.id,
      pricingTableId: basePriceRow.id,
      fuelNormId: 0,
      billedKm: 0,
      liters: 0,
      sharePct: Number(terms.sharePct),
      heSo: 1,
      source: 'MANUAL',
      formula: `Không tìm thấy định mức dầu cho loại xe: ${vehicleSizeClassCode} — cần nhập tay giá cước`,
      quotationFrame: quotationFrame ?? undefined,
    };
  }

  // ── SIL-958 (KB audit 24/11, K5.1/K5.9 — supersedes the 20260917_11
  // surcharge-zero lane): unconfirmed surcharge grounds (threshold UNSET /
  // lag not confirmed) no longer zero the surcharge. KB §5.2.5/§5.7.4:
  // K = J + H with H = MAX(0,(G−F)×E) whenever a fuel period applies — a
  // pending ground is a PROVENANCE note on the formula, never a money
  // substitution (KB §9: tiền 0 chỉ đúng nghĩa khi công thức đủ đầu vào).
  // The period applies through the stored (provisional) lag; the UNSET
  // threshold keeps its no-rollback law in step 4a-4b (null pct/abs); the
  // quotation-fuel approval gate above stays the customer-consent law
  // (ruling 8, card 20260922_61). The pending reasons ride `formulaText`
  // so the read side states the provisional part instead of silently
  // presenting the money as customer-final.
  const pendingGrounds: string[] = [];
  if (terms.surchargeThresholdMode === 'UNSET') pendingGrounds.push('ngưỡng biến động giá dầu chưa được khách chốt');
  if (!terms.fuelLagConfirmed) pendingGrounds.push('độ trễ giá dầu chưa được xác nhận');

  // ── Step 4: fuel_price_periods (with lag + threshold) ──
  // QA R32 (BaoGia.md §2 + CuocPhiPhuPhiDau.md §7): giá dầu áp dụng = giá dầu
  // kỳ (Ngày vận chuyển − lag). The FRAME's fuelPriceLagDays wins when the
  // customer has an effective quotation frame; freight_rate_terms' per-route
  // lag stays the fallback (seed/legacy customers without frames price
  // identically — NEWEB terms converge on the same lag 1/confirmed).
  const lagDays = effectiveFuelLagDays(quotationFrame?.fuelPriceLagDays, terms.fuelLagDays);
  const targetDate = subtractDays(transportDate, lagDays);

  // SIL-1106 (K2.165, KB §2.4.5–§2.4.6): kỳ giá dầu là dữ liệu thị trường —
  // cước phải dùng đúng kỳ giá theo ngày vận chuyển (kỳ mới nhất có hiệu lực
  // ≤ ngày vận chuyển − lag), KHÔNG qua cửa duyệt. The quotation-fuel
  // approval rows (card 20260922_61) drive only the quotation-version
  // workflow (K5.24: Đồng ý sinh một phiên bản báo giá mới) — they never
  // select or block the fuel price here. Gating selection on them froze
  // pricing on the old period forever (a PENDING row is the default state
  // every new period spawns), so a cheaper-than-norm period never surfaced
  // and the subcharge never reached 0.
  let fuel = await db
    .select()
    .from(s.fuelPricePeriods)
    .where(
      and(
        lte(s.fuelPricePeriods.effectiveFrom, targetDate),
        isNull(s.fuelPricePeriods.deletedAt),
      ),
    )
    .orderBy(desc(s.fuelPricePeriods.effectiveFrom))
    .limit(1)
    .then((rows) => rows[0]);

  if (!fuel) {
    // SIL-676: MANUAL with the ids already resolved (terms + base price +
    // norm) — the lag-before-first-period edge stays non-blocking AND its
    // snapshot trace no longer blames unconfigured terms (throwing zeroed
    // every trace id). No formulaText: the view infers source = AUTO from a
    // present formulaText; buildFormulaHint rebuilds the missing-fuel-period
    // message from fuelPricePeriodId = 0.
    return {
      freight: 0,
      surcharge: 0,
      total: 0,
      fuelDelta: 0,
      fuelPricePeriodId: 0,
      rateTermsId: terms.id,
      pricingTableId: basePriceRow.id,
      fuelNormId: norm.id,
      billedKm: 0,
      liters: 0,
      sharePct: Number(terms.sharePct),
      heSo: 1,
      source: 'MANUAL',
      formula: `Không tìm thấy giá dầu hiệu lực tại ngày ${targetDate} (transport: ${transportDate}, lag: ${lagDays}d) — cần nhập tay giá cước`,
      quotationFrame: quotationFrame ?? undefined,
    };
  }

  // ── Step 4a-4b: Threshold check ──
  // Find the previous fuel period to compare against
  const prevFuel = await db
    .select()
    .from(s.fuelPricePeriods)
    .where(
      and(
        lte(s.fuelPricePeriods.effectiveFrom, subtractDays(fuel.effectiveFrom, 1)),
        isNull(s.fuelPricePeriods.deletedAt),
      ),
    )
    .orderBy(desc(s.fuelPricePeriods.effectiveFrom))
    .limit(1)
    .then((rows) => rows[0]);

  if (prevFuel) {
    const currentUnitPrice = Number(fuel.unitPrice);
    const prevUnitPrice = Number(prevFuel.unitPrice);
    const priceChange = Math.abs(currentUnitPrice - prevUnitPrice);

    // Check percentage threshold
    const thresholdPct = terms.surchargeThresholdPct
      ? Number(terms.surchargeThresholdPct)
      : null;
    if (thresholdPct != null && thresholdPct > 0 && prevUnitPrice > 0) {
      const changePct = (priceChange / prevUnitPrice) * 100;
      if (changePct < thresholdPct) {
        // Below threshold — use previous period's price
        fuel = prevFuel;
      }
    }

    // Check absolute threshold
    const thresholdAbs = terms.surchargeThresholdAbs
      ? Number(terms.surchargeThresholdAbs)
      : null;
    if (thresholdAbs != null && thresholdAbs > 0) {
      // Only check if we haven't already fallen back to prevFuel
      if (fuel.id !== prevFuel.id || (thresholdPct == null || thresholdPct <= 0)) {
        if (priceChange < thresholdAbs) {
          fuel = prevFuel;
        }
      }
    }
  }

  // ── Steps 5-10: Compute (E = C × D; J = I × (1 + %chia sẻ);
  // H = max(0,(G−F) × E); K = J + H — see the formula map in the header) ──
  const billedKm =
    Number(terms.billingKmOneWay) * Number(terms.billingKmMultiplier);
  const liters = billedKm * Number(norm.litersPerKm);

  const result = computeFreightRate({
    basePrice: Number(basePriceRow.price),
    sharePct: Number(terms.sharePct),
    fuelPrice: Number(fuel.unitPrice),
    baseFuelPrice: Number(terms.baseFuelPrice),
    liters,
  });

  // Cards _59/_60: the cell Hệ số multiplies the fuel surcharge ONLY; the
  // customer's rounding rule then rounds that product (Excel ROUND, half
  // away from zero — ruling 7). Giá cos (freight J) never sees either.
  // At heSo=1 + mode NONE this is byte-identical to the pre-card engine
  // (regression-pinned by test).
  const surchargeAfterHeSo = Math.round(result.surcharge * heSo);
  const surchargeRaw = surchargeAfterHeSo;
  const surcharge = applySurchargeRounding(roundingMode, surchargeAfterHeSo);
  const total = result.freight + surcharge;

  // Provenance note: EXACT keeps the pre-round-2 wording; every fallback
  // source names the asked class and the row it actually priced from so the
  // giá-tạm marking has its ground truth.
  const priceClassNote = basePriceSource === 'EXACT'
    ? (priceClassCode !== vehicleSizeClassCode ? `[giá theo hạng ${priceClassCode}] ` : '')
    : basePriceSource === 'INHERITED'
      ? `[${priceClassCode} kế thừa giá gốc của ${vehicleSizeClassCode} — giá tạm] `
      : `[${priceClassCode} dùng dòng giá chung của bảng giá — giá tạm] `;

  const formula = priceClassNote + [
    `${basePriceRow.price} × (1 + ${terms.sharePct}%) = ${result.freight}`,
    `+ MAX(0, (${fuel.unitPrice} − ${terms.baseFuelPrice}) × ${liters.toFixed(3)})`,
    // SIL-1039 r30b: the K5.18 label rides heSoInheritedFromLight, not the
    // heSo value — an inherited multiplier of exactly 1 is still giá tạm.
    ...(heSo !== 1 || heSoInheritedFromLight
      ? [`× hệ số ${heSo}${heSoInheritedFromLight ? ' (kế thừa hạng nhẹ / giá tạm — K5.18)' : ''}`]
      : []),
    ...(roundingMode !== 'NONE'
      ? [`→ làm tròn ${roundingMode === 'THOUSAND' ? '3 số' : '4 số'} = ${surcharge}`]
      : []),
    `= ${total}`,
    ...(pendingGrounds.length > 0
      ? [`— phụ phí dầu chờ xác nhận (${pendingGrounds.join('; ')})`]
      : []),
  ].join(' ');

  return {
    ...result,
    surcharge,
    surchargeRaw,
    total,
    fuelPricePeriodId: fuel.id,
    rateTermsId: terms.id,
    pricingTableId: basePriceRow.id,
    fuelNormId: norm.id,
    billedKm,
    liters,
    sharePct: Number(terms.sharePct),
    heSo,
    heSoInheritedFromLight: heSoInheritedFromLight || undefined,
    source: 'AUTO',
    formula,
    formulaText: pendingGrounds.length > 0 ? formula : undefined,
    quotationFrame: quotationFrame ?? undefined,
  };
}

// ─── Snapshot persistence ───────────────────────────────────────────────────

/**
 * Persist a freight rate snapshot (freight_rate_snapshots table).
 * Called when a trip/shipment is issued — freezes the calculation result.
 * Pass `executor` to participate in the caller's transaction (the lifecycle
 * hooks run inside shipment/dispatch transactions); defaults to the pool.
 */
export async function persistFreightRateSnapshot(
  result: ResolvedFreightRate,
  opts: { shipmentId?: number | null; tripId?: number | null; executor?: Executor },
): Promise<number> {
  const [row] = await (opts.executor ?? db)
    .insert(s.freightRateSnapshots)
    .values({
      shipmentId: opts.shipmentId ?? null,
      tripId: opts.tripId ?? null,
      freightAmount: String(result.freight),
      surchargeAmount: String(result.surcharge),
      totalAmount: String(result.total),
      rateTermsId: result.rateTermsId,
      pricingTableId: result.pricingTableId,
      fuelNormId: result.fuelNormId,
      fuelPricePeriodId: result.fuelPricePeriodId,
      billedKm: String(result.billedKm),
      liters: String(result.liters),
      fuelDelta: String(result.fuelDelta),
      sharePct: String(result.sharePct),
      heSo: String(result.heSo ?? 1),
      surchargeRaw: String(result.surchargeRaw ?? result.surcharge),
      formulaText: result.formulaText ?? null,
    })
    .returning({ id: s.freightRateSnapshots.id });

  return row.id;
}

// ─── Debit note override ────────────────────────────────────────────────────

export interface CreateDebitNoteOverrideInput {
  snapshotId: number;
  systemCalculatedFreight: number;
  finalDebitFreight?: number;
  overrideReason?: string;
  overrideBy?: number;
  /** Participate in the caller's transaction (idempotency wrapper); defaults to the pool. */
  executor?: Executor;
}

/**
 * Create or update a debit note override.
 * Enforces: if final != system, reason is required.
 */
export async function upsertDebitNoteOverride(
  input: CreateDebitNoteOverrideInput,
): Promise<number> {
  const { snapshotId, systemCalculatedFreight, finalDebitFreight, overrideReason, overrideBy, executor } =
    input;
  const run = executor ?? db;

  if (
    finalDebitFreight != null &&
    finalDebitFreight !== systemCalculatedFreight &&
    !overrideReason
  ) {
    throw new ApiError(400, 'Bắt buộc nhập lý do khi thay đổi giá cước');
  }

  const existing = await run
    .select()
    .from(s.debitNoteOverrides)
    .where(eq(s.debitNoteOverrides.snapshotId, snapshotId))
    .limit(1)
    .then((rows) => rows[0]);

  if (existing) {
    const [row] = await run
      .update(s.debitNoteOverrides)
      .set({
        finalDebitFreight: finalDebitFreight != null ? String(finalDebitFreight) : null,
        overrideReason: overrideReason ?? null,
        overrideBy: overrideBy ?? null,
        overrideAt: new Date(),
      })
      .where(eq(s.debitNoteOverrides.id, existing.id))
      .returning({ id: s.debitNoteOverrides.id });
    return row.id;
  }

  const [row] = await run
    .insert(s.debitNoteOverrides)
    .values({
      snapshotId,
      systemCalculatedFreight: String(systemCalculatedFreight),
      finalDebitFreight: finalDebitFreight != null ? String(finalDebitFreight) : null,
      overrideReason: overrideReason ?? null,
      overrideBy: overrideBy ?? null,
      overrideAt: finalDebitFreight != null ? new Date() : null,
    })
    .returning({ id: s.debitNoteOverrides.id });

  return row.id;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function subtractDays(dateStr: string, days: number): string {
  const d = new Date(dateStr);
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}
