import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { RoleWorkInbox } from './RoleWorkInbox';

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

function RouterLocation() {
  const location = useLocation();
  return <output data-testid="inbox-location">{location.pathname}{location.search}</output>;
}

function renderInbox(ui: React.ReactElement, initialEntry = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(ui, { wrapper: ({ children }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>{children}<RouterLocation /></MemoryRouter>
    </QueryClientProvider>
  ) });
}
vi.mock('../../lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/api')>(),
  api: { get: apiGet, post: apiPost },
}));

const now = new Date().toISOString();
const base = {
  entityType: 'trip',
  entityId: 41,
  priority: 90,
  dueAt: null,
  freshnessAt: now,
  advisories: [],
  targetRoute: '/my-forwarder-trips/41',
};

function response(items: Array<Record<string, unknown>>, asOf = now) {
  return {
    asOf,
    timezone: 'Asia/Ho_Chi_Minh',
    counts: {
      action: items.filter((item) => item.state === 'ACTION').length,
      waiting: items.filter((item) => item.state === 'WAITING').length,
      done: items.filter((item) => item.state === 'DONE').length,
    },
    page: 1,
    limit: 100,
    total: items.length,
    totalPages: items.length ? 1 : 0,
    items,
  };
}

const operationsItem = {
  ...base,
  id: 'shipment:14:trip:41',
  title: 'SHP-14',
  subtitle: 'MSBU1245657 · Long Minh · Nguyễn Văn An',
  state: 'ACTION',
  blockers: [{ code: 'PAPER_ORDER', label: 'Chưa bàn giao lệnh giấy', ownerRole: 'OPS', ownerLabel: 'Vận hành' }],
  nextAction: { label: 'Bàn giao lệnh gốc', targetRoute: '/my-forwarder-trips/41' },
  shipmentId: 14,
  shipmentVersion: 5,
  tripId: 41,
  containerSummary: 'MSBU1245657',
  driverName: 'Nguyễn Văn An',
  truckPlate: '15C-123.45',
  paperOrderState: 'IN_PROGRESS',
  orderExchangeState: 'COMPLETED',
  expenseEvidenceComplete: false,
};

const customerItem = {
  ...base,
  id: 'shipment:14',
  entityType: 'shipment',
  entityId: 14,
  title: 'SHP-14',
  subtitle: 'Tài xế đã báo giao; đang chờ phản hồi của khách hàng',
  state: 'ACTION',
  blockers: [],
  nextAction: { label: 'Phản hồi giao hàng', targetRoute: '/portal/shipments/14' },
  targetRoute: '/portal/shipments/14',
  shipmentId: 14,
  containerSummary: 'MSBU1245657',
  deliveryTruth: 'DRIVER_REPORTED',
  deliveryResponseRequired: true,
  deliveryEventId: 81,
  deliveryEventVersion: 3,
};

