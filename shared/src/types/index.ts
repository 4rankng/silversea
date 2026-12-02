import type {
  CustomerAccountType, TripStatus, ShipmentStatus, FuelMode, LoadingType, Role, TxnType,
  TrailerType, TruckStatus, TrailerStatus, DriverStatus, CustomerStatus, PenaltyStatus,
  AdvanceRequestStatus, AdvanceSettlementStatus, ExpenseEntryStatus,
  TireStatus, TruckCapRole, SupplierType, NoInvoiceEvidenceType, ShipmentLotStatus,
  // DispatchClassification is intentionally NOT imported here: it is re-exported
  // straight from '../constants' further down, so an import only shadowed that
  // re-export (flagged unused by @typescript-eslint).
} from '../constants';
import type { TimesheetSalaryMode } from '../calculations/timesheetSalary';

// ─── Config ──────────────────────────────────────────────────────────────────

export interface User {
  id: number;
  username: string;
  email: string;
  phone: string | null;
  fullName: string | null;
  passwordHash: string;
  role: Role;
  status: string;
  customerId?: number | null;
  customerIds?: number[];
  customerAccountType?: CustomerAccountType;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}
export type UserPublic = Omit<User, 'passwordHash' | 'deletedAt'>;

/**
 * A user row LEFT-JOINED with its optional linked `drivers` profile
 * (drivers.userId). The driver-* fields are null for non-driver users or for
 * drivers that have no profile row. Returned by GET /api/auth/users so the
 * /users page can render salary/truck inline. baseSalary/socialInsurance are
 * string|null because the numeric(15,0) columns serialize as strings (see Driver).
 */

