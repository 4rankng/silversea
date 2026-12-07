import { createDefaultDetailedPlanFilters, detailPlanQuery, detailPlanViewSignature, type DetailedPlanFilterState, type DetailPlanSortKey, type DetailPlanSortDirection } from './detailPlanFilters';
import { compareDetailPlanRows, nextDetailPlanSortState } from './detailedPlanSort';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAutoRefresh } from '../../../hooks/useAutoRefresh';
import { ensureFulfillmentFor } from './ensureFulfillment';
import type { DispatchClassification } from '@tingting/shared';
import {
  assignDispatchDetailPlate,
  assignDispatchDetailCarrier,
  completeDispatchExternalTrip,
  listDispatchDeliveryPointFacets,
  listDispatchDetailPlanRows,
  listDispatchDropoffPortFacets,
  listDispatchPickupPortFacets,
  listZoneTruckPresence,
  updateDispatchDetailEstimates,
  updateDispatchDetailPlan,
  type DispatchDetailPlanAssignmentCounts,
  type DispatchDetailPlanRow,
  type ZoneTruckPresenceItem,
} from '../../../api/dispatchPlanningClient';
import { configClient } from '../../../api/configClient';
import { useMonth } from '../../../hooks/useMonth';
import { useToastOptional } from '../../../components/shared/Toast';
import { billBookingReference } from '../../../lib/business-reference';
import { DISPATCH_VERSION_CONFLICT_MESSAGE, STALE_DATA_RELOAD_MESSAGE } from '../../../lib/version-conflict-messages';
import { dispatchShipment, updateCusShipmentContainerLine, type DispatchShipmentRequest } from '../../../api/shipmentClient';
import { detectIssueSoftConfirm, detectSaveSoftConfirm } from './dispatchSoftConfirm';
import { notifyDispatchPlanDataChanged, onDispatchPlanDataChanged } from '../dispatchPlanDataSync';

const PAGE_SIZE = 50;

/** QA 28/11 finding 04 — the save confirmation names the lot the way the
 *  dispatcher searched for it: Bill first, then Booking. The internal SHP
 *  shipment code is NEVER a fallback (house law: SHP-* never reaches the
 *  screen — BUG-07/finding 04); a row carrying no business reference at all
 *  reads the shared 'Chưa có số Bill/Booking' placeholder, which flags the
 *  data hole instead of leaking the internal code. Three call sites in this
 *  hook share the lockstep law; exported for the finding-04 pin test. */
export function lotBannerReference(row: DispatchDetailPlanRow): string {
  return billBookingReference(row.docs.billNumber, row.docs.bookingRef ?? null);
}

export { EMPTY_DETAILED_PLAN_FILTERS, createDefaultDetailedPlanFilters } from './detailPlanFilters';
export type { DetailedPlanFilterState, DetailPlanSortKey, DetailPlanSortDirection } from './detailPlanFilters';

/**
 * Data hook for the dispatch detail plan grid ("Kế hoạch Chi tiết Xe"):
 * server-side filters + cursor pagination over one-row-per-fulfillment data,
 * with the in-row plate-assignment mutation (optimistic update + rollback on
 * failure). Same request-id race guard pattern as useDispatchMasterPlan.
 */
