// SIL-1394 (UX-20, Folio 6.027) — one pending treatment across requests /
// phiếu hoàn ứng / settlements: 'Chưa hoàn tất' (DRAFT) wears the SAME yellow
// warn triad as 'Chờ phê duyệt' on EVERY status cell (desktop grid row + phone
// card) — text --warning-text, never the grey-green --ink-2 QA measured on
// build 134baa67. Recorded sheets keep the settled success treatment.
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminAdvanceSettlementsPage from './AdminAdvanceSettlementsPage';

const { settlementsQuery, authUser, balancesQuery, eligibilityQuery, createForForwarder } = vi.hoisted(() => ({
  settlementsQuery: vi.fn(),
  authUser: vi.fn(),
  balancesQuery: vi.fn(),
  eligibilityQuery: vi.fn(),
  createForForwarder: vi.fn(),
}));
vi.mock('../hooks/useForwarderQueries', () => ({
  useAdminSettlements: settlementsQuery,
  useAdminAdvanceBalances: balancesQuery,
  useAdminSettlementEligibility: eligibilityQuery,
  useCreateAdvanceSettlementForForwarder: createForForwarder,
}));
vi.mock('../hooks/useCatalogs', () => ({
  useCatalogs: () => ({
    data: { forwarderExpenseTypes: [{ code: 'FUEL', name: 'Nhiên liệu' }] },
  }),
}));
vi.mock('../hooks/animations', () => ({ usePageAnimations: () => ({ rootRef: { current: null } }) }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: authUser() }) }));
vi.mock('../api/forwarderClient', () => ({
  forwarderClient: { checkAdvanceSettlement: vi.fn() },
}));
vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

const response = { items: [], totalPages: 1, statusCounts: { DRAFT: 4, RECORDED: 3 }, statusAmounts: {} };

const settlementRow = (overrides: Record<string, unknown> = {}) => ({
  id: 41, version: 3, code: 'PC-26-0041', forwarderId: 9,
  totalExpenseAmount: '1200000', refundAmount: '200000', status: 'RECORDED',
  checkedBy: null, checkedAt: null, approvedBy: 9, approvedAt: '2026-10-18T02:00:00.000Z',
  note: null, createdAt: '2026-10-18T02:00:00.000Z',
  forwarderName: 'Nguyễn Văn Giao', checkerName: null, approverName: 'Nguyễn Văn Giao',
  linkedExpenses: [], linkedRequests: [],
  ...overrides,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><AdminAdvanceSettlementsPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  settlementsQuery.mockReset().mockReturnValue({ data: response, isLoading: false });
  authUser.mockReset().mockReturnValue({ userId: 3, role: 'ACCOUNTANT' });
  balancesQuery.mockReset().mockReturnValue({ data: { items: [], totalOutstanding: 0 } });
  eligibilityQuery.mockReset().mockReturnValue({ data: { advances: [], expenses: [] }, isPending: false, isError: false, error: null });
  createForForwarder.mockReset().mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue({ id: 77, code: 'PC-26-0077' }),
    isPending: false,
    error: null,
    reset: vi.fn(),
  });
});

describe('SIL-1394 (UX-20) — ô "Chưa hoàn tất" dùng token vàng pending', () => {
  const pillRoots = (container: HTMLElement): HTMLElement[] =>
    [...container.querySelectorAll<HTMLElement>('.as-grid-row span[style], .as-mcard__status span[style]')]
      .filter((el) => el.style.color !== '');

  it('mọi ô DRAFT (desktop row + phone card) mang --warning-text, không còn --ink-2', () => {
    settlementsQuery.mockReturnValue({
      data: { ...response, items: [settlementRow({ status: 'DRAFT' })], totalPages: 1, statusCounts: { DRAFT: 1 }, statusAmounts: {} },
      isLoading: false,
    });
    const { container } = renderPage();

    const roots = pillRoots(container);
    // One phiếu renders on BOTH surfaces.
    expect(roots.length).toBeGreaterThan(1);
    for (const root of roots) {
      expect(root.style.color).toContain('--warning-text');
      expect(root.style.color).not.toContain('--ink-2');
      expect(root.style.background).toBe('transparent');
    }
    expect(screen.getAllByText('Chưa hoàn tất').length).toBeGreaterThan(0);
  });

  it('phiếu đã ghi nhận giữ treatment success cho số đã tất toán', () => {
    settlementsQuery.mockReturnValue({
      data: { ...response, items: [settlementRow()], totalPages: 1, statusCounts: { RECORDED: 1 }, statusAmounts: {} },
      isLoading: false,
    });
    const { container } = renderPage();

    const roots = pillRoots(container);
    expect(roots.length).toBeGreaterThan(0);
    for (const root of roots) {
      expect(root.style.color).toContain('--success-text');
    }
  });
});
