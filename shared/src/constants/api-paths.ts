/**
 * Shared API path constants — single source of truth for frontend ↔ backend routing.
 * Frontend prepends `/api` via the ApiClient; backend mounts routers at these paths.
 */

// ─── Auth ──────────────────────────────────────────────────────────────────────
export const AUTH = {
  LOGIN: '/auth/login',
  ME: '/auth/me',
  USERS: '/auth/users',
  USERS_ROSTER: '/auth/users/roster',
  USER: (id: number) => `/auth/users/${id}`,
} as const;

// ─── Trips ─────────────────────────────────────────────────────────────────────
export const TRIPS = {
  LIST: '/trips',
  DETAIL: (id: number) => `/trips/${id}`,
  CREATE: '/trips',
  COPY: (id: number) => `/trips/${id}/copy`,
  BULK_FIGURES: '/trips/bulk-figures',
  PRE_DEPARTURE: (id: number) => `/trips/${id}/pre-departure`,
  ACTUALS: (id: number) => `/trips/${id}/actuals`,
  DISPATCH: (id: number) => `/trips/${id}/dispatch`,
  PAIRS: '/trips/pairs',
  LOCK: (id: number) => `/trips/${id}/lock`,
  UNLOCK: (id: number) => `/trips/${id}/unlock`,
  CANCEL: (id: number) => `/trips/${id}/cancel`,
  REASSIGN: (id: number) => `/trips/${id}/reassign`,
  ADJUSTMENTS: (id: number) => `/trips/${id}/adjustments`,
  ADJUSTMENT: (id: number) => `/trips/${id}/adjustment`,
  DEPARTURE_DATE: (id: number) => `/trips/${id}/departure-date`,
  CONTAINERS: (id: number) => `/trips/${id}/containers`,
  INSTRUCTIONS: (id: number) => `/trips/${id}/instructions`,
  EXPENSES: (id: number) => `/trips/${id}/expenses`,
  EXPENSE: (tripId: number, eid: number) => `/trips/${tripId}/expenses/${eid}`,
} as const;

