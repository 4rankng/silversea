import { useQuery, useQueryClient } from '@tanstack/react-query';
import { reportClient } from '../api/reportClient';
import { qk } from '../api/keys';
import type { ExtendedDashboardStats } from '../api/reportClient';
import type { DashboardWidgets, PnlReport, RenewalReminder } from '@tingting/shared';

export type { PnlReport, PnlTruck } from '@tingting/shared';
export type { ExtendedDashboardStats };

export function useDashboardStats() {
  return useQuery<ExtendedDashboardStats>({
    queryKey: qk.dashboard.main,
    queryFn: () => reportClient.getDashboard(),
    staleTime: 2 * 60 * 1000,
    retry: false,
    refetchOnWindowFocus: true,
  });
}

export function usePnlReport(month: number, year: number) {
  return useQuery<PnlReport>({
    queryKey: qk.dashboard.pnl(month, year),
    queryFn: () => reportClient.getPnl(month, year),
    staleTime: 5 * 60 * 1000,
  });
}

export function useDashboardWidgets(month: number, year: number) {
  return useQuery<DashboardWidgets>({
    queryKey: qk.dashboard.widgets(month, year),
    queryFn: () => reportClient.getDashboardWidgets(month, year),
    staleTime: 60 * 1000,
  });
}

export function useYearlyPnl(year: number) {
  const queryClient = useQueryClient();
  return useQuery<(PnlReport | null)[]>({
    queryKey: qk.dashboard.yearlyPnl(year),
    queryFn: async () => {
      const reports = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          reportClient.getPnl(i + 1, year).catch(() => null),
        ),
      );
      // SIL-1410 — 1 nguồn sự thật cho doanh thu: the yearly batch seeds the
      // per-month entries (qk.dashboard.pnl) that the header line and KPI
      // card read, so the chart mark, the KPI card and the header can never
      // hold two snapshots of the same month.
      for (const [index, report] of reports.entries()) {
        if (report) queryClient.setQueryData(qk.dashboard.pnl(index + 1, year), report);
      }
      return reports;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useRenewalReminders() {
  return useQuery<RenewalReminder[]>({
    queryKey: qk.dashboard.renewalReminders,
    queryFn: () => reportClient.getRenewals(),
    staleTime: 5 * 60 * 1000,
  });
}

export function useDistributionHistory() {
  return useQuery({
    queryKey: qk.dashboard.distributionHistory,
    queryFn: () => reportClient.getDistributionHistory(),
    staleTime: 5 * 60 * 1000,
  });
}
