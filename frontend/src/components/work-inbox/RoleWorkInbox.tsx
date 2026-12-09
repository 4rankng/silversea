import { qk } from '../../api/keys';
import { randomId } from "../../lib/random-id";
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import {
  PORTAL,
  type CustomerWorkInboxItem,
  type DriverWorkInboxItem,
  type OperationsWorkInboxItem,
  type WorkInboxItemBase,
  type WorkInboxResponseOf,
} from '@tingting/shared';
import { api, ApiError } from '../../lib/api';
import { buildIdempotencyKey } from '../../lib/idempotency';
import { SHIPMENT_VERSION_CONFLICT_MESSAGE } from '../../lib/version-conflict-messages';
import { formatNumber, formatDateTimeShort } from '../../lib/format';
import { forwarderClient } from '../../api/forwarderClient';
import { Tabs } from '../../design-system';
import { PageHeader } from '../UI';
import { SortHeader } from '../shared/SortHeader';
import { nextTableSort, readTableSort, type TableSortState } from '../../lib/table-sort';

import { withCustomerScope } from '../../pages/portal/CustomerPortalScope';
import { RoleWorkInboxGateCell } from './RoleWorkInboxGateCell';
import './RoleWorkInbox.css';

type Role = 'operations' | 'driver' | 'customer';
type RoleItem = OperationsWorkInboxItem | DriverWorkInboxItem | CustomerWorkInboxItem;
type InboxData = WorkInboxResponseOf<RoleItem>;

const labels: Record<Role, readonly [string, string, string]> = {
  operations: ['Cần làm', 'Đang chờ', 'Hoàn tất'],
  driver: ['Cần làm', 'Đang chờ', 'Hoàn tất'],
  customer: ['Cần xác nhận', 'Đang xử lý', 'Hoàn tất'], // neutral active-work bucket — "Đang vận chuyển" overstated assigned-not-departed lots
};
const states = ['ACTION', 'WAITING', 'DONE'] as const;
const countKeys = ['action', 'waiting', 'done'] as const;
// Tone rides each queue's meaning (operator reference 2026-09-27): amber for
// work waiting on us, teal for a neutral wait on others, green for done.
const countTones = ['warning', 'info', 'accent'] as const;
const STALE_AFTER_MS = 5 * 60 * 1000;

type Props = {
  role: Role;
  title: string;
  description: string;
  customerId?: number | null;
  scopeReady?: boolean;
};

function endpointFor(role: Role, customerId: number | null | undefined, state: typeof states[number], page: number, search: string, sort: TableSortState | null) {
  const params = new URLSearchParams({ view: state, page: String(page), limit: '100' });
  if (search.trim()) params.set('search', search.trim());
  if (sort) {
    params.set('sortBy', sort.by);
    params.set('sortDir', sort.dir);
  }
  const query = params.toString();
  if (role === 'operations') return `/forwarder/me/work-inbox?${query}`;
  if (role === 'driver') return `/driver/me/work-inbox?${query}`;
  return withCustomerScope(`/portal/work-inbox?${query}`, customerId ?? null);
}

// SIL-998 — the row's status badge is the board's per-item notice, so it
// must speak the surface's own language. The shared ops verbs ('Cần xử lý' /
// 'Đang chờ') read as a dispatch instruction on the customer's shipment
// board the moment their item moves into the action queue; the customer
// surface's queues are 'Cần xác nhận' / 'Đang xử lý' and the badge now
// agrees with them. Ops and driver rows keep the processing verbs.
function statusLabel(item: WorkInboxItemBase, role: Role) {
  if (item.state === 'ACTION') return role === 'customer' ? 'Cần xác nhận' : 'Cần xử lý';
  if (item.state === 'WAITING') return role === 'customer' ? 'Đang xử lý' : 'Đang chờ';
  return 'Hoàn tất';
}

