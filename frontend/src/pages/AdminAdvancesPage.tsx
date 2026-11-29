import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Wallet, ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { usePageAnimations } from '../hooks/animations';
import { formatNumber, formatDate } from '../lib/format';
import {
  ADVANCE_REQUEST_STATUS_LABELS,
  AdvanceRequestStatus,
  type AdvanceRequestWithRefs,
} from '@tingting/shared';
import { PageHeader, StatusPill, FilterPill, useConfirm } from '../components/UI';
import { Breadcrumbs } from '../components/shared/Breadcrumbs';
import { Money } from '../components/shared/Money';
import { useAdminAdvanceBalances } from '../hooks/useQueries';
import { forwarderClient } from '../api/forwarderClient';
import { qk } from '../api/keys';
import { advanceRequestStatusVariant } from '../lib/status-variants';
import { useFocusDeepLink } from '../hooks/useFocusDeepLink';
import { EmptyState, FilterBar, Pagination } from '../design-system';
import { useTableQueryState } from '../design-system/hooks/useTableQueryState';
import { nextTableSort, type TableSortState } from '../lib/table-sort';
import './AdminAdvancesPage.css';
import '../styles/table-sort.css';
import '../styles/operational-table-typography.css';
import { AdvanceDraftActions } from '../components/shared/AdvanceDraftActions';

/* ── Types ─────────────────────────────────────────────────────────────── */

type AdvanceRequest = AdvanceRequestWithRefs;

