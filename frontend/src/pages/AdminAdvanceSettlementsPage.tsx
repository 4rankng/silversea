import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, FileText, Plus } from 'lucide-react';
import { usePageAnimations } from '../hooks/animations';
import { formatNumber, formatDate } from '../lib/format';
import {
  ADVANCE_SETTLEMENT_STATUS_LABELS,
  AdvanceSettlementStatus,
} from '@tingting/shared';
import type { AdvanceSettlementWithRefs } from '@tingting/shared';
import { PageHeader, StatusPill, FilterPill } from '../components/UI';
import { StatusStrip } from '../components/shared/StatusStrip';
import { Money } from '../components/shared/Money';
import {
  useAdminSettlements,
  useAdminAdvanceBalances,
} from '../hooks/useForwarderQueries';
import { useAuth } from '../hooks/useAuth';
import { forwarderClient } from '../api/forwarderClient';
import { qk } from '../api/keys';
import { advanceSettlementStatusVariant } from '../lib/status-variants';
import { useFocusDeepLink } from '../hooks/useFocusDeepLink';
import {
  groupSettlementExpensesByTrip,
  summarizeSettlementExpenses,
} from './admin-advance-settlement-summary';
import './AdminAdvanceSettlementsPage.css';
import '../styles/operational-table-typography.css';
import { FilterBar, Pagination } from '../design-system';
import AdminAdvanceSettlementCreateDialog from './AdminAdvanceSettlementCreateDialog';

/* ── Types ─────────────────────────────────────────────────────────────── */

type Settlement = AdvanceSettlementWithRefs;

type StatusFilter = '' | AdvanceSettlementStatus;

export function summarizeSettlementStats(
  settlements: Array<Pick<Settlement, 'status' | 'totalExpenseAmount'>>,
) {
  const counts: Record<string, number> = {
    total: 0,
    [AdvanceSettlementStatus.DRAFT]: 0,
    [AdvanceSettlementStatus.RECORDED]: 0,
    [AdvanceSettlementStatus.REVERSED]: 0,
    [AdvanceSettlementStatus.VOIDED]: 0,
  };
  const totals: Record<string, number> = {
    [AdvanceSettlementStatus.RECORDED]: 0,
    [AdvanceSettlementStatus.REVERSED]: 0,
  };

  for (const settlement of settlements) {
    counts.total++;
    const status = settlement.status as string;
    if (status in counts) counts[status]++;
    const amount = Number(settlement.totalExpenseAmount) || 0;
    if (status in totals) totals[status] += amount;
  }
  return { counts, totals };
}

const TABS: { key: StatusFilter; label: string }[] = [
  { key: '', label: 'Tất cả' },
  { key: AdvanceSettlementStatus.DRAFT, label: 'Chưa hoàn tất' },
  { key: AdvanceSettlementStatus.RECORDED, label: 'Đã ghi nhận' },
  { key: AdvanceSettlementStatus.REVERSED, label: 'Đã hoàn tác' },
  { key: AdvanceSettlementStatus.VOIDED, label: 'Đã hủy' },
];

const AS_PAGE_SIZE = 50;

/** The composite "Chờ xử lý" tab selects both in-review statuses server-side. */
function statusFilterParam(filter: StatusFilter): string | undefined {
  if (!filter) return undefined;
  return filter;
}

const STATUS_COLORS: Record<string, string> = {
  RECORDED: 'var(--success, #177448)',
  REVERSED: '#64748B',
  VOIDED: '#DC2626',
  DRAFT: 'var(--warning)',
};

function settlementStatusLabel(status: AdvanceSettlementStatus): string {
  return ADVANCE_SETTLEMENT_STATUS_LABELS[status];
}

/** Card 191026160000 (§3b) — the phiếu's kế toán-check state. `checkedBy`
 * names the accountant after XÁC NHẬN HOÀN ỨNG; legacy FB-100 rows carry
 * the SUBMITTER's id there (checkedBy === forwarderId), which named no
 * accountant, so those stay duyệt-able. A duyệt by an accountant who IS the
 * phiếu's forwarder keeps that same signature — the row re-opens at most for
 * a DIFFERENT accountant (review F3), and never for the actor who already
 * duyệt-ed it. */
