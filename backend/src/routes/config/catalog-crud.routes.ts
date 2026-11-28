import { Router } from 'express';
import type { Request, Response } from 'express';
import { db } from '../../db';
import * as s from '../../db/schema';
import { and, eq, isNull, isNotNull, ne, sql, inArray, or } from 'drizzle-orm';
import { ApiError } from '../../errors';
import { runIdempotent, IDEMPOTENCY_ENDPOINTS } from '../../services/idempotency.service';
import { asyncHandler } from '../../middleware/asyncHandler';
import { getUser } from '../../middleware/auth';
import { requireRoles } from '../../middleware/casbin';
import { Role, TxnType, NotificationType } from '@tingting/shared';
import { createCrudRouter } from '../utils/crud-factory';
import { operationalName } from '../../db/master-data-name';

import { cacheInvalidatePattern } from '../../lib/redis';
import { REPORT_CACHE_KEYS } from '../../lib/report-cache';
import * as H from './config-helpers';
import { portChangeNotice, portChangeSummary, portChangedFields } from './port-change-notification';
import { CustomerMutationPayload, PenaltyReasonPayload, DriverPayload, ExpenseCategoryPayload } from './config-helpers';
import { lockApplicationOwnedUniqueness } from '../../services/application-owned-uniqueness.service';
import { bootstrapForRole, getBootstrapData, getPricing, syncTrailerFields, validateCustomerUniqueness } from '../../services/config.service';
import { resolveCarrierVehicleClassPrice } from '../../services/pricing.service';
import { getPenaltyStats } from '../../services/reporting.service';
import { restrictRouteCreateForIntake, restrictRouteUpdateForIntake } from '../../services/route-intake.service';
import { restrictCustomerCreateForIntake, restrictCustomerUpdateForIntake, intakeCreatedBy } from '../../services/customer-intake.service';
import { assertTireSerialAvailable } from '../../services/tire.service';
import { persistNotificationInTx } from '../../services/notification.service';
import type { Tx } from '../utils/crud-factory';
import type { SQL } from 'drizzle-orm';

import debitNoteTemplatesRouter from './debit-note-templates.routes';
import masterDataImportRouter from './master-data-import.routes';
import driverUserBindingRouter from './driver-user-binding.routes';
import customersScreenRouter from './customers.routes';
// Card 20260922_61: static import ONLY — the extensionless dynamic import
// broke the dist build (ERR_MODULE_NOT_FOUND at runtime; the ESM rewrite
// covers static imports, not dynamic specifiers — dist trap pinned by
// shipment-debit-summary.test.ts and dist-safe-dynamic-imports.test.ts).
import { spawnQuotationFuelApprovals } from '../../services/quotation.service';
import { customerSchema, customerUpdateSchema, truckSchema, trailerSchema, routeSchema, cargoTypeSchema, pricingTableSchema, roadAllowanceSchema, portZoneSurchargeSchema, penaltyReasonSchema, driverSchema, managementFeeSchema, capTableSchema, truckCapSchema, supplierSchema, expenseCategorySchema, containerTypeSchema, sealTypeSchema, portSchema, dispatchZoneSchema, dispatchZoneUpdateSchema, forwarderExpenseTypeSchema, tireSchema, tirePositionSchema, fuelNormSchema, weightPricingTierSchema, liftPricingSchema, ancillaryRevenueSchema, businessCalendarDaySchema, fuelPricePeriodSchema, freightRateTermSchema, fuelConsumptionNormSchema, vehicleSizeClassSchema, carrierRoutePricingSchema } from '@tingting/shared';
import { ZONE_SURCHARGE_KIND } from '../../services/zone-surcharge.service';
import { declareMaterialWrite } from '../../middleware/material-write';

// Catalog CRUD routes (T3c split) — the 26 crud-factory mounts plus the
// bootstrap/pricing endpoints, moved verbatim from routes/config.ts.
// Helper predicates/guards come from ./config-helpers (H. prefix).

const router = Router()

/**
 * Three-state surcharge threshold confirmation (20260917_11, PRD
 * CuocPhiThietKeDB.docx §8): the stored mode and the stored values must agree.
 *   UNSET → both values null (nothing customer-confirmed yet);
 *   NONE  → both values null (customer confirmed "no threshold");
 *   PCT   → pct set, abs null;
 *   ABS   → abs set, pct null.
 * The ENGINE refuses UNSET rows; this route only guards mode/value shape.
 */