export const SHIPMENTS = {
  CUS_WORKSPACE_LIST: '/shipments/cus-workspace',
  CUS_WORKSPACE_CONTAINERS: '/shipments/cus-workspace/containers',
  CUS_WORKSPACE_DETAIL: (shipmentId: number) => `/shipments/cus-workspace/${shipmentId}`,
  CUS_WORKSPACE_CONTAINER_LINE: (shipmentId: number, containerId: number) => `/shipments/cus-workspace/${shipmentId}/containers/${containerId}`,
  CUS_WORKSPACE_CONTAINER_ADD: (shipmentId: number) => `/shipments/cus-workspace/${shipmentId}/containers`,
  CUS_WORKSPACE_CONTAINER_REMOVE: (shipmentId: number, containerId: number) => `/shipments/cus-workspace/${shipmentId}/containers/${containerId}/remove`,
  CUS_WORKSPACE_CONTAINER_APPOINTMENT_COPY: (shipmentId: number, containerId: number) => `/shipments/cus-workspace/${shipmentId}/containers/${containerId}/copy-appointment`,
  CUS_WORKSPACE_CONTAINER_DECLARATION_COPY: (shipmentId: number, containerId: number) => `/shipments/cus-workspace/${shipmentId}/containers/${containerId}/copy-declaration`,
  CUS_WORKSPACE_FINANCE_CONFIRM: (shipmentId: number) => `/shipments/cus-workspace/${shipmentId}/finance-confirmations`,
  CUS_WORKSPACE_DOCUMENT_CUSTODY: (shipmentId: number) => `/shipments/cus-workspace/${shipmentId}/document-custody`,
  CUS_WORKSPACE_DOCUMENT_SET: (shipmentId: number) => `/shipments/cus-workspace/${shipmentId}/document-set`,
  CUS_WORKSPACE_DOCUMENT_DEBT: '/shipments/cus-workspace/document-debt',
  CUS_WORKSPACE_LOCK: (shipmentId: number) => `/shipments/cus-workspace/${shipmentId}/lock`,
  CUS_WORKSPACE_REOPEN_REQUEST: (shipmentId: number) => `/shipments/cus-workspace/${shipmentId}/reopen-requests`,
  CUS_WORKSPACE_REOPEN_DECISION: (shipmentId: number, actionId: number) => `/shipments/cus-workspace/${shipmentId}/reopen-requests/${actionId}/decision`,
  RECOVERY_FACTS: (shipmentId: number) => `/shipments/${shipmentId}/recovery-facts`,
  /** SIL-714 — trip-scoped external-plate update (Cập nhật biển số xe ngoài). */
  TRIP_EXTERNAL_PLATE: (tripId: number) => `/shipments/trips/${tripId}/external-plate`,
  // FB-092/093 — LCL lot grouping commands (cost = cước trả ĐV, rev = cước
  // thu khách). POST-shaped on purpose: the /api/shipments mount maps DELETE
  // to casbin's delete action, which CUS/DISPATCHER do not hold.
  LCL_COST_GROUP: '/shipments/lcl/cost-group',
  /** CR-011.2 Q8 — SỬA/partial update of an existing COST group (add members). */
  LCL_COST_GROUP_UPDATE: '/shipments/lcl/cost-group/update',
  LCL_REV_GROUP: '/shipments/lcl/rev-group',
  LCL_TRUCK: '/shipments/lcl/truck',
  /** Per-lot 'Đổi nhà xe/BKS' form — every live member of a COST group
   *  across grid pages ("2 lô đổi được riêng" in one form). */
  LCL_COST_GROUP_MEMBERS: (groupId: string) => `/shipments/lcl/cost-group/${groupId}/members`,
  LCL_UNMERGE: '/shipments/lcl/unmerge',
  LCL_UNMERGE_GROUP: '/shipments/lcl/unmerge-group',
} as const;

// ─── Geotag (mobile phone GPS geotagging on photo submission) ─────────────────
// Event-driven: capture a phone GPS fix the instant a portal user submits a
// photo (container/seal, port receipt, fuel pump). Mounted at /api/geotag with
// a dedicated `geotag` Casbin resource; per-portal ownership resolved inside
// the service. Share path constants are in @tingting/shared schemas/geotag.ts
// (GEOTAG_PATHS) to keep the entity-type enum co-located with the schema.

// ─── Catalogs & Pricing ────────────────────────────────────────────────────────
export const CATALOGS = {
  BOOTSTRAP: '/catalogs/bootstrap',
  PRICING: '/pricing',
} as const;