function ktCheckedByAccountant(s: Settlement): boolean {
  return s.checkedBy != null && s.checkedBy !== s.forwarderId;
}

function canCheckSettlement(s: Settlement, currentUserId?: number): boolean {
  if (s.status !== AdvanceSettlementStatus.RECORDED) return false;
  if (ktCheckedByAccountant(s)) return false;
  // Same-actor double-submit: the server 409s "Bạn đã duyệt phiếu này rồi" —
  // the button should not offer the click in the first place.
  if (currentUserId != null && s.checkedBy === currentUserId && s.checkedAt != null) return false;
  return true;
}

/* ── Compact KPI card — mirrors AdminAdvancesPage .adv-kpi proportions ── */

interface AsKPIProps {
  label: string;
  value: number;
  meta: string;
  variant: 'warn' | 'info' | 'success' | 'danger';
  active?: boolean;
  hasItems?: boolean;
  // Omit onClick for a summary-only stat (no filter to toggle). Renders as a
  // non-interactive element instead of a dead role="button" in the tab order.
  onClick?: () => void;
}

function AsKPI({ label, value, meta, variant, active = false, hasItems = false, onClick }: AsKPIProps) {
  const interactive = typeof onClick === 'function';
  const content = (
    <>
      <div className="as-kpi__label">{label}</div>
      <div className="as-kpi__value">{value}</div>
      <div className="as-kpi__meta">{meta}</div>
    </>
  );
  const className = `as-kpi as-kpi--${variant}${active ? ' is-active' : ''}${hasItems ? ' has-items' : ''}${interactive ? '' : ' as-kpi--static'}`;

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

export function SettlementGridRow({
  s,
  focusId,
  onCheck,
  checkBusy,
  currentUserId,
}: {
  s: Settlement;
  focusId?: string;
  /** §3b — XÁC NHẬN HOÀN ỨNG cho kế toán trên dòng RECORDED chưa duyệt. */
  onCheck?: (s: Settlement) => void;
  checkBusy?: boolean;
  currentUserId?: number;
}) {
  const plans = groupSettlementExpensesByTrip(s.linkedExpenses ?? []);
  const rows = plans.length > 0 ? plans : [null];
  // SIL-839 (QA fd0f7f14) — a phiếu settling advance REQUESTS (no trip
  // expenses) shows THOSE links: the staff name, the request chips, '—' where
  // a route fact simply doesn't exist. Never the three 'Chưa có …' prose.
  const requests = s.linkedRequests ?? [];
  const hasRequests = plans.length === 0 && requests.length > 0;
  // SIL-839 (QA 68646e82) — legacy balance-only phiếu (created before the
  // create law made advanceRequestIds mandatory, e.g. PT-2611-0005/-0006,
  // PT-2610-0002) carry NO request links at all. The staff the phiếu settles
  // and the refund it paid are still real facts of the row: they render, and
  // the three 'Chưa có …' prose never fires on a named phiếu.
  const balanceOnly = plans.length === 0 && requests.length === 0 && Boolean(s.forwarderName);
  const ktChecked = ktCheckedByAccountant(s);

  return (
    <>
      <div className="as-settlement-summary">
        <div>
          <span>Phiếu quyết toán</span>
          <Link to={`/settlements/${s.id}`}>{s.code}</Link>
        </div>
        <div>
          <span>Tạm ứng quyết toán</span>
          <strong><Money value={Number(s.totalExpenseAmount) + Number(s.refundAmount)} /></strong>
        </div>
        <div>
          <span>Tổng chi phí</span>
          <strong><Money value={Number(s.totalExpenseAmount)} /></strong>
        </div>
        <div>
          <span>Hoàn lại (cấn trừ)</span>
          <strong><Money value={Number(s.refundAmount)} /></strong>
        </div>
      </div>
      {/* FIN 06 (SIL-1486) — cùng ngôn ngữ với workbook xuất ra: phiếu hoàn ứng
          cấn trừ tạm ứng, không phát sinh tiền quỹ. */}
      <p role="status" style={{ margin: '4px 0 0', fontSize: 'var(--text-data-size)', color: 'var(--fg-2)' }}>
        Phiếu hoàn ứng là bút toán cấn trừ — không phát sinh tiền quỹ; tiền thật đi qua Phiếu thu / Phiếu chi riêng.
      </p>
      {Number(s.refundAmount) > 0 && (
        <p style={{ margin: '4px 0 0' }}>
          <Link className="as-code-link" to={`/advances?view=report&opsUserId=${s.forwarderId}`}>
            Lập phiếu thu khi nhân viên nộp tiền thật
          </Link>
        </p>
      )}
      {rows.map((plan, index) => (
        <div
          className="as-grid-row"
          id={index === 0 ? focusId : undefined}
          key={plan?.tripId ?? `empty-${s.id}`}
          style={{ position: 'relative' }}
        >
          <StatusStrip color={STATUS_COLORS[s.status]} />

          <div className="as-date-customer">
            <span className="as-date">{plan?.departureDate ? formatDate(plan.departureDate) : formatDate(requests[0]?.createdAt ?? s.createdAt)}</span>
            <strong>{plan?.customerName || (plans.length === 0 ? (s.forwarderName || requests[0]?.requesterNameSnapshot) : null) || 'Chưa có khách hàng'}</strong>
          </div>

          <div className="as-record">
            {plan ? (
              <Link to={`/trips/${plan.tripId}`} className="as-code-link">
                {plan.tripCode || 'Chuyến chưa có mã'}
              </Link>
            ) : (
              <Link to={`/settlements/${s.id}`} className="as-code-link">{s.code}</Link>
            )}
            <span className="as-record__forwarder">
              {s.code} · {s.forwarderName || 'Chưa có tên giao nhận'}
            </span>
          </div>

          <div className="as-container-count">{plan?.containerCount ?? 0}</div>
          <div className="as-route">{plan?.routeName || (plans.length === 0 ? '—' : 'Chưa có tuyến đường')}</div>

          <div className="as-expense-breakdown">
            {plan && plan.expenseBreakdown.length > 0 ? plan.expenseBreakdown.map(item => (
              <span className="as-expense-chip" key={item.code}>
                <span>{item.label}</span>
                <strong><Money value={item.amount} /></strong>
              </span>
            )) : hasRequests ? requests.map((request) => (
              <span className="as-expense-chip" key={`req-${request.id}`}>
                <span>Tạm ứng {formatDate(request.createdAt)}{request.reason ? ` · ${request.reason}` : ''}</span>
                <strong><Money value={Number(request.allocatedAmount ?? request.amount)} /></strong>
              </span>
            )) : balanceOnly && Number(s.refundAmount) !== 0 ? (
              // SIL-1420 — one chip, two directions: the phiếu cân đối số dư's
              // ONLY money fact is its signed refund, so the chip names the
              // direction the report names for the same person (âm = công ty
              // chi bù vượt ứng, dương = nhân viên hoàn lại tạm ứng). Never
              // label an overspend phiếu 'Hoàn lại tạm ứng'.
              <span className="as-expense-chip">
                <span>{Number(s.refundAmount) < 0 ? 'Công ty chi bù vượt ứng' : 'Hoàn lại tạm ứng'}</span>
                <strong><Money value={Number(s.refundAmount)} /></strong>
              </span>
            ) : <span className="as-expense-empty">Chưa có khoản chi liên kết</span>}
          </div>

          <div className="as-amount">
            <Money value={plan?.totalExpense ?? Number(s.totalExpenseAmount)} />
          </div>

          <div>
            <StatusPill variant={advanceSettlementStatusVariant(s.status)}>
              {settlementStatusLabel(s.status)}
            </StatusPill>
          </div>

          <div className="as-actions as-actions--history">
            <Link className="as-row-action as-row-action--quiet" to={`/settlements/${s.id}`}>
              Xem phiếu
            </Link>
            {/* SIL-1056 — dòng phiếu chỉ còn 'Xem phiếu' + 'XÁC NHẬN HOÀN ỨNG':
                the green Lập phiếu hoàn ứng recovery button is gone — the phiếu
                ITSELF is the tất toán (the unified formula nets refundAmount),
                so a second bookkeeping action here double-counted and read as
                a button to re-create the phiếu that already exists. */}
            {/* §3b — nút/flow XÁC NHẬN HOÀN ỨNG (chiphispec round 2):
                kế toán tick xác nhận hoàn ứng ngay trên dòng. */}
            {onCheck && canCheckSettlement(s, currentUserId) && (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={checkBusy}
                onClick={() => onCheck(s)}
              >
                {checkBusy ? 'Đang xác nhận…' : 'XÁC NHẬN HOÀN ỨNG'}
              </button>
            )}
            {(s.approverName || ktChecked) && (
              <div className="as-approver">
                {ktChecked
                  ? <>Đã duyệt (KT): <strong>{s.checkerName}</strong></>
                  : <>Ghi nhận bởi <strong>{s.approverName}</strong></>}
              </div>
            )}
          </div>
        </div>
      ))}
    </>
  );
}

/* ── Mobile card ───────────────────────────────────────────────────────── */

export function SettlementMobileCard({
  s,
  focusId,
  onCheck,
  checkBusy,
  currentUserId,
}: {
  s: Settlement;
  focusId?: string;
  /** §3b — XÁC NHẬN HOÀN ỨNG cho kế toán (mobile card). */
  onCheck?: (s: Settlement) => void;
  checkBusy?: boolean;
  currentUserId?: number;
}) {
  const scope = summarizeSettlementExpenses(s.linkedExpenses);
  const plans = groupSettlementExpensesByTrip(s.linkedExpenses ?? []);
  const ktChecked = ktCheckedByAccountant(s);

  return (
    <article className="as-mcard" id={focusId}>
      <StatusStrip color={STATUS_COLORS[s.status]} />

      {/* Identity and review state */}
      <div className="as-mcard__top">
        <div className="as-mcard__identity">
          <span className="as-mcard__kind">
            <FileText size={14} aria-hidden="true" />
            Phiếu hoàn ứng
          </span>
          <Link to={`/settlements/${s.id}`} className="as-mcard__code">{s.code}</Link>
          <span className="as-mcard__name">
            {s.forwarderName || 'Chưa có tên giao nhận'}
          </span>
        </div>
        <span className="as-mcard__status">
          {/* SIL-1394 (UX-20) — the SAME warn-triad pill as the desktop row
              and the advances phone card: one pending treatment everywhere. */}
          <StatusPill variant={advanceSettlementStatusVariant(s.status)}>
            {settlementStatusLabel(s.status)}
          </StatusPill>
        </span>
      </div>

      {/* Decision amount */}
      <div className="as-mcard__amounts">
        <div className="as-mcard__amount-row">
          <span className="as-mcard__amount-label">Tổng chi phí</span>
          <span className="as-mcard__amount-value"><Money value={Number(s.totalExpenseAmount)} /></span>
        </div>
        {Number(s.refundAmount) > 0 && (
          <div className="as-mcard__refund">
            <span>Hoàn lại (cấn trừ)</span>
            <strong><Money value={Number(s.refundAmount)} /></strong>
          </div>
        )}
        {Number(s.refundAmount) < 0 && (
          // SIL-1420 — phiếu vượt ứng: same direction the report states,
          // 'Công ty trả — Nhân viên nhận' — never read as a staff return.
          <div className="as-mcard__refund as-mcard__refund--negative">
            <span>Công ty chi bù vượt ứng</span>
            <strong><Money value={Number(s.refundAmount)} /></strong>
          </div>
        )}
      </div>

      {/* Compact linked scope */}
      <div className="as-mcard__scope">
        <div className="as-mcard__scope-head">
          <span>Phạm vi quyết toán</span>
          <time dateTime={s.createdAt}>{formatDate(s.createdAt)}</time>
        </div>
        <div className="as-mcard__scope-grid">
          <div>
            <strong>{scope.expenseCount}</strong>
            <span>Khoản chi</span>
          </div>
          <div>
            <strong>{scope.tripCount}</strong>
            <span>Chuyến</span>
          </div>
          <div>
            <strong>{scope.containerCount}</strong>
            <span>Container</span>
          </div>
        </div>
      </div>

      {plans.length > 0 && (
        <div className="as-mcard__plans">
          <span className="as-mcard__plans-title">Kế hoạch vận chuyển</span>
          {plans.map(plan => (
            <div className="as-mcard__plan" key={plan.tripId}>
              <div className="as-mcard__plan-head">
                <Link to={`/trips/${plan.tripId}`}>{plan.tripCode || 'Chuyến chưa có mã'}</Link>
                <strong>{plan.containerCount} cont</strong>
              </div>
              <div className="as-mcard__plan-meta">
                {plan.departureDate ? formatDate(plan.departureDate) : 'Chưa có ngày'}
                {' · '}
                {plan.customerName || 'Chưa có khách hàng'}
                {' · '}
                {plan.routeName || 'Chưa có tuyến'}
              </div>
              <div className="as-mcard__plan-costs">
                {plan.expenseBreakdown.map(item => (
                  <span key={item.code}>{item.label}: <Money value={item.amount} /></span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* SIL-839 (QA fd0f7f14) — phiếu chỉ-quyết-toán-tạm ứng: the settled
          advance requests ARE the linked list, phones included. */}
      {plans.length === 0 && (s.linkedRequests?.length ?? 0) > 0 && (
        <div className="as-mcard__plans">
          <span className="as-mcard__plans-title">Tạm ứng đã quyết toán</span>
          {s.linkedRequests!.map(request => (
            <div className="as-mcard__plan" key={`req-${request.id}`}>
              <div className="as-mcard__plan-head">
                <strong>Tạm ứng {formatDate(request.createdAt)}</strong>
                <span><Money value={Number(request.allocatedAmount ?? request.amount)} /></span>
              </div>
              <div className="as-mcard__plan-meta">{request.reason}</div>
            </div>
          ))}
        </div>
      )}

      {/* Actions — direct-effect: view the voucher; reviewer names are
          historical audit records, not pending handoffs. §3b: kế toán's
          XÁC NHẬN HOÀN ỨNG rides the same card on phones. */}
      {onCheck && canCheckSettlement(s, currentUserId) && (
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={checkBusy}
          onClick={() => onCheck(s)}
        >
          {checkBusy ? 'Đang xác nhận…' : 'XÁC NHẬN HOÀN ỨNG'}
        </button>
      )}
      {(s.approverName || ktChecked) ? (
        <div className="as-mcard__reviewer">
          <span>{ktChecked ? 'Đã duyệt (KT)' : 'Ghi nhận bởi'}</span>
          <strong>{ktChecked ? s.checkerName : s.approverName}</strong>
        </div>
      ) : null}
    </article>
  );
}

/* ── Page ──────────────────────────────────────────────────────────────── */

export default function AdminAdvanceSettlementsPage({ embedded = false }: { embedded?: boolean }) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const [page, setPage] = useState(1);

  // §3b — XÁC NHẬN HOÀN ỨNG: kế toán's check stamp. One click, one POST;
  // a refusal (already checked / stale version) surfaces as text.
  const { user } = useAuth();
  const canReview = user?.role === 'ADMIN' || user?.role === 'ACCOUNTANT';
  // SIL-487 — lập phiếu hoàn ứng (nghiệp vụ chi hộ): cùng thẩm quyền duyệt —
  // MANAGER đọc được tab nhưng không lập phiếu.
  const [createOpen, setCreateOpen] = useState(false);
  const cache = useQueryClient();
  const [checkBusyId, setCheckBusyId] = useState<number | null>(null);
  const [checkError, setCheckError] = useState('');
  const checkSettlement = async (s: Settlement) => {
    if (checkBusyId !== null) return;
    setCheckBusyId(s.id);
    setCheckError('');
    try {
      await forwarderClient.checkAdvanceSettlement(s.id, s.version);
      // Scoped to the settlements prefix (review F10): an unfiltered
      // invalidateQueries() would drop the whole app's cache for one stamp.
      await cache.invalidateQueries({ queryKey: qk.adminForwarder.settlementsAll });
    } catch (cause) {
      setCheckError(cause instanceof Error ? cause.message : 'Không duyệt được phiếu hoàn ứng. Thử lại.');
    } finally {
      setCheckBusyId(null);
    }
  };

  // Server-side filtering + pagination. KPI/tab counts come from the full-set
  // aggregates in the response envelope — never a client-side slice of all rows.
  const { data, isLoading } = useAdminSettlements({
    status: statusFilterParam(statusFilter),
    page,
    limit: AS_PAGE_SIZE,
  });
  const { data: balancesData } = useAdminAdvanceBalances();
  const { rootRef } = usePageAnimations({ ready: !isLoading });

  const settlements: Settlement[] = useMemo(
    () => (data?.items ?? []) as Settlement[],
    [data],
  );
  /* ── Focus deep-link: scroll to item from ?focus=<id> ──────────────── */
  // Called for its side effect (scrolling to the focused item); return value unused.
  useFocusDeepLink('as');

  const statusCounts = data?.statusCounts ?? {};
  const statusAmounts = data?.statusAmounts ?? {};
  const totalPages = data?.totalPages ?? 1;
  const effectivePage = Math.min(page, totalPages);

  const applyFilter = (next: StatusFilter) => {
    setStatusFilter(next);
    setPage(1);
  };

  /* ── Tab counts (full-set, from server aggregates) ────────────────────── */
  const tabCounts = useMemo<Record<string, number>>(() => {
    const fullTotal = Object.values(statusCounts).reduce((sum, n) => sum + n, 0);
    return {
      '': fullTotal,
      [AdvanceSettlementStatus.DRAFT]: statusCounts[AdvanceSettlementStatus.DRAFT] ?? 0,
      [AdvanceSettlementStatus.RECORDED]: statusCounts[AdvanceSettlementStatus.RECORDED] ?? 0,
      [AdvanceSettlementStatus.REVERSED]: statusCounts[AdvanceSettlementStatus.REVERSED] ?? 0,
      [AdvanceSettlementStatus.VOIDED]: statusCounts[AdvanceSettlementStatus.VOIDED] ?? 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  /* ── Render ──────────────────────────────────────────────────────────── */
  return (
    <div ref={rootRef} className="as-page">
      {!embedded && (
        <PageHeader
          title="Tạm ứng & hoàn ứng"
          description="Kiểm tra và xử lý phiếu hoàn ứng của giao nhận theo thẩm quyền."
        />
      )}

      {/* ── KPI strip ─────────────────────────────────────────────────── */}
      <div className="as-kpi-row">
        <AsKPI
          label="Đã ghi nhận"
          value={statusCounts[AdvanceSettlementStatus.RECORDED] ?? 0}
          meta={`${formatNumber(statusAmounts[AdvanceSettlementStatus.RECORDED] ?? 0)} ₫`}
          variant="success"
          active={statusFilter === AdvanceSettlementStatus.RECORDED}
          onClick={() => applyFilter(statusFilter === AdvanceSettlementStatus.RECORDED ? '' : AdvanceSettlementStatus.RECORDED)}
        />
        <AsKPI
          label="Tồn tạm ứng"
          value={balancesData?.items.length ?? 0}
          meta={`${formatNumber(balancesData ? Number(balancesData.totalOutstanding) : 0)} ₫`}
          variant="warn"
          hasItems={(balancesData?.items.length ?? 0) > 0}
        />
      </div>

      {/* ── Card wrapper ──────────────────────────────────────────────── */}
      <div className="as-panel">
        {/* Card 20260927_152 — one shared bar replaces the desktop toolbar +
            the phone-only status select (one implementation per datum); the
            full-set tab counts ride the quick-filter slot. */}
        <FilterBar
          quickFiltersLabel="Lọc theo trạng thái"
          quickFilters={TABS.map((tab) => (
            <FilterPill
              key={tab.key}
              active={statusFilter === tab.key}
              onClick={() => applyFilter(tab.key)}
              count={tabCounts[tab.key]}
            >
              {tab.label}
            </FilterPill>
          ))}
          // SIL-487 — nút "Lập phiếu hoàn ứng" theo mockup PRD PhanHeKeToan
          // (ảnh 8/9): filter + nút cùng hàng, phía kế toán.
          actions={canReview ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => setCreateOpen(true)}
            >
              <Plus size={14} aria-hidden="true" /> Lập phiếu hoàn ứng
            </button>
          ) : undefined}
        />

        {isLoading ? (
          <div className="as-loading">
            <Loader2 size={24} className="spin" style={{ color: 'var(--ink-3)' }} />
          </div>
        ) : settlements.length === 0 ? (
          <div className="as-empty">
            <FileText size={40} style={{ color: 'var(--ink-4)', marginBottom: 8 }} />
            <div className="as-empty-text">Không có phiếu hoàn ứng nào</div>
            <div className="as-empty-hint">Giao nhận có thể lập phiếu thanh toán từ ứng dụng</div>
          </div>
        ) : (
          <>
            {/* Desktop ledger: sticky head pins against the .app-body
                scrollport — no internal scroll region, the page scrolls. */}
            <div
              className="as-ledger-scroll"
              role="region"
              aria-label="Danh sách phiếu hoàn ứng"
              tabIndex={0}
            >
              <div className="as-ledger ops-table">
                <div className="as-grid-head">
                  <div>Ngày / Khách hàng</div>
                  <div>Kế hoạch / Phiếu</div>
                  <div className="col-center">Số cont</div>
                  <div>Tuyến đường</div>
                  <div>Chi phí theo hạng mục</div>
                  <div className="col-right">Tổng chi</div>
                  <div>Trạng thái</div>
                  <div className="col-right">Thao tác</div>
                </div>

                <div>
                  {settlements.map((s) => (
                    <SettlementGridRow
                      key={s.id}
                      s={s}
                      focusId={`as-${s.id}`}
                      onCheck={canReview ? checkSettlement : undefined}
                      checkBusy={checkBusyId === s.id}
                      currentUserId={user?.userId}
                    />
                  ))}
                </div>
              </div>
            </div>

            {checkError && <p role="alert" className="as-check-error">{checkError}</p>}

            {/* Mobile: stacked cards */}
            <div className="as-cards">
              {settlements.map((s) => (
                <SettlementMobileCard
                  key={s.id}
                  s={s}
                  focusId={`as-${s.id}`}
                  onCheck={canReview ? checkSettlement : undefined}
                  checkBusy={checkBusyId === s.id}
                  currentUserId={user?.userId}
                />
              ))}
            </div>
          </>
        )}
      </div>

      {/* Footer: server-side pagination */}
      {settlements.length > 0 && (
        <Pagination
          page={effectivePage}
          totalPages={totalPages}
          totalItems={data?.total ?? 0}
          pageSize={data?.limit ?? AS_PAGE_SIZE}
          onChange={setPage}
        />
      )}

      {/* SIL-487 — lập phiếu hoàn ứng cho nhân viên (nghiệp vụ chi hộ). */}
      {canReview && (
        <AdminAdvanceSettlementCreateDialog open={createOpen} onClose={() => setCreateOpen(false)} />
      )}
    </div>
  );
}
