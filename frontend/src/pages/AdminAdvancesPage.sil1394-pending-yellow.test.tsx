// SIL-1394 (Folio 6.027) — every 'Chờ phê duyệt' (pending-approval) cell wears
// the yellow pending/warning token. The old mapping fell through to the
// grey-green neutral (--ink-2 #4D5852 on a transparent background), which a
// pending money state must never use: yellow cảnh báo for treo/pending, green
// only for settled states. This pin covers EVERY cell surface that renders the
// PENDING label (desktop row + phone card).
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
    reason: 'Phí cầu đường',
    status,
    approvedBy: null,
    approvedAt: null,
    createdAt: '2026-08-20T09:30:00.000Z',
    requesterName,
    approverName: null,
  };
}

const envelope = {
  items: [
    makeRequest(1, AdvanceRequestStatus.PENDING, 'An Nguyễn'),
    makeRequest(2, AdvanceRequestStatus.RECORDED, 'Bình Trần'),
    makeRequest(3, AdvanceRequestStatus.VOIDED, 'Cường Lê'),
  ],
  page: 1,
  limit: 50,
  total: 3,
  totalPages: 1,
  statusCounts: {
    [AdvanceRequestStatus.PENDING]: 1,
    [AdvanceRequestStatus.RECORDED]: 1,
    [AdvanceRequestStatus.VOIDED]: 1,
  },
  statusAmounts: {
    [AdvanceRequestStatus.PENDING]: 500_000,
    [AdvanceRequestStatus.RECORDED]: 500_000,
    [AdvanceRequestStatus.VOIDED]: 500_000,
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

beforeEach(() => {
  listAllAdvanceRequests.mockReset().mockResolvedValue(envelope);
  getAdvanceBalances.mockReset().mockResolvedValue({ items: [], totalOutstanding: 0 });
});

describe('SIL-1394 — ô "Chờ phê duyệt" dùng token vàng pending', () => {
  it('mọi ô trạng thái PENDING mang --warning-text, không còn --ink-2', async () => {
    renderPage();
    await waitFor(() => expect(screen.getAllByText('An Nguyễn').length).toBeGreaterThan(0));
    expect(screen.getAllByText('Chờ phê duyệt').length).toBeGreaterThan(0);

    const cells = screen.getAllByText('Chờ phê duyệt');
    for (const label of cells) {
      // The label sits in the inner span; the token colour rides the root.
      const root = label.closest('span[style]') as HTMLElement;
      expect(root).toBeTruthy();
      expect(root.style.color).toContain('--warning-text');
      expect(root.style.color).not.toContain('--ink-2');
      expect(root.style.background).toBe('transparent');
    }
  });

  it('trạng thái đã xong giữ nguyên tam phân (ghi nhận = success, đã hủy = danger)', async () => {
    renderPage();
    // Gate on a row-only marker: the 'Đã ghi nhận' words also exist on the
    // synchronous KPI/filter chrome, which renders before the rows mount.
    await waitFor(() => expect(screen.getAllByText('Bình Trần').length).toBeGreaterThan(0));

    // Only the status CELLS wear a StatusText root (span[style]); the same
    // words also appear as KPI/filter labels without the styled root.
    const cellRoot = (label: string): HTMLElement[] =>
      screen.getAllByText(label)
        .map((el) => el.closest('span[style]') as HTMLElement | null)
        .filter((el): el is HTMLElement => el != null && el.style.color !== '');

    expect(cellRoot('Đã ghi nhận').length).toBeGreaterThan(0);
    for (const root of cellRoot('Đã ghi nhận')) {
      expect(root.style.color).toContain('--success-text');
    }
    expect(cellRoot('Đã hủy').length).toBeGreaterThan(0);
    for (const root of cellRoot('Đã hủy')) {
      expect(root.style.color).toContain('--danger-text');
    }
  });
});
