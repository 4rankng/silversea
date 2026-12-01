import { api } from '../lib/api';
import { toQuery } from '../lib/http/query';
import type { TableSortDir } from '../lib/table-sort';
import { TRIPS, CATALOGS } from '@tingting/shared';
import type {
  Trip,
  TripDetail,
  TripPairRecord,
  TripExpense,
  TripInstruction,
  CreateTripRequest,
  CreateTripPairRequest,
  UpdateTripFiguresRequest,
  BulkUpdateTripFiguresRequest,
  BulkUpdateTripFiguresResponse,
  PaginatedResponse,
} from '@tingting/shared';

/**
 * Shape of the `/catalogs/bootstrap` blob. The canonical type lives here in the
 * API layer (the natural home for response shapes) and is re-exported by
 * `useCatalogs` so existing imports keep working. Drivers receive a
 * portal-filtered subset (SIL-1266: OPS and staff roles read the full blob —
 * the /shipments/:id review renders catalog-backed selects); the fields the
 * driver never sees are nullable-tolerant at the consumers, so this superset
 * type is safe for both.
 */
export interface CatalogData {
  customers: Array<{ id: number; name: string; fullName?: string; shortName?: string; contactPerson: string | null; phone: string | null; isCarrier: boolean; linkedSupplierId: number | null }>;
  externalCarriers: Array<{ id: number; name: string; fullName?: string; isActive: boolean }>;
  trucks: Array<{ id: number; licensePlate: string; trailerPlateNumber: string | null; trailerType: '20FT' | '40FT' | null; currentTrailerId: number | null }>;
  drivers: Array<{ id: number; name: string; assignedTruckId: number | null; baseSalary: string | null }>;
  routes: Array<{ id: number; name: string; fullName?: string; shortName?: string; code?: string | null; distanceKm: number | null; isMountain: boolean; fixedFuelAllowance: string | null; tollsStations: number | null; driverSalary: string | null; defaultLegs: Array<{ origin: string; destination: string; km: number; loadingType: string }> | null }>;
  cargoTypes: Array<{ id: number; name: string; requiresPhotos: boolean }>;
  trailers: Array<{ id: number; licensePlate: string; type: string; status: string }>;
  containerTypes: Array<{ id: number; code: string; name: string }>;
  ports: Array<{ id: number; name: string; code: string | null; city: string | null }>;
  forwarderExpenseTypes: Array<{
    id: number;
    code: string;
    name: string;
    requiresInvoice?: boolean;
    substituteEvidenceAllowed?: boolean;
    noInvoiceEvidenceTypes?: string[];
    noInvoicePerItemLimit?: string | null;
    noInvoicePerDayLimit?: string | null;
    defaultMarkup?: boolean;
    billingLabel?: string | null;
    vatRate?: string | null;
  }>;
  suppliers: Array<{ id: number; name: string; status: string }>;
  businessUnits?: Array<{ id: number; code: string | null; name: string }>;
  shippingLines?: Array<{ id?: number; name: string }>;
}

type ListTripsParams = {
  status?: string;
  limit?: number;
  page?: number;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  truckId?: number;
  driverId?: number;
  customerId?: number;
  /** Server-side sort (GET /api/trips whitelist); absent = default order. */
  sortBy?: string;
  sortDir?: TableSortDir;
};

/** SIL-817 — one row of the dispatch stuck-trips watchlist (GET /api/trips/stuck). */
export interface StuckRunningTrip {
  tripId: number;
  tripCode: string | null;
  status: string;
  driverId: number | null;
  driverName: string | null;
  truckPlate: string | null;
  shipmentId: number | null;
  shipmentCode: string | null;
  /** SIL-884 (6.1) — Bill/Booking the banner prints instead of SHP-* codes. */
  billOrBooking: string | null;
  /** SIL-884 (6.1) — live containers of the lot ("số cont"). */
  containerCount: number;
  fulfillmentId: number | null;
  plannedStartAt: string | null;
  stuckSince: string | null;
  daysStuck: number;
  activeHandoff: { id: number; status: string; handlerId: number | null } | null;
}