// ─── Config entities (CRUD) ────────────────────────────────────────────────────
export const CONFIG = {
  CUSTOMERS: '/customers',
  CUSTOMER: (id: number) => `/customers/${id}`,
  TRUCKS: '/trucks',
  TRUCK: (id: number) => `/trucks/${id}`,
  TRAILERS: '/trailers',
  TRAILER: (id: number) => `/trailers/${id}`,
  ROUTES: '/routes',
  ROUTE: (id: number) => `/routes/${id}`,
  CARGO_TYPES: '/cargo-types',
  CARGO_TYPE: (id: number) => `/cargo-types/${id}`,
  PRICING_TABLES: '/pricing-tables',
  PRICING_TABLE: (id: number) => `/pricing-tables/${id}`,
  // FB-090 LCL: Danh mục Loại xe + bảng giá cước trả nhà xe.
  VEHICLE_SIZE_CLASSES: '/vehicle-size-classes',
  CARRIER_ROUTE_PRICING: '/carrier-route-pricing',
  // SIL-796 r2 — the dispatch dialog's cước-trả seed reads the board cascade
  // (route × vehicle class × [supplier], giá riêng → giá chung) without the
  // CRUD list: one lane lookup answer.
  CARRIER_PRICING_LOOKUP: '/carrier-pricing',
  ROAD_ALLOWANCES: '/road-allowances',
  ROAD_ALLOWANCE: (id: number) => `/road-allowances/${id}`,
  PENALTY_REASONS: '/penalty-reasons',
  PENALTY_REASON: (id: number) => `/penalty-reasons/${id}`,
  MANAGEMENT_FEES: '/management-fees',
  MANAGEMENT_FEE: (id: number) => `/management-fees/${id}`,
  CAP_TABLE: '/cap-table',
  CAP_TABLE_ENTRY: (id: number) => `/cap-table/${id}`,
  DRIVERS: '/drivers',
  DRIVER: (id: number) => `/drivers/${id}`,
  FUEL_CONFIG: '/fuel-config',
  COMPANY_INFO: '/company-info',
  VAT_CONFIG: '/vat-config',
  PAIR_SALARY_SETTINGS: '/pair-salary-settings',
  ROAD_CONFIG: '/road-config',
  SALARY_PERIODS: '/salary-periods',
  SALARY_PERIOD_DEFAULT: '/salary-periods/default',
  SALARY_PERIOD_RESOLVE: '/salary-periods/resolve',
  SUPPLIERS: '/suppliers',
  SUPPLIER: (id: number) => `/suppliers/${id}`,
  EXPENSE_CATEGORIES: '/expense-categories',
  EXPENSE_CATEGORY: (id: number) => `/expense-categories/${id}`,
  PORTS: '/ports',
  DISPATCH_ZONES: '/dispatch-zones',
  TIRE_POSITIONS: '/tire-positions',
  TIRE_POSITION: (id: number) => `/tire-positions/${id}`,
  CONTAINER_TYPES: '/container-types',
  SEAL_TYPES: '/seal-types',
  FUEL_PRICE_HISTORY: '/fuel-price-history',
  DEBIT_NOTE_TEMPLATES: '/debit-note-templates',
  DEBIT_NOTE_TEMPLATE: (id: number) => `/debit-note-templates/${id}`,
  // Freight pricing engine config (docx "Phương án tính cước tự động").
  FUEL_PRICE_PERIODS: '/fuel-price-periods',
  FUEL_PRICE_PERIOD: (id: number) => `/fuel-price-periods/${id}`,
  FREIGHT_RATE_TERMS: '/freight-rate-terms',
  FREIGHT_RATE_TERM: (id: number) => `/freight-rate-terms/${id}`,
  // QA 28/11 F-E — driver↔account link control (Quản trị người dùng ↔ Danh
  // mục Tài xế): bind sets drivers.userId, unbind clears it. ADMIN-only.
  DRIVER_USER_BINDINGS: '/driver-user-bindings',
  DRIVER_USER_BINDING: (id: number) => `/driver-user-bindings/${id}`,
} as const;

// ─── Freight pricing engine runtime (Phương án tính cước tự động) ──────────────
// Live preview + debit-note override over freight_rate_snapshots. The engine
// itself resolves server-side (freight-pricing-engine.service.ts).
export const PRICING_ENGINE = {
  /** GET live preview — ?customerId&routeId&vehicleSizeClassCode&transportDate */
  FREIGHT_PREVIEW: '/pricing/freight-preview',
  /** GET/PUT debit-note override on a frozen snapshot (system value read-only). */
  SNAPSHOT_OVERRIDE: (snapshotId: number) => `/pricing/snapshots/${snapshotId}/override`,
} as const;

// ─── Fleet / Tires (N1) ──────────────────────────────────────────────────────
// Tire CRUD + lifecycle (install/remove/dispose). Mounted under the config
// catch-all so existing config Casbin gating applies; writes additionally
// requireRoles MANAGER/ACCOUNTANT/ADMIN.
export const TIRES = {
  LIST: '/fleet/tires',
  DETAIL: (id: number) => `/fleet/tires/${id}`,
  INSTALL: (id: number) => `/fleet/tires/${id}/install`,
  REMOVE: (id: number) => `/fleet/tires/${id}/remove`,
  DISPOSE: (id: number) => `/fleet/tires/${id}/dispose`,
  TRANSFER: (id: number) => `/fleet/tires/${id}/transfer`,
} as const;

