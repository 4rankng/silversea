import { z } from 'zod';

// ─── Quotation (Mẫu báo giá 1) — card 20260922_66 ──────────────────────────
// Quotation = a live-view FRAME over the running pricing parameters
// (operator ruling 2026-09-22 Q1): it never copies prices, norms, or fuel
// terms; it stores only what the parameter tables do not already hold —
// template identity, effective date, and the per-cell Hệ số. Per-trip money
// is frozen in freight_rate_snapshots at Ngày vận chuyển, so an independent
// quotation snapshot record would be a second source of truth.

/** Weight-band container classes (card _58 catalog: 20.0t = HEAVY). */
export const QUOTATION_CONTAINER_CLASS_CODES = ['CONT20.LIGHT', 'CONT20.HEAVY', 'CONT40.LIGHT', 'CONT40.HEAVY'] as const;

export function isQuotationContainerClass(code: string): boolean {
  return code === 'CONT20' || code === 'CONT40' || (QUOTATION_CONTAINER_CLASS_CODES as readonly string[]).includes(code);
}

/** Base (norm-carrying) class of a container split: 'CONT20.HEAVY' → 'CONT20'. */
const QUOTATION_BASE_OF: Record<string, string> = {
  'CONT20.LIGHT': 'CONT20',
  'CONT20.HEAVY': 'CONT20',
  'CONT40.LIGHT': 'CONT40',
  'CONT40.HEAVY': 'CONT40',
};

export function quotationBaseClassCode(code: string): string {
  return QUOTATION_BASE_OF[code] ?? code;
}

/** Grid column identity: the vehicle size class code. */
export interface QuotationColumnKey {
  vehicleSizeClassCode: string;
}

// Canonical Mẫu-báo-giá-1 column layout — 7 truck classes + 4 container
// weight classes. Column order matches the customer file; container codes
// follow card _58's catalog (CONT20.LIGHT/.HEAVY, CONT40.LIGHT/.HEAVY).
// K10.39 (SIL-973): Xe 15T (vehicle_size_classes id 7, 'Xe 15 tấn') sits in
// the customer file's 1.25T…15T ladder — the frame must carry the row too;
// a price-less cell renders '—' + 'Thiếu giá 15T' (QuotationRouteBlock).
export const QUOTATION_GRID_COLUMNS: readonly (QuotationColumnKey & { label: string })[] = [
  { vehicleSizeClassCode: '1.25T', label: 'Xe 1.25T' },
  { vehicleSizeClassCode: '2.5T', label: 'Xe 2.5T' },
  { vehicleSizeClassCode: '3.5T', label: 'Xe 3.5T' },
  { vehicleSizeClassCode: '5T', label: 'Xe 5T' },
  { vehicleSizeClassCode: '8T', label: 'Xe 8T' },
  { vehicleSizeClassCode: '10T', label: 'Xe 10T' },
  { vehicleSizeClassCode: '15T', label: 'Xe 15T' },
  { vehicleSizeClassCode: 'CONT20.LIGHT', label: 'Cont20 <20t' },
  // SIL-1474 — the heavy band's wording is the Folio threshold ">= 20 tấn"
  // (KB Ch.3 §3.6.4 / Ch.5 §5.2.7: từ 20 tấn trở lên — exactly 20.0t is
  // HEAVY). The old '>20t' spelled a boundary the pricing law excludes.
  { vehicleSizeClassCode: 'CONT20.HEAVY', label: 'Cont20 >= 20 tấn' },
  { vehicleSizeClassCode: 'CONT40.LIGHT', label: 'Cont40 nhẹ <20t' },
  { vehicleSizeClassCode: 'CONT40.HEAVY', label: 'Cont40 nặng >= 20 tấn' },
] as const;

/** Base truck classes of the grid ladder (1.25T…15T) — the hàng-lẻ half. */
export const QUOTATION_TRUCK_CLASS_COUNT = 7;

/** Quotation CRUD paths — root-relative under /api (config mount), shared FE+BE. */
export const QUOTATION_PATHS = {
  LIST: '/quotations',
  DETAIL: (id: number) => `/quotations/${id}`,
  /** Card 20260922_61: kế toán's "ĐỒNG Ý CẬP NHẬT BÁO GIÁ" batch list. */
  FUEL_APPROVALS: '/quotations/fuel-approvals',
  FUEL_APPROVALS_DECIDE: '/quotations/fuel-approvals/decide',
  IMPORT: '/quotations/import',
  IMPORT_COMMIT: '/quotations/import/commit',
  /** QA R32 (BaoGia.md): admin/test rate preview — resolve J/H/K from the
   *  engine + the effective quotation frame WITHOUT creating a lot. */
  PREVIEW_RATE: '/quotations/preview-rate',
} as const;

