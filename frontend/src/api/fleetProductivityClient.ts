import { api } from '../lib/api';
import type {
  DailyFleetProductivityResponse,
  MonthlyFleetProductivityResponse,
} from '@tingting/shared';

export const fleetProductivityClient = {
  async getDaily(date: string): Promise<DailyFleetProductivityResponse> {
    const res = await api.get<{ success: boolean; data: DailyFleetProductivityResponse }>(
      `/fleet/productivity/daily?date=${encodeURIComponent(date)}`
    );
    return res.data;
  },

  async getMonthly(
    year: number,
    month: number,
    truckId?: number
  ): Promise<MonthlyFleetProductivityResponse> {
    const params = new URLSearchParams({
      year: String(year),
      month: String(month),
    });
    if (truckId != null) {
      params.set('truckId', String(truckId));
    }
    const res = await api.get<{ success: boolean; data: MonthlyFleetProductivityResponse }>(
      `/fleet/productivity/monthly?${params.toString()}`
    );
    return res.data;
  },

  getMonthlyExportBlob(year: number, month: number, truckId?: number): Promise<Blob> {
    // Authenticated download (card 346): api.getBlob carries the Bearer token —
    // the old getMonthlyExportUrl + window.open navigation sent NO Authorization
    // header and the export always failed with "Token không hợp lệ".
    // QA 29 Nov 006 REP-02: a selected tractor rides the query so the
    // workbook matches the filtered screen (route already parses truckId).
    const suffix = truckId != null ? `&truckId=${truckId}` : '';
    return api.getBlob(`/fleet/productivity/monthly/export?year=${year}&month=${month}${suffix}`);
  },

  getDailyExportBlob(date: string): Promise<Blob> {
    // Same authenticated blob download as the monthly export (card 346).
    return api.getBlob(`/fleet/productivity/daily/export?date=${encodeURIComponent(date)}`);
  },
};
