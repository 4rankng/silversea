import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdvanceRequestStatus, Role } from '@tingting/shared';

const listAllAdvanceRequests = vi.fn();
const approveAdvanceRequest = vi.fn();
const getAdvanceBalances = vi.fn();

vi.mock('../api/forwarderClient', () => ({
  forwarderClient: {
    listAllAdvanceRequests: (...args: unknown[]) => listAllAdvanceRequests(...args),
    approveAdvanceRequest: (...args: unknown[]) => approveAdvanceRequest(...args),
  },
}));

vi.mock('../api/financialClient', () => ({
  financialClient: {
    getAdvanceBalances: (...args: unknown[]) => getAdvanceBalances(...args),
  },
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: { userId: 1, role: Role.ADMIN } }),
}));

vi.mock('../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
}));

vi.mock('../components/shared/Breadcrumbs', () => ({
  Breadcrumbs: () => null,
}));

import AdminAdvancesPage from './AdminAdvancesPage';

function makeRequest(id: number, status: AdvanceRequestStatus, requesterName: string) {
  return {
    id,
    version: 1,
    requesterId: id + 100,
    amount: '500000',
    reason: 'Ứp phí cầu đường',
    status,
    approvedBy: null,
    approvedAt: null,
    createdAt: '2026-08-20T09:30:00.000Z',
    requesterName,
    approverName: null,
  };
}

