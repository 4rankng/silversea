import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { ApiError } from '../../lib/api/errors';
import { raceWithTimeout, TimeoutError } from '../../lib/api/withTimeout';
import { customerServiceFinanceClient } from '../../api/customerServiceFinanceClient';
import { configClient } from '../../api/configClient';
import { qk } from '../../api/keys';
import type { AccountingWorkspaceUrlState } from './accountingWorkspaceTypes';
import type {
  DepositWeeklySummary,
  MoneyAlertsSummary,
  PayablesSummary,
  ProfitabilitySummary,
  ReceivablesSummary,
} from './accountingWorkspaceTypes';

/** SIL-1386 — the "Thông báo Quỹ" card latched its em dash until a manual
 *  'Tải lại' whenever the cold money-alerts read failed once (the production
 *  QueryClient sets `retry: false` globally in main.tsx) or hung (the
 *  transport has no timeout). Per the login-504 precedent
 *  (lib/api/login-resilience.ts): bound the request below the nginx 60s
 *  proxy_read_timeout / DB statement_timeout kill windows and retry exactly
 *  ONE time on transient failures only — business rejections (4xx) are never
 *  retried. The global defaults stay untouched. */
export const MONEY_ALERTS_TIMEOUT_MS = 30_000;
export const MONEY_ALERTS_RETRY_DELAY_MS = 600;

/** Exactly ONE retry on transient cold failures only — react-query calls this
 *  with failureCount 0 first. Transient classes: a stalled request, a dropped
 *  connection (fetch TypeError), a gateway 502/503/504, or a 500
 *  (statement_timeout kill on the coldest read). */
export function moneyAlertsRetry(failureCount: number, error: Error): boolean {
  if (failureCount >= 1) return false;
  if (error instanceof TimeoutError) return true;
  if (error instanceof TypeError) return true; // fetch network failure
  return error instanceof ApiError && error.status >= 500;
}

/** SIL-1386 — the money-alerts query definition with its per-query
 *  resilience (timeout + one transient retry). Split out so tests can pin
 *  the resilience on the definition itself. */
export function moneyAlertsQueryOptions(asOf: string) {
  return {
    queryKey: qk.accounting.moneyAlerts(asOf),
    queryFn: () =>
      raceWithTimeout(
        api.get<MoneyAlertsSummary>(
          `/accounting/money-alerts?asOfDate=${encodeURIComponent(asOf)}`,
        ),
        MONEY_ALERTS_TIMEOUT_MS,
      ),
    retry: moneyAlertsRetry,
    retryDelay: MONEY_ALERTS_RETRY_DELAY_MS,
  };
}

export function useAccountingWorkspaceQueries(state: AccountingWorkspaceUrlState) {
  const receivables = useQuery({
    queryKey: qk.accounting.receivables(state.to),
    queryFn: () =>
      api.get<ReceivablesSummary>(
        `/reports/receivables-summary?asOfDate=${encodeURIComponent(state.to)}`,
      ),
  });

  const payables = useQuery({
    queryKey: qk.accounting.payables(state.to),
    queryFn: () =>
      api.get<PayablesSummary>(
        `/reports/payables-summary?asOfDate=${encodeURIComponent(state.to)}`,
      ),
  });

  // Card 369 — weekly container-deposit series for the overview chart. Keyed
  // on the full selected range so a range change refetches chart and cards
  // together; only the overview view renders it.
  const depositWeekly = useQuery({
    queryKey: qk.accounting.depositWeekly(state.from, state.to),
    queryFn: () =>
      api.get<DepositWeeklySummary>(
        `/accounting/deposits/weekly-summary?from=${encodeURIComponent(state.from)}&to=${encodeURIComponent(state.to)}`,
      ),
    enabled: state.activeView === 'overview',
  });

  // Card 370 — one aggregated money-alerts snapshot (fund balances, due-debt
  // groups, the three alert strips) for the overview money block; only the
  // overview view renders it. SIL-1386: rides the per-query resilience in
  // moneyAlertsQueryOptions (timeout + one transient retry) so a cold
  // failure self-heals instead of latching the em dash.
  const moneyAlerts = useQuery({
    ...moneyAlertsQueryOptions(state.to),
    enabled: state.activeView === 'overview',
  });

  const profitability = useQuery({
    queryKey: qk.accounting.profitability(state.month, state.year),
    queryFn: () =>
      api.get<ProfitabilitySummary>(
        `/reports/profitability?month=${state.month}&year=${state.year}&dimension=CUSTOMER&page=1&limit=1`,
      ),
  });

  const transportRegister = useQuery({
    queryKey: qk.accounting.transportRegister({
      from: state.from,
      to: state.to,
      page: state.transportPage,
      search: state.appliedTransportSearch,
      customerId: state.customerId ?? null,
      carrierId: state.carrierId ?? null,
      ownership: state.ownership ?? '',
      readiness: state.readiness ?? '',
      sortBy: state.transportSortBy ?? '',
      sortDir: state.transportSortDir ?? '',
    }),
    queryFn: () =>
      customerServiceFinanceClient.getAccountingTransportRegister({
        from: state.from,
        to: state.to,
        page: state.transportPage,
        limit: 25,
        search: state.appliedTransportSearch || undefined,
        customerId: state.customerId,
        carrierId: state.carrierId,
        ownership: state.ownership,
        readiness: state.readiness,
        sortBy: state.transportSortBy,
        sortDir: state.transportSortDir,
      }),
    enabled: state.activeView === 'transport',
  });

  // The two populations come from two different sources on purpose: the
  // customers list serves billing parties (non-carriers only since 2026-10-03)
  // while the carrier filter must enumerate nhà xe, which live in
  // customers.isCarrier. bootstrap.externalCarriers is that carrier list —
  // reading both out of one unfiltered array is what made them merge.
  const transportCustomers = useQuery({
    queryKey: qk.catalogs.allCustomers,
    queryFn: () => configClient.getAllCustomers(),
    staleTime: 5 * 60 * 1000,
    enabled: state.activeView === 'transport',
  });

  const transportCarriers = useQuery({
    queryKey: qk.allCarriers,
    queryFn: () => configClient.getAllCarriers(),
    staleTime: 5 * 60 * 1000,
    enabled: state.activeView === 'transport',
  });

  return {
    receivables,
    payables,
    depositWeekly,
    moneyAlerts,
    profitability,
    transportRegister,
    transportCustomers,
    transportCarriers,
    hasOverviewError:
      receivables.isError || payables.isError || profitability.isError
      || depositWeekly.isError || moneyAlerts.isError,
  };
}