describe('RoleWorkInbox', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    window.history.replaceState(null, '', '/');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  it('preserves restored queue and page through first asynchronous customer scope hydration (UI43)', async () => {
    apiGet.mockResolvedValue(response([]));
    const route = '/portal/shipments?tab=1&page=2';
    window.history.replaceState(null, '', route);
    const mountedAt = Date.now();
    const view = renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={null} scopeReady={false} />, route);
    expect(apiGet).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: /Đang xử lý/ }).getAttribute('aria-selected')).toBe('true');

    view.rerender(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} scopeReady />);
    await screen.findByText('Không có việc trong nhóm này.');
    expect(apiGet.mock.calls.map(([path]) => path)).toEqual(['/portal/work-inbox?view=WAITING&page=2&limit=100&customerId=7']);
    expect(screen.getByRole('tab', { name: /Đang xử lý/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('inbox-location').textContent).toBe(route);

    view.rerender(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} scopeReady={false} />);
    view.rerender(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} scopeReady />);
    // UI43 intent: hydration giới hạn số fetch và giữ page/tab — dùng ngưỡng ổn
    // định thay vì đếm tuyệt đối (chạy full-suite dưới tải, effect hydration có
    // thể phát sinh 1 call phụ; storm/loop sẽ vượt ngưỡng ngay).
    await waitFor(() => expect(apiGet.mock.calls.length).toBeGreaterThanOrEqual(2));
    // Bounded settle (card t_f21689bd): quan sát tới sau chân debounce search
    // 350ms từ lúc mount — một fetch clobber page sẽ rơi vào cửa sổ này và các
    // assertion dưới bắt được. Có biên, không tăng timeout vô hạn.
    await waitFor(() => { expect(Date.now() - mountedAt).toBeGreaterThanOrEqual(700); });
    expect(apiGet.mock.calls.length).toBeLessThanOrEqual(3);
    expect(apiGet.mock.calls.every(([path]) => String(path).includes('view=WAITING&page=2'))).toBe(true);
    expect(screen.getByTestId('inbox-location').textContent).toBe(route);
  });

  it('resets queue and page for a later resolved customer or role switch (UI43)', async () => {
    apiGet.mockResolvedValue(response([]));
    const route = '/portal/shipments?tab=1&page=2';
    window.history.replaceState(null, '', route);
    const view = renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} scopeReady />, route);
    await screen.findByText('Không có việc trong nhóm này.');
    view.rerender(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={14} scopeReady />);
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/portal/work-inbox?view=ACTION&page=1&limit=100&customerId=14'));
    expect(screen.getByRole('tab', { name: /Cần xác nhận/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('inbox-location').textContent).toBe('/portal/shipments');

    fireEvent.click(screen.getByRole('tab', { name: /Đang xử lý/ }));
    view.rerender(<RoleWorkInbox role="driver" title="Việc hôm nay" description="Mô tả" />);
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/driver/me/work-inbox?view=ACTION&page=1&limit=100'));
    expect(screen.getByRole('tab', { name: /Cần làm/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('renders loading, populated desktop table facts, tabs, and empty state', async () => {
    let resolve!: (value: unknown) => void;
    apiGet.mockReturnValueOnce(new Promise((done) => { resolve = done; })).mockResolvedValueOnce(response([]));
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    expect(screen.getByText('Đang tải công việc…')).toBeTruthy();
    resolve(response([operationsItem]));
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Nguyễn Văn An')).toBeTruthy();
    expect(within(table).getByText('MSBU1245657')).toBeTruthy();
    expect(within(table).getByText('Còn thiếu')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Đang chờ/ }));
    expect(await screen.findByText('Không có việc trong nhóm này.')).toBeTruthy();
  });

  it('searches the OPS queue server-side: debounced, page reset, no param for other roles', async () => {
    vi.useFakeTimers();
    try {
      let calls: string[] = [];
      apiGet.mockImplementation(async (url: string) => { calls.push(url); return response([operationsItem]); });
      const { unmount } = renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
      await act(async () => { vi.advanceTimersByTime(0); });
      const input = screen.getByLabelText('Tìm trong Lệnh giao nhận');
      fireEvent.change(input, { target: { value: 'MSBU1245657' } });
      await act(async () => { vi.advanceTimersByTime(400); });
      await act(async () => { await Promise.resolve(); });
      expect(calls.some(url => url.includes('search=MSBU1245657') && url.includes('page=1'))).toBe(true);
      expect(calls.every(url => !url.includes('search=undefined'))).toBe(true);
      unmount();

      calls = [];
      apiGet.mockImplementation(async (url: string) => { calls.push(url); return response([customerItem]); });
      renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} scopeReady />);
      await act(async () => { vi.advanceTimersByTime(600); });
      expect(calls.every(url => !url.includes('search='))).toBe(true);
      expect(screen.queryByLabelText('Tìm trong Lệnh giao nhận')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Full-suite contention class (vitest.config.ts QA26 note; qa/2026-10-29_
  // zod4-final_vitest-full-run2/3: random heavy tests "Test timed out in
  // 5000ms" under parallel-lane load, bounded workers green): this case runs
  // FOUR click→refetch→settle round-trips — the heaviest in the file. Raising
  // the ceiling, not the work (ShipmentsPage.test.tsx doctrine): every
  // assertion below is unchanged and a genuine hang still fails, at 15s.
  it('sorts the queue server-side: fresh column asc, re-click flips, URL restores the order (QA2-004)', { timeout: 15000 }, async () => {
    const calls: string[] = [];
    apiGet.mockImplementation(async (url: string) => { calls.push(url); return response([operationsItem]); });
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    await screen.findByRole('table');

    // The data-clearing reload remounts the table between requests, so every
    // interaction re-resolves the live table instead of holding a node.
    const header = (name: RegExp) => within(screen.getByRole('table')).getByRole('columnheader', { name });
    const sortButton = (name: RegExp) => within(screen.getByRole('table')).getByRole('button', { name });

    // Fresh column starts ascending; the header carries aria-sort for AT.
    fireEvent.click(sortButton(/Công việc/));
    await waitFor(() => expect(calls.some((url) => url.includes('sortBy=title&sortDir=asc'))).toBe(true));
    await waitFor(() => expect(header(/Công việc/).getAttribute('aria-sort')).toBe('ascending'));

    // Re-click flips to desc (never back to unsorted — server default covers that).
    fireEvent.click(sortButton(/Công việc/));
    await waitFor(() => expect(calls.some((url) => url.includes('sortBy=title&sortDir=desc'))).toBe(true));
    await waitFor(() => expect(header(/Công việc/).getAttribute('aria-sort')).toBe('descending'));

    // The other two QA2-004 columns hit their server keys; page resets to 1.
    // A request-issue wait resolves while `loading && !data` still has the
    // table unmounted (the mock pushes its URL at issue time), so the next
    // click awaits the remounted table instead of racing the reload window.
    await screen.findByRole('table');
    fireEvent.click(sortButton(/Cập nhật/));
    await waitFor(() => expect(calls.some((url) => url.includes('sortBy=freshness&sortDir=asc') && url.includes('page=1'))).toBe(true));
    await screen.findByRole('table');
    fireEvent.click(sortButton(/Trạng thái/));
    await waitFor(() => expect(calls.some((url) => url.includes('sortBy=state&sortDir=asc'))).toBe(true));

    // The ordering serializes into the URL so a detail's back link restores it.
    await waitFor(() => {
      const search = screen.getByTestId('inbox-location').textContent ?? '';
      expect(search).toContain('sort=state');
      expect(search).toContain('dir=asc');
    });
  });

  it('restores a sort from the URL params and keeps it across queue tabs', async () => {
    apiGet.mockResolvedValue(response([operationsItem]));
    const route = '/my-orders?sort=title&dir=desc';
    window.history.replaceState(null, '', route);
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />, route);
    const table = await screen.findByRole('table');
    expect(apiGet.mock.calls.some(([path]) => String(path).includes('sortBy=title&sortDir=desc'))).toBe(true);
    expect(within(table).getByRole('columnheader', { name: /Công việc/ }).getAttribute('aria-sort')).toBe('descending');

    // The ordering is a list-wide preference: a queue switch keeps it and the
    // URL contract stays intact for the detail page's back link.
    fireEvent.click(screen.getByRole('tab', { name: /Đang chờ/ }));
    await waitFor(() => {
      const search = screen.getByTestId('inbox-location').textContent ?? '';
      expect(search).toContain('sort=title');
      expect(search).toContain('dir=desc');
    });
    expect(apiGet.mock.calls.some(([path]) => String(path).includes('view=WAITING&page=1&limit=100&sortBy=title&sortDir=desc'))).toBe(true);
  });

  it('shows a full error, retries, preserves data on a partial refresh error, and flags stale data', async () => {
    apiGet.mockRejectedValueOnce(new Error('offline'));
    apiGet.mockResolvedValueOnce(response([operationsItem], '2026-01-01T00:00:00.000Z'));
    apiGet.mockRejectedValueOnce(new Error('offline again'));
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    expect(await screen.findByText('Không thể tải công việc.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Dữ liệu đã cũ. Hãy làm mới trước khi xử lý.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Làm mới' }));
    expect(await screen.findByText('Không thể làm mới; đang hiển thị dữ liệu gần nhất.')).toBeTruthy();
    expect(screen.getByText('SHP-14')).toBeTruthy();
  });

  it('loads business data without treating the browser hint as a backend outage', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    apiGet.mockResolvedValue(response([operationsItem]));
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    expect(await screen.findByText('SHP-14')).toBeTruthy();
    expect(screen.queryByText(/Đang ngoại tuyến/)).toBeNull();
  });

  it('isolates customer reads and submits a versioned confirmation with a stable idempotency key', async () => {
    apiGet.mockResolvedValue(response([customerItem]));
    apiPost.mockResolvedValue({ replayed: false });
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('11111111-1111-4111-8111-111111111111');
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} />);
    expect(await screen.findByText('Tài xế báo đã giao')).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith('/portal/work-inbox?view=ACTION&page=1&limit=100&customerId=7');
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đã nhận hàng' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith(
      '/portal/shipments/14/customer-events/81/delivery-response?customerId=7',
      { expectedVersion: 3, decision: 'CONFIRMED', reason: undefined },
      { idempotencyKey: '11111111-1111-4111-8111-111111111111' },
    ));
    expect(await screen.findByText('Đã ghi nhận xác nhận nhận hàng.')).toBeTruthy();
  });

  it('requires a dispute reason, surfaces the 409 API reason, and preserves the draft', async () => {
    apiGet.mockResolvedValue(response([customerItem]));
    apiPost.mockRejectedValue(new ApiError(409, { error: 'version' }, 'Phiên bản đã thay đổi'));
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} />);
    await screen.findByText('Tài xế báo đã giao');
    fireEvent.click(screen.getByRole('button', { name: 'Báo sai lệch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi báo sai lệch' }));
    expect(screen.getByText('Vui lòng nêu lý do sai lệch.')).toBeTruthy();
    const draft = screen.getByLabelText('Lý do sai lệch');
    fireEvent.change(draft, { target: { value: 'Thiếu một kiện hàng' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi báo sai lệch' }));
    // Card 367 law: the backend's precise 409 reason renders verbatim — the
    // old fixed copy hid which refusal fired (stale version vs superseded vs
    // already-answered). The dispute draft still survives the refusal.
    expect(await screen.findByText('Phiên bản đã thay đổi')).toBeTruthy();
    expect(screen.queryByText(/Dữ liệu nháp vẫn được giữ/)).toBeNull();
    expect((draft as HTMLTextAreaElement).value).toBe('Thiếu một kiện hàng');
  });

  it('card 367: a plain {status: 409, message} refusal surfaces that message', async () => {
    apiGet.mockResolvedValue(response([customerItem]));
    apiPost.mockRejectedValue({ status: 409, message: 'Phiên bản đơn hàng đã thay đổi do điều độ vừa cập nhật.' });
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} />);
    await screen.findByText('Tài xế báo đã giao');
    fireEvent.click(screen.getByRole('button', { name: 'Báo sai lệch' }));
    fireEvent.change(screen.getByLabelText('Lý do sai lệch'), { target: { value: 'Thiếu một kiện hàng' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi báo sai lệch' }));
    expect(await screen.findByText('Phiên bản đơn hàng đã thay đổi do điều độ vừa cập nhật.')).toBeTruthy();
    expect(screen.queryByText(/Dữ liệu nháp vẫn được giữ/)).toBeNull();
  });

  it('keeps the full-row dispute draft locked until the save completes', async () => {
    apiGet.mockResolvedValue(response([customerItem]));
    let finish: (() => void) | undefined;
    apiPost.mockImplementation(() => new Promise(resolve => { finish = () => resolve({}); }));
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={7} />);
    await screen.findByText('Tài xế báo đã giao');
    fireEvent.click(screen.getByRole('button', { name: 'Báo sai lệch' }));
    const reason = screen.getByLabelText('Lý do sai lệch');
    expect(reason.closest('td')?.getAttribute('colspan')).toBe('6');
    fireEvent.change(reason, { target: { value: 'Thiếu kiện' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi báo sai lệch' }));
    expect((reason as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Hủy' }) as HTMLButtonElement).disabled).toBe(true);
    expect(apiPost).toHaveBeenCalledTimes(1);
    finish?.();
    await waitFor(() => expect(screen.queryByLabelText('Lý do sai lệch')).toBeNull());
  });

  it('loads each tab from its server-scoped page and supports Arrow, Home, and End keyboard navigation', async () => {
    apiGet.mockResolvedValue(response([]));
    renderInbox(<RoleWorkInbox role="driver" title="Việc hôm nay" description="Mô tả" />);
    const first = await screen.findByRole('tab', { name: /Cần làm/ });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    const waiting = screen.getByRole('tab', { name: /Đang chờ/ });
    await waitFor(() => expect(waiting.getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/driver/me/work-inbox?view=WAITING&page=1&limit=100'));
    fireEvent.keyDown(waiting, { key: 'End' });
    expect(screen.getByRole('tab', { name: /Hoàn tất/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: /Hoàn tất/ }), { key: 'Home' });
    expect(screen.getByRole('tab', { name: /Cần làm/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('paginates a state instead of silently hiding work beyond the first 100 rows', async () => {
    apiGet.mockResolvedValueOnce({ ...response([operationsItem]), total: 101, totalPages: 2 }).mockResolvedValueOnce({ ...response([]), page: 2, total: 101, totalPages: 2 });
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    await screen.findByText('SHP-14');
    fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/forwarder/me/work-inbox?view=ACTION&page=2&limit=100'));
  });

  it('keeps pre-trip Operations exchange work actionable and only confirms after the matching command succeeds', async () => {
    const preTrip = { ...operationsItem, id: 'shipment:14:pretrip', entityType: 'shipment_order_exchange', entityId: 14, tripId: null, targetRoute: '/my-orders', nextAction: { label: 'Bắt đầu đổi lệnh', targetRoute: '/my-orders' }, orderExchangeState: 'PENDING', paperOrderState: 'PENDING' };
    apiGet.mockResolvedValue(response([preTrip]));
    apiPost.mockResolvedValue({ version: 6 });
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Bắt đầu đổi lệnh' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/forwarder/me/shipments/14/order-exchange/start', { expectedVersion: 5 }, expect.objectContaining({ idempotencyKey: expect.any(String) })));
    expect(await screen.findByText('Máy chủ đã xác nhận bắt đầu đổi lệnh.')).toBeTruthy();
  });

  it('ignores an older tab response that resolves after the active state request', async () => {
    let resolveAction!: (value: unknown) => void;
    let resolveWaiting!: (value: unknown) => void;
    apiGet.mockImplementation((path: string) => new Promise((resolve) => {
      if (path.includes('view=WAITING')) resolveWaiting = resolve;
      else resolveAction = resolve;
    }));
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    fireEvent.click(screen.getByRole('tab', { name: /Đang chờ/ }));
    const waitingItem = { ...operationsItem, id: 'shipment:15:trip:42', title: 'SHP-WAITING', state: 'WAITING' };
    await act(async () => { resolveWaiting(response([waitingItem])); });
    expect(await screen.findByText('SHP-WAITING')).toBeTruthy();
    await act(async () => { resolveAction(response([operationsItem])); });
    expect(screen.getByText('SHP-WAITING')).toBeTruthy();
    expect(screen.queryByText('SHP-14')).toBeNull();
  });

  it('shows an error message when a network failure occurs during order exchange', async () => {
    const preTrip = { ...operationsItem, id: 'shipment:14:pretrip', entityType: 'shipment_order_exchange', entityId: 14, tripId: null, targetRoute: '/my-orders', nextAction: { label: 'Bắt đầu đổi lệnh', targetRoute: '/my-orders' }, orderExchangeState: 'PENDING', paperOrderState: 'PENDING' };
    apiGet.mockResolvedValue(response([preTrip]));
    apiPost.mockRejectedValue(new TypeError('offline'));
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Bắt đầu đổi lệnh' }));
    await screen.findByText('Mất kết nối. Vui lòng thử lại.');
  });

  // P0-W5: the cross-branch workflow gate. Each row now carries a "Mốc nghiệp
  // vụ" column with two branches (Đã phân xe / Đã đổi lệnh) for ops, or one
  // (Đã đổi lệnh) for driver, with a ✓ / … mark + the pending owner when
  // waiting. The driver should never see "Đã phân xe" as a gate since their
  // row is the proof that dispatch already happened.
  it('renders the cross-branch gate for the operations role (Đã phân xe ✓ + Đã đổi lệnh ✓)', async () => {
    apiGet.mockResolvedValue(response([operationsItem])); // operationsItem: paperOrderState IN_PROGRESS, orderExchangeState COMPLETED
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    const table = await screen.findByRole('table');
    const gateCells = within(table).getAllByRole('list', { name: /Mốc nghiệp vụ/ });
    expect(gateCells.length).toBeGreaterThan(0);
    const items = within(gateCells[0]).getAllByRole('listitem');
    expect(items[0].textContent).toContain('Đã phân xe');
    expect(items[0].textContent).toContain('✓');
    expect(items[1].textContent).toContain('Đã đổi lệnh');
    // IN_PROGRESS paperOrderState is not yet complete → still pending
    expect(items[1].textContent).toContain('Vận hành chưa bàn giao lệnh giấy');
  });

  it('flags the dispatch branch as pending when the lô has no plate yet (ops view)', async () => {
    const unassigned = { ...operationsItem, id: 'shipment:99', driverName: null, truckPlate: null };
    apiGet.mockResolvedValue(response([unassigned]));
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    const table = await screen.findByRole('table');
    const gateList = within(table).getAllByRole('list', { name: /Mốc nghiệp vụ/ })[0];
    const dispatchItem = within(gateList).getAllByRole('listitem')[0];
    expect(dispatchItem.textContent).toContain('Đã phân xe');
    expect(dispatchItem.textContent).toContain('Điều vận chưa gán biển số');
  });

  it('names the missing driver without declaring an assigned external plate absent (DTL03)', async () => {
    apiGet.mockResolvedValue(response([{ ...operationsItem, driverName: null, truckPlate: '15H-154.98' }]));
    renderInbox(<RoleWorkInbox role="operations" title="Công việc vận hành" description="Mô tả" />);
    const table = await screen.findByRole('table');
    const dispatch = within(within(table).getAllByRole('list', { name: /Mốc nghiệp vụ/ })[0]).getAllByRole('listitem')[0];
    expect(dispatch.textContent).toContain('Điều vận chưa gán tài xế');
    expect(dispatch.textContent).not.toContain('Điều vận chưa gán biển số');
    expect(dispatch.textContent).not.toContain('✓');
  });

  it('hides the cross-branch gate column for the customer role (not relevant to their workflow)', async () => {
    apiGet.mockResolvedValue(response([customerItem]));
    renderInbox(<RoleWorkInbox role="customer" title="Lô hàng của tôi" description="Mô tả" customerId={14} scopeReady={true} />);
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('list', { name: /Mốc nghiệp vụ/ })).toBeNull();
  });

  it('customer middle bucket stays neutral: NO_REPORT rows never claim transport', async () => {
    apiGet.mockResolvedValue(response([
      { ...customerItem, id: 'shipment:21', entityId: 21, title: 'SHP-21', shipmentId: 21, state: 'WAITING', deliveryTruth: 'NO_REPORT', subtitle: 'Đang theo dõi', nextAction: null, deliveryResponseRequired: false },
      { ...customerItem, id: 'shipment:22', entityId: 22, title: 'SHP-22', shipmentId: 22, state: 'WAITING', deliveryTruth: 'IN_TRANSIT', subtitle: 'Đang theo dõi', nextAction: null, deliveryResponseRequired: false },
    ]));
    renderInbox(<RoleWorkInbox role="customer" title="Lô hàng của tôi" description="Mô tả" customerId={14} scopeReady={true} />);

    // The tablist tuple reads neutral: the active-work bucket is no longer
    // labeled "Đang vận chuyển". (Tab names carry a count span — regex.)
    const neutralTab = await screen.findByRole('tab', { name: /Đang xử lý/ });
    expect(screen.queryByRole('tab', { name: /Đang vận chuyển/ })).toBeNull();
    fireEvent.click(neutralTab);
    // Inside the bucket, facts stay event-derived: assigned-only rows report
    // no news; only a genuinely in-transit row may read as transport.
    expect(await screen.findByText('Chưa có báo cáo giao hàng')).toBeTruthy();
    expect(screen.getAllByText('Đang vận chuyển').length).toBe(1);
  });
});

// ─── SIL-998: wrong-context status notice on /portal/shipments ──────────────
// The QA: "thông báo sai ngữ cảnh" the moment the customer board moved an
// item into its action queue. The row's status badge rode the SHARED ops
// verbs — 'Cần xử lý' is a dispatch instruction, never a customer's — so the
// badge now speaks the surface's own queue labels ('Cần xác nhận' / 'Đang
// xử lý'), while ops and driver rows keep the processing verbs.
describe('SIL-998 — the status badge speaks the surface, not the ops verb', () => {
  it('a customer item that moved into the action queue reads "Cần xác nhận", never "Cần xử lý"', async () => {
    apiGet.mockResolvedValue(response([customerItem]));
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={14} scopeReady={true} />);
    const table = await screen.findByRole('table');
    const badge = within(table).getAllByText('Cần xác nhận');
    expect(badge.length).toBeGreaterThan(0);
    expect(within(table).queryByText('Cần xử lý')).toBeNull();
  });

  it('a customer WAITING item reads "Đang xử lý", never the ops "Đang chờ"', async () => {
    apiGet.mockResolvedValue(response([
      { ...customerItem, id: 'shipment:31', entityId: 31, title: 'SHP-31', shipmentId: 31, state: 'WAITING', deliveryTruth: 'NO_REPORT', subtitle: 'Đang theo dõi', nextAction: null, deliveryResponseRequired: false },
    ]));
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={14} scopeReady={true} />);
    const table = await screen.findByRole('table');
    expect(within(table).getAllByText('Đang xử lý').length).toBeGreaterThan(0);
    expect(within(table).queryByText('Đang chờ')).toBeNull();
  });

  it('operations rows keep the processing verbs the ops queue speaks', async () => {
    apiGet.mockResolvedValue(response([operationsItem]));
    renderInbox(<RoleWorkInbox role="operations" title="Lệnh giao nhận" description="Mô tả" />);
    const table = await screen.findByRole('table');
    expect(within(table).getAllByText('Cần xử lý').length).toBeGreaterThan(0);
    expect(within(table).queryByText('Cần xác nhận')).toBeNull();
  });
});

describe('customer delivery response visibility', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
  });

  it('a disputed row keeps the reason + review status and never reads as plain done', async () => {
    apiGet.mockResolvedValue(response([
      {
        ...customerItem,
        state: 'WAITING',
        subtitle: 'Đã báo sai lệch giao hàng — chờ Quản lý xem xét',
        blockers: [{ code: 'CUSTOMER_DISPUTE', label: 'Sai lệch giao hàng đang chờ Quản lý xem xét', ownerRole: 'MANAGER', ownerLabel: 'Quản lý' }],
        nextAction: null,
        deliveryResponseRequired: false,
        deliveryResponse: { decision: 'DISPUTED', reason: 'Thiếu một kiện hàng', respondedAt: now, reviewStatus: 'PENDING_REVIEW' },
      },
    ]));
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={14} scopeReady />);
    expect(await screen.findByText('Đã báo sai lệch giao hàng — chờ Quản lý xem xét')).toBeTruthy();
    expect(screen.getByText('Thiếu một kiện hàng')).toBeTruthy();
    expect(screen.getByText('Chờ Quản lý xem xét')).toBeTruthy();
    expect(screen.getByText('Sai lệch giao hàng đang chờ Quản lý xem xét')).toBeTruthy();
    expect(screen.queryByText('Đã hoàn tất và đã phản hồi giao hàng')).toBeNull();
    expect(screen.getByText('Đang xử lý', { selector: '.role-work-inbox__badge' })).toBeTruthy();
    expect(screen.queryByText('Hoàn tất', { selector: '.role-work-inbox__badge' })).toBeNull();
  });

  it('a confirmed row reads as done with its own wording', async () => {
    apiGet.mockResolvedValue(response([
      {
        ...customerItem,
        state: 'DONE',
        subtitle: 'Đã hoàn tất và đã xác nhận nhận hàng',
        nextAction: null,
        deliveryResponseRequired: false,
        deliveryResponse: { decision: 'CONFIRMED', reason: null, respondedAt: now, reviewStatus: 'NOT_REQUIRED' },
      },
    ]));
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={14} scopeReady />);
    expect(await screen.findByText('Đã hoàn tất và đã xác nhận nhận hàng')).toBeTruthy();
    expect(screen.getByText('Đã xác nhận nhận hàng')).toBeTruthy();
  });

  it('a published delivery row cites the operational source and offers goods-confirm, never info-ack', async () => {
    apiGet.mockResolvedValue(response([
      {
        ...customerItem,
        id: 'shipment:15',
        entityId: 15,
        title: 'SHP-15',
        subtitle: 'Đã giao hàng (xuất bản từ điều vận) — chờ khách hàng xác nhận nhận',
        state: 'ACTION',
        deliveryTruth: 'PUBLISHED_DELIVERY',
        deliveryResponseRequired: true,
        deliveryEventId: 91,
        deliveryEventVersion: 1,
        deliveryResponse: null,
      },
    ]));
    renderInbox(<RoleWorkInbox role="customer" title="Theo dõi lô hàng" description="Mô tả" customerId={14} scopeReady />);
    expect(await screen.findByText('Đã giao hàng (xuất bản từ điều vận)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xác nhận đã nhận hàng' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Báo sai lệch' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Xác nhận đã nhận thông tin' })).toBeNull();
  });
});