// Cross-branch workflow gate per P0-W5. Each row shows the parallel O2C
// branches that gate the next action, so the role doesn't have to drill in
// to learn whether they're waiting on someone else. Two branches:
//   - "Đã phân xe" — dispatcher has assigned plates to every container
//   - "Đã đổi lệnh" — ops has collected the paper order from the customer
// Customer-facing rows don't need this gate; the customer's state is
// "Đang xử lý / Hoàn tất" and the driver-facing row only needs to show
// the gate that blocks *them* (Đã đổi lệnh = ops handoff).
// (Gate derivation + cell rendering: RoleWorkInboxGateCell.tsx)

function subtitleFor(item: RoleItem, role: Role) {
  if (role !== 'operations' || !item.subtitle) return item.subtitle;
  const operation = item as OperationsWorkInboxItem;
  const repeated = new Set([operation.containerSummary, operation.driverName, operation.truckPlate, 'Chưa có container', 'Chưa phân tài xế']);
  return item.subtitle.split(' · ').filter(part => !repeated.has(part)).join(' · ');
}

function factsFor(item: RoleItem, role: Role): Array<{ label: string; value: string }> {
  if (role === 'operations') {
    const value = item as OperationsWorkInboxItem;
    return [
      { label: 'Container', value: value.containerSummary || 'Chưa có' },
      { label: 'Tài xế', value: value.driverName || 'Chưa phân' },
      { label: 'Xe', value: value.truckPlate || 'Chưa phân' },
      { label: 'Lệnh giấy', value: value.paperOrderState === 'COMPLETED' ? 'Đã bàn giao' : value.paperOrderState === 'IN_PROGRESS' ? 'Sẵn sàng bàn giao' : 'Chưa đổi lệnh xong' },
      { label: 'Chi phí / chứng từ', value: value.expenseEvidenceComplete ? 'Đủ' : 'Còn thiếu' },
    ];
  }
  if (role === 'driver') {
    const value = item as DriverWorkInboxItem;
    return [
      { label: 'Lô hàng', value: value.title },
      { label: 'Container', value: value.containerSummary || 'Không áp dụng' },
      { label: 'Điểm đi', value: value.origin || 'Chưa cập nhật' },
      { label: 'Điểm đến', value: value.destination || 'Chưa cập nhật' },
      { label: 'Liên hệ', value: [value.contactName, value.contactPhone].filter(Boolean).join(' · ') || 'Chưa cập nhật' },
      { label: 'POD', value: value.podState === 'ACCEPTED' ? 'Khách đã xác nhận' : value.podState === 'SUBMITTED' ? 'Đã lưu' : value.podState === 'REJECTED' ? 'Cần bổ sung' : value.podState === 'DRAFT' ? 'Bản nháp' : 'Chưa nộp' },
    ];
  }
  const value = item as CustomerWorkInboxItem;
  const response = value.deliveryResponse ?? null;
  return [
    { label: 'Container', value: value.containerSummary || 'Không áp dụng' },
    { label: 'Nguồn trạng thái', value: value.deliveryTruth === 'DRIVER_REPORTED' ? 'Tài xế báo đã giao' : value.deliveryTruth === 'POD_ACCEPTED' ? 'Khách đã xác nhận POD' : value.deliveryTruth === 'PUBLISHED_DELIVERY' ? 'Đã giao hàng (xuất bản từ điều vận)' : value.deliveryTruth === 'CUSTOMER_CONFIRMED' ? 'Khách đã xác nhận nhận hàng' : value.deliveryTruth === 'IN_TRANSIT' ? 'Đang vận chuyển' : 'Chưa có báo cáo giao hàng' },
    ...(response?.decision === 'DISPUTED' ? [
      { label: 'Phản hồi giao hàng', value: 'Đã báo sai lệch' },
      { label: 'Lý do sai lệch', value: response.reason || '—' },
      { label: 'Trạng thái xử lý', value: 'Chờ Quản lý xem xét' },
    ] : response?.decision === 'CONFIRMED' ? [
      { label: 'Phản hồi giao hàng', value: 'Đã xác nhận nhận hàng' },
    ] : []),
  ];
}