// ─── Financial ──────────────────────────────────────────────────────────────────
export const FINANCIAL = {
  LEDGER: '/ledger',
  CUSTOMER_STATEMENT: (id: number) => `/ledger/customers/${id}/statement`,
  SUPPLIER_STATEMENT: (id: number) => `/ledger/suppliers/${id}/statement`,
  CARRIER_PAYABLE_STATEMENT: (id: number) => `/ledger/carriers/${id}/statement`,
  SUPPLIER_STATEMENT_EXPORT: (id: number) => `/ledger/suppliers/${id}/statement/export`,
  FUEL_INVOICES: '/finance/fuel-invoices',
  FUEL_INVOICE: (id: number) => `/finance/fuel-invoices/${id}`,
  PAYMENTS_RECEIVE: '/payments/receive',
  PAYMENTS_VENDOR: '/payments/vendor',
  PAYMENTS_CARRIER: '/payments/carrier',
  ADJUSTMENTS: '/adjustments',
  PENALTIES: '/penalties',
  PENALTY_CANCEL: (id: number) => `/penalties/${id}/cancel`,
  EXPENSES: '/expenses',
  EXPENSE: (id: number) => `/expenses/${id}`,
  ADVANCE_REQUESTS: '/advance-requests',
  ADVANCE_SETTLEMENTS: '/advance-settlements',
  ADVANCE_SETTLEMENT_DETAIL: (id: number) => `/advance-settlements/${id}`,
  ADVANCE_SETTLEMENT_EXPORT: (id: number, format: string) => `/advance-settlements/${id}/export?format=${format}`,
  ADVANCE_BALANCES: '/advance-balances',
  LEDGER_BALANCES: '/ledger/balances',
  COMMISSIONS: '/commissions',
  DRIVER_PAYOUT: (driverId: number) => `/drivers/${driverId}/payouts`,
  BILLING_DOCUMENTS: '/finance/billing-documents',
  BILLING_DOCUMENT_GENERATE: '/finance/billing-documents/generate',
  BILLING_DOCUMENT: (id: number) => `/finance/billing-documents/${id}`,
  BILLING_DOCUMENT_EXPORT: (id: number) => `/finance/billing-documents/${id}/export`,
  BILLING_DOCUMENT_ISSUE: (id: number) => `/finance/billing-documents/${id}/issue`,
} as const;

// ─── Reports ────────────────────────────────────────────────────────────────────
export const REPORTS = {
  DASHBOARD: '/reports/dashboard',
  PNL: '/reports/pnl',
  RECEIVABLES_SUMMARY: '/reports/receivables-summary',
  RECEIVABLES_AGING: '/reports/receivables-aging',
  PAYABLES_SUMMARY: '/reports/payables-summary',
  RENEWALS: '/expenses/reports/renewals',
  DISTRIBUTE_PROFIT: '/reports/distribute-profit',
  DISTRIBUTION_HISTORY: '/reports/distribution-history',
  DISTRIBUTE_PROFIT_PREVIEW: '/reports/distribute-profit/preview',
} as const;

// ─── Driver portal ─────────────────────────────────────────────────────────────
export const DRIVER = {
  WORK_INBOX: '/driver/me/work-inbox',
  TRIPS: '/driver/me/trips',
  TRIP_DETAIL: (id: number) => `/driver/me/trips/${id}`,
  EARNINGS: '/driver/me/earnings',
  PENALTIES: '/driver/me/penalties',
  VEHICLE_ALERTS: '/driver/me/vehicle-alerts',
  /** M8.3 — two-orders-per-day view (active + next today, firstOrderLate). */
  TWO_ORDERS: '/driver/me/two-orders',
  /** M8.4 — driver progress-event log (append-only timeline). */
  PROGRESS: (tripId: number) => `/driver/me/trips/${tripId}/progress`,
  /** M8.6 — driver payslip periods (issued salary periods with earnings). */
  PAYSLIPS: '/driver/me/payslips',
} as const;