export function useDispatchDetailPlan() {
  const { month, year } = useMonth();
  // SIL-591 (id 691) — the ghép-trả-ĐV cascade's outcome speaks through the
  // shared toast (success names the auto-issued siblings; a warning names
  // what stayed behind and why). Optional: the toast provider is absent in
  // isolated harnesses.
  const toastCtx = useToastOptional();
  const monthStamp = `${year}-${String(month).padStart(2, '0')}`;
  // FB-014 deep link: /dispatch-detail?q=<Số Bill/Booking>&date=<YYYY-MM-DD>
  // — a lot clicked on Kế hoạch Tổng quát lands here already scoped. Read
  // ONCE on mount; afterwards the filter bar owns the state (typing in the
  // search does not rewrite the URL).
  const [searchParams] = useSearchParams();
  const initialQ = searchParams.get('q') ?? '';
  const initialDateRaw = searchParams.get('date') ?? '';
  const initialDate = /^\d{4}-\d{2}-\d{2}$/.test(initialDateRaw) ? initialDateRaw : '';
  const [filters, setFilters] = useState<DetailedPlanFilterState>(() => {
    // Card 20260922_32: the board starts scoped to the topbar month — the
    // selector must mean something from the first paint (AC1), and the
    // range is visible in the filter bar's scope chip (AC2).
    const base = createDefaultDetailedPlanFilters();
    if (initialDate) {
      // Deep-linked single-day scope replaces the month bounds so the
      // clicked lot is visible regardless of which month the topbar is on.
      return { ...base, q: initialQ, date: initialDate, dateFrom: '', dateTo: '' };
    }
    return {
      ...base,
      q: initialQ,
      dateFrom: `${monthStamp}-01`,
      dateTo: `${monthStamp}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}`,
    };
  });

  // Card 20260922_32: later topbar month changes rewrite the range; the
  // screen's own presets/date input overwrite it afterwards (last writer
  // wins, both visible in the filter bar's scope chip).
  const lastSyncedMonthRef = useRef(monthStamp);
  useEffect(() => {
    if (lastSyncedMonthRef.current === monthStamp) return;
    lastSyncedMonthRef.current = monthStamp;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    setFilters((current) => ({
      ...current,
      date: '',
      dateFrom: `${monthStamp}-01`,
      dateTo: `${monthStamp}-${String(lastDay).padStart(2, '0')}`,
    }));
  }, [monthStamp, month, year]);  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<DispatchDetailPlanRow[]>([]);
  const [total, setTotal] = useState(0);
  // Card 20261008_3 + QA 28/11 UX-05 — the three assignment chips' counts
  // ride the grid response (full-set over the union of both branches), so
  // they refresh with the rows.
  const [assignmentStatusCounts, setAssignmentStatusCounts] = useState<DispatchDetailPlanAssignmentCounts>({ UNASSIGNED: 0, AWAITING_PLATE: 0, ASSIGNED: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<DetailPlanSortKey>(null);
  const [sortDirection, setSortDirection] = useState<DetailPlanSortDirection>('asc');
  const [lotBanner, setLotBanner] = useState<string | null>(null);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  // SIL-638 TC6.2 (id 742) — soft weight warning confirmation state
  const [pendingWeightWarning, setPendingWeightWarning] = useState<{
    message: string;
    confirm: () => Promise<void>;
    cancel: () => void;
  } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const requestIdRef = useRef(0);

  // Zone truck presence for the viewing date: advisory panel input, one
  // bounded query refetched only when the selected zone or date changes. The
  // active-zone list is the DB taxonomy; the panel follows the filter's zone
  // (or the first active zone when unfiltered).
  const [zones, setZones] = useState<Array<{ code: string; label: string }>>([]);
  const [presence, setPresence] = useState<{ zone: string; zoneLabel: string; date: string; items: ZoneTruckPresenceItem[] } | null>(null);
  const presenceRequestIdRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    configClient.getDispatchZones()
      .then((res) => { if (!cancelled) setZones(res.items); })
      .catch(() => { /* no taxonomy → no presence panel */ });
    return () => { cancelled = true; };
  }, []);
  const presenceZone = filters.zone || zones[0]?.code || '';
  useEffect(() => {
    if (!presenceZone) {
      setPresence(null);
      return;
    }
    const requestId = ++presenceRequestIdRef.current;
    listZoneTruckPresence({ zone: presenceZone, date: filters.date || undefined })
      .then((response) => {
        if (presenceRequestIdRef.current !== requestId) return;
        setPresence(response);
      })
      .catch(() => {
        if (presenceRequestIdRef.current !== requestId) return;
        // Advisory only — a failed presence fetch never blocks the grid.
        setPresence(null);
      });
  }, [presenceZone, filters.date, refreshKey]);

  const [debouncedQ, setDebouncedQ] = useState(filters.q);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(filters.q), 300);
    return () => window.clearTimeout(timer);
  }, [filters.q]);

  // View signature of the in-flight/last fetch (page + every enumerated
  // filter). Lets the effect tell a real view change from a background
  // refreshKey tick (the 30s auto-refresh / manual refresh button): only a
  // genuine view change may flip the grid to the skeleton.
  const viewSignatureRef = useRef<string | null>(null);
  useEffect(() => {
    const requestId = ++requestIdRef.current;
    const viewSignature = detailPlanViewSignature(page, debouncedQ, filters);
    // Background refreshes must keep the table mounted: swapping it for the
    // skeleton unmounts the open row editor mid-edit and silently discards
    // the dispatcher's drafted carrier/vehicle/note changes (2026-09-09 bug:
    // the dialog self-closed on every 30s auto-refresh tick).
    const isBackgroundRefresh = viewSignatureRef.current === viewSignature;
    viewSignatureRef.current = viewSignature;
    if (!isBackgroundRefresh) {
      setLoading(true);
    }
    setError(null);
    listDispatchDetailPlanRows({
      page,
      limit: PAGE_SIZE,
      ...detailPlanQuery(filters, debouncedQ),
    })
      .then((response) => {
        if (requestIdRef.current !== requestId) return;
        setItems(response.items);
        setTotal(response.total);
        setAssignmentStatusCounts(response.assignmentStatusCounts ?? { UNASSIGNED: 0, AWAITING_PLATE: 0, ASSIGNED: 0 });
        setPage((current) => Math.min(current, Math.max(1, Math.ceil(response.total / PAGE_SIZE))));
        setLoading(false);
      })
      .catch(() => {
        if (requestIdRef.current !== requestId) return;
        setError('Không thể tải kế hoạch chi tiết. Vui lòng thử lại.');
        setLoading(false);
      });
  }, [page, debouncedQ, filters.date, filters.dateFrom, filters.dateTo, filters.direction, filters.assignmentStatus, filters.pickupIds, filters.dropoffIds, filters.deliveryPointIds, filters.hourFrom, filters.hourTo, filters.zone, filters.truckPlate, filters.driverId, filters.carrierClass, filters.trailerType, filters.routeId, filters.cargoMode, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps -- filters fields (minus debounced q) enumerated: object identity churns per setFilters spread, depending on it would refetch with stale data patches

  const updateFilters = useCallback((patch: Partial<DetailedPlanFilterState>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
  }, []);

  const refetch = useCallback(() => {
    setRefreshKey((value) => value + 1);
  }, []);

  // 27.8 trial regression 2026-08-29: keep the dispatch detail plan in sync
  // with the driver app's "Hoàn thành chuyến" action. See the matching
  // useAutoRefresh comment in useDispatchMasterPlan for the full rationale.
  useAutoRefresh(refetch, 30_000);

  // CTO 08/12 two-way allocation sync — a write on the sibling board (master
  // plan popover / LCL truck / group assign, this tab or another browser tab)
  // re-derives this grid within one debounced background read instead of
  // waiting for the 30s auto-refresh. Debounced so batch writers (the
  // quick-assign loop, a group save) collapse into one fetch.
  const syncRefreshTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const unsubscribe = onDispatchPlanDataChanged(() => {
      if (syncRefreshTimerRef.current != null) window.clearTimeout(syncRefreshTimerRef.current);
      syncRefreshTimerRef.current = window.setTimeout(() => {
        syncRefreshTimerRef.current = null;
        refetch();
      }, 300);
    });
    return () => {
      unsubscribe();
      if (syncRefreshTimerRef.current != null) window.clearTimeout(syncRefreshTimerRef.current);
    };
  }, [refetch]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Three-state header sort: unsorted → ascending → descending → unsorted.
  // Picking a different column restarts at ascending.
  const toggleSort = useCallback((key: Exclude<DetailPlanSortKey, null>) => {
    const next = nextDetailPlanSortState(sortKey, sortDirection, key);
    setSortKey(next.sortKey);
    setSortDirection(next.sortDirection);
  }, [sortKey, sortDirection]);

  // Client-side sort over the loaded page (spec: bundle trips by run time,
  // dropoff point or customer). Run-time order follows the full runAt
  // timestamp — minutes decide within the hour. Time-less rows sort LAST in
  // both directions (an unknown time is never "before" a known one); runHour
  // only breaks ties between two time-less rows.
  const sortedItems = sortKey == null
    ? items
    : [...items].sort((a, b) => compareDetailPlanRows(a, b, sortKey, sortDirection));

  const assignPlate = useCallback(async (
    row: DispatchDetailPlanRow,
    body: { truckId?: number | null; externalCarrierVehicleId?: number | null; plateNumber?: string | null; clear?: boolean },
  ) => {
    setAssignmentError(null);
    try {
      const result = await assignDispatchDetailPlate(row.fulfillmentId, {
        expectedVersion: row.version,
        ...body,
      });
      // When an assignment-status filter is active, an assignment flip can
      // invalidate the filtered view (e.g. a row just plated still listed under
      // "Chưa gán xe"). Drop the row from the current list so the filter
      // stays truthful; a refetch happens whenever filters change.
      // QA 28/11 UX-05 — three states: plating also removes the row from a
      // "Đã gán nhà xe · Chờ bổ sung biển" view (it moves to Đã gán xe); un-plating
      // with the carrier still on the row leaves it in that view.
      const nowAssigned = body.clear ? false : !!result.assignedPlate;
      const invalidatedByFilter = filters.assignmentStatus === 'UNASSIGNED' && nowAssigned
        || filters.assignmentStatus === 'AWAITING_PLATE' && nowAssigned
        || filters.assignmentStatus === 'ASSIGNED' && !nowAssigned;
      if (invalidatedByFilter) {
        setItems((prev) => prev.filter((item) => item.fulfillmentId !== row.fulfillmentId));
      } else {
        setItems((prev) => prev.map((item) => item.fulfillmentId === row.fulfillmentId
          ? { ...item, version: result.version, dispatch: { ...item.dispatch, assignedPlate: result.assignedPlate, externalCarrierVehicleId: body.externalCarrierVehicleId ?? (body.clear ? null : item.dispatch.externalCarrierVehicleId), assignedDriverName: result.assignedDriverName ?? null, assignedDriverPhone: result.assignedDriverPhone ?? null } }
          : item));
      }
      // A lot flip surfaces for every row of that shipment.
      if (result.lotFullyPlated) {
        setItems((prev) => prev.map((item) => item.shipmentId === row.shipmentId
          ? { ...item, lotFullyPlated: true }
          : item));
        setLotBanner(`Lô ${lotBannerReference(row)} đã phân xe đủ.`);
      } else {
        setItems((prev) => prev.map((item) => item.shipmentId === row.shipmentId
          ? { ...item, lotFullyPlated: false }
          : item));
      }
      // CTO 08/12 two-way sync — the plate write changes the shared
      // allocation facts; the master board (this tab + other tabs) re-derives
      // its Phân bổ counts without waiting for the 30s timer.
      notifyDispatchPlanDataChanged();
      return result;
    } catch (mutationError) {
      const status = (mutationError as { status?: number }).status;
      // Card 0610261732 — the backend's reason is the actionable one
      // ("Lô hàng đã kết thúc, không thể gán biển số."); a blanket reload
      // banner cannot fix it. Keep the reload copy for a message-less 409.
      if (status === 409) {
        setAssignmentError((mutationError as { message?: string }).message || DISPATCH_VERSION_CONFLICT_MESSAGE);
      } else {
        setAssignmentError('Không thể lưu biển số xe. Vui lòng thử lại.');
      }
      throw mutationError;
    }
  }, [filters.assignmentStatus]);

  const assignCarrier = useCallback(async (
    row: DispatchDetailPlanRow,
    body: { carrierType: 'OWN' | 'EXTERNAL'; externalCarrierId?: number | null },
  ) => {
    setAssignmentError(null);
    try {
      const result = await assignDispatchDetailCarrier(row.fulfillmentId, {
        expectedVersion: row.version,
        ...body,
      });
      // QA 28/11 UX-05 — a carrier-only allocation moves the row out of the
      // "Chưa gán xe" view (it becomes Đã gán nhà xe · Chờ bổ sung biển); a carrier
      // switch that resets the plate moves a plated row out of "Đã gán xe".
      // An OWN pick without a plate keeps the row's unassigned reading.
      const invalidatedByFilter = filters.assignmentStatus === 'ASSIGNED'
        || filters.assignmentStatus === 'UNASSIGNED' && result.externalCarrierId != null;
      if (invalidatedByFilter) {
        setItems((previous) => previous
          .filter((item) => item.fulfillmentId !== row.fulfillmentId)
          .map((item) => item.shipmentId === row.shipmentId
            ? { ...item, lotFullyPlated: result.lotFullyPlated }
            : item));
      } else {
        setItems((previous) => previous.map((item) => {
          if (item.fulfillmentId === row.fulfillmentId) {
            return {
              ...item,
              version: result.version,
              dispatch: {
                ...item.dispatch,
                carrierType: result.carrierType,
                carrierName: result.carrierName,
                externalCarrierId: result.externalCarrierId,
                externalCarrierVehicleId: null,
                assignedPlate: null,
              },
            };
          }
          return item.shipmentId === row.shipmentId
            ? { ...item, lotFullyPlated: result.lotFullyPlated }
            : item;
        }));
      }
      // CTO 08/12 two-way sync — the carrier write is exactly the fact the
      // master board's Phân bổ counts aggregate.
      notifyDispatchPlanDataChanged();
      return result;
    } catch (mutationError) {
      setAssignmentError((mutationError as { status?: number }).status === 409
        ? ((mutationError as { message?: string }).message || DISPATCH_VERSION_CONFLICT_MESSAGE)
        : 'Không thể đổi nhà xe. Vui lòng thử lại.');
      throw mutationError;
    }
  }, [filters.assignmentStatus]);

  const updateEstimates = useCallback(async (
    row: DispatchDetailPlanRow,
    body: { plannedRevenue: number | null; plannedCarrierCost: number | null },
  ) => {
    setAssignmentError(null);
    try {
      const result = await updateDispatchDetailEstimates(row.fulfillmentId, {
        expectedVersion: row.version,
        ...body,
      });
      setItems((previous) => previous.map((item) => item.fulfillmentId === row.fulfillmentId
        ? {
          ...item,
          version: result.version,
          estimates: {
            plannedRevenue: result.plannedRevenue,
            plannedCarrierCost: result.plannedCarrierCost,
          },
        }
        : item));
      return result;
    } catch (mutationError) {
      setAssignmentError((mutationError as { status?: number }).status === 409
        ? DISPATCH_VERSION_CONFLICT_MESSAGE
        : 'Không thể lưu cước dự kiến. Vui lòng thử lại.');
      throw mutationError;
    }
  }, []);

  /** Atomic editor save — one request replaces the sequential carrier → plate
   *  → estimates writes. Replaces the returned row/version/shipmentVersion in
   *  place and propagates lot-plated state to sibling rows. */
  const savePlan = useCallback(async (
    row: DispatchDetailPlanRow,
    body: {
      carrierType: 'OWN' | 'EXTERNAL' | null;
      externalCarrierId?: number | null;
      truckId?: number | null;
      externalCarrierVehicleId?: number | null;
      plateNumber?: string | null;
      clearVehicle?: boolean;
      plannedRevenue: number | null;
      plannedCarrierCost: number | null;
      plannedEndAt?: string | null;
      /** SIL-473 (DIS-05 theo SIL-80) — Giờ điều vận: the row's container
       *  appointment, edited in the plan dialog. NEVER part of the plan PATCH
       *  body (that schema is strict): when present, savePlan sequences a
       *  separate cus-workspace container-line write AFTER the plan save, on
       *  the shipmentVersion the plan save returned. null = clear. */
      customerAppointmentAt?: string | null;
      /** SIL-644 (id 749) wave 2 — Trọng lượng (kg) of the row's container,
       *  edited in the plan dialog. Same sequencing law as the appointment:
       *  never on the plan PATCH (strict schema); rides the SAME container-line
       *  write (merged with the appointment when both are touched — one
       *  version bump) on the plan save's returned shipmentVersion. null =
       *  clear; undefined = untouched. */
      containerCargoWeightKg?: number | null;
      /** Phân loại (Đơn/Kẹp/Kết hợp) — the dispatcher's call since 2026-09-08;
       *  optional so CUS-derived values stay valid when a caller omits it. */
      classification?: DispatchClassification;
      isCombined?: boolean;
      /** SIL-1244 — the dialog's driverAccepted snapshot at open; `false`
       *  arms the mid-edit reception race ('lái xe vừa nhận lệnh'). */
      expectedDriverAccepted?: boolean;
      operationalNotes?: string | null;
      /** dis-03 (card 211026131857) — confirmed kẹp-candidate overlap retry. */
      rigOverlapCompletedConfirmed?: boolean;
      /** SIL-638 (id 742) TC6(2) — soft weight warning confirmation retry. */
      kepWeightWarningConfirmed?: boolean;
      /** SIL-718 — confirm saving a Kẹp pair leg on a plate different from partner leg. */
      kepPairSplitConfirmed?: boolean;
    },
  ) => {
    setAssignmentError(null);
    setPendingWeightWarning(null);
    try {
      // SIL-473 + SIL-644 — the appointment and the container weight ride the
      // callback contract, not the plan write: the atomic plan schema is
      // strict and would 400 on either extra key, and these writes have their
      // own version authorities.
      const { customerAppointmentAt, containerCargoWeightKg, planBody } = (() => {
        const { customerAppointmentAt: appointment, containerCargoWeightKg: weight, ...rest } = body;
        return { customerAppointmentAt: appointment, containerCargoWeightKg: weight, planBody: rest };
      })();
      const result = await updateDispatchDetailPlan(row.fulfillmentId, {
        expectedFulfillmentVersion: row.version,
        expectedShipmentVersion: row.shipmentVersion,
        ...planBody,
      } as Parameters<typeof updateDispatchDetailPlan>[1]);
      setPendingWeightWarning(null);
      const assignmentStatus = filtersRef.current.assignmentStatus;
      const nowAssigned = !!result.dispatch.assignedPlate;
      // QA 28/11 UX-05 — same three-state law as assignPlate above.
      const invalidatedByFilter = assignmentStatus === 'UNASSIGNED' && nowAssigned
        || assignmentStatus === 'AWAITING_PLATE' && nowAssigned
        || assignmentStatus === 'ASSIGNED' && !nowAssigned;
      setItems((previous) => previous
        .filter((item) => !invalidatedByFilter || item.fulfillmentId !== row.fulfillmentId)
        .map((item) => {
          if (item.fulfillmentId === row.fulfillmentId) {
            return {
              ...item,
              version: result.fulfillmentVersion,
              shipmentVersion: result.shipmentVersion,
              isCombined: result.isCombined,
              classification: result.classification,
              plannedEndAt: result.plannedEndAt,
              lotFullyPlated: result.lotFullyPlated,
              dispatch: { ...item.dispatch, ...result.dispatch },
              estimates: { ...result.estimates },
              notes: { ...item.notes, vehicleNote: result.operationalNotes },
            };
          }
          return item.shipmentId === row.shipmentId
            ? { ...item, shipmentVersion: result.shipmentVersion, lotFullyPlated: result.lotFullyPlated }
            : item;
        }));
      // SIL-473 + SIL-644 — one existing write path owns the container line
      // (cus-workspace container line — the same command the CUS schedule and
      // weight editors use; DISPATCHER is an allowed writer). It must run
      // AFTER the plan save on the plan save's returned shipmentVersion (both
      // writes bump the shipment version). Appointment and weight ride ONE
      // call when both are touched — a single version bump, never two racing
      // writes for the same row. The backend re-derives Ngày vận chuyển and
      // enforces its own guards there (issued trip → 409 'Container đã gắn
      // chuyến xe…', terminal lot, accounting lock), so the operator's
      // refusal reason is the server's own message.
      const linePatch: { customerAppointmentAt?: string | null; cargoWeightKg?: string | null } = {};
      if (customerAppointmentAt !== undefined) linePatch.customerAppointmentAt = customerAppointmentAt;
      // The shared schema's exported input type is the TRANSFORMED decimal
      // string — NumberField's number is stringified here (the wire accepts
      // either, the type demands the string).
      if (containerCargoWeightKg !== undefined) linePatch.cargoWeightKg = containerCargoWeightKg === null ? null : String(containerCargoWeightKg);
      if (Object.keys(linePatch).length > 0 && row.shipmentContainerId != null) {
        const lineResult = await updateCusShipmentContainerLine(row.shipmentId, row.shipmentContainerId, {
          expectedShipmentVersion: result.shipmentVersion,
          ...linePatch,
        });
        // Exact known truth for the just-written values — the follow-up
        // refetch reconciles the rest (Ngày vận chuyển is the server's
        // earliest-appointment projection across the lot, not this field).
        const savedWeight = lineResult.line?.raw?.cargoWeightKg ?? null;
        setItems((previous) => previous.map((item) => (item.fulfillmentId === row.fulfillmentId
          ? {
            ...item,
            time: customerAppointmentAt !== undefined
              ? { ...item.time, runAt: customerAppointmentAt }
              : item.time,
            container: { ...item.container, cargoWeightKg: savedWeight },
          }
          : item)));
      }
      // A pre-save refresh must not overwrite the saved row/version, even
      // without an assignment filter. Reconcile counts and the current page
      // with a fresh background read after invalidating older responses.
      // Rides AFTER the appointment write so the refetched page already
      // carries the new schedule (SIL-80: the time column must not keep the
      // old hour after a save).
      requestIdRef.current += 1;
      refetch();
      if (result.lotFullyPlated) {
        setLotBanner(`Lô ${lotBannerReference(row)} đã phân xe đủ.`);
      }
      // CTO 08/12 two-way sync — the atomic save carries the carrier/vehicle
      // block the master board's Phân bổ counts aggregate.
      notifyDispatchPlanDataChanged();
      return result;
    } catch (mutationError) {
      const status = (mutationError as { status?: number }).status;
      const errObj = mutationError as { status?: number; message?: string; raw?: { code?: string }; code?: string };
      const soft = detectSaveSoftConfirm(mutationError);
      const alreadyConfirmed = soft != null
        && (body as Record<string, unknown>)[soft.flag] === true;
      if (soft != null && !alreadyConfirmed) {
        setAssignmentError(soft.message);
        setPendingWeightWarning({
          message: soft.message,
          confirm: async () => {
            setPendingWeightWarning(null);
            setAssignmentError(null);
            try {
              await savePlan(row, { ...body, [soft.flag]: true });
            } catch {
              // Handled inside the recursive savePlan catch (next soft warning or terminal error).
            }
          },
          cancel: () => {
            setPendingWeightWarning(null);
            setAssignmentError(null);
          },
        });
      } else {
        setPendingWeightWarning(null);
        setAssignmentError(status === 409
          ? (errObj.message || STALE_DATA_RELOAD_MESSAGE)
          : 'Không thể lưu kế hoạch. Vui lòng thử lại.');
      }
      throw mutationError;
    }
  }, [refetch]);

  /** "Phát lệnh" — issues the dispatch order for an already-planned row,
   *  creating the live trip and flipping the status chip to "Đã phát lệnh".
   *  `options.fromBulk` (SIL-898) marks the batch runner's release: the warn
   *  409 rethrows untouched so the batch's own confirm dialog owns the flow —
   *  no assignmentError / pendingWeightWarning state, per-row UX unchanged. */
  const issueOrder = useCallback(async (
    row: DispatchDetailPlanRow,
    body: Omit<DispatchShipmentRequest, 'fulfillmentId' | 'expectedVersion'>,
    options?: { fromBulk?: boolean },
  ) => {
    setAssignmentError(null);
    setPendingWeightWarning(null);
    try {
      const result = await dispatchShipment(row.shipmentId, {
        ...body,
        fulfillmentId: row.fulfillmentId,
        expectedVersion: row.version,
      } as DispatchShipmentRequest);
      setPendingWeightWarning(null);
      // SIL-591 (id 691) — the backend auto-issued this lot's ghép-trả-ĐV
      // siblings on the SAME rig (same transaction). Flip those rows live —
      // each carries its own trip id — and say so; the refetch reconciles
      // versions.
      const autoIssued = result.autoIssuedSiblings ?? [];
      if (autoIssued.length > 0) {
        const tripIdByShipment = new Map(autoIssued.map((sibling) => [sibling.shipmentId, sibling.tripId]));
        setItems((previous) => previous.map((item) => (tripIdByShipment.has(item.shipmentId)
          ? {
            ...item,
            taskStatus: 'DISPATCHED',
            dispatch: { ...item.dispatch, tripId: tripIdByShipment.get(item.shipmentId)!, tripStatus: 'CREATED' },
          }
          : item)));
        toastCtx?.toast({
          kind: 'success',
          message: `Đã phát lệnh cho tài xế — tự phát thêm ${autoIssued.length} lô ghép cùng xe (${autoIssued
            .map((sibling) => billBookingReference(sibling.billNumber, sibling.bookingRef))
            .join(', ')})`,
        });
      }
      const failed = result.failedSiblings ?? [];
      if (failed.length > 0) {
        toastCtx?.toast({
          kind: 'warning',
          message: `${failed.length} lô ghép chưa phát được lệnh — ${failed[0]!.message}`,
        });
      }
      setItems((previous) => previous.map((item) => (item.fulfillmentId === row.fulfillmentId
        ? {
          ...item,
          version: result.version,
          taskStatus: 'DISPATCHED',
          dispatch: {
            ...item.dispatch,
            tripId: result.trip.id,
            tripStatus: result.trip.status,
            assignedDriverName: result.trip.carrierType === 'EXTERNAL'
              ? result.trip.externalDriverName ?? null
              : item.dispatch.assignedDriverName,
          },
        }
        : item)));
      return result;
    } catch (mutationError) {
      if (options?.fromBulk === true) {
        // SIL-898 — the batch runner classifies the warn itself and drives its
        // own confirm dialog; hooking the grid's warning state here would pop
        // a stray row dialog mid-batch.
        throw mutationError;
      }
      const status = (mutationError as { status?: number }).status;
      const errObj = mutationError as { status?: number; message?: string; raw?: { code?: string }; code?: string };
      const soft = detectIssueSoftConfirm(mutationError);
      const alreadyConfirmed = soft != null
        && (body as Record<string, unknown>)[soft.flag] === true;
      if (soft != null && !alreadyConfirmed) {
        setAssignmentError(soft.message);
        setPendingWeightWarning({
          message: soft.message,
          confirm: async () => {
            setPendingWeightWarning(null);
            setAssignmentError(null);
            try {
              await issueOrder(row, { ...body, [soft.flag]: true });
            } catch {
              // Handled inside the recursive issueOrder catch (next soft warning or terminal error).
            }
          },
          cancel: () => {
            setPendingWeightWarning(null);
            setAssignmentError(null);
          },
        });
      } else {
        setPendingWeightWarning(null);
        setAssignmentError(status === 409
          ? (errObj.message || STALE_DATA_RELOAD_MESSAGE)
          : 'Không thể phát lệnh. Vui lòng thử lại.');
      }
      throw mutationError;
    }
  }, [toastCtx]);

  /** Staff close for external-carrier trips — the external driver never uses
   *  the app, so dispatch/CUS flip the trip to COMPLETED from the grid row
   *  (trips complete-external). The row's own status chip keys on taskStatus
   *  too, so both flip together with the trip status. */
  const completeExternalTrip = useCallback(async (row: DispatchDetailPlanRow) => {
    if (row.dispatch.tripId == null) return null;
    setAssignmentError(null);
    try {
      const result = await completeDispatchExternalTrip(row.dispatch.tripId);
      setItems((previous) => previous.map((item) => (item.fulfillmentId === row.fulfillmentId
        ? {
          ...item,
          taskStatus: 'COMPLETED',
          dispatch: { ...item.dispatch, tripStatus: 'COMPLETED' },
        }
        : item)));
      // K2.45 — the close survives a broken carrier link (FB-018), so a
      // succeeded close can still leave the carrier's payment deadline
      // undeterminable. The reason must reach the screen, not stop at the
      // response body.
      if (result.paymentTermWarning) {
        toastCtx?.toast({ kind: 'warning', message: result.paymentTermWarning });
      }
      return result;
    } catch (mutationError) {
      const status = (mutationError as { status?: number }).status;
      // FB-018: the close's real refusal (dangling supplier link, plate gate,
      // fulfillment mismatch) arrives as the server's Vietnamese message on
      // any status — surface it instead of a generic retry line that reads
      // as flakiness and invites the exact "tried twice, same result" loop.
      setAssignmentError(
        (mutationError as { message?: string }).message?.trim()
        || (status === 409
          ? STALE_DATA_RELOAD_MESSAGE
          : 'Không thể hoàn thành chuyến. Vui lòng thử lại.'));
      throw mutationError;
    }
  }, [toastCtx]);

  const refresh = useCallback(() => {
    setRefreshKey((value) => value + 1);
  }, []);

  const loadDeliveryPointFacets = useCallback(async (q?: string) => {
    const response = await listDispatchDeliveryPointFacets(q ? { q } : {});
    return response.items;
  }, []);

  const loadPickupPortFacets = useCallback(async (q?: string) => {
    const response = await listDispatchPickupPortFacets(q ? { q } : {});
    return response.items;
  }, []);

  const loadDropoffPortFacets = useCallback(async (q?: string) => {
    const response = await listDispatchDropoffPortFacets(q ? { q } : {});
    return response.items;
  }, []);

  // Branch-row decompose (ensureFulfillment.ts — closes _4 item 7). The
  // decompose re-keys the grid row (container key → fulfillment key), which
  // unmounts the editor cell that started the work — so record the fresh
  // fulfillment id and let the surviving cell auto-open its editor.
  // SIL-667: the inline PHÂN LOẠI path decomposes silently ({ autoOpen:
  // false }) — it has an editor of its own and must never pop the full
  // Chỉnh sửa điều phối modal over the grid mid-save.
  const [autoOpenFulfillmentId, setAutoOpenFulfillmentId] = useState<number | null>(null);
  const ensureFulfillment = useCallback(async (
    row: DispatchDetailPlanRow,
    options?: { autoOpen?: boolean },
  ) => {
    const fresh = await ensureFulfillmentFor(row, { patchItems: setItems, onError: setAssignmentError });
    if (fresh && options?.autoOpen !== false) setAutoOpenFulfillmentId(fresh.fulfillmentId);
    return fresh;
  }, []);
  const consumeAutoOpen = useCallback((id: number) => {
    setAutoOpenFulfillmentId((current) => (current === id ? null : current));
  }, []);

  return {
    filters,
    ensureFulfillment,
    autoOpenFulfillmentId,
    consumeAutoOpen,
    updateFilters,
    items: sortedItems,
    loading,
    error,
    page,
    totalPages,
    total,
    assignmentStatusCounts,
    pageSize: PAGE_SIZE,
    setPage,
    sortKey,
    sortDirection,
    toggleSort,
    assignPlate,
    assignCarrier,
    updateEstimates,
    savePlan,
    issueOrder,
    completeExternalTrip,
    assignmentError,
    pendingWeightWarning,
    clearAssignmentError: () => {
      setAssignmentError(null);
      setPendingWeightWarning(null);
    },
    lotBanner,
    clearLotBanner: () => setLotBanner(null),
    refresh,
    loadDeliveryPointFacets,
    loadPickupPortFacets,
    loadDropoffPortFacets,
    zones,
    presence,
  };
}
