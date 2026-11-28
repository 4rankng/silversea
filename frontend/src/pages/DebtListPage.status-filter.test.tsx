/**
 * SIL-1322 (KB §6.4 K6.43) — the summary-band counts are filter controls.
 *
 * Pressing "N quá hạn" must narrow the table to exactly the customers the chip
 * counts (contractual overdue: cột QUÁ HẠN, maxOverdueDays > 0 — never an aging
 * band), with the chip lighting its active state, the URL round-tripping
 * ?status=, and "Tất cả" / re-press returning to the full list. The "rủi ro
 * cao" chip is the same family and filters the same way. The two chip filters
 * and the aging-bucket cards are one filter model — one active mode at a time.
 *
 * The getCustomerAging mock is a MINI-SERVER: it applies the same status/bucket
 * predicates as backend/src/services/aging.service.ts, so every assertion reads
 * the observable contract (which rows the table shows) instead of request
 * payloads — a cleared filter legitimately refetches nothing (the query key
 * returns to a cached one).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCustomerAging = vi.fn();
const getBlob = vi.fn();
const getPhoiPhieuReport = vi.hoisted(() => vi.fn());

vi.mock('../api/financialClient', () => ({
  financialClient: { getCustomerAging: (...args: unknown[]) => getCustomerAging(...args) },
}));

vi.mock('../api/phoiPhieuClient', () => ({
  getPhoiPhieuReport: (...args: unknown[]) => getPhoiPhieuReport(...args),
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: { userId: 7, role: 'ACCOUNTANT' } }),
}));

vi.mock('../lib/api', () => ({
  api: { getBlob: (...args: unknown[]) => getBlob(...args) },
}));

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock('../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
  useListAnimations: () => ({ rootRef: { current: null } }),
  useCounterAnimation: () => ({ animateCounters: vi.fn() }),
}));

vi.mock('../hooks/usePrefersReducedMotion', () => ({
  usePrefersReducedMotion: () => true,
}));

import DebtListPage from './DebtListPage';

const customer = (
  id: number,
  name: string,
  totalOutstanding: number,
  maxOverdueDays: number,
  aging: { current: number; d30: number; d60: number; over90: number },
) => ({
  customerId: id,
  customerName: name,
  contactInfo: null,
  linkedSupplierId: null,
  linkedSupplierApBalance: 0,
  netBalance: totalOutstanding,
  totalOutstanding,
  aging,
  maxOverdueDays,
});

// The audit's shape (SIL-1322 repro): three contractual-overdue customers
// (35/35/29 days — YUANFANG sits in the 0–30 aging band WITH in-term rows,
// which is exactly why aging buckets can't express this filter) plus one
// in-term customer. LOGCOM carries an over90 balance → the "rủi ro cao" one.
const rows = [
  customer(1, 'Long Minh', 12_000_000, 35, { current: 12_000_000, d30: 0, d60: 0, over90: 0 }),
  customer(2, 'LOGCOM', 8_000_000, 35, { current: 0, d30: 0, d60: 0, over90: 8_000_000 }),
  customer(3, 'YUANFANG', 4_000_000, 29, { current: 4_000_000, d30: 0, d60: 0, over90: 0 }),
  customer(4, 'An Phát', 2_000_000, 0, { current: 2_000_000, d30: 0, d60: 0, over90: 0 }),
];

const envelope = {
  customers: rows,
  page: 1,
  limit: 25,
  total: rows.length,
  totalPages: 1,
  totals: {
    total: 26_000_000, current: 18_000_000, d30: 0, d60: 0, over90: 8_000_000,
    currentCusts: 3, d30Custs: 0, d60Custs: 0, over90Custs: 1,
    overdueCount: 3, highRiskCount: 1,
  },
};

function agingResponse(params?: Record<string, unknown>) {
  let customers = rows;
  if (params?.status === 'overdue') {
    customers = customers.filter((r) => r.totalOutstanding > 0 && r.maxOverdueDays > 0);
  } else if (params?.status === 'highRisk') {
    customers = customers.filter((r) => r.totalOutstanding > 0 && (r.aging.over90 > 0 || r.totalOutstanding > 100_000_000));
  } else if (params?.bucket === 'current') {
    customers = customers.filter((r) => r.totalOutstanding > 0 && r.aging.current > 0);
  }
  return { ...envelope, customers, total: customers.length };
}

let latestSearch = '';
function SearchProbe() {
  latestSearch = useLocation().search;
  return null;
}

function renderPage(entry = '/') {
  latestSearch = '';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <SearchProbe />
        <DebtListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function lastCallParams() {
  // The card-380 summary section fetches the same endpoint with limit 500 for
  // its còn-nợ join; those calls are not the page's own paging behaviour.
  const calls = getCustomerAging.mock.calls.filter(
    (call) => (call[0] as { limit?: number } | undefined)?.limit !== 500,
  );
  return calls[calls.length - 1]?.[0] as Record<string, unknown> | undefined;
}

beforeEach(() => {
  getCustomerAging.mockReset().mockImplementation(async (params?: Record<string, unknown>) => agingResponse(params));
  getBlob.mockReset();
  getPhoiPhieuReport.mockReset().mockResolvedValue({ rows: [], grand: null });
});

describe('SIL-1322 summary-band chip filters (K6.43)', () => {
  it('the "3 quá hạn" chip is a real filter control: press → only the overdue customers listed, active state, URL synced', async () => {
    renderPage();
    await screen.findAllByText('An Phát');

    const chip = screen.getByRole('button', { name: '3 quá hạn' });
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    expect(chip.className).not.toContain('is-active');

    fireEvent.click(chip);

    // Exactly the set the chip counts — the in-term customer leaves the table,
    // and YUANFANG (29 ngày quá hạn inside the 0–30 aging band) stays in.
    await waitFor(() => expect(screen.queryAllByText('An Phát')).toHaveLength(0));
    expect(screen.queryAllByText('YUANFANG').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Long Minh').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('LOGCOM').length).toBeGreaterThan(0);
    // Fresh query key → the request really carries the filter.
    expect(lastCallParams()).toMatchObject({ status: 'overdue' });
    expect(lastCallParams()?.bucket).toBeUndefined();
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    expect(chip.className).toContain('is-active');
    expect(latestSearch).toContain('status=overdue');
  });

  it('re-pressing the active chip returns to the full list and drops the URL param', async () => {
    renderPage();
    await screen.findAllByText('An Phát');

    fireEvent.click(screen.getByRole('button', { name: '3 quá hạn' }));
    await waitFor(() => expect(screen.queryAllByText('An Phát')).toHaveLength(0));

    fireEvent.click(screen.getByRole('button', { name: '3 quá hạn' }));
    await waitFor(() => expect(screen.queryAllByText('An Phát').length).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: '3 quá hạn' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: '3 quá hạn' }).className).not.toContain('is-active');
    expect(latestSearch).not.toContain('status=');
  });

  it('the "rủi ro cao" chip filters the same way (status=highRisk)', async () => {
    renderPage();
    await screen.findAllByText('An Phát');

    fireEvent.click(screen.getByRole('button', { name: '1 rủi ro cao' }));

    await waitFor(() => expect(screen.queryAllByText('Long Minh')).toHaveLength(0));
    expect(screen.queryAllByText('LOGCOM').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('An Phát')).toHaveLength(0);
    expect(lastCallParams()).toMatchObject({ status: 'highRisk' });
    expect(screen.getByRole('button', { name: '1 rủi ro cao' }).getAttribute('aria-pressed')).toBe('true');
    expect(latestSearch).toContain('status=highRisk');
  });

  it('chip and aging bucket are one filter model: a bucket press clears the chip filter and vice versa', async () => {
    renderPage();
    await screen.findAllByText('An Phát');

    fireEvent.click(screen.getByRole('button', { name: '3 quá hạn' }));
    await waitFor(() => expect(screen.queryAllByText('An Phát')).toHaveLength(0));

    fireEvent.click(screen.getByRole('button', { name: /Tuổi nợ 0/ }));
    await waitFor(() => expect(lastCallParams()).toMatchObject({ bucket: 'current' }));
    expect(lastCallParams()?.status).toBeUndefined();
    expect(screen.getByRole('button', { name: '3 quá hạn' }).getAttribute('aria-pressed')).toBe('false');
    expect(latestSearch).not.toContain('status=');

    // Pressing the chip again REPLACES the bucket view — the table lands back
    // on exactly the three overdue customers (An Phát leaves again).
    fireEvent.click(screen.getByRole('button', { name: '3 quá hạn' }));
    await waitFor(() => expect(screen.queryAllByText('An Phát')).toHaveLength(0));
    expect(screen.queryAllByText('YUANFANG').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '3 quá hạn' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('"Tất cả" clears the chip filter and its active state', async () => {
    renderPage();
    await screen.findAllByText('An Phát');

    fireEvent.click(screen.getByRole('button', { name: '3 quá hạn' }));
    await waitFor(() => expect(screen.queryAllByText('An Phát')).toHaveLength(0));

    fireEvent.click(screen.getByRole('button', { name: /Tất cả/ }));
    await waitFor(() => expect(screen.queryAllByText('An Phát').length).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: '3 quá hạn' }).getAttribute('aria-pressed')).toBe('false');
    expect(latestSearch).not.toContain('status=');
  });

  it('seeds the filter from ?status= the way ?filter= deep-links seed buckets', async () => {
    renderPage('/?status=overdue&asOf=2026-11-28');
    await screen.findAllByText('Long Minh');

    expect(lastCallParams()).toMatchObject({ status: 'overdue', asOfDate: '2026-11-28' });
    expect(screen.queryAllByText('An Phát')).toHaveLength(0);
    expect(screen.getByRole('button', { name: '3 quá hạn' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /Tất cả/ }).className).not.toContain('is-active');
  });
});