function requireThresholdModeConsistency(
  mode: string,
  pct: unknown,
  abs: unknown,
): void {
  if (pct != null && abs != null) {
    throw new ApiError(400, 'Chỉ chọn một dạng ngưỡng biến động giá dầu: phần trăm (%) HOẶC tuyệt đối (VND/lít).');
  }
  switch (mode) {
    case 'PCT':
      if (pct == null) throw new ApiError(400, 'Chọn dạng ngưỡng phần trăm thì phải nhập giá trị ngưỡng (%).');
      if (abs != null) throw new ApiError(400, 'Dạng ngưỡng phần trăm không được kèm giá trị ngưỡng tuyệt đối.');
      break;
    case 'ABS':
      if (abs == null) throw new ApiError(400, 'Chọn dạng ngưỡng tuyệt đối thì phải nhập giá trị ngưỡng (VND/lít).');
      if (pct != null) throw new ApiError(400, 'Dạng ngưỡng tuyệt đối không được kèm giá trị ngưỡng phần trăm.');
      break;
    case 'NONE':
      if (pct != null || abs != null) throw new ApiError(400, 'Xác nhận không áp dụng ngưỡng thì không được nhập giá trị ngưỡng.');
      break;
    case 'UNSET':
      if (pct != null || abs != null) throw new ApiError(400, 'Chưa chốt ngưỡng thì không được nhập giá trị ngưỡng — hãy chốt một dạng ngưỡng hoặc xác nhận không áp dụng.');
      break;
    default:
      throw new ApiError(400, 'Dạng ngưỡng không hợp lệ.');
  }
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────

export const catalogBootstrapRouter = Router();

router.use('/config/master-data-imports', masterDataImportRouter);
router.use('/config/driver-user-bindings', driverUserBindingRouter);

catalogBootstrapRouter.get('/catalogs/bootstrap', asyncHandler(async (req: Request, res: Response) => {
  const data = await getBootstrapData();
  const role = getUser(req).role;
  // SIL-1266: the role-shape policy lives in config.service (bootstrapForRole)
  // — DRIVER keeps the portal subset, OPS and every staff role read the full
  // catalog so the /shipments/:id review renders its catalog-backed fields.
  res.json(bootstrapForRole(data, role));
}));

// ─── Dispatch zones (DB-owned taxonomy; read by dispatch UIs + port config) ──

// Active-only taxonomy read consumed by every dispatch UI and the port form.
// Distinct subpath so it cannot shadow the factory list below — the admin
// surface must see inactive rows too (deactivate → still listed → reactivate),
// while dispatch readers only ever see active zones. Registered BEFORE the
// factory mount so non-admin config readers are not caught by its ADMIN gate.
router.get('/dispatch-zones/active', asyncHandler(async (_req: Request, res: Response) => {
  const zones = await db.select({
    code: s.dispatchZones.code,
    label: s.dispatchZones.label,
    sortOrder: s.dispatchZones.sortOrder,
    isDefault: s.dispatchZones.isDefault,
    showPortFacet: s.dispatchZones.showPortFacet,
  }).from(s.dispatchZones)
    .where(eq(s.dispatchZones.isActive, true))
    .orderBy(s.dispatchZones.sortOrder, s.dispatchZones.code);
  res.json({ items: zones });
}));

router.use(
  '/dispatch-zones',
  requireRoles(Role.ADMIN),
  createCrudRouter(s.dispatchZones, dispatchZoneSchema, { materialWritePath: '/api/dispatch-zones',
    disableDelete: true,
    orderByField: 'sortOrder',
    updateSchema: dispatchZoneUpdateSchema,
    beforeUpdate: async (id, data, req, tx) => {
      const [current] = await tx.select({ code: s.dispatchZones.code })
        .from(s.dispatchZones).where(eq(s.dispatchZones.id, id)).limit(1);
      if (!current) throw new ApiError(404, 'Không tìm thấy');
      // Codes are immutable: ports and client state key on them. The update
      // schema strips `code`, so inspect the raw body — a differing code is a
      // client bug worth a loud 400, not a silent ignore.
      if ('code' in (req.body ?? {}) && req.body?.code !== current.code) {
        throw new ApiError(400, 'Mã khu vực không thể thay đổi sau khi tạo.');
      }
      // Deactivating a zone that live ports still reference would dangle
      // ports.dispatch_zone — force re-classification first.
      if (data.isActive === false) {
        await H.assertZoneDeactivatable(tx, current.code);
      }
      return data;
    },
  }),
);

// ─── Pricing lookup ──────────────────────────────────────────────────────────
router.get('/pricing', asyncHandler(async (req: Request, res: Response) => {
  const customerId = parseInt(req.query.customerId as string, 10);
  const routeId = parseInt(req.query.routeId as string, 10);
  const containerTypeIdRaw = req.query.containerTypeId as string | undefined;
  const containerTypeId = containerTypeIdRaw ? parseInt(containerTypeIdRaw, 10) : null;
  const pricingRateKey = typeof req.query.pricingRateKey === 'string'
    ? req.query.pricingRateKey.trim() || null
    : null;
  const date = (req.query.date as string) || new Date().toISOString().split('T')[0];

  if (isNaN(customerId) || isNaN(routeId)) {
    throw new ApiError(400, 'customerId và routeId là bắt buộc');
  }
  if (containerTypeIdRaw && (containerTypeId == null || Number.isNaN(containerTypeId))) {
    throw new ApiError(400, 'containerTypeId không hợp lệ');
  }

  const pricing = await getPricing(customerId, routeId, date, {
    containerTypeId,
    pricingRateKey,
  });
  // Preserve the legacy {price: number} shape for HTTP callers; null (no row)
  // surfaces as 0 here.
  res.json({ price: pricing.price ?? 0 });
}));

// FB-090: Cước trả nhà xe lookup — (tuyến × loại xe × [nhà xe]) → giá, cascade
// giá riêng của nhà xe → giá chung. `matched` tells the caller which lane
// answered ('SUPPLIER' | 'GENERIC'); null = unpriced lane (price 0).
router.get('/carrier-pricing', asyncHandler(async (req: Request, res: Response) => {
  const routeId = parseInt(req.query.routeId as string, 10);
  const vehicleSizeClassId = parseInt(req.query.vehicleSizeClassId as string, 10);
  const supplierIdRaw = req.query.supplierId as string | undefined;
  const supplierId = supplierIdRaw ? parseInt(supplierIdRaw, 10) : null;
  const date = (req.query.date as string) || new Date().toISOString().split('T')[0];

  if (Number.isNaN(routeId) || Number.isNaN(vehicleSizeClassId)) {
    throw new ApiError(400, 'routeId và vehicleSizeClassId là bắt buộc');
  }
  if (supplierIdRaw && (supplierId == null || Number.isNaN(supplierId))) {
    throw new ApiError(400, 'supplierId không hợp lệ');
  }

  const resolved = await resolveCarrierVehicleClassPrice({
    routeId, vehicleSizeClassId, supplierId, date,
  });
  res.json(resolved ?? { price: 0, matched: null, carrierRoutePricingId: null, effectiveDate: null });
}));

export function validatePricingSelector<T extends { containerTypeId?: number | null; rateKey?: string | null; vehicleSizeClassId?: number | null }>(data: T): T {
  if (data.containerTypeId != null && data.rateKey != null) {
    throw new ApiError(400, 'Chỉ được chọn một trong hai: loại container hoặc mã lớp giá');
  }
  // FB-090: a row prices exactly one lane shape (container / vehicle class /
  // general), so the class selector and the container selector stay mutually
  // exclusive. The class and rateKey fields are NOT two axes: the write path
  // denormalizes rateKey = the class code, so the canonical class-linked row
  // always carries both — rejecting the pair here made every governed
  // vehicle-class create fail on its own normalized payload (the crud-factory
  // ran beforeCreate, then the governance apply ran it again). A rateKey that
  // disagrees with the class code is rejected loudly by
  // denormalizeVehicleClassSelector, which runs alongside this guard.
  if (data.vehicleSizeClassId != null && data.containerTypeId != null) {
    throw new ApiError(400, 'Chỉ được chọn một trục giá: loại xe, loại container, hoặc để trống (áp dụng chung)');
  }
  return data;
}

/**
 * FB-090 follow-up (161026095800): merge a pricing-table patch onto the
 * current row for selector validation. On a class-linked row the stored
 * rateKey is SERVER-OWNED denormalized data (it mirrors the class code),
 * never a client assertion — so a patch that sets/moves vehicleSizeClassId
 * without sending rateKey must rebase the stale key to null instead of
 * inheriting it. Inheriting it presented the (class, old-rateKey) pair to
 * denormalizeVehicleClassSelector as a client-sent mismatch → HTTP 400 on a
 * selector the catalog branch should accept (every class-only patch on a
 * row linked to a different class). A patch that sends rateKey explicitly
 * still gets the loud mismatch rejection (real client bug).
 */
type PricingSelectorShape = {
  containerTypeId?: number | null;
  rateKey?: string | null;
  vehicleSizeClassId?: number | null;
};

export function rebasePricingSelectorPatch<C extends PricingSelectorShape, D extends PricingSelectorShape>(current: C, data: D) {
  if (data.vehicleSizeClassId != null && data.rateKey === undefined) {
    return { ...current, ...data, rateKey: null } as C & D;
  }
  return { ...current, ...data } as C & D;
}

/**
 * FB-090: when a pricing row targets a Danh mục Loại xe entry, denormalize
 * rateKey = the class CODE. Every legacy rateKey resolver (freight engine,
 * resolveTablePrice, seeds, snapshots) and the existing rate-key unique
 * index keep working unchanged; vehicleSizeClassId stays the relational
 * link for the admin UI and lookups. A client-sent rateKey that disagrees
 * with the class code is a client bug — rejected loudly, never ignored.
 */
async function denormalizeVehicleClassSelector<
  T extends { containerTypeId?: number | null; rateKey?: string | null; vehicleSizeClassId?: number | null },
>(tx: H.CrudTx, data: T): Promise<T> {
  if (data.vehicleSizeClassId == null) return data;
  const [cls] = await tx.select({ code: s.vehicleSizeClasses.code })
    .from(s.vehicleSizeClasses)
    .where(eq(s.vehicleSizeClasses.id, data.vehicleSizeClassId))
    .limit(1);
  if (!cls) throw new ApiError(400, 'Loại xe không tồn tại');
  if (data.rateKey != null && data.rateKey !== cls.code) {
    throw new ApiError(400, `Mã lớp giá (${data.rateKey}) không khớp mã loại xe (${cls.code}) — chỉ gửi loại xe`);
  }
  return { ...data, rateKey: cls.code };
}

/**
 * Card 161026121500 (residual, 2026-10-17): pricing-table soft-delete leaves
 * a tombstone that no reader surfaces but that stays in the table forever —
 * re-adding the same selector then shows one live row beside one stale row
 * (manual QA). On create — and on an update that moves a row onto a selector
 * occupied only by tombstones — the stale rows for that exact selector shape
 * are hard-deleted, so the table holds exactly one physical row per selector.
 * The partial unique indexes (migration 20261016143000) already ignore
 * tombstones; this purge removes them instead of merely bypassing them.
 */
async function purgePricingTableSelectorTombstones(
  tx: H.CrudTx,
  selector: { customerId: number; routeId: number; containerTypeId?: number | null; rateKey?: string | null; effectiveDate: string },
): Promise<void> {
  await tx.delete(s.pricingTables).where(and(
    eq(s.pricingTables.customerId, selector.customerId),
    eq(s.pricingTables.routeId, selector.routeId),
    selector.containerTypeId == null ? isNull(s.pricingTables.containerTypeId) : eq(s.pricingTables.containerTypeId, selector.containerTypeId),
    selector.rateKey == null ? isNull(s.pricingTables.rateKey) : eq(s.pricingTables.rateKey, selector.rateKey),
    eq(s.pricingTables.effectiveDate, selector.effectiveDate),
    isNotNull(s.pricingTables.deletedAt),
  ));
}

/**
 * FB-090 carrier_route_pricing lane guard: validates the referenced catalogs
 * and rejects a second live row on the same lane (route × class × supplier
 * shape × effectiveDate), mirroring the two partial unique indexes. The
 * 0-supplier slot in the advisory-lock key keeps generic and supplier lanes
 * from racing each other on insert.
 */
async function assertCarrierPricingLaneFree(
  tx: H.CrudTx,
  data: { routeId: number; vehicleSizeClassId: number; supplierId?: number | null; effectiveDate: string },
  excludeId?: number,
): Promise<void> {
  await H.requireActiveCatalogRow(tx, 'route', s.routes, data.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
  await H.requireActiveCatalogRow(tx, 'vehicle-size-class', s.vehicleSizeClasses, data.vehicleSizeClassId, 'Loại xe không tồn tại hoặc đã ngưng dùng');
  await H.requireActiveCatalogRow(tx, 'supplier', s.suppliers, data.supplierId, 'Nhà xe không tồn tại hoặc đã ngưng dùng');
  await lockApplicationOwnedUniqueness(tx, 'catalog.carrier-pricing.lane', [
    data.routeId, data.vehicleSizeClassId, data.supplierId ?? 0, data.effectiveDate,
  ]);
  const [duplicate] = await tx.select({ id: s.carrierRoutePricing.id }).from(s.carrierRoutePricing)
    .where(and(
      eq(s.carrierRoutePricing.routeId, data.routeId),
      eq(s.carrierRoutePricing.vehicleSizeClassId, data.vehicleSizeClassId),
      data.supplierId == null ? isNull(s.carrierRoutePricing.supplierId) : eq(s.carrierRoutePricing.supplierId, data.supplierId),
      eq(s.carrierRoutePricing.effectiveDate, data.effectiveDate),
      isNull(s.carrierRoutePricing.deletedAt),
      ...(excludeId != null ? [ne(s.carrierRoutePricing.id, excludeId)] : []),
    )).limit(1);
  if (duplicate) {
    throw new ApiError(409, data.supplierId == null
      ? 'Giá chung cho tuyến × loại xe × ngày hiệu lực này đã tồn tại'
      : 'Giá riêng của nhà xe cho tuyến × loại xe × ngày hiệu lực này đã tồn tại');
  }
}

// ─── CRUD routes ─────────────────────────────────────────────────────────────

/**
 * pricing-tables write hooks (FB-090, ticket 161026095800). The duplicate
 * lane guard keys on the STRUCTURAL selector (container / vehicle class /
 * general), not on rateKey alone: rateKey is denormalized from the class
 * code, and a row whose key was wiped historically must still collide with
 * — and be blocked by — a live row on the same class lane.
 */
export async function pricingTableBeforeCreate(
  data: H.PricingTablePayload,
  _req: Request,
  tx: H.CrudTx,
) {
  validatePricingSelector(data);
  const normalized = await denormalizeVehicleClassSelector(tx, data);
  await H.requireActiveCatalogRow(tx, 'customer', s.customers, normalized.customerId, 'Khách hàng không tồn tại hoặc đã ngưng dùng');
  await H.requireActiveCatalogRow(tx, 'route', s.routes, normalized.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
  await H.requireActiveCatalogRow(tx, 'container-type', s.containerTypes, normalized.containerTypeId, 'Loại container không tồn tại hoặc đã ngưng dùng');
  await H.requireActiveCatalogRow(tx, 'vehicle-size-class', s.vehicleSizeClasses, normalized.vehicleSizeClassId, 'Loại xe không tồn tại hoặc đã ngưng dùng');
  await lockApplicationOwnedUniqueness(tx, 'catalog.pricing-table.selector', [
    normalized.customerId, normalized.routeId, normalized.containerTypeId ?? null,
    H.normalizeCatalogKey(normalized.rateKey), normalized.effectiveDate,
  ]);
  const [duplicate] = await tx.select({ id: s.pricingTables.id }).from(s.pricingTables)
    .where(and(
      eq(s.pricingTables.customerId, normalized.customerId),
      eq(s.pricingTables.routeId, normalized.routeId),
      normalized.containerTypeId == null ? isNull(s.pricingTables.containerTypeId) : eq(s.pricingTables.containerTypeId, normalized.containerTypeId),
      normalized.vehicleSizeClassId == null ? isNull(s.pricingTables.vehicleSizeClassId) : eq(s.pricingTables.vehicleSizeClassId, normalized.vehicleSizeClassId),
      // For a class-linked row the CLASS is the lane (rateKey is denormalized
      // from it); requiring rateKey equality too let historically wiped-key
      // rows escape their own lane (161026095800). The rateKey term only
      // discriminates legacy keyed / general rows, where the class is NULL.
      normalized.vehicleSizeClassId == null
        ? (normalized.rateKey == null ? isNull(s.pricingTables.rateKey) : eq(s.pricingTables.rateKey, normalized.rateKey))
        : sql`true`,
      eq(s.pricingTables.effectiveDate, normalized.effectiveDate),
      isNull(s.pricingTables.deletedAt),
    )).limit(1);
  if (duplicate) throw new ApiError(409, 'Bảng giá cho phạm vi và ngày hiệu lực này đã tồn tại');
  await purgePricingTableSelectorTombstones(tx, normalized);
  return normalized;
}

export async function pricingTableBeforeUpdate(
  id: number,
  data: Partial<H.PricingTablePayload>,
  _req: Request,
  tx: H.CrudTx,
) {
  const [current] = await tx.select().from(s.pricingTables).where(eq(s.pricingTables.id, id)).limit(1);
  if (!current) throw new ApiError(404, 'Không tìm thấy bảng giá');
  // 161026095800: rebase the stale denormalized key when the patch moves the
  // class axis — the merged pair otherwise 400s at the mismatch guard.
  const final = validatePricingSelector(rebasePricingSelectorPatch(current, data));
  const normalizedFinal = await denormalizeVehicleClassSelector(tx, final);
  await H.requireActiveCatalogRow(tx, 'customer', s.customers, normalizedFinal.customerId, 'Khách hàng không tồn tại hoặc đã ngưng dùng');
  await H.requireActiveCatalogRow(tx, 'route', s.routes, normalizedFinal.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
  await H.requireActiveCatalogRow(tx, 'container-type', s.containerTypes, normalizedFinal.containerTypeId, 'Loại container không tồn tại hoặc đã ngưng dùng');
  await H.requireActiveCatalogRow(tx, 'vehicle-size-class', s.vehicleSizeClasses, normalizedFinal.vehicleSizeClassId, 'Loại xe không tồn tại hoặc đã ngưng dùng');
  await lockApplicationOwnedUniqueness(tx, 'catalog.pricing-table.selector', [
    normalizedFinal.customerId, normalizedFinal.routeId, normalizedFinal.containerTypeId ?? null,
    H.normalizeCatalogKey(normalizedFinal.rateKey), normalizedFinal.effectiveDate,
  ]);
  const [duplicate] = await tx.select({ id: s.pricingTables.id }).from(s.pricingTables)
    .where(and(
      eq(s.pricingTables.customerId, normalizedFinal.customerId), eq(s.pricingTables.routeId, normalizedFinal.routeId),
      normalizedFinal.containerTypeId == null ? isNull(s.pricingTables.containerTypeId) : eq(s.pricingTables.containerTypeId, normalizedFinal.containerTypeId),
      normalizedFinal.vehicleSizeClassId == null ? isNull(s.pricingTables.vehicleSizeClassId) : eq(s.pricingTables.vehicleSizeClassId, normalizedFinal.vehicleSizeClassId),
      normalizedFinal.vehicleSizeClassId == null
        ? (normalizedFinal.rateKey == null ? isNull(s.pricingTables.rateKey) : eq(s.pricingTables.rateKey, normalizedFinal.rateKey))
        : sql`true`,
      eq(s.pricingTables.effectiveDate, normalizedFinal.effectiveDate), isNull(s.pricingTables.deletedAt),
      ne(s.pricingTables.id, id),
    )).limit(1);
  if (duplicate) throw new ApiError(409, 'Bảng giá cho phạm vi và ngày hiệu lực này đã tồn tại');
  await purgePricingTableSelectorTombstones(tx, normalizedFinal);
  // 121500 phantom-duplicate fix — tombstone purge must run after the duplicate
  // guard so we don't truncate a still-live row the user is editing.
  // 095800 manual-QA fix — for a class-linked row the patch must ALWAYS carry
  // the denormalized selector: the canonical edit payload sends rateKey:null
  // alongside the class, and the previous only-on-change spread (which only
  // updated when rateKey or class actually changed) let that null wipe the
  // stored key on every unchanged-class edit. Fix: if vehicleSizeClassId
  // is set, always overwrite rateKey + vehicleSizeClassId together.
  return {
    ...data,
    ...(normalizedFinal.vehicleSizeClassId != null
      ? { rateKey: normalizedFinal.rateKey, vehicleSizeClassId: normalizedFinal.vehicleSizeClassId }
      : {}),
  };
}

// Partner-list sort whitelists. Each key is the list page's URL sort key; the
// value is the column or a correlated scalar subquery — exactly one value per
// row, so pagination counts never fan out. The two balance keys replicate the
// pages' displayed projections:
// - customers `debt` mirrors buildCustomerDebtMap's carrier-payable exclusion
//   with aging's SQL semantics: a NULL note makes the UNLOCK_REVERSAL
//   predicate evaluate NULL, so such rows are excluded here while the page's
//   JS (`note?.startsWith`) keeps them — an accepted sort-order-only
//   divergence for the rare all-NULL-note customer.
// - suppliers `payable` mirrors the vendor payables summary total (VENDOR
//   ledger, credit − debit), clamped at 0 because the summary drops entities
//   with non-positive outstanding and the page renders those as 0.
const customerDebtSortSql = sql`(
  select coalesce(sum(coalesce(${s.ledger.debit}, 0) - coalesce(${s.ledger.credit}, 0)), 0)
  from ${s.ledger}
  where ${s.ledger.entityType} = 'CUSTOMER'
    and ${s.ledger.entityId} = ${s.customers.id}
    and not (
      ${s.ledger.txnType} = ${TxnType.EXTERNAL_CARRIER_COST}
      or ${s.ledger.txnType} = ${TxnType.VENDOR_PAYMENT}
      or (
        ${s.ledger.txnType} = ${TxnType.UNLOCK_REVERSAL}
        and ${s.ledger.note} like 'Cước thuê ngoài%'
      )
    )
)`;

const supplierPayableSortSql = sql`(
  select greatest(coalesce(sum(coalesce(${s.ledger.credit}, 0) - coalesce(${s.ledger.debit}, 0)), 0), 0)
  from ${s.ledger}
  where ${s.ledger.entityType} = 'VENDOR'
    and ${s.ledger.entityId} = ${s.suppliers.id}
)`;

// The list renders the linked customer's full name (or an em dash when
// unlinked) — sort on that same label, not the raw linked_customer_id.
const supplierLinkedCustomerNameSortSql = sql`(
  select ${s.customers.name}
  from ${s.customers}
  where ${s.customers.id} = ${s.suppliers.linkedCustomerId}
)`;

// Card 071026141610: the customers status pills must count the WHOLE dataset.
// The list endpoint is paginated and its envelope carries no statusCounts, so
// the page could only ever show the loaded page's rows — the pills could not
// add up to the total. Mirrors /suppliers/status-counts.
//
// Scoped EXACTLY like the customers list (card 2026-10-03: carriers are
// administered on /suppliers, so the default list is the non-carrier
// population). Without this `isCarrier: false` the counts would not reconcile
// with the `total` the page already renders.
//
// Deliberately carries NO requireRoles guard, so its access is exactly the
// casbin `config` read access the list itself has. Verified: DISPATCHER and
// CUS both read GET /api/customers (200), so gating the census on the narrower
// SCREEN_ROLES (ADMIN/MANAGER/ACCOUNTANT) would deny them the counts for a page
// they can already open — recreating the very defect this card fixes.
router.get(
  '/customers/status-counts',
  asyncHandler(async (_req: Request, res: Response) => {
    const rows = await db
      .select({ status: s.customers.status, count: sql<number>`count(*)::int` })
      .from(s.customers)
      .where(and(isNull(s.customers.deletedAt), eq(s.customers.isCarrier, false)))
      .groupBy(s.customers.status);
    const byStatus: Record<string, number> = {};
    let all = 0;
    for (const row of rows) {
      // status is nullable on the column; a NULL group still belongs to the
      // whole-dataset total, so count it in `all` without inventing a key.
      if (row.status != null) byStatus[row.status] = row.count;
      all += row.count;
    }
    res.json({ all, active: byStatus['ACTIVE'] ?? 0, locked: byStatus['LOCKED'] ?? 0, byStatus });
  }),
);

// Card _37 customers screen: drawer history + bulk ops resolve BEFORE the
// CRUD sub-router; unhandled paths fall through via next().
router.use('/customers', customersScreenRouter);
router.use('/customers', createCrudRouter(s.customers, customerSchema, { materialWritePath: '/api/customers',
  // 2026-09-10 customer report: lookup by tax code or phone tail found
  // nothing — the catalog search only matched name fields. Identifiers are
  // now searchable too; the factory's contains-ILIKE covers full values
  // and last-4/5-char tails alike.
  searchableFields: ['shortName', 'name', 'taxCode', 'phone', 'contactPerson'],
  // Carriers ("nhà xe") are customers rows flagged isCarrier, so an unfiltered
  // list shows both populations gộp into one table — the 2026-10-03 report.
  // The customer list is the non-carrier population by default; the carriers
  // are administered on /suppliers, and `?isCarrier=true` stays available for
  // the screens that must enumerate them.
  booleanFilters: { isCarrier: false },
  sortableColumns: {
    name: operationalName(s.customers.shortName, s.customers.name),
    contactPerson: s.customers.contactPerson,
    creditLimit: s.customers.creditLimit,
    debt: customerDebtSortSql,
  },
  updateSchema: customerUpdateSchema,
  governance: {
    reasonLabel: 'cấu hình khách hàng ảnh hưởng công nợ',
    shouldGovernCreate: (data, req) => {
      // Intake creates by CUS/Dispatchers reach here identity-only (the
      // restrict in beforeCreate stripped credit and billing fields), so
      // they insert directly — mirroring the shipment-route intake bypass.
      // Admin-page creates keep the full materiality gate below.
      if (req.user && [Role.CUS, Role.DISPATCHER].includes(req.user.role as Role)) return false;
      return H.hasMaterialCustomerConfigChange(data as CustomerMutationPayload);
    },
    shouldGovernUpdate: (_id, data, req, current) => {
      if (req.user && [Role.CUS, Role.DISPATCHER].includes(req.user.role as Role)) return false;
      return H.hasMaterialCustomerUpdate(data as CustomerMutationPayload, current);
    },
    shouldGovernDelete: (_id, req) => {
      if (req.user && [Role.CUS, Role.DISPATCHER].includes(req.user.role as Role)) return false;
      return true;
    },
  },
  beforeCreate: async (input, req, tx) => {
    const actor = getUser(req);
    const data = restrictCustomerCreateForIntake(input, actor.role);
    data.shortName = data.shortName?.trim() || data.name.trim();
    await H.lockCustomerMutationKeys(tx, data);
    await validateCustomerUniqueness(data);
    const createdBy = intakeCreatedBy(actor.role, actor.userId);
    return createdBy == null ? data : { ...data, createdBy };
  },
  beforeUpdate: async (id, data, req, tx) => {
    const actor = getUser(req);
    data = restrictCustomerUpdateForIntake(data, actor.role) as typeof data;
    if (data.name !== undefined && data.shortName === undefined) {
      const [current] = await tx.select({ shortName: s.customers.shortName })
        .from(s.customers)
        .where(eq(s.customers.id, id))
        .limit(1);
      if (!current?.shortName.trim()) data.shortName = data.name.trim();
    }
    if ((data as Record<string, unknown>).debitNoteMode === 'PER_BATCH') {
      const [current] = await tx.select({ debitNoteMode: s.customers.debitNoteMode })
        .from(s.customers)
        .where(eq(s.customers.id, id))
        .limit(1);
      if (current?.debitNoteMode !== 'PER_BATCH') {
        throw new ApiError(400, 'PER_BATCH chỉ được giữ nguyên cho dữ liệu lịch sử');
      }
    }
    await H.lockCustomerMutationKeys(tx, data, id);
    await validateCustomerUniqueness(data, id);
    return data;
  },
  afterCreate: async (item, data, _req, tx) => {
    await H.syncCustomerRelationsHook(tx, item, data);
  },
  afterUpdate: async (item, data, _req, tx) => {
    await H.syncCustomerRelationsHook(tx, item, data);
    if ('fuelSurchargeSharePct' in data) {
      await H.markCompletedFuelSurchargeTripsDirty(tx, { customerId: item.id });
    }
  },
  beforeDelete: async (id, req, tx) => {
    const actor = getUser(req);
    if ([Role.CUS, Role.DISPATCHER].includes(actor.role)) {
      const [row] = await tx.select({ createdAt: s.customers.createdAt })
        .from(s.customers).where(eq(s.customers.id, id)).limit(1);
      if (row && Date.now() - row.createdAt.getTime() > 24 * 60 * 60 * 1000) {
        throw new ApiError(403, 'Chỉ được xóa khách hàng trong vòng 1 ngày sau khi tạo.');
      }
    }
    await H.lockCatalogDelete(tx, 'customer', id);
  },
}));
router.use(
  '/business-calendar',
  requireRoles(Role.ADMIN),
  createCrudRouter(s.businessCalendarDays, businessCalendarDaySchema, { materialWritePath: '/api/business-calendar',
    searchableField: 'name',
    deleteMode: 'hard',
    maxLimit: 500,
    orderByField: 'calendarDate',
    governance: {
      reasonLabel: 'lịch làm việc ảnh hưởng ngày công và kỳ lương',
    },
    beforeCreate: async (data, _req, tx) => {
      await lockApplicationOwnedUniqueness(tx, 'catalog.business-calendar.date', [data.calendarDate]);
      const [duplicate] = await tx.select({ id: s.businessCalendarDays.id })
        .from(s.businessCalendarDays)
        .where(eq(s.businessCalendarDays.calendarDate, data.calendarDate))
        .limit(1);
      if (duplicate) throw new ApiError(409, 'Ngày làm việc đã được cấu hình');
      return data;
    },
    beforeUpdate: async (id, data, _req, tx) => {
      if (data.calendarDate !== undefined) {
        await lockApplicationOwnedUniqueness(tx, 'catalog.business-calendar.date', [data.calendarDate]);
        const [duplicate] = await tx.select({ id: s.businessCalendarDays.id })
          .from(s.businessCalendarDays)
          .where(and(eq(s.businessCalendarDays.calendarDate, data.calendarDate), ne(s.businessCalendarDays.id, id)))
          .limit(1);
        if (duplicate) throw new ApiError(409, 'Ngày làm việc đã được cấu hình');
      }
      return data;
    },
  }),
);
/**
 * Carrier-link validation for trucks.carrierId — mirrors the dispatch
 * planning carrier check exactly: the target must be an ACTIVE, non-deleted
 * customer with isCarrier=true. Null (unassign / own fleet) always passes.
 *
 * Reverse-lock semantics (documented per review): deleting a carrier
 * customer is SOFT (customers tombstone via deletedAt); trucks pointing at
 * a tombstoned carrier keep their carrier_id, this guard blocks NEW
 * assignments to it, and list filters still resolve the id. The FE maps
 * id → name from the live EXTERNAL_CARRIER pool, so a tombstoned carrier's
 * trucks surface with no name rather than dangling text.
 */
async function assertActiveCarrier(tx: H.CrudTx, carrierId: number | null | undefined): Promise<void> {
  if (carrierId == null) return;
  await H.lockCatalogRelationship(tx, 'customer', carrierId);
  const [carrier] = await tx.select({ id: s.customers.id })
    .from(s.customers)
    .where(and(
      eq(s.customers.id, carrierId),
      eq(s.customers.isCarrier, true),
      eq(s.customers.status, 'ACTIVE'),
      isNull(s.customers.deletedAt),
    ))
    .limit(1)
    .for('share');
  if (!carrier) {
    throw new ApiError(409, 'Nhà xe không còn hiệu lực hoặc không phải nhà xe.');
  }
}

// Tombstone restore (card 20260926_18, R1): retiring a truck keeps the row as
// a soft-deleted tombstone so the plate stays reserved — the re-add 409's
// business message promises "khôi phục"; this endpoint IS that promise.
// ADMIN/MANAGER only (symmetric with retire: dispatchers add but never retire
// or restore). Restore is PLATE-based: the operator hits the tombstone 409
// right after typing the plate, so the remedy takes the plate directly. The
// plate's UNIQUE column means the tombstone still owns the plate, so no
// live-conflict check is possible or needed.
router.post(
  '/trucks/restore',
  declareMaterialWrite(IDEMPOTENCY_ENDPOINTS.TRUCK_RESTORE, { method: 'POST', path: '/api/trucks/restore' }),
  requireRoles(Role.ADMIN, Role.MANAGER),
  asyncHandler(async (req: Request, res: Response) => {
    const rawPlate = typeof req.body?.licensePlate === 'string' ? req.body.licensePlate.trim() : '';
    if (!rawPlate) throw new ApiError(400, 'Biển số xe là bắt buộc.');
    const user = getUser(req);
    const idempotencyKey = req.get('Idempotency-Key');
    if (!idempotencyKey) {
      throw new ApiError(400, 'Idempotency-Key là bắt buộc khi khôi phục xe.');
    }
    const { result, replayed } = await runIdempotent<Record<string, unknown>>({
      endpoint: IDEMPOTENCY_ENDPOINTS.TRUCK_RESTORE,
      idempotencyKey,
      payload: { licensePlate: rawPlate },
      createdBy: user.userId,
      entityType: 'trucks',
      responseStatusCode: 200,
      getEntityId: (truck) => (truck as { id?: number } | null)?.id ?? null,
      getEntityKey: (truck) => (truck as { licensePlate?: string } | null)?.licensePlate ?? null,
      create: async (tx) => {
        const key = rawPlate.toUpperCase().replace(/[^A-Z0-9]/g, '');
        const [tombstoned] = await tx.select().from(s.trucks)
          .where(and(
            sql`regexp_replace(upper(${s.trucks.licensePlate}), '[^A-Z0-9]', '', 'g') = ${key}`,
            isNotNull(s.trucks.deletedAt),
          ))
          .limit(1);
        if (!tombstoned) throw new ApiError(404, 'Không tìm thấy xe đã xóa nào giữ biển số này.');
        const [restored] = await tx.update(s.trucks)
          .set({ deletedAt: null, updatedAt: new Date() })
          .where(and(eq(s.trucks.id, tombstoned.id), isNotNull(s.trucks.deletedAt)))
          .returning();
        return restored;
      },
    });
    res.status(200).json({ ...result, replayed });
  }),
);

router.use('/trucks', createCrudRouter(s.trucks, truckSchema, { materialWritePath: '/api/trucks',
  searchableField: 'licensePlate',
  // "Chọn nhà xe → thấy biển số của nó" list filter (integer equality).
  filterFields: ['carrierId'],
  // Dispatchers may add new tractors (casbin route-scoped POST allowance) but
  // not edit or retire existing ones.
  beforeCreate: async (data, _req, tx) => {
    await H.assertUniqueCatalogString({ tx, scope: 'truck.license-plate', value: data.licensePlate, table: s.trucks, column: s.trucks.licensePlate, message: 'Biển số xe đầu kéo đã tồn tại',
      tombstoneMessage: (key) => `Biển số ${key} đã tồn tại trong thùng rác (xe đã xóa). Vui lòng khôi phục xe hoặc chọn biển số khác.` });
    await H.requireActiveCatalogRow(tx, 'trailer', s.trailers, data.currentTrailerId, 'Rơ-moóc liên kết không tồn tại hoặc đã ngưng dùng');
    // Same transfer semantics as the update hook — a NEW truck claiming a
    // held trailer clears the holder.
    const createTrailerId = data.currentTrailerId;
    if (createTrailerId != null) {
      await tx.update(s.trucks)
        .set({ currentTrailerId: null, updatedAt: new Date() })
        .where(eq(s.trucks.currentTrailerId, Number(createTrailerId)));
    }
    await assertActiveCarrier(tx, data.carrierId);
    return syncTrailerFields(data);
  },
  beforeUpdate: async (id, data, _req, tx) => {
    if (data.licensePlate !== undefined) {
      await H.assertUniqueCatalogString({ tx, scope: 'truck.license-plate', value: data.licensePlate, id, table: s.trucks, column: s.trucks.licensePlate, message: 'Biển số xe đầu kéo đã tồn tại' });
    }
    if (data.currentTrailerId !== undefined) {
      await H.requireActiveCatalogRow(tx, 'trailer', s.trailers, data.currentTrailerId, 'Rơ-moóc liên kết không tồn tại hoặc đã ngưng dùng');
      // Transfer semantics: coupling T to THIS truck clears any OTHER truck's
      // link to T in the same transaction — without it the old truck's card
      // would keep displaying a trailer that moved. updatedAt bumps so a
      // concurrent editor of the cleared truck sees the version change.
      const trailerId = data.currentTrailerId;
      if (trailerId != null) {
        await tx.update(s.trucks)
          .set({ currentTrailerId: null, updatedAt: new Date() })
          .where(and(
            eq(s.trucks.currentTrailerId, Number(trailerId)),
            ne(s.trucks.id, id),
          ));
      }
    }
    await assertActiveCarrier(tx, data.carrierId);
    return data.currentTrailerId !== undefined ? syncTrailerFields(data) : data;
  },
  beforeDelete: (id, _req, tx) => H.lockCatalogDelete(tx, 'truck', id),
}));
router.use('/trailers', createCrudRouter(s.trailers, trailerSchema, { materialWritePath: '/api/trailers',
  searchableField: 'licensePlate',
  beforeCreate: async (data, _req, tx) => {
    await H.assertUniqueCatalogString({ tx, scope: 'trailer.license-plate', value: data.licensePlate, table: s.trailers, column: s.trailers.licensePlate, message: 'Biển số rơ-moóc đã tồn tại' });
    return data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    if (data.licensePlate !== undefined) {
      await H.assertUniqueCatalogString({ tx, scope: 'trailer.license-plate', value: data.licensePlate, id, table: s.trailers, column: s.trailers.licensePlate, message: 'Biển số rơ-moóc đã tồn tại' });
    }
    return data;
  },
  beforeDelete: (id, _req, tx) => H.lockCatalogDelete(tx, 'trailer', id),
}));
router.use('/routes', createCrudRouter(s.routes, routeSchema, { materialWritePath: '/api/routes',
  searchableFields: ['shortName', 'name'],
  // Keep the definition registered so legacy pending actions remain
  // reviewable/applicable, while all new route changes take effect directly.
  governance: {
    reasonLabel: 'tham số tuyến ảnh hưởng chi phí và định mức',
    shouldGovernCreate: () => false,
    shouldGovernUpdate: () => false,
    shouldGovernDelete: () => false,
  },
  beforeCreate: (data, req) => restrictRouteCreateForIntake(
    { ...data, shortName: data.shortName?.trim() || data.name.trim() },
    getUser(req).role,
  ),
  beforeUpdate: async (id, data, req, tx) => {
    const actor = getUser(req);
    data = restrictRouteUpdateForIntake(data, actor.role) as typeof data;
    if (data.name !== undefined && data.shortName === undefined) {
      const [current] = await tx.select({ shortName: s.routes.shortName })
        .from(s.routes)
        .where(eq(s.routes.id, id))
        .limit(1);
      if (!current?.shortName.trim()) data.shortName = data.name.trim();
    }
    return data;
  },
  beforeDelete: async (id, req, tx) => {
    const actor = getUser(req);
    if ([Role.CUS, Role.DISPATCHER].includes(actor.role)) {
      const [row] = await tx.select({ createdAt: s.routes.createdAt })
        .from(s.routes).where(eq(s.routes.id, id)).limit(1);
      if (row && Date.now() - row.createdAt.getTime() > 24 * 60 * 60 * 1000) {
        throw new ApiError(403, 'Chỉ được xóa tuyến đường trong vòng 1 ngày sau khi tạo.');
      }
    }
    await H.lockCatalogDelete(tx, 'route', id);
  },
}));
router.use('/cargo-types', createCrudRouter(s.cargoTypes, cargoTypeSchema, { materialWritePath: '/api/cargo-types',
  beforeDelete: (id, _req, tx) => H.lockCatalogDelete(tx, 'cargo-type', id),
}));
router.use('/container-types', createCrudRouter(s.containerTypes, containerTypeSchema, { materialWritePath: '/api/container-types',
  searchableField: 'name',
  beforeCreate: async (data, _req, tx) => {
    await H.assertUniqueCatalogString({ tx, scope: 'container-type.code', value: data.code, table: s.containerTypes, column: s.containerTypes.code, message: 'Mã loại container đã tồn tại' });
    return data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    if (data.code !== undefined) {
      await H.assertUniqueCatalogString({ tx, scope: 'container-type.code', value: data.code, id, table: s.containerTypes, column: s.containerTypes.code, message: 'Mã loại container đã tồn tại' });
    }
    return data;
  },
  beforeDelete: (id, _req, tx) => H.lockCatalogDelete(tx, 'container-type', id),
}));
router.use('/seal-types', createCrudRouter(s.sealTypes, sealTypeSchema, { materialWritePath: '/api/seal-types', searchableField: 'name' }));
// K4.61 (SIL-1046): the ports update hooks hand the locked before-row from
// beforeUpdate to afterUpdate through this per-request map (same Request
// object on both hooks; the delete call keeps finished requests from piling).
const portUpdateBefore = new WeakMap<object, Record<string, unknown>>();

router.use('/ports', createCrudRouter(s.ports, portSchema, { materialWritePath: '/api/ports',
  searchableField: 'name',
  beforeCreate: async (data, _req, tx) => {
    await H.assertUniqueCatalogString({ tx, scope: 'port.code', value: data.code, table: s.ports, column: s.ports.code, message: 'Mã cảng đã tồn tại' });
    await H.assertDispatchZoneCode(tx, data.dispatchZone);
    return data;
  },
  beforeUpdate: async (id, data, req, tx) => {
    if (data.code !== undefined) {
      await H.assertUniqueCatalogString({ tx, scope: 'port.code', value: data.code, id, table: s.ports, column: s.ports.code, message: 'Mã cảng đã tồn tại' });
    }
    await H.assertDispatchZoneCode(tx, data.dispatchZone);
    // K4.61 (SIL-1046): the afterUpdate notification needs the OLD row to
    // name what changed — captured here inside the same write transaction
    // and handed over through the per-request WeakMap below.
    const [before] = await tx.select().from(s.ports).where(eq(s.ports.id, id)).limit(1);
    if (before) portUpdateBefore.set(req, before as unknown as Record<string, unknown>);
    return data;
  },
  afterUpdate: async (item, _data, req, tx) => {
    const before = portUpdateBefore.get(req);
    portUpdateBefore.delete(req);
    if (!before) return;
    await notifyPortReferences(tx, before, item as unknown as Record<string, unknown>);
  },
  // SIL-1354 (K4.60 §4.3.6): a port is catalog data — deleting one that live
  // rows still reference silently rewrote history (Cảng Mipec went 404 under
  // 99 trips). The guard answers the same question as the usage read: any
  // live trip/container still lifting or dropping here refuses the delete
  // with 409 + the counted blast radius; a reference-free port deletes as
  // before. Discontinuation of a referenced port is an owner decision, not
  // an admin button.
  beforeDelete: async (id, _req, tx) => {
    const [port] = await tx.select({ name: s.ports.name })
      .from(s.ports)
      .where(and(eq(s.ports.id, id), isNull(s.ports.deletedAt)))
      .limit(1);
    if (!port) throw new ApiError(404, 'Cảng không tồn tại.');
    const [containerCount] = await tx.select({ count: sql<number>`count(*)` })
      .from(s.shipmentContainers)
      .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentContainers.shipmentId))
      .where(and(
        or(
          eq(s.shipmentContainers.pickupPortId, id),
          eq(s.shipmentContainers.dropoffPortId, id),
        ),
        isNull(s.shipments.deletedAt),
      ));
    const { trips, truncated } = await portReferenceTrips(tx, id, false);
    const containers = Number(containerCount?.count ?? 0);
    if (containers > 0 || trips.length > 0) {
      const tripLabel = truncated ? `≥${trips.length}` : `${trips.length}`;
      throw new ApiError(409, `Không thể xóa cảng/bãi "${port.name}" vì còn dữ liệu tham chiếu: ${tripLabel} chuyến, ${containers} container. Chỉ xóa cảng chưa có dữ liệu tham chiếu.`);
    }
    await H.lockCatalogDelete(tx, 'port', id);
  },
}));

/**
 * K4.61 (SIL-1046) — the pre-save "công việc đang tham chiếu cảng này" list.
 * The trips and containers that reference the port through the existing
 * shipment_containers lift/drop references, read live so the operator sees
 * the blast radius BEFORE saving, and the notification fan-out after the
 * save uses the same query shape.
 */
async function portReferenceTrips(executor: typeof db | Tx, portId: number, liveOnly: boolean): Promise<{
  trips: Array<{ id: number; tripCode: string | null; status: string | null; driverId: number | null; driverName: string | null }>;
  truncated: boolean;
}> {
  const conditions: SQL[] = [
    or(eq(s.shipmentContainers.pickupPortId, portId), eq(s.shipmentContainers.dropoffPortId, portId)) as SQL,
    isNull(s.trips.deletedAt) as SQL,
    // SIL-1046: shipment_containers carries no deleted_at of its own — a
    // container tombstones through its lot. A deleted lot's references are
    // dead work: never counted, never notified.
    isNull(s.shipments.deletedAt) as SQL,
  ];
  if (liveOnly) conditions.push(inArray(s.trips.status, ['CREATED', 'IN_TRANSIT']) as SQL);
  // Probe one row past the cap: the usage endpoint must SAY when it capped
  // (truncated) instead of silently presenting 200 as the whole truth.
  const rows = await executor.selectDistinct({
    id: s.trips.id,
    tripCode: s.trips.tripCode,
    status: s.trips.status,
    driverId: s.trips.driverId,
    driverName: s.users.fullName,
  })
    .from(s.trips)
    .innerJoin(s.tripContainers, eq(s.tripContainers.tripId, s.trips.id))
    .innerJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.tripContainers.sourceShipmentContainerId))
    .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentContainers.shipmentId))
    .leftJoin(s.drivers, eq(s.drivers.id, s.trips.driverId))
    .leftJoin(s.users, eq(s.users.id, s.drivers.userId))
    .where(and(...conditions))
    .limit(201);
  return { trips: rows.slice(0, 200), truncated: rows.length > 200 };
}

