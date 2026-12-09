import React, { useEffect, useRef, lazy, Suspense, type ReactElement } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { SearchProvider } from './context/SearchContext';
import { MonthProvider } from './hooks/useMonth';
import { ReducedMotionProvider } from './hooks/usePrefersReducedMotion';
import { Role } from '@tingting/shared';
import Layout from './components/Layout';
import CustomerPortalLayout from './pages/portal/CustomerPortalLayout';
import PairedOrdersRedirect from './pages/driver/PairedOrdersRedirect';
import { ErrorBoundary } from './components/shared/ErrorBoundary';
import { ToastProvider, useToast, useToastOptional } from './components/shared/Toast';
import { StaleBuildBanner } from './components/shared/StaleBuildBanner';
import { onSessionIdentityChanged } from './lib/api/session';
import { watchPwaStandalone } from './lib/pwa-standalone';
import { homeForRole, routes } from './lib/routes';
import { canReadShipmentDebitRoutes, canReadShipmentRoutes } from './lib/role-access';
import { getDisplayRole, getModernRole } from './lib/role-helpers';
import { canViewInvoiceTracking, canViewReceiptTracking } from './lib/app-access';

export function legacyAdvanceSettlementsTarget(search: string): string {
  const params = new URLSearchParams(search);
  params.set('view', 'settlements');
  return `${routes.advances}?${params.toString()}`;
}

/**
 * SIL-676 — the bare `/settlements` path never existed (QA hit the SPA 404
 * AND `GET /api/settlements` 404; the backend now aliases that API onto the
 * ops self list). This SPA path routes each role to its EXISTING settlements
 * surface — no new page: OPS → /ops/wallet (the /ops/settlements-backed
 * list), CUS → Chi phí - Quyết toán, DRIVER → payslips, DISPATCHER →
 * dispatch home (no settlements surface), CUSTOMER portal → shipments, and
 * the office trio → the Tạm ứng & hoàn ứng workspace's settlements view.
 */
export function settlementsRedirectTarget(role: string): string {
  switch (role) {
    case Role.OPS:
      return routes.opsWallet;
    case Role.CUS:
      return routes.shipmentDebit;
    case Role.DRIVER:
      return routes.myPayslips;
    case Role.DISPATCHER:
      return routes.dispatch;
    case Role.CUSTOMER:
      return routes.portalShipments;
    default:
      return legacyAdvanceSettlementsTarget('');
  }
}

function SettlementsRedirect({ role }: { role: string }) {
  return <Navigate to={settlementsRedirectTarget(role)} replace />;
}

/**
 * QA R27 session-instability: the one shared auth token means another tab in
 * the same browser profile can swap this tab's account (its login) or end it
 * (its logout). The swap/drop is by-design behavior; what this component adds
 * is the missing SIGNAL — a toast naming the account this tab now runs as, so
 * a tester never keeps testing under the wrong role without knowing (the
 * phantom-FAIL class from the R27 environment note).
 */
function SessionNoticeToaster() {
  const { toast } = useToast();
  useEffect(
    () => onSessionIdentityChanged((event) => {
      if (event.kind === 'cross-tab-login') {
        const name = event.current.fullName?.trim() || `#${event.current.userId}`;
        toast({
          kind: 'warning',
          message: `Thẻ khác đã đăng nhập — phiên này chuyển sang ${name} (${getDisplayRole(event.current.role)}). Kiểm tra lại vai trò trước khi tiếp tục.`,
          duration: 10_000,
        });
      } else {
        toast({
          kind: 'info',
          message: 'Phiên đăng nhập đã kết thúc ở thẻ khác.',
          duration: 10_000,
        });
      }
    }),
    [toast],
  );
  return null;
}

/**
 * Installed-PWA shell feel (user report 20/10): a home-screen launch must
 * read as native, so web-only decorations — the login © footer and the
 * marketing hero copy — are hidden via the `hide-in-pwa` utility. iOS WebKit
 * cannot be trusted to evaluate the CSS display-mode query, so the
 * `pwa-standalone` class on <html> comes from the hybrid JS detector
 * (lib/pwa-standalone.ts) instead.
 */
function PwaStandaloneMarker() {
  useEffect(() => watchPwaStandalone(), []);
  return null;
}

function LegacyAdvanceSettlementsRedirect() {
  const location = useLocation();
  return <Navigate to={legacyAdvanceSettlementsTarget(location.search)} replace />;
}

