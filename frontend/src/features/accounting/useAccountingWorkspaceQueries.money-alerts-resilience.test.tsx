// SIL-1386 — per-query resilience of the money-alerts ("Thông báo Quỹ")
// query. The card latched its em dash until a manual 'Tải lại' whenever the
// cold read failed once (the production QueryClient sets `retry: false`
// globally — main.tsx) or hung (the transport has no timeout). These tests
// pin the resilience ON THE QUERY DEFINITION: a transient cold failure
// self-heals with exactly one retry, a stalled request settles with
// TimeoutError instead of hanging isLoading forever, and business
// rejections (4xx) are never retried. The global defaults stay untouched.
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { ApiError } from '../../lib/api/errors';
import { TimeoutError } from '../../lib/api/withTimeout';
import type { AccountingWorkspaceUrlState, MoneyAlertsSummary } from './accountingWorkspaceTypes';
import {
  MONEY_ALERTS_TIMEOUT_MS,
  moneyAlertsQueryOptions,
  moneyAlertsRetry,
  useAccountingWorkspaceQueries,
} from './useAccountingWorkspaceQueries';

const { get, moneyAlertsGet } = vi.hoisted(() => ({ get: vi.fn(), moneyAlertsGet: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: { get, fileCommandFingerprint: vi.fn() } }));

const summary: MoneyAlertsSummary = {
  funds: { tm: 1_000_000, company: 2_000_000, reserve: 3_000_000 },
  dueDebtGroups: [],
  unrefundedDeposits: { count: 0, amount: 0 },
  overdueDebt: { customers: 0, amount: 0 },
  fundNegative: false,
};

const state: AccountingWorkspaceUrlState = {
  activeView: 'overview',
  today: '2026-11-29',
  from: '2026-11-01',
  to: '2026-11-29',
  month: 11,
  year: 2026,
  transportPage: 1,
  transportSearch: '',
  appliedTransportSearch: '',
};

function renderQueries() {
  // Same defaults as the production client (main.tsx) — global `retry: false`
  // is the baseline the money-alerts query must opt out of per query.
  const client = new QueryClient({
    defaultOptions: { queries: { networkMode: 'always', retry: false, staleTime: 0 } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useAccountingWorkspaceQueries(state), { wrapper });
}

beforeEach(() => {
  get.mockReset();
  moneyAlertsGet.mockReset();
  get.mockImplementation((path: string) =>
    String(path).includes('/accounting/money-alerts')
      ? moneyAlertsGet()
      : Promise.resolve({}));
});

describe('SIL-1386 — moneyAlerts query definition carries its resilience', () => {
  it('pins timeout + one transient retry on the definition, below the 60s kill windows', () => {
    const options = moneyAlertsQueryOptions('2026-11-29');
    expect(options.retry).toBe(moneyAlertsRetry);
    // nginx proxy_read_timeout and the DB statement_timeout are both 60s —
    // the bound must fire before them so the retry gets its own full window.
    expect(MONEY_ALERTS_TIMEOUT_MS).toBeLessThan(60_000);
  });

  it('retries transient cold-failure classes exactly once, never a 4xx', () => {
    expect(moneyAlertsRetry(0, new TimeoutError())).toBe(true);
    expect(moneyAlertsRetry(0, new TypeError('fetch failed'))).toBe(true);
    expect(moneyAlertsRetry(0, new ApiError(500, {}, 'statement timeout'))).toBe(true);
    expect(moneyAlertsRetry(0, new ApiError(502, {}, 'bad gateway'))).toBe(true);
    expect(moneyAlertsRetry(0, new ApiError(504, {}, 'gateway time-out'))).toBe(true);
    // ONE retry only — the second failure is terminal.
    expect(moneyAlertsRetry(1, new TimeoutError())).toBe(false);
    // Business rejections are never retried (login-resilience precedent).
    expect(moneyAlertsRetry(0, new ApiError(403, {}, 'forbidden'))).toBe(false);
    expect(moneyAlertsRetry(0, new ApiError(422, {}, 'invalid'))).toBe(false);
  });
});

describe('SIL-1386 — moneyAlerts behavior under the production retry baseline', () => {
  it('self-heals a transient cold failure with exactly one retry', async () => {
    moneyAlertsGet
      .mockRejectedValueOnce(new ApiError(504, {}, 'gateway time-out'))
      .mockResolvedValue(summary);
    const { result } = renderQueries();
    await waitFor(() => expect(result.current.moneyAlerts.isSuccess).toBe(true), { timeout: 5000 });
    expect(result.current.moneyAlerts.data).toEqual(summary);
    expect(moneyAlertsGet).toHaveBeenCalledTimes(2);
  });

  it('never retries a business rejection — one attempt, then isError', async () => {
    moneyAlertsGet.mockRejectedValue(new ApiError(403, {}, 'forbidden'));
    const { result } = renderQueries();
    await waitFor(() => expect(result.current.moneyAlerts.isError).toBe(true), { timeout: 5000 });
    expect(moneyAlertsGet).toHaveBeenCalledTimes(1);
  });

  it('bounds a stalled request with TimeoutError instead of hanging isLoading', async () => {
    vi.useFakeTimers();
    try {
      // Never settles — withResolvers keeps the promise typed without an
      // executor; the resolvers are deliberately dropped.
      const { promise: stalled } = Promise.withResolvers<MoneyAlertsSummary>();
      moneyAlertsGet.mockImplementation(() => stalled);
      const pending = moneyAlertsQueryOptions('2026-11-29').queryFn();
      const settled = pending.then(() => 'resolved', (error: unknown) => error);
      await vi.advanceTimersByTimeAsync(MONEY_ALERTS_TIMEOUT_MS);
      expect(await settled).toBeInstanceOf(TimeoutError);
    } finally {
      vi.useRealTimers();
    }
  });
});