/**
 * Per-customer fuel-surcharge rounding rule (card 20260922_60, ruling 7):
 * Excel ROUND(x; -n) half-away-from-zero applied to the surcharge ONLY.
 * 'NONE' = unconfigured — the deterministic default (no rounding).
 * 'THOUSAND' = "3 số" (thousands), 'TEN_THOUSAND' = "4 số" (ten-thousands).
 */
export const SURCHARGE_ROUNDING_MODES = ['NONE', 'THOUSAND', 'TEN_THOUSAND'] as const;
export type SurchargeRoundingMode = (typeof SURCHARGE_ROUNDING_MODES)[number];

/**
 * Card 20260922_64: routing of a "Chi phí khác" catalog fee. The customer's
 * spec fixes two DEDICATED columns (Hải quan giám sát, Nâng/Hạ Lạch Huyện);
 * every other fee rides the other-costs column with its name noted into the
 * bảng kê. Amounts are TẠM defaults (ruling 9a) — stored as data, never
 * code constants.
 */
export const FEE_ROUTING_MODES = ['DEDICATED_CUSTOMS', 'DEDICATED_DEPOT', 'OTHER_COSTS'] as const;
export type FeeRoutingMode = (typeof FEE_ROUTING_MODES)[number];

/** Entry-time classification default — stored on the row, then editable data. */
export function defaultFeeRouting(feeName: string): FeeRoutingMode {
  const text = feeName.toLowerCase();
  if (text.includes('hải quan giám sát')) return 'DEDICATED_CUSTOMS';
  if (text.includes('lạch huyện')) return 'DEDICATED_DEPOT';
  return 'OTHER_COSTS';
}

export const quotationFeeSchema = z.object({
  feeName: z.string().trim().min(1).max(120),
  subType: z.string().trim().max(80).nullable().optional(),
  // TẠM default (ruling 9a); null = pending-empty (Kiểm hóa) or manual per lot.
  defaultAmount: z.coerce.number().int().nonnegative().max(99_999_999_999).nullable().optional(),
  routing: z.enum(FEE_ROUTING_MODES).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
}).strict();

export type QuotationFeeInput = z.input<typeof quotationFeeSchema>;

// Hệ số — per-cell multiplier of the FUEL SURCHARGE ONLY (operator ruling
// 2026-09-22, card _59: default 1; business meaning deferred to the
// customer). Stored numeric(8,4); 0 disables the surcharge line.
const heSoSchema = z.number().finite().min(0).max(999.9999);

export const quotationCellSchema = z.object({
  routeId: z.coerce.number().int().positive(),
  vehicleSizeClassCode: z.string().trim().min(1).max(20),
  heSo: heSoSchema.default(1),
}).strict();

// Độ trễ áp giá dầu (lag) của KHUNG giá — BaoGia.md §2 ("độ trễ áp giá dầu
// (lag)") + CuocPhiPhuPhiDau.md §7: giá dầu áp dụng = giá dầu kỳ
// (Ngày vận chuyển − lag). Default 1 = import-lag NEWEB đã chốt
// (PhuongAnTinhCuocTuDong §3.1: NEWEB N=1; lag của ASKEY/SUNRISE+SJ chưa
// chốt). Engine ưu tiên lag khung hiệu lực, fallback freight_rate_terms.
const fuelPriceLagDaysSchema = z.coerce.number().int('Độ trễ áp giá dầu phải là số nguyên ngày')
  .min(0, 'Độ trễ áp giá dầu không được âm')
  .max(365, 'Độ trễ áp giá dầu quá lớn (tối đa 365 ngày)');

