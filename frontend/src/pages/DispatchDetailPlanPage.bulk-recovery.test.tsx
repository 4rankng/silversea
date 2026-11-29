// DSP-04 (SS29) — "Leaving a batch in progress can leave only some orders
// issued": the bulk-issue loop dies with the page. The batch's progress
// persists as it runs; on return the recovery banner reconciles it against
// the server's per-container states (3 'Đã phát lệnh' + 2 'Đã điều xe'),
// names the remaining container identifiers and retries EXACTLY those —
// never re-issuing a row that already carries a trip (duplicate guard).
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UseDispatchDetailPlanModule from '../features/dispatch/detailed-plan/useDispatchDetailPlan';
import type * as DispatchPlanningClientModule from '../api/dispatchPlanningClient';
import type { DispatchDetailPlanRow } from '../api/dispatchPlanningClient';

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: toastMock, dismiss: vi.fn() }),
  useToastOptional: () => ({ toast: toastMock, dismiss: vi.fn() }),
}));

const toastMock = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ role: 'ADMIN' as string }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { userId: 1, role: auth.role } }) }));

const plan = vi.hoisted(() => ({
  refresh: vi.fn(),
  savePlan: vi.fn(),
  issueOrder: vi.fn(),
  items: [] as unknown[],
}));
const fleetResources = vi.hoisted(() => vi.fn());

vi.mock('../features/dispatch/detailed-plan/useDispatchDetailPlan', async (importOriginal) => {
  const actual = await importOriginal<typeof UseDispatchDetailPlanModule>();
  return {
    ...actual,
    useDispatchDetailPlan: () => ({
      filters: actual.EMPTY_DETAILED_PLAN_FILTERS,
      updateFilters: vi.fn(),
      loadDeliveryPointFacets: vi.fn().mockResolvedValue([]),
      loadPickupPortFacets: vi.fn().mockResolvedValue([]),
      loadDropoffPortFacets: vi.fn().mockResolvedValue([]),
      items: plan.items,
      loading: false,
      error: null,
      assignmentError: null,
      lotBanner: null,
      clearLotBanner: vi.fn(),
      presence: null,
      zones: [],
      sortKey: null,
      sortDirection: 'asc' as const,
      toggleSort: vi.fn(),
      savePlan: plan.savePlan,
      issueOrder: plan.issueOrder,
      ensureFulfillment: vi.fn(),
      autoOpenFulfillmentId: null,
      consumeAutoOpen: vi.fn(),
      total: plan.items.length,
      page: 1,
      pageSize: 50,
      totalPages: 1,
      setPage: vi.fn(),
      refresh: plan.refresh,
    }),
  };
});

vi.mock('../api/dispatchPlanningClient', async (importOriginal) => {
  const actual = await importOriginal<typeof DispatchPlanningClientModule>();
  return {
    ...actual,
    listDispatchFleetResources: fleetResources,
    deleteCusShipment: vi.fn(),
    unmergeLclGroup: vi.fn(),
    unmergeLclLot: vi.fn(),
  };
});

vi.mock('../features/dispatch/detailed-plan/TripReassignDialog', () => ({ TripReassignDialog: () => null }));
vi.mock('../features/dispatch/detailed-plan/useDispatchTaskTags', () => ({
  useDispatchTaskTags: () => ({ tags: [], isLoading: false, error: null }),
  useCreateDispatchTaskTag: () => ({ createTag: vi.fn(), isCreating: false }),
}));
const useTripDetailMock = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useTripQueries', () => ({ useTripDetail: useTripDetailMock }));
vi.mock('../api/tripClient', () => ({
  tripClient: { getTrip: vi.fn(), createPair: vi.fn(), cancelTrip: vi.fn().mockResolvedValue({}) },
}));

import { MonthProvider } from '../hooks/useMonth';
import DispatchDetailPlanPage from './DispatchDetailPlanPage';

const HANG_ID = 504;

function bulkRow(fulfillmentId: number, overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow {
  return {
    fulfillmentId,
    version: 3,
    shipmentId: fulfillmentId,
    shipmentVersion: 5,
    shipmentCode: `SS-0002${fulfillmentId}`,
    fulfillmentType: 'FCL_CONTAINER',
    cargoMode: 'FCL',
    taskStatus: 'READY',
    time: { deliveryDate: '2026-09-08', runHour: 8 },
    customerRoute: { customerName: 'Công ty ABC', factoryName: null, deliveryPoint: 'Kho', routeName: null },
    docs: { billNumber: `BL-${fulfillmentId}`, tradeDirection: 'EXPORT', declarationNumbers: [] },
    container: { containerNumber: `TGHU${fulfillmentId}`, containerTypeLabel: "20'GP", cargoWeightKg: '11000.00' },
    notes: { vehicleNote: null, customerNote: null },
    dispatch: {
      carrierType: 'OWN',
      carrierName: 'SilverSea',
      externalCarrierId: null,
      externalCarrierVehicleId: null,
      assignedPlate: '51H-123.45',
      assignedDriverName: 'Tài xế bulk',
      driverLinked: true,
      tripId: null,
      tripStatus: null,
      pairKind: null,
    },
    ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
    isCombined: false,
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
    lotFullyPlated: false,
    ...overrides,
  } as DispatchDetailPlanRow;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <MonthProvider>
          <DispatchDetailPlanPage />
        </MonthProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  useTripDetailMock.mockReturnValue({ data: undefined, isLoading: false });
  plan.items = [bulkRow(501), bulkRow(502), bulkRow(503), bulkRow(HANG_ID), bulkRow(505)];
  fleetResources.mockResolvedValue({ items: [{ id: 51, licensePlate: '51H-123.45', assignedDriverId: 8 }], total: 1, limit: 5, nextCursor: null });
});