export const tripClient = {
  listTrips: (params?: ListTripsParams) =>
    api.get<PaginatedResponse<TripDetail>>(`${TRIPS.LIST}${toQuery(params)}`),

  /** SIL-817 — running trips stuck >`days` days, with the active dispatch handoff inline. */
  listStuckTrips: (days = 7) =>
    api.get<{ days: number; items: StuckRunningTrip[] }>(`${TRIPS.LIST}/stuck?days=${days}`),

  /** Fetch all pages of trips for a given filter set. */
  fetchAllTrips: async (
    params: Omit<ListTripsParams, 'page'> & { limit?: number },
  ): Promise<{ items: TripDetail[]; total: number }> => {
    const pageSize = params.limit ?? 100;
    const first = await tripClient.listTrips({ ...params, limit: pageSize, page: 1 });
    const totalPages = Math.ceil(first.total / pageSize);
    if (totalPages <= 1) return { items: first.items, total: first.total };
    const remaining = await Promise.all(
      Array.from({ length: totalPages - 1 }, (_, i) =>
        tripClient.listTrips({ ...params, limit: pageSize, page: i + 2 }),
      ),
    );
    return {
      items: [first, ...remaining].flatMap((r) => r.items),
      total: first.total,
    };
  },

  getTripsSummary: (params?: { dateFrom?: string; dateTo?: string }) =>
    api.get<{
      statusCounts: Record<string, number>;
      totalKm: number;
      totalFuel: number;
      totalRoad: number;
      totalRevenue: number;
      missingFuel: number;
      avgPer100: number;
      truckOptions: Array<{ id: number; licensePlate: string }>;
      customerOptions: Array<{ id: number; name: string }>;
    }>(`${TRIPS.LIST}/summary${toQuery(params)}`),

  getTrip: (id: number) => api.get<TripDetail>(TRIPS.DETAIL(id)),

  /** SIL-694 — mark the paper POD (chứng từ mộc đỏ) recovered: the backend
   *  allows ACCOUNTANT/CUS and the completion gate refuses the close while
   *  the mark is missing. Optimistic-locked via the trip's version. */
  markPodRecovered: (id: number, expectedVersion?: number) =>
    api.post<TripDetail>(`${TRIPS.DETAIL(id)}/pod-recovered`, expectedVersion != null ? { expectedVersion } : {}),

  getAdjustments: (id: number) => api.get<{ items: Record<string, unknown>[] }>(TRIPS.ADJUSTMENTS(id)),

  createTrip: (data: CreateTripRequest) => api.post<Trip>(TRIPS.CREATE, data),

  copyTrip: (id: number) => api.post<Trip>(TRIPS.COPY(id), {}),

  updateTripPreDeparture: (
    id: number,
    data: UpdateTripFiguresRequest,
    opts?: { expectedUpdatedAt?: string },
  ) => api.put<Trip>(TRIPS.PRE_DEPARTURE(id), data, opts),

  updateTripActuals: (
    id: number,
    data: UpdateTripFiguresRequest,
    opts?: { expectedUpdatedAt?: string },
  ) => api.put<Trip>(TRIPS.ACTUALS(id), data, opts),

  bulkUpdateTripFigures: (data: BulkUpdateTripFiguresRequest) =>
    api.post<BulkUpdateTripFiguresResponse>(TRIPS.BULK_FIGURES, data),

  dispatchTrip: (id: number) => api.post<Trip>(TRIPS.DISPATCH(id), {}),

  createPair: (data: CreateTripPairRequest) => api.post<TripPairRecord>(TRIPS.PAIRS, data),

  /** SIL-1021 (KB Ch.3 §3.5 K3.50) — Hủy ghép: both legs survive with their
   *  own schedules; the pair's cước/lương roll back server-side. */
  unpairPair: (pairId: number) =>
    api.post<TripPairRecord>(`${TRIPS.PAIRS}/${pairId}/unpair`, {}),

  lockTrip: (id: number, confirmZeroRevenue?: boolean, confirmNoPhoto?: boolean) =>
    api.post<Trip>(TRIPS.LOCK(id), { confirmZeroRevenue, confirmNoPhoto }),

  cancelTrip: (id: number) => api.post<Trip>(TRIPS.CANCEL(id), {}),

  reassignTrip: (id: number, data: { carrierType?: 'OWN' | 'EXTERNAL', truckId?: number | null, driverId?: number | null, trailerId?: number | null, externalCarrierId?: number | null, /** Round 19: the carrier-fleet vehicle id resolved from the plate picker; null = free-text plate. */ externalCarrierVehicleId?: number | null, externalPlateNumber?: string | null, externalDriverName?: string | null, externalDriverPhone?: string | null, reason: string, expectedVersion?: number, rigOverlapCompletedConfirmed?: boolean }) =>
    api.patch<TripDetail>(TRIPS.REASSIGN(id), data),

  getPricing: (customerId: number, routeId: number, date?: string) =>
    api.get<{ price: number }>(
      `${CATALOGS.PRICING}${toQuery({ customerId, routeId, date })}`,
    ),

  // Bootstrap returns the full catalog blob consumed by useCatalogs.
  getBootstrap: () => api.get<CatalogData>(CATALOGS.BOOTSTRAP),

  listTripExpenses: (tripId: number) =>
    api.get<{ items: TripExpense[] }>(TRIPS.EXPENSES(tripId)),

  // SIL-1465 — the phiếu-thu flag fields ride every create/update payload;
  // the rest of the body keeps the lane's open shape (Record absorbs the
  // existing untyped payloads without excess-property friction).
  createTripExpense: (tripId: number, data: Record<string, unknown> & { isReceipt?: boolean; receiptNumber?: string | null }) =>
    api.post<TripExpense>(TRIPS.EXPENSES(tripId), data),

  updateTripExpense: (tripId: number, eid: number, data: Record<string, unknown> & { isReceipt?: boolean; receiptNumber?: string | null }) =>
    api.put<TripExpense>(TRIPS.EXPENSE(tripId, eid), data),

  deleteTripExpense: (tripId: number, eid: number) =>
    api.delete<{ ok: boolean }>(TRIPS.EXPENSE(tripId, eid)),

  // ─── Trip instructions (N2 / B1.3) ──────────────────────────────────────────
  // Manager-authored contact + free-text guidance. Returns null when no row
  // exists yet.
  getTripInstructions: (tripId: number) =>
    api.get<TripInstruction | null>(TRIPS.INSTRUCTIONS(tripId)),

  upsertTripInstructions: (
    tripId: number,
    data: { contactName?: string | null; contactPhone?: string | null; notes?: string | null },
  ) => api.put<TripInstruction>(TRIPS.INSTRUCTIONS(tripId), data),
};