export const quotationCreateSchema = z.object({
  customerId: z.coerce.number().int().positive(),
  templateName: z.string().trim().min(1).max(120),
  effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày hiệu lực phải có dạng YYYY-MM-DD'),
  // SIL-1038 (K5.11) — mức làm tròn mặc định của một khung mới là 'hàng chục
  // nghìn' (ROUND Excel, nửa ra xa số 0): 823.250 → 820.000, 825.000 →
  // 830.000. NONE chỉ khi khách yêu cầu không làm tròn.
  surchargeRoundingMode: z.enum(SURCHARGE_ROUNDING_MODES).default('TEN_THOUSAND'),
  fuelPriceLagDays: fuelPriceLagDaysSchema.default(1),
  note: z.string().trim().max(2000).nullable().optional(),
  cells: z.array(quotationCellSchema).max(400).default([]),
  // Card 20260922_64: the per-customer "Chi phí khác" catalog rides the frame
  // payload — the material-write envelope on POST/PUT /quotations governs it.
  fees: z.array(quotationFeeSchema).max(200).default([]),
}).strict();

export const quotationUpdateSchema = quotationCreateSchema.omit({ customerId: true }).strict();

export type QuotationCellInput = z.input<typeof quotationCellSchema>;
export type QuotationCreateInput = z.input<typeof quotationCreateSchema>;

/** Parsed (post-validation) shapes — what the backend service layer receives:
 *  routes call `schema.safeParse(req.body)` and hand `parsed.data` over, so
 *  the service must type itself on the OUTPUT, not the wire input. zod v4
 *  types `z.input` of a coercing field as `unknown` (`z.coerce.number()`
 *  accepts anything Number() accepts), which is honest for the wire body the
 *  frontend sends but unusable for numeric service internals. */
export type QuotationCellData = z.output<typeof quotationCellSchema>;
export type QuotationFeeData = z.output<typeof quotationFeeSchema>;
export type QuotationCreateData = z.output<typeof quotationCreateSchema>;
export type QuotationUpdateData = z.output<typeof quotationUpdateSchema>;
export type QuotationUpdateInput = z.infer<typeof quotationUpdateSchema>;

// ─── Live-view grid cell (computed, never persisted except heSo) ───────────
export interface QuotationCellView {
  routeId: number;
  routeName: string;
  vehicleSizeClassCode: string;
  /** Per-cell surcharge multiplier (the only cell datum the quotation owns). */
  heSo: number;
  /** Live from pricing_tables; null = missing data (no own price AND no light twin). */
  giaCos: number | null;
  /** True when the cell has no effective price after the K5.18 inheritance. */
  missingPrice: boolean;
  /** SIL-1039 (K5.18) — giá cos hạng nặng kế thừa từ hạng nhẹ, gắn nhãn
   *  'kế thừa hạng nhẹ / giá tạm'. absent/false = giá của chính ô. */
  giaCosInherited?: boolean;
  /** billingKmOneWay × multiplier × litersPerKm (derived, never stored). */
  liters: number | null;
  /** MAX(0, Δfuel) × liters × heSo — the file's Phụ phí line. */
  surcharge: number | null;
  /** giaCos + surcharge; excluded from row totals while the price is missing. */
  total: number | null;
  /** Pre-rounding surcharge (card _60) — equals surcharge when mode is NONE. */
  surchargeRaw: number | null;
  baseFuelPrice: number | null;
  fuelLagDays: number | null;
  /** Human-readable formula for the UI (engine-style). */
  formula: string | null;
}

export interface QuotationView {
  id: number;
  customerId: number;
  customerName: string;
  templateName: string;
  effectiveDate: string;
  surchargeRoundingMode: SurchargeRoundingMode;
  /** Độ trễ áp giá dầu (ngày) — BaoGia.md §2; engine tra giá kỳ (ngày giao − lag). */
  fuelPriceLagDays: number;
  note: string | null;
  cells: QuotationCellView[];
  /** Card _64: the per-customer fee catalog (Chi phí khác), routing included. */
  fees: QuotationFeeView[];
  /** SIL-1152 (K5.48): list-only flag — this frame is the customer's ONE
   *  in-force frame (latest effectiveDate ≤ today; updatedAt breaks same-day
   *  ties toward the freshly bumped frame). Undefined on single-frame reads
   *  (getQuotation) and version payloads; the unfiltered config list shows
   *  only active frames, a customer-filtered list shows the full history. */
  isActiveFrame?: boolean;
}

export interface QuotationFeeView {
  id: number;
  feeName: string;
  subType: string | null;
  defaultAmount: number | null;
  routing: FeeRoutingMode;
  note: string | null;
  sortOrder: number;
}