interface AdvanceListEnvelope {
  items: AdvanceRequest[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  /** Full-set counts per status (status filter excluded) — KPIs/pills. */
  statusCounts: Record<string, number>;
  /** Full-set amount totals per status — KPI meta lines. */
  statusAmounts: Record<string, number>;
}

type StatusFilter = '' | AdvanceRequestStatus;

/** Server-side sort vocabulary for the advance grid (backend whitelist keys). */
type AdvanceSortKey = 'requesterName' | 'amount' | 'createdAt' | 'status' | 'reason';

/** Sortable header cell for the div-based grid header — same button contract
 * as the record-table/DataTable sort headers (table-sort.css). The grid is
 * not table markup, so sort state is conveyed by the icon, not aria-sort. */
function GridSortHeader({
  label,
  sortKey,
  sort,
  onSortChange,
  align,
}: {
  label: string;
  sortKey: AdvanceSortKey;
  sort: TableSortState | null;
  onSortChange: (key: string) => void;
  align?: 'right' | 'center';
}) {
  const active = sort?.by === sortKey;
  return (
    <div className={align === 'right' ? 'col-right' : align === 'center' ? 'col-center' : undefined}>
      <button type="button" className="table-sort-button" onClick={() => onSortChange(sortKey)}>
        {label}
        {active
          ? (sort!.dir === 'asc'
            ? <ArrowUp size={13} aria-hidden="true" />
            : <ArrowDown size={13} aria-hidden="true" />)
          : <ArrowUpDown size={13} aria-hidden="true" className="table-sort-button__icon--idle" />}
      </button>
    </div>
  );
}

// Direct-effect vocabulary (QA-113): saves apply immediately, so the old
// legacy unresolved records stay DRAFT and do not contribute to posted balances.
// Card 181026183600 — "Chờ duyệt" (PENDING) joins the pills: tabCounts already
// computed the PENDING count but no pill rendered it, so Ops-submitted requests
// (KP-148) were buried inside "Tất cả" and the accountant had no way to pull up
// exactly the rows carrying the disbursement confirm (SIL-700).
const TABS: { key: StatusFilter; label: string }[] = [
  { key: '', label: 'Tất cả' },
  { key: AdvanceRequestStatus.PENDING, label: 'Chờ duyệt' },
  { key: AdvanceRequestStatus.RECORDED, label: 'Đã ghi nhận' },
  { key: AdvanceRequestStatus.DRAFT, label: 'Chưa ghi sổ' },
  { key: AdvanceRequestStatus.VOIDED, label: 'Đã hủy' },
];

/* ── Compact KPI card — matches dashboard .wf-kpi proportions ─────────── */

interface AdvKPIProps {
  label: string;
  value: number;
  meta: string;
  variant: 'warn' | 'success' | 'danger';
  active?: boolean;
  hasItems?: boolean;
  // Omit onClick for a summary-only stat (no filter to toggle). Renders as a
  // non-interactive element instead of a dead role="button" in the tab order.
  onClick?: () => void;
}

function AdvKPI({ label, value, meta, variant, active = false, hasItems = false, onClick }: AdvKPIProps) {
  const interactive = typeof onClick === 'function';
  const content = (
    <>
      <div className="adv-kpi__label">{label}</div>
      <div className="adv-kpi__value">{value}</div>
      <div className="adv-kpi__meta">{meta}</div>
    </>
  );
  const className = `adv-kpi adv-kpi--${variant}${active ? ' is-active' : ''}${hasItems ? ' has-items' : ''}${interactive ? '' : ' adv-kpi--static'}`;

  if (interactive) {
    return (
      <button
        type="button"
        className={className}
        onClick={onClick}
        aria-pressed={active}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={className}
    >
      {content}
    </div>
  );
}

/* ── Desktop grid row ──────────────────────────────────────────────────── */

function AdvanceGridRow({
  req,
  focusId,
  onApprove,
  approveBusy,
}: {
  req: AdvanceRequest;
  focusId?: string;
  /** FB-100 — the PENDING-row disbursement confirm for kế toán (SIL-700:
   *  "Xác nhận giải ngân tạm ứng"). */
  onApprove?: (req: AdvanceRequest) => void;
  approveBusy?: boolean;
}) {
  const isDraft = req.status === 'DRAFT';

  return (
    <div className="adv-grid-row" id={focusId}>
      {/* Requester */}
      <div className="adv-requester">
        <div className="adv-avatar">
          <Wallet size={16} />
        </div>
        {/* SIL-1412 — one-line face at desktop: the span cuts with an
            ellipsis and the FULL name stays in its title. */}
        <span className="adv-requester-name" title={req.requesterName || 'Đối tác không còn trong danh sách'}>
          {req.requesterName || 'Đối tác không còn trong danh sách'}
        </span>
      </div>

      {/* Amount */}
      <div className="adv-amount">
        <Money value={Number(req.amount)} />
      </div>

      {/* Date */}
      <div className="adv-date">
        {formatDate(req.createdAt)}
      </div>

      {/* Status */}
      <div>
        <StatusPill variant={advanceRequestStatusVariant(req.status)}>
          {ADVANCE_REQUEST_STATUS_LABELS[req.status]}
        </StatusPill>
      </div>

      {/* Reason */}
      <div className="adv-reason" title={req.reason}>{req.reason}</div>

      {/* FB-100 (card 141026230770): dòng PENDING (Ops mới gửi) có nút
          xác nhận giải ngân cho kế toán; bấm mở modal xác nhận, chỉ xác
          nhận trong modal mới ghi nhận giải ngân (SIL-1274). */}
      <div className="adv-actions">
        {isDraft ? (
          <AdvanceDraftActions request={req} />
        ) : (
          // Card 071026141630: the line names the REQUESTER (who asked for the
          // advance — the audit trail the report missed), '—' when the system
          // created it.
          <>
            {req.status === AdvanceRequestStatus.PENDING && onApprove && (
              <button type="button" className="btn btn--primary btn--sm" disabled={approveBusy} onClick={() => onApprove(req)}>
                {/* SIL-700 (id 820) relabeled this token; SIL-1274 puts a
                    confirm modal between the press and the disbursement —
                    one click alone never moves money. */}
                {approveBusy ? 'Đang ghi nhận giải ngân…' : 'Xác nhận giải ngân tạm ứng'}
              </button>
            )}
            <div className="adv-approver">
              bởi <strong>{req.requesterName || '—'}</strong>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ── Mobile card ───────────────────────────────────────────────────────── */

function AdvanceMobileCard({
  req,
  focusId,
  onApprove,
  approveBusy,
}: {
  req: AdvanceRequest;
  focusId?: string;
  /** FB-100 — the PENDING-row disbursement confirm for kế toán (SIL-700:
   *  "Xác nhận giải ngân tạm ứng"). */
  onApprove?: (req: AdvanceRequest) => void;
  approveBusy?: boolean;
}) {
  const isDraft = req.status === 'DRAFT';

  return (
    <div className="adv-mcard" id={focusId}>
      {/* Top: avatar + name + status */}
      <div className="adv-mcard__top">
        <div className="adv-mcard__left">
          <div className="adv-mcard__avatar">
            <Wallet size={16} />
          </div>
          <span className="adv-mcard__name">
            {req.requesterName || 'Đối tác không còn trong danh sách'}
          </span>
        </div>
        <StatusPill variant={advanceRequestStatusVariant(req.status)}>
          {ADVANCE_REQUEST_STATUS_LABELS[req.status]}
        </StatusPill>
      </div>

      {/* Amount — prominent */}
      <div className="adv-mcard__amount">
        <Money value={Number(req.amount)} />
      </div>

      {/* Meta: date + reason */}
      <div className="adv-mcard__meta">
        <div className="adv-mcard__meta-row">
          <span className="adv-mcard__meta-label">Ngày tạo</span>
          <span className="adv-mcard__meta-value">{formatDate(req.createdAt)}</span>
        </div>
        {req.reason && (
          <div className="adv-mcard__meta-row">
            <span className="adv-mcard__meta-label">Lý do</span>
            <span className="adv-mcard__meta-value">{req.reason}</span>
          </div>
        )}
      </div>

      {/* Actions — FB-100: dòng PENDING có nút "Xác nhận giải ngân tạm ứng"
          (SIL-700); bấm mở modal xác nhận (SIL-1274), cùng luồng desktop. */}
      {isDraft ? (
        <div className="adv-readonly-state adv-readonly-state--mobile">
          <AdvanceDraftActions request={req} />
        </div>
      ) : req.status === AdvanceRequestStatus.PENDING && onApprove ? (
        <div className="adv-readonly-state adv-readonly-state--mobile">
          <button type="button" className="btn btn--primary btn--sm" disabled={approveBusy} onClick={() => onApprove(req)}>
            {/* SIL-700 — same disbursement label as the desktop row. */}
            {approveBusy ? 'Đang ghi nhận giải ngân…' : 'Xác nhận giải ngân tạm ứng'}
          </button>
        </div>
      ) : req.approverName ? (
        <div className="adv-mcard__meta-row" style={{ marginTop: 4 }}>
          <span className="adv-mcard__meta-label">Người ghi nhận</span>
          <span className="adv-mcard__meta-value" style={{ fontWeight: 600, color: 'var(--ink)' }}>
            {req.approverName}
          </span>
        </div>
      ) : null}
    </div>
  );
}

/* ── Page ──────────────────────────────────────────────────────────────── */

export default function AdminAdvancesPage({ embedded = false }: { embedded?: boolean }) {
  // Server-driven listing: page/limit/status go to the endpoint, so no silent
  // 50-row cap; counts/amounts come from the full-set envelope aggregates.
  // sortBy/sortDir ride the filters bag so every sort change resets the page.
  const table = useTableQueryState<
    AdvanceRequest,
    { status?: string; sortBy?: AdvanceSortKey; sortDir?: 'asc' | 'desc' },
    AdvanceListEnvelope
  >({
    endpoint: forwarderClient.listAllAdvanceRequests,
    queryKey: qk.adminForwarder.advanceRequestsAll,
    defaultPageSize: 50,
  });
  const { data: balancesData } = useAdminAdvanceBalances();
  // SIGNED bookkeeping balance (getSettlementEligibleStaffBalances): negative
  // means the company over-advanced (staff spent/returned more than granted),
  // so the KPI flips to the danger variant and says '(thừa X ₫)' outright
  // instead of showing a green negative.
  const outstandingTotal = balancesData ? Number(balancesData.totalOutstanding) : 0;
  const { rootRef } = usePageAnimations({ ready: !table.isLoading });

  // FB-100 (card 141026230770) — nút xác nhận giải ngân cho kế toán ngay trên
  // danh sách Yêu cầu tạm ứng — cùng endpoint với tab "Tạm ứng chờ duyệt" của
  // màn chi phí. SIL-1274: bấm KHÔNG giải ngân ngay — mở modal xác nhận nêu
  // đối tượng + số tiền + hậu quả (tiền ghi nhận ngay), chỉ xác nhận mới gọi
  // endpoint (SIL-700 "pressing IS the record" bị ruling SIL-1274 supersede
  // cho mặt /advances này).
  const cache = useQueryClient();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [approveBusyId, setApproveBusyId] = useState<number | null>(null);
  const [approveError, setApproveError] = useState('');
  const approveRequest = async (req: AdvanceRequest) => {
    if (approveBusyId !== null) return;
    const ok = await confirm(
      `Giải ngân tạm ứng ${formatNumber(Number(req.amount))} ₫ cho ${req.requesterName || 'đối tượng không còn trong danh sách'}? Tiền sẽ được ghi nhận giải ngân ngay sau khi xác nhận.`,
      { confirmLabel: 'Xác nhận giải ngân', cancelLabel: 'Hủy' },
    );
    if (!ok) return;
    setApproveBusyId(req.id);
    setApproveError('');
    try {
      await forwarderClient.approveAdvanceRequest(req.id, req.version);
      await cache.invalidateQueries({ queryKey: qk.adminForwarder.advanceRequestsAll });
      await cache.invalidateQueries({ queryKey: qk.adminForwarder.advanceBalances });
    } catch (cause) {
      setApproveError(cause instanceof Error ? cause.message : 'Không phê duyệt được yêu cầu tạm ứng. Thử lại.');
    } finally {
      setApproveBusyId(null);
    }
  };

  const statusFilter = (table.filters.status ?? '') as StatusFilter;
  const setStatusFilter = (next: StatusFilter) => {
    table.setFilter('status', next === '' ? undefined : next);
  };

  const sort: TableSortState | null = table.filters.sortBy
    ? { by: table.filters.sortBy, dir: table.filters.sortDir ?? 'asc' }
    : null;
  const handleSort = (key: string) => {
    const next = nextTableSort(sort, key);
    table.setFilters({
      ...table.filters,
      sortBy: next.by as AdvanceSortKey,
      sortDir: next.dir,
    });
  };

  /* ── Focus deep-link: scroll to item from ?focus=<id> ──────────────── */
  // Called for its side effect (scrolling to the focused item); return value unused.
  useFocusDeepLink('adv');

  /* ── Full-set counts & amounts from the server envelope ─────────────── */
  const statusCounts = table.query.data?.statusCounts ?? {};
  const statusAmounts = table.query.data?.statusAmounts ?? {};
  const countOf = (status: AdvanceRequestStatus) => statusCounts[status] ?? 0;
  const amountOf = (status: AdvanceRequestStatus) => statusAmounts[status] ?? 0;
  const totalCount =
    countOf(AdvanceRequestStatus.RECORDED) +
    countOf(AdvanceRequestStatus.DRAFT) +
    countOf(AdvanceRequestStatus.PENDING) +
    countOf(AdvanceRequestStatus.VOIDED);

  const tabCounts: Record<StatusFilter, number> = {
    '': totalCount,
    [AdvanceRequestStatus.DRAFT]: countOf(AdvanceRequestStatus.DRAFT),
    [AdvanceRequestStatus.RECORDED]: countOf(AdvanceRequestStatus.RECORDED),
    [AdvanceRequestStatus.PENDING]: countOf(AdvanceRequestStatus.PENDING),
    [AdvanceRequestStatus.VOIDED]: countOf(AdvanceRequestStatus.VOIDED),
  };

  /* ── Render ──────────────────────────────────────────────────────────── */
  return (
    <div ref={rootRef} className="adv-page">
      {!embedded && (
        <>
          <Breadcrumbs
            className="adv-page__crumbs"
            items={[
              { label: 'Tổng quan', to: '/dashboard' },
              { label: 'Tạm ứng & hoàn ứng' },
            ]}
          />
          <PageHeader
            title="Tạm ứng & hoàn ứng"
            iconName="advances"
            description="Xem và quản lý yêu cầu tạm ứng."
          />
        </>
      )}

      {/* ── KPI strip ─────────────────────────────────────────────────── */}
      <div className="adv-kpi-row">
        <AdvKPI
          label="Đã ghi nhận"
          value={countOf(AdvanceRequestStatus.RECORDED)}
          meta={`${formatNumber(amountOf(AdvanceRequestStatus.RECORDED))} ₫`}
          variant="success"
          active={statusFilter === AdvanceRequestStatus.RECORDED}
          onClick={() => setStatusFilter(statusFilter === AdvanceRequestStatus.RECORDED ? '' : AdvanceRequestStatus.RECORDED)}
        />
        <AdvKPI
          label="Đã hủy"
          value={countOf(AdvanceRequestStatus.VOIDED)}
          meta={`${formatNumber(amountOf(AdvanceRequestStatus.VOIDED))} ₫`}
          variant="danger"
          active={statusFilter === AdvanceRequestStatus.VOIDED}
          onClick={() => setStatusFilter(statusFilter === AdvanceRequestStatus.VOIDED ? '' : AdvanceRequestStatus.VOIDED)}
        />
        <AdvKPI
          label="Tồn tạm ứng"
          value={balancesData?.items.length ?? 0}
          meta={outstandingTotal < 0
            ? `${formatNumber(outstandingTotal)} ₫ (thừa ${formatNumber(Math.abs(outstandingTotal))} ₫)`
            : `${formatNumber(outstandingTotal)} ₫`}
          variant={outstandingTotal < 0 ? 'danger' : 'success'}
          hasItems={(balancesData?.items.length ?? 0) > 0}
        />
      </div>

      {/* ── Card wrapper ──────────────────────────────────────────────── */}
      <div className="adv-panel">
        {/* Card 20260927_152 — one shared bar replaces the desktop toolbar +
            the phone-only status select (one implementation per datum); the
            full-set tab counts ride the quick-filter slot. */}
        <FilterBar
          quickFiltersLabel="Lọc theo trạng thái"
          quickFilters={TABS.map((tab) => (
            <FilterPill
              key={tab.key}
              active={statusFilter === tab.key}
              onClick={() => setStatusFilter(tab.key)}
              count={tabCounts[tab.key]}
            >
              {tab.label}
            </FilterPill>
          ))}
        />

        {table.isLoading ? (
          <div className="adv-loading">
            <Loader2 size={24} className="spin" style={{ color: 'var(--ink-3)' }} />
          </div>
        ) : table.rows.length === 0 ? (
          <div className="adv-empty">
            <EmptyState
              context="advances"
              title="Không có yêu cầu tạm ứng nào"
              description="Giao nhận có thể gửi yêu cầu từ ứng dụng di động"
            />
          </div>
        ) : (
          <>
            {approveError && <p role="alert" className="adv-approve-error">{approveError}</p>}

            {/* Desktop: grid header + rows. The scroll wrap keeps the 6-column
                run reachable at the 768–1279px band (SIL-1412 one-line face);
                ≥1280px the wrap is a plain box and the head pins as before. */}
            <div className="adv-grid-scroll">
              <div className="adv-grid-head ops-table">
                <GridSortHeader label="Người yêu cầu" sortKey="requesterName" sort={sort} onSortChange={handleSort} />
                <GridSortHeader label="Số tiền" sortKey="amount" sort={sort} onSortChange={handleSort} align="right" />
                <GridSortHeader label="Ngày tạo" sortKey="createdAt" sort={sort} onSortChange={handleSort} align="center" />
                <GridSortHeader label="Trạng thái" sortKey="status" sort={sort} onSortChange={handleSort} />
                <GridSortHeader label="Lý do" sortKey="reason" sort={sort} onSortChange={handleSort} />
                {/* SIL-1387 (id 1772) — the action column names itself like the
                    sibling tabs (Phiếu hoàn ứng / Báo cáo hoàn ứng): a blank
                    header over the disbursement buttons read as a missing
                    column title. Right-aligned like the flex-end action cell. */}
                <div className="col-right">Thao tác</div>
              </div>

              <div>
                {table.rows.map((req) => (
                  <AdvanceGridRow
                    key={req.id}
                    req={req}
                    focusId={`adv-${req.id}`}
                    onApprove={approveRequest}
                    approveBusy={approveBusyId === req.id}
                  />
                ))}
              </div>
            </div>

            {/* Mobile: stacked cards */}
            <div className="adv-cards">
              {table.rows.map((req) => (
                <AdvanceMobileCard
                  key={req.id}
                  req={req}
                  focusId={`adv-${req.id}`}
                  onApprove={approveRequest}
                  approveBusy={approveBusyId === req.id}
                />
              ))}
            </div>

            <Pagination
              page={table.page}
              totalPages={table.totalPages}
              totalItems={table.total}
              pageSize={table.pageSize}
              onChange={table.setPage}
            />
          </>
        )}
      </div>
      {confirmDialog}
    </div>
  );
}