const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const TripListPage = lazy(() => import('./pages/TripListPage'));
const TripCreatePage = lazy(() => import('./pages/TripCreatePage'));
const TripDetailPage = lazy(() => import('./pages/TripDetailPage'));
const TripEditPage = lazy(() => import('./pages/TripEditPage'));
const FinancePage = lazy(() => import('./pages/FinancePage'));
const AccountingWorkspacePage = lazy(() => import('./pages/AccountingWorkspacePage'));
const FuelEvidenceReviewPage = lazy(() => import('./pages/FuelEvidenceReviewPage'));
const TreasuryPositionPage = lazy(() => import('./pages/TreasuryPositionPage'));
const RecoverableCostsPage = lazy(() => import('./pages/RecoverableCostsPage'));
const DebtListPage = lazy(() => import('./pages/DebtListPage'));
const DebtDetailPage = lazy(() => import('./pages/DebtDetailPage'));
const PenaltyPage = lazy(() => import('./pages/PenaltyPage'));
const ConfigPage = lazy(() => import('./pages/ConfigPage'));
const AdminCenterPage = lazy(() => import('./pages/AdminCenterPage'));
const CustomersPage = lazy(() => import('./pages/CustomersPage'));
// Wave 0: minimal shipment (lô hàng) list + detail. Read-only — full CUS UI
// ships in Wave 2.
const ShipmentsPage = lazy(() => import('./pages/ShipmentsPage'));
const DocumentDebtPage = lazy(() => import('./pages/DocumentDebtPage'));
const ShipmentDetailPage = lazy(() => import('./pages/ShipmentDetailPage'));
const ShipmentContainersPage = lazy(() => import('./pages/ShipmentContainersPage'));
const ShipmentDebitPage = lazy(() => import('./pages/ShipmentDebitPage'));
// Wave 2: Customer portal pages.
const PortalShipmentsPage = lazy(() => import('./pages/portal/PortalShipmentsPage'));
const PortalShipmentDetailPage = lazy(() => import('./pages/portal/PortalShipmentDetailPage'));
const ClerkShipmentCreatePage = lazy(() => import('./pages/clerk/ClerkShipmentCreatePage'));
const ClerkShipmentEditPage = lazy(() => import('./pages/clerk/ClerkShipmentEditPage'));
const PortalDebitNotesPage = lazy(() => import('./pages/portal/PortalDebitNotesPage'));
const PortalStatementPage = lazy(() => import('./pages/portal/PortalStatementPage'));
const AuditLogPage = lazy(() => import('./pages/AuditLogPage'));
const DriverTripsPage = lazy(() => import('./pages/DriverTripsPage'));
const DriverPairedOrdersPage = lazy(() => import('./pages/driver/DriverPairedOrdersPage'));
const DriverPayslipsPage = lazy(() => import('./pages/driver/DriverPayslipsPage'));
const DriverTripDetailPage = lazy(() => import('./pages/DriverTripDetailPage'));
const DriverTripPodPage = lazy(() => import('./pages/DriverTripPodPage'));
const DriverEarningsPage = lazy(() => import('./pages/DriverEarningsPage'));
const DriverPenaltyPage = lazy(() => import('./pages/DriverPenaltyPage'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'));
const ForwarderTripsPage = lazy(() => import('./pages/ForwarderTripsPage'));
const ForwarderTripDetailPage = lazy(() => import('./pages/ForwarderTripDetailPage'));
const ForwarderAdvancesPage = lazy(() => import('./pages/ForwarderAdvancesPage'));
const OpsOverviewPage = lazy(() => import('./pages/OpsOverviewPage'));
const OpsOrdersPage = lazy(() => import('./pages/OpsOrdersPage'));
const OpsFleetTrackingPage = lazy(() => import('./pages/OpsFleetTrackingPage'));
const OpsWalletPage = lazy(() => import('./pages/OpsWalletPage'));
const ForwarderSettlementsPage = lazy(() => import('./pages/ForwarderSettlementsPage'));
const ForwarderSettlementCreatePage = lazy(() => import('./pages/ForwarderSettlementCreatePage'));
const SettlementPrintPage = lazy(() => import('./pages/SettlementPrintPage'));
const AdvanceWorkspacePage = lazy(() => import('./pages/AdvanceWorkspacePage'));

const MasterPlanPage = lazy(() => import('./pages/MasterPlanPage'));
const DispatchDetailPlanPage = lazy(() => import('./pages/DispatchDetailPlanPage'));
// Dispatcher resource-catalog lookups (read-only views over /api/trucks,
// /api/drivers, /api/suppliers).
const FleetVehiclesPage = lazy(() => import('./pages/FleetVehiclesPage'));
const ExternalFleetPage = lazy(() => import('./pages/ExternalFleetPage'));
const FleetDriversPage = lazy(() => import('./pages/FleetDriversPage'));
const DispatchSuppliersPage = lazy(() => import('./pages/DispatchSuppliersPage'));
const ProfitPage = lazy(() => import('./pages/ProfitPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));
const HrRosterPage = lazy(() => import('./pages/HrRosterPage'));
const FleetPage = lazy(() => import('./pages/FleetPage'));
const FleetProductivityPage = lazy(() => import('./pages/FleetProductivityPage'));
const TruckTiresPage = lazy(() => import('./pages/TruckTiresPage'));
const TrucksConfigPage = lazy(() => import('./pages/config/TrucksConfigPage'));
const TruckOwnersConfigPage = lazy(() => import('./pages/config/TruckOwnersConfigPage'));
const RoutesConfigPage = lazy(() => import('./pages/config/RoutesConfigPage'));
const BusinessCalendarConfigPage = lazy(() => import('./pages/config/BusinessCalendarConfigPage'));
const CargoTypesConfigPage = lazy(() => import('./pages/config/CargoTypesConfigPage'));
const PricingTablesConfigPage = lazy(() => import('./pages/config/PricingTablesConfigPage'));
const RoadAllowancesConfigPage = lazy(() => import('./pages/config/RoadAllowancesConfigPage'));
const PortZoneSurchargesConfigPage = lazy(() => import('./pages/config/PortZoneSurchargesConfigPage'));
const PenaltyReasonsConfigPage = lazy(() => import('./pages/config/PenaltyReasonsConfigPage'));
const FuelConfigPage = lazy(() => import('./pages/config/FuelConfigPage'));
const FuelNormsConfigPage = lazy(() => import('./pages/config/FuelNormsConfigPage'));
const FuelConsumptionNormsConfigPage = lazy(() => import('./pages/config/FuelConsumptionNormsConfigPage'));
const WeightPricingTiersConfigPage = lazy(() => import('./pages/config/WeightPricingTiersConfigPage'));
const LiftPricingConfigPage = lazy(() => import('./pages/config/LiftPricingConfigPage'));
const FuelPricePeriodsConfigPage = lazy(() => import('./pages/config/FuelPricePeriodsConfigPage'));
const FreightRateTermsConfigPage = lazy(() => import('./pages/config/FreightRateTermsConfigPage'));
const VehicleSizeClassesConfigPage = lazy(() => import('./pages/config/VehicleSizeClassesConfigPage'));
const CarrierPricingConfigPage = lazy(() => import('./pages/config/CarrierPricingConfigPage'));
const QuotationConfigPage = lazy(() => import('./pages/config/QuotationConfigPage'));
const AncillaryRevenueConfigPage = lazy(() => import('./pages/config/AncillaryRevenueConfigPage'));
const AppSettingsConfigPage = lazy(() => import('./pages/config/AppSettingsConfigPage'));
const MasterDataImportPage = lazy(() => import('./pages/config/MasterDataImportPage'));
const CompanyInfoConfigPage = lazy(() => import('./pages/config/CompanyInfoConfigPage'));
const CapTableConfigPage = lazy(() => import('./pages/config/CapTableConfigPage'));
const CustomersConfigPage = lazy(() => import('./pages/config/CustomersConfigPage'));
const TrailersConfigPage = lazy(() => import('./pages/config/TrailersConfigPage'));
const FactoriesConfigPage = lazy(() => import('./pages/config/FactoriesConfigPage'));
const SalaryPeriodConfigPage = lazy(() => import('./pages/config/SalaryPeriodConfigPage'));
const PortsConfigPage = lazy(() => import('./pages/config/PortsConfigPage'));
const TripExpenseConfigPage = lazy(() => import('./pages/config/TripExpenseConfigPage'));
const SupplierListPage = lazy(() => import('./pages/SupplierListPage'));
const ExpenseAccountingPage = lazy(() => import('./pages/ExpenseAccountingPage'));
const ExpenseListPage = lazy(() => import('./pages/ExpenseListPage'));
const ExpenseEntryPage = lazy(() => import('./pages/ExpenseEntryPage'));
const PayableListPage = lazy(() => import('./pages/PayableListPage'));
const PayableDetailPage = lazy(() => import('./pages/PayableDetailPage'));
const SalaryAttendancePage = lazy(() => import('./pages/SalaryAttendancePage'));
const TimesheetGridPage = lazy(() => import('./pages/TimesheetGridPage'));
const TimesheetMonthlyReportPage = lazy(() => import('./pages/TimesheetMonthlyReportPage'));
const TimesheetReconciliationPage = lazy(() => import('./pages/TimesheetReconciliationPage'));

const ExpenseCategoriesConfigPage = lazy(() => import('./pages/config/ExpenseCategoriesConfigPage'));
const ForwarderExpenseTypesConfigPage = lazy(() => import('./pages/config/ForwarderExpenseTypesConfigPage'));
const PhoiPhieuControlPage = lazy(() => import('./pages/accounting/PhoiPhieuControlPage'));
const AccountingDebitClosePage = lazy(() => import('./pages/accounting/AccountingDebitClosePage'));
const DebitMergePage = lazy(() => import('./pages/accounting/DebitMergePage'));
const AccountingInvoiceTrackingPage = lazy(() => import('./pages/AccountingInvoiceTrackingPage'));
const AccountingReceiptTrackingPage = lazy(() => import('./pages/accounting/AccountingReceiptTrackingPage'));
const DepositRefundTrackerPage = lazy(() => import('./pages/accounting/DepositRefundTrackerPage'));
// SIL-779 — /accounting/hoan-ung becomes the centralized cost reconciliation
// table; the per-staff report itself moved into the /advances workspace tab
// (AdvanceWorkspacePage imports OpsReconciliationReportPage directly).
const CostReconciliationPage = lazy(() => import('./pages/accounting/CostReconciliationPage'));
const TirePositionsConfigPage = lazy(() => import('./pages/config/TirePositionsConfigPage'));
const DebitNoteTemplatesConfigPage = lazy(() => import('./pages/config/DebitNoteTemplatesConfigPage'));
const DebitNoteTemplateEditorPage = lazy(() => import('./pages/config/DebitNoteTemplateEditorPage'));

/** SIL-1520 — the route fallback is a bounded loading surface, never bare
 *  spinner text on the sage canvas: the box carrying the spinner and label
 *  gets an opaque --surface fill + 1px boundary (same law as the wallet
 *  loading rows of SIL-1497 / .ops-query-feedback, inlined because that CSS
 *  lives in a lazy feature chunk this fallback cannot depend on). Label stays
 *  on the data-dense --text-body-size scale (owner ruling 29/11 abolished the
 *  16px input / 44px target sizing). */
function PageLoader() {
  return (
    <div data-page-loader="true" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 80 }}>
      <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', color: 'var(--fg-3)', background: 'var(--surface)', border: '1px dashed var(--line)', borderRadius: 8 }}>
        <div className="spin" style={{ width: 24, height: 24, border: '3px solid var(--border-2)', borderTopColor: 'var(--brand)', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
        <span style={{ fontSize: 'var(--text-body-size)' }}>Đang tải…</span>
      </div>
    </div>
  );
}

/** Card 091026164630 — owner ruling 2026-10-09: every role-guard denial lands
 *  the user on their home exactly as before (permission model byte-identical)
 *  but announces the denial instead of bouncing silently. Toast fires once per
 *  mount (ref guard keeps StrictMode's double effect honest); the redirect
 *  itself happens in the same render with unchanged `replace` semantics.
 *
 *  Card QA2-003 (121026084653): one denial burst must also be ONE toast. The
 *  guarded route remounts several times inside a single navigation (lazy
 *  Suspense + guard chain), and each fresh mount carried its own ref — the
 *  production build measured FOUR stacked copies on both the SPA and the
 *  hard-load path. A module-level burst window collapses those remounts;
 *  a genuinely separate denial seconds later still announces itself. */
const DENIAL_TOAST_BURST_MS = 1200;
let lastDenialToast = { path: '', at: 0 };
/** SIL-862 — the denial toast must not follow the user across navigation (QA
 *  found it still sitting on the login page after sign-out). Each announced
 *  denial registers here; DenialToastReset lets the toast survive its OWN
 *  redirect — the announcement lands on the role's home — then dismisses it on
 *  the NEXT pathname change, navigation or sign-out alike. */
const denialToasts = new Map<string, { survivedOwnRedirect: boolean }>();
function DeniedRedirect({ to }: { to: string }) {
  const { toast } = useToast();
  const location = useLocation();
  const toasted = useRef(false);
  useEffect(() => {
    if (toasted.current) return;
    toasted.current = true;
    const now = Date.now();
    // Only collapse repeats of the SAME denied path — the remount storm is
    // one denial; a different foreign route moments later is a separate
    // denial and still announces itself.
    if (location.pathname === lastDenialToast.path && now - lastDenialToast.at < DENIAL_TOAST_BURST_MS) return;
    lastDenialToast = { path: location.pathname, at: now };
    const id = toast({ kind: 'error', message: 'Bạn không có quyền truy cập trang này.' });
    // addToast dedupes identical messages and answers with the ON-SCREEN
    // toast's id — a second denial must not reset a registered toast's
    // redirect-survival state and stretch its life across one more navigation.
    if (!denialToasts.has(id)) denialToasts.set(id, { survivedOwnRedirect: false });
  }, [toast, location.pathname]);
  return <Navigate to={to} replace />;
}

/** Mounted for every auth state inside AppRoutes. The first pathname change
 *  after a denial is its own `replace` redirect (same navigation — keep the
 *  announcement); the change after that is a real navigation and dismisses
 *  it. The mount pass is a no-op (prevPath starts equal to the pathname). */
function DenialToastReset() {
  const location = useLocation();
  const { user } = useAuth();
  const toast = useToastOptional();
  const prevPath = useRef(location.pathname);
  const prevUserId = useRef(user?.userId);
  useEffect(() => {
    const userChanged = user?.userId !== prevUserId.current;
    const pathChanged = location.pathname !== prevPath.current;
    if (!userChanged && !pathChanged) return;
    prevPath.current = location.pathname;
    prevUserId.current = user?.userId;
    if (userChanged) {
      denialToasts.clear();
      toast?.dismissAll?.();
      return;
    }
    // Dismiss any non-denial error toasts on route navigation so an error from
    // another page (e.g. /dispatch) never leaks onto Accounting screens.
    const survivingDenials = new Set<string>();
    for (const [id, entry] of denialToasts) {
      if (entry.survivedOwnRedirect) {
        denialToasts.delete(id);
        toast?.dismiss(id);
      } else {
        entry.survivedOwnRedirect = true;
        survivingDenials.add(id);
      }
    }
    if (survivingDenials.size === 0) {
      toast?.dismissAll?.();
    }
  }, [location.pathname, user?.userId, toast]);
  return null;
}

function AppRoutesInner() {
  const { isAuthenticated, user, loading } = useAuth();
  const location = useLocation();
  // The phoi-phieu board is a lazy route. A click navigates inside a React
  // transition, and a SUSPENDING transition keeps the previous page painted at
  // the new URL — the Suspense loader never shows (reproduced: the workspace
  // title painted under /accounting/phoi-phieu for the whole chunk fetch).
  // Warm the chunk once for the roles the route admits, so the first click
  // paints the board. Residual: a click landing before the warm fetch
  // completes can still show the previous page — the warm fetch starts at app
  // mount, long before any human click. The effect lives above the loading
  // early-return: hooks run unconditionally.
  const canReadPhoiPhieu = getModernRole(user?.role ?? '') === Role.ADMIN
    || getModernRole(user?.role ?? '') === Role.MANAGER
    || getModernRole(user?.role ?? '') === Role.ACCOUNTANT;
  useEffect(() => {
    if (!canReadPhoiPhieu) return;
    void import('./pages/accounting/PhoiPhieuControlPage');
  }, [canReadPhoiPhieu]);

  if (loading) return <PageLoader />;
  if (!isAuthenticated) return (
    <>
      {location.pathname !== '/login' && <Navigate to="/login" replace />}
      <Suspense fallback={<PageLoader />}>
        <LoginPage />
      </Suspense>
    </>
  );

  const currentRole = getModernRole(user?.role ?? '');
  const isDriver = currentRole === Role.DRIVER;
  const isOps = currentRole === Role.OPS;
  const isCus = currentRole === Role.CUS;
  const isAdmin = currentRole === Role.ADMIN;
  const isDispatcher = currentRole === Role.DISPATCHER;
  const driverHome = routes.myTrips;
  const opsHome = routes.opsOrders; // SIL-730 (id 850): Ops home là Kế hoạch làm hàng — /my-orders đã retired
  const cusHome = routes.shipments; // formerly clerkHome
  const isPortalUser = isDriver || isOps; // updated to use isOps
  const customerHome = routes.portalShipments;
  const isCustomer = currentRole === Role.CUSTOMER;
  const defaultHome = homeForRole(currentRole);
  const homeRedirect = isDriver
    ? driverHome
    : isOps
      ? opsHome
      : isCustomer
        ? customerHome
        : isCus
          ? cusHome
          : defaultHome;
  const adminOnly = (el: ReactElement) => (isPortalUser || isCustomer || isCus || isDispatcher || currentRole === Role.ACCOUNTANT ? <DeniedRedirect to={homeRedirect} /> : el);
  const driverOnly = (el: ReactElement) => (isDriver ? el : <DeniedRedirect to={homeRedirect} />);
  const opsOnly = (el: ReactElement) => (isOps ? el : <DeniedRedirect to={homeRedirect} />); // formerly forwarderOnly
  // SIL-998 (QA fail deb08aa9, 28/11): a staff seat opening a /portal/* URL is
  // a wrong-surface visit, not a permission denial — tiepvv landed on a fully
  // usable /shipments overview under a red "Bạn không có quyền truy cập trang
  // này." toast. The redirect announces nothing (the /timesheet precedent
  // removed the same wrong-context noise from its path); the admit set is
  // unchanged — only CUSTOMER renders the customer portal, every other role
  // bounces to their own home.
  const customerOnly = (el: ReactElement) => (isCustomer ? el : <Navigate to={homeRedirect} replace />);
  // Dispatcher resource catalogs (/fleet/vehicles, /fleet/external,
  // /fleet/drivers, nhà xe lookup) stay the dispatcher's staffing lookups.
  const dispatchOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || isDispatcher
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // SIL-862 (ticket 18/11, QA rounds 19/11) — the dispatch BOARDS open for the
  // ticket's "Vận hành / Điều vận" seat (hoangnh, role OPS) and for Kế toán
  // (hoapt): supersedes the NP-07 accountant exclusion for /dispatch and
  // /dispatch-detail only. Backend authority for these seats is the board READ
  // set `DISPATCH_BOARD_READERS` (dispatch-planning.routes.ts — queue, handoffs,
  // fleet, detail rows, facets) plus casbin `shipments read` at the mount;
  // writes keep their own dispatcher/office sets. SIL-694's row-menu gate keeps
  // hiding 'Hoàn thành' for these seats.
  const dispatchBoardOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || isDispatcher || isOps || currentRole === Role.ACCOUNTANT
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // SIL-915 (KB audit 24/11, §1.2.1 + §1.5.6) — the DETAIL dispatch grid is a
  // dispatcher/office board: its pricing/driver/route lookups 403 for OPS, so
  // rendering the page left hoangnh on a red "Không thể tải kế hoạch chi tiết"
  // screen behind 8 failed loads. OPS keeps the master plan (/dispatch, board
  // READ set above) but bounces to the role home (/ops/orders) on
  // /dispatch-detail — superseding the SIL-694 premise that OPS reads the
  // detail grid.
  const dispatchDetailBoardOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || isDispatcher || currentRole === Role.ACCOUNTANT
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // FB-101 (card 141026230780) — chấm công KHÔNG bị ẩn với kế toán: lưới xem
  // được cho cả ACCOUNTANT (đối chiếu ở /timesheet/doi-chieu). SIL-862 — thêm
  // OPS: tài khoản repro hoangnh (role OPS 'Vận hành', NV003) là ghế thao tác
  // lưới chấm công theo ticket; backend mở `timesheet read|write` cho OPS như
  // DISPATCHER (ghi lưới), Kế toán giữ phần mode/đối chiếu.
  const timesheetStaffOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || isDispatcher || currentRole === Role.ACCOUNTANT || isOps
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // Trip drill-down is shared by dispatch planning and office audit. The
  // PRD pins "Vận hành liên quan" (fleet/trips/shipments) as visible — and
  // therefore reachable — for ACCOUNTANT, and backend Casbin already grants
  // accountant trips read; only edit/create routes stay adminOnly.
  // SIL-694 (id 806, owner 07/11) supersedes the 2026-09-01 exclusion:
  // DISPATCHER opens the trip list + detail (read-only surfaces — the close
  // gate and BE Casbin still decide writes), which is where dispatch closes
  // a trip and reads the completion evidence it is asked about.
  const tripDetailOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT || isDispatcher
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // SIL-1532 — the figure form ("Nhập số liệu" → /trips/:id/edit) is the one
  // save surface the governed completed-trip correction flows through.
  // DISPATCHER joins (freight-scoped server-side by
  // assertDispatcherTripFigureScope); ACCOUNTANT stops being denied — the
  // "Nhập số liệu" button it renders is the accountant's only figure entry
  // on IN_TRANSIT/COMPLETED trips, and adminOnly used to bounce them.
  const tripEditOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT || isDispatcher
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // SIL-1263 (id 1544): '+ Thêm chuyến' → /trips/new — the create surface
  // opens for exactly the office roles backend policy.csv grants `trips,
  // write` (ADMIN wildcard, MANAGER, ACCOUNTANT). The old adminOnly guard
  // made the hero button a forbidden-page launcher for Kế toán. DISPATCHER
  // keeps its own dispatch-board path for creating work.
  const tripCreateOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // Office staff read the operational + finance workspaces (fleet, trips,
  // accounting, salary, penalties) — casbin grants ACCOUNTANT those resources.
  // User management has its own guard — see usersPageOnly below.
  const officeStaffOnly = (el: ReactElement) => (isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT ? el : <DeniedRedirect to={homeRedirect} />);
  // Danh sách nhân sự — the personnel directory with PII columns. The
  // /auth/users/roster API admits only ADMIN/MANAGER (casbin hr_roster), so
  // the page guard matches: ACCOUNTANT is excluded.
  const hrRosterOnly = (el: ReactElement) => (isAdmin || currentRole === Role.MANAGER ? el : <DeniedRedirect to={homeRedirect} />);
  // User management surface — /users hosts the users table AND the Nhóm CUS
  // manager. Mirrors the casbin `users` grants (guard and policy.csv move in
  // the same change): MANAGER holds users read/write, ADMIN the wildcard.
  // KB §1.2.1 (audit 24/11, bản chốt "quy tắc đã chốt tại đây thắng"):
  // "vai Kế toán mở màn quản lý người dùng bị chặn" — ACCOUNTANT is OUT
  // (supersedes the 2026-11-19 QA2-001 widening); casbin dropped
  // `p, ACCOUNTANT, users, read` + the /cus-groups bypass in the same change.
  const usersPageOnly = (el: ReactElement) => (isAdmin || currentRole === Role.MANAGER ? el : <DeniedRedirect to={homeRedirect} />);
  // Freight pricing engine config (Phương án tính cước tự động §5-1): fuel-price
  // period entry names Kế toán/CUS as entrants (backend casbin carries the
  // route-scoped CUS write bypass); DISPATCHER stays out — the page's write
  // buttons would 403 for its read-only casbin grant.
  const fuelPriceConfigOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT || isCus ? el : <DeniedRedirect to={homeRedirect} />
  );
  // Catalog management pages (customers, routes) — CUS can add/edit identity
  // fields; financial/cost fields are stripped by the backend intake services.
  // DISPATCHER reaches the same pages create-only (Casbin grants POST on
  // customers/routes; the pages hide edit/delete for that role).
  const factoryEditorOnly = (el: ReactElement) => (isAdmin || currentRole === Role.MANAGER || isCus || currentRole === Role.DISPATCHER ? el : <DeniedRedirect to={homeRedirect} />);
  const catalogEditorOnly = (el: ReactElement) => (isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT || isCus || currentRole === Role.DISPATCHER ? el : <DeniedRedirect to={homeRedirect} />);
  const accountantOnly = (el: ReactElement) => (currentRole === Role.ACCOUNTANT ? el : <DeniedRedirect to={homeRedirect} />);
  const shipmentReaderOnly = (el: ReactElement) => (
    canReadShipmentRoutes(currentRole)
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  const shipmentDebitReaderOnly = (el: ReactElement) => (
    canReadShipmentDebitRoutes(currentRole) ? el : <DeniedRedirect to={homeRedirect} />
  );
  const financeReaderOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  const capabilityOnly = (capability: string, el: ReactElement) => (
    user?.capabilities?.includes(capability)
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  const recoverableCostOnly = (el: ReactElement) => (
    isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT || isCus
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  const shipmentCreatorOnly = (el: ReactElement) => (
    isAdmin || isCus || isDispatcher || currentRole === Role.MANAGER
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // SIL-706: DISPATCHER loses lot metadata edit authority.
  // Guard = shipmentEditorOnly: ADMIN, CUS, MANAGER.
  const shipmentEditorOnly = (el: ReactElement) => (
    isAdmin || isCus || currentRole === Role.MANAGER
      ? el
      : <DeniedRedirect to={homeRedirect} />
  );
  // Strict ADMIN-only — these surfaces expose raw operational data and must
  // never be reachable by MANAGER/ACCOUNTANT. Mirrors managerOrAdminOnly's shape:
  // admit only when the role matches, else bounce to the portal or staff home.
  const strictAdminOnly = (el: ReactElement) => (isAdmin ? el : <DeniedRedirect to={homeRedirect} />);

  // Wrap each page in its own ErrorBoundary so a crash in one route
  // doesn't block navigation to other routes.
  const page = (el: ReactElement) => (
    <ErrorBoundary>
      <Suspense fallback={<PageLoader />}>
        {el}
      </Suspense>
    </ErrorBoundary>
  );
  const Shell = isCustomer ? CustomerPortalLayout : Layout;

  return (
    <Shell>
      <Routes>
          <Route path="/login" element={<Navigate to={defaultHome} replace />} />
          <Route path="/clerk/shipments/new" element={<Navigate to={defaultHome} replace />} />
          <Route path="/clerk/shipments/:id/docs" element={shipmentReaderOnly(<Navigate to={routes.shipments} replace />)} />
          <Route path="/" element={<Navigate to={defaultHome} replace />} />
          <Route
            path="/dashboard"
            element={isPortalUser || isCustomer || isCus || isDispatcher || currentRole === Role.ACCOUNTANT ? <DeniedRedirect to={homeRedirect} /> : page(<DashboardPage />)}
          />
          {/* Dispatch planning: /dispatch = Kế hoạch Tổng quát (shipment-level
              carrier allocation), /dispatch-detail = Kế hoạch Chi tiết
              (auto-split container grid with plate assignment). */}
          <Route path="/dispatch" element={dispatchBoardOnly(page(<MasterPlanPage />))} />
          <Route path="/dispatch-detail" element={dispatchDetailBoardOnly(page(<DispatchDetailPlanPage />))} />
          {/* Dispatcher resource catalogs — read-only lookups for staffing
              dispatch plans. ADMIN/MANAGER keep their full /fleet workspace. */}
          <Route path="/fleet/vehicles" element={dispatchOnly(page(<FleetVehiclesPage />))} />
          <Route path="/fleet/external" element={dispatchOnly(page(<ExternalFleetPage />))} />
          <Route path="/fleet/drivers" element={dispatchOnly(page(<FleetDriversPage />))} />
          <Route path="/fleet" element={officeStaffOnly(page(<FleetPage />))} />
          <Route path="/fleet/productivity" element={officeStaffOnly(page(<FleetProductivityPage />))} />
          <Route path="/fleet/:id/tires" element={officeStaffOnly(page(<TruckTiresPage />))} />
<Route path="/fleet/trailers/:id/tires" element={officeStaffOnly(page(<TruckTiresPage vehicle="trailer" />))} />
          <Route path="/trips" element={tripDetailOnly(page(<TripListPage />))} />
          <Route path="/trips/new" element={tripCreateOnly(page(<TripCreatePage />))} />
          <Route path="/trips/:id" element={tripDetailOnly(page(<TripDetailPage />))} />
          <Route path="/trips/:id/edit" element={tripEditOnly(page(<TripEditPage />))} />
          <Route path="/finance" element={financeReaderOnly(page(<FinancePage />))} />
          <Route path="/accounting" element={officeStaffOnly(page(<AccountingWorkspacePage />))} />
          <Route path="/accounting/expenses" element={financeReaderOnly(page(<ExpenseAccountingPage />))} />
          <Route path="/accounting/phoi-phieu" element={financeReaderOnly(page(<PhoiPhieuControlPage />))} />
          <Route path="/accounting/chot-debit" element={officeStaffOnly(page(<AccountingDebitClosePage />))} />
          {/* Ticket 18/11 Task 2.3 — 'Ghép bộ Debit'. SAME guard style as
              /accounting/chot-debit (officeStaffOnly); the CUS half of the
              shared grid lives on /shipments-debit, not here. */}
          <Route path="/accounting/ghep-bo-debit" element={officeStaffOnly(page(<DebitMergePage />))} />
          <Route path="/accounting/fuel-evidence" element={accountantOnly(page(<FuelEvidenceReviewPage />))} />
          {/* Invoice tracking (card 20260921_18): kế toán full CRUD, CUS reaches
              the page read-only — the page-internal canWrite mirrors the server's
              requireRoles gate on writes. The admitted set lives in
              INVOICE_TRACKING_ROLES (app-access.ts) so the policy is one source
              of truth and can be pinned by role, not only by hiding a menu —
              which is what card 20260928_178 asks to be verified. */}
          <Route
            path="/accounting/invoice-tracking"
            element={canViewInvoiceTracking(currentRole) ? page(<AccountingInvoiceTrackingPage />) : <DeniedRedirect to={homeRedirect} />}
          />
          <Route
            path="/accounting/deposit-tracker"
            element={isAdmin || currentRole === Role.MANAGER || currentRole === Role.ACCOUNTANT ? page(<DepositRefundTrackerPage />) : <DeniedRedirect to={homeRedirect} />}
          />
          {/* SIL-1465 (CR-012 CR12-04) — theo dõi phiếu thu, guarded by the
              pinned RECEIPT_TRACKING_ROLES policy (app-access.ts), same
              role-testable shape as the invoice-tracking gate above. */}
          <Route
            path="/accounting/receipt-tracking"
            element={canViewReceiptTracking(currentRole) ? page(<AccountingReceiptTrackingPage />) : <DeniedRedirect to={homeRedirect} />}
          />
          {/* SIL-779 — Bảng đối soát chi phí tập trung & Quỹ cá nhân (spec
              REV2 IV.3.3.3). Same finance-only gate as the expense-accounting
              surface it reviews (requireExpenseFinance on the API). */}
          <Route path="/accounting/hoan-ung" element={financeReaderOnly(page(<CostReconciliationPage />))} />
          <Route path="/finance/treasury" element={capabilityOnly('treasury.read', financeReaderOnly(page(<TreasuryPositionPage />)))} />
          <Route path="/recoverable-costs" element={capabilityOnly('recoverable_costs.read', recoverableCostOnly(page(<RecoverableCostsPage />)))} />
          <Route path="/profit" element={financeReaderOnly(page(<ProfitPage />))} />
          <Route path="/debt" element={financeReaderOnly(page(<DebtListPage />))} />
          {/* Card 071026211120: the spec, the report endpoint and the nav copy all
              call this page "receivables" while the route has always been /debt, so
              the documented link was a hard 404 for a signed-in accountant. Send the
              legacy path to the real route instead of letting the catch-all answer
              it. No guard here on purpose: /debt applies financeReaderOnly itself, so
              an unauthorized role is still bounced exactly as before rather than
              reaching the page by the back door. */}
          <Route path="/receivables" element={<Navigate to={routes.debt} replace />} />
          <Route path="/debt/:id" element={financeReaderOnly(page(<DebtDetailPage />))} />
          <Route path="/debt/:id/billing/new" element={financeReaderOnly(page(<DebtDetailPage />))} />
          <Route path="/penalties" element={officeStaffOnly(page(<PenaltyPage />))} />
          <Route path="/advances" element={financeReaderOnly(page(<AdvanceWorkspacePage />))} />
          <Route
            path="/admin/advance-settlements"
            element={officeStaffOnly(<LegacyAdvanceSettlementsRedirect />)}
          />

          <Route path="/my-penalties" element={driverOnly(page(<DriverPenaltyPage />))} />
          <Route path="/customers" element={officeStaffOnly(page(<CustomersPage />))} />
          <Route path="/customers/:id" element={financeReaderOnly(page(<DebtDetailPage />))} />
          <Route path="/customers/:id/billing/new" element={adminOnly(page(<DebtDetailPage />))} />
          {/* Shipment list/detail mirrors the backend read policy, including
              Dispatcher read access. Mutation routes remain separately gated. */}
          <Route path="/shipments" element={shipmentReaderOnly(page(<ShipmentsPage />))} />
          <Route path="/shipments/new" element={shipmentCreatorOnly(page(<ClerkShipmentCreatePage />))} />
          <Route path="/shipments-detail" element={shipmentReaderOnly(page(<ShipmentContainersPage />))} />
          <Route path="/shipments-debit" element={shipmentDebitReaderOnly(page(<ShipmentDebitPage />))} />
          {/* SIL-1073 (KB Ch3 §3.5.4) — "Nợ chứng từ": the KB's bảng kê
              audience (Chứng từ/Kế toán + the supervisor pair). Guard mirrors
              recoverableCostOnly; CUS scope is the server's visibility law. */}
          <Route path="/shipments/document-debt" element={recoverableCostOnly(page(<DocumentDebtPage />))} />
          <Route path="/shipments/:id" element={shipmentReaderOnly(page(<ShipmentDetailPage />))} />
          {/* SIL-171 (FB-147, 24/10): /shipments/:id/edit is now the REAL
              "Sửa lô" form — the Tạo lô hàng workspace in edit mode (pre-fill
              + PATCH). Guard = shipmentEditorOnly (SIL-706: ADMIN, CUS, MANAGER;
              DISPATCHER denied), matching PUT /shipments/:id authority. */}
          <Route path="/shipments/:id/edit" element={shipmentEditorOnly(page(<ClerkShipmentEditPage />))} />
          <Route path="/routes" element={<Navigate to="/config/routes" replace />} />
          <Route path="/trucks" element={<Navigate to="/fleet" replace />} />
          <Route path="/drivers" element={<Navigate to="/fleet" replace />} />
          <Route path="/trailers" element={<Navigate to="/config/trailers" replace />} />
          {/* Trung tâm quản trị — strict-ADMIN health hub (mirrors the
              /system/admin-health work-inbox RBAC). Kept separate from /config. */}
          <Route path="/admin-center" element={strictAdminOnly(page(<AdminCenterPage />))} />
          <Route path="/config" element={adminOnly(page(<ConfigPage />))} />
          <Route path="/config/factories" element={factoryEditorOnly(page(<FactoriesConfigPage />))} />
          <Route path="/config/trailers" element={adminOnly(page(<TrailersConfigPage />))} />
          <Route path="/config/trucks" element={adminOnly(page(<TrucksConfigPage />))} />
          <Route path="/config/trucks/:truckId/owners" element={adminOnly(page(<TruckOwnersConfigPage />))} />
          <Route path="/config/routes" element={catalogEditorOnly(page(<RoutesConfigPage />))} />
          <Route path="/config/business-calendar" element={strictAdminOnly(page(<BusinessCalendarConfigPage />))} />
          <Route path="/config/cargo-types" element={adminOnly(page(<CargoTypesConfigPage />))} />
          <Route path="/config/pricing-tables" element={officeStaffOnly(page(<PricingTablesConfigPage />))} />
          <Route path="/config/road-allowances" element={adminOnly(page(<RoadAllowancesConfigPage />))} />
          <Route path="/config/port-zone-surcharges" element={adminOnly(page(<PortZoneSurchargesConfigPage />))} />
          <Route path="/config/penalty-reasons" element={adminOnly(page(<PenaltyReasonsConfigPage />))} />
          <Route path="/config/fuel" element={adminOnly(page(<FuelConfigPage />))} />
          <Route path="/config/fuel-norms" element={adminOnly(page(<FuelNormsConfigPage />))} />
          <Route path="/config/fuel-consumption-norms" element={adminOnly(page(<FuelConsumptionNormsConfigPage />))} />
          <Route path="/config/fuel-price-periods" element={fuelPriceConfigOnly(page(<FuelPricePeriodsConfigPage />))} />
          <Route path="/config/freight-rate-terms" element={officeStaffOnly(page(<FreightRateTermsConfigPage />))} />
          <Route path="/config/vehicle-size-classes" element={officeStaffOnly(page(<VehicleSizeClassesConfigPage />))} />
          <Route path="/config/carrier-route-pricing" element={officeStaffOnly(page(<CarrierPricingConfigPage />))} />
          <Route path="/config/quotations" element={officeStaffOnly(page(<QuotationConfigPage />))} />
          <Route path="/config/weight-pricing-tiers" element={adminOnly(page(<WeightPricingTiersConfigPage />))} />
          <Route path="/config/lift-pricing" element={adminOnly(page(<LiftPricingConfigPage />))} />
          <Route path="/config/ancillary-revenue" element={adminOnly(page(<AncillaryRevenueConfigPage />))} />
          <Route path="/config/llm-settings" element={strictAdminOnly(<Navigate to="/config/app-settings" replace />)} />
          <Route path="/config/app-settings" element={strictAdminOnly(page(<AppSettingsConfigPage />))} />
          <Route path="/config/master-data-import" element={strictAdminOnly(page(<MasterDataImportPage />))} />
          <Route path="/config/company-info" element={officeStaffOnly(page(<CompanyInfoConfigPage />))} />
          <Route path="/config/trip-expense" element={adminOnly(page(<TripExpenseConfigPage />))} />
          <Route path="/config/cap-table" element={adminOnly(page(<CapTableConfigPage />))} />
          <Route path="/config/customers" element={catalogEditorOnly(page(<CustomersConfigPage />))} />
          <Route path="/config/management-fees" element={<Navigate to="/config" replace />} />
          <Route path="/config/salary-periods" element={adminOnly(page(<SalaryPeriodConfigPage />))} />
          <Route path="/config/expense-categories" element={adminOnly(page(<ExpenseCategoriesConfigPage />))} />
          <Route path="/config/tire-positions" element={officeStaffOnly(page(<TirePositionsConfigPage />))} />
          <Route path="/config/container-types" element={<Navigate to="/config" replace />} />
          <Route path="/config/seal-types" element={<Navigate to="/config" replace />} />
          <Route path="/config/ports" element={adminOnly(page(<PortsConfigPage />))} />
          <Route path="/config/forwarder-expense-types" element={adminOnly(page(<ForwarderExpenseTypesConfigPage />))} />
          <Route path="/config/debit-note-templates" element={officeStaffOnly(page(<DebitNoteTemplatesConfigPage />))} />
          <Route path="/config/debit-note-templates/new" element={officeStaffOnly(page(<DebitNoteTemplateEditorPage />))} />
          <Route path="/config/debit-note-templates/:id" element={officeStaffOnly(page(<DebitNoteTemplateEditorPage />))} />
          {/* Suppliers: ADMIN/MANAGER get the full payable-aware workspace;
              DISPATCHER gets the read-only subcontractor lookup (no payables —
              financial is Casbin-denied for dispatchers). */}
          <Route
            path="/suppliers"
            element={
              isDispatcher
                ? dispatchOnly(page(<DispatchSuppliersPage />))
                : officeStaffOnly(page(<SupplierListPage />))
            }
          />
          <Route path="/suppliers/:id" element={financeReaderOnly(page(<PayableDetailPage />))} />
          <Route path="/expenses" element={financeReaderOnly(page(<ExpenseListPage />))} />
          <Route path="/expenses/new" element={financeReaderOnly(page(<ExpenseEntryPage />))} />
          <Route path="/expenses/:id/edit" element={financeReaderOnly(page(<ExpenseEntryPage />))} />
          <Route path="/payables" element={financeReaderOnly(page(<PayableListPage />))} />
          <Route path="/payables/:id" element={financeReaderOnly(page(<PayableDetailPage />))} />
          <Route path="/salary" element={officeStaffOnly(page(<SalaryAttendancePage />))} />
          {/* Chấm công lái xe (2026-10-14): Điều vận fills the symbol grid;
              Kế toán reconciles on the companion board. FB-101 — lưới mở cho
              cả kế toán (chỉ xem), mục không còn bị ẩn với vai trò này. */}
          <Route path="/timesheet" element={timesheetStaffOnly(page(<TimesheetGridPage />))} />
          <Route path="/timesheet/doi-chieu" element={accountantOnly(page(<TimesheetReconciliationPage />))} />
          {/* FB-104 — báo cáo Tổng hợp xếp lệnh tháng (mẫu Excel của khách).
              SIL-836 — spec 12/11 Task 2.2 + Rev2 Epic 4: the grid serves BOTH
              Kế toán and Điều vận, so it rides timesheetStaffOnly (the FB-101
              /timesheet set) instead of the office-staff guard. */}
          <Route path="/timesheet/bao-cao" element={timesheetStaffOnly(page(<TimesheetMonthlyReportPage />))} />
          <Route path="/users" element={usersPageOnly(page(<UsersPage />))} />
          <Route path="/hr/roster" element={hrRosterOnly(page(<HrRosterPage />))} />
          <Route path="/audit-logs" element={officeStaffOnly(page(<AuditLogPage />))} />
          <Route path="/audit-log" element={<Navigate to="/audit-logs" replace />} />
          <Route path="/admin/audit-logs" element={<Navigate to="/audit-logs" replace />} />
          <Route path="/admin/audit-log" element={<Navigate to="/audit-logs" replace />} />
          <Route path="/my-trips" element={driverOnly(page(<DriverTripsPage />))} />
          {/* SIL-664 — the M8.3 day view moved to the owner-approved name;
              the old path keeps working via a query-preserving redirect. */}
          <Route path="/my-trips/paired-orders" element={driverOnly(page(<DriverPairedOrdersPage />))} />
          <Route path="/my-trips/two-orders" element={<PairedOrdersRedirect />} />
          <Route path="/my-trips/:id" element={driverOnly(page(<DriverTripDetailPage />))} />
          {/* Phần 4 ticket 2026-08-28: e-POD lives on its own screen after the
              driver ends the trip. The trip detail page navigates here when
              the driver taps the completion CTA. */}
          <Route path="/my-trips/:id/pod" element={driverOnly(page(<DriverTripPodPage />))} />
          <Route path="/my-earnings" element={driverOnly(page(<DriverEarningsPage />))} />
          <Route path="/my-payslips" element={driverOnly(page(<DriverPayslipsPage />))} />
          <Route path="/notifications" element={driverOnly(page(<NotificationsPage />))} />
          {/* SIL-730 (id 850): /my-orders (Lệnh giao nhận trống) is retired —
              the screen lived only as the Ops landing; every hit now lands on
              the real work surface. */}
          <Route path="/my-orders" element={<Navigate to="/ops/orders" replace />} />
          <Route path="/ops" element={opsOnly(page(<OpsOverviewPage />))} />
          <Route path="/ops/orders" element={opsOnly(page(<OpsOrdersPage />))} />
          <Route path="/ops/fleet-tracking" element={opsOnly(page(<OpsFleetTrackingPage />))} />
          <Route path="/ops/wallet" element={opsOnly(page(<OpsWalletPage />))} />
          <Route path="/my-forwarder-trips" element={opsOnly(page(<ForwarderTripsPage />))} />
          <Route path="/my-forwarder-trips/:id" element={opsOnly(page(<ForwarderTripDetailPage />))} />
          <Route path="/my-advances" element={opsOnly(page(<ForwarderAdvancesPage />))} />
          <Route path="/my-settlements" element={opsOnly(page(<ForwarderSettlementsPage />))} />
          <Route path="/my-settlements/new" element={opsOnly(page(<ForwarderSettlementCreatePage />))} />
          <Route path="/my-settlements/:id" element={opsOnly(page(<SettlementPrintPage />))} />
          <Route path="/settlements/:id" element={officeStaffOnly(page(<SettlementPrintPage />))} />
          <Route path="/settlements" element={page(<SettlementsRedirect role={currentRole} />)} />
          {/* Wave 2: Customer portal routes. Only CUSTOMER role can access. */}
          <Route path="/portal/shipments" element={customerOnly(page(<PortalShipmentsPage />))} />
          <Route path="/portal/shipments/:id" element={customerOnly(page(<PortalShipmentDetailPage />))} />
          <Route path="/portal/debit-notes" element={customerOnly(page(<PortalDebitNotesPage />))} />
          <Route path="/portal/statement" element={customerOnly(page(<PortalStatementPage />))} />
          <Route path="*" element={page(<NotFoundPage />)} />
        </Routes>
      </Shell>
  );
}

export function AppRoutes() {
  return (
    <>
      <DenialToastReset />
      <AppRoutesInner />
    </>
  );
}

export default function App() {
  return (
    <ReducedMotionProvider>
      <AuthProvider>
        <ToastProvider>
          <MonthProvider>
            <SearchProvider>
              <StaleBuildBanner />
              <PwaStandaloneMarker />
              <SessionNoticeToaster />
              <AppRoutes />
            </SearchProvider>
          </MonthProvider>
        </ToastProvider>
      </AuthProvider>
    </ReducedMotionProvider>
  );
}