/** After a port edit, notify the drivers of the live trips hauling through
 *  this port plus the Ops role — the K4.61 "thông báo lái xe/Ops" leg, on
 *  the app's existing in-app notification channel (SYSTEM_ANNOUNCEMENT).
 *
 *  SIL-1205: the notification names the changed field in the business word
 *  the driver knows ("tên", "mã") — the raw column key ("name") must never
 *  reach the notification body. The composer lives in
 *  ./port-change-notification so the rule is unit-pinned. */
async function notifyPortReferences(tx: Tx, before: Record<string, unknown>, after: Record<string, unknown>) {
  const changedFields = portChangedFields(before, after);
  if (changedFields.length === 0) return;
  const portLabel = `Cảng/bãi "${String(after.name ?? before.name ?? '')}"`;
  const changeSummary = portChangeSummary(before, after);
  const notice = portChangeNotice(portLabel, changeSummary);
  const { trips } = await portReferenceTrips(tx, Number(after.id), true);
  for (const trip of trips) {
    if (trip.driverId == null) continue;
    await persistNotificationInTx(tx, {
      type: NotificationType.SYSTEM_ANNOUNCEMENT,
      title: 'Cảng/bãi vừa được cập nhật',
      message: `${notice} Chuyến ${trip.tripCode} của bạn tham chiếu cảng này — kiểm tra lại địa điểm nâng/hạ trước khi chạy.`,
      relatedEntityType: 'trip',
      relatedEntityId: trip.id,
      targetDriverId: trip.driverId,
    });
  }
  await persistNotificationInTx(tx, {
    type: NotificationType.SYSTEM_ANNOUNCEMENT,
    title: 'Cảng/bãi vừa được cập nhật',
    message: `${notice} ${trips.length} chuyến đang chạy tham chiếu cảng này.`,
    relatedEntityType: 'port',
    relatedEntityId: Number(after.id),
    targetRoles: ['OPS'],
  });
}

