import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { Pin, PinOff, Plus } from 'lucide-react';
import { useOpsOrders, useToggleShipmentPin, opsKeys } from '../hooks/useOpsQueries';
import type { OpsOrderItem } from '../api/opsClient';
import { StatusText } from '../components/shared/StatusText';
import { OpsExpenseFormModal } from '../features/ops/OpsExpenseFormModal';
import { shipmentStatusText, opsBillReference } from '../features/ops/opsStatus';
import './OpsOrdersPage.css';
import { OpsQueryFeedback } from '../features/ops/OpsQueryFeedback';
import { BufferedUuiDateInput, FilterBar } from '../design-system';
import { formatDate } from '../lib/format';
import { MISSING_CONTAINER_NUMBER_LABEL } from '../lib/shipment-operations';
import { useToast } from '../components/shared/Toast';
import { toastActionError } from '../lib/api/action-error';
import { restoreFocusTo } from '../lib/focusRestore';
import { routes } from '../lib/routes';

/**
 * Kế hoạch làm hàng (OpsVanHanh §3): toàn bộ lô của công ty — mặc định xuyên
 * ngày (SIL-843, KH 15/11); chọn "Ngày giao dự kiến" để thu hẹp một ngày,
 * từ khóa tìm kiếm luôn tra cứu xuyên ngày. Ghim cá nhân nổi trên đầu, khai
 * chi phí ngay trong ngữ cảnh lô.
 *
 * SIL-1222: từ danh sách phải mở được chi tiết lô — Bill/Booking là link
 * thật (bàn phím được, hover hiện URL, mở tab mới) và thân dòng cũng mở.
 * Control của chính dòng (ghim, [Khai chi phí]) giữ hành vi riêng — pattern
 * nhà của MasterPlanGrid (FB-014).
 */

/** SIL-1222: click vào control của dòng KHÔNG mở chi tiết — chỉ thân dòng
 *  mới mở. Selector đọc từ pattern nhà MasterPlanGrid (FB-014). */
const ROW_CLICK_CONTROL_SELECTOR = [
  'button',
  'a',
  'input',
  'select',
  'textarea',
  '[role="button"]',
].join(', ');

/** SIL-1376 (UX-12) — the container cell stays ONE compact line ("5 cont")
 *  and keeps every full ID reachable behind a disclosure (read/copy each ID
 *  with pointer or keyboard). The old inline "5 · id, id, …" wrap was the
 *  330px-card / 111px-row source. A single-cont lot prints its ID outright —
 *  one ID needs no expansion. */