// ─── Forwarder portal ───────────────────────────────────────────────────────────
export const FORWARDER = {
  WORK_INBOX: '/forwarder/me/work-inbox',
  TRIPS: '/forwarder/me/trips',
  TRIP_DETAIL: (id: number) => `/forwarder/me/trips/${id}`,
  ORDER_EXCHANGE_START: (shipmentId: number) => `/forwarder/me/shipments/${shipmentId}/order-exchange/start`,
  ORDER_EXCHANGE_COMPLETE: (shipmentId: number) => `/forwarder/me/shipments/${shipmentId}/order-exchange/complete`,
  CONTAINERS: (tripId: number) => `/forwarder/me/trips/${tripId}/containers`,
  EXPENSES: '/forwarder/me/expenses',
  EXPENSE: (id: number) => `/forwarder/me/expenses/${id}`,
  FORWARDER_EXPENSES: '/forwarder-expenses',
  ADVANCE_REQUESTS: '/forwarder/me/advance-requests',
  ADVANCE_SETTLEMENTS: '/forwarder/me/advance-settlements',
  ADVANCE_SETTLEMENT_PREVIEW: '/forwarder/me/advance-settlements/preview',
  ADVANCE_SETTLEMENT_DETAIL: (id: number) => `/forwarder/me/advance-settlements/${id}`,
  ADVANCE_BALANCE: '/forwarder/me/advance-balance',
  UNLINKED_EXPENSES: '/forwarder/me/unlinked-expenses',
  SUPPLIERS: '/forwarder/me/suppliers',
} as const;

export const PORTAL = {
  WORK_INBOX: '/portal/work-inbox',
  DELIVERY_RESPONSE: (shipmentId: number, eventId: number) => `/portal/shipments/${shipmentId}/customer-events/${eventId}/delivery-response`,
} as const;

export const WORKSPACES = {
  FINANCIAL_INBOX: '/financial/work-inbox',
  DECISION_INBOX: '/dashboard/decision-inbox',
  RESOLVE_DELIVERY_DISPUTE: (responseId: number) => `/dashboard/delivery-disputes/${responseId}/resolve`,
  ADMIN_HEALTH: '/system/admin-health',
} as const;

// ─── Notifications ──────────────────────────────────────────────────────────────
export const NOTIFICATIONS = {
  LIST: '/notifications',
  UNREAD_COUNT: '/notifications/unread-count',
  MARK_READ: (id: number) => `/notifications/${id}/read`,
  MARK_ALL_READ: '/notifications/read-all',
  VAPID_KEY: '/notifications/vapid-key',
  SUBSCRIBE: '/notifications/subscribe',
  UNSUBSCRIBE: '/notifications/unsubscribe',
} as const;

// ─── System ─────────────────────────────────────────────────────────────────────
export const SYSTEM = {
  UPLOAD: '/upload',
  PHOTOS: '/photos',
  AUDIT_LOGS: '/audit-logs',
  MAPS_AUTOCOMPLETE: '/maps/autocomplete',
  HEALTH: '/health',
} as const;

// ─── Salary ─────────────────────────────────────────────────────────────────────
export const SALARY = {
  LIST: '/salary',
  DRIVER_MONTH: (driverId: number, year: number, month: number) => `/salary/${driverId}/${year}/${month}`,
  WORK_DAYS: (driverId: number, year: number, month: number) => `/salary/${driverId}/${year}/${month}/workdays`,
  CONFIRM: (driverId: number, year: number, month: number) => `/salary/${driverId}/${year}/${month}/confirm`,
  UNCONFIRM: (driverId: number, year: number, month: number) => `/salary/${driverId}/${year}/${month}/unconfirm`,
} as const;
