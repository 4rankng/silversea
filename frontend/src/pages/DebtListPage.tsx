import { useState, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { formatCurrency, formatISODate, moneyParts } from '../lib/format';
import { api } from '../lib/api';
import { useToast } from '../components/shared/Toast';
import { toastActionError } from '../lib/api/action-error';
import { SortHeader } from '../components/shared/SortHeader';
import { Users, Clock, Building2, Phone, Loader2, Download } from 'lucide-react';
import { PageHeader } from '../components/UI';
import { FilterBar, Pagination } from '../design-system';
import { Breadcrumbs } from '../components/shared/Breadcrumbs';
import { ClickableCard } from '../components/shared/ClickableCard';
import { Badge } from '../components/shared/Badge';
import type { CustomerAging } from '../hooks/useQueries';
import { financialClient, type CustomerAgingResponse } from '../api/financialClient';
import { qk } from '../api/keys';
import { useTableQueryState } from '../design-system/hooks/useTableQueryState';
import { nextTableSort, type TableSortState } from '../lib/table-sort';
import { usePageAnimations, useListAnimations } from '../hooks/animations';
import { AGE_RULE_TIP, OVERDUE_RULE_TIP, AR_AGE_RANGES } from '../components/debt/aging';
import { PartyMonthlyProductionSummary } from '../features/accounting/PartyMonthlyProductionSummary';
import './DebtListPage.css';
import '../styles/table-sort.css';
import '../styles/record-table.css';
import '../styles/operational-table-typography.css';
import { EmptyState } from '../design-system';

interface CustomerDebtInfo {
  customerId: number;
  customerName: string;
  contactInfo: string | null;
  linkedSupplierId: number | null;
  linkedSupplierApBalance: number;
  netBalance: number;
  totalOutstanding: number;
  aging: {
    current: number;
    d30: number;
    d60: number;
    over90: number;
  };
  maxOverdueDays: number;
  overdueAmount: number;
  lastPaymentDate: string | null;
  /** SIL-1087 (K2.79) — Xe nhà / Xe ngoài wire scopes (server fact from
   *  trip_carrier_info.carrier_type, never a name/plate derivation). */
  vehicleScopes: Array<'OWN' | 'EXTERNAL'>;
  riskClass: 'high' | 'med' | 'low';
}

/** 'Xe nhà' / 'Xe ngoài' label of a row's vehicle scopes — mixed rows name
 *  both ('Xe nhà + Xe ngoài'); the empty array falls back to the Xe nhà
 *  default the KB rule states. */
const VEHICLE_TYPE_LABEL: Record<'OWN' | 'EXTERNAL', string> = { OWN: 'Xe nhà', EXTERNAL: 'Xe ngoài' };
const vehicleTypeLabel = (scopes: Array<'OWN' | 'EXTERNAL'>): string =>
  scopes.length > 0 ? scopes.map((scope) => VEHICLE_TYPE_LABEL[scope]).join(' + ') : VEHICLE_TYPE_LABEL.OWN;

function classifyRisk(totalOutstanding: number, aging: CustomerAging['aging'], _maxOverdueDays: number): 'high' | 'med' | 'low' {
  if (totalOutstanding <= 0) return 'low';
  if (aging.over90 > 0 || totalOutstanding > 100_000_000) return 'high';
  if (aging.d30 > 0 || aging.d60 > 0) return 'med';
  return 'low';
}

/* ─── Aging bucket config ────────────────────────────────────────────────── */

interface AgingBucket {
  key: string;
  label: string;
  /** Semantic state shown as the primary heading on the lane card. */
  shortLabel: string;
  /** Subhead (day range) — secondary, smaller. */
  subLabel: string;
  amountKey: 'current' | 'd30' | 'd60' | 'over90';
  countKey: 'currentCusts' | 'd30Custs' | 'd60Custs' | 'over90Custs';
  color: string;
  /** Each bucket owns its own filter — never grouped. */
  filterMode: BucketFilterMode;
}

/**
 * One filter mode per bucket. The four aging buckets must filter independently
 * so clicking "Tuổi nợ 31–60" shows only customers in that band, etc.
 * `'all'` is the unfiltered default. `'overdue'` has no lane card — it is the
 * cross-bucket aggregate of the bands older than 30 days (d30+d60+over90) the
 * overview cards deep-link to (?filter=overdue).
 */
type BucketFilterMode = 'all' | 'current' | 'd30' | 'd60' | 'over90' | 'overdue';

/**
 * SIL-1322 (KB §6.4 K6.43) — the summary-band chip filters. `'overdue'` is the
 * CONTRACTUAL overdue KPI (cột QUÁ HẠN, số ngày > 0 — never an aging band);
 * `'highRisk'` is the "rủi ro cao" twin. One filter model at a time: pressing
 * a chip replaces any aging-bucket view and vice versa, so the table always
 * shows exactly the set the pressed chip counts.
 */
type StatusFilterMode = 'overdue' | 'highRisk';

const AGING_BUCKETS: AgingBucket[] = [
  // SIL-599 + ruling SIL-580 R3 (29/10): the four bands are TUỔI NỢ — whole
  // days since the recording date, cut at 30/60/90 (computeFifoAging). The
  // word "quá hạn" belongs to the contractual overdue KPI alone (chip, row
  // status, "Quá hạn N ngày" column) — never to these bands. The cut wording
  // is single-sourced in components/debt/aging.ts (review F3).
  { key: 'current', label: `Tuổi nợ ${AR_AGE_RANGES[0]}`, shortLabel: 'Tuổi nợ', subLabel: AR_AGE_RANGES[0], amountKey: 'current', countKey: 'currentCusts', color: 'var(--success, #177448)', filterMode: 'current' },
  { key: 'd30', label: `Tuổi nợ ${AR_AGE_RANGES[1]}`, shortLabel: 'Tuổi nợ', subLabel: AR_AGE_RANGES[1], amountKey: 'd30', countKey: 'd30Custs', color: 'var(--warning, #F5A623)', filterMode: 'd30' },
  { key: 'd60', label: `Tuổi nợ ${AR_AGE_RANGES[2]}`, shortLabel: 'Tuổi nợ', subLabel: AR_AGE_RANGES[2], amountKey: 'd60', countKey: 'd60Custs', color: 'var(--warning-deep, #DD5A1F)', filterMode: 'd60' },
  { key: 'over90', label: `Tuổi nợ ${AR_AGE_RANGES[3]}`, shortLabel: 'Tuổi nợ', subLabel: AR_AGE_RANGES[3], amountKey: 'over90', countKey: 'over90Custs', color: 'var(--danger, #E32434)', filterMode: 'over90' },
];

/** SIL-469: the row's contractual overdue span renders as one compact
 *  bucket-coloured badge (xanh 1–30 / vàng 31–60 / cam 61–90 / đỏ >90),
 *  never a bare number. */
function overdueBand(days: number): 'ok' | 'warn' | 'deep' | 'danger' {
  if (days <= 30) return 'ok';
  if (days <= 60) return 'warn';
  if (days <= 90) return 'deep';
  return 'danger';
}

/* ─── Component ──────────────────────────────────────────────────────────── */

export default function DebtListPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Bucket filter can arrive via ?filter= (aging-card and overview due-group
  // deep links; `overdue` = any overdue portion).
  const urlBucket = searchParams.get('filter') === 'current' ? 'current'
    : searchParams.get('filter') === 'd30' ? 'd30'
    : searchParams.get('filter') === 'd60' ? 'd60'
    : searchParams.get('filter') === 'over90' ? 'over90'
    : searchParams.get('filter') === 'overdue' ? 'overdue'
    : undefined;
  // SIL-1322: the chip filter round-trips through ?status= the same way.
  const urlStatus: StatusFilterMode | undefined = searchParams.get('status') === 'overdue' ? 'overdue'
    : searchParams.get('status') === 'highRisk' ? 'highRisk'
    : undefined;
  // Server-side pagination + bucket filter + debounced search + column sort;
  // totals are full-set. Search input, page-reset-on-filter and caching live in
  // the hook. `?asOf=` (from the accounting overview due-group deep links)
  // pins the aging snapshot date so the list matches the clicked counts.
  const urlAsOf = searchParams.get('asOf') ?? undefined;
  const table = useTableQueryState<
    CustomerAging,
    { bucket?: 'current' | 'd30' | 'd60' | 'over90' | 'overdue'; status?: StatusFilterMode; asOfDate?: string; sortBy?: string; sortDir?: 'asc' | 'desc'; excludeOwnFleet?: boolean },
    CustomerAgingResponse & { items: CustomerAging[] }
  >({
    endpoint: async (params) => {
      const response = await financialClient.getCustomerAging(params);
      return { ...response, items: response.customers };
    },
    queryKey: qk.financial.customerAgingAll,
    defaultPageSize: 25,
    initialFilters: urlBucket || urlAsOf || urlStatus ? { bucket: urlBucket, status: urlStatus, asOfDate: urlAsOf } : {},
  });
  const { search: searchInput, setSearch: setSearchInput, page, setPage, query } = table;
  // SIL-1087 (K2.79, KB §7.10) — "Bỏ xe công ty": the tick is a filter bag
  // entry; the SERVER recomputes every figure (no browser-side subtraction)
  // and no customer ever leaves the list.
  const excludeOwnFleet = table.filters.excludeOwnFleet === true;
  const filterMode: BucketFilterMode = (table.filters.bucket as BucketFilterMode | undefined) ?? 'all';
  const statusFilter: StatusFilterMode | undefined = table.filters.status;
  // Card 061026172807: inside a bucket view each row carries its SHARE of that
  // bucket (the same value the bucket card sums), so the drill-down rows sum to
  // the card amount — the card sums band shares while the rows previously
  // displayed total outstanding, and the two disagreed on every mixed row.
  const activeBucket = AGING_BUCKETS.find((bucket) => bucket.filterMode === filterMode) ?? null;
  const isOverdueAggregate = filterMode === 'overdue';
  const bucketShareOf = (d: { aging: { current: number; d30: number; d60: number; over90: number } }) =>
    filterMode === 'current' ? d.aging.current
      : filterMode === 'd30' ? d.aging.d30
        : filterMode === 'd60' ? d.aging.d60
          : filterMode === 'over90' ? d.aging.over90
            : isOverdueAggregate ? d.aging.d30 + d.aging.d60 + d.aging.over90
              : 0;
  const bucketShareLabel = activeBucket
    ? activeBucket.label
    : isOverdueAggregate ? 'Tuổi nợ trên 30 ngày' : null;
  // Sort rides in the hook's filters bag: setFilter resets the page to 1 and
  // the queryKey stays keyed on the primitive param values (no refetch loops).
  const sortState: TableSortState | null = table.filters.sortBy != null && table.filters.sortDir != null
    ? { by: table.filters.sortBy, dir: table.filters.sortDir }
    : null;
  const handleSortChange = (key: string) => {
    const next = nextTableSort(sortState, key);
    table.setFilter('sortBy', next.by);
    table.setFilter('sortDir', next.dir);
  };
  const data = query.data;
  const loading = table.isLoading;
  const queryError = query.error;
  const { toast: showToast } = useToast();
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      // SIL-1087 (K2.79, KB §7.10) — the export rides the screen's ACTIVE
      // filters (search + aging bucket + Bỏ xe công ty) so file and screen
      // always agree; the tick being on is stated in the export title.
      const params = new URLSearchParams();
      if (searchInput.trim()) params.set('search', searchInput.trim());
      if (filterMode !== 'all') params.set('bucket', filterMode);
      if (statusFilter) params.set('status', statusFilter);
      if (urlAsOf) params.set('asOfDate', urlAsOf);
      if (excludeOwnFleet) params.set('excludeOwnFleet', 'true');
      const q = params.toString();
      const blob = await api.getBlob(`/reports/receivables-aging/export${q ? `?${q}` : ''}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cong-no-phai-thu-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      // Card 081026230550: the export stayed silent on success — every export
      // button confirms like /finance and /fleet/productivity do.
      showToast({ kind: 'success', message: 'Đã xuất báo cáo công nợ phải thu ra tệp Excel.' });
    } catch (err) {
      toastActionError(showToast, 'xuất báo cáo', err, 'Lỗi xuất báo cáo');
    } finally {
      setExporting(false);
    }
  };
  const rawCustomers = useMemo(() => data?.customers ?? [], [data?.customers]);
  const totalCustomers = data?.total ?? rawCustomers.length;
  const error = queryError ? (queryError as Error).message : null;
  // SIL-599 C4 (the /payables band's card 071026141620 pattern): the band's
  // figures are only real once the query settled — before that every figure
  // degrades to an em dash, never a 0 ₫ placeholder.
  const bandReady = !loading && !error;

  /* ── Animation hooks ── */
  const compact = false; // full VND everywhere — no short form (e.g. "12,5 tr")
  const { rootRef } = usePageAnimations({
    ready: !loading,
    selectors: ['.debt-band', '.debt-data-card'],
  });

  /* ── Data processing (preserved exactly) ── */
  const customerDebts = useMemo<CustomerDebtInfo[]>(() => {
    return rawCustomers.map(c => {
      return {
      customerId: c.customerId,
      customerName: c.customerName,
      contactInfo: c.contactInfo,
      linkedSupplierId: c.linkedSupplierId ?? null,
      linkedSupplierApBalance: c.linkedSupplierApBalance,
      netBalance: c.netBalance,
      totalOutstanding: c.totalOutstanding,
      aging: c.aging,
      maxOverdueDays: c.maxOverdueDays,
      overdueAmount: c.overdueAmount,
      lastPaymentDate: c.lastPaymentDate,
      riskClass: classifyRisk(c.totalOutstanding, c.aging, c.maxOverdueDays),
      vehicleScopes: c.vehicleScopes ?? [],
      };
    });
  }, [rawCustomers]);

  // Full-set totals arrive server-computed (page-independent), so the KPI strip
  // stays stable while paging or narrowing to one aging bucket.
  const totals = useMemo(() => data?.totals ?? {
    total: 0, current: 0, d30: 0, d60: 0, over90: 0,
    currentCusts: 0, d30Custs: 0, d60Custs: 0, over90Custs: 0,
    overdueCount: 0, highRiskCount: 0,
  }, [data?.totals]);

  // Bucket + page + search filtering happen server-side; the rows below render
  // the current window only.
  const debts = customerDebts;
  const totalDebtPages = data?.totalPages ?? 1;
  const effectivePage = Math.min(page, totalDebtPages);
  const { rootRef: listRef } = useListAnimations({ itemSelector: '.m-card, table tbody tr', deps: [debts] });

  /* ── Counter animation removed (SIL-599 C4): band figures print their final
        value in one pass — never a 0 ₫ / count-up intermediate. ── */

  /* ── Helpers ── */
  const heroMoney = moneyParts(totals.total, false);

  // SIL-469: the band's aging bar splits by MONEY share (same ladder the
  // /payables bar renders). `|| 1` keeps an all-zero period from dividing 0/0
  // — every segment just closes to width 0.
  const agingTotal = totals.current + totals.d30 + totals.d60 + totals.over90 || 1;
  const pctCurrent = (totals.current / agingTotal) * 100;
  const pctD30 = (totals.d30 / agingTotal) * 100;
  const pctD60 = (totals.d60 / agingTotal) * 100;
  const pctOver90 = (totals.over90 / agingTotal) * 100;

  // SIL-1322 (K6.43): the band chips and the aging buckets are ONE filter
  // model — pressing one clears the other, and the URL round-trips the active
  // mode (?filter= aging band, ?status= chip) so a refresh keeps the view.
  const syncFilterUrl = (next: { bucket?: BucketFilterMode; status?: StatusFilterMode }) => {
    const params = new URLSearchParams(searchParams);
    if (next.bucket && next.bucket !== 'all') params.set('filter', next.bucket);
    else params.delete('filter');
    if (next.status) params.set('status', next.status);
    else params.delete('status');
    setSearchParams(params, { replace: true });
  };
  const applyStatusFilter = (next: StatusFilterMode | undefined) => {
    table.setFilter('status', next);
    table.setFilter('bucket', undefined);
    syncFilterUrl({ status: next });
  };
  const handleBucketClick = (bucket: AgingBucket) => {
    const mode = bucket.filterMode === 'all' ? undefined : bucket.filterMode;
    table.setFilter('bucket', mode);
    table.setFilter('status', undefined);
    syncFilterUrl({ bucket: mode });
  };

  return (
    <div ref={rootRef} className="debt-list-page">
      <Breadcrumbs
        className="debt-list-page__crumbs"
        items={[
          { label: 'Tổng quan', to: '/dashboard' },
          { label: 'Công nợ phải thu' },
        ]}
        renderLink={(to, children) => (
          <a onClick={() => navigate(to)} style={{ cursor: 'pointer' }}>{children}</a>
        )}
      />
      <PageHeader
        title="Công nợ phải thu"
        description={`${totalCustomers} khách hàng · cập nhật vừa xong`}
        iconName="receivables"
        action={
          <div className="page-actions">
            <button 
              className="btn btn--secondary btn--sm" 
              onClick={handleExport}
              disabled={exporting}
            >
              {exporting ? 'Đang xuất...' : (
                <>
                  <Download size={14} aria-hidden="true" style={{ marginRight: 6 }} />
                  Xuất báo cáo
                </>
              )}
            </button>
          </div>
        }
      />

      {/* ══════════════════════════════════════════════════════════════════════
        *  ZONE 1 — SIL-469 summary band (88–96px): the full total on the left,
        *  the two risk counts as quiet chips, and the aging distribution as a
        *  proportional segmented bar (the /payables aging-bar pattern) over
        *  four clickable bucket figures. One band replaces the former rail +
        *  disclosure + card grid — the two finance lists now share one shape.
        * ══════════════════════════════════════════════════════════════════════ */}
      <section className="debt-band" aria-label="Tổng quan công nợ phải thu" data-tour-id="debt-aging">
        <div className="debt-band__lead">
          <span className="debt-band__label">Tổng công nợ phải thu</span>
          <span className="debt-band__total">
            {bandReady
              ? <>{heroMoney.num} <span className="debt-band__unit">{heroMoney.unit}</span></>
              : '—'}
          </span>
          <div className="debt-band__chips">
            {/* SIL-1322 (K6.43) — the two counts are filter controls: pressing
                one narrows the table to exactly the set it counts (contractual
                overdue / high risk) and lights its active ring; pressing it
                again (or "Tất cả") returns to the full list. */}
            <button
              type="button"
              className={`debt-band__chip${statusFilter === 'overdue' ? ' is-active' : ''}`}
              data-tone={bandReady && totals.overdueCount > 0 ? 'warning' : undefined}
              title={OVERDUE_RULE_TIP}
              aria-pressed={statusFilter === 'overdue'}
              onClick={() => applyStatusFilter(statusFilter === 'overdue' ? undefined : 'overdue')}
            >
              {bandReady ? `${totals.overdueCount} quá hạn` : '—'}
            </button>
            <button
              type="button"
              className={`debt-band__chip${statusFilter === 'highRisk' ? ' is-active' : ''}`}
              data-tone={bandReady && totals.highRiskCount > 0 ? 'warning' : undefined}
              aria-pressed={statusFilter === 'highRisk'}
              onClick={() => applyStatusFilter(statusFilter === 'highRisk' ? undefined : 'highRisk')}
            >
              {bandReady ? `${totals.highRiskCount} rủi ro cao` : '—'}
            </button>
          </div>
        </div>
        <div className="debt-band__aging" title={AGE_RULE_TIP}>
          <div
            className="debt-band__bar"
            role="img"
            aria-label={bandReady
              ? `Phân bố tuổi nợ: ${AGING_BUCKETS.map((bucket) => `${bucket.subLabel} ${formatCurrency(totals[bucket.amountKey])}`).join(', ')}`
              : 'Phân bố tuổi nợ: đang tải số liệu'}
          >
            <div className="aging-bar__seg aging-bar__seg--ok" style={{ width: `${pctCurrent}%` }} />
            <div className="aging-bar__seg aging-bar__seg--t1" style={{ width: `${pctD30}%` }} />
            <div className="aging-bar__seg aging-bar__seg--t2" style={{ width: `${pctD60}%` }} />
            <div className="aging-bar__seg aging-bar__seg--t4" style={{ width: `${pctOver90}%` }} />
          </div>
          <div className="debt-band__buckets">
            {AGING_BUCKETS.map((bucket) => {
              const amount = totals[bucket.amountKey];
              const count = totals[bucket.countKey];
              const money = moneyParts(amount, compact);
              const isActive = filterMode === bucket.filterMode;
              return (
                <button
                  key={bucket.key}
                  type="button"
                  className={`debt-band__bucket${isActive ? ' is-active' : ''}`}
                  onClick={() => handleBucketClick(bucket)}
                  style={{ '--bucket-color': bucket.color } as React.CSSProperties}
                  aria-label={`${bucket.label}: ${formatCurrency(amount)}, ${count} khách hàng`}
                  aria-pressed={isActive}
                >
                  <span className="debt-band__dot" aria-hidden="true" />
                  <span className="debt-band__bucket-label">
                    <strong>{bucket.shortLabel}</strong>
                    <small>{bucket.subLabel}</small>
                  </span>
                  <span className="debt-band__bucket-figures">
                    <span className="debt-band__bucket-amount">{bandReady ? money.num : '—'}</span>
                    {bandReady && <span className="debt-band__bucket-unit">{money.unit}</span>}
                    {bandReady && <span className="debt-band__bucket-count">· {count} KH</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* ══════════════════════════════════════════════════════════════════════
        *  ZONE 3 — Data Section (full-width card with filters + table/cards)
        * ══════════════════════════════════════════════════════════════════════ */}
      <div className="debt-data-card" data-tour-id="debt-customer-list">
        {/* Card 20260927_152 — the shared bar owns the strip's layout, the
            search chrome and every control width; this surface has no secondary
            criterion, so the one status chip rides the quick-filter slot.
            Cross-bucket "Quá hạn" / "Rủi ro cao" pills stay OFF this bar:
            since SIL-1322 (K6.43) those criteria live on the summary-band
            chips above (the card counts are their own filters), and the two
            filter models never mix — one active mode at a time. */}
        <FilterBar
          search={{
            value: searchInput,
            onChange: setSearchInput,
            placeholder: 'Tìm khách hàng...',
            ariaLabel: 'Tìm công nợ theo khách hàng',
            inputProps: { name: 'customerDebtSearch' },
          }}
          quickFilters={(
            <>
              <button
                type="button"
                className={`filter-chip${filterMode === 'all' && !statusFilter ? ' is-active' : ''}`}
                onClick={() => {
                  table.setFilter('bucket', undefined);
                  table.setFilter('status', undefined);
                  syncFilterUrl({});
                }}
              >
                <Users size={14} />
                <span>Tất cả</span>
                <span className="filter-chip__count">{customerDebts.length}</span>
              </button>
              {/* SIL-1087 (K2.79, KB §7.10) — server-recomputed "Bỏ xe công
                  ty": toggling refetches with excludeOwnFleet so every money
                  cell is the external-only figure. Never hides a customer. */}
              <label
                className={`filter-chip${excludeOwnFleet ? ' is-active' : ''}`}
                title="Tính lại công nợ chỉ trên các chuyến xe ngoài (không ẩn khách hàng nào)"
              >
                <input
                  type="checkbox"
                  name="debtExcludeOwnFleet"
                  checked={excludeOwnFleet}
                  onChange={(event) => table.setFilter('excludeOwnFleet', event.target.checked || undefined)}
                />
                <span>Bỏ xe công ty</span>
              </label>
            </>
          )}
        />

        {error && (
          <div style={{ padding: 16, color: 'var(--danger)', marginBottom: 20 }}>
            {error}
          </div>
        )}

        {loading ? (
          <div className="debt-loading">
            <Loader2 size={28} className="debt-loading__spin" aria-hidden="true" />
            <span>Đang tải dữ liệu công nợ…</span>
          </div>
        ) : (
          <>
            {/* ── Mobile card list (<=640px) ── */}
            <div className="mobile-only mobile-table-wrap" ref={listRef}>
              <div className="m-card-list">
                {debts.length === 0 ? (
                  <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--ink-3)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                    <EmptyState variant="compact" context="debts" title="Không tìm thấy dữ liệu." />
                  </div>
                ) : (
                  debts.map(d => {
                    return (
                      <ClickableCard key={d.customerId} to={`/debt/${d.customerId}`} className="m-card">
                        <div className="m-card__top">
                          <span className="m-card__title">
                            <span className={`risk-dot risk-dot--${d.riskClass}`} />
                            <Building2 size={15} aria-hidden="true" style={{ color: 'var(--ink-3)', flex: '0 0 auto' }} />
                            {d.customerName}
                            {d.linkedSupplierId != null && (
                              <Badge variant="success" style={{ marginLeft: 6 }}>2 chiều</Badge>
                            )}
                          </span>
                          <span className={`m-card__row-value${d.totalOutstanding > 0 ? '--warning' : '--success'} m-card__row-value debt-list-page__amount`}>
                            {formatCurrency(d.totalOutstanding)}
                          </span>
                        </div>
                        {bucketShareLabel && (
                          <div className="m-card__row">
                            <span className="m-card__row-label">{bucketShareLabel}</span>
                            <span className="m-card__row-value" style={{ color: 'var(--warning-text)' }}>{formatCurrency(bucketShareOf(d))}</span>
                          </div>
                        )}
                        <div className="m-card__row">
                          <span className="m-card__row-label">Loại hình xe</span>
                          <span className="m-card__row-value">{vehicleTypeLabel(d.vehicleScopes)}</span>
                        </div>
                        {d.totalOutstanding > 0 && (
                          <>
                            {d.contactInfo && (
                              <div className="m-card__meta">
                                <Phone size={12} aria-hidden="true" style={{ marginRight: 5, verticalAlign: '-1px', color: 'var(--ink-3)' }} />
                                {d.contactInfo}
                              </div>
                            )}
                            {d.maxOverdueDays > 0 && (
                              <div className="m-card__row">
                                <span className="m-card__row-label">
                                  <Clock size={12} aria-hidden="true" style={{ marginRight: 5, verticalAlign: '-1px' }} />
                                  Quá hạn
                                </span>
                                <span style={{ fontSize: 'var(--text-body-size)', fontWeight: 600, color: d.maxOverdueDays > 60 ? 'var(--danger)' : 'var(--warning-text)' }}>
                                  {d.maxOverdueDays} ngày
                                </span>
                              </div>
                            )}
                            {d.overdueAmount > 0 && (
                              <div className="m-card__row">
                                <span className="m-card__row-label">Tiền quá hạn</span>
                                <span style={{ fontSize: 'var(--text-body-size)', fontWeight: 600, color: 'var(--danger)' }}>
                                  {formatCurrency(d.overdueAmount)}
                                </span>
                              </div>
                            )}
                            <div className="m-card__row">
                              <span className="m-card__row-label">Ngày thanh toán gần nhất</span>
                              <span className="m-card__row-value">
                                {d.lastPaymentDate ? formatISODate(d.lastPaymentDate) : 'Chưa có phiếu thu'}
                              </span>
                            </div>
                          </>
                        )}
                      </ClickableCard>
                    );
                  })
                )}
              </div>
            </div>

            {/* ── Desktop table (≥768px) — SIL-1412 dense one-line recipe:
                  record-table-wrap--table keeps real table geometry from
                  tablet up (the ≤1100px container card band must not collapse
                  the desktop face) and record-table--dense lands 13px
                  one-line rows (6px 10px padding, 36px floor). The
                  record-table base owns the thead skin and neutral gated
                  hover. ── */}
            <div className="desktop-only">
              <div className="record-table-wrap record-table-wrap--table record-table-wrap--scroll">
                <table className="record-table ops-table record-table--dense debt-list-table">
                    <thead>
                      <tr>
                        {/* AUI-01 (audit 2026-11-27): every header carries the
                            data-label its body cells carry — the column tracks
                            key on the attribute (the conditional bucket-share
                            column shifts every nth-child rule). */}
                        <SortHeader label="Khách hàng" sortKey="customerName" sort={sortState} onSortChange={handleSortChange} dataLabel="Khách hàng" />
                        {/* SIL-1087 (K2.79) — the vehicle axis rides the wire
                            (trip_carrier_info.carrier_type), Xe nhà default. */}
                        <th data-label="Loại hình xe">Loại hình xe</th>
                        {bucketShareLabel && <th className="num debt-list-table__bucket" data-label={bucketShareLabel}>{bucketShareLabel}</th>}
                        <SortHeader label="Tổng nợ" sortKey="totalOutstanding" sort={sortState} onSortChange={handleSortChange} className="num" dataLabel="Tổng nợ" />
                        <SortHeader label="Net công nợ" sortKey="netBalance" sort={sortState} onSortChange={handleSortChange} className="num" dataLabel="Net công nợ" />
                        {/* SIL-964: tiền quá hạn đứng cạnh cột số ngày Quá hạn —
                            cùng luật hợp đồng (open > 0 && overdueDays > 0). */}
                        <th className="num" data-label="Tiền quá hạn">Tiền quá hạn</th>
                        <SortHeader label="Quá hạn" sortKey="maxOverdueDays" sort={sortState} onSortChange={handleSortChange} className="num" style={{ textAlign: 'center' }} dataLabel="Quá hạn" />
                        <th data-label="Ngày thanh toán gần nhất">Ngày thanh toán gần nhất</th>
                      </tr>
                    </thead>
                    <tbody>
                      {debts.map(d => {
                        const vehicleLabel = vehicleTypeLabel(d.vehicleScopes);
                        const debtStatusLabel = d.totalOutstanding > 0
                          ? (d.maxOverdueDays > 0 ? 'Nợ quá hạn' : 'Trong hạn')
                          : (d.totalOutstanding < 0 ? 'Trả trước' : 'Cân bằng');
                        return (
                          <tr
                            key={d.customerId}
                            role="button"
                            tabIndex={0}
                            style={{ cursor: 'pointer' }}
                            onClick={() => navigate(`/debt/${d.customerId}`)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                navigate(`/debt/${d.customerId}`);
                              }
                            }}
                          >
                          <td data-label="Khách hàng" className="debt-list-table__customer">
                            <div className="debt-list-table__customer-main">
                              <span className={`risk-dot risk-dot--${d.riskClass}`} />
                              <Building2 size={14} aria-hidden="true" style={{ color: 'var(--fg-3)', flex: '0 0 auto' }} />
                              <span className="debt-list-table__customer-name" title={d.customerName}>{d.customerName}</span>
                              {d.linkedSupplierId != null && (
                                <Badge variant="success">2 chiều</Badge>
                              )}
                            </div>
                          </td>

                          <td data-label="Loại hình xe" title={`${vehicleLabel} — Từ loại xe của chuyến (trip_carrier_info) — Xe nhà mặc định, không suy từ tên xe/BKS`}>
                            {vehicleLabel}
                          </td>

                          {bucketShareLabel && (
                            <td data-label={bucketShareLabel} className="num typo-mono debt-list-table__bucket" style={{ color: 'var(--warning-text)' }}>
                              {formatCurrency(bucketShareOf(d))}
                            </td>
                          )}

                          {/* SIL-469: the former second line under the name
                              ("Nợ quá hạn" / "Trong hạn") folds into this cell.
                              SIL-1412 (id 1812) 2026-11-29: ONE baseline at
                              ≥768px — money atomic on its own flex item, the
                              ' · status' suffix truncates with ellipsis and
                              the full merged value rides the cell title
                              (wrap-at-dot law retired). */}
                          <td data-label="Tổng nợ" className="num typo-mono debt-list-table__total-cell" title={`${formatCurrency(d.totalOutstanding)} · ${debtStatusLabel}`}>
                            <div className="debt-list-table__total-line">
                              <span className="debt-list-table__amount" style={{
                                fontWeight: 700,
                                color: d.totalOutstanding > 0 ? 'var(--warning-text)' : 'var(--success)'
                              }}>
                                {formatCurrency(d.totalOutstanding)}
                              </span>
                              <span
                                className="debt-list-table__debt-status"
                                style={{ color: d.totalOutstanding > 0 && d.maxOverdueDays > 0 ? 'var(--danger-text)' : 'var(--fg-3)' }}
                              >
                                {' · '}{debtStatusLabel}
                              </span>
                            </div>
                          </td>

                          {/* Card 071026211110: the backend always computes netBalance
                            (aging.service.ts:685 — the linked supplier's AP balance is 0 when
                            none is linked, so net === outstanding), and this page's own export
                            writes that number for every row (statement-customer.service.ts:483).
                            Rendering an em dash here made the screen and its own export disagree
                            about the same customer, and hid the overdue balances this page
                            exists to show. The muted colour still marks "no linked supplier";
                            only the digit is no longer swallowed. */}
                          <td data-label="Net công nợ" className="num typo-mono" style={{
                            fontWeight: 600,
                            color: d.linkedSupplierId == null
                              ? 'var(--fg-3)'
                              : (d.netBalance > 0 ? 'var(--warning-text)' : d.netBalance < 0 ? 'var(--success)' : 'var(--fg-3)')
                          }}>
                            {formatCurrency(d.netBalance)}
                          </td>

                          <td data-label="Tiền quá hạn" className="num typo-mono">
                            {d.overdueAmount > 0 ? (
                              <span style={{ fontWeight: 600, color: 'var(--danger-text)' }}>{formatCurrency(d.overdueAmount)}</span>
                            ) : (
                              <span style={{ color: 'var(--fg-3)' }}>&mdash;</span>
                            )}
                          </td>

                          <td data-label="Quá hạn" className="num">
                            {d.maxOverdueDays > 0 ? (
                              <span className={`debt-overdue-badge debt-overdue-badge--${overdueBand(d.maxOverdueDays)}`}>
                                {d.maxOverdueDays} ngày
                              </span>
                            ) : (
                              <span style={{ color: 'var(--fg-3)' }}>&mdash;</span>
                            )}
                          </td>

                          <td data-label="Ngày thanh toán gần nhất" title={d.lastPaymentDate ? formatISODate(d.lastPaymentDate) : 'Chưa có phiếu thu'}>
                            {d.lastPaymentDate ? (
                              formatISODate(d.lastPaymentDate)
                            ) : (
                              <span style={{ color: 'var(--fg-3)', fontStyle: 'italic' }}>Chưa có phiếu thu</span>
                            )}
                          </td>

                        </tr>
                      );
                    })}

                    {debts.length === 0 && (
                      <tr>
                        <td colSpan={bucketShareLabel ? 8 : 7} data-label="" style={{ textAlign: 'center', padding: '24px 40px', color: 'var(--fg-3)' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                            <EmptyState variant="compact" context="debts" title="Không tìm thấy dữ liệu công nợ thỏa mãn bộ lọc." />
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <Pagination page={effectivePage} totalPages={totalDebtPages} totalItems={data?.total ?? 0} pageSize={data?.limit ?? 25} onChange={setPage} />
            </div>
          </>
        )}
      </div>

      {/* ══════════════════════════════════════════════════════════════════════
        *  ZONE 4 — Card 380: monthly transport production summary. The ledger
        *  table above stays primary; this band reuses the page's own card skin
        *  and its còn-nợ column reconciles with the table's Tổng nợ (same
        *  ledger endpoint — pinned by the summary's component tests).
        * ══════════════════════════════════════════════════════════════════════ */}
      <PartyMonthlyProductionSummary variant="receivable" className="debt-data-card" />
    </div>
  );
}