export interface Driver {
  id: number;
  userId: number | null;
  code: string | null;
  name: string;
  idNumber: string | null;
  licenseNumber: string | null;
  licenseExpiryDate: string | null;
  phone: string | null;
  assignedTruckId: number | null;
  baseSalary: string | null;
  socialInsurance: string | null;
  bankName: string | null;
  bankAccount: string | null;
  salaryType: string | null;
  /** FB-103 (ticket 171026215600) — chế độ lương chính thức PER_TRIP/FLAT_MONTHLY.
   *  NOT NULL default PER_TRIP; legacy free-text salaryType stays untouched. */
  salaryMode: TimesheetSalaryMode;
  status: DriverStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Customer {
  id: number;
  name: string;
  shortName?: string;
  code?: string | null;
  taxCode: string | null;
  partnerId?: number | null;
  contactPerson: string | null;
  phone: string | null;
  contactInfo: string | null;
  address?: string | null;
  accountantName: string | null;
  accountantPhone: string | null;
  agencyFeePaymentTermDays: number | null;
  creditLimit: string | null;
  creditWarningThreshold?: string | null;
  paymentTermDays?: number | null;
  fuelSurchargeSharePct?: string | null;
  paymentDatePolicy?: 'NEXT_BUSINESS_DAY' | 'CALENDAR_DAY';
  status: CustomerStatus;
  isCarrier: boolean;
  debitNoteMode: 'MONTHLY' | 'WEEKLY' | 'PER_BATCH';
  debitNoteTemplateId?: number | null;
  linkedSupplierId: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Truck {
  id: number;
  licensePlate: string;
  trailerPlateNumber: string | null;
  trailerType: TrailerType | null;
  currentTrailerId: number | null;
  /** Owning carrier (nhà xe) — Convention-FK plain integer, no DB-level
   *  reference; null = chưa phân nhà xe. Optional so payloads that omit it
   *  keep the stored value on partial updates. */
  carrierId?: number | null;
  vehicleClass: string | null;
  brand: string | null;
  towCapacityTons: number | null;
  fuelLPer100kmLoaded: number | null;
  fuelLPer100kmEmpty: number | null;
  status: TruckStatus;
  nextInspectionDate: string | null;
  insuranceExpiryDate: string | null;
  lastOilServiceDate: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// ─── N5 / A12 + B4: vehicle compliance/service date alerts ───────────────────
// A non-null user-keyed date on a truck that computeVehicleAlerts evaluates.
export type VehicleAlertField =
  | 'nextInspectionDate'
  | 'insuranceExpiryDate'
  | 'lastOilServiceDate';

export type VehicleAlertStatus = 'overdue' | 'due' | 'ok';

export interface VehicleAlert {
  field: VehicleAlertField;
  /** Vietnamese display label for the date field. */
  label: string;
  /** ISO date string 'YYYY-MM-DD'. */
  date: string;
  /** Whole days from `today` until `date` (negative = past). */
  daysUntil: number;
  status: VehicleAlertStatus;
}

export interface Trailer {
  id: number;
  licensePlate: string;
  // Nullable by design — fleet sheets ship blank Loại Moóc (rendered as the
  // explicit Chưa rõ loại bucket); matches trailerSchema's nullable column.
  type: TrailerType | null;
  maxPayloadTons: number | null;
  maxAxleLoadFrontTons: number | null;
  maxAxleLoadRearTons: number | null;
  inspectionDeadline: string | null;
  note: string | null;
  status: TrailerStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// ─── N1 — Tires ───────────────────────────────────────────────────────────
// A single tire tracked by its immutable `serial`. A tire mounts on a truck
// (truckId) OR a trailer (trailerId); both null = spare in stock. DISPOSED
// tires are retained for traceability. cost is VND (numeric(15,0) → string).
export interface Tire {
  id: number;
  serial: string;
  truckId: number | null;
  trailerId: number | null;
  position: string | null;
  size: string | null;
  installedAt: string | null;
  removedAt: string | null;
  supplierId: number | null;
  cost: string;
  purchasedAt: string | null;
  disposalDate: string | null;
  disposalReason: string | null;
  status: TireStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface TirePosition {
  id: number;
  name: string;
  sortOrder: number;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Route {
  id: number;
  name: string;
  shortName?: string;
  code: string | null;
  loadPoint: string | null;
  note: string | null;
  distanceKm: number | null;
  isMountain: boolean;
  fixedFuelAllowance: string | null;
  tollsStations: number | null;
  driverSalary: string | null;
  defaultLegs: Array<{ origin: string; destination: string; km: number; loadingType: 'HANG' | 'VO' }> | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface CargoType {
  id: number;
  name: string;
  requiresPhotos: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface PricingTable {
  id: number;
  customerId: number;
  routeId: number;
  price: string;
  // K4.58 — cước trả theo trọng tải; null = chưa biết (hiển thị —).
  carrierPrice: string | null;
  containerTypeId: number | null;
  rateKey: string | null;
  // FB-090: FK-pointer into vehicle_size_classes. When set, the write path
  // denormalizes rateKey = the class code so every legacy rateKey resolver
  // keeps working; NULL = legacy general/container row.
  vehicleSizeClassId: number | null;
  effectiveDate: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface RoadAllowance {
  id: number;
  routeId: number;
  trailerType: TrailerType;
  baseAmount: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface FuelConfig {
  id: number;
  loadedNorm: string;
  emptyNorm: string;
  supplement: string;
  unitPrice: string;
  baseUnitPrice: string | null;
  warningThreshold: string;
  criticalThreshold: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// Company VAT rate singleton (card 081026104400-511). `vatRate` is the numeric
// policy rate (0 | 0.05 | 0.08 | 0.10); the API returns it as a JSON number,
// `updatedAt` feeds the optimistic-lock token.
export interface VatConfig {
  id: number;
  vatRate: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoadConfig {
  id: number;
  tollPerStation: string;
  returnCargoBonus: string;
  defaultDriverSalary: string;
  twoPointDeliveryBonus: string;
  vehicleShiftDefault: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppSetting {
  key: string;
  value: string;
  createdAt: string;
  updatedAt: string;
}

export type FinancialReportingSource = 'APPROVED_GOVERNANCE' | 'UNCONFIGURED';
export type FinancialReportingApprovalStatus =
  | 'PENDING_CHECK'
  | 'PENDING_APPROVAL'
  | 'RETURNED_FOR_EVIDENCE';

export interface FinancialReportingPendingRequest {
  status: FinancialReportingApprovalStatus;
  requestedAt: string;
  requestedByName: string;
  effectiveFrom: string;
  queuePath: string;
}

export interface FinancialReportingPolicyVersion {
  id: number;
  version: number;
  effectiveFrom: string;
  lowMarginThresholdRatio: number | null;
  lowMarginThresholdPercent: number | null;
  depreciationMethodLabel: 'Đường thẳng';
  allocationBasisLabel: 'Tỷ trọng doanh thu chuyến hoàn thành';
  createdByName: string;
  createdAt: string;
  source: FinancialReportingSource;
}

export interface FinancialReportingPolicyState {
  status: 'UNCONFIGURED' | 'CONFIGURED';
  currentVietnamMonthStart: string;
  publicVersion: string | null;
  currentPolicy: FinancialReportingPolicyVersion | null;
  futurePolicies: FinancialReportingPolicyVersion[];
  history: FinancialReportingPolicyVersion[];
  pendingRequest: FinancialReportingPendingRequest | null;
}

export interface TruckFinancialProfileVersion {
  id: number;
  version: number;
  truckId: number;
  truckLabel: string;
  effectiveFrom: string;
  acquisitionCost: string;
  residualValue: string;
  inServiceDate: string;
  usefulLifeMonths: number;
  monthlyFixedCost: string;
  createdByName: string;
  createdAt: string;
  source: FinancialReportingSource;
}

export interface TruckFinancialProfileTruckOption {
  id: number;
  label: string;
  status: string;
}

export interface TruckFinancialProfileState {
  selectedTruckId: number | null;
  selectedTruckLabel: string | null;
  status: 'UNCONFIGURED' | 'CONFIGURED' | 'NO_TRUCK_SELECTED';
  currentVietnamMonthStart: string;
  publicVersion: string | null;
  trucks: TruckFinancialProfileTruckOption[];
  currentProfile: TruckFinancialProfileVersion | null;
  futureProfiles: TruckFinancialProfileVersion[];
  history: TruckFinancialProfileVersion[];
  pendingRequest: FinancialReportingPendingRequest | null;
}

export interface CompanyInfo {
  name: string;
  shortName?: string;
  address: string;
  taxCode: string;
  representative: string;
  representativeTitle: string;
  bankAccount: string;
  bankName: string;
  phone: string;
  email: string;
  logoStorageKey: string | null;
  updatedAt?: string | null;
}

export interface FuelPriceHistory {
  id: number;
  unitPrice: string;
  effectiveDate: string;
  changedBy: number | null;
  /** Display name resolved from changedBy (card 20261002_290) — the internal
   *  id is never a user-facing label. */
  changedByName: string | null;
  note: string | null;
  createdAt: string;
}

export interface PenaltyReason {
  id: number;
  reasonText: string;
  defaultAmount: string;
  severity: 'low' | 'mid' | 'high';
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// ─── Operations ──────────────────────────────────────────────────────────────

export interface Trip {
  id: number;
  shipmentId?: number | null;
  customerId: number;
  customerReference: string | null;
  truckId: number;
  driverId: number;
  routeId: number;
  trailerId: number | null;
  trailerType: TrailerType | null;
  cargoTypeId: number;
  containerCount: number | null;
  status: TripStatus;
  departureDate: string;
  plannedStartAt: string | null;
  plannedEndAt: string | null;
  canonicalOrigin: string | null;
  canonicalDestination: string | null;
  cargoWeightKg: string | null;
  vehicleCapacityKg: string | null;
  fuelMode: FuelMode;
  fuelLitersOverride: string | null;
  fuelSupplementLiters: string | null;
  fuelSupplementReason: string | null;
  fuelPriceApplied: string | null;
  fuelActualUnitPrice: string | null;
  fuelSupplierId: number | null;
  tollsDiscount: string;
  tollsAddition: string;
  tollsStations: number;
  hasReturnCargo: boolean;
  driverSalary: string | null;
  fuelLiters: string | null;
  totalFuelCost: string | null;
  fuelSurchargeAmount: string | null;
  fuelSurchargeSnapshot: Record<string, unknown> | null;
  fuelSurchargeSnapshotDirty: boolean;
  totalRoadAllowance: string | null;
  roadAllowanceOverride: string | null;
  totalCost: string | null;
  revenue: string | null;
  revenueEmptyReturn: string | null;
  revenueCombine: string | null;
  customerCommission: string | null;
  tripWageDays: number | null;
  twoPointDeliveryBonus: string;
  vehicleShiftAllowance: string;
  grossProfit: string | null;
  tollCost: string | null;
  reconciledTollCost?: string | null;
  reconciledExtraCost?: string | null;
  /** System-managed backhaul toll deduction returned by trip reads. */
  tollDeduction?: string | null;
  revenueOriginal: string | null;
  revenueOverriddenBy: number | null;
  revenueOverriddenAt: string | null;
  /** F-4: the override reason stamp ("Ghép cước cùng Bill X" / operator
   *  reasons) — trip GET detail; absent on list projections. */
  revenueOverrideReason?: string | null;
  photoUrls: string[] | null;
  notes: string | null;
  tripCode: string | null;
  version: number;
  createdBy: number | null;
  roadAllowanceBaseApplied: string | null;
  fuelLoadedNormApplied: string | null;
  fuelEmptyNormApplied: string | null;
  fuelFixedAllowanceApplied: string | null;
  fuelSupplementNormApplied: string | null;
  tollPerStationApplied: string | null;
  returnCargoBonusApplied: string | null;
  vatRate: string;
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId: number | null;
  externalEntityType?: 'CUSTOMER' | 'SUPPLIER' | null;
  externalCarrierName?: string | null;
  externalFreightCost: string | null;
  externalPlateNumber: string | null;
  externalDriverName: string | null;
  externalDriverPhone: string | null;
  fuelSupplier?: { id: number; name: string } | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export type TripPairStatus = 'ACTIVE' | 'BROKEN';

export type TripPairBreakReason =
  | 'FIRST_TRIP_CANCELED'
  | 'SECOND_TRIP_CANCELED'
  | 'LATE_COMPLETION'
  /** SIL-1021 (KB Ch.3 §3.5 K3.50) — the dispatcher's own Hủy ghép: both legs
   *  survive, the deliberate relation is undone (cước/lương restored). */
  | 'UNPAIRED';

/**
 * Ghép chuyến (2026-09-06 spec): KEP = 2×20' containers on one mooc running
 * simultaneously; KET_HOP = one container shell reused across two sequential
 * orders. Keep in sync with the pair_kind column default and zod enum.
 */
export type TripPairKind = 'KEP' | 'KET_HOP';

export interface TripPairSummary {
  pairId: number;
  order: 1 | 2;
  pairKind: TripPairKind;
  status: TripPairStatus;
  partnerTripId: number;
  partnerTripCode: string | null;
  partnerStatus: TripStatus;
  partnerDepartureDate: string;
  partnerRouteName: string | null;
  emptyDistanceKm: string | null;
  combinedEfficiencyPercent: string | null;
  requiredGapMinutes: number | null;
  actualGapMinutes: number | null;
  breakReason: TripPairBreakReason | null;
  survivingTripId: number | null;
  lateByMinutes: number | null;
}

export interface TripLeg {
  id: number;
  tripId: number;
  sequence: number;
  origin: string;
  destination: string;
  km: number;
  loadingType: LoadingType;
  calculatedLiters: string | null;
  createdAt: string;
  updatedAt: string;
}

// ─── Financials ──────────────────────────────────────────────────────────────

export interface LedgerEntry {
  id: number;
  timestamp: string;
  txnType: TxnType;
  txnId: number | null;
  receiptId: string | null;
  entityType: string;
  entityId: number;
  credit: string;
  debit: string;
  balance: string;
  note: string | null;
  createdAt: string;
  routeName?: string | null;
  containerNumbers?: string[];
  tripId?: number | null;
  /** Public trip reference for display. Internal database ids must not be shown to users. */
  tripCode?: string | null;
  /** Customer-facing Bill (Số B/L) of the trip's shipment — preferred over the internal trip code in customer views (SIL-1489). */
  billNumber?: string | null;
  serviceFeeLabel?: string | null;
  fuelDetails?: {
    departureDate: string;
    truckPlate: string | null;
    routeName: string | null;
    liters: string | null;
    unitPrice: string | null;
    amount: string;
  } | null;
  expenseDetails?: {
    expenseDate: string;
    vehiclePlate: string | null;
    vehicleComponent: 'TRUCK' | 'TRAILER' | null;
    categoryName: string;
    amount: string;
  } | null;
}

export interface Penalty {
  id: number;
  driverId: number;
  tripId: number | null;
  reasonId: number | null;
  customReason: string | null;
  amount: string;
  date: string;
  status: PenaltyStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface CapTableHistory {
  id: number;
  partnerName: string;
  contributionAmount: string;
  percentage?: string;
  effectiveDate: string;
  createdAt: string;
  updatedAt: string;
}

// F3 — per-vehicle ownership snapshot. Mirrors CapTableHistory but scoped to a
// truck; `percentage` is an explicit owner share (0–100) of that truck's profit.
// B2 — `role` labels the partner: INVESTOR (capital partner) or DRIVER
// (driver-contributor modeled as a per-truck profit participant by %).
export interface TruckCapEntry {
  id: number;
  truckId: number;
  partnerName: string;
  percentage: string;
  role: TruckCapRole;
  effectiveDate: string;
  createdAt: string;
  updatedAt: string;
}

export interface Distribution {
  id: number;
  quarter: number;
  year: number;
  partnerName: string;
  amount: string;
  /** F3 — owning truck for per-vehicle distribution rows; NULL on legacy entity rows. */
  truckId?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ManagementFee {
  id: number;
  month: number;
  year: number;
  amount: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Audit ───────────────────────────────────────────────────────────────────

export interface AuditLog {
  id: number;
  timestamp: string;
  userId: number | null;
  message: string;
  entityType: string | null;
  entityId: number | null;
  payload: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

// ─── Notifications ──────────────────────────────────────────────────────────

export interface Notification {
  id: number;
  userId: number;
  type: string;
  title: string;
  message: string;
  relatedEntityType: string | null;
  relatedEntityId: number | null;
  isRead: boolean;
  createdAt: string;
}

/** A Web Push subscription delivered to the backend for storage. Mirrors the
 *  browser's `PushSubscription.toJSON()` shape (endpoint + encryption keys). */
export interface PushSubscriptionPayload {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  deviceType?: 'ios' | 'android' | 'web';
}

// ─── Vendor & Expense ───────────────────────────────────────────────────────────

export interface Supplier {
  id: number;
  name: string;
  shortName?: string;
  contactPerson: string | null;
  phone: string | null;
  taxCode: string | null;
  partnerId?: number | null;
  note: string | null;
  status: string;
  linkedCustomerId: number | null;
  isFuelSupplier: boolean;
  types?: SupplierType[] | null;
  primaryType?: SupplierType | null;
  chiHoDueDays?: number | null;
  cuocDueDays?: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ExpenseCategory {
  id: number;
  name: string;
  isRenewable: boolean;
  reminderLeadDays: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Expense {
  id: number;
  expenseDate: string;
  supplierId: number;
  categoryId: number;
  truckId: number | null;
  vehicleComponent: 'TRUCK' | 'TRAILER' | null;
  amount: string;
  paymentStatus: string;
  validFrom: string | null;
  validTo: string | null;
  receiptId: string | null;
  note: string | null;
  /** Dual-control review state — undefined on legacy responses (treated
   *  as APPROVED/posted). Supplier debt only exists once APPROVED. */
  approvalStatus?: 'DRAFT' | 'RECORDED' | 'VOIDED' | 'PENDING' | 'CHECKED' | 'APPROVED' | 'REJECTED';
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ExpenseWithRefs extends Expense {
  supplier?: Supplier;
  category?: ExpenseCategory;
  truck?: { id: number; licensePlate: string };
  trailer?: { id: number; licensePlate: string; type: string };
}

export interface PayableSummary {
  supplier: Supplier;
  totalOutstanding: number;
  aging: {
    current: number;
    d30: number;
    d60: number;
    over90: number;
  };
  /** Contractual overdue span (card 061026221213): days past the effective due
   * date of the oldest open obligation; 0 = not yet due. Never the debt age. */
  maxOverdueDays: number;
  /**
   * Origin of the payable row.
   * - 'vendor': a normal supplier (VENDOR ledger) — click-through goes to the
   *   supplier statement page.
   * - 'carrier': an external carrier (CARRIER ledger, with historical CUSTOMER
   *   rows projected for compatibility) — click-through goes to its payable
   *   statement, never the customer receivable workflow.
   * Undefined for legacy responses that did not distinguish the two.
   */
  kind?: 'vendor' | 'carrier';
}

/** Payables category filter — drives the server-side txnType/entityType scoping. */
export type PayablesCategory = 'fuel' | 'ancillary' | 'commission' | 'carrier';

export interface SupplierStatement {
  supplier: Pick<Supplier, 'id' | 'name' | 'phone' | 'contactPerson'>;
  ledgerRows: LedgerEntry[];
  totalOutstanding: number;
  agingBuckets: AgingBucket[];
  /** Computed for the requested range; an unscoped request returns the
   *  whole-history summary (SIL-1444 — closing = the table's last balance). */
  periodSummary?: PeriodSummary;
}

export interface RenewalReminder {
  id: number;
  expenseId: number;
  categoryId: number;
  categoryName: string;
  truckId: number | null;
  truckPlate: string | null;
  validTo: string;
  reminderLeadDays: number;
  daysRemaining: number;
}

export interface VendorPaymentRequest {
  supplierId: number;
  receiptId: string;
  amount: number;
  date: string;
  confirmOverpay?: boolean;
  /** SIL-1477 — nguồn quỹ + ngày giá trị + mã giao dịch thực tế: cả ba ⇒ đúng
   *  một dòng Sổ quỹ cho khoản chi (mỗi phiếu chi gắn đúng một nguồn). */
  treasuryAccountId?: number;
  valueDate?: string;
  physicalReference?: string;
  /** SIL-1477 — áp thanh toán vào chi phí được chọn; tổng phân bổ = số tiền. */
  allocations?: Array<{ expenseId: number; amount: number }>;
}

// ─── Forwarder catalogs ──────────────────────────────────────────────────────────

export interface ContainerType {
  id: number;
  code: string;   // e.g. "20DC", "40HC"
  name: string;   // e.g. "20'DC", "40'HC"
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// Vehicle size class catalog (`vehicle_size_classes`): the FB-090 LCL
// "Danh mục Loại xe" — truck tonnage classes (1.25T…15T) alongside the
// container classes (CONT20/CONT40 and the weight-split price classes).
// `sourcingRule` is derived from `isContainer` (shared constant
// LCL_VEHICLE_SOURCING), never stored — see constants/index.ts.
export interface VehicleSizeClass {
  id: number;
  code: string;        // e.g. "5T", "CONT20", "CONT40.HEAVY"
  name: string;        // e.g. "Xe 5 tấn", "Container 20 feet"
  isContainer: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// FB-090: Cước trả nhà xe theo (tuyến × loại xe × [nhà xe]). supplierId
// NULL = "giá chung" áp cho mọi nhà xe chưa có giá riêng trên lane đó.
export interface CarrierRoutePricing {
  id: number;
  routeId: number;
  vehicleSizeClassId: number;
  supplierId: number | null;
  price: string;
  effectiveDate: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface SealType {
  id: number;
  name: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Port {
  id: number;
  name: string;
  shortName: string | null;
  code: string | null;
  address: string | null;
  city: string | null;
  notes: string | null;
  dispatchZone: string | null;
  classification: string | null;
  legalEntity: string | null;
  opsPortalUrl: string | null;
  position: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// ─── Dispatch planning ────────────────────────────────────────────────────────────

// Domain vocabularies live in constants (single source); re-exported here for
// the established `import { ... } from '@tingting/shared'` surface.
export { DISPATCH_CLASSIFICATIONS, DISPATCH_CLASSIFICATION_LABELS, LCL_PICKUP_TRAILER_TYPE } from '../constants';
export type { DispatchClassification } from '../constants';

/** Carrier key for master-plan filtering: own fleet, a specific external
 *  carrier, or fulfillments still lacking any planned carrier. */
export type DispatchCarrierKey = 'OWN' | 'UNASSIGNED' | `EXTERNAL:${number}`;

/** Full-filtered-set cargo totals shown in the master-plan header. Sản lượng
 *  counts active FCL containers; LCL fulfillments are labeled separately and
 *  never counted as containers. */
export interface DispatchSummary {
  totalFclContainers: number;
  size20ft: number;
  size40ft: number;
  sizeOther: number;
  lclFulfillments: number;
}

/** One Lạch Huyện port option for the master-plan port facet. */
export interface DispatchPortOption {
  id: number;
  name: string;
  code: string | null;
}

/** Advisory own-truck suggestion evidence for Lạch Huyện work. Ranking only —
 *  never eligibility or automatic assignment. */
export interface TruckSuggestion {
  truckId: number;
  plateNumber: string;
  /** 'D-1_DROP' = LH dropoff yesterday-relative, 'D+1_PICKUP' = LH pickup
   *  tomorrow-relative. */
  reasons: Array<'D-1_DROP' | 'D+1_PICKUP'>;
}

/** `GET /api/shipments/dispatch-detail-plan-rows/:id/plan` row extension. */

// ─── Forwarder ────────────────────────────────────────────────────────────────────

export interface TripContainerSeal {
  id: number;
  tripContainerId: number;
  sealNumber: string;
  sealType: string | null;
  notes: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Per-container photo (storage-key + type), grouped under each container. */
export interface TripContainerPhoto {
  id: number;
  type: 'CONTAINER' | 'SEAL';
  storageKey: string;
  uploadedAt: string;
}

export interface TripContainer {
  id: number;
  tripId: number;
  containerTypeId: number | null;
  containerTypeName: string | null; // joined display name
  containerNumber: string | null;
  sealNumber: string | null;
  cargoWeightKg: number | null;
  notes: string | null;
  createdBy: number;
  createdAt: string;
  /** Phase 2: per-container seals (newest-first by id). The legacy
   *  `sealNumber` field is kept as the "primary" seal (first child row)
   *  for back-compat with older clients. */
  seals?: TripContainerSeal[];
  /** Phase 2: photos explicitly linked to this container via
   *  trip_photos.trip_container_id. Photos with null container_id remain
   *  trip-level (surfaced separately in the response, not here). */
  photos?: TripContainerPhoto[];
}

export interface TripExpense {
  id: number;
  tripId: number;
  forwarderId: number | null;
  expenseType: string;
  buyAmount: string;
  sellAmount: string;
  recoverablePrincipalAmount?: string | null;
  serviceFeeAmount?: string | null;
  settlementMethod: 'COMPANY_DIRECT' | 'FORWARDER_ADVANCE';
  supplierId: number | null;
  expenseDate: string | null;
  payeeName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  declarationNumber: string | null;
  containerNumber: string | null;
  tripContainerId: number | null;
  approvalStatus: 'DRAFT' | 'RECORDED' | 'VOIDED' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'RETURN_FOR_EVIDENCE';
  note: string | null;
  noInvoiceEvidenceTypes: NoInvoiceEvidenceType[];
  noInvoicePolicySnapshot: NoInvoicePolicySnapshot | null;
  returnForEvidenceReason: string | null;
  returnedForEvidenceAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NoInvoicePolicySnapshot {
  expenseTypeCode: string;
  expenseTypeName: string;
  defaultCategoryAliases: string[];
  substituteEvidenceAllowed: boolean;
  allowedEvidenceTypes: NoInvoiceEvidenceType[];
  perItemLimit: string;
  perDayLimit: string;
  requiredScope: 'TRIP_OR_SHIPMENT';
  exceptionReasonRequiredWhenThresholdExceeded: boolean;
}

export interface TripExpenseCompletionScope {
  tripId: number;
  tripContainerId: number | null;
  status: ExpenseEntryStatus;
  completedBy: number | null;
  completedAt: string | null;
  completedByName?: string | null;
}

export interface TripExpenseWithRefs extends TripExpense {
  forwarderName?: string | null;
  tripCode?: string | null;
}

export interface AdvanceRequest {
  id: number;
  version: number;
  requesterId: number;
  /** Durable name captured at creation; displayed when the user row is gone. */
  requesterNameSnapshot?: string | null;
  amount: string;
  reason: string;
  status: AdvanceRequestStatus;
  approvedBy: number | null;
  approvedAt: string | null;
  createdAt: string;
}

export interface AdvanceRequestWithRefs extends AdvanceRequest {
  requesterName?: string | null;
  approverName?: string | null;
  /** Posted funding, net of reversals. Absent means unknown, not funded. */
  fundedAmount?: number;
}

export interface AdvanceSettlement {
  id: number;
  version: number;
  code: string;
  forwarderId: number;
  totalExpenseAmount: string;
  refundAmount: string;
  status: AdvanceSettlementStatus;
  checkedBy: number | null;
  checkedAt: string | null;
  approvedBy: number | null;
  approvedAt: string | null;
  note: string | null;
  createdAt: string;
}

/** Trace of one settlement's own money postings and governed edits — the
 *  §6.2 "Hủy hoặc đảo phiếu cần quyền và lý do, giữ lại dấu vết" record:
 *  the FORWARDER-ledger entries this phiếu posted (ghi quyết toán / bút toán
 *  đảo) plus the applied financial actions (hoàn tác, điều chỉnh) with
 *  reason, actor and time. */
export interface SettlementTraceLedgerRow {
  id: number;
  txnType: string;
  debit: string | null;
  credit: string | null;
  note: string | null;
  timestamp: string;
}

export interface SettlementTraceEvent {
  actionKind: string;
  actorName: string | null;
  actorId: number | null;
  reason: string | null;
  at: string;
  ledgerEntryId: number | null;
  reversalAmount: string | null;
}

export interface SettlementTrace {
  events: SettlementTraceEvent[];
  ledgerEntries: SettlementTraceLedgerRow[];
}

export interface AdvanceSettlementWithRefs extends AdvanceSettlement {
  forwarderName?: string | null;
  checkerName?: string | null;
  approverName?: string | null;
  /** Ledger + governance history of this phiếu (absent on OS- proxy phiếu). */
  trace?: SettlementTrace;
  opsCompletion?: {
    tripCount: number;
    completedGroupCount: number;
    totalGroupCount: number;
    trips: Array<{
      tripId: number;
      tripCode?: string | null;
      departureDate?: string | null;
      completedGroupCount: number;
      totalGroupCount: number;
      groups: Array<{
        tripContainerId: number | null;
        containerNumber?: string | null;
        expenseCount: number;
        status: ExpenseEntryStatus;
      }>;
    }>;
  };
  /** SIL-839 (QA fd0f7f14) — the advance requests the phiếu settles, with the
   *  allocated slice (link.allocatedAmount ?? request.amount). Request-only
   *  vouchers (no trip expenses) render THIS list — never the empty prose. */
  linkedRequests?: Array<AdvanceRequest & { allocatedAmount?: string | null }>;
  linkedExpenses?: Array<TripExpense & {
    tripCode?: string | null;
    departureDate?: string | null;
    customerName?: string | null;
    routeName?: string | null;
    tripContainerCount?: number | null;
    /** SIL-601 (id 702): the owning lot's mode — LCL lots count as 1 cont. */
    cargoMode?: 'FCL' | 'LCL' | null;
    /** SIL-601: owning lot id (per-LOT unit counting; review M1). */
    shipmentId?: number | null;
    expenseTypeName?: string | null;
    /** SIL-1484 — tên phí Ops tự đặt khi nhập (không bao giờ là mã máy). */
    feeName?: string | null;
    submittedBuyAmount?: string | null;
    submittedSellAmount?: string | null;
    adjustmentReason?: string | null;
    adjustedAt?: string | null;
    adjustedByName?: string | null;
    /** SIL-811 — lot identity behind the slip's group titles. */
    billRef?: string | null;
    tradeDirection?: string | null;
    lotContainerNumbers?: string[];
    lotDeclarationNumbers?: string[];
  }>;
}

/** Scope-safe row returned by the forwarder GET /trips endpoint. */
export type ShipmentOrderExchangeStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';

export interface ForwarderTripSummary {
  /** Stable selection key, including shipments that do not have a trip yet. */
  workItemKey: string;
  id: number | null;
  tripId: number | null;
  tripCode: string | null;
  shipmentId: number;
  shipmentVersion: number;
  shipmentCode: string | null;
  departureDate: string | null;
  /** Backward-compatible trip lifecycle field retained for existing clients. */
  status: TripStatus | null;
  tripStatus: TripStatus | null;
  shipmentStatus: ShipmentStatus | null;
  routeName: string | null;
  truckPlate: string | null;
  customerName: string | null;
  customerReference: string | null;
  billNumber: string | null;
  bookingNumber: string | null;
  factoryName: string | null;
  tradeDirection: 'IMPORT' | 'EXPORT' | null;
  declarationNumbers: string | null;
  containerTypeSummary: string | null;
  containerCount: number | null;
  containerNumbers: string | null;
  cargoTypeName: string | null;
  expenseScopesCompleted: number;
  expenseScopesTotal: number;
  statusColor: 'paid' | 'pending' | 'none';
  orderExchangeStatus: ShipmentOrderExchangeStatus;
  orderExchangeStartedAt: string | null;
  orderExchangeStartedBy: number | null;
  orderExchangeCompletedAt: string | null;
  orderExchangeCompletedBy: number | null;
}

/** Trip detail projection returned by the forwarder GET /trips/:id endpoint. */
export interface ForwarderTripDetail {
  id: number;
  version: number;
  tripCode: string | null;
  shipmentId: number | null;
  shipmentSourceVersion: number | null;
  departureDate: string;
  status: TripStatus;
  routeName: string | null;
  truckPlate: string | null;
  customerName: string | null;
  customerReference: string | null;
  shipmentCode: string | null;
  billNumber: string | null;
  bookingNumber: string | null;
  factoryName: string | null;
  tradeDirection: 'IMPORT' | 'EXPORT' | null;
  shipmentStatus: ShipmentStatus | null;
  declarationNumbers: string | null;
  containerTypeSummary: string | null;
  containerCount: number | null;
  cargoTypeName: string | null;
  notes: string | null;
  paperOrderCollectedAt?: string | null;
  paperOrderCollectedBy?: number | null;
  paperOrderCollectedByName?: string | null;
  shipmentVersion: number;
  orderExchangeStatus: ShipmentOrderExchangeStatus;
  orderExchangeStartedAt: string | null;
  orderExchangeStartedBy: number | null;
  orderExchangeCompletedAt: string | null;
  orderExchangeCompletedBy: number | null;
  accountingLock: ShipmentAccountingLockSummary | null;
  /** Manager-authored contact + delivery guidance. null when no row exists. */
  instructions: TripInstruction | null;
  legs: TripLeg[];
  containers: Array<{
    id: number;
    tripId: number;
    sourceShipmentId: number | null;
    sourceShipmentContainerId: number | null;
    sourceShipmentVersion: number | null;
    containerTypeId: number | null;
    containerTypeName: string | null;
    containerNumber: string | null;
    sealNumber: string | null;
    notes: string | null;
    createdBy: number;
    createdAt: string;
  }>;
  completionScopes: TripExpenseCompletionScope[];
  completionProgress: { completed: number; total: number };
  expenses: Array<{
    id: number;
    tripId: number;
    forwarderId: number | null;
    expenseType: string;
    buyAmount: string;
    sellAmount: string;
    settlementMethod: string;
    supplierId: number | null;
    supplierName: string | null;
    containerNumber: string | null;
    tripContainerId: number | null;
    activeSettlementId: number | null;
    canEdit: boolean;
    expenseDate: string | null;
    payeeName: string | null;
    invoiceNumber: string | null;
    invoiceDate: string | null;
    declarationNumber: string | null;
    approvalStatus: string;
    /** Q10 soft-void trail — present only when the row was voided. */
    deletionReason?: string | null;
    deletedAt?: string | null;
    deletedByName?: string | null;
    note: string | null;
    noInvoiceEvidenceTypes: NoInvoiceEvidenceType[];
    noInvoicePolicySnapshot: NoInvoicePolicySnapshot | null;
    returnForEvidenceReason: string | null;
    returnedForEvidenceAt: string | null;
    createdAt: string;
    updatedAt: string;
    forwarderName: string | null;
  }>;
  fuelEvidenceReviews?: Array<{
    id: number;
    tripId: number;
    tripCode: string | null;
    ownerDriverId: number;
    ownerUserId: number;
    ownerName: string | null;
    photoUrl: string;
    originalFileName: string | null;
    mimeType: string;
    sizeBytes: number;
    capturedAt: string;
    latitude: string | null;
    longitude: string | null;
    gpsAccuracy: string | null;
    gpsAltitude: string | null;
    gpsAt: string | null;
    geotagSource: string | null;
    geotagSampleCount: number | null;
    geotagBestAccuracy: string | null;
    geotagElapsedMs: number | null;
    ocrOutcome: 'ACCEPTED' | 'UNREADABLE' | 'MULTI_SCREEN' | 'NON_PUMP' | 'ANOMALY';
    reviewStatus: 'PENDING' | 'CONFIRMED' | 'REJECTED';
    confidence: string | null;
    reviewRequired: boolean;
    litres: string | null;
    unitPrice: string | null;
    totalAmount: string | null;
    computedTotal: string | null;
    mismatch: boolean;
    anomalyCode: string | null;
    anomalyReason: string | null;
    ocrProvider: string | null;
    ocrModel: string | null;
    ocrError: string | null;
    reviewerId: number | null;
    reviewerName: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    version: number;
    createdAt: string;
    updatedAt: string;
  }>;
}

/** Trip expense as returned by forwarder unlinked-expenses and financial advance-settlements endpoints. */
export interface TripExpenseWithSupplier extends TripExpense {
  supplierName?: string | null;
  forwarderName?: string | null;
  tripCode?: string | null;
  departureDate?: string | null;
  truckPlate?: string | null;
  containerNumbers?: string | null;
  completionStatus?: ExpenseEntryStatus;
  completionProgress?: { completed: number; total: number };
}

// ─── API types ───────────────────────────────────────────────────────────────

/**
 * Manager-authored contact + free-text guidance for a trip (N2 / B1.3).
 * One row per trip. Manager writes via TripEdit; driver reads read-only via
 * DriverTripDetailPage. `instructions` is null when no row exists yet.
 */
export interface TripInstruction {
  id: number;
  tripId: number;
  contactName: string | null;
  contactPhone: string | null;
  notes: string | null;
  updatedAt: string;
}

export interface TripDetail extends Trip {
  legs: TripLeg[];
  /** SIL-694 — POD gốc (chứng từ mộc đỏ) recovery state: the completion gate
   *  refuses the close while `podRecoveredAt` is null. Optional for older
   *  payloads / other producers. */
  podRecoveredAt?: string | null;
  podRecoveredBy?: number | null;
  /**
   * KB spec/2 §2.2.5 (K2.45) — GET /api/trips/:id derives this at read time
   * from the carrier↔supplier link state: the reason the external carrier's
   * payment deadline cannot be determined. null = it resolves (or the carrier
   * owes no term of its own choice). Optional for older payloads.
   */
  paymentTermWarning?: string | null;
  driver?: Driver;
  truck?: Truck;
  trailer?: Trailer;
  route?: Route;
  customer?: Customer;
  cargoType?: CargoType;
  fuelSupplier?: { id: number; name: string } | null;
  pairing?: TripPairSummary | null;
  instructions?: TripInstruction | null;
  accountingLock: ShipmentAccountingLockSummary | null;
  /** True once the assigned driver acknowledged the order (ORDER_RECEIVED
   *  milestone) — locks reassignment per the server guard. Optional for
   *  older payloads. */
  driverAccepted?: boolean;
  /**
   * F6 factory-site view (GET /api/trips/:id route attach). Name/address
   * prefer the dispatch-frozen columns; `contactPhone` always reads the LIVE
   * master-data site — the same number the driver channel dials as SĐT kho,
   * so the admin trip detail renders the shared TelLink tap-to-call
   * (REQ-14 sweep, card 211026130743). Null when no factory-like site exists.
   */
  factorySite?: {
    name: string;
    address: string | null;
    source: 'SNAPSHOT' | 'LIVE';
    contactName: string | null;
    contactPhone: string | null;
  } | null;
}

export interface ShipmentAccountingLockSummary {
  billingDocumentId: number;
  billingDocumentNumber?: string | null;
  activatedAt: string;
  activatedByName?: string | null;
  reason: string;
}

/**
 * SIL-1095 — one derived lane of the chi tiết lô status block (KB §1.4.3).
 * `state` is the lane's own value, `detail` the supporting facts (missing
 * document names, counts, amounts), `tone` the house color-dot role:
 * ok = completion/money received · warn = needs attention · danger = blocked
 * or overdue · neutral = informational (design-guidelines §2).
 */
export interface ShipmentLotStatusEntry {
  status: ShipmentLotStatus;
  label: string;
  state: string;
  detail: string | null;
  tone: 'ok' | 'warn' | 'danger' | 'neutral';
}

/** The five-lane summary, KB order, never merged into one state. */
export interface ShipmentLotStatusSummary {
  entries: ShipmentLotStatusEntry[];
  /** SIL-1096 — nhận phơi (Lớp 3) facts for the chot-debit readiness
   *  popover: one row per trip with a financial-state row; `taken` counts
   *  rows with a phoiTakenDate (the phoi board's binary state law). Optional
   *  on the wire like every late-added field. */
  phoiFacts?: { total: number; taken: number };
  /** SIL-1096 — cost-grid facts for the popover's "phụ phí/chưa duyệt" line:
   *  `unconfirmed` counts live rows still missing the Kế toán confirm stamp
   *  (the SIL-883 axis). Optional on the wire like every late-added field. */
  costFacts?: { total: number; unconfirmed: number };
}

export interface CreateTripRequest {
  customerId: number;
  routeId: number;
  truckId?: number | null;
  driverId?: number | null;
  cargoTypeId: number;
  departureDate: string;
  customerReference?: string;
  containerCount?: number;
  containerTypeId: number;
  pricingRateKey?: string | null;
  creditApprovalRequestId?: number | null;
  creditException?: { reason: string; expiresAt: string; scopeType: 'SHIPMENT'; exposureCeiling: number };
  fuelMode?: FuelMode;
  fuelSupplierId?: number | null;
  vatRate?: number;
  carrierType?: 'OWN' | 'EXTERNAL';
  externalCarrierId?: number | null;
  externalFreightCost?: number | null;
  externalPlateNumber?: string | null;
  externalDriverName?: string | null;
  externalDriverPhone?: string | null;
}

export interface TripPairDraftInput {
  plannedStartAt: string;
  plannedEndAt: string;
  canonicalOrigin: string;
  canonicalDestination: string;
  cargoWeightKg: number;
  /** Card 211026152138 — null when the trip has no snapshotted capacity: the
   *  pair saves with a soft advisory instead of the MISSING_CAPACITY block. */
  vehicleCapacityKg: number | null;
  expectedVersion?: number;
}

export interface CreateTripPairRequest {
  firstTripId: number;
  secondTripId: number;
  /** Ghép chuyến kind; omitted ⇒ backend defaults to KET_HOP. */
  pairKind?: TripPairKind;
  firstTrip: TripPairDraftInput;
  secondTrip: TripPairDraftInput;
}

export interface TripPairRecord {
  id: number;
  status: TripPairStatus;
  pairKind: TripPairKind;
  firstTripId: number;
  secondTripId: number;
  emptyDistanceKm: string | null;
  combinedEfficiencyPercent: string | null;
  requiredGapMinutes: number | null;
  actualGapMinutes: number | null;
  breakReason: TripPairBreakReason | null;
  survivingTripId: number | null;
  lateByMinutes: number | null;
  createdBy: number | null;
  brokenBy: number | null;
  brokenAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Non-blocking advisories from pair creation (e.g. KEP on different routes). */
  warnings?: string[];
}

export interface DriverOrderedPairView {
  date: string;
  active: {
    id: number; tripCode: string | null; departureDate: string; status: string;
    routeName: string | null; truckPlate: string | null; customerName: string | null;
    containerNumbers: string[];
  } | null;
  next: {
    id: number; tripCode: string | null; departureDate: string; status: string;
    routeName: string | null; truckPlate: string | null; customerName: string | null;
    containerNumbers: string[];
  } | null;
  firstOrderLate: boolean;
  allToday: Array<{
    id: number; tripCode: string | null; departureDate: string; status: string;
    routeName: string | null; truckPlate: string | null; customerName: string | null;
    containerNumbers: string[];
  }>;
  pair: {
    pairId: number;
    status: TripPairStatus;
    breakReason: TripPairBreakReason | null;
    emptyDistanceKm: string | null;
    combinedEfficiencyPercent: string | null;
    requiredGapMinutes: number | null;
    actualGapMinutes: number | null;
    lateByMinutes: number | null;
    first: {
      id: number; tripCode: string | null; departureDate: string; status: string;
      routeName: string | null; truckPlate: string | null; customerName: string | null;
      containerNumbers: string[];
    } | null;
    second: {
      id: number; tripCode: string | null; departureDate: string; status: string;
      routeName: string | null; truckPlate: string | null; customerName: string | null;
      containerNumbers: string[];
    } | null;
  } | null;
}

export interface TripLegInput {
  sequence: number;
  origin: string;
  destination: string;
  km: number;
  loadingType: LoadingType;
}

export interface UpdateTripFiguresRequest {
  legs: TripLegInput[];
  customerId?: number;
  departureDate?: string;
  completedAt?: string;
  fuelMode: FuelMode;
  fuelLitersOverride?: number | null;
  fuelSupplementLiters?: number;
  fuelSupplementReason?: string;
  fuelActualUnitPrice?: number | null;
  fuelSupplierId?: number | null;
  tollsDiscount?: number;
  tollsAddition?: number;
  tollsStations?: number;
  hasReturnCargo?: boolean;
  roadAllowanceOverride?: number | null;
  driverSalary?: number;
  revenue?: number;
  revenueEmptyReturn?: number;
  revenueCombine?: number;
  customerCommission?: number;
  tripWageDays?: number;
  twoPointDeliveryBonus?: number;
  vehicleShiftAllowance?: number;
  notes?: string;
  photoUrls?: string[];
  version?: number;
  routeId?: number;
  vatRate?: number;
  carrierType?: 'OWN' | 'EXTERNAL';
  externalCarrierId?: number;
  externalFreightCost?: number;
  externalPlateNumber?: string;
  externalDriverName?: string;
  externalDriverPhone?: string;
}

export type BulkTripFiguresMode = 'pre-departure' | 'actuals';

export interface BulkUpdateTripFiguresRequest {
  updates: Array<{
    tripId: number;
    mode?: BulkTripFiguresMode;
    figures: UpdateTripFiguresRequest;
    governanceReason?: string;
  }>;
}

export interface BulkUpdateTripFiguresResult {
  tripId: number;
  ok: boolean;
  trip?: Trip;
  governanceAction?: Record<string, unknown>;
  pendingApproval?: boolean;
  error?: string;
}

export interface BulkUpdateTripFiguresResponse {
  results: BulkUpdateTripFiguresResult[];
  updated: number;
  pending: number;
  failed: number;
}

export interface CreatePaymentRequest {
  customerId: number;
  receiptId: string;
  amount?: number;
  payments?: { tripId: number; amount: number }[];
  treasuryAccountId?: number;
  valueDate?: string;
  physicalReference?: string;
  externalReference?: string;
  paymentContractVersion?: 2;
}

export type PaymentAllocationMethod = 'OLDEST_DUE' | 'EXPLICIT';

export interface PaymentReceiptAllocation {
  tripId: number;
  amount: number;
  processingDueDate: string | null;
  issueTimestamp: string;
  /** SIL-1488 — the authority the money landed on. SERVICE_FEE rows anchor on
   *  trip_expenses.id (a recorded chi-hộ fee), not a trip, so they carry a
   *  display `label` instead of resolving a trip code. Optional for deploy
   *  skew: an older backend omits both keys. */
  targetType?: 'TRIP' | 'BILLING_DOCUMENT' | 'SERVICE_FEE';
  label?: string;
}

export interface PaymentReceiptResult {
  id: number;
  receiptId: string;
  customerId: number;
  receivedAmount: number;
  allocations: PaymentReceiptAllocation[];
  allocatedTotal: number;
  unappliedAmount: number;
  refundedAmount: number;
  version: number;
  allocationMethod: PaymentAllocationMethod;
  treasuryAccountId?: number | null;
  valueDate?: string | null;
  physicalReference?: string | null;
  paymentContractVersion?: number;
  createdAt: string;
}

export interface PaymentReceiptResponse {
  result: PaymentReceiptResult;
  replayed: boolean;
}

export interface CreatePenaltyRequest {
  driverId: number;
  tripId?: number;
  reasonId?: number;
  customReason?: string;
  amount: number;
  date: string;
}

export interface CreateAdjustmentRequest {
  tripId: number;
  amount: number;
  note: string;
  signedAgreementRef: string;
}

export interface LoginResponse {
  token: string;
  user: UserPublic;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CursorPaginatedResponse<T> {
  items: T[];
  total: number;
  limit: number;
  nextCursor: string | null;
}

export interface DashboardStats {
  revenue: number;
  costs: number;
  grossProfit: number;
  tripCount: number;
  /** Count of LOCKED trips — the subset whose revenue/costs contribute to the KPIs. */
  lockedTrips?: number;
  completedTrips: number;
  inTransitTrips: number;
  /** Số đầu kéo đang chạy thật (distinct truckId của chuyến IN_TRANSIT) —
   *  mẫu số/tử số cho 'Sẵn sàng' + 'Tỷ lệ sử dụng' (SIL-1314: đếm chuyến
   *  trên tổng đầu kéo cho ra 194% vô nghĩa). */
  runningTrucks?: number;
  totalTrucks?: number;
  totalDrivers?: number;
  fleetStatus?: Record<string, number>;
  topOverdueCustomer?: { name: string; balance: number; days: number } | null;
  topShareholder?: { name: string; percentage: number } | null;
  decisionItems?: DashboardDecisionItem[];
}

export interface TreasuryAccountPosition {
  accountId: number;
  code: string;
  name: string;
  type: 'CASH' | 'BANK';
  openingBalance: number;
  inflow: number;
  outflow: number;
  bookBalance: number;
  asOf: string;
  coverage: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE';
}

export interface TreasuryPosition {
  asOf: string;
  currency: 'VND';
  cashBookBalance: number | null;
  bankBookBalance: number | null;
  coverage: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE';
  accounts: TreasuryAccountPosition[];
}

export interface CustomerVisibleEventDto {
  id: number;
  shipmentId: number;
  eventType: 'MILESTONE' | 'DELIVERY_PLAN' | 'DOCUMENT_UPDATE' | 'DEBIT_NOTE_CONFIRMATION';
  version: number;
  title: string;
  message: string;
  occurredAt: string;
  acknowledged: boolean;
  acknowledgedAt: string | null;
}

export interface RecoverableCostEligibility {
  expenseId: number;
  expenseVersion: number;
  customerId: number;
  shipmentId: number;
  tripId: number;
  approvalStatus: string;
  evidenceStatus: 'COMPLETE' | 'MISSING' | 'SUBSTITUTE_ALLOWED';
  billingState: 'ELIGIBLE' | 'CLAIMED' | 'ADJUSTMENT_REQUIRED' | 'BLOCKED';
  recoverablePrincipalAmount: number | null;
  serviceFeeAmount: number | null;
  blockedReason: string | null;
}

export interface ProfitabilityReportRow {
  key: string;
  label: string | null;
  attributionStatus: 'ATTRIBUTED' | 'MISSING';
  revenue: number;
  directCost: number;
  sharedOverhead: number;
  allocatedFleetFixedCost: number;
  profit: number;
  tripCount: number;
  sourceTripIds: number[];
  /** Operational source labels for links. Internal trip IDs are not user-facing copy. */
  sourceTripReferences: Array<{
    tripId: number;
    reference: string;
  }>;
  marginRatio: number | null;
  alertState: LowMarginState;
  attributionNote: string;
}

export type LowMarginState = 'LOW_MARGIN' | 'OK' | 'UNCONFIGURED' | 'NOT_COMPARABLE';

export interface ProfitabilityReportPeriod {
  month: number;
  year: number;
}

export interface ProfitabilityReport {
  requestedPeriod: ProfitabilityReportPeriod;
  resolvedPeriod: {
    start: string;
    endExclusive: string;
  };
  dimension: 'CUSTOMER' | 'ROUTE' | 'TRUCK' | 'DISPATCHER' | 'SALESPERSON' | 'MONTH' | 'YEAR' | 'CONTAINER' | 'VEHICLE';
  page: number;
  limit: number;
  totalGroups: number;
  totalPages: number;
  items: ProfitabilityReportRow[];
  totals: {
    revenue: number;
    directCost: number;
    sharedOverhead: number;
    profit: number;
  };
  lowMarginPolicy: {
    status: 'CONFIGURED' | 'UNCONFIGURED';
    source: 'APPROVED_GOVERNANCE' | 'UNCONFIGURED';
    policyVersionId: number | null;
    publicVersion: string | null;
    effectiveFrom: string | null;
    thresholdRatio: number | null;
    thresholdPercent: number | null;
    filter: 'ALL' | 'LOW_MARGIN';
    totals: {
      marginRatio: number | null;
      alertState: LowMarginState;
    };
    note: string;
  };
  unallocated: {
    key: 'SHARED_OVERHEAD';
    label: string;
    amount: number;
    otherIncome: number;
    components: {
      maintenance: number;
      companyExpenses: number;
      fleetFixedCost: number;
    };
  };
  sourceCoverage: {
    snapshottedTrips: number;
    pnlTrips: number;
    missingAttribution: number;
  };
  reconciliation: {
    expectedNetProfit: number;
    reportedNetProfit: number;
    difference: number;
    status: 'RECONCILED' | 'PARTIAL';
    note: string;
  };
  asOf: string;
  timezone: string;
  definitionVersion: string;
  consistency: 'BEST_EFFORT';
  checksum: string;
}

export interface DashboardFleetAttentionItem {
  truckId: number;
  licensePlate: string;
  status: string;
  daysSinceLastTrip: number | null;
  reason: string;
}

export interface DashboardWidgets {
  twoWayCargoRatio: {
    percentage: number;
    tripsWithReturnCargo: number;
    totalBillableTrips: number;
  };
  fleetAttention: DashboardFleetAttentionItem[];
  periodOverPeriod: {
    currentRevenue: number;
    previousRevenue: number;
    revenueChangePct: number;
    currentProfit: number;
    previousProfit: number;
    profitChangePct: number;
  };
}

export type DashboardDecisionSeverity = 'critical' | 'warning' | 'info' | 'success';

export type DashboardDecisionKind =
  | 'receivables'
  | 'dispatch'
  | 'renewal'
  | 'fuel'
  | 'trip-lock'
  | 'trip-data'
  | 'profit-close'
  | 'all-clear';

export interface DashboardDecisionItem {
  id: string;
  kind: DashboardDecisionKind;
  severity: DashboardDecisionSeverity;
  title: string;
  subtitle: string;
  actionLabel?: string;
  route?: string;
  priority: number;
}

/** Parse a threshold value safely — returns fallback for NaN/null/undefined */
export function parseThreshold(raw: string | number | null | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export interface AgingBucket {
  range: string;
  amount: number;
}

/**
 * Period summary for the AR/AP detail pages' period filter.
 *
 * Sign convention (mirrors LedgerService.postEntry):
 *   - CUSTOMER (AR): outstanding balance grows with debits, shrinks with credits.
 *     `periodActivity = debitTotal − creditTotal`.
 *   - VENDOR  (AP): outstanding balance grows with credits, shrinks with debits.
 *     `periodActivity = creditTotal − debitTotal`.
 *
 * `openingBalance` is read from the stored `balance` column of the ledger row
 * with the largest `id` strictly before `dateFrom` (0 if none). `closingBalance
 * = openingBalance + periodActivity`.
 *
 * On the wire this field is OMITTED from `CustomerStatement` /
 * `SupplierStatement` when no period filter is active (the backend returns
 * `null` and the caller omits it). Frontend consumers should treat `undefined`
 * as "no period filter — render the all-time total / loading state" and never
 * expect a present-but-null-valued object.
 */
export interface PeriodSummary {
  openingBalance: number;
  closingBalance: number;
  periodActivity: number;
  debitTotal: number;
  creditTotal: number;
  dateFrom: string | null;
  dateTo: string | null;
}

export interface UnpaidTrip {
  tripId: number;
  date: string;
  outstanding: number;
  note: string;
  issueTimestamp?: string;
  originalDueDate?: string | null;
  processingDueDate?: string | null;
  dueDateAdjusted?: boolean;
}

export interface CustomerStatement {
  customer: Pick<Customer, 'id' | 'name' | 'contactInfo' | 'isCarrier' | 'creditLimit' | 'creditWarningThreshold'> & { debitNoteMode?: string | null };
  ledgerRows: LedgerEntry[];
  agingBuckets: AgingBucket[];
  totalOutstanding: number;
  /** SIL-1361 (FIN-05) — "tiền chưa ghép": receipt money still unapplied to
   *  any obligation. A separate fact from the debt — never netted into
   *  totalOutstanding. */
  unappliedCash?: number;
  /** Current governed exposure, including approved-but-uncollected commitments. */
  approvedUncollected: number;
  totalExposure: number;
  utilization: number | null;
  availableCapacity: number | null;
  unpaidTrips: UnpaidTrip[];
  /** Computed for the requested range; an unscoped request returns the
   *  whole-history summary (SIL-1444 — closing = the table's last balance). */
  periodSummary?: PeriodSummary;
}

export interface DebtOffset {
  id: number;
  customerId: number;
  supplierId: number;
  partnerId: number;
  amount: string;
  offsetDate: string;
  currency: 'VND';
  minutesReference: string;
  minutesDocumentHash: string | null;
  note: string | null;
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdBy: number | null;
  approvedBy: number | null;
  approvedAt: string | null;
  createdAt: string;
}

// ─── Billing Documents (debit notes + payment statements) ─────────────────────
// Saved SNAPSHOT documents composed by kế toán / quản lý.
// Saving never mutates the append-only ledger — these are presentation artifacts.
// entityType CUSTOMER = AR customer (debit note) OR AP external carrier (payment
// statement, since carriers live in the customers catalog per decision D-E/F);
// entityType VENDOR = AP supplier (fuel / ancillary).

export type BillingDocumentType = 'DEBIT_NOTE' | 'PAYMENT_STATEMENT';
export type BillingDocumentEntityType = 'CUSTOMER' | 'VENDOR';
export type BillingLineSourceType = 'TRIP' | 'EXPENSE' | 'ADHOC';
export type BillingLineType = 'FREIGHT' | 'SERVICE_FEE' | 'ADHOC';
export type BillingVatTreatment = 'STANDARD' | 'ZERO_RATED' | 'EXEMPT';
export type BillingVatRate = 0 | 0.05 | 0.08 | 0.10;
export type DebitNoteColumnVariable =
  | 'rowIndex'
  | 'departureDate'
  | 'deliveryDate'
  | 'truckPlate'
  | 'vehicleType'
  | 'actionType'
  | 'origin'
  | 'destination'
  | 'deliveryAddress'
  | 'factoryName'
  | 'tradeDirectionLabel'
  | 'billNumber'
  | 'declarationNumber'
  | 'quantityLabel'
  | 'container20Count'
  | 'container40Count'
  | 'containerCount'
  | 'containerNumbers'
  | 'cargoVolumeCbm'
  | 'routeName'
  | 'description'
  | 'lineTypeLabel'
  | 'unit'
  | 'amount'
  | 'deliveryFeeAmount'
  | 'freightAmount'
  | 'portFeeAmount'
  | 'otherServiceFeeAmount'
  | 'fuelSurchargeAmount'
  | 'serviceFeeAmount'
  | 'totalAmount'
  | 'serviceFeeDescription'
  | 'recoverableSupplierName'
  | 'recoverableFeeType'
  | 'recoverableDocumentCode'
  | 'recoverableAmount'
  | 'note'
  | 'tripCode'
  | 'documentCode';

export interface BillingLineRenderData {
  tripCode?: string | null;
  tripId?: number | null;
  documentCode?: string | null;
  departureDate?: string | null;
  deliveryDate?: string | null;
  truckPlate?: string | null;
  vehicleType?: string | null;
  actionType?: string | null;
  origin?: string | null;
  destination?: string | null;
  deliveryAddress?: string | null;
  factoryName?: string | null;
  tradeDirectionLabel?: string | null;
  billNumber?: string | null;
  declarationNumber?: string | null;
  quantityLabel?: string | null;
  container20Count?: number | null;
  container40Count?: number | null;
  containerCount?: number | null;
  cargoVolumeCbm?: number | null;
  deliveryFeeAmount?: number | null;
  freightAmount?: number | null;
  portFeeAmount?: number | null;
  otherServiceFeeAmount?: number | null;
  fuelSurchargeAmount?: number | null;
  serviceFeeAmount?: number | null;
  totalAmount?: number | null;
  serviceFeeDescription?: string | null;
  recoverableSupplierName?: string | null;
  recoverableFeeType?: string | null;
  recoverableDocumentCode?: string | null;
  recoverableAmount?: number | null;
  note?: string | null;
  sourceVersion?: string | null;
  sourceChangedAt?: string | null;
  sourceReason?: string | null;
  financialPostingId?: number | null;
  financialPostingVersion?: number | null;
  postingChecksum?: string | null;
}

export type BillingLineProvenanceStatus = 'CURRENT' | 'STALE' | 'REMOVED';
export type BillingDocumentAuthorityState = 'CURRENT' | 'STALE' | 'ADJUSTMENT_REQUIRED';

export interface BillingDocumentLegalInvoiceRef {
  provider?: string;
  status: 'PENDING' | 'UNKNOWN' | 'ISSUED' | 'DEAD' | 'CANCELED';
  providerReference?: string;
  requestVersion: number;
  payloadHash?: string;
  checksum?: string;
  issuedAt?: string;
  updatedAt: string;
}

export interface BillingLineProvenance {
  sourceVersion: string | null;
  currentSourceVersion: string | null;
  sourceChangedAt: string | null;
  status: BillingLineProvenanceStatus;
  reason: string | null;
}

export interface BillingDocumentCorrection {
  actionId: number;
  status: string;
  reason: string;
  amount: number;
  createdAt: string;
  approvedAt?: string | null;
  appliedAt?: string | null;
  ledgerEntryId?: number | null;
  applicationResult?: Record<string, unknown> | null;
}

export interface BillingDocumentLine {
  id?: number;
  documentId?: number;
  sourceType: BillingLineSourceType;
  sourceId: number | null;        // tripId | tripExpenseId | null (ADHOC)
  lineType: BillingLineType;
  typeLabel: string;              // Custom label for lineType (e.g. Doanh thu, Phí chi hộ)
  unit: string;                   // Custom unit (e.g. lần, chuyến)
  description: string;
  routeName?: string | null;
  containerNumbers?: string[] | null;
  renderData?: BillingLineRenderData | null;
  financialPostingId?: number | null;
  financialPostingVersion?: number | null;
  postingChecksum?: string | null;
  baseAmount: number;             // server-derived VAT-exclusive net amount, VND
  amountOverride?: number | null; // edited amount; effective = override ?? baseAmount
  excluded?: boolean;             // hidden from this document
  vatTreatment?: BillingVatTreatment;
  vatRate?: BillingVatRate;
  vatTreatmentVersion?: string;
  netAmount?: number;
  taxAmount?: number;
  grossAmount?: number;
  sortOrder: number;
  provenance?: BillingLineProvenance | null;
}

export interface BillingDocumentOfficialIdentitySnapshot {
  issuer: {
    name: string;
    address: string;
    taxCode: string;
    representative: string;
    representativeTitle: string;
    phone: string;
    bankAccount: string;
    bankName: string;
    email: string;
    logoStorageKey: string | null;
  };
  counterparty: {
    entityType: BillingDocumentEntityType;
    name: string;
    address: string;
    taxCode: string;
    representative: string;
    representativeTitle: string;
    phone: string;
    contactInfo: string;
  };
  signatures: {
    leftLabel: string;
    leftName: string;
    rightLabel: string;
    rightName: string;
  };
  captureMetadata: {
    mode: 'ISSUED_AT_TRANSITION' | 'LEGACY_CURRENT_MASTER_BACKFILL';
    capturedAt: string;
  };
}

export interface BillingDocument {
  id: number;
  version?: number;
  type: BillingDocumentType;
  entityType: BillingDocumentEntityType;
  entityId: number;
  entityName?: string;
  rangeFrom: string;              // ISO date (trip departure-date basis)
  rangeTo: string;
  note: string | null;
  totalInclVat: number;           // sum of non-excluded effective line amounts
  totalNet?: number;
  totalTax?: number;
  totalGross?: number;
  vatTreatmentVersion?: string;
  debitNoteStatus?: 'DRAFT' | 'SENT' | 'PENDING_CONFIRM' | 'CONFIRMED' | 'PARTIAL_PAID' | 'PAID' | 'REJECTED' | 'CANCELED' | null;
  /** When the note transitioned DRAFT → SENT; null while still a draft. */
  issuedAt?: string | null;
  /**
   * Customer LIVE debit-note books (Σ totalGross over the customer's billing
   * documents that exist, are not soft-deleted and are not CANCELED)
   * immediately before / with this note. Null on drafts. after − before = the
   * note's own gross while it is live, 0 once canceled, so the history card
   * can reconcile the debt change the note accounts for (SIL-855 round 9).
   */
  arBalanceBefore?: number | null;
  arBalanceAfter?: number | null;
  customerConfirmedAt?: string | null;
  customerConfirmedBy?: string | null;
  ledgerAdjustmentAmount?: number; // net AR adjustment posted by this document
  /** Frozen customer contract/calendar authority captured when the document was created. */
  originalDueDate?: string | null;
  processingDueDate?: string | null;
  paymentTermDaysApplied?: number | null;
  paymentDatePolicyApplied?: 'NEXT_BUSINESS_DAY' | 'CALENDAR_DAY' | null;
  officialIdentitySnapshot?: BillingDocumentOfficialIdentitySnapshot | null;
  legalInvoiceRef?: BillingDocumentLegalInvoiceRef | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  // Template used to render this doc. The snapshot is the frozen render-only
  // copy actually used at export — see DebitNoteTemplateSnapshot.
  debitNoteTemplateId?: number | null;
  debitNoteTemplateSnapshot?: DebitNoteTemplateSnapshot | null;
  authorityState?: BillingDocumentAuthorityState;
  corrections?: BillingDocumentCorrection[];
  lines: BillingDocumentLine[];
}

/** Lines returned by the generate/preview step, before save. */
export type BillingDraftLine = Omit<BillingDocumentLine, 'id' | 'documentId'>;

export interface BillingDraftBlockedTrip {
  tripId: number;
  tripCode: string | null;
  reason: string;
}

export interface BillingDraftEligibilitySummary {
  includedTripCount: number;
  blockedTrips: BillingDraftBlockedTrip[];
}

export interface BillingDocumentDraft {
  type: BillingDocumentType;
  entityType: BillingDocumentEntityType;
  entityId: number;
  entityName: string;
  rangeFrom: string;
  rangeTo: string;
  lines: BillingDraftLine[];
  totalInclVat: number;
  totalNet?: number;
  totalTax?: number;
  totalGross?: number;
  vatTreatmentVersion?: string;
  eligibilitySummary?: BillingDraftEligibilitySummary | null;
}

export interface BillingDocumentAdjustmentRequest {
  reason: string;
}

// ─── Billing document Excel templates ────────────────────────────────────────
// Excel-only column templates. Accountants define the table columns and bind
// each column to a supported variable from BillingDocumentLine/renderData.
export interface DebitNoteTemplateColumn {
  id: string;
  label: string;
  variable: DebitNoteColumnVariable;
  headerGroup?: string | null;
  width: number;
  align: 'left' | 'center' | 'right';
  format: 'text' | 'date' | 'number' | 'currency';
  total: boolean;
}

export interface DebitNoteTemplate {
  id: number;
  name: string;
  isDefault: boolean;
  documentType: BillingDocumentType;
  titleText: string;
  issuerName: string | null;
  issuerAddress: string | null;
  issuerTaxCode: string | null;
  issuerRepresentative?: string | null;
  accentColor: string;
  showContainerColumn: boolean;
  showUnitColumn: boolean;
  groupingMode: 'ROUTE' | 'LINE_TYPE' | 'NONE';
  columns: DebitNoteTemplateColumn[];
  amountInWords: boolean;        // Phase 2 — rendered read-only in UI
  orientation: 'landscape' | 'portrait';
  termsText: string | null;
  signatureLeftLabel: string | null;
  signatureLeftName: string | null;
  signatureRightLabel: string | null;
  signatureRightName: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/**
 * Frozen render-only copy of a template, stored on each billing document so a
 * historical debit note re-exports identically after the template is edited or
 * deleted.
 */
export interface DebitNoteTemplateSnapshot {
  id: number | null;
  name: string;
  titleText: string;
  issuerName: string | null;
  issuerAddress: string | null;
  issuerTaxCode: string | null;
  issuerRepresentative?: string | null;
  accentColor: string;
  showContainerColumn: boolean;
  showUnitColumn: boolean;
  groupingMode: 'ROUTE' | 'LINE_TYPE' | 'NONE';
  columns: DebitNoteTemplateColumn[];
  orientation: 'landscape' | 'portrait';
  termsText: string | null;
  signatureLeftLabel: string | null;
  signatureLeftName: string | null;
  signatureRightLabel: string | null;
  signatureRightName: string | null;
}

// ─── Reports ────────────────────────────────────────────────────────────────────

export type PnlAllocationReasonCode =
  | 'UNCONFIGURED_POLICY'
  | 'UNCONFIGURED_PROFILE'
  | 'NOT_IN_SERVICE'
  | 'FULLY_DEPRECIATED'
  | 'ZERO_ELIGIBLE_REVENUE'
  | 'MISSING_TRUCK_ATTRIBUTION';

export interface PnlFinancialPolicy {
  reportMonth: { month: number; year: number };
  reportMonthStart: string;
  status: 'CONFIGURED' | 'UNCONFIGURED';
  source: 'APPROVED_GOVERNANCE' | 'UNCONFIGURED';
  publicVersion: string | null;
  policyVersionId: number | null;
  effectiveFrom: string | null;
  lowMarginThresholdRatio: number | null;
  lowMarginThresholdPercent: number | null;
  depreciationMethod: 'STRAIGHT_LINE' | null;
  allocationBasis: 'COMPLETED_TRIP_REVENUE_SHARE' | null;
}

export interface PnlTruck {
  id: number;
  plate: string;
  revenue: number;
  costs: number;
  profit: number;
  trips: number;
  maintenanceExpenses: number;
  variableTripCosts: number;
  allocatedFleetFixedCost: number;
  unallocatedFleetFixedCost: number;
  monthlyDepreciation: number;
  monthlyFixedCost: number;
  eligibleRevenue: number;
  allocationReasonCodes: PnlAllocationReasonCode[];
  profileVersionId: number | null;
  profileEffectiveFrom: string | null;
  profileSource: FinancialReportingSource;
  serviceMargin?: number;
  externalMargin?: number;
}

export interface PnlMaintenanceItem {
  id: number;
  expenseDate: string;
  categoryName: string;
  supplierName: string;
  vehicleComponent: 'TRUCK' | 'TRAILER' | null;
  amount: number;
  note: string | null;
}

export interface PnlTripDetail {
  id: number;
  financialPostingVersionId?: number | null;
  financialPostingVersion?: number | null;
  tripCode: string;
  departureDate: string;
  routeName: string;
  revenue: number;
  customerCommission: number;
  fuelOrHireCost: number;
  roadAllowance: number;
  tollAndCompanyTickets: number;
  driverAndAllowances: number;
  reconciledExtraCost?: number;
  totalCost: number;
  allocatedFleetFixedCost: number;
  totalCostWithFleetFixedCost: number;
  profit: number;
  netProfitAfterFleetFixedCost: number;
  costDifference: number;
  costMatches: boolean;
  isExternal: boolean;
  vehicleBucketId: number;
}

export interface PnlReport {
  period: { month: number; year: number };
  totalRevenue: number;
  totalCosts: number;
  grossProfit: number;
  managementFee: number;
  otherIncome: number;
  netProfit: number;
  tripCount: number;
  trucks: PnlTruck[];
  maintenanceExpensesTotal: number;
  maintenanceExpensesByTruck: Record<number, string>;
  maintenanceByComponent: Record<number, { truck: number; trailer: number }>;
  maintenanceItemsByTruck?: Record<number, PnlMaintenanceItem[]>;
  tripDetails?: PnlTripDetail[];
  companyExpenses: number;
  categoryBreakdown: Array<{ categoryName: string; total: string }>;
  /** SIL-943 (K8.22) — recorded chi phí ngoài (shipments.debit_external_cost)
   *  of the month's lots; null = chưa lô nào nhập. Phí RU lives inside it and
   *  is reported separately as a display component (roadUsageFeeTotal). */
  externalCostTotal?: number | null;
  /** SIL-943 — Phí RU (pricing rate_key='RU') of the month's lots, display-only
   *  inside 'Chi phí ngoài'; never added on top of externalCostTotal. */
  roadUsageFeeTotal?: number;
  serviceMarginTotal?: number;
  externalMarginTotal?: number;
  externalTripsCount?: number;
  financialPolicy?: PnlFinancialPolicy;
  fleetDepreciationTotal?: number;
  fleetMonthlyFixedCostTotal?: number;
  allocatedFleetFixedCostTotal?: number;
  unallocatedFleetFixedCostTotal?: number;
}

// ─── Salary Period ─────────────────────────────────────────────────────────────

export interface SalaryPeriod {
  id: number;
  month: number | null;           // null for global default row
  year: number | null;            // null for global default row
  startDate: string | null;      // null for global default (derived)
  endDate: string | null;        // null for global default (derived)
  label: string | null;
  defaultStartDay: number | null; // only set on global default
  defaultEndDay: number | null;   // only set on global default
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** Resolved salary period date range returned by the resolve endpoint */
export interface SalaryPeriodRange {
  month: number;
  year: number;
  start: string;  // YYYY-MM-DD inclusive
  end: string;    // YYYY-MM-DD inclusive
  label: string;
}