// K4.61 (SIL-1046): the pre-save usage read — same resource guard as the
// catalog router mount ('config' read).
router.get('/ports/:id/usage', asyncHandler(async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, 'id không hợp lệ.');
  const [port] = await db.select({ id: s.ports.id, name: s.ports.name })
    .from(s.ports)
    .where(and(eq(s.ports.id, id), isNull(s.ports.deletedAt)))
    .limit(1);
  if (!port) throw new ApiError(404, 'Cảng không tồn tại.');
  // SIL-1046: count only LIVE references — containers tombstone through
  // their lot (shipments.deleted_at), so a deleted lot's containers must not
  // inflate the blast radius.
  const [containerCount] = await db.select({ count: sql<number>`count(*)` })
    .from(s.shipmentContainers)
    .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentContainers.shipmentId))
    .where(and(
      or(
        eq(s.shipmentContainers.pickupPortId, id),
        eq(s.shipmentContainers.dropoffPortId, id),
      ),
      isNull(s.shipments.deletedAt),
    ));
  const { trips, truncated } = await portReferenceTrips(db, id, false);
  res.json({
    port,
    containerCount: Number(containerCount?.count ?? 0),
    tripCount: trips.length,
    activeTrips: trips.filter((trip) => trip.status === 'CREATED' || trip.status === 'IN_TRANSIT').length,
    trips,
    truncated,
  });
}));
router.use('/forwarder-expense-types', createCrudRouter(s.forwarderExpenseTypes, forwarderExpenseTypeSchema, { materialWritePath: '/api/forwarder-expense-types',
  searchableField: 'name',
  governance: {
    reasonLabel: 'chính sách chứng từ và hạn mức chi hộ',
    shouldGovernCreate: () => true,
    shouldGovernUpdate: (_id, data, _req, current) => H.hasMaterialForwarderExpenseTypeUpdate(data, current),
    shouldGovernDelete: () => true,
  },
  beforeCreate: async (data, _req, tx) => {
    await H.assertUniqueCatalogString({ tx, scope: 'forwarder-expense-type.code', value: data.code, table: s.forwarderExpenseTypes, column: s.forwarderExpenseTypes.code, message: 'Mã loại chi phí giao nhận đã tồn tại' });
    return H.withForwarderExpenseTypePolicyDefaults(null, data, tx);
  },
  beforeUpdate: async (id, data, _req, tx) => {
    if (data.code !== undefined) {
      await H.assertUniqueCatalogString({ tx, scope: 'forwarder-expense-type.code', value: data.code, id, table: s.forwarderExpenseTypes, column: s.forwarderExpenseTypes.code, message: 'Mã loại chi phí giao nhận đã tồn tại' });
    }
    return H.withForwarderExpenseTypePolicyDefaults(id, data, tx);
  },
}));
router.use('/pricing-tables', createCrudRouter(s.pricingTables, pricingTableSchema, { materialWritePath: '/api/pricing-tables',
  beforeCreate: pricingTableBeforeCreate,
  beforeUpdate: pricingTableBeforeUpdate,
  governance: {
    reasonLabel: 'bảng giá cước',
  },
}));

