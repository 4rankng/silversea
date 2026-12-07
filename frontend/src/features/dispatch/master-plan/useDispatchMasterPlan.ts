import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ShipmentStatus } from '@tingting/shared';
import { isLclLotRow } from './lclLot';
import {
  listShipments,
  type ShipmentAllocationFilter,
  type ShipmentListItem,
  type ShipmentListResponse,
  type ShipmentPlateStatusFilter,
} from '../../../api/shipmentClient';
import {
  listZoneTruckPresence,
  type ZoneTruckPresenceItem,
} from '../../../api/dispatchPlanningClient';
import { configClient } from '../../../api/configClient';
import { useAutoRefresh } from '../../../hooks/useAutoRefresh';
import { businessDateISO } from '../../../lib/format';
import { onDispatchPlanDataChanged } from '../dispatchPlanDataSync';

const PAGE_SIZE = 20;

export interface MasterPlanFilters {
  q: string;
  tradeDirection: 'IMPORT' | 'EXPORT' | '';
  allocationStatus: ShipmentAllocationFilter | '';
  /** K4.7 (SIL-952): Biển số scope ('' = Tất cả) over active fulfillments'
   *  planned plates — 'Đã gán biển' / 'Chưa gán biển'. */
  plateStatus: ShipmentPlateStatusFilter | '';
  deliveryDateFrom: string;
  deliveryDateTo: string;
  portIds: number[];
  carrierKeys: string[];
  /** Card 171026154000: Loại hàng scope ('' = Tất cả). Server-side active-LCL-
   *  fulfillment filter (`buildDispatchCargoScopePredicate`) so the Hàng lẻ
   *  pick reaches across every page; the hook additionally narrows the loaded
   *  rows through `isLclLotRow` — the same predicate the CHỌN LÔ checkbox
   *  renders — so the pick, the chip and the checkboxes agree by construction. */
  cargoMode: 'FCL' | 'LCL' | '';
}

export const EMPTY_MASTER_PLAN_FILTERS: MasterPlanFilters = {
  q: '',
  tradeDirection: '',
  allocationStatus: '',
  plateStatus: '',
  deliveryDateFrom: '',
  deliveryDateTo: '',
  portIds: [],
  carrierKeys: [],
  cargoMode: '',
};

/** Shared list query for the master-plan board: the operational status range
 * (READY_FOR_DISPATCH → COMPLETED — mirrors the dispatch queue / detail-plan
 * gates so a lot never vanishes from the planning board mid-life; 2026-09-05
 * customer report: fully completed 1-container lot missing) plus the screen's
 * filters. The hook's page fetch and `masterPlanExport`'s all-pages walk both
 * build their request here, so an exported worksheet can never diverge from
 * the rows on screen. `q` is optional because the hook passes its debounced
 * value instead of the raw `filters.q`. */
export function masterPlanListParams(
  filters: { q?: string } & Omit<MasterPlanFilters, 'q'>,
  page: number,
  limit: number,
  includeDispatchSummary = false,
): Parameters<typeof listShipments>[0] {
  return {
    status: [
      ShipmentStatus.READY_FOR_DISPATCH,
      ShipmentStatus.DISPATCHED,
      ShipmentStatus.IN_TRANSIT,
      ShipmentStatus.COMPLETED,
    ],
    page,
    limit,
    ...(filters.q ? { q: filters.q } : {}),
    ...(filters.tradeDirection ? { tradeDirection: filters.tradeDirection } : {}),
    ...(filters.allocationStatus ? { allocationStatus: filters.allocationStatus } : {}),
    ...(filters.plateStatus ? { plateStatus: filters.plateStatus } : {}),
    ...(filters.deliveryDateFrom ? { deliveryDateFrom: filters.deliveryDateFrom } : {}),
    ...(filters.deliveryDateTo ? { deliveryDateTo: filters.deliveryDateTo } : {}),
    ...(filters.portIds.length > 0 ? { portIds: filters.portIds } : {}),
    ...(filters.carrierKeys.length > 0 ? { carrierKeys: filters.carrierKeys } : {}),
    ...(filters.cargoMode ? { cargoMode: filters.cargoMode } : {}),
    ...(includeDispatchSummary ? { includeDispatchSummary: true } : {}),
  };
}

/**
 * Data hook for the dispatch master-plan screen ("Kế hoạch Tổng quát"):
 * the full operational range (READY_FOR_DISPATCH through COMPLETED) so a lot
 * stays visible after it dispatches or completes, server-side filters +
 * pagination, with a request-id race guard so a slow earlier response can
 * never overwrite a newer one (request-id race guard).
 */