function OpsContainerDisclosure({ count, numbers }: { count: number; numbers: string[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <span className="ops-cont-set">
      <button
        type="button"
        className="ops-cont-set__toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >{count} cont</button>
      <ul id={listId} className="ops-cont-set__list" hidden={!open}>
        {numbers.map((number) => <li key={number}>{number}</li>)}
      </ul>
    </span>
  );
}

export default function OpsOrdersPage() {
  const [date, setDate] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [expenseFor, setExpenseFor] = useState<OpsOrderItem | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const { data, isLoading, isError, refetch } = useOpsOrders(date, search || undefined);
  const togglePin = useToggleShipmentPin();
  const { toast } = useToast();
  const navigate = useNavigate();
  const pinSavingRef = useRef(false);
  const [pendingPinId, setPendingPinId] = useState<number | null>(null);
  const queryClient = useQueryClient();
  // SIL-575: ref-map keyed by order id so focus can follow the toggled button
  // across the optimistic re-sort.
  const pinButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const pinFocusOrderIdRef = useRef<number | null>(null);

  const items = useMemo(() => data?.items ?? [], [data]);
  // SIL-843 — debounce đã trim; có từ khóa ⇒ danh sách là kết quả xuyên ngày.
  const searching = search.length > 0;

  // SIL-575: the optimistic re-sort moves the toggled button's DOM node and
  // drops keyboard focus to <body> (the old `disabled` pass blurred it
  // mid-flight too). Restore focus to the same order's button once the toggle
  // settles — but never steal focus the user moved elsewhere.
  useEffect(() => {
    const orderId = pinFocusOrderIdRef.current;
    if (orderId == null || pendingPinId != null) return;
    const button = pinButtonRefs.current.get(orderId);
    const active = document.activeElement;
    const focusLost = !active || active === document.body;
    if (button?.isConnected && focusLost) {
      restoreFocusTo(button);
      pinFocusOrderIdRef.current = null;
    } else if (button?.isConnected || !focusLost) {
      // focus survived the re-sort, or the user moved on — leave it alone
      pinFocusOrderIdRef.current = null;
    }
  }, [items, pendingPinId]);

  /** Optimistic pin: flip + float the row to the top immediately; the server
   * refetch on settle reconciles (PRD §3.2). */
  async function handleTogglePin(order: OpsOrderItem) {
    if (pinSavingRef.current) return;
    pinSavingRef.current = true;
    pinFocusOrderIdRef.current = order.id;
    setPendingPinId(order.id);
    const cacheKey = opsKeys.orders(date, search || undefined);
    const current = queryClient.getQueryData<{ date: string; items: OpsOrderItem[] }>(cacheKey);
    if (current && order.pinned) {
      queryClient.setQueryData(cacheKey, {
        ...current,
        items: current.items.map((item) =>
          item.id === order.id ? { ...item, pinned: false } : item,
        ),
      });
    } else if (current) {
      const updated: OpsOrderItem = { ...order, pinned: true, pinnedAt: new Date().toISOString() };
      queryClient.setQueryData(cacheKey, {
        ...current,
        items: [updated, ...current.items.filter((item) => item.id !== order.id)],
      });
    }
    try {
      await togglePin.mutateAsync({ shipmentId: order.id, pinned: !order.pinned });
    } catch (error) {
      if (current) queryClient.setQueryData(cacheKey, current);
      toastActionError(toast, 'ghim lệnh', error, 'Không lưu được ghim. Vui lòng thử lại.');
    } finally {
      pinSavingRef.current = false;
      setPendingPinId(null);
    }
  }

  return (
    <div className="ops-orders page-shell">
      <header className="ops-orders__bar">
        <h1>Kế hoạch làm hàng</h1>
      </header>

      {/* Card 20260927_152: the filters are the ONE shared strip — the search
          takes the bar's own cell, the expected-delivery day is the shared
          labelled date field beside it, and no page rule sizes either one. */}
      <FilterBar
        search={{
          value: searchInput,
          onChange: setSearchInput,
          placeholder: 'Bill/Booking · Khách hàng · Số cont',
          ariaLabel: 'Tìm kiếm',
          // QA 28/11 P2 — the date field beside it carries a visible label;
          // the search gets the same label line instead of icon-only.
          label: 'Tìm kiếm',
        }}
      >
        <BufferedUuiDateInput
          label="Ngày giao dự kiến"
          size="sm"
          value={date}
          onChange={setDate}
        />
      </FilterBar>

      <p className="ops-orders__meta">
        {isLoading
          ? 'Đang tải…'
          // SIL-843 — meta nói rõ phạm vi: mặc định xuyên ngày; đang tìm kiếm
          // thì tra cứu xuyên ngày bất kể ô ngày đang trống hay đã chọn.
          : `${items.length} lô · ${searching
            ? `tìm "${search}" — tra cứu tất cả các ngày`
            : date
              ? `ngày ${formatDate(date)}`
              : 'tất cả các ngày'}`}
      </p>

      <div className="ops-orders__scroll">
        <table className="tt-table ops-orders__table">
          <thead>
            <tr>
              <th scope="col" className="col-pin">Ghim</th>
              <th scope="col" className="col-code">Bill / Booking</th>
              <th scope="col">Khách hàng</th>
              <th scope="col">Tuyến</th>
              <th scope="col">Cont</th>
              <th scope="col">Trạng thái</th>
              <th scope="col" className="col-actions">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {items.map((order) => {
              const status = shipmentStatusText(order.status);
              const pinKey = opsBillReference(order.billRef);
              return (
                <tr
                  key={order.id}
                  className={`ops-orders__row${order.pinned ? ' is-pinned' : ''} ops-orders__row--detail-link`}
                  tabIndex={0}
                  onClick={(event) => {
                    // SIL-1222: click vào control của chính dòng (ghim, [Khai chi
                    // phí], link Bill/Booking) giữ hành vi riêng — chỉ thân dòng
                    // mới mở chi tiết lô. Selector đọc từ pattern nhà
                    // MasterPlanGrid (FB-014).
                    if ((event.target as Element).closest(ROW_CLICK_CONTROL_SELECTOR) != null) return;
                    navigate(routes.shipmentDetail(order.id));
                  }}
                  onKeyDown={(event) => {
                    // Phím bấm thuộc control của dòng thì thuộc về control đó
                    // (Enter trên nút ghim không được mở chi tiết lô).
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    navigate(routes.shipmentDetail(order.id));
                  }}
                >
                  <td className="col-pin">
                    <button
                      type="button"
                      ref={(element) => {
                        if (element) pinButtonRefs.current.set(order.id, element);
                        else pinButtonRefs.current.delete(order.id);
                      }}
                      className={`ops-pin${order.pinned ? ' is-on' : ''}`}
                      onClick={() => void handleTogglePin(order)}
                      aria-disabled={pendingPinId !== null}
                      aria-busy={pendingPinId === order.id}
                      aria-pressed={order.pinned}
                      aria-label={order.pinned ? `Bỏ ghim ${pinKey}` : `Ghim ${pinKey}`}
                    >
                      {order.pinned ? <Pin size={15} /> : <PinOff size={15} />}
                    </button>
                  </td>
                  {/* SIL-687 (FB-021): the LCL lot carries the same phân loại
                      nhãn the driver flow shows (driver-trip-model tagLabelFor:
                      LCL → LẺ) so Ops recognizes it in the plan list. Shared
                      StatusText per design law §1 — no new chip class. */}
                  <td className="col-code" data-label="Bill / Booking">
                    {/* SIL-1222: số Bill/Booking là link THẬT tới chi tiết lô
                        (bàn phím tới được, hover hiện URL, mở tab mới được) —
                        preflight Tailwind bỏ gạch chân của mọi <a> nên mặt
                        link khai ở CSS của trang. */}
                    <Link className="ops-orders__code-link" to={routes.shipmentDetail(order.id)}>
                      {opsBillReference(order.billRef)}
                    </Link>
                    {order.cargoMode === 'LCL' && (
                      <StatusText variant="info" title="Lô hàng lẻ (LCL)" aria-label="Lô hàng lẻ">{' LẺ'}</StatusText>
                    )}
                  </td>
                  <td className="col-customer" data-label="Khách hàng">{order.customerName ?? <span className="ops-orders__route-missing">Chưa có khách hàng</span>}</td>
                  <td className="col-route" data-label="Tuyến">{order.routeName ?? <span className="ops-orders__route-missing">Chưa có tuyến đường</span>}</td>
                  <td className="col-cont" data-label="Container">
                    {order.containerCount === 0
                      /* KB §3.6.1 (24/11): the board never says "Chưa có
                         cont" — the missing fact is named. */
                      ? <span className="ops-orders__route-missing">{MISSING_CONTAINER_NUMBER_LABEL}</span>
                      : order.containerNumbers.length > 0
                        // SIL-1376 (UX-12) — compact summary + disclosure:
                        // one line by default, every full ID one click away.
                        ? order.containerNumbers.length === 1
                          ? order.containerNumbers[0]
                          : <OpsContainerDisclosure count={order.containerCount} numbers={order.containerNumbers} />
                        // SIL-601 (id 702): an LCL lot is 1 lô cont 1 cont as
                        // the COUNT unit — SIL-1496 (UX-10): the display must
                        // not claim a physical cont on loose cargo. Số kiện
                        // when known, else the explicit N/A label.
                        : order.cargoMode === 'LCL'
                          ? (order.packageCount != null && order.packageCount > 0
                              ? `${order.packageCount} kiện`
                              : 'Không áp dụng container')
                          : `${order.containerCount} cont`}
                  </td>
                  <td className="col-status" data-label="Trạng thái"><span style={{ color: status.color }}>{status.label}</span></td>
                  <td className="col-actions">
                    <button type="button" className="btn btn--primary btn--sm ops-orders__expense" onClick={() => setExpenseFor(order)}>
                      <Plus size={14} /> Khai chi phí
                    </button>
                  </td>
                </tr>
              );
            })}
            {!isLoading && !isError && items.length === 0 && (
              <tr><td colSpan={7} className="ops-orders__empty">
                {/* SIL-843 — tìm kiếm xuyên ngày: thông báo không còn gắn
                    "trong ngày đã chọn"; khi không tìm kiếm, thông báo theo
                    phạm vi đang xem (một ngày hay tất cả các ngày). */}
                {search
                  ? <><p>Không có lô hàng phù hợp với từ khóa.</p><button type="button" className="btn btn--secondary btn--sm" onClick={() => { setSearchInput(''); setSearch(''); }}>Xóa tìm kiếm</button></>
                  : date ? 'Không có lô hàng trong ngày này.' : 'Chưa có lô hàng nào.'}
              </td></tr>
            )}
          </tbody>
        </table>
        <OpsQueryFeedback loading={isLoading} error={isError} label="kế hoạch làm hàng" onRetry={refetch} />
      </div>

      {expenseFor && <OpsExpenseFormModal order={expenseFor} onClose={() => setExpenseFor(null)} />}
    </div>
  );
}