export function RoleWorkInbox({ role, title, description, customerId, scopeReady = true }: Props) {
  const navigate = useNavigate();
  const [data, setData] = useState<InboxData | null>(null);
  // Queue + page restore (QA-043): the selected queue and page serialize into
  // the URL so a detail's "back to list" link can return the customer to the
  // exact queue they left, and the `row` param focuses the originating record.
  const [searchParams, setSearchParams] = useSearchParams();
  const paramTab = Number(searchParams.get('tab'));
  const [active, setActive] = useState(() => (Number.isInteger(paramTab) && paramTab > 0 ? paramTab : 0));
  const paramPage = Number(searchParams.get('page'));
  const [page, setPage] = useState(() => (Number.isInteger(paramPage) && paramPage > 0 ? paramPage : 1));
  const focusRowKey = searchParams.get('row');
  // QA2-004 (re-filed 2026-10-14): the queue table sorts by order code /
  // status / date. State serializes into the URL (sort + dir) like tab and
  // page so a detail's back link restores the exact ordering; the toggle is
  // the shared UsersPage contract (asc on fresh column, flip on re-click,
  // never back to unsorted — the server default order covers that).
  const [sort, setSort] = useState<TableSortState | null>(() => readTableSort(searchParams.get('sort'), searchParams.get('dir')));
  // Owner ruling 2026-10-12 (QA2-004): a server-side text search box on the
  // OPS queue only. The backend already filters title (Bill/Booking) and
  // subtitle (container · customer · driver/plate) on the `search` param —
  // this is purely the missing entry point. Debounce + page reset, house idiom.
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  // Card t_f21689bd (UI43 class): only a search value that differs from the
  // applied one schedules the debounced page reset. The mount-time tick used
  // to fire setPage(1) unconditionally 350ms in, clobbering a URL-restored
  // page while scope hydration was still settling.
  const trimmedSearch = searchInput.trim();
  useEffect(() => {
    if (trimmedSearch === search) return;
    const timer = setTimeout(() => {
      setSearch(trimmedSearch);
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [trimmedSearch, search]);
  const [loading, setLoading] = useState(true);
  const [refreshError, setRefreshError] = useState(false);
  const [respondingItemId, setRespondingItemId] = useState<string | null>(null);
  const [disputeItemId, setDisputeItemId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [responseMessage, setResponseMessage] = useState<{ kind: 'success' | 'error' | 'conflict'; text: string } | null>(null);
  const responseKeys = useRef(new Map<string, string>());
  const latestLoadRequest = useRef(0);
  const endpoint = endpointFor(role, customerId, states[active], page, role === 'operations' ? search : '', sort);

  const queryClient = useQueryClient();

  const load = useCallback(async (mode: 'initial' | 'refresh' = 'refresh') => {
    if (role === 'customer' && !scopeReady) return;
    const requestId = latestLoadRequest.current + 1;
    latestLoadRequest.current = requestId;
    if (mode === 'initial') setLoading(true);
    setRefreshError(false);
    try {
      const nextData = await api.get<InboxData>(endpoint);
      if (requestId !== latestLoadRequest.current) return;
      setData(nextData);
    } catch {
      if (requestId !== latestLoadRequest.current) return;
      setRefreshError(true);
    } finally {
      if (requestId === latestLoadRequest.current) setLoading(false);
    }
  }, [endpoint, role, scopeReady]);

  useEffect(() => {
    setData(null);
    setResponseMessage(null);
    void load('initial');
  }, [load]);

  // The first ready scope hydrates the URL-restored queue. Only a later
  // resolved identity change resets it; a scope retry retains the last identity.
  const scopeKey = `${customerId ?? ''}:${role}`;
  const prevScopeRef = useRef<string | null>(scopeReady ? scopeKey : null);
  useEffect(() => {
    if (!scopeReady) return;
    if (prevScopeRef.current === null) {
      prevScopeRef.current = scopeKey;
      return;
    }
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    setActive(0);
    setPage(1);
    setSort(null);
  }, [scopeKey, scopeReady]);

  // Mirror queue/page/sort into the URL (replace — no history spam) so the
  // detail page's return link can rebuild the exact list context. The
  // one-shot `row` param is managed by the focus effect below.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (active > 0) params.set('tab', String(active)); else params.delete('tab');
    if (page > 1) params.set('page', String(page)); else params.delete('page');
    if (sort) {
      params.set('sort', sort.by);
      params.set('dir', sort.dir);
    } else {
      params.delete('sort');
      params.delete('dir');
    }
    setSearchParams(params, { replace: true });
  }, [active, page, sort, setSearchParams]);

  // After data lands, focus the originating record once, then consume the
  // row param so refreshes don't re-steal focus.
  useEffect(() => {
    if (!data || !focusRowKey) return;
    const el = document.querySelector(`[data-row-key="${focusRowKey}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      (el as HTMLElement).focus?.();
    }
    const params = new URLSearchParams(window.location.search);
    params.delete('row');
    setSearchParams(params, { replace: true });
  }, [data, focusRowKey, setSearchParams]);



  const items = data?.items ?? [];
  const stale = data ? Date.now() - new Date(data.asOf).getTime() > STALE_AFTER_MS : false;
  const panelId = `role-inbox-panel-${role}`;

  const selectTab = (index: number) => {
    setActive(index);
    setPage(1);
  };

  // QA2-004: the shared table-sort toggle; page resets so the requested
  // order applies from the first row (server sorts pre-pagination).
  const handleSortChange = (key: string) => {
    setSort((current) => nextTableSort(current, key));
    setPage(1);
  };

/** The three data columns QA2-004 names (order code / status / date) map to
 *  the backend WORK_INBOX_SORT_KEYS whitelist; the owner route reuses it. */
const sortable = (label: string, key: 'title' | 'state' | 'freshness') => (
  <SortHeader label={label} sortKey={key} sort={sort} onSortChange={handleSortChange} />
);

  // Queue group — the shared boxed Tabs primitive (operator ruling
  // 2026-09-27). Ids are the queue index so the URL/state contract is intact;
  // the primitive owns roving focus and arrow-key navigation.
  const queueTabs = labels[role].map((label, index) => ({
    id: String(index),
    label,
    count: data?.counts?.[countKeys[index]] ?? 0,
    countTone: countTones[index],
  }));

  const sendOrderExchange = async (item: OperationsWorkInboxItem) => {
    if (item.orderExchangeState === 'COMPLETED') return;
    const action = item.orderExchangeState === 'PENDING' ? 'start' : 'complete';
    const idempotencyKey = buildIdempotencyKey('forwarder', 'order-exchange', item.shipmentId, action, 'version', item.shipmentVersion);
    setRespondingItemId(item.id);
    setResponseMessage(null);
    try {
      if (action === 'start') {
        await forwarderClient.startOrderExchange(item.shipmentId, item.shipmentVersion, idempotencyKey);
      } else {
        await forwarderClient.completeOrderExchange(item.shipmentId, item.shipmentVersion, idempotencyKey);
      }
      setResponseMessage({ kind: 'success', text: action === 'start' ? 'Máy chủ đã xác nhận bắt đầu đổi lệnh.' : 'Máy chủ đã xác nhận hoàn tất đổi lệnh.' });
      if (action === 'complete' && item.tripId != null) {
        await queryClient.invalidateQueries({ queryKey: qk.forwarder.tripDetail(item.tripId) });
        await queryClient.invalidateQueries({ queryKey: qk.forwarder.tripsAll });
      }
      await load();
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.status === 428)) {
        setResponseMessage({ kind: 'conflict', text: error.message ?? SHIPMENT_VERSION_CONFLICT_MESSAGE });
      } else if (error instanceof ApiError) {
        setResponseMessage({ kind: 'error', text: error.message ?? 'Máy chủ từ chối lệnh.' });
      } else {
        setResponseMessage({ kind: 'error', text: 'Mất kết nối. Vui lòng thử lại.' });
      }
    } finally {
      setRespondingItemId(null);
    }
  };

  const sendCustomerResponse = async (item: CustomerWorkInboxItem, decision: 'CONFIRMED' | 'DISPUTED') => {
    if (respondingItemId != null || !item.deliveryEventId || !item.deliveryEventVersion) return;
    const reason = decision === 'DISPUTED' ? disputeReason.trim() : undefined;
    if (decision === 'DISPUTED' && !reason) {
      setResponseMessage({ kind: 'error', text: 'Vui lòng nêu lý do sai lệch.' });
      return;
    }
    const keyName = `${item.deliveryEventId}:${item.deliveryEventVersion}:${decision}:${reason ?? ""}`;
    let idempotencyKey = responseKeys.current.get(keyName);
    if (!idempotencyKey) {
      idempotencyKey = randomId();
      responseKeys.current.set(keyName, idempotencyKey);
    }
    setRespondingItemId(item.id);
    setResponseMessage(null);
    try {
      await api.post(
        withCustomerScope(PORTAL.DELIVERY_RESPONSE(item.shipmentId, item.deliveryEventId), customerId ?? null),
        { expectedVersion: item.deliveryEventVersion, decision, reason },
        { idempotencyKey },
      );
      responseKeys.current.delete(keyName);
      setDisputeItemId(null);
      setDisputeReason('');
      setResponseMessage({ kind: 'success', text: decision === 'CONFIRMED' ? 'Đã ghi nhận xác nhận nhận hàng.' : 'Đã ghi nhận báo cáo sai lệch.' });
      await load();
    } catch (error) {
      // 409 refusals name the exact case (stale version, superseded event,
      // already answered) — surface the reason verbatim whatever shape the
      // rejection arrives in (ApiError, plain {status, message}); the fixed
      // line is only the message-less case.
      const status = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : null;
      const reason = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message.trim() : '';
      if (status === 409) {
        setResponseMessage({ kind: 'conflict', text: reason || 'Phản hồi đang xung đột với phiên bản mới. Dữ liệu nháp vẫn được giữ; hãy tải lại trước khi gửi.' });
      } else {
        setResponseMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Không thể gửi phản hồi.' });
      }
    } finally {
      setRespondingItemId(null);
    }
  };

  return (
    <main className={`role-work-inbox role-work-inbox--${role}`}>
      <header className="role-work-inbox__header">
        <PageHeader title={title} action={<button className="role-work-inbox__refresh" type="button" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={15} aria-hidden="true" /> Làm mới
        </button>} />
        <p>{description}</p>
        {role === 'operations' && (
          <input
            className="input role-work-inbox__search"
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Tìm lệnh / Booking / Cont / khách hàng…"
            aria-label="Tìm trong Lệnh giao nhận"
          />
        )}
      </header>


      {refreshError && data && (
        <div className="role-work-inbox__notice is-warning" role="alert">
          <AlertTriangle size={16} aria-hidden="true" /> Không thể làm mới; đang hiển thị dữ liệu gần nhất.
        </div>
      )}
      {stale && (
        <div className="role-work-inbox__notice is-warning" role="status">
          <Clock3 size={16} aria-hidden="true" /> Dữ liệu đã cũ. Hãy làm mới trước khi xử lý.
        </div>
      )}
      {responseMessage && !(disputeItemId && responseMessage.kind !== 'success') && (
        <div className={`role-work-inbox__notice is-${responseMessage.kind}`} role={responseMessage.kind === 'success' ? 'status' : 'alert'}>
          {responseMessage.kind === 'success' ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
          {responseMessage.text}
        </div>
      )}

      <Tabs
        className="role-work-inbox__tabs"
        variant="boxed"
        tabs={queueTabs}
        value={String(active)}
        onChange={(id) => selectTab(Number(id))}
        ariaLabel="Trạng thái công việc"
        panelId={panelId}
      />

      <section id={panelId} role="tabpanel" aria-label={labels[role][active]}>
        {loading && !data ? (
          <div className="role-work-inbox__state" role="status"><Loader2 className="spin" /> Đang tải công việc…</div>
        ) : refreshError && !data ? (
          <div className="role-work-inbox__state is-error" role="alert">
            <AlertTriangle /> Không thể tải công việc.
            <button type="button" onClick={() => void load('initial')}><RefreshCw size={15} /> Thử lại</button>
          </div>
        ) : items.length === 0 ? (
          <div className="role-work-inbox__state"><CheckCircle2 /> Không có việc trong nhóm này.</div>
        ) : (
          <div className="role-work-inbox__table-wrap">
            <table className="role-work-inbox__table">
              <thead>
                {/* O2C milestone column: customers never see the gates, so the blank column drops for them. */}
                <tr>
                  {sortable('Công việc', 'title')}
                  <th>Thông tin cần biết</th>
                  {role !== 'customer' && <th>Mốc nghiệp vụ</th>}
                  {sortable('Trạng thái', 'state')}
                  <th>Trở ngại</th>
                  {sortable('Cập nhật', 'freshness')}
                  <th><span className="sr-only">Hành động</span></th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const customerItem = role === 'customer' ? item as CustomerWorkInboxItem : null;
                  const operationsItem = role === 'operations' ? item as OperationsWorkInboxItem : null;
                  const customerAction = Boolean(customerItem?.deliveryResponseRequired && customerItem.deliveryEventId && customerItem.deliveryEventVersion);
                  const orderExchangeAction = Boolean(operationsItem && operationsItem.orderExchangeState !== 'COMPLETED');
                  const rowTarget = item.nextAction?.targetRoute ?? item.targetRoute;
                  // Customer detail round-trips carry the queue/page/row so
                  // "Danh sách lô hàng" can restore the exact list context.
                  const withOrigin = (route: string) => {
                    if (role !== 'customer') return route;
                    const joiner = route.includes('?') ? '&' : '?';
                    return `${route}${joiner}tab=${active}&page=${page}&row=${encodeURIComponent(item.id)}`;
                  };
                  const handleRowActivate = (event: React.MouseEvent<HTMLTableRowElement> | React.KeyboardEvent<HTMLTableRowElement>) => {
                    // Don't navigate when the user clicked an inner button/link/textarea —
                    // those have their own handlers and must take precedence.
                    const target = event.target as HTMLElement;
                    if (target.closest('a, button, textarea, input, label')) return;
                    navigate(withOrigin(rowTarget));
                  };
                  return (
                    <Fragment key={item.id}>
                    <tr
                      data-row-key={item.id}
                      className={item.priority >= 80 ? 'is-priority' : ''}
                      role="link"
                      tabIndex={0}
                      aria-label={`Mở hồ sơ ${item.title}`}
                      onClick={handleRowActivate}
                      onKeyDown={(event) => {
                        // Mirror the pointer guard above: keys inside form
                        // controls (e.g. Enter in the dispute-reason
                        // textarea) must not activate the row.
                        if ((event.target as HTMLElement).closest('a, button, textarea, input, select, label')) return;
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          handleRowActivate(event);
                        }
                      }}
                    >
                      <td data-label="Công việc">
                        <strong className="role-work-inbox__identity">{item.title}</strong>
                        {subtitleFor(item, role) && <span className="role-work-inbox__subtitle">{subtitleFor(item, role)}</span>}
                      </td>
                      <td data-label="Thông tin">
                        <dl className="role-work-inbox__facts">
                          {factsFor(item, role).map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
                        </dl>
                      </td>
                      <RoleWorkInboxGateCell item={item} role={role} />
                      <td data-label="Trạng thái"><span className={`role-work-inbox__badge is-${item.state.toLowerCase()}`}>{statusLabel(item, role)}</span></td>
                      <td data-label="Trở ngại" className={item.blockers.length === 0 && item.advisories.length === 0 ? 'role-work-inbox__cell--empty' : undefined}>
                        {item.blockers.length > 0 ? <span className="role-work-inbox__blocker">{item.blockers[0].label}<small>Chủ trì: {item.blockers[0].ownerLabel}</small></span>
                          : item.advisories.length > 0 ? <span className="role-work-inbox__advisory">{item.advisories[0].label}</span>
                            : <span className="role-work-inbox__muted">Không có</span>}
                      </td>
                      <td data-label="Cập nhật"><time dateTime={item.freshnessAt}>{formatDateTimeShort(item.freshnessAt)}</time></td>
                      <td data-label="Hành động" className="role-work-inbox__action">
                        {orderExchangeAction && operationsItem ? (
                          <button type="button" className="role-work-inbox__button is-primary" disabled={respondingItemId === item.id} onClick={() => void sendOrderExchange(operationsItem)}>{operationsItem.orderExchangeState === 'PENDING' ? 'Bắt đầu đổi lệnh' : 'Xác nhận đã đổi lệnh'}</button>
                        ) : customerAction && customerItem ? (
                          <div className="role-work-inbox__customer-actions">
                            <button type="button" className="role-work-inbox__button is-primary" disabled={respondingItemId === item.id} onClick={() => void sendCustomerResponse(customerItem, 'CONFIRMED')}>Xác nhận đã nhận hàng</button>
                            <button type="button" className="role-work-inbox__button" disabled={respondingItemId != null} onClick={() => { setDisputeItemId(item.id); setDisputeReason(''); setResponseMessage(null); }}>Báo sai lệch</button>
                          </div>
                        ) : item.nextAction ? (
                          <Link className="role-work-inbox__button" to={item.nextAction.targetRoute}>{item.nextAction.label}</Link>
                        ) : <Link className="role-work-inbox__detail-link" to={withOrigin(item.targetRoute)}>Xem hồ sơ</Link>}
                      </td>
                    </tr>
                    {disputeItemId === item.id && customerItem && (
                      <tr className="role-work-inbox__dispute-row">
                        <td colSpan={role === 'customer' ? 6 : 7}>
                          <div className="role-work-inbox__dispute">
                            <label htmlFor={`dispute-${item.id}`}>Lý do sai lệch</label>
                            <textarea id={`dispute-${item.id}`} value={disputeReason} disabled={respondingItemId != null} aria-describedby={responseMessage && responseMessage.kind !== 'success' ? `dispute-error-${item.id}` : undefined} onChange={(event) => setDisputeReason(event.target.value)} maxLength={1000} autoFocus />
                            {responseMessage && responseMessage.kind !== 'success' && <p role="alert" id={`dispute-error-${item.id}`} className="role-work-inbox__notice is-error">{responseMessage.text}</p>}
                            <div><button type="button" className="role-work-inbox__button is-danger" disabled={respondingItemId === item.id} onClick={() => void sendCustomerResponse(customerItem, 'DISPUTED')}>Gửi báo sai lệch</button><button type="button" className="role-work-inbox__button" disabled={respondingItemId != null} onClick={() => setDisputeItemId(null)}>Hủy</button></div>
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && data.totalPages > 1 && (
          <nav className="role-work-inbox__pagination" aria-label="Phân trang công việc">
            <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}>Trang trước</button>
            <span>Trang {formatNumber(data.page)} / {formatNumber(data.totalPages)} · {formatNumber(data.total)} việc</span>
            <button type="button" disabled={page >= data.totalPages || loading} onClick={() => setPage((value) => value + 1)}>Trang sau</button>
          </nav>
        )}
      </section>
    </main>
  );
}