export function useDispatchMasterPlan() {
  const [filters, setFilters] = useState<MasterPlanFilters>(EMPTY_MASTER_PLAN_FILTERS);
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<ShipmentListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [dispatchSummary, setDispatchSummary] = useState<ShipmentListResponse['dispatchSummary']>(undefined);
  const requestIdRef = useRef(0);

  // Zone truck presence for today: advisory panel showing OWN trucks.
  const [zones, setZones] = useState<Array<{ code: string; label: string; isDefault?: boolean }>>([]);
  const [presence, setPresence] = useState<{ zone: string; zoneLabel: string; date: string; items: ZoneTruckPresenceItem[] } | null>(null);
  const presenceRequestIdRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    configClient.getDispatchZones()
      .then((res) => { if (!cancelled) setZones(res.items); })
      .catch(() => { /* no taxonomy → no presence panel */ });
    return () => { cancelled = true; };
  }, []);
  // Pin the presence advisory to the default-flagged dispatch zone (BE sets
  // the flag per zone row — port-names ruling: selection rides data, never a
  // slug literal); fall back to the first active zone when nothing is flagged.
  const presenceZone = zones.find((zone) => zone.isDefault)?.code || zones[0]?.code || '';
  useEffect(() => {
    if (!presenceZone) { setPresence(null); return; }
    const requestId = ++presenceRequestIdRef.current;
    listZoneTruckPresence({ zone: presenceZone, date: businessDateISO() })
      .then((response) => {
        if (presenceRequestIdRef.current !== requestId) return;
        setPresence(response);
      })
      .catch(() => {
        if (presenceRequestIdRef.current !== requestId) return;
        setPresence(null);
      });
  }, [presenceZone, refreshKey]);

  // Debounce the free-text search so typing doesn't fire a request per keystroke.
  const [debouncedQ, setDebouncedQ] = useState(filters.q);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(filters.q), 300);
    return () => window.clearTimeout(timer);
  }, [filters.q]);

  const viewSignatureRef = useRef<string | null>(null);
  useEffect(() => {
    const requestId = ++requestIdRef.current;
    const viewSignature = JSON.stringify([
      page, debouncedQ, filters.tradeDirection, filters.allocationStatus, filters.plateStatus,
      filters.deliveryDateFrom, filters.deliveryDateTo, filters.portIds, filters.carrierKeys,
      filters.cargoMode,
    ]);
    // Keep inline note drafts and open note dialogs mounted on periodic
    // refresh. Only an explicit change of the viewed rows needs a skeleton.
    if (viewSignatureRef.current !== viewSignature) setLoading(true);
    viewSignatureRef.current = viewSignature;
    setError(null);
    // Fields are enumerated (not spread) so the debounce stays the only gate
    // on q: the dep array below lists exactly these filter fields, and the
    // object literal is type-checked against MasterPlanFilters — a new field
    // must be added here and to the array in the same change.
    listShipments(masterPlanListParams({
      q: debouncedQ,
      tradeDirection: filters.tradeDirection,
      allocationStatus: filters.allocationStatus,
      plateStatus: filters.plateStatus,
      deliveryDateFrom: filters.deliveryDateFrom,
      deliveryDateTo: filters.deliveryDateTo,
      portIds: filters.portIds,
      carrierKeys: filters.carrierKeys,
      cargoMode: filters.cargoMode,
    }, page, PAGE_SIZE, true))
      .then((response) => {
        if (requestIdRef.current !== requestId) return;
        setItems(response.items);
        setTotal(response.total);
        setDispatchSummary(response.dispatchSummary);
        setLoading(false);
      })
      .catch(() => {
        if (requestIdRef.current !== requestId) return;
        setError('Không thể tải danh sách lô hàng. Vui lòng thử lại.');
        setLoading(false);
      });
  }, [page, debouncedQ, filters.tradeDirection, filters.allocationStatus, filters.plateStatus, filters.deliveryDateFrom, filters.deliveryDateTo, filters.portIds, filters.carrierKeys, filters.cargoMode, refreshKey]);

  const updateFilters = useCallback((patch: Partial<MasterPlanFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
  }, []);

  /** Show the saved row immediately, then reconcile without accepting pre-save reads. */
  const replaceItem = useCallback((updated: ShipmentListItem) => {
    requestIdRef.current += 1;
    setItems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    setRefreshKey((value) => value + 1);
  }, []);

  const refetch = useCallback(() => {
    setRefreshKey((value) => value + 1);
  }, []);

  // 27.8 trial regression 2026-08-29: the dispatcher queue kept showing a
  // shipment as "Đã phân xe" / "Đang chạy" after the driver completed the
  // trip and the shipment was promoted server-side. The default TanStack
  // 5-minute staleTime plus `refetchOnWindowFocus: false` was the root
  // cause; this hook fires `refetch()` every 30 s while the tab is visible
  // and once on visibility regain so the dispatcher screen stays in sync
  // with the driver app's "Hoàn thành chuyến" action.
  useAutoRefresh(refetch, 30_000);

  // CTO 08/12 two-way allocation sync — writes from the detail board (the
  // Điều phối cell assign editor, plate save, hủy phân xe) and other tabs
  // re-derive the Phân bổ counts here within one debounced background read
  // instead of waiting for the 30s timer.
  const syncRefreshTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const unsubscribe = onDispatchPlanDataChanged(() => {
      if (syncRefreshTimerRef.current != null) window.clearTimeout(syncRefreshTimerRef.current);
      syncRefreshTimerRef.current = window.setTimeout(() => {
        syncRefreshTimerRef.current = null;
        setRefreshKey((value) => value + 1);
      }, 300);
    });
    return () => {
      unsubscribe();
      if (syncRefreshTimerRef.current != null) window.clearTimeout(syncRefreshTimerRef.current);
    };
  }, []);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Card 171026154000 (master-plan Loại hàng): the pick is ALSO sent to the
  // API (masterPlanListParams → buildDispatchCargoScopePredicate) so Hàng lẻ
  // reaches across every page. This local pass re-narrows the loaded rows
  // through `isLclLotRow` — the exact predicate the CHỌN LÔ checkbox renders
  // and the Sản lượng "Lẻ: N lô" count projects per row — so a pick can never
  // strand a checkbox row or hide one the header counted, even on a payload
  // fetched between the filter write and the server's scope switch.
  const visibleItems = useMemo(
    () => (filters.cargoMode === ''
      ? items
      : items.filter((item) => isLclLotRow(item) === (filters.cargoMode === 'LCL'))),
    [items, filters.cargoMode],
  );

  return {
    filters,
    updateFilters,
    page,
    setPage,
    items: visibleItems,
    total,
    totalPages,
    loading,
    error,
    refetch,
    replaceItem,
    pageSize: PAGE_SIZE,
    dispatchSummary,
    presence,
  };
}
