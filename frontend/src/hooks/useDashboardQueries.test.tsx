import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { PnlReport } from '@tingting/shared';
import { usePnlReport, useYearlyPnl } from './useDashboardQueries';

const { reportClient } = vi.hoisted(() => ({ reportClient: { getPnl: vi.fn() } }));
vi.mock('../api/reportClient', () => ({ reportClient }));

// SIL-1410 — 'thống nhất SQL aggregation doanh thu': the chart's yearly batch
// and the header/KPI month read share ONE cache generation per month, so the
// chart mark ('185,5 Tr'), the KPI card and the header line can never render
// two snapshots of the same month.

beforeEach(() => {
  reportClient.getPnl.mockReset();
});

describe('useYearlyPnl seeds the per-month PnL entries (1 nguồn sự thật)', () => {
  it('a month read after the batch consumes the batch entry — 12 fetches, not 13', async () => {
    reportClient.getPnl.mockImplementation((month: number) =>
      Promise.resolve({ month, totalRevenue: month * 1_000_000 } as unknown as PnlReport),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const yearly = renderHook(() => useYearlyPnl(2026), { wrapper });
    await waitFor(() => expect(yearly.result.current.isSuccess).toBe(true));
    expect(yearly.result.current.data).toHaveLength(12);
    expect(reportClient.getPnl).toHaveBeenCalledTimes(12);

    const monthly = renderHook(() => usePnlReport(11, 2026), { wrapper });
    await waitFor(() => expect(monthly.result.current.data).toBeTruthy());
    expect(monthly.result.current.data?.totalRevenue).toBe(11_000_000);
    // The month read consumed the batch's seeded entry — no extra fetch.
    expect(reportClient.getPnl).toHaveBeenCalledTimes(12);
  });

  it('a later batch generation replaces the month entry — chart and KPI converge', async () => {
    let totalRevenue = 181_000_000;
    reportClient.getPnl.mockImplementation(() =>
      Promise.resolve({ totalRevenue } as unknown as PnlReport),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const monthly = renderHook(() => usePnlReport(11, 2026), { wrapper });
    await waitFor(() => expect(monthly.result.current.data?.totalRevenue).toBe(181_000_000));

    // The yearly batch lands afterwards with a newer generation of the month.
    totalRevenue = 185_500_000;
    const yearly = renderHook(() => useYearlyPnl(2026), { wrapper });
    await waitFor(() => expect(yearly.result.current.isSuccess).toBe(true));

    await waitFor(() => expect(monthly.result.current.data?.totalRevenue).toBe(185_500_000));
  });
});