// FB-090: Bảng giá cước trả nhà xe — (tuyến × loại xe × [nhà xe NULL = giá
// chung]) → giá trả. Duplicate guard mirrors pricing-tables: one row per
// lane per effectiveDate, split by generic vs supplier-specific partial
// lanes (matching the DB's two partial unique indexes).
router.use('/carrier-route-pricing', createCrudRouter(s.carrierRoutePricing, carrierRoutePricingSchema, { materialWritePath: '/api/carrier-route-pricing',
  beforeCreate: async (data, _req, tx) => {
    await assertCarrierPricingLaneFree(tx, data);
    return data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    const [current] = await tx.select().from(s.carrierRoutePricing).where(eq(s.carrierRoutePricing.id, id)).limit(1);
    if (!current) throw new ApiError(404, 'Không tìm thấy bảng giá trả nhà xe');
    const final = { ...current, ...data };
    // Clearing back to generic or moving to a specific nhà xe both change
    // the lane — validate the final supplierId shape explicitly.
    if (final.supplierId != null && !Number.isInteger(final.supplierId)) {
      throw new ApiError(400, 'Nhà xe không hợp lệ');
    }
    await assertCarrierPricingLaneFree(tx, final, id);
    return data;
  },
  governance: {
    reasonLabel: 'bảng giá cước trả nhà xe',
  },
}));
router.use('/road-allowances', createCrudRouter(s.roadAllowances, roadAllowanceSchema, { materialWritePath: '/api/road-allowances',
  beforeCreate: async (data, _req, tx) => {
    await H.requireActiveCatalogRow(tx, 'route', s.routes, data.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
    await lockApplicationOwnedUniqueness(tx, 'catalog.road-allowance.route-type', [data.routeId, data.trailerType]);
    const [duplicate] = await tx.select({ id: s.roadAllowances.id }).from(s.roadAllowances)
      .where(and(eq(s.roadAllowances.routeId, data.routeId), eq(s.roadAllowances.trailerType, data.trailerType), isNull(s.roadAllowances.deletedAt)))
      .limit(1);
    if (duplicate) throw new ApiError(409, 'Phụ cấp cho tuyến và loại rơ-moóc này đã tồn tại');
    return data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    const [current] = await tx.select().from(s.roadAllowances).where(eq(s.roadAllowances.id, id)).limit(1);
    if (!current) throw new ApiError(404, 'Không tìm thấy phụ cấp đường');
    const final = { ...current, ...data };
    await H.requireActiveCatalogRow(tx, 'route', s.routes, final.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
    await lockApplicationOwnedUniqueness(tx, 'catalog.road-allowance.route-type', [final.routeId, final.trailerType]);
    const [duplicate] = await tx.select({ id: s.roadAllowances.id }).from(s.roadAllowances)
      .where(and(eq(s.roadAllowances.routeId, final.routeId), eq(s.roadAllowances.trailerType, final.trailerType), isNull(s.roadAllowances.deletedAt), ne(s.roadAllowances.id, id)))
      .limit(1);
    if (duplicate) throw new ApiError(409, 'Phụ cấp cho tuyến và loại rơ-moóc này đã tồn tại');
    return data;
  },
  governance: {
    reasonLabel: 'phụ cấp đường',
  },
}));
// Card 20261005 — giá một lần nâng/hạ theo cảng (phí Lạch Huyện). Một dòng
// cho mỗi cảng: `kindSlug` là cấu trúc (chỉ có một loại phí theo cảng) nên
// được ép ở cả create lẫn update, không bao giờ nhận từ người nhập.
router.use('/port-zone-surcharges', createCrudRouter(s.portZoneSurcharges, portZoneSurchargeSchema, { materialWritePath: '/api/port-zone-surcharges',
  searchableField: 'label',
  beforeCreate: async (data, _req, tx) => {
    const final = { ...data, kindSlug: ZONE_SURCHARGE_KIND };
    await H.requireActiveCatalogRow(tx, 'port', s.ports, final.portId, 'Cảng không tồn tại hoặc đã ngưng dùng');
    await lockApplicationOwnedUniqueness(tx, 'catalog.port-zone-surcharge.port-kind', [final.portId, final.kindSlug]);
    const [duplicate] = await tx.select({ id: s.portZoneSurcharges.id }).from(s.portZoneSurcharges)
      .where(and(eq(s.portZoneSurcharges.portId, final.portId), eq(s.portZoneSurcharges.kindSlug, final.kindSlug), isNull(s.portZoneSurcharges.deletedAt)))
      .limit(1);
    if (duplicate) throw new ApiError(409, 'Giá nâng/hạ cho cảng này đã tồn tại');
    return final as typeof data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    const [current] = await tx.select().from(s.portZoneSurcharges).where(eq(s.portZoneSurcharges.id, id)).limit(1);
    if (!current) throw new ApiError(404, 'Không tìm thấy giá nâng/hạ');
    const final = { ...current, ...data, kindSlug: ZONE_SURCHARGE_KIND };
    await H.requireActiveCatalogRow(tx, 'port', s.ports, final.portId, 'Cảng không tồn tại hoặc đã ngưng dùng');
    await lockApplicationOwnedUniqueness(tx, 'catalog.port-zone-surcharge.port-kind', [final.portId, final.kindSlug]);
    const [duplicate] = await tx.select({ id: s.portZoneSurcharges.id }).from(s.portZoneSurcharges)
      .where(and(eq(s.portZoneSurcharges.portId, final.portId), eq(s.portZoneSurcharges.kindSlug, final.kindSlug), isNull(s.portZoneSurcharges.deletedAt), ne(s.portZoneSurcharges.id, id)))
      .limit(1);
    if (duplicate) throw new ApiError(409, 'Giá nâng/hạ cho cảng này đã tồn tại');
    return { ...data, kindSlug: ZONE_SURCHARGE_KIND } as typeof data;
  },
  governance: {
    reasonLabel: 'phí nâng/hạ theo cảng',
  },
}));

// Wave 1: pricing & fuel catalog CRUD routes. All behind the existing
// config RBAC (office staff: ADMIN/MANAGER/ACCOUNTANT).
router.use('/fuel-norms', createCrudRouter(s.fuelNorms, fuelNormSchema, { materialWritePath: '/api/fuel-norms',
  beforeCreate: async (data, _req, tx) => {
    await H.requireActiveCatalogRow(tx, 'route', s.routes, data.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
    await H.requireActiveCatalogRow(tx, 'truck', s.trucks, data.truckId, 'Xe đầu kéo không tồn tại hoặc đã ngưng dùng');
    return data;
  },
  beforeUpdate: async (_id, data, _req, tx) => {
    if (data.routeId !== undefined) await H.requireActiveCatalogRow(tx, 'route', s.routes, data.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
    if (data.truckId !== undefined) await H.requireActiveCatalogRow(tx, 'truck', s.trucks, data.truckId, 'Xe đầu kéo không tồn tại hoặc đã ngưng dùng');
    return data;
  },
  governance: {
    reasonLabel: 'định mức nhiên liệu',
  },
}));
router.use('/weight-pricing-tiers', createCrudRouter(s.weightPricingTiers, weightPricingTierSchema, { materialWritePath: '/api/weight-pricing-tiers',
  beforeCreate: async (data, _req, tx) => {
    await H.requireActiveCatalogRow(tx, 'route', s.routes, data.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
    await H.requireActiveCatalogRow(tx, 'cargo-type', s.cargoTypes, data.cargoTypeId, 'Loại hàng không tồn tại hoặc đã ngưng dùng');
    return data;
  },
  beforeUpdate: async (_id, data, _req, tx) => {
    if (data.routeId !== undefined) await H.requireActiveCatalogRow(tx, 'route', s.routes, data.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
    if (data.cargoTypeId !== undefined) await H.requireActiveCatalogRow(tx, 'cargo-type', s.cargoTypes, data.cargoTypeId, 'Loại hàng không tồn tại hoặc đã ngưng dùng');
    return data;
  },
  governance: {
    reasonLabel: 'bậc giá theo trọng lượng',
  },
}));
router.use('/lift-pricing', createCrudRouter(s.liftPricing, liftPricingSchema, { materialWritePath: '/api/lift-pricing',
  beforeCreate: async (data, _req, tx) => {
    await H.requireActiveCatalogRow(tx, 'port', s.ports, data.portId, 'Cảng không tồn tại hoặc đã ngưng dùng');
    await H.requireActiveCatalogRow(tx, 'container-type', s.containerTypes, data.containerTypeId, 'Loại container không tồn tại hoặc đã ngưng dùng');
    await lockApplicationOwnedUniqueness(tx, 'catalog.lift-pricing.selector', [data.portId, data.containerTypeId, data.direction, data.loadState, data.effectiveDate]);
    const [duplicate] = await tx.select({ id: s.liftPricing.id }).from(s.liftPricing)
      .where(and(
        eq(s.liftPricing.portId, data.portId), eq(s.liftPricing.containerTypeId, data.containerTypeId),
        eq(s.liftPricing.direction, data.direction), eq(s.liftPricing.loadState, data.loadState),
        eq(s.liftPricing.effectiveDate, data.effectiveDate), isNull(s.liftPricing.deletedAt),
      )).limit(1);
    if (duplicate) throw new ApiError(409, 'Giá nâng hạ cho phạm vi và ngày hiệu lực này đã tồn tại');
    return data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    const [current] = await tx.select().from(s.liftPricing).where(eq(s.liftPricing.id, id)).limit(1);
    if (!current) throw new ApiError(404, 'Không tìm thấy giá nâng hạ');
    const final = { ...current, ...data };
    await H.requireActiveCatalogRow(tx, 'port', s.ports, final.portId, 'Cảng không tồn tại hoặc đã ngưng dùng');
    await H.requireActiveCatalogRow(tx, 'container-type', s.containerTypes, final.containerTypeId, 'Loại container không tồn tại hoặc đã ngưng dùng');
    await lockApplicationOwnedUniqueness(tx, 'catalog.lift-pricing.selector', [final.portId, final.containerTypeId, final.direction, final.loadState, final.effectiveDate]);
    const [duplicate] = await tx.select({ id: s.liftPricing.id }).from(s.liftPricing)
      .where(and(
        eq(s.liftPricing.portId, final.portId), eq(s.liftPricing.containerTypeId, final.containerTypeId),
        eq(s.liftPricing.direction, final.direction), eq(s.liftPricing.loadState, final.loadState),
        eq(s.liftPricing.effectiveDate, final.effectiveDate), isNull(s.liftPricing.deletedAt), ne(s.liftPricing.id, id),
      )).limit(1);
    if (duplicate) throw new ApiError(409, 'Giá nâng hạ cho phạm vi và ngày hiệu lực này đã tồn tại');
    return data;
  },
  governance: {
    reasonLabel: 'giá nâng hạ',
  },
}));

// ─── Auto freight pricing engine config (Phương án tính cước tự động) ───────
// Docx §2-A/B/C + §5-1. RBAC rides the config casbin tree (ADMIN wildcard,
// MANAGER/ACCOUNTANT write; DISPATCHER read) exactly like the fuel-norms
// mounts above; the CUS fuel-price entry allowance is a route-scoped bypass
// in the casbin middleware (docx §5-1 names Kế toán/CUS as the entrants).

// Fuel price periods — single-record entry [Ngày hiệu lực][Giá dầu DO/lít].
// Adding a row starts a new period; effectiveFrom is the unique key (409 on
// duplicate via the PG index). Ordered chronologically for the entry screen.
// Deliberately NOT maker-checker governed: docx §5-1 frames this as routine
// market-data entry by "Kế toán/CUS" (a governed flow would reject the CUS
// maker — GOVERNANCE_CREATE is financial-trio only); the heavier contract
// surfaces (rate terms, norms) below stay governed.
// Fuel-price list enrichment: the audit contract ("ai nhập 28.000đ từ 19/9?")
// needs the entrant's NAME on the wire — raw ids never render as UI text.
// Mounted before the factory so the GET serves the joined name while the
// factory keeps handling writes.
router.get('/fuel-price-periods', asyncHandler(async (_req: Request, res: Response) => {
  const rows = await db.select({
    id: s.fuelPricePeriods.id,
    unitPrice: s.fuelPricePeriods.unitPrice,
    priceBasis: s.fuelPricePeriods.priceBasis,
    effectiveFrom: s.fuelPricePeriods.effectiveFrom,
    effectiveTo: s.fuelPricePeriods.effectiveTo,
    sourceNote: s.fuelPricePeriods.sourceNote,
    createdBy: s.fuelPricePeriods.createdBy,
    createdByName: sql<string | null>`coalesce(${s.users.fullName}, ${s.users.username})`,
  })
    .from(s.fuelPricePeriods)
    .leftJoin(s.users, eq(s.users.id, s.fuelPricePeriods.createdBy))
    // Soft-deleted periods must not render as "Sắp áp dụng": the pricing engine
    // already ignores them (isNull below mirrors the engine's own selection),
    // so the audit list would otherwise show ghost rows the engine never uses.
    .where(isNull(s.fuelPricePeriods.deletedAt))
    .orderBy(s.fuelPricePeriods.effectiveFrom);
  res.json({ items: rows, total: rows.length, page: 1, pageSize: Math.max(rows.length, 1) });
}));

// Card 20260922_61 (ruling 8): kế toán owns the fuel-period catalog. CUS
// stays an entrant per the Phương án tính cước docx §5-1 (the casbin
// route-scoped CUS bridge below the config mount encodes the same contract)
// — dropping CUS here regressed the config-routes suite's §5-1 pin.
router.use('/fuel-price-periods', requireRoles(Role.ADMIN, Role.ACCOUNTANT, Role.CUS), createCrudRouter(s.fuelPricePeriods, fuelPricePeriodSchema, { materialWritePath: '/api/fuel-price-periods',
  orderByField: 'effectiveFrom',
  // The factory stamps the idempotency record, not the entity row — the fuel
  // entry must remember WHO entered it (audit attribution, card _57).
  beforeCreate: async (data, req) => ({ ...data, createdBy: getUser(req).userId }),
  // Card 20260922_61 (ruling 8, amended SIL-1106/K2.165): a new fuel period
  // opens the "ĐỒNG Ý CẬP NHẬT BÁO GIÁ" workflow — every customer with an
  // active quotation gets a PENDING approval row. The rows drive only the
  // quotation-version workflow (K5.24: Đồng ý sinh một phiên bản báo giá
  // mới); the pricing engine selects the period purely by effective date
  // (KB §2.4.5–§2.4.6) and never blocks or defers the market fuel price on
  // them.
  afterCreate: async (item, _data, _req, tx) => {
    await spawnQuotationFuelApprovals(item.id, tx);
  },
}));

// Freight rate terms — one contract block per customer × route. The pct/abs
// threshold XOR cannot live in a superRefine (the crud factory takes a plain
// ZodObject — see the ancillary-revenue note above), so it is enforced as
// ApiError-throwing hooks. Updates must merge the patch against the current
// row because an edit form may send only one threshold while the stored row
// carries the other.
router.use('/freight-rate-terms', createCrudRouter(s.freightRateTerms, freightRateTermSchema, { materialWritePath: '/api/freight-rate-terms',
  orderByField: 'effectiveDate',
  beforeCreate: async (data, _req, tx) => {
    // Three-state threshold confirmation (20260917_11): mode and values must
    // agree. 'UNSET' (nothing customer-confirmed yet) is a legal creation
    // state — the ENGINE refuses to auto-apply fuel prices to it (PRD §8:
    // never read an empty cell as "always adjust"), not this route.
    requireThresholdModeConsistency(
      data.surchargeThresholdMode ?? 'UNSET',
      data.surchargeThresholdPct ?? null,
      data.surchargeThresholdAbs ?? null,
    );
    await H.requireActiveCatalogRow(tx, 'customer', s.customers, data.customerId, 'Khách hàng không tồn tại hoặc đã ngưng dùng');
    await H.requireActiveCatalogRow(tx, 'route', s.routes, data.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
    return data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    const [current] = await tx.select().from(s.freightRateTerms)
      .where(eq(s.freightRateTerms.id, id)).limit(1);
    if (!current) throw new ApiError(404, 'Không tìm thấy điều khoản cước');
    requireThresholdModeConsistency(
      data.surchargeThresholdMode ?? current.surchargeThresholdMode,
      data.surchargeThresholdPct !== undefined ? data.surchargeThresholdPct : current.surchargeThresholdPct,
      data.surchargeThresholdAbs !== undefined ? data.surchargeThresholdAbs : current.surchargeThresholdAbs,
    );
    if (data.customerId !== undefined) await H.requireActiveCatalogRow(tx, 'customer', s.customers, data.customerId, 'Khách hàng không tồn tại hoặc đã ngưng dùng');
    if (data.routeId !== undefined) await H.requireActiveCatalogRow(tx, 'route', s.routes, data.routeId, 'Tuyến đường không tồn tại hoặc đã ngưng dùng');
    return data;
  },
  governance: {
    reasonLabel: 'điều khoản cước',
  },
}));

// Fuel consumption norms — revenue-side liters/km per vehicle size class.
router.use('/fuel-consumption-norms', createCrudRouter(s.fuelConsumptionNorms, fuelConsumptionNormSchema, { materialWritePath: '/api/fuel-consumption-norms',
  orderByField: 'effectiveDate',
  beforeCreate: async (data, _req, tx) => {
    await H.requireActiveCatalogRow(tx, 'vehicle-size-class', s.vehicleSizeClasses, data.vehicleSizeClassId, 'Loại xe không tồn tại hoặc đã ngưng dùng');
    return data;
  },
  beforeUpdate: async (_id, data, _req, tx) => {
    if (data.vehicleSizeClassId !== undefined) {
      await H.requireActiveCatalogRow(tx, 'vehicle-size-class', s.vehicleSizeClasses, data.vehicleSizeClassId, 'Loại xe không tồn tại hoặc đã ngưng dùng');
    }
    return data;
  },
  governance: {
    reasonLabel: 'định mức tiêu hao dầu',
  },
}));

// Vehicle size class catalog — the FK-able taxonomy behind pricing rate keys.
// Codes are immutable: pricing_tables.rate_key and engine lookups key on them.
router.use('/vehicle-size-classes', createCrudRouter(s.vehicleSizeClasses, vehicleSizeClassSchema, { materialWritePath: '/api/vehicle-size-classes',
  orderByField: 'sortOrder',
  beforeUpdate: async (id, data, req, tx) => {
    const [current] = await tx.select({ code: s.vehicleSizeClasses.code })
      .from(s.vehicleSizeClasses).where(eq(s.vehicleSizeClasses.id, id)).limit(1);
    if (!current) throw new ApiError(404, 'Không tìm thấy loại xe');
    if ('code' in (req.body ?? {}) && req.body?.code !== current.code) {
      throw new ApiError(400, 'Mã loại xe không thể thay đổi sau khi tạo.');
    }
    return data;
  },
  governance: {
    reasonLabel: 'loại xe',
  },
}));
// M2.5: ancillary revenue with refund validation. Refunds (negative amounts)
// require a non-empty note. The createCrudRouter doesn't support superRefine
// (its type expects AnyZodObject), so we validate the refund rule as a
// beforeCreate/beforeUpdate hook that throws ApiError when the rule is violated.
const ancillaryRevenueRouter = createCrudRouter(s.ancillaryRevenue, ancillaryRevenueSchema, { materialWritePath: '/api/ancillary-revenue',
  governance: {
    reasonLabel: 'doanh thu bổ sung',
  },
  beforeCreate: async (data, _req, tx) => {
    if (Number(data.amount) < 0 && (!data.note || !String(data.note).trim())) {
      throw new ApiError(400, 'Lý do hoàn tiền là bắt buộc khi số tiền âm');
    }
    await H.requireActiveCatalogRow(tx, 'customer', s.customers, data.customerId, 'Khách hàng không tồn tại hoặc đã ngưng dùng');
    await H.requireExistingRow(tx, 'shipment', s.shipments, data.shipmentId, 'Lô hàng liên kết không tồn tại');
    await H.requireExistingRow(tx, 'trip', s.trips, data.tripId, 'Chuyến xe liên kết không tồn tại');
    return data;
  },
  beforeUpdate: async (_id, data, _req, tx) => {
    if (data.amount !== undefined && Number(data.amount) < 0 && (!data.note || !String(data.note).trim())) {
      throw new ApiError(400, 'Lý do hoàn tiền là bắt buộc khi số tiền âm');
    }
    if (data.customerId !== undefined) await H.requireActiveCatalogRow(tx, 'customer', s.customers, data.customerId, 'Khách hàng không tồn tại hoặc đã ngưng dùng');
    if (data.shipmentId !== undefined) await H.requireExistingRow(tx, 'shipment', s.shipments, data.shipmentId, 'Lô hàng liên kết không tồn tại');
    if (data.tripId !== undefined) await H.requireExistingRow(tx, 'trip', s.trips, data.tripId, 'Chuyến xe liên kết không tồn tại');
    return data;
  },
});
router.use('/ancillary-revenue', ancillaryRevenueRouter);

router.get('/penalty-reasons/stats', asyncHandler(async (req: Request, res: Response) => {
  res.json(await getPenaltyStats());
}));
router.use('/penalty-reasons', createCrudRouter(s.penaltyReasons, penaltyReasonSchema, { materialWritePath: '/api/penalty-reasons',
  governance: {
    reasonLabel: 'mức phạt mặc định',
    shouldGovernCreate: (data) => H.hasMaterialPenaltyReasonChange(data as PenaltyReasonPayload),
    shouldGovernUpdate: (_id, data, _req, current) => H.hasMaterialPenaltyReasonUpdate(data as PenaltyReasonPayload, current),
    shouldGovernDelete: () => true,
  },
}));
router.use('/management-fees', createCrudRouter(s.managementFees, managementFeeSchema, { materialWritePath: '/api/management-fees',
  deleteMode: 'hard',
  governance: {
    reasonLabel: 'phí quản lý',
  },
  afterCreate: async () => { cacheInvalidatePattern(REPORT_CACHE_KEYS.pnlPattern); },
  afterUpdate: async () => { cacheInvalidatePattern(REPORT_CACHE_KEYS.pnlPattern); },
  afterDelete: async () => { cacheInvalidatePattern(REPORT_CACHE_KEYS.pnlPattern); },
}));
// Cap-table is amount-based: percentages are derived as
// contribution_amount / sum(contribution_amount) per snapshot, so totals are
// always 100% by construction and there's no separate over-allocation check.
router.use('/cap-table', createCrudRouter(s.capTableHistory, capTableSchema, { materialWritePath: '/api/cap-table',
  deleteMode: 'hard',
  governance: {
    reasonLabel: 'tỷ lệ phân chia vốn',
  },
}));
// F3 — per-vehicle cap table. Same CRUD pattern; clients filter by truckId via
// the `search`-style list query (the factory's GET passes through query
// params, and the per-truck editor fetches `/config/truck-cap?truckId=X`).
router.use('/truck-cap', createCrudRouter(s.truckCapTable, truckCapSchema, { materialWritePath: '/api/truck-cap',
  deleteMode: 'hard',
  governance: {
    reasonLabel: 'tỷ lệ phân chia theo xe',
  },
}));
// Card 20260926_58 (CHIEF): the subcontractor directory's status pills must
// count the WHOLE filtered dataset, never the current pagination chunk
// ('ĐANG HOẠT ĐỘNG (TRANG NÀY)' was the reported anti-pattern). One grouped
// census + per-carrier assigned-vehicle counts (trucks.carrier_id = the
// supplier's linked customer), both scoped to live rows.
// Card 071026141610: the ACCOUNTANT nav branch serves BOTH /customers and
// /suppliers, but ACCOUNTANT was missing from this guard, so an accountant
// loaded the directory and then got 403 on the counts — the KPI/stat cards
// fell back to their 'Không thể tải số liệu' hint. Read-only census.
router.get(
  '/suppliers/status-counts',
  requireRoles(Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT, Role.DISPATCHER, Role.CUS),
  asyncHandler(async (_req: Request, res: Response) => {
    const [statusRows, vehicleRows] = await Promise.all([
      db.select({ status: s.suppliers.status, count: sql<number>`count(*)::int` })
        .from(s.suppliers)
        .where(isNull(s.suppliers.deletedAt))
        .groupBy(s.suppliers.status),
      db.select({ carrierId: s.trucks.carrierId, count: sql<number>`count(*)::int` })
        .from(s.trucks)
        .where(and(isNull(s.trucks.deletedAt), isNotNull(s.trucks.carrierId)))
        .groupBy(s.trucks.carrierId),
    ]);
    const byStatus: Record<string, number> = {};
    let all = 0;
    for (const row of statusRows) {
      byStatus[row.status] = row.count;
      all += row.count;
    }
    const vehicles: Record<string, number> = {};
    for (const row of vehicleRows) {
      if (row.carrierId != null) vehicles[String(row.carrierId)] = row.count;
    }
    res.json({ all, active: byStatus['ACTIVE'] ?? 0, inactive: (byStatus['INACTIVE'] ?? 0) + (byStatus['SUSPENDED'] ?? 0), vehicles });
  }),
);

router.use('/suppliers', createCrudRouter(s.suppliers, supplierSchema, { materialWritePath: '/api/suppliers',
  // Same identifier-search gap as /customers (taxCode/phone were sortable
  // but not searchable) — see the 2026-09-10 customer report.
  searchableFields: ['shortName', 'name', 'taxCode', 'phone', 'contactPerson'],
  sortableColumns: {
    name: operationalName(s.suppliers.shortName, s.suppliers.name),
    contactPerson: s.suppliers.contactPerson,
    phone: s.suppliers.phone,
    taxCode: s.suppliers.taxCode,
    linkedCustomer: supplierLinkedCustomerNameSortSql,
    payable: supplierPayableSortSql,
    // Dispatch catalog "Loại"/"Trạng thái" columns. Empty-string guard folds an
    // empty types array into NULL so both sit in the nulls-last bucket.
    types: sql`nullif(array_to_string(${s.suppliers.types}, ', '), '')`,
    status: s.suppliers.status,
  },
  // Dispatchers allocate external capacity from this catalog; they may add
  // subcontractors (casbin route-scoped POST allowance) while updates/deletes
  // stay with MANAGER/ACCOUNTANT/ADMIN.
  // Keep the definition registered so legacy pending actions remain
  // reviewable/applicable, while all new supplier changes take effect directly.
  governance: {
    reasonLabel: 'cấu hình nhà cung cấp',
    shouldGovernCreate: () => false,
    shouldGovernUpdate: () => false,
    shouldGovernDelete: () => false,
  },
  beforeCreate: (data) => H.normalizeSupplierPayload(data),
  beforeUpdate: async (id, data) => H.normalizeSupplierPayload(data, id),
  afterCreate: async (item, data, _req, tx) => {
    await H.syncSupplierRelationsHook(tx, item, data);
    await H.syncSupplierTypesHook(tx, item, data);
  },
  afterUpdate: async (item, data, _req, tx) => {
    await H.syncSupplierRelationsHook(tx, item, data);
    await H.syncSupplierTypesHook(tx, item, data);
  },
  afterDelete: async (id, _req, tx) => {
    await tx.update(s.customers)
      .set({ linkedSupplierId: null, updatedAt: new Date() })
      .where(eq(s.customers.linkedSupplierId, id));
  },
  beforeDelete: (id, _req, tx) => H.lockCatalogDelete(tx, 'supplier', id),
}));
router.use('/expense-categories', createCrudRouter(s.expenseCategories, expenseCategorySchema, { materialWritePath: '/api/expense-categories',
  searchableField: 'name',
  governance: {
    reasonLabel: 'nhóm chi phí',
    shouldGovernCreate: () => true,
    // Policy fields use the direct versioned command for audit and invariants;
    // name-only changes use the ordinary update path.
    shouldGovernUpdate: (_id, data, _req, current) => H.hasMaterialExpenseCategoryUpdate(data as ExpenseCategoryPayload, current),
    shouldGovernDelete: () => true,
  },
  beforeDelete: (id, _req, tx) => H.lockCatalogDelete(tx, 'expense-category', id),
}));
// Debit-note templates — dedicated transactional router (NOT crud-factory) so the
// single-default invariant is enforced atomically. See the route file's header.
router.use('/debit-note-templates', debitNoteTemplatesRouter);
router.use('/tire-positions', createCrudRouter(s.tirePositions, tirePositionSchema, { materialWritePath: '/api/tire-positions',
  searchableField: 'name',
  beforeCreate: async (data, _req, tx) => {
    await H.assertUniqueCatalogString({ tx, scope: 'tire-position.name', value: data.name, table: s.tirePositions, column: s.tirePositions.name, message: 'Vị trí lốp đã tồn tại' });
    return data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    if (data.name !== undefined) {
      await H.assertUniqueCatalogString({ tx, scope: 'tire-position.name', value: data.name, id, table: s.tirePositions, column: s.tirePositions.name, message: 'Vị trí lốp đã tồn tại' });
    }
    return data;
  },
}));

// Drivers — special handling (includes user_id, no delete per spec §4.2)
router.use('/drivers', createCrudRouter(s.drivers, driverSchema, { materialWritePath: '/api/drivers',
  searchableField: 'name',
  disableDelete: true,
  // Dispatchers may add drivers to staff dispatch plans (casbin route-scoped
  // POST allowance); salary/insurance fields remain governed for every role
  // (governance hooks below).
  governance: {
    reasonLabel: 'mức lương và bảo hiểm tài xế',
    shouldGovernCreate: (data) => H.hasMaterialDriverConfigChange(data as DriverPayload),
    shouldGovernUpdate: (_id, data, _req, current) => H.hasMaterialDriverUpdate(data as DriverPayload, current),
  },
}));

// ─── N1 — Tires ────────────────────────────────────────────────────────────
// Generic CRUD for the catalog (list/create/update/delete). The lifecycle
// transitions (install/remove) are dedicated endpoints below because they touch
// multiple fields atomically and validate the target truck exists.
router.use('/fleet/tires', createCrudRouter(s.tires, tireSchema, { materialWritePath: '/api/fleet/tires',
  searchableField: 'serial',
  maxLimit: 2000,
  deleteMode: 'hard',
  // A tire mounts on a truck OR a trailer — never both. installTireSchema
  // already enforces this on the lifecycle endpoint; mirror it on generic CRUD
  // create/update so a row can't be saved mounted on two vehicles at once.
  beforeCreate: async (data, _req, tx) => {
    if (data.truckId && data.trailerId) {
      throw new ApiError(400, 'Lốp chỉ lắp trên xe đầu kéo hoặc rơ-moóc, không cả hai');
    }
    await H.assertUniqueCatalogString({ tx, scope: 'tire.serial', value: data.serial, table: s.tires, column: s.tires.serial, message: 'Số sê-ri lốp đã tồn tại' });
    await H.requireActiveCatalogRow(tx, 'truck', s.trucks, data.truckId, 'Xe đầu kéo không tồn tại hoặc đã ngưng dùng');
    await H.requireActiveCatalogRow(tx, 'trailer', s.trailers, data.trailerId, 'Rơ-moóc không tồn tại hoặc đã ngưng dùng');
    await H.requireActiveCatalogRow(tx, 'supplier', s.suppliers, data.supplierId, 'Nhà cung cấp không tồn tại hoặc đã ngưng dùng');
    await assertTireSerialAvailable(data.serial);
    return data;
  },
  beforeUpdate: async (id, data, _req, tx) => {
    if (data.truckId && data.trailerId) {
      throw new ApiError(400, 'Lốp chỉ lắp trên xe đầu kéo hoặc rơ-moóc, không cả hai');
    }
    if (data.serial !== undefined) {
      await H.assertUniqueCatalogString({ tx, scope: 'tire.serial', value: data.serial, id, table: s.tires, column: s.tires.serial, message: 'Số sê-ri lốp đã tồn tại' });
    }
    if (data.truckId !== undefined) await H.requireActiveCatalogRow(tx, 'truck', s.trucks, data.truckId, 'Xe đầu kéo không tồn tại hoặc đã ngưng dùng');
    if (data.trailerId !== undefined) await H.requireActiveCatalogRow(tx, 'trailer', s.trailers, data.trailerId, 'Rơ-moóc không tồn tại hoặc đã ngưng dùng');
    if (data.supplierId !== undefined) await H.requireActiveCatalogRow(tx, 'supplier', s.suppliers, data.supplierId, 'Nhà cung cấp không tồn tại hoặc đã ngưng dùng');
    await assertTireSerialAvailable(data.serial, id);
    return data;
  },
}));

export default router;