// Page-local rows are deliberately fewer than the server's full-set counts:
// KPI/pill numbers must come from statusCounts/statusAmounts, never from the
// loaded page.
const envelope = {
  items: [
    makeRequest(1, AdvanceRequestStatus.RECORDED, 'An Nguyễn'),
    makeRequest(2, AdvanceRequestStatus.VOIDED, 'Bình Trần'),
  ],
  page: 1,
  limit: 50,
  total: 120,
  totalPages: 3,
  statusCounts: {
    [AdvanceRequestStatus.RECORDED]: 7,
    [AdvanceRequestStatus.VOIDED]: 5,
  },
  statusAmounts: {
    [AdvanceRequestStatus.RECORDED]: 7_000_000,
    [AdvanceRequestStatus.VOIDED]: 5_000_000,
  },
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminAdvancesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function lastCallParams(): Record<string, unknown> {
  const calls = listAllAdvanceRequests.mock.calls;
  return (calls[calls.length - 1]?.[0] ?? {}) as Record<string, unknown>;
}

beforeEach(() => {
  listAllAdvanceRequests.mockReset().mockResolvedValue(envelope);
  getAdvanceBalances.mockReset().mockResolvedValue({ items: [], totalOutstanding: 0 });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('AdminAdvancesPage server-driven listing', () => {
  it('forwards page/limit to the endpoint with no implicit status filter', async () => {
    renderPage();
    expect((await screen.findAllByText('An Nguyễn')).length).toBeGreaterThan(0);

    expect(lastCallParams()).toMatchObject({ page: 1, limit: 50 });
    expect(lastCallParams().status).toBeUndefined();
  });

  it('derives KPI numbers and pill counts from server statusCounts/statusAmounts', async () => {
    const { container } = renderPage();
    expect((await screen.findAllByText('An Nguyễn')).length).toBeGreaterThan(0);

    // KPI values 7/5/0 (RECORDED/VOIDED/balances) — the
    // loaded page only holds 2 rows, so these can only come from the
    // full-set envelope aggregates.
    const kpiValues = Array.from(container.querySelectorAll('.adv-kpi__value')).map(
      (el) => el.textContent,
    );
    expect(kpiValues).toEqual(['7', '5', '0']);

    // KPI meta amounts come from statusAmounts (vi-VN grouping).
    expect(screen.getAllByText('7.000.000 ₫').length).toBeGreaterThan(0);

    // Filter pills carry full-set counts, including the "all" total (7+5).
    // (Pill label + count spans concatenate without a space in the accname.)
    expect(screen.getByRole('button', { name: 'Đã ghi nhận7' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tất cả12' })).toBeTruthy();

    // Card 20260927_152 — ONE status plane: the same chips are the shared
    // bar's quick-filter group (the desktop toolbar and the phone-only select
    // are gone, so the label lives on the group instead of a second control).
    const statusGroup = screen.getByRole('group', { name: 'Lọc theo trạng thái' });
    expect(statusGroup.classList.contains('list-filter-bar__quick')).toBe(true);
    expect(statusGroup.parentElement?.classList.contains('filter-bar')).toBe(true);
  });

  it('QA sweep 28/11: a NEGATIVE tồn tạm ứng reads danger with a (thừa …) note, never green', async () => {
    // The signed authority keeps deficits (getSettlementEligibleStaffBalances):
    // -945.704 means the company over-advanced. The KPI must say so in red.
    getAdvanceBalances.mockResolvedValue({ items: [], totalOutstanding: '-945704' });
    const { container } = renderPage();
    expect((await screen.findAllByText('An Nguyễn')).length).toBeGreaterThan(0);

    const tonTonCard = () => Array.from(container.querySelectorAll('.adv-kpi'))
      .find((card) => card.querySelector('.adv-kpi__label')?.textContent === 'Tồn tạm ứng');
    await waitFor(() => expect(tonTonCard()?.querySelector('.adv-kpi__meta')?.textContent).toContain('thừa'));
    expect(tonTonCard()!.className).toContain('adv-kpi--danger');
    expect(tonTonCard()!.className).not.toContain('adv-kpi--success');
    expect(tonTonCard()!.querySelector('.adv-kpi__meta')!.textContent).toBe('-945.704 ₫ (thừa 945.704 ₫)');
  });

  it('renders Pagination with the server total and navigates pages', async () => {
    renderPage();
    expect((await screen.findAllByText('An Nguyễn')).length).toBeGreaterThan(0);

    const nav = screen.getByRole('navigation', { name: 'Phân trang' });
    expect(within(nav).getByText('1–50')).toBeTruthy();
    expect(within(nav).getByText('120')).toBeTruthy();

    await waitFor(() => within(nav).getByRole('button', { name: '2' }));
    within(nav).getByRole('button', { name: '2' }).click();
    await waitFor(() => expect(lastCallParams()).toMatchObject({ page: 2, limit: 50 }));
  });

  it('resets to page 1 when the status filter changes', async () => {
    renderPage();
    expect((await screen.findAllByText('An Nguyễn')).length).toBeGreaterThan(0);

    // Move to page 2 under the unfiltered view.
    const nav = screen.getByRole('navigation', { name: 'Phân trang' });
    within(nav).getByRole('button', { name: '2' }).click();
    await waitFor(() => expect(lastCallParams()).toMatchObject({ page: 2 }));

    // Switching the status filter must send the filter and reset the page.
    screen.getByRole('button', { name: 'Đã ghi nhận7' }).click();
    await waitFor(() =>
      expect(lastCallParams()).toMatchObject({ status: 'RECORDED', page: 1 }),
    );

    // Going back to "all" drops the status param: the unfiltered page-1 query
    // is already cached (staleTime), so no new call fires — assert the filter
    // state reset (the "all" pill is active again) and that every status
    // call the endpoint saw stayed on page 1.
    const allPill = screen.getByRole('button', { name: 'Tất cả12' });
    allPill.click();
    await waitFor(() => expect(allPill.className).toContain('is-active'));
    for (const call of listAllAdvanceRequests.mock.calls) {
      const params = call[0] as Record<string, unknown>;
      if (params.status !== undefined) expect(params.page).toBe(1);
    }
  });

  it('sorts server-side: grid header click sends sortBy/sortDir and resets the page', async () => {
    renderPage();
    expect((await screen.findAllByText('An Nguyễn')).length).toBeGreaterThan(0);

    // Move to page 2 first so the sort's page reset is observable.
    const nav = screen.getByRole('navigation', { name: 'Phân trang' });
    within(nav).getByRole('button', { name: '2' }).click();
    await waitFor(() => expect(lastCallParams()).toMatchObject({ page: 2 }));

    // Fresh column starts ascending, on page 1.
    screen.getByRole('button', { name: 'Số tiền' }).click();
    await waitFor(() =>
      expect(lastCallParams()).toMatchObject({ sortBy: 'amount', sortDir: 'asc', page: 1 }),
    );

    // Same header flips to descending.
    screen.getByRole('button', { name: 'Số tiền' }).click();
    await waitFor(() =>
      expect(lastCallParams()).toMatchObject({ sortBy: 'amount', sortDir: 'desc', page: 1 }),
    );
  });
});

// FIN-POL-03a: the status filter has ONE implementation — the shared bar's
// quick-filter chips — and picking "Tất cả" must drop the param, never send a
// literal `all` the endpoint would treat as a status.
it('drives the status filter from the bar chips and never submits a literal all filter', async () => {
  renderPage();
  await screen.findAllByText('An Nguyễn');

  const allChip = screen.getByRole('button', { name: 'Tất cả12' });
  fireEvent.click(screen.getByRole('button', { name: 'Đã ghi nhận7' }));
  await waitFor(() => expect(lastCallParams().status).toBe('RECORDED'));

  fireEvent.click(allChip);
  await waitFor(() => expect(allChip.className).toContain('is-active'));
  expect(listAllAdvanceRequests.mock.calls.every(([params]) => params.status !== 'all')).toBe(true);
});

describe('advance card creator line (card 071026141630)', () => {
  it('the bởi line names the CREATOR with a dash fallback — never a bare bởi or nothing', async () => {
    renderPage();
    // Both fixture rows carry approverName: null — at HEAD the line rendered
    // nothing at all (the audit gap: "không truy được ai yêu cầu tạm ứng").
    // The card's word: the line names the creator, '—' when system-created.
    const lines = await screen.findAllByText(/bởi/);
    expect(lines.length).toBeGreaterThan(0);
    const text = lines.map((el) => (el.textContent || ''));
    expect(text.join(' ')).toContain('An Nguyễn');
    expect(text.join(' ')).toContain('Bình Trần');
    // A bare "bởi" with no name must never render.
    for (const t of text) expect(t.replace(/bởi/, '').trim().length).toBeGreaterThan(0);
  });
});

describe('Xác nhận giải ngân tạm ứng (SIL-1274 — modal xác nhận trước khi tiền rời quỹ)', () => {
  beforeEach(() => {
    approveAdvanceRequest.mockReset().mockResolvedValue({ id: 9, status: 'RECORDED', version: 2 });
  });

  it('dòng PENDING có nút "Xác nhận giải ngân tạm ứng" (SIL-700 — không còn nhãn PHÊ DUYỆT TẠM ỨNG); bấm mở modal xác nhận, CHƯA giải ngân', async () => {
    listAllAdvanceRequests.mockReset().mockResolvedValue({
      ...envelope,
      items: [makeRequest(9, AdvanceRequestStatus.PENDING, 'Cường Phạm')],
    });
    renderPage();
    const buttons = await screen.findAllByRole('button', { name: 'Xác nhận giải ngân tạm ứng' });
    expect(buttons.length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: 'PHÊ DUYỆT TẠM ỨNG' })).toHaveLength(0);
    fireEvent.click(buttons[0]);
    // SIL-1274 — one click alone must never move money: the modal names the
    // object + amount + consequence first (qa 28/11: trước đây 1 click là
    // giải ngân thật ngay).
    await screen.findByRole('dialog', { name: 'Xác nhận thao tác' });
    expect(screen.getByText(/Giải ngân tạm ứng 500\.000 ₫ cho Cường Phạm\?/)).toBeInTheDocument();
    expect(approveAdvanceRequest).not.toHaveBeenCalled();
  });

  it('xác nhận trong modal mới gọi approve theo version của dòng', async () => {
    listAllAdvanceRequests.mockReset().mockResolvedValue({
      ...envelope,
      items: [makeRequest(9, AdvanceRequestStatus.PENDING, 'Cường Phạm')],
    });
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Xác nhận giải ngân tạm ứng' }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận giải ngân' }));
    await waitFor(() => expect(approveAdvanceRequest).toHaveBeenCalledWith(9, 1));
  });

  it('Hủy trong modal xác nhận — không có giải ngân nào được ghi nhận', async () => {
    listAllAdvanceRequests.mockReset().mockResolvedValue({
      ...envelope,
      items: [makeRequest(9, AdvanceRequestStatus.PENDING, 'Cường Phạm')],
    });
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Xác nhận giải ngân tạm ứng' }))[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(approveAdvanceRequest).not.toHaveBeenCalled();
  });

  it('dòng đã ghi nhận/không phải PENDING không có nút xác nhận giải ngân', async () => {
    renderPage();
    await screen.findAllByText('An Nguyễn');
    expect(screen.queryAllByRole('button', { name: 'Xác nhận giải ngân tạm ứng' })).toHaveLength(0);
  });

  it('pill "Chờ duyệt" hiển thị count PENDING full-set và lọc status=PENDING (card 181026183600)', async () => {
    listAllAdvanceRequests.mockReset().mockResolvedValue({
      ...envelope,
      statusCounts: { ...envelope.statusCounts, [AdvanceRequestStatus.PENDING]: 3 },
      statusAmounts: { ...envelope.statusAmounts, [AdvanceRequestStatus.PENDING]: 9_000_000 },
    });
    renderPage();
    await screen.findAllByText('An Nguyễn');

    // Count rides the full-set envelope, not the loaded page.
    const pill = screen.getByRole('button', { name: 'Chờ duyệt3' });
    fireEvent.click(pill);
    await waitFor(() =>
      expect(lastCallParams()).toMatchObject({ status: 'PENDING', page: 1 }),
    );
  });
});

describe('AdminAdvancesPage — tiêu đề cột thao tác (SIL-1387, id 1772)', () => {
  it('grid head mang tiêu đề "Thao tác" ở ô cuối cùng — không còn ô trống trên cột nút', async () => {
    renderPage();
    await screen.findAllByText('An Nguyễn');
    const head = document.querySelector('.adv-grid-head') as HTMLElement | null;
    expect(head).not.toBeNull();
    // 6 ô: 5 tiêu đề sort (Người yêu cầu → Lý do) + ô "Thao tác" của cột action.
    expect(head?.children.length).toBe(6);
    expect(head?.lastElementChild?.textContent).toBe('Thao tác');
  });
});