async function tickAllFiveAndRelease() {
  fireEvent.click(await screen.findByRole('button', { name: 'Phát lệnh hàng loạt' }));
  for (const id of [501, 502, 503, HANG_ID, 505]) {
    fireEvent.click(await screen.findByRole('checkbox', { name: `Chọn phát lệnh lô BL-${id}` }));
  }
  fireEvent.click(await screen.findByRole('button', { name: 'Phát lệnh đã chọn (5)' }));
}

describe('DispatchDetailPlanPage — DSP-04 interrupted batch recovery', () => {
  it('interrupt mid-batch → on return the banner reconciles and retries exactly the outstanding rows', async () => {
    // Rows 501-503 release; the 4th call stalls forever = the browser closing
    // while the page still reports "Đang phát lệnh".
    plan.issueOrder.mockImplementation((row: { fulfillmentId: number }) => {
      if (row.fulfillmentId !== HANG_ID) return Promise.resolve({});
      const { promise } = Promise.withResolvers();
      return promise;
    });
    const first = renderPage();
    await tickAllFiveAndRelease();
    await waitFor(() => expect(plan.issueOrder).toHaveBeenCalledTimes(4));

    // Progress recorded as it happened: 3 succeeded, 2 never attempted.
    const stored = JSON.parse(window.localStorage.getItem('dispatch.bulk-issue-progress.v1')!) as { succeeded: number[] };
    expect(stored.succeeded.sort()).toEqual([501, 502, 503]);
    first.unmount();

    // Reopen independently: the server says 3 issued (tripId), 2 still 'Đã điều xe'.
    plan.items = [
      bulkRow(501, { taskStatus: 'DISPATCHED', dispatch: { ...bulkRow(501).dispatch, tripId: 901 } }),
      bulkRow(502, { taskStatus: 'DISPATCHED', dispatch: { ...bulkRow(502).dispatch, tripId: 902 } }),
      bulkRow(503, { taskStatus: 'DISPATCHED', dispatch: { ...bulkRow(503).dispatch, tripId: 903 } }),
      bulkRow(HANG_ID),
      bulkRow(505),
    ] as DispatchDetailPlanRow[];
    plan.issueOrder.mockResolvedValue({});
    renderPage();

    // The banner names the counts AND the remaining container identifiers.
    const banner = await screen.findByText(/Đợt phát lệnh đang dở — 3 thành công, 0 lỗi, 2 chưa phát/);
    expect(banner).toBeTruthy();
    expect(screen.getByText('TGHU504 · BL-504')).toBeTruthy();
    expect(screen.getByText('TGHU505 · BL-505')).toBeTruthy();

    // [Tiếp tục] releases exactly the 2 outstanding rows — the three issued
    // rows are never re-issued (duplicate guard preserved).
    fireEvent.click(screen.getByRole('button', { name: 'Phát nốt 2 dòng còn lại' }));
    await waitFor(() => expect(plan.issueOrder).toHaveBeenCalledTimes(6));
    const retried = plan.issueOrder.mock.calls.slice(4).map((call) => (call[0] as DispatchDetailPlanRow).fulfillmentId);
    expect(retried.sort()).toEqual([HANG_ID, 505]);

    // Batch complete → the banner clears (progress no longer needs recovery).
    await waitFor(() => expect(screen.queryByText(/Đợt phát lệnh đang dở/)).toBeNull());
    expect(window.localStorage.getItem('dispatch.bulk-issue-progress.v1')).toBeNull();
  });

  it('a finished batch leaves no recovery banner behind', async () => {
    plan.issueOrder.mockResolvedValue({});
    renderPage();
    await tickAllFiveAndRelease();
    await waitFor(() => expect(plan.issueOrder).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(screen.queryByText(/Đợt phát lệnh đang dở/)).toBeNull());
    expect(window.localStorage.getItem('dispatch.bulk-issue-progress.v1')).toBeNull();
  });
});
